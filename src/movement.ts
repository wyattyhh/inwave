// Locomotion layer: the board's own continuous movement law. Intent changes
// the target movement state; speed, heading rate and acceleration follow with
// progressive acceleration, natural deceleration and real inertia. The board
// never snaps to a command and releasing input coasts to a smooth stop.
//
// Heading is owned here alone: angular velocity and angular acceleration are
// hard-limited, the target rate is low-passed and the follow is critically
// damped (exponential, no overshoot), so mode changes and noisy input can
// never twitch or snap the board.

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
  /** Speed scale for calm seated shuffles (manual paddle while facing the sea). */
  speedScale?: number;
}

export const ACCEL_TAU = 1.25; // s, progressive paddle acceleration
export const GLIDE_TAU = 2.0; // s, natural coasting deceleration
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

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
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
    turnCompleted: false,
  };
}

export function stepLocomotion(prev: LocomotionState, input: LocomotionStepInput): LocomotionState {
  const dt = Math.max(0, input.dt);
  if (dt <= 0) return { ...prev, turnCompleted: false };
  const { intent, mode, params, waveDrive, assist } = input;
  const paddleSpeed = Math.max(0.1, params.paddleSpeed) * Math.max(0.05, input.speedScale ?? 1);
  const maxTurn = Math.max(0.05, params.turnRate);
  let targetYawRate = 0;
  let targetSpeed = 0;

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
    targetSpeed = paddleSpeed * Math.min(1.15, intent.forward);
  } else if (mode === "POSITIONING") {
    // Diagonal paddle: forward component plus lateral steering by inertia.
    const throttle = Math.min(1, intent.forward + 0.4 * Math.abs(intent.lateral));
    targetSpeed = paddleSpeed * 0.85 * throttle;
    targetYawRate = intent.lateral * maxTurn * 0.65;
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
  const yaw = wrapAngle(prev.yaw + yawRate * dt);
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
    turnCompleted,
  };
}
