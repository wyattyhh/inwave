// Locomotion layer: the board's own continuous movement law. Intent changes
// the target movement state; speed, heading rate and acceleration follow with
// progressive acceleration, natural deceleration and real inertia. The board
// never snaps to a command and releasing input coasts to a smooth stop.
//
// Heading is owned here alone: angular velocity and angular acceleration are
// hard-limited, the target rate is low-passed and the follow is critically
// damped (exponential, no overshoot), so mode changes and noisy input can
// never twitch or snap the board.
//
// Prone paddling thrust comes from a periodic stroke curve: each stroke pulls
// through a power phase (catch/pull) and eases through recovery. The curve is
// C-infinity periodic and mean-preserving, so the board surges gently with
// every stroke while the speed law keeps its inertia and mean cruise speed.

import type { IntentState } from "./intent.ts";
import type { SurferState } from "./state-machine.ts";
import { wrapAngle } from "./state-machine.ts";
import type { Params } from "./params.ts";

export interface WaveDrive {
  /** 0..1 established wave propulsion strength from the catch window. */
  strength: number;
  /** Speed the wave is trying to carry the board toward (m/s). */
  driveSpeed: number;
}

export interface LocomotionState {
  x: number;
  z: number;
  /** Board heading: 0 faces seaward (-z), +PI/2 right (+x), PI faces shore (+z). */
  yaw: number;
  /** Signed yaw rate rad/s (+ turns right/clockwise in world x/z). */
  yawRate: number;
  /** Low-passed target yaw rate (keeps acceleration continuous across mode switches). */
  yawRateTarget: number;
  /** Actual forward speed along the board heading (m/s). */
  speed: number;
  /** Smoothed actual forward acceleration (m/s^2). */
  acceleration: number;
  /** Smoothed actual paddling/turn effort 0..1 (drives posture, not raw input). */
  effort: number;
  /** Continuous paddle-stroke cycle 0..1 (advances only while manually paddling). */
  strokePhase: number;
  /** Current stroke cadence (strokes/s); 0 when not manually paddling. */
  strokeRate: number;
  /**
   * Arm animation cadence COMMAND (strokes/s): the player's input cadence
   * while manually paddling, or an assist's prescribed cadence (auto-chase).
   * Never derived from board speed/acceleration/inertia — the arm stroke
   * frequency is the input rate exactly (AGENTS.md "Camera/arm decoupling +
   * gimbal": arms match player input rate directly, decoupled from board
   * speed). 0 = arms at rest.
   */
  armRate: number;
  /** Thrust multiplier from the stroke curve (0 when not manually paddling). */
  propulsion: number;
  /**
   * Arm-first paddle drive chain (2027-01-02): the player's drag drives the
   * ARM stroke first (cadence/phase above, immediate); the stroke's thrust
   * then travels through a transport delay (`driveStage`: fast lag ~
   * PADDLE_DELAY_TAU) and a low-pass integrator (`driveThrust`:
   * PADDLE_INTEGRATE_TAU) before it becomes the board's target speed. Same
   * for the lateral steering force (`steerStage` -> `steerDrive`).
   */
  driveStage: number;
  driveThrust: number;
  steerStage: number;
  steerDrive: number;
  /** Set when the turn reaches its target this step (edge-disconnect signal). */
  turnCompleted: boolean;
}

export interface AssistDrive {
  /** Speed the movement law is carrying the board toward (m/s). */
  targetSpeed: number;
  /** World heading the board is being steered toward (rad). */
  desiredYaw: number;
  /** Cap on heading rate (rad/s). */
  maxYawRate: number;
  /** Movement effort driving posture (0..1.5). */
  effort: number;
  speedTauUp?: number;
  speedTauDown?: number;
  yawTau?: number;
  /**
   * Hard cap on the heading change in a single step (rad). The steering
   * model uses it so a huge swipe or a frame-time spike can never snap the
   * board: the heading may only ever turn at the config-derived alignment
   * rate, whatever the frame took.
   */
  maxYawStep?: number;
  /**
   * Prescribed arm stroke cadence (strokes/s) for automatic paddling (the
   * auto-chase hard paddle). 0 / omitted = no arm cycle (riding braces, the
   * lie-down kicks feet). Like the manual cadence it is a command, never
   * derived from board speed or inertia.
   */
  armRate?: number;
}

export interface LocomotionStepInput {
  intent: IntentState;
  mode: SurferState;
  dt: number;
  params: Params;
  waveDrive: WaveDrive | null;
  /** Riding / automatic paddle-back / auto-chase movement directives. */
  assist?: AssistDrive;
  /** Abort turn-back: TURNING heads for seaward (yaw 0) instead of shore. */
  turnBack?: boolean;
  /** Committed turn: keeps the full turn rate even after the pointer is released. */
  turnCommitted?: boolean;
  /**
   * Direct arm stroke throttle (0..1.15) from the raw drag input. When
   * present, the ARM cadence/phase follow THIS immediately (hands move first);
   * the board's thrust amplitude still uses the smoothed intent throttle and
   * then the drive delay + low-pass integration. Omitted: intent.forward
   * drives the cadence (keeps the pure movement-layer contract).
   */
  armThrottle?: number | undefined;
}

export const ACCEL_TAU = 1.25; // s, progressive paddle acceleration
export const GLIDE_TAU = 2.0; // s, natural coasting deceleration
/**
 * Arm-first thrust chain: the stroke force (hands) acts first; the board
 * receives it only after a transport delay stage and a low-pass integrator,
 * so the hands visibly lead and the board starts moving late and smoothly.
 * Both stages are first-order, exact in dt, unit DC gain (cruise unchanged).
 */
export const PADDLE_DELAY_TAU = 0.12; // s, transport delay stage (arms -> water)
export const PADDLE_INTEGRATE_TAU = 0.42; // s, low-pass integration (water -> board)
export const STEER_DELAY_TAU = 0.14; // s, lateral stroke force transport delay
export const STEER_INTEGRATE_TAU = 0.48; // s, lateral stroke force integration
export const YAW_TAU = 0.42; // s, board heading follows intent by inertia
export const YAW_RELEASE_TAU = 0.18; // s, interrupt settles heading smoothly
export const YAW_RELEASE_TARGET_TAU = 0.12; // s, target rate eases to zero on release
export const YAW_TARGET_TAU = 0.16; // s, low-pass on the target yaw rate (jerk bound)
export const TURN_GAIN = 3.0; // 1/s, proportional steering toward the turn target
export const TURN_DAMP = 0.9; // rate feedback: critically damped arrival, no overshoot
export const TURN_TARGET_TAU = 0.12; // s, target-rate low-pass while turning
export const TURN_YAW_TAU = 0.26; // s, rate follow while turning
export const TURN_COMPLETE_ANGLE = 0.012; // rad
export const TURN_COMPLETE_RATE = 0.035; // rad/s
export const ASSIST_TURN_GAIN = 6.0; // proportional steering gain toward assist desiredYaw
export const STOP_SPEED = 0.012;

// --- Paddling propulsion stroke curve ---------------------------------------
// One stroke = catch -> pull (power) -> release -> recovery. The cycle phase
// is a fraction 0..1; the thrust factor is mean-preserving so full-throttle
// cruising stays at STROKE_MEAN * paddleSpeed while each stroke adds a gentle
// surge. Peak (pull) at STROKE_PEAK_PHASE, trough (mid-recovery) near 0.68.
export const STROKE_MEAN = 0.95; // mean thrust factor at full throttle
export const STROKE_SWING = 0.13; // peak thrust factor above the mean
export const STROKE_PEAK_PHASE = 0.27; // cycle fraction of the pull power peak
export const STROKE_HARMONIC = 0.3; // 2nd-harmonic skew: sharper pull, longer recovery
export const STROKE_RATE_MIN = 0.72; // strokes/s at the lightest paddle
export const STROKE_RATE_MAX = 1.25; // strokes/s at full throttle
export const STROKE_REST_PHASE = 0.12; // cycle fraction where a rested board starts

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * Periodic propulsion curve for the paddle stroke. Returns the thrust factor
 * applied to the manual paddle target speed: 1.08 at the pull peak, ~0.878 at
 * mid-recovery, averaging exactly STROKE_MEAN over a cycle. Smooth (cosine
 * harmonics), so thrust, acceleration and jerk stay continuous at every phase
 * including the cycle wrap.
 */
export function strokePropulsion(phase: number): number {
  const t = 2 * Math.PI * (phase - STROKE_PEAK_PHASE);
  const wave = Math.cos(t) + STROKE_HARMONIC * Math.cos(2 * t);
  return STROKE_MEAN + (STROKE_SWING * wave) / (1 + STROKE_HARMONIC);
}

/** Stroke cadence (strokes/s) for a paddle throttle 0..1.15. */
export function strokeCadence(throttle: number): number {
  const t = clamp(throttle, 0, 1);
  return STROKE_RATE_MIN + (STROKE_RATE_MAX - STROKE_RATE_MIN) * t;
}

export function createLocomotion(): LocomotionState {
  return {
    x: 0,
    z: 0,
    yaw: 0,
    yawRate: 0,
    yawRateTarget: 0,
    speed: 0,
    acceleration: 0,
    effort: 0,
    strokePhase: STROKE_REST_PHASE,
    strokeRate: 0,
    armRate: 0,
    propulsion: 0,
    driveStage: 0,
    driveThrust: 0,
    steerStage: 0,
    steerDrive: 0,
    turnCompleted: false,
  };
}

export function stepLocomotion(prev: LocomotionState, input: LocomotionStepInput): LocomotionState {
  const dt = Math.max(0, input.dt);
  if (dt <= 0) return { ...prev, turnCompleted: false };
  const { intent, mode, params, waveDrive, assist } = input;
  const paddleSpeed = Math.max(0.1, params.paddleSpeed);
  const maxTurn = Math.max(0.05, params.turnRate);
  let targetYawRate = 0;
  let targetSpeed = 0;
  // Manual paddle throttle (0 = no arm stroke this step).
  let paddleThrottle = 0;
  // Manual paddle modes route through the arm-first thrust chain.
  let manualDrive = false;
  let manualScale = 1;

  if (assist) {
    targetSpeed = Math.max(0, assist.targetSpeed);
    const dYaw = wrapAngle(assist.desiredYaw - prev.yaw);
    // Rate feedback cancels the lag of the yaw-rate follow, so the assist
    // heading arrives critically damped (no overshoot, no wobble). The damping
    // is derived from the drive's actual follow time constant, keeping chase,
    // riding and paddle-back critically damped with their different taus.
    const assistYawTau = assist.yawTau ?? YAW_TAU;
    const assistDamp = Math.max(0, 2 * Math.sqrt(assistYawTau * ASSIST_TURN_GAIN) - 1);
    targetYawRate = clamp(
      dYaw * ASSIST_TURN_GAIN - prev.yawRate * assistDamp,
      -assist.maxYawRate,
      assist.maxYawRate,
    );
  } else if (mode === "PADDLE") {
    paddleThrottle = clamp(intent.forward, 0, 1.15);
    manualDrive = true;
    manualScale = 1;
  } else if (mode === "POSITIONING") {
    // Diagonal paddle: forward component plus lateral steering by inertia.
    paddleThrottle = Math.min(1, Math.max(0, intent.forward) + 0.4 * Math.abs(intent.lateral));
    manualDrive = true;
    manualScale = 0.85;
  } else if (mode === "TURNING") {
    // Critically damped approach to the turn target: decelerates smoothly as
    // it arrives, so completion never snaps yaw or zeroes the rate abruptly.
    // Target is exactly shoreward (PI) or seaward (0); the shortest-path
    // wrap handles the +/-PI branch cut without ever flipping the target sign.
    const targetYaw = input.turnBack ? 0 : Math.PI;
    const dYaw = wrapAngle(targetYaw - prev.yaw);
    const rateCap = input.turnCommitted ? maxTurn : maxTurn * (0.45 + 0.55 * Math.min(1, intent.turn));
    // PD steering: proportional toward the target minus rate feedback keeps the
    // approach critically damped, so the board never oscillates around PI/PI-cut.
    targetYawRate = clamp(dYaw * TURN_GAIN - prev.yawRate * TURN_DAMP, -rateCap, rateCap);
    targetSpeed = 0;
  } else if (mode === "TAKEOFF") {
    // Wave propulsion never brakes the board (max keeps momentum), but if the
    // wave vanishes the board coasts down by GLIDE_TAU instead of freezing.
    targetSpeed = waveDrive ? Math.max(waveDrive.driveSpeed, prev.speed) : 0;
    targetYawRate = 0;
  } else {
    targetSpeed = 0;
    targetYawRate = 0;
  }

  // Prone paddling propulsion follows the stroke curve. Phase advances with
  // the cadence set by throttle (light paddle = slower cadence) and freezes
  // whenever the arms stop, so resuming continues the cycle seamlessly.
  // Assist drives (chase / riding / auto paddle) and wave drive are
  // prescribed whole-board drives, not arm strokes, so they stay unmodulated.
  // ARM-FIRST CHAIN (owner feedback 2027-01-02): the drag input drives the
  // arm stroke cadence/phase immediately (armThrottle = raw drag when given);
  // the stroke power then goes through a transport delay + low-pass
  // integrator before it becomes the board's target speed / steering. The
  // arms are never gated by the board's speed or the smoothed intent.
  const armCmd = clamp(input.armThrottle ?? paddleThrottle, 0, 1.15);
  let strokePhase = prev.strokePhase;
  let strokeRate = 0;
  let propulsion = 0;
  if (armCmd > 0) {
    strokeRate = strokeCadence(armCmd);
    strokePhase = (strokePhase + dt * strokeRate) % 1;
    propulsion = strokePropulsion(strokePhase);
  }
  // Stroke power (arm amplitude x pull curve) at the indicative throttle.
  const rawThrust = manualDrive && paddleThrottle > 0 && armCmd > 0 ? paddleThrottle * propulsion : 0;
  const rawSteer = mode === "POSITIONING" ? intent.lateral * 0.65 : 0;
  const kDelay = 1 - Math.exp(-dt / PADDLE_DELAY_TAU);
  const kInteg = 1 - Math.exp(-dt / PADDLE_INTEGRATE_TAU);
  const driveStage = prev.driveStage + (rawThrust - prev.driveStage) * kDelay;
  const driveThrust = prev.driveThrust + (driveStage - prev.driveThrust) * kInteg;
  const kSteerDelay = 1 - Math.exp(-dt / STEER_DELAY_TAU);
  const kSteerInteg = 1 - Math.exp(-dt / STEER_INTEGRATE_TAU);
  const steerStage = prev.steerStage + (rawSteer - prev.steerStage) * kSteerDelay;
  const steerDrive = prev.steerDrive + (steerStage - prev.steerDrive) * kSteerInteg;
  if (manualDrive) {
    targetSpeed = paddleSpeed * manualScale * driveThrust;
    if (mode === "POSITIONING") targetYawRate = steerDrive * maxTurn;
  }
  // Arm animation cadence command (AGENTS.md "Camera/arm decoupling +
  // gimbal"): while manually paddling it IS the input cadence above; an
  // assist may prescribe its own cadence (auto-chase hard paddle). The
  // board's speed / acceleration / inertia never enter this value.
  const armRate = armCmd > 0 ? strokeRate : assist ? (assist.armRate ?? 0) : 0;

  // Wave propulsion carries the board once the catch window is active
  // (including the auto catch-paddle, which uses an assist drive).
  if (waveDrive && waveDrive.strength > 0.01 && mode !== "TURNING") {
    const pushed = waveDrive.driveSpeed * (0.45 + 0.55 * waveDrive.strength);
    targetSpeed = Math.max(targetSpeed, pushed);
  }

  // Progressive acceleration, natural deceleration.
  const speedTauUp = assist?.speedTauUp ?? ACCEL_TAU;
  const speedTauDown = assist?.speedTauDown ?? GLIDE_TAU;
  const speedTau = targetSpeed > prev.speed ? speedTauUp : speedTauDown;
  let speed = prev.speed + (targetSpeed - prev.speed) * (1 - Math.exp(-dt / speedTau));
  if (targetSpeed === 0 && speed < STOP_SPEED) speed = 0;
  if (speed < 0) speed = 0;
  const rawAccel = (speed - prev.speed) / dt;
  const acceleration = prev.acceleration + (rawAccel - prev.acceleration) * (1 - Math.exp(-dt / 0.16));

  // Heading: low-pass the target rate, follow with a critically damped lag,
  // then hard-limit angular acceleration and angular velocity (dt-correct).
  const turning = mode === "TURNING";
  const releasing = Math.abs(targetYawRate) < 1e-6 && !turning;
  const targetTau = turning ? TURN_TARGET_TAU : releasing ? YAW_RELEASE_TARGET_TAU : YAW_TARGET_TAU;
  const kTarget = 1 - Math.exp(-dt / targetTau);
  const yawRateTarget = prev.yawRateTarget + (targetYawRate - prev.yawRateTarget) * kTarget;
  const yawTau = turning ? TURN_YAW_TAU : releasing ? YAW_RELEASE_TAU : (assist?.yawTau ?? YAW_TAU);
  const followed = prev.yawRate + (yawRateTarget - prev.yawRate) * (1 - Math.exp(-dt / yawTau));
  const rateLimit = Math.max(0.05, assist ? assist.maxYawRate : maxTurn);
  const accelLimit = Math.max(1.2, maxTurn * 4.5);
  const maxDelta = accelLimit * dt;
  let yawRate = prev.yawRate + clamp(followed - prev.yawRate, -maxDelta, maxDelta);
  // The cap is a hard limit from within: never let a step cross it. If the cap
  // itself drops below the current rate (e.g. a live tune change or a tighter
  // assist), bleed the excess off at the angular-acceleration limit rather than
  // snapping yawRate in one frame.
  if (Math.abs(prev.yawRate) <= rateLimit + 1e-9) {
    yawRate = clamp(yawRate, -rateLimit, rateLimit);
  }
  if (releasing && Math.abs(yawRate) < 0.002 && Math.abs(yawRateTarget) < 0.002) yawRate = 0;
  // A single step may never turn the board further than the drive allows
  // (owner steering model): the cap is absolute, so a long frame cannot snap
  // the heading even though the rate limit is per second.
  let yawDelta = yawRate * dt;
  if (assist && assist.maxYawStep !== undefined && Number.isFinite(assist.maxYawStep)) {
    const cap = Math.max(0, assist.maxYawStep);
    yawDelta = clamp(yawDelta, -cap, cap);
  }
  const yaw = wrapAngle(prev.yaw + yawDelta);
  let turnCompleted = false;
  if (mode === "TURNING") {
    const targetYaw = input.turnBack ? 0 : Math.PI;
    const dYaw = wrapAngle(targetYaw - yaw);
    // Completion is a signal only: do not snap yaw or zero the rate here, so
    // the hand-off into lie-down / chase is continuous (no completion twitch).
    if (Math.abs(dYaw) < TURN_COMPLETE_ANGLE && Math.abs(yawRate) < TURN_COMPLETE_RATE) {
      turnCompleted = true;
    }
  }

  const forwardX = Math.sin(yaw);
  const forwardZ = -Math.cos(yaw);
  const x = prev.x + forwardX * speed * dt;
  const z = prev.z + forwardZ * speed * dt;

  // Actual movement effort (not raw drag): speed and turning effort.
  const speedEffort = Math.min(1, speed / paddleSpeed);
  const turnEffort = Math.min(1, Math.abs(yawRate) / maxTurn) * 0.55;
  const targetEffort = assist
    ? Math.max(0, assist.effort)
    : mode === "TAKEOFF" ? 0 : Math.max(speedEffort, turnEffort);
  const effort = prev.effort + (targetEffort - prev.effort) * (1 - Math.exp(-dt / 0.55));

  return {
    x,
    z,
    yaw,
    yawRate,
    yawRateTarget,
    speed,
    acceleration,
    effort,
    strokePhase,
    strokeRate,
    armRate,
    propulsion,
    driveStage,
    driveThrust,
    steerStage,
    steerDrive,
    turnCompleted,
  };
}
