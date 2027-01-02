// Complete human-model structural acceptance: 1.78 m real-size skeleton,
// flat-cartoon body mesh ↔ skeleton joint contract, pose-blend continuity,
// foot contract and arm-rig proportions / shoulder attachment.
//
// Pure Node + three, deterministic, no DOM. Freezes the owner decisions
// recorded in decisions/2027-01-02-complete-human-model-eye-camera.md:
//   - upright chain sums to 1.78 m (model height 1.779-1.781 m, eye ~1.66 m)
//   - one authoritative skeleton owns head/eye/neck/spine/shoulders/hips/legs
//   - human-body meshes are driven by the same skeleton anchors, connected
//     at every joint, hideable head, tri budget <= ~5k, no NaN
//   - camera eye == pose.eye == headCenter + headForward*EYE_OFFSET.forward
//   - limb segments keep their real lengths across blends (no collapse/pop)
//   - arms attach at the same shoulder anchors and scale to 1.78 m reach

import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { createHumanBody, FOOT_SOLE_OFFSET, HUMAN as HUMAN_MESH } from "../src/human-body.ts";
import {
  BODY_LIMBS,
  BOARD_OUTLINE,
  EYE_OFFSET,
  HUMAN,
  blendedLegAnchors,
  boardHullHalfWidth,
  deckSurfaceY,
  footOriginForAnkle,
  proneBodyPose,
  seatedBodyPose,
  standingBodyPose,
} from "../src/body-pose.ts";
import { createArm, bindArm, poseArmAndHand, sampleArmCycle } from "../src/arms.ts";
import { ARM_HEADS } from "../src/arm-mesh-data.ts";
import { BOARD_DIMS } from "../src/board-physics.ts";
import { POPUP_RISE_CASCADE_TAU, SIT_TAU } from "../src/pose.ts";

const f4 = (n) => Number(n.toFixed(4));
const v3 = (p) => [f4(p.x), f4(p.y), f4(p.z)];
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
const lerpP = (a, b, t) => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) });
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const mul = (a, s) => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a) => Math.hypot(a.x, a.y, a.z);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const norm = (a) => {
  const l = len(a) || 1;
  return { x: a.x / l, y: a.y / l, z: a.z / l };
};
const cross = (a, b) => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const sitSmooth = (sit) => {
  const s = clamp(sit, 0, 1);
  return s * s * (3 - 2 * s);
};
const popSmooth = (pop) => THREE.MathUtils.smoothstep(pop, 0.12, 0.62);

function blendBodyPose(prone, seated, stand, sitS, popUpS) {
  const legL = blendedLegAnchors(seated, stand, -1, sitS, popUpS);
  const legR = blendedLegAnchors(seated, stand, 1, sitS, popUpS);
  const spineBase = lerpP(lerpP(prone.spineBase, seated.spineBase, sitS), stand.spineBase, popUpS);
  const spineUp = norm(lerpP(lerpP(prone.spineUp, seated.spineUp, sitS), stand.spineUp, popUpS));
  const torsoRight = norm(lerpP(lerpP(prone.torsoRight, seated.torsoRight, sitS), stand.torsoRight, popUpS));
  const torsoForward = norm(cross(spineUp, torsoRight));
  const spineMid = add(spineBase, mul(spineUp, HUMAN.torsoLength * 0.36));
  const spineTop = add(spineBase, mul(spineUp, HUMAN.torsoLength));
  const neckDir = norm(
    lerpP(
      lerpP(sub(prone.neckTop, prone.neckBase), sub(seated.neckTop, seated.neckBase), sitS),
      sub(stand.neckTop, stand.neckBase),
      popUpS,
    ),
  );
  const neckTop = add(spineTop, mul(neckDir, HUMAN.neckLength));
  const headUp = norm(lerpP(lerpP(prone.headUp, seated.headUp, sitS), stand.headUp, popUpS));
  let headForward = lerpP(lerpP(prone.headForward, seated.headForward, sitS), stand.headForward, popUpS);
  headForward = norm(sub(headForward, mul(headUp, dot(headForward, headUp))));
  const headCenter = add(neckTop, mul(headUp, HUMAN.headCenterFromBottom));
  const eye = add(add(headCenter, mul(headForward, EYE_OFFSET.forward)), mul(headUp, EYE_OFFSET.up));
  const halfShoulder = HUMAN.shoulderJointWidth / 2;
  return {
    eye,
    headCenter,
    headUp,
    headForward,
    neckBase: spineTop,
    neckTop,
    spineBase,
    spineMid,
    spineTop,
    spineUp,
    torsoRight,
    torsoForward,
    shoulders: {
      left: add(spineTop, mul(torsoRight, -halfShoulder)),
      right: add(spineTop, mul(torsoRight, halfShoulder)),
    },
    hips: { left: legL.hip, right: legR.hip },
    legs: { left: legL, right: legR },
    torso: { y: spineMid.y, z: spineMid.z, rotX: Math.atan2(spineUp.z, spineUp.y), scaleX: 1, scaleY: 1, scaleZ: 1 },
    eyeY: eye.y,
    eyeZ: eye.z,
    framingPitch: lerp(lerp(prone.framingPitch, seated.framingPitch, sitS), stand.framingPitch, popUpS),
    fovWiden: lerp(lerp(prone.fovWiden, seated.fovWiden, sitS), stand.fovWiden, popUpS),
    footScale: BODY_LIMBS.footScale,
    footSoleOffset: BODY_LIMBS.footSoleOffset,
  };
}

/** Straight upright 1.78 m skeleton in the human-body contract (foot origin = ankle joint). */
function uprightPose() {
  const ankleY = HUMAN.ankleHeight;
  const kneeY = ankleY + HUMAN.shin;
  const hipY = kneeY + HUMAN.thigh;
  const shoulderY = hipY + HUMAN.torsoLength;
  const neckTopY = shoulderY + HUMAN.neckLength;
  const headCenterY = neckTopY + HUMAN.headCenterFromBottom;
  const mk = (x, y, z = 0) => ({ x, y, z });
  const leg = (side) => ({
    hip: mk(side * HUMAN.hipJointWidth / 2, hipY),
    knee: mk(side * HUMAN.hipJointWidth / 2, kneeY),
    ankle: mk(side * HUMAN.hipJointWidth / 2, ankleY),
    foot: mk(side * HUMAN.hipJointWidth / 2, ankleY),
    footYaw: 0,
    footPitch: 0,
  });
  const eye = {
    x: 0,
    y: headCenterY + EYE_OFFSET.up,
    z: -EYE_OFFSET.forward,
  };
  return {
    eye,
    headCenter: mk(0, headCenterY),
    headUp: mk(0, 1, 0),
    headForward: mk(0, 0, -1),
    neckBase: mk(0, shoulderY),
    neckTop: mk(0, neckTopY),
    spineBase: mk(0, hipY),
    spineMid: mk(0, hipY + HUMAN.torsoLength * 0.36),
    spineTop: mk(0, shoulderY),
    spineUp: mk(0, 1, 0),
    torsoRight: mk(1, 0, 0),
    torsoForward: mk(0, 0, -1),
    shoulders: {
      left: mk(-HUMAN.shoulderJointWidth / 2, shoulderY),
      right: mk(HUMAN.shoulderJointWidth / 2, shoulderY),
    },
    hips: { left: leg(-1).hip, right: leg(1).hip },
    legs: { left: leg(-1), right: leg(1) },
    torso: { y: hipY + HUMAN.torsoLength * 0.36, z: 0, rotX: 0, scaleX: 1, scaleY: 1, scaleZ: 1 },
    eyeY: eye.y,
    eyeZ: eye.z,
    framingPitch: 0,
    fovWiden: 0,
    footScale: BODY_LIMBS.footScale,
    footSoleOffset: BODY_LIMBS.footSoleOffset,
  };
}

// Human body rig with MeshBasicMaterial stand-ins.
const mat = new THREE.MeshBasicMaterial();
const body = createHumanBody({ materials: { rash: mat, shorts: mat, skin: mat, hair: mat } });
const bodyMeshEntries = [];
body.group.traverse((o) => {
  if (!o.isMesh) return;
  let isHead = false;
  let leg = null;
  for (let p = o; p; p = p.parent) {
    if (p === body.head) isHead = true;
    if (p === body.legs.left) leg = "left";
    if (p === body.legs.right) leg = "right";
  }
  bodyMeshEntries.push({ mesh: o, name: o.name, isHead, leg });
});

function bodyVertices() {
  body.group.updateMatrixWorld(true);
  const out = [];
  const v = new THREE.Vector3();
  for (const entry of bodyMeshEntries) {
    const pos = entry.mesh.geometry.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(entry.mesh.matrixWorld);
      out.push({ x: v.x, y: v.y, z: v.z, name: entry.name, isHead: entry.isHead, leg: entry.leg });
    }
  }
  return out;
}

function finiteVec(v, label) {
  assert.ok(
    Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z),
    `${label} must be finite (got [${v.x}, ${v.y}, ${v.z}])`,
  );
}

// ---------------------------------------------------------------------------
// 1. HUMAN 1.78 m chain, real ratios, cross-module consistency, arm scale.
// ---------------------------------------------------------------------------
test("HUMAN: 1.78 m upright chain is exact, real human ratios, module constants agree, arm scale consistent", () => {
  // Geometric upright chain (matches human-body's head centered at headCenter
  // and spanning ±headHeight/2): soles -> ankle -> knee -> hip -> shoulder ->
  // neckTop -> headCenter -> head top = 1.78 m; upright eye = headCenter +
  // EYE_OFFSET.up = 1.66 m.
  const geometricChain = HUMAN.ankleHeight + HUMAN.shin + HUMAN.thigh + HUMAN.torsoLength +
    HUMAN.neckLength + HUMAN.headCenterFromBottom + HUMAN.headHeight / 2;
  assert.ok(Math.abs(geometricChain - HUMAN.height) < 1e-12, `upright geometric chain ${geometricChain} != height ${HUMAN.height}`);
  assert.ok(Math.abs(HUMAN.height - 1.78) < 1e-12, `human height must be 1.78 m (got ${HUMAN.height})`);
  assert.ok(Math.abs(HUMAN.headHeight - 0.23) < 1e-12, "head height must be real 0.23 m");

  const eyeUpright = geometricChain - HUMAN.headHeight / 2 + EYE_OFFSET.up;
  assert.ok(Math.abs(eyeUpright - HUMAN.eyeHeight) < 1e-12, `upright eye ${eyeUpright} != HUMAN.eyeHeight ${HUMAN.eyeHeight}`);
  assert.ok(Math.abs(HUMAN.eyeHeight - 1.66) < 0.005, `upright eye height should be ~1.66 m (got ${HUMAN.eyeHeight})`);

  const failures = [];
  const skeletonHeadTop = geometricChain;
  console.log(`[human-model-acceptance] skeleton head top from chain = ${skeletonHeadTop.toFixed(4)} m (target 1.780 ± 0.001)`);
  if (!(skeletonHeadTop >= 1.779 && skeletonHeadTop <= 1.781)) {
    failures.push(
      `upright skeleton height (soles -> skull top) must be 1.779-1.781 m, got ${skeletonHeadTop.toFixed(4)} m ` +
        `(neckLength ${HUMAN.neckLength} + headCenterFromBottom ${HUMAN.headCenterFromBottom} + headHeight/2 ${HUMAN.headHeight / 2})`,
    );
  }

  // Real human proportions.
  const legLen = HUMAN.thigh + HUMAN.shin;
  const hipHeight = HUMAN.ankleHeight + legLen;
  assert.ok(Math.abs(HUMAN.thigh - 0.45) < 0.03 && Math.abs(HUMAN.shin - 0.43) < 0.03, "thigh/shin must be real adult lengths (~0.45 / ~0.43 m)");
  assert.ok(HUMAN.shin / HUMAN.thigh > 0.92 && HUMAN.shin / HUMAN.thigh < 0.99, `shin/thigh ratio ${f4(HUMAN.shin / HUMAN.thigh)} outside human range`);
  assert.ok(hipHeight / HUMAN.height > 0.5 && hipHeight / HUMAN.height < 0.58, `hip-height/height ratio ${f4(hipHeight / HUMAN.height)} outside human range`);
  assert.ok(legLen > 0.85 && legLen < 0.92, "leg segment sum must be real adult length");
  assert.ok(HUMAN.upperArm + HUMAN.foreArm > 0.56 && HUMAN.upperArm + HUMAN.foreArm < 0.62, "arm reach must be real (~0.59 m)");

  // Board is the real 7'8" funboard (2.34 m x 0.55 m) and the outline matches.
  assert.ok(Math.abs(BOARD_DIMS.length - 2.34) < 1e-9 && Math.abs(BOARD_DIMS.width - 0.55) < 1e-9, "BOARD_DIMS must stay 2.34 x 0.55 m");
  assert.ok(Math.abs(BOARD_OUTLINE.halfLength * 2 - 2.34) < 1e-9 && Math.abs(BOARD_OUTLINE.halfWidth * 2 - 0.55) < 1e-9, "board outline must match BOARD_DIMS");

  // src/human-body.ts duplicates HUMAN: every shared dimension must agree.
  const shared = [
    ["height", HUMAN.height, HUMAN_MESH.height],
    ["ankleHeight", HUMAN.ankleHeight, HUMAN_MESH.ankleHeight],
    ["shin", HUMAN.shin, HUMAN_MESH.shin],
    ["thigh", HUMAN.thigh, HUMAN_MESH.thigh],
    ["torsoLength", HUMAN.torsoLength, HUMAN_MESH.torsoLength],
    ["neckLength", HUMAN.neckLength, HUMAN_MESH.neckLength],
    ["headHeight", HUMAN.headHeight, HUMAN_MESH.headHeight],
    ["shoulderJointWidth", HUMAN.shoulderJointWidth, HUMAN_MESH.shoulderJointWidth],
    ["shoulderOuterWidth", HUMAN.shoulderOuterWidth, HUMAN_MESH.shoulderOuterWidth],
    ["chestWidth", HUMAN.chestWidth, HUMAN_MESH.chestWidth],
    ["chestDepth", HUMAN.chestDepth, HUMAN_MESH.chestDepth],
    ["waistWidth", HUMAN.waistWidth, HUMAN_MESH.waistWidth],
    ["waistDepth", HUMAN.waistDepth, HUMAN_MESH.waistDepth],
    ["hipJointWidth", HUMAN.hipJointWidth, HUMAN_MESH.hipJointSpan],
    ["hipOuterWidth", HUMAN.hipOuterWidth, HUMAN_MESH.hipOuterWidth],
    ["headWidth", HUMAN.headWidth, HUMAN_MESH.headWidth],
    ["headDepth", HUMAN.headDepth, HUMAN_MESH.headDepth],
    ["footLength", HUMAN.footLength, HUMAN_MESH.footLength],
    ["footWidth", HUMAN.footWidth, HUMAN_MESH.footWidth],
  ];
  for (const [name, a, b] of shared) {
    assert.ok(Math.abs(a - b) < 1e-12, `body-pose HUMAN.${name}=${a} disagrees with human-body HUMAN=${b}`);
  }

  // Existing MakeHuman arm asset scaled by HUMAN.armScale must equal the
  // 1.78 m arm reach (upperArm + foreArm).
  const restUpper = Math.hypot(ARM_HEADS[3] - ARM_HEADS[0], ARM_HEADS[4] - ARM_HEADS[1], ARM_HEADS[5] - ARM_HEADS[2]);
  const restFore = Math.hypot(ARM_HEADS[6] - ARM_HEADS[3], ARM_HEADS[7] - ARM_HEADS[4], ARM_HEADS[8] - ARM_HEADS[5]);
  const scaledUpper = restUpper * HUMAN.armScale;
  const scaledFore = restFore * HUMAN.armScale;
  console.log(
    `[human-model-acceptance] arm: rest ${restUpper.toFixed(4)}+${restFore.toFixed(4)} scaled x${HUMAN.armScale} = ${scaledUpper.toFixed(4)}+${scaledFore.toFixed(4)} (HUMAN ${HUMAN.upperArm}+${HUMAN.foreArm})`,
  );
  if (!(Math.abs(scaledUpper + scaledFore - (HUMAN.upperArm + HUMAN.foreArm)) < 0.005)) {
    failures.push(`armScale total reach ${(scaledUpper + scaledFore).toFixed(4)} != HUMAN.upperArm+foreArm ${(HUMAN.upperArm + HUMAN.foreArm).toFixed(4)}`);
  }
  if (!(Math.abs(scaledUpper - HUMAN.upperArm) < 0.01)) {
    failures.push(
      `HUMAN.armScale is inconsistent per segment: ARM_HEADS upper ${restUpper.toFixed(4)} x ${HUMAN.armScale} = ${scaledUpper.toFixed(4)} m ` +
        `but HUMAN.upperArm=${HUMAN.upperArm} m (uniform scale yields ${scaledUpper.toFixed(4)}+${scaledFore.toFixed(4)}, HUMAN declares ${HUMAN.upperArm}+${HUMAN.foreArm})`,
    );
  }
  if (!(Math.abs(scaledFore - HUMAN.foreArm) < 0.01)) {
    failures.push(`HUMAN.armScale is inconsistent per segment: scaled forearm ${scaledFore.toFixed(4)} m vs HUMAN.foreArm=${HUMAN.foreArm} m`);
  }

  // Foot geometry contract: 0.265 m long, 0.095 m wide, sole at -FOOT_SOLE_OFFSET.
  const footGeo = bodyMeshEntries.find((e) => e.name === "foot").mesh.geometry;
  footGeo.computeBoundingBox();
  const bb = footGeo.boundingBox;
  const footLen = bb.max.z - bb.min.z;
  const footWidCanonical = bb.max.x - bb.min.x;
  const renderedFootLen = footLen * BODY_LIMBS.footScale;
  const renderedFootWid = footWidCanonical * BODY_LIMBS.footScale;
  const footHeight = (bb.max.y - bb.min.y) * BODY_LIMBS.footScale;
  console.log(
    `[human-model-acceptance] foot mesh: canonical length=${footLen.toFixed(4)} width=${footWidCanonical.toFixed(4)} sole=${bb.min.y.toFixed(4)}; ` +
      `rendered (x footScale ${BODY_LIMBS.footScale}): length=${renderedFootLen.toFixed(4)} width=${renderedFootWid.toFixed(4)} height=${footHeight.toFixed(4)}`,
  );
  if (Math.abs(footLen - HUMAN.footLength) >= 0.003) failures.push(`canonical foot length ${footLen.toFixed(4)} != HUMAN.footLength ${HUMAN.footLength}`);
  if (Math.abs(bb.min.y + FOOT_SOLE_OFFSET) >= 1e-6) failures.push(`foot sole must sit at -FOOT_SOLE_OFFSET (${-FOOT_SOLE_OFFSET}), got ${bb.min.y}`);
  if (Math.abs(renderedFootLen - HUMAN.footLength) > 0.005) {
    failures.push(
      `rendered foot length ${renderedFootLen.toFixed(4)} m != REAL foot length HUMAN.footLength ${HUMAN.footLength} m ` +
        `(BODY_LIMBS.footScale=${BODY_LIMBS.footScale} shrinks the canonical 0.265 m foot)`,
    );
  }
  if (Math.abs(renderedFootWid - HUMAN.footWidth) > 0.005) {
    failures.push(`rendered foot width ${renderedFootWid.toFixed(4)} m != HUMAN.footWidth ${HUMAN.footWidth} m (BODY_LIMBS.footScale=${BODY_LIMBS.footScale})`);
  }
  assert.deepEqual(failures, [], failures.join(" | "));
});

// ---------------------------------------------------------------------------
// 2. Skeleton chain connectivity + eye anchor (pure poses + blends).
// ---------------------------------------------------------------------------
test("skeleton chain is connected, real-length and eye anchor is a pose output in every pose and blend", () => {
  const poses = {
    prone: proneBodyPose(false, 0),
    seated: seatedBodyPose(false, 0),
    standing: standingBodyPose(false, 0),
  };
  for (const [name, pose] of Object.entries(poses)) {
    for (const [k, v] of Object.entries({
      eye: pose.eye, headCenter: pose.headCenter, neckBase: pose.neckBase, neckTop: pose.neckTop,
      spineBase: pose.spineBase, spineMid: pose.spineMid, spineTop: pose.spineTop,
      shoulderL: pose.shoulders.left, shoulderR: pose.shoulders.right,
    })) finiteVec(v, `${name}.${k}`);
    for (const s of ["left", "right"]) for (const k of ["hip", "knee", "ankle", "foot"]) finiteVec(pose.legs[s][k], `${name}.${s}.${k}`);

    assert.ok(Math.abs(dist(pose.spineTop, pose.spineBase) - HUMAN.torsoLength) < 1e-4, `${name}: torso length`);
    assert.ok(
      Math.abs(dist(pose.spineMid, pose.spineBase) - HUMAN.torsoLength * 0.36) < 1e-4,
      `${name}: spineMid must sit at 0.36 of the torso`,
    );
    assert.ok(dist(pose.neckBase, pose.spineTop) < 1e-6, `${name}: neckBase must attach to spineTop`);
    assert.ok(Math.abs(dist(pose.neckTop, pose.neckBase) - HUMAN.neckLength) < 1e-4, `${name}: neck length`);
    assert.ok(Math.abs(dist(pose.headCenter, pose.neckTop) - HUMAN.headCenterFromBottom) < 1e-4, `${name}: headCenter attach`);
    assert.ok(Math.abs(dot(pose.headUp, pose.headForward)) < 1e-4, `${name}: head axes must be orthogonal`);
    assert.ok(Math.abs(len(pose.headUp) - 1) < 1e-4 && Math.abs(len(pose.headForward) - 1) < 1e-4, `${name}: head axes unit`);
    assert.ok(Math.abs(dot(pose.spineUp, pose.torsoRight)) < 1e-4 && Math.abs(dot(pose.spineUp, pose.torsoForward)) < 1e-4, `${name}: torso frame orthogonal`);
    assert.ok(len(pose.spineUp) > 0.999 && len(pose.torsoRight) > 0.999 && len(pose.torsoForward) > 0.999, `${name}: torso frame unit`);
    // eye = headCenter + headForward*EYE_OFFSET.forward + headUp*EYE_OFFSET.up
    const e2 = add(add(pose.headCenter, mul(pose.headForward, EYE_OFFSET.forward)), mul(pose.headUp, EYE_OFFSET.up));
    assert.ok(dist(pose.eye, e2) < 1e-9, `${name}: eye must equal skeleton eye formula`);
    assert.ok(Math.abs(pose.eyeY - pose.eye.y) < 1e-12 && Math.abs(pose.eyeZ - pose.eye.z) < 1e-12, `${name}: eyeY/eyeZ views`);
    // shoulders attach at spineTop ± torsoRight * shoulderJointWidth/2
    const halfS = HUMAN.shoulderJointWidth / 2;
    assert.ok(dist(pose.shoulders.left, add(pose.spineTop, mul(pose.torsoRight, -halfS))) < 1e-4, `${name}: left shoulder attach`);
    assert.ok(dist(pose.shoulders.right, add(pose.spineTop, mul(pose.torsoRight, halfS))) < 1e-4, `${name}: right shoulder attach`);
    assert.ok(Math.abs(dist(pose.shoulders.left, pose.shoulders.right) - HUMAN.shoulderJointWidth) < 1e-4, `${name}: shoulder joint width`);

    for (const side of ["left", "right"]) {
      const leg = pose.legs[side];
      assert.equal(leg.hip.x, pose.hips[side].x, `${name}.${side}: hip anchor must equal skeleton hip`);
      assert.ok(Math.abs(dist(leg.knee, leg.hip) - HUMAN.thigh) < 1e-3, `${name}.${side}: thigh length ${dist(leg.knee, leg.hip)}`);
      assert.ok(Math.abs(dist(leg.ankle, leg.knee) - HUMAN.shin) < 1e-3, `${name}.${side}: shin length ${dist(leg.ankle, leg.knee)}`);
      const fo = footOriginForAnkle(leg.ankle, leg.footPitch, leg.footYaw, BODY_LIMBS.footScale);
      assert.ok(dist(fo, leg.foot) < 1e-6, `${name}.${side}: foot anchor must derive from ankle/pitch/yaw`);
      finiteVec(leg.knee, `${name}.${side}.knee`);
    }
    if (name === "prone" || name === "seated") {
      // Prone and seated are left/right symmetric; standing is a staggered
      // surf stance (front foot toward the nose, back foot toward the tail).
      for (const k of ["hip", "knee", "ankle", "foot"]) {
        const l = pose.legs.left[k];
        const r = pose.legs.right[k];
        assert.ok(Math.abs(l.x + r.x) < 1e-6 && Math.abs(l.y - r.y) < 1e-6 && Math.abs(l.z - r.z) < 1e-6, `${name}: legs must mirror (${k})`);
      }
    } else {
      // Standing stance: front (left) foot forward toward the nose, back
      // (right) foot near the tail, both feet inside the 2.34 x 0.55 board
      // planform and wider than the hip joints.
      const l = pose.legs.left;
      const r = pose.legs.right;
      assert.ok(l.foot.z < r.foot.z - 0.2, `standing: left/front foot must be ahead of right/back foot (${f4(l.foot.z)} vs ${f4(r.foot.z)})`);
      for (const leg of [l, r]) {
        assert.ok(Math.abs(leg.foot.z) < BOARD_DIMS.length / 2, "standing foot must stay on the board length");
        const hw = boardHullHalfWidth(leg.foot.z);
        assert.ok(hw > 0 && Math.abs(leg.foot.x) < hw, `standing foot must stay inside the board planform (x=${f4(leg.foot.x)}, hw=${f4(hw)})`);
      }
      assert.ok(Math.abs(l.foot.x) > HUMAN.hipJointWidth / 2 + 0.01, "standing stance feet sit outside the hip joints");
    }
  }

  // Blends: eye formula + skeleton connectivity remain exact.
  const prone = poses.prone;
  const seated = poses.seated;
  const standing = poses.standing;
  assert.ok(dist(blendBodyPose(prone, seated, standing, 0, 0).eye, prone.eye) < 1e-9, "blend(0,0) eye must equal prone eye");
  assert.ok(dist(blendBodyPose(prone, seated, standing, 1, 0).eye, seated.eye) < 1e-9, "blend(1,0) eye must equal seated eye");
  assert.ok(dist(blendBodyPose(prone, seated, standing, 0, 1).eye, standing.eye) < 1e-9, "blend(0,1) eye must equal standing eye");
  let prevEye = null;
  for (let i = 0; i <= 20; i++) {
    for (let j = 0; j <= 20; j++) {
      const pose = blendBodyPose(prone, seated, standing, i / 20, j / 20);
      const e2 = add(add(pose.headCenter, mul(pose.headForward, EYE_OFFSET.forward)), mul(pose.headUp, EYE_OFFSET.up));
      assert.ok(dist(pose.eye, e2) < 1e-9, `blend: eye formula (${i},${j})`);
      assert.ok(Math.abs(dist(pose.neckTop, pose.neckBase) - HUMAN.neckLength) < 1e-4, `blend: neck length (${i},${j})`);
      assert.ok(Math.abs(dist(pose.spineTop, pose.spineBase) - HUMAN.torsoLength) < 1e-4, `blend: spine length (${i},${j})`);
      assert.ok(Number.isFinite(pose.eye.y), "blend eye finite");
      prevEye = pose.eye;
    }
  }
  assert.ok(prevEye !== null);
});

// ---------------------------------------------------------------------------
// 3. human-body meshes match skeleton joints; budget; no NaN; head hideable.
// ---------------------------------------------------------------------------
test("human-body meshes are driven by the skeleton joints, stay in tri budget, contain no NaN and hide the head", () => {
  assert.ok(body.stats.triangles > 500 && body.stats.triangles <= 5000, `tri budget ${body.stats.triangles} must be <= 5000`);
  assert.ok(body.stats.vertices <= 4000, `vertex budget ${body.stats.vertices}`);
  const names = bodyMeshEntries.map((e) => (e.leg ? `${e.leg}:${e.name}` : e.name)).sort();
  for (const required of ["torso", "shorts-hips", "shoulder-cap-left", "shoulder-cap-right", "neck", "head", "hair", "left:thigh", "left:knee", "left:shin", "left:foot", "right:thigh", "right:knee", "right:shin", "right:foot"]) {
    assert.ok(names.includes(required), `human body missing mesh ${required} (have ${names.join(", ")})`);
  }
  const byName = (name, leg = null) => bodyMeshEntries.find((e) => e.name === name && (leg === null || e.leg === leg)).mesh;

  const poses = [
    ["upright", uprightPose()],
    ["prone", proneBodyPose(false, 0)],
    ["seated", seatedBodyPose(false, 0)],
    ["standing", standingBodyPose(false, 0)],
    ["blend-sit", blendBodyPose(proneBodyPose(false, 0), seatedBodyPose(false, 0), standingBodyPose(false, 0), 0.5, 0)],
    ["blend-pop", blendBodyPose(proneBodyPose(false, 0), seatedBodyPose(false, 0), standingBodyPose(false, 0), 0, 0.6)],
  ];
  const v = new THREE.Vector3();
  for (const [label, pose] of poses) {
    body.setPose(pose);
    body.group.updateMatrixWorld(true);

    // Torso spans spineBase -> spineTop.
    const torso = byName("torso");
    const t0 = new THREE.Vector3(0, 0, 0).applyMatrix4(torso.matrixWorld);
    const t1 = new THREE.Vector3(0, HUMAN.torsoLength, 0).applyMatrix4(torso.matrixWorld);
    assert.ok(t0.distanceTo(new THREE.Vector3(pose.spineBase.x, pose.spineBase.y, pose.spineBase.z)) < 1e-3, `${label}: torso base must sit at spineBase`);
    assert.ok(t1.distanceTo(new THREE.Vector3(pose.spineTop.x, pose.spineTop.y, pose.spineTop.z)) < 1e-3, `${label}: torso top must sit at spineTop`);

    // Head mesh centred on headCenter, crown along headUp at +headHeight/2.
    const head = byName("head");
    assert.ok(head.parent.position.distanceTo(new THREE.Vector3(pose.headCenter.x, pose.headCenter.y, pose.headCenter.z)) < 1e-6, `${label}: head group at headCenter`);
    const crown = new THREE.Vector3(0, HUMAN.headHeight / 2, 0).applyMatrix4(head.matrixWorld);
    const crownExp = add(pose.headCenter, mul(pose.headUp, HUMAN.headHeight / 2));
    assert.ok(crown.distanceTo(new THREE.Vector3(crownExp.x, crownExp.y, crownExp.z)) < 1e-3, `${label}: head crown must follow headCenter/headUp`);
    const chin = new THREE.Vector3(0, -HUMAN.headHeight / 2, 0).applyMatrix4(head.matrixWorld);
    const chinExp = add(pose.headCenter, mul(pose.headUp, -HUMAN.headHeight / 2));
    assert.ok(chin.distanceTo(new THREE.Vector3(chinExp.x, chinExp.y, chinExp.z)) < 1e-3, `${label}: chin must follow headCenter/headUp`);

    // Shoulder caps on the shoulder anchors.
    for (const side of ["left", "right"]) {
      const cap = byName(`shoulder-cap-${side}`);
      const s = pose.shoulders[side];
      assert.ok(cap.position.distanceTo(new THREE.Vector3(s.x, s.y, s.z)) < 1e-6, `${label}: shoulder cap ${side} at skeleton shoulder`);

      // Leg chain meshes driven by hip/knee/ankle/foot anchors.
      const leg = pose.legs[side];
      const hip = new THREE.Vector3(leg.hip.x, leg.hip.y, leg.hip.z);
      const knee = new THREE.Vector3(leg.knee.x, leg.knee.y, leg.knee.z);
      const ankle = new THREE.Vector3(leg.ankle.x, leg.ankle.y, leg.ankle.z);
      const foot = new THREE.Vector3(leg.foot.x, leg.foot.y, leg.foot.z);
      const kneeMesh = byName("knee", side);
      assert.ok(kneeMesh.position.distanceTo(knee) < 1e-5, `${label}.${side}: knee mesh at knee anchor`);
      const thigh = byName("thigh", side);
      const tdir = knee.clone().sub(hip).normalize();
      const thighStart = hip.clone().addScaledVector(tdir, -0.03);
      // Limb geometries are unit-length along local +Y and scaled by scale.y,
      // so local (0, 1, 0) is the far end of the segment.
      const thighEnd = new THREE.Vector3(0, 1, 0).applyMatrix4(thigh.matrixWorld);
      const thighEndExp = knee.clone().addScaledVector(tdir, 0.015);
      assert.ok(thigh.position.distanceTo(thighStart) < 1e-4, `${label}.${side}: thigh root must overlap hip`);
      assert.ok(thighEnd.distanceTo(thighEndExp) < 1e-3, `${label}.${side}: thigh must overlap past knee`);
      assert.ok(thigh.scale.y > 0.05, `${label}.${side}: thigh must have positive length (got ${thigh.scale.y})`);
      const shin = byName("shin", side);
      const sdir = ankle.clone().sub(knee).normalize();
      const shinStart = knee.clone().addScaledVector(sdir, -0.02);
      const shinEnd = new THREE.Vector3(0, 1, 0).applyMatrix4(shin.matrixWorld);
      assert.ok(shin.position.distanceTo(shinStart) < 1e-4, `${label}.${side}: shin root must overlap knee`);
      assert.ok(shinEnd.distanceTo(ankle) < 1e-3, `${label}.${side}: shin must end at ankle`);
      const footMesh = byName("foot", side);
      assert.ok(footMesh.position.distanceTo(foot) < 1e-5, `${label}.${side}: foot mesh origin must be the pose foot anchor`);
    }

    // Every vertex finite in every mesh.
    for (const entry of bodyMeshEntries) {
      const pos = entry.mesh.geometry.getAttribute("position");
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(entry.mesh.matrixWorld);
        assert.ok(Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z), `${label}: non-finite vertex in ${entry.name}`);
      }
    }
  }

  // Head hideable for first person.
  body.setShowHead(false);
  assert.equal(body.head.visible, false, "setShowHead(false) must hide the head group");
  body.setShowHead(true);
  assert.equal(body.head.visible, true, "setShowHead(true) must restore the head group");
});

// ---------------------------------------------------------------------------
// 4. Foot contract: upright 1.78 m model, standing soles 4 mm above deck,
//    ankle ↔ foot mesh attachment across poses.
// ---------------------------------------------------------------------------
test("foot contract: upright model is 1.78 m, standing soles rest 4 mm above deck, feet attach at the ankles", () => {
  // Synthetic upright pose (foot origin = ankle joint per human-body contract).
  const up = uprightPose();
  body.setPose(up);
  body.group.updateMatrixWorld(true);
  let soleY = Infinity;
  let skullTop = -Infinity;
  let footMaxLocalAnkle = 0;
  for (const entry of bodyMeshEntries) {
    const pos = entry.mesh.geometry.getAttribute("position");
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(entry.mesh.matrixWorld);
      if (entry.name === "foot") soleY = Math.min(soleY, v.y);
      if (entry.name === "head") skullTop = Math.max(skullTop, v.y);
    }
  }
  // Nearest foot vertex to the skeleton ankle (foot mesh origin is the ankle joint).
  let nearestFootToAnkle = Infinity;
  for (const side of ["left", "right"]) {
    const leg = up.legs[side];
    const footMesh = bodyMeshEntries.find((e) => e.name === "foot" && e.leg === side).mesh;
    const pos = footMesh.geometry.getAttribute("position");
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(footMesh.matrixWorld);
      nearestFootToAnkle = Math.min(nearestFootToAnkle, Math.hypot(v.x - leg.ankle.x, v.y - leg.ankle.y, v.z - leg.ankle.z));
    }
  }
  console.log(`[human-model-acceptance] upright model: sole y=${soleY.toFixed(4)} skull top y=${skullTop.toFixed(4)} eye y=${up.eye.y.toFixed(4)} nearest foot vertex to ankle=${nearestFootToAnkle.toFixed(4)}`);

  // Standing: soles rest 4 mm above the deck, feet stay attached to the shins.
  const standing = standingBodyPose(false, 0);
  body.setPose(standing);
  body.group.updateMatrixWorld(true);
  const standingResults = [];
  for (const side of ["left", "right"]) {
    const leg = standing.legs[side];
    const footMesh = bodyMeshEntries.find((e) => e.name === "foot" && e.leg === side).mesh;
    const pos = footMesh.geometry.getAttribute("position");
    const v = new THREE.Vector3();
    let minClear = Infinity;
    let minV = null;
    let nearestFootToAnkle = Infinity;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(footMesh.matrixWorld);
      const clear = v.y - deckSurfaceY(v.z);
      if (clear < minClear) {
        minClear = clear;
        minV = v.clone();
      }
      nearestFootToAnkle = Math.min(nearestFootToAnkle, Math.hypot(v.x - leg.ankle.x, v.y - leg.ankle.y, v.z - leg.ankle.z));
    }
    const ankleFootGap = dist(leg.foot, leg.ankle);
    console.log(
      `[human-model-acceptance] standing ${side}: sole clearance=${minClear.toFixed(4)} m at [${v3(minV).join(", ")}] ` +
        `footAnchor-ankle gap=${ankleFootGap.toFixed(4)} m nearestFootVertexToAnkle=${nearestFootToAnkle.toFixed(4)} m ` +
        `(ankle=[${v3(leg.ankle).join(", ")}] foot=[${v3(leg.foot).join(", ")}])`,
    );
    standingResults.push({ side, minClear, minV, ankleFootGap, nearestFootToAnkle, leg });
  }

  // Prone and seated: same ankle ↔ foot mesh joint contract.
  const otherResults = [];
  for (const [label, pose] of [["prone", proneBodyPose(false, 0)], ["seated", seatedBodyPose(false, 0)]]) {
    body.setPose(pose);
    body.group.updateMatrixWorld(true);
    for (const side of ["left", "right"]) {
      const leg = pose.legs[side];
      const footMesh = bodyMeshEntries.find((e) => e.name === "foot" && e.leg === side).mesh;
      const pos = footMesh.geometry.getAttribute("position");
      const v = new THREE.Vector3();
      let nearest = Infinity;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(footMesh.matrixWorld);
        nearest = Math.min(nearest, Math.hypot(v.x - leg.ankle.x, v.y - leg.ankle.y, v.z - leg.ankle.z));
      }
      const gap = dist(leg.foot, leg.ankle);
      console.log(`[human-model-acceptance] ${label} ${side}: footAnchor-ankle gap=${gap.toFixed(4)} nearestFootVertexToAnkle=${nearest.toFixed(4)}`);
      otherResults.push({ label, side, gap, nearest });
    }
  }

  const failures = [];
  if (Math.abs(soleY) > 0.002) failures.push(`upright sole must stand on y=0 (got ${soleY.toFixed(4)} m; foot mesh vertical scale/sole offset or footSoleOffset mismatch)`);
  if (!(skullTop >= 1.779 && skullTop <= 1.781)) {
    failures.push(`upright model height (sole -> skull crown) must be 1.779-1.781 m, got ${skullTop.toFixed(4)} m (headCenter=${up.headCenter.y})`);
  }
  if (!(Math.abs(up.eye.y - 1.66) < 0.001)) failures.push(`upright eye height must be 1.66 m (got ${up.eye.y})`);

  for (const r of standingResults) {
    if (!(r.minClear >= 0.002)) {
      failures.push(`standing ${r.side}: sole sinks into the deck (clearance ${r.minClear.toFixed(4)} m at [${v3(r.minV).join(", ")}])`);
    }
    if (!(Math.abs(r.minClear - 0.004) <= 0.002)) {
      failures.push(`standing ${r.side}: sole must rest 4 mm above the deck (got ${r.minClear.toFixed(4)} m)`);
    }
    // human-body.ts: "origin = pose foot anchor ... with the ankle joint at local (0, 0, 0)".
    // The skeleton ankle (shin end) must meet that ankle joint.
    if (!(r.ankleFootGap <= 0.012)) {
      failures.push(
        `standing ${r.side}: skeleton ankle and foot mesh ankle joint are separated by ${r.ankleFootGap.toFixed(4)} m ` +
          `(ankle=[${v3(r.leg.ankle).join(", ")}] foot=[${v3(r.leg.foot).join(", ")}])`,
      );
    }
    if (!(r.nearestFootToAnkle <= 0.06)) {
      failures.push(`standing ${r.side}: foot mesh is detached from the shin end at the ankle (nearest foot vertex ${r.nearestFootToAnkle.toFixed(4)} m away)`);
    }
  }
  for (const r of otherResults) {
    if (!(r.gap <= 0.012)) failures.push(`${r.label} ${r.side}: ankle and foot mesh ankle joint separated by ${r.gap.toFixed(4)} m`);
    if (!(r.nearest <= 0.06)) failures.push(`${r.label} ${r.side}: foot mesh detached from shin end (nearest vertex ${r.nearest.toFixed(4)} m)`);
  }
  assert.deepEqual(failures, [], failures.join(" | "));
});

// ---------------------------------------------------------------------------
// 5. Pose-blend continuity: limb lengths preserved, no detached feet, no pop.
// ---------------------------------------------------------------------------
test("limb segments keep real lengths and body parts stay attached across sit/pop blends (no collapse, no popping)", () => {
  const prone = proneBodyPose(false, 0);
  const seated = seatedBodyPose(false, 0);
  const standing = standingBodyPose(false, 0);
  const failures = [];

  let thighMin = Infinity;
  let thighMax = 0;
  let shinMin = Infinity;
  let shinMax = 0;
  let footErrMax = 0;
  let footErrAt = null;
  for (let i = 0; i <= 24; i++) {
    const sitS = i / 24;
    for (let j = 0; j <= 24; j++) {
      const popS = j / 24;
      for (const side of [-1, 1]) {
        const leg = blendedLegAnchors(seated, standing, side, sitS, popS);
        const thigh = dist(leg.knee, leg.hip);
        const shin = dist(leg.ankle, leg.knee);
        thighMin = Math.min(thighMin, thigh);
        thighMax = Math.max(thighMax, thigh);
        shinMin = Math.min(shinMin, shin);
        shinMax = Math.max(shinMax, shin);
        const footErr = Math.hypot(
          leg.foot.x - leg.ankle.x,
          leg.foot.y - leg.ankle.y,
          leg.foot.z - leg.ankle.z,
        );
        if (footErr > footErrMax) {
          footErrMax = footErr;
          footErrAt = { sitS: f4(sitS), popS: f4(popS), side, ankle: v3(leg.ankle), foot: v3(leg.foot) };
        }
      }
    }
  }
  const restFootGap = dist(prone.legs.right.foot, prone.legs.right.ankle);
  console.log(
    `[human-model-acceptance] blend limb lengths: thigh ${thighMin.toFixed(4)}..${thighMax.toFixed(4)} (target ${HUMAN.thigh}), ` +
      `shin ${shinMin.toFixed(4)}..${shinMax.toFixed(4)} (target ${HUMAN.shin}), ` +
      `max ankle->foot distance ${footErrMax.toFixed(4)} (rest ${restFootGap.toFixed(4)}) at ${JSON.stringify(footErrAt)}`,
  );
  if (!(Math.abs(thighMin - HUMAN.thigh) <= 0.02 && Math.abs(thighMax - HUMAN.thigh) <= 0.02)) {
    failures.push(`thigh length collapses/over-extends during blend: ${thighMin.toFixed(4)}..${thighMax.toFixed(4)} m (must stay ${HUMAN.thigh} ± 0.02)`);
  }
  if (!(Math.abs(shinMin - HUMAN.shin) <= 0.02 && Math.abs(shinMax - HUMAN.shin) <= 0.02)) {
    failures.push(`shin length collapses/over-extends during blend: ${shinMin.toFixed(4)}..${shinMax.toFixed(4)} m (must stay ${HUMAN.shin} ± 0.02)`);
  }
  if (!(Math.abs(footErrMax - restFootGap) <= 0.02)) {
    failures.push(
      `foot anchor detaches from the ankle during blend: ankle->foot distance ranges up to ${footErrMax.toFixed(4)} m ` +
        `(rest ${restFootGap.toFixed(4)} m) at ${JSON.stringify(footErrAt)}`,
    );
  }

  // Blended mesh connectivity: ankle ↔ foot stays attached across the grid.
  let meshFootGapMax = 0;
  let meshFootGapAt = null;
  for (const sitS of [0, 0.25, 0.5, 0.75, 1]) {
    for (const popS of [0, 0.25, 0.5, 0.75, 1]) {
      const pose = blendBodyPose(prone, seated, standing, sitS, popS);
      body.setPose(pose);
      body.group.updateMatrixWorld(true);
      for (const side of ["left", "right"]) {
        const leg = pose.legs[side];
        const footMesh = bodyMeshEntries.find((e) => e.name === "foot" && e.leg === side).mesh;
        const pos = footMesh.geometry.getAttribute("position");
        const v = new THREE.Vector3();
        let nearest = Infinity;
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(footMesh.matrixWorld);
          nearest = Math.min(nearest, Math.hypot(v.x - leg.ankle.x, v.y - leg.ankle.y, v.z - leg.ankle.z));
        }
        if (nearest > meshFootGapMax) {
          meshFootGapMax = nearest;
          meshFootGapAt = { sitS, popS, side, ankle: v3(leg.ankle), foot: v3(leg.foot) };
        }
      }
    }
  }
  console.log(`[human-model-acceptance] blend max foot-mesh vertex distance to ankle = ${meshFootGapMax.toFixed(4)} m at ${JSON.stringify(meshFootGapAt)}`);
  if (!(meshFootGapMax <= 0.06)) {
    failures.push(`foot mesh detaches from the shin during sit/pop blend: nearest foot vertex ${meshFootGapMax.toFixed(4)} m from ankle at ${JSON.stringify(meshFootGapAt)}`);
  }

  // No popping: (a) refining the blend parameter must shrink the maximum
  // step proportionally (continuity, no jump discontinuity), and (b) the
  // real scene pop-up cascade at 60 fps (pose.ts SIT_TAU / POPUP_RISE_CASCADE_TAU
  // and the .12...62 popUpS smoothstep) must not teleport a joint per frame.
  const maxStep = (pathFn, N) => {
    let worst = { d: 0 };
    const keys = ["eye", "hip", "knee", "ankle", "foot"];
    let prev = null;
    for (let i = 0; i <= N; i++) {
      const pose = pathFn(i / N);
      const cur = {
        eye: pose.eye,
        hip: pose.legs.right.hip,
        knee: pose.legs.right.knee,
        ankle: pose.legs.right.ankle,
        foot: pose.legs.right.foot,
      };
      if (prev) {
        for (const k of keys) {
          const d = dist(prev[k], cur[k]);
          if (d > worst.d) worst = { d, k, i, t: i / N };
        }
      }
      prev = cur;
    }
    return worst;
  };
  const sitPath = maxStep((t) => blendBodyPose(prone, seated, standing, sitSmooth(t), 0), 120);
  const popPath = maxStep((t) => blendBodyPose(prone, seated, standing, 0, popSmooth(t)), 120);
  const popPathFine = maxStep((t) => blendBodyPose(prone, seated, standing, 0, popSmooth(t)), 240);
  const sitPathFine = maxStep((t) => blendBodyPose(prone, seated, standing, sitSmooth(t), 0), 240);
  console.log(
    `[human-model-acceptance] blend continuity max step: sit ${sitPath.d.toFixed(4)} -> ${sitPathFine.d.toFixed(4)}, ` +
      `pop ${popPath.d.toFixed(4)} (${popPath.k} @t=${popPath.t.toFixed(3)}) -> ${popPathFine.d.toFixed(4)}`,
  );
  for (const [label, coarse, fine] of [["sit", sitPath, sitPathFine], ["pop", popPath, popPathFine]]) {
    const ratio = fine.d > 1e-9 ? coarse.d / fine.d : 1;
    if (!(ratio > 1.7 && ratio < 2.3)) {
      failures.push(`${label} blend has a discontinuity: max step ${coarse.d.toFixed(4)} at N=120 vs ${fine.d.toFixed(4)} at N=240 (ratio ${ratio.toFixed(2)}, expected ~2)`);
    }
  }

  // Real-time cascade at 60 fps (pose.ts exponential laws: sit decays toward
  // sitTarget with SIT_TAU, pop rises toward popTarget with POPUP_RISE_CASCADE_TAU).
  const simCascade = (label, sitStart, sitTarget, popStart, popTarget, frames, dt = 1 / 60) => {
    let sit = sitStart;
    let pop = popStart;
    let prev = null;
    let worst = { d: 0 };
    for (let f = 0; f <= frames; f++) {
      const sitS = sitSmooth(sit);
      const popS = popSmooth(pop);
      const pose = blendBodyPose(prone, seated, standing, sitS, popS);
      const cur = {
        eye: pose.eye,
        hip: pose.legs.right.hip,
        knee: pose.legs.right.knee,
        ankle: pose.legs.right.ankle,
        foot: pose.legs.right.foot,
      };
      if (prev) {
        for (const k of Object.keys(cur)) {
          const d = dist(prev[k], cur[k]);
          if (d > worst.d) worst = { d, k, frame: f, popS, sitS };
        }
      }
      prev = cur;
      sit = sitTarget + (sit - sitTarget) * Math.exp(-dt / SIT_TAU);
      pop = popTarget + (pop - popTarget) * Math.exp(-dt / POPUP_RISE_CASCADE_TAU);
    }
    console.log(
      `[human-model-acceptance] ${label} 60fps cascade: max joint step/frame ${worst.d.toFixed(4)} m ` +
        `(${worst.k} frame=${worst.frame} popS=${worst.popS?.toFixed(3)} sitS=${worst.sitS?.toFixed(3)})`,
    );
    return worst;
  };
  const popCascade = simCascade("pop-up", 1, 0, 0, 1, 45);
  const sitCascade = simCascade("sit-down", 0, 1, 1, 0, 45);
  if (!(popCascade.d <= 0.12)) {
    failures.push(
      `pop-up cascade teleports a joint: ${popCascade.d.toFixed(4)} m in one 60fps frame (${popCascade.k} at popS=${popCascade.popS.toFixed(3)}) ` +
        `exceeds 0.12 m/frame`,
    );
  }
  if (!(sitCascade.d <= 0.12)) {
    failures.push(`sit-down cascade teleports a joint: ${sitCascade.d.toFixed(4)} m in one 60fps frame (${sitCascade.k})`);
  }
  assert.deepEqual(failures, [], failures.join(" | "));
});

// ---------------------------------------------------------------------------
// 6. Arms attach at skeleton shoulders and use 1.78 m scaled arm lengths.
// ---------------------------------------------------------------------------
test("arm rigs attach at the skeleton shoulder anchors and scale to 1.78 m arm proportions", () => {
  const boardGroup = new THREE.Group();
  const armMat = new THREE.MeshBasicMaterial();
  const left = createArm(-1, armMat);
  const right = createArm(1, armMat);
  boardGroup.add(left.group, right.group);
  boardGroup.updateMatrixWorld(true);
  bindArm(left, boardGroup);
  bindArm(right, boardGroup);
  const rigs = [left, right];

  const restUpper = Math.hypot(ARM_HEADS[3] - ARM_HEADS[0], ARM_HEADS[4] - ARM_HEADS[1], ARM_HEADS[5] - ARM_HEADS[2]);
  const restFore = Math.hypot(ARM_HEADS[6] - ARM_HEADS[3], ARM_HEADS[7] - ARM_HEADS[4], ARM_HEADS[8] - ARM_HEADS[5]);
  const expUpper = restUpper * HUMAN.armScale;
  const expFore = restFore * HUMAN.armScale;
  const params = new Array(10).fill(0);
  sampleArmCycle(0, 0.5, params);

  const poses = [
    ["prone", proneBodyPose(false, 0), 0, 0],
    ["seated", seatedBodyPose(false, 0), 1, 0],
    ["standing", standingBodyPose(false, 0), 0, 1],
  ];
  let attachWorst = { d: 0, at: null };
  let upperWorst = { err: 0, at: null };
  let foreWorst = { err: 0, at: null };
  for (const [label, pose, sit, pop] of poses) {
    for (const rig of rigs) poseArmAndHand(rig, params, 0, 1, pop, -0.055, () => -0.055, 1 / 60, boardGroup, sit, 0, 0);
    for (const rig of rigs) {
      const side = rig.side;
      const shoulder = side > 0 ? pose.shoulders.right : pose.shoulders.left;
      const b0 = rig.bones[0].matrix;
      const b1 = rig.bones[1].matrix;
      const p0 = new THREE.Vector3(ARM_HEADS[0] * side, ARM_HEADS[1], ARM_HEADS[2]).applyMatrix4(b0);
      const p1 = new THREE.Vector3(ARM_HEADS[3] * side, ARM_HEADS[4], ARM_HEADS[5]).applyMatrix4(b0);
      const w1 = new THREE.Vector3(ARM_HEADS[3] * side, ARM_HEADS[4], ARM_HEADS[5]).applyMatrix4(b1);
      const w2 = new THREE.Vector3(ARM_HEADS[6] * side, ARM_HEADS[7], ARM_HEADS[8]).applyMatrix4(b1);
      const attachErr = Math.hypot(p0.x - shoulder.x, p0.y - shoulder.y, p0.z - shoulder.z);
      if (attachErr > attachWorst.d) attachWorst = { d: attachErr, at: `${label} side=${side}` };
      const upperLen = p0.distanceTo(p1);
      const foreLen = w1.distanceTo(w2);
      if (Math.abs(upperLen - expUpper) > upperWorst.err) upperWorst = { err: Math.abs(upperLen - expUpper), at: `${label} side=${side} len=${upperLen.toFixed(4)}` };
      if (Math.abs(foreLen - expFore) > foreWorst.err) foreWorst = { err: Math.abs(foreLen - expFore), at: `${label} side=${side} len=${foreLen.toFixed(4)}` };
    }
  }
  console.log(
    `[human-model-acceptance] arm attach worst=${attachWorst.d.toFixed(4)} m (${attachWorst.at}); ` +
      `upper length worst diff=${upperWorst.err.toFixed(4)} (${upperWorst.at}, expected ${expUpper.toFixed(4)}); ` +
      `fore length worst diff=${foreWorst.err.toFixed(4)} (${foreWorst.at}, expected ${expFore.toFixed(4)})`,
  );
  const failures = [];
  if (!(attachWorst.d <= 0.01)) {
    failures.push(`arm shoulder joint must attach at skeleton shoulder anchor: worst ${attachWorst.d.toFixed(4)} m (${attachWorst.at})`);
  }
  if (!(upperWorst.err <= 0.006)) {
    failures.push(
      `arms.ts upper arm length must equal ARM_HEADS * HUMAN.armScale (${expUpper.toFixed(4)} m); got ${upperWorst.at} ` +
        `(pending arms lane scaling; mesh still at 1.65 m proportions otherwise)`,
    );
  }
  if (!(foreWorst.err <= 0.006)) {
    failures.push(`arms.ts forearm length must equal ARM_HEADS * HUMAN.armScale (${expFore.toFixed(4)} m); got ${foreWorst.at}`);
  }
  assert.deepEqual(failures, [], failures.join(" | "));
});
