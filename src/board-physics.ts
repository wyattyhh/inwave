// Board buoyancy: the board is a rigid body floating on the sampled
// water surface, not glued to the camera. Four sample points (nose,
// tail, left rail, right rail) drive heave, pitch, and roll through
// critically-damped spring dynamics, so the board lags and settles
// naturally as swell passes under it. Pure maths, unit-tested.

export interface BoardState {
  heave: number; // metres, deck height above mean sea level
  heaveVel: number;
  pitch: number; // radians, nose up positive
  pitchVel: number;
  roll: number; // radians, right rail down positive
  rollVel: number;
}

export interface BoardDims {
  length: number; // metres (7'8" funboard = 2.34)
  width: number;
}

export interface BoardStepOptions {
  dims?: BoardDims;
  /** Surfer / board state. Only pearl and turtle states may submerge the nose. */
  mode?: string;
  /** Alias for mode. */
  state?: string;
  /** Explicit override for callers that already resolved submersion. */
  allowSubmerge?: boolean;
  /** Alias for allowSubmerge. */
  submerge?: boolean;
}

export const BOARD_DIMS: BoardDims = { length: 2.34, width: 0.55 }; // 7'8" funboard (owner spec)

export function initialBoardState(): BoardState {
  return { heave: 0.06, heaveVel: 0, pitch: 0, pitchVel: 0, roll: 0, rollVel: 0 };
}

// The nose deck must stay on the water outside deliberate pearl/turtle
// states. This matches the visual deck probe (1.08 m ahead of the origin,
// 0.075 m deck rocker) with a small positive clearance.
export const NOSE_PROBE = 1.08;
export const NOSE_DECK_OFFSET = 0.075;
export const NOSE_CLEARANCE = 0.025;

/**
 * Board buoyancy schema (one place for every hull constant).
 *
 * Normal swell is unchanged: exact critically damped springs toward the
 * four-point float plane, with a soft nose-on-water floor. Three failure
 * modes of the old unconstrained integrator are addressed:
 *  1. Steep faces / wave drop-outs could leave the board hanging 1.7 m
 *     above the water for over a second. An airborne stiffness ramp and a
 *     rate-limited heave ceiling settle the hull back onto the surface
 *     smoothly without a teleport or a velocity kick.
 *  2. The nose floor projected mostly into pitch, standing the 7'8"
 *     funboard up to 81 deg on steep crests. Tilt targets saturate softly
 *     and the floor correction distributes primarily into heave.
 *  3. Buoyancy can be buried a metre under a narrow crest when the
 *     four-point mean lags the local peak. A gentle burial floor lifts
 *     the hull toward the supporting surface.
 */
export const BOARD_BUOYANCY = {
  /** Deck height above the sampled mean water plane at rest (m). */
  floatOffset: 0.055,
  /** Prone nose-up trim bias (rad). */
  pitchBias: 0.035,
  /** Critically damped natural frequencies (rad/s). */
  heaveOmega: Math.sqrt(14),
  tiltOmega: Math.sqrt(18),
  /** Maximum integrator substep (s). */
  maxSubstep: 1 / 60,
  /** Soft saturation of tilt targets: exact below knee, asymptote at max (rad). */
  pitchKnee: 0.28,
  pitchMax: 0.52,
  rollKnee: 0.24,
  rollMax: 0.44,
  /** Hard state bounds after projection (rad). */
  pitchHardMax: 0.55,
  rollHardMax: 0.48,
  /** Rate limit on tilt spring velocity (rad/s) — no mechanical snaps. */
  maxTiltRate: 2.2,
  /**
   * Heave acceleration limit (m/s^2) and descent speed limit (m/s). The
   * normal fall cap must exceed the ~3.3 m/s surface drop under the tallest
   * sampled set crests: at 3.2 the hull hung up to 0.60 m above its support
   * for ~1.8 s (231/21202 prone frames >0.25 m). 4.2 tracks the drop (0
   * frames, maxAirGap 0.234 m) while staying below severeFallSpeed.
   */
  maxHeaveAccel: 14,
  maxFallSpeed: 4.2,
  /** Severe-airborne recovery limits: only above `severeAirGap` (m), where
   *  the water has dropped out from under the hull (wave band exit). */
  severeAirGap: 0.6,
  severeHeaveAccel: 24,
  severeFallSpeed: 5.2,
  /** Airborne stiffness ramp when the board is far above its water support. */
  airGapStart: 0.28,
  airGapFull: 0.63,
  airOmega: 7.2,
  /** Maximum hull heave above the highest water sample under the board (m). */
  maxAirGap: 0.16,
  /** Maximum hull burial below the highest water sample under the board (m). */
  maxBurial: 0.32,
  /** Maximum nose deck lift above local nose water (m), outside pearl/turtle. */
  maxNoseLift: 0.42,
  /** Fraction of the nose-floor correction distributed into pitch (rest into heave). */
  nosePitchShare: 0.35,
  /** Max pitch adjustment by the position guard per substep (rad) — no snaps. */
  maxGuardPitchDelta: 0.015,
  /** Pitch band over which the nose-floor guard eases off before the hard
   *  joint limit, so approaching the limit decelerates smoothly (C1) instead
   *  of clipping the correction at a step. */
  pitchLimitEase: 0.08,
} as const;

const HEAVE_OMEGA = BOARD_BUOYANCY.heaveOmega;
const TILT_OMEGA = BOARD_BUOYANCY.tiltOmega;
const MAX_SUBSTEP = BOARD_BUOYANCY.maxSubstep;

/**
 * Submersion is reserved for deliberate pearl / turtle states. Every other
 * mode (including an omitted mode) keeps the nose deck on the water.
 */
export function allowsNoseSubmerge(mode?: string | null): boolean {
  if (typeof mode !== "string") return false;
  const token = mode.trim().toUpperCase();
  if (!token) return false;
  return token.includes("PEARL") || token.includes("TURTLE");
}

interface ResolvedStepOptions {
  dims: BoardDims;
  submerge: boolean;
}

function isDims(value: object): value is BoardDims {
  const candidate = value as Partial<BoardDims>;
  return typeof candidate.length === "number" && typeof candidate.width === "number";
}

function resolveStepOptions(
  dimsOrOptions: BoardDims | BoardStepOptions | string | null | undefined,
  modeOrOptions?: string | BoardStepOptions | null,
): ResolvedStepOptions {
  let dims: BoardDims = BOARD_DIMS;
  let mode: string | undefined;
  let allowOverride: boolean | undefined;

  const applyOptions = (options: BoardStepOptions): void => {
    const optionDims = options.dims;
    if (optionDims) dims = optionDims;
    const optionMode = options.mode ?? options.state;
    if (typeof optionMode === "string") mode = optionMode;
    const optionAllow = options.allowSubmerge ?? options.submerge;
    if (typeof optionAllow === "boolean") allowOverride = optionAllow;
  };

  const applyArg = (arg: BoardDims | BoardStepOptions | string | null | undefined): void => {
    if (typeof arg === "string") {
      mode = arg;
    } else if (arg && typeof arg === "object") {
      if (isDims(arg)) dims = arg;
      else applyOptions(arg as BoardStepOptions);
    }
  };

  applyArg(dimsOrOptions);
  applyArg(modeOrOptions);

  return {
    dims,
    submerge: allowOverride !== undefined ? allowOverride : allowsNoseSubmerge(mode),
  };
}

// Exact critically-damped step for a constant target over dt.
function criticallyDampedStep(
  value: number,
  velocity: number,
  target: number,
  omega: number,
  dt: number,
): { value: number; velocity: number } {
  const offset = value - target;
  const slope = velocity + omega * offset;
  const decay = Math.exp(-omega * dt);
  return {
    value: target + (offset + slope * dt) * decay,
    velocity: (slope - omega * (offset + slope * dt)) * decay,
  };
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

/** Exact below `knee`, C1-continuous and asymptotically capped at `max`. */
function softClampSymmetric(value: number, knee: number, max: number): number {
  const sign = value < 0 ? -1 : 1;
  const mag = Math.abs(value);
  if (mag <= knee) return value;
  const span = max - knee;
  return sign * (knee + span * Math.tanh((mag - knee) / span));
}

function substep(
  state: BoardState,
  heightAt: (x: number, z: number) => number,
  dt: number,
  dims: BoardDims,
  submerge: boolean,
): BoardState {
  const halfLength = dims.length * 0.42;
  const halfWidth = dims.width * 0.5;
  const nose = heightAt(0, -halfLength);
  const tail = heightAt(0, halfLength);
  const left = heightAt(-halfWidth, 0);
  const right = heightAt(halfWidth, 0);
  const center = heightAt(0, 0);

  // Target float plane from the four hull probes. Deck sits a little above
  // the surface; the nose rides higher than the tail when prone. The centre
  // sample guards against a narrow crest swallowing the middle of the hull.
  const mean = (nose + tail + left + right) / 4;
  const support = Math.max(nose, tail, left, right, center);
  const targetHeave = Math.max(support - BOARD_BUOYANCY.maxBurial, mean + BOARD_BUOYANCY.floatOffset);
  const targetPitch = softClampSymmetric(
    Math.atan2(nose - tail, dims.length * 0.84) + BOARD_BUOYANCY.pitchBias,
    BOARD_BUOYANCY.pitchKnee,
    BOARD_BUOYANCY.pitchMax,
  );
  const targetRoll = softClampSymmetric(
    Math.atan2(left - right, dims.width),
    BOARD_BUOYANCY.rollKnee,
    BOARD_BUOYANCY.rollMax,
  );

  // Airborne stiffness ramp: when the water supporting the hull drops away
  // (a wave leaving the active band, or a steep lip), the board settles
  // back onto the surface quickly instead of hanging in the air. The
  // acceleration and fall-speed caps keep that descent smooth.
  const excess = state.heave - (support + BOARD_BUOYANCY.floatOffset);
  const airBlend = smoothStep01(
    (excess - BOARD_BUOYANCY.airGapStart) /
      (BOARD_BUOYANCY.airGapFull - BOARD_BUOYANCY.airGapStart),
  );
  const heaveOmega = HEAVE_OMEGA + (BOARD_BUOYANCY.airOmega - HEAVE_OMEGA) * airBlend;
  const rawHeave = criticallyDampedStep(state.heave, state.heaveVel, targetHeave, heaveOmega, dt);
  let heaveVel = rawHeave.velocity;
  const severe = excess > BOARD_BUOYANCY.severeAirGap;
  const maxHeaveDv = (severe ? BOARD_BUOYANCY.severeHeaveAccel : BOARD_BUOYANCY.maxHeaveAccel) * dt;
  const maxFall = severe ? BOARD_BUOYANCY.severeFallSpeed : BOARD_BUOYANCY.maxFallSpeed;
  const heaveDv = heaveVel - state.heaveVel;
  let heaveClamped = false;
  if (Math.abs(heaveDv) > maxHeaveDv) {
    heaveVel = state.heaveVel + Math.sign(heaveDv) * maxHeaveDv;
    heaveClamped = true;
  }
  if (heaveVel < -maxFall) {
    heaveVel = -maxFall;
    heaveClamped = true;
  }
  let heave = heaveClamped
    ? state.heave + 0.5 * (state.heaveVel + heaveVel) * dt
    : rawHeave.value;

  const rawPitch = criticallyDampedStep(state.pitch, state.pitchVel, targetPitch, TILT_OMEGA, dt);
  const rawRoll = criticallyDampedStep(state.roll, state.rollVel, targetRoll, TILT_OMEGA, dt);
  const pitchVel = clamp(rawPitch.velocity, -BOARD_BUOYANCY.maxTiltRate, BOARD_BUOYANCY.maxTiltRate);
  const rollVel = clamp(rawRoll.velocity, -BOARD_BUOYANCY.maxTiltRate, BOARD_BUOYANCY.maxTiltRate);
  let pitch = pitchVel !== rawPitch.velocity
    ? state.pitch + 0.5 * (state.pitchVel + pitchVel) * dt
    : rawPitch.value;
  let roll = rollVel !== rawRoll.velocity
    ? state.roll + 0.5 * (state.rollVel + rollVel) * dt
    : rawRoll.value;
  pitch = clamp(pitch, -BOARD_BUOYANCY.pitchHardMax, BOARD_BUOYANCY.pitchHardMax);
  roll = clamp(roll, -BOARD_BUOYANCY.rollHardMax, BOARD_BUOYANCY.rollHardMax);

  // Nose-on-water + anti-float envelope: project the deck onto the local
  // water band along a minimum-norm direction for (heave, pitch). Position-
  // only projection keeps the spring velocities continuous, so the bow
  // lifts like buoyancy instead of snapping with an injected velocity kick.
  // A pearl/turtle mode skips this constraint deliberately.
  if (!submerge) {
    const localNoseWater = heightAt(0, -NOSE_PROBE);
    const probeHeight = Math.max(nose, localNoseWater, heightAt(0, -0.96));
    const noseFloor = probeHeight + NOSE_CLEARANCE;
    const noseCeiling = Math.max(noseFloor, localNoseWater + BOARD_BUOYANCY.maxNoseLift);
    const heaveCeiling = support + BOARD_BUOYANCY.floatOffset + BOARD_BUOYANCY.maxAirGap;

    const pitchStart = pitch;
    for (let pass = 0; pass < 12; pass++) {
      const cosPitch = Math.max(0.1, Math.cos(pitch));
      const noseDeckY = heave + Math.sin(pitch) * NOSE_PROBE + cosPitch * NOSE_DECK_OFFSET;
      const deficit = noseFloor - noseDeckY;
      const surplus = noseDeckY - noseCeiling;
      if (deficit <= 1e-7 && surplus <= 1e-7) break;
      // Weighted minimum-norm step: gradient (1, D) with pitch penalised by
      // 1 / nosePitchShare, so the bow lifts mostly through heave rather
      // than standing the board on its nose. The anti-float (surplus) branch
      // adjusts heave only: descent is handled by the rate-limited fall below.
      // The pitch share eases to zero over the last pitchLimitEase radians
      // before the hard joint limit: a step at the limit injects a one-frame
      // angular acceleration into the hull's tracked orientation.
      const D = cosPitch * NOSE_PROBE;
      const limitRoom = clamp(
        (BOARD_BUOYANCY.pitchHardMax - Math.abs(pitch)) / BOARD_BUOYANCY.pitchLimitEase, 0, 1);
      const share = deficit > 1e-7
        ? BOARD_BUOYANCY.nosePitchShare * smoothStep01(limitRoom)
        : 0;
      const denom = 1 + share * D * D;
      const delta = deficit > 1e-7 ? deficit : -surplus;
      heave += delta / denom;
      pitch = clamp(
        pitch + clamp((delta * share * D) / denom, -BOARD_BUOYANCY.maxGuardPitchDelta,
          BOARD_BUOYANCY.maxGuardPitchDelta),
        Math.max(-BOARD_BUOYANCY.pitchHardMax, pitchStart - BOARD_BUOYANCY.maxGuardPitchDelta),
        Math.min(BOARD_BUOYANCY.pitchHardMax, pitchStart + BOARD_BUOYANCY.maxGuardPitchDelta),
      );
    }

    // Rate-limited anti-airborne ceiling: never teleport the hull down when
    // the surface drops away, and never let the ceiling push the nose under.
    const ceilingHeave = Math.min(heave, heaveCeiling);
    const limitedHeave = Math.max(ceilingHeave, state.heave - maxFall * dt);
    const cosPitch = Math.max(0.1, Math.cos(pitch));
    const floorHeave = noseFloor - Math.sin(pitch) * NOSE_PROBE - cosPitch * NOSE_DECK_OFFSET;
    heave = Math.max(limitedHeave, floorHeave);
  }

  return {
    heave,
    heaveVel,
    pitch,
    pitchVel,
    roll,
    rollVel,
  };
}

/**
 * Advance the board one step.
 * `heightAt(x, z)` returns water surface height in board-local
 * coordinates (x right, z toward tail; nose is -z).
 * Optional `dimsOrOptions` / `modeOrOptions` accept board dimensions,
 * a mode string, or an options object. Only pearl / turtle modes allow
 * the nose to submerge.
 */
export function stepBoard(
  state: BoardState,
  heightAt: (x: number, z: number) => number,
  dt: number,
  dimsOrOptions: BoardDims | BoardStepOptions | string = BOARD_DIMS,
  modeOrOptions?: string | BoardStepOptions,
): BoardState {
  if (!(dt > 0)) return { ...state };
  const clampedDt = Math.min(dt, 0.25);
  const steps = Math.max(1, Math.ceil(clampedDt / MAX_SUBSTEP));
  const subDt = clampedDt / steps;
  const { dims, submerge } = resolveStepOptions(dimsOrOptions, modeOrOptions);

  let next = state;
  for (let i = 0; i < steps; i++) {
    next = substep(next, heightAt, subDt, dims, submerge);
  }
  return next;
}

// ---------------------------------------------------------------------------
// Analytic hydrodynamics: lift, drag and rail bite.
//
// Closed-form force model for the board planing on the water surface. No
// lookup tables, no iteration, no integration state: every output is a smooth
// algebraic function of the instantaneous board velocity, trim, roll and
// immersion, so the same call can drive gameplay, tune sliders and tests.
//
// Board-local axes match the rest of this module: x right, y up, z toward the
// tail (the nose is -z). Forces are in newtons, moments in newton-metres:
//   pitch positive = nose up
//   roll  positive = right rail down
//   yaw   positive = bow turns right
// ---------------------------------------------------------------------------

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface BoardMoment {
  pitch: number;
  roll: number;
  yaw: number;
}

export interface FlowAngles {
  /** Speed magnitude through the water, m/s. */
  speed: number;
  /** Flow angle in the pitch plane, rad; positive means the board sees an upward flow (bow-up trim). */
  angleOfAttack: number;
  /** Horizontal flow angle off the nose, rad; positive means the board is sliding to its right. */
  sideslip: number;
}

export interface BoardHydroInput {
  /** Board speed along its nose through the water, m/s (negative when sliding tail-first). */
  forwardSpeed?: number;
  /** Board slip speed to its right through the water, m/s. */
  lateralSpeed?: number;
  /** Board vertical velocity through the water, +up, m/s (climbing reduces angle of attack). */
  verticalSpeed?: number;
  /** Trim relative to the water plane, rad, nose-up positive. */
  pitch?: number;
  /** Roll, rad, right rail down positive. */
  roll?: number;
  /** Deck height above mean sea level, m. Defaults to the resting float height. */
  heave?: number;
  /** Board dimensions; defaults to BOARD_DIMS. */
  dims?: BoardDims;
  /** Water density, kg/m^3; defaults to seawater. */
  waterDensity?: number;
}

export interface BoardHydroResult {
  speed: number;
  dynamicPressure: number;
  angleOfAttack: number;
  sideslip: number;
  /** Wetted fraction 0..1 from the hull's immersion. */
  contact: number;
  liftCoefficient: number;
  /** Planing drag coefficient: parasitic + induced + spray (rail drag is reported separately). */
  dragCoefficient: number;
  /** Planing lift along board up (+y), N. */
  lift: number;
  /** Hydrostatic buoyancy along board up (+y), N. */
  buoyancy: number;
  /** Planing drag opposing forward motion (+z), N; includes rail drag. */
  drag: number;
  /** Rail side force along board right (+x), N; directed toward the immersed rail. */
  sideForce: number;
  /** Geometric rail immersion times contact, 0..1. */
  railBite: number;
  railSide: "left" | "right" | "none";
  /** Drag induced by the rail side force, N. */
  railDrag: number;
  /** Cross-flow drag from lateral slip, magnitude N. */
  lateralDrag: number;
  /** Total force in board-local axes (x right, y up, z toward tail), N. */
  force: Vec3;
  /** Total moment in board-local intuitive axes (pitch nose-up, roll right-down, yaw bow-right), N m. */
  moment: BoardMoment;
}

export const HYDRO_WATER_DENSITY = 1025; // seawater, kg/m^3
export const HYDRO_MASS = 77; // rider + mid-length board, kg
export const BOARD_THICKNESS = 0.13; // hull depth, m
export const HYDRO_FLOAT_HEAVE = 0.055; // resting deck height, m

const GRAVITY = 9.81;
const PLANFORM_FILL = 0.78; // effective planform area / bounding rectangle
const CONTACT_DRAFT_FULL = 0.035; // draft at which the hull reads fully wetted, m
const LIFT_SLOPE = 2.3; // CL slope at zero incidence, per rad
const LIFT_MAX = 1.25; // saturating lift coefficient
const PARASITIC_DRAG = 0.012;
const INDUCED_DRAG_FACTOR = 0.16;
const SPRAY_DRAG_FACTOR = 0.06;
const RAIL_BITE_DEPTH_RATIO = 0.11; // full rail immersion relative to board width
const RAIL_BITE_SHARPNESS = 2.2;
const RAIL_AREA_FACTOR = 1.0;
const RAIL_SIDE_CY = 0.85;
const RAIL_STEER_GAIN = 2.6; // rail force onset per rad of roll
const RAIL_DRAG_RATIO = 0.18;
const CROSSFLOW_DRAG = 0.22;
const LIFT_CENTER_Z = 0.09; // centre of lift aft of origin, fraction of length
const RAIL_ENTER_Z = -0.16; // rail side force acts at the forward rail entry, fraction of length
const RAIL_ARM_DEPTH = 0.5; // lateral force arm below origin, fraction of draft

/** Effective planform area of the hull, m^2. */
export function planformArea(dims: BoardDims = BOARD_DIMS): number {
  return dims.length * dims.width * PLANFORM_FILL;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function smoothStep01(value: number): number {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
}

/**
 * Flow angles for a board moving through the water. `pitch` is the trim
 * relative to the water plane and `verticalSpeed` is the board's climb rate;
 * both feed the angle of attack, while lateral speed feeds sideslip.
 */
export function flowAngles(
  forwardSpeed: number,
  lateralSpeed = 0,
  verticalSpeed = 0,
  pitch = 0,
): FlowAngles {
  const longitudinal = Math.max(Math.abs(forwardSpeed), 1e-3);
  return {
    speed: Math.hypot(forwardSpeed, lateralSpeed, verticalSpeed),
    angleOfAttack: pitch + Math.atan2(-verticalSpeed, longitudinal),
    sideslip: Math.atan2(lateralSpeed, longitudinal),
  };
}

/** Saturating analytic lift curve: linear near zero, symmetric, bounded. */
export function liftCoefficient(angleOfAttack: number): number {
  return LIFT_MAX * Math.tanh((LIFT_SLOPE * angleOfAttack) / LIFT_MAX);
}

/** Planing drag coefficient: parasitic + lift-induced + separated spray drag. */
export function dragCoefficient(
  angleOfAttack: number,
  liftCoef: number = liftCoefficient(angleOfAttack),
): number {
  const sinAlpha = Math.sin(angleOfAttack);
  return (
    PARASITIC_DRAG +
    INDUCED_DRAG_FACTOR * liftCoef * liftCoef +
    SPRAY_DRAG_FACTOR * sinAlpha * sinAlpha
  );
}

/**
 * Geometric rail immersion from roll, 0..1. The low rail drops by
 * (width / 2) * |sin(roll)|; bite saturates smoothly as the rail buries.
 */
export function railBiteFraction(roll: number, dims: BoardDims = BOARD_DIMS): number {
  const railDrop = 0.5 * dims.width * Math.abs(Math.sin(roll));
  const biteDepth = Math.max(1e-6, dims.width * RAIL_BITE_DEPTH_RATIO);
  return 1 - Math.exp((-RAIL_BITE_SHARPNESS * railDrop) / biteDepth);
}

/** Hull wetted fraction from deck height: 1 afloat, 0 once the hull clears the water. */
export function waterContact(heave: number): number {
  const draft = Math.max(0, Math.min(BOARD_THICKNESS, BOARD_THICKNESS - heave));
  return smoothStep01(draft / CONTACT_DRAFT_FULL);
}

/**
 * Analytic planing forces and moments for one instantaneous board state.
 * Pure function: same input always returns the same result and never mutates it.
 *
 * Energy and symmetry contract:
 * - At zero speed there is no dynamic force, only buoyancy.
 * - Lift is odd in angle of attack, drag is even and non-negative.
 * - Positive roll (right rail down) produces a rightward rail force that yaws
 *   the bow right and rolls the board back toward level.
 * - Positive lift/drag produce a nose-down restoring pitch moment because the
 *   centre of pressure sits slightly aft of the origin.
 */
export function boardHydrodynamics(input: BoardHydroInput = {}): BoardHydroResult {
  const forwardSpeed = input.forwardSpeed ?? 0;
  const lateralSpeed = input.lateralSpeed ?? 0;
  const verticalSpeed = input.verticalSpeed ?? 0;
  const pitch = input.pitch ?? 0;
  const roll = input.roll ?? 0;
  const heave = input.heave ?? HYDRO_FLOAT_HEAVE;
  const dims = input.dims ?? BOARD_DIMS;
  const density = input.waterDensity ?? HYDRO_WATER_DENSITY;

  const { speed, angleOfAttack, sideslip } = flowAngles(
    forwardSpeed,
    lateralSpeed,
    verticalSpeed,
    pitch,
  );
  const dynamicPressure = 0.5 * density * speed * speed;
  const area = planformArea(dims);
  const contact = waterContact(heave);
  const cl = liftCoefficient(angleOfAttack);
  const cd = dragCoefficient(angleOfAttack, cl);

  // Hydrostatic support: rectangular-planform prism draft approximation.
  const draft = Math.max(0, Math.min(BOARD_THICKNESS, BOARD_THICKNESS - heave));
  const buoyancy = density * GRAVITY * area * draft;

  // Planing lift and drag on the wetted fraction.
  const planingLoad = dynamicPressure * area * contact;
  const lift = planingLoad * cl;
  const parasiticDrag = planingLoad * PARASITIC_DRAG;
  const inducedDrag = planingLoad * INDUCED_DRAG_FACTOR * cl * cl;
  const sprayDrag = planingLoad * SPRAY_DRAG_FACTOR * Math.sin(angleOfAttack) ** 2;

  // Rail bite: immersion from roll, then a side force toward the immersed rail.
  const biteGeometry = railBiteFraction(roll, dims);
  const railBite = biteGeometry * contact;
  const railSide: "left" | "right" | "none" =
    railBite < 1e-9 ? "none" : roll > 0 ? "right" : "left";
  const railDepth = dims.width * RAIL_BITE_DEPTH_RATIO;
  const railArea = dims.length * railDepth * RAIL_AREA_FACTOR;
  const railSteer = Math.tanh(RAIL_STEER_GAIN * roll);
  const sideForce = dynamicPressure * railArea * RAIL_SIDE_CY * railSteer * railBite;
  const railDrag = Math.abs(sideForce) * RAIL_DRAG_RATIO;

  // Lateral cross-flow drag always opposes slip, independent of roll.
  const lateralDrag =
    0.5 * density * lateralSpeed * lateralSpeed * area * CROSSFLOW_DRAG * contact;
  const lateralDragForce = -Math.sign(lateralSpeed) * lateralDrag;
  const totalLateral = sideForce + lateralDragForce;

  const drag = parasiticDrag + inducedDrag + sprayDrag + railDrag;

  // Centre of pressure: lift and drag act slightly aft and below the origin;
  // rail side force acts at the forward rail entry, below the waterline.
  const dragArm = -RAIL_ARM_DEPTH * draft;
  const liftArmZ = dims.length * LIFT_CENTER_Z;
  const railArmZ = dims.length * RAIL_ENTER_Z;
  const railArmY = -RAIL_ARM_DEPTH * draft;

  // Right-handed torque r x F converted to intuitive axes:
  // pitch = T.x, roll = -T.z, yaw = -T.y.
  const pitchMoment = dragArm * drag - liftArmZ * lift;
  const rollMoment = railArmY * sideForce;
  const yawMoment = -railArmZ * sideForce;

  return {
    speed,
    dynamicPressure,
    angleOfAttack,
    sideslip,
    contact,
    liftCoefficient: cl,
    dragCoefficient: cd,
    lift,
    buoyancy,
    drag,
    sideForce,
    railBite,
    railSide,
    railDrag,
    lateralDrag,
    force: {
      x: totalLateral,
      y: lift + buoyancy,
      z: drag,
    },
    moment: {
      pitch: pitchMoment,
      roll: rollMoment,
      yaw: yawMoment,
    },
  };
}
