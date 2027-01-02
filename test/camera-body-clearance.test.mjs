// First-person camera / body clearance acceptance across the whole action flow.
//
// The camera lives at the rider's head; every limb is rendered in the same
// board-local frame as the eye. A camera that passes through the rider's own
// arm/leg/foot, or an eye that dips into the deck, reads as a broken
// first-person body. This test pins the owner-visible invariants:
//   (a) no arm/hand/leg/foot geometry is closer than 0.10 m to the camera
//       position in any reachable pose (near plane is 0.05 m);
//   (b) the eye stays >= 0.15 m above deckSurfaceY at its z in every pose;
//   (c) the near sphere (0.05 m) contains no body geometry during sit /
//       turn / pop-up / standing transitions;
//   (d) while riding, rotating the look (look down 0.65-1.0 rad, look up,
//       look left/right) never moves the camera into geometry and downward
//       gaze still lands on the deck / feet instead of clipping inside the
//       rider.
//
// Camera positions/orientations come from the real shipped formulas:
//   - scene.ts camera section, parsed with regexes (drift fails loudly), as
//     test/body-composition.test.mjs does;
//   - seatedBodyPose / standingBodyPose / blendedLegAnchors / deckSurfaceY /
//     boardFrameLook / seatCameraPitch from src/body-pose.ts;
//   - RIDE_CAMERA from src/params.ts and resolveCameraFov from
//     src/camera-rig.ts;
//   - createArm / bindArm / poseArmAndHand / sampleArmCycle for the skinned
//     arms, with armFollow + applyArmPose brace/asymmetry extremes.
// Legs/feet are approximated as capsules around hip-knee-ankle segments with
// the BODY_LIMBS / scene mesh radii plus the extruded foot extent.
//
// Pure Node + three, deterministic, no DOM.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { createArm, bindArm, poseArmAndHand, sampleArmCycle } from "../src/arms.ts";
import {
  BODY_LIMBS,
  CALM_WATERLINE_Y,
  boardFrameLook,
  boardHullHalfWidth,
  blendedLegAnchors,
  deckSurfaceY,
  seatCameraPitch,
  seatedBodyPose,
  standingBodyPose,
  standingLegAnchors,
} from "../src/body-pose.ts";
import { BASE_GAZE_PITCH } from "../src/pose.ts";
import { RIDE_CAMERA } from "../src/params.ts";
import { resolveCameraFov } from "../src/camera-rig.ts";
import { armFollow, applyArmPose } from "../src/body-follow.ts";

const MIN_BODY = 0.10;
const NEAR_PLANE = 0.05;
const MIN_DECK_CLEAR = 0.15;

// ---------------------------------------------------------------------------
// 0. Camera contract parsed from the shipped sources
// ---------------------------------------------------------------------------

const sceneSrc = await readFile(new URL("../src/scene.ts", import.meta.url), "utf8");

function parseSceneNumber(re, label, group = 1) {
  const m = sceneSrc.match(re);
  assert.ok(
    m,
    `cannot parse ${label} from src/scene.ts - update this test's camera contract instead of hardcoding`,
  );
  const v = Number(m[group]);
  assert.ok(Number.isFinite(v), `${label} parsed as non-finite (${m[group]})`);
  return v;
}

function requireScenePattern(re, label) {
  assert.ok(
    re.test(sceneSrc),
    `src/scene.ts no longer matches the ${label} structure this clearance test models`,
  );
}

const SCENE = {
  proneY: parseSceneNumber(/const proneY = (-?[0-9.]+);/, "proneY"),
  proneZPortrait: parseSceneNumber(
    /const proneZ = portrait \? (-?[0-9.]+) : (-?[0-9.]+);/,
    "proneZ portrait",
    1,
  ),
  proneZLandscape: parseSceneNumber(
    /const proneZ = portrait \? (-?[0-9.]+) : (-?[0-9.]+);/,
    "proneZ landscape",
    2,
  ),
  fovPortraitBase: parseSceneNumber(
    /const nonRideFov = \(camera\.aspect < 1 \? ([0-9.]+) : ([0-9.]+)\) \+ proneWiden \+ sitWiden;/,
    "nonRideFov portrait base",
    1,
  ),
  fovLandscapeBase: parseSceneNumber(
    /const nonRideFov = \(camera\.aspect < 1 \? ([0-9.]+) : ([0-9.]+)\) \+ proneWiden \+ sitWiden;/,
    "nonRideFov landscape base",
    2,
  ),
  widenPortrait: parseSceneNumber(
    /const proneWiden = \(camera\.aspect < 1 \? ([0-9.]+) : ([0-9.]+)\) \* \(1 - bodySit\) \* \(1 - popUpS\);/,
    "proneWiden portrait",
    1,
  ),
  widenLandscape: parseSceneNumber(
    /const proneWiden = \(camera\.aspect < 1 \? ([0-9.]+) : ([0-9.]+)\) \* \(1 - bodySit\) \* \(1 - popUpS\);/,
    "proneWiden landscape",
    2,
  ),
  pronePitchLift: parseSceneNumber(
    /camPitch -= proneFrame \* ([0-9.]+) \* \(1 - THREE\.MathUtils\.smoothstep\(rideBlend, 0, 1\)\);/,
    "prone framing pitch lift",
  ),
  gazeFallbackPitch: parseSceneNumber(
    /sit > 0\.5 \? 0\.5 : ([0-9.]+)/,
    "scene gaze fallback pitch",
  ),
  popUpLo: parseSceneNumber(
    /const popUpS = THREE\.MathUtils\.smoothstep\(popUp, ([0-9.]+), ([0-9.]+)\);/,
    "popUpS lo",
    1,
  ),
  popUpHi: parseSceneNumber(
    /const popUpS = THREE\.MathUtils\.smoothstep\(popUp, ([0-9.]+), ([0-9.]+)\);/,
    "popUpS hi",
    2,
  ),
  rideEyeYBase: parseSceneNumber(
    /y: lerp\(([0-9.]+), RIDE_CAMERA\.standEyeY\),/,
    "ridingEye y base",
  ),
  rideEyeZBase: parseSceneNumber(
    /z: lerp\((-?[0-9.]+), RIDE_CAMERA\.standEyeZ\),/,
    "ridingEye z base",
  ),
  camXBodyDelta: parseSceneNumber(
    /Math\.sin\(bodyDelta\) \* ([0-9.]+) \+/,
    "camera bodyDelta x gain",
  ),
  camYTrim: parseSceneNumber(
    /eyeY \+ headBob \+ trimShift \* ([0-9.]+) \* popUp,/,
    "camera trim y gain",
  ),
  camZPopUp: parseSceneNumber(
    /eyeZ \+ popUp \* ([0-9.]+) - trimShift \* ([0-9.]+) \* popUp \+ pivot \* ([0-9.]+),/,
    "camera popUp z gain",
    1,
  ),
  camZTrim: parseSceneNumber(
    /eyeZ \+ popUp \* ([0-9.]+) - trimShift \* ([0-9.]+) \* popUp \+ pivot \* ([0-9.]+),/,
    "camera trim z gain",
    2,
  ),
  camPivotZ: parseSceneNumber(
    /eyeZ \+ popUp \* ([0-9.]+) - trimShift \* ([0-9.]+) \* popUp \+ pivot \* ([0-9.]+),/,
    "camera pivot z gain",
    3,
  ),
  bobAmpSit: parseSceneNumber(
    /Math\.sin\(t \* 0\.7\) \* ([0-9.]+) \* \(0\.35 \+ 0\.65 \* bodySit\)/,
    "headBob sit amplitude",
  ),
  bobAmpSit2: parseSceneNumber(
    /Math\.sin\(t \* 1\.13 \+ 1\.3\) \* ([0-9.]+) \* bodySit/,
    "headBob second sit amplitude",
  ),
  bobAmpStand: parseSceneNumber(
    /Math\.sin\(t \* 2\.3\) \* ([0-9.]+) \* popUpS/,
    "headBob standing amplitude",
  ),
  strokeBobAmp: parseSceneNumber(
    /const strokeBob = Math\.sin\(armStroke\.right\.phase \* Math\.PI \* 2\) \* ([0-9.]+)/,
    "stroke head bob amplitude",
  ),
  gazeMin: parseSceneNumber(
    /view\.gazePitch - rideEye\.pitchLift \+ RIDE_CAMERA\.rideLookDown \* popUpS \+\s*bodySit \* seated\.framingPitch,\s*(-?[0-9.]+),\s*([0-9.]+),/,
    "look pitch clamp min",
    1,
  ),
  gazeMax: parseSceneNumber(
    /view\.gazePitch - rideEye\.pitchLift \+ RIDE_CAMERA\.rideLookDown \* popUpS \+\s*bodySit \* seated\.framingPitch,\s*(-?[0-9.]+),\s*([0-9.]+),/,
    "look pitch clamp max",
    2,
  ),
};

// Structural formulas the model below mirrors verbatim. If any of these move,
// fail here instead of silently clearing the wrong camera.
requireScenePattern(/const eyeY = lerp\(lerp\(proneY, sitY, bodySit\), standY, popUpS\);/, "eyeY blend");
requireScenePattern(/const eyeZ = lerp\(lerp\(proneZ, sitZ, bodySit\), standZ, popUpS\);/, "eyeZ blend");
requireScenePattern(/const sitY = seated\.eyeY;/, "sitY");
requireScenePattern(/const sitZ = seated\.eyeZ;/, "sitZ");
requireScenePattern(/const standY = rideEye\.y;/, "standY");
requireScenePattern(/const standZ = rideEye\.z;/, "standZ");
requireScenePattern(/const bodySit = sitSmooth \* \(1 - popUpS\);/, "bodySit");
requireScenePattern(/const sitSmooth = sit \* sit \* \(3 - 2 \* sit\);/, "sitSmooth");
requireScenePattern(/pitchLift: RIDE_CAMERA\.gazePitchLift \* b,/, "ridingEye pitchLift");
requireScenePattern(/const lookPitchEff = pitchOverride\(\) \?\? \(view/, "lookPitchEff source");

assert.ok(
  Math.abs(SCENE.gazeFallbackPitch - BASE_GAZE_PITCH) < 1e-9,
  `scene gaze fallback ${SCENE.gazeFallbackPitch} != BASE_GAZE_PITCH ${BASE_GAZE_PITCH}`,
);
assert.ok(
  Math.abs(SCENE.pronePitchLift - 0.085) < 1e-9,
  `prone framing lift changed: ${SCENE.pronePitchLift} (expected 0.085)`,
);
assert.ok(SCENE.proneY > 0.2 && SCENE.proneY < 1.0, `implausible proneY ${SCENE.proneY}`);

function lerp(a, b, t) {
  return a + (b - a) * t;
}
function clamp01(x) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

function ridingEyeModel(rideBlend) {
  const b = clamp01(rideBlend);
  return {
    y: lerp(SCENE.rideEyeYBase, RIDE_CAMERA.standEyeY, b),
    z: lerp(SCENE.rideEyeZBase, RIDE_CAMERA.standEyeZ, b),
    pitchLift: RIDE_CAMERA.gazePitchLift * b,
  };
}

const SEATED_REF = seatedBodyPose(false, 0);
const STANDING_REF = standingBodyPose(false, 0);

function popUpSmooth(popUp) {
  return THREE.MathUtils.smoothstep(popUp, SCENE.popUpLo, SCENE.popUpHi);
}

/** Scene lookPitchEff for a given gaze pitch (view present, no pitch override). */
function lookPitchEff(gazePitch, rideEye, popUpS, bodySit) {
  return clamp(
    gazePitch -
      rideEye.pitchLift +
      RIDE_CAMERA.rideLookDown * popUpS +
      bodySit * SEATED_REF.framingPitch,
    SCENE.gazeMin,
    SCENE.gazeMax,
  );
}

/** Camera position in board-local space, mirroring the scene.ts camera block. */
function sceneCameraLocal({
  portrait,
  sit,
  popUp,
  rideBlend = 0,
  xOff = 0,
  bob = 0,
  trimShift = 0,
  pivot = 0,
}) {
  const popUpS = popUpSmooth(popUp);
  const sitC = clamp01(sit);
  const sitSmooth = sitC * sitC * (3 - 2 * sitC);
  const bodySit = sitSmooth * (1 - popUpS);
  const rideEye = ridingEyeModel(rideBlend);
  const seated = seatedBodyPose(portrait, 0);
  const proneZ = portrait ? SCENE.proneZPortrait : SCENE.proneZLandscape;
  const sitY = seated.eyeY;
  const sitZ = seated.eyeZ;
  const standY = rideEye.y;
  const standZ = rideEye.z;
  const eyeY = lerp(lerp(SCENE.proneY, sitY, bodySit), standY, popUpS);
  const eyeZ = lerp(lerp(proneZ, sitZ, bodySit), standZ, popUpS);
  const y = eyeY + bob + trimShift * SCENE.camYTrim * popUp;
  const z = eyeZ + popUp * SCENE.camZPopUp - trimShift * SCENE.camZTrim * popUp + pivot * SCENE.camPivotZ;
  return { x: xOff, y, z, popUpS, bodySit, rideEye, seated };
}

/** Reachable |headBob| bound for a pose. */
function headBobBound(bodySit, popUpS, paddleBlend) {
  return (
    SCENE.bobAmpSit * (0.35 + 0.65 * bodySit) +
    SCENE.bobAmpSit2 * bodySit +
    SCENE.bobAmpStand * popUpS +
    SCENE.strokeBobAmp * paddleBlend * (1 - bodySit) * (1 - popUpS)
  );
}

/** Reachable |camLocal.x| bound (body follow lag + carve head shift). */
function cameraXBound(rideBlend) {
  return SCENE.camXBodyDelta * Math.sin(1.2) + RIDE_CAMERA.lateralShift * clamp01(rideBlend);
}

function fovFor({ portrait, sit, popUp, rideBlend, riding }) {
  const aspect = portrait ? 390 / 844 : 844 / 390;
  const popUpS = popUpSmooth(popUp);
  const sitC = clamp01(sit);
  const sitSmooth = sitC * sitC * (3 - 2 * sitC);
  const bodySit = sitSmooth * (1 - popUpS);
  const seated = seatedBodyPose(portrait, 0);
  const proneWiden = (portrait ? SCENE.widenPortrait : SCENE.widenLandscape) * (1 - bodySit) * (1 - popUpS);
  const sitWiden = seated.fovWiden * bodySit * (1 - popUpS);
  const nonRideFov = (portrait ? SCENE.fovPortraitBase : SCENE.fovLandscapeBase) + proneWiden + sitWiden;
  const rideFov = riding ? (portrait ? RIDE_CAMERA.fovPortrait : RIDE_CAMERA.fovLandscape) : null;
  return resolveCameraFov({
    aspect,
    monkey: false,
    rideBlend,
    nonRideFov,
    rideFov,
    kick: 0,
  });
}

// ---------------------------------------------------------------------------
// 1. Contract sanity (parse + FOV anchors)
// ---------------------------------------------------------------------------

test("camera contract: shipped constants parse and reproduce the documented FOVs", () => {
  // Prone framing: portrait 84 + 18 = 102 deg, landscape 68 + 3.5 = 71.5 deg.
  assert.ok(Math.abs(fovFor({ portrait: true, sit: 0, popUp: 0, rideBlend: 0, riding: false }) - 102) < 1e-9);
  assert.ok(
    Math.abs(fovFor({ portrait: false, sit: 0, popUp: 0, rideBlend: 0, riding: false }) - 71.5) < 1e-9,
  );
  // Seated: +10 deg sit widen (94 portrait / 78 landscape).
  assert.ok(Math.abs(fovFor({ portrait: true, sit: 1, popUp: 0, rideBlend: 0, riding: false }) - 94) < 1e-9);
  assert.ok(Math.abs(fovFor({ portrait: false, sit: 1, popUp: 0, rideBlend: 0, riding: false }) - 78) < 1e-9);
  // Standing riding: RIDE_CAMERA FOV (94 portrait / 84 landscape).
  assert.ok(
    Math.abs(
      fovFor({ portrait: true, sit: 0, popUp: 1, rideBlend: 1, riding: true }) - RIDE_CAMERA.fovPortrait,
    ) < 1e-9,
  );
  assert.ok(
    Math.abs(
      fovFor({ portrait: false, sit: 0, popUp: 1, rideBlend: 1, riding: true }) -
        RIDE_CAMERA.fovLandscape,
    ) < 1e-9,
  );
  // seatCameraPitch keeps the seated camera in the board pitch frame.
  assert.ok(Math.abs(seatCameraPitch(0.1, 0, 0, 1) - 0.1) < 1e-12);
  assert.ok(Math.abs(seatCameraPitch(0.1, 0.5, 0.3, 0.8) - (0.1 + 0.035 + 0.078) * 0.8) < 1e-12);
  // Eye heights from the real pure pose code.
  assert.ok(Math.abs(SEATED_REF.eyeY - 0.9) < 1e-9 && Math.abs(SEATED_REF.eyeZ - 0.48) < 1e-9);
  assert.ok(
    Math.abs(STANDING_REF.eyeY - RIDE_CAMERA.standEyeY) < 1e-9 &&
      Math.abs(STANDING_REF.eyeZ - RIDE_CAMERA.standEyeZ) < 1e-9,
  );
});

// ---------------------------------------------------------------------------
// 2. Rig + geometry helpers
// ---------------------------------------------------------------------------

const waterY = () => CALM_WATERLINE_Y;

function makeRigs() {
  const boardGroup = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial();
  const left = createArm(-1, mat);
  const right = createArm(1, mat);
  boardGroup.add(left.group, right.group);
  boardGroup.updateMatrixWorld(true);
  bindArm(left, boardGroup);
  bindArm(right, boardGroup);
  return { boardGroup, left, right, rigs: [left, right] };
}

const { boardGroup, rigs } = makeRigs();

const skinScratchV = new THREE.Vector3();
const skinScratchAcc = new THREE.Vector3();
const skinScratchTmp = new THREE.Vector3();

/** Flat Float64Array of CPU-skinned board-local vertices (same formula as GPU). */
function skinFlat(rig, mesh) {
  const pos = mesh.geometry.getAttribute("position");
  const si = mesh.geometry.getAttribute("skinIndex");
  const sw = mesh.geometry.getAttribute("skinWeight");
  const out = new Float64Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    skinScratchV.fromBufferAttribute(pos, i);
    skinScratchAcc.set(0, 0, 0);
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k);
      if (w === 0) continue;
      const bi = si.getComponent(i, k);
      skinScratchTmp.copy(skinScratchV).applyMatrix4(rig.bones[bi].matrix).multiplyScalar(w);
      skinScratchAcc.add(skinScratchTmp);
    }
    out[i * 3] = skinScratchAcc.x;
    out[i * 3 + 1] = skinScratchAcc.y;
    out[i * 3 + 2] = skinScratchAcc.z;
  }
  return out;
}

/**
 * Pose both arms for one sample; returns skinned vertex arrays for the solid
 * arm mesh and the drawn outline hull (both rendered, both must clear the eye).
 */
function poseArms(spec) {
  const follow = spec.follow ?? { paddleAsym: 0, brace: 0, turnNorm: 0 };
  const perRig = [];
  for (const rig of rigs) {
    const mod = armFollow(
      { paddleAsym: follow.paddleAsym ?? 0, brace: follow.brace ?? 0, turnNorm: follow.turnNorm ?? 0 },
      rig.side,
    );
    const params = new Array(10).fill(0);
    const rawU = spec.u + mod.phaseShift;
    sampleArmCycle(rawU, clamp01(spec.blend * mod.strokeGain), params);
    applyArmPose(params, mod);
    const armWave = spec.waveSide === rig.side ? spec.wave ?? 0 : 0;
    poseArmAndHand(
      rig,
      params,
      spec.turnRate ?? 0,
      1,
      spec.popUp,
      CALM_WATERLINE_Y,
      waterY,
      1 / 60,
      boardGroup,
      spec.sit,
      armWave,
      spec.wavePhase ?? 0,
    );
    perRig.push(rig);
  }
  const skins = [];
  for (const rig of perRig) {
    for (const [which, mesh] of [
      ["mesh", rig.mesh],
      ["outline", rig.outlineMesh],
    ]) {
      skins.push({
        side: rig.side,
        which,
        flat: skinFlat(rig, mesh),
        tris: mesh.geometry.getIndex().array,
      });
    }
  }
  return skins;
}

function pointSegDist2(px, py, pz, a, b) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const len2 = abx * abx + aby * aby + abz * abz;
  let t = 0;
  if (len2 > 1e-16) {
    t = ((px - a.x) * abx + (py - a.y) * aby + (pz - a.z) * abz) / len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
  }
  const dx = px - (a.x + abx * t);
  const dy = py - (a.y + aby * t);
  const dz = pz - (a.z + abz * t);
  return dx * dx + dy * dy + dz * dz;
}

function pointSegDist(p, a, b) {
  return Math.sqrt(pointSegDist2(p.x, p.y, p.z, a, b));
}

/** Rotate a foot-local offset by Ry(yaw) then Rx(pitch) (scene XYZ Euler). */
function footOffset(ox, oy, oz, footPitch, footYaw) {
  const cy = Math.cos(footYaw);
  const sy = Math.sin(footYaw);
  const x1 = ox * cy + oz * sy;
  const y1 = oy;
  const z1 = -ox * sy + oz * cy;
  const cp = Math.cos(footPitch);
  const sp = Math.sin(footPitch);
  return { x: x1, y: y1 * cp - z1 * sp, z: y1 * sp + z1 * cp };
}

// Capsule radii taken from the rendered meshes:
//   thigh loft max radius 0.071 (makeLimbGeometry profile), knee sphere 0.044,
//   shin cylinder 0.034 -> 0.024 (BODY_LIMBS.shinRadiusKnee), foot extruded
//   shape 0.86-scaled: half-width 0.060, half-thickness 0.022, length 0.28.
const THIGH_R = 0.071;
const KNEE_R = 0.045;
const SHIN_R = BODY_LIMBS.shinRadiusKnee;
const FOOT_R = 0.060;
// Foot mesh centerline endpoints in scaled foot-local space (toes at -z).
const FOOT_HEEL = { x: 0, y: 0.103, z: 0.13 };
const FOOT_TOE = { x: 0, y: 0.103, z: -0.135 };

/** Leg/foot capsules for a pose from the real body-pose anchors. */
function legCapsules(sit, popUp, portrait) {
  const popUpS = popUpSmooth(popUp);
  const sitC = clamp01(sit);
  const legSitS = sitC * sitC * (3 - 2 * sitC); // kick = 0
  const seated = seatedBodyPose(portrait, 0);
  const standing = standingBodyPose(portrait, 0);
  const caps = [];
  for (const side of [-1, 1]) {
    const a = blendedLegAnchors(seated, standing, side, legSitS, popUpS);
    const name = side > 0 ? "R" : "L";
    caps.push({ part: `thigh-${name}`, a: a.hip, b: a.knee, r: THIGH_R });
    caps.push({ part: `knee-${name}`, a: a.knee, b: a.knee, r: KNEE_R });
    caps.push({ part: `shin-${name}`, a: a.knee, b: a.ankle, r: SHIN_R });
    const heelOff = footOffset(FOOT_HEEL.x, FOOT_HEEL.y, FOOT_HEEL.z, a.footPitch, a.footYaw);
    const toeOff = footOffset(FOOT_TOE.x, FOOT_TOE.y, FOOT_TOE.z, a.footPitch, a.footYaw);
    caps.push({
      part: `foot-${name}`,
      a: { x: a.foot.x + heelOff.x, y: a.foot.y + heelOff.y, z: a.foot.z + heelOff.z },
      b: { x: a.foot.x + toeOff.x, y: a.foot.y + toeOff.y, z: a.foot.z + toeOff.z },
      r: FOOT_R,
    });
  }
  return caps;
}

// ---------------------------------------------------------------------------
// 3. Full action-flow clearance sweep
// ---------------------------------------------------------------------------

const U_DENSE = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875];
const U_COARSE = [0, 0.25, 0.5, 0.75];

function createStats() {
  return {
    arm: { d: Infinity, at: null },
    leg: { d: Infinity, at: null },
    deck: { d: Infinity, at: null },
    near: { d: Infinity, at: null },
    perPhase: new Map(),
    violations: [],
  };
}

function recordPhase(stats, phase, kind, d, at) {
  let entry = stats.perPhase.get(phase);
  if (!entry) {
    entry = { arm: Infinity, leg: Infinity, deck: Infinity };
    stats.perPhase.set(phase, entry);
  }
  if (d < entry[kind]) entry[kind] = d;
}

function fmtCam(c) {
  return `(${c.x.toFixed(3)}, ${c.y.toFixed(3)}, ${c.z.toFixed(3)})`;
}

function recordViolation(stats, kind, d, ctx, point) {
  if (stats.violations.length >= 16) return;
  stats.violations.push({
    kind,
    d: Number(d.toFixed(4)),
    phase: ctx.phase,
    label: ctx.label,
    pose: `sit=${ctx.sit} popUp=${ctx.popUp} rideBlend=${ctx.rideBlend} blend=${ctx.blend} u=${ctx.u} wave=${ctx.wave ?? 0} follow=${JSON.stringify(ctx.follow)} trim=${ctx.trimShift} pivot=${ctx.pivot} portrait=${ctx.portrait}`,
    cam: fmtCam(ctx.cam),
    point: Array.isArray(point) ? point.map((n) => Number(n.toFixed(3))) : point,
  });
}

function poseContext(spec, phase, extra) {
  return { ...spec, phase, ...extra };
}

function checkCamera(cam, skins, caps, ctx, stats) {
  const phase = ctx.phase;
  // (b) Eye above the deck surface + clearance.
  const deckClear = cam.y - deckSurfaceY(cam.z);
  if (deckClear < stats.deck.d) {
    stats.deck.d = deckClear;
    stats.deck.at = { ...ctx, cam: { x: cam.x, y: cam.y, z: cam.z } };
  }
  recordPhase(stats, phase, "deck", deckClear, ctx);
  if (deckClear < MIN_DECK_CLEAR) recordViolation(stats, "deck", deckClear, ctx, null);

  // (a)/(c) Arm + hand vertices vs camera.
  for (const skin of skins) {
    const f = skin.flat;
    let best2 = Infinity;
    let bestI = -1;
    for (let i = 0; i < f.length; i += 3) {
      const dx = f[i] - cam.x;
      const dy = f[i + 1] - cam.y;
      const dz = f[i + 2] - cam.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < best2) {
        best2 = d2;
        bestI = i;
      }
    }
    const d = Math.sqrt(best2);
    const p = [f[bestI], f[bestI + 1], f[bestI + 2]];
    recordPhase(stats, phase, "arm", d, ctx);
    if (d < stats.arm.d) {
      stats.arm.d = d;
      stats.arm.at = { ...ctx, side: skin.side > 0 ? "R" : "L", which: skin.which, point: p.map((n) => Number(n.toFixed(4))), cam: { x: cam.x, y: cam.y, z: cam.z } };
    }
    if (d < stats.near.d) {
      stats.near.d = d;
      stats.near.at = { kind: "arm", ...ctx, side: skin.side > 0 ? "R" : "L", which: skin.which, point: p };
    }
    if (d < MIN_BODY) recordViolation(stats, "arm", d, { ...ctx, side: skin.side > 0 ? "R" : "L", which: skin.which }, p);
  }

  // (a)/(c) Leg/foot capsule surfaces vs camera.
  for (const cap of caps) {
    const d = pointSegDist(cam, cap.a, cap.b) - cap.r;
    recordPhase(stats, phase, "leg", d, ctx);
    if (d < stats.leg.d) {
      stats.leg.d = d;
      stats.leg.at = { ...ctx, part: cap.part, cam: { x: cam.x, y: cam.y, z: cam.z } };
    }
    if (d < stats.near.d) {
      stats.near.d = d;
      stats.near.at = { kind: "leg", ...ctx, part: cap.part };
    }
    if (d < MIN_BODY) recordViolation(stats, "leg", d, { ...ctx, part: cap.part }, null);
  }
}

function runPose(spec, stats) {
  const skins = poseArms(spec);
  const popUpS = popUpSmooth(spec.popUp);
  const sitC = clamp01(spec.sit);
  const sitSmooth = sitC * sitC * (3 - 2 * sitC);
  const bodySit = sitSmooth * (1 - popUpS);
  const bobBound = headBobBound(bodySit, popUpS, spec.blend);
  const rideBlends = spec.rideBlends ?? [0];
  const trims = spec.trims ?? [0];
  const pivots = spec.pivots ?? [0];
  for (const rideBlend of rideBlends) {
    const maxX = cameraXBound(rideBlend);
    for (const portrait of [false, true]) {
      const caps = legCapsules(spec.sit, spec.popUp, portrait);
      for (const xOff of [-maxX, 0, maxX]) {
        for (const bob of [-bobBound, 0, bobBound]) {
          for (const trimShift of trims) {
            for (const pivot of pivots) {
              const cam = sceneCameraLocal({
                portrait,
                sit: spec.sit,
                popUp: spec.popUp,
                rideBlend,
                xOff,
                bob,
                trimShift,
                pivot,
              });
              const ctx = poseContext(spec, spec.phase ?? spec.label, {
                rideBlend,
                portrait,
                xOff,
                bob,
                trimShift,
                pivot,
                cam: { x: cam.x, y: cam.y, z: cam.z },
              });
              checkCamera(cam, skins, caps, ctx, stats);
            }
          }
        }
      }
    }
  }
}

test("first-person camera clears arms, legs, feet, near sphere and deck across the action flow", () => {
  const stats = createStats();
  const t0 = Date.now();
  const asymFollows = [
    { paddleAsym: 1, brace: 0, turnNorm: 1.5 },
    { paddleAsym: 1, brace: 0, turnNorm: -1.5 },
  ];
  const braceFollows = [
    { paddleAsym: 0, brace: 1, turnNorm: 1.5 },
    { paddleAsym: 0, brace: 1, turnNorm: -1.5 },
    { paddleAsym: 0, brace: 0.6, turnNorm: 0.75 },
  ];

  // 1. Prone rest + full paddle stroke + prone turning stroke asymmetry.
  for (const blend of [0, 0.25, 0.5, 0.75, 1]) {
    for (const u of U_DENSE) {
      runPose({ label: "prone", sit: 0, popUp: 0, blend, u }, stats);
    }
  }
  for (const follow of asymFollows) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of U_COARSE) {
        runPose(
          { label: "prone-turn-asym", sit: 0, popUp: 0, blend, u, follow, turnRate: follow.turnNorm },
          stats,
        );
      }
    }
  }

  // 2. Seated rail hands, wave arm sweep, seated turn asymmetry.
  for (const blend of [0, 0.5, 1]) {
    for (const u of U_COARSE) {
      runPose({ label: "seated", sit: 1, popUp: 0, blend, u, pivots: [0, 1] }, stats);
    }
  }
  for (const waveSide of [-1, 1]) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of [0, 0.5]) {
        for (const wavePhase of [0, 0.25, 0.5, 0.75]) {
          runPose(
            { label: "seated-wave", sit: 1, popUp: 0, blend, u, wave: 1, waveSide, wavePhase },
            stats,
          );
        }
      }
    }
  }
  for (const follow of asymFollows) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of U_COARSE) {
        runPose(
          { label: "seated-turn-asym", sit: 1, popUp: 0, blend, u, follow, turnRate: follow.turnNorm },
          stats,
        );
      }
    }
  }

  // 3. Sit transitions (prone -> seated) including the opposite-arm wave.
  for (const sit of [0.25, 0.5, 0.75]) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of U_COARSE) {
        runPose({ label: "sit-transition", sit, popUp: 0, blend, u }, stats);
      }
    }
    for (const wavePhase of [0, 0.5]) {
      runPose(
        {
          label: "sit-transition-wave",
          sit,
          popUp: 0,
          blend: 1,
          u: 0.5,
          wave: 1,
          waveSide: sit < 0.5 ? 1 : -1,
          wavePhase,
        },
        stats,
      );
    }
  }

  // 4. Pop-up from chase prone (sit = 0, popUp 0 -> 1). Reachability: the
  //    mode only switches TAKEOFF -> RIDING once popUp >= 0.95 (and popUpS is
  //    already 1 there), so rideBlend stays 0 through the pop-up rise and only
  //    travels 0 -> 1 while standing.
  // Early raw popUp (0.10-0.20) moves the arms linearly (+popUp*0.12 lift)
  // while popUpS = smoothstep(popUp, 0.12, 0.62) is still ~0, so the stroke
  // recovery phase is sampled densely there.
  const popUps = [0.1, 0.13, 0.15, 0.17, 0.2, 0.25, 0.35, 0.45, 0.55, 0.7, 0.85];
  for (const popUp of popUps) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of popUp <= 0.2 ? U_DENSE : U_COARSE) {
        runPose({ label: "popup-chase", sit: 0, popUp, blend, u, rideBlends: [0] }, stats);
      }
    }
  }
  for (const popUp of [0.95, 1.0]) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of U_COARSE) {
        runPose(
          { label: "popup-chase-stand", sit: 0, popUp, blend, u, rideBlends: [0, 0.5, 1] },
          stats,
        );
      }
    }
  }
  // Brace during the pop-up is bounded by the body-follow target
  // armBrace(<=1) * intensity(<=1) * popUpS * (1 + 0.6 * kickOut(<=1)).
  for (const popUp of [0.25, 0.45, 0.65, 0.85]) {
    const braceMax = Math.min(1, 1.6 * popUpSmooth(popUp));
    for (const turnNorm of [1.5, -1.5]) {
      for (const scale of [0.5, 1]) {
        const follow = { paddleAsym: 0, brace: braceMax * scale, turnNorm };
        for (const blend of [0, 1]) {
          for (const u of [0, 0.5]) {
            runPose(
              {
                label: "popup-chase-brace",
                sit: 0,
                popUp,
                blend,
                u,
                follow,
                turnRate: turnNorm,
                rideBlends: [0],
              },
              stats,
            );
          }
        }
      }
    }
  }

  // 4b. Ride-exit fade: rideBlend decays (tau 0.42) while popUp falls from 1
  //     (fall tau 0.55). First-order bound rideBlend <= popUp^(0.55/0.42),
  //     stressed by 1.25x, with brace still allowed up to 1.6 * popUpS.
  const exitPopUps = [0.15, 0.2, 0.25, 0.3, 0.35, 0.45, 0.55, 0.7, 0.85, 0.95];
  for (const popUp of exitPopUps) {
    const residual = Math.min(1, Math.pow(popUp, 0.55 / 0.42) * 1.25);
    const braceMax = Math.min(1, 1.6 * popUpSmooth(popUp));
    for (const rideBlend of [0, residual]) {
      for (const blend of [0, 0.5, 1]) {
        for (const u of [0, 0.5]) {
          runPose({ label: "ride-exit-fade", sit: 0, popUp, blend, u, rideBlends: [rideBlend] }, stats);
        }
      }
      if (braceMax > 0.01) {
        for (const turnNorm of [1.5, -1.5]) {
          runPose(
            {
              label: "ride-exit-fade-brace",
              sit: 0,
              popUp,
              blend: 1,
              u: 0.5,
              follow: { paddleAsym: 0, brace: braceMax, turnNorm },
              turnRate: turnNorm,
              rideBlends: [rideBlend],
            },
            stats,
          );
        }
      }
    }
  }

  // 5. Pop-up from seated (sit = 1, popUp 0 -> 1). Only standing height pairs
  //    with a riding blend (same reachability rule as above).
  for (const popUp of [0.2, 0.35, 0.5, 0.65, 0.8]) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of [0, 0.5]) {
        runPose({ label: "popup-seated", sit: 1, popUp, blend, u, rideBlends: [0] }, stats);
      }
    }
  }
  for (const popUp of [0.95, 1.0]) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of [0, 0.5]) {
        runPose(
          { label: "popup-seated-stand", sit: 1, popUp, blend, u, rideBlends: [0, 0.5, 1] },
          stats,
        );
      }
    }
  }

  // 6. Standing / riding with brace extremes + trim shift at riding eye.
  const standingFollows = [
    { paddleAsym: 0, brace: 0, turnNorm: 0 },
    ...braceFollows,
  ];
  for (const follow of standingFollows) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of U_COARSE) {
        runPose(
          {
            label: "standing-riding",
            sit: 0,
            popUp: 1,
            blend,
            u,
            follow,
            turnRate: follow.turnNorm,
            rideBlends: [0, 0.5, 1],
          },
          stats,
        );
      }
    }
  }
  for (const follow of braceFollows.slice(0, 2)) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of [0, 0.5]) {
        runPose(
          {
            label: "standing-riding-trim",
            sit: 0,
            popUp: 1,
            blend,
            u,
            follow,
            turnRate: follow.turnNorm,
            rideBlends: [1],
            trims: [-1, 1],
          },
          stats,
        );
      }
    }
  }

  const elapsedMs = Date.now() - t0;

  // Report worst measured margins so thresholds can be revisited with evidence.
  const summary = [];
  summary.push(`sweep time ${elapsedMs} ms`);
  summary.push(`worst arm/hand vertex distance: ${stats.arm.d.toFixed(4)} m ${JSON.stringify({ ...stats.arm.at, cam: stats.arm.at.cam })}`);
  summary.push(`worst leg/foot capsule clearance: ${stats.leg.d.toFixed(4)} m ${JSON.stringify(stats.leg.at)}`);
  summary.push(`worst deck clearance (eye - deckSurfaceY): ${stats.deck.d.toFixed(4)} m ${JSON.stringify({ label: stats.deck.at.label, sit: stats.deck.at.sit, popUp: stats.deck.at.popUp, rideBlend: stats.deck.at.rideBlend, portrait: stats.deck.at.portrait, cam: stats.deck.at.cam })}`);
  summary.push(`closest body geometry overall (near sphere check, limit ${NEAR_PLANE}): ${stats.near.d.toFixed(4)} m (${stats.near.at.kind}) at ${stats.near.at.label} sit=${stats.near.at.sit} popUp=${stats.near.at.popUp} rideBlend=${stats.near.at.rideBlend}`);
  for (const [phase, e] of stats.perPhase) {
    summary.push(`phase ${phase}: arm>=${e.arm.toFixed(4)} leg>=${e.leg.toFixed(4)} deck>=${e.deck.toFixed(4)}`);
  }
  console.log(`[camera-body-clearance]\n${summary.join("\n")}`);

  assert.equal(
    stats.violations.length,
    0,
    `camera/body clearance violations (${stats.violations.length} shown):\n${JSON.stringify(stats.violations, null, 2)}\nworst arm ${stats.arm.d.toFixed(4)} leg ${stats.leg.d.toFixed(4)} deck ${stats.deck.d.toFixed(4)}`,
  );
  assert.ok(
    stats.arm.d >= MIN_BODY,
    `arm/hand closer than ${MIN_BODY} m to camera: ${stats.arm.d.toFixed(4)} at ${JSON.stringify(stats.arm.at)}`,
  );
  assert.ok(
    stats.leg.d >= MIN_BODY,
    `leg/foot closer than ${MIN_BODY} m to camera: ${stats.leg.d.toFixed(4)} at ${JSON.stringify(stats.leg.at)}`,
  );
  assert.ok(
    stats.deck.d >= MIN_DECK_CLEAR,
    `eye below deck + ${MIN_DECK_CLEAR} m: ${stats.deck.d.toFixed(4)} at ${JSON.stringify(stats.deck.at)}`,
  );
  assert.ok(
    stats.near.d > NEAR_PLANE,
    `body geometry inside near sphere (${NEAR_PLANE} m): ${stats.near.d.toFixed(4)} at ${JSON.stringify(stats.near.at)}`,
  );
  assert.ok(elapsedMs < 8000, `sweep took ${elapsedMs} ms (budget 8000 ms)`);
});

// ---------------------------------------------------------------------------
// 4. Riding look movement: camera fixed, look yaw/pitch sweeps
// ---------------------------------------------------------------------------

function rayTriangle(ox, oy, oz, dx, dy, dz, flat, tris) {
  let best = Infinity;
  for (let i = 0; i < tris.length; i += 3) {
    const ia = tris[i] * 3;
    const ib = tris[i + 1] * 3;
    const ic = tris[i + 2] * 3;
    const ax = flat[ia], ay = flat[ia + 1], az = flat[ia + 2];
    const e1x = flat[ib] - ax, e1y = flat[ib + 1] - ay, e1z = flat[ib + 2] - az;
    const e2x = flat[ic] - ax, e2y = flat[ic + 1] - ay, e2z = flat[ic + 2] - az;
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det;
    const tx = ox - ax, ty = oy - ay, tz = oz - az;
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (t > 1e-6 && t < best) best = t;
  }
  return best;
}

function raySphereT(ox, oy, oz, dx, dy, dz, cx, cy, cz, r) {
  const mx = ox - cx, my = oy - cy, mz = oz - cz;
  const b = mx * dx + my * dy + mz * dz;
  const c = mx * mx + my * my + mz * mz - r * r;
  const disc = b * b - c;
  if (disc < 0) return Infinity;
  const s = Math.sqrt(disc);
  const t1 = -b - s;
  if (t1 > 1e-6) return t1;
  const t2 = -b + s;
  return t2 > 1e-6 ? t2 : Infinity; // camera strictly inside sphere -> exit fallback
}

function rayCapsuleT(ox, oy, oz, dx, dy, dz, a, b, r) {
  // Capsule = union of end spheres + cylinder over segment a->b.
  let best = Math.min(
    raySphereT(ox, oy, oz, dx, dy, dz, a.x, a.y, a.z, r),
    raySphereT(ox, oy, oz, dx, dy, dz, b.x, b.y, b.z, r),
  );
  const wx = b.x - a.x, wy = b.y - a.y, wz = b.z - a.z;
  const len2 = wx * wx + wy * wy + wz * wz;
  if (len2 > 1e-12) {
    const len = Math.sqrt(len2);
    const ux = wx / len, uy = wy / len, uz = wz / len;
    const ocx = ox - a.x, ocy = oy - a.y, ocz = oz - a.z;
    const dU = dx * ux + dy * uy + dz * uz;
    const oU = ocx * ux + ocy * uy + ocz * uz;
    const qx = ocx - oU * ux, qy = ocy - oU * uy, qz = ocz - oU * uz;
    const dpx = dx - dU * ux, dpy = dy - dU * uy, dpz = dz - dU * uz;
    const A = dpx * dpx + dpy * dpy + dpz * dpz;
    const B = 2 * (qx * dpx + qy * dpy + qz * dpz);
    const C = qx * qx + qy * qy + qz * qz - r * r;
    if (A > 1e-12) {
      const disc = B * B - 4 * A * C;
      if (disc >= 0) {
        const s = Math.sqrt(disc);
        for (const t of [(-B - s) / (2 * A), (-B + s) / (2 * A)]) {
          if (t <= 1e-6 || t >= best) continue;
          const sAxis = oU + t * dU;
          if (sAxis >= 0 && sAxis <= len) best = t;
        }
      }
    }
  }
  return best;
}

/** First ray hit with the board deck surface (y = deckSurfaceY(z)). */
function rayDeckT(ox, oy, oz, dx, dy, dz) {
  if (dy >= -1e-6) return null;
  let prev = 0;
  let fPrev = oy - deckSurfaceY(oz);
  for (let t = 0.05; t < 6; t += 0.05) {
    const f = oy + dy * t - deckSurfaceY(oz + dz * t);
    if (f <= 0 && fPrev > 0) {
      let lo = prev, hi = t;
      for (let i = 0; i < 32; i++) {
        const m = 0.5 * (lo + hi);
        const fm = oy + dy * m - deckSurfaceY(oz + dz * m);
        if (fm > 0) lo = m;
        else hi = m;
      }
      const tt = 0.5 * (lo + hi);
      return { t: tt, x: ox + dx * tt, y: oy + dy * tt, z: oz + dz * tt };
    }
    prev = t;
    fPrev = f;
  }
  return null;
}

test("riding look movement: camera position is fixed while gaze pitch/yaw sweep; down-look sees deck/feet without body clipping", () => {
  const stats = createStats();
  const braceFollows = [
    { paddleAsym: 0, brace: 0, turnNorm: 0 },
    { paddleAsym: 0, brace: 1, turnNorm: 1.5 },
    { paddleAsym: 0, brace: 1, turnNorm: -1.5 },
  ];
  // Ride eye = standY/standZ at rideBlend 1, popUp/standing 1.
  const popUpS = popUpSmooth(1);
  const rideEye = ridingEyeModel(1);
  const bobBound = headBobBound(0, popUpS, 0);
  const maxX = cameraXBound(1);
  const lookPitches = [0.65, 0.75, 0.85, 0.95, 1.0];
  const lookYaws = [-Math.PI, (-3 * Math.PI) / 4, -Math.PI / 2, -Math.PI / 4, 0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4, Math.PI];

  let worstRayT = Infinity;
  let worstRayAt = null;
  let worstArmClear = { d: Infinity, at: null };
  let downLookCases = 0;
  let worstDeckT = 0;
  let shallowestFeetNdcY = -Infinity;
  let feetMinNdcSample = null;
  let rayCount = 0;

  for (const follow of braceFollows) {
    const skins = poseArms({
      sit: 0,
      popUp: 1,
      blend: 0,
      u: 0,
      follow,
      turnRate: follow.turnNorm,
    });
    const caps = legCapsules(0, 1, false);
    const standing = standingBodyPose(false, 0);

    // Camera position is determined by the eye + head bob + lateral/trim;
    // rotating the look never changes it.
    for (const xOff of [-maxX, maxX]) {
      for (const bob of [-bobBound, bobBound]) {
        for (const trimShift of [-1, 1]) {
          for (const portrait of [false, true]) {
            const cam = sceneCameraLocal({
              portrait,
              sit: 0,
              popUp: 1,
              rideBlend: 1,
              xOff,
              bob,
              trimShift,
            });
            // Clearance at the fixed eye (reported through the same model).
            for (const skin of skins) {
              const f = skin.flat;
              for (let i = 0; i < f.length; i += 3) {
                const dx = f[i] - cam.x, dy = f[i + 1] - cam.y, dz = f[i + 2] - cam.z;
                const d = Math.hypot(dx, dy, dz);
                if (d < worstArmClear.d) {
                  worstArmClear = {
                    d,
                    at: `brace=${follow.brace}/${follow.turnNorm} skin=${skin.side > 0 ? "R" : "L"}/${skin.which} portrait=${portrait} xOff=${xOff.toFixed(3)}`,
                  };
                }
              }
            }
            for (const cap of caps) {
              const d = pointSegDist(cam, cap.a, cap.b) - cap.r;
              if (d < stats.leg.d) {
                stats.leg.d = d;
                stats.leg.at = { label: "look-fixed-eye", part: cap.part, portrait };
              }
            }
            if (cam.y - deckSurfaceY(cam.z) < stats.deck.d) {
              stats.deck.d = cam.y - deckSurfaceY(cam.z);
              stats.deck.at = { label: "look-fixed-eye", portrait };
            }
          }
        }
      }
    }

    // Ray sweeps use the forward-most trim/eye extremes (closest to body).
    for (const xOff of [-maxX, maxX]) {
      for (const portrait of [false, true]) {
        const aspect = portrait ? 390 / 844 : 844 / 390;
        const cam = sceneCameraLocal({
          portrait,
          sit: 0,
          popUp: 1,
          rideBlend: 1,
          xOff,
          bob: -bobBound,
          trimShift: 1, // eye pulled back/forward into the board frame
        });
        const seatPitch = seatCameraPitch(0, 1, 0, 0); // standing: 0

        // --- Down-look onto deck/feet (gazePitch 0.65..1.0, forward yaw) ---
        for (const gazePitch of [0.65, 0.7, 0.8, 0.9, 0.95, 1.0]) {
          downLookCases++;
          const camPitch = lookPitchEff(gazePitch, rideEye, popUpS, 0);
          const dir = boardFrameLook(0, 0, camPitch, seatPitch);
          const deckHit = rayDeckT(cam.x, cam.y, cam.z, dir.x, dir.y, dir.z);
          const onBoard =
            deckHit !== null &&
            Math.abs(deckHit.x) <= boardHullHalfWidth(deckHit.z) &&
            deckHit.z >= -1.2 &&
            deckHit.z <= 1.2;
          assert.ok(
            onBoard,
            `down-look at gazePitch=${gazePitch} (camPitch ${camPitch.toFixed(3)}) did not land on the deck: hit=${JSON.stringify(deckHit)}`,
          );
          if (deckHit.t > worstDeckT) worstDeckT = deckHit.t;
          // A concrete foot mesh point (sole / ankle / toe / heel) must be
          // inside the frustum: looking down shows the deck and feet, and the
          // camera is not buried in the body.
          const fov = fovFor({ portrait, sit: 0, popUp: 1, rideBlend: 1, riding: true });
          const camera = new THREE.PerspectiveCamera(fov, aspect, NEAR_PLANE, 1100);
          camera.position.set(cam.x, cam.y, cam.z);
          camera.up.set(0, 1, 0);
          camera.lookAt(cam.x + dir.x, cam.y + dir.y, cam.z + dir.z);
          camera.updateMatrixWorld(true);
          camera.updateProjectionMatrix();
          let visibleFootPoint = null;
          let anyFootSample = false;
          for (const side of [-1, 1]) {
            const leg = standingLegAnchors(standing, side);
            const heelOff = footOffset(FOOT_HEEL.x, FOOT_HEEL.y, FOOT_HEEL.z, leg.footPitch, leg.footYaw);
            const toeOff = footOffset(FOOT_TOE.x, FOOT_TOE.y, FOOT_TOE.z, leg.footPitch, leg.footYaw);
            const samples = [
              ["ankle", leg.ankle],
              ["foot", leg.foot],
              ["footTop", { x: leg.foot.x, y: leg.foot.y + 0.103, z: leg.foot.z }],
              ["heel", { x: leg.foot.x + heelOff.x, y: leg.foot.y + heelOff.y, z: leg.foot.z + heelOff.z }],
              ["toe", { x: leg.foot.x + toeOff.x, y: leg.foot.y + toeOff.y, z: leg.foot.z + toeOff.z }],
            ];
            for (const [name, p] of samples) {
              anyFootSample = true;
              const v = new THREE.Vector3(p.x, p.y, p.z);
              const cs = v.clone().applyMatrix4(camera.matrixWorldInverse);
              if (cs.z >= -NEAR_PLANE) continue;
              const ndc = v.clone().project(camera);
              if (Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1) {
                if (ndc.y > shallowestFeetNdcY) {
                  shallowestFeetNdcY = ndc.y;
                  feetMinNdcSample = {
                    gazePitch,
                    camPitch: Number(camPitch.toFixed(3)),
                    portrait,
                    side: side > 0 ? "R" : "L",
                    name,
                    ndc: [Number(ndc.x.toFixed(3)), Number(ndc.y.toFixed(3))],
                  };
                }
                if (!visibleFootPoint) {
                  visibleFootPoint = { side: side > 0 ? "R" : "L", name, ndc: [Number(ndc.x.toFixed(3)), Number(ndc.y.toFixed(3))] };
                }
              }
            }
          }
          assert.ok(anyFootSample);
          assert.ok(
            visibleFootPoint !== null,
            `down-look at gazePitch=${gazePitch} (camPitch ${camPitch.toFixed(3)}) portrait=${portrait} xOff=${xOff.toFixed(3)} sees no foot/ankle/heel/toe point inside the frustum`,
          );
        }

        // --- Full horizontal gaze/glance sweep + down/level/up pitch ---
        const pitchCases = [
          { tag: "look-down-0.65", camPitch: 0.65 },
          { tag: "look-down-0.85", camPitch: 0.85 },
          { tag: "look-down-1.0", camPitch: 1.0 },
          { tag: "look-down-derived", camPitch: lookPitchEff(0.65, rideEye, popUpS, 0) },
          { tag: "level", camPitch: 0.135 },
          { tag: "look-up", camPitch: lookPitchEff(-0.12, rideEye, popUpS, 0) },
        ];
        for (const pitchCase of pitchCases) {
          for (const yaw of lookYaws) {
            const dir = boardFrameLook(yaw, 0, pitchCase.camPitch, seatPitch);
            rayCount++;
            let nearest = Infinity;
            let nearestKind = null;
            for (const skin of skins) {
              const t = rayTriangle(cam.x, cam.y, cam.z, dir.x, dir.y, dir.z, skin.flat, skin.tris);
              if (t < nearest) {
                nearest = t;
                nearestKind = `${skin.side > 0 ? "R" : "L"}-${skin.which}`;
              }
            }
            for (const cap of caps) {
              const t = rayCapsuleT(cam.x, cam.y, cam.z, dir.x, dir.y, dir.z, cap.a, cap.b, cap.r);
              if (t < nearest) {
                nearest = t;
                nearestKind = cap.part;
              }
            }
            if (nearest < worstRayT) {
              worstRayT = nearest;
              worstRayAt = {
                brace: `${follow.brace}/${follow.turnNorm}`,
                portrait,
                xOff: Number(xOff.toFixed(3)),
                pitch: `${pitchCase.tag} ${pitchCase.camPitch.toFixed(3)}`,
                yaw: Number(yaw.toFixed(3)),
                kind: nearestKind,
                t: Number(nearest.toFixed(3)),
              };
            }
            // Rotating the look must never put geometry inside the near sphere
            // in front of the fixed camera.
            assert.ok(
              !(nearest < NEAR_PLANE),
              `geometry inside near sphere along look ray (${nearestKind} at t=${nearest.toFixed(4)} m) brace=${follow.brace}/${follow.turnNorm} portrait=${portrait} pitch=${pitchCase.tag} yaw=${yaw.toFixed(3)}`,
            );
          }
        }
      }
    }
  }

  // Camera fixed-eye body clearance in riding.
  assert.ok(worstArmClear.d >= MIN_BODY, `riding eye arm clearance ${worstArmClear.d.toFixed(4)} at ${JSON.stringify(worstArmClear.at)}`);
  assert.ok(stats.leg.d >= MIN_BODY, `riding eye leg clearance ${stats.leg.d.toFixed(4)} at ${JSON.stringify(stats.leg.at)}`);
  assert.ok(stats.deck.d >= MIN_DECK_CLEAR, `riding eye deck clearance ${stats.deck.d.toFixed(4)} at ${JSON.stringify(stats.deck.at)}`);

  console.log(
    `[camera-body-clearance look]\n` +
      `riding fixed-eye arm min ${worstArmClear.d.toFixed(4)} m (${JSON.stringify(worstArmClear.at)})\n` +
      `riding fixed-eye leg min ${stats.leg.d.toFixed(4)} m; deck min ${stats.deck.d.toFixed(4)} m\n` +
      `look rays tested: ${rayCount}; nearest body hit along any ray: ${worstRayT === Infinity ? "none" : `${worstRayT.toFixed(3)} m (${worstRayAt.kind}) at ${JSON.stringify(worstRayAt)}`}\n` +
      `down-look cases: ${downLookCases}; all hit the deck on-board (worst deck hit t=${worstDeckT.toFixed(3)} m); all had a foot/ankle/heel/toe point in frustum; highest visible foot NDC y=${shallowestFeetNdcY.toFixed(3)} ${JSON.stringify(feetMinNdcSample)}`,
  );
});
