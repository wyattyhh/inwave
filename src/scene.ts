
import * as THREE from "three";
import {
  bindArm,
  createArm,
  fingerCrossingWorld,
  poseArmAndHand,
  sampleArmCycle,
  type ArmRig,
} from "./arms.ts";
import {
  BREAK_LEAD,
  REEF_SHAPE,
  peelFrontX,
  seaHeight,
  waveSpeed as waveSpeedForShader,
  stepBoard,
  initialBoardState,
  type BoardState,
  type Params,
  type Palette,
  type WaveField,
} from "./wave.ts";

const MAX_WAVES = 16;
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Vector3();

const seaVertex = /* glsl */ `
uniform float uTime;
uniform float uWaveFade;
uniform int uWaveCount;
uniform vec4 uWaves[${MAX_WAVES}];
uniform vec4 uWaveMeta[${MAX_WAVES}]; // peakX, frontX, peelDir(+/-1), waveSpeed
uniform float uHeave;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vHeight;
varying float vViewDist;

float waveSpeedGlsl(float period) {
  return clamp(0.45 * period, 3.5, 6.5);
}

// Mirrors seaHeight() in wave.ts so the board floats on the rendered surface.
float baseHeight(vec2 p, float t) {
  float h = 0.115 * sin(0.071 * p.x + 0.113 * p.y - 0.56 * t);
  h += 0.075 * sin(-0.094 * p.x + 0.079 * p.y - 0.47 * t + 1.7);
  h += 0.043 * sin(0.19 * p.x + 0.21 * p.y - 1.08 * t + 3.1);
  h += 0.024 * sin(-0.31 * p.x + 0.27 * p.y - 1.51 * t + 0.4);
  return h * uHeave;
}

// Mirrors WaveField.sample() height in wave.ts from the shared uniforms.
float analyticHeight(vec2 p) {
  float h = 0.0;
  for (int i = 0; i < ${MAX_WAVES}; i++) {
    if (i >= uWaveCount) break;
    vec4 w = uWaves[i];
    vec4 m = uWaveMeta[i];
    float speed = m.w;
    float wavelength = speed * w.z;
    float d = p.y - (uTime - w.x) * speed;
    if (abs(d) > wavelength * 0.55) continue;

    float behindFront = m.z * (m.y - p.x);
    float aheadFront = -behindFront;
    float shoulderLen = ${REEF_SHAPE.shoulderBase.toFixed(1)} + w.w * ${REEF_SHAPE.shoulderSlope.toFixed(2)};
    float envelope = aheadFront >= 0.0
      ? 1.0 - ${REEF_SHAPE.shoulderTaperDrop.toFixed(2)} * smoothstep(shoulderLen * ${REEF_SHAPE.shoulderTaperStart.toFixed(2)}, shoulderLen, aheadFront)
      : 1.0 - 0.9 * smoothstep(0.0, ${REEF_SHAPE.shoulderBack.toFixed(1)}, -aheadFront);
    if (envelope <= 0.01) continue;

    float age = uTime - (w.x - ${BREAK_LEAD.toFixed(1)});
    float heightBroken = smoothstep(-1.5, 4.5, behindFront) * smoothstep(0.0, 1.5, age);
    float broken = heightBroken;
    float widthBack = max(wavelength * ${REEF_SHAPE.backRatio.toFixed(2)}, ${REEF_SHAPE.backMin.toFixed(1)});
    float widthFace = max(wavelength * ${REEF_SHAPE.faceRatio.toFixed(2)}, ${REEF_SHAPE.faceMin.toFixed(1)});
    float width = d > 0.0 ? widthFace : widthBack;
    float profile = exp(-(d * d) / (width * width));
    float foamHalfWidth = max(${REEF_SHAPE.foamWidthMin.toFixed(1)}, wavelength * ${REEF_SHAPE.foamWidthRatio.toFixed(3)});
    float ageInFront = max(behindFront, 0.0);
    float billowDz = (d - ${REEF_SHAPE.foamCenter.toFixed(2)}) / (foamHalfWidth * 1.2);
    float billow = ${REEF_SHAPE.billowHeight.toFixed(2)} * broken * envelope * exp(-ageInFront / ${REEF_SHAPE.billowDecay.toFixed(1)}) * exp(-billowDz * billowDz);
    float spent = smoothstep(12.0, 28.0, ageInFront);
    float collapse = heightBroken * (${REEF_SHAPE.pocketCollapse.toFixed(2)} + ${REEF_SHAPE.spentCollapse.toFixed(2)} * spent);
    float shoal = 1.12 + 0.3 * smoothstep(w.x - 32.0, w.x - 5.0, uTime);
    h += w.y * ${REEF_SHAPE.heightScale.toFixed(2)} * shoal * profile * envelope * (1.0 - collapse) + billow;
  }
  return h;
}

float totalHeight(vec2 p) {
  return baseHeight(p, uTime) + analyticHeight(p) * uWaveFade;
}

void main() {
  vec4 worldBase = modelMatrix * vec4(position, 1.0);
  float h = totalHeight(worldBase.xz);
  float eps = 0.28;
  float hx = totalHeight(worldBase.xz + vec2(eps, 0.0)) - h;
  float hz = totalHeight(worldBase.xz + vec2(0.0, eps)) - h;
  vec3 n = normalize(vec3(-hx / eps, 1.0, -hz / eps));
  worldBase.y += h;
  vWorld = worldBase.xyz;
  vNormalW = n;
  vHeight = h;
  vec4 mv = viewMatrix * worldBase;
  vViewDist = length(cameraPosition - worldBase.xyz);
  gl_Position = projectionMatrix * mv;
}
`;

const seaFragment = /* glsl */ `
uniform vec3 uSeaDeep;
uniform vec3 uSeaShallow;
uniform vec3 uFaceDark;
uniform vec3 uFoam;
uniform vec3 uGlitter;
uniform vec3 uSkyHorizon;
uniform vec3 uSunDir;
uniform float uTime;
uniform float uGlitterStrength;
uniform float uWaveFade;
uniform int uWaveCount;
uniform vec4 uWaves[${MAX_WAVES}];
uniform vec4 uWaveMeta[${MAX_WAVES}];
uniform vec4 uHandSplash[20]; // per hand: 4 finger-entry puffs + 1 palm contact patch + 5 wake churn patches
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vHeight;
varying float vViewDist;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0)), f.x), f.y);
}

void main() {
  vec3 nGeo = normalize(vNormalW);
  if (nGeo.y < 0.0) nGeo = -nGeo;
  vec3 viewDir = normalize(cameraPosition - vWorld);

  // Per-pixel analytic wave masks from the exact equations in wave.ts, so the
  // peel-front edge between clean face and whitewater stays razor sharp.
  float foamField = 0.0;
  float faceField = 0.0;
  float cleanLipField = 0.0;
  float fPx = 360.0 / 0.6745085; // 720p focal length at 68 deg vertical FOV
  for (int i = 0; i < ${MAX_WAVES}; i++) {
    if (i >= uWaveCount) break;
    vec4 w = uWaves[i];
    vec4 m = uWaveMeta[i];
    float zc = (uTime - w.x) * m.w;
    float d = vWorld.z - zc;
    float wavelength = m.w * w.z;
    if (abs(d) > wavelength * 0.55) continue;
    float behindFront = m.z * (m.y - vWorld.x);
    float aheadFront = -behindFront;
    float shoulderLen = ${REEF_SHAPE.shoulderBase.toFixed(1)} + w.w * ${REEF_SHAPE.shoulderSlope.toFixed(2)};
    float envelope = aheadFront >= 0.0
      ? 1.0 - ${REEF_SHAPE.shoulderTaperDrop.toFixed(2)} * smoothstep(shoulderLen * ${REEF_SHAPE.shoulderTaperStart.toFixed(2)}, shoulderLen, aheadFront)
      : 1.0 - 0.9 * smoothstep(0.0, ${REEF_SHAPE.shoulderBack.toFixed(1)}, -aheadFront);
    if (envelope <= 0.01) continue;
    float age = uTime - (w.x - ${BREAK_LEAD.toFixed(1)});
    float heightBroken = smoothstep(-1.5, 4.5, behindFront) * smoothstep(0.0, 1.5, age);
    float broken = heightBroken;
    float peelTurbulence = (noise2(vWorld.xz * 0.85) - 0.5) * 2.2;
    float foamBroken = smoothstep(-0.5, 1.8, behindFront + peelTurbulence) * smoothstep(0.0, 1.5, age);
    float unbroken = 1.0 - broken;

    float widthFace = max(wavelength * ${REEF_SHAPE.faceRatio.toFixed(2)}, ${REEF_SHAPE.faceMin.toFixed(1)});
    float faceBand = smoothstep(-0.2, 2.2, d) * (1.0 - smoothstep(widthFace * 1.05, widthFace * 2.0, d));
    float approachGate = 0.7 + 0.3 * smoothstep(10.0, 26.0, -zc);
    faceField = max(faceField, faceBand * envelope * unbroken * approachGate);

    float foamWidth = max(${REEF_SHAPE.foamWidthMin.toFixed(1)}, wavelength * ${REEF_SHAPE.foamWidthRatio.toFixed(3)});
    float foamDz = d - ${REEF_SHAPE.foamCenter.toFixed(2)};
    float dzGate = exp(-(foamDz * foamDz) / (foamWidth * foamWidth));
    float laceGate = smoothstep(0.0, 1.8, behindFront) *
      exp(-max(behindFront, 0.0) / ${REEF_SHAPE.laceDecay.toFixed(1)}) *
      (1.0 - smoothstep(15.0, 25.0, behindFront));
    foamField = max(foamField, foamBroken * envelope * dzGate * laceGate * 1.85);

    // Bright crest lip line on the clean unbroken face ahead of the peel front,
    // placed a few pixels below the crest silhouette tangent so it sits backed
    // by dark face water rather than anti-aliasing into the sky.
    float shoal = 1.12 + 0.3 * smoothstep(w.x - 32.0, w.x - 5.0, uTime);
    float hPeak = w.y * ${REEF_SHAPE.heightScale.toFixed(2)} * shoal * envelope;
    float distCrest = max(cameraPosition.z - zc, 2.0);
    float distFrag = max(cameraPosition.z - vWorld.z, 0.5);
    float peakTan = (hPeak - cameraPosition.y) / distCrest;
    float fragTan = (vWorld.y - cameraPosition.y) / distFrag;
    float pxBelow = (peakTan - fragTan) * fPx;
    float aaPx = max(fwidth(pxBelow), 0.4);
    float lipBand = smoothstep(2.8 - aaPx, 2.8 + aaPx, pxBelow) * (1.0 - smoothstep(8.6 - aaPx, 8.6 + aaPx, pxBelow));
    float shoreSide = smoothstep(0.0, 1.4, d);
    float lipEnv = smoothstep(0.12, 0.4, envelope) * uWaveFade;
    cleanLipField = max(cleanLipField, lipBand * shoreSide * unbroken * lipEnv);
  }
  foamField = clamp(foamField * uWaveFade, 0.0, 1.0);
  faceField = clamp(faceField * uWaveFade, 0.0, 1.0);

  // Wind chop: analytic wave slopes plus one noise derivative layer.
  vec2 chopGrad = vec2(0.0);
  chopGrad += vec2(1.7, 2.4) * cos(dot(vWorld.xz, vec2(1.7, 2.4)) - uTime * 3.1) * 0.11;
  chopGrad += vec2(-2.3, 1.9) * cos(dot(vWorld.xz, vec2(-2.3, 1.9)) - uTime * 3.7) * 0.085;
  chopGrad += vec2(3.6, -2.9) * cos(dot(vWorld.xz, vec2(3.6, -2.9)) - uTime * 4.6) * 0.05;
  chopGrad += vec2(-4.8, -4.1) * cos(dot(vWorld.xz, vec2(-4.8, -4.1)) + uTime * 5.3) * 0.035;
  vec2 chopUv = vWorld.xz * vec2(2.6, 3.9) + vec2(uTime * 1.3, -uTime * 1.8);
  float c0 = noise2(chopUv);
  float cx = noise2(chopUv + vec2(0.15, 0.0)) - c0;
  float cz = noise2(chopUv + vec2(0.0, 0.15)) - c0;
  chopGrad += vec2(cx, cz) * 7.5;
  float chopFade = 1.0 - smoothstep(65.0, 210.0, vViewDist);
  vec3 n = normalize(nGeo + vec3(chopGrad.x, 0.0, chopGrad.y) * 2.1 * chopFade);

  float sunHigh = smoothstep(0.06, 0.55, uSunDir.y);
  float goldWarmth = 1.0 - smoothstep(0.08, 0.45, uSunDir.y);
  vec3 deepTone = uSeaDeep * mix(vec3(0.22, 0.4, 0.38), vec3(0.28, 0.52, 0.46), sunHigh);
  vec3 shallowTone = uSeaShallow * mix(vec3(0.2, 0.32, 0.32), vec3(0.3, 0.6, 0.56), sunHigh);
  float crestLift = smoothstep(-0.3, 2.2, vHeight);
  float facetLight = clamp(dot(n, normalize(vec3(-0.45, 0.62, 0.64))), 0.0, 1.0);
  float toneMix = clamp(crestLift * 0.22 + (facetLight - 0.68) * 0.95, 0.0, 0.46);
  vec3 col = mix(deepTone, shallowTone, toneMix);

  float fineNoise = noise2(vWorld.xz * 5.2 + vec2(uTime * 0.7, -uTime * 1.4));

  // Dark shore-facing face band: dark trough-to-lip gradient with faint rake
  // streaks so the swell reads as a 3D wave face, not a flat stripe.
  float slopeFace = smoothstep(0.05, 0.38, nGeo.z);
  float faceMask = clamp(faceField * (0.85 + 0.35 * slopeFace), 0.0, 1.0);
  float faceBlend = smoothstep(0.08, 0.6, faceMask);
  float faceLift = smoothstep(0.2, 2.4, vHeight);
  vec3 faceDarkBase = uFaceDark * mix(vec3(0.2, 0.16, 0.17), vec3(0.24, 0.2, 0.2), sunHigh);
  vec3 faceLipTint = uFaceDark * mix(vec3(0.42, 0.48, 0.5), vec3(0.5, 0.58, 0.55), sunHigh);
  vec3 faceTone = mix(faceDarkBase, faceLipTint, faceLift * 0.85);
  col = mix(col, faceTone, faceBlend * 0.95);
  float faceStreak = sin(vWorld.x * 1.65 + c0 * 4.0 + sin(vWorld.z * 0.35) * 1.4) * 0.5 + 0.5;
  col = mix(col, faceLipTint * 1.25, smoothstep(0.65, 1.0, faceStreak) * faceBlend * 0.08);

  // Restrained grazing reflection keeps open water deep teal instead of cream.
  float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 5.0);
  float reflectionAmt = min(fresnel, 0.4) * 0.1 * smoothstep(18.0, 120.0, vViewDist) * (1.0 - faceBlend * 0.85);
  vec3 reflectionSky = uSkyHorizon * vec3(0.24, 0.38, 0.44);
  col = mix(col, reflectionSky, clamp(reflectionAmt, 0.0, 0.045));

  // Foam mass behind the peel front: dense aerated whitewater in the young core,
  // eroding into open lace in the 15-25m outer decay. Zero ahead of the front.
  vec2 foamUv = vWorld.xz * vec2(1.35, 2.3) + vec2(uTime * 0.25, uTime * 1.1);
  float nA = noise2(foamUv);
  float nB = noise2(foamUv * 2.7 + vec2(4.1, -2.3 - uTime * 0.5));
  float pattern = clamp(((nA * 0.62 + nB * 0.38) - 0.5) * 3.2 + 0.5, 0.0, 1.0);
  float fineN = clamp((noise2(vWorld.xz * 8.5 + vec2(uTime * 0.8, -uTime * 0.9)) - 0.5) * 2.8 + 0.5, 0.0, 1.0);
  pattern = pattern * 0.78 + fineN * 0.22;
  float coverage = clamp(foamField, 0.0, 1.0);
  float edge = mix(0.82, 0.18, coverage);
  float lace = smoothstep(edge - 0.08, edge + 0.08, pattern) * smoothstep(0.025, 0.08, foamField);
  float dense = smoothstep(0.22, 0.5, foamField);
  float foamAlpha = clamp(max(lace * 0.94, dense * 0.97) * (0.88 + 0.12 * pattern), 0.0, 0.97);
  vec3 foamTone = mix(uFoam * vec3(0.78, 0.86, 0.89), uFoam, smoothstep(0.2, 0.75, pattern));
  col = mix(col, foamTone, foamAlpha);

  // Bright crest line on clean unbroken face (foam behind front has no fake line).
  float lipNoise = 0.91 + 0.09 * fineNoise;
  col = mix(col, uFoam, clamp(cleanLipField * lipNoise, 0.0, 0.97));

  // Intersection foam where the sea meets the board waterline: 2.34m long
  // along z, half-width 0.28m, broken into drifting patches (subtle, readable).
  float straightHalf = 1.17 - 0.28;
  vec2 boardQ = vec2(vWorld.x, max(abs(vWorld.z) - straightHalf, 0.0));
  float boardSdf = length(boardQ) - 0.28;
  float ringBand = smoothstep(-0.012, 0.016, boardSdf) * (1.0 - smoothstep(0.028, 0.095, boardSdf));
  float ringNoise = noise2(vWorld.xz * 34.0 + vec2(uTime * 0.6, -uTime * 0.8)) * 0.65 +
    noise2(vWorld.xz * 62.0 - vec2(uTime * 0.9, uTime * 0.5)) * 0.35;
  float ringPatches = smoothstep(0.45, 0.72, ringNoise);
  float waterlineFoam = ringBand * ringPatches * 0.42 * (1.0 - foamAlpha);
  col = mix(col, uFoam, waterlineFoam);

  // Hand waterline contact foam and pull wake: irregular flat-colour froth patches
  // with lacy bubble holes and a brighter churned core where palms, wrists and
  // fingers pierce the surface or pull back beneath it.
  for (int hIdx = 0; hIdx < 20; hIdx++) {
    vec4 hs = uHandSplash[hIdx];
    if (hs.w > 0.01) {
      float dHand = length(vWorld.xz - hs.xy);
      float splashNoise = noise2(vWorld.xz * 85.0 + vec2(uTime * 1.9, -uTime * 1.6)) * 0.62 +
        noise2(vWorld.xz * 190.0 - vec2(uTime * 2.5, uTime * 2.1)) * 0.38;
      float rad = hs.z * (0.88 + 0.3 * splashNoise);
      float outer = 1.0 - smoothstep(rad * 0.45, rad, dHand);
      float lacy = smoothstep(0.32, 0.68, splashNoise);
      float core = 1.0 - smoothstep(0.0, rad * 0.5, dHand);
      float alpha = outer * (0.58 + 0.28 * lacy + 0.22 * core) * hs.w;
      col = mix(col, uFoam, clamp(alpha, 0.0, 0.95));
    }
  }

  // Finite-facet sun glints with a minimum screen footprint so they stay crisp
  // points instead of subpixel dust; warm gold in low sun, suppressed on foam.
  vec3 sunDir = normalize(uSunDir);
  float facetScale = 14.0;
  float facetSize = 1.0 / facetScale;
  vec2 facetCell = floor(vWorld.xz * facetScale);
  vec2 facetLocal = fract(vWorld.xz * facetScale) - 0.5;
  float r1 = hash21(facetCell + vec2(3.1, 11.7));
  float r2 = hash21(facetCell + vec2(17.3, 5.9));
  float r3 = hash21(facetCell + vec2(41.7, 29.3));
  vec3 facetN = normalize(n + vec3((r1 - 0.5) * 2.4, 0.2, (r2 - 0.5) * 2.4));
  vec3 refl = reflect(-viewDir, facetN);
  float sunRefl = max(dot(refl, sunDir), 0.0);
  float viewTilt = max(abs(viewDir.y) * 2.2, 0.16);
  vec2 facetMetric = vec2(facetLocal.x, facetLocal.y * viewTilt);
  float pxWorld = vViewDist * 0.0019;
  float minRadiusCell = min(max(0.085, pxWorld * 1.4 / facetSize), 0.24);
  float pointShape = 1.0 - smoothstep(minRadiusCell * 0.35, minRadiusCell, length(facetMetric));
  float alive = smoothstep(0.25, 0.95, sin(uTime * 6.0 + r3 * 62.8) * 0.5 + 0.5);
  float facetGlint = (pow(sunRefl, 200.0) * 2.8 + pow(sunRefl, 60.0) * 0.14) * pointShape * alive;

  float ndh = max(dot(n, normalize(sunDir + viewDir)), 0.0);
  float tightSpec = pow(ndh, 280.0) * 0.9;
  float footprintFade = 1.0 - smoothstep(45.0, 170.0, vViewDist);
  float nearFade = smoothstep(1.0, 2.8, vViewDist);
  float microTwinkle = smoothstep(0.58, 0.96, sin(uTime * 3.7 + r2 * 39.0 + r1 * 17.0) * 0.5 + 0.5);
  float microSpark = pointShape * microTwinkle * step(mix(0.76, 0.58, goldWarmth), r3) * mix(0.75, 1.15, goldWarmth);
  float glint = (facetGlint * footprintFade + tightSpec + microSpark * nearFade) * nearFade * uGlitterStrength;
  float geoSlope = smoothstep(0.04, 0.15, abs(nGeo.z));
  float glintAmount = clamp(glint, 0.0, 0.9) * (1.0 - clamp(foamAlpha + waterlineFoam, 0.0, 1.0)) * (1.0 - faceBlend * 0.88) * (1.0 - geoSlope * 0.9);
  vec3 goldLinear = mix(vec3(1.0, 0.38, 0.03), uGlitter * vec3(0.8, 0.46, 0.12), 0.18);
  vec3 glintColor = mix(uGlitter, goldLinear, goldWarmth * 0.95);
  col = mix(col, glintColor, glintAmount);

  // Distant horizon haze only, kept darker than the sky so no cream horizon sheet.
  float fog = smoothstep(150.0, 340.0, vViewDist) * 0.4;
  vec3 fogTone = min(uSkyHorizon * vec3(0.32, 0.46, 0.5), vec3(0.22, 0.32, 0.36));
  col = mix(col, fogTone, fog);

  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`;

const skyVertex = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}
`;

const skyFragment = /* glsl */ `
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform vec3 uGlitter;
uniform vec3 uSunDir;
uniform float uSunElevation;
uniform float uStarAlpha;
uniform float uTime;
varying vec3 vDir;

float starHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  vec3 d = normalize(vDir);
  float h = clamp(d.y, 0.0, 1.0);
  float gradient = pow(h, 0.58);
  vec3 col = mix(uSkyHorizon, uSkyTop, gradient);

  float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
  float glow = pow(sunDot, 28.0) * 0.16 + pow(sunDot, 220.0) * 0.32;
  float disc = smoothstep(0.99935, 0.99965, sunDot);
  float sunVisible = smoothstep(-0.06, 0.08, uSunElevation);
  col += uGlitter * glow * sunVisible;
  col = mix(col, uGlitter, disc * sunVisible);

  if (uStarAlpha > 0.001 && d.y > 0.015) {
    vec3 cell = floor(d * 420.0);
    float r = starHash(cell);
    vec3 local = fract(d * 420.0) - 0.5;
    float point = smoothstep(0.16, 0.02, length(local));
    float star = step(0.994, r) * point;
    float twinkle = 0.78 + 0.22 * sin(uTime * 1.4 + r * 90.0);
    col += uGlitter * star * uStarAlpha * twinkle * smoothstep(0.015, 0.18, d.y);
  }
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`;

function colorFromRgb(rgb: readonly [number, number, number]): THREE.Color {
  return new THREE.Color(rgb[0], rgb[1], rgb[2]);
}

function makeDeckTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 1024;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#f7f5ef";
    ctx.fillRect(0, 0, 256, 1024);
    // Thin centre stringer.
    ctx.fillStyle = "#c9a877";
    ctx.fillRect(126, 12, 3, 1000);
    // Pinline following the outline, inset from the rail.
    ctx.strokeStyle = "rgba(40,44,48,0.55)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(128, 18);
    ctx.bezierCurveTo(205, 40, 232, 190, 230, 430);
    ctx.bezierCurveTo(228, 700, 205, 920, 168, 1002);
    ctx.quadraticCurveTo(128, 1014, 88, 1002);
    ctx.bezierCurveTo(51, 920, 28, 700, 26, 430);
    ctx.bezierCurveTo(24, 190, 51, 40, 128, 18);
    ctx.stroke();
    // Large swirl + wordmark on the forward deck (canvas top is the nose).
    ctx.strokeStyle = "rgba(30,38,44,0.9)";
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(128, 210, 38, 0.4, Math.PI * 1.75);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(128, 210, 19, Math.PI * 0.9, Math.PI * 2.4);
    ctx.stroke();
    ctx.fillStyle = "rgba(30,38,44,0.95)";
    ctx.font = "700 46px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("inwave", 128, 298);
    // Faint wax speckle.
    ctx.fillStyle = "rgba(90,100,105,0.07)";
    for (let i = 0; i < 1500; i++) ctx.fillRect(Math.random() * 256, Math.random() * 1024, 2, 2);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

// Locomotion modes reserved for P02's state machine; arms consume actual
// movement state (speed, acceleration, turn rate, effort), never raw input.
export type SurferMovementMode = "LINEUP" | "POSITIONING" | "TURNING" | "PADDLE" | "TAKEOFF" | "RIDING";

export interface SurferMovementState {
  mode: SurferMovementMode;
  speed: number; // actual forward speed, m/s (movement layer output)
  acceleration: number; // actual forward acceleration, m/s^2
  turnRate: number; // signed yaw rate, rad/s (+ right, - left)
  effort: number; // paddling effort 0..1.5
  popUp: number; // 0..1 reserved for pop-up / takeoff blending (P02/P03)
}

// Camera sits ~0.55m ahead of z=0 and ~0.58m above mean water. A coarse
// origin-centred grid puts rows behind the camera and builds huge triangles
// across the near plane, punching holes to the sky. Concentrate resolution in
// the visible water ahead of the board and stretch gradually to the horizon.
function createSeaGeometry(nx = 176, nz = 280): THREE.BufferGeometry {
  const positions = new Float32Array((nx + 1) * (nz + 1) * 3);
  const indices = new Uint16Array(nx * nz * 6);
  let p = 0;
  for (let j = 0; j <= nz; j++) {
    const tz = j / nz;
    const z = 0.18 - Math.pow(tz, 1.75) * 330;
    for (let i = 0; i <= nx; i++) {
      const u = (i / nx) * 2 - 1;
      const x = Math.sign(u) * Math.pow(Math.abs(u), 2.25) * 260;
      positions[p++] = x;
      positions[p++] = 0;
      positions[p++] = z;
    }
  }
  let k = 0;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      const b = a + 1;
      const c = a + (nx + 1);
      const d = c + 1;
      indices[k++] = a; indices[k++] = b; indices[k++] = c;
      indices[k++] = b; indices[k++] = d; indices[k++] = c;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  return geometry;
}

export function createScene(canvas: HTMLCanvasElement, params: Params) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: "high-performance",
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, params.dprCap));
  renderer.setClearColor(0x062a3a, 1);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(68, 1, 0.05, 1100);

  const waveVectors: THREE.Vector4[] = [];
  const waveMeta: THREE.Vector4[] = [];
  for (let i = 0; i < MAX_WAVES; i++) {
    waveVectors.push(new THREE.Vector4());
    waveMeta.push(new THREE.Vector4());
  }

  const handSplashUniform = Array.from({ length: 20 }, () => new THREE.Vector4());
  const seaUniforms = {
    uTime: { value: 0 },
    uHandSplash: { value: handSplashUniform },
    uWaveFade: { value: 0 },
    uWaveCount: { value: 0 },
    uWaves: { value: waveVectors },
    uWaveMeta: { value: waveMeta },
    uHeave: { value: params.seaHeave },
    uSeaDeep: { value: new THREE.Color(0x062a3a) },
    uSeaShallow: { value: new THREE.Color(0x0e7a8a) },
    uFaceDark: { value: new THREE.Color(0x031c28) },
    uFoam: { value: new THREE.Color(0xf0f2e8) },
    uGlitter: { value: new THREE.Color(0xfff3cf) },
    uSkyHorizon: { value: new THREE.Color(0x4c9da4) },
    uSunDir: { value: new THREE.Vector3(0.3, 0.6, -0.7).normalize() },
    uGlitterStrength: { value: params.glitterStrength },
  };
  const seaGeometry = createSeaGeometry();
  const seaMaterial = new THREE.ShaderMaterial({
    uniforms: seaUniforms,
    vertexShader: seaVertex,
    fragmentShader: seaFragment,
    side: THREE.DoubleSide,
  });
  const sea = new THREE.Mesh(seaGeometry, seaMaterial);
  sea.frustumCulled = false;
  scene.add(sea);

  const skyUniforms = {
    uSkyTop: { value: new THREE.Color() },
    uSkyHorizon: { value: new THREE.Color() },
    uGlitter: { value: new THREE.Color() },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunElevation: { value: 0.5 },
    uStarAlpha: { value: 0 },
    uTime: { value: 0 },
  };
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(700, 32, 20),
    new THREE.ShaderMaterial({
      uniforms: skyUniforms,
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      side: THREE.BackSide,
      depthWrite: false,
    }),
  );
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  scene.add(sky);

  const sunLight = new THREE.DirectionalLight(0xfff2d2, 1.6);
  sunLight.position.set(20, 40, -30);
  scene.add(sunLight);
  const hemiLight = new THREE.HemisphereLight(0x9dd9dc, 0x063848, 1.5);
  scene.add(hemiLight);

  const boardGroup = new THREE.Group();
  scene.add(boardGroup);

  const halfW = 0.275; // 7'8" funboard: 2.34m x 0.55m
  const halfL = 1.17;
  const shape = new THREE.Shape();
  // Outline from Wyatt's reference: full rounded nose, widest just
  // forward of middle, rails tapering to a rounded pin tail.
  shape.moveTo(0, halfL);
  shape.bezierCurveTo(halfW * 0.82, halfL * 0.985, halfW, halfL * 0.72, halfW, halfL * 0.3);
  shape.bezierCurveTo(halfW, -halfL * 0.25, halfW * 0.88, -halfL * 0.78, halfW * 0.55, -halfL * 0.985);
  shape.quadraticCurveTo(0, -halfL * 1.01, -halfW * 0.55, -halfL * 0.985);
  shape.bezierCurveTo(-halfW * 0.88, -halfL * 0.78, -halfW, -halfL * 0.25, -halfW, halfL * 0.3);
  shape.bezierCurveTo(-halfW, halfL * 0.72, -halfW * 0.82, halfL * 0.985, 0, halfL);

  const boardGeometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.055,
    bevelEnabled: true,
    bevelThickness: 0.016,
    bevelSize: 0.014,
    bevelSegments: 3,
    curveSegments: 36,
  });
  boardGeometry.rotateX(-Math.PI / 2); // nose (+y in shape) -> -z, forward
  // Nose rocker: tip curves up, tail nearly flat.
  const bpos = boardGeometry.attributes.position!;
  const buv = new Float32Array(bpos.count * 2);
  for (let i = 0; i < bpos.count; i++) {
    const z = bpos.getZ(i);
    const noseT = Math.max(0, (-z - halfL * 0.55) / (halfL * 0.45));
    bpos.setY(i, bpos.getY(i) + noseT * noseT * 0.055);
    buv[i * 2] = bpos.getX(i) / (halfW * 2) + 0.5;
    buv[i * 2 + 1] = -z / (halfL * 2) + 0.5;
  }
  boardGeometry.setAttribute("uv", new THREE.BufferAttribute(buv, 2));
  boardGeometry.computeVertexNormals();
  const boardMaterial = new THREE.MeshStandardMaterial({
    map: makeDeckTexture(),
    roughness: 0.42,
    metalness: 0,
  });
  const boardMesh = new THREE.Mesh(boardGeometry, boardMaterial);
  // Small deck clearance above boardGroup origin (camera also parents to
  // boardGroup, so framing is unchanged) prevents isolated chop triangles
  // from poking through the rail at low freeboard.
  boardMesh.position.y = 0.028;
  boardGroup.add(boardMesh);

  const outline = new THREE.LineSegments(
    new THREE.EdgesGeometry(boardGeometry, 26),
    new THREE.LineBasicMaterial({ color: 0x062a3a, transparent: true, opacity: 0.72 }),
  );
  outline.position.y = 0.028;
  boardGroup.add(outline);

  const contactShadowGeometry = new THREE.CircleGeometry(0.48, 36);
  contactShadowGeometry.rotateX(-Math.PI / 2);
  contactShadowGeometry.scale(1, 1, 2.6);
  const contactShadow = new THREE.Mesh(
    contactShadowGeometry,
    new THREE.MeshBasicMaterial({ color: 0x021820, transparent: true, opacity: 0.09, depthWrite: false }),
  );
  contactShadow.renderOrder = 1;
  scene.add(contactShadow);

  const finGeometry = new THREE.BufferGeometry();
  finGeometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(
      [-0.008, 0.02, 0.82, 0.008, 0.02, 0.82, 0, -0.18, 1.03, 0.008, 0.02, 0.82, -0.008, 0.02, 0.82, 0, -0.18, 1.03],
      3,
    ),
  );
  finGeometry.computeVertexNormals();
  const finMesh = new THREE.Mesh(
    finGeometry,
    new THREE.MeshLambertMaterial({ color: 0x0b3b4b, side: THREE.DoubleSide }),
  );
  boardGroup.add(finMesh);

  // Flat artistic 3-band cel shading in the scene's warm skin palette (matches quantised shader blocks).
  const toonRamp = new THREE.DataTexture(new Uint8Array([115, 190, 255]), 3, 1, THREE.RedFormat);
  toonRamp.minFilter = THREE.NearestFilter;
  toonRamp.magFilter = THREE.NearestFilter;
  toonRamp.generateMipmaps = false;
  toonRamp.needsUpdate = true;
  const skinMaterial = new THREE.MeshToonMaterial({ color: 0xc98f6c, gradientMap: toonRamp });
  const leftArm = createArm(-1, skinMaterial);
  const rightArm = createArm(1, skinMaterial);
  boardGroup.add(leftArm.group, rightArm.group);
  boardGroup.updateMatrixWorld(true);
  bindArm(leftArm, boardGroup);
  bindArm(rightArm, boardGroup);

  // Movement layer state for arms (movement-inertia spec: input -> target
  // movement state -> actual movement state -> posture/animation). P02 pushes
  // real locomotion state through setMovementState; until then an internal
  // inertia model drives smooth non-repeating paddle/glide variation.
  interface MovementDynamics {
    mode: SurferMovementMode;
    speed: number;
    acceleration: number;
    turnRate: number;
    effort: number;
    popUp: number;
    paddleBlend: number;
    strokePhase: number;
    armOffset: number;
    waterRefY: number;
  }
  const mov: MovementDynamics = {
    mode: "PADDLE",
    speed: 0.9,
    acceleration: 0,
    turnRate: 0,
    effort: 0.5,
    popUp: 0,
    paddleBlend: 1,
    strokePhase: 0.12,
    armOffset: 0.48,
    waterRefY: 0.02,
  };
  let externalMovement: Partial<SurferMovementState> | null = null;

  const stepMovement = (dt: number, now: number): void => {
    if (dt <= 0) return;
    const subSteps = Math.max(1, Math.ceil(dt / (1 / 60)));
    const h = dt / subSteps;
    for (let i = 0; i < subSteps; i++) {
      const targetTurn = externalMovement?.turnRate ?? 0;
      const targetMode: SurferMovementMode = externalMovement?.mode ??
        (Math.abs(targetTurn) > 0.25 ? "TURNING" : "PADDLE");
      // Mode-specific fallback targets when P02 does not supply a field. All
      // are followed through exponential lags so transitions never snap.
      const modeEffortDefault = targetMode === "LINEUP" ? 0.02
        : targetMode === "POSITIONING" ? 0.2
        : targetMode === "RIDING" ? 0.05
        : targetMode === "TAKEOFF" ? 0.85
        : targetMode === "TURNING" ? 0.42 + Math.min(0.3, Math.abs(targetTurn) * 0.2)
        : (0.46 + 0.2 * Math.sin(now * 0.23) + 0.12 * Math.sin(now * 0.371 + 1.7));
      const targetEffort = externalMovement?.effort ?? modeEffortDefault;
      const targetPopUp = externalMovement?.popUp ?? (targetMode === "TAKEOFF" ? 0.85 : targetMode === "RIDING" ? 1 : 0);

      // Effort rises with moderate lag and releases with slower inertia; turning
      // and pop-up blend smoothly from current state (never snap or reset).
      const effortTau = targetEffort > mov.effort ? 0.85 : 1.6;
      mov.effort += (targetEffort - mov.effort) * (1 - Math.exp(-h / effortTau));
      mov.turnRate += (targetTurn - mov.turnRate) * (1 - Math.exp(-h / 0.7));
      mov.popUp += (targetPopUp - mov.popUp) * (1 - Math.exp(-h / 0.4));
      mov.mode = targetMode;

      // Progressive acceleration, natural coasting deceleration.
      const targetSpeed = externalMovement?.speed ?? (targetMode === 'LINEUP' ? 0.08 : 0.3 + 1.25 * Math.max(0, mov.effort) * (1 - mov.popUp * 0.5));
      const speedTau = targetSpeed > mov.speed ? 1.5 : 3.1;
      const prevSpeed = mov.speed;
      mov.speed += (targetSpeed - mov.speed) * (1 - Math.exp(-h / speedTau));
      const instAccel = (mov.speed - prevSpeed) / h;
      mov.acceleration += (instAccel - mov.acceleration) * (1 - Math.exp(-h * 4));

      // Blend between resting glide posture and paddling stroke with inertia.
      const eNorm = THREE.MathUtils.clamp(mov.effort / 1.1, 0, 1.5);
      const blendTarget = THREE.MathUtils.smoothstep(eNorm, 0.05, 0.32);
      mov.paddleBlend += (blendTarget - mov.paddleBlend) * (1 - Math.exp(-h / 0.9));

      // Phase integrates a movement-dependent rate (no fixed-period loop).
      const freq = (0.24 + 0.2 * eNorm + 0.05 * mov.speed) * (0.22 + 0.78 * mov.paddleBlend);
      mov.strokePhase += h * freq;

      // Inter-arm timing shifts subtly with turn effort and slow drift.
      const offsetTarget = 0.48 - 0.09 * Math.tanh(mov.turnRate * 1.6) + 0.016 * Math.sin(now * 0.41);
      mov.armOffset += (offsetTarget - mov.armOffset) * (1 - Math.exp(-h / 1.3));
    }
  };

  let board: BoardState = initialBoardState();
  let lastT: number | null = null;
  let smoothedT = 0;

  function resize(): void {
    const width = Math.max(1, canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, canvas.clientHeight || window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, params.dprCap));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    if (camera.userData.baseFov === undefined) camera.userData.baseFov = camera.fov;
    camera.fov = camera.aspect < 1 ? 80 : camera.userData.baseFov;
    camera.updateProjectionMatrix();
  }

  return {
    // Reserved interface for P02 locomotion: pass actual movement state to
    // drive arm posture/stroke, or pass null to return to internal M1 dynamics.
    setMovementState(state: Partial<SurferMovementState> | null): void {
      externalMovement = state ? { ...state } : null;
    },
    getStrokePhase(): number {
      return mov.strokePhase;
    },
    update(t: number, palette: Palette, field: WaveField, currentParams: Params, waveFade: number, skipRender = false): void {
      if (canvas.width !== Math.floor(canvas.clientWidth * renderer.getPixelRatio()) ||
          canvas.height !== Math.floor(canvas.clientHeight * renderer.getPixelRatio())) {
        resize();
      }

      const dt = lastT === null ? 1 / 60 : Math.min(Math.max(t - lastT, 0), 0.5);
      lastT = t;
      smoothedT += (t - smoothedT) * (lastT === null ? 1 : Math.min(1, dt * 4));

      const sunElevation = palette.sunElevation;
      const sunAzimuth = 0.52;
      const horizontal = Math.cos(sunElevation);
      const sunDir = tmpA.set(
        Math.sin(sunAzimuth) * horizontal,
        Math.sin(sunElevation),
        -Math.cos(sunAzimuth) * horizontal,
      ).normalize();
      if (sunDir.y < -0.1) sunDir.set(0.2, 0.45, -0.85).normalize();

      skyUniforms.uSkyTop.value.copy(colorFromRgb(palette.skyTop));
      skyUniforms.uSkyHorizon.value.copy(colorFromRgb(palette.skyHorizon));
      skyUniforms.uGlitter.value.copy(colorFromRgb(palette.glitter));
      skyUniforms.uSunDir.value.copy(sunDir);
      skyUniforms.uSunElevation.value = sunElevation;
      skyUniforms.uStarAlpha.value = palette.starAlpha;
      skyUniforms.uTime.value = t;

      seaUniforms.uTime.value = t;
      seaUniforms.uWaveFade.value = waveFade;
      seaUniforms.uHeave.value = currentParams.seaHeave;
      seaUniforms.uGlitterStrength.value = currentParams.glitterStrength;
      seaUniforms.uSeaDeep.value.copy(colorFromRgb(palette.seaDeep));
      seaUniforms.uSeaShallow.value.copy(colorFromRgb(palette.seaShallow));
      seaUniforms.uFaceDark.value.copy(colorFromRgb(palette.faceDark));
      seaUniforms.uFoam.value.copy(colorFromRgb(palette.foam));
      seaUniforms.uGlitter.value.copy(colorFromRgb(palette.glitter));
      seaUniforms.uSkyHorizon.value.copy(colorFromRgb(palette.skyHorizon));
      seaUniforms.uSunDir.value.copy(sunDir);

      // Upload waves whose crests can contribute to visible water or near-board buoyancy.
      const waves = field.wavesAt(t).filter((w) => {
        const crestZ = waveSpeedForShader(w.period) * (t - w.arrival);
        return crestZ >= -170 && crestZ <= 50;
      }).slice(0, MAX_WAVES);
      seaUniforms.uWaveCount.value = waves.length;
      for (let i = 0; i < waves.length; i++) {
        const w = waves[i]!;
        waveVectors[i]!.set(w.arrival, w.height, w.period, w.peelAngle);
        const peelSign = currentParams.peelDir >= 0 ? 1 : -1;
        const frontX = peelFrontX(w, t, peelSign);
        waveMeta[i]!.set(w.peakX, frontX, peelSign, waveSpeedForShader(w.period));
      }

      const heightAt = (x: number, z: number, atTime = t): number =>
        seaHeight(x, z, atTime, currentParams.seaHeave) + field.sample(x, z, atTime).height * waveFade;
      if (dt > 0) {
        const subSteps = Math.max(1, Math.ceil(dt * 60));
        const subDt = dt / subSteps;
        for (let i = 0; i < subSteps; i++) {
          const subTime = t - dt + subDt * (i + 1);
          board = stepBoard(board, (x, z) => heightAt(x, z, subTime), subDt);
        }
      }
      boardGroup.position.set(0, board.heave, 0);
      boardGroup.rotation.set(board.pitch, 0, board.roll, "XYZ");
      contactShadow.position.set(0, heightAt(0, 0) + 0.008, 0);

      boardGroup.updateMatrixWorld(true);
      const portrait = camera.aspect < 1;
      const camLocal = new THREE.Vector3(0, (portrait ? 0.72 : 0.58) + Math.sin(t * 0.7) * 0.012, portrait ? 0.7 : 0.55);
      camera.position.copy(boardGroup.localToWorld(camLocal));
      const lookLocal = new THREE.Vector3(Math.sin(t * 0.09) * 0.4, portrait ? -2.2 : -1.4, -14);
      const lookAt = boardGroup.localToWorld(lookLocal);
      camera.up.set(0, 1, 0);
      camera.lookAt(lookAt);
      camera.rotateZ(-board.roll * 0.38);
      camera.updateMatrixWorld(true);

      stepMovement(dt, t);
      const armTempWorld = new THREE.Vector3();
      const crossTmp = new THREE.Vector3();
      // Smoothed, bounded board-local waterline reference for wrist targets.
      armTempWorld.set(0, 0, -0.2).applyMatrix4(boardGroup.matrixWorld);
      armTempWorld.y = heightAt(armTempWorld.x, armTempWorld.z, t);
      const rawRefLocalY = boardGroup.worldToLocal(armTempWorld).y;
      const targetRefLocalY = THREE.MathUtils.clamp(rawRefLocalY, -0.025, 0.055);
      if (dt > 0) mov.waterRefY += (targetRefLocalY - mov.waterRefY) * (1 - Math.exp(-dt / 0.45));
      const waterAt = (x: number, z: number): number => heightAt(x, z, t);
      const widthScale = camera.aspect < 1 ? 0.78 : 1;
      const eNorm = THREE.MathUtils.clamp(mov.effort / 1.1, 0, 1.5);
      // Smooth periodic time-warp shifts pull/recovery duty continuously with
      // effort while keeping phase velocity positive and C1-continuous.
      const warpA = THREE.MathUtils.clamp(0.16 - 0.12 * eNorm, -0.12, 0.2);
      const accelReach = THREE.MathUtils.clamp(mov.acceleration * 0.12, -0.04, 0.05);
      const cycleParams = new Array<number>(10).fill(0);

      for (let idx = 0; idx < 2; idx++) {
        const rig = idx === 0 ? leftArm : rightArm;
        const rawU = mov.strokePhase + (rig.side > 0 ? mov.armOffset : 0);
        const u = rawU - (warpA * Math.sin(rawU * Math.PI * 2)) / (Math.PI * 2);
        sampleArmCycle(u, mov.paddleBlend, cycleParams);
        // Harder acceleration lengthens forward reach smoothly around the catch.
        const reachWindow = Math.max(0, 1 - cycleParams[8]! * 2.5);
        cycleParams[1]! -= accelReach * reachWindow;
        poseArmAndHand(rig, cycleParams, mov.turnRate, widthScale, mov.popUp, mov.waterRefY, waterAt, dt, boardGroup);

        // Foam slots: 4 finger waterline puffs + 1 palm boil + 5 wake trail patches.
        const base = idx * 10;
        for (let k = 0; k < 4; k++) {
          const slot = handSplashUniform[base + k]!;
          const tip = rig.fingerTipWorld[k]!;
          const tipDepth = waterAt(tip.x, tip.z) - tip.y;
          // Foam sits exactly where each finger shaft pierces the water surface.
          if (tipDepth > 0.004 && fingerCrossingWorld(rig.fingerBaseWorld[k]!, tip, waterAt, crossTmp)) {
            const radius = 0.033 + (k % 2) * 0.004 + Math.min(0.01, tipDepth * 0.1);
            const alpha = THREE.MathUtils.clamp(0.92 + tipDepth * 2, 0.92, 1.0);
            slot.set(crossTmp.x, crossTmp.z, radius, alpha);
          } else if (fingerCrossingWorld(rig.fingerBaseWorld[k]!, tip, waterAt, crossTmp)) {
            // Just-exiting fingertip leaves a small residual froth ring on the meniscus.
            slot.set(crossTmp.x, crossTmp.z, 0.026, 0.5);
          } else {
            slot.set(0, 0, 0.01, 0);
          }
        }
        // Subtle palm boil at the waterline under the heel of the hand.
        handSplashUniform[base + 4]!.set(rig.palmFoam.x, rig.palmFoam.z, 0.046, rig.palmFoam.strength * 0.38);
        for (let j = 0; j < 5; j++) {
          const tr = rig.trail[j]!;
          const slot = handSplashUniform[base + 5 + j]!;
          if (tr.age < 1.1 && tr.strength > 0.01) {
            const alpha = tr.strength * 0.4 * Math.exp(-tr.age * 3.0);
            slot.set(tr.x, tr.z, 0.038 + tr.age * 0.035, alpha);
          } else {
            slot.set(0, 0, 0.01, 0);
          }
        }
      }

      sky.position.copy(camera.position);
      sunLight.position.copy(camera.position).addScaledVector(sunDir, 60);
      sunLight.intensity = 0.35 + Math.max(0, Math.sin(sunElevation)) * 1.9;
      sunLight.color.copy(colorFromRgb(palette.glitter));
      hemiLight.color.copy(colorFromRgb(palette.skyHorizon));
      hemiLight.groundColor.copy(colorFromRgb(palette.seaDeep));
      hemiLight.intensity = palette.starAlpha > 0.3 ? 1.05 : 1.45;

      if (!skipRender) renderer.render(scene, camera);
    },
  };
}
