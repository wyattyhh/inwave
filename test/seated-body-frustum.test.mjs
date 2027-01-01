// Seated body visibility regression suite.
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
//      portrait and landscape frusta with margin, including on a steep wave.
//   3. Seated hands grip the rails above the deck and inside both frusta even
//      when the water surface is far below the board, with no snap at the
//      prone -> seated hand-reference hand-off.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { DECK_TOP_Y, deckSurfaceY, seatedBodyPose } from "../src/scene.ts";
import { createArm, bindArm, poseArmAndHand, sampleArmCycle } from "../src/arms.ts";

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

/** Board-local point -> world offset from boardGroup origin at board pitch. */
function pitchApply(p, boardPitch) {
  const c = Math.cos(boardPitch);
  const s = Math.sin(boardPitch);
  return new THREE.Vector3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
}

function project(camera, world) {
  return world.clone().project(camera);
}

function seatedCamera(viewport, pose) {
  const camera = new THREE.PerspectiveCamera(
    viewport.baseFov + pose.fovWiden,
    viewport.aspect,
    0.05,
    1100,
  );
  camera.position.set(0, pose.eyeY, pose.eyeZ);
  const pitch = SIT_GAZE_PITCH + pose.framingPitch;
  camera.lookAt(
    0,
    pose.eyeY - Math.sin(pitch),
    pose.eyeZ - Math.cos(pitch),
  );
  camera.updateMatrixWorld(true);
  return camera;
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
      const camera = seatedCamera(viewport, p);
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
  const boardGroup = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial();
  const right = createArm(1, mat);
  boardGroup.add(right.group);
  boardGroup.updateMatrixWorld(true);
  bindArm(right, boardGroup);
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
    const camera = seatedCamera(viewport, seated);
    poseArmAndHand(right, params, 0, portrait ? 0.70 : 1, 0, -0.6, lowWaterY, 1 / 60, boardGroup, 1);
    const ndc = w.clone().project(camera);
    const kneeNdc = pitchApply({ x: seated.kneeX, y: seated.kneeY, z: seated.kneeZ }, 0).project(camera);
    assert.ok(
      Math.abs(ndc.x) <= 0.95 && Math.abs(ndc.y) <= 0.95,
      `${viewport.name}: seated wrist outside frustum (${ndc.x.toFixed(3)}, ${ndc.y.toFixed(3)})`,
    );
    assert.ok(
      Math.abs(ndc.x) > Math.abs(kneeNdc.x) + 0.03,
      `${viewport.name}: hands must read on the rails outside the knees (wrist ${Math.abs(ndc.x).toFixed(3)} vs knee ${Math.abs(kneeNdc.x).toFixed(3)})`,
    );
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
