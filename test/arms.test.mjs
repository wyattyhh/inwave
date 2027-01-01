import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import * as THREE from "three";
import { createArm, bindArm, poseArmAndHand, sampleArmCycle } from "../src/arms.ts";
import {
  ARM_BONE_COUNT,
  ARM_HEADS,
  ARM_HAND_Z,
  ARM_INDEX_COUNT,
  ARM_VERTEX_COUNT,
} from "../src/arm-mesh-data.ts";

const REST_HEAD = (i) => new THREE.Vector3(ARM_HEADS[i * 3], ARM_HEADS[i * 3 + 1], ARM_HEADS[i * 3 + 2]);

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

test("first-person rest hand presents separated, non-foreshortened fingers", () => {
  const { boardGroup, right } = makeRigPair();
  const params = new Array(10).fill(0);
  sampleArmCycle(0, 0, params);
  poseArmAndHand(right, params, 0, 1, 0, 0, () => 0, 1 / 60, boardGroup, 0);

  const camera = new THREE.PerspectiveCamera(87.5, 16 / 9, 0.05, 100);
  const pitch = 0.135;
  camera.position.set(0, 0.42, -0.15);
  camera.lookAt(0, 0.42 - Math.sin(pitch), -0.15 - Math.cos(pitch));
  camera.updateMatrixWorld(true);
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
  assert.ok(dorsalVis > 0.7, `dorsal hand barely faces camera (${dorsalVis.toFixed(3)})`);

  const segs = [];
  for (let f = 0; f < 4; f++) {
    const bi = 6 + f * 3;
    const a = scr(REST_HEAD(bi).applyMatrix4(right.bones[bi].matrix).applyMatrix4(boardGroup.matrixWorld));
    const b = scr(right.fingerTipWorld[f]);
    segs.push([a, b]);
  }
  const len = segs.reduce((s, [a, b]) => s + Math.hypot(b[0] - a[0], b[1] - a[1]), 0) / 4;
  assert.ok(len > 25, `fingers still foreshortened to stubs (${len.toFixed(1)} px)`);
  const mid = segs.map(([a, b]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  for (let f = 0; f < 3; f++) {
    const gap = Math.hypot(mid[f + 1][0] - mid[f][0], mid[f + 1][1] - mid[f][1]) - 16;
    assert.ok(gap > 5, `fingers ${f}/${f + 1} merge in first-person view (${gap.toFixed(1)} px gap)`);
  }
});
