// Unit tests for the flat-cartoon full-body human mesh factory.
// Pure Node + three; fixture poses are hand-written against the FullBodyPose
// contract so this test does not depend on body-pose.ts refactors.

import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { createHumanBody, HUMAN, FOOT_SOLE_OFFSET } from "../src/human-body.ts";

const v = (x, y, z) => ({ x, y, z });
const DECK = 0.099;
const TORSO_LEN = HUMAN.torsoLength;
const unit = (p) => {
  const l = Math.hypot(p.x, p.y, p.z);
  return v(p.x / l, p.y / l, p.z / l);
};

function leg(hip, knee, ankle, foot = ankle, footYaw = 0, footPitch = 0) {
  return { hip, knee, ankle, foot, footYaw, footPitch };
}

const TORSO = { y: 0, z: 0, rotX: 0, scaleX: 1, scaleY: 1, scaleZ: 1 };

// Upright rest: soles y=0, head top = 1.78.
const UPRIGHT = {
  eye: v(0, 1.685, -0.088),
  headCenter: v(0, 1.665, 0),
  headUp: v(0, 1, 0),
  headForward: v(0, 0, -1),
  neckBase: v(0, 1.465, 0),
  neckTop: v(0, 1.55, 0),
  spineBase: v(0, 0.955, 0),
  spineMid: v(0, 1.175, 0),
  spineTop: v(0, 1.465, 0),
  spineUp: v(0, 1, 0),
  torsoRight: v(1, 0, 0),
  torsoForward: v(0, 0, -1),
  shoulders: { left: v(-0.18, 1.425, 0), right: v(0.18, 1.425, 0) },
  legs: {
    left: leg(v(-0.09, 0.955, 0), v(-0.09, 0.505, 0), v(-0.09, 0.075, 0), v(-0.09, 0.075, 0)),
    right: leg(v(0.09, 0.955, 0), v(0.09, 0.505, 0), v(0.09, 0.075, 0), v(0.09, 0.075, 0)),
  },
  torso: TORSO,
  eyeY: 1.685,
  eyeZ: -0.088,
  framingPitch: 0,
  fovWiden: 0,
  footScale: 1,
  footSoleOffset: FOOT_SOLE_OFFSET,
};

// Crouched standing on the deck (soles on deck y=0.099, knees bent forward, torso leaning).
const CROUCH_LEAN = 0.32; // radians forward
const cosL = Math.cos(CROUCH_LEAN);
const sinL = Math.sin(CROUCH_LEAN);
const CROUCH_BASE = v(0, 0.954, 0.13);
const CROUCH_SPINE_UP = unit(v(0, cosL, -sinL));
const CROUCH_FWD = unit(v(0, -sinL, -cosL));
const CROUCH_TOP = v(0, CROUCH_BASE.y + 0.51 * cosL, CROUCH_BASE.z - 0.51 * sinL);
const HEAD_TILT = 0.2;
const CROUCH_HEAD_UP = unit(v(0, Math.cos(HEAD_TILT), -Math.sin(HEAD_TILT)));
const CROUCH_HEAD_FWD = unit(v(0, -Math.sin(HEAD_TILT), -Math.cos(HEAD_TILT)));
const CROUCH_NECK_TOP = v(0, CROUCH_TOP.y + 0.085 * cosL, CROUCH_TOP.z - 0.085 * sinL);
const CROUCH_HEAD_CENTER = v(
  0,
  CROUCH_NECK_TOP.y + 0.115 * CROUCH_HEAD_UP.y,
  CROUCH_NECK_TOP.z + 0.115 * CROUCH_HEAD_UP.z,
);
const CROUCH = {
  eye: v(0, CROUCH_HEAD_CENTER.y - 0.088 * sinL + 0.02 * CROUCH_HEAD_UP.y, CROUCH_HEAD_CENTER.z - 0.088 * cosL + 0.02 * CROUCH_HEAD_UP.z),
  headCenter: CROUCH_HEAD_CENTER,
  headUp: CROUCH_HEAD_UP,
  headForward: CROUCH_HEAD_FWD,
  neckBase: CROUCH_TOP,
  neckTop: CROUCH_NECK_TOP,
  spineBase: CROUCH_BASE,
  spineMid: v(0, CROUCH_BASE.y + 0.22 * cosL, CROUCH_BASE.z - 0.22 * sinL),
  spineTop: CROUCH_TOP,
  spineUp: CROUCH_SPINE_UP,
  torsoRight: v(1, 0, 0),
  torsoForward: CROUCH_FWD,
  shoulders: {
    left: v(-0.18, CROUCH_TOP.y, CROUCH_TOP.z),
    right: v(0.18, CROUCH_TOP.y, CROUCH_TOP.z),
  },
  legs: {
    left: leg(v(-0.1, 0.954, 0.13), v(-0.125, 0.524, 0.0), v(-0.11, DECK + 0.075, 0.25), v(-0.11, DECK + 0.075, 0.25), -0.12, 0),
    right: leg(v(0.1, 0.954, 0.13), v(0.125, 0.524, 0.0), v(0.11, DECK + 0.075, 0.25), v(0.11, DECK + 0.075, 0.25), 0.12, 0),
  },
  torso: TORSO,
  eyeY: 0,
  eyeZ: 0,
  framingPitch: 0,
  fovWiden: 0,
  footScale: 1,
  footSoleOffset: FOOT_SOLE_OFFSET,
};

// Prone on the deck, belly down, head toward the nose (-z), legs trailing past the tail (+z).
const PRONE_UP = unit(v(0, 0.12, -1));
const PRONE_FWD = unit(v(0, -1, -0.12));
const PRONE_BASE = v(0, DECK + 0.105, 0.58);
const PRONE_TOP = v(0, PRONE_BASE.y + 0.51 * PRONE_UP.y, PRONE_BASE.z + 0.51 * PRONE_UP.z);
const PRONE_HEAD_UP = unit(v(0, 0.55, -0.835));
const PRONE_HEAD_FWD = unit(v(0, -0.835, -0.55));
const PRONE_NECK_TOP = v(0, PRONE_TOP.y + 0.085 * PRONE_HEAD_UP.y, PRONE_TOP.z + 0.085 * PRONE_HEAD_UP.z);
const PRONE_HEAD_CENTER = v(
  0,
  PRONE_NECK_TOP.y + 0.115 * PRONE_HEAD_UP.y,
  PRONE_NECK_TOP.z + 0.115 * PRONE_HEAD_UP.z,
);
const PRONE = {
  eye: v(0, PRONE_HEAD_CENTER.y + 0.088 * PRONE_HEAD_FWD.y + 0.018 * PRONE_HEAD_UP.y, PRONE_HEAD_CENTER.z + 0.088 * PRONE_HEAD_FWD.z + 0.018 * PRONE_HEAD_UP.z),
  headCenter: PRONE_HEAD_CENTER,
  headUp: PRONE_HEAD_UP,
  headForward: PRONE_HEAD_FWD,
  neckBase: PRONE_TOP,
  neckTop: PRONE_NECK_TOP,
  spineBase: PRONE_BASE,
  spineMid: v(0, PRONE_BASE.y + 0.22 * PRONE_UP.y, PRONE_BASE.z + 0.22 * PRONE_UP.z),
  spineTop: PRONE_TOP,
  spineUp: PRONE_UP,
  torsoRight: v(1, 0, 0),
  torsoForward: PRONE_FWD,
  shoulders: {
    left: v(-0.18, PRONE_TOP.y, PRONE_TOP.z),
    right: v(0.18, PRONE_TOP.y, PRONE_TOP.z),
  },
  legs: {
    left: leg(v(-0.09, PRONE_BASE.y, PRONE_BASE.z), v(-0.1, 0.184, 1.029), v(-0.1, 0.14, 1.457), v(-0.1, 0.14, 1.457), 0, -0.55),
    right: leg(v(0.09, PRONE_BASE.y, PRONE_BASE.z), v(0.1, 0.184, 1.029), v(0.1, 0.14, 1.457), v(0.1, 0.14, 1.457), 0, -0.55),
  },
  torso: TORSO,
  eyeY: 0,
  eyeZ: 0,
  framingPitch: 0,
  fovWiden: 0,
  footScale: 1,
  footSoleOffset: FOOT_SOLE_OFFSET,
};

function makeMaterials() {
  return {
    rash: new THREE.MeshBasicMaterial({ color: 0x3d7d89 }),
    shorts: new THREE.MeshBasicMaterial({ color: 0x2e5a64 }),
    skin: new THREE.MeshBasicMaterial({ color: 0xc98f6c }),
    hair: new THREE.MeshBasicMaterial({ color: 0x163038 }),
  };
}

function meshesOf(obj) {
  const out = [];
  obj.traverse((o) => {
    if (o.isMesh) out.push(o);
  });
  return out;
}

function worldVertices(mesh) {
  mesh.updateWorldMatrix(true, false);
  const pos = mesh.geometry.getAttribute("position");
  const out = [];
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    out.push(p.clone());
  }
  return out;
}

function worldBox(mesh) {
  const box = new THREE.Box3();
  for (const p of worldVertices(mesh)) box.expandByPoint(p);
  return box;
}

function groupBox(meshes) {
  const box = new THREE.Box3();
  for (const m of meshes) box.union(worldBox(m));
  return box;
}

function assertFiniteBody(body, label) {
  for (const m of meshesOf(body.group)) {
    for (const p of worldVertices(m)) {
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z), `${label}: non-finite vertex in ${m.name}`);
    }
  }
}

function axisY(mesh) {
  return new THREE.Vector3(0, 1, 0).applyQuaternion(mesh.quaternion).normalize();
}

function close(actual, expected, tol, msg) {
  assert.ok(Math.abs(actual - expected) <= tol, `${msg}: expected ${expected}, got ${actual} (tol ${tol})`);
}

function closeVec(actual, expected, tol, msg) {
  close(actual.x, expected.x, tol, `${msg}.x`);
  close(actual.y, expected.y, tol, `${msg}.y`);
  close(actual.z, expected.z, tol, `${msg}.z`);
}

function assertJointOverlaps(body, pose, label) {
  for (const side of ["left", "right"]) {
    const a = pose.legs[side];
    const g = body.legs[side];
    const thigh = g.getObjectByName("thigh");
    const knee = g.getObjectByName("knee");
    const shin = g.getObjectByName("shin");
    const foot = g.getObjectByName("foot");

    // Knee sphere centred on the knee anchor.
    closeVec(knee.position, a.knee, 1e-9, `${label} ${side} knee centre`);

    // Thigh runs from above the hip to past the knee (hem wraps the knee cap).
    const tAxis = axisY(thigh);
    const tEnd = thigh.position.clone().addScaledVector(tAxis, thigh.scale.y);
    const hemPast = tEnd.clone().sub(new THREE.Vector3(a.knee.x, a.knee.y, a.knee.z)).dot(tAxis);
    const hipBack = new THREE.Vector3(a.hip.x, a.hip.y, a.hip.z).sub(thigh.position).dot(tAxis);
    assert.ok(hemPast > 0.01, `${label} ${side}: thigh hem must reach past knee (${hemPast})`);
    assert.ok(hipBack > 0.005, `${label} ${side}: thigh must overlap hip upward (${hipBack})`);
    assert.ok(thigh.scale.y > Math.hypot(a.knee.x - a.hip.x, a.knee.y - a.hip.y, a.knee.z - a.hip.z), `${label} ${side}: thigh shorter than hip-knee`);

    // Shin starts above the knee and ends at the ankle.
    const sAxis = axisY(shin);
    const sStart = shin.position.clone();
    const sEnd = sStart.clone().addScaledVector(sAxis, shin.scale.y);
    const aboveKnee = new THREE.Vector3(a.knee.x, a.knee.y, a.knee.z).sub(sStart).dot(sAxis);
    assert.ok(aboveKnee > 0.015, `${label} ${side}: shin must overlap knee upward (${aboveKnee})`);
    closeVec(sEnd, a.ankle, 1e-6, `${label} ${side} shin end at ankle`);

    // Foot origin at foot anchor, Euler XYZ.
    closeVec(foot.position, a.foot, 1e-9, `${label} ${side} foot origin`);
  }

  // Shorts shell overlaps torso bottom and both thigh tops.
  const shorts = body.torso.getObjectByName("shorts-hips");
  const shortsBox = worldBox(shorts);
  const torsoBox = worldBox(body.torso.getObjectByName("torso"));
  close(shortsBox.max.y, Math.max(shortsBox.max.y, pose.spineBase.y + 0.08), 1e-9, `${label} shorts top covers pelvis`);
  assert.ok(shortsBox.min.y < pose.spineBase.y - 0.05, `${label}: shorts reach below spineBase (${shortsBox.min.y} vs ${pose.spineBase.y})`);
  assert.ok(shortsBox.intersectsBox(torsoBox), `${label}: shorts and torso bboxes overlap`);
  for (const side of ["left", "right"]) {
    const thighBox = worldBox(body.legs[side].getObjectByName("thigh"));
    assert.ok(shortsBox.intersectsBox(thighBox), `${label}: shorts and ${side} thigh overlap`);
    const hip = pose.legs[side].hip;
    assert.ok(thighBox.max.y >= hip.y - 0.02, `${label}: ${side} thigh reaches hip height`);
  }

  // Neck connects torso (spineTop/neckBase) to head.
  const neck = body.torso.getObjectByName("neck");
  const neckBox = worldBox(neck);
  const nAxis = axisY(neck);
  const nStart = neck.position.clone();
  const nEnd = nStart.clone().addScaledVector(nAxis, neck.scale.y);
  closeVec(nEnd, pose.neckTop, 0.03, `${label} neck reaches neckTop`);
  closeVec(nStart, pose.neckBase, 0.04, `${label} neck roots at neckBase`);
  const headMesh = body.head.getObjectByName("head");
  const headBox = worldBox(headMesh);
  // The head geometry's local bounding-box centre must be its origin (headCenter).
  headMesh.geometry.computeBoundingBox();
  const localCenter = headMesh.geometry.boundingBox.getCenter(new THREE.Vector3());
  closeVec(localCenter, v(0, 0, 0), 1e-6, `${label} head geometry centred on its origin`);
  const headCenterWorld = localCenter.clone().applyMatrix4(headMesh.matrixWorld);
  closeVec(headCenterWorld, pose.headCenter, 1e-6, `${label} head mesh centred at headCenter`);
  assert.ok(neckBox.intersectsBox(headBox), `${label}: neck overlaps head`);
  assert.ok(neckBox.intersectsBox(torsoBox), `${label}: neck overlaps torso`);
  const torsoMesh = body.torso.getObjectByName("torso");
  const tAxis = axisY(torsoMesh);
  closeVec(torsoMesh.position.clone().addScaledVector(tAxis, torsoMesh.scale.y * TORSO_LEN), pose.spineTop, 1e-6, `${label} torso top at spineTop`);
  closeVec(torsoMesh.position, pose.spineBase, 1e-9, `${label} torso base at spineBase`);

  // Shoulder caps centred on the shoulder anchors and covering arm roots.
  for (const side of ["left", "right"]) {
    const cap = body.torso.getObjectByName(`shoulder-cap-${side}`);
    closeVec(cap.position, pose.shoulders[side], 1e-9, `${label} ${side} shoulder cap centre`);
    const capBox = worldBox(cap);
    assert.ok(capBox.containsPoint(new THREE.Vector3(pose.shoulders[side].x, pose.shoulders[side].y, pose.shoulders[side].z)), `${label} ${side} cap contains shoulder anchor`);
    const size = capBox.getSize(new THREE.Vector3());
    assert.ok(size.x > 0.09 && size.y > 0.09 && size.z > 0.09, `${label} ${side} cap large enough to hide arm root`);
  }
}

test("fixtures use real human proportions", () => {
  close(HUMAN.height, 1.78, 1e-9, "HUMAN.height");
  for (const pose of [UPRIGHT, CROUCH, PRONE]) {
    const l = pose.legs.left;
    close(Math.hypot(l.knee.x - l.hip.x, l.knee.y - l.hip.y, l.knee.z - l.hip.z), HUMAN.thigh, 0.006, "fixture thigh");
    close(Math.hypot(l.ankle.x - l.knee.x, l.ankle.y - l.knee.y, l.ankle.z - l.knee.z), HUMAN.shin, 0.006, "fixture shin");
  }
  close(Math.hypot(PRONE.legs.left.knee.x - PRONE.legs.left.hip.x, PRONE.legs.left.knee.y - PRONE.legs.left.hip.y, PRONE.legs.left.knee.z - PRONE.legs.left.hip.z), HUMAN.thigh, 0.01, "prone thigh");
});

test("createHumanBody: structure, budget, materials untouched", () => {
  const mats = makeMaterials();
  const body = createHumanBody({ materials: mats });
  assert.ok(body.group instanceof THREE.Group);
  assert.ok(body.head instanceof THREE.Group && body.torso instanceof THREE.Group);
  assert.ok(body.legs.left instanceof THREE.Group && body.legs.right instanceof THREE.Group);
  assert.equal(body.group.children.length, 4);

  for (const name of ["torso", "shorts-hips", "neck", "shoulder-cap-left", "shoulder-cap-right"]) {
    assert.ok(body.torso.getObjectByName(name), `torso has ${name}`);
  }
  for (const name of ["head", "hair"]) assert.ok(body.head.getObjectByName(name), `head has ${name}`);
  for (const side of ["left", "right"]) {
    for (const name of ["thigh", "knee", "shin", "foot"]) {
      assert.ok(body.legs[side].getObjectByName(name), `${side} leg has ${name}`);
    }
  }

  assert.ok(body.stats.triangles >= 1500 && body.stats.triangles <= 4000, `triangle budget: ${body.stats.triangles}`);
  assert.ok(body.stats.vertices >= 800 && body.stats.vertices <= 3000, `vertex budget: ${body.stats.vertices}`);
  let tris = 0;
  let verts = 0;
  for (const m of meshesOf(body.group)) {
    const pos = m.geometry.getAttribute("position");
    verts += pos.count;
    tris += m.geometry.getIndex() ? m.geometry.getIndex().count / 3 : pos.count / 3;
    assert.ok(m.material === mats.rash || m.material === mats.shorts || m.material === mats.skin || m.material === mats.hair, `mesh ${m.name} uses a passed material`);
  }
  assert.equal(Math.round(tris), body.stats.triangles);
  assert.equal(verts, body.stats.vertices);

  // Passed materials must not be mutated by construction.
  for (const mat of Object.values(mats)) {
    assert.equal(mat.opacity, 1);
    assert.equal(mat.transparent, false);
  }

  // Hair material is optional; fallback is created internally.
  const noHair = { rash: mats.rash, shorts: mats.shorts, skin: mats.skin };
  const b2 = createHumanBody({ materials: noHair });
  const hairMesh = b2.head.getObjectByName("hair");
  assert.ok(hairMesh.material && hairMesh.material !== mats.rash);
  assert.equal(b2.stats.triangles, body.stats.triangles);
});

test("upright pose: bounding box, soles, proportions, no NaN", () => {
  const body = createHumanBody({ materials: makeMaterials() });
  body.setPose(UPRIGHT);
  body.group.updateMatrixWorld(true);
  assertFiniteBody(body, "upright");

  const box = groupBox(meshesOf(body.group));
  close(box.max.y, 1.78, 0.02, "upright head top");
  close(box.min.y, 0, 0.001, "upright soles");
  // Nothing dips below the sole plane by more than 1 mm.
  for (const m of meshesOf(body.group)) {
    for (const p of worldVertices(m)) assert.ok(p.y >= -0.001, `${m.name} vertex below sole: ${p.y}`);
  }
  // Head mesh spans the 0.23 m head exactly, crown at 1.78.
  const headBox = worldBox(body.head.getObjectByName("head"));
  close(headBox.min.y, 1.55, 1e-3, "head bottom");
  close(headBox.max.y, 1.78, 1e-3, "head crown");
  // Torso spans hip -> shoulder line (spineBase .. spineTop).
  const torsoBox = worldBox(body.torso.getObjectByName("torso"));
  close(torsoBox.min.y, 0.955, 1e-3, "torso bottom at spineBase");
  close(torsoBox.max.y, 1.465, 1e-3, "torso top at spineTop");
  close(torsoBox.getSize(new THREE.Vector3()).x, 0.416, 0.01, "shoulder-line torso width ~0.42");

  // Foot proportions: length 0.265, width 0.095, sole at 0, origin at foot anchor.
  for (const side of ["left", "right"]) {
    const foot = body.legs[side].getObjectByName("foot");
    const fb = worldBox(foot);
    const size = fb.getSize(new THREE.Vector3());
    close(size.z, HUMAN.footLength, 1e-3, `${side} foot length`);
    close(size.x, HUMAN.footWidth, 1e-3, `${side} foot width`);
    close(fb.min.y, 0, 1e-4, `${side} foot sole`);
    const ankle = UPRIGHT.legs[side].ankle;
    close(foot.position.y, ankle.y, 1e-9, `${side} foot origin y`);
    // Toes point forward (-z), heel behind the anchor.
    close(fb.min.z, ankle.z - 0.185, 1e-3, `${side} toe tip`);
    close(fb.max.z, ankle.z + 0.08, 1e-3, `${side} heel back`);
  }

  assertJointOverlaps(body, UPRIGHT, "upright");

  // Ground truth against the leg anchors themselves.
  for (const side of ["left", "right"]) {
    const a = UPRIGHT.legs[side];
    const g = body.legs[side];
    const thigh = g.getObjectByName("thigh");
    const shin = g.getObjectByName("shin");
    assert.ok(Math.abs(thigh.scale.y - (HUMAN.thigh + 0.03 + 0.015)) < 1e-6, "thigh covers hip->knee + overlaps");
    assert.ok(Math.abs(shin.scale.y - (HUMAN.shin + 0.02)) < 1e-6, "shin covers knee->ankle + knee overlap");
    // Still anchored at the real joints.
    const tEnd = thigh.position.clone().addScaledVector(axisY(thigh), thigh.scale.y);
    close(tEnd.y, a.knee.y - 0.015, 1e-6, `${side} thigh end below knee`);
    closeVec(shin.position.clone().addScaledVector(axisY(shin), shin.scale.y), a.ankle, 1e-6, `${side} shin reaches ankle`);
  }
});

test("setShowHead(false) hides the head group, setShowHead(true) restores it", () => {
  const body = createHumanBody({ materials: makeMaterials() });
  body.setPose(UPRIGHT);
  body.setShowHead(false);
  assert.equal(body.head.visible, false);
  body.group.updateMatrixWorld(true);
  const withoutHead = groupBox(meshesOf(body.torso).concat(meshesOf(body.legs.left), meshesOf(body.legs.right)));
  close(withoutHead.max.y, UPRIGHT.neckTop.y + 0.025, 1e-3, "without head, top is the neck stub reaching into where the skull sits");
  assert.ok(withoutHead.max.y < UPRIGHT.headCenter.y, "neck stub stays below head centre");
  body.setShowHead(true);
  assert.equal(body.head.visible, true);
});

test("setPose drives every segment from the pose anchors (no stale transforms)", () => {
  const body = createHumanBody({ materials: makeMaterials() });
  const poses = [UPRIGHT, CROUCH, PRONE, UPRIGHT];

  for (const pose of poses) {
    body.setPose(pose);
    body.group.updateMatrixWorld(true);
    assertFiniteBody(body, "pose loop");

    // Head group at headCenter and oriented by headUp/headForward.
    closeVec(body.head.position, pose.headCenter, 1e-9, "head group position");
    const localFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(body.head.quaternion);
    const localUp = new THREE.Vector3(0, 1, 0).applyQuaternion(body.head.quaternion);
    closeVec(localFwd, pose.headForward, 1e-6, "head forward");
    closeVec(localUp, pose.headUp, 1e-6, "head up");

    // Torso frame.
    const torsoMesh = body.torso.getObjectByName("torso");
    closeVec(torsoMesh.position, pose.spineBase, 1e-9, "torso base");
    closeVec(new THREE.Vector3(0, 1, 0).applyQuaternion(torsoMesh.quaternion), pose.spineUp, 1e-6, "torso up");
    closeVec(new THREE.Vector3(0, 0, -1).applyQuaternion(torsoMesh.quaternion), pose.torsoForward, 1e-6, "torso forward");
    closeVec(new THREE.Vector3(1, 0, 0).applyQuaternion(torsoMesh.quaternion), pose.torsoRight, 1e-6, "torso right");
    closeVec(torsoMesh.position.clone().addScaledVector(axisY(torsoMesh), torsoMesh.scale.y * TORSO_LEN), pose.spineTop, 1e-6, "torso top reaches spineTop");

    assertJointOverlaps(body, pose, "pose loop");

    // Foot orientation follows Euler XYZ (Rx pitch * Ry yaw).
    for (const side of ["left", "right"]) {
      const a = pose.legs[side];
      const foot = body.legs[side].getObjectByName("foot");
      const expected = new THREE.Quaternion().setFromEuler(new THREE.Euler(a.footPitch, a.footYaw, 0, "XYZ"));
      close(foot.quaternion.angleTo(expected), 0, 1e-9, `${side} foot quaternion`);
    }
  }
});

test("standing on deck: foot soles land on deck, crouch leans with the spine", () => {
  const body = createHumanBody({ materials: makeMaterials() });
  body.setPose(CROUCH);
  body.group.updateMatrixWorld(true);
  for (const side of ["left", "right"]) {
    const fb = worldBox(body.legs[side].getObjectByName("foot"));
    close(fb.min.y, DECK, 1e-3, `${side} crouch sole on deck`);
  }
  const box = groupBox(meshesOf(body.group));
  close(box.min.y, DECK, 1e-3, "crouch nothing below deck");
  const headMesh = body.head.getObjectByName("head");
  headMesh.geometry.computeBoundingBox();
  const localCenter = headMesh.geometry.boundingBox.getCenter(new THREE.Vector3());
  closeVec(localCenter.clone().applyMatrix4(headMesh.matrixWorld), CROUCH.headCenter, 1e-6, "crouch head centre");
  // Body stays on the board (no wild excursions from the anchors).
  assert.ok(box.min.z > -0.35 && box.max.z < 0.9, `crouch z extent ${box.min.z}..${box.max.z}`);
  assertJointOverlaps(body, CROUCH, "crouch");
});

test("prone on deck: torso lies belly-down, legs trail over the tail, joints stay connected", () => {
  const body = createHumanBody({ materials: makeMaterials() });
  body.setPose(PRONE);
  body.group.updateMatrixWorld(true);
  assertJointOverlaps(body, PRONE, "prone");

  // Belly side (local -Z of torso = forward) points down toward the deck.
  const torsoMesh = body.torso.getObjectByName("torso");
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(torsoMesh.quaternion);
  assert.ok(fwd.y < -0.95, `prone torso belly faces deck (forward.y=${fwd.y})`);
  const torsoBox = worldBox(torsoMesh);
  assert.ok(torsoBox.min.y > DECK - 0.02, `prone torso stays above deck (min y ${torsoBox.min.y})`);
  const headBox = worldBox(body.head.getObjectByName("head"));
  assert.ok(headBox.min.y > DECK - 0.02, `prone head stays above deck (min y ${headBox.min.y})`);
  // Thighs/hips lie on the deck.
  for (const side of ["left", "right"]) {
    const thighBox = worldBox(body.legs[side].getObjectByName("thigh"));
    assert.ok(thighBox.min.y > DECK - 0.02 && thighBox.min.y < DECK + 0.03, `${side} thigh rests on deck (min y ${thighBox.min.y})`);
    assert.ok(thighBox.max.z > PRONE.legs[side].hip.z + 0.3, `${side} thigh trails toward tail`);
  }
  // Foot sole follows Rx(pitch) * Ry(yaw) of local (0, -sole, 0) from the foot anchor.
  const foot = body.legs.left.getObjectByName("foot");
  const soleLocal = new THREE.Vector3(0, -FOOT_SOLE_OFFSET, 0);
  const soleWorld = soleLocal.clone().applyQuaternion(foot.quaternion).multiply(foot.scale).add(foot.position);
  // Rx(-0.55) on (0, -sole, 0): y = -sole*cos(0.55), z = +sole*sin(0.55) (heel-under sole rotates back).
  closeVec(soleWorld, new THREE.Vector3(PRONE.legs.left.foot.x, PRONE.legs.left.foot.y - FOOT_SOLE_OFFSET * Math.cos(0.55), PRONE.legs.left.foot.z + FOOT_SOLE_OFFSET * Math.sin(0.55)), 1e-6, "prone sole point");
});

test("setPose actually moves the body between upright, crouch and prone", () => {
  const body = createHumanBody({ materials: makeMaterials() });
  body.setPose(UPRIGHT);
  const uprightHead = body.head.position.clone();
  const uprightTorso = body.torso.getObjectByName("torso").quaternion.clone();
  const uprightFoot = body.legs.left.getObjectByName("foot").position.clone();
  body.setPose(PRONE);
  assert.ok(body.head.position.distanceTo(uprightHead) > 1.0, "head moved far between upright and prone");
  assert.ok(body.torso.getObjectByName("torso").quaternion.angleTo(uprightTorso) > 1.0, "torso rotated between upright and prone");
  assert.ok(body.legs.left.getObjectByName("foot").position.distanceTo(uprightFoot) > 1.0, "foot moved between upright and prone");
  body.setPose(UPRIGHT);
  closeVec(body.head.position, uprightHead, 1e-9, "head returned to upright");
  close(body.legs.left.getObjectByName("foot").quaternion.angleTo(new THREE.Quaternion()), 0, 1e-9, "foot back to flat");
});

test("footScale / footSoleOffset and setOpacity behave", () => {
  const mats = makeMaterials();
  const body = createHumanBody({ materials: mats });
  const scl = 0.86;
  const pose = {
    ...UPRIGHT,
    footScale: scl,
    footSoleOffset: FOOT_SOLE_OFFSET * scl,
    legs: {
      left: { ...UPRIGHT.legs.left, foot: v(-0.09, FOOT_SOLE_OFFSET * scl, 0) },
      right: { ...UPRIGHT.legs.right, foot: v(0.09, FOOT_SOLE_OFFSET * scl, 0) },
    },
  };
  body.setPose(pose);
  body.group.updateMatrixWorld(true);
  const fb = worldBox(body.legs.left.getObjectByName("foot"));
  close(fb.min.y, 0, 1e-4, "scaled sole at y=0");
  close(fb.getSize(new THREE.Vector3()).z, HUMAN.footLength * 0.86, 1e-3, "scaled foot length");

  body.setOpacity(0.4);
  for (const mat of Object.values(mats)) {
    close(mat.opacity, 0.4, 1e-9, "opacity applied");
    assert.equal(mat.transparent, true);
  }
  body.setOpacity(1);
  for (const mat of Object.values(mats)) close(mat.opacity, 1, 1e-9, "opacity restored");
});

test("creation + pose updates stay fast", () => {
  const t0 = performance.now();
  const body = createHumanBody({ materials: makeMaterials() });
  for (let i = 0; i < 60; i++) {
    body.setPose([UPRIGHT, CROUCH, PRONE][i % 3]);
    body.group.updateMatrixWorld(true);
  }
  const dt = performance.now() - t0;
  assert.ok(dt < 1000, `60 pose updates took ${dt.toFixed(1)} ms`);
});
