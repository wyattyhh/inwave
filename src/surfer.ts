// Surfer orchestrator: wires the separated physical layers required by
// docs/movement-inertia.md:
//   intent (continuous drag guidance)
//   -> state machine (LINEUP sitting / POSITIONING / TURNING seated pull /
//      LIE_DOWN kick start / CHASE automatic catch paddle / TAKEOFF / RIDING /
//      PUSH_OVER / TURTLE_ROLL)
//   -> locomotion (board speed/heading with inertia; the only owner of yaw)
//   -> pose (gaze/body/posture lag, sitting <-> prone <-> standing, glance)
//
// Catch decision is the pull-back: once the seated turn toward shore commits,
// the surfer lies down, kicks for initial thrust and automatically paddles
// hard along the chosen line. Horizontal drag during the chase angles the
// board and glances back over the same shoulder at the incoming wave; release
// commits the angle and eases the gaze forward. A fresh pull-down aborts the
// chase and turns back seaward. Pure TypeScript: no DOM, no Three.js.

import type { DragFrame } from "./input.ts";
import { createIntent, stepIntent, type IntentState } from "./intent.ts";
import {
  isAtShore,
  resolveState,
  shoreTargetYaw,
  wrapAngle,
  type SurferState as SurferMode,
} from "./state-machine.ts";
import {
  createLocomotion,
  stepLocomotion,
  type AssistDrive,
  type LocomotionState,
  type WaveDrive,
} from "./movement.ts";
import {
  createCatchState,
  sampleCatch,
  stepCatchWindow,
  type CatchState,
} from "./catch-window.ts";
import {
  BASE_GAZE_PITCH,
  SIT_GAZE_PITCH,
  createPose,
  stepPose,
  type PoseState,
} from "./pose.ts";
import {
  RIDE,
  createRideState,
  stepRide,
  yawToward,
  type RideState,
} from "./riding.ts";
import {
  amplifiedLook,
  angleOffset,
  chaseLook,
  nearestApproachingPeak,
  peakHeadBias,
  seatedTurnGaze,
} from "./glance.ts";
import type { Params } from "./params.ts";
import { sampleWave, waveCrestZ, waveSpeed, type Wave } from "./wave.ts";

export interface WaveFieldLike {
  activeWavesAt(t: number): readonly Wave[];
}

/** Automatic two-stroke return to the lineup anchor after a ride ends. */
export interface PaddleBackState {
  active: boolean;
  strokesDone: number;
  /** 0..1 phase inside the current stroke. */
  strokePhase: number;
  anchorX: number;
  anchorZ: number;
  /** True once both automatic strokes are finished and the board coasts in. */
  coasting: boolean;
}

export interface SurferState {
  mode: SurferMode;
  intent: IntentState;
  locomotion: LocomotionState;
  pose: PoseState;
  catch: CatchState;
  turnDisconnected: boolean;
  activeWaveId: string | null;
  rideWave: Wave | null;
  elapsed: number;
  /** Lineup anchor the automatic paddle-back returns to. */
  lineupX: number;
  lineupZ: number;
  riding: RideState | null;
  paddleBack: PaddleBackState | null;
  /** Oncoming-wave handling (M4): push over small, turtle-roll big. */
  encounter: WaveEncounter | null;
  /** Last wave already handled so it cannot trigger twice. */
  lastHandledWaveId: string | null;
  /** Pre-set / committed angled-takeoff offset from straight-to-shore (rad, + right). */
  chaseAngle: number;
  /** Seconds since the seated turn committed (lie-down + automatic chase). */
  chaseTime: number;
  /** Seconds spent in the lie-down / kick start. */
  lieTime: number;
  /** True while an abort turn-back is rotating the board seaward. */
  turnBack: boolean;
}

export type WaveEncounterKind = "push-over" | "turtle-roll";

export interface WaveEncounter {
  waveId: string;
  kind: WaveEncounterKind;
  elapsed: number;
  duration: number;
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  foamAtHit: number;
}

export interface SurferStepResult {
  state: SurferState;
  /** True on the single step where established propulsion fires takeoff. */
  takeoff: boolean;
}

export const AUTO_STROKES = 2;
export const AUTO_STROKE_DURATION = 0.85; // seconds per automatic stroke
/** Lie-down + kick start duration before the automatic catch paddle takes over. */
export const LIE_DOWN_DURATION = 0.95;
/**
 * Seated pull-around commit threshold: once the board has swung this far
 * toward shore, releasing the pointer keeps the turn going to completion
 * (a normal pull commits; a tiny accidental flick eases back to seaward).
 */
export const TURN_COMMIT_ANGLE = 0.15;

export const CHASE = {
  yawTau: 0.5,
  maxYawRateScale: 0.85,
  speedTauUp: 0.42,
  speedTauDown: 0.6,
  effort: 1.15,
  /** Small heading bias toward the open shoulder during the automatic chase (rad). */
  shoulderAssist: 0.18,
} as const;

/** Auto-chase heading: committed/manual line with a slight shoulder-ward bias. */
export function chaseHeadingYaw(
  chaseAngle: number,
  peelDir: number,
  params: Params,
): number {
  const maxAngle = Math.max(0, params.chaseAngleMax);
  const shoulderSign = peelDir >= 0 ? -1 : 1;
  const towardPeak = Math.max(0, -shoulderSign * chaseAngle);
  const weight = maxAngle > 1e-6 ? clamp(1 - towardPeak / maxAngle, 0, 1) : 1;
  const target = clamp(chaseAngle + shoulderSign * CHASE.shoulderAssist * weight, -maxAngle, maxAngle);
  return wrapAngle(Math.PI + target);
}

export function createSurfer(): SurferState {
  return {
    mode: "LINEUP",
    intent: createIntent(),
    locomotion: createLocomotion(),
    pose: createPose(),
    catch: createCatchState(),
    turnDisconnected: false,
    activeWaveId: null,
    rideWave: null,
    elapsed: 0,
    lineupX: 0,
    lineupZ: 0,
    riding: null,
    paddleBack: null,
    encounter: null,
    lastHandledWaveId: null,
    chaseAngle: 0,
    chaseTime: 0,
    lieTime: 0,
    turnBack: false,
  };
}

/** Two feet kicks during the lie-down start (0..1 pulse envelope). */
export function kickPulse(lieTime: number): number {
  const k1 = Math.exp(-Math.pow((lieTime - 0.2) / 0.1, 2));
  const k2 = Math.exp(-Math.pow((lieTime - 0.54) / 0.1, 2));
  return Math.min(1, k1 + k2);
}

interface Candidate {
  wave: Wave;
  sample: ReturnType<typeof sampleWave>;
}

function selectCatchCandidate(
  field: WaveFieldLike | null,
  t: number,
  x: number,
  z: number,
  keepId: string | null,
): Candidate | null {
  if (!field) return null;
  const waves = field.activeWavesAt(t);
  let best: Candidate | null = null;
  let bestScore = 1e-4;
  for (const wave of waves) {
    const sample = sampleCatch(wave, x, z, t);
    if (keepId !== null && wave.id === keepId && (sample.face > 0.005 || sample.foam > 0.005)) {
      return { wave, sample };
    }
    const score = sample.face * (1 - Math.min(1, sample.foam)) + 0.02 * sample.steepness;
    if (score > bestScore) {
      bestScore = score;
      best = { wave, sample };
    }
  }
  return best;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / Math.max(1e-6, b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function stepPaddleBack(
  prev: SurferState,
  input: DragFrame,
  step: number,
  t: number,
  params: Params,
  intent: IntentState,
  turnDisconnected: boolean,
  pb: PaddleBackState,
): SurferStepResult {
  const dx = pb.anchorX - prev.locomotion.x;
  const dz = pb.anchorZ - prev.locomotion.z;
  const dist = Math.hypot(dx, dz);

  // Two automatic strokes: push during each stroke, then coast toward the
  // lineup anchor. No more strokes are added after the second one.
  let strokesDone = pb.strokesDone;
  let strokePhase = pb.strokePhase;
  let coasting = pb.coasting;
  if (!coasting) {
    strokePhase += step / AUTO_STROKE_DURATION;
    while (strokePhase >= 1 && strokesDone < AUTO_STROKES) {
      strokesDone++;
      strokePhase -= 1;
    }
    if (strokesDone >= AUTO_STROKES) {
      coasting = true;
      strokePhase = 0;
    }
  }
  const stroking = !coasting && strokesDone < AUTO_STROKES;
  const pull = stroking ? Math.max(0, Math.sin(strokePhase * Math.PI)) : 0;

  const remainingStrokes = Math.max(
    0.15,
    (AUTO_STROKES - strokesDone - (stroking ? strokePhase : 0)) * AUTO_STROKE_DURATION,
  );
  let targetSpeed = 0;
  let desiredYaw = yawToward(dx, dz);
  if (stroking) {
    const base = clamp(dist / Math.max(0.45, remainingStrokes), 0.25, 5.5);
    targetSpeed = base * (0.55 + 0.75 * pull);
  } else if (dist > 0.045) {
    // Ease off into the anchor instead of shooting past it: speed tapers
    // proportionally with distance so the approach converges without overshoot.
    targetSpeed = dist > 0.35
      ? clamp(dist * 1.1, 0, 3.2)
      : clamp(dist * 0.5, 0.02, 0.16);
  } else {
    targetSpeed = 0;
    desiredYaw = 0;
  }
  const headingDot = Math.cos(wrapAngle(desiredYaw - prev.locomotion.yaw));
  targetSpeed *= clamp(headingDot, 0, 1);
  const assist: AssistDrive = {
    targetSpeed,
    desiredYaw,
    maxYawRate: params.turnRate * 1.6,
    effort: stroking ? 0.35 + 0.7 * pull : 0.04,
    speedTauUp: 0.55,
    speedTauDown: dist < 0.6 ? 0.2 : 0.55,
    yawTau: 0.35,
  };
  let locomotion = stepLocomotion(prev.locomotion, {
    intent,
    mode: "PADDLE",
    dt: step,
    params,
    waveDrive: null,
    assist,
  });

  let mode: SurferMode = "PADDLE";
  let nextPaddleBack: PaddleBackState | null = {
    active: true,
    strokesDone,
    strokePhase,
    anchorX: pb.anchorX,
    anchorZ: pb.anchorZ,
    coasting,
  };
  const settledYaw = Math.abs(wrapAngle(locomotion.yaw)) < 0.03 && Math.abs(locomotion.yawRate) < 0.08;
  if (!stroking && dist <= 0.045 && locomotion.speed <= 0.15 && settledYaw) {
    // Settled back at the lineup anchor: hold position exactly (idle anchor),
    // then sit back up smoothly into the sitting lineup pose.
    locomotion = {
      ...locomotion,
      x: pb.anchorX,
      z: pb.anchorZ,
      yaw: 0,
      yawRate: 0,
      yawRateTarget: 0,
      speed: 0,
      acceleration: 0,
      effort: 0,
      turnCompleted: false,
    };
    mode = "LINEUP";
    nextPaddleBack = null;
  }

  const pose = stepPose(prev.pose, {
    dt: step,
    mode,
    catchPhase: "none",
    boardYaw: locomotion.yaw,
    desiredYaw: locomotion.yaw,
    yawRate: locomotion.yawRate,
    speed: locomotion.speed,
    acceleration: locomotion.acceleration,
    effort: locomotion.effort,
    maxTurnRate: params.turnRate,
    gazePitchTarget: BASE_GAZE_PITCH,
    trimTarget: 0,
    glanceTarget: 0,
    sitTarget: mode === "LINEUP" ? 1 : 0,
    kickTarget: 0,
  });

  return {
    state: {
      mode,
      intent,
      locomotion,
      pose,
      catch: createCatchState(),
      turnDisconnected,
      activeWaveId: null,
      rideWave: null,
      elapsed: prev.elapsed + step,
      lineupX: pb.anchorX,
      lineupZ: pb.anchorZ,
      riding: null,
      paddleBack: nextPaddleBack,
      encounter: null,
      lastHandledWaveId: prev.lastHandledWaveId,
      chaseAngle: 0,
      chaseTime: 0,
      lieTime: 0,
      turnBack: false,
    },
    takeoff: false,
  };
}

function stepRidingSurfer(
  prev: SurferState,
  input: DragFrame,
  step: number,
  t: number,
  field: WaveFieldLike | null,
  params: Params,
  intent: IntentState,
  turnDisconnected: boolean,
): SurferStepResult {
  const wave = prev.rideWave ?? selectCatchCandidate(
    field,
    t,
    prev.locomotion.x,
    prev.locomotion.z,
    prev.activeWaveId,
  )?.wave ?? null;
  const sample = wave ? sampleWave(wave, prev.locomotion.x, prev.locomotion.z, t) : null;

  // Continuous look offset: horizontal drag turns the gaze (left/right of
  // shore), vertical drag looks down/up and shifts weight (trim).
  const active = input.active;
  const lookX = active ? input.dirX * input.distance : 0;
  const lookY = active ? input.dirY * input.distance : 0;
  const gazeTargetYaw = wrapAngle(Math.PI + lookX * params.gazeYawRange);
  // Standing eye line sits a little below the horizon so the board nose
  // leads the frame; pulling down looks all the way onto the deck and feet.
  const gazeTargetPitch = clamp(
    BASE_GAZE_PITCH + 0.16 + lookY * params.gazePitchRange * 1.35,
    -0.12,
    1.2,
  );
  const trimInput = clamp(-lookY, -1, 1);

  const ridePrev = prev.riding ?? createRideState(t);
  const rideResult = stepRide(ridePrev, {
    dt: step,
    t,
    x: prev.locomotion.x,
    z: prev.locomotion.z,
    yaw: prev.locomotion.yaw,
    gazeYaw: prev.pose.gazeYaw,
    trimInput,
    wave,
    sample,
    params,
  });
  const ride = rideResult.state;

  if (rideResult.exit || !wave) {
    // Gentle end of ride: prone automatic two-stroke paddle back to lineup.
    const pb: PaddleBackState = {
      active: true,
      strokesDone: 0,
      strokePhase: 0,
      anchorX: prev.lineupX,
      anchorZ: prev.lineupZ,
      coasting: false,
    };
    const base: SurferState = {
      ...prev,
      mode: "PADDLE",
      rideWave: null,
      catch: createCatchState(),
      riding: null,
      paddleBack: pb,
      activeWaveId: null,
    };
    return stepPaddleBack(base, input, step, t, params, intent, turnDisconnected, pb);
  }

  const assist: AssistDrive = {
    targetSpeed: ride.targetSpeed,
    desiredYaw: ride.targetYaw,
    maxYawRate: params.turnRate * RIDE.maxYawRateScale,
    effort: 0.06,
    speedTauUp: RIDE.accelTau,
    speedTauDown: RIDE.decelTau,
    yawTau: RIDE.yawTau,
  };
  const locomotion = stepLocomotion(prev.locomotion, {
    intent,
    mode: "RIDING",
    dt: step,
    params,
    waveDrive: null,
    assist,
  });

  const pose = stepPose(prev.pose, {
    dt: step,
    mode: "RIDING",
    catchPhase: "none",
    boardYaw: locomotion.yaw,
    desiredYaw: gazeTargetYaw,
    yawRate: locomotion.yawRate,
    speed: locomotion.speed,
    acceleration: locomotion.acceleration,
    effort: locomotion.effort,
    maxTurnRate: params.turnRate,
    gazePitchTarget: gazeTargetPitch,
    trimTarget: ride.trim,
    glanceTarget: 0,
    sitTarget: 0,
    kickTarget: 0,
  });

  return {
    state: {
      mode: "RIDING",
      intent,
      locomotion,
      pose,
      catch: createCatchState(),
      turnDisconnected,
      activeWaveId: wave.id,
      rideWave: wave,
      elapsed: prev.elapsed + step,
      lineupX: prev.lineupX,
      lineupZ: prev.lineupZ,
      riding: ride,
      paddleBack: null,
      encounter: null,
      lastHandledWaveId: prev.lastHandledWaveId,
      chaseAngle: 0,
      chaseTime: 0,
      lieTime: 0,
      turnBack: false,
    },
    takeoff: false,
  };
}

const ENCOUNTER = {
  pushOverDuration: 1.15,
  turtleDuration: 2.4,
  triggerAhead: 5.5,
  triggerPast: 0.9,
} as const;

interface OncomingHit {
  wave: Wave;
  sample: ReturnType<typeof sampleWave>;
  kind: WaveEncounterKind;
}

/** Find an unhandled oncoming wave crest about to reach a paddling-out surfer. */
function findOncomingWave(
  field: WaveFieldLike,
  prev: SurferState,
  t: number,
  params: Params,
): OncomingHit | null {
  const waves = field.activeWavesAt(t);
  const x = prev.locomotion.x;
  const z = prev.locomotion.z;
  let best: OncomingHit | null = null;
  let bestDist = Infinity;
  for (const wave of waves) {
    if (wave.id === prev.lastHandledWaveId) continue;
    if (t > wave.endTime) continue;
    const gap = waveCrestZ(wave, t) - z;
    if (gap < -ENCOUNTER.triggerAhead || gap > ENCOUNTER.triggerPast) continue;
    const sample = sampleWave(wave, x, z, t);
    if (sample.height < 0.1 && Math.abs(gap) > 0.6) continue;
    const dist = Math.abs(gap + 1.4);
    if (dist >= bestDist) continue;
    bestDist = dist;
    best = {
      wave,
      sample,
      kind: wave.height > params.pushOverHeight ? "turtle-roll" : "push-over",
    };
  }
  return best;
}

/**
 * Too late: the surfer is chasing shoreward and the whitewater/crest of an
 * unhandled wave reaches them before the catch window establishes. The wave
 * pushes them (no penalty); the automatic paddle-back then returns to lineup.
 */
function findTooLateWave(
  field: WaveFieldLike,
  prev: SurferState,
  params: Params,
  x: number,
  z: number,
  t: number,
): OncomingHit | null {
  const waves = field.activeWavesAt(t);
  let best: OncomingHit | null = null;
  let bestGap = Infinity;
  for (const wave of waves) {
    if (wave.id === prev.lastHandledWaveId) continue;
    if (t > wave.endTime) continue;
    const gap = waveCrestZ(wave, t) - z;
    if (gap < -1.2 || gap > 0.8) continue;
    const sample = sampleWave(wave, x, z, t);
    const whitewater = sample.foam > 0.16 || sample.broken > 0.28 || gap > -0.25;
    if (!whitewater) continue;
    if (sample.height < 0.08 && sample.foam < 0.06) continue;
    const metric = Math.abs(gap + 0.2);
    if (metric >= bestGap) continue;
    bestGap = metric;
    best = {
      wave,
      sample,
      kind: wave.height > params.pushOverHeight ? "turtle-roll" : "push-over",
    };
  }
  return best;
}

function stepEncounter(
  prev: SurferState,
  input: DragFrame,
  step: number,
  t: number,
  params: Params,
  intent: IntentState,
  turnDisconnected: boolean,
  enc: WaveEncounter,
): SurferStepResult {
  const elapsed = enc.elapsed + step;
  const duration = Math.max(0.1, enc.duration);
  const k = clamp(elapsed / duration, 0, 1);
  const ease = k * k * (3 - 2 * k);
  const x = enc.startX + (enc.endX - enc.startX) * ease;
  const z = enc.startZ + (enc.endZ - enc.startZ) * ease;
  const yaw = prev.locomotion.yaw;
  const turtle = enc.kind === "turtle-roll";
  const locomotion: LocomotionState = {
    ...prev.locomotion,
    x,
    z,
    yaw,
    yawRate: 0,
    yawRateTarget: 0,
    speed: 0,
    acceleration: 0,
    effort: turtle ? 0.12 : 0.34,
    turnCompleted: false,
  };
  const poseRaw = stepPose(prev.pose, {
    dt: step,
    mode: prev.mode,
    catchPhase: "none",
    boardYaw: yaw,
    desiredYaw: yaw,
    yawRate: 0,
    speed: 0,
    acceleration: 0,
    effort: turtle ? 0.12 : 0.34,
    maxTurnRate: params.turnRate,
    gazePitchTarget: BASE_GAZE_PITCH,
    trimTarget: 0,
    glanceTarget: 0,
    sitTarget: 0,
    kickTarget: 0,
  });
  // Turtle-roll sweeps one clean 360-degree roll under the wave; push-over
  // stays upright and just bobs over the crest.
  const roll = turtle ? ease * Math.PI * 2 : 0;
  const pose = { ...poseRaw, roll, popUp: 0 };

  if (k < 1) {
    return {
      state: {
        mode: prev.mode,
        intent,
        locomotion,
        pose,
        catch: createCatchState(),
        turnDisconnected,
        activeWaveId: null,
        rideWave: null,
        elapsed: prev.elapsed + step,
        lineupX: prev.lineupX,
        lineupZ: prev.lineupZ,
        riding: null,
        paddleBack: null,
        encounter: { ...enc, elapsed },
        lastHandledWaveId: enc.waveId,
        chaseAngle: 0,
        chaseTime: 0,
        lieTime: 0,
        turnBack: false,
      },
      takeoff: false,
    };
  }

  // Encounter finished: prone again. If the wave shoved us off the anchor,
  // automatic two-stroke repositioning paddles back out to the lineup.
  const displaced = Math.hypot(x - prev.lineupX, z - prev.lineupZ);
  const nextPose = { ...pose, roll: 0, popUp: 0 };
  if (displaced > 0.12) {
    const pb: PaddleBackState = {
      active: true,
      strokesDone: 0,
      strokePhase: 0,
      anchorX: prev.lineupX,
      anchorZ: prev.lineupZ,
      coasting: false,
    };
    const recovered: SurferState = {
      mode: "PADDLE",
      intent,
      locomotion: { ...locomotion, speed: 0.1, effort: 0.1 },
      pose: nextPose,
      catch: createCatchState(),
      turnDisconnected,
      activeWaveId: null,
      rideWave: null,
      elapsed: prev.elapsed + step,
      lineupX: prev.lineupX,
      lineupZ: prev.lineupZ,
      riding: null,
      paddleBack: pb,
      encounter: null,
      lastHandledWaveId: enc.waveId,
      chaseAngle: 0,
      chaseTime: 0,
      lieTime: 0,
      turnBack: false,
    };
    return { state: recovered, takeoff: false };
  }
  return {
    state: {
      mode: "LINEUP",
      intent,
      locomotion: {
        ...locomotion,
        x: prev.lineupX,
        z: prev.lineupZ,
        yaw,
        speed: 0,
        acceleration: 0,
        yawRate: 0,
        yawRateTarget: 0,
        effort: 0,
      },
      pose: nextPose,
      catch: createCatchState(),
      turnDisconnected,
      activeWaveId: null,
      rideWave: null,
      elapsed: prev.elapsed + step,
      lineupX: prev.lineupX,
      lineupZ: prev.lineupZ,
      riding: null,
      paddleBack: null,
      encounter: null,
      lastHandledWaveId: enc.waveId,
      chaseAngle: 0,
      chaseTime: 0,
      lieTime: 0,
      turnBack: false,
    },
    takeoff: false,
  };
}

function beginEncounter(
  prev: SurferState,
  input: DragFrame,
  step: number,
  t: number,
  params: Params,
  intent: IntentState,
  turnDisconnected: boolean,
  hit: OncomingHit,
): SurferStepResult {
  const turtle = hit.kind === "turtle-roll";
  const x = prev.locomotion.x;
  const z = prev.locomotion.z;
  const foamBoost = 1 + 0.35 * clamp(hit.sample.foam, 0, 1);
  const push = (turtle
    ? clamp(hit.wave.height * 1.35, 0.9, 2.8)
    : clamp(hit.wave.height * 0.55, 0.15, 0.95)) * foamBoost;
  const encounter: WaveEncounter = {
    waveId: hit.wave.id,
    kind: hit.kind,
    elapsed: 0,
    duration: turtle ? ENCOUNTER.turtleDuration : ENCOUNTER.pushOverDuration,
    startX: x,
    startZ: z,
    endX: x,
    endZ: z + push, // wave travel is +z (shoreward): pushes the paddler back
    foamAtHit: clamp(hit.sample.foam, 0, 1),
  };
  const base: SurferState = {
    ...prev,
    mode: turtle ? "TURTLE_ROLL" : "PUSH_OVER",
    catch: createCatchState(),
    activeWaveId: null,
    rideWave: null,
    riding: null,
    paddleBack: null,
    encounter,
    lastHandledWaveId: hit.wave.id,
    chaseAngle: 0,
    chaseTime: 0,
    lieTime: 0,
    turnBack: false,
  };
  return stepEncounter(base, input, step, t, params, intent, turnDisconnected, encounter);
}

export function stepSurfer(
  prev: SurferState,
  input: DragFrame,
  dt: number,
  t: number,
  field: WaveFieldLike | null,
  params: Params,
): SurferStepResult {
  const step = Math.max(0, dt);
  if (step <= 0) return { state: prev, takeoff: false };

  const intent = stepIntent(prev.intent, input, step);

  // Turn disconnect edge: a completed pull consumes the gesture until the
  // pointer leaves the down sector (release or fresh up/diagonal drag).
  let turnDisconnected = input.action === "turn" ? prev.turnDisconnected : false;

  // Automatic oncoming-wave handling owns the board until it finishes.
  if (
    (prev.mode === "PUSH_OVER" || prev.mode === "TURTLE_ROLL") &&
    prev.encounter
  ) {
    return stepEncounter(prev, input, step, t, params, intent, turnDisconnected, prev.encounter);
  }

  if (prev.mode === "RIDING") {
    return stepRidingSurfer(prev, input, step, t, field, params, intent, turnDisconnected);
  }

  // Oncoming waves are handled mid-length style while paddling back out
  // (board pointing seaward, or the automatic return in progress). Waiting
  // idle in LINEUP never triggers this, so idling stays drift-free.
  const paddlingOut = Boolean(prev.paddleBack?.active) ||
    ((prev.mode === "PADDLE" || prev.mode === "POSITIONING") &&
      input.active &&
      Math.cos(prev.locomotion.yaw) > 0.25);
  if (paddlingOut && field) {
    const hit = findOncomingWave(field, prev, t, params);
    if (hit) {
      return beginEncounter(prev, input, step, t, params, intent, turnDisconnected, hit);
    }
  }

  // Automatic paddle-back runs on idle input; any fresh drag lets the player
  // take over again immediately (no lock-out, seamless loop). A pointer held
  // still inside the dead zone is not a drag and must not cancel the return.
  if (prev.mode === "PADDLE" && prev.paddleBack?.active) {
    if (!input.active || input.action === "idle") {
      return stepPaddleBack(
        prev,
        input,
        step,
        t,
        params,
        intent,
        turnDisconnected,
        prev.paddleBack,
      );
    }
    prev = { ...prev, paddleBack: null };
  }

  // --- Resolve the surface state for this step -----------------------------
  let mode: SurferMode = prev.mode;
  let turnBack = prev.turnBack;
  let chaseAngle = prev.chaseAngle;
  let chaseTime = prev.chaseTime;
  let lieTime = prev.lieTime;

  // Fresh pull-down during the auto chase / lie-down aborts: give up, turn
  // back seaward, return to manual sitting lineup control.
  const abortChase = (mode === "LIE_DOWN" || mode === "CHASE") &&
    input.action === "turn" && !turnDisconnected;
  if (abortChase) {
    mode = "TURNING";
    turnBack = true;
    chaseAngle = 0;
    chaseTime = 0;
    lieTime = 0;
    turnDisconnected = false;
  }

  if (mode === "TURNING") {
    if (turnBack) {
      // Abort turn-back: returns to the seaward sitting lineup on its own,
      // whether the pointer is held, released or moved.
    } else if (input.active && input.dirY < -0.35) {
      // Drag up during the seated pull aborts it: turn back to sitting facing
      // the sea (no paddling off at an intermediate heading).
      turnBack = true;
      chaseAngle = 0;
      chaseTime = 0;
      lieTime = 0;
    } else if (!input.active && Math.abs(wrapAngle(prev.locomotion.yaw)) < TURN_COMMIT_ANGLE) {
      // Released before the pull committed: ease back to facing the sea.
      turnBack = true;
      chaseAngle = 0;
      chaseTime = 0;
      lieTime = 0;
    }
    // Otherwise the pull continues: held down, released after the commit
    // threshold, or a sideways drag that pre-sets the takeoff angle.
  } else if (mode !== "LIE_DOWN" && mode !== "CHASE" && mode !== "TAKEOFF") {
    const resolved = resolveState(prev.mode === "TURNING" ? "LINEUP" : prev.mode, {
      action: input.action,
      turnDisconnected,
      turnAtShore: isAtShore(prev.locomotion.yaw),
      takeoff: false,
    });
    mode = resolved;
    if (mode === "TURNING") {
      turnBack = false;
    }
    chaseAngle = 0;
    chaseTime = 0;
    lieTime = 0;
  }

  // Ride release after the caught wave dissipates: no failure, just sit up.
  let baseCatch = prev.catch;
  let baseRideWave = prev.rideWave;
  if (mode === "TAKEOFF" && (!prev.rideWave || t > prev.rideWave.endTime)) {
    mode = "LINEUP";
    baseCatch = createCatchState();
    baseRideWave = null;
    chaseAngle = 0;
    turnBack = false;
  }

  if (mode === "LIE_DOWN") {
    lieTime += step;
    chaseTime += step;
    if (lieTime >= LIE_DOWN_DURATION) mode = "CHASE";
  } else if (mode === "CHASE") {
    chaseTime += step;
  }

  // WaveInteraction: pick the wave whose face the surfer is on (keep the
  // current wave stable while the window is open).
  let candidate: Candidate | null = null;
  if (mode === "TAKEOFF" && baseRideWave) {
    candidate = {
      wave: baseRideWave,
      sample: sampleCatch(baseRideWave, prev.locomotion.x, prev.locomotion.z, t),
    };
  } else {
    const keepId = baseCatch.phase !== "none" ? baseCatch.waveId : null;
    candidate = selectCatchCandidate(
      field,
      t,
      prev.locomotion.x,
      prev.locomotion.z,
      keepId,
    );
  }

  const catchResult = stepCatchWindow(baseCatch, {
    dt: step,
    t,
    player: {
      x: prev.locomotion.x,
      z: prev.locomotion.z,
      yaw: prev.locomotion.yaw,
      speed: prev.locomotion.speed,
    },
    wave: candidate ? candidate.wave : null,
    sample: candidate ? candidate.sample : null,
    params,
  });
  let nextCatch = catchResult.state;
  const takeoffNow = catchResult.takeoff;

  // Wave propulsion from the catch window drives the board with inertia.
  let waveDrive: WaveDrive | null = null;
  if (candidate && nextCatch.phase !== "none") {
    const wSpeed = nextCatch.waveSpeed || waveSpeed(candidate.wave);
    if (nextCatch.phase === "takeoff") {
      waveDrive = { strength: 1, driveSpeed: wSpeed * 1.18 };
    } else {
      waveDrive = {
        strength: nextCatch.propulsion,
        driveSpeed: wSpeed * (0.55 + 0.25 * nextCatch.propulsion),
      };
    }
  }

  // --- Locomotion ----------------------------------------------------------
  let locomotion: LocomotionState;
  if (mode === "LIE_DOWN" || mode === "CHASE") {
    const chaseSpeed = Math.max(0.2, params.paddleSpeed * Math.max(0.2, params.chaseEffort));
    let targetSpeed = chaseSpeed;
    let effort: number = CHASE.effort;
    if (mode === "LIE_DOWN") {
      const progress = clamp(lieTime / LIE_DOWN_DURATION, 0, 1);
      const pulse = kickPulse(lieTime);
      targetSpeed = chaseSpeed * (0.34 + 0.38 * progress + 0.42 * pulse);
      effort = 0.05 + 0.1 * pulse;
    }
    const peelDir = candidate ? candidate.wave.peelDir : params.peelDir >= 0 ? 1 : -1;
    const assist: AssistDrive = {
      targetSpeed,
      desiredYaw: chaseHeadingYaw(chaseAngle, peelDir, params),
      maxYawRate: params.turnRate * CHASE.maxYawRateScale,
      effort,
      speedTauUp: CHASE.speedTauUp,
      speedTauDown: CHASE.speedTauDown,
      yawTau: CHASE.yawTau,
    };
    locomotion = stepLocomotion(prev.locomotion, {
      intent,
      mode,
      dt: step,
      params,
      waveDrive,
      assist,
    });
  } else if (mode === "TAKEOFF") {
    locomotion = stepLocomotion(prev.locomotion, {
      intent,
      mode,
      dt: step,
      params,
      waveDrive,
    });
  } else if (mode === "PADDLE" || mode === "POSITIONING") {
    // Seated manual shuffle is calm and slow while facing seaward; full
    // paddle capability applies along a partially-turned heading.
    const shoreness = smoothstep(-0.1, 0.5, Math.cos(prev.locomotion.yaw));
    const sitScale = clamp(params.sitShuffleScale, 0.05, 1);
    const speedScale = 1 + (sitScale - 1) * shoreness;
    locomotion = stepLocomotion(prev.locomotion, {
      intent,
      mode,
      dt: step,
      params,
      waveDrive,
      speedScale,
    });
  } else {
    locomotion = stepLocomotion(prev.locomotion, {
      intent,
      mode,
      dt: step,
      params,
      waveDrive,
      turnBack,
      turnCommitted: mode === "TURNING",
    });
  }

  // Turn completion: seated pull commits into lie-down + kick + auto chase;
  // an abort turn-back completes into the sitting lineup facing the sea.
  if (locomotion.turnCompleted) {
    turnDisconnected = true;
    if (turnBack) {
      mode = "LINEUP";
      turnBack = false;
      chaseAngle = 0;
      chaseTime = 0;
      lieTime = 0;
    } else if (mode === "TURNING") {
      mode = "LIE_DOWN";
      lieTime = 0;
      chaseTime = 0;
      chaseAngle = clamp(chaseAngle, -params.chaseAngleMax, params.chaseAngleMax);
    }
  }

  if (takeoffNow && mode !== "LINEUP") {
    mode = "TAKEOFF";
    turnDisconnected = input.action === "turn" ? true : false;
    turnBack = false;
    chaseAngle = 0;
    chaseTime = 0;
    lieTime = 0;
  }

  let rideWave = baseRideWave;
  if (takeoffNow && candidate) rideWave = candidate.wave;
  if (mode !== "TAKEOFF" && mode !== "RIDING") rideWave = null;

  // --- Too-late whitewater push while chasing ------------------------------
  if (mode === "CHASE" || mode === "LIE_DOWN") {
    if (field) {
      const hit = findTooLateWave(field, prev, params, locomotion.x, locomotion.z, t);
      if (hit) {
        const base: SurferState = {
          ...prev,
          mode,
          intent,
          locomotion,
          catch: nextCatch,
          turnDisconnected,
          activeWaveId: candidate ? candidate.wave.id : null,
          rideWave: null,
          riding: null,
          paddleBack: null,
          encounter: null,
          chaseAngle,
          chaseTime,
          lieTime,
          turnBack: false,
        };
        return beginEncounter(base, input, step, t, params, intent, turnDisconnected, hit);
      }
    }
    // Too early / outrun the wave: ease off and paddle back to lineup.
    if (chaseTime >= Math.max(0.5, params.chaseMaxTime)) {
      const pb: PaddleBackState = {
        active: true,
        strokesDone: 0,
        strokePhase: 0,
        anchorX: prev.lineupX,
        anchorZ: prev.lineupZ,
        coasting: false,
      };
      const base: SurferState = {
        ...prev,
        mode: "PADDLE",
        intent,
        locomotion,
        pose: prev.pose,
        catch: createCatchState(),
        turnDisconnected,
        activeWaveId: null,
        rideWave: null,
        riding: null,
        paddleBack: pb,
        encounter: null,
        chaseAngle: 0,
        chaseTime: 0,
        lieTime: 0,
        turnBack: false,
      };
      return stepPaddleBack(base, input, step, t, params, intent, turnDisconnected, pb);
    }
  }

  // --- Pose targets (gaze/body/posture; board yaw is never touched here) ----
  const waves = field ? field.activeWavesAt(t) : [];
  const peak = field ? nearestApproachingPeak(waves, locomotion.x, locomotion.z, t, 90) : null;
  const bias = peak ? peakHeadBias(peak, locomotion.x, locomotion.z, locomotion.yaw, params) : 0;
  const offsetX = intent.offsetX;
  const maxYaw = Math.max(0.05, params.glanceMaxYaw);
  const maxAngle = Math.max(0, params.chaseAngleMax);

  let desiredYaw = locomotion.yaw;
  let bodyTargetYaw: number | undefined;
  let glanceTarget = 0;
  let gazePitchTarget = BASE_GAZE_PITCH;
  let sitTarget = 0;
  let kickTarget = 0;

  if (mode === "TURNING" && !turnBack) {
    sitTarget = 1;
    gazePitchTarget = SIT_GAZE_PITCH;
    // Left/right during the pull pre-sets the angled-takeoff side.
    if (input.active) {
      chaseAngle = clamp(angleOffset(offsetX, maxAngle), -maxAngle, maxAngle);
    }
    const shoreTarget = Math.PI;
    // Keep the incoming wave in view while the board rotates beneath: the head
    // counter-rotates toward the nearest approaching peak, capped by glance.
    let waveBearing: number | null = null;
    if (peak) {
      waveBearing = Math.atan2(peak.x - locomotion.x, -(peak.z - locomotion.z));
    }
    if (waveBearing !== null) {
      const rel = wrapAngle(waveBearing - locomotion.yaw);
      const track = clamp(rel, -maxYaw, maxYaw);
      const manual = angleOffset(offsetX, maxYaw);
      const w = Math.min(1, Math.abs(manual) / Math.max(0.2, maxYaw));
      const amp = 1 + 0.8 * w;
      // As the turn nears shore the head comes back around to the direction of
      // travel, so the lie-down and kick start read forward (no late head snap).
      const remaining = Math.PI - Math.abs(wrapAngle(locomotion.yaw));
      const release = clamp(remaining / 0.55, 0, 1);
      glanceTarget = clamp((track + manual * 0.35 + bias * amp) * release, -maxYaw, maxYaw);
      desiredYaw = locomotion.yaw;
    } else {
      const tg = seatedTurnGaze(offsetX, bias, maxYaw, maxAngle, locomotion.yaw, shoreTarget);
      desiredYaw = tg.desiredYaw;
      glanceTarget = tg.glance;
    }
    // Torso/head lead the board slightly into the turn (gaze > body > board),
    // while the board heading itself comes only from the movement layer.
    bodyTargetYaw = wrapAngle(locomotion.yaw + clamp(locomotion.yawRate * 0.5, -0.5, 0.5));
  } else if (mode === "TURNING" && turnBack) {
    sitTarget = 1;
    gazePitchTarget = SIT_GAZE_PITCH;
    desiredYaw = locomotion.yaw;
    bodyTargetYaw = locomotion.yaw;
  } else if (mode === "LINEUP" || mode === "POSITIONING" || mode === "PADDLE") {
    sitTarget = 1;
    gazePitchTarget = SIT_GAZE_PITCH;
    desiredYaw = mode === "POSITIONING" ? locomotion.yaw + intent.lateral * 0.55 : locomotion.yaw;
    bodyTargetYaw = locomotion.yaw;
  } else if (mode === "LIE_DOWN" || mode === "CHASE") {
    sitTarget = 0;
    // During the lie-down kick the eyes stay down on the deck/surface for the
    // feet splash, then lift to the wave line as the chase settles prone.
    gazePitchTarget = mode === "LIE_DOWN"
      ? BASE_GAZE_PITCH + (SIT_GAZE_PITCH - BASE_GAZE_PITCH) * clamp(1 - lieTime / 0.65, 0, 1)
      : BASE_GAZE_PITCH;
    const peelDir = candidate ? candidate.wave.peelDir : params.peelDir >= 0 ? 1 : -1;
    const activeDrag = input.active && input.action !== "turn";
    if (activeDrag) {
      const cl = chaseLook(offsetX, bias, maxYaw, maxAngle);
      chaseAngle = clamp(cl.angle, -maxAngle, maxAngle);
      glanceTarget = cl.glance;
    } else {
      // Release / consumed pull: the board keeps its committed line (plus the
      // slight shoulder-ward auto-chase bias), the gaze eases back forward
      // along it with only the subtle peak bias.
      glanceTarget = amplifiedLook(0, bias, maxYaw);
    }
    desiredYaw = chaseHeadingYaw(chaseAngle, peelDir, params);
    // Looking back over the shoulder lifts the eyes to the incoming wave face
    // and crest instead of the water just ahead of the board.
    if (mode === "CHASE") {
      const lookBack = clamp(Math.abs(glanceTarget) / Math.max(0.2, maxYaw), 0, 1);
      gazePitchTarget -= 0.3 * lookBack;
    }
    bodyTargetYaw = desiredYaw;
    if (mode === "LIE_DOWN") kickTarget = kickPulse(lieTime);
  } else if (mode === "TAKEOFF") {
    sitTarget = 0;
    desiredYaw = locomotion.yaw;
    bodyTargetYaw = locomotion.yaw;
    gazePitchTarget = BASE_GAZE_PITCH;
  }

  const pose = stepPose(prev.pose, {
    dt: step,
    mode,
    catchPhase: nextCatch.phase,
    boardYaw: locomotion.yaw,
    desiredYaw,
    yawRate: locomotion.yawRate,
    speed: locomotion.speed,
    acceleration: locomotion.acceleration,
    effort: locomotion.effort,
    maxTurnRate: params.turnRate,
    gazePitchTarget,
    trimTarget: 0,
    glanceTarget,
    ...(bodyTargetYaw !== undefined ? { bodyTargetYaw } : {}),
    sitTarget,
    kickTarget,
  });

  // Automatic pop-up settles from TAKEOFF into standing RIDING once the
  // viewpoint has risen to standing height.
  let nextRiding = prev.riding;
  if (mode === "TAKEOFF" && pose.popUp >= RIDE.popupThreshold && rideWave) {
    mode = "RIDING";
    nextRiding = createRideState(t);
    nextCatch = createCatchState();
  }

  let lineupX = prev.lineupX;
  let lineupZ = prev.lineupZ;
  if (mode === "LINEUP" && locomotion.speed === 0) {
    lineupX = locomotion.x;
    lineupZ = locomotion.z;
  }

  return {
    state: {
      mode,
      intent,
      locomotion,
      pose,
      catch: nextCatch,
      turnDisconnected,
      activeWaveId: candidate ? candidate.wave.id : null,
      rideWave,
      elapsed: prev.elapsed + step,
      lineupX,
      lineupZ,
      riding: mode === "RIDING" ? nextRiding : null,
      paddleBack: null,
      encounter: null,
      lastHandledWaveId: prev.lastHandledWaveId,
      chaseAngle,
      chaseTime,
      lieTime,
      turnBack,
    },
    takeoff: takeoffNow,
  };
}
