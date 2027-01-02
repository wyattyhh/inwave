import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import * as THREE from "three";
import {
  createArm,
  bindArm,
  poseArmAndHand,
  sampleArmCycle,
  OUTLINE_WIDTH,
  ARM_SCALE,
  HAND_SCALE,
} from "../src/arms.ts";
import {
  ARM_BONE_COUNT,
  ARM_HEADS,
  ARM_HAND_Z,
  ARM_INDEX_COUNT,
  ARM_TAILS,
  ARM_VERTEX_COUNT,
} from "../src/arm-mesh-data.ts";
import { HUMAN, proneBodyPose } from "../src/body-pose.ts";

// Rest skeleton in the scaled rest space of src/arms.ts: ARM_SCALE on all
// bones, and hand/finger bones (index >= 2) compressed about the wrist by
// HAND_SCALE so the hand matches HUMAN.handLength.
const RAW_WRIST_REST = new THREE.Vector3(
  ARM_HEADS[6] * ARM_SCALE,
  ARM_HEADS[7] * ARM_SCALE,
  ARM_HEADS[8] * ARM_SCALE,
);
function restPoint(flat, i) {
  const p = new THREE.Vector3(flat[i * 3], flat[i * 3 + 1], flat[i * 3 + 2]).multiplyScalar(ARM_SCALE);
  if (i >= 2) p.sub(RAW_WRIST_REST).multiplyScalar(HAND_SCALE).add(RAW_WRIST_REST);
  return p;
}
const REST_HEAD = (i) => restPoint(ARM_HEADS, i);
const REST_TAIL = (i) => restPoint(ARM_TAILS, i);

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

test("embedded MakeHuman arm asset is low-poly, valid, and well under 80KB gzip", async () => {
  const [rigSrc, dataSrc] = await Promise.all([
    readFile("src/arms.ts"),
    readFile("src/arm-mesh-data.ts"),
  ]);
  const totalAddedGzip = gzipSync(rigSrc, { level: 9 }).length + gzipSync(dataSrc, { level: 9 }).length;
  assert.ok(totalAddedGzip <= 80 * 1024, `arm code + geometry gzip ${totalAddedGzip} exceeds 80KB`);
  assert.ok(ARM_VERTEX_COUNT <= 900 && ARM_INDEX_COUNT / 3 <= 1600);

  const rig = createArm(1, new THREE.MeshBasicMaterial());
  assert.equal(rig.bones.length, ARM_BONE_COUNT);
  // Exact plane clipping adds ~38 shared cuff-ring vertices (<= 96) and
  // splits crossing triangles (<= 256 extra indices).
  const vc = rig.mesh.geometry.attributes.position.count;
  const ic = rig.mesh.geometry.index.count;
  assert.ok(vc >= ARM_VERTEX_COUNT && vc <= ARM_VERTEX_COUNT + 96, `clipped vertex count ${vc}`);
  assert.ok(ic >= ARM_INDEX_COUNT && ic <= ARM_INDEX_COUNT + 256, `clipped index count ${ic}`);
  assert.equal(rig.mesh.isSkinnedMesh, true);
  const si = rig.mesh.geometry.attributes.skinIndex.array;
  const sw = rig.mesh.geometry.attributes.skinWeight.array;
  for (let i = 0; i < ARM_VERTEX_COUNT; i++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) {
      const idx = si[i * 4 + k];
      assert.ok(idx >= 0 && idx < ARM_BONE_COUNT);
      sum += sw[i * 4 + k] / 255;
    }
    assert.ok(Math.abs(sum - 1) < 0.005, `vertex ${i} normalized weights sum ${sum}`);
  }
});

test("MakeHuman arm is scaled to the 1.78 m skeleton: upper/fore = HUMAN, hand = HUMAN.handLength", () => {
  assert.equal(ARM_SCALE, HUMAN.armScale);
  assert.ok(Math.abs(ARM_SCALE - 1.065) < 1e-12, `armScale ${ARM_SCALE}`);
  // Rest skeleton: upper arm and forearm match HUMAN's actual scaled values.
  const lUpper = REST_HEAD(0).distanceTo(REST_HEAD(1));
  const lFore = REST_HEAD(1).distanceTo(REST_HEAD(2));
  assert.ok(Math.abs(lUpper - HUMAN.upperArm) < 2e-4, `upper arm ${lUpper.toFixed(5)} vs HUMAN.upperArm ${HUMAN.upperArm.toFixed(5)}`);
  assert.ok(Math.abs(lFore - HUMAN.foreArm) < 2e-4, `forearm ${lFore.toFixed(5)} vs HUMAN.foreArm ${HUMAN.foreArm.toFixed(5)}`);
  assert.ok(Math.abs(lUpper + lFore - 0.5898) < 5e-4, `arm length ${(lUpper + lFore).toFixed(4)} vs 0.5898`);
  assert.ok(Math.abs(lUpper - 0.2777 * 1.065) < 5e-4, "raw MakeHuman upper 0.2777 x 1.065");
  assert.ok(Math.abs(lFore - 0.2761 * 1.065) < 5e-4, "raw MakeHuman fore 0.2761 x 1.065");
  // Uniform 1.065 on the MakeHuman hand would give wrist -> middle fingertip
  // 0.2297 m (21 % over the real 0.19 m hand); HAND_SCALE compresses the hand
  // about the wrist so the final hand is exactly HUMAN.handLength = 0.19 m.
  const rawScaledWrist = new THREE.Vector3(ARM_HEADS[6], ARM_HEADS[7], ARM_HEADS[8]).multiplyScalar(ARM_SCALE);
  const rawScaledTip = new THREE.Vector3(ARM_TAILS[33], ARM_TAILS[34], ARM_TAILS[35]).multiplyScalar(ARM_SCALE);
  const scaledMakeHumanHand = rawScaledWrist.distanceTo(rawScaledTip);
  assert.ok(Math.abs(scaledMakeHumanHand - 0.2297) < 3e-4, `scaled MakeHuman hand ${scaledMakeHumanHand.toFixed(4)}`);
  assert.ok(Math.abs(HAND_SCALE - 0.19 / scaledMakeHumanHand) < 1e-12, `HAND_SCALE ${HAND_SCALE}`);
  assert.ok(HAND_SCALE > 0.82 && HAND_SCALE < 0.84, `HAND_SCALE ${HAND_SCALE.toFixed(4)}`);
  const handLen = REST_HEAD(2).distanceTo(REST_TAIL(11));
  assert.ok(Math.abs(handLen - HUMAN.handLength) < 2e-4, `wrist -> middle fingertip ${handLen.toFixed(4)} vs HUMAN.handLength ${HUMAN.handLength}`);
  // Every finger bone keeps exact phalanx lengths of the compressed rest mesh.
  for (let f = 0; f < 5; f++) {
    for (let j = 0; j < 3; j++) {
      const bi = 3 + f * 3 + j;
      const len = REST_HEAD(bi).distanceTo(REST_TAIL(bi));
      assert.ok(len > 0.012 && len < 0.045, `finger ${f} bone ${j} length ${len.toFixed(4)}`);
    }
  }
});

test("stroke keeps exact bone lengths, connected joints, and clean left/right mirror", () => {
  const { boardGroup, left, right } = makeRigPair();
  const params = new Array(10).fill(0);
  const waterY = () => 0;
  const lUpper = REST_HEAD(0).distanceTo(REST_HEAD(1));
  const lFore = REST_HEAD(1).distanceTo(REST_HEAD(2));

  for (let i = 0; i < 120; i++) {
    const u = i / 120;
    sampleArmCycle(u, 1, params);
    poseArmAndHand(right, params, 0.2, 1, 0, 0, waterY, 1 / 60, boardGroup);
    poseArmAndHand(left, params, -0.2, 1, 0, 0, waterY, 1 / 60, boardGroup);

    for (const rig of [left, right]) {
      const b = rig.bones;
      const localHead = (idx) => {
        const p = REST_HEAD(idx);
        p.x *= rig.side;
        return p;
      };
      const sU = localHead(0).applyMatrix4(b[0].matrix);
      const eU = localHead(1).applyMatrix4(b[0].matrix);
      const eF = localHead(1).applyMatrix4(b[1].matrix);
      const wF = localHead(2).applyMatrix4(b[1].matrix);
      const wH = localHead(2).applyMatrix4(b[2].matrix);
      assert.ok(Math.abs(sU.distanceTo(eU) - lUpper) < 1e-5);
      assert.ok(Math.abs(eF.distanceTo(wF) - lFore) < 1e-5);
      assert.ok(eU.distanceTo(eF) < 1e-6, `elbow disconnect ${eU.distanceTo(eF)}`);
      assert.ok(wF.distanceTo(wH) < 1e-6, `wrist disconnect ${wF.distanceTo(wH)}`);
      for (let f = 0; f < 5; f++) {
        for (let j = 1; j < 3; j++) {
          const bi = 3 + f * 3 + j;
          const parentTail = localHead(bi).applyMatrix4(b[bi - 1].matrix);
          const childHead = localHead(bi).applyMatrix4(b[bi].matrix);
          assert.ok(parentTail.distanceTo(childHead) < 1e-5, `finger ${f} phalanx gap`);
        }
      }
      for (const bone of b) {
        assert.ok(Math.abs(bone.matrix.determinant() - 1) < 1e-6, "bone matrix must stay proper rigid");
      }
    }

    for (let k = 0; k < 4; k++) {
      const r = right.fingerTipLocal[k];
      const l = left.fingerTipLocal[k];
      assert.ok(Math.abs(r.x + l.x) < 1e-8 && Math.abs(r.y - l.y) < 1e-8 && Math.abs(r.z - l.z) < 1e-8);
    }
  }
});

test("hands enter water in pull phase with foam and stay dry in aerial recovery", () => {
  const { boardGroup, right } = makeRigPair();
  const params = new Array(10).fill(0);
  const waterY = () => 0;

  // Catch: fingertips pierce ahead of the wrist.
  for (let u = 0.0; u <= 0.06; u += 0.03) {
    sampleArmCycle(u, 1, params);
    poseArmAndHand(right, params, 0, 1, 0, 0, waterY, 1 / 60, boardGroup);
    assert.ok(Math.min(...right.fingerTipWorld.map((v) => v.y)) < -0.02, `fingertips must pierce at catch u=${u}`);
  }

  // Pull: open hand works at the waterline — palm/knuckle ridge visible above/at the
  // surface while all four non-thumb fingertips are submerged with strong boil foam.
  for (let u = 0.04; u <= 0.32; u += 0.02) {
    sampleArmCycle(u, 1, params);
    poseArmAndHand(right, params, 0, 1, 0, 0, waterY, 1 / 60, boardGroup);
    assert.ok(right.palmCenterWorld.y > waterY(right.palmCenterWorld.x, right.palmCenterWorld.z), `palm must stay visible at surface in pull u=${u.toFixed(2)}`);
    // Every fingertip below the surface (pinky sits naturally higher on a fanned hand),
    // with at least the three main fingers submerged deeper than 2.5 cm.
    assert.ok(right.fingerTipWorld.every((v) => v.y < -0.003), `all fingertips must be submerged at pull u=${u.toFixed(2)}`);
    const deepTips = right.fingerTipWorld.filter((v) => v.y < -0.02).length;
    assert.ok(deepTips >= 3, `expected >=3 fingertips deeply submerged at u=${u}, got ${deepTips}`);
    assert.ok(right.palmFoam.strength > 0.6, `palm boil inactive in pull at u=${u} (${right.palmFoam.strength})`);
  }

  for (let u = 0.48; u <= 0.78; u += 0.03) {
    sampleArmCycle(u, 1, params);
    poseArmAndHand(right, params, 0, 1, 0, 0, waterY, 1 / 60, boardGroup);
    for (const tip of right.fingerTipWorld) {
      assert.ok(tip.y > waterY(tip.x, tip.z) + 0.025, `fingertip not clear of water in recovery u=${u} (${tip.y})`);
    }
  }

  // Idle / lineup rest blend (paddleBlend = 0): hands rest ON the water per
  // the owner's prone-body brief — fingertips kiss or lightly pierce the
  // surface (meniscus foam contact) but stay shallow, palm kept dry.
  for (let u = 0; u < 1; u += 0.1) {
    sampleArmCycle(u, 0, params);
    poseArmAndHand(right, params, 0, 1, 0, 0, waterY, 1 / 60, boardGroup);
    assert.ok(right.palmCenterWorld.y > waterY(right.palmCenterWorld.x, right.palmCenterWorld.z), `rest palm stays dry above the surface (${right.palmCenterWorld.y})`);
    for (const tip of right.fingerTipWorld) {
      // Test rig uses waterRef 0; in-scene the smoothed waterline reference
      // rides ~+0.02 higher, so this bounds the gentle rest pierce.
      assert.ok(tip.y > waterY(tip.x, tip.z) - 0.045, `rest fingertips stay shallow at the surface (${tip.y})`);
    }
  }

  // Continuity: dense phase sampling never teleports wrist or fingertips.
  sampleArmCycle(0, 1, params);
  poseArmAndHand(right, params, 0, 1, 0, 0, waterY, 1 / 60, boardGroup);
  const prevW = right.wristWorld.clone();
  const prevTip = right.fingerTipWorld[1].clone();
  for (let i = 1; i <= 240; i++) {
    sampleArmCycle(i / 240, 1, params);
    poseArmAndHand(right, params, 0, 1, 0, 0, waterY, 1 / 240, boardGroup);
    assert.ok(right.wristWorld.distanceTo(prevW) < 0.02, "wrist step discontinuity");
    assert.ok(right.fingerTipWorld[1].distanceTo(prevTip) < 0.03, "fingertip step discontinuity");
    prevW.copy(right.wristWorld);
    prevTip.copy(right.fingerTipWorld[1]);
  }
});

test("sleeve/skin cuff is one exact planar ring, never a jagged sawtooth", () => {
  const elbow = REST_HEAD(1);
  const wrist = REST_HEAD(2);
  const foreLen = elbow.distanceTo(wrist);
  const cut = foreLen * 1.02;
  for (const side of [-1, 1]) {
    const rig = createArm(side, new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial());
    const g = rig.mesh.geometry;
    const pos = g.attributes.position;
    const idx = g.index.array;
    const dir = wrist.clone().sub(elbow).normalize();
    const e = elbow.clone();
    if (side < 0) { dir.x *= -1; e.x *= -1; }
    const dist = (i) => {
      const x = pos.getX(i) - e.x;
      const y = pos.getY(i) - e.y;
      const z = pos.getZ(i) - e.z;
      return x * dir.x + y * dir.y + z * dir.z - cut;
    };
    const [sleeve, skin] = g.groups;
    assert.equal(sleeve.materialIndex, 0);
    assert.equal(skin.materialIndex, 1);
    const sleeveVerts = new Set();
    const skinVerts = new Set();
    for (let i = sleeve.start; i < sleeve.start + sleeve.count; i++) sleeveVerts.add(idx[i]);
    for (let i = skin.start; i < skin.start + skin.count; i++) skinVerts.add(idx[i]);
    const boundary = [...sleeveVerts].filter((v) => skinVerts.has(v));
    assert.ok(boundary.length >= 24, `cuff ring too coarse: ${boundary.length} shared verts`);
    for (const v of boundary) {
      assert.ok(Math.abs(dist(v)) < 1e-4, `cuff vertex ${v} off plane by ${dist(v)} m`);
    }
    // No triangle may straddle the cut: every emitted triangle lies wholly
    // on one side, with boundary verts exactly on the plane (tolerance 1e-4).
    for (let i = 0; i < idx.length; i += 3) {
      const d = [dist(idx[i]), dist(idx[i + 1]), dist(idx[i + 2])];
      assert.ok(Math.min(...d) >= -1e-4 || Math.max(...d) <= 1e-4, `triangle ${i / 3} straddles cuff`);
    }
  }
});

// First-person GoPro at the authoritative skeleton eye (body-pose.ts), aimed
// along the posed head (headForward, 0.22 rad below the horizon). The lens
// FOVs are the wide GoPro framing the new 1.78 m eye anchor needs: the eye
// sits at z -0.519 near the nose and the rest hands flank the rails at ~38 deg
// azimuth / ~30 deg below the eye (measured minimum for all hand vertices
// within 92 % NDC: 53.4 deg landscape, 122.9 deg portrait).
function proneGoproCamera(fov, aspect, w, h) {
  const pose = proneBodyPose(false, 0);
  const eye = new THREE.Vector3(pose.eye.x, pose.eye.y, pose.eye.z);
  const aim = new THREE.Vector3(pose.headForward.x, pose.headForward.y, pose.headForward.z).normalize();
  const camera = new THREE.PerspectiveCamera(fov, aspect, 0.05, 1100);
  camera.position.copy(eye);
  camera.lookAt(eye.clone().add(aim));
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return { camera, eye };
}

test("prone rest hand lies palm-down on the deck with four readable, relaxed fingers", () => {
  const { boardGroup, right } = makeRigPair();
  const params = new Array(10).fill(0);
  sampleArmCycle(0, 0, params);
  poseArmAndHand(right, params, 0, 1, 0, 0, () => 0, 1 / 60, boardGroup, 0);

  const { camera } = proneGoproCamera(68, 16 / 9, 1280, 720);
  boardGroup.updateMatrixWorld(true);
  const scr = (v) => {
    const p = v.clone().project(camera);
    return [(p.x * 0.5 + 0.5) * 1280, (-p.y * 0.5 + 0.5) * 720];
  };
  const q = new THREE.Quaternion();
  right.bones[2].matrix.decompose(new THREE.Vector3(), q, new THREE.Vector3());
  const dorsal = new THREE.Vector3(ARM_HAND_Z[0], ARM_HAND_Z[1], ARM_HAND_Z[2])
    .applyQuaternion(q).normalize();
  const toCam = camera.position.clone().sub(right.wristWorld).normalize();
  const dorsalVis = dorsal.dot(toCam);
  // Palm-down rest hand seen from above/behind: the back of the hand faces
  // the eye obliquely (0.553 measured with the skeleton eye 0.254 m from the
  // wrist; the old eye was farther back at z -0.04). Under 0.40 means it
  // rolled palm-out or edge-on and reads as a flat blade.
  assert.ok(dorsalVis > 0.40, `dorsal hand barely faces camera (${dorsalVis.toFixed(3)})`);

  // The four fingertips are the part of the hand the player reads, so they
  // must resolve as four separate digits: not merged, and not splayed like a
  // starfish. Compare adjacent fingertip separation to the hand's own
  // projected width so the ratio is resolution-independent (measured ~0.34).
  const tips = right.fingerTipWorld.map(scr);
  let minSep = Infinity;
  for (let f = 0; f < 3; f++) {
    minSep = Math.min(minSep, Math.hypot(tips[f + 1][0] - tips[f][0], tips[f + 1][1] - tips[f][1]));
  }
  const knuckles = [];
  for (let f = 0; f < 4; f++) {
    const bi = 6 + f * 3;
    knuckles.push(scr(REST_HEAD(bi).applyMatrix4(right.bones[bi].matrix).applyMatrix4(boardGroup.matrixWorld)));
  }
  const all = [...tips, ...knuckles];
  const x0 = Math.min(...all.map((p) => p[0]));
  const x1 = Math.max(...all.map((p) => p[0]));
  const y0 = Math.min(...all.map((p) => p[1]));
  const y1 = Math.max(...all.map((p) => p[1]));
  assert.ok(x1 - x0 > 40, `hand reads as a speck (${(x1 - x0).toFixed(1)} px wide)`);
  const fingerRatio = minSep / (x1 - x0);
  assert.ok(minSep > 12 && fingerRatio > 0.16, `fingers merge in first-person view (${minSep.toFixed(1)} px apart, ratio ${fingerRatio.toFixed(2)})`);
  assert.ok(fingerRatio < 0.48, `fingers splay apart like a starfish (${minSep.toFixed(1)} px apart, ratio ${fingerRatio.toFixed(2)})`);

  // The hand must stay inside the frame with a margin: fingertips and
  // knuckles visible, lower palm allowed to run into the bottom edge.
  assert.ok(x0 > 24 && x1 < 1256 && y0 > 24 && y1 < 696, `hand clipped by the frame (${x0.toFixed(0)}-${x1.toFixed(0)}, ${y0.toFixed(0)}-${y1.toFixed(0)})`);
});

test("prone rest hands keep readable digits and outline-safe finger gaps in both cameras", () => {
  // GoPro framing at the skeleton eye along headForward: landscape 68 deg /
  // portrait 126 deg (see proneGoproCamera). The A-deck rest hand lies
  // palm-down on the deck with fingers pointing forward, so it is viewed
  // obliquely from above/behind; it must still resolve as a hand with four
  // separated digits instead of collapsing into a mitten or being welded
  // together by the dark outline.
  const cases = [
    { name: "landscape", fov: 68, aspect: 16 / 9, w: 1280, h: 720 },
    { name: "portrait", fov: 126, aspect: 390 / 844, w: 390, h: 844 },
  ];
  for (const c of cases) {
    const { boardGroup, right } = makeRigPair();
    const params = new Array(10).fill(0);
    sampleArmCycle(0, 0, params);
    poseArmAndHand(right, params, 0, 1, 0, 0, () => 0, 1 / 60, boardGroup, 0);
    const { camera } = proneGoproCamera(c.fov, c.aspect, c.w, c.h);
    const scr = (v) => {
      const p = v.clone().project(camera);
      return [(p.x * 0.5 + 0.5) * c.w, (-p.y * 0.5 + 0.5) * c.h];
    };
    const focalPx = (c.h / 2) / Math.tan((c.fov * Math.PI / 180) / 2);

    // Foreshortening ratio of the middle finger: projected length converted
    // back to world length at its depth, divided by true knuckle-tip length.
    // 1 = broadside to the camera, 0 = pointing straight down the view ray.
    const knuckle = REST_HEAD(9).applyMatrix4(right.bones[9].matrix);
    const tip = REST_TAIL(11).applyMatrix4(right.bones[11].matrix);
    const trueLen = knuckle.distanceTo(tip);
    const p0 = scr(knuckle);
    const p1 = scr(tip);
    const projLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const depth = camera.position.distanceTo(knuckle);
    const foreshort = (projLen * depth / focalPx) / trueLen;
    // Palm-down hand on the deck ahead: measured with the skeleton eye
    // (0.25 m from the wrist, ~0.6 m from the knuckle) the middle finger
    // segment projects at foreshortening 0.315 (landscape 23.9 px, portrait
    // 9.6 px in a 390 px wide frame at the 126 deg GoPro portrait FOV; the
    // old eye was 0.35 m from the hand at 102 deg so the same segment was
    // 1.6x larger). Thresholds: not down the view ray (>0.22) and at least
    // 8 px long so the finger still reads as a digit rather than a dot.
    assert.ok(
      foreshort > 0.22 && projLen > 8,
      `${c.name}: fingers collapse down the view ray (foreshortening ${foreshort.toFixed(3)}, projected ${projLen.toFixed(1)} px)`,
    );

    // Back of the hand must face the camera enough to model the fingers.
    const q = new THREE.Quaternion();
    right.bones[2].matrix.decompose(new THREE.Vector3(), q, new THREE.Vector3());
    const dorsal = new THREE.Vector3(ARM_HAND_Z[0], ARM_HAND_Z[1], ARM_HAND_Z[2])
      .applyQuaternion(q).normalize();
    const toCam = camera.position.clone().sub(right.wristWorld).normalize();
    const dorsalVis = dorsal.dot(toCam);
    // Measured 0.553 with the skeleton eye 0.254 m from the wrist (the old
    // 0.45 floor was tuned to an eye 0.45 m above the deck; the eye moved
    // nearer the nose so the wrist->eye ray is steeper, which actually
    // raises back-of-hand visibility). Keep the 0.45 floor.
    assert.ok(
      dorsalVis > 0.45,
      `${c.name}: back of hand edge-on to camera (dorsal ${dorsalVis.toFixed(3)})`,
    );

    // Projected skin gap between adjacent finger vertex clouds (middle +
    // distal segments), minus both sides of the inverted-hull outline, must
    // stay positive so the black contour never welds two digits together.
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
      skinGapAfterOutline > 1.0,
      `${c.name}: finger contour weld (skin gap ${(gapMid - 2 * outlinePx).toFixed(2)} px, outline ${(2 * outlinePx).toFixed(2)} px)`,
    );

    // Fingers and knuckles (finger-bone weighted vertices) stay in frame with
    // margin in both cameras; the heel of the palm may enter from the bottom
    // edge (measured max |ndc| 0.913 landscape / 0.846 portrait).
    let maxNdc = 0;
    for (const { p, dom } of points) {
      if (dom < 6) continue;
      const q2 = p.clone().project(camera);
      maxNdc = Math.max(maxNdc, Math.abs(q2.x), Math.abs(q2.y));
    }
    assert.ok(maxNdc <= 0.96, `${c.name}: fingers clipped by frame (max |ndc| ${maxNdc.toFixed(3)})`);
  }
});

test("the wave arm lifts off the rail and waves as one smooth mirrored arc", () => {
  const { boardGroup, left, right } = makeRigPair();
  const params = new Array(10).fill(0);
  const waterY = () => 0;
  const lUpper = REST_HEAD(0).distanceTo(REST_HEAD(1));
  const lFore = REST_HEAD(1).distanceTo(REST_HEAD(2));
  const elbowY = (rig) => REST_HEAD(1).applyMatrix4(rig.bones[0].matrix).y;

  // Seated with both hands on the rails, the hands rest low.
  poseArmAndHand(right, params, 0, 1, 0, 0, waterY, 1 / 60, boardGroup, 1);
  const railWristY = right.wristWorld.y;
  const railElbowY = elbowY(right);

  // The wave lifts the hand clear of the rail, and the elbow comes up with it.
  poseArmAndHand(right, params, 0, 1, 0, 0, waterY, 1 / 60, boardGroup, 1, 1, 0);
  const waveWristY = right.wristWorld.y;
  assert.ok(
    waveWristY > railWristY + 0.2,
    `the waving hand leaves the rail (${railWristY.toFixed(3)} -> ${waveWristY.toFixed(3)})`,
  );
  assert.ok(
    elbowY(right) > railElbowY + 0.05,
    `the elbow lifts out of the rail rest (${railElbowY.toFixed(3)} -> ${elbowY(right).toFixed(3)})`,
  );

  // The wave is one smooth arc: no snap, and the bones keep their lengths.
  let prev = null;
  let maxStep = 0;
  for (let i = 0; i < 120; i++) {
    poseArmAndHand(right, params, 0, 1, 0, 0, waterY, 1 / 60, boardGroup, 1, 1, i / 120);
    const w = right.wristWorld.clone();
    if (prev) maxStep = Math.max(maxStep, w.distanceTo(prev));
    prev = w;
    const sU = REST_HEAD(0).applyMatrix4(right.bones[0].matrix);
    const eU = REST_HEAD(1).applyMatrix4(right.bones[0].matrix);
    const eF = REST_HEAD(1).applyMatrix4(right.bones[1].matrix);
    const wF = REST_HEAD(2).applyMatrix4(right.bones[1].matrix);
    assert.ok(Math.abs(sU.distanceTo(eU) - lUpper) < 1e-5, "upper arm length");
    assert.ok(Math.abs(eF.distanceTo(wF) - lFore) < 1e-5, "forearm length");
    assert.ok(eU.distanceTo(eF) < 1e-6, "the elbow stays connected");
  }
  assert.ok(maxStep < 0.02, `the wave is a smooth arc (max step ${maxStep.toFixed(4)} m)`);

  // The left arm mirrors the right exactly, so either arm can wave.
  poseArmAndHand(left, params, 0, 1, 0, 0, waterY, 1 / 60, boardGroup, 1, 1, 0.25);
  poseArmAndHand(right, params, 0, 1, 0, 0, waterY, 1 / 60, boardGroup, 1, 1, 0.25);
  assert.ok(Math.abs(left.wristWorld.x + right.wristWorld.x) < 1e-8, "mirrored wrist x");
  assert.ok(Math.abs(left.wristWorld.y - right.wristWorld.y) < 1e-8, "mirrored wrist y");
  assert.ok(Math.abs(left.wristWorld.z - right.wristWorld.z) < 1e-8, "mirrored wrist z");
});

// --- Body-rig v2 arm collision / portrait framing / widthScale regressions ---

import {
  BOARD_OUTLINE,
  DECK_TOP_Y,
  boardHullHalfWidth,
  deckSurfaceY,
} from "../src/body-pose.ts";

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

function boardHullBottomAt(z) {
  return BOARD_OUTLINE.hullBottomY + (deckSurfaceY(z) - DECK_TOP_Y);
}

/** Signed clearance from the solid hull (positive = outside). */
function armHullClearance(p) {
  const hw = boardHullHalfWidth(p.z);
  if (hw <= 0) return Infinity;
  const top = deckSurfaceY(p.z);
  const bot = boardHullBottomAt(p.z);
  const side = Math.abs(p.x) - hw;
  if (side < 0 && p.y < top && p.y > bot) {
    return -Math.min(hw - Math.abs(p.x), top - p.y, p.y - bot);
  }
  return Math.max(side, p.y - top, bot - p.y);
}

test("skinned arms never enter the board hull or cross the centreline in rest and stroke", () => {
  const { boardGroup, left, right } = makeRigPair();
  const params = new Array(10).fill(0);
  const waterY = () => 0;

  let restWorst = Infinity;
  let restWorstAt = null;
  const checkPhase = (blend, u) => {
    sampleArmCycle(u, blend, params);
    for (const rig of [left, right]) {
      poseArmAndHand(rig, params, 0, 1, 0, 0, waterY, 1 / 60, boardGroup, 0);
      for (const { p } of skinnedArmPoints(rig)) {
        const c = armHullClearance(p);
        assert.ok(
          c > 0,
          `arm ${rig.side > 0 ? "R" : "L"} vertex enters hull at blend=${blend} u=${u.toFixed(3)} (${p.x.toFixed(4)}, ${p.y.toFixed(4)}, ${p.z.toFixed(4)}, clearance ${c.toFixed(4)})`,
        );
        if (blend === 0 && c < restWorst) {
          restWorst = c;
          restWorstAt = p.toArray().map((v) => Number(v.toFixed(4)));
        }
        if (rig.side > 0) {
          assert.ok(p.x > 0, `right arm crossed centreline at u=${u.toFixed(3)} (x=${p.x.toFixed(4)})`);
        } else {
          assert.ok(p.x < 0, `left arm crossed centreline at u=${u.toFixed(3)} (x=${p.x.toFixed(4)})`);
        }
      }
    }
  };

  // Rest pose: all four quarter-cycle phases at paddleBlend 0.
  for (let i = 0; i < 4; i++) checkPhase(0, i / 4);
  assert.ok(restWorst > 0.0005, `rest arm hull clearance too small (${restWorst.toFixed(4)} at ${restWorstAt})`);

  // Full stroke cycle at paddleBlend 1: 400 dense phases.
  let strokeWorst = Infinity;
  let strokeWorstAt = null;
  let strokeWorstU = 0;
  for (let i = 0; i < 400; i++) {
    const u = i / 400;
    sampleArmCycle(u, 1, params);
    for (const rig of [left, right]) {
      poseArmAndHand(rig, params, 0, 1, 0, 0, waterY, 1 / 60, boardGroup, 0);
      for (const { p } of skinnedArmPoints(rig)) {
        const c = armHullClearance(p);
        assert.ok(
          c > 0,
          `stroke arm ${rig.side > 0 ? "R" : "L"} vertex enters hull at u=${u.toFixed(3)} (${p.x.toFixed(4)}, ${p.y.toFixed(4)}, ${p.z.toFixed(4)}, clearance ${c.toFixed(4)})`,
        );
        if (c < strokeWorst) {
          strokeWorst = c;
          strokeWorstAt = p.toArray().map((v) => Number(v.toFixed(4)));
          strokeWorstU = u;
        }
        if (rig.side > 0) {
          assert.ok(p.x > 0, `right stroke arm crossed centreline at u=${u.toFixed(3)}`);
        } else {
          assert.ok(p.x < 0, `left stroke arm crossed centreline at u=${u.toFixed(3)}`);
        }
      }
    }
  }
  assert.ok(
    strokeWorst > 0.0005,
    `stroke arm hull clearance too small (${strokeWorst.toFixed(4)} at u=${strokeWorstU.toFixed(3)} ${strokeWorstAt})`,
  );
});

test("portrait prone rest hand stays in frame, arms stay on their own side, widthScale stays ignored", () => {
  const { boardGroup, left, right } = makeRigPair();
  const params = new Array(10).fill(0);
  // Shipped portrait prone camera (scene.ts): 84 + 18 = 102 deg FOV, eye at
  // (0, 0.45, 0.04), framing pitch BASE_GAZE_PITCH - 0.085 = 0.05 rad.
  const camera = new THREE.PerspectiveCamera(102, 390 / 844, 0.05, 1100);
  const pitch = 0.05;
  camera.position.set(0, 0.45, 0.04);
  camera.lookAt(0, 0.45 - Math.sin(pitch), 0.04 - Math.cos(pitch));
  camera.updateMatrixWorld(true);

  const check = (blend, u, label) => {
    sampleArmCycle(u, blend, params);
    for (const rig of [left, right]) {
      // widthScale 0.55 must not shrink the arms any more.
      poseArmAndHand(rig, params, 0, 0.55, 0, 0, () => 0, 1 / 60, boardGroup, 0);
      const shrunkWrist = rig.wristWorld.clone();
      const shrunkTips = rig.fingerTipWorld.map((v) => v.clone());
      poseArmAndHand(rig, params, 0, 1, 0, 0, () => 0, 1 / 60, boardGroup, 0);
      assert.ok(
        shrunkWrist.distanceTo(rig.wristWorld) < 1e-9,
        `${label}: widthScale must be ignored (wrist moved ${shrunkWrist.distanceTo(rig.wristWorld)})`,
      );
      for (let f = 0; f < shrunkTips.length; f++) {
        assert.ok(
          shrunkTips[f].distanceTo(rig.fingerTipWorld[f]) < 1e-9,
          `${label}: widthScale must not move fingertips`,
        );
      }
      const points = skinnedArmPoints(rig);
      // Arms always stay on their own side of the centreline in portrait.
      for (const { p } of points) {
        if (rig.side > 0) {
          assert.ok(p.x > 0.02, `${label}: right arm crossed centreline (${p.x.toFixed(3)})`);
        } else {
          assert.ok(p.x < -0.02, `${label}: left arm crossed centreline (${p.x.toFixed(3)})`);
        }
      }
      if (blend === 0) {
        // A-deck rest: the hand (wrist/hand/fingers) is the readable focus,
        // fully inside the portrait frame with margin; only the forearm
        // sheath runs out of the lower edge (measured max |ndc| 0.87).
        const hand = points.filter(({ dom }) => dom >= 2);
        assert.ok(hand.length > 0, `${label}: arm has no hand vertices`);
        for (const { p } of hand) {
          const q = p.clone().project(camera);
          assert.ok(
            Math.abs(q.x) <= 0.95 && Math.abs(q.y) <= 0.95 && q.z > -1 && q.z < 1,
            `${label}: portrait rest hand clipped (ndc ${q.x.toFixed(3)}, ${q.y.toFixed(3)})`,
          );
        }
      }
    }
  };

  // Rest (paddleBlend 0).
  for (let i = 0; i < 4; i++) check(0, i / 4, `rest u=${(i / 4).toFixed(2)}`);
  // Recovery arc u 0.45..0.85 (paddleBlend 1), the worst-case gallop frames.
  for (let i = 0; i <= 40; i++) {
    const u = 0.45 + i * 0.01;
    check(1, u, `recovery u=${u.toFixed(2)}`);
  }
});
