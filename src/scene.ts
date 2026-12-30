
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
uniform vec4 uHandSplash[10]; // per hand: 4 finger-entry puffs + 1 palm contact patch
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

  // Per-finger waterline splash puffs and a small palm contact froth patch.
  // Puffs peak at each finger's waterline cut and overlap softly into one
  // irregular froth band so fingers plunge into churned water, not bare water.
  for (int hIdx = 0; hIdx < 10; hIdx++) {
    vec4 hs = uHandSplash[hIdx];
    if (hs.w > 0.01) {
      float dHand = length(vWorld.xz - hs.xy);
      float splashNoise = noise2(vWorld.xz * 38.0 + vec2(uTime * 1.8, -uTime * 1.4)) * 0.6 +
        noise2(vWorld.xz * 82.0 - vec2(uTime * 2.4, uTime * 1.9)) * 0.4;
      float falloff = 1.0 - smoothstep(0.0, hs.z * 1.35, dHand);
      float tex = mix(0.35, 1.0, smoothstep(0.3, 0.72, splashNoise));
      float alpha = falloff * falloff * tex * hs.w;
      col = mix(col, uFoam, clamp(alpha, 0.0, 0.86) * (1.0 - foamAlpha));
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

interface ArmRig {
  side: number;
  phase: number;
  shoulder: THREE.Vector3;
  upper: THREE.Mesh;
  fore: THREE.Mesh;
  shoulderJoint: THREE.Mesh;
  elbowJoint: THREE.Mesh;
  hand: THREE.Group;
}

function segmentMesh(material: THREE.Material, topRatio: number, bottomRatio: number): THREE.Mesh {
  // Unit-height tapered cylinder (radius scaled in placeSegment) so limb
  // thickness never stretches with segment length like a scaled capsule.
  // Bottom sits at `a` (segment start) and top at `b` (segment end).
  const geometry = new THREE.CylinderGeometry(topRatio, bottomRatio, 1, 18, 1);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

function placeSegment(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, radius: number): void {
  const length = a.distanceTo(b);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  tmpA.copy(b).sub(a).normalize();
  mesh.quaternion.setFromUnitVectors(UP, tmpA);
  mesh.scale.set(radius, Math.max(length, 0.02), radius);
}

// Place the arm chain explicitly between endpoints beside the board rails.
// Explicit joint placement avoids IK folding the forearm and hand along the
// camera ray, keeping palm and splayed fingers broadside and readable.
function placeArm(rig: ArmRig, elbow: THREE.Vector3, wrist: THREE.Vector3): void {
  placeSegment(rig.upper, rig.shoulder, elbow, 0.036);
  placeSegment(rig.fore, elbow, wrist, 0.028);
  rig.shoulderJoint.position.copy(rig.shoulder);
  rig.elbowJoint.position.copy(elbow);
  rig.hand.position.copy(wrist);
  rig.hand.quaternion.identity();
}

// Lay out palm and four fingers in screen space around the wrist, then place
// knuckle bases just above local water and fingertips several centimetres below
// local water via camera-ray intersection with heightAt(x, z). Fingers descend
// more steeply than the view ray so the opaque water surface cleanly clips them
// mid-stem on the pull instead of leaving floating rounded tips above water.
const FINGER_RADIUS = 0.0105;
const THUMB_RADIUS = 0.0115;
const handBasisMat = new THREE.Matrix4();
const palmUpHint = new THREE.Vector3(0, 0.85, 0.52);

// Exact cylindrical segment with spherical caps in hand-local space so finger
// endpoints always land on the computed knuckle and water-entry positions.
function placeFingerSegment(group: THREE.Group, aLocal: THREE.Vector3, bLocal: THREE.Vector3, radius: number): void {
  const stem = group.children[0] as THREE.Mesh;
  const capA = group.children[1] as THREE.Mesh;
  const capB = group.children[2] as THREE.Mesh;
  const length = aLocal.distanceTo(bLocal);
  stem.position.copy(aLocal).add(bLocal).multiplyScalar(0.5);
  tmpA.copy(bLocal).sub(aLocal).normalize();
  stem.quaternion.setFromUnitVectors(UP, tmpA);
  stem.scale.set(radius, Math.max(length, 0.005), radius);
  capA.position.copy(aLocal);
  capA.scale.setScalar(radius);
  capB.position.copy(bLocal);
  capB.scale.setScalar(radius);
}

function createFingerGroup(material: THREE.Material): THREE.Group {
  const group = new THREE.Group();
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 10), material);
  const capA = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), material);
  const capB = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), material);
  group.add(stem, capA, capB);
  return group;
}

function placeHand(
  rig: ArmRig,
  wristWorld: THREE.Vector3,
  camera: THREE.PerspectiveCamera,
  vpWidth: number,
  vpHeight: number,
  waterY: (x: number, z: number) => number,
  knuckleAbove: number,
  palmAbove: number,
  tipOffsetAboveWater: number,
  outCrossWorld: THREE.Vector3[],
): void {
  const parent = rig.hand.parent!;
  rig.hand.position.copy(parent.worldToLocal(wristWorld.clone()));
  rig.hand.quaternion.identity();
  rig.hand.updateMatrixWorld(true);
  const parentQuatInv = parent.getWorldQuaternion(new THREE.Quaternion()).invert();

  const projectedWrist = wristWorld.clone().project(camera);
  const wristPxX = (projectedWrist.x * 0.5 + 0.5) * vpWidth;
  const wristPxY = (-projectedWrist.y * 0.5 + 0.5) * vpHeight;
  // Screen direction from wrist toward fingertips: outward and down so the
  // hand descends away from the forearm into the water rather than lying flat.
  const dirX = rig.side * 0.86;
  const dirY = 0.5;
  const dirNorm = Math.hypot(dirX, dirY);
  const sDirX = dirX / dirNorm;
  const sDirY = dirY / dirNorm;
  const sPerpX = -sDirY;
  const sPerpY = sDirX;

  const rayPoint = new THREE.Vector3();
  const rayAtWater = (px: number, py: number, above: number): THREE.Vector3 => {
    rayPoint
      .set((px / vpWidth) * 2 - 1, 1 - (py / vpHeight) * 2, 0.5)
      .unproject(camera)
      .sub(camera.position)
      .normalize();
    let s = (above - camera.position.y) / rayPoint.y;
    for (let k = 0; k < 5; k++) {
      const wx = camera.position.x + rayPoint.x * s;
      const wz = camera.position.z + rayPoint.z * s;
      const targetY = waterY(wx, wz) + above;
      s = (targetY - camera.position.y) / rayPoint.y;
    }
    return new THREE.Vector3(
      camera.position.x + rayPoint.x * s,
      camera.position.y + rayPoint.y * s,
      camera.position.z + rayPoint.z * s,
    );
  };

  const fingerGroups = rig.hand.userData.fingers as THREE.Group[];
  const knuckleMidWorld = new THREE.Vector3();
  const probePoint = new THREE.Vector3();
  let firstBaseWorld: THREE.Vector3 | null = null;
  let lastBaseWorld: THREE.Vector3 = wristWorld.clone();
  for (let i = 0; i < 4; i++) {
    const tIdx = i - 1.5;
    const basePxX = wristPxX + sDirX * 58 + sPerpX * tIdx * 15;
    const basePxY = wristPxY + sDirY * 58 + sPerpY * tIdx * 15;
    const tipPxX = wristPxX + sDirX * 130 + sPerpX * tIdx * 25;
    const tipPxY = wristPxY + sDirY * 130 + sPerpY * tIdx * 25;
    const baseWorld = rayAtWater(basePxX, basePxY, knuckleAbove);
    const tipWorld = rayAtWater(tipPxX, tipPxY, tipOffsetAboveWater);

    // Find exact waterline crossing along the finger via bisection on waterY.
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 10; k++) {
      const mid = (lo + hi) * 0.5;
      probePoint.copy(baseWorld).lerp(tipWorld, mid);
      if (probePoint.y > waterY(probePoint.x, probePoint.z)) lo = mid;
      else hi = mid;
    }
    const crossPoint = baseWorld.clone().lerp(tipWorld, (lo + hi) * 0.5);
    outCrossWorld[i]!.copy(crossPoint);
    knuckleMidWorld.add(baseWorld);
    if (!firstBaseWorld) firstBaseWorld = baseWorld.clone();
    lastBaseWorld = baseWorld.clone();

    // Start stem at the knuckle on the palm rim; distal stem and rounded tip
    // sit below the water surface on pull so the sea clips them cleanly.
    const aLocal = rig.hand.worldToLocal(baseWorld.clone());
    const bLocal = rig.hand.worldToLocal(tipWorld.clone());
    placeFingerSegment(fingerGroups[i]!, aLocal, bLocal, FINGER_RADIUS);
  }
  knuckleMidWorld.multiplyScalar(0.25);

  // Compact palm body stops right at the knuckle line so it never covers the
  // visible finger stems, and its bottom rim sits below local water on pull.
  const palmMesh = rig.hand.userData.palm as THREE.Mesh;
  const palmCenterWorld = wristWorld.clone().lerp(knuckleMidWorld, 0.48);
  palmCenterWorld.y = waterY(palmCenterWorld.x, palmCenterWorld.z) + palmAbove;
  palmMesh.position.copy(rig.hand.worldToLocal(palmCenterWorld));
  const palmDirX = knuckleMidWorld.x - wristWorld.x;
  const palmDirZ = knuckleMidWorld.z - wristWorld.z;
  const wristToKnuckle = Math.hypot(palmDirX, palmDirZ);
  const knuckleSpan = firstBaseWorld ? firstBaseWorld.distanceTo(lastBaseWorld) : 0.12;
  const palmHalfWidth = knuckleSpan * 0.5 + 0.006;
  palmMesh.scale.set(
    THREE.MathUtils.clamp(palmHalfWidth / 0.06, 0.85, 1.7),
    0.36,
    THREE.MathUtils.clamp((wristToKnuckle * 0.52 + 0.01) / 0.06, 0.8, 1.5),
  );
  // Fifth splash slot sits on the water at the palm's leading edge contact.
  outCrossWorld[4]!.set(
    wristWorld.x + palmDirX * 0.64,
    0,
    wristWorld.z + palmDirZ * 0.64,
  );
  outCrossWorld[4]!.y = waterY(outCrossWorld[4]!.x, outCrossWorld[4]!.z);
  const palmHorizLen = wristToKnuckle || 1;
  const zAxis = new THREE.Vector3(-palmDirX / palmHorizLen, 0, -palmDirZ / palmHorizLen);
  zAxis.addScaledVector(palmUpHint, -zAxis.dot(palmUpHint)).normalize();
  const yAxis = palmUpHint.clone().addScaledVector(zAxis, -palmUpHint.dot(zAxis)).normalize();
  const xAxis = new THREE.Vector3().crossVectors(yAxis, zAxis).normalize();
  handBasisMat.makeBasis(xAxis, yAxis, zAxis);
  palmMesh.quaternion.setFromRotationMatrix(handBasisMat).premultiply(parentQuatInv);

  // Thumb off the inboard edge of the palm, skimming the surface on pull.
  const inboardX = -rig.side;
  const thumbBaseWorld = wristWorld.clone().lerp(knuckleMidWorld, 0.42);
  thumbBaseWorld.x += inboardX * palmHalfWidth * 0.85;
  thumbBaseWorld.y = waterY(thumbBaseWorld.x, thumbBaseWorld.z) + palmAbove + 0.008;
  const thumbHorizX = palmDirX / palmHorizLen * 0.4 + inboardX * 0.85;
  const thumbHorizZ = palmDirZ / palmHorizLen * 0.4;
  const thumbHorizLen = Math.hypot(thumbHorizX, thumbHorizZ) || 1;
  const thumbTipWorld = new THREE.Vector3(
    thumbBaseWorld.x + (thumbHorizX / thumbHorizLen) * 0.05,
    0,
    thumbBaseWorld.z + (thumbHorizZ / thumbHorizLen) * 0.05,
  );
  thumbTipWorld.y = waterY(thumbTipWorld.x, thumbTipWorld.z) + Math.max(-0.01, palmAbove - 0.008);
  placeFingerSegment(
    rig.hand.userData.thumb as THREE.Group,
    rig.hand.worldToLocal(thumbBaseWorld.clone()),
    rig.hand.worldToLocal(thumbTipWorld.clone()),
    THUMB_RADIUS,
  );
}

function createArm(side: number, phase: number, material: THREE.Material): ArmRig {
  const upper = segmentMesh(material, 0.8, 1);
  const fore = segmentMesh(material, 0.75, 1);
  const shoulderJoint = new THREE.Mesh(new THREE.SphereGeometry(0.036, 16, 12), material);
  shoulderJoint.frustumCulled = false;
  const elbowJoint = new THREE.Mesh(new THREE.SphereGeometry(0.029, 16, 12), material);
  elbowJoint.frustumCulled = false;
  const hand = new THREE.Group();
  const palm = new THREE.Mesh(new THREE.SphereGeometry(0.06, 20, 14), material);
  palm.scale.set(1.1, 0.3, 1);
  hand.add(palm);
  hand.userData.palm = palm;
  const fingers: THREE.Group[] = [];
  for (let i = 0; i < 4; i++) {
    const finger = createFingerGroup(material);
    hand.add(finger);
    fingers.push(finger);
  }
  hand.userData.fingers = fingers;
  const thumb = createFingerGroup(material);
  hand.add(thumb);
  hand.userData.thumb = thumb;
  hand.userData.crossWorld = Array.from({ length: 5 }, () => new THREE.Vector3());
  hand.traverse((obj) => {
    if (obj instanceof THREE.Mesh) obj.frustumCulled = false;
  });
  return {
    side,
    phase,
    // Shoulder root sits slightly inboard and submerged well below the bottom
    // edge of the frame so the upper arm rises diagonally beside the rail.
    shoulder: new THREE.Vector3(side * 0.27, -0.012, -0.02),
    upper,
    fore,
    shoulderJoint,
    elbowJoint,
    hand,
  };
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

  const handSplashUniform = Array.from({ length: 10 }, () => new THREE.Vector4());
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
  const leftArm = createArm(-1, 0, skinMaterial);
  const rightArm = createArm(1, 0.62, skinMaterial);
  for (const rig of [leftArm, rightArm]) {
    boardGroup.add(rig.upper, rig.fore, rig.shoulderJoint, rig.elbowJoint, rig.hand);
  }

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

      const strokePeriod = 4.75;
      const duty = 0.72;
      const armTempWorld = new THREE.Vector3();
      const armVpSize = renderer.getSize(new THREE.Vector2());
      const localAboveWater = (xLocal: number, zLocal: number, above: number): THREE.Vector3 => {
        armTempWorld.set(xLocal, 0, zLocal).applyMatrix4(boardGroup.matrixWorld);
        const waterY = heightAt(armTempWorld.x, armTempWorld.z, t);
        return boardGroup.worldToLocal(new THREE.Vector3(armTempWorld.x, waterY + above, armTempWorld.z));
      };
      for (let idx = 0; idx < 2; idx++) {
        const rig = idx === 0 ? leftArm : rightArm;
        const u = (((t / strokePeriod + rig.phase) % 1) + 1) % 1;
        let zWrist: number;
        let wristAbove: number;
        let spread: number;
        let elbowSpread: number;
        let zElbow: number;
        let elbowAbove: number;
        let tipOffset: number;
        if (u < duty) {
          // Pull: low tucked elbow, wrist and palm entering the water, fingers
          // slicing steeply ~3.8cm below the local water surface.
          const s = u / duty;
          const arc = Math.sin(Math.PI * s);
          spread = 0.62 + 0.12 * s;
          zWrist = -0.64 + 0.22 * s;
          wristAbove = 0.016;
          elbowSpread = 0.38 + 0.06 * arc;
          zElbow = -0.3 - 0.06 * arc + 0.08 * s;
          elbowAbove = 0.065 + 0.02 * arc;
          tipOffset = -0.038;
        } else {
          // Recovery: hand lifts clear and returns smoothly to the catch entry.
          const s = (u - duty) / (1 - duty);
          const c = 0.5 - 0.5 * Math.cos(Math.PI * s);
          const arc = Math.sin(Math.PI * s);
          spread = 0.74 - 0.12 * c;
          zWrist = -0.42 - 0.22 * c;
          wristAbove = 0.016 + 0.06 * arc;
          elbowSpread = 0.38 + 0.02 * arc;
          zElbow = -0.22 - 0.08 * c;
          elbowAbove = 0.065 + 0.025 * arc;
          tipOffset = -0.038 + 0.068 * arc;
        }
        const widthScale = camera.aspect < 1 ? 0.78 : 1;
        rig.shoulder.copy(localAboveWater(rig.side * 0.27 * widthScale, -0.02, -0.012));
        const elbowLocal = localAboveWater(rig.side * elbowSpread * widthScale, zElbow, elbowAbove);
        const wristLocal = localAboveWater(rig.side * spread * widthScale, zWrist, wristAbove);
        placeArm(rig, elbowLocal, wristLocal);
        const wristWorld = wristLocal.clone().applyMatrix4(boardGroup.matrixWorld);
        const knuckleAbove = 0.032 + Math.max(0, wristAbove - 0.016) * 0.7;
        const palmAbove = 0.012 + Math.max(0, wristAbove - 0.016);
        placeHand(
          rig,
          wristWorld,
          camera,
          armVpSize.x,
          armVpSize.y,
          (x, z) => heightAt(x, z, t),
          knuckleAbove,
          palmAbove,
          tipOffset,
          rig.hand.userData.crossWorld as THREE.Vector3[],
        );
        const crossList = rig.hand.userData.crossWorld as THREE.Vector3[];
        const fingerSubmerge = THREE.MathUtils.clamp((-0.002 - tipOffset) / 0.018, 0, 1);
        for (let k = 0; k < 4; k++) {
          const cw = crossList[k]!;
          const radiusVar = 0.038 + 0.004 * Math.sin(k * 2.3 + u * Math.PI * 2);
          handSplashUniform[idx * 5 + k]!.set(cw.x, cw.z, radiusVar, fingerSubmerge);
        }
        const palmSubmerge = THREE.MathUtils.clamp((0.026 - palmAbove) / 0.012, 0, 1);
        const pc = crossList[4]!;
        handSplashUniform[idx * 5 + 4]!.set(pc.x, pc.z, 0.06, palmSubmerge * 0.8);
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
