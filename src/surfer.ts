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
// sea. Drag forward paddles; a down swipe/drag sits the surfer up immediately
// (body action executes on input, no slow ramp) while the board keeps only
// its own speed/heading inertia. Holding the pull to ~turnHold (0.8 s) with
// the nose lifting commits the seated pivot turn straight out of the same
// motion - one fluid continuous prone -> pull -> sit -> pivot with no
// segmented stop. Releasing earlier leaves the surfer sitting facing the sea.
// Once triggered the pivot is uninterruptible and runs to shore; as it
// completes the surfer automatically lies back down prone facing shore
// (READY) ready to sprint. Sitting + drag forward lies back down prone. The
// chase still does NOT start on its own - a manual forward swipe starts the
// catch paddling (lie-down kick + hard paddle). The board line is automatic
// from the active board profile (recommended takeoff angle, capped); horizontal
// drag during the chase only glances the head back over the shoulder at the
// incoming wave and never turns the board. A fresh pull-down aborts the chase
// and turns back seaward to sitting.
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
  resolveState,
  wrapAngle,
  type SurferState as SurferMode,
} from "./state-machine.ts";
import {
  isProneState,
  stepChaseGesture,
  turnWaveArm,
  type ChaseGestureState,
} from "./gesture-machine.ts";
import {
  createLocomotion,
  stepLocomotion,
  strokeCadence,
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
  type RideExit,
  type RideState,
} from "./riding.ts";
import { STEERING } from "./steering.ts";
import {
  amplifiedLook,
  angleOffset,
  chaseLook,
  linearChaseGlance,
  linearLook,
  nearestApproachingPeak,
  peakHeadBias,
  seatedTurnGaze,
} from "./glance.ts";
import {
  BOARD_PROFILES as BOARD_PROFILE_TABLE,
  DEFAULT_BOARD_PROFILE as ANALYTIC_BOARD_PROFILE,
  DEFAULT_BOARD_PROFILE_ID,
  forecastWaveCondition,
  getBoardProfile,
  matchTakeoffAngle,
  waveConditionFromWave,
  type BoardProfile,
  type Params,
  type TakeoffMatch,
} from "./params.ts";

export {
  DEFAULT_BOARD_PROFILE_ID,
  forecastWaveCondition,
  getBoardProfile,
  matchTakeoffAngle,
  waveConditionFromWave,
};
export type { BoardProfile, TakeoffMatch };
import { sampleWave, waveCrestZ, waveSpeed, type Wave } from "./wave.ts";
import { rngFromSeed } from "./rng.ts";
import {
  sampleForecast,
  surfaceDriftVelocity,
  type ForecastInput,
  type SurfaceVector,
} from "./sea.ts";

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
  /** Exit reason of the most recently completed ride (telemetry only, null before the first ride). */
  lastRideExit: RideExit | null;
  /** Oncoming-wave handling (M4): push over small, turtle-roll big, wipeout chasing. */
  encounter: WaveEncounter | null;
  /** Last wave already handled so it cannot trigger twice. */
  lastHandledWaveId: string | null;
  /** Auto board-profile takeoff angle offset from straight-to-shore (rad, + right). */
  chaseAngle: number;
  /** Auto-matched takeoff cap for this board/wave (rad; diagnostic). */
  chaseAngleCap?: number;
  /** Auto-matched recommended takeoff angle for this board/wave (rad; diagnostic). */
  chaseAngleRecommended?: number;
  /** Seconds since the catch paddle started (lie-down kick + chase). */
  chaseTime: number;
  /** Seconds spent in the lie-down / kick start. */
  lieTime: number;
  /** True while an abort turn-back is rotating the board seaward. */
  turnBack: boolean;
  /**
   * Signed direction of the turn the surfer is committed to: +1 = the board
   * turns right, -1 = it turns left, 0 = no turn. The automatic turn waves
   * the arm opposite this direction (the outside arm balances the turn).
   */
  turnSign: 0 | 1 | -1;
  /** Seconds the pull-back hold has been held toward turnHold. */
  holdTime: number;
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
  /** Wind/current forecast driving the surfer; null means calm water. */
  forecast: ForecastInput | null;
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

/**
 * Chase handling defaults, derived from the active board profile's analytic
 * coefficients (length/rocker/type -> paddle effort, turn response, yaw tau,
 * shoulder bias). Editing BOARD_PROFILES changes the feel without touching
 * the chase code.
 */
export const CHASE = {
  yawTau: ANALYTIC_BOARD_PROFILE.chaseYawTau,
  maxYawRateScale: ANALYTIC_BOARD_PROFILE.chaseTurnScale,
  speedTauUp: ANALYTIC_BOARD_PROFILE.chaseSpeedTauUp,
  speedTauDown: ANALYTIC_BOARD_PROFILE.chaseSpeedTauDown,
  effort: ANALYTIC_BOARD_PROFILE.chasePaddleEffort,
} as const;

export interface BoardTakeoffProfile {
  /** Recommended takeoff angle toward the wave side, degrees off straight-to-shore. */
  recommendedTakeoffAngleDeg: number;
  /** Hard cap on the takeoff angle, degrees off straight-to-shore. */
  maxTakeoffAngleDeg: number;
}

/**
 * Board profiles carry the automatic takeoff line for the chase. The funboard
 * at the reef break recommends 15 deg toward the wave side with a 30 deg cap.
 * A later left-hander mirrors the same profile by wave side (peelDir).
 */
export const BOARD_PROFILES = {
  funboard: {
    reef: {
      recommendedTakeoffAngleDeg: 15,
      maxTakeoffAngleDeg: 30,
    },
  },
} as const;

export const DEFAULT_BOARD_PROFILE: BoardTakeoffProfile = BOARD_PROFILES.funboard.reef;

const DEG_TO_RAD = Math.PI / 180;

/** Right-hander (peelDir -1) angles right (+); left-hander (peelDir +1) mirrors left (-). */
export function waveSideSign(peelDir: number): number {
  return peelDir >= 0 ? -1 : 1;
}

/** Effective takeoff-angle cap: the profile cap, tightened by the live tune cap. */
export function takeoffAngleCap(
  params?: Params,
  profile: BoardTakeoffProfile = DEFAULT_BOARD_PROFILE,
): number {
  const profileCap = Math.max(0, profile.maxTakeoffAngleDeg) * DEG_TO_RAD;
  const paramCap = params ? Math.max(0, params.chaseAngleMax) : profileCap;
  return Math.min(profileCap, paramCap);
}

/**
 * Auto takeoff angle offset from straight-to-shore (rad, + right / wave side).
 * Swipe input never changes this line; it only drives the head look-back.
 */
export function recommendedTakeoffAngle(
  peelDir: number,
  params?: Params,
  profile: BoardTakeoffProfile = DEFAULT_BOARD_PROFILE,
): number {
  const cap = takeoffAngleCap(params, profile);
  const recommended = Math.max(0, profile.recommendedTakeoffAngleDeg) * DEG_TO_RAD;
  return waveSideSign(peelDir) * Math.min(recommended, cap);
}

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
 * Wind/current coupling for the surfer and board. The water itself moves at
 * the forecast surface drift (current + ~3% wind); the exposed body/board adds
 * leeway proportional to wind speed, scaled by how much sits above the water:
 * prone on the deck 0.55, sitting 1.0, standing (popUp) 1.55.
 */
export const SURFER_ENVIRONMENT = {
  /** Extra leeway per m/s of wind at exposure 1.0. */
  windLeeway: 0.025,
  proneExposure: 0.55,
  sitExposure: 0.45,
  standExposure: 0.55,
} as const;

export interface SurferExposure {
  readonly sit: number;
  readonly popUp: number;
}

/** 0.55 prone .. 1.0 sitting .. 1.55 standing: how much the surfer feels wind. */
export function surferExposure(pose: SurferExposure): number {
  return (
    SURFER_ENVIRONMENT.proneExposure +
    SURFER_ENVIRONMENT.sitExposure * clamp(pose.sit, 0, 1) +
    SURFER_ENVIRONMENT.standExposure * clamp(pose.popUp, 0, 1)
  );
}

/**
 * Velocity (world m/s) at which the forecast carries the surfer: surface water
 * drift plus wind leeway on the exposed surfer. Calm/absent forecast -> zero.
 */
export function surferDriftVelocity(
  forecast: ForecastInput | null | undefined,
  t: number,
  pose: SurferExposure,
): SurfaceVector {
  if (!forecast) return { x: 0, z: 0 };
  const { wind, current } = sampleForecast(forecast, t);
  const water = surfaceDriftVelocity(wind, current);
  const leeway = SURFER_ENVIRONMENT.windLeeway * surferExposure(pose);
  return {
    x: water.x + wind.x * leeway,
    z: water.z + wind.z * leeway,
  };
}

function applyEnvironment(
  locomotion: LocomotionState,
  forecast: ForecastInput | null | undefined,
  t: number,
  dt: number,
  pose: SurferExposure,
): LocomotionState {
  if (!forecast) return locomotion;
  const v = surferDriftVelocity(forecast, t, pose);
  if (!Number.isFinite(v.x) || !Number.isFinite(v.z)) return locomotion;
  if (v.x === 0 && v.z === 0) return locomotion;
  return { ...locomotion, x: locomotion.x + v.x * dt, z: locomotion.z + v.z * dt };
}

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

/** Auto-chase heading: the capped profile takeoff angle, straight off the shore line. */
export function chaseHeadingYaw(
  chaseAngle: number,
  _peelDir: number,
  params: Params,
): number {
  const cap = takeoffAngleCap(params);
  return wrapAngle(Math.PI + clamp(chaseAngle, -cap, cap));
}

export function createSurfer(forecast: ForecastInput | null = null): SurferState {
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
    lastRideExit: null,
    encounter: null,
    lastHandledWaveId: null,
    chaseAngle: 0,
    chaseTime: 0,
    lieTime: 0,
    turnBack: false,
    turnSign: 0,
    holdTime: 0,
    outcome: null,
    outcomeTime: 0,
    weakGlide: 0,
    slipTime: 0,
    outcomeWaveId: null,
    forecast,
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
    // A wave only becomes the catch candidate while its face or foam is under
    // the surfer. Open-sea swell far from the lineup must not latch a stale
    // waveId (the chase's too-early check would otherwise end a valid early
    // chase against a wave that passed long ago) and must not steer the line.
    if (sample.face <= 0.005 && sample.foam <= 0.005) continue;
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
  forecast: ForecastInput | null,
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
      lastRideExit: prev.lastRideExit,
      encounter: null,
      lastHandledWaveId: prev.lastHandledWaveId,
      chaseAngle: 0,
      chaseTime: 0,
      lieTime: 0,
      turnBack: false,
      turnSign: 0,
      holdTime: 0,
      outcome,
      outcomeTime: 0,
      weakGlide: 0,
      slipTime: 0,
      outcomeWaveId: prev.outcomeWaveId,
      forecast,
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
  forecast: ForecastInput | null,
): SurferStepResult {
  const wave = prev.rideWave ?? selectCatchCandidate(
    field,
    t,
    prev.locomotion.x,
    prev.locomotion.z,
    prev.activeWaveId,
  )?.wave ?? null;
  const sample = wave ? sampleWave(wave, prev.locomotion.x, prev.locomotion.z, t) : null;

  // After pop-up every drag direction only moves the LOOK: a horizontal drag
  // turns the look strictly proportionally to the swipe distance
  // (lookSensitivity, ~1-frame response), a vertical drag tilts it up/down
  // (owner control scheme). The board keeps its automatic ride line while
  // the body and route align to the look at the config-derived rate; a swipe
  // down (the prone sit-up / pivot sector) must never lie the rider down or
  // sit them up while standing on the wave.
  const active = input.active;
  const lookY = active ? input.dirY * input.distance : 0;
  // Standing eye line sits a little below the horizon so the board nose
  // leads the frame; pulling down looks all the way onto the deck and feet.
  const gazeTargetPitch = clamp(
    BASE_GAZE_PITCH + 0.16 + lookY * params.gazePitchRange * 1.35,
    -0.12,
    1.2,
  );
  // Lateral swipe distance in reference widths (owner steering model,
  // 2027-01-02). No dead-zone gate or subtraction: the look stays strictly
  // proportional to the swipe distance so 4-8 px micro swipes nudge the look
  // by a few degrees and double the swipe doubles the look.
  const swipePx = active ? input.dx : 0;
  const swipeWidths = active && input.refPx > 0 ? swipePx / input.refPx : 0;

  const ridePrev = prev.riding ?? createRideState(t);
  const rideResult = stepRide(ridePrev, {
    dt: step,
    t,
    x: prev.locomotion.x,
    z: prev.locomotion.z,
    yaw: prev.locomotion.yaw,
    // Live steering (owner steering model): the swipe turns the LOOK only;
    // the body and the route follow it slowly at the config-derived
    // alignment rate. Vertical drags never trim.
    gazeYaw: Math.PI,
    steerInput: active ? clamp(swipeWidths, -1, 1) : 0,
    steerWidth: swipeWidths,
    steerActive: active,
    trimInput: 0,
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
        locomotion: applyEnvironment(prev.locomotion, forecast, t, step, prev.pose),
        rideWave: null,
        catch: createCatchState(),
        riding: null,
        lastRideExit: rideResult.exit ?? "wave-done",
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
        turnSign: 0,
        holdTime: 0,
        // A down drag still held when the ride ends was part of the riding
        // camera gesture; consume it so it cannot sit the prone rider up.
        turnDisconnected: input.action === "turn" ? true : turnDisconnected,
      },
      takeoff: false,
    };
  }

  const assist: AssistDrive = {
    targetSpeed: ride.targetSpeed,
    desiredYaw: ride.targetYaw,
    // Riding braces the arms (no paddle cycle): the arm cadence command is 0
    // (AGENTS.md "Camera/arm decoupling + gimbal"). The board's inertia never
    // drives the arms either way.
    armRate: 0,
    // Tail/whitewater grip loss reduces steering authority smoothly; the
    // pocket keeps the full proven turn rate.
    maxYawRate:
      params.turnRate *
      RIDE.maxYawRateScale *
      clamp(Number.isFinite(ride.zoneControl) ? ride.zoneControl : 1, 0.35, 1),
    effort: 0.06,
    speedTauUp: RIDE.accelTau,
    // A deep over-turn carve scrubs speed hard (readable stall before the
    // kick-out confirms), otherwise the normal glide decel applies.
    speedTauDown: Math.max(0.45, RIDE.decelTau * (1 - 0.65 * ride.overturnCue)),
    yawTau: RIDE.yawTau,
    // Hard bound on the heading change in ONE step (owner steering model):
    // the body/route may only ever turn at the config-derived alignment
    // rate, so a huge swipe or a frame-time spike can never snap the board.
    maxYawStep: ride.steering.alignRate * STEERING.maxStepDt,
  };
  const rawLocomotion = stepLocomotion(prev.locomotion, {
    intent,
    mode: "RIDING",
    dt: step,
    params,
    waveDrive: null,
    assist,
  });
  const environmentLocomotion = applyEnvironment(rawLocomotion, forecast, t, step, prev.pose);
  // Apply the peel-relative binding correction along the peel axis (world x).
  // It is computed in the wave frame, capped in speed and zero on cutback /
  // kick-out, so turns and exits keep their exact trajectories.
  const bindingDelta = Number.isFinite(ride.bindingDelta) ? ride.bindingDelta : 0;
  const locomotion =
    bindingDelta !== 0
      ? { ...environmentLocomotion, x: environmentLocomotion.x + (wave.peelDir >= 0 ? 1 : -1) * bindingDelta }
      : environmentLocomotion;

  const pose = stepPose(prev.pose, {
    dt: step,
    mode: "RIDING",
    catchPhase: "none",
    boardYaw: locomotion.yaw,
    // Owner steering model: the LOOK leads (it is what the player aimed),
    // the BODY follows the route that tracks the look slowly, and the board
    // follows the body by inertia. Gaze leads, body leads board.
    desiredYaw: ride.lookYaw,
    bodyTargetYaw: ride.bodyTargetYaw,
    // The body may only ever turn at the board+wave derived alignment rate:
    // no swipe and no frame spike can snap the torso round.
    maxBodyRate: ride.steering.alignRate,
    yawRate: locomotion.yawRate,
    speed: locomotion.speed,
    acceleration: locomotion.acceleration,
    effort: locomotion.effort,
    maxTurnRate: params.turnRate,
    // Arm stroke phase follows the input cadence command (riding: 0 — arms
    // brace, they never stroke with the board's inertia).
    strokeRate: locomotion.armRate,
    gazePitchTarget: gazeTargetPitch,
    trimTarget: 0,
    // The standing look is a HEAD/CAMERA offset on top of the base gaze: the
    // camera pans where the player looks, while the body and the route only
    // follow it slowly (the alignment rate). It never reaches the body chain.
    glanceTarget: ride.lookOffset,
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
      lastRideExit: prev.lastRideExit,
      encounter: null,
      lastHandledWaveId: prev.lastHandledWaveId,
      chaseAngle: 0,
      chaseTime: 0,
      lieTime: 0,
      turnBack: false,
      turnSign: 0,
      outcome: prev.outcome,
      outcomeTime: prev.outcomeTime,
      weakGlide: 0,
      slipTime: 0,
      outcomeWaveId: prev.outcomeWaveId,
      holdTime: 0,
      forecast,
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
  forecast: ForecastInput | null,
): SurferStepResult {
  const elapsed = enc.elapsed + step;
  const duration = Math.max(0.1, enc.duration);
  const k = clamp(elapsed / duration, 0, 1);
  const ease = k * k * (3 - 2 * k);
  // Forecast wind/current carries the whole encounter path. Shifting both
  // endpoints each step accumulates drift without altering the wave push.
  const drift = surferDriftVelocity(forecast, t, prev.pose);
  const driftX = drift.x * step;
  const driftZ = drift.z * step;
  const shifted: WaveEncounter = {
    ...enc,
    startX: enc.startX + driftX,
    startZ: enc.startZ + driftZ,
    endX: enc.endX + driftX,
    endZ: enc.endZ + driftZ,
  };
  const x = shifted.startX + (shifted.endX - shifted.startX) * ease;
  const z = shifted.startZ + (shifted.endZ - shifted.startZ) * ease;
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
    armRate: 0,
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
    strokeRate: 0,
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
        lastRideExit: prev.lastRideExit,
        encounter: { ...shifted, elapsed },
        lastHandledWaveId: enc.waveId,
        chaseAngle: 0,
        chaseTime: 0,
        lieTime: 0,
        turnBack: false,
        turnSign: 0,
        holdTime: 0,
        outcome: prev.outcome,
        outcomeTime: prev.outcomeTime,
        weakGlide: 0,
        slipTime: 0,
        outcomeWaveId: prev.outcomeWaveId,
        forecast,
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
      lastRideExit: prev.lastRideExit,
      encounter: null,
      lastHandledWaveId: enc.waveId,
      chaseAngle: 0,
      chaseTime: 0,
      lieTime: 0,
      turnBack: false,
      turnSign: 0,
      holdTime: 0,
      outcome: enc.kind === "wipeout" ? "wipeout" : prev.outcome,
      outcomeTime: enc.kind === "wipeout" ? 0 : prev.outcomeTime,
      weakGlide: 0,
      slipTime: 0,
      outcomeWaveId: prev.outcomeWaveId,
      forecast,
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
  forecast: ForecastInput | null,
): SurferStepResult {
  const turtle = hit.kind === "turtle-roll";
  const wipeout = hit.kind === "wipeout";
  const x = prev.locomotion.x;
  const z = prev.locomotion.z;
  const foamBoost = 1 + 0.35 * clamp(hit.sample.foam, 0, 1);
  const push = (wipeout
    ? Math.max(0, hit.wave.height * Math.max(0, params.wipeoutPush)) // gentle: no penalty
    : turtle
      ? clamp(hit.wave.height * 1.35, 0.9, 2.8)
      : clamp(hit.wave.height * 0.55, 0.15, 0.95)) * foamBoost;
  const encounter: WaveEncounter = {
    waveId: hit.wave.id,
    kind: hit.kind,
    elapsed: 0,
    duration: wipeout
      ? Math.max(0.1, params.wipeoutDuration)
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
    turnSign: 0,
    holdTime: 0,
  };
  return stepEncounter(base, input, step, t, params, intent, turnDisconnected, encounter, forecast);
}

export function stepSurfer(
  prev: SurferState,
  input: DragFrame,
  dt: number,
  t: number,
  field: WaveFieldLike | null,
  params: Params,
  forecastOverride?: ForecastInput | null,
): SurferStepResult {
  const step = Math.max(0, dt);
  if (step <= 0) return { state: prev, takeoff: false };
  const forecast = forecastOverride !== undefined ? forecastOverride : prev.forecast;

  const intent = stepIntent(prev.intent, input, step);

  // Turn disconnect edge: a completed pull consumes the gesture until the
  // pointer leaves the down sector (release or fresh up/diagonal drag).
  let turnDisconnected = input.action === "turn" ? prev.turnDisconnected : false;

  // Automatic oncoming-wave handling owns the board until it finishes.
  if (
    (prev.mode === "PUSH_OVER" || prev.mode === "TURTLE_ROLL" || prev.mode === "WIPEOUT") &&
    prev.encounter
  ) {
    return stepEncounter(prev, input, step, t, params, intent, turnDisconnected, prev.encounter, forecast);
  }

  if (prev.mode === "RIDING") {
    return stepRidingSurfer(prev, input, step, t, field, params, intent, turnDisconnected, forecast);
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
      return beginEncounter(prev, input, step, t, params, intent, turnDisconnected, hit, forecast);
    }
  }

  // --- Resolve the surface state for this step -----------------------------
  let mode: SurferMode = prev.mode;
  let turnBack = prev.turnBack;
  let turnSign = prev.turnSign ?? 0;
  let chaseAngle = prev.chaseAngle;
  let chaseTime = prev.chaseTime;
  let lieTime = prev.lieTime;
  let holdTime = prev.holdTime;
  let outcome = prev.outcome;
  let outcomeTime = prev.outcomeTime;
  let weakGlide = prev.weakGlide;
  let slipTime = prev.slipTime;
  let outcomeWaveId = prev.outcomeWaveId;
  let lastHandledWaveId = prev.lastHandledWaveId;

  // --- Chase gesture machine (owner control scheme) -------------------------
  // One continuous drag resolves into the owner's intuitive gestures
  // (AGENTS.md, "Intuitive controls principle"):
  //   pull down              -> sit the prone surfer up, on the input frame
  //   pull down held 0.8 s  -> the continuous automatic turn (then auto-prone)
  //   swipe up               -> sit -> prone; prone facing shore -> sprint chase
  //   left/right in the chase-> head look + takeoff angle only (never steering)
  //   pull down when locked in-> abandon: turn back to the sea
  // The machine owns the hold threshold, the gesture consumption and the
  // direction of the turn; it also reports the arm that waves during the
  // turn (always the arm opposite the turn).
  const gestureState: ChaseGestureState = {
    gesture: "idle",
    holdTime: prev.holdTime,
    spent: prev.turnDisconnected,
  };
  const gesture = stepChaseGesture(gestureState, {
      mode: prev.mode,
      action: input.action,
      active: input.active,
      dt: step,
      hold: params.turnHold,
      yaw: prev.locomotion.yaw,
      // Once the pop-up has started (TAKEOFF) a down swipe belongs to the
      // camera look gesture, never to the prone sit-up/pivot.
      popUp: prev.mode === "TAKEOFF",
    },
  );
  turnDisconnected = gesture.state.spent;
  holdTime = gesture.state.holdTime;

  if (gesture.sitUp) {
    // The down swipe sits the surfer up immediately (the body action executes
    // on input; only the board carries speed/heading inertia).
    mode = "SITTING";
  }
  if (gesture.turn === "shoreward") {
    // The committed pivot: a continuous automatic turn toward shore that runs
    // to completion on its own (uninterruptible) and always completes into
    // the automatic prone lie-down (READY).
    mode = "TURNING";
    turnBack = false;
    turnSign = gesture.turnSign;
    chaseAngle = 0;
    chaseTime = 0;
    lieTime = 0;
    // A fresh turn is a fresh attempt: the previous outcome is done.
    outcome = null;
    outcomeTime = 0;
    outcomeWaveId = null;
  } else if (gesture.turn === "seaward") {
    // A fresh pull-down while facing shore (waiting in READY or during the
    // catch paddle) aborts the shoreward line: turn back seaward with the
    // same orchestrator-owned abort path, consume the gesture, and settle
    // SITTING facing the sea. The consumed pull keeps READY waiting until
    // released so the same gesture never re-triggers.
    mode = "TURNING";
    turnBack = true;
    turnSign = gesture.turnSign;
    chaseAngle = 0;
    chaseTime = 0;
    lieTime = 0;
    outcome = null;
    outcomeTime = 0;
    weakGlide = 0;
    slipTime = 0;
    outcomeWaveId = null;
  }

  if (mode === "TURNING") {
    // Uninterruptible: once triggered (or an explicit turn-back begins), the
    // pivot always completes fully regardless of held, released or changed input.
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
      baseCatch = createCatchState();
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

  // Board profile coefficients drive the chase handling feel; the takeoff
  // line itself is the capped recommended profile angle (auto, never swiped).
  const boardProfile: BoardProfile = ANALYTIC_BOARD_PROFILE;
  const matchedCap = takeoffAngleCap(params);
  const recommendedAngle = Math.abs(recommendedTakeoffAngle(params.peelDir, params));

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

  // The chase takeoff line is automatic from the board profile (never from a
  // manual swipe); apply it before locomotion/pose so board heading stays on
  // the capped profile angle while horizontal drag only drives the glance.
  const chasePeelDir = candidate ? candidate.wave.peelDir : params.peelDir >= 0 ? 1 : -1;
  if (mode === "READY" || mode === "LIE_DOWN" || mode === "CHASE") {
    chaseAngle = recommendedTakeoffAngle(chasePeelDir, params);
  }

  // --- Locomotion ----------------------------------------------------------
  let locomotion: LocomotionState;
  if (mode === "LIE_DOWN" || mode === "CHASE") {
    const chaseSpeed =
      Math.max(0.2, params.paddleSpeed * Math.max(0.2, params.chaseEffort)) *
      boardProfile.chaseSpeedScale;
    let targetSpeed = chaseSpeed;
    let effort: number = boardProfile.chasePaddleEffort;
    if (mode === "LIE_DOWN") {
      const progress = clamp(lieTime / LIE_DOWN_DURATION, 0, 1);
      const pulse = kickPulse(lieTime);
      targetSpeed = chaseSpeed * (0.34 + 0.38 * progress + 0.42 * pulse);
      effort = 0.05 + 0.1 * pulse;
    }
    const assist: AssistDrive = {
      targetSpeed,
      desiredYaw: chaseHeadingYaw(chaseAngle, chasePeelDir, params),
      maxYawRate: params.turnRate * boardProfile.chaseTurnScale,
      effort,
      speedTauUp: boardProfile.chaseSpeedTauUp,
      speedTauDown: boardProfile.chaseSpeedTauDown,
      yawTau: boardProfile.chaseYawTau,
      // Arm cadence command (AGENTS.md "Camera/arm decoupling + gimbal"): the
      // chase is a hard paddle at full input cadence; the lie-down only kicks
      // feet (arms rest). Prescribed cadence — never board-speed derived.
      armRate: mode === "CHASE" ? strokeCadence(1) : 0,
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
    // Arm-first input chain: the raw drag drives the ARM stroke immediately;
    // the stroke's thrust reaches the board through the movement layer's
    // transport delay + low-pass integration (src/movement.ts).
    locomotion = stepLocomotion(prev.locomotion, {
      intent,
      mode,
      dt: step,
      params,
      waveDrive,
      armThrottle: input.active ? input.distance : 0,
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
      turnSign = 0;
      chaseAngle = 0;
      chaseTime = 0;
      lieTime = 0;
      holdTime = 0;
    } else if (mode === "TURNING") {
      mode = "READY";
      turnSign = 0;
      lieTime = 0;
      chaseTime = 0;
      holdTime = 0;
      chaseAngle = clamp(chaseAngle, -matchedCap, matchedCap);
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

  // Forecast wind/current carries the board once the step's own locomotion
  // is resolved. Encounter hand-offs keep this in stepEncounter instead so a
  // transition step never double-counts the drift.
  const driftedLocomotion = applyEnvironment(locomotion, forecast, t, step, prev.pose);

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
          turnSign: 0,
          holdTime: 0,
          outcome: null,
          outcomeTime: 0,
          weakGlide: 0,
          slipTime: 0,
          outcomeWaveId: null,
          lastHandledWaveId,
        };
        return beginEncounter(base, input, step, t, params, intent, turnDisconnected, hit, forecast);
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
          return endChaseInPlace(prev, step, intent, driftedLocomotion, prev.pose, turnDisconnected, "too-early", forecast);
        }
      }
    }
    // Nothing came at all: ease off right where the chase stands (no auto
    // return; the player paddles back manually).
    if (chaseTime >= Math.max(0.5, params.chaseMaxTime)) {
      return endChaseInPlace(prev, step, intent, driftedLocomotion, prev.pose, turnDisconnected, "too-early", forecast);
    }
  }
  locomotion = driftedLocomotion;

  // --- Pose targets (gaze/body/posture; board yaw is never touched here) ----
  const waves = field ? field.activeWavesAt(t) : [];
  const peak = field ? nearestApproachingPeak(waves, locomotion.x, locomotion.z, t, 90) : null;
  const bias = peak ? peakHeadBias(peak, locomotion.x, locomotion.z, locomotion.yaw, params) : 0;
  const offsetX = intent.offsetX;
  const maxYaw = Math.max(0.05, params.glanceMaxYaw);
  // Swipe scales within the auto-matched cap (never params alone, never
  // lateral): a full drag reaches the cap, a typical mid swipe lands near the
  // recommended ~15 deg line for the default 7'8 funboard + reef forecast.
  const maxAngle = matchedCap;

  let desiredYaw = locomotion.yaw;
  let bodyTargetYaw: number | undefined;
  let glanceTarget = 0;
  let gazePitchTarget = BASE_GAZE_PITCH;
  let sitTarget = 0;
  let kickTarget = 0;

  if (mode === "TURNING" && !turnBack) {
    sitTarget = 1;
    gazePitchTarget = SIT_GAZE_PITCH;
    // The takeoff line is automatic from the board profile; left/right drag
    // during the pull only drives the look-back glance.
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
    // The pivot has completed into shoreward READY: the surfer auto-lies
    // prone out of the seated turn (no separate stop in a seated wait) and
    // waits flat on the board, ready to sprint. A forward drag still starts
    // the catch paddling; sideways drag is head look-back only here too and
    // never changes the automatic takeoff line.
    sitTarget = 0;
    gazePitchTarget = BASE_GAZE_PITCH;
    desiredYaw = locomotion.yaw;
    bodyTargetYaw = locomotion.yaw;
    const lookBackDrag = input.active && input.action !== "turn";
    glanceTarget = lookBackDrag
      ? chaseLook(offsetX, bias, maxYaw, maxAngle).glance
      : amplifiedLook(0, bias, maxYaw);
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
    const activeDrag = input.active && input.action !== "turn";
    if (activeDrag && mode === "CHASE") {
      // CHASE look-back (owner 2027-01-02): head look ONLY, strictly linear in
      // the raw swipe distance (lookSensitivity rad per reference width, no
      // dead zone, no ease curve, no intent lag) and micro-adjustable. The
      // board-angle channel is never touched: the takeoff line stays on
      // profile. The subtle automatic peak bias is kept and fades toward the
      // cap so it never pulls a committed look-back off the wave.
      const lookWidths = input.refPx > 0 ? input.dx / input.refPx : 0;
      glanceTarget = linearChaseGlance(lookWidths, bias, params.lookSensitivity, maxYaw);
    } else if (activeDrag) {
      // LIE_DOWN (prone kick start, out of the CHASE scope): unchanged glance.
      const cl = chaseLook(offsetX, bias, maxYaw, maxAngle);
      glanceTarget = cl.glance;
    } else {
      // Release / consumed pull: the board keeps its automatic profile line,
      // the gaze eases back forward along it with only the subtle peak bias.
      glanceTarget = amplifiedLook(0, bias, maxYaw);
    }
    desiredYaw = chaseHeadingYaw(chaseAngle, chasePeelDir, params);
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
    // TAKEOFF look (owner 2027-01-02): horizontal drag turns the camera look
    // linearly with the same lookSensitivity and standing look range as
    // RIDING (no dead zone, micro-adjustable). Head/camera only: the board
    // heading and body stay untouched during the pop-up.
    const lookWidths = input.active && input.refPx > 0 ? input.dx / input.refPx : 0;
    glanceTarget = linearLook(lookWidths, params.lookSensitivity, STEERING.lookMax);
  }

  // --- Hold-progress / pivot pose feedback ---------------------------------
  // While a pull-back hold builds toward its threshold the weight shifts back
  // and the nose starts to lift (subtle, no UI); once the pivot commits the
  // board swings nose-high around the tail and settles as it completes.
  // Anticipation ramp: during the held pull the surfer visibly prepares the
  // turn (nose lifts, weight shifts back) with progress that tracks
  // holdTime / turnHold; releasing before the threshold eases it back. At the
  // trigger the blend carries across (same baseline) into the pivot, rises to
  // full lift through the rotation and settles as READY auto-lies prone.
  const HOLD_PIVOT_RAMP = 0.55;
  let pivotTarget = 0;
  if (mode === "TURNING" && !turnBack) {
    const turned = Math.abs(wrapAngle(locomotion.yaw));
    const rise = smoothstep(0.05, 0.55, turned);
    const settle = smoothstep(Math.PI - 0.6, Math.PI - 0.15, turned);
    pivotTarget = (HOLD_PIVOT_RAMP + (1 - HOLD_PIVOT_RAMP) * rise) * (1 - settle);
  } else if (holdTime > 0 && (mode === "SITTING" || isProneState(mode))) {
    const progress = clamp(holdTime / Math.max(0.1, params.turnHold), 0, 1);
    pivotTarget = HOLD_PIVOT_RAMP * smoothstep(0, 1, progress);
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
    // Arm stroke phase follows the input cadence command (manual paddle:
    // strokeCadence(throttle); auto-chase: prescribed; else 0). Never the
    // board's speed or inertia.
    strokeRate: locomotion.armRate,
    gazePitchTarget,
    trimTarget: 0,
    glanceTarget,
    ...(bodyTargetYaw !== undefined ? { bodyTargetYaw } : {}),
    sitTarget,
    kickTarget,
    pivotTarget,
    waveArmTarget: mode === "TURNING" ? 1 : 0,
    waveArmSide: mode === "TURNING" ? turnWaveArm(turnSign) : 0,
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
      lastRideExit: prev.lastRideExit,
      encounter: null,
      lastHandledWaveId,
      chaseAngle,
      chaseAngleCap: maxAngle,
      chaseAngleRecommended: recommendedAngle,
      chaseTime,
      lieTime,
      turnBack,
      turnSign: mode === "TURNING" ? turnSign : 0,
      holdTime,
      outcome,
      outcomeTime,
      weakGlide,
      slipTime,
      outcomeWaveId,
      forecast,
    },
    takeoff: takeoffNow,
  };
}
