// First-person body pose definitions in board-local coordinates.
//
// Board frame: x right, y up, z tail-positive; the nose points toward -z and
// the deck top sits near y = 0.099. Every anchor here is pure data/geometry so
// the renderer, the arms solver and the geometry regression tests read the
// exact same numbers. No DOM or Three.js imports.
//
// The rig has three canonical poses that share one set of limb lengths and
// one set of foot geometry:
//   prone  - arms only, body flat on the deck (no rendered torso)
//   seated - hips low on the deck, low knees, shins/feet hanging outside the
//            rails into the water, hands on the rails
//   stand  - surf crouch, both feet planted on the deck, arms up (the torso
//            numbers remain shoulder-root anchors only and are never rendered)
//
// Seated and standing are defined as complete skeletons (hip -> knee -> ankle
// -> foot solved with the same thigh/shin lengths), so the two states cannot
// drift apart into mismatched anchors.

import { BOARD_DIMS } from "./board-physics.ts";
import { RIDE_CAMERA } from "./params.ts";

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

/** Shared limb and foot dimensions (metres in board-local space). */
export const BODY_LIMBS = {
  thigh: 0.34,
  shin: 0.34,
  footScale: 0.86,
  /** Bottom of the extruded foot geometry at footScale (sole offset). */
  footSoleOffset: 0.094 * 0.86,
  /** Foot geometry origin sits this far forward (-z) of the ankle. */
  footForward: 0.14,
  /** Ankle offset above the foot mesh origin in standing placement (metres). */
  footAnkleY: 0.085 - 0.004 + 0.094 * 0.86,
  /** Slimmer shin radii: seated shins pass outside the rail for clearance. */
  shinRadiusKnee: 0.034,
  shinRadiusAnkle: 0.024,
  /** Relaxed seated foot hangs toes-down underwater. */
  seatedFootPitch: -0.65,
} as const;

/**
 * Foot mesh origin for an ankle hung at `footPitch` (rotation.x, negative =
 * toes down) with `footYaw` (rotation.y). Mirrors the scene's Euler order
 * (XYZ: Rx * Ry) so the ankle joint sits exactly at the ankle anchor while the
 * foot mesh stays attached to the shin.
 */
export function footOriginForAnkle(
  ankle: Vec3Like,
  footPitch: number,
  footYaw: number,
  scale: number = BODY_LIMBS.footScale,
): Vec3Like {
  const oy = BODY_LIMBS.footAnkleY;
  const oz = BODY_LIMBS.footForward;
  // Rx(pitch) * Ry(yaw) applied to the scaled ankle offset (0, oy, oz).
  const x1 = Math.sin(footYaw) * oz;
  const y1 = oy;
  const z1 = Math.cos(footYaw) * oz;
  const cp = Math.cos(footPitch);
  const sp = Math.sin(footPitch);
  const x2 = x1;
  const y2 = y1 * cp - z1 * sp;
  const z2 = y1 * sp + z1 * cp;
  // scale is applied to the mesh geometry; the offsets above are already the
  // scaled world distances (oy/oz are defined in world metres at footScale).
  void scale;
  return { x: ankle.x - x2, y: ankle.y - y2, z: ankle.z - z2 };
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

/**
 * Canonical prone first-person arm skeleton (A-deck).
 *
 * Board frame: x right, y up, z tail-positive (nose toward -z). The prone eye
 * sits at y = 0.450, z = +0.04 portrait / -0.04 landscape, so the shoulder
 * roots MUST sit toward the tail (larger z) of the eye - this is an anatomical
 * ordering constraint, not a framing preference. From there the 0.55 m arm
 * bends naturally (~125 deg elbow interior) to hands resting palm-down on the
 * deck ahead near the rails; the forearms enter from the bottom corners while
 * the upper arms stay behind/below the camera. `arms.ts` reads these anchors
 * directly so the rendered rig and the acceptance tests share one source.
 */
export const PRONE_BODY = {
  shoulder: { x: 0.195, y: 0.172, z: 0.110 },
  /** Hand rest on the deck: wrist x/z board-local, `aboveDeck` over the local deck surface. */
  handRest: { x: 0.190, z: -0.380, aboveDeck: 0.046 },
  /** IK pole for the prone rest elbow (outboard / level, behind the frame). */
  poleAzDeg: 86.0,
  poleElDeg: -2.0,
  /** Natural prone hand: neutral wrist, palm down, gentle relaxed finger curl. */
  rest: {
    wristFlex: 0.055,
    yawOut: 0.04,
    roll: 0.0,
    mcpCurl: 0.04,
    pipCurl: 0.08,
  },
} as const;

/**
 * Torso capsule anchor dimensions (before per-pose mesh scale). Originally
 * sized for a rendered capsule; the torso mesh is gone and these numbers now
 * exist ONLY to derive invisible shoulder-root anchors (torsoShoulder) so arm
 * roots keep their body-relative placement without drawing a torso in any
 * state.
 */
export const TORSO_CAPSULE = {
  radius: 0.145,
  length: 0.26,
  xScale: 1.12,
  zScale: 0.72,
  /** Half height of the capsule geometry along local Y. */
  halfHeight: 0.13 + 0.145,
  /** Local surface point (before mesh scale) where an arm shoulder attaches. */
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
  /** Foot mesh origin (not the ankle joint); sole = origin + footSoleOffset at pitch 0. */
  foot: Vec3Like;
  footYaw: number;
  /** Foot mesh rotation.x: 0 = flat deck stance, negative = toes down underwater. */
  footPitch: number;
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
 * Surface point of the (never rendered) torso anchor for a pose, given local
 * capsule coordinates. Used only to bind arm shoulder roots.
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

export function torsoShoulder(torso: TorsoPose, side: number): Vec3Like {
  return torsoSurfacePoint(torso, {
    x: side * TORSO_CAPSULE.shoulderLocalX,
    y: TORSO_CAPSULE.shoulderLocalY,
    z: 0,
  });
}

export interface SeatedBodyPose {
  hipX: number; hipY: number; hipZ: number;
  kneeX: number; kneeY: number; kneeZ: number;
  ankleX: number; ankleY: number; ankleZ: number;
  footX: number; footY: number; footZ: number; footYaw: number; footPitch: number; footScale: number;
  torsoY: number; torsoZ: number; torsoRotX: number;
  torsoScaleX: number; torsoScaleY: number; torsoScaleZ: number;
  shoulderX: number; shoulderY: number; shoulderZ: number;
  eyeY: number; eyeZ: number; framingPitch: number; fovWiden: number;
  /** Bottom of the extruded foot geometry at footScale (sole offset). */
  footSoleOffset: number;
  torso: TorsoPose;
}

/**
 * Seated pose in board-local metres. The camera rides the same board frame
 * (pitch included) as the body, so the pose itself stays fixed relative to
 * the board at every pitch.
 *
 * Layout: hips low on the deck (deck + 0.075), thighs nearly flat on the
 * deck, low knees just above the hips near the rails (x ~0.276, z ~-0.224),
 * shins angling down and outboard past the rails into the water, ankles
 * below the calm waterline, feet hanging toes-down fully submerged. Hands
 * rest on the rail edges beside the hips/knees. The torso numbers are
 * invisible shoulder-root anchors only: never rendered.
 */
export function seatedBodyPose(_portrait: boolean, _boardPitch = 0): SeatedBodyPose {
  const footScale = BODY_LIMBS.footScale;
  const footSoleOffset = BODY_LIMBS.footSoleOffset;
  const hipX = 0.08;
  const hipZ = 0.05;
  const hipY = deckSurfaceY(hipZ) + 0.075;
  // Ankles below the calm waterline and well outside the rail. Exact
  // thigh = shin = 0.34 with the knee as low/inboard as a non-penetrating
  // calf allows: the solved knee sits ~0.046 m above the hip near the rail
  // (x ~0.276, z ~-0.224). Moving the knee to x 0.22-0.24 would push the
  // straight shin through the rail top corner because the limb lengths are
  // fixed and the shin has real thickness, so the geometric optimum is used.
  const ankleX = 0.45;
  const ankleY = -0.07;
  const ankleZ = -0.26;
  const footYaw = -0.18;
  const footPitch = BODY_LIMBS.seatedFootPitch;
  const knee = solveKnee(
    { x: hipX, y: hipY, z: hipZ },
    { x: ankleX, y: ankleY, z: ankleZ },
    BODY_LIMBS.thigh,
    BODY_LIMBS.shin,
    { x: 0.051, y: 0.813, z: -0.579 },
  );
  const foot = footOriginForAnkle(
    { x: ankleX, y: ankleY, z: ankleZ },
    footPitch,
    footYaw,
    footScale,
  );
  const torso: TorsoPose = {
    y: 0.405,
    z: 0.075,
    rotX: -0.30,
    scaleX: 0.92,
    scaleY: 0.78,
    scaleZ: 0.88,
  };
  const shoulder = torsoShoulder(torso, 1);
  return {
    hipX, hipY, hipZ,
    kneeX: Math.abs(knee.x), kneeY: knee.y, kneeZ: knee.z,
    ankleX, ankleY, ankleZ,
    footX: Math.abs(foot.x), footY: foot.y, footZ: foot.z,
    footYaw, footPitch, footScale, footSoleOffset,
    torsoY: torso.y, torsoZ: torso.z, torsoRotX: torso.rotX,
    torsoScaleX: torso.scaleX, torsoScaleY: torso.scaleY, torsoScaleZ: torso.scaleZ,
    shoulderX: Math.abs(shoulder.x), shoulderY: shoulder.y, shoulderZ: shoulder.z,
    // Eye above the low seated shoulders, set back from the knees so the low
    // thighs/knees, rail hands and the submerged calves read below the horizon
    // in both portrait and landscape (horizon stays in frame with the
    // framing pitch below the vertical half-FOV).
    eyeY: 0.90,
    eyeZ: 0.48,
    framingPitch: 0.22,
    fovWiden: 10,
    torso,
  };
}

export function seatedLegAnchors(pose: SeatedBodyPose, side: number): LegAnchors {
  return {
    hip: { x: pose.hipX * side, y: pose.hipY, z: pose.hipZ },
    knee: { x: pose.kneeX * side, y: pose.kneeY, z: pose.kneeZ },
    ankle: { x: pose.ankleX * side, y: pose.ankleY, z: pose.ankleZ },
    foot: { x: pose.footX * side, y: pose.footY, z: pose.footZ },
    footYaw: pose.footYaw * side,
    footPitch: pose.footPitch,
  };
}

export interface StandingBodyPose {
  legs: { left: LegAnchors; right: LegAnchors };
  torso: TorsoPose;
  shoulders: { left: Vec3Like; right: Vec3Like };
  eyeY: number;
  eyeZ: number;
  footScale: number;
  footSoleOffset: number;
  framingPitch: number;
}

/**
 * Standing surf crouch: staggered feet planted on the deck, knees solved
 * forward from the hips with the same thigh/shin lengths as the seated rig,
 * invisible torso anchor numbers giving shoulder roots, and the ride eye
 * above the shoulders. Left foot is the front foot (toward the nose).
 */
export function standingBodyPose(_portrait: boolean, _boardPitch = 0): StandingBodyPose {
  const footScale = BODY_LIMBS.footScale;
  const footSoleOffset = BODY_LIMBS.footSoleOffset;
  // Surf crouch: hips sit low over the board centre (between the staggered
  // feet), both knees solved below the hips and forward over the toes, and
  // the invisible torso anchor rises from pelvis to shoulder roots.
  const hipZ = -0.04;
  const hipY = deckSurfaceY(hipZ) + 0.48;
  const torso: TorsoPose = {
    y: 0.72,
    z: 0.02,
    rotX: -0.15,
    scaleX: 1.0,
    scaleY: 0.85,
    scaleZ: 0.95,
  };
  const leftShoulder = torsoShoulder(torso, -1);
  const rightShoulder = torsoShoulder(torso, 1);
  const makeLeg = (
    side: number,
    ankleX: number,
    ankleZ: number,
  ): LegAnchors => {
    const ankleY = deckSurfaceY(ankleZ) + 0.085;
    const footZ = ankleZ - BODY_LIMBS.footForward;
    const hip = { x: 0.09 * side, y: hipY, z: hipZ };
    const ankle = { x: ankleX * side, y: ankleY, z: ankleZ };
    const knee = solveKnee(
      hip,
      ankle,
      BODY_LIMBS.thigh,
      BODY_LIMBS.shin,
      { x: 0.15 * side, y: -0.22, z: -1 },
    );
    const foot = {
      x: ankleX * side,
      y: deckSurfaceY(footZ) + 0.004 - footSoleOffset,
      z: footZ,
    };
    // Same outward foot splay convention as the seated feet: toes turn away
    // from the board centreline on each side. Standing feet stay flat on the
    // deck (footPitch 0), so their behaviour is unchanged.
    return { hip, knee, ankle, foot, footYaw: -0.22 * side, footPitch: 0 };
  };
  return {
    legs: {
      // Front foot forward toward the nose; back foot near the tail.
      left: makeLeg(-1, 0.14, -0.28),
      right: makeLeg(1, 0.14, 0.12),
    },
    torso,
    shoulders: { left: leftShoulder, right: rightShoulder },
    eyeY: RIDE_CAMERA.standEyeY,
    eyeZ: RIDE_CAMERA.standEyeZ,
    footScale,
    footSoleOffset,
    framingPitch: 0,
  };
}

export function standingLegAnchors(pose: StandingBodyPose, side: number): LegAnchors {
  return side < 0 ? pose.legs.left : pose.legs.right;
}

export function standingShoulder(pose: StandingBodyPose, side: number): Vec3Like {
  return side < 0 ? pose.shoulders.left : pose.shoulders.right;
}

/**
 * Legs tucked along the tail for the prone -> seated transition. Every anchor
 * rides above the deck (deck-relative, not a fixed world height) so the old
 * tail-tuck ankle below deck / inside the tail hull can never recur.
 */
export function proneLegAnchors(side: number): LegAnchors {
  return {
    hip: { x: 0.09 * side, y: deckSurfaceY(0.46) + 0.075, z: 0.46 },
    knee: { x: 0.12 * side, y: deckSurfaceY(0.95) + 0.074, z: 0.95 },
    ankle: { x: 0.10 * side, y: deckSurfaceY(1.15) + 0.055, z: 1.15 },
    foot: { x: 0.12 * side, y: deckSurfaceY(1.30) + 0.055, z: 1.30 },
    footYaw: -0.18 * side,
    footPitch: 0,
  };
}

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
 * Continuous leg-chain blend: prone anchors -> seated anchors by sitS,
 * then -> standing anchors by popUpS (both already smoothstepped by the
 * caller). Used by the renderer and the transparency/frustum tests.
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
  const knee = lerpPoint(lerpPoint(prone.knee, sit.knee, sitS), up.knee, popUpS);
  const ankle = lerpPoint(lerpPoint(prone.ankle, sit.ankle, sitS), up.ankle, popUpS);
  const foot = lerpPoint(lerpPoint(prone.foot, sit.foot, sitS), up.foot, popUpS);
  // A straight lerp crosses the rail corner (underwater seated limbs <-> deck
  // prone/standing limbs). Swing the lower limbs outboard and lift them in a
  // smooth arc so the swing clears the hull instead of cutting through it.
  const arc1 = blendArc(sitS);
  const arc2 = blendArc(popUpS);
  const out = side; // +x on the right, -x on the left
  knee.x += out * 0.06 * arc1 + out * 0.04 * arc2;
  knee.y += 0.08 * arc1 + 0.05 * arc2;
  ankle.x += out * 0.16 * arc1 + out * 0.18 * arc2;
  ankle.y += 0.22 * arc1 + 0.28 * arc2;
  foot.x += out * 0.20 * arc1 + out * 0.22 * arc2;
  foot.y += 0.30 * arc1 + 0.80 * arc2;
  return {
    hip,
    knee,
    ankle,
    foot,
    footYaw: lerp(lerp(prone.footYaw, sit.footYaw, sitS), up.footYaw, popUpS),
    footPitch: lerp(lerp(prone.footPitch, sit.footPitch, sitS), up.footPitch, popUpS),
  };
}
