// Human skeleton proportions contract (src/body-pose.ts).
//
// Proves the one authoritative full-human skeleton: fixed 1.78 m REAL
// dimensions, the three poses (prone / seated / standing) solved from the
// same segment lengths, connected spine/neck/head/eye chains, feet/hands
// placed on the real 7'8" board (2.34 x 0.55 m) without hull penetration,
// camera eye anchors that are real pose outputs of the skeleton (no scene
// camera constants), the canonical human-body foot contract (foot origin =
// ankle joint, sole 0.075 below), the neck mesh staying >= 0.10 m from the
// eye, and exact limb lengths through the whole sit x pop-up blend.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BOARD_DIMS } from "../src/board-physics.ts";
import {
  HUMAN,
  MAKEHUMAN_ARM,
  EYE_OFFSET,
  BODY_LIMBS,
  STANDING_SOLE_LIFT,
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
 * Canonical human-body foot mesh contract (src/human-body.ts footGeometry):
 * origin = pose `foot` anchor (= ankle joint), local +Y up, -Z toes, sole
 * plane at y = -0.075, length 0.265 (toe z -0.185 .. heel z +0.080), width
 * 0.095 (x +-0.0475). Mesh scales x/z by footScale and y by
 * footSoleOffset/0.075; scene Euler order is Rx(pitch) * Ry(yaw).
 */
const FOOT_MESH = {
  xMin: -0.0475,
  xMax: 0.0475,
  zMin: -0.185,
  zMax: 0.08,
  yMin: -0.075,
  yMax: 0.0,
};

/** World corners of the canonical foot mesh box for a LegAnchors foot. */
function footCorners(leg) {
  const sx = BODY_LIMBS.footScale;
  const sy = BODY_LIMBS.footSoleOffset / 0.075;
  const out = [];
  for (const x of [FOOT_MESH.xMin, FOOT_MESH.xMax]) {
    for (const y of [FOOT_MESH.yMin, FOOT_MESH.yMax]) {
      for (const z of [FOOT_MESH.zMin, FOOT_MESH.zMax]) {
        const lx = x * sx;
        const ly = y * sy;
        const lz = z * sx;
        const cy = Math.cos(leg.footYaw), syaw = Math.sin(leg.footYaw);
        const x1 = lx * cy + lz * syaw;
        const y1 = ly;
        const z1 = -lx * syaw + lz * cy;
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

/**
 * Min distance from the eye to the human-body neck mesh vertices for a pose.
 * Mirrors src/human-body.ts: neck loft spans neckBase - 0.035*dir to
 * neckTop + 0.025*dir with rings at t = 0, 0.35, 0.7, 1.0, rx = [0.058,
 * 0.053, 0.050, 0.049], rz = [0.058, 0.055, 0.052, 0.052], 10 radial
 * segments, limbQuat frame (local +Y along neckDir).
 */
function neckMinDistanceToEye(pose) {
  const dir = sub(pose.neckTop, pose.neckBase);
  const nlen = len(dir);
  const uy = scale(dir, 1 / nlen);
  const ref = Math.abs(uy.x) > 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  const uxRaw = sub(ref, scale(uy, dot(ref, uy)));
  const ux = scale(uxRaw, 1 / len(uxRaw));
  const uz = {
    x: ux.y * uy.z - ux.z * uy.y,
    y: ux.z * uy.x - ux.x * uy.z,
    z: ux.x * uy.y - ux.y * uy.x,
  };
  const start = sub(pose.neckBase, scale(uy, 0.035));
  const total = nlen + 0.035 + 0.025;
  const rings = [
    { y: 0.0, rx: 0.058, rz: 0.058 },
    { y: 0.35, rx: 0.053, rz: 0.055 },
    { y: 0.7, rx: 0.05, rz: 0.052 },
    { y: 1.0, rx: 0.049, rz: 0.052 },
  ];
  let best = Infinity;
  for (const r of rings) {
    for (let j = 0; j < 10; j++) {
      const a = (j / 10) * Math.PI * 2;
      const lx = r.rx * Math.sin(a);
      const lz = r.rz * Math.cos(a);
      const ly = r.y * total;
      const p = {
        x: start.x + ux.x * lx + uy.x * ly + uz.x * lz,
        y: start.y + ux.y * lx + uy.y * ly + uz.y * lz,
        z: start.z + ux.z * lx + uy.z * ly + uz.z * lz,
      };
      const d = dist(p, pose.eye);
      if (d < best) best = d;
    }
  }
  // Caps (ring centers) too.
  for (const y of [0, total]) {
    const p = add(start, scale(uy, y));
    best = Math.min(best, dist(p, pose.eye));
  }
  return best;
}

const noseZ = -BOARD_DIMS.length / 2;
const tailZ = BOARD_DIMS.length / 2;

// ---------------------------------------------------------------------------
// 1. Fixed real dimensions
// ---------------------------------------------------------------------------

test("HUMAN: geometric upright chain is exactly 1.78 m with real proportions", () => {
  const H = HUMAN;
  // Geometric upright mesh chain (human-body head origin = head center, spans
  // +-headHeight/2): sole -> ankle -> knee -> hip -> shoulder -> neckTop ->
  // head center -> head top.
  const hipLine = H.ankleHeight + H.shin + H.thigh;
  const shoulderLine = hipLine + H.torsoLength;
  const neckTop = shoulderLine + H.neckLength;
  const headCenter = neckTop + H.headCenterFromBottom;
  const headTop = headCenter + H.headHeight / 2;
  near(hipLine, 0.955, EPS, "sole -> hip joint");
  near(shoulderLine, 1.465, EPS, "sole -> shoulder line");
  near(H.neckLength + H.headCenterFromBottom + H.headHeight / 2, 0.315, EPS,
    "shoulder line -> head top");
  near(headCenter, 1.665, EPS, "upright head center");
  near(headTop, 1.78, EPS, "geometric upright head top");
  near(H.height, 1.78, EPS);
  near(H.headCenterFromBottom, 0.13, EPS);
  near(H.neckLength, 0.07, EPS);
  near(H.headHeight, 0.23, EPS);

  // Eye height is the upright skeleton eye: head center + EYE_OFFSET.up.
  const uprightEye = headCenter + EYE_OFFSET.up;
  near(H.eyeHeight, 1.66, EPS);
  near(uprightEye, H.eyeHeight, EPS, "upright eye = geometric skeleton chain");
  near(EYE_OFFSET.forward, 0.085, EPS);
  near(EYE_OFFSET.up, -0.005, EPS);
  assert.ok(H.eyeHeight < headTop && H.eyeHeight > headCenter - H.headHeight / 2,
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

  // Arm fields ARE the scaled MakeHuman arm mesh lengths (arms lane scales
  // the mesh by armScale 1.065; upper 0.2777, fore 0.2761).
  near(MAKEHUMAN_ARM.upper, 0.2777, EPS);
  near(MAKEHUMAN_ARM.fore, 0.2761, EPS);
  near(H.upperArm, 0.2777 * 1.065, 1e-12, "upperArm = scaled MakeHuman upper");
  near(H.foreArm, 0.2761 * 1.065, 1e-12, "foreArm = scaled MakeHuman fore");
  near(H.upperArm, 0.2957505, 1e-9);
  near(H.foreArm, 0.2940465, 1e-9);
  near(H.upperArm + H.foreArm, 0.59, 0.001, "shoulder -> wrist ~0.59");
  near(H.upperArm + H.foreArm, 0.589797, 1e-9);
  near(MAKEHUMAN_ARM.upper * H.armScale, H.upperArm, 1e-12);
  near(MAKEHUMAN_ARM.fore * H.armScale, H.foreArm, 1e-12);
});

test("canonical foot contract + shared limb constants match human-body mesh", () => {
  near(BODY_LIMBS.thigh, 0.45, EPS);
  near(BODY_LIMBS.shin, 0.43, EPS);
  near(BODY_LIMBS.footScale, 1.0, EPS);
  near(BODY_LIMBS.footSoleOffset, 0.075, EPS);
  near(BODY_LIMBS.footForward, 0, EPS);
  near(BODY_LIMBS.footAnkleY, 0, EPS);
  near(STANDING_SOLE_LIFT, 0.004, EPS);
  // Foot origin for an ankle IS the ankle (mesh origin = ankle joint).
  for (const [pitch, yaw, scale] of [[0, 0, 1], [-0.65, -0.18, 1], [2.6, 0.18, 1]]) {
    const ankle = { x: 0.1, y: 0.2, z: 0.3 };
    const foot = footOriginForAnkle(ankle, pitch, yaw, scale);
    near(dist(foot, ankle), 0, 1e-12, "footOriginForAnkle = ankle");
  }
  // Canonical foot mesh spans the real foot: 0.265 long, 0.095 wide, sole 0.075 below.
  near(FOOT_MESH.zMax - FOOT_MESH.zMin, 0.265, EPS);
  near(FOOT_MESH.xMax - FOOT_MESH.xMin, 0.095, EPS);
  near(FOOT_MESH.yMin, -BODY_LIMBS.footSoleOffset, EPS);
  near(BODY_LIMBS.footScale * (FOOT_MESH.xMax - FOOT_MESH.xMin), 0.095, EPS);
  near(BODY_LIMBS.footScale * (FOOT_MESH.zMax - FOOT_MESH.zMin), 0.265, EPS);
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
  const headTop = add(pose.headCenter, scale(pose.headUp, HUMAN.headHeight / 2));
  near(dist(pose.neckTop, headTop), HUMAN.headCenterFromBottom + HUMAN.headHeight / 2,
    1e-9, `${label} neckTop -> head top`);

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

  // Legs: exact segment lengths, canonical foot origin = ankle.
  for (const [name, leg, side] of [["left", pose.legs.left, -1], ["right", pose.legs.right, 1]]) {
    near(dist(leg.hip, leg.knee), HUMAN.thigh, 1e-9, `${label} ${name} thigh`);
    near(dist(leg.knee, leg.ankle), HUMAN.shin, 1e-9, `${label} ${name} shin`);
    const d = dist(leg.hip, leg.ankle);
    assert.ok(d < HUMAN.thigh + HUMAN.shin - 0.004 + 1e-9, `${label} ${name} reachable`);
    // Canonical foot contract: foot anchor IS the ankle joint (no offset, no detach).
    near(dist(leg.foot, leg.ankle), 0, 0, `${label} ${name} foot == ankle`);
    assert.ok(side * leg.hip.x > 0, `${label} ${name} hip on its side`);
  }
  near(pose.footScale, 1.0, EPS);
  near(pose.footSoleOffset, 0.075, EPS);

  // Legacy torso view derives from the same spine.
  near(pose.torso.y, pose.spineMid.y, 1e-12, `${label} torso.y`);
  near(pose.torso.z, pose.spineMid.z, 1e-12, `${label} torso.z`);
  near(pose.torso.rotX, Math.atan2(pose.spineUp.z, pose.spineUp.y), 1e-12, `${label} torso.rotX`);
  near(Math.cos(pose.torso.rotX), pose.spineUp.y, 1e-9, `${label} torso rotX maps +Y -> spineUp.y`);
  near(Math.sin(pose.torso.rotX), pose.spineUp.z, 1e-9, `${label} torso rotX maps +Y -> spineUp.z`);

  // Neck mesh stays >= 0.10 m from the eye in every pose.
  const neckEye = neckMinDistanceToEye(pose);
  assert.ok(neckEye >= 0.10,
    `${label} neck mesh min distance to eye ${neckEye.toFixed(4)} >= 0.10`);
}

test("standing pose: full athletic surf crouch solved from the real skeleton", () => {
  const pose = standingBodyPose(false, 0);
  checkSkeleton("standing", pose);
  const H = HUMAN;

  // Feet planted flat on the deck (canonical foot origin = ankle), within the
  // hull planform, plausible stance.
  for (const [name, leg] of [["left", pose.legs.left], ["right", pose.legs.right]]) {
    assert.ok(leg.footPitch === 0, `${name} foot flat (footPitch 0)`);
    near(dist(leg.foot, leg.ankle), 0, 0, `${name} foot anchor = ankle`);
    const deck = deckSurfaceY(leg.ankle.z);
    // Sole plane = ankle + Rx(0)*Ry(yaw)*(0, -0.075, 0) = ankle.y - 0.075.
    const soleClearance = leg.ankle.y - BODY_LIMBS.footSoleOffset - deck;
    near(soleClearance, STANDING_SOLE_LIFT, 1e-9, `${name} sole clearance above deck`);
    near(soleClearance, 0.004, 1e-9, `${name} sole rests at deck + 4 mm`);
    near(leg.ankle.y, deck + H.ankleHeight + STANDING_SOLE_LIFT, 1e-9, `${name} ankle height`);
    near(leg.ankle.y - soleClearance - deck, H.ankleHeight, 1e-9, `${name} ankle real height above sole`);
    const hullHW = boardHullHalfWidth(leg.ankle.z);
    assert.ok(hullHW > 0.2, `${name} foot over the deck planform`);
    assert.ok(leg.ankle.x * (name === "left" ? -1 : 1) > 0, `${name} foot on its side`);
    // Foot mesh box sits inside the rail and above the deck (sole at +4 mm).
    for (const c of footCorners(leg)) {
      const cDeck = deckSurfaceY(c.z);
      assert.ok(c.y >= cDeck + 0.003, `${name} foot mesh corner below deck: ${fmt(c)} deck ${cDeck.toFixed(4)}`);
      const cHull = boardHullHalfWidth(c.z);
      assert.ok(cHull > 0 && Math.abs(c.x) < cHull - 0.05,
        `${name} foot mesh corner inside rail by >5cm: ${fmt(c)} hull ${cHull.toFixed(4)}`);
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
  // Stance outer width (outer foot-edge to outer foot-edge): 0.32-0.38 m.
  const stanceOuter = 2 * (Math.max(Math.abs(pose.legs.left.foot.x), Math.abs(pose.legs.right.foot.x)) + H.footWidth / 2);
  assert.ok(stanceOuter >= 0.32 && stanceOuter <= 0.38,
    `stance outer width ${stanceOuter.toFixed(3)} m within 0.32-0.38`);
  assert.ok(stanceOuter < 0.55, "both feet fit within the 0.55 m board width");

  // Crouch: hips between the feet, knees bent forward, torso leaning forward,
  // head more upright than the torso, eye derived from the skeleton.
  const hipDeckH = pose.spineBase.y - deckSurfaceY(pose.spineBase.z);
  assert.ok(hipDeckH > 0.6 && hipDeckH < 0.78, `hip joint ${hipDeckH.toFixed(3)} m above deck crouched`);
  // Standard relaxed surf posture: torso upright with a gentle 8-15 deg
  // forward lean (owner acceptance <= 20 deg; the older >20.49 deg floor came
  // from a stale contract that forced an over-hunched torso).
  assert.ok(
    pose.spineUp.z < -Math.sin((8 * Math.PI) / 180) &&
      pose.spineUp.z > -Math.sin((15 * Math.PI) / 180) &&
      pose.spineUp.y > 0.94,
    `torso gentle forward lean 8-15 deg (spineUp ${pose.spineUp.z.toFixed(3)})`,
  );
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
    // Hips low on the deck (joint center ~0.13 above it so the human-body
    // shorts/thigh shells clear the deck).
    const hipDeckH = leg.hip.y - deckSurfaceY(leg.hip.z);
    assert.ok(hipDeckH >= 0.12 && hipDeckH <= 0.14,
      `${name} hip joint ${hipDeckH.toFixed(3)} m above deck (0.12-0.14)`);
    near(Math.abs(leg.hip.x), HUMAN.hipJointWidth / 2, 1e-9);
    // Canonical foot: foot anchor = ankle, below the calm waterline, outboard.
    near(dist(leg.foot, leg.ankle), 0, 0, `${name} foot == ankle`);
    assert.ok(leg.ankle.y < CALM_WATERLINE_Y, `${name} ankle below calm waterline: ${leg.ankle.y}`);
    const hullAtAnkle = boardHullHalfWidth(leg.ankle.z);
    assert.ok(hullAtAnkle > 0.2, `${name} ankle is alongside the board, not past the ends`);
    assert.ok(side * leg.ankle.x > hullAtAnkle + 0.1,
      `${name} ankle well outboard: |x| ${Math.abs(leg.ankle.x)} vs hull ${hullAtAnkle}`);
    assert.ok(Math.abs(leg.ankle.z) < BOARD_DIMS.length / 2, `${name} ankle within board length`);
    assert.ok(leg.footPitch < -0.3, `${name} foot toes-down`);
    // Foot mesh hangs fully outside the hull and below the waterline.
    for (const c of footCorners(leg)) {
      assert.ok(c.y < CALM_WATERLINE_Y - 0.02,
        `${name} seated foot mesh corner above/at waterline: ${fmt(c)}`);
      assert.ok(boardClearance(c) > 0,
        `${name} seated foot mesh corner inside hull: ${fmt(c)} clearance ${boardClearance(c)}`);
      assert.ok(side * c.x > boardHullHalfWidth(c.z), `${name} seated foot corner outboard`);
    }
    // Knee near hip level, drawn up on the deck inboard of the rail so the
    // first-person view sees it in portrait + landscape; the shin then crosses
    // the rail to the outboard submerged ankle.
    assert.ok(leg.knee.y > leg.hip.y && leg.knee.y - leg.hip.y < 0.16,
      `${name} knee low: ${(leg.knee.y - leg.hip.y).toFixed(3)} above hip`);
    assert.ok(leg.knee.y > deckSurfaceY(leg.knee.z) + 0.10, `${name} knee above deck`);
    assert.ok(boardClearance(leg.knee) > 0, `${name} knee clearance ${boardClearance(leg.knee)}`);
    assert.ok(side * leg.knee.x > 0.10 && side * leg.knee.x < boardHullHalfWidth(leg.knee.z),
      `${name} knee on own side of the deck inside the rail (x ${leg.knee.x.toFixed(3)})`);
    assert.ok(side * leg.ankle.x > side * leg.knee.x + 0.05, "shin angles outboard from knee to ankle");
    assert.ok(side * leg.ankle.x > boardHullHalfWidth(leg.ankle.z) + 0.1, `${name} shin crosses rail to outboard ankle`);
    assert.ok(leg.knee.z < leg.hip.z, `${name} thigh points forward toward the nose`);
    const kneeDeg = jointAngleDeg(leg.knee, leg.hip, leg.ankle);
    assert.ok(kneeDeg > 80 && kneeDeg < 115, `${name} knee bend ${kneeDeg.toFixed(1)} deg`);
    // No leg joint inside the solid hull.
    for (const [jn, p] of [["hip", leg.hip], ["knee", leg.knee], ["ankle", leg.ankle]]) {
      assert.ok(boardClearance(p) > 0, `${name} ${jn} inside hull (clearance ${boardClearance(p)})`);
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
  near(pose.footY, pose.ankleY, 1e-12, "legacy footY == ankleY (canonical foot)");
  near(pose.shoulderX, Math.abs(pose.shoulders.right.x), 1e-12);
  near(pose.shoulderY, pose.shoulders.right.y, 1e-12);
  near(pose.shoulderZ, pose.shoulders.right.z, 1e-12);
  assert.ok(pose.shoulderX > 0 && pose.shoulderX < 0.2, "seated shoulderX legacy field in metres");
  // Seated framing: drawn-up knees + rail hands in both frusta (portrait +
  // landscape) with the horizon still visible at the calm board pitches.
  assert.equal(pose.framingPitch, 0.26);
  assert.equal(pose.fovWiden, 20);
  assert.equal(seatedLegAnchors(pose, -1), pose.legs.left);
  assert.equal(seatedLegAnchors(pose, 1), pose.legs.right);
});

test("prone pose: 1.78 m body fits the 2.34 m board, head up, arms reach hand rest", () => {
  const pose = proneBodyPose(false, 0);
  checkSkeleton("prone", pose);
  const H = HUMAN;

  // Board fit: head top stays inside the nose with >= 0.12 m margin.
  const headTop = add(pose.headCenter, scale(pose.headUp, H.headHeight / 2));
  assert.ok(headTop.z >= noseZ + 0.12,
    `head top z ${headTop.z.toFixed(3)} inside nose ${noseZ} + 0.12 (margin ${(headTop.z - noseZ).toFixed(3)})`);
  assert.ok(headTop.y > pose.spineTop.y, "head lifted above the shoulder line");

  // Feet/ankles near the tail without gross overhang: foot mesh inside tail.
  for (const [name, leg] of [["left", pose.legs.left], ["right", pose.legs.right]]) {
    near(dist(leg.foot, leg.ankle), 0, 0, `${name} foot == ankle`);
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
      assert.ok(Math.abs(c.x) < boardHullHalfWidth(c.z) + 0.02,
        `${name} prone foot not grossly outboard: ${fmt(c)}`);
    }
    // Slightly bent natural knees (well inside the 0.88 m reach so the sit-up
    // knee solve stays smooth): 120-165 deg, modest lift.
    const kneeDeg = jointAngleDeg(leg.knee, leg.hip, leg.ankle);
    assert.ok(kneeDeg > 120 && kneeDeg < 165, `${name} prone knee slightly bent (${kneeDeg.toFixed(1)} deg)`);
    assert.ok(leg.knee.y - Math.max(leg.hip.y, leg.ankle.y) < 0.18, `${name} knee lift modest`);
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
  assert.ok(pose.headForward.z < -0.9 && pose.headForward.y > -0.35 && pose.headForward.y < 0,
    `prone head forward ${fmt(pose.headForward)} looks along the board`);

  // Torso chain lies along the board with the chest arched slightly up.
  assert.ok(pose.spineUp.z < -0.95, "spine runs toward the nose");
  assert.ok(pose.spineBase.y > deckSurfaceY(pose.spineBase.z), "hips on/above deck");
  assert.ok(pose.spineTop.y > pose.spineBase.y, "chest arched above hips");
  assert.ok(pose.spineBase.z > pose.spineTop.z, "hips toward tail, shoulders toward nose");

  // Hand rest targets: on the deck beside the rails, reachable by the real arm.
  const armLen = H.upperArm + H.foreArm;
  near(armLen, 0.589797, 1e-9);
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
    const elbowMesh = elbowDeg(S, W, MAKEHUMAN_ARM.upper, MAKEHUMAN_ARM.fore);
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

test("blendedLegAnchors keeps exact limb lengths and attached feet across the sit x pop grid", () => {
  const seated = seatedBodyPose(false, 0);
  const stand = standingBodyPose(false, 0);
  const prone = proneBodyPose(false, 0);

  // 17 x 17 sit x pop grid: exact thigh/shin lengths, foot == ankle, joints clear deck hull.
  for (let i = 0; i <= 16; i++) {
    for (let j = 0; j <= 16; j++) {
      const sitS = i / 16;
      const popUpS = j / 16;
      for (const side of [-1, 1]) {
        const leg = blendedLegAnchors(seated, stand, side, sitS, popUpS);
        near(dist(leg.hip, leg.knee), HUMAN.thigh, 1e-9,
          `grid(${sitS.toFixed(2)},${popUpS.toFixed(2)}) side ${side} thigh`);
        near(dist(leg.knee, leg.ankle), HUMAN.shin, 1e-9,
          `grid(${sitS.toFixed(2)},${popUpS.toFixed(2)}) side ${side} shin`);
        near(dist(leg.foot, leg.ankle), 0, 0,
          `grid(${sitS.toFixed(2)},${popUpS.toFixed(2)}) side ${side} foot == ankle`);
        // Hip/ankle/knee never inside the solid hull (above deck or outboard).
        for (const [jn, p] of [["hip", leg.hip], ["knee", leg.knee], ["ankle", leg.ankle]]) {
          assert.ok(boardClearance(p) > 0,
            `grid(${sitS.toFixed(2)},${popUpS.toFixed(2)}) side ${side} ${jn} in hull: clearance ${boardClearance(p)}`);
        }
      }
    }
  }
  // Dense sit x pop grid continuity: advancing sitS or popUpS by 1/120 (one
  // 120 fps frame of a 1 s transition, all directions including the diagonal)
  // moves no joint by more than 0.03 m.
  const D = 1 / 120;
  let maxDenseStep = 0;
  for (let i = 0; i <= 12; i++) {
    for (let j = 0; j <= 12; j++) {
      const sitS = i / 12;
      const popUpS = j / 12;
      for (const side of [-1, 1]) {
        const a = blendedLegAnchors(seated, stand, side, sitS, popUpS);
        for (const [ds, dp] of [[D, 0], [0, D], [D, D], [-D, 0], [0, -D]]) {
          const ns = sitS + ds;
          const np = popUpS + dp;
          if (ns < 0 || ns > 1 || np < 0 || np > 1) continue;
          const b = blendedLegAnchors(seated, stand, side, ns, np);
          for (const k of ["hip", "knee", "ankle", "foot"]) {
            maxDenseStep = Math.max(maxDenseStep, dist(a[k], b[k]));
          }
        }
      }
    }
  }
  assert.ok(maxDenseStep <= 0.03,
    `max joint step per 1/120 parameter step over the sit x pop grid ${maxDenseStep.toFixed(4)} <= 0.03`);
  // Eye blend (linear between pose eye anchors) stays smooth too.
  const eyeStepSit = dist(prone.eye, seated.eye) / 60;
  const eyeStepPop = dist(seated.eye, stand.eye) / 60;
  assert.ok(eyeStepSit <= 0.03 && eyeStepPop <= 0.03,
    `eye steps sit ${eyeStepSit.toFixed(4)} pop ${eyeStepPop.toFixed(4)} <= 0.03`);

  // Endpoints reproduce prone / seated / standing legs exactly.
  for (const side of [-1, 1]) {
    const poseProne = side < 0 ? prone.legs.left : prone.legs.right;
    const sitLeg = seatedLegAnchors(seated, side);
    const upLeg = standingLegAnchors(stand, side);
    const p0 = blendedLegAnchors(seated, stand, side, 0, 0);
    const s1 = blendedLegAnchors(seated, stand, side, 1, 0);
    const u1 = blendedLegAnchors(seated, stand, side, 1, 1);
    for (const k of ["hip", "knee", "ankle", "foot"]) {
      near(dist(p0[k], poseProne[k]), 0, 1e-9, `blend endpoint prone ${k}`);
      near(dist(s1[k], sitLeg[k]), 0, 1e-9, `blend endpoint seated ${k}`);
      near(dist(u1[k], upLeg[k]), 0, 1e-9, `blend endpoint standing ${k}`);
    }
  }

  // 1/120 s frame steps with a 0.5 s transition (parameter advances 1/60 per
  // frame): sit-up (pop 0) and pop-up (sit 1) paths stay <= 0.03 m/frame.
  for (const [name, at] of [
    ["sit-up", (u) => [u, 0]],
    ["pop-up", (u) => [1, u]],
  ]) {
    const frames = 60;
    let prev = null;
    let maxHip = 0, maxKnee = 0, maxAnkle = 0;
    for (let k = 0; k <= frames; k++) {
      const [sitS, popUpS] = at(k / frames);
      const cur = [blendedLegAnchors(seated, stand, -1, sitS, popUpS), blendedLegAnchors(seated, stand, 1, sitS, popUpS)];
      if (prev) {
        for (let q = 0; q < 2; q++) {
          maxHip = Math.max(maxHip, dist(cur[q].hip, prev[q].hip));
          maxKnee = Math.max(maxKnee, dist(cur[q].knee, prev[q].knee));
          maxAnkle = Math.max(maxAnkle, dist(cur[q].ankle, prev[q].ankle));
        }
      }
      prev = cur;
    }
    assert.ok(maxHip <= 0.03, `${name} max hip step ${maxHip.toFixed(4)} <= 0.03`);
    assert.ok(maxKnee <= 0.03, `${name} max knee step ${maxKnee.toFixed(4)} <= 0.03`);
    assert.ok(maxAnkle <= 0.03, `${name} max ankle step ${maxAnkle.toFixed(4)} <= 0.03`);
  }
});

test("legacy helpers stay compatible with the updated limb lengths", () => {
  const seated = seatedBodyPose(false, 0);
  const stand = standingBodyPose(false, 0);

  // standingLegAnchors mirrors the skeleton legs.
  assert.equal(standingLegAnchors(stand, -1), stand.legs.left);
  assert.equal(standingLegAnchors(stand, 1), stand.legs.right);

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
