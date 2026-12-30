
import * as THREE from "three";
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
const UP = new THREE.Vector3(0, 1, 0);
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
      float splashNoise = noise2(vWorld.xz * 46.0 + vec2(uTime * 1.6, -uTime * 1.3)) * 0.62 +
        noise2(vWorld.xz * 108.0 - vec2(uTime * 2.2, uTime * 1.7)) * 0.38;
      float rad = hs.z * (0.9 + 0.28 * splashNoise);
      float outer = 1.0 - smoothstep(rad * 0.52, rad, dHand);
      float lacy = smoothstep(0.22, 0.62, splashNoise);
      float core = 1.0 - smoothstep(0.0, rad * 0.52, dHand);
      float alpha = outer * (0.34 + 0.5 * lacy + 0.42 * core) * hs.w;
      col = mix(col, uFoam, clamp(alpha, 0.0, 0.93) * (1.0 - foamAlpha * 0.6));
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

interface SegmentBone {
  stem: THREE.Mesh;
  capA: THREE.Mesh;
  capB: THREE.Mesh;
}

interface TrailPoint {
  x: number;
  z: number;
  age: number;
  strength: number;
}

interface ArmRig {
  side: number; // -1 left, +1 right
  shoulder: THREE.Vector3;
  upper: THREE.Mesh;
  fore: THREE.Mesh;
  shoulderJoint: THREE.Mesh;
  elbowJoint: THREE.Mesh;
  wristJoint: THREE.Mesh;
  hand: THREE.Group;
  palm: THREE.Mesh;
  fingers: SegmentBone[]; // 8 bones: proximal/distal pairs for 4 fingers
  fingerBaseLocal: THREE.Vector3[];
  fingerBaseWorld: THREE.Vector3[];
  fingerTipWorld: THREE.Vector3[];
  thumb: SegmentBone[];
  palmCenterWorld: THREE.Vector3;
  wristWorld: THREE.Vector3;
  trail: TrailPoint[];
  trailClock: number;
  entrySplash: number;
  prevTipAbove: number;
  palmFoam: { x: number; z: number; strength: number };
}

const X_AXIS = new THREE.Vector3(1, 0, 0);
const segDir = new THREE.Vector3();
const ikDir = new THREE.Vector3();
const ikPole = new THREE.Vector3();
const segTmp = new THREE.Vector3();
const boneTmpA = new THREE.Vector3();
const boneTmpB = new THREE.Vector3();
const unitLimbGeoUpper = new THREE.CylinderGeometry(0.8, 1, 1, 20, 1);
const unitLimbGeoFore = new THREE.CylinderGeometry(0.7, 1, 1, 20, 1);
const unitFingerGeo = new THREE.CylinderGeometry(0.86, 1, 1, 12, 1);
const unitDistalGeo = new THREE.CylinderGeometry(0.74, 0.88, 1, 12, 1);
const unitJointSphere = new THREE.SphereGeometry(1, 16, 12);

// Unit-height tapered cylinders keep limb thickness from stretching with
// segment length. Bottom sits at `a` and top at `b`.
function segmentMesh(material: THREE.Material, forearm: boolean): THREE.Mesh {
  const mesh = new THREE.Mesh(forearm ? unitLimbGeoFore : unitLimbGeoUpper, material);
  mesh.frustumCulled = false;
  return mesh;
}

function placeSegment(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, radius: number): void {
  const length = a.distanceTo(b);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  segDir.copy(b).sub(a).normalize();
  mesh.quaternion.setFromUnitVectors(UP, segDir);
  mesh.scale.set(radius, Math.max(length, 0.02), radius);
}

function makeJointSphere(material: THREE.Material, radius: number): THREE.Mesh {
  const m = new THREE.Mesh(unitJointSphere, material);
  m.scale.setScalar(radius);
  m.frustumCulled = false;
  return m;
}

function createSegmentBone(material: THREE.Material, distal: boolean): SegmentBone {
  return {
    stem: new THREE.Mesh(distal ? unitDistalGeo : unitFingerGeo, material),
    capA: new THREE.Mesh(unitJointSphere, material),
    capB: new THREE.Mesh(unitJointSphere, material),
  };
}

function addBoneToHand(hand: THREE.Group, bone: SegmentBone): void {
  for (const m of [bone.stem, bone.capA, bone.capB]) {
    m.frustumCulled = false;
    hand.add(m);
  }
}

function placeBoneLocal(bone: SegmentBone, a: THREE.Vector3, b: THREE.Vector3, rA: number, rB: number): void {
  const len = a.distanceTo(b);
  bone.stem.position.copy(a).add(b).multiplyScalar(0.5);
  segTmp.copy(b).sub(a).normalize();
  bone.stem.quaternion.setFromUnitVectors(UP, segTmp);
  // unitFingerGeo has bottom radius 1 and top ~0.86 (proximal) or 0.74 (distal).
  bone.stem.scale.set(rA, Math.max(len, 0.004), rA);
  bone.capA.position.copy(a);
  bone.capA.scale.setScalar(rA);
  bone.capB.position.copy(b);
  bone.capB.scale.setScalar(rB);
}

// Analytic two-bone IK with an anatomical pole target for the elbow direction.
function solveElbow(S: THREE.Vector3, W: THREE.Vector3, pole: THREE.Vector3, l1: number, l2: number, out: THREE.Vector3): THREE.Vector3 {
  ikDir.copy(W).sub(S);
  const rawLen = ikDir.length();
  const d = THREE.MathUtils.clamp(rawLen, Math.abs(l1 - l2) + 0.01, l1 + l2 - 0.004);
  ikDir.multiplyScalar(1 / Math.max(rawLen, 1e-6));
  const cosA = THREE.MathUtils.clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  ikPole.copy(pole).sub(S);
  ikPole.addScaledVector(ikDir, -ikPole.dot(ikDir));
  if (ikPole.lengthSq() < 1e-8) ikPole.set(0, 1, 0).addScaledVector(ikDir, -ikDir.y);
  ikPole.normalize();
  return out.copy(S).addScaledVector(ikDir, l1 * cosA).addScaledVector(ikPole, l1 * sinA);
}

// Hand-local frame: origin at wrist joint, +Y toward knuckles/fingertips,
// +Z dorsal (back of hand), -Z palmar (palm face). Thumb sits on local
// `-rig.side * X` (inboard when palm faces down).
const crossTmpB = new THREE.Vector3();
const handBasisMat = new THREE.Matrix4();
const handX = new THREE.Vector3();
const handY = new THREE.Vector3();
const handZ = new THREE.Vector3();
const handZ0 = new THREE.Vector3();
const handDir2 = new THREE.Vector3();
const palmCenterLocal = new THREE.Vector3(0, 0.046, 0);

function makePalmGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-0.025, 0.002);
  s.bezierCurveTo(-0.029, 0.024, -0.038, 0.05, -0.041, 0.075);
  s.bezierCurveTo(-0.041, 0.087, -0.018, 0.091, 0.0, 0.091);
  s.bezierCurveTo(0.018, 0.091, 0.04, 0.086, 0.04, 0.074);
  s.bezierCurveTo(0.037, 0.05, 0.028, 0.024, 0.025, 0.002);
  s.quadraticCurveTo(0, -0.006, -0.025, 0.002);
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: 0.016,
    bevelEnabled: true,
    bevelThickness: 0.006,
    bevelSize: 0.005,
    bevelSegments: 4,
    curveSegments: 16,
  });
  geo.translate(0, 0, -0.008);
  const pos = geo.attributes.position!;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    pos.setZ(i, pos.getZ(i) - 0.9 * x * x);
  }
  geo.computeVertexNormals();
  return geo;
}

const sharedPalmGeo = { value: null as THREE.BufferGeometry | null };

function createArm(side: number, material: THREE.Material): ArmRig {
  const upper = segmentMesh(material, false);
  const fore = segmentMesh(material, true);
  const shoulderJoint = makeJointSphere(material, 0.04);
  const elbowJoint = makeJointSphere(material, 0.032);
  const wristJoint = makeJointSphere(material, 0.021);
  const hand = new THREE.Group();
  if (!sharedPalmGeo.value) sharedPalmGeo.value = makePalmGeometry();
  const palm = new THREE.Mesh(sharedPalmGeo.value, material);
  palm.frustumCulled = false;
  palm.position.set(0, -0.003, 0);
  palm.scale.set(1.06, 1.04, 1);
  hand.add(palm);

  const fingers: SegmentBone[] = [];
  for (let i = 0; i < 4; i++) {
    const prox = createSegmentBone(material, false);
    const dist = createSegmentBone(material, true);
    addBoneToHand(hand, prox);
    addBoneToHand(hand, dist);
    fingers.push(prox, dist);
  }
  const thumb: SegmentBone[] = [createSegmentBone(material, false), createSegmentBone(material, true)];
  for (const b of thumb) addBoneToHand(hand, b);

  const trail: TrailPoint[] = Array.from({ length: 5 }, () => ({ x: 0, z: 0, age: 99, strength: 0 }));
  return {
    side,
    shoulder: new THREE.Vector3(side * 0.245, 0.13, 0.14),
    upper,
    fore,
    shoulderJoint,
    elbowJoint,
    wristJoint,
    hand,
    palm,
    fingers,
    fingerBaseLocal: Array.from({ length: 4 }, () => new THREE.Vector3()),
    fingerBaseWorld: Array.from({ length: 4 }, () => new THREE.Vector3()),
    fingerTipWorld: Array.from({ length: 4 }, () => new THREE.Vector3()),
    thumb,
    palmCenterWorld: new THREE.Vector3(),
    wristWorld: new THREE.Vector3(),
    trail,
    trailClock: 0,
    entrySplash: 0,
    prevTipAbove: 0.1,
    palmFoam: { x: 0, z: 0, strength: 0 },
  };
}

function catmull(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

// Closed cycle knots for one arm (right side; mirrored by rig.side):
// [wx, wz, wAbove, poleAzDeg, poleElDeg, pitchDown, yawOutRad, roll, mcpCurl, pipCurl]
// wx is lateral wrist offset from board centreline, wz board-local z, wAbove wrist
// height relative to local water surface. poleAzDeg/poleElDeg aim the elbow pole
// relative to the shoulder (azimuth outboard from forward -z, elevation up).
// u = 0 is catch (fingertips piercing), knots 1..3 underwater pull and release,
// knots 4..7 the aerial recovery arc back to the catch.
const ARM_KEYS: readonly (readonly number[])[] = [
  [0.45, -0.272, 0.08, 34.0, 0.0, 0.8, 0.46, 0.06, 0.08, 0.12],
  [0.465, -0.258, 0.07, 34.5, -7.0, 0.92, 0.5, 0.1, 0.12, 0.16],
  [0.46, -0.238, 0.066, 38.5, -7.0, 0.94, 0.48, 0.18, 0.16, 0.22],
  [0.50, -0.236, 0.08, 45.5, -3.5, 0.88, 0.44, 0.22, 0.18, 0.26],
  [0.565, -0.222, 0.13, 55.0, 4.5, 0.56, 0.52, 0.14, 0.2, 0.28],
  [0.595, -0.196, 0.19, 59.5, 16.5, 0.5, 0.58, -0.04, 0.18, 0.24],
  [0.565, -0.22, 0.2, 53.0, 18.0, 0.52, 0.54, -0.02, 0.14, 0.2],
  [0.49, -0.262, 0.14, 41.5, 10.5, 0.68, 0.48, 0.04, 0.1, 0.16],
];

const REST_VALUES = [0.46, -0.25, 0.055, 42, 8, 0.68, 0.42, 0.1, 0.3, 0.4];

function sampleArmCycle(u: number, paddleBlend: number, out: number[]): void {
  const n = ARM_KEYS.length;
  const f = (((u % 1) + 1) % 1) * n;
  const i1 = Math.floor(f) % n;
  const t = f - Math.floor(f);
  const k0 = ARM_KEYS[(i1 - 1 + n) % n]!;
  const k1 = ARM_KEYS[i1]!;
  const k2 = ARM_KEYS[(i1 + 1) % n]!;
  const k3 = ARM_KEYS[(i1 + 2) % n]!;
  for (let k = 0; k < 10; k++) {
    const v = catmull(k0[k]!, k1[k]!, k2[k]!, k3[k]!, t);
    out[k] = REST_VALUES[k]! + (v - REST_VALUES[k]!) * paddleBlend;
  }
}

// Pose shoulder -> elbow (2-bone IK) -> wrist -> oriented hand -> articulated
// fingers and thumb in board-local space, then compute water contact foam.
function poseArmAndHand(
  rig: ArmRig,
  paramsArr: number[],
  paddleBlend: number,
  turnRate: number,
  widthScale: number,
  popUp: number,
  waterRefLocalY: number,
  waterY: (x: number, z: number) => number,
  dt: number,
): void {
  const wx = paramsArr[0]!;
  const wz = paramsArr[1]!;
  const wa = paramsArr[2]!;
  const pazDeg = paramsArr[3]!;
  const pelDeg = paramsArr[4]!;
  const pitch0 = paramsArr[5]!;
  const yawOut = paramsArr[6]!;
  const roll = paramsArr[7]!;
  const mcp = paramsArr[8]!;
  const pip = paramsArr[9]!;

  // Shoulder is anchored to the torso/board in board-local space just below the
  // camera's bottom frame edge, so upper arms always connect cleanly from
  // off-screen (never a floating ball on deck, never dragged off-screen by pitch).
  const turnSpread = THREE.MathUtils.clamp(turnRate * rig.side * 0.035, -0.045, 0.045);
  const shoulderLocal = new THREE.Vector3(rig.side * (0.24 * widthScale + turnSpread * 0.3), 0.18, 0.2);
  rig.shoulder.copy(shoulderLocal);

  // Wrists sit at `wa` above a smoothed, clamped board-local waterline reference
  // (computed in update). Exact world water height still drives submersion and
  // foam below, while this reference keeps stroke reach stable on steep waves.
  const wristZ = wz + popUp * 0.06;
  const wristAbove = wa + popUp * 0.11;
  const wristX = wx - popUp * 0.05;
  const wristLocal = new THREE.Vector3(rig.side * (wristX * widthScale + turnSpread * 0.5), waterRefLocalY + wristAbove, wristZ);
  // Pole direction relative to shoulder: azimuth measured outboard from -z,
  // elevation above horizontal. Independent of wave height at distant points.
  const paz = (pazDeg * Math.PI) / 180;
  const pel = (pelDeg * Math.PI) / 180;
  const poleLocal = shoulderLocal.clone().add(
    new THREE.Vector3(
      rig.side * Math.sin(paz) * Math.cos(pel),
      Math.sin(pel),
      -Math.cos(paz) * Math.cos(pel),
    ).multiplyScalar(0.5),
  );

  const l1 = 0.31;
  const l2 = 0.28;
  boneTmpB.copy(wristLocal).sub(shoulderLocal);
  const swDist = boneTmpB.length();
  if (swDist > l1 + l2 - 0.012) {
    wristLocal.copy(shoulderLocal).addScaledVector(boneTmpB, (l1 + l2 - 0.012) / swDist);
  }

  const elbowLocal = solveElbow(shoulderLocal, wristLocal, poleLocal, l1, l2, boneTmpA);
  placeSegment(rig.upper, shoulderLocal, elbowLocal, 0.04);
  placeSegment(rig.fore, elbowLocal, wristLocal, 0.03);
  rig.shoulderJoint.position.copy(shoulderLocal);
  rig.elbowJoint.position.copy(elbowLocal);
  rig.wristJoint.position.copy(wristLocal);

  // Wrist flexion kept inside natural range relative to forearm direction.
  const foreDir = wristLocal.clone().sub(elbowLocal).normalize();
  const forePitch = Math.asin(THREE.MathUtils.clamp(-foreDir.y, -1, 1));
  const pitch = THREE.MathUtils.clamp(pitch0, forePitch - 0.32, forePitch + 1.0);
  const yaw = yawOut + THREE.MathUtils.clamp(turnRate * 0.035, -0.06, 0.06);

  handY.set(rig.side * Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)).normalize();
  handZ0.copy(UP).addScaledVector(handY, -UP.dot(handY)).normalize();
  handZ.copy(handZ0).applyAxisAngle(handY, roll * rig.side);
  handX.crossVectors(handY, handZ).normalize();
  handZ.crossVectors(handX, handY).normalize();
  handBasisMat.makeBasis(handX, handY, handZ);

  rig.hand.position.copy(wristLocal);
  rig.hand.quaternion.setFromRotationMatrix(handBasisMat);

  // Four fingers: graduated lengths, narrow natural spacing, two-bone curl.
  const len1 = [0.041, 0.046, 0.043, 0.035];
  const len2 = [0.033, 0.037, 0.034, 0.028];
  const rA = [0.0092, 0.0096, 0.009, 0.0078];
  const rB = [0.0078, 0.0082, 0.0076, 0.0065];
  const baseY = [0.083, 0.088, 0.085, 0.077];
  const splayMag = [0.05, 0.016, 0.016, 0.055];
  for (let i = 0; i < 4; i++) {
    const thumbSign = -rig.side; // local X sign toward thumb side
    const xOff = thumbSign * [0.0285, 0.0095, -0.0095, -0.0275][i]!;
    const baseLocal = rig.fingerBaseLocal[i]!;
    baseLocal.set(xOff, baseY[i]!, -0.002);
    const sx = thumbSign * splayMag[i]!;
    const mcpA = mcp * [0.85, 1.0, 1.12, 1.25][i]!;
    const pipA = pip * [0.85, 1.0, 1.12, 1.2][i]!;
    segDir.set(sx, 1, 0).normalize().applyAxisAngle(X_AXIS, -mcpA);
    const jointLocal = baseLocal.clone().addScaledVector(segDir, len1[i]!);
    handDir2.set(sx, 1, 0).normalize().applyAxisAngle(X_AXIS, -(mcpA + pipA));
    const tipLocal = jointLocal.clone().addScaledVector(handDir2, len2[i]!);
    placeBoneLocal(rig.fingers[i * 2]!, baseLocal, jointLocal, rA[i]!, rA[i]! * 0.86);
    placeBoneLocal(rig.fingers[i * 2 + 1]!, jointLocal, tipLocal, rB[i]! * 1.06, rB[i]!);
    rig.fingerBaseWorld[i]!.copy(baseLocal).applyMatrix4(rig.hand.matrixWorld);
    rig.fingerTipWorld[i]!.copy(tipLocal).applyMatrix4(rig.hand.matrixWorld);
  }

  // Thumb: thenar base on radial edge, angled inboard-forward, relaxed curl.
  const thumbSign = -rig.side;
  const tCurl = mcp * 0.45;
  const tbLocal = new THREE.Vector3(thumbSign * 0.03, 0.022, -0.008);
  const td1 = new THREE.Vector3(thumbSign * (0.4 - tCurl * 0.25), 0.82, -0.2 - tCurl * 0.15).normalize();
  const tMidLocal = tbLocal.clone().addScaledVector(td1, 0.038);
  const td2 = new THREE.Vector3(thumbSign * (0.3 - tCurl * 0.2), 0.85, -0.24 - tCurl * 0.2).normalize();
  const tTipLocal = tMidLocal.clone().addScaledVector(td2, 0.03);
  placeBoneLocal(rig.thumb[0]!, tbLocal, tMidLocal, 0.0102, 0.0088);
  placeBoneLocal(rig.thumb[1]!, tMidLocal, tTipLocal, 0.009, 0.0075);

  rig.hand.updateMatrixWorld(true);
  rig.palmCenterWorld.copy(palmCenterLocal).applyMatrix4(rig.hand.matrixWorld);
  rig.wristWorld.copy(rig.hand.position).applyMatrix4(rig.hand.parent!.matrixWorld);

  // Waterline contact foam state + lingering pull-wake trail points.
  for (const tr of rig.trail) tr.age += dt;
  const palmAboveWorld = rig.palmCenterWorld.y - waterY(rig.palmCenterWorld.x, rig.palmCenterWorld.z);
  // Finger tips churn the surface even when the palm itself is still partly in air.
  let tipDepthSum = 0;
  for (const tip of rig.fingerTipWorld) {
    tipDepthSum += Math.max(0, waterY(tip.x, tip.z) - tip.y);
  }
  const churn = THREE.MathUtils.clamp(tipDepthSum / 0.24, 0, 1);
  const submersion = THREE.MathUtils.clamp(Math.max((-palmAboveWorld + 0.02) / 0.06, churn), 0, 1);

  // Entry splash fires on the first fingertip piercing the water surface.
  let minTipAbove = Infinity;
  for (const tip of rig.fingerTipWorld) {
    minTipAbove = Math.min(minTipAbove, tip.y - waterY(tip.x, tip.z));
  }
  if (dt > 0 && rig.prevTipAbove > 0 && minTipAbove <= 0) {
    rig.entrySplash = Math.min(1, rig.entrySplash + 0.9);
  }
  rig.entrySplash *= Math.exp(-dt * 5.5);
  rig.prevTipAbove = minTipAbove;

  rig.trailClock += dt;
  if (submersion > 0.25 && rig.trailClock > 0.1) {
    rig.trailClock = 0;
    let oldest = rig.trail[0]!;
    for (const tr of rig.trail) if (tr.age > oldest.age) oldest = tr;
    const hasCross = fingerCrossingWorld(rig.fingerBaseWorld[1]!, rig.fingerTipWorld[1]!, waterY, crossTmpB);
    oldest.x = hasCross ? crossTmpB.x : rig.palmCenterWorld.x;
    oldest.z = hasCross ? crossTmpB.z : rig.palmCenterWorld.z;
    oldest.age = 0;
    oldest.strength = submersion;
  }

  // Foam boil sits on the water beneath the churning fingers/palm rather than
  // at an elevated palm centre, so patches hug the true waterline.
  rig.palmFoam.x = rig.palmCenterWorld.x;
  rig.palmFoam.z = rig.palmCenterWorld.z;
  rig.palmFoam.strength = THREE.MathUtils.clamp(submersion * 0.95 + rig.entrySplash * 0.85, 0, 1);
}

// Exact waterline crossing along a finger (world space) via bisection so splash
// puffs sit on the water surface at the true pierce point.
function fingerCrossingWorld(a: THREE.Vector3, b: THREE.Vector3, waterY: (x: number, z: number) => number, out: THREE.Vector3): boolean {
  const ay = a.y - waterY(a.x, a.z);
  const by = b.y - waterY(b.x, b.z);
  if (ay > 0 && by > 0) return false;
  if (ay <= 0 && by <= 0) {
    out.copy(a).lerp(b, 0.7);
    out.y = waterY(out.x, out.z);
    return true;
  }
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 8; k++) {
    const m = (lo + hi) * 0.5;
    const mx = a.x + (b.x - a.x) * m;
    const mz = a.z + (b.z - a.z) * m;
    const my = a.y + (b.y - a.y) * m - waterY(mx, mz);
    if (my > 0) lo = m;
    else hi = m;
  }
  const s = (lo + hi) * 0.5;
  out.set(a.x + (b.x - a.x) * s, 0, a.z + (b.z - a.z) * s);
  out.y = waterY(out.x, out.z);
  return true;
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

  const skinMaterial = new THREE.MeshLambertMaterial({ color: 0xc58b68, flatShading: false });
  const leftArm = createArm(-1, skinMaterial);
  const rightArm = createArm(1, skinMaterial);
  for (const rig of [leftArm, rightArm]) {
    boardGroup.add(rig.upper, rig.fore, rig.shoulderJoint, rig.elbowJoint, rig.wristJoint, rig.hand);
  }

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
    update(t: number, palette: Palette, field: WaveField, currentParams: Params, waveFade: number): void {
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
        poseArmAndHand(rig, cycleParams, mov.paddleBlend, mov.turnRate, widthScale, mov.popUp, mov.waterRefY, waterAt, dt);

        // Foam slots: 4 finger waterline puffs + 1 palm boil + 5 wake trail patches.
        const base = idx * 10;
        for (let k = 0; k < 4; k++) {
          const slot = handSplashUniform[base + k]!;
          const tip = rig.fingerTipWorld[k]!;
          const tipDepth = waterAt(tip.x, tip.z) - tip.y;
          if (tipDepth > 0.005 && fingerCrossingWorld(rig.fingerBaseWorld[k]!, tip, waterAt, crossTmp)) {
            const radius = 0.044 + (k % 2) * 0.006 + Math.min(0.02, tipDepth * 0.14);
            const alpha = THREE.MathUtils.clamp(0.5 + tipDepth * 6, 0.42, 0.88);
            slot.set(crossTmp.x, crossTmp.z, radius, alpha);
          } else {
            slot.set(0, 0, 0.01, 0);
          }
        }
        handSplashUniform[base + 4]!.set(rig.palmFoam.x, rig.palmFoam.z, 0.13, rig.palmFoam.strength);
        for (let j = 0; j < 5; j++) {
          const tr = rig.trail[j]!;
          const slot = handSplashUniform[base + 5 + j]!;
          if (tr.age < 1.3 && tr.strength > 0.01) {
            const alpha = tr.strength * 0.78 * Math.exp(-tr.age * 2.1);
            slot.set(tr.x, tr.z, 0.062 + tr.age * 0.055, alpha);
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

      renderer.render(scene, camera);
    },
  };
}
