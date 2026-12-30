// Locomotion layer: the board's own continuous movement law. Intent changes
// the target movement state; speed, heading rate and acceleration follow with
// progressive acceleration, natural deceleration and real inertia. The board
// never snaps to a command and releasing input coasts to a smooth stop.

import type { IntentState } from "./intent.ts";
import type { SurferState } from "./state-machine.ts";
import { shoreTargetYaw, wrapAngle } from "./state-machine.ts";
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
  /** Actual forward speed along the board heading (m/s). */
  speed: number;
  /** Smoothed actual forward acceleration (m/s^2). */
  acceleration: number;
  /** Smoothed actual paddling/turn effort 0..1 (drives posture, not raw input). */
  effort: number;
  /** Set when the turn reaches shore this step (edge-disconnect signal). */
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
  /** Riding / automatic paddle-back movement directives (optional). */
  assist?: AssistDrive;
}

export const ACCEL_TAU = 1.25; // s, progressive paddle acceleration
export const GLIDE_TAU = 2.0; // s, natural coasting deceleration
export const YAW_TAU = 0.42; // s, board heading follows intent by inertia
export const YAW_RELEASE_TAU = 0.2; // s, interrupt settles heading smoothly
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
  const paddleSpeed = Math.max(0.1, params.paddleSpeed);
  const maxTurn = Math.max(0.05, params.turnRate);
  let targetYawRate = 0;
  let targetSpeed = 0;

  if (assist) {
    targetSpeed = Math.max(0, assist.targetSpeed);
    const dYaw = wrapAngle(assist.desiredYaw - prev.yaw);
    targetYawRate = clamp(dYaw * 2.6, -assist.maxYawRate, assist.maxYawRate);
  } else if (mode === "PADDLE") {
    targetSpeed = paddleSpeed * Math.min(1.15, intent.forward);
  } else if (mode === "POSITIONING") {
    // Diagonal paddle: forward component plus lateral steering by inertia.
    const throttle = Math.min(1, intent.forward + 0.4 * Math.abs(intent.lateral));
    targetSpeed = paddleSpeed * 0.85 * throttle;
    targetYawRate = intent.lateral * maxTurn * 0.65;
  } else if (mode === "TURNING") {
    const target = shoreTargetYaw(prev.yaw);
    const direction = target > prev.yaw ? 1 : -1;
    targetYawRate = direction * maxTurn * (0.45 + 0.55 * Math.min(1, intent.turn));
    targetSpeed = 0;
  } else if (mode === "TAKEOFF") {
    targetSpeed = waveDrive
      ? Math.max(waveDrive.driveSpeed, prev.speed)
      : prev.speed;
    targetYawRate = 0;
  } else {
    targetSpeed = 0;
    targetYawRate = 0;
  }

  // Wave propulsion carries the board once the catch window is active.
  if (!assist && waveDrive && waveDrive.strength > 0.01 && mode !== "TURNING") {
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

  // Board heading follows intent by inertia; interrupting freezes the
  // intermediate angle instead of force-finishing the old turn.
  const yawTau = targetYawRate === 0
    ? YAW_RELEASE_TAU
    : (assist?.yawTau ?? YAW_TAU);
  let yawRate = prev.yawRate + (targetYawRate - prev.yawRate) * (1 - Math.exp(-dt / yawTau));
  if (targetYawRate === 0 && Math.abs(yawRate) < 0.002) yawRate = 0;
  let yaw = prev.yaw + yawRate * dt;
  let turnCompleted = false;
  if (mode === "TURNING") {
    const target = shoreTargetYaw(prev.yaw);
    const remaining = Math.abs(target - yaw);
    const headingToward = target >= prev.yaw ? yaw >= target : yaw <= target;
    if (remaining <= 0.018 || headingToward) {
      yaw = target;
      turnCompleted = true;
    }
  }
  yaw = wrapAngle(yaw);

  const forwardX = Math.sin(yaw);
  const forwardZ = -Math.cos(yaw);
  const x = prev.x + forwardX * speed * dt;
  const z = prev.z + forwardZ * speed * dt;

  // Actual movement effort (not raw drag): speed and turning effort.
  const speedEffort = Math.min(1, speed / paddleSpeed);
  const turnEffort = Math.min(1, Math.abs(turnCompleted ? prev.yawRate : yawRate) / maxTurn) * 0.55;
  const targetEffort = assist
    ? Math.max(0, assist.effort)
    : mode === "TAKEOFF" ? 0 : Math.max(speedEffort, turnEffort);
  const effort = prev.effort + (targetEffort - prev.effort) * (1 - Math.exp(-dt / 0.55));

  return {
    x,
    z,
    yaw,
    yawRate: turnCompleted ? 0 : yawRate,
    speed,
    acceleration,
    effort,
    turnCompleted,
  };
}
