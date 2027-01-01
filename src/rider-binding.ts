// Peel-relative rider binding + zone model (Route 2).
//
// The rider is bound to the wave in the wave's own frame rather than to
// absolute world/screen coordinates: the longitudinal coordinate is the
// offset ahead of (or behind) the advancing peel front, and the cross-face
// coordinate is the height down the face from the crest line. The binding
// spring only acts while the rider is actually riding (rail bite / trim /
// take-off grip) and is cut when cutting back or kicking out, so a passive
// rider still drifts into the tail and a deliberate turn still changes the
// trajectory. All updates use exact exponential laws so frame rate changes
// and peel-speed changes never snap or jitter.
//
// Pure TypeScript: no DOM / Three.js.

import type { Params } from "./params.ts";
import type { Wave } from "./wave.ts";
import { waveCrestZ } from "./wave.ts";

export type RideZone = "pocket" | "shoulder" | "tail";

export interface ZoneBlend {
  pocket: number;
  shoulder: number;
  tail: number;
}

export interface PeelCoords {
  /** Position along the peel axis from the world-fixed peak (m). */
  along: number;
  /** Breaking front position along the peel axis (m). */
  frontAlong: number;
  /** Remaining rideable wall ahead of the front (m). */
  remaining: number;
  /** Longitudinal peel-relative offset: >0 ahead of peel, <0 behind (m). */
  peelOffset: number;
  /** peelOffset normalised by the wave's shoulder length. */
  peelOffsetNorm: number;
  /** Peel progression along the shoulder 0..1. */
  peelProgress: number;
  /** Cross-face height: metres shoreward of the crest line (negative behind). */
  faceHeightM: number;
  /** Normalised cross-face position 0 crest .. 1 trough (0..2). */
  facePos: number;
}

export interface ZoneEffects {
  blend: ZoneBlend;
  /** Additive target speed effect in m/s (positive pocket bonus, negative drag). */
  speed: number;
  /** Edge grip 0..1: pocket 1, shoulder softer, tail nearly none. */
  grip: number;
  /** Steering / control authority 0..1. */
  control: number;
  /** Quality/score readout factor 0..1 (feedback only; the game has no score). */
  score: number;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function wavePeelFrontAlong(wave: Wave, t: number): number {
  const peelSpeed = Math.max(wave.peelSpeed, 0.05);
  return clamp(peelSpeed * Math.max(0, t - wave.breakStart), 0, Math.max(wave.shoulderLength, 1));
}

/**
 * Convert a world point into the wave's peel-relative frame. `frontAlong`
 * defaults to the analytic breaking front at `t`; callers with a tracked
 * continuous front (see stepRide) can pass it explicitly so a live peel-speed
 * change never produces a coordinate step.
 */
export function peelCoordinates(
  wave: Wave,
  x: number,
  z: number,
  t: number,
  frontAlong?: number,
): PeelCoords {
  const peelDir = wave.peelDir >= 0 ? 1 : -1;
  const length = Math.max(wave.shoulderLength, 1);
  const front = clamp(
    Number.isFinite(frontAlong as number)
      ? (frontAlong as number)
      : wavePeelFrontAlong(wave, t),
    0,
    length,
  );
  const along = peelDir * (x - wave.peakX);
  const peelOffset = along - front;
  const remaining = Math.max(length - front, 1e-3);
  const faceHeightM = z - waveCrestZ(wave, t);
  return {
    along,
    frontAlong: front,
    remaining,
    peelOffset,
    peelOffsetNorm: peelOffset / length,
    peelProgress: front / length,
    faceHeightM,
    // Keep the cross-face readout consistent with riding.ts rideFacePosition
    // without importing riding.ts (avoids a dependency cycle).
    facePos: clamp(faceHeightM / Math.max(faceDepthScale(wave), 1e-3), 0, 2),
  };
}

function faceDepthScale(wave: Wave): number {
  // Mirrors rideFacePosition's face width: wavelength * faceRatio / steepness.
  // WAVE_SHAPE faceRatio/faceMin/steepBase/steepGain are fixed geometry.
  const wavelength = Math.max(3.5, Math.min(6.5, 0.45 * wave.period)) * wave.period;
  const faceWidth = Math.max(wavelength * 0.17, 9) / (0.55 + 0.9 * wave.steepness);
  return faceWidth;
}

/** Continuous blended zone weights for a peel-relative offset (metres). */
export function rideZoneBlend(peelOffset: number, params: Params): ZoneBlend {
  const offset = Number.isFinite(peelOffset) ? peelOffset : 0;
  const pocketEnd = params.zonePocketEnd;
  const tailBehind = Math.max(0, params.zoneTailBehind);
  const width = Math.max(params.zoneBlendWidth, 0.05);
  const half = width * 0.5;
  // Partition the offset axis into tail (< -tailBehind) -> pocket (up to
  // pocketEnd) -> shoulder (> pocketEnd), with smooth crosses at both edges.
  // The tail-side gate must also suppress the pocket weight; otherwise a
  // rider deep in whitewater would blend half pocket and half tail.
  const pastTail = smoothstep(-tailBehind - half, -tailBehind + half, offset);
  const pastPocket = smoothstep(pocketEnd - half, pocketEnd + half, offset);
  const tail = 1 - pastTail;
  const pocket = pastTail * (1 - pastPocket);
  const shoulder = pastTail * pastPocket;
  const sum = pocket + shoulder + tail;
  return {
    pocket: pocket / sum,
    shoulder: shoulder / sum,
    tail: tail / sum,
  };
}

/**
 * Discrete zone label with boundary hysteresis so HUD/feedback does not
 * chatter while the continuous blend stays smooth.
 */
export function classifyRideZone(
  peelOffset: number,
  params: Params,
  prevZone: RideZone = "pocket",
): RideZone {
  const offset = Number.isFinite(peelOffset) ? peelOffset : 0;
  const h = Math.max(params.zoneBlendWidth * 0.35, 0.15);
  const pocketEnd = params.zonePocketEnd;
  const tailBehind = Math.max(0, params.zoneTailBehind);
  if (prevZone === "tail") {
    if (offset > -tailBehind + h) {
      return offset <= pocketEnd + h ? "pocket" : "shoulder";
    }
    return "tail";
  }
  if (prevZone === "shoulder") {
    if (offset < -tailBehind - h) return "tail";
    if (offset < pocketEnd - h) return "pocket";
    return "shoulder";
  }
  // prevZone === "pocket"
  if (offset < -tailBehind - h) return "tail";
  if (offset > pocketEnd + h) return "shoulder";
  return "pocket";
}

/** Smoothly blended zone effects (speed / grip / control / feedback score). */
export function rideZoneEffects(offset: number, params: Params): ZoneEffects {
  const blend = rideZoneBlend(offset, params);
  const speed =
    blend.pocket * params.zonePocketSpeedGain -
    blend.shoulder * params.zoneShoulderSpeedDrag -
    blend.tail * params.zoneTailSpeedDrag;
  const grip =
    blend.pocket * 1 +
    blend.shoulder * clamp(params.zoneShoulderGrip, 0, 1) +
    blend.tail * clamp(params.zoneTailGrip, 0, 1);
  // Steering authority only collapses in the broken tail; the shoulder keeps
  // full yaw authority (its weaker grip already softens rail/momentum).
  const tailLoss = 1 - clamp(params.zoneTailGrip, 0, 1);
  const control = 1 - blend.tail * tailLoss * 0.55;
  const score = blend.pocket * 1 + blend.shoulder * 0.55 + blend.tail * 0.08;
  return { blend, speed, grip, control, score };
}

export interface BindingStepInput {
  dt: number;
  wave: Wave;
  x: number;
  z: number;
  yaw: number;
  t: number;
  params: Params;
  /** 0..1 edge grip / rail bite. */
  rail: number;
  /** Smoothed foot pressure -1..1. */
  trim: number;
  /** Sustained carve line; cutbacks release the binding so turns change zone. */
  cutback: boolean;
  /** Confirmed kick-out or grace over-turn: unbind cleanly. */
  unbind: boolean;
}

export interface BindingStepResult {
  peelOffset: number;
  peelOffsetNorm: number;
  frontAlong: number;
  peelProgress: number;
  faceHeightM: number;
  facePos: number;
  zone: RideZone;
  zoneBlend: ZoneBlend;
  grip: number;
  control: number;
  score: number;
  zoneSpeed: number;
  /** World x displacement along the peel axis to apply this frame (m). */
  deltaAlong: number;
  /** 0..1 binding engagement (HUD/debug). */
  gate: number;
  active: boolean;
}

/** Critical first-order step factor for a rate k over dt (exact, dt-safe). */
function exactApproach(current: number, target: number, k: number, dt: number): number {
  if (dt <= 0 || k <= 1e-9) return current;
  return target + (current - target) * Math.exp(-k * dt);
}

export function stepRiderBinding(
  prev: { frontAlong: number; lastT: number; lastPeelSpeed: number; zone: RideZone } | null,
  input: BindingStepInput,
): BindingStepResult {
  const { wave, params } = input;
  const dt = Math.max(0, input.dt);
  const L = Math.max(wave.shoulderLength, 1);
  const peelDir = wave.peelDir >= 0 ? 1 : -1;
  const geometryFront = wavePeelFrontAlong(wave, input.t);
  // Integrate the front from the previous frame using the previous peel
  // speed: a live speed change never teleports the front coordinate, and the
  // first call anchors to the analytic geometry at the current time.
  let frontAlong = geometryFront;
  if (prev && Number.isFinite(prev.frontAlong) && prev.frontAlong >= 0) {
    if (Number.isFinite(prev.lastT) && input.t < prev.lastT) {
      frontAlong = geometryFront;
    } else {
      const elapsed = Number.isFinite(prev.lastT) ? Math.max(0, input.t - prev.lastT) : 0;
      const speed = Number.isFinite(prev.lastPeelSpeed) && prev.lastPeelSpeed > 0
        ? prev.lastPeelSpeed
        : Math.max(wave.peelSpeed, 0.05);
      frontAlong = clamp(prev.frontAlong + speed * elapsed, 0, L);
    }
  }
  const along = peelDir * (input.x - wave.peakX);
  const peelOffset = along - frontAlong;
  const remaining = Math.max(L - frontAlong, 1e-3);
  const faceHeightM = input.z - waveCrestZ(wave, input.t);
  const coords: PeelCoords = {
    along,
    frontAlong,
    remaining,
    peelOffset,
    peelOffsetNorm: peelOffset / L,
    peelProgress: frontAlong / L,
    faceHeightM,
    facePos: clamp(faceHeightM / Math.max(faceDepthScale(wave), 1e-3), 0, 2),
  };
  const prevZone: RideZone = prev?.zone ?? "pocket";
  const zone = classifyRideZone(peelOffset, params, prevZone);
  const effects = rideZoneEffects(peelOffset, params);

  // Binding gate: passive riders get only the small idle grip; active rail
  // bite / trim earns full grip. Heading toward the tail (cutback) releases
  // the spring, and a kick-out / grace over-turn unbinds completely.
  const fwd = { x: Math.sin(input.yaw), z: -Math.cos(input.yaw) };
  const headingAlong = fwd.x * peelDir;
  const dirGate = smoothstep(-0.25, 0.35, headingAlong);
  const activeGrip = clamp(0.8 * clamp(input.rail, 0, 1) + 0.3 * Math.abs(input.trim), 0, 1);
  let gate = (params.peelBindIdleGrip + (1 - params.peelBindIdleGrip) * activeGrip) * dirGate;
  if (input.cutback) gate *= 0.12;
  if (input.unbind) gate = 0;
  gate = clamp(gate, 0, 1);

  const target = params.peelPocketOffset;
  const kEff = Math.max(0, params.peelBindStiffness) * gate;
  let deltaAlong = 0;
  if (kEff > 1e-9 && dt > 0) {
    const desired = exactApproach(peelOffset, target, kEff, dt);
    deltaAlong = desired - peelOffset;
    const maxDelta = Math.max(0, params.peelBindMaxSpeed) * dt;
    deltaAlong = clamp(deltaAlong, -maxDelta, maxDelta);
  }
  return {
    peelOffset: coords.peelOffset,
    peelOffsetNorm: coords.peelOffsetNorm,
    frontAlong,
    peelProgress: coords.peelProgress,
    faceHeightM: coords.faceHeightM,
    facePos: coords.facePos,
    zone,
    zoneBlend: effects.blend,
    grip: effects.grip,
    control: effects.control,
    score: effects.score,
    zoneSpeed: effects.speed,
    deltaAlong,
    gate,
    // "Active" means the rider has earned meaningful grip beyond the passive
    // idle floor; the weak idle spring still drifts the rider slowly.
    active: gate > Math.max(params.peelBindIdleGrip + 0.02, 0.05) && !input.unbind,
  };
}
