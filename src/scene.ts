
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
  seaHeight,
  stepBoard,
  initialBoardState,
  type BoardState,
  type Params,
  type Palette,
  type WaveField,
} from "./wave.ts";
import { MAX_WAVES, packWaves, seaHeightGlsl, waveFieldGlsl } from "./render/wave-glsl.ts";
import { createLandmarkField } from "./landmark-mesh.ts";
import {
  WORDMARK_LETTERS_D,
  WORDMARK_CURL_D,
  WORDMARK_CURL_WIDTH,
  WORDMARK_WIDTH,
} from "./wordmark.ts";
// Third-person monkey surfer prototype (?monkey=1): lazily imported so the
// default first-person bundle stays unchanged.
import type { MonkeyRig } from "./monkey.ts";

const WAVE_GLSL = waveFieldGlsl();
const SEA_GLSL = seaHeightGlsl();
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Vector3();
const BODY_UP = new THREE.Vector3(0, 1, 0);
const bodySegDir = new THREE.Vector3();
const legWaterPoints = Array.from({ length: 4 }, () => new THREE.Vector3());
const legTintLocal = Array.from({ length: 2 }, () => new THREE.Vector3());
const legTintWorld = new THREE.Vector3();
const legWaterProbe = new THREE.Vector3();
function placeSegment(
  mesh: THREE.Mesh,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  geomLen = 0,
): void {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const len = Math.hypot(dx, dy, dz) || 1;
  mesh.position.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
  bodySegDir.set(dx / len, dy / len, dz / len);
  mesh.quaternion.setFromUnitVectors(BODY_UP, bodySegDir);
  // Fit a capsule of known total length to the segment so limb joints never
  // open a gap when the pose blends (sitting <-> tucked prone).
  if (geomLen > 0) mesh.scale.set(1, len / geomLen, 1);
}
// Smooth lofted limb (tapered elliptical rings along +Y with rounded caps) so
// a boardshort thigh reads as a real thigh instead of a capsule stick.
function makeLimbGeometry(
  length: number,
  profile: readonly (readonly [number, number])[],
  radial: number,
  flatten: number,
): THREE.BufferGeometry {
  const rows = 16;
  const pos: number[] = [];
  const idx: number[] = [];
  const radiusAt = (t: number): number => {
    let i = 0;
    while (i < profile.length - 2 && t > profile[i + 1]![0]!) i++;
    const a = profile[i]!;
    const b = profile[i + 1]!;
    const u = THREE.MathUtils.clamp((t - a[0]!) / Math.max(1e-5, b[0]! - a[0]!), 0, 1);
    const sm = u * u * (3 - 2 * u);
    return a[1]! + (b[1]! - a[1]!) * sm;
  };
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    const r = Math.max(0.001, radiusAt(t));
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      pos.push(Math.cos(a) * r, (t - 0.5) * length, Math.sin(a) * r * flatten);
    }
  }
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * radial + j;
      const b = i * radial + ((j + 1) % radial);
      const c = (i + 1) * radial + j;
      const d = (i + 1) * radial + ((j + 1) % radial);
      idx.push(a, c, b, b, c, d);
    }
  }
  const capTop = pos.length / 3;
  pos.push(0, length * 0.5 + radiusAt(1) * 0.35, 0);
  const capBot = capTop + 1;
  pos.push(0, -length * 0.5 - radiusAt(0) * 0.35, 0);
  for (let j = 0; j < radial; j++) {
    const j1 = (j + 1) % radial;
    idx.push(rows * radial + j, capTop, rows * radial + j1);
    idx.push(j1, capBot, j);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
const WARM_LIGHT = new THREE.Color(1.0, 0.84, 0.66);
const MOON_LIGHT = new THREE.Color(0.62, 0.76, 1.0);
const MOON_AMBIENT = new THREE.Color(0.34, 0.48, 0.72);

const seaVertex = /* glsl */ `
uniform float uTime;
uniform float uWaveFade;
uniform float uHeave;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vHeight;
varying float vViewDist;

${WAVE_GLSL}
${SEA_GLSL}

float totalHeight(vec2 p) {
  return baseHeight(p, uTime) * uHeave + sampleFieldGlsl(p, uTime).x * uWaveFade;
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
uniform float uStarAlpha;
uniform vec4 uHandSplash[20]; // per hand: 4 finger-entry puffs + 1 palm contact patch + 5 wake churn patches
uniform vec4 uBodySplash[8]; // seated leg waterline contact + feet-kick splash patches
uniform vec2 uBoardPos;
uniform float uBoardYaw;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vHeight;
varying float vViewDist;

${WAVE_GLSL}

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
  float nightAmt = smoothstep(0.45, 0.92, uStarAlpha);
  float lowSunAmt = (1.0 - smoothstep(0.05, 0.45, uSunDir.y)) * (1.0 - nightAmt);
  vec3 lightVec = normalize(mix(vec3(-0.45, 0.62, 0.64), normalize(uSunDir), clamp(max(nightAmt * 0.85, lowSunAmt * 0.55), 0.0, 1.0)));

  // Per-pixel analytic wave masks from the exact equations in wave.ts
  // (generated GLSL mirror), so the peel-front edge between clean face and
  // whitewater stays razor sharp and matches CPU queries.
  vec4 surf = vec4(0.0);
  float foamAge = 0.0;
  float foamBehind = 0.0;
  float crestField = 0.0;
  float domCrestZ = 0.0;
  float domPeelDir = 1.0;
  float domPeakX = 0.0;
  for (int i = 0; i < ${MAX_WAVES}; i++) {
    if (i >= uWaveCount) break;
    vec4 core = uWaveCore[i];
    vec4 peel = uWavePeel[i];
    vec4 misc = uWaveMisc[i];
    vec4 sw = sampleWaveGlsl(core, peel, misc, vWorld.xz, uTime);
    vec4 inf = waveInfoGlsl(core, peel, misc, vWorld.xz, uTime);
    surf.x += sw.x;
    surf.y = max(surf.y, sw.y);
    if (sw.z > surf.z) {
      surf.z = sw.z;
      foamAge = inf.x;
      foamBehind = inf.y;
      domCrestZ = waveSpeedGlsl(core.z) * (uTime - core.x);
      domPeelDir = misc.z;
      domPeakX = peel.x;
    }
    surf.w = max(surf.w, sw.w);
    crestField = max(crestField, inf.w);
  }
  float foamField = clamp(surf.z * uWaveFade, 0.0, 1.0);
  float faceField = clamp(surf.w * uWaveFade, 0.0, 1.0);
  crestField = clamp(crestField * uWaveFade, 0.0, 1.0);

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
  // Height bands span the taller default walls (heightMin 1.2 / heightMax
  // 2.8 -> peaks well past 5 m) so the trough-to-lip gradient still reads
  // across the whole face instead of saturating halfway up.
  float crestLift = smoothstep(-0.4, 3.4, vHeight);
  float facetLight = clamp(dot(n, lightVec), 0.0, 1.0);
  float toneMix = clamp(crestLift * 0.22 + (facetLight - 0.68) * 0.95, 0.0, 0.46);
  vec3 col = mix(deepTone, shallowTone, toneMix);

  float fineNoise = noise2(vWorld.xz * 5.2 + vec2(uTime * 0.7, -uTime * 1.4));

  // Dark shore-facing face band: dark trough-to-lip gradient with faint rake
  // streaks so the swell reads as a 3D wave face, not a flat stripe.
  float slopeFace = smoothstep(0.05, 0.38, nGeo.z);
  float faceMask = clamp(faceField * (0.85 + 0.35 * slopeFace), 0.0, 1.0);
  float faceBlend = smoothstep(0.08, 0.6, faceMask);
  float faceLift = smoothstep(0.2, 3.6, vHeight);
  vec3 faceDarkBase = uFaceDark * mix(vec3(0.2, 0.16, 0.17), vec3(0.24, 0.2, 0.2), sunHigh) * (1.0 + lowSunAmt * 2.4);
  vec3 faceLipTint = uFaceDark * mix(vec3(0.42, 0.48, 0.5), vec3(0.5, 0.58, 0.55), sunHigh) * (1.0 + lowSunAmt * 1.1);
  vec3 faceTone = mix(faceDarkBase, faceLipTint, faceLift * 0.85);
  // Moon rim lifts the dark shoulder just enough to keep the wave readable.
  faceTone += vec3(0.034, 0.058, 0.082) * faceLift * nightAmt * (0.45 + 0.55 * slopeFace);
  col = mix(col, faceTone, faceBlend * 0.95);
  float faceStreak = sin(vWorld.x * 1.65 + c0 * 4.0 + sin(vWorld.z * 0.35) * 1.4) * 0.5 + 0.5;
  col = mix(col, faceLipTint * 1.25, smoothstep(0.65, 1.0, faceStreak) * faceBlend * 0.08);

  // Restrained grazing reflection keeps open water deep teal instead of cream.
  float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 5.0);
  float reflectionAmt = min(fresnel, 0.4) * 0.1 * smoothstep(18.0, 120.0, vViewDist) * (1.0 - faceBlend * 0.85);
  vec3 reflectionSky = uSkyHorizon * vec3(0.24, 0.38, 0.44);
  col = mix(col, reflectionSky, clamp(reflectionAmt, 0.0, 0.045));

  // Whitewater lifecycle (adapted from ShoreBreak by Christopher Canavan,
  // MIT; see docs/shorebreak-foam-note.md), reworked as broken, torn,
  // cascading foam at every distance: ragged advancing front, cascade
  // tongues streaming shoreward, warped torn holes, and crisp crest/front
  // flecks. Screen-space LOD fades only sub-pixel octaves, so the torn
  // structure and flecks stay visible at 20-30 m as well as close range.
  float foamAlpha = 0.0;
  vec3 foamTone = uFoam;
  float pixelWorld = max(fwidth(vWorld.x), fwidth(vWorld.z));
  float lodHi = 1.0 - smoothstep(0.22, 0.55, pixelWorld * 3.4);
  float lodFle = 1.0 - smoothstep(0.22, 0.55, pixelWorld * 7.6);
  if (foamField > 0.004) {
    float fAlong = domPeelDir * (vWorld.x - domPeakX);
    float fD = vWorld.z - domCrestZ;
    float ageT = smoothstep(0.35, 5.5, foamAge);
    vec2 mp = vec2(fAlong, fD - uTime * 0.12);
    float nLow = noise2(vec2(mp.x * 0.45 + 2.1, mp.y * 0.34 + 0.7));
    float nMid = noise2(vec2(mp.x * 1.35 - 1.3, mp.y * 1.02 + 3.4));
    float nHi = noise2(vec2(mp.x * 3.4 + 4.7, mp.y * 2.7 - 2.2));
    float nFle = noise2(vec2(mp.x * 7.6 - 3.1, mp.y * 6.3 + 5.4));
    float clump = nLow * 0.55 + nMid * 0.45;

    // Ragged, torn advancing front - never a clean curved sheet edge.
    float frontRag = noise2(vec2(mp.x * 0.85 + 3.1, mp.y * 0.62 + 0.4)) * 0.58 +
      noise2(vec2(mp.x * 2.3 + 1.4, mp.y * 1.8 + 2.6)) * 0.30 +
      noise2(vec2(mp.x * 5.4 - 2.1, mp.y * 4.3)) * 0.12 * lodHi;
    float edgeGate = smoothstep(-0.10, 0.10, foamBehind + (frontRag - 0.5) * 2.4);

    // Domain warp breaks blobby round contours into torn chunks.
    vec2 wc = vec2(fAlong, fD) + vec2(
      (nLow - 0.5) * 1.5 + (nMid - 0.5) * 0.6,
      (nLow - 0.5) * 0.9 + (nMid - 0.5) * 0.5
    );

    // Cascade tongues: broad white lobes streaming shoreward behind the
    // breaking front, separated by dark water troughs.
    float tA = noise2(vec2(wc.x * 0.46 + 1.7, wc.y * 0.17 + uTime * 0.08));
    float tB = noise2(vec2(wc.x * 1.12 - 2.3, wc.y * 0.40 + uTime * 0.12));
    float tongue = smoothstep(0.37, 0.46, tA * 0.66 + tB * 0.34 + (clump - 0.5) * 0.10 + 0.04 * ageT);

    // Warped Voronoi torn holes: jagged dark water openings in the blanket.
    vec2 hp = vec2(wc.x * 0.50, wc.y * 0.40);
    vec2 hc = floor(hp);
    vec2 hl = fract(hp) - 0.5;
    float f1 = 8.0;
    float f2 = 8.0;
    for (int gy = -1; gy <= 1; gy++) {
      for (int gx = -1; gx <= 1; gx++) {
        vec2 g = vec2(float(gx), float(gy));
        vec2 o = vec2(hash21(hc + g), hash21(hc + g + vec2(17.0, 31.0)));
        vec2 r = g + o - hl;
        float dd = dot(r, r);
        if (dd < f1) {
          f2 = f1;
          f1 = dd;
        } else if (dd < f2) {
          f2 = dd;
        }
      }
    }
    f1 = sqrt(f1);
    f2 = sqrt(f2);
    float holeR = mix(0.20, 0.42, ageT) * (0.72 + 0.55 * clump);
    // High-frequency rim wobble near the camera so the torn hole edges are
    // jagged lace, not smooth ellipses; the wobble term vanishes at distance.
    float hole = 1.0 - smoothstep(holeR * 0.88, holeR, f1 + (nMid - 0.5) * 0.10 + (nHi - 0.5) * 0.14 * lodHi);

    // Smaller mid-scale tears (resolved at 20-30 m) and crisp slashes.
    float midField = noise2(vec2(wc.x * 1.15 + 4.3, wc.y * 0.88 + 2.1)) * 0.60 +
      noise2(vec2(wc.x * 2.5 - 3.3, wc.y * 1.95 - 1.2)) * 0.40;
    float midHole = smoothstep(0.575, 0.615, midField + (nLow - 0.5) * 0.18) * mix(0.65, 1.0, ageT);
    float tearField = noise2(vec2(wc.x * 0.92 + 5.1, wc.y * 0.70 - 0.8)) * 0.56 +
      noise2(vec2(wc.x * 2.2 - 1.7, wc.y * 1.65 + 3.3)) * 0.44;
    float tear = smoothstep(0.555, 0.595, tearField + (clump - 0.5) * 0.16);

    // Older whitewater breaks into a patchy lace net, then a faint veil.
    float wall = 1.0 - smoothstep(0.04, 0.16, f2 - f1);
    float seg = smoothstep(0.30, 0.55, nMid);
    float lace = wall * (0.42 + 0.58 * seg) * smoothstep(3.6, 6.4, foamAge) * 0.60;

    // Small dark openings that lace the inside of dense froth patches so
    // close-range whitewater never reads as one solid slab of white paint.
    // Finer cells than before (near-camera only via lodCell) with a warped
    // rim, so the openings read as ragged bubble bursts.
    float hole2Field = noise2(vec2(wc.x * 2.1 + 9.3, wc.y * 1.7 - 6.1)) * 0.58 +
      noise2(vec2(wc.x * 4.6 - 4.7, wc.y * 3.7 + 2.4)) * 0.42;
    float hole2 = smoothstep(0.585, 0.625, hole2Field + (clump - 0.5) * 0.12 + (nHi - 0.5) * 0.10 * lodHi);

    float raw = edgeGate * tongue * (1.0 - 0.96 * hole) * (1.0 - 0.84 * tear) * (1.0 - 0.86 * midHole);
    raw = max(raw, lace * edgeGate);
    float surface = smoothstep(0.125, 0.142, foamField + (nMid - 0.5) * 0.05 + (nHi - 0.5) * 0.07 * lodHi);
    // Froth cells carve every white lobe into crisp chunks over dark water
    // gaps instead of one solid sheet. LOD keeps the cell breakup visible
    // at 20-30 m (cell ~0.5 m), falling back to the silhouette only far out.
    float frothCell = noise2(vec2(wc.x * 2.1 + 3.7, wc.y * 1.7 - 2.2)) * 0.56 +
      noise2(vec2(wc.x * 4.6 - 1.7, wc.y * 3.8 + 4.1)) * 0.30 +
      noise2(vec2(wc.x * 9.2 + 2.4, wc.y * 7.6 - 3.3)) * 0.14 * lodHi;
    float lodCell = 1.0 - smoothstep(0.34, 0.85, pixelWorld * 2.1);
    float smoothCover = smoothstep(0.30, 0.36, raw * surface);
    // Ragged cell edges: high-frequency warp + erosion keep froth chunks
    // crisp but never slab-like, with thin lacy skirts instead of smooth
    // blobs.
    float chunkField = frothCell + (raw - 0.55) * 0.16 + (surface - 0.5) * 0.06 +
      (nHi - 0.5) * 0.14 * lodHi + (nFle - 0.5) * 0.14 * lodFle;
    float chunks = smoothstep(0.500 - 0.012 * lodHi, 0.524 + 0.016 * lodHi, chunkField);
    float carved = chunks * smoothstep(0.26, 0.40, raw * surface) * (1.0 - 0.92 * hole2);
    float cover = mix(smoothCover, carved, lodCell);

    // Fine lace web: a warped F2-F1 Voronoi layer at ~0.5 m cells draws thin
    // near-white filaments across the froth interior and lets the interior
    // between them go slightly translucent (tone sinks toward the cool froth
    // troughs, alpha dips a touch). Close whitewater then reads as a torn
    // lace sheet with bubble texture instead of flat white paint. The web
    // drifts slowly shoreward and densifies as the foam ages, and it is
    // weighted by the near LOD gates only, so the 20-40 m look and the far
    // cost are exactly the branch before this change.
    float nearLace = lodCell * lodHi * mix(0.5, 1.0, ageT);
    float web = 0.0;
    if (nearLace > 0.004) {
      vec2 lp = vec2(wc.x * 1.9, wc.y * 1.55 - uTime * 0.16);
      vec2 lc = floor(lp);
      vec2 lfr = fract(lp) - 0.5;
      float lf1 = 8.0;
      float lf2 = 8.0;
      for (int ly = -1; ly <= 1; ly++) {
        for (int lx = -1; lx <= 1; lx++) {
          vec2 g = vec2(float(lx), float(ly));
          vec2 o = vec2(hash21(lc + g), hash21(lc + g + vec2(23.0, 41.0)));
          vec2 r = g + o - lfr;
          float dd = dot(r, r);
          if (dd < lf1) {
            lf2 = lf1;
            lf1 = dd;
          } else if (dd < lf2) {
            lf2 = dd;
          }
        }
      }
      lf1 = sqrt(lf1);
      lf2 = sqrt(lf2);
      web = 1.0 - smoothstep(0.03, 0.14, lf2 - lf1 + (nHi - 0.5) * 0.18);
      web *= 0.55 + 0.45 * smoothstep(0.30, 0.60, nMid);
    }

    // Broken crest/front flecks: crisp white chunks torn off the lip/edge.
    float fleckField = noise2(vec2(wc.x * 2.6 + 6.7, wc.y * 2.1 - 4.2)) * 0.40 +
      noise2(vec2(wc.x * 5.2 - 1.9, wc.y * 4.4 + 2.8)) * 0.30 +
      noise2(vec2(wc.x * 10.4 + 3.3, wc.y * 8.8 - 1.1)) * 0.20 * lodFle +
      noise2(vec2(wc.x * 19.0 - 4.4, wc.y * 16.0 + 3.6)) * 0.14 * lodFle;
    float fz = (foamBehind + 0.8) / 2.6;
    float frontZone = exp(-fz * fz) * smoothstep(0.04, 0.18, foamField);
    float fleck = smoothstep(0.598, 0.622, fleckField + 0.12 * frontZone + 0.07 * (clump - 0.5));
    fleck *= smoothstep(0.010, 0.075, foamField + edgeGate * 0.12);
    fleck = max(
      fleck,
      smoothstep(0.69, 0.72, fleckField + 0.18 * nLow) * smoothstep(0.22, 0.46, foamField) * lodHi
    );
    // Broken crest fringe: ragged white flecks spill across the crest line
    // and slightly onto the clean shoulder, breaking the curved crest edge.
    float crestRag = noise2(vec2(mp.x * 2.8 + 8.3, mp.y * 2.3 - 5.1)) * 0.55 +
      noise2(vec2(mp.x * 5.9 - 3.3, mp.y * 4.9 + 1.9)) * 0.30 +
      noise2(vec2(mp.x * 11.5 + 1.7, mp.y * 9.3 - 2.6)) * 0.15 * lodFle;
    float cbd = (fD - 0.3) / 2.1;
    float crestBand = exp(-cbd * cbd) * smoothstep(0.02, 0.16, foamField + crestField);
    float crestFleck = smoothstep(0.60, 0.63, crestRag + 0.22 * crestField + 0.10 * crestBand);
    crestFleck *= smoothstep(0.015, 0.10, foamField + crestField * 0.8);
    fleck = max(fleck, crestFleck * 0.9);

    // Quantised froth-clump shading: bright tops, light cool troughs. The
    // clumps are small (~0.4 m) so shading reads as froth bubbles rather
    // than big grey slab faces, and most of each chunk stays near-white.
    float litBase = noise2(vec2(wc.x * 2.2, wc.y * 1.7));
    float gx = noise2(vec2(wc.x * 2.2 + 0.18, wc.y * 1.7)) - litBase;
    float gz = noise2(vec2(wc.x * 2.2, wc.y * 1.7 + 0.16)) - litBase;
    float litRaw = clamp(0.86 - gx * 2.2 + gz * 1.6, 0.0, 1.0);
    float lit = mix(floor(litRaw * 3.0 + 0.5) / 3.0, litRaw, 0.7 * lodHi);
    vec3 foamCool = mix(uFoam, shallowTone * 1.25, 0.12);
    vec3 foamDeep = mix(uFoam * 0.80, shallowTone * 1.10, 0.45);
    // Close range: keep troughs light and add fine bubble grain so froth
    // never renders as flat grey-blue cutout planes.
    foamDeep = mix(foamDeep, foamCool, 0.70 * lodHi);
    float frothGrain = noise2(vec2(wc.x * 17.0 + 2.7, wc.y * 14.0 - 4.1)) * 0.62 +
      noise2(vec2(wc.x * 35.0 - 6.3, wc.y * 29.0 + 1.8)) * 0.38 * lodFle;
    vec3 foamToneLit = mix(foamDeep, foamCool, smoothstep(0.16, 0.42, lit));
    foamToneLit = mix(foamToneLit, uFoam, smoothstep(0.42, 0.70, lit));
    foamToneLit = mix(foamToneLit, uFoam, clamp((frothGrain - 0.42) * 1.3, 0.0, 0.6) * lodHi);
    // Lace web shading: interior between filaments sinks a touch toward the
    // cool trough tone, filaments lift back to near-white, and the grain
    // lows gain a faint bubble shadow at close range.
    foamToneLit = mix(foamToneLit, foamDeep * 0.94, (1.0 - web) * 0.22 * nearLace);
    foamToneLit = mix(foamToneLit, uFoam, web * 0.55 * nearLace);
    foamToneLit = mix(foamToneLit, foamCool, clamp((0.38 - frothGrain) * 1.2, 0.0, 0.45) * lodHi * 0.4);
    float foamCap = mix(0.96, 0.87, lowSunAmt);
    foamAlpha = clamp(max(cover, fleck * 0.9) * surface * mix(1.0, 0.84 + 0.16 * web, nearLace), 0.0, foamCap);
    foamTone = mix(foamToneLit, uFoam * mix(0.92, 1.0, lit), clamp(fleck - cover * 0.5, 0.0, 1.0));
    foamTone = mix(foamTone, foamToneLit, step(0.5, cover));
  }
  col = mix(col, foamTone, foamAlpha);

  // Broken crest flecks: scattered crisp clumps on the crest top and fresh
  // breaking lip - never a smooth sheet, never a straight stripe. One
  // multi-octave noise field (40 cm down to 4 cm cells) carries all of the
  // fleck detail: resolved high octaves make torn froth at close range,
  // while at distance they average out and the 40 cm octave carries the
  // silhouette, so the edge stays crisp at every distance with no soft
  // alpha ramp. The crest envelope shifts the threshold instead of
  // multiplying alpha, which keeps flecks opaque white over dark water.
  float cf1 = noise2(vec2(vWorld.x * 2.3 + 3.7, vWorld.z * 2.9 - uTime * 0.22));
  float cf2 = noise2(vec2(vWorld.x * 5.6 - uTime * 0.40, vWorld.z * 6.6 + 1.9));
  float cf3 = noise2(vec2(vWorld.x * 12.5 + 5.1, vWorld.z * 14.0 - uTime * 0.42));
  float cf4 = noise2(vec2(vWorld.x * 25.0 - 2.7, vWorld.z * 28.0 + uTime * 0.50));
  float fleckSum = cf1 * 0.35 + cf2 * 0.29 + cf3 * 0.21 + cf4 * 0.15;
  // Whole-fleck raggedness along the wave face: a hard dithered threshold on
  // surface steepness instead of a wide gradient band.
  float upnessHard = smoothstep(0.36, 0.50, nGeo.y + (cf3 - 0.5) * 0.34 + (cf2 - 0.5) * 0.12);
  float envCrest = crestField * upnessHard;
  float lipRaw = smoothstep(2.0, 0.4, foamBehind) * smoothstep(-0.35, 0.3, foamBehind) * smoothstep(0.03, 0.20, foamField);
  float envLip = lipRaw * smoothstep(0.36, 0.50, nGeo.y + (cf4 - 0.5) * 0.30 + (cf2 - 0.5) * 0.14);
  // Torn dark holes inside dense whitewater patches.
  float holeCut = smoothstep(0.57, 0.63, noise2(vec2(vWorld.x * 1.25 + 7.3, vWorld.z * 1.65 - uTime * 0.18)));
  float crestWhite = smoothstep(0.86, 0.90, fleckSum - 0.42 * holeCut + 0.42 * envCrest + 0.30 * envLip);
  float crestGateOn = smoothstep(0.06, 0.16, max(envCrest, envLip * 0.9));
  float crestTotal = clamp(crestWhite * crestGateOn * (1.0 - foamAlpha * 0.9), 0.0, mix(0.95, 0.86, lowSunAmt));
  // Subtle froth grain in the white: blue-grey only in the troughs between
  // froth cells that are actually resolvable.
  float crestGrain = clamp(0.5 + (cf3 - 0.5) * 1.0 + (cf4 - 0.5) * 0.9, 0.0, 1.0);
  vec3 crestTint = uFoam * mix(0.93, 1.0, mix(0.5, crestGrain, lodHi));
  col = mix(col, crestTint, crestTotal);

  // Intersection foam where the sea meets the board waterline: follows the
  // board's world position and heading; 2.34m long, half-width 0.28m, broken
  // into drifting lacy patches.
  vec2 boardDelta = vWorld.xz - uBoardPos;
  float bc = cos(uBoardYaw);
  float bs = sin(uBoardYaw);
  vec2 boardLocal = vec2(boardDelta.x * bc + boardDelta.y * bs, -boardDelta.x * bs + boardDelta.y * bc);
  float straightHalf = 1.17 - 0.28;
  vec2 boardQ = vec2(boardLocal.x, max(abs(boardLocal.y) - straightHalf, 0.0));
  float boardSdf = length(boardQ) - 0.28;
  float ringBand = smoothstep(-0.012, 0.016, boardSdf) * (1.0 - smoothstep(0.028, 0.095, boardSdf));
  float ringNoise = noise2(vWorld.xz * 30.0 + vec2(uTime * 0.6, -uTime * 0.8)) * 0.65 +
    noise2(vWorld.xz * 58.0 - vec2(uTime * 0.9, uTime * 0.5)) * 0.35;
  float ringPatches = smoothstep(0.50, 0.58, ringNoise);
  float waterlineFoam = ringBand * ringPatches * mix(0.72, 0.88, nightAmt) * (1.0 - foamAlpha);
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
      // Crisp lacy edge instead of a soft cotton puff: the outer fade is
      // narrow and gated by the same bubble noise.
      float outer = 1.0 - smoothstep(rad * 0.72, rad * 0.98, dHand);
      float lacy = smoothstep(0.42, 0.54, splashNoise);
      float core = 1.0 - smoothstep(0.0, rad * 0.55, dHand);
      float alpha = outer * (0.58 + 0.30 * lacy + 0.22 * core) * hs.w;
      col = mix(col, uFoam, clamp(alpha, 0.0, 0.95));
    }
  }

  // Seated leg waterline contact foam and feet-kick splash patches.
  for (int bIdx = 0; bIdx < 8; bIdx++) {
    vec4 bs = uBodySplash[bIdx];
    if (bs.w > 0.01) {
      float dBody = length(vWorld.xz - bs.xy);
      float bodyNoise = noise2(vWorld.xz * 72.0 + vec2(uTime * 1.5, -uTime * 1.3)) * 0.62 +
        noise2(vWorld.xz * 165.0 - vec2(uTime * 2.2, uTime * 1.8)) * 0.38;
      float brad = bs.z * (0.86 + 0.32 * bodyNoise);
      float bOuter = 1.0 - smoothstep(brad * 0.70, brad * 0.98, dBody);
      float bCore = 1.0 - smoothstep(0.0, brad * 0.50, dBody);
      float bAlpha = bOuter * (0.56 + 0.30 * smoothstep(0.42, 0.54, bodyNoise) + 0.24 * bCore) * bs.w;
      col = mix(col, uFoam, clamp(bAlpha, 0.0, 0.95));
    }
  }

  // Warm low-sun sheen / broad moonlit sheen on open water (kept broad and
  // restrained so the wave silhouette and whitewater structure stay readable).
  vec3 sunDir = normalize(uSunDir);
  float sheenN = max(dot(reflect(-viewDir, n), sunDir), 0.0);
  float sunsetPath = pow(sheenN, 6.0) * lowSunAmt * 0.34;
  col = mix(col, vec3(0.48, 0.27, 0.09), clamp(sunsetPath * (1.0 - faceBlend * 0.9) * (1.0 - foamAlpha) * (1.0 - waterlineFoam), 0.0, 0.26));
  float moonSpec = pow(max(dot(reflect(-viewDir, n), sunDir), 0.0), 14.0) * nightAmt;
  col += vec3(0.14, 0.23, 0.34) * moonSpec * 0.36 * (1.0 - faceBlend * 0.75) * (1.0 - foamAlpha);

  // Sun glitter: sparse irregular sparkles in warped noise fields instead
  // of a regular cell lattice of white dots (which read as tiling noise).
  float ndh = max(dot(n, normalize(sunDir + viewDir)), 0.0);
  float tightSpec = pow(ndh, 320.0) * 0.65;
  float sunReflSmooth = max(dot(reflect(-viewDir, n), sunDir), 0.0);
  vec2 gp = vWorld.xz;
  float warpA = noise2(gp * vec2(0.23, 0.41) + vec2(uTime * 0.15, -uTime * 0.12)) - 0.5;
  float warpB = noise2(gp * vec2(0.61, 0.37) + vec2(-uTime * 0.11, uTime * 0.17)) - 0.5;
  vec2 gw = gp + vec2(warpA, warpB) * 2.8;
  float nA = noise2(vec2(gw.x * 27.0, gw.y * 33.0) + vec2(uTime * 0.9, -uTime * 0.7));
  float nB = noise2(vec2(gw.x * 61.0 - uTime * 1.3, gw.y * 53.0 + 7.3));
  float nC = noise2(vec2(gw.x * 113.0 + 11.2, gw.y * 127.0 - uTime * 1.7));
  float peak = smoothstep(0.70, 0.88, nA * 0.42 + nB * 0.34 + nC * 0.24);
  // Glints gather in loose sunlit patches with broad dark gaps between them,
  // instead of an even dusting of dots across the whole sea.
  float cluster = smoothstep(0.46, 0.74, noise2(gp * vec2(0.11, 0.17) + vec2(uTime * 0.05, -uTime * 0.03))) *
    smoothstep(0.34, 0.62, noise2(gp * vec2(0.035, 0.052) + vec2(-uTime * 0.03, uTime * 0.04)));
  float twinkle = 0.55 + 0.45 * sin(uTime * 3.6 + nB * 31.0 + nC * 17.0);
  float sparkle = peak * (0.45 + 0.55 * twinkle) * cluster;
  float sunPath = 0.30 + 0.70 * pow(max(sunReflSmooth, 0.0), 5.0);
  float nearFade = smoothstep(1.6, 3.6, vViewDist);
  float farFade = 1.0 - smoothstep(70.0, 210.0, vViewDist);
  float glint = (sparkle * 0.72 * sunPath + tightSpec * 0.5) * farFade * nearFade * uGlitterStrength;
  float geoSlope = smoothstep(0.04, 0.15, abs(nGeo.z));
  float glintAmount = clamp(glint, 0.0, 0.6) * (1.0 - clamp(foamAlpha + waterlineFoam, 0.0, 1.0)) * (1.0 - faceBlend * 0.88) * (1.0 - geoSlope * 0.9);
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
  vec3 col = mix(uSkyHorizon, uSkyTop, pow(h, 0.58));
  vec3 sunDir = normalize(uSunDir);
  float sunDot = max(dot(d, sunDir), 0.0);
  float sunVisible = smoothstep(-0.06, 0.08, uSunElevation);
  float lowSun = 1.0 - smoothstep(0.02, 0.42, uSunElevation);

  // Warm low sun: broad horizon glow, no hard disc (the sun itself is not drawn).
  float glow = pow(sunDot, 6.0) * 0.10 * lowSun +
    pow(sunDot, 22.0) * 0.14 + pow(sunDot, 180.0) * 0.22;
  col += uGlitter * glow * sunVisible;
  vec2 sunAz = normalize(vec2(sunDir.x, sunDir.z) + vec2(1e-5));
  vec2 dAz = normalize(vec2(d.x, d.z) + vec2(1e-5));
  float azimuthDot = max(dot(sunAz, dAz), 0.0);
  float horizonBand = exp(-pow(d.y / 0.13, 2.0)) * pow(azimuthDot, 3.0);
  col = mix(col, uSkyHorizon * 1.08, horizonBand * lowSun * 0.34 * sunVisible);

  // Low-sun focal point: a small warm disc with layered glow at the sun's
  // position. Crossfaded out at night so the moon keeps its own disc.
  float nightAmtSky = smoothstep(0.12, 0.65, uStarAlpha);
  float sunDay = sunVisible * (1.0 - nightAmtSky);
  vec3 sunTone = mix(vec3(1.0, 0.87, 0.64), vec3(1.0, 0.50, 0.14), clamp(lowSun * 1.35, 0.0, 1.0));
  float sunDisc = smoothstep(0.99915, 0.99955, sunDot);
  col += sunTone * sunDisc * sunDay * mix(0.55, 0.95, lowSun);
  col += sunTone * (pow(sunDot, 40.0) * 0.26 + pow(sunDot, 220.0) * 0.42) * sunDay * (0.30 + 0.70 * lowSun);

  // Moonlight: soft blue halo plus small disc when stars are out.
  float night = smoothstep(0.12, 0.65, uStarAlpha);
  float moonDot = max(dot(d, sunDir), 0.0);
  float moon = pow(moonDot, 18.0) * 0.16 + pow(moonDot, 120.0) * 0.26 +
    smoothstep(0.99955, 0.99985, moonDot) * 0.72;
  col += vec3(0.60, 0.76, 0.96) * moon * night;

  // Stars: sparse soft points on a jitter-free spherical hash, denser near zenith.
  if (night > 0.001 && d.y > 0.015) {
    vec3 cell = floor(d * 300.0);
    vec3 local = fract(d * 300.0) - 0.5;
    float r = starHash(cell);
    float point = smoothstep(0.32, 0.05, length(local));
    float bright = step(0.9885, r) * point;
    float twinkle = 0.72 + 0.28 * sin(uTime * 1.1 + r * 90.0);
    vec3 tint = mix(vec3(0.72, 0.82, 1.0), uGlitter * 1.15, starHash(cell + vec3(7.0, 3.0, 5.0)));
    col += tint * bright * night * twinkle * smoothstep(0.015, 0.20, d.y) * 1.25;

    vec3 cell2 = floor(d * 190.0);
    vec3 local2 = fract(d * 190.0) - 0.5;
    float r2 = starHash(cell2 + vec3(17.0, 9.0, 4.0));
    float bright2 = step(0.994, r2) * smoothstep(0.24, 0.04, length(local2));
    col += vec3(0.86, 0.92, 1.0) * bright2 * night *
      (0.8 + 0.2 * sin(uTime * 1.7 + r2 * 80.0)) * smoothstep(0.03, 0.22, d.y) * 1.1;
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
    // Shaper wordmark on the forward deck: "inwave" in Zilla Slab SemiBold
    // (vector outlines from src/wordmark.ts, Google Fonts OFL) with the
    // wave-curl i-dot, offset to the RIGHT rail and angled along the board
    // length (canvas top is the nose; the word reads tail → nose with letter
    // tops toward the stringer, like a glassed-on shaper logo). No swirl
    // graphic on the deck any more — the type alone carries the identity.
    ctx.save();
    ctx.translate(200, 560);
    ctx.rotate(-Math.PI / 2);
    ctx.scale(0.064, -0.064);
    // Deep blue → pink along the word (tail → nose); deeper tones than the
    // UI tokens so the gradient stays readable on the white deck.
    const deckGrad = ctx.createLinearGradient(0, 0, WORDMARK_WIDTH, 0);
    deckGrad.addColorStop(0, "#1b4f7e");
    deckGrad.addColorStop(1, "#e88aa4");
    ctx.fillStyle = deckGrad;
    ctx.fill(new Path2D(WORDMARK_LETTERS_D));
    ctx.strokeStyle = deckGrad;
    ctx.lineWidth = WORDMARK_CURL_WIDTH;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke(new Path2D(WORDMARK_CURL_D));
    ctx.restore();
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
export type SurferMovementMode =
  | "LINEUP"
  | "POSITIONING"
  | "SITTING"
  | "TURNING"
  | "READY"
  | "PADDLE"
  | "LIE_DOWN"
  | "CHASE"
  | "TAKEOFF"
  | "RIDING"
  | "PUSH_OVER"
  | "TURTLE_ROLL"
  | "WIPEOUT";

export interface SurferMovementState {
  mode: SurferMovementMode;
  speed: number; // actual forward speed, m/s (movement layer output)
  acceleration: number; // actual forward acceleration, m/s^2
  turnRate: number; // signed yaw rate, rad/s (+ right, - left)
  effort: number; // paddling effort 0..1.5
  popUp: number; // 0..1 reserved for pop-up / takeoff blending (P02/P03)
}

// Actual world movement + pose layer output used by the scene. Keeping it a
// single view state means the board, camera and waterline read the same
// physical result as gameplay; wave geometry never follows the player.
export interface SurferViewState {
  x: number;
  z: number;
  yaw: number;
  speed: number;
  lean: number;
  weightShift: number;
  gazeYaw: number;
  gazePitch: number;
  bodyYaw: number;
  popUp: number;
  roll: number;
  /** Sitting blend 0 (prone) .. 1 (sitting on the board facing the sea). */
  sit: number;
  /** Feet-kick pulse 0..1 during the lie-down start. */
  kick: number;
  /**
   * Weight-back / nose-lift blend 0..1: ramps subtly with the held pull-back
   * (hold progress feedback) and holds high through the seated pivot turn.
   */
  pivot: number;
  mode: SurferMovementMode;
}

// The camera rides the board, which can face seaward, turn through 90 degrees
// or end up facing shore (+z). The sea grid therefore surrounds the lineup:
// dense near the board and stretching smoothly out to the horizon on both
// sides so a turned surfer never looks into a hole under the sky.
function createSeaGeometry(nx = 176, nz = 280): THREE.BufferGeometry {
  const positions = new Float32Array((nx + 1) * (nz + 1) * 3);
  const indices = new Uint16Array(nx * nz * 6);
  let p = 0;
  for (let j = 0; j <= nz; j++) {
    const v = (j / nz) * 2 - 1;
    const z = Math.sign(v) * Math.pow(Math.abs(v), 1.9) * (v > 0 ? 240 : 330);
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

export function createScene(
  canvas: HTMLCanvasElement,
  params: Params,
  opts?: { monkey?: boolean },
) {
  const monkeyMode = opts?.monkey === true;
  // Review-only look-pitch override for deterministic body-reveal captures:
  // ?pitch=<rad> (static) or window.__inwavePitch (runtime). Normal play
  // never sets either, so gameplay is unchanged.
  const searchParams = new URLSearchParams(location.search);
  const pitchParamRaw = searchParams.has("pitch") ? Number(searchParams.get("pitch")) : NaN;
  const pitchParam = Number.isFinite(pitchParamRaw) ? pitchParamRaw : null;
  const pitchOverride = (): number | null => {
    const runtime = (globalThis as { __inwavePitch?: unknown }).__inwavePitch;
    if (typeof runtime === "number" && Number.isFinite(runtime)) return runtime;
    return pitchParam;
  };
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

  const waveCore: THREE.Vector4[] = [];
  const wavePeel: THREE.Vector4[] = [];
  const waveMisc: THREE.Vector4[] = [];
  for (let i = 0; i < MAX_WAVES; i++) {
    waveCore.push(new THREE.Vector4());
    wavePeel.push(new THREE.Vector4());
    waveMisc.push(new THREE.Vector4());
  }

  const handSplashUniform = Array.from({ length: 20 }, () => new THREE.Vector4());
  const bodySplashUniform = Array.from({ length: 8 }, () => new THREE.Vector4());
  const seaUniforms = {
    uTime: { value: 0 },
    uHandSplash: { value: handSplashUniform },
    uBodySplash: { value: bodySplashUniform },
    uWaveFade: { value: 0 },
    uWaveCount: { value: 0 },
    uWaveCore: { value: waveCore },
    uWavePeel: { value: wavePeel },
    uWaveMisc: { value: waveMisc },
    uHeave: { value: params.seaHeave },
    uSeaDeep: { value: new THREE.Color(0x062a3a) },
    uSeaShallow: { value: new THREE.Color(0x0e7a8a) },
    uFaceDark: { value: new THREE.Color(0x031c28) },
    uFoam: { value: new THREE.Color(0xf0f2e8) },
    uGlitter: { value: new THREE.Color(0xfff3cf) },
    uSkyHorizon: { value: new THREE.Color(0x4c9da4) },
    uSunDir: { value: new THREE.Vector3(0.3, 0.6, -0.7).normalize() },
    uGlitterStrength: { value: params.glitterStrength },
    uStarAlpha: { value: 0 },
    uBoardPos: { value: new THREE.Vector2(0, 0) },
    uBoardYaw: { value: 0 },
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

  // World-fixed distant landmarks (shore behind, headland left, island right).
  const landmarkField = createLandmarkField();
  scene.add(landmarkField.group);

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
    emissive: new THREE.Color(0, 0, 0),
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
  // Flat colour-block outfit: dark teal rashguard for torso and long sleeves,
  // charcoal-teal boardshorts for thighs, skin only hands / feet / lower legs.
  const rashMaterial = new THREE.MeshToonMaterial({ color: 0x1c4652, gradientMap: toonRamp });
  const shortsMaterial = new THREE.MeshToonMaterial({ color: 0x12303b, gradientMap: toonRamp });
  const bodySkinMaterial = new THREE.MeshToonMaterial({ color: 0xc98f6c, gradientMap: toonRamp });

  // Standing feet: flat-colour outlined feet on the deck, revealed by the
  // automatic pop-up and visible when looking down at the board.
  const footGeo = (() => {
    const shape = new THREE.Shape();
    // Heel at -y, five toe bumps at +y; the foot reads as a foot (not a
    // blob) from the standing look-down camera.
    shape.moveTo(-0.042, -0.152);
    shape.bezierCurveTo(-0.062, -0.150, -0.066, -0.112, -0.055, -0.075);
    shape.bezierCurveTo(-0.047, -0.040, -0.046, 0.000, -0.054, 0.045);
    shape.bezierCurveTo(-0.062, 0.080, -0.070, 0.104, -0.062, 0.122);
    const toes: readonly (readonly [number, number])[] = [
      [-0.046, 0.030],
      [-0.024, 0.040],
      [0.0, 0.042],
      [0.024, 0.036],
      [0.046, 0.026],
    ];
    let fx = -0.062;
    let fy = 0.122;
    for (const [tx, len] of toes) {
      shape.bezierCurveTo(fx + 0.004, fy + len * 0.65, tx - 0.009, fy + len, tx, fy + len);
      shape.bezierCurveTo(tx + 0.009, fy + len, tx + 0.015, fy + len * 0.65, tx + 0.011, fy - 0.002);
      fx = tx + 0.011;
      fy -= 0.002;
    }
    shape.bezierCurveTo(0.060, 0.130, 0.066, 0.108, 0.060, 0.085);
    shape.bezierCurveTo(0.050, 0.045, 0.047, 0.000, 0.053, -0.040);
    shape.bezierCurveTo(0.060, -0.080, 0.062, -0.125, 0.046, -0.150);
    shape.bezierCurveTo(0.034, -0.160, 0.020, -0.158, 0.012, -0.150);
    shape.bezierCurveTo(0.004, -0.158, -0.034, -0.158, -0.042, -0.152);
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: 0.032,
      bevelEnabled: true,
      bevelThickness: 0.010,
      bevelSize: 0.010,
      bevelSegments: 2,
      curveSegments: 16,
    });
    g.rotateX(-Math.PI / 2);
    g.translate(0, 0.104, 0);
    return g;
  })();
  const footMaterial = new THREE.MeshToonMaterial({
    color: 0xc98f6c,
    gradientMap: toonRamp,
    transparent: true,
    opacity: 0,
  });
  const footOutlineMat = new THREE.LineBasicMaterial({ color: 0x062a3a, transparent: true, opacity: 0 });
  const footOutlineGeo = new THREE.EdgesGeometry(footGeo, 30);
  const feetGroup = new THREE.Group();
  const addFoot = (x: number, z: number, turn: number, scale: number): void => {
    const foot = new THREE.Mesh(footGeo, footMaterial);
    foot.position.set(x, 0, z);
    foot.rotation.y = turn;
    foot.scale.setScalar(scale);
    const line = new THREE.LineSegments(footOutlineGeo, footOutlineMat);
    line.position.copy(foot.position);
    line.rotation.copy(foot.rotation);
    line.scale.copy(foot.scale);
    const ankle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.040, 0.048, 0.17, 8, 1, false),
      footMaterial,
    );
    ankle.position.set(x + Math.sin(turn) * 0.075, 0.185, z + Math.cos(turn) * 0.075);
    ankle.rotation.set(0.26 * Math.cos(turn), 0, -0.2);
    feetGroup.add(foot, line, ankle);
  };
  addFoot(-0.095, -0.28, 0.26, 1.0);
  addFoot(0.095, 0.16, -0.22, 0.94);
  feetGroup.visible = false;
  boardGroup.add(feetGroup);

  const leftArm = createArm(-1, skinMaterial, rashMaterial);
  const rightArm = createArm(1, skinMaterial, rashMaterial);
  boardGroup.add(leftArm.group, rightArm.group);
  boardGroup.updateMatrixWorld(true);
  bindArm(leftArm, boardGroup);
  bindArm(rightArm, boardGroup);

  // Monkey surfer prototype rig (third-person child of the board; only built
  // and shown under ?monkey=1, first-person default is untouched).
  let monkey: MonkeyRig | null = null;
  if (monkeyMode) {
    void import("./monkey.ts").then(({ createMonkeyRig }) => {
      monkey = createMonkeyRig();
      monkey.root.visible = true;
      boardGroup.add(monkey.root);
    });
  }

  // --- First-person body presence: torso, straddling legs, soft shadows -----
  const torsoGeometry = new THREE.CapsuleGeometry(0.17, 0.26, 4, 14);
  torsoGeometry.scale(1.15, 1, 0.68);
  const torsoMesh = new THREE.Mesh(torsoGeometry, rashMaterial);
  torsoMesh.frustumCulled = false;
  boardGroup.add(torsoMesh);

  // Sitting legs: boardshort thighs slope from the hip down to knees at the
  // waterline; shins stay submerged (only a faint underwater tint and a foam
  // ring at the waterline), and the foot top / toes peek at the surface beside
  // the board. Prone blends the same rig back along the tail for the kick.
  const THIGH_GEOM_LEN = 0.42;
  const thighGeometry = makeLimbGeometry(
    THIGH_GEOM_LEN,
    [
      [0.0, 0.054],
      [0.12, 0.071],
      [0.3, 0.078],
      [0.55, 0.072],
      [0.78, 0.062],
      [0.92, 0.056],
      [1.0, 0.05],
    ],
    14,
    0.92,
  );
  const kneeGeometry = new THREE.SphereGeometry(0.046, 14, 10);
  kneeGeometry.scale(1, 0.88, 1.05);
  // Skin shin, visible only while standing (sitting shins stay submerged).
  const shinGeometry = new THREE.CylinderGeometry(0.038, 0.046, 0.36, 10, 1, false);
  const shinMaterial = new THREE.MeshToonMaterial({
    color: 0xc98f6c,
    gradientMap: toonRamp,
    transparent: true,
    opacity: 0,
  });
  interface LegRig {
    side: number;
    thigh: THREE.Mesh;
    knee: THREE.Mesh;
    shin: THREE.Mesh;
    foot: THREE.Mesh;
    tint: THREE.Mesh | null;
  }
  const legRigs: LegRig[] = [];
  for (const side of [-1, 1] as const) {
    const thigh = new THREE.Mesh(thighGeometry, shortsMaterial);
    const knee = new THREE.Mesh(kneeGeometry, bodySkinMaterial);
    const shin = new THREE.Mesh(shinGeometry, shinMaterial);
    const foot = new THREE.Mesh(footGeo, bodySkinMaterial);
    thigh.frustumCulled = false;
    knee.frustumCulled = false;
    shin.frustumCulled = false;
    foot.frustumCulled = false;
    shin.visible = false;
    boardGroup.add(thigh, knee, shin, foot);
    legRigs.push({ side, thigh, knee, shin, foot, tint: null });
  }

  const softShadowTexture = (() => {
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext("2d")!;
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
    g.addColorStop(0, "rgba(0,0,0,0.62)");
    g.addColorStop(0.55, "rgba(0,0,0,0.30)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  })();
  // Faint underwater silhouette where each submerged shin / foot lies beside
  // the board, drawn on the water surface like the rider shadow.
  const legTintGeometry = new THREE.PlaneGeometry(0.24, 0.48);
  legTintGeometry.rotateX(-Math.PI / 2);
  for (const leg of legRigs) {
    const tint = new THREE.Mesh(
      legTintGeometry,
      new THREE.MeshBasicMaterial({
        map: softShadowTexture,
        color: 0x04262f,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      }),
    );
    tint.renderOrder = 1;
    tint.visible = false;
    scene.add(tint);
    leg.tint = tint;
  }

  const deckShadowGeometry = new THREE.PlaneGeometry(1.0, 1.6);
  deckShadowGeometry.rotateX(-Math.PI / 2);
  const deckShadow = new THREE.Mesh(
    deckShadowGeometry,
    new THREE.MeshBasicMaterial({ map: softShadowTexture, transparent: true, opacity: 0.2, depthWrite: false }),
  );
  deckShadow.position.set(0, 0.104, 0.2);
  deckShadow.renderOrder = 2;
  boardGroup.add(deckShadow);

  const riderWaterShadowGeometry = new THREE.PlaneGeometry(1.05, 1.9);
  riderWaterShadowGeometry.rotateX(-Math.PI / 2);
  const riderWaterShadow = new THREE.Mesh(
    riderWaterShadowGeometry,
    new THREE.MeshBasicMaterial({ map: softShadowTexture, transparent: true, opacity: 0.12, depthWrite: false }),
  );
  riderWaterShadow.renderOrder = 1;
  scene.add(riderWaterShadow);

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
    mode: "LINEUP",
    speed: 0,
    acceleration: 0,
    turnRate: 0,
    effort: 0.02,
    popUp: 0,
    paddleBlend: 0,
    strokePhase: 0.12,
    armOffset: 0.48,
    waterRefY: 0.02,
  };
  let externalMovement: Partial<SurferMovementState> | null = null;
  let mainView: SurferViewState | null = null;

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
        : targetMode === "LIE_DOWN" ? 0.12
        : targetMode === "CHASE" ? 1.05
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
      const freq = (0.55 + 0.35 * eNorm + 0.12 * Math.min(2.2, mov.speed)) * (0.15 + 0.85 * mov.paddleBlend);
      mov.strokePhase += h * freq;

      // Inter-arm timing shifts subtly with turn effort and slow drift.
      const offsetTarget = 0.48 - 0.09 * Math.tanh(mov.turnRate * 1.6) + 0.016 * Math.sin(now * 0.41);
      mov.armOffset += (offsetTarget - mov.armOffset) * (1 - Math.exp(-h / 1.3));
    }
  };

  let board: BoardState = initialBoardState();
  let lastT: number | null = null;
  let smoothedT = 0;
  let qualityScale = 1;

  function resize(): void {
    const width = Math.max(1, canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, canvas.clientHeight || window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, Math.max(0.75, params.dprCap)) * qualityScale;
    renderer.setPixelRatio(Math.max(0.5, dpr));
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
    setSurferState(state: SurferViewState | null): void {
      mainView = state ? { ...state } : null;
    },
    getStrokePhase(): number {
      return mov.strokePhase;
    },
    setQualityScale(scale: number): void {
      qualityScale = THREE.MathUtils.clamp(scale, 0.5, 1);
      resize();
    },
    update(t: number, palette: Palette, field: WaveField, currentParams: Params, waveFade: number, skipRender = false, simDt = -1): void {
      if (canvas.width !== Math.floor(canvas.clientWidth * renderer.getPixelRatio()) ||
          canvas.height !== Math.floor(canvas.clientHeight * renderer.getPixelRatio())) {
        resize();
      }

      const prevT = lastT;
      const firstFrame = prevT === null;
      const dt = firstFrame ? 1 / 60 : Math.min(Math.max(t - prevT, 0), 0.5);
      lastT = t;
      smoothedT += (t - smoothedT) * (firstFrame ? 1 : Math.min(1, dt * 4));

      const sunElevation = palette.sunElevation;
      const sunLow = Math.max(0, 1 - Math.abs(sunElevation - 0.025) / 0.4);
      const sunAzimuth = 0.52 - sunLow * 0.72;
      const horizontal = Math.cos(sunElevation);
      const sunDir = tmpA.set(
        Math.sin(sunAzimuth) * horizontal,
        Math.sin(sunElevation),
        -Math.cos(sunAzimuth) * horizontal,
      ).normalize();
      if (sunDir.y < -0.1) sunDir.set(0.24, 0.20, -0.95).normalize();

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
      seaUniforms.uStarAlpha.value = palette.starAlpha;

      // Upload the same active wave list the CPU surface queries sample, so
      // the rendered surface and CPU queries stay identical.
      const waves = field.activeWavesAt(t).slice(0, MAX_WAVES);
      const packed = packWaves(waves);
      seaUniforms.uWaveCount.value = packed.count;
      for (let i = 0; i < MAX_WAVES; i++) {
        const o = i * 4;
        waveCore[i]!.set(packed.core[o]!, packed.core[o + 1]!, packed.core[o + 2]!, packed.core[o + 3]!);
        wavePeel[i]!.set(packed.peel[o]!, packed.peel[o + 1]!, packed.peel[o + 2]!, packed.peel[o + 3]!);
        waveMisc[i]!.set(packed.misc[o]!, packed.misc[o + 1]!, packed.misc[o + 2]!, packed.misc[o + 3]!);
      }

      landmarkField.update(palette, currentParams);
      const view = mainView;
      // Default pose is PRONE facing the sea; sitting is a deliberate gesture.
      const sit = view ? THREE.MathUtils.clamp(view.sit, 0, 1) : 0;
      const sitSmooth = sit * sit * (3 - 2 * sit);
      const kick = view ? THREE.MathUtils.clamp(view.kick, 0, 1) : 0;
      const pivot = view ? THREE.MathUtils.clamp(view.pivot, 0, 1) : 0;
      const px = view ? view.x : 0;
      const pz = view ? view.z : 0;
      const yaw = view ? view.yaw : 0;
      const poseLean = view ? view.lean : 0;
      const popUp = view ? view.popUp : mov.popUp;
      seaUniforms.uBoardPos.value.set(px, pz);
      seaUniforms.uBoardYaw.value = yaw;

      const heightAt = (x: number, z: number, atTime = t): number =>
        seaHeight(x, z, atTime, currentParams.seaHeave) + field.sample(x, z, atTime).height * waveFade;
      const boardCos = Math.cos(yaw);
      const boardSin = Math.sin(yaw);
      const boardHeightAt = (lx: number, lz: number, atTime = t): number =>
        heightAt(px + lx * boardCos - lz * boardSin, pz + lx * boardSin + lz * boardCos, atTime);
      if (firstFrame) {
        // Start with the board already settled on the surface (no first-frame drop).
        for (let i = 0; i < 360; i++) board = stepBoard(board, (x, z) => boardHeightAt(x, z, t), 1 / 60);
      }
      // When time is frozen (?still review hook), keep settling the board on
      // the sampled surface instead of freezing it mid-fall.
      const waveDt = dt > 0 ? dt : 1 / 60;
      {
        const subSteps = Math.max(1, Math.ceil(waveDt * 60));
        const subDt = waveDt / subSteps;
        for (let i = 0; i < subSteps; i++) {
          const subTime = dt > 0 ? t - dt + subDt * (i + 1) : t;
          board = stepBoard(board, (x, z) => boardHeightAt(x, z, subTime), subDt);
        }
      }
      boardGroup.position.set(px, board.heave, pz);
      const turtleRoll = view ? view.roll : 0;
      // Seated pivot: the nose lifts high out of the water (tail sinks) while
      // the weight shifts back; the hold feedback ramps the same blend subtly.
      boardGroup.rotation.set(
        board.pitch + popUp * 0.07 + pivot * 0.26,
        -yaw,
        board.roll + poseLean + turtleRoll,
        "YXZ",
      );
      contactShadow.position.set(px, heightAt(px, pz) + 0.008, pz);
      contactShadow.rotation.y = -yaw;

      const bodyNight = THREE.MathUtils.smoothstep(palette.starAlpha, 0.25, 0.85);
      const lerp = THREE.MathUtils.lerp;
      // Board transform is final for this frame: legs/arms need current world
      // positions to sit on the local waterline.
      boardGroup.updateMatrixWorld(true);

      // simDt < 0 means "caller did not supply one": fall back to frame dt.
      // An explicit 0 freezes pose / stroke animation (review still captures).
      const animDt = simDt >= 0 ? simDt : dt;

      // Monkey prototype consumes the same state the first-person body reads:
      // one movement/pose source of truth, monkey adds only appearance.
      if (monkey) {
        monkey.step({
          mode: view ? view.mode : "LINEUP",
          t,
          dt: animDt,
          yaw,
          gazeYaw: view ? view.gazeYaw : yaw,
          lean: view ? view.lean : 0,
          weightShift: view ? view.weightShift : 0,
          turnRate: mov.turnRate,
          speed: view ? view.speed : mov.speed,
          effort: mov.effort,
          kick,
          popUp,
          strokePhase: mov.strokePhase,
        });
      }
      const localWaterAt = (lx: number, lz: number): number => {
        legWaterProbe.set(lx, 0, lz).applyMatrix4(boardGroup.matrixWorld);
        legWaterProbe.y = heightAt(legWaterProbe.x, legWaterProbe.z, t);
        boardGroup.worldToLocal(legWaterProbe);
        return legWaterProbe.y;
      };

      // CS-style first-person body pose. The camera sits at the head with
      // fixed heights above deck (prone 0.35, sitting 0.85, standing 1.65);
      // looking down bends the spine forward so the body reveals itself
      // progressively: chest/torso edge, then thighs/boardshorts, then feet.
      const wrapPi = (a: number): number => {
        let w = a % (Math.PI * 2);
        if (w > Math.PI) w -= Math.PI * 2;
        if (w < -Math.PI) w += Math.PI * 2;
        return w;
      };
      const bodyDelta = view ? THREE.MathUtils.clamp(wrapPi(view.bodyYaw - yaw), -1.2, 1.2) : 0;
      const trimShift = view ? view.weightShift : 0;
      const popUpS = THREE.MathUtils.smoothstep(popUp, 0.12, 0.62);
      const bodySit = sitSmooth * (1 - popUpS);
      const lookPitchEff = pitchOverride() ?? (view ? view.gazePitch : (sit > 0.5 ? 0.36 : 0.135));
      const bendW = Math.min(1, bodySit + popUpS);
      const spineBend = Math.max(0, lookPitchEff - 0.45) * 0.5 * bendW;
      const torsoBob = Math.sin(t * 0.7) * 0.004 * bodySit;
      torsoMesh.visible = !monkeyMode;
      torsoMesh.scale.set(1, 1, 1);
      torsoMesh.position.set(
        0,
        lerp(lerp(0.23, 0.42, bodySit), 1.06, popUpS) + torsoBob,
        lerp(lerp(0.18, 0.08, bodySit), 0.0, popUpS) + pivot * 0.10,
      );
      // Prone: chest flat on the deck (head end toward the nose). Sitting:
      // upright over the hips with a relaxed forward lean. Standing: tall.
      torsoMesh.rotation.x = lerp(lerp(-1.42, -0.42, bodySit), -0.10, popUpS) - spineBend;
      // The chest follows the gaze turn slightly (body lags the head).
      torsoMesh.rotation.y = bodyDelta * 0.12;

      // Legs: sitting = boardshort thighs sloping from the hips down to knees
      // at the waterline (shins submerged: tint + foam only, toes peek);
      // standing = bent legs over the deck with skin shins and deck feet;
      // prone = tucked along the tail, out of the first-person view.
      const legSit = THREE.MathUtils.clamp(sit + kick * 0.55, 0, 1);
      const legSitS = legSit * legSit * (3 - 2 * legSit);
      const portraitView = camera.aspect < 1;
      const legSpread = portraitView ? 0.86 : 1;
      const feetFade = THREE.MathUtils.smoothstep(popUp, 0.28, 0.72);
      const legsVisible = (legSitS > 0.015 || popUpS > 0.02) && popUp < 0.95 && !monkeyMode;
      for (let li = 0; li < legRigs.length; li++) {
        const leg = legRigs[li]!;
        leg.thigh.visible = legsVisible;
        leg.knee.visible = legsVisible;
        leg.shin.visible = legsVisible && feetFade > 0.02;
        leg.foot.visible = legsVisible && popUpS < 0.45;
        if (leg.tint) leg.tint.visible = legsVisible && legSitS > 0.05 && popUpS < 0.3;
        if (!legsVisible) continue;
        const s = leg.side;
        const alt = Math.sin(t * 9.0 + (s > 0 ? 0 : Math.PI));
        const kickZ = kick * 0.05 * alt;
        // Sitting: hip on the deck near the tail, knee raised ahead at the
        // local waterline beside the rail, hands resting on the rails just
        // ahead of the knees. Prone: legs tuck back along the tail.
        const shx = 0.08 * s;
        const shy = 0.18;
        const shz = 0.28;
        const skx = 0.35 * legSpread * s;
        const skz = -0.20 + kickZ * 0.35;
        const sky = localWaterAt(skx, skz) + 0.034 + kick * 0.03 * alt;
        // Standing: bent leg, knee over the ankle, foot flat on the deck.
        const thx = 0.075 * s;
        const thy = 0.94;
        const thz = 0.06;
        const tkx = 0.115 * s;
        const tky = 0.50;
        const tkz = -0.02;
        const hipX = lerp(lerp(0.09, shx, legSitS), thx, popUpS);
        const hipY = lerp(lerp(0.14, shy, legSitS), thy, popUpS);
        const hipZ = lerp(lerp(0.46, shz, legSitS), thz, popUpS);
        const kneeX = lerp(lerp(0.12, skx, legSitS), tkx, popUpS);
        const kneeY = lerp(lerp(0.14, sky, legSitS), tky, popUpS);
        const kneeZ = lerp(lerp(0.95, skz, legSitS), tkz, popUpS);
        // Boardshorts stop just above the knee; the skin knee bridges the hem
        // to the waterline (the shin itself stays submerged when sitting).
        const tdx = kneeX - hipX;
        const tdy = kneeY - hipY;
        const tdz = kneeZ - hipZ;
        const tlen = Math.hypot(tdx, tdy, tdz) || 1;
        const hem = 0.02;
        placeSegment(
          leg.thigh,
          hipX,
          hipY,
          hipZ,
          kneeX - (tdx / tlen) * hem,
          kneeY - (tdy / tlen) * hem,
          kneeZ - (tdz / tlen) * hem,
          THIGH_GEOM_LEN,
        );
        leg.knee.position.set(kneeX, kneeY, kneeZ);
        // Knee cap aligned with the thigh axis so it reads as the end of the
        // thigh, never a free-floating semicircle.
        bodySegDir.set(tdx / tlen, tdy / tlen, tdz / tlen);
        leg.knee.quaternion.setFromUnitVectors(BODY_UP, bodySegDir);
        const kneeStretch = lerp(lerp(1.0, 1.35, legSitS), 1.1, popUpS);
        leg.knee.scale.set(0.9, kneeStretch, 0.9);
        // Skin shin only while standing; when sitting the shin is submerged.
        if (leg.shin.visible) {
          const standTurn = s > 0 ? -0.22 : 0.26;
          const ankleX = 0.095 * s + Math.sin(standTurn) * 0.075;
          const ankleZ = (s > 0 ? 0.16 : -0.28) + Math.cos(standTurn) * 0.075;
          placeSegment(leg.shin, kneeX, kneeY - 0.03, kneeZ, ankleX, 0.20, ankleZ, 0.36);
        }
        // Water foot: toes forward and slightly out, only the forefoot and
        // toes break the surface (slow bob = occasionally peeking).
        if (leg.foot.visible) {
          const fs = lerp(0.86, 0.7, legSitS);
          const footRx = lerp(0, 0.55, legSitS) + kick * 0.1 * alt;
          const footRy = lerp(Math.PI, -s * 0.4, legSitS);
          const peek = 0.01 + 0.012 * Math.sin(t * 0.65 + (s > 0 ? 0.4 : 1.3)) + kick * 0.05 * alt;
          const flatY = 1;
          const toeTop = fs * (0.146 * Math.cos(footRx) + 0.155 * Math.sin(footRx));
          const fx = lerp(0.13, 0.42 * legSpread, legSitS) * s;
          const fz = lerp(1.30, -0.38, legSitS) + kickZ;
          const fy = lerp(0.12, localWaterAt(fx, fz) + peek - toeTop, legSitS) + kick * 0.02 * alt;
          leg.foot.position.set(fx, fy, fz);
          leg.foot.rotation.set(footRx, footRy, 0);
          leg.foot.scale.set(fs, fs * flatY, fs);
          legTintLocal[li]!.set((kneeX + fx) * 0.5, 0, (kneeZ + fz) * 0.5);
        }
        legWaterPoints[li * 2 + 1]!.set(kneeX, kneeY, kneeZ);
      }

      // Soft body shadow on the deck, offset away from the sun in board space.
      const sunLocalX = sunDir.x * Math.cos(yaw) + sunDir.z * Math.sin(yaw);
      const sunLocalZ = -sunDir.x * Math.sin(yaw) + sunDir.z * Math.cos(yaw);
      deckShadow.position.set(
        -sunLocalX * 0.32,
        0.104,
        lerp(0.30, 0.15, sitSmooth) - sunLocalZ * 0.32,
      );
      deckShadow.scale.set(lerp(0.82, 0.98, sitSmooth), 1, lerp(1.02, 0.9, sitSmooth));
      (deckShadow.material as THREE.MeshBasicMaterial).opacity =
        0.22 * (1 - 0.5 * bodyNight) * (1 - popUp * 0.75) * (0.65 + 0.35 * sitSmooth);

      // Soft rider shadow cast on the water beside the board.
      const sunHorizLen = Math.hypot(sunDir.x, sunDir.z) || 1;
      const shadowOffset = 0.55 + sitSmooth * 0.25;
      const wsx = px - (sunDir.x / sunHorizLen) * shadowOffset;
      const wsz = pz - (sunDir.z / sunHorizLen) * shadowOffset;
      riderWaterShadow.position.set(wsx, heightAt(wsx, wsz) + 0.012, wsz);
      riderWaterShadow.rotation.y = -yaw;
      (riderWaterShadow.material as THREE.MeshBasicMaterial).opacity =
        0.12 * (1 - 0.45 * bodyNight) * (1 - popUp * 0.7);

      for (let li = 0; li < legRigs.length; li++) {
        const leg = legRigs[li]!;
        legWaterPoints[li * 2]!.copy(leg.foot.position).applyMatrix4(boardGroup.matrixWorld);
        legWaterPoints[li * 2 + 1]!.applyMatrix4(boardGroup.matrixWorld);
        if (leg.tint && leg.tint.visible) {
          legTintWorld.copy(legTintLocal[li]!).applyMatrix4(boardGroup.matrixWorld);
          leg.tint.position.set(
            legTintWorld.x,
            heightAt(legTintWorld.x, legTintWorld.z, t) + 0.012,
            legTintWorld.z,
          );
          leg.tint.rotation.y = -yaw + leg.side * 0.06;
          (leg.tint.material as THREE.MeshBasicMaterial).opacity =
            0.62 * legSitS * (1 - 0.35 * bodyNight) * (1 - 0.55 * kick);
        }
      }
      const portrait = camera.aspect < 1;
      if (monkeyMode) {
        // Third-person prototype camera: behind and above the board, monkey
        // fully in frame, horizon kept level, subtle roll following the board.
        const fwdX = Math.sin(yaw);
        const fwdZ = -Math.cos(yaw);
        const dist = portrait ? 4.4 : 3.3;
        const height = portrait ? 2.15 : 1.6;
        camera.position.set(
          px - fwdX * dist,
          boardGroup.position.y + height,
          pz - fwdZ * dist,
        );
        camera.up.set(0, 1, 0);
        const focusY = boardGroup.position.y + 0.42 + 0.35 * popUp;
        camera.lookAt(px + fwdX * 0.6, focusY, pz + fwdZ * 0.6);
        camera.rotateZ(-board.roll * 0.25 - poseLean * 0.25);
        camera.updateMatrixWorld(true);
      } else {
      // First-person head on the board: the camera rides at the head of the
      const proneY = 0.42; // ~0.35 above deck
      const sitY = 0.92; // ~0.85 above deck
      const standY = 1.73; // ~1.65 above deck
      const proneZ = -0.15; // head above the chest, nose stretching ahead
      const sitZ = -0.04;
      const standZ = -0.02;
      const eyeY = lerp(lerp(proneY, sitY, bodySit), standY, popUpS);
      const eyeZ = lerp(lerp(proneZ, sitZ, bodySit), standZ, popUpS);
      // CS-style sway/bob: breathing while sitting, stroke bob while prone,
      // subtle idle sway while standing; the body lags turns via bodyDelta.
      const strokeBob = Math.sin(mov.strokePhase * Math.PI * 2) * 0.012
        * mov.paddleBlend * (1 - bodySit) * (1 - popUpS);
      const headBob = Math.sin(t * 0.7) * 0.010 * (0.35 + 0.65 * bodySit)
        + Math.sin(t * 1.13 + 1.3) * 0.004 * bodySit
        + Math.sin(t * 2.3) * 0.005 * popUpS + strokeBob;
      const camLocal = new THREE.Vector3(
        Math.sin(bodyDelta) * 0.06,
        eyeY + headBob + trimShift * 0.02 * popUp,
        eyeZ + popUp * 0.02 - trimShift * 0.08 * popUp + pivot * 0.09,
      );
      // Head position follows the board's heading and heave, but not its roll:
      // the horizon stays level and calm even while a turtle-roll spins the
      // board 360° underneath the rider (a fully inverted first-person horizon
      // reads as a broken frame, not as a roll).
      const camCos = Math.cos(yaw);
      const camSin = Math.sin(yaw);
      camera.position.set(
        boardGroup.position.x + camLocal.x * camCos - camLocal.z * camSin,
        boardGroup.position.y + camLocal.y,
        boardGroup.position.z + camLocal.x * camSin + camLocal.z * camCos,
      );
      // Gaze leads the body and board: the camera looks where the eyes look
      // (pose.gazeYaw / gazePitch), so a turning board visibly swings into
      // frame and looking down in RIDING shows the board and feet.
      const lookYaw = view ? view.gazeYaw : yaw;
      const lookPitch = pitchOverride() ?? (view ? view.gazePitch : (sit > 0.5 ? 0.36 : 0.135));
      const breathYaw = lookYaw + Math.sin(t * 0.09) * 0.02;
      const cp = Math.cos(lookPitch);
      const lookDir = new THREE.Vector3(
        Math.sin(breathYaw) * cp,
        -Math.sin(lookPitch),
        -Math.cos(breathYaw) * cp,
      );
      camera.up.set(0, 1, 0);
      camera.lookAt(
        camera.position.x + lookDir.x,
        camera.position.y + lookDir.y,
        camera.position.z + lookDir.z,
      );
      // Lean/roll tilts the horizon into turns and cutbacks. The turtle-roll
      // contributes only a smooth, bounded sway (sin of the roll angle) so the
      // view rocks with the roll without ever flipping upside down. Looking
      // back over the shoulder the head steadies: the roll mostly drops out so
      // the incoming wave face reads level over the shoulder.
      const gazeDelta = view
        ? Math.atan2(Math.sin(view.gazeYaw - yaw), Math.cos(view.gazeYaw - yaw))
        : 0;
      const lookBack = Math.min(1, Math.abs(gazeDelta) / 1.6);
      camera.rotateZ(
        (-board.roll * 0.30 - poseLean * 0.42 - Math.sin(turtleRoll) * 0.22) * (1 - 0.7 * lookBack),
      );
      camera.updateMatrixWorld(true);
      }

      stepMovement(animDt, t);

      // Hands disappear from view as the pop-up rises to standing height;
      // feet fade in on the deck once the surfer is standing.
      const armsVisible = popUp < 0.58 && !monkeyMode;
      leftArm.group.visible = armsVisible;
      rightArm.group.visible = armsVisible;
      const feetOpacity = THREE.MathUtils.smoothstep(popUp, 0.28, 0.72);
      feetGroup.visible = feetOpacity > 0.01 && !monkeyMode;
      footMaterial.opacity = feetOpacity;
      footOutlineMat.opacity = 0.72 * feetOpacity;
      shinMaterial.opacity = feetFade;

      const armTempWorld = new THREE.Vector3();
      const crossTmp = new THREE.Vector3();
      // Smoothed, bounded board-local waterline reference for wrist targets.
      armTempWorld.set(0, 0, -0.2).applyMatrix4(boardGroup.matrixWorld);
      armTempWorld.y = heightAt(armTempWorld.x, armTempWorld.z, t);
      const rawRefLocalY = boardGroup.worldToLocal(armTempWorld).y;
      const targetRefLocalY = THREE.MathUtils.clamp(rawRefLocalY, -0.025, 0.055);
      if (animDt > 0) mov.waterRefY += (targetRefLocalY - mov.waterRefY) * (1 - Math.exp(-animDt / 0.45));
      const waterAt = (x: number, z: number): number => heightAt(x, z, t);
      const widthScale = camera.aspect < 1 ? 0.78 : 1;
      const eNorm = THREE.MathUtils.clamp(mov.effort / 1.1, 0, 1.5);
      // Smooth periodic time-warp shifts pull/recovery duty continuously with
      // effort while keeping phase velocity positive and C1-continuous.
      const warpA = THREE.MathUtils.clamp(0.16 - 0.12 * eNorm, -0.12, 0.2);
      const accelReach = THREE.MathUtils.clamp(mov.acceleration * 0.12, -0.04, 0.05);
      const cycleParams = new Array<number>(10).fill(0);

      if (monkeyMode) {
        // No first-person hands in the monkey view: no phantom finger foam.
        for (let k = 0; k < 20; k++) handSplashUniform[k]!.set(0, 0, 0.01, 0);
      }
      for (let idx = 0; idx < (monkeyMode ? 0 : 2); idx++) {
        const rig = idx === 0 ? leftArm : rightArm;
        const rawU = mov.strokePhase + (rig.side > 0 ? mov.armOffset : 0);
        const u = rawU - (warpA * Math.sin(rawU * Math.PI * 2)) / (Math.PI * 2);
        sampleArmCycle(u, mov.paddleBlend, cycleParams);
        // Harder acceleration lengthens forward reach smoothly around the catch.
        const reachWindow = Math.max(0, 1 - cycleParams[8]! * 2.5);
        cycleParams[1]! -= accelReach * reachWindow;
        poseArmAndHand(rig, cycleParams, mov.turnRate, widthScale, mov.popUp, mov.waterRefY, waterAt, animDt, boardGroup, sit);

        // Foam slots: 4 finger waterline puffs + 1 palm boil + 5 wake trail patches.
        const base = idx * 10;
        if (armsVisible) {
          for (let k = 0; k < 4; k++) {
            const slot = handSplashUniform[base + k]!;
            const tip = rig.fingerTipWorld[k]!;
            const tipDepth = waterAt(tip.x, tip.z) - tip.y;
            // Foam sits exactly where each finger shaft pierces the water surface.
            if (tipDepth > 0.004 && fingerCrossingWorld(rig.fingerBaseWorld[k]!, tip, waterAt, crossTmp)) {
              const radius = 0.058 + (k % 2) * 0.006 + Math.min(0.018, tipDepth * 0.16);
              const alpha = THREE.MathUtils.clamp(0.94 + tipDepth * 2, 0.94, 1.0);
              slot.set(crossTmp.x, crossTmp.z, radius, alpha);
            } else if (fingerCrossingWorld(rig.fingerBaseWorld[k]!, tip, waterAt, crossTmp)) {
              // Just-exiting fingertip leaves a small residual froth ring on the meniscus.
              slot.set(crossTmp.x, crossTmp.z, 0.046, 0.68);
            } else {
              slot.set(0, 0, 0.01, 0);
            }
          }
          // Palm boil at the waterline under the heel of the hand.
          handSplashUniform[base + 4]!.set(rig.palmFoam.x, rig.palmFoam.z, 0.078, rig.palmFoam.strength * 0.76);
          for (let j = 0; j < 5; j++) {
            const tr = rig.trail[j]!;
            const slot = handSplashUniform[base + 5 + j]!;
            if (tr.age < 1.3 && tr.strength > 0.01) {
              const alpha = tr.strength * 0.5 * Math.exp(-tr.age * 2.6);
              slot.set(tr.x, tr.z, 0.052 + tr.age * 0.046, alpha);
            } else {
              slot.set(0, 0, 0.01, 0);
            }
          }
        } else {
          for (let k = 0; k < 10; k++) handSplashUniform[base + k]!.set(0, 0, 0.01, 0);
        }
      }

      // Seated leg waterline contact foam (knee / shin entry, peeking foot
      // top) and feet-kick splash patches.
      for (let bi = 0; bi < 8; bi++) bodySplashUniform[bi]!.set(0, 0, 0.01, 0);
      if (legsVisible) {
        for (let li = 0; li < legRigs.length; li++) {
          const foot = legWaterPoints[li * 2]!;
          const knee = legWaterPoints[li * 2 + 1]!;
          const s = legRigs[li]!.side;
          if (legSitS > 0.05 && popUpS < 0.3) {
            const vis = legSitS * (1 - 0.25 * bodyNight) * (1 - popUpS * 2.5);
            // Broken foam ring where the knee / shin enters the water.
            bodySplashUniform[li]!.set(knee.x + s * 0.02, knee.z - 0.02, 0.05 + 0.012 * legSitS, 0.46 * vis);
            bodySplashUniform[6 + li]!.set(knee.x - s * 0.028, knee.z + 0.03, 0.034 + 0.008 * legSitS, 0.32 * vis);
            // Contact foam around the foot top breaking the surface.
            bodySplashUniform[li + 2]!.set(foot.x, foot.z + 0.03, 0.048 + 0.014 * legSitS, 0.3 * vis);
          }
          if (kick > 0.05) {
            const alt = Math.sin(t * 9.0 + (s > 0 ? 0 : Math.PI));
            const k = kick * (0.6 + 0.4 * Math.max(0, alt));
            bodySplashUniform[4 + li]!.set(foot.x, foot.z, 0.13 + 0.11 * k, 0.85 * k * (1 - 0.25 * bodyNight));
          }
        }
      }

      // Monkey kick/paddle splash at the monkey's own foot positions.
      if (monkeyMode && monkey) {
        const mk = Math.max(
          kick,
          THREE.MathUtils.clamp((externalMovement?.effort ?? 0) * 0.35 - 0.2, 0, 0.9),
        );
        if (mk > 0.06) {
          bodySplashUniform[4]!.set(
            monkey.footWorld[0]!.x,
            monkey.footWorld[0]!.z,
            0.11 + 0.1 * mk,
            0.75 * mk,
          );
          bodySplashUniform[5]!.set(
            monkey.footWorld[1]!.x,
            monkey.footWorld[1]!.z,
            0.11 + 0.1 * mk,
            0.75 * mk,
          );
        }
      }

      sky.position.copy(camera.position);
      const nightAmt = THREE.MathUtils.smoothstep(palette.starAlpha, 0.25, 0.85);
      const lowSunAmt = (1 - THREE.MathUtils.smoothstep(sunElevation, 0.05, 0.42)) * (1 - nightAmt);
      sunLight.position.copy(camera.position).addScaledVector(sunDir, 60);
      sunLight.intensity = 0.42 + Math.max(0, Math.sin(sunElevation)) * 1.65 + lowSunAmt * 0.58 + nightAmt * 0.42;
      sunLight.color.copy(colorFromRgb(palette.glitter));
      sunLight.color.lerp(WARM_LIGHT, lowSunAmt * 0.68);
      sunLight.color.lerp(MOON_LIGHT, nightAmt * 0.95);
      hemiLight.color.copy(colorFromRgb(palette.skyHorizon));
      hemiLight.color.lerp(WARM_LIGHT, lowSunAmt * 0.78);
      hemiLight.color.lerp(MOON_AMBIENT, nightAmt * 0.9);
      hemiLight.groundColor.copy(colorFromRgb(palette.seaDeep));
      hemiLight.groundColor.lerp(MOON_LIGHT, nightAmt * 0.25);
      hemiLight.intensity = 1.38 + lowSunAmt * 0.18 + nightAmt * 0.34;
      // Moonlight levels: at night every body/deck material drops toward a
      // dim blue-grey so the deck and hands never read as blinding
      // bluish-white under the moon.
      const moonDim = 1 - 0.55 * bodyNight;
      skinMaterial.color.setHex(0xc98f6c).multiplyScalar(moonDim);
      bodySkinMaterial.color.setHex(0xc98f6c).multiplyScalar(moonDim * 0.95);
      shinMaterial.color.setHex(0xc98f6c).multiplyScalar(moonDim * 0.95);
      footMaterial.color.setHex(0xc98f6c).multiplyScalar(moonDim);
      rashMaterial.color.setHex(0x1c4652).multiplyScalar(1 - 0.30 * bodyNight);
      shortsMaterial.color.setHex(0x12303b).multiplyScalar(1 - 0.22 * bodyNight);
      boardMaterial.color.setScalar(1 - 0.56 * bodyNight);
      boardMaterial.emissive.setRGB(
        0.006 * nightAmt + 0.020 * lowSunAmt,
        0.010 * nightAmt + 0.013 * lowSunAmt,
        0.016 * nightAmt + 0.006 * lowSunAmt,
      );

      if (!skipRender) renderer.render(scene, camera);
    },
  };
}
