// Pose layer: posture, gaze and body follow the actual movement state with
// their own inertia (docs/movement-inertia.md). Input never poses the body
// directly. Gaze leads, body delays, board heading follows by inertia; the
// automatic pop-up blends from the current pose on established propulsion.
//
// Head look-back glance is a separate head-only offset: it never feeds the
// movement layer or the body/board chain, so looking back can never turn the
// board. Sitting (0 prone .. 1 sitting) executes immediately on input (body
// action, no slow ramp); the kick-start activity and the pivot weight-back
// blend flow for the fluid prone -> sit-up -> seated pivot -> auto-lie prone
// sequence: the hold feedback ramps pivot, the pivot carries it high without
// a dip at the trigger, and READY auto-lies prone with no segmented stop.

import type { SurferState } from "./state-machine.ts";
import type { CatchPhase } from "./catch-window.ts";
import { GLANCE } from "./glance.ts";
import { wrapAngle } from "./state-machine.ts";
import { STEERING } from "./steering.ts";

/** Internal 3-stage cascade memory for one smoothed pose channel. */
interface CascadeStage {
  s1: number;
  s2: number;
  /** Last output written by the cascade (detects external pose overrides). */
  last: number;
}

interface GlanceTracker {
  v: number;
  a: number;
  last: number;
}

interface PoseFilters {
  baseGaze: CascadeStage;
  glance: GlanceTracker;
  body: CascadeStage;
  /** Body angular velocity (rad/s) actually applied on the last step. */
  bodyVel: number;
  /** Body angular acceleration (rad/s^2) actually applied on the last step. */
  bodyAcc: number;
  gazePitch: CascadeStage;
  popUp: CascadeStage;
  kick: CascadeStage;
}

export interface PoseState {
  /** Leading look direction including the head-only glance (rad, world yaw). */
  gazeYaw: number;
  /** Vertical look angle (rad, + looks down toward the deck). */
  gazePitch: number;
  /** Smoothed trim / weight shift target from riding (-1 low .. +1 high). */
  trim: number;
  /** Delayed body/shoulder direction (rad, world yaw), never follows glance. */
  bodyYaw: number;
  /** Board heading actually reached by locomotion (follows by inertia). */
  boardYaw: number;
  /** Roll lean into a turn, -1..1. */
  lean: number;
  /** Fore/aft weight shift from acceleration, -1..1. */
  weightShift: number;
  /** 0 gliding/rest .. 1 full paddle stroke blend. */
  paddleBlend: number;
  /** Smoothed actual movement effort 0..1.5. */
  effort: number;
  /** Continuous stroke phase driven by the input cadence (never a fixed loop). */
  strokePhase: number;
  /** Smoothed actual yaw rate for arms/camera (rad/s). */
  turnRate: number;
  /** 0..1 automatic pop-up blended from current pose. */
  popUp: number;
  /** Long-axis roll (rad); 0 normally, sweeps 0..2PI during a turtle-roll. */
  roll: number;
  /** 0..1 head lift during pop-up. */
  lift: number;
  /** Head-only look-back offset relative to the base gaze direction (rad). */
  glanceYaw: number;
  /** 0 prone .. 1 sitting on the board (idle / seated turn / shuffle). */
  sit: number;
  /** 0..1 kick-start activity (feet kicking at the surface during lie-down). */
  kick: number;
  /**
   * 0..1 weight-back / nose-lift blend: ramps subtly while a pull-back hold
   * builds the seated anticipation (0.8 s), carries the nose-high pivot
   * through the seated turn without dipping at the trigger, and eases out as
   * the turn completes into the automatic prone lie-down (READY).
   */
  pivot: number;
  /**
   * 0..1 amount of the opposite-arm wave during the automatic turn. The
   * surfer balances the turn with the arm opposite the turn direction.
   */
  waveArm: number;
  /** Which arm waves: -1 = left, +1 = right, 0 = no wave. */
  waveArmSide: -1 | 0 | 1;
  /** Continuous wave phase 0..1; it only advances while the wave is active. */
  wavePhase: number;
  /** @internal Smoothing memory; absent in hand-built test poses. */
  filters?: PoseFilters;
}

export interface PoseStepInput {
  dt: number;
  mode: SurferState;
  catchPhase: CatchPhase;
  boardYaw: number;
  desiredYaw: number;
  yawRate: number;
  speed: number;
  acceleration: number;
  effort: number;
  maxTurnRate: number;
  /** Optional standing look-down target and trim target (P03). */
  gazePitchTarget?: number;
  trimTarget?: number;
  /** Head-only look-back offset target (rad); 0 eases the gaze forward. */
  glanceTarget?: number;
  /** Optional tighter tracker bounds for the standing riding look (rad/s). */
  glanceRateCap?: number | undefined;
  /** Optional tracker time constant for the standing riding look (s). */
  glanceTrackTau?: number | undefined;
  /** Optional velocity-tracker time constant for the standing riding look (s). */
  glanceVelTau?: number | undefined;
  /** Optional acceleration limit for the standing riding look (rad/s^2). */
  glanceMaxAccel?: number | undefined;
  /** Optional jerk limit for the standing riding look (rad/s^3). */
  glanceMaxJerk?: number | undefined;
  /** Body/shoulder heading target without glance (defaults to desiredYaw). */
  bodyTargetYaw?: number;
  /**
   * Hard cap on the body's alignment rate (rad/s). The owner steering model
   * aligns the body to the look at the board+wave derived rate, so the body
   * may never turn faster than that - not in the transient of its own
   * smoothing, not after a huge swipe and not after a frame-time spike. The
   * follower that enforces it is rate-, acceleration- and jerk-limited, so the
   * bound never costs the body its continuity.
   */
  maxBodyRate?: number | undefined;
  /** 0 prone .. 1 sitting target. */
  sitTarget?: number;
  /** 0..1 kick-start activity target. */
  kickTarget?: number;
  /** 0..1 weight-back / nose-lift target (hold feedback + seated pivot). */
  pivotTarget?: number;
  /** 0..1 target for the opposite-arm wave during the automatic turn. */
  waveArmTarget?: number;
  /** Which arm waves: -1 = left, +1 = right, 0 = none. */
  waveArmSide?: -1 | 0 | 1;
  /**
   * Arm stroke cadence command (strokes/s) from the input layer
   * (`LocomotionState.armRate`). The stroke phase advances at this rate
   * exactly — decoupled from board speed/acceleration/inertia (AGENTS.md
   * "Camera/arm decoupling + gimbal"). Omitted: effort-only fallback (still
   * no board-speed term).
   */
  strokeRate?: number | undefined;
}

export const GAZE_TAU = 0.1;
export const GAZE_PITCH_TAU = 0.16;
export const BASE_GAZE_PITCH = 0.135;
/** Sitting camera look: a little further down so knees/feet/hands sit in frame. */
export const SIT_GAZE_PITCH = 0.36;
export const BODY_TAU = 0.34;
export const LEAN_TAU = 0.4;
export const POPUP_RISE_TAU = 0.55;
export const POPUP_FALL_TAU = 0.9;
export const SIT_TAU = 0.28;
export const KICK_TAU = 0.07;
export const PIVOT_TAU_UP = 0.3;
export const PIVOT_TAU_DOWN = 0.55;
/** Opposite-arm wave: it lifts quickly with the turn and settles slowly. */
export const WAVE_ARM_TAU_UP = 0.16;
export const WAVE_ARM_TAU_DOWN = 0.34;
/** Wave cycles per second while the automatic turn runs. */
export const WAVE_ARM_RATE = 1.15;

// Critically smooth 3-stage cascade time constants. A cascade of three
// equal first-order lags is C2: position, velocity and acceleration are
// continuous even when the target jumps, so jerk stays finite and bounded at
// every frame rate. Each stage is dt-correct (exp), so 30/60/120 Hz and
// variable frame times trace the same continuous curve.
export const GAZE_CASCADE_TAU = 0.1;
export const GLANCE_TRACK_TAU = 0.2; // s, head glance pose lag
/** Bounds on the head-only glance tracker (rad/s, rad/s^2, rad/s^3). */
export const GLANCE_MAX_RATE = 4.0;
export const GLANCE_MAX_ACCEL = 80.0;
export const GLANCE_MAX_JERK = 2000.0;
export const GLANCE_VEL_TAU = 0.05;
export const BODY_CASCADE_TAU = 0.08;
/**
 * Time the body's alignment velocity takes to reach the alignment rate (s).
 * The body eases into the limit instead of hitting it, so the torso never
 * changes speed in a single frame.
 */
export const BODY_RATE_TAU = 0.35;
/**
 * Time constant of the body's alignment velocity tracker (s). The velocity
 * approaches its target exponentially, so the follower never overshoots.
 */
export const BODY_VEL_TAU = 0.12;
/**
 * Hard bound on the body's angular jerk (rad/s^3). The acceleration of the
 * alignment follower may only change this fast, which keeps the torso's
 * motion C2-smooth at every frame rate (docs/movement-inertia.md).
 */
export const BODY_MAX_JERK = 300;
/**
 * Arrival settle dust band for the rate-limited body follower (rad, rad/s):
 * the trapezoidal step below makes the discrete brake law exact; this only
 * mops up sub-quantum dust so the body rests at the set angle with exactly
 * zero alignment velocity (AGENTS.md "Camera/arm decoupling + gimbal": body
 * aligns slowly to the set angle, then stays there).
 */
export const BODY_SETTLE_ANGLE = 0.0002;
export const BODY_SETTLE_RATE = 0.002;
export const GAZE_PITCH_CASCADE_TAU = 0.09;
export const POPUP_RISE_CASCADE_TAU = 0.36;
export const POPUP_FALL_CASCADE_TAU = 0.55;
export const KICK_CASCADE_TAU = 0.055;

export function createPose(): PoseState {
  return {
    gazeYaw: 0,
    gazePitch: BASE_GAZE_PITCH,
    trim: 0,
    bodyYaw: 0,
    boardYaw: 0,
    lean: 0,
    weightShift: 0,
    paddleBlend: 0,
    effort: 0,
    strokePhase: 0.12,
    turnRate: 0,
    popUp: 0,
    roll: 0,
    lift: 0,
    glanceYaw: 0,
    sit: 0,
    kick: 0,
    pivot: 0,
    waveArm: 0,
    waveArmSide: 0,
    wavePhase: 0,
    filters: {
      baseGaze: { s1: 0, s2: 0, last: 0 },
      glance: { v: 0, a: 0, last: 0 },
      body: { s1: 0, s2: 0, last: 0 },
      bodyVel: 0,
      bodyAcc: 0,
      gazePitch: { s1: BASE_GAZE_PITCH, s2: BASE_GAZE_PITCH, last: BASE_GAZE_PITCH },
      popUp: { s1: 0, s2: 0, last: 0 },
      kick: { s1: 0, s2: 0, last: 0 },
    },
  };
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * One dt-correct step of a 3-stage cascade. Every stage follows the previous
 * one with the same exponential time constant; the target is approached
 * monotonically (no overshoot) while position, velocity and acceleration stay
 * continuous across target steps. `wrap` keeps angular channels continuous
 * across the +/-PI branch cut. If the visible value was set from outside
 * (tests / encounter roll), the stages re-seed from it instead of dragging it
 * backwards.
 */
function cascade(
  prev: CascadeStage | undefined,
  visible: number,
  target: number,
  tau: number,
  dt: number,
  wrap: boolean,
): { value: number; stage: CascadeStage } {
  let s1: number;
  let s2: number;
  if (prev) {
    const drift = wrap ? wrapAngle(visible - prev.last) : visible - prev.last;
    if (Math.abs(drift) <= 1e-9) {
      s1 = prev.s1;
      s2 = prev.s2;
    } else {
      s1 = visible;
      s2 = visible;
    }
  } else {
    s1 = visible;
    s2 = visible;
  }
  const k = 1 - Math.exp(-dt / Math.max(1e-4, tau));
  const e1 = wrap ? wrapAngle(target - s1) : target - s1;
  s1 += e1 * k;
  const e2 = wrap ? wrapAngle(s1 - s2) : s1 - s2;
  s2 += e2 * k;
  const e3 = wrap ? wrapAngle(s2 - visible) : s2 - visible;
  const value = visible + e3 * k;
  return { value, stage: { s1, s2, last: value } };
}

export function stepPose(prev: PoseState, input: PoseStepInput): PoseState {
  const dt = Math.max(0, input.dt);
  if (dt <= 0) return { ...prev };

  // Head-only glance: a bounded 3rd-order tracker (velocity soft-capped by a
  // tanh, acceleration and jerk hard-limited) so a left/right swipe reversal
  // or a sudden release turns the head along one graceful, monotonic arc
  // instead of whipping across in one frame. It never feeds the body chain.
  const glanceTarget = input.glanceTarget ?? 0;
  const gRateCap = Number.isFinite(input.glanceRateCap)
    ? Math.max(0.05, input.glanceRateCap as number)
    : GLANCE_MAX_RATE;
  const gTrackTau = Number.isFinite(input.glanceTrackTau)
    ? Math.max(0.01, input.glanceTrackTau as number)
    : GLANCE_TRACK_TAU;
  const gVelTau = Number.isFinite(input.glanceVelTau)
    ? Math.max(0.01, input.glanceVelTau as number)
    : GLANCE_VEL_TAU;
  const gMaxAccel = Number.isFinite(input.glanceMaxAccel)
    ? Math.max(0.1, input.glanceMaxAccel as number)
    : GLANCE_MAX_ACCEL;
  const gMaxJerk = Number.isFinite(input.glanceMaxJerk)
    ? Math.max(1, input.glanceMaxJerk as number)
    : GLANCE_MAX_JERK;
  const gPrev = prev.filters?.glance;
  let gV = 0;
  let gA = 0;
  if (gPrev && Math.abs(prev.glanceYaw - gPrev.last) <= 1e-9) {
    gV = gPrev.v;
    gA = gPrev.a;
  }
  const gVDes = gRateCap * Math.tanh((glanceTarget - prev.glanceYaw) / (gTrackTau * gRateCap));
  const gADes = clamp((gVDes - gV) / gVelTau, -gMaxAccel, gMaxAccel);
  gA += clamp(gADes - gA, -gMaxJerk * dt, gMaxJerk * dt);
  gV += gA * dt;
  if (gV > gRateCap) {
    gV = gRateCap;
    if (gA > 0) gA = 0;
  } else if (gV < -gRateCap) {
    gV = -gRateCap;
    if (gA < 0) gA = 0;
  }
  // For the tighter standing riding look only, clamp to monotone arrival so
  // a release or reversal never overshoots; keep `gV` as the tracker's own
  // smooth velocity so a clipped step never injects a jerk spike. Outside
  // riding, the established glance tracker is unchanged.
  const ridingLook = input.glanceRateCap !== undefined;
  const gStep = ridingLook
    ? clamp(gV * dt, Math.min(0, glanceTarget - prev.glanceYaw), Math.max(0, glanceTarget - prev.glanceYaw))
    : gV * dt;
  const glanceYaw = prev.glanceYaw + gStep;

  // Base gaze leads the desired direction; the head-only glance adds on top
  // without feeding the body chain. The body follows the base gaze (or an
  // explicit non-glance target) with a slower lag, so a look-back never
  // twists the torso or board. The board heading is the locomotion output.
  const prevBaseGaze = prev.gazeYaw - prev.glanceYaw;
  const baseRes = cascade(prev.filters?.baseGaze, prevBaseGaze, input.desiredYaw, GAZE_CASCADE_TAU, dt, true);
  const baseGaze = baseRes.value;
  const bodyTarget = input.bodyTargetYaw ?? baseGaze;
  // The body's own velocity and acceleration, measured on every step. They
  // are the hand-over state: the alignment follower continues from them, so
  // the body never changes speed in a single frame.
  const prevBodyVel = prev.filters?.bodyVel ?? 0;
  const prevBodyAcc = prev.filters?.bodyAcc ?? 0;
  const bodyRate =
    input.maxBodyRate !== undefined && Number.isFinite(input.maxBodyRate)
      ? Math.max(0, input.maxBodyRate)
      : undefined;
  let bodyYaw: number;
  let bodyVel: number;
  let bodyAcc: number;
  let bodyStage: CascadeStage;
  if (bodyRate !== undefined && bodyRate > 0) {
    // Owner steering model: the body aligns to the route at the board+wave
    // derived alignment rate. The follower is rate-limited (the alignment
    // rate), acceleration-limited (it eases into the rate instead of hitting
    // it) and jerk-limited (the acceleration itself never steps), and it
    // brakes towards the target so it never overshoots. A huge swipe or a
    // frame-time spike can therefore never snap the torso round.
    const stepDt = Math.min(dt, STEERING.maxStepDt);
    const maxAccel = bodyRate / BODY_RATE_TAU;
    const err = wrapAngle(bodyTarget - prev.bodyYaw);
    // The fastest speed that can still be braked to a stop at the target.
    const brake = Math.sqrt(2 * maxAccel * Math.abs(err));
    const vDes = Math.sign(err) * Math.min(bodyRate, brake);
    const aDes = clamp((vDes - prevBodyVel) / BODY_VEL_TAU, -maxAccel, maxAccel);
    const acc = prevBodyAcc + clamp(aDes - prevBodyAcc, -BODY_MAX_JERK * stepDt, BODY_MAX_JERK * stepDt);
    let vel = prevBodyVel + acc * stepDt;
    // Arrival settle: mop up sub-quantum dust so the body rests at the set
    // angle with exactly zero alignment velocity (no limit cycle).
    if (Math.abs(err) <= BODY_SETTLE_ANGLE && Math.abs(vel) <= BODY_SETTLE_RATE) {
      vel = 0;
    }
    bodyVel = vel;
    bodyAcc = vel === 0 ? 0 : acc;
    // Trapezoidal step (exact constant-acceleration integration): the brake
    // law arrives at the target exactly instead of chattering around it.
    bodyYaw = wrapAngle(prev.bodyYaw + ((prevBodyVel + vel) / 2) * stepDt);
    // Keep the smoothing state in step with the value the body actually took,
    // so handing the body back to the cascade (ride end) is continuous.
    bodyStage = { s1: bodyYaw, s2: bodyYaw, last: bodyYaw };
  } else {
    const bodyRes = cascade(prev.filters?.body, prev.bodyYaw, bodyTarget, BODY_CASCADE_TAU, dt, true);
    bodyYaw = bodyRes.value;
    bodyVel = wrapAngle(bodyYaw - prev.bodyYaw) / Math.max(1e-6, dt);
    bodyAcc = (bodyVel - prevBodyVel) / Math.max(1e-6, dt);
    bodyStage = bodyRes.stage;
  }
  const gazeYaw = baseGaze + glanceYaw;

  const gazePitchTarget = input.gazePitchTarget ?? BASE_GAZE_PITCH;
  const pitchRes = cascade(prev.filters?.gazePitch, prev.gazePitch, gazePitchTarget, GAZE_PITCH_CASCADE_TAU, dt, false);
  const gazePitch = pitchRes.value;

  const leanTarget = clamp(input.yawRate / Math.max(0.1, input.maxTurnRate), -1, 1) * 0.7;
  const lean = prev.lean + (leanTarget - prev.lean) * (1 - Math.exp(-dt / LEAN_TAU));

  const trimTarget = clamp(input.trimTarget ?? 0, -1, 1);
  const trim = prev.trim + (trimTarget - prev.trim) * (1 - Math.exp(-dt / 0.3));
  const weightTarget = input.trimTarget !== undefined ? trim : clamp(input.acceleration * 0.32, -1, 1);
  const weightShift = prev.weightShift + (weightTarget - prev.weightShift) * (1 - Math.exp(-dt / (input.trimTarget !== undefined ? 0.3 : 0.45)));

  const effortTarget = clamp(input.effort, 0, 1.5);
  const effort = prev.effort + (effortTarget - prev.effort) * (1 - Math.exp(-dt / 0.35));
  const turnRate = prev.turnRate + (input.yawRate - prev.turnRate) * (1 - Math.exp(-dt / 0.28));

  const popTarget = input.mode === "TAKEOFF" || input.mode === "RIDING" || input.catchPhase === "takeoff" ? 1 : 0;
  const popTau = popTarget > prev.popUp ? POPUP_RISE_CASCADE_TAU : POPUP_FALL_CASCADE_TAU;
  const popRes = cascade(prev.filters?.popUp, prev.popUp, popTarget, popTau, dt, false);
  const popUp = clamp(popRes.value, 0, 1);
  const popStage = { ...popRes.stage, last: popUp };

  const sitTarget = clamp(input.sitTarget ?? 0, 0, 1);
  // Owner decision: sitting UP executes immediately on input (the body action
  // answers the swipe at once). Lying back down - including the automatic
  // READY lie-down and the post-ride return - eases from the current pose so
  // the seated posture never snaps flat in one frame.
  let sit: number;
  if (sitTarget > prev.sit) {
    sit = sitTarget;
  } else if (prev.sit > 0) {
    const kSit = 1 - Math.exp(-dt / SIT_TAU);
    sit = prev.sit + (sitTarget - prev.sit) * kSit;
    if (Math.abs(sit - sitTarget) < 0.004) sit = sitTarget;
  } else {
    sit = sitTarget;
  }
  const kickTarget = clamp(input.kickTarget ?? 0, 0, 1);
  const kickRes = cascade(prev.filters?.kick, prev.kick, kickTarget, KICK_CASCADE_TAU, dt, false);
  const kick = kickRes.value;
  // Weight-back / nose-lift blend: engages quickly while the hold builds or
  // the pivot turns, eases out slowly when it releases (no snap).
  const pivotTarget = clamp(input.pivotTarget ?? 0, 0, 1);
  const pivotTau = pivotTarget > prev.pivot ? PIVOT_TAU_UP : PIVOT_TAU_DOWN;
  const pivot = prev.pivot + (pivotTarget - prev.pivot) * (1 - Math.exp(-dt / pivotTau));

  // Opposite-arm wave: the automatic turn waves the arm opposite the turn
  // direction. The amount eases in with the turn and eases out when the
  // surfer auto-lies prone; the phase only advances while the wave runs, so
  // the gesture always starts from the same point of the arc.
  const waveTarget = clamp(input.waveArmTarget ?? 0, 0, 1);
  const waveTau = waveTarget > prev.waveArm ? WAVE_ARM_TAU_UP : WAVE_ARM_TAU_DOWN;
  const waveArm = prev.waveArm + (waveTarget - prev.waveArm) * (1 - Math.exp(-dt / waveTau));
  const waveArmSide = waveTarget > 0
    ? (input.waveArmSide ?? 0)
    : waveArm > 0.01
      ? prev.waveArmSide
      : 0;
  const wavePhase = waveTarget > 0 ? (prev.wavePhase + dt * WAVE_ARM_RATE) % 1 : prev.wavePhase;

  const eNorm = clamp(effort / 1.1, 0, 1.5);
  const blendTarget = input.mode === "TAKEOFF" ? 0 : clamp((eNorm - 0.05) / 0.27, 0, 1);
  const paddleBlend = prev.paddleBlend + (blendTarget - prev.paddleBlend) * (1 - Math.exp(-dt / 0.8));

  // Phase velocity is the INPUT cadence (the arm rate command), never a
  // board-speed/effort mix (AGENTS.md "Camera/arm decoupling + gimbal": arms
  // match player input rate directly, decoupled from board inertia). With no
  // cadence command supplied an effort-only fallback keeps the motion alive —
  // still decoupled from board speed.
  const freq =
    input.strokeRate !== undefined && Number.isFinite(input.strokeRate)
      ? Math.max(0, input.strokeRate)
      : (0.24 + 0.2 * eNorm) * (0.22 + 0.78 * paddleBlend);
  const strokePhase = (prev.strokePhase + dt * freq) % 1;

  return {
    gazeYaw,
    gazePitch,
    trim,
    bodyYaw,
    boardYaw: input.boardYaw,
    lean,
    weightShift,
    paddleBlend,
    effort,
    strokePhase,
    turnRate,
    popUp,
    roll: prev.roll,
    lift: popUp,
    glanceYaw,
    sit,
    kick,
    pivot,
    waveArm,
    waveArmSide,
    wavePhase,
    filters: {
      baseGaze: baseRes.stage,
      glance: { v: gV, a: gA, last: glanceYaw },
      body: bodyStage,
      bodyVel,
      bodyAcc,
      gazePitch: pitchRes.stage,
      popUp: popStage,
      kick: kickRes.stage,
    },
  };
}
