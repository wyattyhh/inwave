// First-person body pose definitions in board-local coordinates.
//
// Board frame: x right, y up, z tail-positive; the nose points toward -z and
// the deck top sits near y = 0.099. Every anchor here is pure data/geometry so
// the renderer, the arms solver and the geometry regression tests read the
// exact same numbers. No DOM or Three.js imports.
//
// The rig has three canonical poses that share one set of limb lengths and
// one set of foot geometry:
//   prone  - arms only, body flat on the deck
//   seated - hips on the deck, knees up, feet planted forward, hands on rails
//   stand  - surf crouch, both feet planted on the deck, torso and arms up
//
// Seated and standing are defined as complete skeletons (hip -> knee -> ankle
// -> foot solved with the same thigh/shin lengths), so the two states cannot
// drift apart into mismatched anchors.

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
  const halfL = 2.34 / 2;
  const noseT = Math.max(0, Math.min(1, (-lz - halfL * 0.55) / (halfL * 0.45)));
  const tailT = Math.max(0, Math.min(1, (lz - halfL * 0.62) / (halfL * 0.38)));
  return (
    DECK_TOP_Y +
    0.06 * (0.5 - 0.5 * Math.cos(noseT * Math.PI)) +
    0.02 * tailT * tailT
  );
}

/** Shared limb and foot dimensions (metres in board-local space). */
export const BODY_LIMBS = {
  thigh: 0.34,
  shin: 0.34,
  footScale: 0.86,
  /** Bottom of the extruded foot geometry at footScale (sole offset). */
  footSoleOffset: 0.094 * 0.86,
  /** Foot geometry origin sits this far forward (-z) of the ankle. */
  footForward: 0.14,
} as const;

/**
 * Torso capsule geometry (before per-pose mesh scale). CapsuleGeometry takes
 * radius + cylinder length; the geometry is baked narrower in x and flatter
 * in z so the torso reads as a ribcage rather than a ball.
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
  foot: Vec3Like;
  footYaw: number;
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
 * Surface point of the torso capsule for a pose, given the local capsule
 * coordinates. Used to bind shoulder joints to the real torso mesh.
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
  footX: number; footY: number; footZ: number; footYaw: number; footScale: number;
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
 * Layout: hips just forward of centre, knees solved up from the deck,
 * shins descending to flat feet planted ahead of the knees, hands gripping
 * the actual rails (x = +/-0.275), and a torso capsule whose shoulder
 * anchors lie on its surface so the arm roots stay attached.
 */
export function seatedBodyPose(_portrait: boolean, _boardPitch = 0): SeatedBodyPose {
  const footScale = BODY_LIMBS.footScale;
  const footSoleOffset = BODY_LIMBS.footSoleOffset;
  const hipX = 0.085;
  const hipZ = 0.05;
  const hipY = deckSurfaceY(hipZ) + 0.14;
  // Compact sit: ankles sit closer to the hips so the knees stay high and
  // the deck feet project BELOW the knees in the player view (never floating
  // up toward the horizon), while the ankles still clear the deck.
  const ankleX = 0.13;
  const ankleZ = -0.34;
  const ankleY = deckSurfaceY(ankleZ) + 0.078;
  const footX = 0.115;
  const footZ = ankleZ - BODY_LIMBS.footForward;
  const footY = deckSurfaceY(footZ) + 0.004 - footSoleOffset;
  const knee = solveKnee(
    { x: hipX, y: hipY, z: hipZ },
    { x: ankleX, y: ankleY, z: ankleZ },
    BODY_LIMBS.thigh,
    BODY_LIMBS.shin,
    { x: 0.20, y: 1, z: -0.05 },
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
    footX, footY, footZ,
    footYaw: -0.18, footScale, footSoleOffset,
    torsoY: torso.y, torsoZ: torso.z, torsoRotX: torso.rotX,
    torsoScaleX: torso.scaleX, torsoScaleY: torso.scaleY, torsoScaleZ: torso.scaleZ,
    shoulderX: Math.abs(shoulder.x), shoulderY: shoulder.y, shoulderZ: shoulder.z,
    // Head over the low seated chest (see the torso hem), eye line a hand
    // above the shoulders so the knees and deck feet read below it. The
    // seated widen is a normal 10 deg (94 portrait / 78 landscape), no
    // longer the old 12 deg portrait-only special case.
    eyeY: 0.80,
    eyeZ: 0.20,
    framingPitch: 0.12,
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
 * a full-height torso with shoulders on its surface, and the ride eye above
 * the shoulders. Left foot is the front foot (toward the nose).
 */
export function standingBodyPose(_portrait: boolean, _boardPitch = 0): StandingBodyPose {
  const footScale = BODY_LIMBS.footScale;
  const footSoleOffset = BODY_LIMBS.footSoleOffset;
  // Surf crouch: hips sit low over the board centre (between the staggered
  // feet), both knees solved below the hips and forward over the toes, and
  // the torso capsule rises from the pelvis to just below the eye line.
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
    // from the board centreline on each side.
    return { hip, knee, ankle, foot, footYaw: -0.22 * side };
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

/** Legs tucked along the tail for the prone -> seated transition. */
export function proneLegAnchors(side: number): LegAnchors {
  return {
    hip: { x: 0.09 * side, y: 0.14, z: 0.46 },
    knee: { x: 0.12 * side, y: 0.14, z: 0.95 },
    ankle: { x: 0.10 * side, y: 0.115, z: 1.15 },
    foot: { x: 0.12 * side, y: 0.12, z: 1.30 },
    footYaw: -0.18 * side,
  };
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
  return {
    hip,
    knee,
    ankle,
    foot,
    footYaw: lerp(lerp(prone.footYaw, sit.footYaw, sitS), up.footYaw, popUpS),
  };
}
