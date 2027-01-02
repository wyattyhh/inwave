// Body-composition acceptance contract for the prone first-person arms.
//
// Black-box, pure Node: builds the real posed skinned vertices of both arms at
// prone rest and checks the owner-visible invariants of the posed body:
//   1. Anatomy: shoulders sit BEHIND the eyes, elbows are bent, arms are not
//      stretched to near-full reach.
//   2. Near-field: no arm/hand vertex crowds the eye.
//   3. Hull/centreline: no vertex enters the solid board hull or crosses x=0.
//   4. Deck-logo protection: no vertex enters the cream logo panel volume.
//   5. Screen hygiene (portrait + landscape): the visible arm silhouette stays
//      small, never covers the projected deck-logo panel, enters from the
//      bottom edge, and stays on its own side of the canvas centre.
//
// The prone camera IS the skeleton eye anchor (src/body-pose.ts
// proneBodyPose().eye) with the scene's framing pitch lift; FOV/framing
// literals are parsed from src/scene.ts (+ BASE_GAZE_PITCH from src/pose.ts)
// so camera drift is caught instead of hardcoded silently.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { createArm, bindArm, poseArmAndHand, sampleArmCycle } from "../src/arms.ts";
import { ARM_HEADS, ARM_TAILS, ARM_BONE_COUNT } from "../src/arm-mesh-data.ts";
import {
  boardHullHalfWidth,
  deckSurfaceY,
  boardClearance,
  proneBodyPose,
  CALM_WATERLINE_Y,
} from "../src/body-pose.ts";
import { BASE_GAZE_PITCH } from "../src/pose.ts";

// ---------------------------------------------------------------------------
// 0. Camera contract: skeleton eye anchor + scene framing literals
// ---------------------------------------------------------------------------

const sceneSrc = await readFile(new URL("../src/scene.ts", import.meta.url), "utf8");

function parseSceneNumber(re, label, group = 1) {
  const m = sceneSrc.match(re);
  assert.ok(m, `cannot parse ${label} from src/scene.ts - update this test's camera contract instead of hardcoding`);
  const v = Number(m[group]);
  assert.ok(Number.isFinite(v), `${label} parsed as non-finite (${m[group]})`);
  return v;
}

function requireScenePattern(re, label) {
  assert.ok(
    re.test(sceneSrc),
    `src/scene.ts no longer matches the ${label} structure this composition test models`,
  );
}

// The camera must read the SAME blended skeleton pose the body mesh reads,
// positioned at its eye anchor transformed into the board frame.
requireScenePattern(/const camWorld = boardFramePointFull\(bodyPose\.eye, yaw, boardPitchTotal, boardRollTotal\);/, "camera at skeleton eye");
requireScenePattern(/solveBodyPose\(bodyPose, legSitS, popUpS,/, "one blended skeleton pose");
requireScenePattern(/humanBody\.setPose\(bodyPose\);/, "body mesh reads the same pose");
for (const legacy of [
  /const proneY\b/,
  /const proneZ\b/,
  /const sitY\b/,
  /const standY\b/,
  /RIDE_CAMERA\.standEyeY/,
  /RIDE_CAMERA\.standEyeZ/,
  /function ridingEye/,
]) {
  assert.ok(!legacy.test(sceneSrc), `src/scene.ts must not reintroduce independent eye literal ${legacy}`);
}

const SCENE_CAMERA = {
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
  proneGazePitchLiteral: parseSceneNumber(/sit > 0\.5 \? 0\.5 : ([0-9.]+)/, "scene gaze fallback pitch"),
};

// The prone gaze default in scene.ts must agree with pose.ts BASE_GAZE_PITCH;
// the prone framing lift eases it toward the horizon by 0.085 rad.
assert.ok(
  Math.abs(SCENE_CAMERA.proneGazePitchLiteral - BASE_GAZE_PITCH) < 1e-9,
  `scene gaze fallback ${SCENE_CAMERA.proneGazePitchLiteral} != BASE_GAZE_PITCH ${BASE_GAZE_PITCH}`,
);
assert.ok(
  Math.abs(SCENE_CAMERA.pronePitchLift - 0.085) < 1e-9,
  `prone framing lift changed: ${SCENE_CAMERA.pronePitchLift} (expected 0.085)`,
);

const PRONE_POSE = proneBodyPose(false, 0);
assert.ok(
  PRONE_POSE.eye.y > 0.2 && PRONE_POSE.eye.y < 1.0 && PRONE_POSE.eye.z < -0.2,
  `implausible prone skeleton eye ${JSON.stringify(PRONE_POSE.eye)}`,
);

const VIEWS = [
  { name: "portrait", aspect: 390 / 844, cols: 40, rows: 84 },
  { name: "landscape", aspect: 844 / 390, cols: 84, rows: 40 },
];

function proneCamera(view) {
  const portrait = view.name === "portrait";
  const fov =
    (portrait ? SCENE_CAMERA.fovPortraitBase : SCENE_CAMERA.fovLandscapeBase) +
    (portrait ? SCENE_CAMERA.widenPortrait : SCENE_CAMERA.widenLandscape);
  // Single authoritative skeleton: the eye anchor is pose data, identical in
  // both orientations (no per-portrait eye Z literal any more).
  const { x, y, z } = PRONE_POSE.eye;
  // Prone rest: gaze = BASE_GAZE_PITCH, framing lift subtracts 0.085 rad.
  const pitch = BASE_GAZE_PITCH - SCENE_CAMERA.pronePitchLift;
  const camera = new THREE.PerspectiveCamera(fov, view.aspect, 0.05, 1100);
  camera.position.set(x, y, z);
  camera.up.set(0, 1, 0);
  camera.lookAt(x, y - Math.sin(pitch), z - Math.cos(pitch));
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return { camera, eye: new THREE.Vector3(x, y, z), pitch, fov };
}

// ---------------------------------------------------------------------------
// 1. Prone rest pose fixture + CPU skinning verified against the rig
// ---------------------------------------------------------------------------

// Board-local calm waterline: the board floats at heave ~0.055 so the flat
// sea sits at CALM_WATERLINE_Y in board-local space. Keep boardGroup at the
// origin so board-local == world; waterY is flat at the calm waterline.
const waterY = () => CALM_WATERLINE_Y;

function restHead(i, side) {
  return new THREE.Vector3(ARM_HEADS[i * 3] * side, ARM_HEADS[i * 3 + 1], ARM_HEADS[i * 3 + 2]);
}
function restTail(i, side) {
  return new THREE.Vector3(ARM_TAILS[i * 3] * side, ARM_TAILS[i * 3 + 1], ARM_TAILS[i * 3 + 2]);
}

/** Skinned vertex positions in board-local space: sum_k w_k * (bone[ik].matrix * restPos). */
function skinArm(rig) {
  const geo = rig.mesh.geometry;
  const pos = geo.getAttribute("position");
  const si = geo.getAttribute("skinIndex");
  const sw = geo.getAttribute("skinWeight");
  const index = geo.getIndex().array;
  const verts = new Array(pos.count);
  const rest = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const acc = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    rest.fromBufferAttribute(pos, i);
    acc.set(0, 0, 0);
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k);
      if (w === 0) continue;
      const bi = si.getComponent(i, k);
      assert.ok(bi >= 0 && bi < ARM_BONE_COUNT, `vertex ${i} skin bone index ${bi}`);
      tmp.copy(rest).applyMatrix4(rig.bones[bi].matrix);
      acc.addScaledVector(tmp, w);
    }
    verts[i] = acc.clone();
  }
  return { verts, tris: index };
}

function posedJoint(rig, isTail, boneIndex) {
  const p = isTail ? restTail(boneIndex, rig.side) : restHead(boneIndex, rig.side);
  return p.applyMatrix4(rig.bones[boneIndex].matrix);
}

function buildProneRest() {
  const boardGroup = new THREE.Group();
  const material = new THREE.MeshBasicMaterial();
  const left = createArm(-1, material, material);
  const right = createArm(1, material, material);
  boardGroup.add(left.group, right.group);
  boardGroup.updateMatrixWorld(true);
  bindArm(left, boardGroup);
  bindArm(right, boardGroup);

  const params = new Array(10).fill(0);
  sampleArmCycle(0, 0, params);
  for (const rig of [left, right]) {
    poseArmAndHand(rig, params, 0, 1, 0, CALM_WATERLINE_Y, waterY, 1 / 60, boardGroup, 0);
  }
  boardGroup.updateMatrixWorld(true);

  // Verify the CPU skinning/joint transform agrees with the rig's own
  // reported wrist/fingertip positions (rig.wristWorld / fingerTipLocal).
  for (const rig of [left, right]) {
    const boneWrist = posedJoint(rig, false, 2);
    assert.ok(
      boneWrist.distanceTo(rig.wristWorld) < 1e-5,
      `skinning transform mismatch: bone wrist ${boneWrist.toArray()} vs rig.wristWorld ${rig.wristWorld.toArray()}`,
    );
    for (let k = 0; k < 4; k++) {
      const lastBone = 8 + 3 * k; // f=k+1 -> bones (3+3f)..(5+3f)
      const boneTip = posedJoint(rig, true, lastBone);
      assert.ok(
        boneTip.distanceTo(rig.fingerTipLocal[k]) < 1e-5,
        `skinning transform mismatch: fingertip ${k} ${boneTip.toArray()} vs rig.fingerTipLocal ${rig.fingerTipLocal[k].toArray()}`,
      );
    }
  }

  const skins = new Map();
  for (const rig of [left, right]) {
    const skin = skinArm(rig);
    // Cross-check the skinning loop against THREE.SkinnedMesh's own
    // applyBoneTransform for a deterministic vertex sample.
    for (let i = 0; i < skin.verts.length; i += 23) {
      const v = new THREE.Vector3().fromBufferAttribute(rig.mesh.geometry.getAttribute("position"), i);
      rig.mesh.applyBoneTransform(i, v);
      assert.ok(
        v.distanceTo(skin.verts[i]) < 1e-5,
        `skinning helper disagrees with applyBoneTransform on vertex ${i}: ${skin.verts[i].toArray()} vs ${v.toArray()}`,
      );
    }
    skins.set(rig, skin);
  }

  const lUpper = restHead(0, 1).distanceTo(restHead(1, 1));
  const lFore = restHead(1, 1).distanceTo(restHead(2, 1));
  return { boardGroup, left, right, skins, lUpper, lFore };
}

const REST = buildProneRest();
const RIGS = [REST.left, REST.right];
const ARM_LENGTH = REST.lUpper + REST.lFore;

// ---------------------------------------------------------------------------
// 2. Shared geometry helpers
// ---------------------------------------------------------------------------

// Deck logo volume from the rolled-back white deck texture (src/scene.ts
// makeDeckTexture draws /logo.webp at canvas 66,258 380x95 on the 512x2048
// deck canvas; BOARD_DIMS 0.55 x 2.34 m). A guard margin keeps the small
// board-nose wordmark clear of the resting hands.
const DECK_CANVAS_W = 512;
const DECK_CANVAS_H = 2048;
const LOGO_PX = { x: 66, y: 258, w: 380, h: 95 };
const boardFromDeckCanvas = (cx, cy) => ({
  x: (cx / DECK_CANVAS_W - 0.5) * 0.55,
  z: (cy / DECK_CANVAS_H - 0.5) * 2.34,
});
const PANEL_A = boardFromDeckCanvas(LOGO_PX.x, LOGO_PX.y);
const PANEL_B = boardFromDeckCanvas(LOGO_PX.x + LOGO_PX.w, LOGO_PX.y + LOGO_PX.h);
const PANEL = {
  xHalf: Math.max(Math.abs(PANEL_A.x), Math.abs(PANEL_B.x)) + 0.005,
  zMin: Math.min(PANEL_A.z, PANEL_B.z) - 0.01,
  zMax: Math.max(PANEL_A.z, PANEL_B.z) + 0.01,
};
// Sanity: the rolled-back deck wordmark sits on the forward deck (z ~ -0.88..-0.77).
assert.ok(PANEL.zMin < -0.86 && PANEL.zMax > -0.78 && PANEL.xHalf > 0.19, "rolled-back deck logo mapping drifted");

function inPanelVolume(p) {
  return Math.abs(p.x) <= PANEL.xHalf && p.z >= PANEL.zMin && p.z <= PANEL.zMax && p.y >= deckSurfaceY(p.z) - 0.005;
}

function fmt(v) {
  return `(${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)})`;
}

// ---------------------------------------------------------------------------
// 3. Assertions
// ---------------------------------------------------------------------------

test("anatomy: prone shoulders sit behind the eyes, elbows bent, no full-stretch reach", () => {
  const failures = [];
  const lines = [];
  // Derived shoulder->wrist reach <= 90% of arm length; elbow interior angle
  // 95..140 deg (a relaxed prone elbow is ~110-125 deg; the broken 99.5%
  // stretch gives ~166 deg).
  const MAX_REACH_RATIO = 0.90;
  const ELBOW_MIN_DEG = 95;
  const ELBOW_MAX_DEG = 140;
  const SHOULDER_BEHIND_EYE = 0.05;

  for (const view of VIEWS) {
    const { eye } = proneCamera(view);
    for (const rig of RIGS) {
      const side = rig.side > 0 ? "R" : "L";
      const S = posedJoint(rig, false, 0);
      const E = posedJoint(rig, false, 1);
      const W = posedJoint(rig, false, 2);
      const reach = S.distanceTo(W);
      const reachRatio = reach / ARM_LENGTH;
      const upperVec = S.clone().sub(E).normalize();
      const foreVec = W.clone().sub(E).normalize();
      const elbowDeg = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(upperVec.dot(foreVec), -1, 1)));
      const shoulderBehind = S.z - eye.z;
      const tag = `${view.name} arm ${side}`;
      lines.push(
        `${tag}: shoulderZ-eyeZ=${shoulderBehind.toFixed(3)} reach=${reachRatio.toFixed(3)} elbow=${elbowDeg.toFixed(1)}deg S=${fmt(S)} E=${fmt(E)} W=${fmt(W)}`,
      );
      if (shoulderBehind < SHOULDER_BEHIND_EYE) {
        failures.push(
          `${tag}: shoulder z ${S.z.toFixed(3)} not behind eye z ${eye.z.toFixed(3)} by >=${SHOULDER_BEHIND_EYE} (z-eyeZ=${shoulderBehind.toFixed(3)})`,
        );
      }
      if (reachRatio > MAX_REACH_RATIO) {
        failures.push(
          `${tag}: shoulder->wrist reach ${reach.toFixed(3)}m = ${(reachRatio * 100).toFixed(1)}% of arm ${ARM_LENGTH.toFixed(3)}m (>${MAX_REACH_RATIO * 100}%)`,
        );
      }
      if (elbowDeg < ELBOW_MIN_DEG || elbowDeg > ELBOW_MAX_DEG) {
        failures.push(
          `${tag}: elbow interior angle ${elbowDeg.toFixed(1)}deg outside [${ELBOW_MIN_DEG}, ${ELBOW_MAX_DEG}]`,
        );
      }
    }
  }
  assert.equal(failures.length, 0, `prone arm anatomy violations:\n${failures.join("\n")}\nmeasured:\n${lines.join("\n")}`);
});

test("near-field: no posed arm or hand vertex crowds the eye", () => {
  const failures = [];
  const lines = [];
  const MIN_DIST = 0.20;
  for (const view of VIEWS) {
    const { eye } = proneCamera(view);
    for (const rig of RIGS) {
      const side = rig.side > 0 ? "R" : "L";
      let minDist = Infinity;
      let minAt = null;
      for (const p of REST.skins.get(rig).verts) {
        const d = p.distanceTo(eye);
        if (d < minDist) {
          minDist = d;
          minAt = p;
        }
      }
      lines.push(`${view.name} arm ${side}: min vertex-eye ${minDist.toFixed(3)}m at ${fmt(minAt)}`);
      if (minDist < MIN_DIST) {
        failures.push(`${view.name} arm ${side}: vertex ${fmt(minAt)} is ${minDist.toFixed(3)}m from eye (<${MIN_DIST}m)`);
      }
    }
  }
  assert.equal(failures.length, 0, `near-field violations:\n${failures.join("\n")}\nmeasured:\n${lines.join("\n")}`);
});

test("hull and centreline: no posed vertex enters the solid hull or crosses x=0", () => {
  const failures = [];
  const lines = [];
  for (const rig of RIGS) {
    const side = rig.side > 0 ? "R" : "L";
    let worstClear = Infinity;
    let worstClearAt = null;
    let worstSide = Infinity;
    let worstSideAt = null;
    let hullViolations = 0;
    let centreViolations = 0;
    for (const p of REST.skins.get(rig).verts) {
      const c = boardClearance(p);
      if (c < worstClear) {
        worstClear = c;
        worstClearAt = p;
      }
      if (c < -0.002) hullViolations++;
      // Left rig must stay x <= -0.005; right rig x >= +0.005.
      const ownSide = rig.side > 0 ? p.x - 0.005 : -0.005 - p.x;
      if (ownSide < worstSide) {
        worstSide = ownSide;
        worstSideAt = p;
      }
      if (ownSide < 0) centreViolations++;
    }
    lines.push(
      `${side}: worst hull clearance ${Number.isFinite(worstClear) ? worstClear.toFixed(4) : "Infinity"} at ${fmt(worstClearAt)}; worst side margin ${worstSide.toFixed(4)} at ${fmt(worstSideAt)}`,
    );
    if (hullViolations > 0) {
      failures.push(`${side}: ${hullViolations} vertices inside solid hull (worst clearance ${worstClear.toFixed(4)} at ${fmt(worstClearAt)})`);
    }
    if (centreViolations > 0) {
      failures.push(`${side}: ${centreViolations} vertices cross centreline margin (worst at ${fmt(worstSideAt)}, x=${worstSideAt.x.toFixed(4)})`);
    }
  }
  assert.equal(failures.length, 0, `hull/centreline violations:\n${failures.join("\n")}\nmeasured:\n${lines.join("\n")}`);
});

test("deck-logo protection: no posed vertex enters the cream logo panel volume", () => {
  const failures = [];
  const lines = [];
  for (const rig of RIGS) {
    const side = rig.side > 0 ? "R" : "L";
    let count = 0;
    let example = null;
    for (const p of REST.skins.get(rig).verts) {
      if (inPanelVolume(p)) {
        count++;
        if (!example) example = p;
      }
    }
    lines.push(`${side}: ${count} vertices inside logo panel volume`);
    if (count > 0) {
      failures.push(
        `${side}: ${count} vertices enter logo panel volume (|x|<=${PANEL.xHalf.toFixed(3)}, z ${PANEL.zMin.toFixed(3)}..${PANEL.zMax.toFixed(3)}, y>=deck-5mm); e.g. ${fmt(example)}`,
      );
    }
  }
  assert.equal(failures.length, 0, `logo panel intrusions:\n${failures.join("\n")}\nmeasured:\n${lines.join("\n")}`);
});

// --- Screen rasterisation -------------------------------------------------

function projectToCanvas(v, camera) {
  const cs = v.clone().applyMatrix4(camera.matrixWorldInverse);
  if (cs.z >= -camera.near) return null; // behind / on the near plane
  const ndc = v.clone().project(camera);
  return { u: ndc.x * 0.5 + 0.5, v: 0.5 - ndc.y * 0.5 };
}

function pointInTri(px, py, ax, ay, bx, by, cx, cy) {
  const v0x = cx - ax, v0y = cy - ay;
  const v1x = bx - ax, v1y = by - ay;
  const v2x = px - ax, v2y = py - ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const den = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(den) < 1e-18) return false;
  const inv = 1 / den;
  const w1 = (dot11 * dot02 - dot01 * dot12) * inv;
  const w2 = (dot00 * dot12 - dot01 * dot02) * inv;
  return w1 >= -1e-9 && w2 >= -1e-9 && w1 + w2 <= 1 + 1e-9;
}

function rasterizeArm(rig, skin, camera, cols, rows) {
  const filled = new Uint8Array(cols * rows);
  const { verts, tris } = skin;
  const scr = new Array(verts.length);
  for (let i = 0; i < verts.length; i++) scr[i] = projectToCanvas(verts[i], camera);
  for (let t = 0; t < tris.length; t += 3) {
    const a = scr[tris[t]];
    const b = scr[tris[t + 1]];
    const c = scr[tris[t + 2]];
    if (!a || !b || !c) continue; // near-plane crossing triangle: skipped
    const minU = Math.min(a.u, b.u, c.u);
    const maxU = Math.max(a.u, b.u, c.u);
    const minV = Math.min(a.v, b.v, c.v);
    const maxV = Math.max(a.v, b.v, c.v);
    if (maxU < 0 || minU > 1 || maxV < 0 || minV > 1) continue;
    const c0 = Math.max(0, Math.floor(minU * cols));
    const c1 = Math.min(cols - 1, Math.floor(maxU * cols));
    const r0 = Math.max(0, Math.floor(minV * rows));
    const r1 = Math.min(rows - 1, Math.floor(maxV * rows));
    for (let r = r0; r <= r1; r++) {
      const py = (r + 0.5) / rows;
      for (let col = c0; col <= c1; col++) {
        const idx = r * cols + col;
        if (filled[idx]) continue;
        const px = (col + 0.5) / cols;
        if (pointInTri(px, py, a.u, a.v, b.u, b.v, c.u, c.v)) filled[idx] = 1;
      }
    }
  }
  return filled;
}

function logoPanelRect(camera) {
  const x0 = -PANEL.xHalf;
  const x1 = PANEL.xHalf;
  const z0 = Math.min(PANEL_A.z, PANEL_B.z);
  const z1 = Math.max(PANEL_A.z, PANEL_B.z);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const x of [x0, x1]) {
    for (const z of [z0, z1]) {
      const p = new THREE.Vector3(x, deckSurfaceY(z), z);
      const pr = projectToCanvas(p, camera);
      assert.ok(pr, `deck logo panel corner ${fmt(p)} fell behind the camera`);
      u0 = Math.min(u0, pr.u);
      u1 = Math.max(u1, pr.u);
      v0 = Math.min(v0, pr.v);
      v1 = Math.max(v1, pr.v);
    }
  }
  return { u0, u1, v0, v1 };
}

function screenHygiene(view) {
  const { camera, eye, pitch, fov } = proneCamera(view);
  const cols = view.cols;
  const rows = view.rows;
  const total = cols * rows;
  const logo = logoPanelRect(camera);
  const report = { view: view.name, fov, eye, pitch, logo, sides: {} };
  const union = new Uint8Array(total);
  const failures = [];

  for (const rig of RIGS) {
    const key = rig.side > 0 ? "R" : "L";
    const cells = rasterizeArm(rig, REST.skins.get(rig), camera, cols, rows);
    let count = 0;
    let maxBottom = 0;
    let wrongSide = 0;
    let logoPixels = 0;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    let touchesOuterEdge = false;
    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < cols; col++) {
        const idx = r * cols + col;
        if (!cells[idx]) continue;
        count++;
        union[idx] = 1;
        const u = (col + 0.5) / cols;
        const v = (r + 0.5) / rows;
        minU = Math.min(minU, u);
        maxU = Math.max(maxU, u);
        minV = Math.min(minV, v);
        maxV = Math.max(maxV, v);
        maxBottom = Math.max(maxBottom, (r + 1) / rows);
        // Entering limb must be anchored to a frame edge in its own lower
        // corner: either the bottom edge or the outer side edge of its half.
        if (v >= 0.98 || (rig.side < 0 ? col === 0 : col === cols - 1)) touchesOuterEdge = true;
        // Own side of the canvas centre.
        if ((rig.side < 0 && u >= 0.5) || (rig.side > 0 && u <= 0.5)) wrongSide++;
        // Deck-logo projected bounding rect.
        if (u >= logo.u0 && u <= logo.u1 && v >= logo.v0 && v <= logo.v1) logoPixels++;
      }
    }
    const coveragePct = (count / total) * 100;
    report.sides[key] = {
      coveragePct,
      cells: count,
      maxBottom,
      touchesOuterEdge,
      wrongSide,
      logoPixels,
      bbox: count > 0 ? { minU, maxU, minV, maxV } : null,
    };
    if (coveragePct > 10) {
      failures.push(
        `${view.name} arm ${key}: silhouette covers ${coveragePct.toFixed(2)}% of canvas (>10%) bbox ${JSON.stringify(report.sides[key].bbox)}`,
      );
    }
    if (logoPixels > 0) {
      failures.push(
        `${view.name} arm ${key}: ${logoPixels} visible silhouette cells inside deck-logo panel rect u[${logo.u0.toFixed(3)},${logo.u1.toFixed(3)}] v[${logo.v0.toFixed(3)},${logo.v1.toFixed(3)}]`,
      );
    }
    if (count > 0 && !touchesOuterEdge) {
      failures.push(
        `${view.name} arm ${key}: visible arm floats mid-frame, touching neither the bottom edge nor its outer side edge; bbox ${JSON.stringify(report.sides[key].bbox)}`,
      );
    }
    // A limb must stay in the lower part of the frame (never up near the
    // horizon / wave face).
    if (count > 0 && minV < 0.55) {
      failures.push(
        `${view.name} arm ${key}: visible arm reaches into the upper frame (minV ${minV.toFixed(3)} < 0.55); bbox ${JSON.stringify(report.sides[key].bbox)}`,
      );
    }
    if (wrongSide > 0) {
      failures.push(`${view.name} arm ${key}: ${wrongSide} visible silhouette cells on the wrong side of canvas centre`);
    }
  }

  let unionCount = 0;
  for (let i = 0; i < total; i++) unionCount += union[i];
  report.combinedPct = (unionCount / total) * 100;
  if (report.combinedPct > 16) {
    failures.push(`${view.name}: combined arm silhouette covers ${report.combinedPct.toFixed(2)}% of canvas (>16%)`);
  }
  report.failures = failures;
  return report;
}

function describeHygiene(report) {
  const parts = [`view=${report.view} fov=${report.fov} eye=${fmt(report.eye)} pitch=${report.pitch.toFixed(4)}`];
  parts.push(
    `logoRect u[${report.logo.u0.toFixed(3)},${report.logo.u1.toFixed(3)}] v[${report.logo.v0.toFixed(3)},${report.logo.v1.toFixed(3)}]`,
  );
  for (const key of ["L", "R"]) {
    const s = report.sides[key];
    parts.push(
      `arm ${key}: coverage=${s.coveragePct.toFixed(2)}% cells=${s.cells} logoPixels=${s.logoPixels} maxBottom=${s.maxBottom.toFixed(3)} wrongSide=${s.wrongSide} bbox=${JSON.stringify(s.bbox)}`,
    );
  }
  parts.push(`combined=${report.combinedPct.toFixed(2)}%`);
  return parts.join("\n");
}

for (const view of VIEWS) {
  test(`screen hygiene (${view.name}): small arm silhouette, clear of deck logo, anchored to lower outer frame, own side`, () => {
    const report = screenHygiene(view);
    assert.equal(
      report.failures.length,
      0,
      `${view.name} screen hygiene violations:\n${report.failures.join("\n")}\nmeasured:\n${describeHygiene(report)}`,
    );
  });
}
