
import * as THREE from "three";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import {
  bindArm,
  createArm,
  fingerCrossingWorld,
  poseArmAndHand,
  sampleArmCycle,
  type ArmRig,
} from "./arms.ts";
import {
  applyArmPose,
  armFollow,
  createBodyFollow,
  stepBodyFollow,
  type BodyFollowFrame,
  type BodyFollowState,
} from "./body-follow.ts";
import {
  createArmStroke,
  stepArmStroke,
  type ArmStrokeState,
} from "./arm-stroke.ts";
import {
  blendRideLook,
  createRideCameraHold,
  resizeSceneFov,
  RIDE_CAMERA_EXIT_EPS,
  stepCameraGimbal,
  stepRideCameraHold,
  stepSceneFov,
  type CameraGimbalState,
  type RideCameraHoldState,
  type RideFrame,
  type SceneFovInput,
  type SceneFovState,
} from "./camera-rig.ts";
export { ridingFov } from "./camera-rig.ts";
import {
  BOARD_OUTLINE,
  BODY_LIMBS,
  CALM_WATERLINE_Y,
  DECK_TOP_Y,
  blendedLegAnchors,
  boardFrameLook,
  boardFramePoint,
  deckSurfaceY,
  seatCameraPitch,
  seatedBodyPose,
  standingBodyPose,
  traceBoardOutline,
  type LegAnchors,
  type SeatedBodyPose,
  type StandingBodyPose,
  type Vec3Like,
} from "./body-pose.ts";
export { DECK_TOP_Y, deckSurfaceY, seatedBodyPose } from "./body-pose.ts";
export type { SeatedBodyPose } from "./body-pose.ts";
import {
  type Params,
  type Palette,
  type WaveField,
} from "./wave.ts";
import { seaHeight } from "./sea.ts";
import {
  BOARD_DIMS,
  initialBoardState,
  stepBoard,
  type BoardState,
} from "./board-physics.ts";
import {
  BOARD_TONE,
  DECK_CANVAS,
  DECK_GRAIN,
  DECK_LAYOUT,
  DECK_PALETTE,
  DECK_WEAR,
  deckRegionAt,
  deckWearAmountAt,
  traceDeckOutline,
  traceRoundedRect,
} from "./board-deck.ts";
import {
  BOARD_RAIL_RIM,
  BOARD_WET,
  boardMaterialGlsl,
} from "./board-material.ts";
import { rngFromSeed } from "./rng.ts";
import {
  MAX_WAVES,
  packWavesInto,
  packWavesScratch,
  rideFeedbackGlsl,
  seaDisplayGlsl,
  seaHeightGlsl,
  waveFieldGlsl,
} from "./render/wave-glsl.ts";
import { createLandmarkField } from "./landmark-mesh.ts";
import { RIDE_CAMERA } from "./params.ts";
import { stepRideCamera, type RideCameraState } from "./ride-camera.ts";
export { RIDE_CAMERA };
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
// Display-only foam helpers (wave-glsl.ts seaDisplayGlsl, parity-exempt):
// fragment-side only, never part of the gameplay wave equations.
const DISPLAY_GLSL = seaDisplayGlsl();
// Board-frame wake / rail spray / catch-burst foam (see render/wave-glsl.ts).
const RIDE_GLSL = rideFeedbackGlsl();
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Vector3();
const tmpColor = new THREE.Color();
const BODY_UP = new THREE.Vector3(0, 1, 0);
const bodySegDir = new THREE.Vector3();
const legWaterPoints = Array.from({ length: 4 }, () => new THREE.Vector3());
const legTintLocal = Array.from({ length: 2 }, () => new THREE.Vector3());
const legTintWorld = new THREE.Vector3();
const legWetWorld = new THREE.Vector3();
const tailSplashTmp = new THREE.Vector3();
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

/**
 * Rotate a board-local xz offset about the Y axis by `a` radians, using the
 * same rotation sense as an Object3D's rotation.y. Used by the body
 * follow-through chain to keep the leg anchor deltas consistent with the
 * segment yaw offsets (hips rotate knees, legs/feet trail further).
 */
function rotY(dx: number, dz: number, a: number): { x: number; z: number } {
  const c = Math.cos(a);
  const sn = Math.sin(a);
  return { x: dx * c + dz * sn, z: -dx * sn + dz * c };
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

// Finger separation is solved in src/arms.ts at the rig level (correct dorsal
// splay axis + relaxed curl + wrist presentation), not by a display-only
// post-pass. The old fanFingers() here rotated about fingerDir x dorsal (the
// flexion axis, not the palm normal) and used (0,0,1) instead of the canonical
// dorsal HAND_Z vector, so it bent fingers out of the palm plane in arbitrary
// directions - producing the splayed claw/star silhouette.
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
uniform float uHeave;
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
${SEA_GLSL}
${DISPLAY_GLSL}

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

// Polynomial smooth maximum. Used to combine several per-wave cues (lip
// band, curl pocket, head accent) into one continuous field: unlike a
// per-pixel argmax it never lets one wave replace another between two
// neighbouring pixels, which is what tore the wall and the whitewater into
// patchwork camo.
float smax(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (a - b) / max(k, 1e-4), 0.0, 1.0);
  return mix(b, a, h) + k * h * (1.0 - h);
}

${RIDE_GLSL}

void main() {
  // Camera-in-mesh guard: a fragment nearer than the clamp margin under the
  // eye can only come from the wave mesh folded over the camera. Drop those
  // fragments so a wave passage can never paint a solid dark void across
  // the frame (the camera height clamp in update() is the primary guard).
  if (vViewDist < 0.10) discard;
  vec3 nGeo = normalize(vNormalW);
  if (nGeo.y < 0.0) nGeo = -nGeo;
  // World size of one pixel: the LOD driver for every fine surface detail
  // below. Anything finer than the footprint is faded out so the sea never
  // crawls with aliased texture in the distance.
  float pixelWorld = max(fwidth(vWorld.x), fwidth(vWorld.z));
  float nightAmt = smoothstep(0.45, 0.92, uStarAlpha);
  float lowSunAmt = (1.0 - smoothstep(0.05, 0.45, uSunDir.y)) * (1.0 - nightAmt);
  vec3 lightVec = normalize(mix(vec3(-0.45, 0.62, 0.64), normalize(uSunDir), clamp(max(nightAmt * 0.85, lowSunAmt * 0.55), 0.0, 1.0)));
  vec2 sunH2 = normalize(uSunDir.xz + vec2(1e-4, 1e-4));
  // Day/dusk sunlight strength for the sun path; fades out with the moon.
  float sunBeamAmt = (1.0 - nightAmt) * smoothstep(-0.12, 0.02, uSunDir.y);

  // Per-pixel analytic wave masks from the exact equations in wave.ts
  // (generated GLSL mirror), so the peel-front edge between clean face and
  // whitewater stays razor sharp and matches CPU queries.
  vec4 surf = vec4(0.0);
  float foamAge = 0.0;
  float foamBehind = 0.0;
  float crestField = 0.0;
  // Lip ribbon riding the analytic crest line of the wall, the shadowed
  // curl pocket right under it, and the head (peak) of the wall. All three
  // are smooth maxima over the active waves, so they can never flip from
  // one wave to the next between neighbouring pixels (which speckled the
  // wall into patchwork).
  float lipCore = 0.0;
  float curlPocket = 0.0;
  float peakAccent = 0.0;
  // Peel-front seam on the clean face: a soft shadow just ahead of the
  // breaking lip that makes the peel direction legible. Accumulated per
  // wave (smooth max), never taken from a per-pixel argmax.
  float frontSeam = 0.0;
  // Crest spray (wb-crest-spray): smooth-max accumulators for the fine mist
  // band and droplet grain thrown off the peel front (see iwCrestSpray in
  // render/wave-glsl.ts). Smooth max so overlapping waves never tear the
  // mist between neighbouring pixels.
  float crestSprayMist = 0.0;
  float crestSprayDrop = 0.0;
  // Foam texture coordinates, weighted by how much foam each wave
  // contributes here. A per-pixel argmax over the active waves tore the
  // whitewater into patches wherever two waves tied, so the texture
  // follows a foam-weighted average instead and stays continuous.
  float foamW = 0.0;
  float foamAlongAcc = 0.0;
  float foamDAcc = 0.0;
  float foamAgeAcc = 0.0;
  float foamBehindAcc = 0.0;
  // Wall direction: how far along the strip (from the peak) this pixel
  // sits, weighted by how much standing wall the wave shows here.
  float wallW = 0.0;
  float wallAlongAcc = 0.0;
  for (int i = 0; i < ${MAX_WAVES}; i++) {
    if (i >= uWaveCount) break;
    vec4 core = uWaveCore[i];
    vec4 peel = uWavePeel[i];
    vec4 misc = uWaveMisc[i];
    vec4 sw = sampleWaveGlsl(core, peel, misc, uWaveCap[i], vWorld.xz, uTime);
    vec4 inf = waveInfoGlsl(core, peel, misc, uWaveCap[i], vWorld.xz, uTime);
    surf.x += sw.x;
    surf.y = max(surf.y, sw.y);
    surf.z = max(surf.z, sw.z);
    surf.w = max(surf.w, sw.w);
    crestField = max(crestField, inf.w);

    // Analytic crest line of this wave - the exact equation wave.ts uses
    // (crestZ = speed * (t - arrival)). Everything wave-local is measured
    // from it, so the lip band, the curl pocket and the peel seam all ride
    // the real crest instead of a per-pixel winner.
    float spd = waveSpeedGlsl(core.z);
    float wl = spd * core.z;
    float crestZ = spd * (uTime - core.x);
    float dz = vWorld.z - crestZ;
    // Along-strip coordinate of this wave (the same one-liner the wave core
    // uses: signed distance from the peak along the peel axis).
    float along = misc.z * (vWorld.x - peel.x);
    float vis = waveVisibilityGlsl(core, peel, misc, crestZ) * uWaveCap[i];
    float trunc = waveTruncGlsl(dz, wl);
    // "alive" = the wave really has height here and has not faded out. The
    // wave's own height already carries how far the wall extends along the
    // strip, so this gate needs no separate envelope helper and works with
    // any wave model. It gates every wave-local cue so a spent wave cannot
    // paint a crest.
    float alive = smoothstep(0.05, 0.40, sw.x) * vis * trunc;

    // Lip band: a narrow ribbon exactly on the analytic crest line. It
    // exists for the whole life of the wave, so the unbroken shoulder
    // carries a readable lip instead of only the broken front (the old
    // crest field only existed 1.5 s after the break started).
    float lipW = clamp(wl * 0.030, 0.42, 1.35);
    float lip = exp(-(dz * dz) / (lipW * lipW)) * alive;
    lipCore = smax(lipCore, lip, 0.14);
    // Curl pocket: the concave shadow band just shoreward of the lip.
    float pocket = smoothstep(0.10, 0.85, dz) * (1.0 - smoothstep(1.5, 3.4, dz));
    curlPocket = smax(curlPocket, pocket * alive, 0.12);
    // Head / peak of the wall: a soft accent around the wave's peak so
    // the long wall reads as "head + shoulder" and not a uniform ramp.
    float head = exp(-(along * along) / 196.0);
    peakAccent = smax(peakAccent, head * alive, 0.12);
    // Peel-front seam: a soft shadow on the clean face just ahead of the
    // breaking lip, which makes the peel direction legible at a glance.
    float bf = inf.y / 0.85;
    float seam = exp(-bf * bf) * clamp(sw.w + inf.w, 0.0, 1.0) * (1.0 - sw.z);
    frontSeam = smax(frontSeam, seam * vis, 0.10);
    // Crest spray (wb-crest-spray): fine mist + droplets riding just ahead
    // of this wave's peel front. Gated by the same alive state as the lip
    // plus the break age ramp (no spray before the lip actually pitches);
    // strength rises with face steepness (core.w) and peel speed (peel.z)
    // inside iwCrestSpray.
    float sprayAlive = alive * smoothstepGlsl(0.0, 1.2, uTime - misc.y);
    vec2 sprayIn = iwCrestSpray(inf.y, along, core.w, peel.z, sprayAlive,
      vWorld.xz, uTime, pixelWorld, vViewDist, nightAmt, lowSunAmt);
    crestSprayMist = smax(crestSprayMist, sprayIn.x, 0.10);
    crestSprayDrop = smax(crestSprayDrop, sprayIn.y, 0.06);

    // Foam frame: weighted means, never an argmax.
    float fw = sw.z;
    foamW += fw;
    foamAlongAcc += fw * along;
    foamDAcc += fw * dz;
    foamAgeAcc += fw * inf.x;
    foamBehindAcc += fw * inf.y;
    // Wall axis: weighted mean of the along-strip coordinate.
    float ww = sw.w;
    wallW += ww;
    wallAlongAcc += ww * along;
  }
  float foamWInv = 1.0 / max(foamW, 1e-4);
  float foamAlong = foamAlongAcc * foamWInv;
  float foamD = foamDAcc * foamWInv;
  foamAge = foamAgeAcc * foamWInv;
  foamBehind = foamBehindAcc * foamWInv;
  float wallAlong = wallAlongAcc / max(wallW, 1e-4);
  // Distant waves must not stack their crest lines into a band of stripes
  // on the horizon, so the lip band fades out with distance.
  lipCore *= mix(0.20, 1.0, smoothstep(170.0, 45.0, vViewDist));
  curlPocket *= mix(0.35, 1.0, smoothstep(170.0, 45.0, vViewDist));
  peakAccent *= mix(0.35, 1.0, smoothstep(170.0, 45.0, vViewDist));
  float foamField = clamp(surf.z * uWaveFade, 0.0, 1.0);
  float faceField = clamp(surf.w * uWaveFade, 0.0, 1.0);
  crestField = clamp(crestField * uWaveFade, 0.0, 1.0);

  // ---------------------------------------------------------------------
  // Swell field (the exact analytic base sea the board floats on).
  // wave.ts seaHeight(x,z,t,heave) == baseHeight(p,t) * heave, the same
  // equation the gameplay wave and the board buoyancy read, so shading the
  // swell from this field can never disagree with the physics.
  // ---------------------------------------------------------------------
  float s0 = baseHeight(vWorld.xz, uTime);
  float sEps = 1.10;
  float sx = baseHeight(vWorld.xz + vec2(sEps, 0.0), uTime);
  float sz = baseHeight(vWorld.xz + vec2(0.0, sEps), uTime);
  float swellH = s0 * uHeave;
  vec2 swellGrad = vec2(sx - s0, sz - s0) * (uHeave / sEps);

  // Wind chop. The four analytic sinusoids used to run as perfectly parallel
  // bands across the whole sea - that regular quilt was the "texture-stain"
  // look. They now ride a noise-warped domain and their amplitude is gated
  // by a slow patchy wind field, so the ripples break into scattered
  // cat's-paw patches instead of stripes; a fine octave fades out with the
  // pixel footprint so the distance never crawls with aliased texture.
  vec2 chopUv = vWorld.xz * vec2(2.6, 3.9) + vec2(uTime * 1.3, -uTime * 1.8);
  float c0 = noise2(chopUv);
  // Slow drifting wind field: patches of ruffled water (cat's paws) with
  // calmer lanes between them.
  float pawField = noise2(vWorld.xz * vec2(0.028, 0.046) + vec2(uTime * 0.035, -uTime * 0.026));
  float pawMask = smoothstep(0.40, 0.74, pawField);
  vec2 chopWarp = vec2(
    noise2(vWorld.xz * vec2(0.31, 0.27) + vec2(uTime * 0.08, -uTime * 0.06)),
    noise2(vWorld.xz * vec2(0.24, 0.33) + vec2(-uTime * 0.07, uTime * 0.05))
  ) - 0.5;
  vec2 cw = vWorld.xz + chopWarp * 3.6;
  vec2 chopGrad = vec2(0.0);
  chopGrad += vec2(1.7, 2.4) * cos(dot(cw, vec2(1.7, 2.4)) - uTime * 3.1) * 0.072;
  chopGrad += vec2(-2.3, 1.9) * cos(dot(cw, vec2(-2.3, 1.9)) - uTime * 3.7) * 0.055;
  chopGrad += vec2(3.6, -2.9) * cos(dot(cw, vec2(3.6, -2.9)) - uTime * 4.6) * 0.030;
  chopGrad += vec2(-4.8, -4.1) * cos(dot(cw, vec2(-4.8, -4.1)) + uTime * 5.3) * 0.020;
  chopGrad *= mix(0.30, 1.0, pawMask);
  float cx = noise2(chopUv + vec2(0.15, 0.0)) - c0;
  float cz = noise2(chopUv + vec2(0.0, 0.15)) - c0;
  chopGrad += vec2(cx, cz) * 6.5;
  // Fine ripple octave: only where a pixel still covers less than ~12 cm, so
  // it can never alias into a crawling stain in the distance.
  float ripLod = 1.0 - smoothstep(0.014, 0.11, pixelWorld);
  if (ripLod > 0.002) {
    vec2 rUv = vWorld.xz * vec2(4.6, 13.0) + vec2(uTime * 0.7, -uTime * 2.4);
    float r0 = noise2(rUv);
    chopGrad += vec2(noise2(rUv + vec2(0.09, 0.0)) - r0, noise2(rUv + vec2(0.0, 0.09)) - r0) * 2.4 * ripLod;
  }
  float chopFade = 1.0 - smoothstep(65.0, 210.0, vViewDist);
  // The swell's own slope is real but tiny (~2.6 deg over 15-50 m
  // wavelengths), so on its own it never tilts a highlight. Amplifying it
  // lets each swell roll and catch the light - shading only, the geometry
  // and the physics are untouched.
  float swellTiltGain = 5.2;
  vec3 n = normalize(nGeo
    + vec3(chopGrad.x, 0.0, chopGrad.y) * 2.1 * chopFade
    + vec3(-swellGrad.x, 0.0, -swellGrad.y) * swellTiltGain);

  float sunHigh = smoothstep(0.06, 0.55, uSunDir.y);
  // Prone-view readability: the gameplay eye sits ~1 m over the water, so the
  // sea is seen at a grazing angle and the trough-to-lip tonal separation
  // collapses into one flat teal sheet. Detect the low eye from the camera
  // height (display-only; standing/review highs fall back to the old look)
  // and use proneAmt to restore wall/lip/curl/shoulder contrast. Night keeps
  // 30% of the boost so the moonlit silhouette is not washed out.
  float proneView = 1.0 - smoothstep(1.35, 2.6, cameraPosition.y);
  float proneAmt = proneView * (1.0 - nightAmt * 0.7);
  // Time-of-day sea tint (display-only): the water body itself must take the
  // light - warm amber-rose under a low sunset sun, dark moonlit blue at
  // night - instead of keeping the noon mint/teal under every sky.
  vec3 seaTint = mix(
    mix(vec3(1.0), vec3(1.32, 0.80, 0.55), lowSunAmt),
    vec3(0.36, 0.46, 0.96),
    nightAmt
  );
  vec3 deepTone = uSeaDeep * mix(vec3(0.22, 0.4, 0.38), vec3(0.28, 0.52, 0.46), sunHigh) * seaTint;
  vec3 shallowTone = uSeaShallow * mix(vec3(0.2, 0.32, 0.32), vec3(0.3, 0.6, 0.56), sunHigh) * seaTint;
  // Height bands span the default walls (params heightMin 1.0 / heightMax
  // 1.5 m surf-report height; rendered crests still reach ~5 m after the
  // heightScale/shoal amplification) so the trough-to-lip gradient still
  // reads across the whole face instead of saturating halfway up.
  float crestLift = smoothstep(-0.4, 3.4, vHeight);
  float facetLight = clamp(dot(n, lightVec), 0.0, 1.0);
  float toneMix = clamp(crestLift * (0.22 + 0.08 * proneAmt) + (facetLight - 0.68) * 0.95, 0.0, 0.46);
  vec3 col = mix(deepTone, shallowTone, toneMix);

  // Sculpted wall: dark trough -> mid-face -> lit upper lip gradient driven by
  // the analytic shoreward slope, height and facet light, so the wall reads as
  // a curving 3D surface instead of one flat dark stripe.
  float slopeFace = smoothstep(0.02, 0.42, nGeo.z);
  // Prone: widen the face mask so the unbroken shoulder also takes the wall
  // tone instead of only the steepest approaching section.
  float faceMask = clamp(faceField * (0.85 + 0.35 * slopeFace) * (1.0 + 0.22 * proneAmt), 0.0, 1.0);
  float faceBlend = smoothstep(0.06, 0.56, faceMask);
  // Which way the wave face turns relative to the sun/moon azimuth: the
  // sun-facing flank lifts while the lee flank falls into shade.
  float faceFacing = clamp(dot(normalize(vec2(nGeo.x, nGeo.z) + vec2(1e-5)), sunH2), -1.0, 1.0);
  float faceRelief = iwFaceReliefWeight(faceFacing, sunHigh, lowSunAmt, nightAmt);
  float crestLiftFace = smoothstep(0.15, 4.0, vHeight);
  float wallGrad = clamp(crestLiftFace * 0.40 + slopeFace * 0.32 + (facetLight - 0.55) * 0.50
    + faceFacing * 0.14 * max(sunHigh, max(lowSunAmt * 0.8, nightAmt * 0.35))
    + proneAmt * 0.14 * clamp(slopeFace + crestLiftFace, 0.0, 1.0), 0.0, 1.0);
  float faceLift = smoothstep(mix(0.08, 0.06, proneAmt), mix(0.92, 0.78, proneAmt), wallGrad);
  vec3 faceDarkBase = uFaceDark * mix(vec3(0.20, 0.16, 0.17), vec3(0.24, 0.20, 0.20), sunHigh) * (1.0 + lowSunAmt * 2.4) * seaTint;
  vec3 faceLipTint = uFaceDark * mix(vec3(0.40, 0.46, 0.50), vec3(0.46, 0.54, 0.56), sunHigh) * (1.0 + lowSunAmt * 1.1) * seaTint;
  // The standing wall is a backlit face: it must stay clearly DARKER than
  // the open water in front of it. The old code lifted the upper face all
  // the way onto the sunlit teal (shallowTone * 0.92), which at noon made
  // the wall exactly the colour of the open sea - the wave then had no
  // silhouette at all from a prone eye. The lip is now carried by a lit
  // rim on the crest instead of by washing the whole face out.
  faceLipTint = mix(faceLipTint, deepTone * 1.30, 0.30);
  vec3 faceTone = mix(faceDarkBase, faceLipTint, faceLift);
  faceTone *= faceRelief;
  // Silhouette guarantee: the wall is never brighter than the open water
  // in front of it, at any hour. The floor keeps the night wall from
  // collapsing into black.
  float wallLum = dot(faceTone, vec3(0.30, 0.60, 0.10));
  float seaLum = dot(col, vec3(0.30, 0.60, 0.10));
  faceTone *= clamp(seaLum * 0.78 / max(wallLum, 1e-5), 0.45, 1.0);
  // Sunset beauty pass: warm ember rim on the upper face and lip under the
  // low sun, so the shoulder silhouette reads warm instead of merely dark.
  faceTone += vec3(0.30, 0.12, 0.03) * lowSunAmt * faceLift * 0.22;
  // Moon rim lifts the dark shoulder just enough to keep the wave readable.
  faceTone += vec3(0.026, 0.050, 0.108) * faceLift * nightAmt * (0.45 + 0.55 * slopeFace);
  // Curl/lip shading: a shadowed pocket directly beneath the crest lip and
  // a lit rim along the crest top. Both ride the analytic crest line, so
  // the curl reads on the unbroken shoulder as well as at the breaking
  // front (the old crest field only existed after the wave had been
  // breaking for 1.5 s).
  float curlShadow = smoothstep(0.12, 0.60, curlPocket) * (0.30 + 0.70 * smoothstep(0.08, 0.58, nGeo.z));
  faceTone *= 1.0 - (0.36 + 0.16 * proneAmt) * curlShadow;
  float lipRim = smoothstep(0.22, 0.78, lipCore) * (0.40 + 0.60 * smoothstep(0.32, 0.78, nGeo.y));
  faceTone += uGlitter * vec3(0.17, 0.16, 0.12) * lipRim * (0.55 + 0.45 * sunHigh + 0.35 * proneAmt * sunHigh);
  // Moonlit crest rim: cool silver-blue lift so the lip reads under the moon
  // instead of falling into the indigo open sea.
  faceTone += vec3(0.030, 0.052, 0.090) * nightAmt * lipRim * (0.55 + 0.45 * proneAmt);
  // Peel-front seam: a soft shadow on the clean face just ahead of the
  // breaking lip makes the peel direction legible at a glance.
  faceTone *= 1.0 - (0.18 + 0.10 * proneAmt) * frontSeam;
  // Shoulder/arm direction: a clear tonal gradient along the peel axis away
  // from the peak darkens the far shoulder, so the wave's travel direction
  // reads immediately (gated by wave presence so open water stays even).
  // The axis is the face-weighted mean, so it never tears between pixels.
  float shoulderFade = smoothstep(2.0, 30.0, wallAlong) * clamp(faceField + crestField, 0.0, 1.0);
  faceTone *= 1.0 - (0.20 + 0.08 * proneAmt) * shoulderFade;
  col *= 1.0 - (0.12 + 0.06 * proneAmt) * shoulderFade;
  // Defined peak: the head of the wall is the brightest part of the lip,
  // so the wave reads as a head with a shoulder running away from it
  // instead of one uniform ramp.
  faceTone *= 1.0 + 0.28 * peakAccent * faceLift;
  col = mix(col, faceTone, faceBlend * 0.95);
  // Face grain: low-frequency noise streaks along the wall. A periodic
  // sine was used before and read as painted stripes on the face.
  float faceStreak = noise2(vec2(vWorld.x * 0.85 + c0 * 3.0, vWorld.z * 0.22 + 5.7));
  col = mix(col, faceLipTint * 1.25, smoothstep(0.62, 1.0, faceStreak) * faceBlend * 0.05);

  // ---------------------------------------------------------------------
  // Swell readability (prone view).
  // The base swell is only ~0.26 m tall spread over 15-50 m wavelengths: a
  // 2.6 deg tilt that a prone eye 0.45 m above the water cannot read as
  // shape, so the open sea collapsed into one flat teal sheet with a quilt
  // of texture bands. Here the swell is shaded from its own analytic field
  // (baseHeight * uHeave, the same equation the board floats on): the
  // crest shoulder catches the light, the trough behind it falls into
  // shade, and the sun-facing flank of every swell turns toward the sun.
  // No fake geometry - the rendered swell IS the gameplay swell.
  // ---------------------------------------------------------------------
  float swellOpen = 1.0 - faceBlend;
  float swellN = swellH / 0.257;
  // Narrow, soft bands: the old wide ramp painted a flat teal blob over
  // every swell crest, which is exactly the "flat blotchy stain band" the
  // prone view showed. Only the very top of the swell is lifted now, and
  // the lift is broken up by the wind-chop noise so it is never flat paint.
  float swellCrest = smoothstep(0.52, 1.06, swellN);
  float swellTrough = smoothstep(0.42, 1.02, -swellN);
  float swellTex = mix(0.78, 1.22, c0);
  float swellFacing = clamp(dot(normalize(swellGrad + vec2(1e-6, 1e-6)), sunH2), -1.0, 1.0);
  // Pale teal crest, never foam-white: this is water catching the light,
  // not breaking water, so it must never compete with the whitewater.
  vec3 swellLitTone = mix(shallowTone * 1.15, uFoam * vec3(0.40, 0.56, 0.58), 0.20);
  col = mix(col, swellLitTone, swellCrest * (0.11 + 0.09 * proneAmt) * swellOpen * swellTex);
  col *= 1.0 - (0.09 + 0.07 * proneAmt) * swellTrough * swellOpen;
  col *= 1.0 + 0.09 * swellFacing * swellOpen;
  // Cat's-paw patches: wind-ruffled water goes slightly darker and matte,
  // so the open sea breaks into readable patches of ruffled and calm water
  // instead of one uniform teal fill.
  float pawTone = pawMask * swellOpen;
  col *= 1.0 - 0.07 * pawTone;
  // Near-field surface grain: a fine, footprint-limited brightness ripple
  // so the close water carries texture instead of painted flat colour.
  if (ripLod > 0.002) {
    float grain = noise2(vWorld.xz * vec2(3.4, 9.5) + vec2(uTime * 0.45, -uTime * 1.7)) - 0.5;
    col *= 1.0 + 0.09 * grain * ripLod;
  }

  // Grazing sky reflection: one smooth horizon gradient, distance-only.
  // The old fresnel(normal) * (1 - faceBlend) term split the grazing
  // reflection into two parallel rails running to the horizon after pop-up,
  // so neither the perturbed normal nor faceBlend gates it any more.
  float farBias = smoothstep(14.0, 130.0, vViewDist);
  vec3 reflNear = mix(vec3(0.30, 0.44, 0.48), vec3(0.30, 0.42, 0.62), nightAmt);
  vec3 reflFar = mix(vec3(0.55, 0.64, 0.64), vec3(0.48, 0.58, 0.78), nightAmt);
  vec3 reflectionSky = mix(uSkyHorizon * reflNear, uSkyHorizon * reflFar, farBias);
  col = mix(col, reflectionSky, iwSkyReflectionWeight(farBias));

  // Whitewater lifecycle (adapted from ShoreBreak by Christopher Canavan,
  // MIT; see docs/shorebreak-foam-note.md), reworked as broken, torn,
  // cascading foam at every distance: ragged advancing front, cascade
  // tongues streaming shoreward, warped torn holes, and crisp crest/front
  // flecks. Screen-space LOD fades only sub-pixel octaves, so the torn
  // structure and flecks stay visible at 20-30 m as well as close range.
  float foamAlpha = 0.0;
  vec3 foamTone = uFoam;
  float lodHi = 1.0 - smoothstep(0.22, 0.55, pixelWorld * 3.4);
  if (foamField > 0.004) {
    // Display model lives in seaDisplayGlsl (iwWhitewaterAlpha) so the same
    // coverage/alpha formula is compiled by the deterministic density probe.
    vec4 ww = iwWhitewaterAlpha(vec2(foamAlong, foamD), foamField, foamAge, foamBehind,
      pixelWorld, uTime, lowSunAmt, proneAmt);
    foamAlpha = ww.x;
    float litRaw = ww.z;
    vec3 foamShadow = mix(uFoam * mix(0.78, 0.70, proneAmt), shallowTone * 1.12, 0.24 - 0.06 * proneAmt);
    vec3 foamMid = mix(uFoam * 0.92, shallowTone * 1.20, 0.10);
    float lit = mix(litRaw, floor(litRaw * 3.0 + 0.5) / 3.0, 0.22 * (1.0 - lodHi));
    vec3 foamToneLit = mix(foamShadow, foamMid, smoothstep(0.18, 0.58, lit));
    foamToneLit = mix(foamToneLit, uFoam, smoothstep(0.56, 0.90, lit));
    float foamCap = mix(0.90, 0.80, lowSunAmt);
    foamTone = mix(foamToneLit, uFoam * mix(0.94, 1.0, lit), ww.w);
    // Thin foam at the torn boundary: alpha compositing already lets the
    // water show through, so keep the edge colour clean white. The old
    // pre-mix toward shallowTone double-darkened the foam grain and read as
    // a dirty grey slush fringe along the whitewater edge. Gate the lift by
    // the analytic foamField AND alpha thickness so the clean white margin
    // dissolves smoothly into the sculpted interior instead of a grey fringe.
    float foamThin = 1.0 - foamAlpha / max(foamCap, 0.001);
    vec3 edgeFoamTone = mix(uFoam * 0.96, uFoam, 0.70);
    float edgeLift = max(
      1.0 - smoothstep(0.05, 0.30, foamField),
      smoothstep(0.10, 0.85, foamThin) * 0.70
    );
    foamTone = mix(foamTone, edgeFoamTone, clamp(edgeLift * 0.90, 0.0, 0.90));
    // Beauty pass on the freshest whitewater only: at night the breaking
    // front catches a cool moonlit lift so it reads over dark water; at low
    // sun it picks up a faint golden cast. Older veils stay dim and neutral.
    float freshFoam = 1.0 - smoothstep(0.1, 2.4, foamBehind);
    foamTone += vec3(0.034, 0.056, 0.094) * nightAmt * freshFoam;
    foamTone = mix(foamTone, foamTone * vec3(1.08, 0.99, 0.84), lowSunAmt * freshFoam * 0.5);
  }
  // Camera-inside-foam guard: when the eye is surrounded by whitewater the
  // full-strength bright foam sheet fills the whole frame and whites the
  // image out. The foam strength is therefore also sampled at the camera
  // position itself: while the camera sits inside the broken section, foam
  // across the surrounding frame reads as translucent aerated water instead
  // of opaque paint (alpha and whiteness ease down with distance from the
  // eye), so riding through the broken section keeps the sea, board and arms
  // readable underneath. From outside the foam (camFoam ~ 0) the whitewater
  // renders exactly as before.
  float camFoam = 0.0;
  for (int cf = 0; cf < ${MAX_WAVES}; cf++) {
    if (cf >= uWaveCount) break;
    vec4 swc = sampleWaveGlsl(uWaveCore[cf], uWavePeel[cf], uWaveMisc[cf], uWaveCap[cf], cameraPosition.xz, uTime);
    camFoam = max(camFoam, swc.z);
  }
  float camInFoam = smoothstep(0.25, 0.7, clamp(camFoam * uWaveFade, 0.0, 1.0)) *
    (1.0 - smoothstep(6.0, 30.0, vViewDist));
  foamAlpha *= 1.0 - 0.5 * camInFoam;
  foamTone = mix(foamTone, mix(foamTone, shallowTone, 0.45), camInFoam * 0.75);
  col = mix(col, foamTone, foamAlpha);

  // Crest lip ribbon: a thin ragged white line following the analytic crest
  // across both the breaking front and unbroken shoulder, chewed by the same
  // multi-octave noise and perforated by lace holes so the lip reads as a
  // defined rolling edge instead of scattered paint blobs.
  float cf1 = noise2(vec2(vWorld.x * 2.3 + 3.7, vWorld.z * 2.9 - uTime * 0.22));
  float cf2 = noise2(vec2(vWorld.x * 5.6 - uTime * 0.40, vWorld.z * 6.6 + 1.9));
  float cf3 = noise2(vec2(vWorld.x * 12.5 + 5.1, vWorld.z * 14.0 - uTime * 0.42));
  float cf4 = noise2(vec2(vWorld.x * 25.0 - 2.7, vWorld.z * 28.0 + uTime * 0.50));
  float fleckSum = cf1 * 0.35 + cf2 * 0.29 + cf3 * 0.21 + cf4 * 0.15;
  float upnessHard = smoothstep(0.34, 0.52, nGeo.y + (cf3 - 0.5) * 0.30 + (cf2 - 0.5) * 0.14);
  float envCrest = crestField * upnessHard;
  float lipRaw = smoothstep(2.0, 0.4, foamBehind) * smoothstep(-0.35, 0.3, foamBehind) * smoothstep(0.03, 0.20, foamField);
  float envLip = lipRaw * smoothstep(0.34, 0.52, nGeo.y + (cf4 - 0.5) * 0.28 + (cf2 - 0.5) * 0.16);
  float holeCut = smoothstep(0.56, 0.66, noise2(vec2(vWorld.x * 1.25 + 7.3, vWorld.z * 1.65 - uTime * 0.18)));
  // Analytic lip band: the narrow ribbon measured from the real crest line
  // of every live wave (accumulated in the wave loop above). It exists for
  // the whole life of the wave, so the unbroken shoulder carries a
  // continuous lip band - the old crest field only existed once the wave
  // had been breaking for 1.5 s, which left the standing wall with no lip
  // at all. This is the single strongest readability cue from a prone eye.
  float lipSignal = lipCore * (0.55 + 0.45 * upnessHard);
  // Prone: nudge the lip band gate down so the crest line stays continuous
  // across the shoulder instead of breaking into scattered fragments.
  float lipBand = smoothstep(0.14, 0.42, max(max(envCrest, envLip), lipSignal) + (cf2 - 0.5) * 0.12 + 0.08 * proneAmt);
  float crestWhite = smoothstep(0.56 - 0.06 * proneAmt, 0.72 - 0.06 * proneAmt, fleckSum * 0.85 + 0.30 * lipBand - 0.28 * holeCut);
  float crestGateOn = smoothstep(0.05, 0.15, max(max(envCrest, envLip), lipSignal));
  float crestTotal = clamp(crestWhite * crestGateOn * (1.0 - foamAlpha * 0.75) * (1.0 - 0.55 * camInFoam), 0.0, mix(0.86, 0.76, lowSunAmt));
  float crestGrain = clamp(0.5 + (cf3 - 0.5) * 1.0 + (cf4 - 0.5) * 0.9, 0.0, 1.0);
  vec3 crestTint = mix(uFoam * 0.90, uFoam, mix(0.55, crestGrain, lodHi));
  col = mix(col, crestTint, crestTotal);

  // Crest spray compositing (wb-crest-spray): the mist band rides just ahead
  // of the peel front on the clean face, so it stays translucent and OFF the
  // whitewater body - gated by (1 - foamAlpha) and the camera-in-foam guard
  // it can never stack on the foam sheet or white out the frame, and its
  // alpha caps keep the peel front legible through it. Night pulls the mist
  // down to a cool, faint moonlit veil; a low sun adds a faint warm cast.
  float sprayGate = (1.0 - foamAlpha) * (1.0 - 0.85 * camInFoam);
  crestSprayMist *= sprayGate;
  crestSprayDrop *= sprayGate;
  vec3 sprayMistTone = mix(uFoam * 0.84, uFoam * vec3(0.38, 0.47, 0.66), nightAmt);
  sprayMistTone = mix(sprayMistTone, sprayMistTone * vec3(1.12, 1.00, 0.82), lowSunAmt * 0.5);
  vec3 sprayDropTone = mix(uFoam * 0.98, uFoam * vec3(0.42, 0.52, 0.74), nightAmt);
  col = mix(col, sprayMistTone, crestSprayMist);
  col = mix(col, sprayDropTone, crestSprayDrop);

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
  // Hull contact shadow: the dark band of water hugging the rail (the
  // board's own shadow plus the refracted dark under the hull). It is what
  // makes the board read as floating ON the water instead of pasted over
  // it, so it sits under the foam collar, not on top of it.
  float hullShadow = smoothstep(0.0, 0.018, boardSdf) * (1.0 - smoothstep(0.018, 0.135, boardSdf));
  col *= 1.0 - 0.38 * hullShadow * (1.0 - foamAlpha);
  // Waterline foam collar: only with board speed, wave energy or the pop-up
  // burst. Calm flat water keeps the hull contact shadow and a faint contact
  // line (<= 0.05 alpha), never the white foam ring around the board.
  float waveEnergy = clamp(max(max(foamField, crestField),
    max(faceField * 0.55, surf.x * 0.22)), 0.0, 1.0);
  float waterlineEnergy = iwWaterlineEnergy(uBoardSpeed, waveEnergy, uRideBurst.x);
  float waterlineFoam = iwWaterlineFoam(boardLocal, boardSdf, vWorld.xz, uTime,
    waterlineEnergy, foamAlpha, nightAmt);
  col = mix(col, uFoam, waterlineFoam);

  // Ride feedback (pop-up success): board-frame wake trail streaming behind
  // the tail, rail-spray streaks, and the one-shot catch burst. Computed in
  // the boardLocal frame above so it moves rigidly with the board; kept
  // under the wave's own whitewater so the two never fight for attention.
  float rideFoam = boardRideFoam(boardLocal, uTime) * (1.0 - foamAlpha) * (1.0 - waterlineFoam);
  col = mix(col, uFoam, rideFoam);

  // Hand waterline contact foam and pull wake: irregular flat-colour froth patches
  // with lacy bubble holes and a brighter churned core where palms, wrists and
  // fingers pierce the surface or pull back beneath it.
  // Contact shadow first: the palm blocks the low sun, so the water right
  // under the hand is darker than the open sea. The shadow is what makes the
  // hand read as *touching* the water instead of hovering over it, and it
  // survives wherever the froth itself is clipped by the frame edge.
  for (int hIdx = 0; hIdx < 20; hIdx++) {
    vec4 hs = uHandSplash[hIdx];
    if (hs.w > 0.01 && (hIdx == 4 || hIdx == 14)) {
      float dHand = length(vWorld.xz - hs.xy);
      float shade = 1.0 - smoothstep(hs.z * 0.18, hs.z * 0.92, dHand);
      col *= 1.0 - 0.30 * shade * hs.w;
    }
  }
  for (int hIdx = 0; hIdx < 20; hIdx++) {
    vec4 hs = uHandSplash[hIdx];
    if (hs.w > 0.01) {
      float dHand = length(vWorld.xz - hs.xy);
      float splashNoise = noise2(vWorld.xz * 85.0 + vec2(uTime * 1.9, -uTime * 1.6)) * 0.62 +
        noise2(vWorld.xz * 190.0 - vec2(uTime * 2.5, uTime * 2.1)) * 0.38;
      float rad = hs.z * (0.88 + 0.3 * splashNoise);
      // Crisp lacy edge instead of a soft cotton puff: the outer fade is
      // narrow and gated by the same bubble noise.
      float outer = 1.0 - smoothstep(rad * 0.80, rad * 0.99, dHand);
      // Broken patches rather than a solid disc: the noise decides where the
      // froth actually bunches, so the collar reads as churned water.
      float lacy = smoothstep(0.34, 0.52, splashNoise);
      float core = 1.0 - smoothstep(0.0, rad * 0.60, dHand);
      // A thin bright meniscus right at the outer edge: the crisp waterline
      // ring that says "this hand is in the water".
      float rim = smoothstep(rad * 0.84, rad * 0.93, dHand) * (1.0 - smoothstep(rad * 0.93, rad * 1.0, dHand));
      float alpha = outer * (0.12 + 0.60 * lacy + 0.34 * core) * hs.w + rim * 0.46 * hs.w;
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

  // Backlit subsurface glow: thin water in the pitching lip and upper wave
  // face transmits light when the eye looks toward the sun across the wave
  // (the classic glowing jade lip). Display-only, driven by the analytic
  // face/foam masks already computed above; the same sun-direction term is
  // reused by the horizon fog pass below.
  vec2 toFragH = vWorld.xz - cameraPosition.xz;
  float toFragLen = max(length(toFragH), 0.001);
  vec2 sunH = uSunDir.xz / max(length(uSunDir.xz), 0.001);
  float towardSun = pow(clamp(dot(toFragH / toFragLen, sunH), 0.0, 1.0), 3.0);
  float thinWater = smoothstep(0.85, 3.4, vHeight) * (1.0 - foamAlpha) * (1.0 - waterlineFoam);
  float sssDay = max(sunHigh, lowSunAmt * 0.8 + nightAmt * 0.22);
  float sssAmt = towardSun * thinWater * (0.30 + 0.70 * faceField) * sssDay;
  vec3 sssTone = mix(vec3(0.05, 0.34, 0.26) * (1.0 - nightAmt * 0.72), vec3(0.025, 0.065, 0.17), nightAmt);
  col += sssTone * sssAmt;

  // Twin reflection streaks removed entirely. Normal-driven sun/moon paths,
  // sunPath/tightSpec glitter and fresnel*faceBlend reflection were split by
  // wave-face normals into two parallel rails to the horizon after pop-up.
  // The coherent sun and moon paths below use only the sea plane + light
  // azimuth + camera xz, so each stays one column and cannot split.
  col = mix(col, vec3(0.48, 0.27, 0.09), lowSunAmt * 0.045 * (1.0 - foamAlpha));
  // Night body lift: the old flat (0.030,0.048,0.070) wash was what turned
  // the deep sea grey-blue. A tiny blue-biased lift keeps the water body
  // readable without washing the indigo out.
  col += vec3(0.003, 0.008, 0.024) * nightAmt * (1.0 - foamAlpha);
  float glintAmount = iwNaturalGlitter(vWorld.xz, uTime, vViewDist, uGlitterStrength) *
    mix(1.0, 0.55, nightAmt) *
    (1.0 - clamp(foamAlpha + waterlineFoam + rideFoam, 0.0, 1.0));
  col = mix(col, uGlitter, glintAmount);
  // Single coherent sun path: one column from the sun azimuth toward the
  // camera, broken into drifting glints. Same geometric construction as the
  // moon path below (no surface normal, faceBlend or geoSlope), so it cannot
  // split into twin rails. Warm gold at noon, amber-rose under a low sun.
  // Near noon the horizontal sun vector degenerates; blend to a fixed
  // front-right azimuth so the path stays continuous instead of popping.
  float beamLen = length(uSunDir.xz);
  vec2 beamDir = mix(vec2(0.42, -0.91), uSunDir.xz / max(beamLen, 1e-4), smoothstep(0.02, 0.16, beamLen));
  float sunColumn = iwSunColumnWeight(vWorld.x, vWorld.z, cameraPosition.x, cameraPosition.z, beamDir.x, beamDir.y, uTime, vViewDist, sunBeamAmt, lowSunAmt, uGlitterStrength) *
    (1.0 - clamp(foamAlpha + waterlineFoam + rideFoam, 0.0, 1.0));
  vec3 sunBeamTone = mix(vec3(1.0, 0.95, 0.80), vec3(1.0, 0.56, 0.24), lowSunAmt * 0.85);
  col += sunBeamTone * sunColumn * mix(0.42, 0.62, lowSunAmt);
  // Single coherent moon path: one column from the moon azimuth toward the
  // camera, broken into drifting glints by anisotropic noise. Uses only the
  // world plane + moon horizontal direction (no surface normal, faceBlend or
  // geoSlope), so it can never split into twin rails.
  float moonPath = iwMoonPathWeight(vWorld.x, vWorld.z, cameraPosition.x, cameraPosition.z, uSunDir.x, uSunDir.z, uTime, vViewDist, nightAmt, uGlitterStrength) *
    (1.0 - clamp(foamAlpha + waterlineFoam + rideFoam, 0.0, 1.0));
  col += vec3(0.62, 0.78, 1.0) * moonPath * 0.62;

  // Distant sea atmospheric haze: mid-distance water softens first, then the
  // far water dissolves toward the horizon tone so it recedes instead of
  // holding a hard band. Kept darker than the sky so no cream horizon sheet.
  // It breathes with the landmark haze by time of day: denser and a touch
  // warmer under a low sun, thinner at night so the shore silhouette keeps an
  // edge against the horizon.
  float fog = iwSeaHazeWeight(vViewDist, lowSunAmt, nightAmt);
  float farHaze = smoothstep(90.0, 320.0, vViewDist);
  vec3 fogTone = uSkyHorizon * mix(vec3(0.44, 0.52, 0.55), vec3(0.72, 0.78, 0.80), farHaze);
  fogTone = min(fogTone, vec3(0.50, 0.60, 0.64));
  fogTone = mix(fogTone, uGlitter * vec3(0.30, 0.30, 0.24), lowSunAmt * 0.4);
  // Sunset beauty pass: far water toward the low sun picks up the horizon
  // ember (guarded against degenerate horizontal directions so no NaN can
  // discard triangles), still clamped darker than the sky. towardSun / sunH
  // were computed for the subsurface pass above and are reused here.
  vec3 emberTone = min(vec3(0.34, 0.20, 0.10), uSkyHorizon * vec3(0.55, 0.38, 0.30));
  fogTone = mix(fogTone, emberTone, lowSunAmt * towardSun * 0.65);
  col = mix(col, fogTone, fog);

  // 1-LSB hash dither on the sea too: the long trough-to-horizon dark ramps
  // (especially dusk and night) otherwise show visible 8-bit banding steps.
  col += (hash21(gl_FragCoord.xy) - 0.5) * (1.6 / 255.0);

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

// Three-octave value fbm: one evaluation carries the cloud body shape, a
// second low-frequency field modulates regional coverage so the sky never
// reads as an even wash of the same blob pattern.
float fbm2(vec2 p) {
  return 0.52 * noise2(p) + 0.30 * noise2(p * 2.13 + 17.1) + 0.18 * noise2(p * 4.41 + 41.3);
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

  // Moonlight: soft wide halo plus small disc when stars are out. A broader
  // low-power halo keeps the moon reading as a light source, not a sticker.
  float night = smoothstep(0.12, 0.65, uStarAlpha);
  float moonDot = max(dot(d, sunDir), 0.0);
  float moon = pow(moonDot, 5.0) * 0.05 + pow(moonDot, 18.0) * 0.18 +
    pow(moonDot, 120.0) * 0.28 + smoothstep(0.99950, 0.99980, moonDot) * 0.78;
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

    // Faint galactic band: a dense field of micro-stars plus a whisper of
    // nebulosity along a fixed great circle, so deep night reads as a real
    // sky instead of a uniform sprinkle. Gated to a narrow band and damped
    // near the horizon; subtle enough to never fight the moon.
    float galDot = dot(d, normalize(vec3(0.52, 0.58, 0.63)));
    float galBand = exp(-galDot * galDot / 0.035);
    if (galBand > 0.01) {
      vec3 cell3 = floor(d * 560.0);
      float r3 = starHash(cell3 + vec3(31.0, 17.0, 7.0));
      float point3 = smoothstep(0.40, 0.10, length(fract(d * 560.0) - 0.5));
      col += vec3(0.74, 0.80, 0.94) * step(0.9968, r3) * point3 * night * galBand *
        smoothstep(0.02, 0.22, d.y) * 0.9;
      col += vec3(0.055, 0.070, 0.11) * night * galBand * smoothstep(0.02, 0.30, d.y) * 0.55;
    }
  }

  // Clouds: sparse soft cumulus on a slow wind drift, projected onto the sky
  // dome so turning parallaxes them correctly. Day: bright soft bodies with
  // gently shaded cores; low sun: warm ember underlight toward the sun
  // azimuth (clouds catch the sunset); night: barely-there dark silhouettes
  // with a faint moonlit rim. Density fades out near the horizon so the
  // coast line and landmarks stay clean, and the whole layer stays light
  // enough to read as atmosphere, never weather that hides the world.
  vec3 cloudTint = vec3(0.0);
  float cloudAlpha = 0.0;
  if (d.y > 0.02) {
    vec2 cuv = d.xz / max(d.y, 0.12) * 0.9 + vec2(uTime * 0.0065, uTime * 0.0041);
    float f = fbm2(cuv);
    float cover = fbm2(cuv * 0.36 + vec2(7.7, 2.3));
    float density = smoothstep(0.44, 0.68, f * (0.52 + 0.48 * cover));
    if (density > 0.002) {
      float horizonFade = smoothstep(0.06, 0.20, d.y);
      vec3 base = mix(uSkyHorizon, uSkyTop, clamp(h + 0.22, 0.0, 1.0));
      vec3 lit = mix(base, vec3(1.0), 0.62);
      float core = smoothstep(0.60, 0.88, f);
      vec3 shade = base * 0.86;
      vec3 dayCol = mix(lit, shade, core * 0.5);
      float sunAff = pow(max(dot(d, sunDir), 0.0), 2.5);
      vec3 ember = mix(uGlitter, vec3(1.0, 0.42, 0.10), 0.4);
      vec3 duskCol = mix(dayCol, ember, clamp(lowSun * (0.2 + 0.8 * sunAff), 0.0, 0.9));
      vec3 nightCol = base * 0.66 + vec3(0.008, 0.014, 0.024);
      nightCol += vec3(0.045, 0.062, 0.09) * pow(max(dot(d, sunDir), 0.0), 10.0);
      cloudTint = mix(duskCol, nightCol, night);
      cloudAlpha = density * horizonFade * mix(0.36 + 0.22 * lowSun, 0.13, night);
    }
  }
  col = mix(col, cloudTint, cloudAlpha);

  // 1-LSB hash dither: breaks 8-bit gradient banding in the long dusk and
  // night ramps without shifting the average colour.
  col += (hash21(gl_FragCoord.xy) - 0.5) * (1.8 / 255.0);

  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`;

// Subtle speed-line overlay: one fullscreen triangle drawn after the sea
// pass. Sparse soft radial streaks near the frame edges, flickering and
// drifting outward, gated by uFx (0 = invisible, costs nothing when idle).
// Alpha stays tiny (<= ~0.16) so it reads as wind and motion haze, never as
// an anime speed effect.
const fxVertex = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const fxFragment = /* glsl */ `
uniform float uFx;
uniform float uTime;
uniform float uAspect;
varying vec2 vUv;

void main() {
  vec2 p = vUv - 0.5;
  p.x *= uAspect;
  float r = length(p);
  float a = atan(p.y, p.x);
  float ang = a + 0.35 * sin(r * 3.0 - uTime * 0.8);
  // Irregular angular lattice: two uneven frequencies plus a slow wobble so
  // the streak spacing never reads as a regular fan.
  float lattice = sin(ang * 16.0) * 0.6 + sin(ang * 29.0 + 1.7) * 0.4;
  float line = smoothstep(0.62, 0.94, lattice + 0.18 * sin(ang * 7.0 + uTime * 1.3));
  float edge = smoothstep(0.34, 0.85, r);
  float flick = 0.55 + 0.45 * sin(uTime * 7.0 + ang * 11.0 + r * 9.0);
  float outward = 0.72 + 0.28 * sin(r * 26.0 - uTime * 12.0);
  float alpha = line * edge * flick * outward * 0.16 * uFx;
  gl_FragColor = vec4(vec3(0.82, 0.90, 0.96), alpha);
}
`;

function colorFromRgb(rgb: readonly [number, number, number]): THREE.Color {
  return new THREE.Color(rgb[0], rgb[1], rgb[2]);
}

function makeDeckTexture(): THREE.CanvasTexture {
  let deckTexture: THREE.CanvasTexture | null = null;
  const canvas = document.createElement("canvas");
  canvas.width = DECK_CANVAS.width;
  canvas.height = DECK_CANVAS.height;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    // Board identity: a minimal fibreglass funboard in warm ivory, deep-teal
    // resin rail bands with a cream pinstripe, a wide maple stringer, a navy
    // nose block, a teal chevron, a subtle traction pad and a cream logo panel
    // carrying the owner's mark. All geometry and colours come from
    // src/board-deck.ts so the visible-deck tests measure the same layout the
    // renderer paints.
    ctx.fillStyle = DECK_PALETTE.base;
    ctx.fillRect(0, 0, DECK_CANVAS.width, DECK_CANVAS.height);
    // Deterministic wax grain + worn-wax overlays. Painted after the
    // graphics AND again over the logo once it loads (the seeded rng makes
    // both passes identical), so the grain crosses the logo art too: the
    // mark reads as printed under the same waxed surface, never a sticker.
    const paintWaxOverlays = (): void => {
      const rng = rngFromSeed(DECK_GRAIN.seed);
      const paintable = (x: number, y: number): boolean => {
        const region = deckRegionAt(x, y);
        return (
          region !== "out" &&
          region !== "rail" &&
          region !== "railPin" &&
          region !== "noseBlock"
        );
      };
      for (let i = 0; i < DECK_GRAIN.specks; i++) {
        const x = rng() * DECK_CANVAS.width;
        const y = rng() * DECK_CANVAS.height;
        if (!paintable(x, y)) continue;
        const wear = deckWearAmountAt(x, y);
        const dark = rng() < 0.6;
        ctx.fillStyle = dark
          ? `rgba(96,88,74,${(DECK_GRAIN.darkAlpha + wear * 0.03).toFixed(3)})`
          : `rgba(255,252,240,${(DECK_GRAIN.lightAlpha + wear * 0.02).toFixed(3)})`;
        const s = dark ? 2 : 1 + Math.floor(rng() * 2);
        ctx.fillRect(x, y, s, s);
      }
      // Wide faint matte blotches: the hand-waxed patchiness, never a grid.
      for (let i = 0; i < DECK_GRAIN.blotches; i++) {
        const x = rng() * DECK_CANVAS.width;
        const y = rng() * DECK_CANVAS.height;
        if (!paintable(x, y)) continue;
        const r = 8 + rng() * 26;
        const g = ctx.createRadialGradient(x, y, 1, x, y, r);
        g.addColorStop(0, `rgba(120,110,92,${(0.035 + 0.02 * rng()).toFixed(3)})`);
        g.addColorStop(1, "rgba(120,110,92,0)");
        ctx.fillStyle = g;
        ctx.fillRect(x - r, y - r, r * 2, r * 2);
      }
      // Worn-wax zones: softly brighter matte patches where the body
      // presses the deck (prone chest + standing front foot, back foot).
      for (const zone of [DECK_WEAR.front, DECK_WEAR.back]) {
        const cx0 = (zone.x0 + zone.x1) / 2;
        const cy0 = (zone.y0 + zone.y1) / 2;
        const rr = Math.max((zone.x1 - zone.x0) / 2, (zone.y1 - zone.y0) / 2);
        const g = ctx.createRadialGradient(cx0, cy0, rr * 0.2, cx0, cy0, rr);
        g.addColorStop(0, `rgba(255,251,238,${(0.1 * DECK_WEAR.strength).toFixed(3)})`);
        g.addColorStop(1, "rgba(255,251,238,0)");
        ctx.fillStyle = g;
        ctx.fillRect(
          zone.x0 - DECK_WEAR.falloffPx,
          zone.y0 - DECK_WEAR.falloffPx,
          zone.x1 - zone.x0 + DECK_WEAR.falloffPx * 2,
          zone.y1 - zone.y0 + DECK_WEAR.falloffPx * 2,
        );
      }
    };
    // Deep-navy nose block over the forward tip.
    ctx.fillStyle = DECK_PALETTE.noseBlock;
    ctx.fillRect(0, 0, DECK_CANVAS.width, DECK_LAYOUT.noseBlockY1);
    // Teal chevron pointing toward the nose, between pad and logo panel.
    const chevron = DECK_LAYOUT.chevron;
    ctx.save();
    ctx.strokeStyle = DECK_PALETTE.chevron;
    ctx.lineWidth = chevron.strokePx;
    ctx.lineJoin = "round";
    ctx.lineCap = "butt";
    ctx.beginPath();
    ctx.moveTo(chevron.leftX, chevron.leftY);
    ctx.lineTo(chevron.apexX, chevron.apexY);
    ctx.lineTo(chevron.rightX, chevron.rightY);
    ctx.stroke();
    ctx.restore();
    // Wide maple centre stringer with darker edge lines and faint grain.
    const sx = DECK_LAYOUT.stringerX;
    const sw = DECK_LAYOUT.stringerWidthPx;
    const se = DECK_LAYOUT.stringerEdgePx;
    ctx.fillStyle = DECK_PALETTE.stringer;
    ctx.fillRect(sx, 0, sw, DECK_CANVAS.height);
    ctx.fillStyle = DECK_PALETTE.stringerEdge;
    ctx.fillRect(sx, 0, se, DECK_CANVAS.height);
    ctx.fillRect(sx + sw - se, 0, se, DECK_CANVAS.height);
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = DECK_PALETTE.stringerEdge;
    ctx.fillRect(sx + sw * 0.38, 0, 1, DECK_CANVAS.height);
    ctx.fillRect(sx + sw * 0.68, 0, 1, DECK_CANVAS.height);
    ctx.restore();
    // Subtle traction pad with raised ribs (over the stringer).
    const pad = DECK_LAYOUT.traction;
    ctx.beginPath();
    traceRoundedRect(ctx, pad);
    ctx.fillStyle = DECK_PALETTE.traction;
    ctx.fill();
    ctx.fillStyle = DECK_PALETTE.tractionRib;
    const ribW = 6;
    const padInsetX = 22;
    for (let i = 0; i < pad.ribs; i++) {
      const t = (i + 1) / (pad.ribs + 1);
      const rx = pad.x0 + padInsetX + (pad.x1 - pad.x0 - padInsetX * 2) * t - ribW / 2;
      ctx.fillRect(rx, pad.y0 + 20, ribW, pad.y1 - pad.y0 - 40);
    }
    // Deep-teal resin rail bands following the board outline: triple stroke
    // clipped to the deck (teal rim, cream pinstripe, teal inner band).
    ctx.save();
    traceDeckOutline(ctx);
    ctx.clip();
    const strokeOutline = (widthPx: number, style: string): void => {
      ctx.beginPath();
      traceDeckOutline(ctx);
      ctx.lineWidth = widthPx;
      ctx.strokeStyle = style;
      ctx.stroke();
    };
    strokeOutline(DECK_LAYOUT.railBandPx * 2, DECK_PALETTE.rail);
    strokeOutline(
      (DECK_LAYOUT.railPinInsetPx + DECK_LAYOUT.railPinWidthPx) * 2,
      DECK_PALETTE.railPin,
    );
    strokeOutline(DECK_LAYOUT.railPinInsetPx * 2, DECK_PALETTE.rail);
    ctx.restore();
    paintWaxOverlays();
    // Cream logo panel: a clean contrasting field for the owner mark. No
    // hard border stroke any more - a stickered edge is exactly the look
    // that made the mark read as a decal instead of printed glass.
    const panel = DECK_LAYOUT.panel;
    ctx.beginPath();
    traceRoundedRect(ctx, panel);
    ctx.fillStyle = DECK_PALETTE.panel;
    ctx.fill();
    // Owner logo (/logo.webp), drawn unmodified at its native 4:1 aspect,
    // multiplied onto the panel so it picks up the deck tone, and re-grained
    // afterwards so the wax crosses it like the rest of the deck.
    const logoImg = new Image();
    logoImg.onload = () => {
      ctx.save();
      ctx.globalCompositeOperation = "multiply";
      ctx.globalAlpha = 0.94;
      ctx.drawImage(
        logoImg,
        DECK_LAYOUT.logo.x,
        DECK_LAYOUT.logo.y,
        DECK_LAYOUT.logo.w,
        DECK_LAYOUT.logo.h,
      );
      ctx.restore();
      paintWaxOverlays();
      if (deckTexture) deckTexture.needsUpdate = true;
    };
    logoImg.src = "/logo.webp";
  }
  const texture = new THREE.CanvasTexture(canvas);
  deckTexture = texture;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

// Locomotion modes reserved for P02's state machine; arms consume actual
// movement state (speed, acceleration, turn rate, effort), never raw input.
export type SurferMovementMode =  | "LINEUP"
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
  /**
   * Arm stroke cadence COMMAND (strokes/s) per side — the player's input
   * cadence (or an assist's prescribed cadence), never board-derived
   * (AGENTS.md "Camera/arm decoupling + gimbal"). Each arm advances at its
   * own rate; a one-sided value strokes only that arm. Omitted: effort-only
   * fallback cadence (still decoupled from board speed).
   */
  armRates?: { left: number; right: number } | undefined;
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
  /** Route 2: active ridden wave id + peel-relative binding/zone snapshot. */
  rideWaveId?: string;
  rideZone?: "pocket" | "shoulder" | "tail" | undefined;
  peelOffset?: number | undefined;
  peelOffsetNorm?: number | undefined;
  peelProgress?: number | undefined;
  faceHeightM?: number | undefined;
  rideKickOut?: boolean | undefined;
  zoneGrip?: number | undefined;
  zoneScore?: number | undefined;
  /** Head-only glance offset relative to the base gaze (rad). */
  glanceYaw?: number | undefined;
  /**
   * 0..1 amount of the opposite-arm wave during the automatic turn (the arm
   * opposite the turn direction balances the rotation).
   */
  waveArm?: number | undefined;
  /** Which arm waves: -1 = left, +1 = right, 0 = no wave. */
  waveArmSide?: number | undefined;
  /** Continuous wave phase 0..1 (the hand traces an ellipse with it). */
  wavePhase?: number | undefined;
}

/**
 * Standing eye position above the deck: lower and slightly further back over
 * the tail during the ride so the wave face, shoulder and whitewater read
 * around the board instead of looking down onto the deck from high above.
 */
export function ridingEye(
  rideBlend: number,
): { y: number; z: number; pitchLift: number } {
  const b = Math.max(0, Math.min(1, rideBlend));
  const lerp = (a: number, c: number): number => a + (c - a) * b;
  return {
    y: lerp(1.73, RIDE_CAMERA.standEyeY),
    z: lerp(-0.02, RIDE_CAMERA.standEyeZ),
    pitchLift: RIDE_CAMERA.gazePitchLift * b,
  };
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

/**
 * Frame gate: the ordering rules that keep the entry flicker-free.
 *
 * WebGL reallocates (and wipes) the drawing buffer whenever the canvas size
 * changes - a quality-scale step, a device-pixel-ratio change, a CSS size
 * change. A frame that ENDS with a wiped buffer is presented as a blank
 * canvas, so the page background gradient flashes straight through the 3D
 * scene. That is the entry flicker.
 *
 * Two rules follow, and both are enforced here rather than at the call site:
 *  1. A buffer reallocation is bound to the frame that redraws it
 *     (requestResize -> beginRenderFrame -> ...draw... -> endRenderFrame).
 *  2. The canvas may only be revealed once a frame has actually been drawn.
 *
 * Pure logic, no DOM: the regression test drives it directly.
 */
export class FrameGate {
  private resizePending = false;
  private renderCount = 0;
  private revealDone = false;

  /** The drawing buffer must be reallocated before the next draw. */
  requestResize(): void {
    this.resizePending = true;
  }

  /**
   * Start of a rendering frame. True when the buffer must be reallocated now:
   * the flag is cleared here, so the reallocation can only ever happen inside
   * the frame that redraws the buffer.
   */
  beginRenderFrame(): boolean {
    if (!this.resizePending) return false;
    this.resizePending = false;
    return true;
  }

  /** End of a rendering frame: the drawing buffer holds a drawn image again. */
  endRenderFrame(): void {
    this.renderCount++;
  }

  /** At least one frame has been drawn. */
  get hasRendered(): boolean {
    return this.renderCount > 0;
  }

  get renderedFrames(): number {
    return this.renderCount;
  }

  /** The canvas may be revealed only after a frame has been drawn. */
  get shouldReveal(): boolean {
    return this.renderCount > 0 && !this.revealDone;
  }

  markRevealed(): void {
    if (this.renderCount > 0) this.revealDone = true;
  }

  get revealed(): boolean {
    return this.revealDone;
  }

  /** A reallocation is still owed (diagnostics and tests). */
  get resizeOwed(): boolean {
    return this.resizePending;
  }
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
  // Manual clear so the speed-line overlay can be layered after the sea pass
  // without a second framebuffer (see the render call at the end of update).
  renderer.autoClear = false;
  // Underwater leg overlays clip against a world waterline plane.
  renderer.localClippingEnabled = true;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, params.dprCap));
  renderer.setClearColor(0x062a3a, 1);
  // Frame-stability gate: owns every drawing-buffer reallocation so it can
  // only ever happen inside the frame that redraws the buffer.
  const frameGate = new FrameGate();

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
  // Per-frame scratch: the wave-uniform packing and the landmark params copy
  // are refilled every frame; preallocating them here removes one full params
  // spread + four Float32Array allocations per frame (GC churn on phones).
  const wavePackScratch = packWavesScratch();
  const landmarkParamsScratch: Params = { ...params };
  // Camera-frame scratch vectors (refilled every frame, never retained).
  const camLocalScratch = new THREE.Vector3();
  const lookDirScratch = new THREE.Vector3();
  const seaUniforms = {
    uTime: { value: 0 },
    uHandSplash: { value: handSplashUniform },
    uBodySplash: { value: bodySplashUniform },
    uWaveFade: { value: 0 },
    uWaveCount: { value: 0 },
    uWaveCore: { value: waveCore },
    uWavePeel: { value: wavePeel },
    uWaveMisc: { value: waveMisc },
    uWaveCap: { value: new Float32Array(MAX_WAVES).fill(1) },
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
    uBoardSpeed: { value: 0 },
    uBoardTurn: { value: 0 },
    uRideBurst: { value: new THREE.Vector4(0, 0, 0, 0) },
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
  // Island readability: at the default 470 m the island's low ridge sits
  // below the rendered crest of the breaking waves on that bearing, so the
  // whole silhouette hides behind the whitewater and the horizon reads bare
  // ("landmarks gone"). Stretch the ridge into a tall volcanic-cone
  // silhouette and bring the island moderately closer so it clears the
  // swell and reads as a calm orientation reference on the right horizon.
  // Meshes stay centred on the group's world position, so scaling never
  // shifts the bearing; the distance factor is applied once per rebuild
  // (rebuild resets position from placements, so it never compounds).
  const ISLAND_READABILITY_SCALE = new THREE.Vector3(1.4, 3.4, 1.4);
  const ISLAND_DISTANCE_FACTOR = 0.82;
  const islandChild = (): THREE.Object3D | undefined => landmarkField.group.children[2];
  const applyIslandScale = (): void => {
    const ig = islandChild();
    if (ig && ig.scale.x !== ISLAND_READABILITY_SCALE.x) {
      ig.scale.copy(ISLAND_READABILITY_SCALE);
      ig.position.multiplyScalar(ISLAND_DISTANCE_FACTOR);
    }
  };
  applyIslandScale();

  // Speed-line overlay layer (subtle ride feedback; see fxFragment above).
  const fxUniforms = {
    uFx: { value: 0 },
    uTime: { value: 0 },
    uAspect: { value: 1 },
  };
  const fxScene = new THREE.Scene();
  const fxCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const fxGeometry = new THREE.BufferGeometry();
  fxGeometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
  );
  const fxMesh = new THREE.Mesh(
    fxGeometry,
    new THREE.ShaderMaterial({
      uniforms: fxUniforms,
      vertexShader: fxVertex,
      fragmentShader: fxFragment,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    }),
  );
  fxMesh.frustumCulled = false;
  fxScene.add(fxMesh);

  const sunLight = new THREE.DirectionalLight(0xfff2d2, 1.6);
  sunLight.position.set(20, 40, -30);
  scene.add(sunLight);
  // Soft cool fill from the opposite azimuth: lifts the shadowed underside of
  // the first-person hands, wrists and forearms (which face the camera) so
  // they read as softly modelled forms instead of flat dark slabs, without
  // touching the sunlit wave-face contrast.
  const fillLight = new THREE.DirectionalLight(0xbfe3e8, 0.5);
  scene.add(fillLight);
  const hemiLight = new THREE.HemisphereLight(0x9dd9dc, 0x063848, 1.5);
  scene.add(hemiLight);

  const boardGroup = new THREE.Group();
  scene.add(boardGroup);

  const halfW = BOARD_OUTLINE.halfWidth; // 7'8" funboard: 2.34m x 0.55m
  const halfL = BOARD_OUTLINE.halfLength;
  const shape = new THREE.Shape();
  // Single source of truth: the same outline curves feed the body/arm hull
  // clearance math in body-pose.ts, so rendered hull and collision can't drift.
  traceBoardOutline(shape);

  const boardGeometry = new THREE.ExtrudeGeometry(shape, {
    depth: BOARD_OUTLINE.depth,
    bevelEnabled: true,
    bevelThickness: BOARD_OUTLINE.bevelThickness,
    bevelSize: BOARD_OUTLINE.bevelSize,
    bevelSegments: BOARD_OUTLINE.bevelSegments,
    curveSegments: BOARD_OUTLINE.curveSegments,
  });
  // Weld coincident vertices (the extrusion is non-indexed, so every face
  // carried its own flat normal) and rebuild smooth normals: the deck and
  // rails read as one polished curved surface instead of a faceted slab.
  // The lid/wall UV seams stay unwelded, so the rail line keeps its edge.
  boardGeometry.deleteAttribute("normal");
  const weldedBoard = mergeVertices(boardGeometry, 1e-4);
  boardGeometry.dispose();
  weldedBoard.computeVertexNormals();
  weldedBoard.rotateX(-Math.PI / 2); // nose (+y in shape) -> -z, forward
  // Nose rocker: tip curves up with a soft cosine ease (no crease where the
  // old quadratic met the flat deck), tail carries a gentle kick so the
  // silhouette reads as a real shaper's template.
  const bpos = weldedBoard.attributes.position!;
  const buv = new Float32Array(bpos.count * 2);
  for (let i = 0; i < bpos.count; i++) {
    const z = bpos.getZ(i);
    const noseT = Math.max(0, (-z - halfL * 0.55) / (halfL * 0.45));
    bpos.setY(i, bpos.getY(i) + 0.06 * (0.5 - 0.5 * Math.cos(Math.min(noseT, 1) * Math.PI)));
    const tailT = Math.max(0, (z - halfL * 0.62) / (halfL * 0.38));
    bpos.setY(i, bpos.getY(i) + 0.02 * tailT * tailT);
    buv[i * 2] = bpos.getX(i) / (halfW * 2) + 0.5;
    buv[i * 2 + 1] = -z / (halfL * 2) + 0.5;
  }
  weldedBoard.setAttribute("uv", new THREE.BufferAttribute(buv, 2));
  weldedBoard.computeVertexNormals();

  // Split the welded board into a deck lid, a bottom lid and a rail wall by
  // per-triangle geometric normal (unaffected by the normal smoothing), so
  // the underside wears its own pale glass tint while the deck keeps the
  // badge texture and the rails stay a darker resin band that outlines the
  // whole silhouette.
  {
    const idxAttr = weldedBoard.getIndex()!;
    const srcIdx = idxAttr.array;
    const triCount = idxAttr.count / 3;
    const posArr = bpos.array as Float32Array;
    const deckTris: number[] = [];
    const bottomTris: number[] = [];
    const wallTris: number[] = [];
    for (let ti = 0; ti < triCount; ti++) {
      const a = srcIdx[ti * 3]! * 3;
      const b = srcIdx[ti * 3 + 1]! * 3;
      const c = srcIdx[ti * 3 + 2]! * 3;
      const e1x = posArr[b]! - posArr[a]!;
      const e1y = posArr[b + 1]! - posArr[a + 1]!;
      const e1z = posArr[b + 2]! - posArr[a + 2]!;
      const e2x = posArr[c]! - posArr[a]!;
      const e2y = posArr[c + 1]! - posArr[a + 1]!;
      const e2z = posArr[c + 2]! - posArr[a + 2]!;
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      const nyN = cy / (Math.hypot(cx, cy, cz) || 1);
      // >30 deg from horizontal = rail wall band; otherwise deck / bottom.
      const bucket = nyN > 0.5 ? deckTris : nyN < -0.5 ? bottomTris : wallTris;
      bucket.push(srcIdx[ti * 3]!, srcIdx[ti * 3 + 1]!, srcIdx[ti * 3 + 2]!);
    }
    const ordered = new Uint32Array(idxAttr.count);
    ordered.set(deckTris, 0);
    ordered.set(bottomTris, deckTris.length);
    ordered.set(wallTris, deckTris.length + bottomTris.length);
    weldedBoard.setIndex(new THREE.BufferAttribute(ordered, 1));
    weldedBoard.clearGroups();
    weldedBoard.addGroup(0, deckTris.length, 0);
    weldedBoard.addGroup(deckTris.length, bottomTris.length, 1);
    weldedBoard.addGroup(deckTris.length + bottomTris.length, wallTris.length, 2);
  }

  // Board exposure / tone: effective deck exposure is carried by the board
  // material colour multiplier (renderer stays NoToneMapping so the sea, sky
  // and night landmarks keep their hand-graded palettes). Defaults for day
  // exposure / night dimming live in Params (boardDayExposure / boardNightDim,
  // live-editable in ?tune) and the night emissive floor lives in
  // src/board-deck.ts BOARD_TONE.
  // Waxed resin finish: high roughness, minimal clearcoat and reduced
  // specularIntensity keep the noon sun from blowing a white specular lobe
  // across the first-person deck while retaining a soft fibreglass sheen.
  const boardMaterial = new THREE.MeshPhysicalMaterial({
    map: makeDeckTexture(),
    roughness: 0.78,
    metalness: 0,
    clearcoat: 0.08,
    clearcoatRoughness: 0.72,
    specularIntensity: 0.35,
    emissive: new THREE.Color(0, 0, 0),
  });
  const boardBottomMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xded5c0,
    roughness: 0.72,
    metalness: 0,
    clearcoat: 0.12,
    clearcoatRoughness: 0.65,
    specularIntensity: 0.4,
  });
  const boardRailMaterial = new THREE.MeshPhysicalMaterial({
    color: DECK_PALETTE.rail,
    roughness: 0.68,
    metalness: 0,
    clearcoat: 0.1,
    clearcoatRoughness: 0.7,
    specularIntensity: 0.4,
  });

  // Procedural material response (src/board-material.ts, flat-art shader
  // shifts only - no textures, no image files):
  //   deck   - wet water film where the sea touches the board (wet vs dry
  //            reflect differently) over a matte wax grain;
  //   bottom - sun/moon glint that rises as the board tilts the underside
  //            toward the light;
  //   rails  - a grazing-angle edge highlight line, warm at noon / cool
  //            moonlit at night, brighter on the lit side.
  const boardGlsl = boardMaterialGlsl();
  const deckUniforms = {
    uIwWetTail: { value: halfL + 0.25 },
    uIwWetNose: { value: -halfL - 0.25 },
    uIwWetAmt: { value: 0 },
    uIwNight: { value: 0 },
  };
  const boardGlowUniforms = {
    uIwLightDir: { value: new THREE.Vector3(0, 1, 0) },
    uIwLightColor: { value: new THREE.Color(1, 1, 1) },
    uIwNight: { value: 0 },
  };
  const num = (n: number): string => n.toFixed(6);
  boardMaterial.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, deckUniforms);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
${boardGlsl}
uniform float uIwWetTail;
uniform float uIwWetNose;
uniform float uIwWetAmt;
uniform float uIwNight;`,
      )
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
  float iwWet = iwBoardWet((0.5 - vMapUv.y) * ${num(BOARD_DIMS.length)}, uIwWetTail, uIwWetNose, uIwWetAmt);
  diffuseColor.rgb *= mix(1.0, ${num(BOARD_WET.albedoWet)}, iwWet);`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, ${num(BOARD_WET.roughWet)}, iwWet);
  roughnessFactor = clamp(roughnessFactor + iwWaxGrainRough(vMapUv) * (1.0 - iwWet), 0.045, 1.0);`,
      )
      .replace(
        "#include <lights_physical_fragment>",
        `#include <lights_physical_fragment>
#ifdef USE_CLEARCOAT
  material.clearcoat = mix(material.clearcoat, ${num(BOARD_WET.clearcoatWet)}, iwWet);
  material.clearcoatRoughness = mix(material.clearcoatRoughness, ${num(BOARD_WET.clearcoatRoughWet)}, iwWet);
#endif`,
      );
  };
  const boardWorldVaryingsVertex = (shader: {
    vertexShader: string;
    fragmentShader: string;
    uniforms: Record<string, THREE.IUniform>;
  }): void => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vIwWorldNormal;
varying vec3 vIwWorldPos;`,
      )
      .replace(
        "#include <beginnormal_vertex>",
        `#include <beginnormal_vertex>
vIwWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vIwWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );
  };
  const boardWorldVaryingsFragmentPars = `
${boardGlsl}
varying vec3 vIwWorldNormal;
varying vec3 vIwWorldPos;
uniform vec3 uIwLightDir;
uniform vec3 uIwLightColor;
uniform float uIwNight;`;
  boardBottomMaterial.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, boardGlowUniforms);
    boardWorldVaryingsVertex(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${boardWorldVaryingsFragmentPars}`)
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
  // Underside sun/moon glint: the flat hull bottom faces away from the sky
  // light (glow ~0); as the board pitches/rolls, the underside rotates
  // toward the light and catches the reflection.
  totalEmissiveRadiance += uIwLightColor * iwBottomGlow(dot(normalize(vIwWorldNormal), uIwLightDir), uIwNight);`,
      );
  };
  boardRailMaterial.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, boardGlowUniforms);
    boardWorldVaryingsVertex(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${boardWorldVaryingsFragmentPars}`)
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
  // Rail edge highlight line: grazing-angle fresnel along the rail crown,
  // brighter on the lit side. Warm cream at noon, cool moon at night.
  {
    vec3 iwN = normalize(vIwWorldNormal);
    float iwDotNV = dot(iwN, normalize(cameraPosition - vIwWorldPos));
    vec3 iwLh = normalize(vec3(uIwLightDir.x, 0.0, uIwLightDir.z) + vec3(0.0001, 0.0, 0.0001));
    float iwSide = clamp(dot(iwN, iwLh), 0.0, 1.0);
    vec3 iwRimCol = mix(vec3(${num(BOARD_RAIL_RIM.dayColour[0])}, ${num(BOARD_RAIL_RIM.dayColour[1])}, ${num(BOARD_RAIL_RIM.dayColour[2])}), vec3(${num(BOARD_RAIL_RIM.nightColour[0])}, ${num(BOARD_RAIL_RIM.nightColour[1])}, ${num(BOARD_RAIL_RIM.nightColour[2])}), uIwNight);
    totalEmissiveRadiance += iwRimCol * iwRailRim(iwDotNV, iwSide, uIwNight);
  }`,
      );
  };
  const boardMesh = new THREE.Mesh(weldedBoard, [
    boardMaterial,
    boardBottomMaterial,
    boardRailMaterial,
  ]);
  // Small deck clearance above boardGroup origin (camera also parents to
  // boardGroup, so framing is unchanged) prevents isolated chop triangles
  // from poking through the rail at low freeboard.
  boardMesh.position.y = BOARD_OUTLINE.meshOffsetY;
  boardGroup.add(boardMesh);

  const outline = new THREE.LineSegments(
    new THREE.EdgesGeometry(weldedBoard, 26),
    new THREE.LineBasicMaterial({ color: 0x062a3a, transparent: true, opacity: 0.5 }),
  );
  // A hair above the deck surface: the old exact coplanar offset made the
  // silhouette lines shimmer against the deck at grazing angles (z-fighting).
  outline.position.y = 0.0298;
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

  // Single fin: a swept-back shaped fin with a curved leading edge and a
  // concave trailing edge, extruded thin with a small bevel so it reads as a
  // real resin fin instead of a flat six-vertex wedge.
  const finShape = new THREE.Shape();
  finShape.moveTo(0.845, 0.02);
  finShape.quadraticCurveTo(0.97, 0.045, 1.055, -0.015);
  finShape.bezierCurveTo(1.115, -0.062, 1.108, -0.135, 1.03, -0.185);
  finShape.quadraticCurveTo(0.945, -0.208, 0.895, -0.135);
  finShape.quadraticCurveTo(0.862, -0.075, 0.845, 0.02);
  const finGeometry = new THREE.ExtrudeGeometry(finShape, {
    depth: 0.014,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.005,
    bevelSegments: 2,
    curveSegments: 14,
  });
  finGeometry.rotateY(-Math.PI / 2); // shape x (board z extent) -> world z
  finGeometry.translate(0.007, 0, 0); // recentre the thin extrusion on the board plane
  finGeometry.computeVertexNormals();
  const finMesh = new THREE.Mesh(
    finGeometry,
    new THREE.MeshPhysicalMaterial({
      color: 0x0e5a66,
      roughness: 0.36,
      metalness: 0,
      clearcoat: 0.6,
      clearcoatRoughness: 0.3,
      side: THREE.DoubleSide,
    }),
  );
  boardGroup.add(finMesh);

  // Flat artistic 5-band cel shading in the scene's warm skin palette (matches
  // quantised shader blocks). Five bands instead of three: the extra mid
  // steps keep the flat-colour look while removing the two hard poster edges
  // that used to slice across knuckles, wrists and forearms in the
  // first-person frame, so hands read as softly modelled forms instead of
  // three flat slabs.
  const toonRamp = new THREE.DataTexture(
    new Uint8Array([104, 148, 190, 226, 255]),
    5, 1, THREE.RedFormat,
  );
  toonRamp.minFilter = THREE.NearestFilter;
  toonRamp.magFilter = THREE.NearestFilter;
  toonRamp.generateMipmaps = false;
  toonRamp.needsUpdate = true;
  // Arms/hands get their own 5-band ramp with slightly deeper shadow steps so
  // the sculpted palmar arch and curved fingers model in 3D under toon light
  // instead of reading as one flat tan slab. A small warm/cool emissive floor
  // keeps hands and the sleeve cuff legible at night (no black void at the
  // wrist junction) without breaking the flat-colour look at noon.
  const armToonRamp = new THREE.DataTexture(
    new Uint8Array([146, 176, 202, 228, 255]),
    5, 1, THREE.RedFormat,
  );
  armToonRamp.minFilter = THREE.NearestFilter;
  armToonRamp.magFilter = THREE.NearestFilter;
  armToonRamp.generateMipmaps = false;
  armToonRamp.needsUpdate = true;
  const skinMaterial = new THREE.MeshToonMaterial({
    color: 0xd39c79,
    gradientMap: armToonRamp,
    emissive: 0x2d1a12,
    emissiveIntensity: 0.22,
    transparent: true,
  });
  // Flat colour-block outfit: dark teal rashguard sleeves, charcoal-teal
  // boardshorts for thighs, skin only hands / knees / feet / lower legs.
  const rashMaterial = new THREE.MeshToonMaterial({
    color: 0x3d7d89,
    gradientMap: armToonRamp,
    emissive: 0x123038,
    emissiveIntensity: 0.35,
    transparent: true,
  });
  const shortsMaterial = new THREE.MeshToonMaterial({
    // Lighter slate-teal than the deep sea so the low seated thighs and
    // boardshort hems stay distinct from the dark hull/water below the rails.
    color: 0x2e5a64,
    gradientMap: toonRamp,
    transparent: true,
  });
  const bodySkinMaterial = new THREE.MeshToonMaterial({
    color: 0xc98f6c,
    gradientMap: toonRamp,
    transparent: true,
  });
  // Single foot mesh family shared by the seated and standing leg chains
  // (the old separate feetGroup + legFootMaterial crossfade produced two
  // feet per leg at staggered anchors during the pop-up).
  const legFootMaterial = new THREE.MeshToonMaterial({
    color: 0xc98f6c,
    gradientMap: toonRamp,
    transparent: true,
  });

  // Deck foot: flat-colour outlined foot on the deck, visible when looking
  // down at the seated or standing body.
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

  // --- First-person body presence: straddling legs and soft shadows --------
  // No torso mesh is built or rendered in any state: the torso numbers in
  // body-pose.ts survive only as invisible shoulder-root anchors for the arms.
  //
  // Sitting legs: boardshort thighs run from the low hips over the deck to
  // low knees near the rails; shins angle down and outboard past the rails
  // into the water, with ankles/feet fully submerged and a clipped underwater
  // tint overlay so the submerged calf/foot still read as legs. Prone blends
  // the same rig back along the tail for the kick. The thigh geometry is
  // built at the seated segment length so the sit<->prone stretch stays near
  // 1: a stretched lofted limb reads as a bare cylinder, not a thigh.
  const THIGH_GEOM_LEN = BODY_LIMBS.thigh;
  const thighGeometry = makeLimbGeometry(
    THIGH_GEOM_LEN,
    [
      [0.0, 0.05],
      [0.12, 0.066],
      [0.3, 0.071],
      [0.55, 0.066],
      [0.78, 0.057],
      [0.92, 0.051],
      [1.0, 0.047],
    ],
    14,
    0.92,
  );
  // Knee cap matches the slimmed seated thigh hem (0.044 radius vs 0.047
  // loft end) and overlaps the thigh end, so hem-to-knee reads as one
  // continuous limb, never a detached tan ball.
  const kneeGeometry = new THREE.SphereGeometry(0.044, 14, 10);
  kneeGeometry.scale(1, 0.94, 1.05);
  // Skin shin: tapers slim enough to clear the rail top corner while sitting
  // (shin passes outside the hull) and reads as a deck-stance calf standing.
  const shinGeometry = new THREE.CylinderGeometry(
    BODY_LIMBS.shinRadiusKnee,
    BODY_LIMBS.shinRadiusAnkle,
    BODY_LIMBS.shin,
    10,
    1,
    false,
  );
  const shinMaterial = new THREE.MeshToonMaterial({
    color: 0xc98f6c,
    gradientMap: toonRamp,
    transparent: true,
    opacity: 0,
  });
  // Submerged shin/foot overlay: the sea surface is opaque, so a clipped,
  // teal-tinted, depthTest-free copy of the same shin/foot geometry draws
  // below the waterline only. It keeps underwater calves/feet readable as
  // legs without adding a second foot mesh family or a permanent foam ring.
  const makeUnderwaterMaterial = (): {
    material: THREE.MeshBasicMaterial;
    plane: THREE.Plane;
  } => {
    const plane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
    const material = new THREE.MeshBasicMaterial({
      color: 0x4f8a86,
      transparent: true,
      opacity: 0.55,
      depthTest: false,
      depthWrite: false,
      clippingPlanes: [plane],
    });
    return { material, plane };
  };
  interface LegRig {
    side: number;
    thigh: THREE.Mesh;
    knee: THREE.Mesh;
    shin: THREE.Mesh;
    foot: THREE.Mesh;
    tint: THREE.Mesh | null;
    shinWet: THREE.Mesh;
    footWet: THREE.Mesh;
    wetMaterial: THREE.MeshBasicMaterial;
    wetPlane: THREE.Plane;
  }
  const legRigs: LegRig[] = [];
  for (const side of [-1, 1] as const) {
    const thigh = new THREE.Mesh(thighGeometry, shortsMaterial);
    const knee = new THREE.Mesh(kneeGeometry, bodySkinMaterial);
    const shin = new THREE.Mesh(shinGeometry, shinMaterial);
    const foot = new THREE.Mesh(footGeo, legFootMaterial);
    const { material: wetMaterial, plane: wetPlane } = makeUnderwaterMaterial();
    const shinWet = new THREE.Mesh(shinGeometry, wetMaterial);
    const footWet = new THREE.Mesh(footGeo, wetMaterial);
    thigh.frustumCulled = false;
    knee.frustumCulled = false;
    shin.frustumCulled = false;
    foot.frustumCulled = false;
    shinWet.frustumCulled = false;
    footWet.frustumCulled = false;
    shin.visible = false;
    shinWet.visible = false;
    footWet.visible = false;
    shinWet.renderOrder = 6;
    footWet.renderOrder = 6;
    boardGroup.add(thigh, knee, shin, foot, shinWet, footWet);
    legRigs.push({ side, thigh, knee, shin, foot, tint: null, shinWet, footWet, wetMaterial, wetPlane });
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
    waterRefY: 0.02,
  };
  // Per-arm stroke state (src/arm-stroke.ts): each arm's phase and cadence
  // are driven by the INPUT cadence command, decoupled from board speed /
  // inertia and from each other (alternating by default; one-sided commands
  // stroke only that arm). The board's speed never enters this state.
  let armStroke: ArmStrokeState = createArmStroke();
  let externalMovement: Partial<SurferMovementState> | null = null;
  let mainView: SurferViewState | null = null;

  // ?review numeric hook: seated leg anchors projected through the final
  // camera each frame (see the update() block). Only active with ?review so
  // normal play pays nothing.
  const reviewHook = new URLSearchParams(window.location.search).has("review");
  const seatedReviewAnchors = Array.from({ length: 6 }, () => new THREE.Vector3());
  const reviewProbe = new THREE.Vector3();
  const reviewRaycaster = new THREE.Raycaster();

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

      // Arm stroke cadence COMMAND (AGENTS.md "Camera/arm decoupling +
      // gimbal"): the stroke FREQUENCY is the player's input cadence per
      // side, taken directly from the movement layer — the board's speed,
      // acceleration and inertia are never inputs (the old rate folded in
      // board speed, which let inertia speed up and slow down the arms).
      // Only the stroke AMPLITUDE still eases with posture/effort
      // (docs/movement-inertia.md). Left/right advance independently.
      const fallbackRate = (0.3 + 0.45 * eNorm) * (0.15 + 0.85 * mov.paddleBlend);
      const rates = externalMovement?.armRates;
      armStroke = stepArmStroke(armStroke, {
        dt: h,
        leftRate: rates ? rates.left : fallbackRate,
        rightRate: rates ? rates.right : fallbackRate,
        leftBlend: mov.paddleBlend,
        rightBlend: mov.paddleBlend,
      });
    }
  };

  let board: BoardState = initialBoardState();
  let lastT: number | null = null;
  let smoothedT = 0;
  let qualityScale = 1;
  // Clear colour actually applied to the renderer (sRGB hex), so the palette
  // driven clear colour is only pushed when it really changes.
  let lastClearHex = 0x062a3a;
  // Riding camera+carving state: rideBlend eases into the wider/lower
  // standing view; rideLean follows the gaze lead / yaw rate into the carve
  // and rolls the board and camera without snapping.
  let rideBlend = 0;
  let rideLean = 0;
  let prevViewYaw: number | null = null;
  // Body follow-through chain: chest -> hips -> legs/feet decoupled from the
  // board heading with progressive lag (see src/body-follow.ts). Replaces the
  // old rigid-doll turn where the whole body yawed with the board.
  let bodyFollow: BodyFollowState = createBodyFollow();
  // Route 2 wave-frame riding camera state (damped yaw/pitch/fov/orientation).
  let rideCamState: RideCameraState | null = null;
  // Wave-frame exit hold (src/camera-rig.ts): keeps the last riding camera
  // frame until rideBlend's fade completes so exiting a ride never pops.
  let rideHoldState: RideCameraHoldState = createRideCameraHold();
  // Chicken-head camera gimbal (src/camera-rig.ts): standing/riding view
  // stabilization (horizon level, pitch steady vs board tilt/bob) plus the
  // turn-around body-following camera yaw.
  let gimbalState: CameraGimbalState | null = null;
  // Single FOV authority state (src/camera-rig.ts): resize and update both
  // resolve camera.fov from this one record, so they can never fight.
  let sceneFovState: SceneFovState | null = null;
  const applySceneFov = (input: SceneFovInput): void => {
    sceneFovState = stepSceneFov(sceneFovState, input);
    if (Math.abs(camera.fov - sceneFovState.fov) > 1e-4) {
      camera.fov = sceneFovState.fov;
      camera.updateProjectionMatrix();
    }
  };

  // Pop-up success feedback state. The moment TAKEOFF settles into standing
  // RIDING (surfer.ts crosses RIDE.popupThreshold, observed here as the
  // rising edge of mode === "RIDING") a one-shot catch burst fires: rail
  // spray + wake + an expanding foam ring + a subtle FOV push + the
  // speed-line overlay. Sustained riding speed keeps a low floor of wake and
  // spray so the speed reads without ever going arcade.
  const popUpListeners = new Set<(detail: { speed: number; at: number }) => void>();
  let wasRiding = false;
  let burstEnv = 0;
  let burstAge = 0;
  let rideSpeedSmooth = 0;
  let fovKick = 0;

  /**
   * Reallocate the drawing buffer. Only ever called from inside a rendering
   * frame, immediately before the frame draws: a reallocation wipes the
   * buffer, and a frame that ends with a wiped buffer is presented as a
   * blank canvas (the page background flashes through the scene).
   */
  function resize(): void {
    const width = Math.max(1, canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, canvas.clientHeight || window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, Math.max(0.75, params.dprCap)) * qualityScale;
    renderer.setPixelRatio(Math.max(0.5, dpr));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    const resized = resizeSceneFov(sceneFovState, camera.aspect);
    sceneFovState = resized.state;
    camera.fov = resized.fov;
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
      return armStroke.right.phase;
    },
    /**
     * Sound-ready hook for the pop-up success moment (TAKEOFF -> standing
     * RIDING). The callback receives { speed, at } once per successful
     * catch; a window event "inwave:popup-success" with the same detail is
     * dispatched too, so audio.ts can listen either way. Returns an
     * unsubscribe function.
     */
    onPopUpSuccess(cb: (detail: { speed: number; at: number }) => void): () => void {
      popUpListeners.add(cb);
      return () => popUpListeners.delete(cb);
    },
    setQualityScale(scale: number): void {
      qualityScale = THREE.MathUtils.clamp(scale, 0.5, 1);
      // Do NOT resize here. Changing the pixel ratio reallocates (and wipes)
      // the drawing buffer; doing that outside the render loop presents a
      // blank canvas for one frame - the entry flicker. The next rendering
      // frame applies the new scale and redraws in the same tick.
      frameGate.requestResize();
    },
    /** True once a frame has actually been drawn (the canvas may be shown). */
    hasRenderedFrame(): boolean {
      return frameGate.hasRendered;
    },
    update(t: number, palette: Palette, field: WaveField, currentParams: Params, waveFade: number, skipRender = false, simDt = -1): void {
      // A frame that will not draw must not consume a pending reallocation:
      // the buffer would be wiped with nothing redrawing it.
      const willRender = !skipRender;
      if (willRender) {
        const sizeChanged =
          canvas.width !== Math.floor(canvas.clientWidth * renderer.getPixelRatio()) ||
          canvas.height !== Math.floor(canvas.clientHeight * renderer.getPixelRatio());
        if (frameGate.beginRenderFrame() || sizeChanged) {
          resize();
        }
      }

      const prevT = lastT;
      const firstFrame = prevT === null;
      const dt = firstFrame ? 1 / 60 : Math.min(Math.max(t - prevT, 0), 0.5);
      lastT = t;
      // simDt < 0 means "caller did not supply one": fall back to frame dt.
      // An explicit 0 freezes pose / stroke animation (review still captures).
      const animDt = simDt >= 0 ? simDt : dt;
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
      // the rendered surface and CPU queries stay identical. packWavesInto
      // caps at MAX_WAVES itself, so the list can be packed directly into the
      // reusable scratch (no per-frame slice/array allocations).
      const packed = packWavesInto(field.activeWavesAt(t), wavePackScratch);
      seaUniforms.uWaveCount.value = packed.count;
      for (let i = 0; i < MAX_WAVES; i++) {
        const o = i * 4;
        waveCore[i]!.set(packed.core[o]!, packed.core[o + 1]!, packed.core[o + 2]!, packed.core[o + 3]!);
        wavePeel[i]!.set(packed.peel[o]!, packed.peel[o + 1]!, packed.peel[o + 2]!, packed.peel[o + 3]!);
        waveMisc[i]!.set(packed.misc[o]!, packed.misc[o + 1]!, packed.misc[o + 2]!, packed.misc[o + 3]!);
        seaUniforms.uWaveCap.value[i] = packed.cap[i]!;
      }

      // Keep the distant landmarks readable: at the default distances (island
      // 470 m, headland 540 m) the raw haze strength dissolves both
      // silhouettes into the sky and the horizon reads bare ("landmarks
      // gone"). Ease the haze so the headland, island and shore stay graceful
      // orientation references in every view; the dusk dissolve (driven by
      // the low-sun boost inside landmarkHazeAmount) still swallows them on
      // cue, and the ?tune landmarkHaze slider keeps its meaning.
      landmarkField.update(palette, Object.assign(landmarkParamsScratch, currentParams, {
        landmarkHaze: Math.min(currentParams.landmarkHaze * 0.72, 0.5),
      }));
      // A param-key rebuild re-creates the landmark children, so re-apply the
      // island readability scale every frame (no-op unless it was reset).
      applyIslandScale();
      const view = mainView;
      const viewMode = view ? view.mode : "LINEUP";
      const px = view ? view.x : 0;
      const pz = view ? view.z : 0;
      const yaw = view ? view.yaw : 0;

      // --- Riding camera + carve lean --------------------------------------
      // The riding camera eases to a wider, lower standing view while the
      // rider stands on the wave; the board/camera lean follows the gaze lead
      // first (before the heading catches up), then the actual yaw rate.
      const rideTarget = viewMode === "RIDING" ? 1 : 0;
      if (animDt > 0) {
        rideBlend += (rideTarget - rideBlend) * (1 - Math.exp(-animDt / RIDE_CAMERA.blendTau));
      }
      // Exit fade complete: snap the residual to zero so the held wave-frame
      // camera and its FOV release at exactly the normal look (no step).
      if (rideTarget === 0 && rideBlend < RIDE_CAMERA_EXIT_EPS) rideBlend = 0;
      const gazeDelta = view
        ? Math.atan2(Math.sin(view.gazeYaw - yaw), Math.cos(view.gazeYaw - yaw))
        : 0;
      let viewYawRate = 0;
      if (prevViewYaw !== null && animDt > 0) {
        viewYawRate =
          Math.atan2(Math.sin(yaw - prevViewYaw), Math.cos(yaw - prevViewYaw)) / animDt;
      }
      prevViewYaw = yaw;
      const viewSpeed = view ? view.speed : mov.speed;
      const leanSpeedFactor = Math.max(0.35, Math.min(1, 0.35 + viewSpeed * 0.09));
      const leanTarget = viewMode === "RIDING"
        ? Math.max(
          -1,
          Math.min(
            1,
            (gazeDelta * RIDE_CAMERA.gazeLeanGain +
              viewYawRate * RIDE_CAMERA.yawRateLeanGain) * leanSpeedFactor,
          ),
        )
        : 0;
      if (animDt > 0) {
        rideLean += (leanTarget - rideLean) * (1 - Math.exp(-animDt / RIDE_CAMERA.leanTau));
      } else if (!view) {
        rideLean = 0;
      }
      const rideEye = ridingEye(rideBlend);
      // Default pose is PRONE facing the sea; sitting is a deliberate gesture.
      const sit = view ? THREE.MathUtils.clamp(view.sit, 0, 1) : 0;
      const sitSmooth = sit * sit * (3 - 2 * sit);
      const kick = view ? THREE.MathUtils.clamp(view.kick, 0, 1) : 0;
      const pivot = view ? THREE.MathUtils.clamp(view.pivot, 0, 1) : 0;
      // Opposite-arm wave during the automatic turn (the arm opposite the
      // turn direction balances the rotation).
      const waveArm = view ? THREE.MathUtils.clamp(view.waveArm ?? 0, 0, 1) : 0;
      const waveArmSide = view ? view.waveArmSide ?? 0 : 0;
      const wavePhase = view ? view.wavePhase ?? 0 : 0;
      const poseLean = view ? view.lean : 0;
      const popUp = view ? view.popUp : mov.popUp;
      seaUniforms.uBoardPos.value.set(px, pz);
      seaUniforms.uBoardYaw.value = yaw;

      const heightAt = (x: number, z: number, atTime = t): number =>
        seaHeight(x, z, atTime, currentParams.seaHeave) + field.sampleHeight(x, z, atTime) * waveFade;
      const boardCos = Math.cos(yaw);
      const boardSin = Math.sin(yaw);
      const boardMode = view ? view.mode : "LINEUP";
      const boardHeightAt = (lx: number, lz: number, atTime = t): number =>
        heightAt(px + lx * boardCos - lz * boardSin, pz + lx * boardSin + lz * boardCos, atTime);
      if (firstFrame) {
        // Start with the board already settled on the surface (no first-frame drop).
        for (let i = 0; i < 360; i++) {
          board = stepBoard(board, (x, z) => boardHeightAt(x, z, t), 1 / 60, BOARD_DIMS, boardMode);
        }
      }
      // When time is frozen (?still review hook), keep settling the board on
      // the sampled surface instead of freezing it mid-fall.
      const waveDt = dt > 0 ? dt : 1 / 60;
      {
        const subSteps = Math.max(1, Math.ceil(waveDt * 60));
        const subDt = waveDt / subSteps;
        for (let i = 0; i < subSteps; i++) {
          const subTime = dt > 0 ? t - dt + subDt * (i + 1) : t;
          board = stepBoard(
            board,
            (x, z) => boardHeightAt(x, z, subTime),
            subDt,
            BOARD_DIMS,
            boardMode,
          );
        }
      }
      boardGroup.position.set(px, board.heave, pz);
      const turtleRoll = view ? view.roll : 0;
      // Seated pivot: the nose lifts high out of the water (tail sinks) while
      // the weight shifts back; the hold feedback ramps the same blend subtly.
      boardGroup.rotation.set(
        board.pitch + popUp * 0.07 + pivot * 0.26,
        -yaw,
        board.roll + poseLean + turtleRoll + rideLean * RIDE_CAMERA.boardLeanRoll * rideBlend,
        "YXZ",
      );
      contactShadow.position.set(px, heightAt(px, pz) + 0.008, pz);
      contactShadow.rotation.y = -yaw;

      const bodyNight = THREE.MathUtils.smoothstep(palette.starAlpha, 0.25, 0.85);
      const lerp = THREE.MathUtils.lerp;
      // Board transform is final for this frame: arms need current world
      // positions for water contact, seated body anchors ride the deck.
      boardGroup.updateMatrixWorld(true);

      // simDt < 0 means "caller did not supply one": fall back to frame dt.
      // An explicit 0 freezes pose / stroke animation (review still captures).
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
          strokePhase: armStroke.right.phase,
        });
      }
      // CS-style first-person body pose. The camera sits at the head with
      // deck-relative heights (prone 0.45, sitting seated.eyeY, standing
      // rideEye.y); looking down reveals the body progressively: low
      // thighs/boardshorts, rail hands and knees, then submerged calves/feet.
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
      const portraitView = camera.aspect < 1;
      const seated = seatedBodyPose(portraitView, board.pitch);
      const standing = standingBodyPose(portraitView, board.pitch);
      const lookPitchEff = pitchOverride() ?? (view
        ? THREE.MathUtils.clamp(
          view.gazePitch - rideEye.pitchLift + RIDE_CAMERA.rideLookDown * popUpS +
            bodySit * seated.framingPitch,
          -0.25,
          1.2,
        )
        : (sit > 0.5 ? 0.5 : 0.135));
      // Body follow-through: step the chest -> hips -> legs/feet chain against
      // the board heading (base gaze leads; the glance offset never feeds the
      // body chain). Replaces the old rigid-doll turn where every visible body
      // part yawed as one piece with the board.
      bodyFollow = stepBodyFollow(bodyFollow, {
        dt: animDt,
        boardYaw: yaw,
        gazeYaw: view ? view.gazeYaw : yaw,
        glanceYaw: view?.glanceYaw ?? 0,
        bodyYaw: view ? view.bodyYaw : yaw,
        turnRate: mov.turnRate,
        lean: poseLean,
        popUp: popUpS,
        kick,
        kickOut: view?.rideKickOut === true,
        params: currentParams,
      });
      const bodyFrame: BodyFollowFrame = bodyFollow.last ?? {
        headYaw: 0,
        chestYaw: bodyDelta * 0.12,
        hipsYaw: 0,
        legsYaw: 0,
        chestRoll: 0,
        hipsRoll: 0,
        hipShift: 0,
        kneeCompress: 0,
        turnIntensity: 0,
        turnNorm: 0,
        paddleAsym: 0,
        brace: 0,
        chestV: 0,
      };
      // First-person body presence: no torso is rendered in any state.
      // Legs: sitting = boardshort thighs from low hips to low knees, slim
      // shins angling outboard past the rails, ankles/feet hanging underwater
      // (clipped teal underwater overlay + surface tint keep them readable);
      // standing = bent legs over the deck with skin shins and deck feet;
      // prone = tucked along the tail, out of the first-person view.
      const legSit = THREE.MathUtils.clamp(sit + kick * 0.55, 0, 1);
      const legSitS = legSit * legSit * (3 - 2 * legSit);
      const standLegFade = THREE.MathUtils.smoothstep(popUp, 0.18, 0.58);
      // Limb persistence: presence is a continuous blend of the same pose
      // values that move the limbs, never a hard visible toggle.
      const legPresence = Math.max(
        THREE.MathUtils.smoothstep(legSitS, 0.02, 0.3),
        standLegFade,
      );
      const legsOpacity = legPresence;
      const legsVisible = legsOpacity > 0.01 && !monkeyMode;
      for (let li = 0; li < legRigs.length; li++) {
        const leg = legRigs[li]!;
        leg.thigh.visible = legsVisible;
        leg.knee.visible = legsVisible;
        leg.shin.visible = legsVisible;
        leg.foot.visible = legsVisible;
        leg.shinWet.visible = legsVisible;
        leg.footWet.visible = legsVisible;
        if (leg.tint) {
          leg.tint.visible = legsVisible &&
            (legSitS > 0.04 || kick > 0.05) && popUpS < 0.4;
        }
        if (!legsVisible) continue;
        const s = leg.side;
        const alt = Math.sin(t * 9.0 + (s > 0 ? 0 : Math.PI));
        const kickZ = kick * 0.05 * alt;
        // One shared leg chain per side: prone tuck -> seated deck anchors
        // by legSitS, then -> standing crouch anchors by popUpS. Limb lengths
        // and foot geometry are shared, so the same foot mesh serves every
        // state with no second feet family to crossfade.
        const base: LegAnchors = blendedLegAnchors(seated, standing, s, legSitS, popUpS);
        const hipBaseX = base.hip.x;
        const hipShiftX = bodyFrame.hipShift;
        const hipX = hipBaseX + hipShiftX;
        const hipY = base.hip.y;
        const hipZ = base.hip.z;
        // Body follow-through on the leg chain: hips slide toward the inside
        // rail, knees rotate off the hips with lag (hipsYaw), feet/shins
        // trail with more lag (legsYaw), knees compress into the carve.
        const kneeRot = rotY(base.knee.x - hipBaseX, base.knee.z - base.hip.z, bodyFrame.hipsYaw);
        const compressSide = 1 + 0.35 * s * THREE.MathUtils.clamp(bodyFrame.turnNorm, -1, 1);
        const kneeX = hipX + kneeRot.x;
        const kneeY =
          base.knee.y + kick * 0.03 * alt -
          bodyFrame.kneeCompress * Math.max(0.3, compressSide);
        const kneeZ = hipZ + kneeRot.z + kickZ * 0.35;
        // Boardshorts run to the knee and the skin knee cap overlaps the hem
        // (no gap), so thigh -> knee reads as one continuous limb.
        const tdx = kneeX - hipX;
        const tdy = kneeY - hipY;
        const tdz = kneeZ - hipZ;
        const tlen = Math.hypot(tdx, tdy, tdz) || 1;
        placeSegment(
          leg.thigh,
          hipX,
          hipY,
          hipZ,
          kneeX,
          kneeY,
          kneeZ,
          THIGH_GEOM_LEN,
        );
        const thighSlim = lerp(1, 0.78, legSitS);
        leg.thigh.scale.x = thighSlim;
        leg.thigh.scale.z = thighSlim;
        leg.knee.position.set(kneeX, kneeY, kneeZ);
        bodySegDir.set(tdx / tlen, tdy / tlen, tdz / tlen);
        leg.knee.quaternion.setFromUnitVectors(BODY_UP, bodySegDir);
        const kneeStretch = lerp(1.06, 1.1, popUpS);
        leg.knee.scale.set(0.98, kneeStretch, 0.92);
        // Ankle follows the knee with the legsYaw lag; the shin and foot use
        // this SAME solved ankle so the chain is continuous in every state.
        const ankleRot = rotY(
          base.ankle.x - base.knee.x,
          base.ankle.z - base.knee.z,
          bodyFrame.hipsYaw + bodyFrame.legsYaw,
        );
        const ankleX = kneeX + ankleRot.x;
        const ankleY = base.ankle.y + kick * 0.02 * alt;
        const ankleZ = kneeZ + ankleRot.z + kickZ * 0.5;
        placeSegment(leg.shin, kneeX, kneeY - 0.01, kneeZ, ankleX, ankleY, ankleZ, BODY_LIMBS.shin);
        // Single foot mesh family: the foot hangs off the SAME solved ankle
        // by the anchor's ankle->foot offset (rotated with the leg lag), so
        // it stays attached through prone tuck, seated underwater hang and
        // standing deck stance. Seated footPitch tips the toes down into the
        // water; standing keeps footPitch 0 and the same 4 mm deck clearance.
        let fx = ankleX;
        let fz = ankleZ;
        {
          const fs = standing.footScale;
          const footRx = base.footPitch + kick * 0.12 * alt;
          const footRy = base.footYaw + bodyFrame.hipsYaw + bodyFrame.legsYaw;
          const footRot = rotY(
            base.foot.x - base.ankle.x,
            base.foot.z - base.ankle.z,
            bodyFrame.hipsYaw + bodyFrame.legsYaw,
          );
          fx = ankleX + footRot.x;
          fz = ankleZ + footRot.z;
          const fy =
            base.foot.y + kick * 0.03 * Math.max(0, alt);
          leg.foot.position.set(fx, fy, fz);
          leg.foot.rotation.set(footRx, footRy, 0);
          leg.foot.scale.setScalar(fs);
          legTintLocal[li]!.set((kneeX + fx) * 0.5, 0, (kneeZ + fz) * 0.5);
          // Clipped underwater overlay mirrors the real shin/foot transforms;
          // its world horizontal clip plane sits at the local sea surface
          // under the calf/foot so only submerged geometry is tinted.
          leg.shinWet.position.copy(leg.shin.position);
          leg.shinWet.quaternion.copy(leg.shin.quaternion);
          leg.shinWet.scale.copy(leg.shin.scale);
          leg.footWet.position.copy(leg.foot.position);
          leg.footWet.quaternion.copy(leg.foot.quaternion);
          leg.footWet.scale.copy(leg.foot.scale);
          legWetWorld
            .set((ankleX + fx) * 0.5, 0, (ankleZ + fz) * 0.5)
            .applyMatrix4(boardGroup.matrixWorld);
          leg.wetPlane.constant = heightAt(legWetWorld.x, legWetWorld.z, t);
          leg.wetMaterial.opacity = 0.55 * legsOpacity;
          leg.wetMaterial.color.setHex(0x4f8a86).multiplyScalar(1 - 0.35 * bodyNight);
        }
        legWaterPoints[li * 2 + 1]!.set(kneeX, kneeY, kneeZ);
        // ?review numeric hook: seated thigh-mid / knee / foot anchors in
        // board-local space, projected into NDC after the camera is finalised
        // below. Used by scripted screenshot verification; inert in normal play.
        if (reviewHook) {
          seatedReviewAnchors[li * 3]!.set((hipX + kneeX) / 2, (hipY + kneeY) / 2, (hipZ + kneeZ) / 2);
          seatedReviewAnchors[li * 3 + 1]!.set(kneeX, kneeY, kneeZ);
          seatedReviewAnchors[li * 3 + 2]!.set(
            leg.foot.position.x,
            leg.foot.position.y + 0.146 * seated.footScale,
            leg.foot.position.z,
          );
        }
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
          // Subtle surface tint where the calf/foot soaks: calm seated fade
          // (never a permanent white foam ring) with a stronger kick splash.
          (leg.tint.material as THREE.MeshBasicMaterial).opacity =
            (0.20 * legSitS + 0.24 * kick) * (1 - 0.35 * bodyNight) * (1 - 0.20 * kick);
        }
      }
      const portrait = camera.aspect < 1;
      // Third-person variant clamps with a taller margin (the rig itself
      // stays well above the surface; only crest passages matter).
      const clampCameraAboveWater = (): void => {
        const minY = heightAt(camera.position.x, camera.position.z, t) + 0.3;
        if (camera.position.y < minY) camera.position.y = minY;
      };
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
        clampCameraAboveWater();
        camera.up.set(0, 1, 0);
        const focusY = boardGroup.position.y + 0.42 + 0.35 * popUp;
        camera.lookAt(px + fwdX * 0.6, focusY, pz + fwdZ * 0.6);
        camera.rotateZ(-board.roll * 0.25 - poseLean * 0.25);
        applySceneFov({
          aspect: camera.aspect,
          monkey: true,
          rideBlend,
          nonRideFov: 0,
          rideFov: null,
          kick: 0,
        });
        camera.updateMatrixWorld(true);
      } else {
      // First-person head on the board: the camera rides at the head of the
      // Prone eye height: lifted from 0.42 to 0.45 so the board reads as a
      // slimmer wedge at the bottom of the frame instead of a flat slab that
      // fills the lower half and buries the waterline on both rails.
      const proneY = 0.450; // ~0.36 above deck
      // Sitting head over the hips: set back so the low hip -> thigh -> knee
      // chain, rail hands and submerged calves/feet all clear the frustum
      // together with the seated framing pitch and FOV below. Eye height is
      // deck-relative and follows the board's heave/pitch, so the seated body
      // never sinks relative to the camera on a steep wave.
      const sitY = seated.eyeY; // ~0.90 above deck
      const standY = rideEye.y; // lower riding stand height (was 1.65 above deck)
      // Head set back to the board's centre: with the eye 0.11 m further
      // back the nose recedes (a slimmer board wedge in the lower third)
      // and the hands' waterline - the contact foam and the rail shadow -
      // lifts clear of the bottom frame edge instead of being cut off.
      // Portrait sets the prone head slightly further back so the full rest/
      // recovery hands stay inside the narrow frame with the wider portrait FOV.
      const proneZ = portrait ? 0.04 : -0.04; // head above the chest, nose stretching ahead
      const sitZ = seated.eyeZ;
      const standZ = rideEye.z;
      const eyeY = lerp(lerp(proneY, sitY, bodySit), standY, popUpS);
      const eyeZ = lerp(lerp(proneZ, sitZ, bodySit), standZ, popUpS);
      // CS-style sway/bob: breathing while sitting, stroke bob while prone,
      // subtle idle sway while standing; the body lags turns via bodyDelta.
      const strokeBob = Math.sin(armStroke.right.phase * Math.PI * 2) * 0.012
        * mov.paddleBlend * (1 - bodySit) * (1 - popUpS);
      const headBob = Math.sin(t * 0.7) * 0.010 * (0.35 + 0.65 * bodySit)
        + Math.sin(t * 1.13 + 1.3) * 0.004 * bodySit
        + Math.sin(t * 2.3) * 0.005 * popUpS + strokeBob;
      const camLocal = camLocalScratch.set(
        Math.sin(bodyDelta) * 0.06 +
          rideLean * RIDE_CAMERA.lateralShift * rideBlend,
        eyeY + headBob + trimShift * 0.02 * popUp,
        eyeZ + popUp * 0.02 - trimShift * 0.08 * popUp + pivot * 0.09,
      );
      // Head position follows the board's heading, heave and (while seated)
      // its pitch, but not its roll: the horizon stays level and calm even
      // while a turtle-roll spins the board 360° underneath the rider. The
      // seated camera shares the board pitch frame with the seated body, so
      // a nose-up board never lifts the feet above the knees in the frame.
      const seatPitch = seatCameraPitch(board.pitch, popUp, pivot, bodySit);
      const camWorld = boardFramePoint(camLocal, yaw, seatPitch);
      camera.position.set(
        boardGroup.position.x + camWorld.x,
        boardGroup.position.y + camWorld.y,
        boardGroup.position.z + camWorld.z,
      );
      // Camera-in-wave guard (display-only): while a crest passes the board
      // the sampled surface under the eye can momentarily rise above the
      // head line. Clamp the eye a hand's width above the local surface so
      // the camera can never enter the sea mesh and fill the frame with the
      // dark mesh interior (near-camera fragments are also discarded in the
      // sea fragment shader as a second line of defence).
      const camSurfaceY = heightAt(camera.position.x, camera.position.z, t) + 0.14;
      if (camera.position.y < camSurfaceY) camera.position.y = camSurfaceY;
      // Gaze leads the body and board: the camera looks where the eyes look
      // (pose.gazeYaw / gazePitch), so a turning board visibly swings into
      // frame and looking down in RIDING shows the board and feet.
      // Framing pitch is layered on top of the gaze: a whisper down when
      // prone so the sleeve forearms connect to the hands at the bottom
      // edge, deeper seated so the badge, nose, knees and rails read below
      // the horizon, and deepest standing so the nose (and the feet on the
      // deeper riding look-downs) stay in frame with the wave face/shoulder.
      const lookYaw = view ? view.gazeYaw : yaw;
      const lookPitch = lookPitchEff;
      // --- Chicken-head gimbal (AGENTS.md "Camera/arm decoupling + gimbal") -
      // Standing/riding: the view keeps its world attitude like a chicken
      // head. Yaw passes the intended heading straight through (steering look
      // intact) and, while turning (the seated turn-around), smoothly TRACKS
      // THE BODY HEADING. Pitch follows the intended look only (board tilt/
      // bob never reaches it). Roll cancels the board-roll disturbance so the
      // horizon stays level while the board carves and bobs beneath the head,
      // while the deliberate carve lean is kept. Prone/sitting keeps the
      // classic sway (the gimbal engages with the standing blend).
      const glanceYaw = view ? view.glanceYaw ?? 0 : 0;
      const baseGazeYaw = wrapPi(lookYaw - glanceYaw);
      const rollDisturbance =
        board.roll * 0.30 + poseLean * 0.42 + Math.sin(turtleRoll) * 0.22;
      const carveRoll = rideLean * RIDE_CAMERA.cameraLeanRoll * rideBlend;
      const gimbalStep = stepCameraGimbal(gimbalState, {
        dt: animDt,
        standing: popUpS,
        turning: viewMode === "TURNING",
        intendedYaw: baseGazeYaw,
        intendedPitch: lookPitch,
        bodyYaw: view ? view.bodyYaw : yaw,
        disturbanceRoll: rollDisturbance,
        leanRoll: carveRoll,
        boardPitch: board.pitch,
        boardHeave: board.heave,
      });
      gimbalState = gimbalStep.state;
      const gimbalFrame = gimbalStep.frame;
      const gimbalYaw = wrapPi(gimbalFrame.yaw + glanceYaw);
      const gimbalPitch = gimbalFrame.pitch;
      // --- Wave-frame riding camera (Route 2) -----------------------------
      // While riding, the framing is computed in the wave frame (peel
      // direction / face look-ahead / safe margins per orientation) and
      // damped; it blends in over the same rideBlend as the standing eye so
      // entering and leaving the ride never jumps. On kick-out / exit the
      // last wave-frame camera frame is HELD (src/camera-rig.ts) while
      // rideBlend fades out, so the view blends smoothly to the normal look
      // instead of popping the moment the wave id is released.
      let camYaw = gimbalYaw;
      let camPitch = gimbalPitch;
      let rideFov: number | null = null;
      let liveRideFrame: RideFrame | null = null;
      if (view && !monkeyMode && rideBlend > 0.001) {
        const rideWave = view.rideWaveId
          ? field.activeWavesAt(t).find((w) => w.id === view.rideWaveId) ?? null
          : null;
        if (rideWave) {
          const camInput = {
            dt: animDt,
            t,
            aspect: camera.aspect,
            rider: { x: camera.position.x, y: camera.position.y, z: camera.position.z, yaw },
            wave: rideWave,
            params: currentParams,
            gazeYaw: view.gazeYaw,
            glanceYaw: view.glanceYaw ?? 0,
            lookPitchOffset:
              viewMode === "RIDING"
                ? lookPitchEff - (0.135 + 0.16 - 0.12 + 0.30)
                : 0,
            zone: view.rideZone,
            peelOffset: view.peelOffset,
            kickOut: view.rideKickOut === true,
          };
          rideCamState = stepRideCamera(rideCamState, camInput);
          liveRideFrame = {
            lookYaw: rideCamState.lookYaw,
            lookPitch: rideCamState.lookPitch,
            fov: rideCamState.fov,
          };
        }
      }
      const rideHold = stepRideCameraHold(rideHoldState, {
        rideBlend,
        live: liveRideFrame,
      });
      rideHoldState = rideHold.state;
      if (rideHold.frame) {
        const blended = blendRideLook(
          { yaw: gimbalYaw, pitch: gimbalPitch },
          rideHold.frame,
          rideHold.weight,
        );
        camYaw = blended.yaw;
        camPitch = blended.pitch;
        rideFov = rideHold.frame.fov;
      }
      if (rideTarget === 0 && rideBlend === 0) {
        rideCamState = null;
        rideHoldState = { frame: null };
      }
      const forcedPitch = pitchOverride();
      if (forcedPitch !== null) camPitch = lookPitch;
      // Prone framing lift: the gameplay gaze sits 7.7 deg below the horizon
      // (pose.ts BASE_GAZE_PITCH, which this lane does not own), which from a
      // prone eye only 0.37 m above the deck pushes the board nose up into
      // the middle of the frame and hides the waterline behind the deck.
      // Ease the prone camera toward the horizon by 0.085 rad so the board
      // reads as a wedge in the lower third and the sea between the rails
      // stays visible. The lift is a pure framing offset: it is applied to
      // the camera only (the body's spine/gaze pose is untouched), it fades
      // out as the rider sits up or stands, and it fades out completely with
      // rideBlend so the wave-frame riding camera is never disturbed.
      const proneFrame = (1 - bodySit) * (1 - popUpS);
      camPitch -= proneFrame * 0.085 * (1 - THREE.MathUtils.smoothstep(rideBlend, 0, 1));
      const breathYaw = camYaw + Math.sin(t * 0.09) * 0.02;
      const lookVec = boardFrameLook(breathYaw, yaw, camPitch, seatPitch);
      const lookDir = lookDirScratch.set(lookVec.x, lookVec.y, lookVec.z);
      camera.up.set(0, 1, 0);
      camera.lookAt(
        camera.position.x + lookDir.x,
        camera.position.y + lookDir.y,
        camera.position.z + lookDir.z,
      );
      // Roll: the chicken-head gimbal owns the horizon tilt. While standing
      // it cancels the board-roll disturbance (board roll / posture / turtle
      // sway) so the horizon stays level under board tilt/bob, while the
      // deliberate carve lean is kept so turns still tilt into the carve.
      // Prone/sitting keeps the classic bounded sway. Looking back over the
      // shoulder the head steadies: the roll mostly drops out.
      const gazeDelta = view
        ? Math.atan2(Math.sin(view.gazeYaw - yaw), Math.cos(view.gazeYaw - yaw))
        : 0;
      const lookBack = Math.min(1, Math.abs(gazeDelta) / 1.6);
      camera.rotateZ(-gimbalFrame.roll * (1 - 0.7 * lookBack));
      // Prone framing is wider (owner round 3: the board should take less of
      // the frame), and clearly wider in portrait (+18 deg -> 102 deg) so the
      // rest/recovery hands/forearms stay fully inside the narrow phone frame.
      // Sitting widens by seated.fovWiden (94 portrait / 78 landscape) so the
      // low thighs/knees, rail hands and submerged calves/feet fit; both
      // widenings blend out as the rider stands.
      const proneWiden = (camera.aspect < 1 ? 18 : 3.5) * (1 - bodySit) * (1 - popUpS);
      const sitWiden = seated.fovWiden * bodySit * (1 - popUpS);
      const nonRideFov = (camera.aspect < 1 ? 84 : 68) + proneWiden + sitWiden;
      applySceneFov({
        aspect: camera.aspect,
        monkey: false,
        rideBlend,
        nonRideFov,
        rideFov,
        kick: fovKick,
      });
      camera.updateMatrixWorld(true);
      }

      // ?review numeric hook: project the seated knee / thigh-mid anchors
      // through the finalised camera and expose them as NDC (+clip flags) on
      // globalThis.__inwaveSeated for scripted verification. Zero cost in
      // normal play (the review hook flag is false without ?review).
      if (reviewHook) {
        const ndc: Record<string, number[]> = {};
        const names = ["thighMidL", "kneeL", "footL", "thighMidR", "kneeR", "footR"];
        const occluders = [boardMesh];
        for (let ai = 0; ai < seatedReviewAnchors.length; ai++) {
          reviewProbe.copy(seatedReviewAnchors[ai]!).applyMatrix4(boardGroup.matrixWorld);
          const world = reviewProbe.clone();
          reviewProbe.project(camera);
          const ray = new THREE.Vector3(world.x - camera.position.x, world.y - camera.position.y, world.z - camera.position.z);
          const dist = ray.length();
          ray.normalize();
          reviewRaycaster.set(camera.position, ray);
          reviewRaycaster.far = dist - 0.015;
          const blocked = reviewRaycaster.intersectObjects(occluders, false).length > 0;
          ndc[names[ai]!] = [
            Number(reviewProbe.x.toFixed(3)),
            Number(reviewProbe.y.toFixed(3)),
            reviewProbe.z < 1 && Math.abs(reviewProbe.x) <= 1 && Math.abs(reviewProbe.y) <= 1 ? 1 : 0,
            blocked ? 0 : 1,
          ];
        }
        (globalThis as Record<string, unknown>).__inwaveSeated = {
          ndc,
          aspect: Number(camera.aspect.toFixed(3)),
          // Seated body metrics from the same anchors the meshes use:
          // low knee above the hip/deck, ankle and foot top below the calm
          // waterline (negative below), and the leg-hull clearance of the
          // foot origin (positive = outboard of the hull).
          clearance: {
            kneeAboveHip: Number((seated.kneeY - seated.hipY).toFixed(4)),
            kneeDeck: Number((seated.kneeY - deckSurfaceY(seated.kneeZ)).toFixed(4)),
            ankleBelowWaterline: Number((CALM_WATERLINE_Y - seated.ankleY).toFixed(4)),
            footTopBelowWaterline: Number((CALM_WATERLINE_Y - seatedReviewAnchors[2]!.y).toFixed(4)),
            footHullClearance: Number(
              (Math.abs(seatedReviewAnchors[2]!.x) - BOARD_OUTLINE.halfWidth).toFixed(4),
            ),
          },
          debug: {
            camPos: camera.position.toArray().map((v) => Number(v.toFixed(3))),
            camPitch: Number(lookPitchEff.toFixed(3)),
            fov: Number(camera.fov.toFixed(2)),
            sit: Number(sit.toFixed(3)),
            bodySit: Number(bodySit.toFixed(3)),
            boardHeave: Number(board.heave.toFixed(3)),
            boardPitch: Number(board.pitch.toFixed(3)),
            kneeLWorld: reviewProbe.copy(seatedReviewAnchors[1]!).applyMatrix4(boardGroup.matrixWorld).toArray().map((v) => Number(v.toFixed(3))),
            kneeLBoard: seatedReviewAnchors[1]!.toArray().map((v) => Number(v.toFixed(3))),
            thighMidLBoard: seatedReviewAnchors[0]!.toArray().map((v) => Number(v.toFixed(3))),
          },
        };
      }

      stepMovement(animDt, t);

      // --- Pop-up success feedback ------------------------------------------
      // Rising edge into standing RIDING = the catch clearly worked. Fire the
      // one-shot burst once, notify sound/UI listeners, and keep a low floor
      // of wake/spray/FOV push scaled by actual ride speed afterwards.
      const rideSpeed = Math.max(0, view ? view.speed : mov.speed);
      rideSpeedSmooth += (rideSpeed - rideSpeedSmooth) * (1 - Math.exp(-Math.max(animDt, 0) / 0.3));
      const ridingNow = boardMode === "RIDING";
      if (ridingNow && !wasRiding && animDt > 0) {
        burstEnv = 1;
        burstAge = 0;
        const detail = { speed: rideSpeedSmooth, at: t };
        for (const cb of popUpListeners) {
          try {
            cb(detail);
          } catch {
            // A listener must never break the frame.
          }
        }
        // Sound-ready hook: audio.ts (or any future module) can subscribe to
        // this window event - or to scene.onPopUpSuccess() - without touching
        // main.ts or the gameplay layer. detail: { speed: m/s, at: sim time }.
        window.dispatchEvent(new CustomEvent("inwave:popup-success", { detail }));
      }
      wasRiding = ridingNow;
      if (animDt > 0) burstAge += animDt;
      burstEnv *= Math.exp(-Math.max(animDt, 0) / 1.15);
      if (burstEnv < 0.002) burstEnv = 0;
      const rideSpeedNorm = THREE.MathUtils.clamp(rideSpeedSmooth / 6.0, 0, 1);
      const standGate = Math.max(burstEnv, THREE.MathUtils.smoothstep(popUp, 0.55, 0.85));
      seaUniforms.uBoardSpeed.value = rideSpeedSmooth;
      seaUniforms.uBoardTurn.value = THREE.MathUtils.clamp(mov.turnRate / 1.2, -1, 1);
      seaUniforms.uRideBurst.value.set(burstEnv, burstAge, standGate, 0);

      // FOV push: a brief widen as the catch lands plus a small sustained
      // gain with ride speed. Capped at ~3.5 deg so it reads as
      // acceleration, never as a zoom punch.
      const kickTarget = burstEnv * 2.4 + rideSpeedNorm * 1.2 * standGate;
      fovKick += (kickTarget - fovKick) * (1 - Math.exp(-Math.max(animDt, 0.001) / 0.45));
      // Speed lines: faint edge streaks only while actually moving fast.
      fxUniforms.uFx.value = monkeyMode
        ? 0
        : THREE.MathUtils.clamp(burstEnv * 0.85 + rideSpeedNorm * standGate * 0.55, 0, 1);
      fxUniforms.uTime.value = t;

      // Hands fade from view as the pop-up rises to standing height (never a
      // hard disappear), and the standing legs/feet fade in as the rider stands.
      // Arms stay with the body through the pop-up into the standing stance
      // (the old pop-up fade left the standing rider armless).
      const armsOpacity = monkeyMode ? 0 : 1;
      const armsVisible = armsOpacity > 0.01;
      leftArm.group.visible = armsVisible;
      rightArm.group.visible = armsVisible;
      skinMaterial.opacity = armsOpacity;
      rashMaterial.opacity = armsOpacity;
      // The drawn contour around the arms fades with the solid arm.
      leftArm.outlineMaterial.opacity = 0.92 * armsOpacity;
      rightArm.outlineMaterial.opacity = 0.92 * armsOpacity;
      // Leg chain materials ride the same continuous presence blend as the
      // limb transforms; the single foot family never crossfades itself out.
      shortsMaterial.opacity = legsOpacity;
      bodySkinMaterial.opacity = legsOpacity;
      legFootMaterial.opacity = legsOpacity;
      shinMaterial.opacity = legsOpacity;

      const armTempWorld = new THREE.Vector3();
      const crossTmp = new THREE.Vector3();
      // Smoothed, bounded board-local waterline reference for wrist targets.
      armTempWorld.set(0, 0, -0.2).applyMatrix4(boardGroup.matrixWorld);
      armTempWorld.y = heightAt(armTempWorld.x, armTempWorld.z, t);
      const rawRefLocalY = boardGroup.worldToLocal(armTempWorld).y;
      const targetRefLocalY = THREE.MathUtils.clamp(rawRefLocalY, -0.025, 0.055);
      if (animDt > 0) mov.waterRefY += (targetRefLocalY - mov.waterRefY) * (1 - Math.exp(-animDt / 0.45));
      const waterAt = (x: number, z: number): number => heightAt(x, z, t);
      // No portrait arm shrink: the full-width arm reach is used in every
      // orientation (portrait framing is handled by the prone camera/FOV).
      const widthScale = 1;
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
        // Arm follow modulation: prone turning strokes the inside arm later
        // and deeper than the outside arm (asymmetric paddle); standing, the
        // arms brace the carve (lead arm reaches, trailing arm counter-
        // rotates). Both ease to neutral going straight (body-follow frame).
        const armMod = armFollow(bodyFrame, rig.side);
        // Per-arm stroke phase (src/arm-stroke.ts): each arm advances at its
        // own input-cadence phase — alternating by default, independent per
        // side (a one-sided input strokes only that arm).
        const sideStroke = rig.side > 0 ? armStroke.right : armStroke.left;
        const rawU = sideStroke.phase + armMod.phaseShift;
        const u = rawU - (warpA * Math.sin(rawU * Math.PI * 2)) / (Math.PI * 2);
        sampleArmCycle(u, THREE.MathUtils.clamp(sideStroke.blend * armMod.strokeGain, 0, 1), cycleParams);
        // Harder acceleration lengthens forward reach smoothly around the catch.
        const reachWindow = Math.max(0, 1 - cycleParams[8]! * 2.5);
        cycleParams[1]! -= accelReach * reachWindow;
        applyArmPose(cycleParams, armMod);
        // Only the arm opposite the turn direction waves.
        const armWave = rig.side === waveArmSide ? waveArm : 0;
        poseArmAndHand(rig, cycleParams, mov.turnRate, widthScale, mov.popUp, mov.waterRefY, waterAt, animDt, boardGroup, sit, armWave, wavePhase);

        // Foam slots: 4 finger waterline puffs + 1 palm boil + 5 wake trail patches.
        const base = idx * 10;
        if (armsVisible) {
          for (let k = 0; k < 4; k++) {
            const slot = handSplashUniform[base + k]!;
            const tip = rig.fingerTipWorld[k]!;
            const tipDepth = waterAt(tip.x, tip.z) - tip.y;
            // Foam sits exactly where each finger shaft pierces the water surface.
            if (tipDepth > 0.004 && fingerCrossingWorld(rig.fingerBaseWorld[k]!, tip, waterAt, crossTmp)) {
              const radius = 0.086 + (k % 2) * 0.009 + Math.min(0.024, tipDepth * 0.16);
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
          // Palm boil at the waterline under the heel of the hand. The disc is
          // wide enough to break out from under the hand silhouette, so the
          // contact actually reads on screen instead of hiding beneath it.
          handSplashUniform[base + 4]!.set(rig.palmFoam.x, rig.palmFoam.z, 0.175, rig.palmFoam.strength);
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

      // Feet-kick splash patches. Seated calves/feet hang in the water and
      // their soaking cue is the clipped underwater leg tint (no permanent
      // foam ring on calm water); only a real kick adds churn to slots 4/5.
      for (let bi = 0; bi < 8; bi++) bodySplashUniform[bi]!.set(0, 0, 0.01, 0);
      if (legsVisible) {
        for (let li = 0; li < legRigs.length; li++) {
          const foot = legWaterPoints[li * 2]!;
          const s = legRigs[li]!.side;
          if (kick > 0.05) {
            const alt = Math.sin(t * 9.0 + (s > 0 ? 0 : Math.PI));
            const k = kick * (0.6 + 0.4 * Math.max(0, alt));
            bodySplashUniform[4 + li]!.set(foot.x, foot.z, 0.13 + 0.11 * k, 0.85 * k * (1 - 0.25 * bodyNight));
          }
        }
      }

      // Tail cutting spray: two small churn patches where the hull tail
      // breaks the surface while the board actually moves (paddle-out,
      // chase, ride). Gone at rest - never a permanent foam ring - and
      // drawn through the existing body-splash slots so the sea shader and
      // the wave body stay untouched.
      {
        const tailCut = THREE.MathUtils.clamp((rideSpeedSmooth - 0.55) / 2.6, 0, 1);
        if (tailCut > 0.01) {
          const tailSub = THREE.MathUtils.clamp(
            (boardHeightAt(0, 1.02) - (board.heave + 0.028)) / 0.06,
            0,
            1,
          );
          const amp = tailCut * tailSub;
          for (const side of [-1, 1] as const) {
            tailSplashTmp.set(0.13 * side, 0, 1.02).applyMatrix4(boardGroup.matrixWorld);
            const slot = bodySplashUniform[side > 0 ? 6 : 7]!;
            const pulse = 0.72 + 0.28 * Math.sin(t * 11.0 + side * 1.9);
            slot.set(
              tailSplashTmp.x,
              tailSplashTmp.z,
              0.1 + 0.05 * amp,
              amp * pulse * 0.8 * (1 - 0.25 * bodyNight),
            );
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
      // Fill rides opposite the sun and eases off at night (moonlight is the
      // only fill then, via the dimmed moon rim).
      fillLight.position.copy(camera.position).addScaledVector(sunDir, -50);
      fillLight.position.y = camera.position.y + 25;
      fillLight.intensity = 0.5 * (1 - 0.62 * nightAmt) * (0.75 + 0.25 * Math.max(0, sunDir.y));
      fillLight.color.setHex(0xbfe3e8).lerp(MOON_LIGHT, nightAmt * 0.5);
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
      legFootMaterial.color.setHex(0xc98f6c).multiplyScalar(moonDim * 0.95);
      shinMaterial.color.setHex(0xc98f6c).multiplyScalar(moonDim * 0.95);
      rashMaterial.color.setHex(0x4a8e9a).multiplyScalar(1 - 0.30 * bodyNight);
      shortsMaterial.color.setHex(0x2e5a64).multiplyScalar(1 - 0.22 * bodyNight);
      const boardNight = 1 - currentParams.boardNightDim * bodyNight;
      boardMaterial.color.setScalar(boardNight * currentParams.boardDayExposure);
      boardBottomMaterial.color.setHex(0xded5c0).multiplyScalar(boardNight * 0.78);
      boardRailMaterial.color.set(DECK_PALETTE.rail).multiplyScalar(boardNight);
      const finMat = finMesh.material as THREE.MeshPhysicalMaterial;
      finMat.color.setHex(0x0e5a66).multiplyScalar(boardNight);
      boardMaterial.emissive.setRGB(
        BOARD_TONE.emissiveNight[0] * nightAmt + BOARD_TONE.emissiveLowSun[0] * lowSunAmt,
        BOARD_TONE.emissiveNight[1] * nightAmt + BOARD_TONE.emissiveLowSun[1] * lowSunAmt,
        BOARD_TONE.emissiveNight[2] * nightAmt + BOARD_TONE.emissiveLowSun[2] * lowSunAmt,
      );

      // Wet film driver: scan the deck centreline for where the sea crosses
      // the deck surface. The tail-side crossing wets z > wetTail, the
      // nose-side crossing (pearl) wets z < wetNose; beyond-ends defaults
      // keep the deck dry. Spray from speed + the pop-up burst lifts the
      // whole film from below.
      {
        const cosP = Math.cos(board.pitch);
        const sinP = Math.sin(board.pitch);
        const deckWorldY = (sz: number): number =>
          board.heave + deckSurfaceY(sz) * cosP - sz * sinP;
        let wetTail = halfL + 0.25;
        let wetNose = -halfL - 0.25;
        for (let sz = -halfL + 0.08; sz <= halfL - 0.02; sz += 0.1) {
          if (boardHeightAt(0, sz) < deckWorldY(sz)) continue;
          if (sz >= 0) wetTail = Math.min(wetTail, sz);
          else wetNose = Math.max(wetNose, sz);
        }
        const spray =
          THREE.MathUtils.clamp(rideSpeedSmooth / 5.5, 0, 1) * BOARD_WET.sprayMax +
          burstEnv * BOARD_WET.sprayBurst;
        deckUniforms.uIwWetTail.value = wetTail;
        deckUniforms.uIwWetNose.value = wetNose;
        deckUniforms.uIwWetAmt.value = Math.min(BOARD_WET.sprayCap, spray);
        deckUniforms.uIwNight.value = bodyNight;
        // Underside glint + rail rim share the scene's sun/moon light: at
        // night sunLight.color is already the moon tint and sunDir the moon
        // direction, so one light pair drives both.
        boardGlowUniforms.uIwLightDir.value.copy(sunDir).normalize();
        boardGlowUniforms.uIwLightColor.value.copy(sunLight.color);
        boardGlowUniforms.uIwNight.value = bodyNight;
      }

      if (!skipRender) {
        // The clear colour follows the palette: any frame that is cleared but
        // not yet drawn (a resize in flight) shows the scene's own sky colour
        // instead of a hardcoded night teal that contradicts the daylight.
        const clearColor = tmpColor.setRGB(palette.skyTop[0], palette.skyTop[1], palette.skyTop[2]);
        if (clearColor.getHex() !== lastClearHex) {
          lastClearHex = clearColor.getHex();
          renderer.setClearColor(clearColor, 1);
        }
        renderer.clear();
        renderer.render(scene, camera);
        // Speed-line overlay: only paid for when the feedback is live.
        if (fxUniforms.uFx.value > 0.004) {
          fxUniforms.uAspect.value = camera.aspect;
          renderer.render(fxScene, fxCamera);
        }
        frameGate.endRenderFrame();
      }
    },
  };
}
