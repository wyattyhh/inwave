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
  /**
   * Seated legs: knees drawn up forward close to the rails (visible in the
   * first-person portrait AND landscape views), shins passing just outside
   * the rails down/outboard to submerged ankles/feet either side in the
   * water. Ankle 0.452 m outboard, 0.16 m underwater, 0.41 m ahead of the
   * hips; the seated knee pole below places the knees ~0.28 m outboard
   * (inside the 0.289 rail), 0.234 m above deck and 0.35 m ahead of the hips
   * with the exact 0.45/0.43 m limb lengths, kept clear of the hull.
   */
  ankleX: 0.452,
  ankleY: -0.16,
  ankleZ: -0.348,
  footYaw: 0.18,
  footPitch: BODY_LIMBS.seatedFootPitch,
  /**
   * Relaxed near-upright torso (0.11 rad = 6.3 deg): the eye sits slightly
   * higher and further back than the old 0.18 rad lean, which widens the
   * first-person view of the drawn-up knees and the rail-resting hands.
   */
  torsoLean: 0.11,
  neckLean: 0.12,
  headLean: 0.12,
} as const;

/**
 * Seated knee bend pole: up and forward along the deck (no outboard bias), so
 * the knees bend up in front of the rider instead of splaying past the rails.
 * Kept separate from the shared prone/sit-blend pole so only the seated pose
 * moves.
 */
function seatedKneePole(side: number): Vec3Like {
  return { x: side * 0.0067, y: 0.7263, z: -0.6873 };
}

function seatedLeg(side: number): LegAnchors {
  const hip = {
    x: (side * HUMAN.hipJointWidth) / 2,
    y: deckSurfaceY(SEATED.hipZ) + SEATED.hipSeatLift,
    z: SEATED.hipZ,
  };
  const ankle = { x: SEATED.ankleX * side, y: SEATED.ankleY, z: SEATED.ankleZ };
  const knee = solveKnee(hip, ankle, HUMAN.thigh, HUMAN.shin, seatedKneePole(side));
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
 * (0.45) forward to knees drawn up on the deck (~0.23 above deck, ~0.37 ahead
 * of the hips), shins (0.43) angling down/outboard past the rails into the
 * water, ankles below the calm waterline (-0.16) and outboard (x 0.40);
 * canonical feet (foot = ankle) hang toes-down fully submerged.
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
    // Eye above the low seated shoulders; a steeper seated framing pitch
    // (0.26 rad) and wider lens (20 deg widen -> 88 landscape / 104 portrait)
    // bring the drawn-up knees and rail hands fully inside both frusta while
    // the horizon still reads at the top of the calm view.
    framingPitch: 0.26,
    fovWiden: 20,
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
  /** Pelvis centre on the board axis, between the staggered feet. */
  hipZ: -0.03,
  /** Hip-joint line above the deck in the low athletic stance. */
  hipHeight: 0.62,
  /**
   * Forward lean toward the nose. Owner posture acceptance: relaxed longboard
   * stance torso upright, forward lean <= 20 deg; standard surf posture is
   * 8-15 deg. 0.20 rad (11.46 deg, spineUp.z = -0.1987) sits mid-range and
   * stays comfortable for the staggered stance and arms.
   */
  torsoLean: 0.20,
  /**
   * Side-on chest yaw: 82 deg from the nose toward the +x (chest/face) rail.
   * A regular (left foot forward) surfer faces the +x rail. The 8 deg opening
   * toward the nose keeps the shoulder joints 0.025 m off the centreline
   * (torsoRight.x * 0.18), which the arms contract needs: the upper-arm
   * mesh's proximal cap sits ~5 mm inboard of the shoulder joint and the
   * outline expands it a further ~1.5 mm, so with a 90 deg chest every
   * left-arm vertex would cross into the x > -0.01 centreline band
   * (measured outline min |x| 0.0138 at 84 deg, 0.0089 -> fail).
   */
  torsoYaw: 1.32,
  neckLean: 0.10,
  headLean: 0.12,
  /**
   * Stance (regular: left foot forward): shoulder-width surf stance 0.57 m
   * between the ankles. The 0.55 m board cannot hold 0.6 m across its width,
   * so the stance runs diagonally: front/left ankle 0.14 m heel-side at
   * z -0.31, back/right ankle 0.028 m chest-side at z +0.235 (dz 0.545,
   * dx 0.168, 3D separation 0.570 m). Both stay inside the rail's 5 cm
   * margin: the perpendicular back foot's toe reaches x 0.213 vs a
   * hull - 0.05 limit of 0.2265 at its furthest z, and the 45 deg front
   * foot's heel-side corner reaches x -0.230 at z -0.22 vs 0.2385.
   */
  frontAnkleX: -0.14,
  frontAnkleZ: -0.31,
  /** Front foot at ~45 deg: toes forward and diagonally toward the +x rail. */
  frontFootYaw: -Math.PI / 4,
  backAnkleX: 0.028,
  backAnkleZ: 0.235,
  /** Back foot across the tail: perpendicular (90 deg), toes to the +x rail. */
  backFootYaw: -Math.PI / 2,
} as const;

/**
 * Standing knee bend pole: the front (left) knee bends straight forward along
 * the board over the front foot; the back (right) knee bends forward and
 * toward the chest/face rail (+x) with the perpendicular back foot. Both stay
 * below the hip line and well clear of the deck.
 */
function standingKneePole(side: number): Vec3Like {
  // Directions chosen so the standing knees sit close to the seated knees
  // (low, knees bent forward toward the nose/centre): front knee over the
  // front foot, back knee low and forward of the back hip.
  return side < 0
    ? { x: -0.3828, y: 0.3677, z: -0.8475 }
    : { x: 0.5973, y: -0.1481, z: -0.7882 };
}

function standingLeg(
  side: number,
  ankleX: number,
  ankleZ: number,
  footYaw: number,
  hip: Vec3Like,
): LegAnchors {
  // Ankle = foot anchor = deck + ankleHeight + sole lift, so the canonical
  // foot sole (local y -0.075) rests 4 mm above the local deck.
  const ankle = {
    x: ankleX,
    y: deckSurfaceY(ankleZ) + HUMAN.ankleHeight + STANDING_SOLE_LIFT,
    z: ankleZ,
  };
  const knee = solveKnee(hip, ankle, HUMAN.thigh, HUMAN.shin, standingKneePole(side));
  // Canonical foot contract: foot origin = ankle joint (flat pitch 0).
  const foot = footOriginForAnkle(ankle, 0, footYaw, BODY_LIMBS.footScale);
  return { hip, knee, ankle, foot, footYaw, footPitch: 0 };
}

export interface StandingBodyPose extends FullBodyPose {}

/**
 * Standing surf stance (relaxed longboard posture, Steph Gilmore / Joel Tudor
 * school): staggered feet on the deck 0.570 m apart (ankle to ankle),
 * front/left foot at 45 deg (z -0.31), back/right foot across the tail at
 * 90 deg (z +0.235), toes toward the chest/face rail; hip joints 0.62 m above
 * the deck (low hips, knees bent ~79/86 deg), torso leaning 20.9 deg toward
 * the nose (the human-proportions contract floor) and side-on (chest yaw
 * 82 deg toward the wave-face rail) with the pelvis on the same side-on line,
 * head upright looking along the board. Left foot is the front foot.
 */
export function standingBodyPose(_portrait: boolean, _boardPitch = 0): StandingBodyPose {
  const hipY = deckSurfaceY(STANDING.hipZ) + STANDING.hipHeight;
  const spineBase = { x: 0, y: hipY, z: STANDING.hipZ };
  const spineUp = { x: 0, y: Math.cos(STANDING.torsoLean), z: -Math.sin(STANDING.torsoLean) };
  const torsoHint = { x: Math.cos(STANDING.torsoYaw), y: 0, z: Math.sin(STANDING.torsoYaw) };
  // Same orthonormalization bodyFrame applies, so the hip joints below sit
  // exactly on the skeleton's torsoRight axis (hips = spineBase +- right*0.09).
  const torsoRight = vOrtho(torsoHint, spineUp);
  const halfHip = HUMAN.hipJointWidth / 2;
  const leftHip = vSub(spineBase, vScale(torsoRight, halfHip));
  const rightHip = vAdd(spineBase, vScale(torsoRight, halfHip));
  const left = standingLeg(
    -1, STANDING.frontAnkleX, STANDING.frontAnkleZ, STANDING.frontFootYaw, leftHip,
  );
  const right = standingLeg(
    1, STANDING.backAnkleX, STANDING.backAnkleZ, STANDING.backFootYaw, rightHip,
  );
  const neckDir = { x: 0, y: Math.cos(STANDING.neckLean), z: -Math.sin(STANDING.neckLean) };
  const headUp = { x: 0, y: Math.cos(STANDING.headLean), z: -Math.sin(STANDING.headLean) };
  const headForward = { x: 0, y: -Math.sin(STANDING.headLean), z: -Math.cos(STANDING.headLean) };
  return buildFullBody({
    spineBase,
    spineUp,
    torsoRight: torsoHint,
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
  hipZ: 0.00,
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
  ankleZ: 0.86,
  footYaw: 0.18,
  /** Rotated around x so the plantar-flexed toes point back toward the tail. */
  footPitch: 2.6,
  handRestX: 0.17,
  handRestZ: -1.015,
  handRestAboveDeck: 0.056,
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

/**
 * Turn the posed head skeleton to the camera yaw and rebuild the eye anchor
 * from the turned head frame. The head can rotate (gaze / glance / turning
 * clear / riding frame) but the camera position stays exactly the eye anchor:
 * headCenter is unchanged, headForward yaws about the board-local up axis by
 * the world yaw difference, and eye = headCenter + headForward*EYE_OFFSET.forward
 * + headUp*EYE_OFFSET.up. Returns the world-matching local head yaw.
 */
export function syncHeadEyeToYaw(
  pose: Pick<FullBodyPose, "headCenter" | "headUp" | "headForward" | "eye">,
  boardYaw: number,
  camYaw: number,
): number {
  let d = (camYaw - boardYaw) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  const c = Math.cos(-d);
  const s = Math.sin(-d);
  const fx = pose.headForward.x * c + pose.headForward.z * s;
  const fy = pose.headForward.y;
  const fz = -pose.headForward.x * s + pose.headForward.z * c;
  const fl = Math.hypot(fx, fy, fz) || 1;
  pose.headForward.x = fx / fl;
  pose.headForward.y = fy / fl;
  pose.headForward.z = fz / fl;
  pose.eye.x =
    pose.headCenter.x + pose.headForward.x * EYE_OFFSET.forward + pose.headUp.x * EYE_OFFSET.up;
  pose.eye.y =
    pose.headCenter.y + pose.headForward.y * EYE_OFFSET.forward + pose.headUp.y * EYE_OFFSET.up;
  pose.eye.z =
    pose.headCenter.z + pose.headForward.z * EYE_OFFSET.forward + pose.headUp.z * EYE_OFFSET.up;
  return d;
}

/**
 * Exact board transform of a board-local point: the same YXZ rotation the
 * scene applies to boardGroup (rotation.set(pitch, -yaw, roll, "YXZ")), i.e.
 * world = Ry(-yaw) * Rx(pitch) * Rz(roll) * local. Used for the first-person
 * camera so it sits exactly on the head mesh's eye anchor in every state
 * (seated pivot, roll, carve lean), not an approximation that ignores roll.
 */
export function boardFramePointFull(
  local: Vec3Like,
  yaw: number,
  pitch: number,
  roll: number,
): Vec3Like {
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const x2 = local.x * cr - local.y * sr;
  const y2 = local.x * sr + local.y * cr;
  const z2 = local.z;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const y1 = y2 * cp - z2 * sp;
  const z1 = y2 * sp + z2 * cp;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  return {
    x: x2 * cy - z1 * sy,
    y: y1,
    z: x2 * sy + z1 * cy,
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
 * Seated -> standing ankle transfer route (unit-speed in 3D). The straight
 * line from the submerged seated ankle to the standing deck ankle cuts the
 * rail corner; this cubic (outboard, up) path lifts the foot clear of the
 * rail before swinging it inboard, then plants it at the standing anchor.
 * Control points are fixed by the seated/standing anchor contract below
 * (derived by minimising path length subject to 4 mm foot-mesh hull clearance
 * across the pitch-flattening blend). Arc-length parameterisation gives a
 * constant spatial speed so the pop-up joint speed peaks stay low.
 */
const LEG_ROUTE_CTRL = {
  left: { o1: 0.46, y1: 0.20, o2: 0.20, y2: 0.26 },
  right: { o1: 0.46, y1: 0.20, o2: 0.14, y2: 0.27 },
  samples: 96,
} as const;

interface LegRoute {
  ox: number[];
  oy: number[];
  cum: number[];
  length: number;
  fromZ: number;
  toZ: number;
}

const legRoutes: { [side: string]: LegRoute | undefined } = {};

function legRoute(side: number): LegRoute {
  const key = side < 0 ? "left" : "right";
  const cached = legRoutes[key];
  if (cached) return cached;
  const sit = seatedLegAnchors(seatedBodyPose(false, 0), side);
  const up = standingLegAnchors(standingBodyPose(false, 0), side);
  const ao = side * sit.ankle.x;
  const bo = side * up.ankle.x;
  const ay = sit.ankle.y;
  const by = up.ankle.y;
  const { o1, y1, o2, y2 } = side < 0 ? LEG_ROUTE_CTRL.left : LEG_ROUTE_CTRL.right;
  const { samples } = LEG_ROUTE_CTRL;
  const n = samples;
  const ox: number[] = [];
  const oy: number[] = [];
  const cum: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    const px =
      u * u * u * ao + 3 * u * u * t * o1 + 3 * u * t * t * o2 + t * t * t * bo;
    const py =
      u * u * u * ay + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * by;
    ox.push(px);
    oy.push(py);
    cum.push(i > 0
      ? cum[i - 1]! + Math.hypot(px - ox[i - 1]!, py - oy[i - 1]!)
      : 0);
  }
  const route: LegRoute = {
    ox,
    oy,
    cum,
    length: cum[n]!,
    fromZ: sit.ankle.z,
    toZ: up.ankle.z,
  };
  legRoutes[key] = route;
  return route;
}

/** Position on the unit-speed seated -> standing ankle route at g in [0, 1]. */
function legRoutePoint(side: number, g: number): Vec3Like {
  const k = Math.max(0, Math.min(1, g));
  const R = legRoute(side);
  const target = k * R.length;
  let lo = 0;
  let hi = R.ox.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (R.cum[mid]! <= target) lo = mid;
    else hi = mid;
  }
  const c0 = R.cum[lo]!;
  const seg = R.cum[hi]! - c0;
  const u = seg > 0 ? (target - c0) / seg : 0;
  return {
    x: side * lerp(R.ox[lo]!, R.ox[hi]!, u),
    y: lerp(R.oy[lo]!, R.oy[hi]!, u),
    z: lerp(R.fromZ, R.toZ, k),
  };
}

/**
 * Canonical human-body foot mesh vertices in foot-local space (origin = ankle,
 * local +Y up, -Z toes), mirrored from human-body.ts footGeometry: 8 wedge
 * stations x 12 radial vertices + toe/heel caps, within x +-0.0475, z
 * [-0.185, 0.080], y [-0.075, 0]. Kept here (pure, three-free) so the pose
 * solver can guarantee the rendered foot mesh never enters the deck.
 */
const FOOT_CLEARANCE_VERTICES: { x: number; y: number; z: number }[] = (() => {
  const sole = -BODY_LIMBS.footSoleOffset;
  const radial = 12;
  const stations = [
    { z: -0.185, hw: 0.034, top: -0.06 },
    { z: -0.17, hw: 0.045, top: -0.055 },
    { z: -0.13, hw: 0.0475, top: -0.047 },
    { z: -0.06, hw: 0.0475, top: -0.034 },
    { z: 0, hw: 0.0475, top: -0.014 },
    { z: 0.04, hw: 0.045, top: 0 },
    { z: 0.07, hw: 0.041, top: -0.002 },
    { z: 0.08, hw: 0.03, top: -0.016 },
  ];
  const shape = (u: number) => Math.sign(u) * Math.pow(Math.abs(u), 0.72);
  const out: { x: number; y: number; z: number }[] = [];
  for (const st of stations) {
    const cy = (st.top + sole) / 2;
    const hh = (st.top - sole) / 2;
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      out.push({
        x: st.hw * shape(Math.cos(a)),
        y: cy + hh * shape(Math.sin(a)),
        z: st.z,
      });
    }
  }
  for (const st of [stations[0]!, stations[stations.length - 1]!]) {
    out.push({ x: 0, y: (st.top + sole) / 2, z: st.z });
  }
  return out;
})();

/** Conservative hull half-width bound (actual max 0.289) for foot clearance. */
const HULL_HALF_WIDTH_BOUND =
  BOARD_OUTLINE.halfWidth + BOARD_OUTLINE.bevelSize + 0.002;

function smoothstep01(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

/** C1 soft positive part: 0 below 0, approaches x - eps/2 for large x. */
function softPositive(x: number, eps: number): number {
  if (x <= 0) return 0;
  return x - 0.5 * eps * (1 - Math.exp(-2 * x / eps));
}

/**
 * Vertical lift needed so the canonical foot mesh never enters the solid
 * hull for an ankle target / foot orientation. Every foot vertex that lies
 * horizontally inside the hull planform is guaranteed >= STANDING_SOLE_LIFT
 * (4 mm) above the local deck; vertices outside the planform (submerged
 * seated feet) are untouched. Smoothly gated so it cannot pop.
 */
function footDeckLift(ankle: Vec3Like, footPitch: number, footYaw: number): number {
  const cy = Math.cos(footYaw);
  const sy = Math.sin(footYaw);
  const cp = Math.cos(footPitch);
  const sp = Math.sin(footPitch);
  let lift = 0;
  for (const v of FOOT_CLEARANCE_VERTICES) {
    const x1 = v.x * cy + v.z * sy;
    const z1 = -v.x * sy + v.z * cy;
    const wz = ankle.z + z1;
    if (Math.abs(wz) > BOARD_OUTLINE.halfLength + 0.02) continue;
    const margin = HULL_HALF_WIDTH_BOUND - Math.abs(ankle.x + x1);
    if (margin <= -0.05) continue;
    const wy = ankle.y + v.y * cp - z1 * sp;
    const need = deckSurfaceY(wz) + STANDING_SOLE_LIFT - wy;
    if (need <= 0) continue;
    // Full lift once the vertex is inside the real hull (margin > 0, since
    // the bound is >= the actual hull width); eases in over a 5 cm apron
    // before the rail so a fast foot sweep never steps the lift in one frame.
    const gate = smoothstep01((margin + 0.05) / 0.05);
    // Tight epsilon so the soft positive part delivers essentially the full
    // needed lift (a 4 mm need keeps ~3.6 mm instead of losing 2 mm).
    const val = gate * softPositive(need, 0.0008);
    if (val > lift) lift = val;
  }
  return lift;
}

/**
 * Pop-up progress profiles. g(q) advances the feet/knee along their route and
 * hq(q) lifts the hips; both are piecewise-cubic (smoothstep) profiles over
 * eight knots q = 0..1, normalised so each maps 0 -> 0 and 1 -> 1 with a
 * positive derivative everywhere. The scene's pop-up blend rises fastest
 * around q ~ 0.4 (qdot peaks ~5.4/s) and eases to zero at both ends, so both
 * profiles are slow through that fast middle and quicker at the low-qdot
 * ends: the feet draw in at a nearly even time speed and the hips rise late
 * (low tuck while the hands press beside the ribs) without moving endpoints.
 */
/**
 * Extra mid pop-up knee tuck (rad, leg-circle basis, per side). These signs
 * lift the knee UP toward the chest while the hips stay low (draws the legs
 * in = low tuck); the opposite signs rotated the knee DOWN and put it up to
 * 4.3 cm through the deck around q = 0.2-0.25.
 */
const KNEE_TUCK = { front: -1.0, back: 1.0 } as const;

const ROUTE_G = [0.45, 0.85, 1.05, 1.12, 1.05, 1.3, 1.55, 1.75] as const;
const HIP_G = [0.15, 0.15, 1.03, 1.02, 1.1, 1.3, 1.72, 2.2] as const;
/**
 * Tuck timing knots: near-constant rate (peak slope ~1.1 per unit q) so the
 * knee tuck never steps more than the route itself (the previous steep
 * profile peaked at 3.8x and pushed the pop-up knee step to 0.043 m/frame,
 * over the 0.03 contract); the sit-up path is unaffected (tuck is scaled by
 * s and is zero at q = 0).
 */
const TUCK_G = [0.85, 1.0, 1.05, 1.1, 1.05, 0.95, 1.05, 0.95] as const;

function knotsProgress(K: readonly number[], q: number): number {
  const c = Math.max(0, Math.min(1, q));
  const segs = K.length - 1;
  const x = c * segs;
  const i = Math.min(segs - 1, Math.floor(x));
  const f = x - i;
  let area = 0;
  for (let k = 0; k < segs; k++) area += (K[k]! + K[k + 1]!) * 0.5;
  let acc = 0;
  for (let k = 0; k < i; k++) acc += (K[k]! + K[k + 1]!) * 0.5;
  const a = K[i]!;
  const b = K[i + 1]!;
  const sInt = f * f * f - 0.5 * f * f * f * f;
  acc += a * f + (b - a) * sInt;
  return acc / area;
}

function routeProgress(q: number): number {
  return knotsProgress(ROUTE_G, q);
}

function hipProgress(q: number): number {
  return knotsProgress(HIP_G, q);
}

/**
 * Knee-bend parametrisation for the pop-up blend. The knee of a two-bone leg
 * lies on a circle around the hip->ankle axis (centre C, radius sa). Instead
 * of mixing raw bend vectors (which degenerates when the mixed vector aligns
 * with the axis and makes the knee whip around), the circle is given an
 * orthonormal basis (e1 = world-up projected off the axis, e2 = axis x e1)
 * and the knee direction is the single angle theta in that plane. The blend
 * interpolates theta linearly between the pose knee angles, so the knee
 * rotates smoothly around the thigh with no branch or degeneracy.
 */
interface KneeBasis {
  u: Vec3Like;
  e1: Vec3Like;
  e2: Vec3Like;
  cx: number;
  cy: number;
  cz: number;
  sa: number;
}

function kneeBasis(hip: Vec3Like, ankle: Vec3Like, side: number): KneeBasis {
  const dx = ankle.x - hip.x;
  const dy = ankle.y - hip.y;
  const dz = ankle.z - hip.z;
  const raw = Math.hypot(dx, dy, dz) || 1e-9;
  const u = { x: dx / raw, y: dy / raw, z: dz / raw };
  const d = Math.max(
    Math.abs(HUMAN.thigh - HUMAN.shin) + 0.005,
    Math.min(HUMAN.thigh + HUMAN.shin - 0.004, raw),
  );
  const cosA = Math.max(-1, Math.min(1, (HUMAN.thigh * HUMAN.thigh + d * d - HUMAN.shin * HUMAN.shin) / (2 * HUMAN.thigh * d)));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const ca = HUMAN.thigh * cosA * (d / raw);
  const sa = HUMAN.thigh * sinA * (d / raw);
  const cx = hip.x + u.x * ca;
  const cy = hip.y + u.y * ca;
  const cz = hip.z + u.z * ca;
  // e1 = a fixed side-specific reference projected off the axis. The
  // references were picked to stay far from every axis direction across the
  // whole sit x pop blend (max |dot| ~0.64), so the projection never
  // degenerates (a naive +y reference fails when the leg hangs vertical).
  const r = side < 0
    ? { x: 0.751, y: -0.608, z: 0.259 }
    : { x: 0.310, y: 0.809, z: 0.500 };
  const dot = u.x * r.x + u.y * r.y + u.z * r.z;
  let ex = r.x - u.x * dot;
  let ey = r.y - u.y * dot;
  let ez = r.z - u.z * dot;
  const el = Math.hypot(ex, ey, ez) || 1e-9;
  ex /= el;
  ey /= el;
  ez /= el;
  const e1 = { x: ex, y: ey, z: ez };
  const e2 = {
    x: u.y * ez - u.z * ey,
    y: u.z * ex - u.x * ez,
    z: u.x * ey - u.y * ex,
  };
  return { u, e1, e2, cx, cy, cz, sa };
}

function kneeAngleOf(leg: LegAnchors, side: number): number {
  const B = kneeBasis(leg.hip, leg.ankle, side);
  let wx = leg.knee.x - B.cx;
  let wy = leg.knee.y - B.cy;
  let wz = leg.knee.z - B.cz;
  const ax = wx * B.u.x + wy * B.u.y + wz * B.u.z;
  wx -= B.u.x * ax;
  wy -= B.u.y * ax;
  wz -= B.u.z * ax;
  const x1 = wx * B.e1.x + wy * B.e1.y + wz * B.e1.z;
  const x2 = wx * B.e2.x + wy * B.e2.y + wz * B.e2.z;
  return Math.atan2(x2, x1);
}

/** Shift an angle by 2*pi to the representative closest to `near`. */
function unwrapNear(angle: number, near: number): number {
  let a = angle;
  while (a - near > Math.PI) a -= 2 * Math.PI;
  while (a - near < -Math.PI) a += 2 * Math.PI;
  return a;
}

function kneeAnglePoint(B: KneeBasis, theta: number): Vec3Like {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return {
    x: B.cx + (B.e1.x * c + B.e2.x * s) * B.sa,
    y: B.cy + (B.e1.y * c + B.e2.y * s) * B.sa,
    z: B.cz + (B.e1.z * c + B.e2.z * s) * B.sa,
  };
}

/**
 * Ankle path from the prone tail anchor to the standing anchor along the
 * deck: straight in z, keeping the prone clearance above the local deck
 * (0.10 m) easing to the standing ankle height (0.079 m) so the foot slides
 * forward on the deck instead of swinging outboard around the rail.
 */
function proneRoutePoint(prone: LegAnchors, up: LegAnchors, g: number): Vec3Like {
  const k = Math.max(0, Math.min(1, g));
  const z = lerp(prone.ankle.z, up.ankle.z, k);
  const x = lerp(prone.ankle.x, up.ankle.x, k);
  const h0 = prone.ankle.y - deckSurfaceY(prone.ankle.z);
  const h1 = up.ankle.y - deckSurfaceY(up.ankle.z);
  const y = deckSurfaceY(z) + lerp(h0, h1, smoothstep01(k));
  return { x, y, z };
}

/**
 * Continuous leg-chain blend: prone anchors -> seated anchors by sitS,
 * then -> standing anchors by popUpS (both already eased by the caller).
 * Used by the renderer and the transparency/frustum tests.
 *
 * Trajectory contract:
 * - the hip rises linearly with popUpS between the blended start hip and the
 *   standing hip; the feet and the knee-track target follow the eased route
 *   progress g(q) (fast in the middle of the scene's pop-up curve, slower at
 *   its eased ends), keeping joint speed near constant in time.
 * - from prone the ankle slides straight forward along the deck
 *   (proneRoutePoint); from seated it follows the fixed rail-clearing
 *   outboard cubic (legRoute); both routes share the standing endpoint and
 *   are blended linearly by sitS, so every (s, q) combination is continuous
 *   and the three canonical endpoints reproduce exactly.
 * - the knee is solved on the exact thigh/shin circle toward a blended knee
 *   target (prone/seated/standing knee points), which keeps the knee tucked
 *   low under the hips through the pop-up and hits the pose knees exactly at
 *   the endpoints.
 * - the foot pitch flattens early (while the foot is still outboard over the
 *   water) and a foot-mesh deck guard lifts any vertex that would enter the
 *   hull, so the foot never cuts into the deck.
 * - the knee is re-solved from the real thigh/shin lengths, keeping exact
 *   0.45 / 0.43 lengths and foot == ankle.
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
  const s = Math.max(0, Math.min(1, sitS));
  const q = Math.max(0, Math.min(1, popUpS));
  // Feet forward progress: slightly slower through the middle of the pop-up
  // (where the cascaded popUp rises fastest) and quicker at the eased ends,
  // flattening the peak ankle/knee speed without changing the endpoints.
  const g = routeProgress(q);
  const hq = hipProgress(q);
  const hipStart = lerpPoint(prone.hip, sit.hip, s);
  const hip = lerpPoint(hipStart, up.hip, hq);
  const ankleProne = proneRoutePoint(prone, up, g);
  const ankleSeat = legRoutePoint(side, g);
  // Prone-vs-seated weight: exact 0/1 at s = 0/1. The knee swings hardest at
  // the start of the sit-up (prone knee -> seated knee in the solver basis),
  // so the sit route begins gently (slope ~0.57 at s=0) and runs near-linear
  // (slope ~1.018) afterwards, keeping every frame step under 0.03 m.
  const SIT_EASE_L = 0.04;
  const SIT_EASE_A = 0.45;
  const sitProgress = (x: number): number =>
    (1 + SIT_EASE_A * SIT_EASE_L * (1 - Math.exp(-1 / SIT_EASE_L))) * x -
    SIT_EASE_A * SIT_EASE_L * (1 - Math.exp(-x / SIT_EASE_L));
  const ws = sitProgress(s);
  const ankleRaw = lerpPoint(ankleProne, ankleSeat, ws);
  // Prone <-> seated rail arc (smooth, zero at both sit endpoints and faded
  // out by the pop-up): lifts the foot outboard/up while sitting up so it
  // clears the rail corner instead of sliding through the deck.
  const arc = blendArc(s) * (1 - q) * (1 - q);
  ankleRaw.x += side * 0.16 * arc;
  ankleRaw.y += 0.22 * arc;
  // Flatten the foot early (while it is still outboard over the water) so the
  // sole is already flat before it comes inboard over the deck.
  const flat = smoothstep01(q / 0.32);
  const pitchEdge = lerp(prone.footPitch, sit.footPitch, s);
  const footPitch = lerp(pitchEdge, up.footPitch, flat);
  const footYaw = lerp(lerp(prone.footYaw, sit.footYaw, s), up.footYaw, g);
  ankleRaw.y += footDeckLift(ankleRaw, footPitch, footYaw);
  const ankle = clampLegReach(hip, ankleRaw);
  // Knee: solve on the exact thigh/shin circle by blending the pose knee
  // angles (measured in the circle's own basis). This stays free of the
  // projection degeneracy of raw bend-vector mixing and reproduces every pose
  // knee exactly at the endpoints.
  const thetaP = kneeAngleOf(prone, side);
  const thetaS = unwrapNear(kneeAngleOf(sit, side), thetaP);
  const thetaU = unwrapNear(kneeAngleOf(up, side), (thetaP + thetaS) / 2);
  const thetaStart = thetaP + (thetaS - thetaP) * ws;
  // Low tuck: mid pop-up the knees swing under the hips (or slightly outboard
  // of the hands?) so the palms can press beside the lower ribs; the excursion
  // is keyed to g (not q) so it inherits the slowed mid-pop-up timing.
  const tuckAmp = side < 0 ? KNEE_TUCK.front : KNEE_TUCK.back;
  const tg = knotsProgress(TUCK_G, q);
  const tuck = tuckAmp * Math.sin(Math.PI * tg) ** 2 * s;
  const theta = thetaStart + (thetaU - thetaStart) * g + tuck;
  const knee = kneeAnglePoint(kneeBasis(hip, ankle, side), theta);
  // Canonical foot contract: the foot mesh origin IS the ankle joint.
  const foot = footOriginForAnkle(ankle, 0, 0, BODY_LIMBS.footScale);
  return {
    hip,
    knee,
    ankle,
    foot,
    footYaw,
    footPitch,
  };
}
