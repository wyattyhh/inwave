// First-person body pose definitions in board-local coordinates.
//
// Board frame: x right, y up, z tail-positive; the nose points toward -z and
// the deck top sits near y = 0.099. Every anchor here is pure data/geometry so
// the renderer, the arms solver and the geometry regression tests read the
// exact same numbers. No DOM or Three.js imports.
//
// One authoritative skeleton (HUMAN, 1.78 m upright) owns every pose:
//   prone  - full body lying on the deck, chest/hips down, head lifted to
//            look forward, arms reaching to hand rest targets beside the rails
//   seated - hips low on the deck, real-length thighs forward to low knees,
//            shins/feet hanging outboard into the water
//   stand  - athletic surf crouch, staggered feet planted on the deck
//
// Every pose returns a FullBodyPose solved from the same real segment lengths
// (HUMAN). The first-person camera eye is a pose output (eye = headCenter +
// head offsets), never an independent tuned camera constant. Legacy scalar
// fields (seated shoulderX/Y/Z, standing shoulders, TorsoPose, ...) are kept
// as compatibility views of the same skeleton.

import { BOARD_DIMS } from "./board-physics.ts";

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/**
 * Deck top height in boardGroup-local coordinates (boardMesh.position.y 0.028
 * + extrusion depth 0.055 + bevel 0.016 + the same nose/tail rocker the
 * welded board geometry uses). Every body anchor is expressed relative to
 * THIS surface, never to the water surface.
 */
export const DECK_TOP_Y = 0.099;

export function deckSurfaceY(lz: number): number {
  const halfL = BOARD_DIMS.length / 2;
  const noseT = Math.max(0, Math.min(1, (-lz - halfL * 0.55) / (halfL * 0.45)));
  const tailT = Math.max(0, Math.min(1, (lz - halfL * 0.62) / (halfL * 0.38)));
  return (
    DECK_TOP_Y +
    0.06 * (0.5 - 0.5 * Math.cos(noseT * Math.PI)) +
    0.02 * tailT * tailT
  );
}

/**
 * Single source of truth for the board outline. The scene builds its
 * ExtrudeGeometry from traceBoardOutline() and every body/arm collision test
 * reads boardHullHalfWidth()/boardRailHalfWidth() derived from the same cubic
 * and quadratic curves, so the rendered hull and the clearance math can never
 * drift apart. Shape space is (x, y) with +y toward the nose; board-local z is
 * -y. Bevel size matches the extruded hull exactly.
 */
export const BOARD_OUTLINE = {
  halfWidth: BOARD_DIMS.width / 2,
  halfLength: BOARD_DIMS.length / 2,
  depth: 0.055,
  bevelSize: 0.014,
  bevelThickness: 0.016,
  bevelSegments: 4,
  curveSegments: 48,
  /** boardMesh.position.y: hull bottom = 0.012, deck top = 0.099. */
  meshOffsetY: 0.028,
  hullBottomY: 0.028 - 0.016,
  hullTopY: DECK_TOP_Y,
} as const;

interface ShapeSink {
  moveTo(x: number, y: number): unknown;
  bezierCurveTo(
    c1x: number, c1y: number,
    c2x: number, c2y: number,
    x: number, y: number,
  ): unknown;
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): unknown;
}

/** Trace the owner's reference outline into a THREE.Shape (or any sink). */
export function traceBoardOutline(shape: ShapeSink): void {
  const halfW = BOARD_OUTLINE.halfWidth;
  const halfL = BOARD_OUTLINE.halfLength;
  shape.moveTo(0, halfL);
  shape.bezierCurveTo(halfW * 0.82, halfL * 0.985, halfW, halfL * 0.72, halfW, halfL * 0.3);
  shape.bezierCurveTo(halfW, -halfL * 0.25, halfW * 0.88, -halfL * 0.78, halfW * 0.55, -halfL * 0.985);
  shape.quadraticCurveTo(0, -halfL * 1.01, -halfW * 0.55, -halfL * 0.985);
  shape.bezierCurveTo(-halfW * 0.88, -halfL * 0.78, -halfW, -halfL * 0.25, -halfW, halfL * 0.3);
  shape.bezierCurveTo(-halfW, halfL * 0.72, -halfW * 0.82, halfL * 0.985, 0, halfL);
}

function cubicAt(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

function solveCubicY(y0: number, y1: number, y2: number, y3: number, target: number): number {
  let lo = 0;
  let hi = 1;
  const fa = y0 - target;
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) * 0.5;
    const fm = cubicAt(y0, y1, y2, y3, m) - target;
    if (fm * fa <= 0) hi = m;
    else lo = m;
  }
  return (lo + hi) * 0.5;
}

/**
 * Maximum hull half-width (x) at board-local z, including the extrusion
 * bevel. Returns 0 outside the board's planform. Conservative to within
 * ~1 mm of the rendered mesh (which also over-samples the curves at 48
 * segments), so clearance >= 0 means the real hull is also clear.
 */
export function boardHullHalfWidth(z: number): number {
  const halfW = BOARD_OUTLINE.halfWidth;
  const halfL = BOARD_OUTLINE.halfLength;
  const bevel = BOARD_OUTLINE.bevelSize;
  const tailMaxZ = halfL * 0.9975;
  if (z < -halfL || z > tailMaxZ) return 0;
  const Y = -z;
  if (Y >= halfL * 0.3) {
    const t = solveCubicY(halfL, halfL * 0.985, halfL * 0.72, halfL * 0.3, Y);
    return cubicAt(0, halfW * 0.82, halfW, halfW, t) + bevel;
  }
  if (Y >= -halfL * 0.985) {
    const t = solveCubicY(halfL * 0.3, -halfL * 0.25, -halfL * 0.78, -halfL * 0.985, Y);
    return cubicAt(halfW, halfW, halfW * 0.88, halfW * 0.55, t) + bevel;
  }
  const y0 = -halfL * 0.985;
  const ym = -halfL * 1.01;
  const q = (Y - y0) / (2 * (ym - y0));
  if (q > 0.25 || q < 0) return 0;
  return halfW * 0.55 * Math.sqrt(Math.max(0, 1 - 4 * q)) + bevel;
}

/** Rail half-width used by hands/legs when sitting on the board. */
export function boardRailHalfWidth(z: number): number {
  return boardHullHalfWidth(z);
}

/**
 * Board-local calm-sea waterline: the floating board settles at heave 0.055
 * on a flat sea (stepBoard equilibrium), so the sea surface sits ~5.5 cm
 * below the boardGroup origin (pitch +-0.035 moves it +-1 cm along the body).
 * Seated ankles/feet are asserted below this line.
 */
export const CALM_WATERLINE_Y = -0.055;

/** MakeHuman arm mesh bone lengths before scaling (metres). */
export const MAKEHUMAN_ARM = {
  upper: 0.2777,
  fore: 0.2761,
} as const;

/**
 * Fixed real human dimensions (metres), upright barefoot, 1.78 m tall.
 * Upright geometric chain (matches human-body's head whose origin is the head
 * center and spans +-headHeight/2):
 *   ankleHeight (sole -> ankle) 0.075 + shin 0.43 + thigh 0.45 = 0.955
 *   + torsoLength 0.51 = 1.465 (shoulder joint line)
 *   + neckLength 0.07 = 1.535 (neckTop)
 *   + headCenterFromBottom 0.13 = 1.665 (head center)
 *   + headHeight/2 0.115 = 1.78 (head top).
 * neckLength is 0.07 and headCenterFromBottom 0.13 (not 0.085 / 0.115) so the
 * neck mesh, which human-body extends 0.025 past neckTop into the skull, ends
 * >= 0.105 m below the head center and stays >= 0.10 m from the eye.
 * Upright eye height = 1.665 + EYE_OFFSET.up (-0.005) = 1.66.
 * Arms: the MakeHuman arm mesh scaled by armScale 1.065 IS the real arm
 * (upper 0.2957505 + fore 0.2940465 = 0.589797 m ~ shoulder -> wrist 0.59).
 */
export const HUMAN = {
  height: 1.78,
  ankleHeight: 0.075,
  shin: 0.43,
  thigh: 0.45, // sole -> hip joint = 0.955
  torsoLength: 0.51, // hip joint line -> shoulder joint line
  neckLength: 0.07, // shoulder line -> neckTop (head bottom overlap)
  headHeight: 0.23, // shoulder line -> head top = 0.315; total 1.78
  eyeHeight: 1.66, // upright eye height (head center 1.665 + EYE_OFFSET.up)
  headWidth: 0.155,
  headDepth: 0.195,
  headCenterFromBottom: 0.13, // neckTop -> head center (clears neck from eye)
  shoulderJointWidth: 0.36,
  shoulderOuterWidth: 0.42,
  chestWidth: 0.34,
  chestDepth: 0.23,
  waistWidth: 0.29,
  waistDepth: 0.19,
  hipJointWidth: 0.18,
  hipOuterWidth: 0.35,
  upperArm: MAKEHUMAN_ARM.upper * 1.065, // 0.2957505
  foreArm: MAKEHUMAN_ARM.fore * 1.065, // 0.2940465; shoulder -> wrist = 0.589797
  handLength: 0.19,
  /** Existing MakeHuman arm mesh (upper 0.2777, fore 0.2761) -> 0.5898 m. */
  armScale: 1.065,
  footLength: 0.265,
  footWidth: 0.095,
} as const;

/**
 * Eye position inside the head, in head-local axes (headForward, headUp).
 * Forward 0.085 m of the head center sits near the face plane (headDepth
 * 0.195); up -0.005 keeps the upright eye at eyeHeight 1.66 below the head
 * center at 1.665 (head spans +-headHeight/2).
 */
export const EYE_OFFSET = {
  forward: 0.085,
  up: -0.005,
} as const;

/** Waist center position along the hip-joint -> shoulder-joint line. */
const WAIST_FRACTION = 0.36;

/** Sole clearance above the local deck for standing feet (metres). */
export const STANDING_SOLE_LIFT = 0.004;

/**
 * Shared limb and foot dimensions (metres in board-local space). Limb lengths
 * come straight from HUMAN. Foot contract = human-body canonical foot mesh:
 * origin of the foot mesh IS the ankle joint (`LegAnchors.foot = ankle`),
 * local +Y up, -Z toes, sole plane at local y = -0.075 (= footSoleOffset),
 * length 0.265, width 0.095, scaled by footScale 1.0. No forward offset, no
 * ankle offset: footForward = 0, footAnkleY = 0.
 */
export const BODY_LIMBS = {
  thigh: HUMAN.thigh,
  shin: HUMAN.shin,
  footScale: 1.0,
  /** Sole plane below the foot anchor (mesh origin = ankle): canonical 0.075. */
  footSoleOffset: 0.075,
  /** Foot origin sits on the ankle (canonical contract): no forward offset. */
  footForward: 0,
  /** Ankle joint sits at the foot mesh origin (canonical contract). */
  footAnkleY: 0,
  /** Slimmer shin radii: seated shins pass outside the rail for clearance. */
  shinRadiusKnee: 0.034,
  shinRadiusAnkle: 0.024,
  /** Relaxed seated foot hangs toes-down underwater. */
  seatedFootPitch: -0.65,
} as const;

/**
 * Foot mesh origin for an ankle hung at `footPitch` (rotation.x, negative =
 * toes down) with `footYaw` (rotation.y). Canonical human-body foot contract:
 * the foot mesh origin IS the ankle joint, so the returned foot anchor equals
 * the ankle; pitch/yaw rotate the mesh about that same point. Signature kept
 * for existing callers (pitch/yaw/scale are consumed by the mesh transform).
 */
export function footOriginForAnkle(
  ankle: Vec3Like,
  footPitch: number,
  footYaw: number,
  scale: number = BODY_LIMBS.footScale,
): Vec3Like {
  void footPitch;
  void footYaw;
  void scale;
  return { x: ankle.x, y: ankle.y, z: ankle.z };
}

/** Signed clearance outside the solid hull (positive = clear, negative = inside). */
export function boardClearance(p: Vec3Like): number {
  const hw = boardHullHalfWidth(p.z);
  if (hw <= 0) return Infinity;
  const top = deckSurfaceY(p.z);
  const side = Math.abs(p.x) - hw;
  const above = p.y - top;
  return Math.max(side, above);
}

// --- Small vector helpers (pure, allocation-only; no Three.js) ---------------

function vAdd(a: Vec3Like, b: Vec3Like): Vec3Like {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function vSub(a: Vec3Like, b: Vec3Like): Vec3Like {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function vScale(a: Vec3Like, s: number): Vec3Like {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

function vDot(a: Vec3Like, b: Vec3Like): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function vCross(a: Vec3Like, b: Vec3Like): Vec3Like {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function vLen(a: Vec3Like): number {
  return Math.hypot(a.x, a.y, a.z);
}

function vNorm(a: Vec3Like): Vec3Like {
  const l = vLen(a) || 1;
  return { x: a.x / l, y: a.y / l, z: a.z / l };
}

/** Unit component of `a` perpendicular to unit `axis` (falls back if parallel). */
function vOrtho(a: Vec3Like, axis: Vec3Like): Vec3Like {
  const d = vDot(a, axis);
  const p = vSub(a, vScale(axis, d));
  if (vLen(p) < 1e-6) {
    const alt = Math.abs(axis.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: -1 };
    return vNorm(vSub(alt, vScale(axis, vDot(alt, axis))));
  }
  return vNorm(p);
}

/** Orthonormal body frame from a spine direction: (up, right, forward). */
function bodyFrame(torsoRightHint: Vec3Like, spineUpIn: Vec3Like): {
  spineUp: Vec3Like;
  torsoRight: Vec3Like;
  torsoForward: Vec3Like;
} {
  const spineUp = vNorm(spineUpIn);
  // torsoRight must be perpendicular to spineUp; keep the hint's sign.
  const torsoRight = vOrtho(torsoRightHint, spineUp);
  // Chest-facing normal: upright (spineUp +y) -> -z; leaning forward tilts it
  // down-forward, matching rotation.x = atan2(spineUp.z, spineUp.y).
  const torsoForward = vNorm(vCross(spineUp, torsoRight));
  return { spineUp, torsoRight, torsoForward };
}

/**
 * Deprecated capsule dimensions, kept only so torsoSurfacePoint/torsoShoulder
 * still resolve for legacy callers. Poses no longer derive shoulders from it:
 * shoulders come from the authoritative skeleton (spineTop +- shoulder width).
 */
export const TORSO_CAPSULE = {
  radius: 0.145,
  length: 0.26,
  xScale: 1.12,
  zScale: 0.72,
  halfHeight: 0.13 + 0.145,
  shoulderLocalX: 0.145 * 1.12 * 0.95,
  shoulderLocalY: 0.13,
} as const;

export interface TorsoPose {
  y: number;
  z: number;
  rotX: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
}

export interface LegAnchors {
  hip: Vec3Like;
  knee: Vec3Like;
  ankle: Vec3Like;
  /** Foot mesh origin = ankle joint (canonical contract); sole plane at foot.y - footSoleOffset at pitch 0. */
  foot: Vec3Like;
  footYaw: number;
  /** Foot mesh rotation.x: 0 = flat deck stance, negative = toes down underwater. */
  footPitch: number;
}

/**
 * Authoritative full-body skeleton output in board-local metres (x right,
 * y up, z tail-positive). Segment lengths are exactly the HUMAN dimensions
 * and every chain is connected: spineBase -> spineTop (torsoLength),
 * spineTop == neckBase -> neckTop (neckLength), neckTop -> headCenter
 * (headCenterFromBottom), eye = headCenter + headForward * EYE_OFFSET.forward
 * + headUp * EYE_OFFSET.up.
 */
export interface FullBodyPose {
  /** Eye midpoint = first-person camera anchor. */
  eye: Vec3Like;
  headCenter: Vec3Like;
  headUp: Vec3Like;
  headForward: Vec3Like;
  neckBase: Vec3Like;
  neckTop: Vec3Like;
  /** Pelvis / hip-joint-line center. */
  spineBase: Vec3Like;
  /** Waist center. */
  spineMid: Vec3Like;
  /** Shoulder-line center / chest top. */
  spineTop: Vec3Like;
  spineUp: Vec3Like;
  /** Unit across shoulders (left -> right). */
  torsoRight: Vec3Like;
  /** Unit chest facing normal. */
  torsoForward: Vec3Like;
  shoulders: { left: Vec3Like; right: Vec3Like };
  hips: { left: Vec3Like; right: Vec3Like };
  legs: { left: LegAnchors; right: LegAnchors };
  /** Legacy torso view derived from the same skeleton (spineMid + rotX). */
  torso: TorsoPose;
  eyeY: number;
  eyeZ: number;
  framingPitch: number;
  fovWiden: number;
  footScale: number;
  footSoleOffset: number;
}

interface FullBodyInput {
  spineBase: Vec3Like;
  spineUp: Vec3Like;
  torsoRight?: Vec3Like;
  neckDir: Vec3Like;
  headUp: Vec3Like;
  headForward: Vec3Like;
  legs: { left: LegAnchors; right: LegAnchors };
  framingPitch: number;
  fovWiden: number;
}

/** Solve the one full skeleton from a spine/neck/head frame and leg chains. */
function buildFullBody(input: FullBodyInput): FullBodyPose {
  const { spineUp, torsoRight, torsoForward } = bodyFrame(
    input.torsoRight ?? { x: 1, y: 0, z: 0 },
    input.spineUp,
  );
  const spineBase = input.spineBase;
  const spineMid = vAdd(spineBase, vScale(spineUp, HUMAN.torsoLength * WAIST_FRACTION));
  const spineTop = vAdd(spineBase, vScale(spineUp, HUMAN.torsoLength));
  const neckBase = { x: spineTop.x, y: spineTop.y, z: spineTop.z };
  const neckDir = vNorm(input.neckDir);
  const neckTop = vAdd(neckBase, vScale(neckDir, HUMAN.neckLength));
  const headUp = vNorm(input.headUp);
  const headForward = vOrtho(input.headForward, headUp);
  const headCenter = vAdd(neckTop, vScale(headUp, HUMAN.headCenterFromBottom));
  const eye = vAdd(
    vAdd(headCenter, vScale(headForward, EYE_OFFSET.forward)),
    vScale(headUp, EYE_OFFSET.up),
  );
  const halfShoulder = HUMAN.shoulderJointWidth / 2;
  const shoulders = {
    left: vAdd(spineTop, vScale(torsoRight, -halfShoulder)),
    right: vAdd(spineTop, vScale(torsoRight, halfShoulder)),
  };
  const hips = {
    left: input.legs.left.hip,
    right: input.legs.right.hip,
  };
  // Legacy torso view: mid-torso center + rotation.x that maps local +Y onto
  // spineUp in the yz-plane (scale = 1, real dimensions live on the skeleton).
  const torso: TorsoPose = {
    y: spineMid.y,
    z: spineMid.z,
    rotX: Math.atan2(spineUp.z, spineUp.y),
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
  };
  return {
    eye,
    headCenter,
    headUp,
    headForward,
    neckBase,
    neckTop,
    spineBase,
    spineMid,
    spineTop,
    spineUp,
    torsoRight,
    torsoForward,
    shoulders,
    hips,
    legs: input.legs,
    torso,
    eyeY: eye.y,
    eyeZ: eye.z,
    framingPitch: input.framingPitch,
    fovWiden: input.fovWiden,
    footScale: BODY_LIMBS.footScale,
    footSoleOffset: BODY_LIMBS.footSoleOffset,
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpPoint(a: Vec3Like, b: Vec3Like, t: number): Vec3Like {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
  };
}

/**
 * Two-bone knee solver: hip -> knee -> ankle with fixed segment lengths, the
 * knee bending toward `bend` (perpendicular to the hip-ankle line).
 */
export function solveKnee(
  hip: Vec3Like,
  ankle: Vec3Like,
  l1: number,
  l2: number,
  bend: Vec3Like,
): Vec3Like {
  const dx = ankle.x - hip.x;
  const dy = ankle.y - hip.y;
  const dz = ankle.z - hip.z;
  const raw = Math.hypot(dx, dy, dz) || 1e-6;
  const d = Math.max(Math.abs(l1 - l2) + 0.005, Math.min(l1 + l2 - 0.004, raw));
  const ux = dx / raw;
  const uy = dy / raw;
  const uz = dz / raw;
  const cosA = Math.max(-1, Math.min(1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d)));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const dot = bend.x * ux + bend.y * uy + bend.z * uz;
  let px = bend.x - ux * dot;
  let py = bend.y - uy * dot;
  let pz = bend.z - uz * dot;
  const pl = Math.hypot(px, py, pz);
  if (pl < 1e-6) {
    px = 0;
    py = 1;
    pz = 0;
  } else {
    px /= pl;
    py /= pl;
    pz /= pl;
  }
  const ca = l1 * cosA * (d / raw);
  const sa = l1 * sinA * (d / raw);
  return {
    x: hip.x + ux * ca + px * sa,
    y: hip.y + uy * ca + py * sa,
    z: hip.z + uz * ca + pz * sa,
  };
}

/**
 * Surface point of the deprecated torso capsule for a TorsoPose. Kept for
 * legacy callers only; authoritative poses read shoulders from the skeleton.
 */
export function torsoSurfacePoint(torso: TorsoPose, local: Vec3Like): Vec3Like {
  const x = local.x * torso.scaleX;
  const y = local.y * torso.scaleY;
  const z = local.z * torso.scaleZ;
  const c = Math.cos(torso.rotX);
  const s = Math.sin(torso.rotX);
  // rotation.x: y' = y cos - z sin, z' = y sin + z cos
  return {
    x,
    y: torso.y + y * c - z * s,
    z: torso.z + y * s + z * c,
  };
}

/** Deprecated capsule shoulder anchor; poses use FullBodyPose.shoulders. */
export function torsoShoulder(torso: TorsoPose, side: number): Vec3Like {
  return torsoSurfacePoint(torso, {
    x: side * TORSO_CAPSULE.shoulderLocalX,
    y: TORSO_CAPSULE.shoulderLocalY,
    z: 0,
  });
}

/**
 * Shared knee bend pole: outboard (+side x), up (+y), forward toward the nose
 * (-z). Every leg chain (prone/seated/standing and the sit/pop-up blend)
 * solves its knee with this same pole family, so the bend plane is one
 * continuous function of the hip/ankle targets: no pole flips or knee pops
 * anywhere in the sit x pop-up grid, and blend endpoints reproduce the poses.
 */
function kneePole(side: number): Vec3Like {
  return vNorm({ x: side * 0.30, y: 0.60, z: -0.74 });
}

// --- Seated pose -------------------------------------------------------------

const SEATED = {
  hipZ: 0.06,
  /**
   * Hip-joint line above the deck when sitting: human-body shorts-hips shell
   * spans local y -0.085..+0.125 around spineBase and thigh radius is 0.09,
   * so the joint center sits ~0.13 above the deck for the shorts/thigh lofts
   * to clear the deck while the pelvis still sits on it.
   */
  hipSeatLift: 0.13,
  ankleX: 0.50,
  ankleY: -0.16,
  ankleZ: -0.32,
  footYaw: 0.18,
  footPitch: BODY_LIMBS.seatedFootPitch,
  torsoLean: 0.18,
  neckLean: 0.12,
  headLean: 0.12,
} as const;

function seatedLeg(side: number): LegAnchors {
  const hip = {
    x: (side * HUMAN.hipJointWidth) / 2,
    y: deckSurfaceY(SEATED.hipZ) + SEATED.hipSeatLift,
    z: SEATED.hipZ,
  };
  const ankle = { x: SEATED.ankleX * side, y: SEATED.ankleY, z: SEATED.ankleZ };
  const knee = solveKnee(hip, ankle, HUMAN.thigh, HUMAN.shin, kneePole(side));
  const footYaw = -SEATED.footYaw * side;
  const foot = footOriginForAnkle(ankle, SEATED.footPitch, footYaw, BODY_LIMBS.footScale);
  return { hip, knee, ankle, foot, footYaw, footPitch: SEATED.footPitch };
}

export interface SeatedBodyPose extends FullBodyPose {
  /** Legacy scalar views of legs.right (positive magnitudes, mirrored by side). */
  hipX: number; hipY: number; hipZ: number;
  kneeX: number; kneeY: number; kneeZ: number;
  ankleX: number; ankleY: number; ankleZ: number;
  footX: number; footY: number; footZ: number; footYaw: number; footPitch: number; footScale: number;
  torsoY: number; torsoZ: number; torsoRotX: number;
  torsoScaleX: number; torsoScaleY: number; torsoScaleZ: number;
  /** Right shoulder-joint magnitude/view (arms.ts legacy input). */
  shoulderX: number; shoulderY: number; shoulderZ: number;
  /** Sole plane below the foot anchor (canonical human-body foot contract 0.075). */
  footSoleOffset: number;
}

/**
 * Seated pose in board-local metres. The camera rides the same board frame
 * (pitch included) as the body, so the pose itself stays fixed relative to
 * the board at every pitch.
 *
 * Layout: hip joints low on the deck (deck + 0.13, raised so human-body's
 * shorts-hips shell and thigh lofts clear the deck), real-length thighs
 * (0.45) forward and outboard to low knees (~0.02 above the hip, ~0.2 above
 * deck, outside the rail), shins (0.43) angling down/outboard past the rails
 * into the water, ankles below the calm waterline (-0.16) and well outboard
 * (x 0.50); canonical feet (foot = ankle) hang toes-down fully submerged.
 * Spine rises 0.51 m leaning 0.18 rad forward, neck and head continue it; the
 * eye is the skeleton eye (no independent camera constant).
 */
export function seatedBodyPose(_portrait: boolean, _boardPitch = 0): SeatedBodyPose {
  const left = seatedLeg(-1);
  const right = seatedLeg(1);
  const hipY = right.hip.y;
  const hipZ = SEATED.hipZ;
  const spineBase = { x: 0, y: hipY, z: hipZ };
  const spineUp = { x: 0, y: Math.cos(SEATED.torsoLean), z: -Math.sin(SEATED.torsoLean) };
  const neckDir = { x: 0, y: Math.cos(SEATED.neckLean), z: -Math.sin(SEATED.neckLean) };
  const headUp = { x: 0, y: Math.cos(SEATED.headLean), z: -Math.sin(SEATED.headLean) };
  const headForward = { x: 0, y: -Math.sin(SEATED.headLean), z: -Math.cos(SEATED.headLean) };
  const full = buildFullBody({
    spineBase,
    spineUp,
    neckDir,
    headUp,
    headForward,
    legs: { left, right },
    // Eye above the low seated shoulders; low thighs/knees, rail hands and
    // submerged calves read below the horizon in portrait and landscape.
    framingPitch: 0.22,
    fovWiden: 10,
  });
  const torso = full.torso;
  return {
    ...full,
    hipX: Math.abs(right.hip.x), hipY, hipZ,
    kneeX: Math.abs(right.knee.x), kneeY: right.knee.y, kneeZ: right.knee.z,
    ankleX: SEATED.ankleX, ankleY: SEATED.ankleY, ankleZ: SEATED.ankleZ,
    footX: Math.abs(right.foot.x), footY: right.foot.y, footZ: right.foot.z,
    footYaw: right.footYaw, footPitch: right.footPitch,
    torsoY: torso.y, torsoZ: torso.z, torsoRotX: torso.rotX,
    torsoScaleX: torso.scaleX, torsoScaleY: torso.scaleY, torsoScaleZ: torso.scaleZ,
    shoulderX: Math.abs(full.shoulders.right.x),
    shoulderY: full.shoulders.right.y,
    shoulderZ: full.shoulders.right.z,
  };
}

export function seatedLegAnchors(pose: SeatedBodyPose, side: number): LegAnchors {
  return side < 0 ? pose.legs.left : pose.legs.right;
}

// --- Standing pose -----------------------------------------------------------

const STANDING = {
  hipZ: -0.02,
  /** Hip-joint line above the deck in the athletic crouch. */
  hipHeight: 0.68,
  torsoLean: 0.46,
  neckLean: 0.10,
  headLean: 0.12,
  /** Front (left) foot forward toward the nose; back (right) near the tail. */
  frontAnkleX: 0.12,
  frontAnkleZ: -0.29,
  backAnkleX: 0.12,
  backAnkleZ: 0.17,
  footYaw: 0.26,
} as const;

function standingLeg(side: number, ankleX: number, ankleZ: number, hipY: number): LegAnchors {
  // Ankle = foot anchor = deck + ankleHeight + sole lift, so the canonical
  // foot sole (local y -0.075) rests 4 mm above the local deck.
  const ankle = {
    x: ankleX * side,
    y: deckSurfaceY(ankleZ) + HUMAN.ankleHeight + STANDING_SOLE_LIFT,
    z: ankleZ,
  };
  const hip = {
    x: (side * HUMAN.hipJointWidth) / 2,
    y: hipY,
    z: STANDING.hipZ,
  };
  const knee = solveKnee(hip, ankle, HUMAN.thigh, HUMAN.shin, kneePole(side));
  const footYaw = -STANDING.footYaw * side;
  // Canonical foot contract: foot origin = ankle joint (flat pitch 0).
  const foot = footOriginForAnkle(ankle, 0, footYaw, BODY_LIMBS.footScale);
  return { hip, knee, ankle, foot, footYaw, footPitch: 0 };
}

export interface StandingBodyPose extends FullBodyPose {}

/**
 * Standing surf crouch: staggered feet planted flat on the deck (front/left
 * foot forward at z -0.29, back/right foot at z +0.17, outer stance ~0.34 m),
 * hip joints ~0.68 m above the deck between the feet, knees solved with real
 * thigh/shin lengths, torso leaning 0.46 rad forward, head upright. Left foot
 * is the front foot (toward the nose).
 */
export function standingBodyPose(_portrait: boolean, _boardPitch = 0): StandingBodyPose {
  const hipY = deckSurfaceY(STANDING.hipZ) + STANDING.hipHeight;
  const left = standingLeg(-1, STANDING.frontAnkleX, STANDING.frontAnkleZ, hipY);
  const right = standingLeg(1, STANDING.backAnkleX, STANDING.backAnkleZ, hipY);
  const spineBase = { x: 0, y: hipY, z: STANDING.hipZ };
  const spineUp = { x: 0, y: Math.cos(STANDING.torsoLean), z: -Math.sin(STANDING.torsoLean) };
  const neckDir = { x: 0, y: Math.cos(STANDING.neckLean), z: -Math.sin(STANDING.neckLean) };
  const headUp = { x: 0, y: Math.cos(STANDING.headLean), z: -Math.sin(STANDING.headLean) };
  const headForward = { x: 0, y: -Math.sin(STANDING.headLean), z: -Math.cos(STANDING.headLean) };
  return buildFullBody({
    spineBase,
    spineUp,
    neckDir,
    headUp,
    headForward,
    legs: { left, right },
    framingPitch: 0,
    fovWiden: 0,
  });
}

export function standingLegAnchors(pose: StandingBodyPose, side: number): LegAnchors {
  return side < 0 ? pose.legs.left : pose.legs.right;
}

export function standingShoulder(pose: StandingBodyPose, side: number): Vec3Like {
  return side < 0 ? pose.shoulders.left : pose.shoulders.right;
}

// --- Prone pose --------------------------------------------------------------

/**
 * Prone layout (board-local). The 1.78 m body lies along the 2.34 m board:
 * hip joints 0.17 m behind center, slightly bent legs trailing to ankles at
 * z 0.99 (canonical feet inside the tail at 1.17), spine arching 5.5 cm up to
 * the chest, neck and head lifted to look forward so the eye sits ~0.34 m
 * above the deck. Arms reach forward-outboard to hand rest wrists beside the
 * rails; the real 0.59 m arm reaches at ~81% with a ~108 deg elbow.
 */
const PRONE = {
  /**
   * Hip joints 0.17 m behind center: legs trail 0.82 m to ankles at z 0.99
   * (slightly bent knees, hip-ankle distance 0.82 m, well inside the 0.88 m
   * leg reach so the sit-up knee solve stays smooth and never snaps through
   * full extension).
   */
  hipZ: 0.17,
  /**
   * Hip-joint line above the deck: raised from 0.105 so human-body's
   * shorts-hips shell (local y -0.085..+0.125) and torso loft clear the deck.
   */
  hipLift: 0.122,
  torsoArch: 0.055,
  neckLean: 0.42,
  headLean: 0.22,
  ankleX: 0.10,
  ankleLift: 0.10,
  ankleZ: 0.99,
  footYaw: 0.18,
  /** Rotated around x so the plantar-flexed toes point back toward the tail. */
  footPitch: 2.6,
  handRestX: 0.20,
  handRestZ: -0.80,
  handRestAboveDeck: 0.046,
  poleAzDeg: 86.0,
  poleElDeg: -2.0,
  rest: {
    wristFlex: 0.055,
    yawOut: 0.04,
    roll: 0.0,
    mcpCurl: 0.04,
    pipCurl: 0.08,
  },
} as const;

function proneLeg(side: number): LegAnchors {
  const hip = {
    x: (side * HUMAN.hipJointWidth) / 2,
    y: deckSurfaceY(PRONE.hipZ) + PRONE.hipLift,
    z: PRONE.hipZ,
  };
  const ankle = {
    x: PRONE.ankleX * side,
    y: deckSurfaceY(PRONE.ankleZ) + PRONE.ankleLift,
    z: PRONE.ankleZ,
  };
  const knee = solveKnee(hip, ankle, HUMAN.thigh, HUMAN.shin, kneePole(side));
  const footYaw = -PRONE.footYaw * side;
  const foot = footOriginForAnkle(ankle, PRONE.footPitch, footYaw, BODY_LIMBS.footScale);
  return { hip, knee, ankle, foot, footYaw, footPitch: PRONE.footPitch };
}

function proneHandRest(side: number): Vec3Like {
  return {
    x: PRONE.handRestX * side,
    y: deckSurfaceY(PRONE.handRestZ) + PRONE.handRestAboveDeck,
    z: PRONE.handRestZ,
  };
}

export interface ProneBodyPose extends FullBodyPose {
  /** Wrist targets resting palm-down on the deck beside the rails. */
  handRest: { left: Vec3Like; right: Vec3Like };
}

/**
 * Prone full-body pose on the deck. Chest/hips rest just above the deck (hip
 * joints ~0.122 m above it so human-body's shorts-hips/torso lofts clear the
 * deck), spine runs toward the nose with a slight 5.5 cm arch to the
 * shoulders, neck/head lift to look forward, hips/shoulders solved at their
 * real widths; the eye anchor is the skeleton eye.
 */
export function proneBodyPose(_portrait: boolean, _boardPitch = 0): ProneBodyPose {
  const left = proneLeg(-1);
  const right = proneLeg(1);
  const spineBase = { x: 0, y: right.hip.y, z: PRONE.hipZ };
  const arch = PRONE.torsoArch;
  const spineUp = vNorm({ x: 0, y: arch, z: -HUMAN.torsoLength });
  const neckDir = { x: 0, y: Math.cos(PRONE.neckLean), z: -Math.sin(PRONE.neckLean) };
  const headUp = { x: 0, y: Math.cos(PRONE.headLean), z: -Math.sin(PRONE.headLean) };
  const headForward = { x: 0, y: -Math.sin(PRONE.headLean), z: -Math.cos(PRONE.headLean) };
  const full = buildFullBody({
    spineBase,
    spineUp,
    neckDir,
    headUp,
    headForward,
    legs: { left, right },
    framingPitch: 0,
    fovWiden: 0,
  });
  return {
    ...full,
    handRest: { left: proneHandRest(-1), right: proneHandRest(1) },
  };
}

/**
 * Canonical prone arm skeleton (A-deck), derived from proneBodyPose:
 * shoulder = right shoulder joint of the prone skeleton; handRest = wrist
 * target on the deck beside the rail; pole/rest keep the relaxed palm-down
 * arm solver inputs for arms.ts.
 */
export const PRONE_BODY = (() => {
  const pose = proneBodyPose(false, 0);
  const s = pose.shoulders.right;
  return {
    shoulder: { x: s.x, y: s.y, z: s.z },
    handRest: {
      x: PRONE.handRestX,
      z: PRONE.handRestZ,
      aboveDeck: PRONE.handRestAboveDeck,
    },
    poleAzDeg: PRONE.poleAzDeg,
    poleElDeg: PRONE.poleElDeg,
    rest: PRONE.rest,
  };
})();

/**
 * Legs of the prone pose (single source with proneBodyPose): slightly bent
 * along the deck toward the tail, every anchor above the deck.
 */
export function proneLegAnchors(side: number): LegAnchors {
  return proneLeg(side);
}

// --- Blending / camera frame helpers ----------------------------------------

/** Smooth 0 -> 1 -> 0 transition arc (zero at both ends, zero slope). */
function blendArc(t: number): number {
  const s = Math.sin(Math.PI * Math.min(1, Math.max(0, t)));
  return s * s;
}

/**
 * Pitch applied to the first-person camera so it rides the same board frame
 * as the seated body. Board pitch is positive nose-up; the seated body is a
 * child of boardGroup, so the seated camera must share its X rotation or a
 * nose-up board lifts feet above the knees in the frame. Standing keeps the
 * gimbal-stabilized horizon (weight 0), so this scales by the seated weight.
 */
export function seatCameraPitch(
  boardPitch: number,
  popUp: number,
  pivot: number,
  bodySit: number,
): number {
  return (boardPitch + popUp * 0.07 + pivot * 0.26) * bodySit;
}

/**
 * Transform a board-local point into world-offset space using board yaw
 * (rotation.y = -yaw) and the seated pitch follow (rotation.x = pitch),
 * ignoring board roll (the horizon stays level under turtle roll).
 */
export function boardFramePoint(
  local: Vec3Like,
  yaw: number,
  pitch: number,
): Vec3Like {
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const y1 = local.y * cp - local.z * sp;
  const z1 = local.y * sp + local.z * cp;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  return {
    x: local.x * cy - z1 * sy,
    y: y1,
    z: local.x * sy + z1 * cy,
  };
}

/** World look direction for a world yaw/down-positive pitch in the board pitch frame. */
export function boardFrameLook(
  yaw: number,
  boardYaw: number,
  pitch: number,
  followPitch: number,
): Vec3Like {
  const localYaw = yaw - boardYaw;
  const cp = Math.cos(pitch);
  const local = {
    x: Math.sin(localYaw) * cp,
    y: -Math.sin(pitch),
    z: -Math.cos(localYaw) * cp,
  };
  const r = boardFramePoint(local, boardYaw, followPitch);
  const len = Math.hypot(r.x, r.y, r.z) || 1;
  return { x: r.x / len, y: r.y / len, z: r.z / len };
}

/**
 * Clamp an ankle target into the reachable two-bone annulus so solveKnee
 * never hits its internal clamp and thigh/shin lengths stay exact.
 */
function clampLegReach(hip: Vec3Like, ankle: Vec3Like): Vec3Like {
  const dx = ankle.x - hip.x;
  const dy = ankle.y - hip.y;
  const dz = ankle.z - hip.z;
  const d = Math.hypot(dx, dy, dz) || 1e-9;
  const maxD = HUMAN.thigh + HUMAN.shin - 0.006;
  const minD = Math.abs(HUMAN.thigh - HUMAN.shin) + 0.006;
  if (d <= maxD && d >= minD) return ankle;
  const k = Math.min(maxD, Math.max(minD, d)) / d;
  return { x: hip.x + dx * k, y: hip.y + dy * k, z: hip.z + dz * k };
}

/**
 * Continuous leg-chain blend: prone anchors -> seated anchors by sitS,
 * then -> standing anchors by popUpS (both already smoothstepped by the
 * caller). Used by the renderer and the transparency/frustum tests.
 *
 * Joint targets are blended first (hip + ankle), swing arcs are added to the
 * ankle target BEFORE solving so the lower limb clears the rail corner, and
 * the knee is re-solved from the real thigh/shin lengths with a smoothly
 * blended bend pole. Segment lengths therefore stay exact (0.45 / 0.43) and
 * the foot stays attached at the ankle (canonical foot contract: foot = ankle)
 * across the whole sit x pop-up grid.
 */
export function blendedLegAnchors(
  seated: SeatedBodyPose,
  stand: StandingBodyPose,
  side: number,
  sitS: number,
  popUpS: number,
): LegAnchors {
  const prone = proneLegAnchors(side);
  const sit = seatedLegAnchors(seated, side);
  const up = standingLegAnchors(stand, side);
  const hip = lerpPoint(lerpPoint(prone.hip, sit.hip, sitS), up.hip, popUpS);
  // A straight lerp crosses the rail corner (underwater seated limbs <-> deck
  // prone/standing limbs). Swing the ankle target outboard and lift it in a
  // smooth arc so the swing clears the hull instead of cutting through it.
  const arc1 = blendArc(sitS);
  const arc2 = blendArc(popUpS);
  const out = side; // +x on the right, -x on the left
  const ankleRaw = lerpPoint(lerpPoint(prone.ankle, sit.ankle, sitS), up.ankle, popUpS);
  ankleRaw.x += out * 0.16 * arc1 + out * 0.18 * arc2;
  ankleRaw.y += 0.22 * arc1 + 0.28 * arc2;
  const ankle = clampLegReach(hip, ankleRaw);
  // Same knee pole family as every pose (smooth, never flips across the grid).
  const knee = solveKnee(hip, ankle, HUMAN.thigh, HUMAN.shin, kneePole(side));
  // Canonical foot contract: the foot mesh origin IS the ankle joint.
  const foot = footOriginForAnkle(ankle, 0, 0, BODY_LIMBS.footScale);
  return {
    hip,
    knee,
    ankle,
    foot,
    footYaw: lerp(lerp(prone.footYaw, sit.footYaw, sitS), up.footYaw, popUpS),
    footPitch: lerp(lerp(prone.footPitch, sit.footPitch, sitS), up.footPitch, popUpS),
  };
}

const PRONE_REF = proneBodyPose(false, 0);

/**
 * Continuous full-skeleton blend: prone -> seated by sitS, then -> standing
 * by popUpS. The upper body (spine, neck, head, eye, torso frame) blends by
 * sitS so the camera eye follows the body; the leg chains blend by legSitS
 * (which may include the kick arc) through blendedLegAnchors. Endpoints
 * reproduce the canonical poses exactly. Pure and allocation-only.
 */
export function blendedFullBodyPose(
  seated: SeatedBodyPose,
  stand: StandingBodyPose,
  sitS: number,
  popUpS: number,
  legSitS: number = sitS,
): FullBodyPose {
  const s = Math.max(0, Math.min(1, sitS));
  const p = Math.max(0, Math.min(1, popUpS));
  const ls = Math.max(0, Math.min(1, legSitS));
  const point = (a: Vec3Like, b: Vec3Like, c: Vec3Like): Vec3Like =>
    lerpPoint(lerpPoint(a, b, s), c, p);
  const dir = (a: Vec3Like, b: Vec3Like, c: Vec3Like, fallback: Vec3Like): Vec3Like => {
    const raw = point(a, b, c);
    const l = vLen(raw);
    return l < 1e-6 ? { x: fallback.x, y: fallback.y, z: fallback.z } : vScale(raw, 1 / l);
  };
  const eye = point(PRONE_REF.eye, seated.eye, stand.eye);
  const headCenter = point(PRONE_REF.headCenter, seated.headCenter, stand.headCenter);
  const neckBase = point(PRONE_REF.neckBase, seated.neckBase, stand.neckBase);
  const neckTop = point(PRONE_REF.neckTop, seated.neckTop, stand.neckTop);
  const spineBase = point(PRONE_REF.spineBase, seated.spineBase, stand.spineBase);
  const spineMid = point(PRONE_REF.spineMid, seated.spineMid, stand.spineMid);
  const spineTop = point(PRONE_REF.spineTop, seated.spineTop, stand.spineTop);
  const spineUp = dir(PRONE_REF.spineUp, seated.spineUp, stand.spineUp, { x: 0, y: 1, z: 0 });
  const torsoRight = dir(PRONE_REF.torsoRight, seated.torsoRight, stand.torsoRight, { x: 1, y: 0, z: 0 });
  const torsoForward = dir(PRONE_REF.torsoForward, seated.torsoForward, stand.torsoForward, { x: 0, y: 0, z: -1 });
  const headUp = dir(PRONE_REF.headUp, seated.headUp, stand.headUp, { x: 0, y: 1, z: 0 });
  const headForward = dir(PRONE_REF.headForward, seated.headForward, stand.headForward, { x: 0, y: 0, z: -1 });
  const shoulders = {
    left: point(PRONE_REF.shoulders.left, seated.shoulders.left, stand.shoulders.left),
    right: point(PRONE_REF.shoulders.right, seated.shoulders.right, stand.shoulders.right),
  };
  const legs = {
    left: blendedLegAnchors(seated, stand, -1, ls, p),
    right: blendedLegAnchors(seated, stand, 1, ls, p),
  };
  return {
    eye,
    headCenter,
    headUp,
    headForward,
    neckBase,
    neckTop,
    spineBase,
    spineMid,
    spineTop,
    spineUp,
    torsoRight,
    torsoForward,
    shoulders,
    hips: { left: legs.left.hip, right: legs.right.hip },
    legs,
    torso: {
      y: spineMid.y,
      z: spineMid.z,
      rotX: Math.atan2(spineUp.z, spineUp.y),
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
    },
    eyeY: eye.y,
    eyeZ: eye.z,
    framingPitch: lerp(lerp(PRONE_REF.framingPitch, seated.framingPitch, s), stand.framingPitch, p),
    fovWiden: lerp(lerp(PRONE_REF.fovWiden, seated.fovWiden, s), stand.fovWiden, p),
    footScale: lerp(lerp(PRONE_REF.footScale, seated.footScale, s), stand.footScale, p),
    footSoleOffset: lerp(lerp(PRONE_REF.footSoleOffset, seated.footSoleOffset, s), stand.footSoleOffset, p),
  };
}
