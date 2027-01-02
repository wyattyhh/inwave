// First-person camera / body clearance acceptance across the whole action flow.
//
// Complete-human architecture (decisions/2027-01-02-complete-human-model-eye-camera):
// the camera is rigidly mounted at the authoritative skeleton's eye anchor
// (src/body-pose.ts eye in the blended FullBodyPose), and the body is the
// rendered human mesh (src/human-body.ts). This test pins the owner-visible
// invariants:
//   (a) no arm/hand or visible body geometry is closer than 0.10 m to the
//       camera position in any reachable pose (near-plane 0.05 m safety);
//   (b) the eye stays >= 0.15 m above deckSurfaceY at its z in every pose;
//   (c) the near sphere (0.05 m) contains no body geometry during sit /
//       turn / pop-up / standing transitions;
//   (d) while standing/riding, rotating the look (shallow down-look to the
//       deepest reachable down-look, look up, look left/right) never moves
//       the camera into geometry, the board stays in frame and the deepest
//       reachable down-look lands on the deck / feet instead of clipping
//       inside the rider. The deck-entry look angle follows from the REAL
//       standing eye height (1.42 m), so the deck-landing sweep is derived
//       from the shipped gaze range instead of a hardcoded pitch list.
//
// Camera positions/orientations come from the real shipped code:
//   - the scene camera formula: solveBodyPose -> pose.eye -> boardFramePoint
//     with seatCameraPitch (scene.ts camera block, structural patterns are
//     asserted against src/scene.ts so drift fails loudly);
//   - seatedBodyPose / standingBodyPose / proneBodyPose / seatCameraPitch /
//     boardFramePoint / boardFrameLook from src/body-pose.ts;
//   - RIDE_CAMERA from src/params.ts and resolveCameraFov from
//     src/camera-rig.ts;
//   - createArm / bindArm / poseArmAndHand / sampleArmCycle for the skinned
//     arms, with armFollow + applyArmPose brace/asymmetry extremes;
//   - createHumanBody / solveBodyPose for the REAL rendered body meshes.
//
// Pure Node + three, deterministic, no DOM.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { createArm, bindArm, poseArmAndHand, sampleArmCycle, OUTLINE_WIDTH } from "../src/arms.ts";
import {
  CALM_WATERLINE_Y,
  boardFrameLook,
  boardFramePoint,
  boardHullHalfWidth,
  deckSurfaceY,
  seatCameraPitch,
  seatedBodyPose,
} from "../src/body-pose.ts";
import { createHumanBody } from "../src/human-body.ts";
import { solveBodyPose } from "../src/scene.ts";
import { BASE_GAZE_PITCH } from "../src/pose.ts";
import { DEFAULT_PARAMS, RIDE_CAMERA } from "../src/params.ts";
import { resolveCameraFov, ridingFov } from "../src/camera-rig.ts";
import { armFollow, applyArmPose } from "../src/body-follow.ts";

const MIN_BODY = 0.10;
const NEAR_PLANE = 0.05;
const MIN_DECK_CLEAR = 0.15;

// ---------------------------------------------------------------------------
// 0. Camera contract: skeleton eye anchor + scene framing literals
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

// Structural camera formulas the model below mirrors verbatim. The camera
// must sit at the blended skeleton pose's eye anchor (same pose the body mesh
// reads) transformed by board yaw + seat pitch; there is no independent
// eye-height constant any more.
requireScenePattern(
  /const camWorld = boardFramePointFull\(bodyPose\.eye, yaw, boardPitchTotal, boardRollTotal\);/,
  "camera at skeleton eye (exact board transform incl. roll)",
);
requireScenePattern(
  /const seatPitch = seatCameraPitch\(board\.pitch, popUp, pivot, bodySit\);/,
  "seatCameraPitch follow",
);
requireScenePattern(/solveBodyPose\(bodyPose, legSitS, popUpS,/, "one blended skeleton pose");
requireScenePattern(/humanBody\.setPose\(bodyPose\);/, "body mesh reads the same pose");
requireScenePattern(/const bodySit = sitSmooth \* \(1 - popUpS\);/, "bodySit");
requireScenePattern(/const sitSmooth = sitVis \* sitVis \* \(3 - 2 \* sitVis\);/, "sitSmooth");
requireScenePattern(/const ridePitchLift = RIDE_CAMERA\.gazePitchLift \* rideBlend;/, "riding pitch lift");
requireScenePattern(/const lookPitchEff = pitchOverride\(\) \?\? \(view/, "lookPitchEff source");
for (const legacy of [
  /const proneY\b/,
  /const proneZ\b/,
  /const sitY\b/,
  /const standY\b/,
  /RIDE_CAMERA\.standEyeY/,
  /RIDE_CAMERA\.standEyeZ/,
  /function ridingEye/,
  /const headBob\b/,
  /const trimShift\b/,
  /const camXBodyDelta\b/,
]) {
  assert.ok(!legacy.test(sceneSrc), `src/scene.ts must not reintroduce the old camera literal ${legacy}`);
}

const SCENE = {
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
  gazeMin: parseSceneNumber(
    /view\.gazePitch - ridePitchLift \+ RIDE_CAMERA\.rideLookDown \* popUpS \+\s*bodySit \* seated\.framingPitch,\s*(-?[0-9.]+),\s*([0-9.]+),/,
    "look pitch clamp min",
    1,
  ),
  gazeMax: parseSceneNumber(
    /view\.gazePitch - ridePitchLift \+ RIDE_CAMERA\.rideLookDown \* popUpS \+\s*bodySit \* seated\.framingPitch,\s*(-?[0-9.]+),\s*([0-9.]+),/,
    "look pitch clamp max",
    2,
  ),
};

assert.ok(
  Math.abs(SCENE.gazeFallbackPitch - BASE_GAZE_PITCH) < 1e-9,
  `scene gaze fallback ${SCENE.gazeFallbackPitch} != BASE_GAZE_PITCH ${BASE_GAZE_PITCH}`,
);
assert.ok(
  Math.abs(SCENE.pronePitchLift - 0.085) < 1e-9,
  `prone framing lift changed: ${SCENE.pronePitchLift} (expected 0.085)`,
);

// Reachable riding look-down: after pop-up every vertical drag tilts the LOOK
// (surfer.ts gazeTargetPitch). Parsed so the down-look contract uses the real
// shipped gaze range rather than a hardcoded pitch list.
const surferSrc = await readFile(new URL("../src/surfer.ts", import.meta.url), "utf8");
function parseSurferNumber(re, label, group = 1) {
  const m = surferSrc.match(re);
  assert.ok(
    m,
    `cannot parse ${label} from src/surfer.ts - update this test's look contract instead of hardcoding`,
  );
  const v = Number(m[group]);
  assert.ok(Number.isFinite(v), `${label} parsed as non-finite (${m[group]})`);
  return v;
}
const GAZE = {
  standBase: parseSurferNumber(
    /BASE_GAZE_PITCH \+ ([0-9.]+) \+ lookY \* params\.gazePitchRange \* ([0-9.]+),/,
    "standing gaze base offset",
    1,
  ),
  lookYGain: parseSurferNumber(
    /BASE_GAZE_PITCH \+ ([0-9.]+) \+ lookY \* params\.gazePitchRange \* ([0-9.]+),/,
    "gaze pitch range gain",
    2,
  ),
  clampMin: parseSurferNumber(
    /BASE_GAZE_PITCH \+ [0-9.]+ \+ lookY \* params\.gazePitchRange \* [0-9.]+,\s*(-?[0-9.]+),\s*([0-9.]+),/,
    "gaze pitch clamp min",
    1,
  ),
  clampMax: parseSurferNumber(
    /BASE_GAZE_PITCH \+ [0-9.]+ \+ lookY \* params\.gazePitchRange \* [0-9.]+,\s*(-?[0-9.]+),\s*([0-9.]+),/,
    "gaze pitch clamp max",
    2,
  ),
};
// Full downward swipe (lookY = 1) in the standing state -> deepest reachable
// gaze pitch.
const MAX_STAND_GAZE_PITCH = clamp(
  BASE_GAZE_PITCH + GAZE.standBase + 1 * DEFAULT_PARAMS.gazePitchRange * GAZE.lookYGain,
  GAZE.clampMin,
  GAZE.clampMax,
);

function clamp01(x) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

function createBodyPoseScratch() {
  const v = () => ({ x: 0, y: 0, z: 0 });
  const leg = () => ({ hip: v(), knee: v(), ankle: v(), foot: v(), footYaw: 0, footPitch: 0 });
  return {
    eye: v(),
    headCenter: v(),
    headUp: v(),
    headForward: v(),
    neckBase: v(),
    neckTop: v(),
    spineBase: v(),
    spineMid: v(),
    spineTop: v(),
    spineUp: v(),
    torsoRight: v(),
    torsoForward: v(),
    shoulders: { left: v(), right: v() },
    hips: { left: v(), right: v() },
    legs: { left: leg(), right: leg() },
    torso: { y: 0, z: 0, rotX: 0, scaleX: 1, scaleY: 1, scaleZ: 1 },
    eyeY: 0,
    eyeZ: 0,
    framingPitch: 0,
    fovWiden: 0,
    footScale: 1,
    footSoleOffset: 0.075,
  };
}

const POSE = createBodyPoseScratch();
const SEATED_REF = seatedBodyPose(false, 0);

/** Scene pose blend (kick = 0): sitSmooth/popUpS -> skeleton + eye anchor. */
function scenePose({ sit, popUp }) {
  const popUpS = THREE.MathUtils.smoothstep(popUp, SCENE.popUpLo, SCENE.popUpHi);
  const sitC = clamp01(sit);
  const sitSmooth = sitC * sitC * (3 - 2 * sitC);
  const bodySit = sitSmooth * (1 - popUpS);
  // Scene passes legSitS = smoothstep(clamp(sitVis + kick * 0.55)) into
  // solveBodyPose; with kick = 0 that equals sitSmooth.
  solveBodyPose(POSE, sitSmooth, popUpS, null);
  return { popUpS, sitSmooth, bodySit, eye: { ...POSE.eye } };
}

/** Camera position in board-local space, mirroring the scene.ts camera block. */
function sceneCameraLocal({ sit, popUp, pivot = 0, boardPitch = 0 }) {
  const s = scenePose({ sit, popUp });
  const seatPitch = seatCameraPitch(boardPitch, popUp, pivot, s.bodySit);
  const world = boardFramePoint(s.eye, 0, seatPitch);
  return { x: world.x, y: world.y, z: world.z, seatPitch, ...s };
}

/** Scene lookPitchEff for a given gaze pitch (view present, no override). */
function lookPitchEff(gazePitch, rideBlend, popUpS, bodySit) {
  return clamp(
    gazePitch -
      RIDE_CAMERA.gazePitchLift * rideBlend +
      RIDE_CAMERA.rideLookDown * popUpS +
      bodySit * SEATED_REF.framingPitch,
    SCENE.gazeMin,
    SCENE.gazeMax,
  );
}

function fovFor({ portrait, sit, popUp, rideBlend, riding }) {
  const aspect = portrait ? 390 / 844 : 844 / 390;
  const popUpS = THREE.MathUtils.smoothstep(popUp, SCENE.popUpLo, SCENE.popUpHi);
  const sitC = clamp01(sit);
  const sitSmooth = sitC * sitC * (3 - 2 * sitC);
  const bodySit = sitSmooth * (1 - popUpS);
  const seated = seatedBodyPose(portrait, 0);
  const proneWiden = (portrait ? SCENE.widenPortrait : SCENE.widenLandscape) * (1 - bodySit) * (1 - popUpS);
  const sitWiden = seated.fovWiden * bodySit * (1 - popUpS);
  const nonRideFov = (portrait ? SCENE.fovPortraitBase : SCENE.fovLandscapeBase) + proneWiden + sitWiden;
  const rideFov = riding ? ridingFov(aspect, 1) : null;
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

test("camera contract: shipped skeleton eye and FOVs reproduce the documented framings", () => {
  // Prone framing: portrait 84 + 18 = 102 deg, landscape 68 + 3.5 = 71.5 deg.
  assert.ok(Math.abs(fovFor({ portrait: true, sit: 0, popUp: 0, rideBlend: 0, riding: false }) - 102) < 1e-9);
  assert.ok(
    Math.abs(fovFor({ portrait: false, sit: 0, popUp: 0, rideBlend: 0, riding: false }) - 71.5) < 1e-9,
  );
  // Seated: pose.fovWiden widen over the base FOV (drawn-up-knee framing,
  // 104 portrait / 88 landscape); the widen comes from the pose, not a literal.
  assert.ok(
    Math.abs(
      fovFor({ portrait: true, sit: 1, popUp: 0, rideBlend: 0, riding: false }) - (84 + SEATED_REF.fovWiden),
    ) < 1e-9,
  );
  assert.ok(
    Math.abs(
      fovFor({ portrait: false, sit: 1, popUp: 0, rideBlend: 0, riding: false }) - (68 + SEATED_REF.fovWiden),
    ) < 1e-9,
  );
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
  // Camera position IS the skeleton eye anchor: same pose in both orientations.
  const prone = sceneCameraLocal({ sit: 0, popUp: 0 });
  assert.ok(Math.abs(prone.y - POSE.eye.y) < 1e-12 && Math.abs(prone.z - POSE.eye.z) < 1e-12);
  const seated = sceneCameraLocal({ sit: 1, popUp: 0 });
  assert.ok(
    Math.abs(seated.y - SEATED_REF.eye.y) < 1e-12 && Math.abs(seated.z - SEATED_REF.eye.z) < 1e-12,
  );
  // The eye is the head anchor, never an independent constant: the standing
  // eye is well above the seated one and lies at the posed head.
  const standing = sceneCameraLocal({ sit: 0, popUp: 1 });
  assert.ok(standing.y > seated.y + 0.3 && standing.y > prone.y + 0.5);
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

// ---- Real rendered human body (src/human-body.ts) -------------------------

const humanMat = new THREE.MeshBasicMaterial();
const humanBody = createHumanBody({
  materials: { rash: humanMat, shorts: humanMat, skin: humanMat, hair: humanMat },
});
humanBody.setShowHead(false);
const humanGroup = new THREE.Group();
humanGroup.add(humanBody.group);

function bodyMeshes() {
  const out = [];
  humanBody.group.traverse((o) => {
    if (!o.isMesh) return;
    let inHead = false;
    for (let p = o; p; p = p.parent) if (p === humanBody.head) inHead = true;
    if (!inHead) out.push(o);
  });
  return out;
}

/** Visible first-person human-body vertices (board-local), given a pose state. */
function poseBody({ sit, popUp }) {
  const s = scenePose({ sit, popUp });
  humanBody.setPose(POSE);
  humanGroup.updateMatrixWorld(true);
  const verts = [];
  const tmp = new THREE.Vector3();
  for (const mesh of bodyMeshes()) {
    const pos = mesh.geometry.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      tmp.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      verts.push(tmp.x, tmp.y, tmp.z);
    }
  }
  return { verts, popUpS: s.popUpS, bodySit: s.bodySit };
}

// ---------------------------------------------------------------------------
// 3. Full action-flow clearance sweep
// ---------------------------------------------------------------------------

const U_DENSE = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875];
const U_COARSE = [0, 0.25, 0.5, 0.75];

function createStats() {
  return {
    arm: { d: Infinity, at: null },
    body: { d: Infinity, at: null },
    deck: { d: Infinity, at: null },
    near: { d: Infinity, at: null },
    perPhase: new Map(),
    violations: [],
  };
}

function recordPhase(stats, phase, kind, d) {
  let entry = stats.perPhase.get(phase);
  if (!entry) {
    entry = { arm: Infinity, body: Infinity, deck: Infinity };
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
    pose: `sit=${ctx.sit} popUp=${ctx.popUp} pivot=${ctx.pivot} boardPitch=${ctx.boardPitch} blend=${ctx.blend} u=${ctx.u} wave=${ctx.wave ?? 0} follow=${JSON.stringify(ctx.follow)}`,
    cam: fmtCam(ctx.cam),
    point: Array.isArray(point) ? point.map((n) => Number(n.toFixed(3))) : point,
  });
}

function checkCamera(cam, skins, bodyVerts, ctx, stats) {
  const phase = ctx.phase;
  // (b) Eye above the deck surface + clearance (board-local frame).
  const deckClear = cam.y - deckSurfaceY(cam.z);
  if (deckClear < stats.deck.d) {
    stats.deck.d = deckClear;
    stats.deck.at = { ...ctx, cam: { x: cam.x, y: cam.y, z: cam.z } };
  }
  recordPhase(stats, phase, "deck", deckClear);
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
    recordPhase(stats, phase, "arm", d);
    if (d < stats.arm.d) {
      stats.arm.d = d;
      stats.arm.at = {
        ...ctx,
        side: skin.side > 0 ? "R" : "L",
        which: skin.which,
        point: p.map((n) => Number(n.toFixed(4))),
        cam: { x: cam.x, y: cam.y, z: cam.z },
      };
    }
    if (d < stats.near.d) {
      stats.near.d = d;
      stats.near.at = { kind: "arm", ...ctx, side: skin.side > 0 ? "R" : "L", which: skin.which, point: p };
    }
    if (d < MIN_BODY) recordViolation(stats, "arm", d, { ...ctx, side: skin.side > 0 ? "R" : "L", which: skin.which }, p);
  }

  // (a)/(c) Rendered human-body vertices (torso, neck, legs, feet) vs camera.
  let best2 = Infinity;
  let bestI = -1;
  for (let i = 0; i < bodyVerts.length; i += 3) {
    const dx = bodyVerts[i] - cam.x;
    const dy = bodyVerts[i + 1] - cam.y;
    const dz = bodyVerts[i + 2] - cam.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < best2) {
      best2 = d2;
      bestI = i;
    }
  }
  const bd = Math.sqrt(best2);
  const bp = [bodyVerts[bestI], bodyVerts[bestI + 1], bodyVerts[bestI + 2]];
  recordPhase(stats, phase, "body", bd);
  if (bd < stats.body.d) {
    stats.body.d = bd;
    stats.body.at = {
      ...ctx,
      point: bp.map((n) => Number(n.toFixed(4))),
      cam: { x: cam.x, y: cam.y, z: cam.z },
    };
  }
  if (bd < stats.near.d) {
    stats.near.d = bd;
    stats.near.at = { kind: "body", ...ctx, point: bp };
  }
  if (bd < MIN_BODY) recordViolation(stats, "body", bd, ctx, bp);
}

function runPose(spec, stats) {
  const skins = poseArms(spec);
  const { verts } = poseBody({ sit: spec.sit, popUp: spec.popUp });
  const pivots = spec.pivots ?? [0];
  const pitches = spec.boardPitches ?? [0];
  for (const pivot of pivots) {
    for (const boardPitch of pitches) {
      const cam = sceneCameraLocal({
        sit: spec.sit,
        popUp: spec.popUp,
        pivot,
        boardPitch,
      });
      const ctx = {
        ...spec,
        phase: spec.phase ?? spec.label,
        pivot,
        boardPitch,
        cam: { x: cam.x, y: cam.y, z: cam.z },
      };
      checkCamera(cam, skins, verts, ctx, stats);
    }
  }
}

test("first-person camera clears arms, visible human body, near sphere and deck across the action flow", () => {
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

  // 2. Seated rail hands, wave arm sweep, seated turn asymmetry, board pitch
  //    extremes (seated camera rides the board pitch frame).
  for (const blend of [0, 0.5, 1]) {
    for (const u of U_COARSE) {
      runPose(
        { label: "seated", sit: 1, popUp: 0, blend, u, pivots: [0, 1], boardPitches: [-0.25, 0, 0.518] },
        stats,
      );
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

  // 4. Pop-up from chase prone (sit = 0, popUp 0 -> 1).
  const popUps = [0.1, 0.13, 0.15, 0.17, 0.2, 0.25, 0.35, 0.45, 0.55, 0.7, 0.85];
  for (const popUp of popUps) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of popUp <= 0.2 ? U_DENSE : U_COARSE) {
        runPose({ label: "popup-chase", sit: 0, popUp, blend, u }, stats);
      }
    }
  }
  for (const popUp of [0.95, 1.0]) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of U_COARSE) {
        runPose({ label: "popup-chase-stand", sit: 0, popUp, blend, u }, stats);
      }
    }
  }
  // Brace during the pop-up is bounded by the body-follow target
  // armBrace(<=1) * intensity(<=1) * popUpS * (1 + 0.6 * kickOut(<=1)).
  for (const popUp of [0.25, 0.45, 0.65, 0.85]) {
    const popUpS = THREE.MathUtils.smoothstep(popUp, SCENE.popUpLo, SCENE.popUpHi);
    const braceMax = Math.min(1, 1.6 * popUpS);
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
              },
              stats,
            );
          }
        }
      }
    }
  }

  // 5. Pop-up from seated (sit = 1, popUp 0 -> 1).
  for (const popUp of [0.2, 0.35, 0.5, 0.65, 0.8]) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of [0, 0.5]) {
        runPose({ label: "popup-seated", sit: 1, popUp, blend, u }, stats);
      }
    }
  }
  for (const popUp of [0.95, 1.0]) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of [0, 0.5]) {
        runPose({ label: "popup-seated-stand", sit: 1, popUp, blend, u }, stats);
      }
    }
  }

  // 6. Standing / riding with brace extremes.
  const standingFollows = [{ paddleAsym: 0, brace: 0, turnNorm: 0 }, ...braceFollows];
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
          },
          stats,
        );
      }
    }
  }

  const elapsedMs = Date.now() - t0;

  const summary = [];
  summary.push(`sweep time ${elapsedMs} ms`);
  summary.push(
    `worst arm/hand vertex distance: ${stats.arm.d.toFixed(4)} m ${JSON.stringify({ ...stats.arm.at, cam: stats.arm.at.cam })}`,
  );
  summary.push(
    `worst visible body vertex distance: ${stats.body.d.toFixed(4)} m ${JSON.stringify({ ...stats.body.at, cam: stats.body.at.cam })}`,
  );
  summary.push(
    `worst deck clearance (eye - deckSurfaceY): ${stats.deck.d.toFixed(4)} m ${JSON.stringify({ label: stats.deck.at.label, sit: stats.deck.at.sit, popUp: stats.deck.at.popUp, pivot: stats.deck.at.pivot, boardPitch: stats.deck.at.boardPitch, cam: stats.deck.at.cam })}`,
  );
  summary.push(
    `closest body geometry overall (near sphere check, limit ${NEAR_PLANE}): ${stats.near.d.toFixed(4)} m (${stats.near.at.kind}) at ${stats.near.at.label} sit=${stats.near.at.sit} popUp=${stats.near.at.popUp}`,
  );
  for (const [phase, e] of stats.perPhase) {
    summary.push(
      `phase ${phase}: arm>=${e.arm.toFixed(4)} body>=${e.body.toFixed(4)} deck>=${e.deck.toFixed(4)}`,
    );
  }
  console.log(`[camera-body-clearance]\n${summary.join("\n")}`);

  assert.equal(
    stats.violations.length,
    0,
    `camera/body clearance violations (${stats.violations.length} shown):\n${JSON.stringify(stats.violations, null, 2)}\nworst arm ${stats.arm.d.toFixed(4)} body ${stats.body.d.toFixed(4)} deck ${stats.deck.d.toFixed(4)}`,
  );
  assert.ok(
    stats.arm.d >= MIN_BODY,
    `arm/hand closer than ${MIN_BODY} m to camera: ${stats.arm.d.toFixed(4)} at ${JSON.stringify(stats.arm.at)}`,
  );
  assert.ok(
    stats.body.d >= MIN_BODY,
    `visible body closer than ${MIN_BODY} m to camera: ${stats.body.d.toFixed(4)} at ${JSON.stringify(stats.body.at)}`,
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

test("riding look movement: camera position is fixed while gaze pitch/yaw sweep; down-look sees the board/feet without body clipping", () => {
  const braceFollows = [
    { paddleAsym: 0, brace: 0, turnNorm: 0 },
    { paddleAsym: 0, brace: 1, turnNorm: 1.5 },
    { paddleAsym: 0, brace: 1, turnNorm: -1.5 },
  ];
  // Standing pose (popUp 1, sit 0): camera = skeleton eye anchor.
  const cam = sceneCameraLocal({ sit: 0, popUp: 1 });
  const standingState = scenePose({ sit: 0, popUp: 1 });
  const popUpS = standingState.popUpS;
  poseBody({ sit: 0, popUp: 1 });
  const bodyVerts = [];
  {
    const buf = new THREE.Vector3();
    for (const mesh of bodyMeshes()) {
      const pos = mesh.geometry.getAttribute("position");
      for (let i = 0; i < pos.count; i++) {
        buf.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
        bodyVerts.push(buf.x, buf.y, buf.z);
      }
    }
  }
  const lookYaws = [-Math.PI, (-3 * Math.PI) / 4, -Math.PI / 2, -Math.PI / 4, 0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4, Math.PI];

  // Shallow down-looks (board must stay in frame, feet readable) ...
  const shallowLookPitches = [0.65, 0.75, 0.85, 0.95, 1.0];
  // ... and the deepest reachable look-down (full downward swipe): the centre
  // ray must land on the board deck, not sea beyond the nose. The standing
  // eye is the real 1.42 m skeleton eye, so the deck-entry pitch is derived
  // from the shipped geometry (bisection on the deck-landing predicate).
  const maxCamPitch = lookPitchEff(MAX_STAND_GAZE_PITCH, 1, popUpS, 0);
  const landsOnDeck = (camPitch) => {
    const d = boardFrameLook(0, 0, camPitch, 0);
    const hit = rayDeckT(cam.x, cam.y, cam.z, d.x, d.y, d.z);
    return (
      hit !== null &&
      Math.abs(hit.x) <= boardHullHalfWidth(hit.z) &&
      hit.z >= -1.2 &&
      hit.z <= 1.2
    );
  };
  assert.ok(
    landsOnDeck(maxCamPitch),
    `the deepest reachable riding look-down (gazePitch ${MAX_STAND_GAZE_PITCH.toFixed(3)} -> camPitch ${maxCamPitch.toFixed(3)}) ` +
      `must land on the board deck; the 1.42 m standing eye cannot see its board/feet any more`,
  );
  let deckEntryCamPitch = maxCamPitch;
  {
    let lo = 0.3;
    let hi = maxCamPitch;
    for (let i = 0; i < 40; i++) {
      const m = 0.5 * (lo + hi);
      if (landsOnDeck(m)) hi = m;
      else lo = m;
    }
    deckEntryCamPitch = hi;
  }
  assert.ok(
    maxCamPitch - deckEntryCamPitch >= 0.05,
    `down-look deck range too thin: deck entry camPitch ${deckEntryCamPitch.toFixed(3)} vs deepest ${maxCamPitch.toFixed(3)}`,
  );
  // Seek the gaze pitches of the deck-landing sweep (inverse of lookPitchEff).
  const gazeForCamPitch = (camPitch) => camPitch + RIDE_CAMERA.gazePitchLift - RIDE_CAMERA.rideLookDown;
  const deepLookPitches = [];
  for (let i = 0; i <= 4; i++) {
    const camPitch = deckEntryCamPitch + 0.01 + ((maxCamPitch - deckEntryCamPitch - 0.01) * i) / 4;
    deepLookPitches.push({ gazePitch: gazeForCamPitch(camPitch), camPitch, mustLandOnDeck: true });
  }
  const downLookList = [
    ...shallowLookPitches.map((gazePitch) => ({
      gazePitch,
      camPitch: lookPitchEff(gazePitch, 1, popUpS, 0),
      mustLandOnDeck: false,
    })),
    ...deepLookPitches,
  ];

  let worstRayT = Infinity;
  let worstRayAt = null;
  let worstArmClear = { d: Infinity, at: null };
  let worstBodyClear = { d: Infinity, at: null };
  let downLookCases = 0;
  let worstDeckT = 0;
  let shallowestFeetNdcY = -Infinity;
  let feetMinNdcSample = null;
  let rayCount = 0;

  // Fixed camera position: rotating the look never changes it; the eye anchor
  // is identical for both orientations.
  assert.ok(
    Math.abs(sceneCameraLocal({ sit: 0, popUp: 1 }).y - cam.y) < 1e-12 &&
      Math.abs(sceneCameraLocal({ sit: 0, popUp: 1 }).z - cam.z) < 1e-12,
  );

  // Body clearance at the fixed eye across all brace variants.
  for (const follow of braceFollows) {
    const skins = poseArms({
      sit: 0,
      popUp: 1,
      blend: 0,
      u: 0,
      follow,
      turnRate: follow.turnNorm,
    });
    for (const skin of skins) {
      const f = skin.flat;
      for (let i = 0; i < f.length; i += 3) {
        const dx = f[i] - cam.x, dy = f[i + 1] - cam.y, dz = f[i + 2] - cam.z;
        const d = Math.hypot(dx, dy, dz);
        if (d < worstArmClear.d) {
          worstArmClear = {
            d,
            at: `brace=${follow.brace}/${follow.turnNorm} skin=${skin.side > 0 ? "R" : "L"}/${skin.which}`,
          };
        }
      }
    }
  }
  for (let i = 0; i < bodyVerts.length; i += 3) {
    const d = Math.hypot(bodyVerts[i] - cam.x, bodyVerts[i + 1] - cam.y, bodyVerts[i + 2] - cam.z);
    if (d < worstBodyClear.d) {
      worstBodyClear = { d, at: `body vertex ${i / 3}` };
    }
  }
  const deckClear = cam.y - deckSurfaceY(cam.z);

  // Ray sweeps: arms (mesh + outline) and the real rendered human body.
  const bodyTriData = [];
  for (const mesh of bodyMeshes()) {
    const geo = mesh.geometry;
    const pos = geo.getAttribute("position");
    const index = geo.getIndex();
    const flat = new Float64Array(pos.count * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      flat[i * 3] = v.x;
      flat[i * 3 + 1] = v.y;
      flat[i * 3 + 2] = v.z;
    }
    const tris = index ? index.array : Uint32Array.from({ length: pos.count }, (_, i) => i);
    bodyTriData.push({ flat, tris });
  }

  for (const follow of braceFollows) {
    const skins = poseArms({
      sit: 0,
      popUp: 1,
      blend: 0,
      u: 0,
      follow,
      turnRate: follow.turnNorm,
    });
    for (const portrait of [false, true]) {
      const aspect = portrait ? 390 / 844 : 844 / 390;

      // --- Down-look onto deck/feet (forward yaw): shallow board-in-frame
      //     looks + the derived deck-landing sweep up to the deepest
      //     reachable down-look. ---
      for (const lookCase of downLookList) {
        const { gazePitch, camPitch } = lookCase;
        downLookCases++;
        const dir = boardFrameLook(0, 0, camPitch, 0);
        if (lookCase.mustLandOnDeck) {
          const deckHit = rayDeckT(cam.x, cam.y, cam.z, dir.x, dir.y, dir.z);
          const onBoard =
            deckHit !== null &&
            Math.abs(deckHit.x) <= boardHullHalfWidth(deckHit.z) &&
            deckHit.z >= -1.2 &&
            deckHit.z <= 1.2;
          assert.ok(
            onBoard,
            `down-look at camPitch ${camPitch.toFixed(3)} (gazePitch ${gazePitch.toFixed(3)}) did not land on the deck: hit=${JSON.stringify(deckHit)}`,
          );
          if (deckHit.t > worstDeckT) worstDeckT = deckHit.t;
        }
        // A concrete foot mesh vertex must be inside the frustum: looking
        // down shows the deck and feet, and the camera is not buried in the
        // body.
        const fov = fovFor({ portrait, sit: 0, popUp: 1, rideBlend: 1, riding: true });
        const camera = new THREE.PerspectiveCamera(fov, aspect, NEAR_PLANE, 1100);
        camera.position.set(cam.x, cam.y, cam.z);
        camera.up.set(0, 1, 0);
        camera.lookAt(cam.x + dir.x, cam.y + dir.y, cam.z + dir.z);
        camera.updateMatrixWorld(true);
        camera.updateProjectionMatrix();
        // A down-look always keeps the board in frame: the deck at the nose
        // (z = -1.15) must project inside the frustum at every reachable
        // down-look, shallow ones included.
        const noseDeck = new THREE.Vector3(0, deckSurfaceY(-1.15), -1.15);
        const noseCs = noseDeck.clone().applyMatrix4(camera.matrixWorldInverse);
        assert.ok(noseCs.z < -NEAR_PLANE, `down-look at camPitch ${camPitch.toFixed(3)}: nose is behind the eye`);
        const noseNdc = noseDeck.clone().project(camera);
        assert.ok(
          Math.abs(noseNdc.x) <= 1 && Math.abs(noseNdc.y) <= 1,
          `down-look at camPitch ${camPitch.toFixed(3)} portrait=${portrait}: board nose out of frame (ndc ${noseNdc.x.toFixed(3)}, ${noseNdc.y.toFixed(3)})`,
        );
        let visibleFootPoint = null;
        let anyFootVertex = false;
        for (const side of ["left", "right"]) {
          const legGroup = side === "left" ? humanBody.legs.left : humanBody.legs.right;
          const foot = legGroup.getObjectByName("foot");
          const pos = foot.geometry.getAttribute("position");
          for (let i = 0; i < pos.count; i++) {
            anyFootVertex = true;
            const p = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(foot.matrixWorld);
            const cs = p.clone().applyMatrix4(camera.matrixWorldInverse);
            if (cs.z >= -NEAR_PLANE) continue;
            const ndc = p.clone().project(camera);
            if (Math.abs(ndc.x) <= 1 && Math.abs(ndc.y) <= 1) {
              if (ndc.y > shallowestFeetNdcY) {
                shallowestFeetNdcY = ndc.y;
                feetMinNdcSample = {
                  gazePitch,
                  camPitch: Number(camPitch.toFixed(3)),
                  portrait,
                  side,
                  ndc: [Number(ndc.x.toFixed(3)), Number(ndc.y.toFixed(3))],
                };
              }
              if (!visibleFootPoint) {
                visibleFootPoint = { side, ndc: [Number(ndc.x.toFixed(3)), Number(ndc.y.toFixed(3))] };
              }
            }
          }
        }
        assert.ok(anyFootVertex);
        assert.ok(
          visibleFootPoint !== null,
          `down-look at gazePitch=${gazePitch} (camPitch ${camPitch.toFixed(3)}) portrait=${portrait} sees no foot mesh vertex inside the frustum`,
        );
      }

      // --- Full horizontal gaze/glance sweep + down/level/up pitch ---
      const pitchCases = [
        { tag: "look-down-0.65", camPitch: 0.65 },
        { tag: "look-down-0.85", camPitch: 0.85 },
        { tag: "look-down-1.0", camPitch: 1.0 },
        { tag: "look-down-derived", camPitch: lookPitchEff(0.65, 1, popUpS, 0) },
        { tag: "look-down-deepest", camPitch: maxCamPitch },
        { tag: "level", camPitch: 0.135 },
        { tag: "look-up", camPitch: lookPitchEff(-0.12, 1, popUpS, 0) },
      ];
      for (const pitchCase of pitchCases) {
        for (const yaw of lookYaws) {
          const dir = boardFrameLook(yaw, 0, pitchCase.camPitch, 0);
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
          for (let bi = 0; bi < bodyTriData.length; bi++) {
            const t = rayTriangle(
              cam.x,
              cam.y,
              cam.z,
              dir.x,
              dir.y,
              dir.z,
              bodyTriData[bi].flat,
              bodyTriData[bi].tris,
            );
            if (t < nearest) {
              nearest = t;
              nearestKind = `body#${bi}`;
            }
          }
          if (nearest < worstRayT) {
            worstRayT = nearest;
            worstRayAt = {
              brace: `${follow.brace}/${follow.turnNorm}`,
              portrait,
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

  // Camera fixed-eye body clearance in riding.
  assert.ok(
    worstArmClear.d >= MIN_BODY,
    `riding eye arm clearance ${worstArmClear.d.toFixed(4)} at ${JSON.stringify(worstArmClear.at)}`,
  );
  assert.ok(
    worstBodyClear.d >= MIN_BODY,
    `riding eye body clearance ${worstBodyClear.d.toFixed(4)} at ${JSON.stringify(worstBodyClear.at)}`,
  );
  assert.ok(deckClear >= MIN_DECK_CLEAR, `riding eye deck clearance ${deckClear.toFixed(4)}`);

  console.log(
    `[camera-body-clearance look]\n` +
      `riding fixed-eye arm min ${worstArmClear.d.toFixed(4)} m (${JSON.stringify(worstArmClear.at)})\n` +
      `riding fixed-eye body min ${worstBodyClear.d.toFixed(4)} m; deck min ${deckClear.toFixed(4)} m\n` +
      `look rays tested: ${rayCount}; nearest body hit along any ray: ${worstRayT === Infinity ? "none" : `${worstRayT.toFixed(3)} m (${worstRayAt.kind}) at ${JSON.stringify(worstRayAt)}`}\n` +
      `down-look cases: ${downLookCases}; shallow looks keep the board nose in frame and a foot mesh vertex in frustum; ` +
        `deck-landing sweep camPitch ${deckEntryCamPitch.toFixed(3)}..${maxCamPitch.toFixed(3)} all hit the deck on-board (worst deck hit t=${worstDeckT.toFixed(3)} m); ` +
        `highest visible foot NDC y=${shallowestFeetNdcY.toFixed(3)} ${JSON.stringify(feetMinNdcSample)}`,
  );
});
