// Chicken-head camera gimbal (owner, 2027-01-01 — AGENTS.md "Camera/arm
// decoupling + gimbal": "Standing ride camera gimbal-stabilized like a chicken
// head: horizon/heading stabilized against board pitch/roll/bob, no
// dizziness." Turn-around: camera rotates with body.).
//
// The contract in one line: while standing/riding the view keeps its world
// attitude like a chicken head — the horizon stays level and the pitch/yaw
// hold steady against board bobbing and tilt — while the yaw still follows
// the intended heading (and tracks the BODY HEADING while turning).
//
//   1. Yaw: when not turning the camera yaw follows the intended heading
//      (the player's look) with no added lag (pass-through — the pose layer's
//      gaze cascade already smooths it). While turning (the turn-around /
//      carve) the camera yaw TRACKS THE BODY HEADING through a single-pole
//      exponential follow: critically damped, monotone (never overshoots),
//      so the camera's angular velocity converges to the body's angular
//      velocity and there is never a lag-then-pullback. The turn engage /
//      release blends smoothly (no pop at the hand-off).
//   2. Pitch: follows the intended look pitch only. Board pitch and board
//      bobbing are NOT inputs to the pitch channel — structurally, board
//      tilt can never reach the camera pitch.
//   3. Roll — horizon stabilization: an un-stabilised head is rigid with the
//      board, so board roll would tilt the horizon 1:1. The gimbal cancels
//      that roll while standing (`roll = (1-standing) * boardRoll`): at
//      standing = 1 the horizon roll error is exactly 0, whatever the board
//      does. Prone/sitting keeps the scene's existing behaviour (the gimbal
//      engages with the standing blend only).
//   4. Board yaw wobble never reaches the camera either: outside a turn the
//      yaw channel only sees the intended heading (gaze), not the board.
//
// Pure TypeScript: no DOM / Three.js, unit-testable in node --test.

/** Gains for the standing camera gimbal. */
export const GIMBAL = {
  /**
   * Camera yaw follow time constant while tracking the body in a turn (s).
   * Single-pole exponential: critically damped, converges, never overshoots.
   */
  yawTau: 0.14,
  /** Intended-pitch follow time constant (s). */
  pitchTau: 0.1,
  /** Standing engage/disengage blend time constant (s). */
  standingTau: 0.22,
  /** Turn-tracking engage/disengage blend time constant (s). */
  turningTau: 0.12,
} as const;

export interface GimbalState {
  /** Camera world yaw (rad), smoothed while body-tracking. */
  yaw: number;
  /** Camera yaw angular velocity (rad/s) of the last step. */
  yawVel: number;
  /** Camera pitch (rad, + down). */
  pitch: number;
  /** Smoothed standing blend 0..1 (gimbal engagement). */
  standing: number;
  /** Smoothed turning blend 0..1 (body-tracking engagement). */
  turning: number;
  /** Last applied frame (external re-seed detection / debugging). */
  last: GimbalFrame | null;
}

export interface GimbalInput {
  dt: number;
  /** 0 prone .. 1 standing/riding. The gimbal engages with this blend. */
  standing: number;
  /** True while the body is turning (turn-around / carve): yaw tracks body. */
  turning?: boolean | undefined;
  /** Intended heading (world rad) — the player's look / ride heading. */
  intendedYaw: number;
  /** Intended look pitch (rad, + down). Board pitch never reaches it. */
  intendedPitch: number;
  /** Body heading (world rad); while turning the camera yaw tracks this. */
  bodyYaw: number;
  /**
   * Board roll disturbance (rad): the tilt an un-stabilised (board-rigid)
   * camera would pick up. Cancelled while standing.
   */
  boardRoll: number;
  /**
   * Board pitch disturbance (rad). Carried for diagnostics/tests only — the
   * pitch channel never consumes it (structural stabilization).
   */
  boardPitch?: number | undefined;
  /**
   * Board vertical bob (m). Carried for diagnostics/tests only — camera
   * orientation never consumes it (structural stabilization).
   */
  boardHeave?: number | undefined;
}

export interface GimbalFrame {
  /** Camera world yaw (rad). */
  yaw: number;
  /** Camera yaw angular velocity (rad/s). */
  yawVel: number;
  /** Camera pitch (rad, + down), stabilized: follows the intended pitch. */
  pitch: number;
  /**
   * Camera world roll (rad) to apply. At standing = 1 this is 0 — the
   * horizon stays level whatever the board roll is.
   */
  roll: number;
  /**
   * Residual horizon roll error (rad): |camera world roll| — the deviation of
   * the view from the world horizon. ~0 while standing (stated tolerance in
   * tests: 0.02 rad).
   */
  horizonRollError: number;
  /** Residual pitch error vs the intended pitch (rad). */
  pitchError: number;
  /** Diagnostics: the smoothed standing / turning blends of this frame. */
  standing: number;
  turning: number;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function wrapAngle(a: number): number {
  let w = a % (Math.PI * 2);
  if (w > Math.PI) w -= Math.PI * 2;
  if (w < -Math.PI) w += Math.PI * 2;
  return w;
}

function lerpAngle(a: number, b: number, t: number): number {
  return a + wrapAngle(b - a) * t;
}

export function createGimbal(seed?: Partial<GimbalState>): GimbalState {
  const yaw = Number.isFinite(seed?.yaw) ? (seed!.yaw as number) : 0;
  return {
    yaw,
    yawVel: 0,
    pitch: Number.isFinite(seed?.pitch) ? (seed!.pitch as number) : 0,
    standing: clamp(Number.isFinite(seed?.standing) ? (seed!.standing as number) : 0, 0, 1),
    turning: 0,
    last: null,
  };
}

/**
 * One dt-correct step of the chicken-head gimbal. Pure.
 *
 * Yaw: turn-tracking (body heading, single-pole follow) is blended with the
 * intended-heading pass-through by the smoothed `turning` blend. The single
 * pole is monotone by construction — the camera can never overshoot the body
 * heading and spring back (no pullback), and during a sustained turn the
 * camera's angular velocity converges to the body's.
 *
 * Pitch: single-pole follow of the intended pitch only.
 *
 * Roll: exact cancellation of the board roll while standing. The correction
 * is feed-forward (the board roll is measured), so there is no observer lag:
 * the residual horizon error is exactly `boardRoll * (1 - standingSmoothed)`.
 */
export function stepGimbal(prev: GimbalState, input: GimbalInput): GimbalState {
  const dt = clamp(Number.isFinite(input.dt) ? input.dt : 0, 0, 0.5);
  if (dt <= 0) {
    // Frozen (review still capture): keep the last applied frame, no motion.
    return prev.last ? { ...prev, last: prev.last } : prev;
  }

  const standingT = clamp(Number.isFinite(input.standing) ? input.standing : 0, 0, 1);
  const standing = prev.standing + (standingT - prev.standing) * (1 - Math.exp(-dt / GIMBAL.standingTau));
  const turningT = input.turning ? 1 : 0;
  const turning = prev.turning + (turningT - prev.turning) * (1 - Math.exp(-dt / GIMBAL.turningTau));

  const intendedYaw = Number.isFinite(input.intendedYaw) ? input.intendedYaw : prev.yaw;
  const bodyYaw = Number.isFinite(input.bodyYaw) ? input.bodyYaw : intendedYaw;
  const boardRoll = Number.isFinite(input.boardRoll) ? input.boardRoll : 0;

  // --- Yaw ---------------------------------------------------------------
  // Body-tracking target smoothed with a single pole (monotone, no
  // overshoot), blended with the intended-heading pass-through by `turning`.
  const kYaw = 1 - Math.exp(-dt / GIMBAL.yawTau);
  const tracked = prev.yaw + wrapAngle(bodyYaw - prev.yaw) * kYaw;
  const yaw = lerpAngle(intendedYaw, tracked, clamp(turning, 0, 1));
  const yawVel = wrapAngle(yaw - prev.yaw) / dt;

  // --- Pitch -------------------------------------------------------------
  // Stabilized: follows the intended pitch ONLY. boardPitch / boardHeave are
  // deliberately not inputs to this channel.
  const kPitch = 1 - Math.exp(-dt / GIMBAL.pitchTau);
  const pitchTarget = Number.isFinite(input.intendedPitch) ? input.intendedPitch : prev.pitch;
  const pitch = prev.pitch + (pitchTarget - prev.pitch) * kPitch;

  // --- Roll (horizon stabilization) --------------------------------------
  // Un-stabilised the view rolls 1:1 with the board; the gimbal cancels it
  // as the standing blend engages. Feed-forward: exact, no observer lag.
  const roll = boardRoll * (1 - clamp(standing, 0, 1));

  const frame: GimbalFrame = {
    yaw,
    yawVel,
    pitch,
    roll,
    horizonRollError: Math.abs(wrapAngle(roll)),
    pitchError: Math.abs(wrapAngle(pitch - pitchTarget)),
    standing,
    turning,
  };

  return {
    yaw,
    yawVel,
    pitch,
    standing,
    turning,
    last: frame,
  };
}
