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

// Critically damped at the original natural frequencies: the board keeps
// its soft lag on passing swell but settles without ringing or overshoot.
const HEAVE_OMEGA = Math.sqrt(14);
const TILT_OMEGA = Math.sqrt(18);
const MAX_SUBSTEP = 1 / 60;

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

  // Target float plane from the four samples. Deck sits a little above
  // the surface; the nose rides higher than the tail when prone.
  const mean = (nose + tail + left + right) / 4;
  const targetHeave = mean + 0.055;
  const targetPitch = Math.atan2(nose - tail, dims.length * 0.84) + 0.035;
  const targetRoll = Math.atan2(left - right, dims.width);

  const heaveStep = criticallyDampedStep(state.heave, state.heaveVel, targetHeave, HEAVE_OMEGA, dt);
  const pitchStep = criticallyDampedStep(state.pitch, state.pitchVel, targetPitch, TILT_OMEGA, dt);
  const rollStep = criticallyDampedStep(state.roll, state.rollVel, targetRoll, TILT_OMEGA, dt);

  let heave = heaveStep.value;
  let pitch = pitchStep.value;

  // Nose-on-water constraint: project the deck back onto the local surface
  // along the minimum-norm direction for (heave, pitch). Position-only
  // projection keeps the spring velocities continuous, so the bow lifts
  // like buoyancy instead of snapping with an injected velocity kick.
  // A pearl/turtle mode skips this constraint deliberately.
  if (!submerge) {
    const probeHeight = Math.max(nose, heightAt(0, -NOSE_PROBE), heightAt(0, -0.96));
    const noseFloor = probeHeight + NOSE_CLEARANCE;
    for (let pass = 0; pass < 12; pass++) {
      const cosPitch = Math.max(0.1, Math.cos(pitch));
      const noseDeckY = heave + Math.sin(pitch) * NOSE_PROBE + cosPitch * NOSE_DECK_OFFSET;
      const deficit = noseFloor - noseDeckY;
      if (deficit <= 1e-7) break;
      const pitchLever = cosPitch * NOSE_PROBE;
      const norm2 = 1 + pitchLever * pitchLever;
      heave += deficit / norm2;
      pitch += (deficit * pitchLever) / norm2;
    }
  }

  return {
    heave,
    heaveVel: heaveStep.velocity,
    pitch,
    pitchVel: pitchStep.velocity,
    roll: rollStep.value,
    rollVel: rollStep.velocity,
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
