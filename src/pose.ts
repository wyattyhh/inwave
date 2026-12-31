// Pose layer: posture, gaze and body follow the actual movement state with
// their own inertia (docs/movement-inertia.md). Input never poses the body
// directly. Gaze leads, body delays, board heading follows by inertia; the
// automatic pop-up blends from the current pose on established propulsion.
//
// Head look-back glance is a separate head-only offset: it never feeds the
// movement layer or the body/board chain, so looking back can never turn the
// board. Sitting (0 prone .. 1 sitting) and the kick-start activity blend
// with inertia for the sit -> lie-down -> paddle -> sit-up sequence.

import type { SurferState } from "./state-machine.ts";
import type { CatchPhase } from "./catch-window.ts";
import { GLANCE } from "./glance.ts";
import { wrapAngle } from "./state-machine.ts";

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
   * builds toward the pivot commit, then holds high through the seated pivot
   * turn (nose rises, tail sinks) and eases out as the turn completes.
   */
  pivot: number;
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
  /** 0 prone .. 1 sitting target. */
  sitTarget?: number;
  /** 0..1 kick-start activity target. */
  kickTarget?: number;
  /** 0..1 weight-back / nose-lift target (hold feedback + seated pivot). */
  pivotTarget?: number;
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
export const SIT_TAU = 0.42;
export const KICK_TAU = 0.07;
export const PIVOT_TAU_UP = 0.3;
export const PIVOT_TAU_DOWN = 0.55;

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

  // Head-only glance: engages quickly (gaze leads), eases back slowly on release.
  const glanceTarget = input.glanceTarget ?? 0;
  const engaging = Math.abs(glanceTarget) > Math.abs(prev.glanceYaw) &&
    (prev.glanceYaw === 0 || Math.sign(glanceTarget) === Math.sign(prev.glanceYaw));
  const glanceTau = engaging ? GLANCE.engageTau : GLANCE.returnTau;
  const glanceYaw = prev.glanceYaw + (glanceTarget - prev.glanceYaw) * (1 - Math.exp(-dt / glanceTau));

  // Base gaze leads the desired direction; the head-only glance adds on top
  // without feeding the body chain. The body follows the base gaze (or an
  // explicit non-glance target) with a slower lag, so a look-back never
  // twists the torso or board.
  const prevBaseGaze = prev.gazeYaw - prev.glanceYaw;
  const baseGaze = prevBaseGaze + wrapAngle(input.desiredYaw - prevBaseGaze) * kGaze;
  const bodyTarget = input.bodyTargetYaw ?? baseGaze;
  const bodyYaw = prev.bodyYaw + wrapAngle(bodyTarget - prev.bodyYaw) * kBody;
  const gazeYaw = baseGaze + glanceYaw;
  // Board heading is the locomotion output (already rate/accel limited).

  const gazePitchTarget = input.gazePitchTarget ?? BASE_GAZE_PITCH;
  const gazePitch = prev.gazePitch + (gazePitchTarget - prev.gazePitch) * (1 - Math.exp(-dt / GAZE_PITCH_TAU));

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
  const popTau = popTarget > prev.popUp ? POPUP_RISE_TAU : POPUP_FALL_TAU;
  const popUp = prev.popUp + (popTarget - prev.popUp) * (1 - Math.exp(-dt / popTau));

  const sitTarget = clamp(input.sitTarget ?? 0, 0, 1);
  const sit = prev.sit + (sitTarget - prev.sit) * (1 - Math.exp(-dt / SIT_TAU));
  const kickTarget = clamp(input.kickTarget ?? 0, 0, 1);
  const kick = prev.kick + (kickTarget - prev.kick) * (1 - Math.exp(-dt / KICK_TAU));
  // Weight-back / nose-lift blend: engages quickly while the hold builds or
  // the pivot turns, eases out slowly when it releases (no snap).
  const pivotTarget = clamp(input.pivotTarget ?? 0, 0, 1);
  const pivotTau = pivotTarget > prev.pivot ? PIVOT_TAU_UP : PIVOT_TAU_DOWN;
  const pivot = prev.pivot + (pivotTarget - prev.pivot) * (1 - Math.exp(-dt / pivotTau));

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
    glanceYaw,
    sit,
    kick,
    pivot,
  };
}
