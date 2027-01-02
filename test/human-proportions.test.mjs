// Human skeleton proportions contract (src/body-pose.ts).
//
// Proves the one authoritative full-human skeleton: fixed 1.78 m REAL
// dimensions, the three poses (prone / seated / standing) solved from the
// same segment lengths, connected spine/neck/head/eye chains, feet/hands
// placed on the real 7'8" board (2.34 x 0.55 m) without hull penetration,
// and camera eye anchors that are real pose outputs of the skeleton (no
// scene camera constants involved).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BOARD_DIMS } from "../src/board-physics.ts";
import {
  HUMAN,
  EYE_OFFSET,
  BODY_LIMBS,
  DECK_TOP_Y,
  CALM_WATERLINE_Y,
  PRONE_BODY,
  TORSO_CAPSULE,
  boardClearance,
  boardHullHalfWidth,
  deckSurfaceY,
  footOriginForAnkle,
  proneBodyPose,
  proneLegAnchors,
  seatedBodyPose,
  seatedLegAnchors,
  standingBodyPose,
  standingLegAnchors,
  blendedLegAnchors,
  solveKnee,
  torsoShoulder,
} from "../src/body-pose.ts";

const EPS = 1e-9;
const near = (a, b, tol, msg) => {
  assert.ok(
    Math.abs(a - b) <= tol,
    `${msg ? msg + ": " : ""}${a} vs ${b} (diff ${Math.abs(a - b).toExponential(3)} > ${tol})`,
  );
};
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (v) => Math.hypot(v.x, v.y, v.z);
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale = (v, s) => ({ x: v.x * s, y: v.y * s, z: v.z * s });
const fmt = (v) => `(${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)})`;

/** Interior angle at `joint` between segments joint->a and joint->b (deg). */
function jointAngleDeg(joint, a, b) {
  const u = sub(a, joint);
  const v = sub(b, joint);
  return Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (len(u) * len(v))))) * 180 / Math.PI;
}

/** Elbow interior angle from shoulder S, wrist W and arm segment lengths. */
function elbowDeg(S, W, l1, l2) {
  const r = dist(S, W);
  const c = (l1 * l1 + l2 * l2 - r * r) / (2 * l1 * l2);
  return Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
}

/**
 * Existing extruded foot mesh bounds in foot-local coordinates at footScale:
 * shape (x width +-0.076 incl bevel, z from -0.156 toe to +0.158 heel, bevel
 * +-0.010) and extrude y [0.094, 0.146] (bevel 0.010 + depth 0.032 + translate
 * 0.104), all scaled by footScale. Scene Euler order is Rx(pitch) * Ry(yaw).
 */
const FOOT_MESH = {
  xMin: -0.076 * BODY_LIMBS.footScale,
  xMax: 0.076 * BODY_LIMBS.footScale,
  zMin: -(0.156 + 0.010) * BODY_LIMBS.footScale,
  zMax: (0.158 + 0.010) * BODY_LIMBS.footScale,
  yMin: 0.094 * BODY_LIMBS.footScale,
  yMax: 0.146 * BODY_LIMBS.footScale,
};

/** World corners of the foot mesh box for a LegAnchors foot. */
function footCorners(leg) {
  const out = [];
  for (const x of [FOOT_MESH.xMin, FOOT_MESH.xMax]) {
    for (const y of [FOOT_MESH.yMin, FOOT_MESH.yMax]) {
      for (const z of [FOOT_MESH.zMin, FOOT_MESH.zMax]) {
        const cy = Math.cos(leg.footYaw), sy = Math.sin(leg.footYaw);
        const x1 = x * cy + z * sy;
        const y1 = y;
        const z1 = -x * sy + z * cy;
        const cp = Math.cos(leg.footPitch), sp = Math.sin(leg.footPitch);
        out.push({
          x: leg.foot.x + x1,
          y: leg.foot.y + y1 * cp - z1 * sp,
          z: leg.foot.z + y1 * sp + z1 * cp,
        });
      }
    }
  }
  return out;
}

const noseZ = -BOARD_DIMS.length / 2;
const tailZ = BOARD_DIMS.length / 2;

// ---------------------------------------------------------------------------
// 1. Fixed real dimensions
// ---------------------------------------------------------------------------

test("HUMAN: 1.78 m upright chain sums exactly and segments are real proportions", () => {
  const H = HUMAN;
  const upright =
    H.ankleHeight + H.shin + H.thigh + H.torsoLength + H.neckLength + H.headHeight;
  near(upright, 1.78, EPS, "sole -> head top");
  near(H.height, 1.78, EPS);
  near(H.ankleHeight + H.shin + H.thigh, 0.955, EPS, "sole -> hip joint");
  near(H.ankleHeight + H.shin + H.thigh + H.torsoLength, 1.465, EPS, "sole -> shoulder line");
  near(H.neckLength + H.headHeight, 0.315, EPS, "shoulder line -> head top");
  near(H.upperArm + H.foreArm, 0.59, EPS, "shoulder -> wrist");

  // Eye height is the upright skeleton eye: hip line + torso + neck + head center.
  const uprightEye =
    H.ankleHeight + H.shin + H.thigh + H.torsoLength + H.neckLength + H.headCenterFromBottom;
  near(H.eyeHeight, 1.66, EPS);
  near(uprightEye, H.eyeHeight, EPS, "upright eye = skeleton chain");
  assert.ok(H.eyeHeight < H.height && H.eyeHeight > H.height - H.headHeight,
    "eye sits inside the head, not at the top");

  // Real adult proportions (fractions of height).
  assert.ok(H.thigh / H.height > 0.24 && H.thigh / H.height < 0.26, "thigh ~0.253 H");
  assert.ok(H.shin / H.height > 0.235 && H.shin / H.height < 0.245, "shin ~0.242 H");
  assert.ok(H.torsoLength / H.height > 0.28 && H.torsoLength / H.height < 0.29, "torso ~0.287 H");
  assert.ok(H.headHeight / H.height > 0.125 && H.headHeight / H.height < 0.132, "head ~1/7.7 H");
  assert.ok(H.upperArm < H.foreArm + 0.06 && H.upperArm > H.foreArm, "upper arm ~ fore arm");
  assert.ok((H.ankleHeight + H.shin + H.thigh) / H.height > 0.53, "legs slightly over half height");
  near(H.shoulderJointWidth, 0.36, EPS);
  near(H.hipJointWidth, 0.18, EPS);
  near(H.footLength, 0.265, EPS);
  near(H.armScale, 1.065, EPS);

  // Existing MakeHuman arm mesh scaled by armScale lands on the real arm length.
  const MH_UPPER = 0.2777;
  const MH_FORE = 0.2761;
  const scaledUpper = MH_UPPER * H.armScale;
  const scaledFore = MH_FORE * H.armScale;
  near(scaledUpper, 0.2957505, 1e-9, "scaled upper arm");
  near(scaledFore, 0.2940465, 1e-9, "scaled fore arm");
  near(scaledUpper + scaledFore, H.upperArm + H.foreArm, 0.001,
    `scaled MakeHuman arm ${(scaledUpper + scaledFore).toFixed(4)} vs real ${H.upperArm + H.foreArm}`);
  // Per-segment mesh scaling to match the target lengths within 8%.
  assert.ok(Math.abs(scaledUpper - H.upperArm) / H.upperArm < 0.08);
  assert.ok(Math.abs(scaledFore - H.foreArm) / H.foreArm < 0.10);
});

test("shared limb/foot constants stay consistent with the existing foot mesh", () => {
  near(BODY_LIMBS.thigh, 0.45, EPS);
  near(BODY_LIMBS.shin, 0.43, EPS);
  near(BODY_LIMBS.footScale, 0.86, EPS);
  near(BODY_LIMBS.footSoleOffset, 0.094 * 0.86, EPS);
  // Standing ankle at HUMAN.ankleHeight puts the sole 4 mm above the deck.
  near(BODY_LIMBS.footAnkleY - BODY_LIMBS.footSoleOffset, HUMAN.ankleHeight - 0.004, EPS);
  // Foot mesh length (heel->toe incl bevel) at footScale is close to 0.265.
  const meshLen = (FOOT_MESH.zMax - FOOT_MESH.zMin);
  near(meshLen, 0.284, 0.02, "mesh length ~real 0.265 foot");
  // Board constants untouched: real 7'8" x 0.55 m board, deck at 0.099.
  near(BOARD_DIMS.length, 2.34, EPS);
  near(BOARD_DIMS.width, 0.55, EPS);
  near(DECK_TOP_Y, 0.099, EPS);
  near(CALM_WATERLINE_Y, -0.055, EPS);
  assert.ok(TORSO_CAPSULE && typeof TORSO_CAPSULE.radius === "number", "deprecated alias still resolves");
});

// ---------------------------------------------------------------------------
// 2. Shared skeleton invariants for every pose
// ---------------------------------------------------------------------------

function checkSkeleton(label, pose) {
  // Spine chain: spineBase -> spineTop is exactly torsoLength; spineMid lies on it.
  near(dist(pose.spineBase, pose.spineTop), HUMAN.torsoLength, 1e-9, `${label} spine length`);
  near(dist(pose.spineBase, pose.spineMid), HUMAN.torsoLength * 0.36, 1e-9, `${label} spineMid`);
  near(dist(pose.spineMid, pose.spineTop), HUMAN.torsoLength * 0.64, 1e-9);
  near(len(pose.spineUp), 1, 1e-9, `${label} spineUp unit`);
  near(len(pose.torsoRight), 1, 1e-9, `${label} torsoRight unit`);
  near(len(pose.torsoForward), 1, 1e-9, `${label} torsoForward unit`);
  near(dot(pose.spineUp, pose.torsoRight), 0, 1e-9, `${label} spineUp ⟂ torsoRight`);
  near(dot(pose.torsoForward, pose.torsoRight), 0, 1e-9, `${label} forward ⟂ right`);
  near(dot(pose.torsoForward, pose.spineUp), 0, 1e-9, `${label} forward ⟂ up`);
  // Right-handed body frame: forward = spineUp x torsoRight.
  const cross = {
    x: pose.spineUp.y * pose.torsoRight.z - pose.spineUp.z * pose.torsoRight.y,
    y: pose.spineUp.z * pose.torsoRight.x - pose.spineUp.x * pose.torsoRight.z,
    z: pose.spineUp.x * pose.torsoRight.y - pose.spineUp.y * pose.torsoRight.x,
  };
  near(len(sub(cross, pose.torsoForward)), 0, 1e-9, `${label} torsoForward handedness`);

  // Neck/head chain connected to spineTop (neckBase == spineTop).
  near(dist(pose.neckBase, pose.spineTop), 0, 1e-12, `${label} neckBase == spineTop`);
  near(dist(pose.neckBase, pose.neckTop), HUMAN.neckLength, 1e-9, `${label} neck length`);
  near(dist(pose.neckTop, pose.headCenter), HUMAN.headCenterFromBottom, 1e-9,
    `${label} neckTop -> headCenter`);
  near(len(pose.headUp), 1, 1e-9, `${label} headUp unit`);
  near(len(pose.headForward), 1, 1e-9, `${label} headForward unit`);
  near(dot(pose.headUp, pose.headForward), 0, 1e-9, `${label} head axes orthogonal`);
  const headTop = add(pose.headCenter, scale(pose.headUp, HUMAN.headHeight - HUMAN.headCenterFromBottom));
  // Head height from neckTop along headUp: headCenter offset + remaining = headHeight.
  near(HUMAN.headCenterFromBottom + (HUMAN.headHeight - HUMAN.headCenterFromBottom), HUMAN.headHeight, 1e-12);
  near(dist(pose.neckTop, headTop), HUMAN.headHeight, 1e-9, `${label} head spans headHeight from neckTop`);

  // Eye = headCenter + headForward * EYE_OFFSET.forward + headUp * EYE_OFFSET.up.
  const expectedEye = add(
    add(pose.headCenter, scale(pose.headForward, EYE_OFFSET.forward)),
    scale(pose.headUp, EYE_OFFSET.up),
  );
  near(dist(pose.eye, expectedEye), 0, 1e-12, `${label} eye derived from head`);
  near(pose.eyeY, pose.eye.y, 1e-12, `${label} eyeY`);
  near(pose.eyeZ, pose.eye.z, 1e-12, `${label} eyeZ`);
  near(pose.eye.x, 0, 1e-12, `${label} eye on midline`);

  // Shoulders: shoulder joint width 0.36 across torsoRight, centered on spineTop.
  near(dist(pose.shoulders.left, pose.shoulders.right), HUMAN.shoulderJointWidth, 1e-9,
    `${label} shoulder joint width`);
  near(dist(pose.shoulders.left, pose.spineTop), HUMAN.shoulderJointWidth / 2, 1e-9);
  near(dist(pose.shoulders.right, pose.spineTop), HUMAN.shoulderJointWidth / 2, 1e-9);
  assert.ok(dot(sub(pose.shoulders.right, pose.shoulders.left), pose.torsoRight) > 0.36 * 0.999,
    `${label} torsoRight points left->right`);

  // Hips: hip joint width 0.18 centered on spineBase.
  near(dist(pose.hips.left, pose.hips.right), HUMAN.hipJointWidth, 1e-9, `${label} hip joint width`);
  const hipMid = scale(add(pose.hips.left, pose.hips.right), 0.5);
  near(dist(hipMid, pose.spineBase), 0, 1e-12, `${label} spineBase = hip center`);
  assert.ok(pose.hips.left.x < 0 && pose.hips.right.x > 0, `${label} left is -x, right is +x`);

  // Legs: exact segment lengths + connected ankle/foot.
  for (const [name, leg, side] of [["left", pose.legs.left, -1], ["right", pose.legs.right, 1]]) {
    near(dist(leg.hip, leg.knee), HUMAN.thigh, 1e-9, `${label} ${name} thigh`);
    near(dist(leg.knee, leg.ankle), HUMAN.shin, 1e-9, `${label} ${name} shin`);
    // The knee solver only clamps when the hip-ankle distance exceeds reach.
    const d = dist(leg.hip, leg.ankle);
    assert.ok(d < HUMAN.thigh + HUMAN.shin - 0.004 + 1e-9, `${label} ${name} reachable`);
    const footExpect = footOriginForAnkle(leg.ankle, leg.footPitch, leg.footYaw, BODY_LIMBS.footScale);
    near(dist(leg.foot, footExpect), 0, 1e-12, `${label} ${name} foot attached at ankle`);
    assert.ok(side * leg.hip.x > 0, `${label} ${name} hip on its side`);
  }
  near(pose.footScale, BODY_LIMBS.footScale, EPS);
  near(pose.footSoleOffset, BODY_LIMBS.footSoleOffset, EPS);

  // Legacy torso view derives from the same spine.
  near(pose.torso.y, pose.spineMid.y, 1e-12, `${label} torso.y`);
  near(pose.torso.z, pose.spineMid.z, 1e-12, `${label} torso.z`);
  near(pose.torso.rotX, Math.atan2(pose.spineUp.z, pose.spineUp.y), 1e-12, `${label} torso.rotX`);
  // torsoSurfacePoint convention: local +Y rotated by rotX maps to spineUp (y,z).
  near(Math.cos(pose.torso.rotX), pose.spineUp.y, 1e-9, `${label} torso rotX maps +Y -> spineUp.y`);
  near(Math.sin(pose.torso.rotX), pose.spineUp.z, 1e-9, `${label} torso rotX maps +Y -> spineUp.z`);
}

test("standing pose: full athletic surf crouch solved from the real skeleton", () => {
  const pose = standingBodyPose(false, 0);
  checkSkeleton("standing", pose);
  const H = HUMAN;

  // Feet planted flat on the deck, within the hull planform, plausible stance.
  for (const [name, leg] of [["left", pose.legs.left], ["right", pose.legs.right]]) {
    assert.ok(leg.footPitch === 0, `${name} foot flat (footPitch 0)`);
    const soleY = leg.foot.y + BODY_LIMBS.footSoleOffset;
    const deck = deckSurfaceY(leg.foot.z);
    near(soleY, deck + 0.004, 1e-6, `${name} sole rests on deck+4mm`);
    near(leg.ankle.y - soleY, H.ankleHeight - 0.004, 1e-6, `${name} ankle real height above sole`);
    near(leg.ankle.y, deckSurfaceY(leg.ankle.z) + H.ankleHeight, 1e-9, `${name} ankle at ankleHeight`);
    const hullHW = boardHullHalfWidth(leg.foot.z);
    assert.ok(hullHW > 0.2, `${name} foot over the deck planform`);
    const outerEdge = Math.abs(leg.foot.x) + H.footWidth / 2;
    assert.ok(outerEdge < hullHW - 0.05,
      `${name} foot inside rail by >5cm: outer ${outerEdge.toFixed(4)} hull ${hullHW.toFixed(4)}`);
    assert.ok(leg.foot.x * (name === "left" ? -1 : 1) > 0, `${name} foot on its side`);
    // Foot mesh box stays above the deck (no penetration through the board).
    for (const c of footCorners(leg)) {
      assert.ok(c.y >= deckSurfaceY(c.z) - 0.002,
        `${name} foot mesh corner below deck: ${fmt(c)} deck ${deckSurfaceY(c.z).toFixed(4)}`);
    }
    // Clearance of every limb joint above the hull.
    for (const [jn, p] of [["hip", leg.hip], ["knee", leg.knee], ["ankle", leg.ankle]]) {
      assert.ok(boardClearance(p) > 0, `${name} ${jn} inside hull: clearance ${boardClearance(p)}`);
      assert.ok(p.y > deckSurfaceY(p.z), `${name} ${jn} above deck`);
    }
    const kneeDeg = jointAngleDeg(leg.knee, leg.hip, leg.ankle);
    assert.ok(kneeDeg > 75 && kneeDeg < 120,
      `${name} knee bent in an athletic crouch: ${kneeDeg.toFixed(1)} deg`);
  }

  // Staggered stance: left/front foot toward nose, right/back foot toward tail.
  assert.ok(pose.legs.left.ankle.z < pose.legs.right.ankle.z, "front foot toward nose");
  const stanceLength = pose.legs.right.ankle.z - pose.legs.left.ankle.z;
  assert.ok(stanceLength > 0.4 && stanceLength < 0.55, `stance length ${stanceLength.toFixed(3)} m`);
  // Stance outer width (outer edge of foot to outer edge of foot): 0.32-0.38 m.
  const stanceOuter = 2 * (Math.max(Math.abs(pose.legs.left.foot.x), Math.abs(pose.legs.right.foot.x)) + H.footWidth / 2);
  assert.ok(stanceOuter >= 0.32 && stanceOuter <= 0.38,
    `stance outer width ${stanceOuter.toFixed(3)} m within 0.32-0.38`);
  assert.ok(stanceOuter < 0.55, "both feet fit within the 0.55 m board width");

  // Crouch: hips between the feet, knees bent forward, torso leaning forward,
  // head more upright than the torso, eye derived from the skeleton.
  const hipDeckH = pose.spineBase.y - deckSurfaceY(pose.spineBase.z);
  assert.ok(hipDeckH > 0.6 && hipDeckH < 0.78, `hip joint ${hipDeckH.toFixed(3)} m above deck crouched`);
  assert.ok(pose.spineUp.z < -0.35 && pose.spineUp.y > 0.8, "torso leaning forward");
  assert.ok(pose.headUp.y > pose.spineUp.y, "head more upright than the leaning torso");
  assert.ok(pose.legs.left.knee.z < pose.legs.left.hip.z, "front knee bends toward the nose");
  assert.ok(pose.legs.right.knee.z < pose.legs.right.hip.z, "back knee bends toward the nose");
  const eyeDeckH = pose.eye.y - deckSurfaceY(pose.eye.z);
  assert.ok(eyeDeckH > 1.25 && eyeDeckH < 1.55,
    `standing eye ${eyeDeckH.toFixed(3)} m above deck (1.78 m human crouched)`);
  near(pose.eye.y, pose.eyeY, 1e-12);
  assert.ok(Math.abs(pose.legs.left.foot.z) < BOARD_DIMS.length / 2 &&
    Math.abs(pose.legs.right.foot.z) < BOARD_DIMS.length / 2, "feet within board length");
  assert.equal(pose.framingPitch, 0);
});

test("seated pose: hips low, real thighs to low knees, calves/feet outboard underwater", () => {
  const pose = seatedBodyPose(false, 0);
  checkSkeleton("seated", pose);

  for (const [name, leg] of [["left", pose.legs.left], ["right", pose.legs.right]]) {
    const side = name === "left" ? -1 : 1;
    // Hips low on the deck.
    const hipDeckH = leg.hip.y - deckSurfaceY(leg.hip.z);
    near(hipDeckH, 0.075, 1e-9, `${name} hip joint 0.075 m above deck`);
    near(Math.abs(leg.hip.x), HUMAN.hipJointWidth / 2, 1e-9);
    // Ankle below the calm waterline and outboard of the hull.
    assert.ok(leg.ankle.y < CALM_WATERLINE_Y, `${name} ankle below calm waterline: ${leg.ankle.y}`);
    const hullAtAnkle = boardHullHalfWidth(leg.ankle.z);
    assert.ok(hullAtAnkle > 0.2, `${name} ankle is alongside the board, not past the ends`);
    assert.ok(side * leg.ankle.x > hullAtAnkle + 0.1,
      `${name} ankle well outboard: |x| ${Math.abs(leg.ankle.x)} vs hull ${hullAtAnkle}`);
    assert.ok(Math.abs(leg.ankle.z) < BOARD_DIMS.length / 2, `${name} ankle within board length`);
    // Foot hangs fully outside the hull and below the waterline.
    assert.ok(side * leg.foot.x > boardHullHalfWidth(leg.foot.z), `${name} foot origin outboard of hull`);
    assert.ok(leg.foot.y < CALM_WATERLINE_Y, `${name} foot below calm waterline`);
    assert.ok(leg.footPitch < -0.3, `${name} foot toes-down`);
    // Knee low (just above the hip), outboard near the rail, above the deck.
    assert.ok(leg.knee.y > leg.hip.y && leg.knee.y - leg.hip.y < 0.16,
      `${name} knee low: ${(leg.knee.y - leg.hip.y).toFixed(3)} above hip`);
    assert.ok(leg.knee.y > deckSurfaceY(leg.knee.z), `${name} knee above deck`);
    assert.ok(boardClearance(leg.knee) > 0, `${name} knee clearance ${boardClearance(leg.knee)}`);
    assert.ok(side * leg.knee.x > boardHullHalfWidth(leg.knee.z) - 0.02, `${name} knee near/outside rail`);
    assert.ok(leg.knee.z < leg.hip.z, `${name} thigh points forward toward the nose`);
    const kneeDeg = jointAngleDeg(leg.knee, leg.hip, leg.ankle);
    assert.ok(kneeDeg > 80 && kneeDeg < 115, `${name} knee bend ${kneeDeg.toFixed(1)} deg`);
    // No leg joint inside the solid hull.
    for (const [jn, p] of [["hip", leg.hip], ["knee", leg.knee], ["ankle", leg.ankle]]) {
      assert.ok(boardClearance(p) > 0, `${name} ${jn} inside hull (clearance ${boardClearance(p)})`);
    }
    // Foot mesh box never enters the solid board volume.
    for (const c of footCorners(leg)) {
      assert.ok(boardClearance(c) > -1e-6,
        `${name} seated foot mesh corner inside hull: ${fmt(c)} clearance ${boardClearance(c)}`);
    }
  }

  // Torso upright / leaning slightly forward, head and eye derived from spine.
  assert.ok(pose.spineUp.y > 0.95 && pose.spineUp.z < -0.1 && pose.spineUp.z > -0.3,
    "torso upright with slight forward lean");
  assert.ok(pose.eye.y > pose.spineTop.y + 0.1, "eye above the shoulder line");
  const eyeDeckH = pose.eye.y - deckSurfaceY(pose.eye.z);
  assert.ok(eyeDeckH > 0.65 && eyeDeckH < 0.95, `seated eye ${eyeDeckH.toFixed(3)} m above deck`);
  assert.ok(Math.abs(pose.eye.z) < BOARD_DIMS.length / 2, "seated eye over the board");

  // Legacy scalar views stay consistent with the skeleton (arms.ts / scene.ts).
  const r = pose.legs.right;
  near(pose.hipX, Math.abs(r.hip.x), 1e-12);
  near(pose.hipY, r.hip.y, 1e-12);
  near(pose.hipZ, r.hip.z, 1e-12);
  near(pose.kneeX, Math.abs(r.knee.x), 1e-12);
  near(pose.kneeY, r.knee.y, 1e-12);
  near(pose.kneeZ, r.knee.z, 1e-12);
  near(pose.ankleX, Math.abs(r.ankle.x), 1e-12);
  near(pose.ankleY, r.ankle.y, 1e-12);
  near(pose.ankleZ, r.ankle.z, 1e-12);
  near(pose.footX, Math.abs(r.foot.x), 1e-12);
  near(pose.footY, r.foot.y, 1e-12);
  near(pose.footZ, r.foot.z, 1e-12);
  near(pose.shoulderX, Math.abs(pose.shoulders.right.x), 1e-12);
  near(pose.shoulderY, pose.shoulders.right.y, 1e-12);
  near(pose.shoulderZ, pose.shoulders.right.z, 1e-12);
  assert.ok(pose.shoulderX > 0 && pose.shoulderX < 0.2, "seated shoulderX legacy field in metres");
  assert.equal(pose.framingPitch, 0.22);
  assert.equal(pose.fovWiden, 10);
  // seatedLegAnchors mirrors the skeleton legs.
  assert.equal(seatedLegAnchors(pose, -1), pose.legs.left);
  assert.equal(seatedLegAnchors(pose, 1), pose.legs.right);
});

test("prone pose: 1.78 m body fits the 2.34 m board, head up, arms reach hand rest", () => {
  const pose = proneBodyPose(false, 0);
  checkSkeleton("prone", pose);
  const H = HUMAN;

  // Board fit: head top stays inside the nose with >= 0.12 m margin.
  const headTop = add(pose.headCenter, scale(pose.headUp, H.headHeight - H.headCenterFromBottom));
  assert.ok(headTop.z >= noseZ + 0.12,
    `head top z ${headTop.z.toFixed(3)} inside nose ${noseZ} + 0.12 (margin ${(headTop.z - noseZ).toFixed(3)})`);
  assert.ok(headTop.y > pose.spineTop.y, "head lifted above the shoulder line");

  // Feet/ankles near the tail without gross overhang: feet mesh inside tail.
  for (const [name, leg] of [["left", pose.legs.left], ["right", pose.legs.right]]) {
    assert.ok(leg.ankle.z > 0.85, `${name} ankle near the tail: z ${leg.ankle.z}`);
    const corners = footCorners(leg);
    const maxZ = Math.max(...corners.map((c) => c.z));
    const minZ = Math.min(...corners.map((c) => c.z));
    assert.ok(maxZ <= tailZ + 0.05,
      `${name} foot overhangs tail too far: max z ${maxZ.toFixed(3)} vs tail ${tailZ}`);
    assert.ok(maxZ <= tailZ, `${name} foot tip inside tail: ${maxZ.toFixed(3)} <= ${tailZ}`);
    assert.ok(minZ > noseZ, `${name} foot inside board length`);
    // Body/legs clear the hull: every leg joint above the deck (not inside hull).
    for (const [jn, p] of [["hip", leg.hip], ["knee", leg.knee], ["ankle", leg.ankle], ["foot", leg.foot]]) {
      assert.ok(boardClearance(p) > 0, `${name} ${jn} inside hull: clearance ${boardClearance(p)}`);
      assert.ok(p.y > deckSurfaceY(p.z), `${name} ${jn} above deck`);
    }
    // Foot mesh stays above the deck (no board penetration).
    for (const c of corners) {
      assert.ok(c.y >= deckSurfaceY(c.z) + 0.01,
        `${name} prone foot corner reaches deck: ${fmt(c)} deck ${deckSurfaceY(c.z).toFixed(4)}`);
      assert.ok(Math.abs(c.x) < boardHullHalfWidth(c.z) + 0.12,
        `${name} prone foot not grossly outboard: ${fmt(c)}`);
    }
    // Slight natural knee bend, knee lifted above the hip-ankle line but low.
    const kneeDeg = jointAngleDeg(leg.knee, leg.hip, leg.ankle);
    assert.ok(kneeDeg > 135 && kneeDeg < 175, `${name} prone knee nearly straight (${kneeDeg.toFixed(1)} deg)`);
    assert.ok(leg.knee.y - Math.max(leg.hip.y, leg.ankle.y) < 0.15, `${name} knee lift modest`);
  }
  assert.ok(pose.legs.left.ankle.z > noseZ && pose.legs.right.ankle.z < tailZ, "ankles within board");

  // Eye: realistic lifted prone height above the deck and ahead of shoulders.
  const eyeDeckH = pose.eye.y - deckSurfaceY(pose.eye.z);
  assert.ok(eyeDeckH >= 0.30 && eyeDeckH <= 0.36,
    `prone eye ${eyeDeckH.toFixed(3)} m above deck (target 0.30-0.36)`);
  const minShoulderZ = Math.min(pose.shoulders.left.z, pose.shoulders.right.z);
  assert.ok(minShoulderZ - pose.eye.z >= 0.05,
    `eye ahead of shoulder toward nose by ${(minShoulderZ - pose.eye.z).toFixed(3)} m (>= 0.05)`);
  assert.ok(pose.eye.z < pose.shoulders.left.z && pose.eye.z < pose.shoulders.right.z,
    "shoulders behind the eye");
  assert.ok(pose.eye.z > noseZ && pose.eye.y > deckSurfaceY(pose.eye.z), "eye over the board above deck");
  // Head looks forward, not straight down into the deck.
  assert.ok(pose.headForward.z < -0.9 && pose.headForward.y > -0.35 && pose.headForward.y < 0,
    `prone head forward ${fmt(pose.headForward)} looks along the board`);

  // Torso chain lies along the board with the chest arched slightly up.
  assert.ok(pose.spineUp.z < -0.95, "spine runs toward the nose");
  assert.ok(pose.spineBase.y > deckSurfaceY(pose.spineBase.z), "hips on/above deck");
  assert.ok(pose.spineTop.y > pose.spineBase.y, "chest arched above hips");
  assert.ok(pose.spineBase.z > pose.spineTop.z, "hips toward tail, shoulders toward nose");

  // Hand rest targets: on the deck beside the rails, reachable by the real arm.
  const armLen = H.upperArm + H.foreArm;
  for (const [name, S, W] of [
    ["left", pose.shoulders.left, pose.handRest.left],
    ["right", pose.shoulders.right, pose.handRest.right],
  ]) {
    assert.ok(Math.sign(W.x) === Math.sign(S.x) && W.x !== 0, `${name} hand own side`);
    near(W.y, deckSurfaceY(W.z) + PRONE_BODY.handRest.aboveDeck, 1e-12, `${name} wrist above local deck`);
    assert.ok(W.y > deckSurfaceY(W.z), `${name} hand rest above deck (no hull penetration)`);
    const hullHW = boardHullHalfWidth(W.z);
    assert.ok(hullHW > 0.1, `${name} hand rest over the board planform`);
    assert.ok(Math.abs(W.x) < hullHW && Math.abs(W.x) > hullHW - 0.12,
      `${name} hand rest beside the rail: x ${Math.abs(W.x)} hull ${hullHW.toFixed(3)}`);
    assert.ok(W.z < S.z, `${name} hand rest ahead of shoulder toward nose`);
    const reach = dist(S, W);
    assert.ok(reach <= 0.9 * armLen,
      `${name} hand rest reach ${reach.toFixed(3)} <= 90% of ${armLen} (${(0.9 * armLen).toFixed(3)})`);
    assert.ok(reach > 0.3, `${name} reach not collapsed`);
    const elbowReal = elbowDeg(S, W, H.upperArm, H.foreArm);
    assert.ok(elbowReal >= 95 && elbowReal <= 140,
      `${name} elbow ${elbowReal.toFixed(1)} deg within 95-140`);
    // Arms.ts solver still uses the unscaled MakeHuman arm lengths: also natural there.
    const elbowMesh = elbowDeg(S, W, 0.2777, 0.2761);
    assert.ok(elbowMesh >= 95 && elbowMesh <= 140,
      `${name} elbow (unscaled mesh arm) ${elbowMesh.toFixed(1)} deg within 95-140`);
  }
  assert.ok(pose.handRest.left.x < 0 && pose.handRest.right.x > 0, "hand rest targets either side");

  // PRONE_BODY derives from the skeleton (no invisible-only torso anchor system).
  assert.ok(PRONE_BODY.shoulder.x === pose.shoulders.right.x &&
    PRONE_BODY.shoulder.y === pose.shoulders.right.y &&
    PRONE_BODY.shoulder.z === pose.shoulders.right.z, "PRONE_BODY.shoulder = right shoulder joint");
  assert.ok(PRONE_BODY.handRest.x === pose.handRest.right.x, "handRest.x from skeleton hand rest");
  assert.ok(PRONE_BODY.handRest.z === pose.handRest.right.z, "handRest.z from skeleton hand rest");
  near(PRONE_BODY.handRest.aboveDeck, pose.handRest.right.y - deckSurfaceY(pose.handRest.right.z), 1e-12);
  assert.ok(dist(pose.handRest.left, pose.handRest.right) < 0.5, "hands rest near the rails, not spread wide");

  // proneLegAnchors stays single-source with the pose.
  for (const side of [-1, 1]) {
    const leg = proneLegAnchors(side);
    const poseLeg = side < 0 ? pose.legs.left : pose.legs.right;
    near(dist(leg.hip, poseLeg.hip), 0, 1e-12);
    near(dist(leg.knee, poseLeg.knee), 0, 1e-12);
    near(dist(leg.ankle, poseLeg.ankle), 0, 1e-12);
    near(dist(leg.foot, poseLeg.foot), 0, 1e-12);
    assert.equal(leg.footPitch, poseLeg.footPitch);
  }
});

// ---------------------------------------------------------------------------
// 3. Eye anchors are real pose outputs; legacy blends stay compatible
// ---------------------------------------------------------------------------

test("eye anchors are real skeleton outputs with no scene camera constants", () => {
  const src = readFileSync(new URL("../src/body-pose.ts", import.meta.url), "utf8");
  assert.ok(!/RIDE_CAMERA|SCENE_CAMERA/.test(src), "body-pose.ts references no scene camera constants");
  assert.ok(!/from\s+["']\.\/params\.ts["']/.test(src), "body-pose.ts imports no camera params");
  assert.ok(!/from\s+["']three["']/.test(src), "body-pose.ts stays pure (no Three.js import)");

  const prone = proneBodyPose(false, 0);
  const seated = seatedBodyPose(false, 0);
  const stand = standingBodyPose(false, 0);
  for (const [name, pose] of [["prone", prone], ["seated", seated], ["standing", stand]]) {
    // eye is exactly the skeleton eye built from headCenter/headForward/headUp.
    const e = add(
      add(pose.headCenter, scale(pose.headForward, EYE_OFFSET.forward)),
      scale(pose.headUp, EYE_OFFSET.up),
    );
    near(dist(pose.eye, e), 0, 1e-12, `${name} eye = head center + head offsets`);
    near(pose.eyeY, e.y, 1e-12);
    near(pose.eyeZ, e.z, 1e-12);
  }
  // Pose outputs differ and are not the old tuned constants.
  assert.ok(Math.abs(stand.eyeY - 1.02) > 0.2, `standing eye ${stand.eyeY.toFixed(3)} not forced to old 1.02`);
  assert.ok(Math.abs(seated.eyeZ - 0.48) > 0.3, `seated eyeZ ${seated.eyeZ.toFixed(3)} not forced to old 0.48`);
  assert.ok(Math.abs(prone.eyeZ - 0.04) > 0.3, `prone eyeZ ${prone.eyeZ.toFixed(3)} is the skeleton eye`);
  assert.ok(stand.eye.y > seated.eye.y && seated.eye.y > prone.eye.y,
    "eye rises prone -> seated -> standing with the skeleton");
  assert.ok(prone.eye.y > deckSurfaceY(prone.eye.z), "prone eye above deck");
  // Poses are board-local: boardPitch/portrait do not change the skeleton.
  for (const fn of [proneBodyPose, seatedBodyPose, standingBodyPose]) {
    const a = fn(false, 0);
    const b = fn(true, 0.3);
    near(dist(a.eye, b.eye), 0, 1e-12);
  }
});

test("legacy helpers stay compatible with the updated limb lengths", () => {
  const seated = seatedBodyPose(false, 0);
  const stand = standingBodyPose(false, 0);

  // standingLegAnchors mirrors the skeleton legs.
  assert.equal(standingLegAnchors(stand, -1), stand.legs.left);
  assert.equal(standingLegAnchors(stand, 1), stand.legs.right);

  // blendedLegAnchors endpoints reproduce prone / seated / standing legs.
  for (const side of [-1, 1]) {
    const poseProne = side < 0 ? proneBodyPose(false, 0).legs.left : proneBodyPose(false, 0).legs.right;
    const p0 = blendedLegAnchors(seated, stand, side, 0, 0);
    const s1 = blendedLegAnchors(seated, stand, side, 1, 0);
    const u1 = blendedLegAnchors(seated, stand, side, 1, 1);
    const sitLeg = seatedLegAnchors(seated, side);
    const upLeg = standingLegAnchors(stand, side);
    for (const k of ["hip", "knee", "ankle", "foot"]) {
      near(dist(p0[k], poseProne[k]), 0, 1e-12, `blend endpoint prone ${k}`);
      near(dist(s1[k], sitLeg[k]), 0, 1e-12, `blend endpoint seated ${k}`);
      near(dist(u1[k], upLeg[k]), 0, 1e-12, `blend endpoint standing ${k}`);
    }
    // Continuous through the whole sit/pop-up cycle.
    let prev = null;
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      const a = blendedLegAnchors(seated, stand, side, t, 0);
      if (prev) {
        assert.ok(dist(a.ankle, prev.ankle) < 0.12, `sit blend ankle step at t=${t}`);
        assert.ok(dist(a.knee, prev.knee) < 0.08, `sit blend knee step at t=${t}`);
      }
      prev = a;
    }
  }

  // solveKnee returns exact segment lengths within reach.
  const hip = { x: 0, y: 0.68, z: 0 };
  const ankle = { x: 0.2, y: 0.1, z: -0.25 };
  const knee = solveKnee(hip, ankle, HUMAN.thigh, HUMAN.shin, { x: 0, y: 0.2, z: -1 });
  near(dist(hip, knee), HUMAN.thigh, 1e-9);
  near(dist(knee, ankle), HUMAN.shin, 1e-9);

  // Deprecated capsule helper still returns finite anchors (legacy tests/callers).
  const legacy = torsoShoulder(stand.torso, 1);
  assert.ok(Number.isFinite(legacy.x) && Number.isFinite(legacy.y) && Number.isFinite(legacy.z));
});
