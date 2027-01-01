// Seated / standing / prone body visibility regression suite.
//
// Harsh FAIL this locks down: on the swipe-down sit-up the seated legs were
// anchored to the water surface in board-local space (localWaterAt). When the
// board heaved/pitched on a wave, that surface dropped far below the deck, so
// knees, shins and feet sank through the board and vanished; meanwhile the
// seated eye/framing pushed the thighs and torso bottom edge below the bottom
// of the first-person frustum (especially in landscape).
//
// The rules enforced here:
//   1. Every seated body anchor is deck-relative and stays above the deck at
//      all board pitches and at every intermediate sit-blend angle.
//   2. Knees, thigh-mids, feet and the torso hem project inside BOTH the
//      portrait and landscape frusta with margin, including on a steep wave,
//      with the camera and body in the SAME board pitch frame.
//   3. Seated hands grip the real rails (x = +/-0.275) above the deck and
//      inside both frusta even when the water surface is far below the board,
//      with no snap at the prone -> seated hand-reference hand-off, and the
//      arm meshes never cross the body centreline.
//   4. Standing has a complete, continuous skeleton: shared limb lengths,
//      knees below the hips, feet flat on the deck, torso reaching the
//      shoulders with the arm roots bound to its surface.
//   5. Prone portrait arms enter the frame from the bottom (elbow inside the
//      frame, forearm/hand fully visible), not sliced by the right edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { DECK_TOP_Y, deckSurfaceY, seatedBodyPose } from "../src/scene.ts";
import {
  BODY_LIMBS,
  TORSO_CAPSULE,
  boardFrameLook,
  boardFramePoint,
  seatCameraPitch,
  standingBodyPose,
  torsoShoulder,
} from "../src/body-pose.ts";
import { createArm, bindArm, poseArmAndHand, sampleArmCycle } from "../src/arms.ts";
import { ARM_HEADS } from "../src/arm-mesh-data.ts";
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

const REST_HEAD = (i) =>
  new THREE.Vector3(ARM_HEADS[i * 3], ARM_HEADS[i * 3 + 1], ARM_HEADS[i * 3 + 2]);

/** Board-local point -> world offset from boardGroup origin at board pitch. */
function pitchApply(p, boardPitch) {
  const c = Math.cos(boardPitch);
  const s = Math.sin(boardPitch);
  return new THREE.Vector3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
}

function project(camera, world) {
  return world.clone().project(camera);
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
  const eye = boardFramePoint({ x: 0, y: pose.eyeY, z: pose.eyeZ }, 0, seatPitch);
  const look = boardFrameLook(0, 0, SIT_GAZE_PITCH + pose.framingPitch, seatPitch);
  camera.position.set(eye.x, eye.y, eye.z);
  camera.lookAt(eye.x + look.x, eye.y + look.y, eye.z + look.z);
  camera.updateMatrixWorld(true);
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

function armBounds(camera, points) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const { p } of points) {
    const q = project(camera, p);
    x0 = Math.min(x0, q.x);
    x1 = Math.max(x1, q.x);
    y0 = Math.min(y0, q.y);
    y1 = Math.max(y1, q.y);
  }
  return { x0, x1, y0, y1 };
}

test("seated knees, shins and foot soles stay above the deck at all board pitches", () => {
  for (const portrait of [false, true]) {
    for (const boardPitch of BOARD_PITCHES) {
      const p = seatedBodyPose(portrait, boardPitch);
      const tag = `${portrait ? "portrait" : "landscape"} pitch=${boardPitch}`;
      assert.ok(
        p.kneeY - deckSurfaceY(p.kneeZ) >= 0.25,
        `${tag}: knee must be raised above the deck (got ${(p.kneeY - deckSurfaceY(p.kneeZ)).toFixed(3)} m)`,
      );
      const soleY = p.footY + p.footSoleOffset;
      assert.ok(
        soleY - deckSurfaceY(p.footZ) >= 0.003,
        `${tag}: foot sole must rest on (never clip through) the deck (got ${(soleY - deckSurfaceY(p.footZ)).toFixed(4)} m)`,
      );
      assert.ok(
        p.ankleY - deckSurfaceY(p.ankleZ) >= 0.06,
        `${tag}: ankle must clear the deck`,
      );
      assert.ok(
        p.hipY - deckSurfaceY(p.hipZ) >= 0.14,
        `${tag}: hips must sit on the deck`,
      );
      assert.ok(
        deckSurfaceY(p.footZ) >= DECK_TOP_Y - 1e-6 &&
          deckSurfaceY(p.footZ) <= DECK_TOP_Y + 0.08,
        `${tag}: deck surface follows board rocker`,
      );
      assert.ok(
        p.kneeY > p.ankleY && p.ankleY > soleY,
        `${tag}: knee -> ankle -> sole chain slopes down`,
      );
    }
  }
});

test("seated thighs, knees, feet and torso hem stay inside portrait and landscape frusta", () => {
  for (const viewport of VIEWPORTS) {
    const portrait = viewport.name === "portrait";
    for (const boardPitch of BOARD_PITCHES) {
      const p = seatedBodyPose(portrait, boardPitch);
      const camera = seatedCamera(viewport, p, boardPitch);
      const tag = `${viewport.name} pitch=${boardPitch}`;
      const hip = pitchApply({ x: p.hipX, y: p.hipY, z: p.hipZ }, boardPitch);
      const knee = pitchApply({ x: p.kneeX, y: p.kneeY, z: p.kneeZ }, boardPitch);
      const thighMid = pitchApply(
        { x: (p.hipX + p.kneeX) / 2, y: (p.hipY + p.kneeY) / 2, z: (p.hipZ + p.kneeZ) / 2 },
        boardPitch,
      );
      // Visible foot top (the sole itself grazes the deck and is hidden by it).
      const footTop = pitchApply(
        { x: p.footX, y: p.footY + 0.146 * p.footScale, z: p.footZ },
        boardPitch,
      );
      // Lower visible rim of the seated torso (bottom edge in frame).
      const torsoHem = pitchApply({ x: 0, y: p.torsoY + 0.04, z: p.torsoZ - 0.06 }, boardPitch);
      for (const [part, world] of [
        ["thighMid", thighMid], ["knee", knee], ["footTop", footTop], ["torsoHem", torsoHem],
      ]) {
        const ndc = project(camera, world);
        assert.ok(
          Math.abs(ndc.x) <= 0.95 && Math.abs(ndc.y) <= 0.95 && ndc.z > -1 && ndc.z < 1,
          `${tag}: ${part} outside frustum (ndc ${ndc.x.toFixed(3)}, ${ndc.y.toFixed(3)}, ${ndc.z.toFixed(3)})`,
        );
      }
      // Feet must read as distinct from the knees (not buried behind them).
      const kneeNdc = project(camera, knee);
      const footNdc = project(camera, footTop);
      assert.ok(
        Math.abs(footNdc.x - kneeNdc.x) >= 0.1,
        `${tag}: feet must separate laterally from the knees (${Math.abs(footNdc.x - kneeNdc.x).toFixed(3)})`,
      );
      // On a nose-up board (shared pitch frame) the feet must never float
      // above the knees in the player view.
      assert.ok(
        footNdc.y <= kneeNdc.y - 0.015,
        `${tag}: feet must project below the knees (foot y ${footNdc.y.toFixed(3)} vs knee y ${kneeNdc.y.toFixed(3)})`,
      );
    }
  }
});

test("every intermediate sit-transition angle keeps legs above the deck", () => {
  // Prone tail-tuck anchors -> seated deck anchors, with the same smoothstep
  // blend the renderer uses. A convex combination of two deck-above points
  // can never pass through the deck.
  for (const portrait of [false, true]) {
    const seated = seatedBodyPose(portrait, 0.3);
    for (let i = 0; i <= 20; i++) {
      const s = i / 20;
      const legSitS = s * s * (3 - 2 * s);
      const kneeZ = 0.95 + (seated.kneeZ - 0.95) * legSitS;
      const kneeY = 0.14 + (seated.kneeY - 0.14) * legSitS;
      const footZ = 1.30 + (seated.footZ - 1.30) * legSitS;
      // Renderer places the foot MESH ORIGIN at 0.12 (prone) -> seated.footY;
      // the sole sits footSoleOffset above that origin.
      const soleY = 0.12 + (seated.footY - 0.12) * legSitS + seated.footSoleOffset;
      assert.ok(
        kneeY - deckSurfaceY(kneeZ) >= 0.03,
        `${portrait ? "portrait" : "landscape"} sit=${s.toFixed(2)}: knee clips deck`,
      );
      assert.ok(
        soleY - deckSurfaceY(footZ) >= 0.003,
        `${portrait ? "portrait" : "landscape"} sit=${s.toFixed(2)}: foot sole clips deck`,
      );
    }
  }
});

test("seated hands grip the rails above the deck inside both frusta, independent of water height", () => {
  const { boardGroup, right } = makeRigPair();
  const params = new Array(10).fill(0);
  sampleArmCycle(0.1, 0.02, params);
  // Hostile steep-wave water surface well below the board: seated hands must
  // ride the deck, not follow the sea like prone paddling hands.
  const lowWaterY = () => -0.6;
  poseArmAndHand(right, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, boardGroup, 1);

  const w = right.wristWorld;
  const palm = right.palmCenterWorld;
  assert.ok(
    w.y - deckSurfaceY(w.z) >= 0.015,
    `seated wrist must sit above the rail/deck (got ${(w.y - deckSurfaceY(w.z)).toFixed(4)} m)`,
  );
  assert.ok(
    palm.y >= deckSurfaceY(palm.z) - 0.015,
    `seated palm must drape over the rail, not through the deck (got ${(palm.y - deckSurfaceY(palm.z)).toFixed(4)} m)`,
  );
  for (const viewport of VIEWPORTS) {
    const portrait = viewport.name === "portrait";
    const seated = seatedBodyPose(portrait, 0);
    const camera = seatedCamera(viewport, seated, 0);
    // Sitting grips the REAL rail (+/-0.275) in both orientations; portrait
    // no longer shrinks the seated hands toward the centreline.
    poseArmAndHand(right, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, boardGroup, 1);
    const wNow = right.wristWorld;
    assert.ok(
      Math.abs(Math.abs(wNow.x) - 0.275) <= 0.02,
      `${viewport.name}: seated wrist must reach the real rail at x=0.275 (got ${wNow.x.toFixed(3)})`,
    );
    const ndc = wNow.clone().project(camera);
    const kneeNdc = pitchApply({ x: seated.kneeX, y: seated.kneeY, z: seated.kneeZ }, 0).project(camera);
    assert.ok(
      0.275 - seated.kneeX >= 0.08,
      `${viewport.name}: rail grip must be outboard of the knee in board space (kneeX ${seated.kneeX.toFixed(3)})`,
    );
    assert.ok(
      Math.abs(ndc.x) <= 0.95 && Math.abs(ndc.y) <= 0.95,
      `${viewport.name}: seated wrist outside frustum (${ndc.x.toFixed(3)}, ${ndc.y.toFixed(3)})`,
    );
    // Measured with the real-rail grip: the wrist sits 0.111 m outboard of
    // the knee in board space (0.275 vs 0.164); projection keeps the hands
    // outside the knees in both views (portrait 0.113 NDC margin, landscape
    // 0.032 because the landscape frustum is wider and the rail is nearer the
    // centre of the frame). Thresholds sit just under those measured margins
    // so a regression that pulls the hands inboard or widens the knees fails.
    assert.ok(
      Math.abs(ndc.x) > Math.abs(kneeNdc.x) + (portrait ? 0.08 : 0.02),
      `${viewport.name}: hands must read on the rails outside the knees (wrist ${Math.abs(ndc.x).toFixed(3)} vs knee ${Math.abs(kneeNdc.x).toFixed(3)})`,
    );
  }
  // Seated arm meshes never cross the body centreline (right x > 0, left
  // x < 0) in either orientation, and the hands/forearms stay in frame.
  for (const viewport of VIEWPORTS) {
    const portrait = viewport.name === "portrait";
    const seated = seatedBodyPose(portrait, 0);
    const camera = seatedCamera(viewport, seated, 0);
    const { boardGroup: bg2, left, right: right2 } = makeRigPair();
    for (const rig of [left, right2]) {
      poseArmAndHand(rig, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, bg2, 1);
      const points = skinnedArmPoints(rig);
      for (const { p } of points) {
        if (rig.side > 0) {
          assert.ok(p.x > 0.02, `${viewport.name}: right seated arm crossed centreline (x=${p.x.toFixed(3)})`);
        } else {
          assert.ok(p.x < -0.02, `${viewport.name}: left seated arm crossed centreline (x=${p.x.toFixed(3)})`);
        }
      }
      const distal = points.filter(({ dom }) => dom >= 1);
      assert.ok(distal.length > 0, "seated arm must have forearm/hand vertices");
      for (const { p } of distal) {
        const q = project(camera, p);
        assert.ok(
          Math.abs(q.x) <= 0.95 && Math.abs(q.y) <= 0.95 && q.z > -1 && q.z < 1,
          `${viewport.name}: seated forearm/hand clipped at frame edge (ndc ${q.x.toFixed(3)}, ${q.y.toFixed(3)})`,
        );
      }
    }
  }
  poseArmAndHand(right, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, boardGroup, 1);
  // No snap at the prone -> seated hand-reference hand-off: small sit steps
  // produce small wrist steps even with a steep water/board mismatch. Prime
  // the prone state first (as in normal play, where wristWorld is always set).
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

test("seated shoulder anchors lie on the torso surface and match the arm roots", () => {
  for (const portrait of [false, true]) {
    const p = seatedBodyPose(portrait, 0);
    for (const side of [-1, 1]) {
      const sh = torsoShoulder(p.torso, side);
      const expectedX = side * p.shoulderX;
      assert.ok(Math.abs(sh.x - expectedX) < 1e-9, "stored shoulder x must match torso surface");
      assert.ok(Math.abs(sh.y - p.shoulderY) < 1e-9 && Math.abs(sh.z - p.shoulderZ) < 1e-9);
      // Capsule lateral radius at shoulder height (cylinder section).
      const surfaceX =
        TORSO_CAPSULE.radius * TORSO_CAPSULE.xScale * Math.abs(p.torso.scaleX);
      assert.ok(
        Math.abs(sh.x) > surfaceX * 0.85 && Math.abs(sh.x) <= surfaceX + 1e-6,
        `seated shoulder x ${sh.x.toFixed(3)} must sit on the torso surface ${surfaceX.toFixed(3)}`,
      );
    }
    // Arm roots are the seated torso surface, not a hard-coded prone point.
    const { boardGroup, right } = makeRigPair();
    const params = new Array(10).fill(0);
    sampleArmCycle(0.1, 0.02, params);
    poseArmAndHand(right, params, 0, 1, 0, 0, () => 0, 1 / 60, boardGroup, 1);
    const shoulder = REST_HEAD(0).applyMatrix4(right.bones[0].matrix);
    assert.ok(
      Math.abs(shoulder.x - p.shoulderX) < 1e-5 &&
        Math.abs(shoulder.y - p.shoulderY) < 1e-5 &&
        Math.abs(shoulder.z - p.shoulderZ) < 1e-5,
      `arm root (${shoulder.toArray().map((v) => v.toFixed(3))}) out of sync with seated torso surface`,
    );
  }
});

test("standing rig is complete and continuous: shared limbs, deck feet, torso to shoulders", () => {
  const stand = standingBodyPose(false, 0);
  const standPortrait = standingBodyPose(true, 0);
  const lUpper = REST_HEAD(0).distanceTo(REST_HEAD(1));
  const lFore = REST_HEAD(1).distanceTo(REST_HEAD(2));
  // Same foot geometry / limb lengths as the seated rig (one body).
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
    assert.ok(Math.abs(thigh - BODY_LIMBS.thigh) < 1e-6, `${side}: thigh length ${thigh}`);
    assert.ok(Math.abs(shin - BODY_LIMBS.shin) < 1e-6, `${side}: shin length ${shin}`);
    assert.ok(leg.knee.y < leg.hip.y - 0.02, `${side}: knee must stay below the hip`);
    assert.ok(leg.knee.y > leg.ankle.y + 0.05, `${side}: knee above the ankle`);
    assert.ok(
      leg.ankle.y - deckSurfaceY(leg.ankle.z) >= 0.06,
      `${side}: standing ankle must clear the deck`,
    );
    const soleY = leg.foot.y + stand.footSoleOffset;
    assert.ok(
      Math.abs(soleY - deckSurfaceY(leg.foot.z) - 0.004) < 0.002,
      `${side}: standing sole must rest 4 mm above the deck`,
    );
    assert.ok(
      Math.abs((leg.ankle.z - leg.foot.z) - BODY_LIMBS.footForward) < 1e-6,
      `${side}: foot origin must sit footForward ahead of the ankle`,
    );
    assert.ok(
      (side === "left" ? leg.footYaw > 0 : leg.footYaw < 0),
      `${side}: standing foot must splay outward`,
    );
  }
  const torso = stand.torso;
  const half = TORSO_CAPSULE.halfHeight * torso.scaleY;
  const bottom = torso.y - half * Math.cos(torso.rotX);
  const top = torso.y + half * Math.cos(torso.rotX);
  assert.ok(
    bottom <= stand.legs.left.hip.y + 0.02 && bottom >= stand.legs.left.hip.y - 0.15,
    `standing torso hem ${bottom.toFixed(3)} must meet the hips ${stand.legs.left.hip.y.toFixed(3)}`,
  );
  assert.ok(top < stand.eyeY && stand.eyeY - top >= 0.03, "standing torso must stay below the eye");
  for (const [side, key] of [[-1, "left"], [1, "right"]]) {
    const sh = torsoShoulder(torso, side);
    const stored = stand.shoulders[key];
    assert.ok(
      Math.abs(sh.x - stored.x) < 1e-9 &&
        Math.abs(sh.y - stored.y) < 1e-9 &&
        Math.abs(sh.z - stored.z) < 1e-9,
      `standing ${key} shoulder must sit on the torso surface`,
    );
    assert.ok(
      stand.eyeY - stored.y >= 0.12 && stand.eyeY - stored.y <= 0.25,
      `standing ${key} shoulder must sit under the eye by a neck+head (got ${(stand.eyeY - stored.y).toFixed(3)})`,
    );
    const surfaceX = TORSO_CAPSULE.radius * TORSO_CAPSULE.xScale * torso.scaleX;
    assert.ok(
      Math.abs(stored.x) > surfaceX * 0.85 && Math.abs(stored.x) <= surfaceX + 1e-6,
      `standing ${key} shoulder x must be on the torso surface`,
    );
  }
  assert.ok(
    Math.abs(stand.eyeY - standPortrait.eyeY) < 1e-9 &&
      Math.abs(stand.legs.left.foot.z - standPortrait.legs.left.foot.z) < 1e-9,
    "standing anchors are one skeleton for both orientations",
  );
  // Standing arms are present, attached to the standing shoulders, and keep
  // exact bone lengths with the hands relaxed beside the hips (never crossing
  // the centreline or vanishing after the pop-up).
  const { boardGroup, right } = makeRigPair();
  const params = new Array(10).fill(0);
  sampleArmCycle(0, 0, params);
  poseArmAndHand(right, params, 0, 1, 1, 0, () => 0, 1 / 60, boardGroup, 0);
  const s = REST_HEAD(0).applyMatrix4(right.bones[0].matrix);
  const e = REST_HEAD(1).applyMatrix4(right.bones[1].matrix);
  const w = REST_HEAD(2).applyMatrix4(right.bones[2].matrix);
  const expect = stand.shoulders.right;
  // The arm solver uses the canonical (unpitched) torso; compare at pitch 0.
  assert.ok(
    Math.abs(s.x - expect.x) < 1e-5 &&
      Math.abs(s.y - expect.y) < 1e-5 &&
      Math.abs(s.z - expect.z) < 1e-5,
    `standing arm root out of sync with torso surface: ${s.toArray().map((v) => v.toFixed(3))}`,
  );
  assert.ok(Math.abs(s.distanceTo(e) - lUpper) < 1e-5, "standing upper arm length");
  assert.ok(Math.abs(e.distanceTo(w) - lFore) < 1e-5, "standing forearm length");
  assert.ok(s.x > 0 && e.x > 0 && w.x > 0, "standing right arm must stay on its own side");
  assert.ok(
    w.y - deckSurfaceY(w.z) >= 0.15,
    `standing wrist must sit clear above the deck (got ${(w.y - deckSurfaceY(w.z)).toFixed(3)} m)`,
  );
});

test("prone portrait arms enter from the bottom: elbow, forearm and hand inside the frame", () => {
  const { boardGroup, left, right } = makeRigPair();
  const params = new Array(10).fill(0);
  sampleArmCycle(0, 0, params);
  const widthScale = 0.55;
  const camera = new THREE.PerspectiveCamera(
    BASE_PORTRAIT_FOV + 3.5 * 1.15,
    390 / 844,
    0.05,
    1100,
  );
  const pitch = BASE_GAZE_PITCH - 0.085;
  camera.position.set(0, 0.45, -0.04);
  camera.lookAt(0, 0.45 - Math.sin(pitch), -0.04 - Math.cos(pitch));
  camera.updateMatrixWorld(true);
  for (const rig of [left, right]) {
    poseArmAndHand(rig, params, 0, widthScale, 0, 0, () => 0, 1 / 60, boardGroup, 0);
    const points = skinnedArmPoints(rig);
    const b = armBounds(camera, points);
    // No horizontal clipping at the right/left frame edge, and no crossing
    // the centreline. (The upper arm root may sit below the bottom edge.)
    if (rig.side > 0) {
      assert.ok(b.x0 > 0.02, `prone portrait right arm crossed centreline (${b.x0.toFixed(3)})`);
      assert.ok(b.x1 <= 0.95, `prone portrait right arm clipped at right edge (${b.x1.toFixed(3)})`);
    } else {
      assert.ok(b.x1 < -0.02, `prone portrait left arm crossed centreline (${b.x1.toFixed(3)})`);
      assert.ok(b.x0 >= -0.95, `prone portrait left arm clipped at left edge (${b.x0.toFixed(3)})`);
    }
    const restElbow = REST_HEAD(1);
    if (rig.side < 0) restElbow.x *= -1;
    const e = restElbow.applyMatrix4(rig.bones[1].matrix);
    const eNdc = project(camera, e);
    assert.ok(
      Math.abs(eNdc.x) <= 0.9 && Math.abs(eNdc.y) <= 0.95 && eNdc.z > -1 && eNdc.z < 1,
      `prone portrait elbow must be inside the frame (ndc ${eNdc.x.toFixed(3)}, ${eNdc.y.toFixed(3)})`,
    );
    // Forearm + hand are fully on screen (not just a severed forearm edge).
    const distal = points.filter(({ dom }) => dom >= 1);
    assert.ok(distal.length > 0);
    for (const { p } of distal) {
      const q = project(camera, p);
      assert.ok(
        Math.abs(q.x) <= 0.95 && Math.abs(q.y) <= 0.95 && q.z > -1 && q.z < 1,
        `prone portrait forearm/hand off screen (ndc ${q.x.toFixed(3)}, ${q.y.toFixed(3)})`,
      );
    }
  }
});
