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
  /**
   * Fast look cascade stages (CHASE/TAKEOFF/RIDING look channel). Seeded with
   * the current velocity/acceleration whenever the bounded glance tracker
   * hands over, so position, velocity and acceleration stay continuous across
   * mode changes.
   */
  look: CascadeStage;
  body: CascadeStage;
  /** Body angular velocity (rad/s) actually applied on the last step. */
  bodyVel: number;
  /** Body angular acceleration (rad/s^2) actually applied on the last step. */
  bodyAcc: number;
  /** Standing body follow reference heading (rad, world yaw). */
  bodyRef: number;
  /** Standing body follow reference angular velocity (rad/s). */
  bodyRefVel: number;
  /** True when the standing body follower produced bodyYaw on the last step. */
  bodyFollow: boolean;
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
  /** Continuous, speed/effort-dependent stroke phase (never a fixed loop). */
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
export const GLANCE_TRACK_TAU = 0.2; // s, head glance pose lag (CHASE/TAKEOFF look-back)
/** Bounds on the head-only glance tracker (rad/s, rad/s^2, rad/s^3). */
export const GLANCE_MAX_RATE = 4.0;
export const GLANCE_MAX_ACCEL = 80.0;
export const GLANCE_MAX_JERK = 2000.0;
export const GLANCE_VEL_TAU = 0.05;
/**
 * Camera-look time constant (s) for the fast look channel (CHASE, TAKEOFF,
 * RIDING): exact 3-stage linear cascade (C2, monotone, zero overshoot,
 * dt-exact). Those modes receive already-linear, monotone, capped look targets
 * (steering look in RIDING, linear drag look / look-back in CHASE/TAKEOFF, and
 * look-back release), so this layer must not stack a second slow filter on
 * top: the 90% step response is 5.32 * tau ~= 21 ms continuous (~33 ms sampled
 * at 60 Hz, ~25 ms at 120 Hz), i.e. the camera look tracks the target within
 * 1-2 frames with no trailing or overshoot. The bounded GLANCE tracker above
 * stays in charge of the seated/prone and other modes (LINEUP, POSITIONING,
 * PADDLE, SEATED, TURNING, READY, ...), which are unchanged.
 */
export const STANDING_LOOK_TAU = 0.004;
export const BODY_CASCADE_TAU = 0.08;
/**
 * Standing body follower: time for the rate-limited reference heading (which
 * tracks bodyTargetYaw) to accelerate from rest to the alignment rate (s).
 * The reference acceleration limit is alignmentRate / BODY_RATE_TAU
 * (~10.3 rad/s^2 at the funboard test wave's 2.06 rad/s alignment rate): a
 * zero-overshoot discrete braking rate limiter (same law as the steering
 * route) eases into and out of the alignment rate without snaping, and its
 * velocity is hard-clamped to the alignment rate.
 */
export const BODY_RATE_TAU = 0.2;
/**
 * Time constant (s) of the critically damped second-order follower that
 * tracks the rate-limited reference heading. Transfer function
 * w^2/(s+w)^2 with w = 1 / BODY_FILTER_TAU: impulse response w^2 t e^-wt is
 * non-negative and integrates to 1, so the body heading is a convex
 * combination of past reference headings — it can never overshoot the
 * reference or the route, its velocity stays inside the alignment rate, and
 * its acceleration stays bounded by the reference acceleration limit. Solved
 * in closed form per step for a linearly moving reference, so it is exact at
 * 30/60/120 Hz and any dt (C2-smooth, no Euler/jerk-limited chatter or limit
 * cycles). Measured on the funboard test wave: a 0.3 rad route settles 90% in
 * ~0.33 s, 0.08 rad in ~0.22 s, max accel ~10 rad/s^2, max jerk ~250 rad/s^3,
 * overshoot 0.
 */
export const BODY_FILTER_TAU = 0.03;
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
      look: { s1: 0, s2: 0, last: 0 },
      body: { s1: 0, s2: 0, last: 0 },
      bodyVel: 0,
      bodyAcc: 0,
      bodyRef: 0,
      bodyRefVel: 0,
      bodyFollow: false,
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

/**
 * Exact dt-correct step of a 3-stage first-order cascade (equal taus) for a
 * target held over dt: closed-form matrix exponential of the cascade ODE.
 * Unlike the frame-stepped `cascade` above, the sampled trace is identical at
 * 30/60/120 Hz and any variable dt (semigroup property), C2 continuous,
 * monotone and overshoot-free for any target step. `stage.s1/s2` encode the
 * derivatives exactly: v = (s2 - y) / tau, a = (s1 - 2 s2 + y) / tau^2.
 */
function exactCascade3(
  prev: CascadeStage,
  visible: number,
  target: number,
  tau: number,
  dt: number,
): { value: number; stage: CascadeStage } {
  const t = Math.max(1e-4, tau);
  const x = dt / t;
  const decay = Math.exp(-x);
  const e1 = target - prev.s1;
  const e2 = target - prev.s2;
  const e3 = target - visible;
  const s1 = target - decay * e1;
  const s2 = target - decay * (e2 + x * e1);
  const value = target - decay * (e3 + x * e2 + 0.5 * x * x * e1);
  return { value, stage: { s1, s2, last: value } };
}

/** Inverse of the derivative map: cascade stages for (position, v, a). */
function seedLookStage(visible: number, v: number, a: number, tau: number): CascadeStage {
  const s2 = visible + v * tau;
  const s1 = visible + 2 * v * tau + a * tau * tau;
  return { s1, s2, last: visible };
}

export function stepPose(prev: PoseState, input: PoseStepInput): PoseState {
  const dt = Math.max(0, input.dt);
  if (dt <= 0) return { ...prev };

  // Head-only glance / camera look. It never feeds the body chain.
  //
  // CHASE / TAKEOFF / RIDING: the glance channel carries the owner's linear
  // look target (steering look in RIDING, linear drag look / look-back in
  // CHASE/TAKEOFF). Camera look must track it with minimal lag, so it runs
  // through the exact 3-stage cascade: fast (90% in ~21 ms continuous / <=35 ms
  // at 30/60/120 Hz), monotone (zero overshoot), dt-exact and C2-continuous.
  //
  // Everywhere else (seated/prone look-back, LINEUP/POSITIONING/PADDLE, ...):
  // the bounded 3rd-order tracker (velocity soft-capped by a tanh, acceleration
  // and jerk hard-limited) is unchanged. The two channels hand over position,
  // velocity and acceleration continuously when the mode changes.
  const glanceTarget = input.glanceTarget ?? 0;
  const gPrev = prev.filters?.glance;
  const glanceValid = !!gPrev && Math.abs(prev.glanceYaw - gPrev.last) <= 1e-9;
  const lookPrev = prev.filters?.look;
  const lookValid = !!lookPrev && Math.abs(prev.glanceYaw - lookPrev.last) <= 1e-9;
  let glanceYaw: number;
  let gV = 0;
  let gA = 0;
  let lookStage: CascadeStage;
  const fastLook =
    input.mode === "RIDING" || input.mode === "CHASE" || input.mode === "TAKEOFF";
  if (fastLook) {
    let stage: CascadeStage;
    if (lookValid) {
      stage = lookPrev!;
    } else if (glanceValid) {
      const v0 = clamp(gPrev!.v, -GLANCE_MAX_RATE, GLANCE_MAX_RATE);
      const a0 = clamp(gPrev!.a, -GLANCE_MAX_ACCEL, GLANCE_MAX_ACCEL);
      stage = seedLookStage(prev.glanceYaw, v0, a0, STANDING_LOOK_TAU);
    } else {
      stage = { s1: prev.glanceYaw, s2: prev.glanceYaw, last: prev.glanceYaw };
    }
    const res = exactCascade3(stage, prev.glanceYaw, glanceTarget, STANDING_LOOK_TAU, dt);
    glanceYaw = res.value;
    lookStage = res.stage;
    // Store the applied derivatives (clamped to the glide tracker's bounds)
    // so switching out of RIDING resumes from the same motion state.
    const tau = STANDING_LOOK_TAU;
    gV = clamp((res.stage.s2 - glanceYaw) / tau, -GLANCE_MAX_RATE, GLANCE_MAX_RATE);
    gA = clamp((res.stage.s1 - 2 * res.stage.s2 + glanceYaw) / (tau * tau), -GLANCE_MAX_ACCEL, GLANCE_MAX_ACCEL);
  } else {
    if (glanceValid) {
      gV = gPrev!.v;
      gA = gPrev!.a;
    }
    const gVDes = GLANCE_MAX_RATE * Math.tanh((glanceTarget - prev.glanceYaw) / (GLANCE_TRACK_TAU * GLANCE_MAX_RATE));
    const gADes = clamp((gVDes - gV) / GLANCE_VEL_TAU, -GLANCE_MAX_ACCEL, GLANCE_MAX_ACCEL);
    gA += clamp(gADes - gA, -GLANCE_MAX_JERK * dt, GLANCE_MAX_JERK * dt);
    gV += gA * dt;
    if (gV > GLANCE_MAX_RATE) {
      gV = GLANCE_MAX_RATE;
      if (gA > 0) gA = 0;
    } else if (gV < -GLANCE_MAX_RATE) {
      gV = -GLANCE_MAX_RATE;
      if (gA < 0) gA = 0;
    }
    glanceYaw = prev.glanceYaw + gV * dt;
    lookStage = seedLookStage(glanceYaw, gV, gA, STANDING_LOOK_TAU);
  }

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
  const bodyRate =
    input.maxBodyRate !== undefined && Number.isFinite(input.maxBodyRate)
      ? Math.max(0, input.maxBodyRate)
      : undefined;
  let bodyYaw: number;
  let bodyVel: number;
  let bodyAcc: number;
  let bodyStage: CascadeStage;
  let bodyRef = prev.filters?.bodyRef ?? prev.bodyYaw;
  let bodyRefVel = prev.filters?.bodyRefVel ?? 0;
  let bodyFollow = false;
  if (bodyRate !== undefined && bodyRate > 0) {
    // Owner steering model: the body aligns to the route at the board+wave
    // derived alignment rate. Two clean stages, both dt-exact:
    //
    // 1. Reference trajectory: a zero-overshoot discrete braking rate limiter
    //    (same law as the steering route) with acceleration limit
    //    bodyRate / BODY_RATE_TAU. It eases into/out of the alignment rate,
    //    brakes onto bodyTargetYaw without overshoot, and never exceeds
    //    bodyRate. A huge swipe or frame-time spike cannot snap it.
    // 2. Critically damped second-order follower (w^2/(s+w)^2) tracking the
    //    reference in closed form for its linear per-step motion. Its impulse
    //    response is non-negative and integrates to 1, so the torso heading is
    //    a convex blend of past reference headings: zero overshoot, velocity
    //    bounded by the reference rate (hence bodyRate), acceleration bounded
    //    by the reference acceleration limit, finite jerk, and exact at
    //    30/60/120 Hz (no Euler/jerk-limiter limit cycles).
    const stepDt = Math.min(dt, STEERING.maxStepDt);
    const maxAccel = bodyRate / BODY_RATE_TAU;
    const followValid =
      !!prev.filters?.bodyFollow &&
      Number.isFinite(prev.filters?.bodyRef) &&
      Number.isFinite(prev.filters?.bodyRefVel) &&
      Math.abs(wrapAngle(prev.bodyYaw - (prev.filters?.body.last ?? NaN))) <= 1e-9;
    if (!followValid) {
      // Hand over from the pose cascade: continue from the current heading
      // with the velocity the cascade actually applied.
      bodyRef = prev.bodyYaw;
      bodyRefVel = clamp(prevBodyVel, -bodyRate, bodyRate);
    }
    const errRef = wrapAngle(bodyTarget - bodyRef);
    const brake = Math.max(0, Math.sqrt(2 * maxAccel * Math.abs(errRef)) - 0.5 * maxAccel * stepDt);
    const desiredVelRef = Math.sign(errRef) * Math.min(bodyRate, brake);
    let refVel = clamp(
      bodyRefVel + clamp(desiredVelRef - bodyRefVel, -maxAccel * stepDt, maxAccel * stepDt),
      -bodyRate,
      bodyRate,
    );
    let refNew = wrapAngle(bodyRef + refVel * stepDt);
    // Exact settle: once the discrete brake band is reached the reference
    // lands on the target instead of freezing a frame-time-sized residual.
    if (brake === 0 && Math.abs(refVel) <= maxAccel * stepDt + 1e-12) {
      refNew = wrapAngle(bodyTarget);
      refVel = 0;
    }
    const w = 1 / BODY_FILTER_TAU;
    const dRef = wrapAngle(refNew - bodyRef);
    const u = dRef / stepDt;
    const z0 = wrapAngle(prev.bodyYaw - bodyRef);
    const lag = (2 * u) / w; // steady-state lag of a critically damped follower on a ramp
    const q0 = z0 + lag;
    const q0p = prevBodyVel - u;
    const q0a = q0p + w * q0;
    const decay = Math.exp(-w * stepDt);
    const q1 = (q0 + q0a * stepDt) * decay;
    const q1p = (q0p - w * q0a * stepDt) * decay;
    let nextYaw = wrapAngle(refNew + q1 - lag);
    let nextVel = u + q1p;
    // Hard rate cap (safety; the follower is velocity-bounded by the reference
    // already, so this only guards against external state overrides).
    const maxStep = bodyRate * stepDt;
    const stepDelta = wrapAngle(nextYaw - prev.bodyYaw);
    if (Math.abs(stepDelta) > maxStep) {
      nextYaw = wrapAngle(prev.bodyYaw + Math.sign(stepDelta) * maxStep);
      nextVel = Math.sign(stepDelta) * bodyRate;
    }
    bodyYaw = nextYaw;
    bodyVel = nextVel;
    bodyAcc = (nextVel - prevBodyVel) / stepDt;
    bodyRef = refNew;
    bodyRefVel = refVel;
    bodyFollow = true;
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
      look: lookStage,
      body: bodyStage,
      bodyVel,
      bodyAcc,
      bodyRef,
      bodyRefVel,
      bodyFollow,
      gazePitch: pitchRes.stage,
      popUp: popStage,
      kick: kickRes.stage,
    },
  };
}
