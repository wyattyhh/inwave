// Board buoyancy: the board is a rigid body floating on the sampled
// water surface, not glued to the camera. Four sample points (nose,
// tail, left rail, right rail) drive heave, pitch, and roll through
// spring-damper integration, so the board lags and settles naturally
// as swell passes under it. Pure maths, unit-tested.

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

export const BOARD_DIMS: BoardDims = { length: 2.34, width: 0.55 }; // 7'8" funboard (owner spec)

export function initialBoardState(): BoardState {
  return { heave: 0.06, heaveVel: 0, pitch: 0, pitchVel: 0, roll: 0, rollVel: 0 };
}

const HEAVE_STIFFNESS = 14;
const HEAVE_DAMPING = 4.2;
const TILT_STIFFNESS = 18;
const TILT_DAMPING = 4.6;
// The nose deck must stay on the water outside deliberate pearl/turtle
// states. This matches the visual deck probe (1.08 m ahead of the origin,
// 0.075 m deck rocker) with a small positive clearance.
const NOSE_PROBE = 1.08;
const NOSE_DECK_OFFSET = 0.075;
const NOSE_CLEARANCE = 0.025;

/**
 * Advance the board one step.
 * `heightAt(x, z)` returns water surface height in board-local
 * coordinates (x right, z toward tail; nose is -z).
 */
export function stepBoard(
  state: BoardState,
  heightAt: (x: number, z: number) => number,
  dt: number,
  dims: BoardDims = BOARD_DIMS,
): BoardState {
  const step = Math.min(dt, 1 / 30);
  const nose = heightAt(0, -dims.length * 0.42);
  const tail = heightAt(0, dims.length * 0.42);
  const left = heightAt(-dims.width * 0.5, 0);
  const right = heightAt(dims.width * 0.5, 0);

  // Target float plane from the four samples. Deck sits a little above
  // the surface; the nose rides higher than the tail when prone.
  const mean = (nose + tail + left + right) / 4;
  const targetHeave = mean + 0.055;
  const targetPitch = Math.atan2(nose - tail, dims.length * 0.84) + 0.035;
  const targetRoll = Math.atan2(left - right, dims.width);

  const spring = (value: number, vel: number, target: number, k: number, c: number) => {
    const accel = k * (target - value) - c * vel;
    const nextVel = vel + accel * step;
    return { value: value + nextVel * step, vel: nextVel };
  };

  const h = spring(state.heave, state.heaveVel, targetHeave, HEAVE_STIFFNESS, HEAVE_DAMPING);
  const p = spring(state.pitch, state.pitchVel, targetPitch, TILT_STIFFNESS, TILT_DAMPING);
  const r = spring(state.roll, state.rollVel, targetRoll, TILT_STIFFNESS, TILT_DAMPING);

  let heave = h.value;
  let heaveVel = h.vel;
  let pitch = p.value;
  let pitchVel = p.vel;

  // Buoyancy guard: a steep, fast-moving face (seated pull-around, automatic
  // chase) can outrun the spring-damper and push the bow under. Keep the nose
  // deck above the local surface; lifting the bow also converts the excess
  // into upward pitch/heave velocity so the recovery reads as buoyancy, not a
  // single-frame snap. Only an explicit pearl/turtle state may submerge it.
  const noseProbeHeight = Math.max(
    nose,
    heightAt(0, -NOSE_PROBE),
    heightAt(0, -0.96),
  );
  const noseDeckY = heave + Math.sin(pitch) * NOSE_PROBE + NOSE_DECK_OFFSET;
  const noseFloor = noseProbeHeight + NOSE_CLEARANCE;
  if (noseDeckY < noseFloor) {
    const deficit = noseFloor - noseDeckY;
    heave += deficit * 0.6;
    pitch += deficit * 0.45;
    pitchVel += deficit * 2.0;
    heaveVel += deficit * 1.0;
    const corrected = heave + Math.sin(pitch) * NOSE_PROBE + NOSE_DECK_OFFSET;
    if (corrected < noseFloor) heave += noseFloor - corrected;
  }

  return {
    heave,
    heaveVel,
    pitch,
    pitchVel,
    roll: r.value,
    rollVel: r.vel,
  };
}
