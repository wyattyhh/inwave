// Standing/riding motion distribution: vestibular stabilization of the body.
//
// Owner playtest (2027-01-02): standing on the board the board is stable but
// the body/head kept swaying — the old rig was ONE rigid child of the board,
// so every wave roll/pitch/heave spun and bobbed the whole 1.78 m body (and
// the head). Real riding: the wave attitude acts on the board and everything
// below the ankles (feet planted on the deck); hips-up (torso, head, eyes)
// stays world-stable through vestibular compensation — it follows only a
// LOW-PASSED (slow) residual of the board attitude instead of the raw wave
// motion, and the knees/ankles absorb the difference.
//
// Model (pure, board-local pose in, board-local pose out):
//   Rb = Rx(boardPitch) * Rz(boardRoll)   (the board's world attitude, YXZ,
//                                          same as boardGroup rotation minus yaw)
//   Qs = Rx(smoothPitch) * Rz(smoothRoll) (low-passed board attitude, tau SMOOTH_TAU)
//   M  = Rb^T * Qs                        (local rotation that yields world Qs)
//   applied about the ankle-line pivot, weighted by the standing blend, plus a
//   local vertical lift (smoothHeave - heave) * w so the eye follows the
//   smoothed heave while the feet ride the deck.
// Legs are then re-solved: ankles/feet stay planted on the deck, hips move
// with the stabilized torso, knees are re-solved on the exact thigh/shin
// circles so segment lengths are preserved and nothing clips.

import { HUMAN, solveKnee, type FullBodyPose, type Vec3Like } from "./body-pose.ts";

export const STANDING_STABILITY = {
  /** Low-pass time constant for the board attitude the body still follows (s). */
  smoothTau: 0.24,
  /**
   * Residual fraction of the (smoothed) board attitude the hips-up body
   * still follows. 0 = robotic world-locked torso; 1 = sway with the board.
   * 0.18 keeps a small natural slow follow while the eye/head sway stays far
   * below the board's own motion.
   */
  angleGain: 0.18,
  /** Residual fraction of the board heave the eye follows (rest cancelled). */
  heaveGain: 0.15,
} as const;

export interface StandingStabilityState {
  pitch: number;
  roll: number;
  heave: number;
  initialized: boolean;
}

export function createStandingStability(): StandingStabilityState {
  return { pitch: 0, roll: 0, heave: 0, initialized: false };
}

export interface StandingStabilityInput {
  dt: number;
  /** 0 prone/sitting .. 1 standing/riding (the popUpS blend). */
  standing: number;
  /** Board world pitch (rad, about local x) and roll (rad, about local z). */
  pitch: number;
  roll: number;
  /** Board world heave (m). */
  heave: number;
}

export function stepStandingStability(
  prev: StandingStabilityState,
  input: StandingStabilityInput,
): StandingStabilityState {
  if (!Number.isFinite(input.pitch) || !Number.isFinite(input.roll) || !Number.isFinite(input.heave)) {
    return prev;
  }
  if (!prev.initialized || !(input.dt > 0)) {
    return { pitch: input.pitch, roll: input.roll, heave: input.heave, initialized: true };
  }
  const k = 1 - Math.exp(-input.dt / STANDING_STABILITY.smoothTau);
  return {
    pitch: prev.pitch + (input.pitch - prev.pitch) * k,
    roll: prev.roll + (input.roll - prev.roll) * k,
    heave: prev.heave + (input.heave - prev.heave) * k,
    initialized: true,
  };
}

type Mat3 = readonly [number, number, number, number, number, number, number, number, number];

function mul3(a: Mat3, b: Mat3): Mat3 {
  const r: number[] = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      let s = 0;
      for (let k = 0; k < 3; k++) s += a[i * 3 + k]! * b[k * 3 + j]!;
      r[i * 3 + j] = s;
    }
  }
  return r as unknown as Mat3;
}

function transpose3(a: Mat3): Mat3 {
  return [
    a[0]!, a[3]!, a[6]!,
    a[1]!, a[4]!, a[7]!,
    a[2]!, a[5]!, a[8]!,
  ];
}

function rx(a: number): Mat3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}

function rz(a: number): Mat3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

/** Matrix exponential of a rotation matrix scaled by weight (axis-angle blend from I). */
function scaleRotation(m: Mat3, w: number): Mat3 {
  if (w >= 0.999999) return m;
  if (w <= 1e-6) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  // Rotation angle and axis from the matrix trace (small-angle safe).
  const tr = m[0]! + m[4]! + m[8]!;
  const cosA = Math.max(-1, Math.min(1, (tr - 1) / 2));
  const angle = Math.acos(cosA);
  if (angle < 1e-7) {
    // Linear blend is exact to O(angle^2) here.
    const out = new Array(9).fill(0);
    for (let i = 0; i < 9; i++) out[i] = (1 - w) * (i % 4 === 0 ? 1 : 0) + w * m[i]!;
    return out as unknown as Mat3;
  }
  const k = w * angle;
  const s = Math.sin(k);
  const c = Math.cos(k);
  const v = 1 - c;
  const ax = (m[7]! - m[5]!) / (2 * Math.sin(angle));
  const ay = (m[2]! - m[6]!) / (2 * Math.sin(angle));
  const az = (m[3]! - m[1]!) / (2 * Math.sin(angle));
  return [
    c + ax * ax * v, ax * ay * v - az * s, ax * az * v + ay * s,
    ay * ax * v + az * s, c + ay * ay * v, ay * az * v - ax * s,
    az * ax * v - ay * s, az * ay * v + ax * s, c + az * az * v,
  ];
}

export interface StandingStabilization {
  /** 0..1 standing blend used this frame. */
  weight: number;
  /** 3x3 board-local compensation rotation (row-major). */
  matrix: Mat3;
  /** Board-local pivot (ankle line midpoint). */
  pivot: Vec3Like;
  /** Board-local vertical lift of hips-up (heave compensation, m). */
  liftY: number;
}

export function computeStandingStabilization(
  smooth: StandingStabilityState,
  board: { pitch: number; roll: number; heave: number },
  standing: number,
  pivot: Vec3Like,
): StandingStabilization {
  const w = Math.max(0, Math.min(1, Number.isFinite(standing) ? standing : 0));
  if (w <= 1e-5) {
    return { weight: 0, matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], pivot, liftY: 0 };
  }
  const rb = mul3(rx(board.pitch), rz(board.roll));
  const qs = mul3(
    rx(smooth.pitch * STANDING_STABILITY.angleGain),
    rz(smooth.roll * STANDING_STABILITY.angleGain),
  );
  const mFull = mul3(transpose3(rb), qs);
  const matrix = scaleRotation(mFull, w);
  return {
    weight: w,
    matrix,
    pivot,
    liftY: (smooth.heave * STANDING_STABILITY.heaveGain - board.heave) * w,
  };
}

export function transformPointStab(s: StandingStabilization, p: Vec3Like): Vec3Like {
  const m = s.matrix;
  const dx = p.x - s.pivot.x;
  const dy = p.y - s.pivot.y;
  const dz = p.z - s.pivot.z;
  return {
    x: s.pivot.x + m[0]! * dx + m[1]! * dy + m[2]! * dz,
    y: s.pivot.y + m[3]! * dx + m[4]! * dy + m[5]! * dz + s.liftY,
    z: s.pivot.z + m[6]! * dx + m[7]! * dy + m[8]! * dz,
  };
}

function transformDirStab(s: StandingStabilization, v: Vec3Like): Vec3Like {
  const m = s.matrix;
  return {
    x: m[0]! * v.x + m[1]! * v.y + m[2]! * v.z,
    y: m[3]! * v.x + m[4]! * v.y + m[5]! * v.z,
    z: m[6]! * v.x + m[7]! * v.y + m[8]! * v.z,
  };
}

function norm3(v: Vec3Like): void {
  const l = Math.hypot(v.x, v.y, v.z) || 1;
  v.x /= l;
  v.y /= l;
  v.z /= l;
}

/**
 * Apply the standing stabilization in place to a solved FullBodyPose
 * (board-local). Upper body (hips-up) rotates rigidly about the ankle pivot
 * and lifts by liftY; ankles/feet stay planted on the deck; knees are
 * re-solved from the moved hips to the planted ankles on the exact thigh/shin
 * circles. No-op at weight 0 (prone / seated untouched).
 */
export function applyStandingStabilization(pose: FullBodyPose, s: StandingStabilization): void {
  if (s.weight <= 1e-5) return;
  // Knee bend reference directions before moving the hips.
  const bendL = {
    x: pose.legs.left.knee.x - pose.legs.left.hip.x,
    y: pose.legs.left.knee.y - pose.legs.left.hip.y,
    z: pose.legs.left.knee.z - pose.legs.left.hip.z,
  };
  const bendR = {
    x: pose.legs.right.knee.x - pose.legs.right.hip.x,
    y: pose.legs.right.knee.y - pose.legs.right.hip.y,
    z: pose.legs.right.knee.z - pose.legs.right.hip.z,
  };
  const ankles = [pose.legs.left.ankle, pose.legs.right.ankle] as const;

  const tp = (p: Vec3Like): void => {
    const q = transformPointStab(s, p);
    p.x = q.x;
    p.y = q.y;
    p.z = q.z;
  };
  const td = (p: Vec3Like): void => {
    const q = transformDirStab(s, p);
    p.x = q.x;
    p.y = q.y;
    p.z = q.z;
  };

  tp(pose.spineBase);
  tp(pose.spineMid);
  tp(pose.spineTop);
  tp(pose.neckBase);
  tp(pose.neckTop);
  tp(pose.headCenter);
  td(pose.headUp);
  norm3(pose.headUp);
  td(pose.headForward);
  norm3(pose.headForward);
  td(pose.torsoRight);
  norm3(pose.torsoRight);
  td(pose.torsoForward);
  norm3(pose.torsoForward);
  tp(pose.shoulders.left);
  tp(pose.shoulders.right);
  tp(pose.hips.left);
  tp(pose.hips.right);
  tp(pose.eye);
  // Legacy torso view follows the stabilized spine.
  pose.torso.y = pose.spineMid.y;
  pose.torso.z = pose.spineMid.z;
  pose.torso.rotX = Math.atan2(pose.spineUp.z, pose.spineUp.y);
  td(pose.spineUp);
  norm3(pose.spineUp);
  pose.torso.rotX = Math.atan2(pose.spineUp.z, pose.spineUp.y);
  pose.eyeY = pose.eye.y;
  pose.eyeZ = pose.eye.z;

  // Re-solve legs: ankles/feet stay on the deck, hips follow the stabilized
  // torso, knees solved on the exact thigh/shin circles.
  const sides = [-1, 1] as const;
  for (let i = 0; i < 2; i++) {
    const side = sides[i]!;
    const leg = side < 0 ? pose.legs.left : pose.legs.right;
    const ankle = ankles[i]!;
    tp(leg.hip);
    const bendIn = side < 0 ? bendL : bendR;
    const bend = transformDirStab(s, bendIn);
    const knee = solveKnee(leg.hip, ankle, HUMAN.thigh, HUMAN.shin, bend);
    leg.knee.x = knee.x;
    leg.knee.y = knee.y;
    leg.knee.z = knee.z;
    leg.ankle.x = ankle.x;
    leg.ankle.y = ankle.y;
    leg.ankle.z = ankle.z;
    leg.foot.x = ankle.x;
    leg.foot.y = ankle.y;
    leg.foot.z = ankle.z;
    const hips = side < 0 ? pose.hips.left : pose.hips.right;
    hips.x = leg.hip.x;
    hips.y = leg.hip.y;
    hips.z = leg.hip.z;
  }
}
