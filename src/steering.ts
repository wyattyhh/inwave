// Standing steering model (owner, 2027-01-01 16:12 — AGENTS.md "Steering
// model"; supersedes the sustained-gaze turn).
//
// The model in one line: a standing swipe moves the LOOK, and the body and
// the route follow that look slowly.
//
//   1. Swipe = look only. A swipe never rotates the body, the board heading,
//      the route or the velocity directly. It only moves the look direction.
//   2. The look is proportional to the swipe distance ("划多少转多少"): double
//      the swipe, double the look, before the documented clamp. Sensitivity
//      is the tunable `lookSensitivity` (rad per reference swipe width, so
//      ?tune can change it live). The response is direct (the swipe offset
//      is not pre-filtered) and runs through three equal tiny linear stages
//      (lookTau): strictly homogeneous/linear, monotone, no overshoot and
//      within 1-2 frames at 30/60/120 Hz, dt-corrected. There is no dead zone
//      subtraction, no fixed step size and no auto re-centre: 4-8 px micro
//      swipes turn the look proportionally and it stays where the player
//      left it until the next swipe.
//   3. The body and the route align toward the look at a config-derived rate
//      that feels responsive but never snaps: the rate comes from the board
//      profile and the wave condition (a 7'8" funboard is slow, a shortboard
//      is quicker, a steeper/faster wave quickens it) — never a hard constant.
//      Every step is clamped to that rate, so a huge swipe or a frame-time
//      spike can never snap the heading; the acceleration ramp keeps the
//      turn a smooth arc and brakes gently onto the target (no overshoot).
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
   * Default look angle gained per reference width of swipe (rad). Proportional:
   * a swipe of n reference widths turns the look n * lookGain. This is the
   * fallback default; live tuning uses `params.lookSensitivity` (default 2.4,
   * kept in sync by a test). 2.4 rad / ref width ≈ 137 deg per full reference
   * swipe (38% of the phone portrait short side, ~148 px on a 390 px phone):
   * a 10 px micro swipe moves ~9 deg, and the 2.0 rad kick-out exit angle
   * needs ~0.83 reference widths (~123 px). Short enough to reach, long enough
   * that an over-turn is deliberate.
   */
  lookGain: 2.4,
  /** Hard clamp on the look offset from the ride line (rad). */
  lookMax: 2.6,
  /**
   * Look response time constant (s) of the three equal linear stages. This is
   * a near-direct tracking filter (≈5.3*tau to 90% in continuous time ≈ 21 ms;
   * 60 Hz step reaches ~95% on the first frame, 120 Hz ~90% by the second
   * frame): linear/homogeneous (strictly proportional), monotone (no
   * overshoot) and C2-smooth so per-event pointer steps never show as a hard
   * corner. It replaces the old 0.12 s cascade that trailed the finger.
   */
  lookTau: 0.004,
  /**
   * Swipe low-pass time constant (s). 0 = direct: the swipe offset goes to
   * the look target untouched, so there is no input lag before the look
   * filter and every swipe distance maps exactly (划多少转多少).
   */
  swipeTau: 0,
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
   * The alignment velocity is continuous (accel = rate / routeTau), so the
   * route never steps and the body - which chases the route through its own
   * smoothing filter - never has to catch a sudden change. Kept short so a
   * typical look reaches 90% alignment inside 0.25-0.5 s while the ramp still
   * reads as a natural carve arc rather than a snap.
   */
  routeTau: 0.1,
  /**
   * Reference alignment rate (rad/s) before the board and wave factors. The
   * final rate is always derived: alignRateRef * boardFactor * waveFactor.
   * Measured (test wave steepness 0.8, peel 0.5 -> waveFactor 1.1): funboard
   * 2.057, shortboard 2.420, longboard 1.500 rad/s; default forecast sea
   * state (waveFactor 1.125): funboard 2.104, shortboard 2.475. A typical
   * 0.6 rad look reaches 90% route in 0.317 s and 90% body in 0.500 s on the
   * funboard (was 0.983 s / 1.133 s at the old 0.7 reference), and the board
   * (carve cap 1.7 * turnRate) follows in 0.650 s without snapping.
   */
  alignRateRef: 2.2,
  /** Wave factor: base + steepness gain + peel-speed gain. */
  waveBase: 0.8,
  waveSteepGain: 0.4,
  wavePeelGain: 0.25,
  /**
   * Route offset (rad) that switches the ride line between shore, shoulder
   * and cutback. A brief look never moves the route this far.
   */
  lineThreshold: 0.3,
} as const;

export interface SteeringState {
  /** Smoothed look offset from the ride line (rad). */
  look: number;
  /** Raw look target requested by the current swipe (rad). */
  lookTarget: number;
  /** Look offset captured when the current swipe started (rad). */
  pressLook: number;
  /** Signed swipe offset from the press point, in reference widths (direct by default). */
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
  /** Linear look cascade stages (dt-corrected, never overshoot). */
  s1: number;
  s2: number;
  s3: number;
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
   * Look sensitivity in rad per reference swipe width (params.lookSensitivity).
   * Omitted in direct layer calls: falls back to STEERING.lookGain.
   */
  lookSensitivity?: number | undefined;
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
 * the swipe distance turned at the documented sensitivity (rad per reference
 * swipe width), clamped to the look range. Pure, so the proportionality of
 * the look is directly testable.
 */
export function lookTargetFor(
  pressLook: number,
  swipeWidths: number,
  sensitivity: number = STEERING.lookGain,
): number {
  const gain =
    Number.isFinite(sensitivity) && sensitivity > 0 ? sensitivity : STEERING.lookGain;
  return clamp(
    pressLook + swipeWidths * gain,
    -STEERING.lookMax,
    STEERING.lookMax,
  );
}

/** One step of the standing steering model. Pure, dt-corrected. */
export function stepSteering(prev: SteeringState, input: SteeringInput): SteeringState {
  const dt = Math.max(0, input.dt);
  const sensitivity =
    input.lookSensitivity !== undefined && Number.isFinite(input.lookSensitivity) && input.lookSensitivity > 0
      ? input.lookSensitivity
      : STEERING.lookGain;

  // --- Swipe input: direct (swipeTau 0) or a linear low-pass --------------
  // Linear either way, so the look stays proportional to the swipe distance.
  const kSwipe = STEERING.swipeTau > 0 ? 1 - Math.exp(-dt / STEERING.swipeTau) : 1;
  const swipe = prev.swipe + (input.swipeWidths - prev.swipe) * kSwipe;

  // --- Look target: relative to the look held when the swipe started -------
  // A new swipe starts from the look the player left behind, so pressing the
  // screen never snaps the view. Without a swipe the look holds: no auto
  // re-centre is added.
  let pressLook = prev.pressLook;
  let lookTarget = prev.lookTarget;
  if (input.swiping) {
    if (!prev.swiping) pressLook = prev.look;
    lookTarget = lookTargetFor(pressLook, swipe, sensitivity);
  }

  // --- Look response: three equal linear stages (no overshoot, dt-correct) -
  const kLook = 1 - Math.exp(-dt / STEERING.lookTau);
  const s1 = prev.s1 + (lookTarget - prev.s1) * kLook;
  const s2 = prev.s2 + (s1 - prev.s2) * kLook;
  const s3 = prev.s3 + (s2 - prev.s3) * kLook;
  const look = s3;

  // --- Body/route alignment: slow, config-derived, clamped every step ------
  const rate = alignmentRate(input.board, input.wave);
  const stepDt = Math.min(dt, STEERING.maxStepDt);
  const routeTarget = input.routeTarget !== undefined ? input.routeTarget : look;
  // Smooth rate limiter. The route may turn at most `rate` (rad/s) and it
  // reaches - and leaves - that rate over `routeTau` seconds, so the
  // alignment velocity is continuous: a huge swipe or a frame-time spike can
  // never snap the heading, and the body (which chases this route) never has
  // to catch up with a sudden jump.
  const accel = rate / STEERING.routeTau;
  const err = wrapAngle(routeTarget - prev.route);
  // The fastest speed that can still be braked to a stop at the target.
  // The half-step term accounts for the discrete step (velocity changes
  // before the position does), so the route brakes onto the target without
  // overshooting it even at low frame rates.
  const brake = Math.max(0, Math.sqrt(2 * accel * Math.abs(err)) - 0.5 * accel * stepDt);
  const desiredVel = Math.sign(err) * Math.min(rate, brake);
  const maxDv = accel * stepDt;
  const routeVel = prev.routeVel + clamp(desiredVel - prev.routeVel, -maxDv, maxDv);
  const route = prev.route + routeVel * stepDt;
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
    routeVel,
    alignRate: rate,
    alignError,
    aligned,
    overHold,
    s1,
    s2,
    s3,
  };
}
