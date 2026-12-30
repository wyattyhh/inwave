// Pose layer: posture, gaze and body follow the actual movement state with
// their own inertia (docs/movement-inertia.md). Input never poses the body
// directly. Gaze leads, body delays, board heading follows by inertia; the
// automatic pop-up blends from the current pose on established propulsion.

import type { SurferState } from "./state-machine.ts";
import type { CatchPhase } from "./catch-window.ts";

export interface PoseState {
  /** Leading look direction (rad, world yaw). Fastest of the lag chain. */
  gazeYaw: number;
  /** Vertical look angle (rad, + looks down toward the deck). */
  gazePitch: number;
  /** Smoothed trim / weight shift target from riding (-1 low .. +1 high). */
  trim: number;
  /** Delayed body/shoulder direction (rad, world yaw). */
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
}

export const GAZE_TAU = 0.1;
export const GAZE_PITCH_TAU = 0.16;
export const BASE_GAZE_PITCH = 0.135;
export const BODY_TAU = 0.34;
export const LEAN_TAU = 0.4;
export const POPUP_RISE_TAU = 0.55;
export const POPUP_FALL_TAU = 0.9;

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
  };
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export function stepPose(prev: PoseState, input: PoseStepInput): PoseState {
  const dt = Math.max(0, input.dt);
  if (dt <= 0) return { ...prev };
  const kGaze = 1 - Math.exp(-dt / GAZE_TAU);
  const kBody = 1 - Math.exp(-dt / BODY_TAU);

  // Gaze leads the desired direction; body follows gaze with delay.
  const gazeYaw = prev.gazeYaw + (input.desiredYaw - prev.gazeYaw) * kGaze;
  const gazePitchTarget = input.gazePitchTarget ?? BASE_GAZE_PITCH;
  const gazePitch = prev.gazePitch + (gazePitchTarget - prev.gazePitch) * (1 - Math.exp(-dt / GAZE_PITCH_TAU));
  const bodyYaw = prev.bodyYaw + (gazeYaw - prev.bodyYaw) * kBody;
  // Board heading is the locomotion output (already rate-limited by inertia).

  const leanTarget = clamp(input.yawRate / Math.max(0.1, input.maxTurnRate), -1, 1) * 0.7;
  const lean = prev.lean + (leanTarget - prev.lean) * (1 - Math.exp(-dt / LEAN_TAU));

  const trimTarget = clamp(input.trimTarget ?? 0, -1, 1);
  const trim = prev.trim + (trimTarget - prev.trim) * (1 - Math.exp(-dt / 0.3));
  const weightTarget = input.trimTarget !== undefined ? trim : clamp(input.acceleration * 0.32, -1, 1);
  const weightShift = prev.weightShift + (weightTarget - prev.weightShift) * (1 - Math.exp(-dt / (input.trimTarget !== undefined ? 0.3 : 0.45)));

  const effortTarget = clamp(input.effort, 0, 1.5);
  const effort = prev.effort + (effortTarget - prev.effort) * (1 - Math.exp(-dt / 0.35));
  const turnRate = prev.turnRate + (input.yawRate - prev.turnRate) * (1 - Math.exp(-dt / 0.28));

  const popTarget = input.mode === "TAKEOFF" || input.catchPhase === "takeoff" ? 1 : 0;
  const popTau = popTarget > prev.popUp ? POPUP_RISE_TAU : POPUP_FALL_TAU;
  const popUp = prev.popUp + (popTarget - prev.popUp) * (1 - Math.exp(-dt / popTau));

  const eNorm = clamp(effort / 1.1, 0, 1.5);
  const blendTarget = input.mode === "TAKEOFF" ? 0 : clamp((eNorm - 0.05) / 0.27, 0, 1);
  const paddleBlend = prev.paddleBlend + (blendTarget - prev.paddleBlend) * (1 - Math.exp(-dt / 0.8));

  // Phase velocity varies continuously with actual speed/effort; no fixed clip.
  const freq = (0.24 + 0.2 * eNorm + 0.05 * input.speed) * (0.22 + 0.78 * paddleBlend);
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
  };
}
