// Surfer orchestrator: wires the separated physical layers required by
// docs/movement-inertia.md:
//   intent (continuous drag guidance)
//   -> state machine (LINEUP prone idle / PADDLE / POSITIONING / SITTING /
//      TURNING seated pivot / READY waiting shoreward / LIE_DOWN kick start /
//      CHASE catch paddle / TAKEOFF / RIDING / PUSH_OVER / TURTLE_ROLL)
//   -> locomotion (board speed/heading with inertia; the only owner of yaw)
//   -> pose (gaze/body/posture lag, sitting <-> prone <-> standing, glance,
//      pivot weight-back blend)
//
// Control scheme (owner, 2026-12-31): the default pose is PRONE facing the
// sea. Drag forward paddles; dragging back and holding sits up after
// ~sitUpHold seconds and, held to ~turnHoldProne total, commits the seated
// pivot turn (weight back, nose rises, rotate to shore). From sitting, a held
// pull-back commits the pivot after ~turnHoldSitting seconds and drag forward
// lies back down. After the pivot the surfer waits facing shore (READY); the
// chase does NOT start on its own - a forward drag starts the catch paddling
// (lie-down kick + hard paddle). Horizontal drag during the chase angles the
// board and glances back over the same shoulder at the incoming wave; release
// commits the angle and eases the gaze forward. A fresh pull-down aborts the
// chase and turns back seaward to sitting.
//
// The catch is probabilistic (owner, 2026-12-31): the deterministic catch
// window decides when a catch is possible, and a seeded sample of the smooth
// catch probability decides the outcome - a ride, a caught-but-weak glide
// (pushed, no pop-up, slows), or a foot slip on marginal timing only. A wave
// passing under is "too early"; whitewater arriving first is a gentle
// wipeout; both recover prone with no penalty.
//
// There is NO automatic paddle-back anywhere (owner, 2026-12-31): after a
// miss, a wipeout, a push-over or the end of a ride the surfer stays where
// they are and the player paddles back manually (drag forward, prone). Idle
// never drifts.
//
// Pure TS: no DOM, no Three.js.

import type { DragFrame } from "./input.ts";
import { createIntent, stepIntent, type IntentState } from "./intent.ts";
import {
  PRONE_STATES,
  resolveState,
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
  catchProbability,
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
import { rngFromSeed } from "./rng.ts";

export interface WaveFieldLike {
  activeWavesAt(t: number): readonly Wave[];
}

/** Sampled catch outcome stages (owner, 2026-12-31), readable in review/scene. */
export type CatchOutcome = "ride" | "weak" | "too-early" | "wipeout" | "slip";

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
  riding: RideState | null;
  /** Oncoming-wave handling (M4): push over small, turtle-roll big, wipeout chasing. */
  encounter: WaveEncounter | null;
  /** Last wave already handled so it cannot trigger twice. */
  lastHandledWaveId: string | null;
  /** Pre-set / committed angled-takeoff offset from straight-to-shore (rad, + right). */
  chaseAngle: number;
  /** Seconds since the catch paddle started (lie-down kick + chase). */
  chaseTime: number;
  /** Seconds spent in the lie-down / kick start. */
  lieTime: number;
  /** True while an abort turn-back is rotating the board seaward. */
  turnBack: boolean;
  /** Continuous held-pull time (s); resets on release or sector change. */
  holdTime: number;
  /** Where the current hold began: "prone", "sitting" or "none". */
  holdFrom: "none" | "prone" | "sitting";
  /** Last sampled catch outcome (null before/during an attempt). */
  outcome: CatchOutcome | null;
  /** Seconds since the outcome was sampled (for review readability). */
  outcomeTime: number;
  /** Weak-glide seconds remaining: caught but not enough push for pop-up. */
  weakGlide: number;
  /** Foot-slip seconds remaining (marginal-timing pop-up mistake). */
  slipTime: number;
  /** Wave the current attempt already sampled an outcome for (no re-fires). */
  outcomeWaveId: string | null;
}

export type WaveEncounterKind = "push-over" | "turtle-roll" | "wipeout";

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

export const LIE_DOWN_DURATION = 0.95;

export const CHASE = {
  yawTau: 0.5,
  maxYawRateScale: 0.85,
  speedTauUp: 0.42,
  speedTauDown: 0.6,
  effort: 1.15,
  /** Small heading bias toward the open shoulder during the automatic chase (rad). */
  shoulderAssist: 0.18,
} as const;

/** Outcome-stage constants (owner, 2026-12-31). */
export const OUTCOME = {
  /** Probability band counted as "marginal timing" (foot slips live here). */
  marginalLo: 0.30,
  marginalHi: 0.62,
  /** Caught-but-weak glide: pushed, no pop-up, then slows to a stop. */
  weakGlideTime: 1.9,
  /** Foot slip: pop-up rises part way, falls back, recover prone. */
  slipDuration: 1.05,
  slipPopPeak: 0.5,
} as const;

/**
 * Deterministic outcome override for tests / tuning probes. When set, it
 * replaces the seeded sampling (receive the computed probability, return the
 * outcome). Pass null to restore seeded sampling.
 */
let outcomeOverride: ((p: number) => CatchOutcome) | null = null;
export function setOutcomeOverride(fn: ((p: number) => CatchOutcome) | null): void {
  outcomeOverride = fn;
}

/** Seeded per-attempt sample: success (maybe slip) vs caught-but-weak. */
function sampleOutcome(p: number, waveId: string, t: number, params: Params): CatchOutcome {
  if (outcomeOverride) return outcomeOverride(p);
  const rng = rngFromSeed(`outcome:${waveId}:${Math.round(t * 1000)}`);
  const roll = rng();
  if (roll >= p) return "weak";
  const marginal = p >= OUTCOME.marginalLo && p < OUTCOME.marginalHi;
  if (marginal && rng() < Math.max(0, Math.min(1, params.footSlipChance))) return "slip";
  return "ride";
}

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
    riding: null,
    encounter: null,
    lastHandledWaveId: null,
    chaseAngle: 0,
    chaseTime: 0,
    lieTime: 0,
    turnBack: false,
    holdTime: 0,
    holdFrom: "none",
    outcome: null,
    outcomeTime: 0,
    weakGlide: 0,
    slipTime: 0,
    outcomeWaveId: null,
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

/**
 * End a chase without a ride: the surfer stays prone exactly where they are
 * (no automatic paddle-back, owner 2026-12-31) and the player paddles on
 * manually. `outcome` records the readable result of the attempt.
 */
function endChaseInPlace(
  prev: SurferState,
  step: number,
  intent: IntentState,
  locomotion: LocomotionState,
  pose: PoseState,
  turnDisconnected: boolean,
  outcome: CatchOutcome,
): SurferStepResult {
  return {
    state: {
      mode: "PADDLE",
      intent,
      locomotion: { ...locomotion, turnCompleted: false },
      pose,
      catch: createCatchState(),
      turnDisconnected,
      activeWaveId: null,
      rideWave: null,
      elapsed: prev.elapsed + step,
      riding: null,
      encounter: null,
      lastHandledWaveId: prev.lastHandledWaveId,
      chaseAngle: 0,
      chaseTime: 0,
      lieTime: 0,
      turnBack: false,
      holdTime: 0,
      holdFrom: "none",
      outcome,
      outcomeTime: 0,
      weakGlide: 0,
      slipTime: 0,
      outcomeWaveId: prev.outcomeWaveId,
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
    // Gentle end of ride: prone exactly where the ride ended. No automatic
    // paddle-back (owner 2026-12-31) - the player paddles back manually.
    return {
      state: {
        ...prev,
        mode: "PADDLE",
        rideWave: null,
        catch: createCatchState(),
        riding: null,
        activeWaveId: null,
        encounter: null,
        outcome: null,
        outcomeTime: 0,
        weakGlide: 0,
        slipTime: 0,
        outcomeWaveId: null,
        chaseAngle: 0,
        chaseTime: 0,
        lieTime: 0,
        turnBack: false,
        holdTime: 0,
        holdFrom: "none",
      },
      takeoff: false,
    };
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
      riding: ride,
      encounter: null,
      lastHandledWaveId: prev.lastHandledWaveId,
      chaseAngle: 0,
      chaseTime: 0,
      lieTime: 0,
      turnBack: false,
      outcome: prev.outcome,
      outcomeTime: prev.outcomeTime,
      weakGlide: 0,
      slipTime: 0,
      outcomeWaveId: prev.outcomeWaveId,
      holdTime: 0,
      holdFrom: "none",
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
    if (gap < -0.7 || gap > 0.8) continue;
    const sample = sampleWave(wave, x, z, t);
    // Too late means the whitewater has actually reached the paddler - a
    // clean face with the crest still well behind stays catchable, but the
    // crest arriving at the board is the break itself.
    const whitewater = sample.foam > 0.16 || sample.broken > 0.28 || gap > -0.15;
    if (!whitewater) continue;
    if (sample.height < 0.08 && sample.foam < 0.06) continue;
    const metric = Math.abs(gap + 0.2);
    if (metric >= bestGap) continue;
    bestGap = metric;
    best = {
      wave,
      sample,
      // A whitewater hit during the chase is always a gentle wipeout
      // (recover prone, no penalty) - never a turtle-roll.
      kind: "wipeout",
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
  // A wipeout tumbles like a turtle-roll but comes from the chase: the nose
  // pearls, the board sweeps one gentle 360 under the whitewater.
  const tumble = turtle || enc.kind === "wipeout";
  const locomotion: LocomotionState = {
    ...prev.locomotion,
    x,
    z,
    yaw,
    yawRate: 0,
    yawRateTarget: 0,
    speed: 0,
    acceleration: 0,
    effort: tumble ? 0.12 : 0.34,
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
    effort: tumble ? 0.12 : 0.34,
    maxTurnRate: params.turnRate,
    gazePitchTarget: BASE_GAZE_PITCH,
    trimTarget: 0,
    glanceTarget: 0,
    sitTarget: 0,
    kickTarget: 0,
  });
  // Turtle-roll and wipeout sweep one clean 360-degree roll under the wave;
  // push-over stays upright and just bobs over the crest.
  const roll = tumble ? ease * Math.PI * 2 : 0;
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
        riding: null,
        encounter: { ...enc, elapsed },
        lastHandledWaveId: enc.waveId,
        chaseAngle: 0,
        chaseTime: 0,
        lieTime: 0,
        turnBack: false,
        holdTime: 0,
        holdFrom: "none",
        outcome: prev.outcome,
        outcomeTime: prev.outcomeTime,
        weakGlide: 0,
        slipTime: 0,
        outcomeWaveId: prev.outcomeWaveId,
      },
      takeoff: false,
    };
  }

  // Encounter finished: prone again, exactly where the water left the surfer.
  // No automatic paddle-back or anchor snap (owner 2026-12-31): the player
  // paddles back manually whenever they want. Idle never drifts.
  const nextPose = { ...pose, roll: 0, popUp: 0 };
  return {
    state: {
      mode: "LINEUP",
      intent,
      locomotion: {
        ...locomotion,
        x,
        z,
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
      riding: null,
      encounter: null,
      lastHandledWaveId: enc.waveId,
      chaseAngle: 0,
      chaseTime: 0,
      lieTime: 0,
      turnBack: false,
      holdTime: 0,
      holdFrom: "none",
      outcome: enc.kind === "wipeout" ? "wipeout" : prev.outcome,
      outcomeTime: enc.kind === "wipeout" ? 0 : prev.outcomeTime,
      weakGlide: 0,
      slipTime: 0,
      outcomeWaveId: prev.outcomeWaveId,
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
  const wipeout = hit.kind === "wipeout";
  const x = prev.locomotion.x;
  const z = prev.locomotion.z;
  const foamBoost = 1 + 0.35 * clamp(hit.sample.foam, 0, 1);
  const push = (wipeout
    ? clamp(hit.wave.height * 0.45, 0.3, 1.0) // gentle: no penalty
    : turtle
      ? clamp(hit.wave.height * 1.35, 0.9, 2.8)
      : clamp(hit.wave.height * 0.55, 0.15, 0.95)) * foamBoost;
  const encounter: WaveEncounter = {
    waveId: hit.wave.id,
    kind: hit.kind,
    elapsed: 0,
    duration: wipeout
      ? 1.7
      : turtle ? ENCOUNTER.turtleDuration : ENCOUNTER.pushOverDuration,
    startX: x,
    startZ: z,
    endX: x,
    endZ: z + push, // wave travel is +z (shoreward): pushes the paddler back
    foamAtHit: clamp(hit.sample.foam, 0, 1),
  };
  const base: SurferState = {
    ...prev,
    mode: wipeout ? "WIPEOUT" : turtle ? "TURTLE_ROLL" : "PUSH_OVER",
    catch: createCatchState(),
    activeWaveId: null,
    rideWave: null,
    riding: null,
    encounter,
    lastHandledWaveId: hit.wave.id,
    chaseAngle: 0,
    chaseTime: 0,
    lieTime: 0,
    turnBack: false,
    holdTime: 0,
    holdFrom: "none",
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
    (prev.mode === "PUSH_OVER" || prev.mode === "TURTLE_ROLL" || prev.mode === "WIPEOUT") &&
    prev.encounter
  ) {
    return stepEncounter(prev, input, step, t, params, intent, turnDisconnected, prev.encounter);
  }

  if (prev.mode === "RIDING") {
    return stepRidingSurfer(prev, input, step, t, field, params, intent, turnDisconnected);
  }

  // Oncoming waves are handled mid-length style while paddling back out
  // (board pointing seaward under manual paddle). Waiting idle in LINEUP
  // never triggers this, so idling stays drift-free.
  const paddlingOut =
    (prev.mode === "PADDLE" || prev.mode === "POSITIONING") &&
    input.active &&
    Math.cos(prev.locomotion.yaw) > 0.25;
  if (paddlingOut && field) {
    const hit = findOncomingWave(field, prev, t, params);
    if (hit) {
      return beginEncounter(prev, input, step, t, params, intent, turnDisconnected, hit);
    }
  }

  // --- Resolve the surface state for this step -----------------------------
  let mode: SurferMode = prev.mode;
  let turnBack = prev.turnBack;
  let chaseAngle = prev.chaseAngle;
  let chaseTime = prev.chaseTime;
  let lieTime = prev.lieTime;
  let holdTime = prev.holdTime;
  let holdFrom = prev.holdFrom;
  let outcome = prev.outcome;
  let outcomeTime = prev.outcomeTime;
  let weakGlide = prev.weakGlide;
  let slipTime = prev.slipTime;
  let outcomeWaveId = prev.outcomeWaveId;
  let lastHandledWaveId = prev.lastHandledWaveId;

  // --- Hold-gesture transitions (owner control scheme) ---------------------
  // A held pull-back sits the prone surfer up (sitUpHold) and commits the
  // seated pivot turn when held long enough (turnHoldProne total from prone,
  // turnHoldSitting from a fresh pull while already sitting). The hold is a
  // fresh gesture only while the pointer stays inside the down sector and the
  // gesture has not already been consumed by a commit / abort.
  const holdingPull = input.active && input.action === "turn" && !turnDisconnected;
  if (mode === "SITTING" || (holdingPull && (PRONE_STATES as readonly string[]).includes(mode))) {
    if (holdingPull) {
      if (holdTime <= 0) holdFrom = mode === "SITTING" ? "sitting" : "prone";
      holdTime += step;
      const proneHold = holdFrom === "prone";
      const commit = proneHold ? Math.max(params.turnHoldProne, params.sitUpHold) : params.turnHoldSitting;
      if (proneHold && holdTime >= params.sitUpHold && mode !== "SITTING") {
        // Sit up smoothly; the hold keeps building toward the pivot commit.
        mode = "SITTING";
      }
      if (holdTime >= commit) {
        // Committed: the seated pivot turn runs to completion on its own.
        mode = "TURNING";
        turnBack = false;
        turnDisconnected = true;
        holdTime = 0;
        holdFrom = "none";
        chaseAngle = 0;
        chaseTime = 0;
        lieTime = 0;
        // A fresh turn is a fresh attempt: the previous outcome is done.
        outcome = null;
        outcomeTime = 0;
        outcomeWaveId = null;
      }
    } else {
      // Hold interrupted (sector change or a consumed gesture): ease back.
      holdTime = 0;
      holdFrom = "none";
    }
  } else {
    holdTime = 0;
    holdFrom = "none";
  }

  // Fresh pull-down during the catch paddle aborts: give up, turn back
  // seaward, return to the sitting pose facing the sea.
  const abortChase = (mode === "LIE_DOWN" || mode === "CHASE") &&
    input.action === "turn" && !turnDisconnected;
  if (abortChase) {
    mode = "TURNING";
    turnBack = true;
    chaseAngle = 0;
    chaseTime = 0;
    lieTime = 0;
    turnDisconnected = false;
    outcome = null;
    outcomeTime = 0;
    weakGlide = 0;
    slipTime = 0;
    outcomeWaveId = null;
  }

  if (mode === "TURNING") {
    if (turnBack) {
      // Abort turn-back: returns to the seaward sitting pose on its own,
      // whether the pointer is held, released or moved.
    } else if (prev.mode === "READY") {
      // A fresh pull-back while waiting facing shore undoes the pivot.
      turnBack = true;
      chaseAngle = 0;
      chaseTime = 0;
      lieTime = 0;
    } else if (input.active && input.dirY < -0.35) {
      // Drag up during the committed pivot interrupts it: turn back to
      // sitting facing the sea.
      turnBack = true;
      chaseAngle = 0;
      chaseTime = 0;
      lieTime = 0;
    }
    // Otherwise the pivot continues (held, released or angled sideways).
  } else if (mode !== "LIE_DOWN" && mode !== "CHASE" && mode !== "TAKEOFF") {
    const resolved = resolveState(mode, {
      action: input.action,
      turnDisconnected,
      takeoff: false,
    });
    if (resolved !== mode) {
      mode = resolved;
      chaseAngle = 0;
      chaseTime = 0;
      lieTime = 0;
      if (resolved === "LIE_DOWN") {
        // A new catch attempt: previous outcome is done, sample a fresh one.
        outcome = null;
        outcomeTime = 0;
        outcomeWaveId = null;
      }
    }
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

  if (outcome !== null) outcomeTime += step;
  if (mode === "LIE_DOWN") {
    lieTime += step;
    chaseTime += step;
    if (lieTime >= LIE_DOWN_DURATION) mode = "CHASE";
  } else if (mode === "CHASE") {
    chaseTime += step;
    if (weakGlide > 0) {
      // Caught-but-weak: the glide decays, then the chase settles prone
      // exactly where it stands (no automatic return).
      weakGlide = Math.max(0, weakGlide - step);
      if (weakGlide <= 0) mode = "PADDLE";
    }
  }
  if (slipTime > 0) {
    // Foot slip: pop-up rises part way and falls back; recover prone in
    // place with no penalty (the wave is marked handled).
    slipTime = Math.max(0, slipTime - step);
    if (slipTime <= 0 && mode === "TAKEOFF") {
      mode = "PADDLE";
      lastHandledWaveId = prev.rideWave?.id ?? prev.lastHandledWaveId;
    }
  }

  // WaveInteraction: pick the wave whose face the surfer is on (keep the
  // current wave stable while the window is open). The window only runs while
  // the player is actually paddling or chasing - passive rest (LINEUP idle,
  // sitting, pivoting, waiting in READY) never latches a catch, so a surfer
  // resting prone on a leftover face stays prone with no ghost pop-up.
  const catchActive = mode === "PADDLE" || mode === "POSITIONING" ||
    mode === "LIE_DOWN" || mode === "CHASE" || mode === "TAKEOFF";
  let candidate: Candidate | null = null;
  if (mode === "TAKEOFF" && baseRideWave) {
    candidate = {
      wave: baseRideWave,
      sample: sampleCatch(baseRideWave, prev.locomotion.x, prev.locomotion.z, t),
    };
  } else if (catchActive) {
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
    if (mode === "CHASE" && weakGlide > 0) {
      // Caught-but-weak: the face pushes the board briefly, then everything
      // fades and the surfer slows to a stop (no pop-up, no penalty).
      const glide = clamp(weakGlide / OUTCOME.weakGlideTime, 0, 1);
      assist.targetSpeed = Math.min(assist.targetSpeed, chaseSpeed * 0.7 * glide);
      assist.effort = 0.05;
      const wSpeed = nextCatch.waveSpeed || (candidate ? waveSpeed(candidate.wave) : 0);
      if (wSpeed > 0) waveDrive = { strength: 0.55 * glide, driveSpeed: wSpeed * 0.7 };
    }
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
    // Prone paddling: full paddle capability (the calm seated shuffle is
    // gone; forward drag from sitting lies back down onto the deck first).
    locomotion = stepLocomotion(prev.locomotion, {
      intent,
      mode,
      dt: step,
      params,
      waveDrive,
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

  // Turn completion: the committed seated pivot settles into READY facing
  // shore (the chase waits for the player's forward drag); an abort turn-back
  // completes into the sitting pose facing the sea.
  if (locomotion.turnCompleted) {
    turnDisconnected = true;
    if (turnBack) {
      mode = "SITTING";
      turnBack = false;
      chaseAngle = 0;
      chaseTime = 0;
      lieTime = 0;
      holdTime = 0;
      holdFrom = "none";
    } else if (mode === "TURNING") {
      mode = "READY";
      lieTime = 0;
      chaseTime = 0;
      holdTime = 0;
      holdFrom = "none";
      chaseAngle = clamp(chaseAngle, -params.chaseAngleMax, params.chaseAngleMax);
    }
  }

  if (takeoffNow && mode !== "LINEUP") {
    if (candidate && outcomeWaveId !== candidate.wave.id) {
      // Probabilistic outcome (owner 2026-12-31): the deterministic window
      // decided a catch is possible; a seeded sample of the smooth
      // probability decides what actually happens.
      const p = catchProbability(
        candidate.wave,
        candidate.sample,
        {
          x: prev.locomotion.x,
          z: prev.locomotion.z,
          yaw: prev.locomotion.yaw,
          speed: prev.locomotion.speed,
        },
        params,
        nextCatch.gates,
      );
      const sampled = sampleOutcome(p, candidate.wave.id, t, params);
      outcomeWaveId = candidate.wave.id;
      turnDisconnected = input.action === "turn" ? true : false;
      turnBack = false;
      chaseAngle = 0;
      chaseTime = 0;
      lieTime = 0;
      if (sampled === "ride") {
        mode = "TAKEOFF";
        outcome = "ride";
        outcomeTime = 0;
        weakGlide = 0;
        slipTime = 0;
      } else if (sampled === "slip") {
        // Foot slip on marginal timing only: pop-up rises part way, falls
        // back, recover prone (no penalty, no auto return).
        mode = "TAKEOFF";
        outcome = "slip";
        outcomeTime = 0;
        weakGlide = 0;
        slipTime = OUTCOME.slipDuration;
      } else {
        // Caught-but-weak: the face pushes the board, no pop-up, slows.
        outcome = "weak";
        outcomeTime = 0;
        weakGlide = OUTCOME.weakGlideTime;
        slipTime = 0;
        // Unlatch the automatic pop-up; the glide carries the board instead.
        nextCatch = {
          ...nextCatch,
          phase: "none",
          propulsion: 0,
          sustainTime: 0,
          approachTime: 0,
        };
      }
    } else {
      // Re-fire on a wave this attempt already sampled: keep gliding weakly.
      outcome = outcome ?? "weak";
      weakGlide = Math.max(weakGlide, 0.5);
      nextCatch = {
        ...nextCatch,
        phase: "none",
        propulsion: 0,
        sustainTime: 0,
        approachTime: 0,
      };
    }
  }

  let rideWave = baseRideWave;
  if (mode === "TAKEOFF" && candidate && (outcome === "ride" || outcome === "slip")) {
    rideWave = candidate.wave;
  }
  if (mode !== "TAKEOFF" && mode !== "RIDING") rideWave = null;

  // --- Too-late whitewater wipeout while chasing -----------------------------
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
          encounter: null,
          chaseAngle,
          chaseTime,
          lieTime,
          turnBack: false,
          holdTime: 0,
          holdFrom: "none",
          outcome: null,
          outcomeTime: 0,
          weakGlide: 0,
          slipTime: 0,
          outcomeWaveId: null,
          lastHandledWaveId,
        };
        return beginEncounter(base, input, step, t, params, intent, turnDisconnected, hit);
      }
      // Too early: the pursued wave passes under without the attempt firing -
      // readable pass-under, the chase eases off prone in place.
      if (
        mode === "CHASE" &&
        outcome === null &&
        weakGlide <= 0 &&
        prev.catch.waveId
      ) {
        const w = field.activeWavesAt(t).find((wv) => wv.id === prev.catch.waveId);
        if (w && waveCrestZ(w, t) - locomotion.z > 1.5) {
          return endChaseInPlace(prev, step, intent, locomotion, prev.pose, turnDisconnected, "too-early");
        }
      }
    }
    // Nothing came at all: ease off right where the chase stands (no auto
    // return; the player paddles back manually).
    if (chaseTime >= Math.max(0.5, params.chaseMaxTime)) {
      return endChaseInPlace(prev, step, intent, locomotion, prev.pose, turnDisconnected, "too-early");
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
  } else if (mode === "READY") {
    // Waiting facing shore: sitting, calm, the head keeping an eye on the
    // incoming wave over the shoulder. Sideways drag fine-tunes the takeoff
    // angle without starting the chase.
    sitTarget = 1;
    gazePitchTarget = SIT_GAZE_PITCH;
    if (input.active && input.action === "positioning") {
      chaseAngle = clamp(angleOffset(offsetX, maxAngle), -maxAngle, maxAngle);
    }
    desiredYaw = locomotion.yaw;
    bodyTargetYaw = locomotion.yaw;
    glanceTarget = amplifiedLook(0, bias, maxYaw);
  } else if (mode === "SITTING") {
    // Sitting facing the sea: relaxed rest, subtle wave watch, and (while a
    // pull-back hold builds) the weight starts shifting back.
    sitTarget = 1;
    gazePitchTarget = SIT_GAZE_PITCH;
    desiredYaw = locomotion.yaw;
    bodyTargetYaw = locomotion.yaw;
    glanceTarget = amplifiedLook(0, bias, maxYaw);
  } else if (mode === "LINEUP" || mode === "POSITIONING" || mode === "PADDLE") {
    // Prone: the zen idle / paddle poses face the sea.
    sitTarget = 0;
    gazePitchTarget = BASE_GAZE_PITCH;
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

  // --- Hold-progress / pivot pose feedback ---------------------------------
  // While a pull-back hold builds toward its threshold the weight shifts back
  // and the nose starts to lift (subtle, no UI); once the pivot commits the
  // board swings nose-high around the tail and settles as it completes.
  let pivotTarget = 0;
  if (mode === "TURNING" && !turnBack) {
    // Nose rises quickly as the pivot starts, holds through the rotation and
    // settles over the last fraction of the sweep.
    const turned = Math.abs(wrapAngle(locomotion.yaw));
    const rise = smoothstep(0.05, 0.55, turned);
    const settle = smoothstep(Math.PI - 0.6, Math.PI - 0.15, turned);
    pivotTarget = rise * (1 - settle);
  } else if (holdTime > 0 && (mode === "SITTING" || (PRONE_STATES as readonly string[]).includes(mode))) {
    const threshold = holdFrom === "prone"
      ? Math.max(params.turnHoldProne, params.sitUpHold)
      : params.turnHoldSitting;
    pivotTarget = 0.38 * smoothstep(0.04, 0.85, holdTime / Math.max(0.1, threshold));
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
    pivotTarget,
  });

  // Foot slip: the pop-up rises part way then falls back - the rider never
  // reaches standing (readable mistake, no penalty).
  let poseFinal = pose;
  if (slipTime > 0 && mode === "TAKEOFF") {
    const s = OUTCOME.slipDuration - slipTime;
    const rise = smoothstep(0, 0.35, s);
    const fall = 1 - smoothstep(0.55, OUTCOME.slipDuration, s);
    poseFinal = { ...pose, popUp: OUTCOME.slipPopPeak * rise * fall };
  }

  // Automatic pop-up settles from TAKEOFF into standing RIDING once the
  // viewpoint has risen to standing height (never during a foot slip).
  let nextRiding = prev.riding;
  if (
    mode === "TAKEOFF" &&
    slipTime <= 0 &&
    poseFinal.popUp >= RIDE.popupThreshold &&
    rideWave
  ) {
    mode = "RIDING";
    nextRiding = createRideState(t);
    nextCatch = createCatchState();
  }

  return {
    state: {
      mode,
      intent,
      locomotion,
      pose: poseFinal,
      catch: nextCatch,
      turnDisconnected,
      activeWaveId: candidate ? candidate.wave.id : null,
      rideWave,
      elapsed: prev.elapsed + step,
      riding: mode === "RIDING" ? nextRiding : null,
      encounter: null,
      lastHandledWaveId,
      chaseAngle,
      chaseTime,
      lieTime,
      turnBack,
      holdTime,
      holdFrom,
      outcome,
      outcomeTime,
      weakGlide,
      slipTime,
      outcomeWaveId,
    },
    takeoff: takeoffNow,
  };
}
