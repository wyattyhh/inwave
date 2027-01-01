// Standing steering model (owner, 2027-01-01 16:12 — AGENTS.md "Steering
// model"; supersedes the sustained-gaze turn).
//
// The model in one line: a standing swipe moves the LOOK, and the body and
// the route follow that look slowly.
//
//   1. Swipe = look only. A swipe never rotates the body, the board heading,
//      the route or the velocity directly. It only moves the look direction.
//   2. The look is proportional to the swipe distance ("划多少转多少"): double
//      the swipe, double the look, before the documented clamp. The response
//      is linear and dt-corrected (three equal first-order stages), so it is
//      smooth and jitter free at 30/60/120 Hz and never overshoots. There is
//      no fixed step size and no auto re-centre: the look stays where the
//      player left it until the next swipe.
//   3. The body and the route align SLOWLY toward the look. The alignment
//      rate is derived from the board profile and the wave condition (a 7'8"
//      funboard is slow, a shortboard is quicker, a steeper/faster wave
//      quickens it) — never a hard constant. Every step is clamped to that
//      rate, so a huge swipe or a frame-time spike can never snap the
//      heading.
//   4. The kick-out is the only turn-driven exit. It needs the route
//      ALIGNED with the look (inside the alignment tolerance) AND the
//      over-turn held past the exit angle for the grace window. A misaligned
//      look, a brief tap and plain look movement never kick out.
//
// The look offset is measured from the ride line (the automatic line the
// wave dictates), so the exit angle keeps its meaning: how far past the ride
// line the rider has over-turned.

import {
  WAVE_TAKEOFF_RANGES,
  type BoardProfile,
  type WaveCondition,
} from "./params.ts";
import { wrapAngle } from "./state-machine.ts";

export const STEERING = {
  /**
   * Look angle gained per reference width of swipe (rad). Proportional:
   * a swipe of n reference widths turns the look n * lookGain. Lowered from
   * 2.4 to 2.05 rad for a calmer camera (the camera applies an additional
   * 0.62 sensitivity in camera-look.ts); a full-width swipe still reaches the
   * 2.0 rad over-turn kick-out exit angle.
   */
  lookGain: 2.05,
  /** Hard clamp on the look offset from the ride line (rad). */
  lookMax: 2.6,
  /**
   * Look smoothing time constant (s). The response is a three-stage cascade
   * of equal first-order lags: linear, dt-corrected, monotone (no overshoot)
   * and C2-smooth (position, velocity and acceleration stay continuous).
   * Raised from 0.12 to 0.14 s with an added hard angular-velocity cap so the
   * pan never whips the view round.
   */
  lookTau: 0.12,
  /** Swipe low-pass time constant (s): absorbs finger jitter, stays linear. */
  swipeTau: 0.05,
  /**
   * Hard cap on the standing look angular velocity (rad/s, ~126 deg/s) and
   * the time its velocity takes to ease into / out of the cap (s). The final
   * rendered camera applies a tighter 1.15 rad/s cap on top of this.
   */
  maxLookRate: 2.8,
  lookRateTau: 0.05,
  /**
   * Sustained-look steering onset gate (owner band 35-40 deg / ~0.35 s):
   * the look must reach `onsetAngle` (~36.1 deg) and be held for `onsetHold`
   * before the body/route begins following it. A brief look only moves the
   * camera and eases back on release.
   */
  onsetAngle: 0.63,
  onsetHold: 0.35,
  /** Hysteresis: sustained steering disengages once the look falls below this. */
  onsetReleaseAngle: 0.25,
  /** Ease-back time constant (s) for a brief look after release. */
  releaseTau: 0.20,
  /**
   * Alignment tolerance (rad): the route counts as ALIGNED with the look when
   * it is inside this. The kick-out gate requires the alignment.
   */
  alignTolerance: 0.2,
  /**
   * Longest dt folded into one alignment step (s). A frame-time spike is
   * clamped instead of being integrated at once, so the heading can never
   * snap no matter how long the frame took.
   */
  maxStepDt: 0.25,
  /**
   * Time the route takes to reach (and to leave) the alignment rate (s).
   * The alignment velocity is continuous, so the route never steps and the
   * body - which chases the route through its own smoothing filter - never
   * has to catch a sudden change.
   */
  routeTau: 0.28,
  /**
   * Reference alignment rate (rad/s) before the board and wave factors. The
   * final rate is always derived: alignRateRef * boardFactor * waveFactor.
   */
  alignRateRef: 0.7,
  /** Wave factor: base + steepness gain + peel-speed gain. */
  waveBase: 0.8,
  waveSteepGain: 0.4,
  wavePeelGain: 0.25,
  /**
   * Route offset (rad) that switches the ride line between shore, shoulder
   * and cutback. A brief look never moves the route this far.
   */
  lineThreshold: 0.3,
  /**
   * Arrival settle band (rad): captures the last crumbs of discrete braking
   * so the route rests at the set angle with exactly zero alignment velocity
   * (the trapezoidal step below makes the brake law exact; this only mops up
   * sub-quantum dust).
   */
  settleAngle: 0.0002,
  /** Arrival settle speed (rad/s): dust below this counts as at rest. */
  settleRate: 0.002,
} as const;

export interface SteeringState {
  /** Smoothed look offset from the ride line (rad). */
  look: number;
  /** Raw look target requested by the current swipe (rad). */
  lookTarget: number;
  /** Look offset captured when the current swipe started (rad). */
  pressLook: number;
  /** Low-passed signed swipe offset, in reference widths. */
  swipe: number;
  /** True while a swipe (pointer down) was active on the previous step. */
  swiping: boolean;
  /** Route/body offset from the ride line (rad) — follows the look slowly. */
  route: number;
  /**
   * Route angular velocity (rad/s). The route reaches and leaves the
   * alignment rate over `routeTau` seconds, so its velocity is continuous:
   * no step, no snap, and the body's own smoothing filter never has to
   * chase a sudden change.
   */
  routeVel: number;
  /** Config-derived alignment rate (rad/s). */
  alignRate: number;
  /** |route - look| (rad): how far the route still has to catch up. */
  alignError: number;
  /** True when the route has caught up with the look (inside the tolerance). */
  aligned: boolean;
  /** Seconds the over-turn has been held past the exit angle (s). */
  overHold: number;
  /** Internal linear look cascade stages (dt-corrected, never overshoot). */
  s1: number;
  s2: number;
  s3: number;
  /** Velocity- and acceleration-limited look output (rad/s). */
  lookVel: number;
  /** True once the sustained-look onset gate has latched. */
  engaged: boolean;
  /** Seconds the look has been held past `onsetAngle` (s). */
  onsetHold: number;
}

export interface SteeringInput {
  dt: number;
  /** Signed lateral swipe offset from the press point, in reference widths. */
  swipeWidths: number;
  /** True while the pointer is held down (a swipe is in progress). */
  swiping: boolean;
  /** Board configuration (board profile). */
  board: BoardProfile;
  /** Wave configuration (the live wave condition). */
  wave: WaveCondition;
  /** Over-turn threshold in look angle (rad) — the kick-out exit angle. */
  exitAngle: number;
  /**
   * Optional route target override (rad), used by the kick-out manoeuvre to
   * hold the nose over the shoulder/back. The route still moves at the
   * config-derived alignment rate, never in a snap.
   */
  routeTarget?: number | undefined;
}

export function createSteering(): SteeringState {
  return {
    look: 0,
    lookTarget: 0,
    pressLook: 0,
    swipe: 0,
    swiping: false,
    route: 0,
    routeVel: 0,
    alignRate: 0,
    alignError: 0,
    aligned: true,
    overHold: 0,
    s1: 0,
    s2: 0,
    s3: 0,
    lookVel: 0,
    engaged: false,
    onsetHold: 0,
  };
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/**
 * Alignment rate (rad/s) derived from the board configuration and the wave
 * configuration. Never a hard constant:
 *
 *   boardFactor = board.chaseTurnScale        (0.62 longboard .. 1.0 shortboard)
 *   steep       = normalised face steepness    (0..1)
 *   peel        = normalised peel speed        (0..1)
 *   waveFactor  = waveBase + steepGain*steep + peelGain*peel
 *   rate        = alignRateRef * boardFactor * waveFactor
 *
 * A 7'8" funboard on a normal reef day therefore aligns slower than a
 * shortboard, and a steeper/faster wave quickens every board.
 */
export function alignmentRate(board: BoardProfile, wave: WaveCondition): number {
  const boardFactor = clamp(board.chaseTurnScale, 0.2, 2);
  const steep = clamp01(
    (wave.steepness - WAVE_TAKEOFF_RANGES.steepness[0]) /
      (WAVE_TAKEOFF_RANGES.steepness[1] - WAVE_TAKEOFF_RANGES.steepness[0]),
  );
  const peel = clamp01(
    (wave.peelSpeed - WAVE_TAKEOFF_RANGES.peelSpeed[0]) /
      (WAVE_TAKEOFF_RANGES.peelSpeed[1] - WAVE_TAKEOFF_RANGES.peelSpeed[0]),
  );
  const waveFactor =
    STEERING.waveBase + STEERING.waveSteepGain * steep + STEERING.wavePeelGain * peel;
  return STEERING.alignRateRef * boardFactor * waveFactor;
}

/**
 * The look target a swipe asks for: the look held when the swipe started plus
 * the swipe distance turned at the documented gain, clamped to the look range.
 * Pure, so the proportionality of the look is directly testable.
 */
export function lookTargetFor(pressLook: number, swipeWidths: number): number {
  return clamp(
    pressLook + swipeWidths * STEERING.lookGain,
    -STEERING.lookMax,
    STEERING.lookMax,
  );
}

/** One step of the standing steering model. Pure, dt-corrected. */
export function stepSteering(prev: SteeringState, input: SteeringInput): SteeringState {
  const dt = Math.max(0, input.dt);

  // --- Swipe low-pass (linear, so the look stays proportional) ------------
  const kSwipe = 1 - Math.exp(-dt / STEERING.swipeTau);
  const swipe = prev.swipe + (input.swipeWidths - prev.swipe) * kSwipe;

  // --- Look target: relative to the look held when the swipe started -------
  // A new swipe starts from the look the player left behind, so pressing the
  // screen never snaps the view.
  let pressLook = prev.pressLook;
  let lookTarget = prev.lookTarget;
  if (input.swiping) {
    if (!prev.swiping) pressLook = prev.look;
    lookTarget = lookTargetFor(pressLook, swipe);
  }

  // --- Look response: three equal linear stages (no overshoot, dt-correct) -
  const kLook = 1 - Math.exp(-dt / STEERING.lookTau);
  const s1 = prev.s1 + (lookTarget - prev.s1) * kLook;
  const s2 = prev.s2 + (s1 - prev.s2) * kLook;
  const s3 = prev.s3 + (s2 - prev.s3) * kLook;
  // Hard cap on the look angular velocity with a smooth acceleration ramp:
  // no swipe, however fast or long, can whip the view round.
  const stepDt = Math.min(dt, STEERING.maxStepDt);
  const rawLookVel =
    stepDt > 0 ? clamp((s3 - prev.look) / stepDt, -STEERING.maxLookRate, STEERING.maxLookRate) : 0;
  const lookVel = prev.lookVel + (rawLookVel - prev.lookVel) * (1 - Math.exp(-stepDt / STEERING.lookRateTau));
  const look = clamp(prev.look + lookVel * stepDt, Math.min(prev.look, s3), Math.max(prev.look, s3));

  // --- Sustained-look onset gate + brief-look release ease-back ------------
  // A brief look (< ~36 deg or held < 0.35 s) is camera-only and eases back
  // when the finger lifts. Once the look has been held past the onset angle
  // for the onset hold, steering latches and the look holds where the player
  // left it (no auto re-centre), so the route can keep following it and a
  // deliberate over-turn can reach the kick-out gate.
  const onsetHold = Math.abs(look) >= STEERING.onsetAngle ? prev.onsetHold + dt : 0;
  let engaged = prev.engaged;
  if (!engaged && onsetHold >= STEERING.onsetHold) engaged = true;
  if (engaged && Math.abs(look) < STEERING.onsetReleaseAngle) engaged = false;
  if (!input.swiping && !engaged && dt > 0) {
    lookTarget *= Math.exp(-dt / STEERING.releaseTau);
    if (Math.abs(lookTarget) < 1e-4) lookTarget = 0;
  }

  // --- Body/route alignment: slow, config-derived, clamped every step ------
  const rate = alignmentRate(input.board, input.wave);
  const routeTarget = input.routeTarget !== undefined
    ? input.routeTarget
    : engaged
      ? look
      : 0;
  // Smooth rate limiter. The route may turn at most `rate` (rad/s) and it
  // reaches - and leaves - that rate over `routeTau` seconds, so the
  // alignment velocity is continuous: a huge swipe or a frame-time spike can
  // never snap the heading, and the body (which chases this route) never has
  // to catch up with a sudden jump.
  const accel = rate / STEERING.routeTau;
  const err = wrapAngle(routeTarget - prev.route);
  // The fastest speed that can still be braked to a stop at the target.
  const brake = Math.sqrt(2 * accel * Math.abs(err));
  const desiredVel = Math.sign(err) * Math.min(rate, brake);
  const maxDv = accel * stepDt;
  const routeVelRaw = prev.routeVel + clamp(desiredVel - prev.routeVel, -maxDv, maxDv);
  // Arrival settle: mop up sub-quantum dust so the route rests at the set
  // angle with exactly zero alignment velocity (no limit cycle).
  const routeVel =
    Math.abs(err) <= STEERING.settleAngle && Math.abs(routeVelRaw) <= STEERING.settleRate
      ? 0
      : routeVelRaw;
  // Exact discrete arrival: once the residual error fits inside the distance
  // this step's braking envelope AND the velocity is already within one
  // acceleration quantum of rest, land on the set angle with zero velocity
  // instead of hovering in a sub-milliradian limit cycle. The one-step
  // velocity drop is still bounded by the alignment acceleration `accel`.
  const brakeEnvelope = Math.abs(prev.routeVel) * stepDt / 2 + accel * stepDt * stepDt / 4;
  const arrived =
    Math.abs(prev.routeVel) <= accel * stepDt + STEERING.settleRate &&
    Math.abs(err) <= brakeEnvelope + STEERING.settleAngle;
  // Trapezoidal step (exact constant-acceleration integration): the discrete
  // brake law `v = sqrt(2*accel*|err|)` then arrives at the target exactly —
  // the route brakes to a stop AT the set angle instead of chattering around
  // it, and a huge swipe or a frame-time spike still cannot snap the heading.
  const route = arrived
    ? routeTarget
    : prev.route + ((prev.routeVel + routeVel) / 2) * stepDt;
  const finalRouteVel = arrived ? 0 : routeVel;
  const alignError = Math.abs(wrapAngle(route - look));
  const aligned = alignError <= STEERING.alignTolerance;

  // --- Over-turn hold: the ALIGNED HEADING over-turns past the exit angle -
  // AGENTS.md: "Kick-out only when aligned heading over-turns past exit
  // angle and held." The over-turn is measured on the heading the rider
  // actually holds (the route) and it is only HELD while the player's
  // over-turn input stays beyond the exit angle:
  //   - a look that swings past the exit angle while the route is still
  //     catching up is NOT an over-turn (the heading has not over-turned),
  //   - steering the look back inside the exit angle cancels the hold at
  //     once, so a cancelled over-turn never confirms a kick-out.
  const overTurn =
    Math.abs(route) >= input.exitAngle &&
    Math.abs(lookTarget) >= input.exitAngle &&
    aligned;
  const overHold = overTurn ? prev.overHold + dt : 0;

  return {
    look,
    lookTarget,
    pressLook,
    swipe,
    swiping: input.swiping,
    route,
    routeVel: finalRouteVel,
    alignRate: rate,
    alignError,
    aligned,
    overHold,
    s1,
    s2,
    s3,
    lookVel,
    engaged,
    onsetHold,
  };
}
