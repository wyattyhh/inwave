// Seated / standing / prone complete-human body regression suite.
//
// Complete-human architecture (decisions/2027-01-02-complete-human-model-eye-camera,
// owner 2027-01-02) enforced here:
//   1. ONE complete flat-cartoon human model (src/human-body.ts) is the
//      first-person body: torso, shorts/hips, shoulder caps, neck, head,
//      legs (thigh/knee/shin/foot) — mounted on boardGroup and driven by the
//      single blended skeleton pose; own head hidden from inside (GoPro); the
//      camera reads the SAME pose's eye anchor (no independent eye literals).
//   2. Seated skeleton: hips centred low on the deck, near-upright torso, real
//      limb lengths, knees relaxed either side outboard of the rails with
//      calves/feet hanging underwater, clear of the solid hull.
//   3. Seated first-person view: camera at seated skeleton eye in the board
//      pitch frame; the body (legs/feet + hands) must read inside the portrait
//      and landscape frusta with the horizon visible.
//   4. Seated hands rest on the rail edges (on/above rail, above deck, clear
//      of hull, own side of centreline) and keep readable non-foreshortened
//      fingers in both viewports.
//   5. Seated/standing shoulder anchors are skeleton joints (spineTop +-
//      HUMAN.shoulderJointWidth/2) and match the arm roots.
//   6. Prone -> seated and seated -> standing leg blends are smooth, keep
//      exact limb lengths and clear the hull (rendered human-body meshes).
//   7. Standing rig is complete (shared limbs, deck soles, skeleton shoulders,
//      attached arms) and matches the standard surf stance acceptance:
//      feet ~0.6 m apart, front foot ~45 deg, back foot across the tail
//      (perpendicular), torso upright and side-on.
//   8. Prone portrait arms enter from the bottom with the hand/fingers inside
//      the frame and no portrait width shrink (skeleton eye camera).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import {
  BOARD_OUTLINE,
  BODY_LIMBS,
  CALM_WATERLINE_Y,
  DECK_TOP_Y,
  HUMAN,
  blendedLegAnchors,
  boardHullHalfWidth,
  boardFrameLook,
  boardFramePoint,
  deckSurfaceY,
  footOriginForAnkle,
  proneBodyPose,
  proneLegAnchors,
  seatCameraPitch,
  seatedBodyPose,
  seatedLegAnchors,
  standingBodyPose,
  torsoShoulder,
} from "../src/body-pose.ts";
import { createHumanBody } from "../src/human-body.ts";
import { solveBodyPose } from "../src/scene.ts";
import { createArm, bindArm, poseArmAndHand, sampleArmCycle, OUTLINE_WIDTH } from "../src/arms.ts";
import { ARM_HAND_Z, ARM_HEADS, ARM_TAILS } from "../src/arm-mesh-data.ts";
import { BASE_GAZE_PITCH } from "../src/pose.ts";

// SIT_GAZE_PITCH from the gameplay pose layer (untouched by this slice).
const SIT_GAZE_PITCH = 0.36;
const BASE_LANDSCAPE_FOV = 68;
const BASE_PORTRAIT_FOV = 84;
const VIEWPORTS = [
  { name: "landscape", aspect: 844 / 390, baseFov: BASE_LANDSCAPE_FOV },
  { name: "portrait", aspect: 390 / 844, baseFov: BASE_PORTRAIT_FOV },
];
// Calm lineup through a steep breaking face under the board (measured peak).
const BOARD_PITCHES = [-0.25, 0, 0.058, 0.25, 0.518];
// Calm equilibrium pitch band (stepBoard: heave 0.055, pitch +-0.035).
const HORIZON_CALM_PITCHES = [-0.058, 0, 0.058];
const CLEAR_MIN = 0.002;

const REST_HEAD = (i) =>
  new THREE.Vector3(ARM_HEADS[i * 3], ARM_HEADS[i * 3 + 1], ARM_HEADS[i * 3 + 2]);
const REST_TAIL = (i) =>
  new THREE.Vector3(ARM_TAILS[i * 3], ARM_TAILS[i * 3 + 1], ARM_TAILS[i * 3 + 2]);

function pitchApply(p, boardPitch) {
  const c = Math.cos(boardPitch);
  const s = Math.sin(boardPitch);
  return new THREE.Vector3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
}

function project(camera, world) {
  return world.clone().project(camera);
}

function boardHullBottomAt(z) {
  return BOARD_OUTLINE.hullBottomY + (deckSurfaceY(z) - DECK_TOP_Y);
}

/** True when a board-local point lies inside the solid hull. */
function insideHull(p) {
  const hw = boardHullHalfWidth(p.z);
  if (hw <= 0) return false;
  const top = deckSurfaceY(p.z);
  const bot = boardHullBottomAt(p.z);
  return Math.abs(p.x) < hw && p.y < top && p.y > bot;
}

/** Signed clearance from the solid hull (positive = outside). */
function hullClearance(p) {
  const hw = boardHullHalfWidth(p.z);
  if (hw <= 0) return Infinity;
  const top = deckSurfaceY(p.z);
  const bot = boardHullBottomAt(p.z);
  if (insideHull(p)) {
    return -Math.min(hw - Math.abs(p.x), top - p.y, p.y - bot);
  }
  return Math.max(Math.abs(p.x) - hw, p.y - top, bot - p.y);
}

// ---- Real rendered human body (src/human-body.ts) -------------------------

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

const humanMat = new THREE.MeshBasicMaterial();
const humanBody = createHumanBody({
  materials: { rash: humanMat, shorts: humanMat, skin: humanMat, hair: humanMat },
});
humanBody.setShowHead(false);
const humanGroup = new THREE.Group();
humanGroup.add(humanBody.group);
const bodyPose = createBodyPoseScratch();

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

/** Pose the real human body at (sitS, popUpS) and return board-local vertices. */
function poseBodyAt(sitS, popUpS) {
  solveBodyPose(bodyPose, sitS, popUpS, null);
  humanBody.setPose(bodyPose);
  humanGroup.updateMatrixWorld(true);
  const out = { all: [], byPart: new Map(), tmp: new THREE.Vector3() };
  for (const mesh of bodyMeshes()) {
    const label = mesh.name;
    const pos = mesh.geometry.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      out.tmp.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      const p = { x: out.tmp.x, y: out.tmp.y, z: out.tmp.z };
      out.all.push(p);
      if (!out.byPart.has(label)) out.byPart.set(label, []);
      out.byPart.get(label).push(p);
    }
  }
  return out;
}

function makeRigPair() {
  const boardGroup = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial();
  const left = createArm(-1, mat);
  const right = createArm(1, mat);
  boardGroup.add(left.group, right.group);
  boardGroup.updateMatrixWorld(true);
  bindArm(left, boardGroup);
  bindArm(right, boardGroup);
  return { boardGroup, left, right };
}

/** Camera + body share the board pitch frame (scene.ts seatCameraPitch). */
function seatedCamera(viewport, pose, boardPitch = 0) {
  const camera = new THREE.PerspectiveCamera(
    viewport.baseFov + pose.fovWiden,
    viewport.aspect,
    0.05,
    1100,
  );
  const seatPitch = seatCameraPitch(boardPitch, 0, 0, 1);
  const eye = boardFramePoint(pose.eye, 0, seatPitch);
  const look = boardFrameLook(0, 0, SIT_GAZE_PITCH + pose.framingPitch, seatPitch);
  camera.position.set(eye.x, eye.y, eye.z);
  camera.up.set(0, 1, 0);
  camera.lookAt(eye.x + look.x, eye.y + look.y, eye.z + look.z);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return camera;
}

/** Camera at the prone skeleton eye anchor with the scene framing lift. */
function proneCamera(fov, aspect) {
  const eye = proneBodyPose(false, 0).eye;
  const pitch = BASE_GAZE_PITCH - 0.085;
  const camera = new THREE.PerspectiveCamera(fov, aspect, 0.05, 1100);
  camera.position.set(eye.x, eye.y, eye.z);
  camera.up.set(0, 1, 0);
  camera.lookAt(eye.x, eye.y - Math.sin(pitch), eye.z - Math.cos(pitch));
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return camera;
}

/** Skinned arm vertices in board-local space (dominant bone id kept). */
function skinnedArmPoints(rig) {
  const pos = rig.mesh.geometry.getAttribute("position");
  const si = rig.mesh.geometry.getAttribute("skinIndex");
  const sw = rig.mesh.geometry.getAttribute("skinWeight");
  const v = new THREE.Vector3();
  const acc = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const out = [];
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    acc.set(0, 0, 0);
    let dom = 0;
    let bw = -1;
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k);
      if (w === 0) continue;
      const bi = si.getComponent(i, k);
      if (w > bw) {
        bw = w;
        dom = bi;
      }
      tmp.copy(v).applyMatrix4(rig.bones[bi].matrix).multiplyScalar(w);
      acc.add(tmp);
    }
    out.push({ p: acc.clone(), dom });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Complete human body wired into the scene; skeleton eye camera
// ---------------------------------------------------------------------------

test("one complete human body is mounted and hides the own head; camera reads the skeleton eye", async () => {
  const sceneSrc = await readFile("src/scene.ts", "utf8");
  const poseSrc = await readFile("src/body-pose.ts", "utf8");
  // ONE complete first-person body, no piecemeal torso/leg hacks.
  assert.match(sceneSrc, /createHumanBody\(/);
  assert.match(sceneSrc, /humanBody\.setShowHead\(false\);/);
  assert.match(sceneSrc, /boardGroup\.add\(humanBody\.group\);/);
  assert.match(sceneSrc, /humanBody\.setPose\(bodyPose\);/);
  assert.match(sceneSrc, /solveBodyPose\(bodyPose, legSitS, popUpS,/);
  // Camera = posed skeleton eye anchor (no independent eye-height literals).
  assert.match(sceneSrc, /const camWorld = boardFramePointFull\(bodyPose\.eye, yaw, boardPitchTotal, boardRollTotal\);/);
  for (const legacy of [
    /const proneY\b/,
    /const proneZ\b/,
    /const sitY\b/,
    /const standY\b/,
    /RIDE_CAMERA\.standEyeY/,
    /RIDE_CAMERA\.standEyeZ/,
    /function ridingEye/,
  ]) {
    assert.ok(!legacy.test(sceneSrc), `scene.ts must not reference legacy body/camera state ${legacy}`);
  }
  assert.match(sceneSrc, /localClippingEnabled = true/);
  assert.match(sceneSrc, /traceBoardOutline\(shape\)/);
  // The skeleton owns shoulders/eyes; the old invisible torso capsule is not
  // the source of pose anchors any more.
  assert.match(poseSrc, /shoulders come from the authoritative skeleton/);
  for (const side of ["left", "right"]) {
    // In the side-on standing stance the shoulder line is rotated across the
    // board, so shoulders are the skeleton joints spineTop +- torsoRight *
    // shoulderJointWidth/2 (NOT x = +-width/2).
    const p = standingBodyPose(false, 0);
    const sh = p.shoulders[side];
    const sign = side === "left" ? -1 : 1;
    const half = HUMAN.shoulderJointWidth / 2;
    assert.ok(Math.abs(sh.x - (p.spineTop.x + sign * p.torsoRight.x * half)) < 1e-9);
    assert.ok(Math.abs(sh.y - (p.spineTop.y + sign * p.torsoRight.y * half)) < 1e-9);
    assert.ok(Math.abs(sh.z - (p.spineTop.z + sign * p.torsoRight.z * half)) < 1e-9);
  }
  // The created body contains the full flat-cartoon human: torso, shorts,
  // shoulder caps, neck, head, hair and both legs (thigh, knee, shin, foot).
  const names = new Set();
  humanBody.group.traverse((o) => {
    if (o.isMesh) names.add(o.name);
  });
  for (const expected of [
    "torso",
    "shorts-hips",
    "shoulder-cap-left",
    "shoulder-cap-right",
    "neck",
    "head",
    "hair",
    "thigh",
    "knee",
    "shin",
    "foot",
  ]) {
    assert.ok(names.has(expected), `human body is missing the ${expected} mesh`);
  }
  assert.equal(humanBody.head.visible, false, "own head hidden inside in first person");
});

// ---------------------------------------------------------------------------
// 2. Seated skeleton pose numbers (real human proportions)
// ---------------------------------------------------------------------------

test("seated skeleton sits low on the deck, legs relaxed either side underwater and clear of the hull", () => {
  const seated = seatedBodyPose(false, 0);
  const seatedPortrait = seatedBodyPose(true, 0);
  // Single skeleton: orientation does not change the pose numbers.
  assert.ok(
    Math.abs(seated.eye.y - seatedPortrait.eye.y) < 1e-9 &&
      Math.abs(seated.eye.z - seatedPortrait.eye.z) < 1e-9,
    "seated anchors are one skeleton for both orientations",
  );

  // Hips centred and low on the deck (hips joint line 0.13 m above deck).
  for (const side of [-1, 1]) {
    const leg = seatedLegAnchors(seated, side);
    assert.ok(Math.abs(leg.hip.x) - HUMAN.hipJointWidth / 2 < 1e-9);
    assert.ok(Math.sign(leg.hip.x) === side, "hips hop on the centreline");
  }
  const hipDeck = seated.legs.right.hip.y - deckSurfaceY(seated.legs.right.hip.z);
  assert.ok(hipDeck >= 0.10 && hipDeck <= 0.16, `seated hips low on the deck (got ${hipDeck.toFixed(4)} m)`);

  // Near-upright relaxed torso.
  assert.ok(seated.spineUp.y >= 0.95, `seated torso must stay near upright (spineUp.y ${seated.spineUp.y.toFixed(3)})`);
  assert.ok(seated.eye.y > seated.spineTop.y, "seated head above shoulders");

  // Exact shared thigh/shin lengths via solveKnee, knees relaxed either side
  // outboard of the rails with clear deck height.
  for (const side of [-1, 1]) {
    const leg = seatedLegAnchors(seated, side);
    const thigh = Math.hypot(leg.knee.x - leg.hip.x, leg.knee.y - leg.hip.y, leg.knee.z - leg.hip.z);
    const shin = Math.hypot(leg.ankle.x - leg.knee.x, leg.ankle.y - leg.knee.y, leg.ankle.z - leg.knee.z);
    assert.ok(Math.abs(thigh - HUMAN.thigh) < 1e-6, `thigh length ${thigh}`);
    assert.ok(Math.abs(shin - HUMAN.shin) < 1e-6, `shin length ${shin}`);
    const kneeDeck = leg.knee.y - deckSurfaceY(leg.knee.z);
    assert.ok(kneeDeck >= 0.10, `knee must clear the deck (got ${kneeDeck.toFixed(4)} m)`);
    // Knees are drawn up on the deck inboard of the rails (owner requirement:
    // knees must read in the first-person portrait + landscape frames); the
    // shins cross the rails down to the outboard submerged ankles/feet.
    assert.ok(
      side * leg.knee.x > 0.10 && side * leg.knee.x < boardHullHalfWidth(leg.knee.z),
      `knees drawn up on the deck inside the rails (knee x ${leg.knee.x.toFixed(3)}, hull ${boardHullHalfWidth(leg.knee.z).toFixed(3)})`,
    );
    assert.ok(
      Math.abs(leg.ankle.x) - boardHullHalfWidth(leg.ankle.z) > 0.1,
      `shins cross the rail to outboard ankles (ankle x ${leg.ankle.x.toFixed(3)})`,
    );
    // Ankles clearly underwater at the calm waterline (calm pitch band).
    for (const pitch of [-0.035, 0, 0.035]) {
      const wlAnkle = (CALM_WATERLINE_Y + leg.ankle.z * Math.sin(pitch)) / Math.cos(pitch);
      assert.ok(
        leg.ankle.y <= wlAnkle - 0.05,
        `pitch=${pitch}: ankle must hang underwater (ankle ${leg.ankle.y.toFixed(3)} vs waterline ${wlAnkle.toFixed(3)})`,
      );
    }
    assert.ok(
      leg.footPitch < -0.4 && leg.footPitch > -0.95,
      `relaxed toes-down underwater footPitch ${leg.footPitch}`,
    );
    // Canonical foot contract: foot origin = ankle.
    assert.ok(Math.abs(leg.foot.x - leg.ankle.x) < 1e-9 && Math.abs(leg.foot.z - leg.ankle.z) < 1e-9);
  }

  // Rendered human-body meshes at the seated pose: everything clear of the
  // solid hull; submerged shins/feet stay outboard of the rails, fully below
  // the calm waterline.
  const body = poseBodyAt(1, 0);
  let worst = { c: Infinity };
  for (const p of body.all) {
    const c = hullClearance(p);
    if (c < worst.c) worst = { c, p };
    assert.ok(c >= CLEAR_MIN, `seated body vertex [${p.x.toFixed(3)}, ${p.y.toFixed(3)}, ${p.z.toFixed(3)}] clearance ${c.toFixed(4)} < ${CLEAR_MIN}`);
  }
  for (const part of ["shin", "foot"]) {
    const pts = body.byPart.get(part);
    assert.ok(pts && pts.length > 0, `seated ${part} mesh present`);
    let belowDeck = 0;
    for (const p of pts) {
      if (p.y < deckSurfaceY(p.z)) {
        belowDeck++;
        assert.ok(
          Math.abs(p.x) - boardHullHalfWidth(p.z) >= CLEAR_MIN,
          `seated submerged ${part} not outboard of the hull (x ${p.x.toFixed(3)}, z ${p.z.toFixed(3)})`,
        );
      }
    }
    assert.ok(belowDeck > 0, `seated ${part} hangs below the deck`);
    if (part === "foot") {
      // The canonical foot mesh hangs fully submerged in the seated pose.
      const maxY = Math.max(...pts.map((p) => p.y));
      assert.ok(
        maxY <= CALM_WATERLINE_Y - 0.05,
        `seated feet must hang fully below the calm waterline (top ${maxY.toFixed(3)} vs ${CALM_WATERLINE_Y})`,
      );
    } else {
      // The shin crosses the waterline: its ankles end underwater while the
      // knee stays above the deck.
      const minY = Math.min(...pts.map((p) => p.y));
      assert.ok(minY < CALM_WATERLINE_Y - 0.05, `seated shin must dip underwater (min y ${minY.toFixed(3)})`);
    }
  }
});

// ---------------------------------------------------------------------------
// 3. Seated first-person view: body reads in frame, horizon visible
// ---------------------------------------------------------------------------

test("seated body reads inside portrait and landscape frusta with horizon visible", () => {
  for (const viewport of VIEWPORTS) {
    const portrait = viewport.name === "portrait";
    const pose = seatedBodyPose(portrait, 0);

    // Horizon stays in the framed seated view across calm board pitches.
    for (const boardPitch of HORIZON_CALM_PITCHES) {
      const camera = seatedCamera(viewport, pose, boardPitch);
      const fovRad = ((viewport.baseFov + pose.fovWiden) * Math.PI) / 360;
      const downPitch = SIT_GAZE_PITCH + pose.framingPitch - seatCameraPitch(boardPitch, 0, 0, 1);
      const horizonNdcY = Math.tan(downPitch) / Math.tan(fovRad);
      assert.ok(
        horizonNdcY > 0.15 && horizonNdcY <= 0.95,
        `${viewport.name} pitch=${boardPitch}: seated horizon must stay visible (ndc y ${horizonNdcY.toFixed(3)})`,
      );
      assert.ok(Number.isFinite(camera.position.y));
    }

    // Seated legs/knees/feet read inside the frame across steep board pitches.
    // The visible leg anatomy is the knee cap, the shin/ankle and the foot:
    // with the real 1.78 m skeleton the rider sits upright and the hip joint
    // / thigh root are interior joints under the seated torso, behind and far
    // below the eye (the old 0.34 m-thigh rig put them inside the frame).
    for (const boardPitch of BOARD_PITCHES) {
      const camera = seatedCamera(viewport, pose, boardPitch);
      const tag = `${viewport.name} pitch=${boardPitch}`;
      const anchor = (v) => pitchApply(v, boardPitch);
      const points = [];
      for (const side of [-1, 1]) {
        const leg = seatedLegAnchors(pose, side);
        points.push(["knee", leg.knee], ["ankle", leg.ankle], ["foot", leg.foot]);
      }
      for (const [part, local] of points) {
        const ndc = project(camera, anchor(local));
        assert.ok(
          Math.abs(ndc.x) <= 0.95 && Math.abs(ndc.y) <= 0.95 && ndc.z > -1 && ndc.z < 1,
          `${tag}: seated ${part} outside frustum (ndc ${ndc.x.toFixed(3)}, ${ndc.y.toFixed(3)}, ${ndc.z.toFixed(3)})`,
        );
      }
      const knee = project(camera, anchor(pose.legs.right.knee));
      const foot = project(camera, anchor(pose.legs.right.foot));
      assert.ok(
        foot.y <= knee.y - 0.1,
        `${tag}: feet must read clearly below the knees (foot ${foot.y.toFixed(3)} vs knee ${knee.y.toFixed(3)})`,
      );
    }
  }
});

// ---------------------------------------------------------------------------
// 4. Seated hands on the rails (skeleton eye, hull clearance, own side)
// ---------------------------------------------------------------------------

test("seated hands rest above the drawn-up knees / upper thighs, clear of the hull and inside both frusta", () => {
  const { boardGroup, left, right } = makeRigPair();
  const params = new Array(10).fill(0);
  sampleArmCycle(0.1, 0.02, params);
  // Hostile steep-wave water surface well below the board: seated hands must
  // ride the deck/rails, not follow the sea like prone paddling hands.
  const lowWaterY = () => -0.6;

  for (const rig of [left, right]) {
    poseArmAndHand(rig, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, boardGroup, 1);
  }
  const w = right.wristWorld;
  const palm = right.palmCenterWorld;
  assert.ok(
    w.y - deckSurfaceY(w.z) >= 0.03,
    `seated wrist must sit >0.03 m above the deck (got ${(w.y - deckSurfaceY(w.z)).toFixed(4)} m)`,
  );
  assert.ok(
    palm.y >= deckSurfaceY(palm.z) - 0.01,
    `seated palm must rest on/above the rail, not through the deck (got ${(palm.y - deckSurfaceY(palm.z)).toFixed(4)} m)`,
  );
  // Knees are drawn up on the deck now, so the relaxed hands rest on/above
  // the knees (own side, inboard of the rails) instead of rail level where
  // they touched the shins crossing to the water.
  const seatedPose = seatedBodyPose(false, 0);
  const kneeR = seatedPose.legs.right.knee;
  assert.ok(
    Math.abs(w.x - kneeR.x) < 0.16 && Math.abs(w.z - kneeR.z) < 0.15,
    `seated wrist must rest over the drawn-up knee/upper thigh (wrist x ${w.x.toFixed(3)} z ${w.z.toFixed(3)} vs knee ${kneeR.x.toFixed(3)} ${kneeR.z.toFixed(3)})`,
  );
  assert.ok(
    palm.y >= kneeR.y + 0.02,
    `seated palm must rest above the knee (palm y ${palm.y.toFixed(3)} vs knee ${kneeR.y.toFixed(3)})`,
  );
  for (const rig of [left, right]) {
    for (const { p } of skinnedArmPoints(rig)) {
      assert.equal(insideHull(p), false, `seated arm vertex inside hull at ${p.toArray().join(",")}`);
      assert.ok(hullClearance(p) > 0, `seated arm vertex not clear of hull (${hullClearance(p).toFixed(4)})`);
      if (rig.side > 0) {
        assert.ok(p.x > 0.02, `right seated arm crossed centreline (x=${p.x.toFixed(3)})`);
      } else {
        assert.ok(p.x < -0.02, `left seated arm crossed centreline (x=${p.x.toFixed(3)})`);
      }
    }
  }

  for (const viewport of VIEWPORTS) {
    const portrait = viewport.name === "portrait";
    const sit = seatedBodyPose(portrait, 0);
    for (const boardPitch of BOARD_PITCHES) {
      const camera = seatedCamera(viewport, sit, boardPitch);
      const tag = `${viewport.name} pitch=${boardPitch}`;
      const { boardGroup: bg, left: l, right: r } = makeRigPair();
      poseArmAndHand(l, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, bg, 1);
      poseArmAndHand(r, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, bg, 1);
      // Hands rest over the knees: the wrist reads near the knee horizontally
      // and above it on screen (same side, never across the centreline).
      const wP = pitchApply(r.wristWorld, boardPitch).project(camera);
      const kneeP = pitchApply(sit.legs.right.knee, boardPitch).project(camera);
      assert.ok(
        Math.abs(wP.x - kneeP.x) <= 0.3,
        `${tag}: hands must read over the knees (wrist x ${wP.x.toFixed(3)} vs knee x ${kneeP.x.toFixed(3)})`,
      );
      assert.ok(
        wP.y >= kneeP.y - 0.05,
        `${tag}: hands sit above the knee line (wrist y ${wP.y.toFixed(3)} vs knee y ${kneeP.y.toFixed(3)})`,
      );
      for (const rig of [l, r]) {
        for (const { p, dom } of skinnedArmPoints(rig)) {
          const world = pitchApply(p, boardPitch);
          const q = project(camera, world);
          const cs = world.clone().applyMatrix4(camera.matrixWorldInverse);
          if (dom >= 2) {
            // The hand + fingers (bones distal to the forearm) are the part the
            // player reads: they must sit fully inside the frame.
            assert.ok(
              Math.abs(q.x) <= 0.95 && Math.abs(q.y) <= 0.95 && cs.z < -0.05,
              `${tag}: seated hand clipped by the frame (ndc ${q.x.toFixed(3)}, ${q.y.toFixed(3)})`,
            );
          }
          // GoPro rule: the forearm/sleeve may leave through the BOTTOM edge
          // (a natural entry from the frame edge), never through the side/top
          // edges and never from behind the near plane. Off-bottom geometry is
          // excluded first so a point far below the frame does not read as a
          // lateral cut.
          if (cs.z < -0.05) {
            const v = cs.y / (-cs.z * Math.tan((camera.fov * Math.PI) / 360));
            const u = cs.x / (-cs.z * Math.tan((camera.fov * Math.PI) / 360) * camera.aspect);
            assert.ok(
              v < -1 || (Math.abs(u) <= 0.99 && v <= 0.99),
              `${tag}: seated arm cut by the side/top frame edge (ndc ${u.toFixed(3)}, ${v.toFixed(3)})`,
            );
          }
          if (rig.side > 0) assert.ok(p.x > 0.02, `${tag}: right seated arm crossed centreline`);
          if (rig.side < 0) assert.ok(p.x < -0.02, `${tag}: left seated arm crossed centreline`);
        }
      }
    }
  }

  // No snap at the prone -> seated hand-reference hand-off.
  poseArmAndHand(right, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, boardGroup, 0);
  let prevY = right.wristWorld.y;
  for (let i = 1; i <= 20; i++) {
    const sit = i / 20;
    poseArmAndHand(right, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, boardGroup, sit);
    assert.ok(
      Math.abs(right.wristWorld.y - prevY) < 0.05,
      `seated hand ref snaps at sit=${sit.toFixed(2)} (${Math.abs(right.wristWorld.y - prevY).toFixed(4)} m)`,
    );
    prevY = right.wristWorld.y;
  }
});

test("seated knee-resting hands keep readable non-foreshortened fingers in both viewports", () => {
  // Same seated rail pose and shipped cameras as the frustum test above.
  const params = new Array(10).fill(0);
  sampleArmCycle(0.1, 0.02, params);
  const lowWaterY = () => -0.6;
  for (const viewport of VIEWPORTS) {
    const portrait = viewport.name === "portrait";
    const sit = seatedBodyPose(portrait, 0);
    const { boardGroup, right } = makeRigPair();
    poseArmAndHand(right, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, boardGroup, 1);
    const camera = seatedCamera(viewport, sit, 0);
    const w = portrait ? 390 : 844;
    const h = portrait ? 844 : 390;
    const scr = (v) => {
      const p = v.clone().project(camera);
      return [(p.x * 0.5 + 0.5) * w, (-p.y * 0.5 + 0.5) * h];
    };
    const focalPx = (h / 2) / Math.tan((camera.fov * Math.PI / 180) / 2);

    const knuckle = REST_HEAD(9).applyMatrix4(right.bones[9].matrix);
    const tip = REST_TAIL(11).applyMatrix4(right.bones[11].matrix);
    const trueLen = knuckle.distanceTo(tip);
    const p0 = scr(knuckle);
    const p1 = scr(tip);
    const projLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const depth = camera.position.distanceTo(knuckle);
    const foreshort = (projLen * depth / focalPx) / trueLen;
    assert.ok(
      foreshort > 0.5,
      `${viewport.name}: seated fingers point down the view ray (foreshortening ${foreshort.toFixed(3)}, projected ${projLen.toFixed(1)} px)`,
    );

    const q = new THREE.Quaternion();
    right.bones[2].matrix.decompose(new THREE.Vector3(), q, new THREE.Vector3());
    const dorsal = new THREE.Vector3(ARM_HAND_Z[0], ARM_HAND_Z[1], ARM_HAND_Z[2])
      .applyQuaternion(q).normalize();
    const toCam = camera.position.clone().sub(right.wristWorld).normalize();
    const dorsalVis = dorsal.dot(toCam);
    assert.ok(
      dorsalVis > 0.55,
      `${viewport.name}: seated hand edge-on to camera (dorsal ${dorsalVis.toFixed(3)})`,
    );

    const tips = right.fingerTipWorld.map(scr);
    let minSep = Infinity;
    for (let f = 0; f < 3; f++) {
      minSep = Math.min(minSep, Math.hypot(tips[f + 1][0] - tips[f][0], tips[f + 1][1] - tips[f][1]));
    }
    assert.ok(minSep > 8, `${viewport.name}: seated fingertips merge (${minSep.toFixed(1)} px)`);

    const points = skinnedArmPoints(right);
    const clouds = [];
    for (let f = 1; f <= 4; f++) {
      const bi0 = 3 + f * 3;
      clouds.push(
        points
          .filter(({ dom }) => dom === bi0 + 1 || dom === bi0 + 2)
          .map(({ p }) => scr(p)),
      );
    }
    let gapMid = Infinity;
    for (let f = 0; f < 3; f++) {
      for (const a of clouds[f]) {
        for (const b of clouds[f + 1]) {
          gapMid = Math.min(gapMid, Math.hypot(a[0] - b[0], a[1] - b[1]));
        }
      }
    }
    const outlinePx = OUTLINE_WIDTH * focalPx / depth;
    const skinGapAfterOutline = gapMid - 2 * outlinePx;
    assert.ok(
      skinGapAfterOutline > 0.8,
      `${viewport.name}: seated finger contour weld (skin gap ${skinGapAfterOutline.toFixed(2)} px, outline ${(2 * outlinePx).toFixed(2)} px)`,
    );

    let maxNdc = 0;
    for (const { p, dom } of points) {
      if (dom < 3) continue;
      const q2 = p.clone().project(camera);
      maxNdc = Math.max(maxNdc, Math.abs(q2.x), Math.abs(q2.y));
    }
    assert.ok(maxNdc <= 0.95, `${viewport.name}: seated hand clipped by frame (max |ndc| ${maxNdc.toFixed(3)})`);
  }
});

// ---------------------------------------------------------------------------
// 5. Seated shoulder anchors are skeleton joints matching the arm roots
// ---------------------------------------------------------------------------

test("seated shoulder anchors come from the skeleton and match the arm roots", () => {
  for (const portrait of [false, true]) {
    const p = seatedBodyPose(portrait, 0);
    for (const [side, key] of [[-1, "left"], [1, "right"]]) {
      const sh = p.shoulders[key];
      const expectedX = side * (HUMAN.shoulderJointWidth / 2);
      assert.ok(Math.abs(sh.x - expectedX) < 1e-9, "stored shoulder x must be the skeleton joint line");
      assert.ok(
        Math.abs(sh.y - p.spineTop.y) < 1e-9 && Math.abs(sh.z - p.spineTop.z) < 1e-9,
        "shoulders sit on spineTop",
      );
      // The skeleton still serves the legacy torso view helper.
      const legacy = torsoShoulder(p.torso, side);
      assert.ok(Number.isFinite(legacy.x) && Number.isFinite(legacy.y) && Number.isFinite(legacy.z));
    }
    assert.ok(p.eye.y - p.shoulders.right.y > 0.12 && p.eye.y - p.shoulders.right.y < 0.25,
      `seated eye must sit a neck+head above the shoulders (got ${(p.eye.y - p.shoulders.right.y).toFixed(3)})`);
    const { boardGroup, right } = makeRigPair();
    const params = new Array(10).fill(0);
    sampleArmCycle(0.1, 0.02, params);
    poseArmAndHand(right, params, 0, 1, 0, 0, () => 0, 1 / 60, boardGroup, 1);
    const shoulder = REST_HEAD(0).applyMatrix4(right.bones[0].matrix);
    const expect = p.shoulders.right;
    assert.ok(
      Math.abs(shoulder.x - expect.x) < 1e-5 &&
        Math.abs(shoulder.y - expect.y) < 1e-5 &&
        Math.abs(shoulder.z - expect.z) < 1e-5,
      `arm root (${shoulder.toArray().map((v) => v.toFixed(3))}) out of sync with seated skeleton shoulder`,
    );
  }
});

// ---------------------------------------------------------------------------
// 6. Leg blends smooth and clear the hull (rendered human-body meshes)
// ---------------------------------------------------------------------------

function handoff(label, a, b) {
  for (const key of ["hip", "knee", "ankle", "foot"]) {
    assert.ok(
      Math.abs(a[key].x - b[key].x) < 1e-9 &&
        Math.abs(a[key].y - b[key].y) < 1e-9 &&
        Math.abs(a[key].z - b[key].z) < 1e-9,
      `${label}: ${key} anchor mismatch`,
    );
  }
  assert.ok(Math.abs(a.footYaw - b.footYaw) < 1e-9, `${label}: footYaw mismatch`);
  assert.ok(Math.abs(a.footPitch - b.footPitch) < 1e-9, `${label}: footPitch mismatch`);
}

test("prone -> seated and seated -> standing leg blends are smooth and clear the hull", () => {
  const seated = seatedBodyPose(false, 0);
  const standing = standingBodyPose(false, 0);
  const transitions = [
    ["prone->seated", false],
    ["seated->standing", true],
  ];
  for (const [name, toStand] of transitions) {
    let prevRight = null;
    let worstStep = 0;
    let worstClear = Infinity;
    for (let i = 0; i <= 20; i++) {
      const t = i / 20;
      const sitS = toStand ? 1 : t;
      const popUpS = toStand ? t : 0;
      // Blend endpoints + exact limb lengths for both sides.
      let anchors = {};
      for (const side of [-1, 1]) {
        const base = blendedLegAnchors(seated, standing, side, sitS, popUpS);
        anchors[side] = base;
        const thigh = Math.hypot(
          base.knee.x - base.hip.x,
          base.knee.y - base.hip.y,
          base.knee.z - base.hip.z,
        );
        const shin = Math.hypot(
          base.ankle.x - base.knee.x,
          base.ankle.y - base.knee.y,
          base.ankle.z - base.knee.z,
        );
        assert.ok(Math.abs(thigh - HUMAN.thigh) < 1e-6, `${name} step=${i} side=${side}: thigh ${thigh}`);
        assert.ok(Math.abs(shin - HUMAN.shin) < 1e-6, `${name} step=${i} side=${side}: shin ${shin}`);
        assert.ok(
          Math.abs(base.foot.x - base.ankle.x) < 1e-9 &&
            Math.abs(base.foot.z - base.ankle.z) < 1e-9,
          `${name} step=${i}: canonical foot origin must equal the ankle`,
        );
      }
      // Real rendered human-body meshes at this blend must clear the hull.
      const body = poseBodyAt(sitS, popUpS);
      for (const p of body.all) {
        const c = hullClearance(p);
        if (c < worstClear) worstClear = c;
        assert.equal(
          insideHull(p),
          false,
          `${name} step=${i}: rendered body penetrates hull at [${p.x.toFixed(4)}, ${p.y.toFixed(4)}, ${p.z.toFixed(4)}]`,
        );
        assert.ok(
          c >= CLEAR_MIN,
          `${name} step=${i}: rendered body hull clearance ${c.toFixed(4)} m at [${p.x.toFixed(4)}, ${p.y.toFixed(4)}, ${p.z.toFixed(4)}]`,
        );
      }
      if (prevRight) {
        const r = anchors[1];
        worstStep = Math.max(
          worstStep,
          Math.hypot(r.foot.x - prevRight.foot.x, r.foot.y - prevRight.foot.y, r.foot.z - prevRight.foot.z),
          Math.hypot(r.ankle.x - prevRight.ankle.x, r.ankle.y - prevRight.ankle.y, r.ankle.z - prevRight.ankle.z),
          Math.hypot(r.knee.x - prevRight.knee.x, r.knee.y - prevRight.knee.y, r.knee.z - prevRight.knee.z),
        );
      }
      prevRight = anchors[1];
    }
    assert.ok(worstStep < 0.25, `${name}: leg blend jumps ${worstStep.toFixed(3)} m per step`);
    assert.ok(worstClear >= CLEAR_MIN, `${name}: tightest hull clearance ${worstClear.toFixed(4)} m`);
  }

  // Endpoints exactly match the canonical poses and their foot orientations.
  const prone = proneLegAnchors(1);
  const sitLeg = seatedLegAnchors(seated, 1);
  const upLeg = blendedLegAnchors(seated, standing, 1, 1, 1);
  const standLeg = standing.legs.right;
  handoff("prone->seated start", blendedLegAnchors(seated, standing, 1, 0, 0), prone);
  handoff("prone->seated end", blendedLegAnchors(seated, standing, 1, 1, 0), sitLeg);
  handoff("seated->standing end", upLeg, standLeg);
  // Prone feet are plantar-flexed so the toes point back toward the tail
  // (canonical foot mesh: -Z toes; pitch 2.6 rad flips them back).
  assert.equal(prone.footPitch, proneBodyPose(false, 0).legs.right.footPitch, "prone foot pitch");
  assert.ok(prone.footPitch > 2.4 && prone.footPitch < 2.8, `prone footPitch ${prone.footPitch}`);
  assert.equal(standLeg.footPitch, 0, "standing feet stay flat on the deck");
  assert.ok(sitLeg.footPitch < -0.4, "seated feet hang toes-down underwater");
  // footOriginForAnkle keeps the canonical foot origin (origin = ankle).
  const f = footOriginForAnkle(sitLeg.ankle, sitLeg.footPitch, sitLeg.footYaw, BODY_LIMBS.footScale);
  assert.ok(Math.abs(f.x - sitLeg.ankle.x) < 1e-9 && Math.abs(f.y - sitLeg.ankle.y) < 1e-9 && Math.abs(f.z - sitLeg.ankle.z) < 1e-9);
});

// ---------------------------------------------------------------------------
// 7. Standing rig: complete skeleton + standard surf stance acceptance
// ---------------------------------------------------------------------------

test("standing rig is complete: shared limbs, deck soles, skeleton shoulders, attached arms", () => {
  const stand = standingBodyPose(false, 0);
  const standPortrait = standingBodyPose(true, 0);
  const lUpper = REST_HEAD(0).distanceTo(REST_HEAD(1));
  const lFore = REST_HEAD(1).distanceTo(REST_HEAD(2));
  assert.equal(stand.footScale, BODY_LIMBS.footScale);
  assert.equal(stand.footSoleOffset, BODY_LIMBS.footSoleOffset);
  assert.ok(stand.legs.left.foot.z < stand.legs.right.foot.z, "left/front foot ahead of right");
  for (const side of ["left", "right"]) {
    const leg = stand.legs[side];
    const thigh = Math.hypot(
      leg.knee.x - leg.hip.x, leg.knee.y - leg.hip.y, leg.knee.z - leg.hip.z,
    );
    const shin = Math.hypot(
      leg.ankle.x - leg.knee.x, leg.ankle.y - leg.knee.y, leg.ankle.z - leg.knee.z,
    );
    assert.ok(Math.abs(thigh - HUMAN.thigh) < 1e-6, `${side}: thigh length ${thigh}`);
    assert.ok(Math.abs(shin - HUMAN.shin) < 1e-6, `${side}: shin length ${shin}`);
    assert.ok(leg.knee.y < leg.hip.y - 0.02, `${side}: knee must stay below the hip`);
    assert.ok(leg.knee.y > leg.ankle.y + 0.05, `${side}: knee above the ankle`);
    assert.ok(
      leg.ankle.y - deckSurfaceY(leg.ankle.z) >= 0.06,
      `${side}: standing ankle must clear the deck`,
    );
    // Canonical foot contract: foot origin = ankle joint.
    assert.ok(
      Math.abs(leg.ankle.x - leg.foot.x) < 1e-9 &&
        Math.abs(leg.ankle.y - leg.foot.y) < 1e-9 &&
        Math.abs(leg.ankle.z - leg.foot.z) < 1e-9,
      `${side}: foot origin must be the ankle joint`,
    );
    assert.equal(leg.footPitch, 0, `${side}: standing foot behaviour unchanged (flat)`);
  }
  // ONE skeleton for both orientations.
  assert.ok(
    Math.abs(stand.eye.y - standPortrait.eye.y) < 1e-9 &&
      Math.abs(stand.eye.z - standPortrait.eye.z) < 1e-9 &&
      Math.abs(stand.legs.left.foot.z - standPortrait.legs.left.foot.z) < 1e-9,
    "standing anchors are one skeleton for both orientations",
  );

  // Rendered foot meshes rest with their soles 4 mm above the local deck.
  const body = poseBodyAt(0, 1);
  for (const side of ["left", "right"]) {
    const legGroup = side === "left" ? humanBody.legs.left : humanBody.legs.right;
    const foot = legGroup.getObjectByName("foot");
    const pos = foot.geometry.getAttribute("position");
    const tmp = new THREE.Vector3();
    let minAbove = Infinity;
    for (let i = 0; i < pos.count; i++) {
      tmp.fromBufferAttribute(pos, i).applyMatrix4(foot.matrixWorld);
      minAbove = Math.min(minAbove, tmp.y - deckSurfaceY(tmp.z));
    }
    assert.ok(
      Math.abs(minAbove - 0.004) < 0.002,
      `${side}: standing foot sole must rest 4 mm above the deck (got ${minAbove.toFixed(4)} m)`,
    );
  }

  // Skeleton shoulders sit below the eye by a neck+head and match the arm
  // roots; the standing arms stay attached with exact bone lengths and
  // relaxed hands beside the hips.
  assert.ok(
    Math.abs(stand.shoulders.right.x - (stand.spineTop.x + stand.torsoRight.x * HUMAN.shoulderJointWidth / 2)) < 1e-9 &&
      Math.abs(stand.shoulders.right.y - (stand.spineTop.y + stand.torsoRight.y * HUMAN.shoulderJointWidth / 2)) < 1e-9 &&
      Math.abs(stand.shoulders.right.z - (stand.spineTop.z + stand.torsoRight.z * HUMAN.shoulderJointWidth / 2)) < 1e-9,
    "standing shoulders must be the skeleton joint line",
  );
  for (const key of ["left", "right"]) {
    assert.ok(
      stand.eye.y - stand.shoulders[key].y >= 0.12 && stand.eye.y - stand.shoulders[key].y <= 0.25,
      `standing ${key} shoulder must sit under the eye by a neck+head (got ${(stand.eye.y - stand.shoulders[key].y).toFixed(3)})`,
    );
  }
  const { boardGroup, right } = makeRigPair();
  const params = new Array(10).fill(0);
  sampleArmCycle(0, 0, params);
  poseArmAndHand(right, params, 0, 1, 1, 0, () => 0, 1 / 60, boardGroup, 0);
  const s = REST_HEAD(0).applyMatrix4(right.bones[0].matrix);
  const e = REST_HEAD(1).applyMatrix4(right.bones[1].matrix);
  const w = REST_HEAD(2).applyMatrix4(right.bones[2].matrix);
  const expect = stand.shoulders.right;
  assert.ok(
    Math.abs(s.x - expect.x) < 1e-5 &&
      Math.abs(s.y - expect.y) < 1e-5 &&
      Math.abs(s.z - expect.z) < 1e-5,
    `standing arm root out of sync with skeleton shoulder: ${s.toArray().map((v) => v.toFixed(3))}`,
  );
  assert.ok(Math.abs(s.distanceTo(e) - lUpper) < 1e-5, "standing upper arm length");
  assert.ok(Math.abs(e.distanceTo(w) - lFore) < 1e-5, "standing forearm length");
  assert.ok(s.x > 0 && e.x > 0 && w.x > 0, "standing right arm must stay on its own side");
  assert.ok(
    w.y - deckSurfaceY(w.z) >= 0.15,
    `standing wrist must sit clear above the deck (got ${(w.y - deckSurfaceY(w.z)).toFixed(3)} m)`,
  );
  void body;
});

test("standing stance meets the surf acceptance: feet ~0.6 m apart, front 45 deg, back across the tail, torso upright side-on [等姿势 lane]", () => {
  const stand = standingBodyPose(false, 0);
  const left = stand.legs.left;
  const right = stand.legs.right;
  const failures = [];

  // Feet ~0.6 m apart (horizontal separation between the foot anchors).
  const stance = Math.hypot(left.foot.x - right.foot.x, left.foot.z - right.foot.z);
  if (!(stance >= 0.55 && stance <= 0.65)) {
    failures.push(`stance width ${stance.toFixed(3)} m outside ~0.6 m [0.55, 0.65]`);
  }
  // Front foot (left, toward the nose) at ~45 deg; back foot across the tail
  // (perpendicular to the board centreline, ~90 deg).
  const frontYaw = Math.abs(left.footYaw);
  if (!(frontYaw >= Math.PI / 4 - 0.12 && frontYaw <= Math.PI / 4 + 0.12)) {
    failures.push(`front foot yaw ${((frontYaw * 180) / Math.PI).toFixed(1)} deg, expected ~45 deg`);
  }
  const backYaw = Math.abs(right.footYaw);
  if (!(backYaw >= Math.PI / 2 - 0.25 && backYaw <= Math.PI / 2 + 0.25)) {
    failures.push(`back foot yaw ${((backYaw * 180) / Math.PI).toFixed(1)} deg, expected ~90 deg across the tail`);
  }
  // Torso upright (small forward lean) and side-on (shoulder line turned
  // across the board, not square to the nose).
  if (!(stand.spineUp.y >= 0.94)) {
    failures.push(
      `torso not upright: spineUp.y ${stand.spineUp.y.toFixed(3)} (forward lean ${((Math.acos(stand.spineUp.y) * 180) / Math.PI).toFixed(1)} deg, max ~20 deg)`,
    );
  }
  if (!(Math.abs(stand.torsoRight.z) >= 0.5)) {
    failures.push(
      `torso not side-on: torsoRight ${JSON.stringify(stand.torsoRight)} (shoulder line must turn across the board, |z|>=0.5)`,
    );
  }
  assert.equal(
    failures.length,
    0,
    `standing stance acceptance gaps (等姿势 lane):\n${failures.join("\n")}`,
  );
});

// ---------------------------------------------------------------------------
// 8. Prone portrait rest hand reads inside the frame (skeleton eye camera)
// ---------------------------------------------------------------------------

test("prone portrait rest hand reads inside the frame, arms stay own-side, no width shrink", () => {
  const { boardGroup, left, right } = makeRigPair();
  const params = new Array(10).fill(0);
  // Shipped portrait prone camera: FOV 84 + 18 = 102 deg at the skeleton eye
  // anchor (proneBodyPose().eye), framing lift 0.085 below BASE_GAZE_PITCH.
  const camera = proneCamera(102, 390 / 844);

  const checkArms = (blend, u, label) => {
    sampleArmCycle(u, blend, params);
    for (const rig of [left, right]) {
      // widthScale is deliberately ignored: 0.55 must equal 1.
      poseArmAndHand(rig, params, 0, 0.55, 0, 0, () => 0, 1 / 60, boardGroup, 0);
      const wrist55 = rig.wristWorld.clone();
      poseArmAndHand(rig, params, 0, 1, 0, 0, () => 0, 1 / 60, boardGroup, 0);
      assert.ok(wrist55.distanceTo(rig.wristWorld) < 1e-9, `${label}: widthScale must be ignored`);
      const points = skinnedArmPoints(rig);
      for (const { p } of points) {
        if (rig.side > 0) {
          assert.ok(p.x > 0.02, `${label}: right prone arm crossed centreline (${p.x.toFixed(3)})`);
        } else {
          assert.ok(p.x < -0.02, `${label}: left prone arm crossed centreline (${p.x.toFixed(3)})`);
        }
      }
      if (blend === 0) {
        // A-deck rest: hand/wrist vertices fully inside the portrait frame;
        // the forearm sheath may run out the lower edge (see arms.test.mjs).
        const hand = points.filter(({ dom }) => dom >= 2);
        assert.ok(hand.length > 0, `${label}: arm must have hand vertices`);
        for (const { p } of hand) {
          const q = project(camera, p);
          assert.ok(
            Math.abs(q.x) <= 0.95 && Math.abs(q.y) <= 0.95 && q.z > -1 && q.z < 1,
            `${label}: portrait rest hand off screen (ndc ${q.x.toFixed(3)}, ${q.y.toFixed(3)})`,
          );
        }
      }
    }
  };

  // Rest (paddleBlend 0).
  for (let i = 0; i < 4; i++) checkArms(0, i / 4, `rest u=${(i / 4).toFixed(2)}`);
  // Recovery arc (u 0.45..0.85, paddleBlend 1).
  for (let i = 0; i <= 40; i++) {
    const u = 0.45 + i * 0.01;
    checkArms(1, u, `recovery u=${u.toFixed(2)}`);
  }
});
