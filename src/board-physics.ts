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
  return {
    heave: h.value, heaveVel: h.vel,
    pitch: p.value, pitchVel: p.vel,
    roll: r.value, rollVel: r.vel,
  };
}
