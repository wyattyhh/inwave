// Wave geometry core — pure TypeScript, zero Three.js dependency.
//
// A multi-parameter analytic reef wave field. Each wave carries independent
// geometry parameters (peelAngle, peelSpeed, height, steepness, shoulderLength,
// consistency) — never collapsed into a single quality score. Geometry lives
// in world coordinates: the peak and shoulder extent are fixed in the world,
// the breaking front advances along the wave at peelSpeed, and the player or
// camera never moves the wave.
//
// Coordinates: x along the reef. Facing shore (+z) the rider's right is -x,
// so a right-hander peels toward -x (peelDir defaults to -1). z toward shore,
// lineup near z = 0, waves travel in +z. y up.
//
// Wave geometry vocabulary (all world-fixed unless stated):
//   peak          world point where breaking starts (fixed)
//   breakingFront world point on the crest line advancing at peelSpeed
//   shoulder      unbroken rideable wall ahead of the front, ending at the
//                 world-fixed shoulder end (peakX + peelDir * shoulderLength)
//   whitewater    broken part behind the breaking front, ageing from blanket
//                 through tearing and lace to veil by time-since-breaking
//   swell line    the crest line itself continues as unbroken rolling swell
//                 across the whole view on both sides of the breaking
//                 section (same period and travel speed); foam only where
//                 the wave is actually breaking
//
// Rendering and gameplay read these same equations. src/render/wave-glsl.ts
// generates the GLSL mirror from WAVE_SHAPE / LIFECYCLE / SEA_HEAVE_TERMS and
// test/parity.test.mjs numerically evaluates that generated GLSL against the
// CPU sample below.

import { DEFAULT_PARAMS, type Params } from "./params.ts";
import { intRange, range, rngFromSeed, type Rng } from "./rng.ts";

export { DEFAULT_PARAMS };
export type { Params };

export { paletteAtHour, paletteAt } from "./time-color.ts";
export type { Palette, Rgb, PaletteTuning } from "./time-color.ts";
function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}


export const WAVE_SHAPE = {
  backRatio: 0.26,
  backMin: 11,
  faceRatio: 0.17,
  faceMin: 9,
  heightScale: 2.35,
  shoulderTaperStart: 0.25,
  shoulderTaperDrop: 0.92,
  shoulderBack: 26,
  shoulderEndFade: 10,
  shoulderBackFade: 12,
  consistencyLump: 0.4,
  lumpFreq: 0.42,
  steepBase: 0.55,
  steepGain: 0.9,
  steepBandWidth: 1.4,
  steepFloor: 0.35,
  steepRange: 0.65,
  steepLifeBase: 0.55,
  steepLifeGain: 0.45,
  shoalBase: 1.12,
  shoalGain: 0.3,
  shoalStart: 32,
  shoalEnd: 5,
  foamWidthRatio: 0.075,
  foamWidthMin: 6.5,
  foamCenter: 1.3,
  foamCascadeRatio: 1.35,
  foamBackRatio: 0.5,
  foamVeilAge: 9.5,
  foamFadeSpan: 1.9,
  billowHeight: 1.45,
  billowDecay: 12,
  billowWidthRatio: 1.2,
  closeoutPeelLo: 8,
  closeoutPeelHi: 40,
  edgeBase: 1.5,
  edgeCloseout: 6,
  brokenRise: 1.2,
  spentCollapseBase: 0.45,
  spentCollapseGain: 0.35,
  crestWidthFactor: 0.08,
  crestRise: 1.5,
  faceStart: -0.2,
  faceFull: 2.2,
  faceBandStart: 1.05,
  faceBandEnd: 2.0,
  faceApproachLo: 0.7,
  faceApproachGain: 0.3,
  faceApproachStart: 10,
  faceApproachEnd: 26,
  approachHeight: 0.25,
  formingHeight: 0.75,
  // Unbroken swell row: the crest line continues as rolling swell across the
  // whole view on both sides of the breaking section (same period, same
  // travel speed — the same wave), so the sea beside the rideable wall is a
  // continuing swell line, never calm flat water. Foam stays gated to the
  // broken section only. Fraction of the wave's own height the row carries.
  swellShare: 0.35,
  // Row-of-waves undulation of the swell line: its amplitude swings between
  // this floor and full swell at the wave's own wavelength along the crest,
  // so the crest line on BOTH sides of the breaking section reads as a
  // continuing row of waves instead of dropping fast into flat water.
  // Symmetric in along (left/right parity), crest of the undulation at the
  // breaking section so the wall blends into the row without a step.
  swellRowFloor: 0.35,
} as const;

export const LIFECYCLE = {
  /** Seconds before breaking that the wave starts standing up (forming). */
  formLead: 5,
  /** Seconds before lineup arrival that breaking starts at the peak. */
  breakLead: 16,
  /** Seconds before forming that the approaching swell becomes visible. */
  approachLead: 8,
  /** Seconds from the peel completing to the wave dissipating. */
  closeDuration: 3.5,
  /** Seconds the spent whitewater takes to dissipate after closing. */
  dissipateDuration: 12,
} as const;

/** Maximum number of waves uploaded to the GPU / sampled by CPU at once. */
export const MAX_ACTIVE_WAVES = 8;

// ---------------------------------------------------------------------------
// Wave parameter model
// ---------------------------------------------------------------------------

export type WaveQuality = "closeout" | "weak" | "average" | "good" | "exceptional";
export type LifecyclePhase = "approaching" | "forming" | "peeling" | "closing" | "dissipating";

export const QUALITY_ORDER: readonly WaveQuality[] = [
  "closeout",
  "weak",
  "average",
  "good",
  "exceptional",
];

export const LIFECYCLE_PHASES: readonly LifecyclePhase[] = [
  "approaching",
  "forming",
  "peeling",
  "closing",
  "dissipating",
];

export interface Wave {
  /** World ID: stable for a given seed and wave sequence. */
  id: string;
  seed: string;
  /** Time (s) the crest reaches the lineup (z = 0). */
  arrival: number;
  /** Independent geometry parameters. */
  height: number; // metres
  period: number; // seconds; sets wavelength and wave travel speed
  peelAngle: number; // degrees; closeout tendency / peel edge sharpness
  peelSpeed: number; // m/s; breaking front advance along the wave
  steepness: number; // 0..1 face steepness
  shoulderLength: number; // metres of unbroken rideable wall from the peak
  consistency: number; // 0..1 along-crest regularity
  /** World-fixed peak and peel direction. */
  peakX: number;
  peakZ: number;
  peelDir: number; // +1 peels +x, -1 peels -x (right-hander in this frame)
  /** Derived lifecycle timestamps (seconds). */
  breakStart: number;
  breakEnd: number;
  closeEnd: number;
  endTime: number;
  /** Set bookkeeping. */
  quality: WaveQuality;
  setIndex: number;
  indexInSet: number;
  setSize: number;
}

export interface WaveSpec {
  id: string;
  seed: string;
  arrival: number;
  height: number;
  period: number;
  peelAngle: number;
  peelSpeed: number;
  steepness: number;
  shoulderLength: number;
  consistency: number;
  peakX: number;
  peelDir: number;
  quality: WaveQuality;
  setIndex: number;
  indexInSet: number;
  setSize: number;
}

export interface WaveSample {
  height: number; // metres above mean sea level
  steepness: number; // 0..1 face steepness factor
  foam: number; // 0..1 whitewater coverage mask
  face: number; // 0..1 unbroken face factor
  crest: number; // 0..1 unbroken crest-top factor (crest foam gate)
  foamAge: number; // seconds since the breaking front passed this point
  behindFront: number; // metres behind the breaking front (>0 broken side)
  envelope: number; // 0..1 along-crest envelope
  broken: number; // 0..1 broken fraction
}

export interface WorldPoint {
  x: number;
  z: number;
}

export interface WaveGeometry {
  id: string;
  phase: LifecyclePhase;
  peelDir: number;
  peak: WorldPoint;
  breakingFront: WorldPoint;
  crestZ: number;
  shoulder: {
    startX: number;
    endX: number;
    length: number;
    remaining: number;
  };
  whitewater: {
    startX: number;
    endX: number;
    length: number;
    maxAge: number;
  };
  breakStart: number;
  breakEnd: number;
  closeEnd: number;
  endTime: number;
}

export function waveSpeed(w: Pick<Wave, "period">): number {
  return clamp(0.45 * w.period, 3.5, 6.5);
}

export function createWave(spec: WaveSpec): Wave {
  const peelDir = spec.peelDir >= 0 ? 1 : -1;
  const peelSpeed = Math.max(spec.peelSpeed, 0.05);
  const shoulderLength = Math.max(spec.shoulderLength, 1);
  const breakStart = spec.arrival - LIFECYCLE.breakLead;
  const breakEnd = breakStart + shoulderLength / peelSpeed;
  const closeEnd = breakEnd + LIFECYCLE.closeDuration;
  const endTime = closeEnd + LIFECYCLE.dissipateDuration;
  const peakZ = waveSpeed(spec) * (breakStart - spec.arrival);
  return {
    ...spec,
    peelDir,
    peelSpeed,
    shoulderLength,
    breakStart,
    breakEnd,
    closeEnd,
    endTime,
    peakZ,
  };
}

export function waveStartTime(w: Wave): number {
  return w.breakStart - LIFECYCLE.formLead - LIFECYCLE.approachLead;
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

export function wavePhase(w: Wave, t: number): LifecyclePhase {
  const formStart = w.breakStart - LIFECYCLE.formLead;
  if (t < formStart) return "approaching";
  if (t < w.breakStart) return "forming";
  if (t < w.breakEnd) return "peeling";
  if (t < w.closeEnd) return "closing";
  return "dissipating";
}

export interface WaveLifecycle {
  phase: LifecyclePhase;
  progress: number; // 0..1 inside the current phase
  formStart: number;
  breakStart: number;
  breakEnd: number;
  closeEnd: number;
  endTime: number;
}

export function waveLifecycle(w: Wave, t: number): WaveLifecycle {
  const formStart = w.breakStart - LIFECYCLE.formLead;
  const start = waveStartTime(w);
  const phase = wavePhase(w, t);
  let from = start;
  let to = formStart;
  if (phase === "forming") {
    from = formStart;
    to = w.breakStart;
  } else if (phase === "peeling") {
    from = w.breakStart;
    to = w.breakEnd;
  } else if (phase === "closing") {
    from = w.breakEnd;
    to = w.closeEnd;
  } else if (phase === "dissipating") {
    from = w.closeEnd;
    to = w.endTime;
  }
  const span = Math.max(to - from, 1e-6);
  return {
    phase,
    progress: clamp((t - from) / span, 0, 1),
    formStart,
    breakStart: w.breakStart,
    breakEnd: w.breakEnd,
    closeEnd: w.closeEnd,
    endTime: w.endTime,
  };
}

// ---------------------------------------------------------------------------
// World-fixed geometry vocabulary
// ---------------------------------------------------------------------------

/** Crest line z at time t (waves travel +z, lineup is z = 0). */
export function waveCrestZ(w: Wave, t: number): number {
  return waveSpeed(w) * (t - w.arrival);
}

/** World x of the breaking front: advances at peelSpeed, clamped at the shoulder end. */
export function breakingFrontX(w: Wave, t: number): number {
  const travelled = clamp((t - w.breakStart) * w.peelSpeed, 0, w.shoulderLength);
  return w.peakX + w.peelDir * travelled;
}

export function wavePeak(w: Wave): WorldPoint {
  return { x: w.peakX, z: w.peakZ };
}

export function waveGeometry(w: Wave, t: number): WaveGeometry {
  const crestZ = waveCrestZ(w, t);
  const frontX = breakingFrontX(w, t);
  const shoulderEndX = w.peakX + w.peelDir * w.shoulderLength;
  const remaining = Math.max(0, w.peelDir * (shoulderEndX - frontX));
  const whiteBackX = w.peakX - w.peelDir * WAVE_SHAPE.shoulderBack;
  const brokenLength = t < w.breakStart ? 0 : Math.max(0, w.peelDir * (frontX - whiteBackX));
  return {
    id: w.id,
    phase: wavePhase(w, t),
    peelDir: w.peelDir,
    peak: { x: w.peakX, z: w.peakZ },
    breakingFront: { x: frontX, z: crestZ },
    crestZ,
    shoulder: {
      startX: frontX,
      endX: shoulderEndX,
      length: w.shoulderLength,
      remaining,
    },
    whitewater: {
      startX: whiteBackX,
      endX: frontX,
      length: brokenLength,
      maxAge: Math.max(0, t - w.breakStart),
    },
    breakStart: w.breakStart,
    breakEnd: w.breakEnd,
    closeEnd: w.closeEnd,
    endTime: w.endTime,
  };
}

// ---------------------------------------------------------------------------
// Analytic surface sampling (mirrored by src/render/wave-glsl.ts)
// ---------------------------------------------------------------------------

function zeroSample(): WaveSample {
  return {
    height: 0,
    steepness: 0,
    foam: 0,
    face: 0,
    crest: 0,
    foamAge: 0,
    behindFront: 0,
    envelope: 0,
    broken: 0,
  };
}

/** Sample one wave's contribution at world point (x, z) and time t. */
export function sampleWave(w: Wave, x: number, z: number, t: number): WaveSample {
  const s = WAVE_SHAPE;
  const c = waveSpeed(w);
  const wavelength = c * w.period;
  const crestZ = c * (t - w.arrival);
  const d = z - crestZ;
  if (Math.abs(d) > wavelength * 0.55) return zeroSample();

  const formStart = w.breakStart - LIFECYCLE.formLead;
  const lifeStart = formStart - LIFECYCLE.approachLead;
  if (t < lifeStart || t > w.endTime) return zeroSample();

  const peelSpeed = Math.max(w.peelSpeed, 0.05);
  const frontAlong = clamp(peelSpeed * (t - w.breakStart), 0, w.shoulderLength);
  const along = w.peelDir * (x - w.peakX);
  const behindFront = frontAlong - along;

  const shoulderLen = Math.max(w.shoulderLength, 1);
  const envAhead =
    (1 - s.shoulderTaperDrop * smoothstep(shoulderLen * s.shoulderTaperStart, shoulderLen, along)) *
    (1 - smoothstep(shoulderLen, shoulderLen + s.shoulderEndFade, along));
  const envBehind =
    (1 - 0.9 * smoothstep(0, s.shoulderBack, -along)) *
    (1 - smoothstep(s.shoulderBack, s.shoulderBack + s.shoulderBackFade, -along));
  const envelope = along >= 0 ? envAhead : envBehind;

  const lump =
    1 - (1 - w.consistency) * s.consistencyLump * (0.5 - 0.5 * Math.cos(along * s.lumpFreq));

  const breakAge = t - w.breakStart;
  const brokenGate = smoothstep(0, s.brokenRise, breakAge);
  const closeout = 1 - smoothstep(s.closeoutPeelLo, s.closeoutPeelHi, w.peelAngle);
  const edge = s.edgeBase + s.edgeCloseout * closeout;
  const broken = smoothstep(-edge, edge, behindFront) * brokenGate;
  const unbroken = 1 - broken;

  const closingFade = 1 - smoothstep(w.breakEnd, w.closeEnd, t);
  const dissipate = 1 - smoothstep(w.closeEnd, w.endTime, t);
  const lifeHeight =
    s.approachHeight * smoothstep(lifeStart, formStart, t) +
    s.formingHeight * smoothstep(formStart, w.breakStart, t);

  const shoal =
    s.shoalBase + s.shoalGain * smoothstep(w.arrival - s.shoalStart, w.arrival - s.shoalEnd, t);

  const widthFace =
    Math.max(wavelength * s.faceRatio, s.faceMin) / (s.steepBase + s.steepGain * w.steepness);
  const widthBack = Math.max(wavelength * s.backRatio, s.backMin);
  const width = d > 0 ? widthFace : widthBack;
  const profile = Math.exp(-(d * d) / (width * width));

  // Unbroken swell row along the crest line: rounded profile (back width) so
  // it reads as rolling swell, modulated by the same consistency lump and
  // lifecycle height as the breaking section, plus a row-of-waves undulation
  // at the wave's own wavelength (crests of the undulation at along = 0, ±λ,
  // ±2λ …) so the line continues as a row of waves on both sides of the
  // breaking section instead of dropping fast into flat water.
  const profileSwell = Math.exp(-(d * d) / (widthBack * widthBack));
  const rowMod =
    s.swellRowFloor +
    (1 - s.swellRowFloor) * 0.5 * (1 + Math.cos((2 * Math.PI * along) / wavelength));
  const swell =
    w.height * s.heightScale * s.swellShare * shoal * profileSwell * rowMod * lump * lifeHeight * dissipate;

  if (envelope <= 0.005) {
    // Outside the breaking/rideable section the crest line still carries the
    // unbroken swell row (see swellShare) — the swell line continues along
    // the whole crest with the same rhythm; no foam, no face, no whitewater.
    const passTime = w.breakStart + Math.max(along, 0) / peelSpeed;
    return {
      height: swell,
      steepness: 0,
      foam: 0,
      face: 0,
      crest: 0,
      foamAge: Math.max(0, t - passTime),
      behindFront,
      envelope: 0,
      broken: 0,
    };
  }

  const faceBand =
    smoothstep(s.faceStart, s.faceFull, d) *
    (1 - smoothstep(widthFace * s.faceBandStart, widthFace * s.faceBandEnd, d));
  const approachGate =
    s.faceApproachLo +
    s.faceApproachGain * smoothstep(s.faceApproachStart, s.faceApproachEnd, -crestZ);
  const face = clamp(faceBand * envelope * unbroken * approachGate * closingFade, 0, 1);

  const steepBand = Math.exp(-(d * d) / (widthFace * widthFace * s.steepBandWidth));
  const steepness = clamp(
    steepBand *
      envelope *
      unbroken *
      (s.steepFloor + s.steepRange * w.steepness) *
      (s.steepLifeBase + s.steepLifeGain * smoothstep(formStart, w.breakStart, t)) *
      closingFade,
    0,
    1,
  );

  const passTime = w.breakStart + Math.max(along, 0) / peelSpeed;
  const foamAge = Math.max(0, t - passTime);
  const foamHalfWidth = Math.max(s.foamWidthMin, wavelength * s.foamWidthRatio);
  const foamDz = d - s.foamCenter;
  const shoreWidth = foamHalfWidth * (d > s.foamCenter ? s.foamCascadeRatio : s.foamBackRatio);
  const dzGate = Math.exp(-(foamDz * foamDz) / (shoreWidth * shoreWidth));
  const foamFade = 1 - smoothstep(s.foamVeilAge, s.foamVeilAge * s.foamFadeSpan, foamAge);
  const foam = clamp(broken * envelope * dzGate * foamFade * dissipate, 0, 1);

  const crest = clamp(
    Math.exp(-(d * d) / (widthFace * widthFace * s.crestWidthFactor)) *
      envelope *
      unbroken *
      closingFade *
      smoothstep(0, s.crestRise, breakAge) *
      lifeHeight,
    0,
    1,
  );

  const spent = smoothstep(0, 1, foamAge / s.foamVeilAge);
  const heightFactor =
    unbroken * closingFade +
    broken * (1 - s.spentCollapseBase - s.spentCollapseGain * spent) * dissipate;
  const base =
    w.height * s.heightScale * shoal * profile * envelope * lump * lifeHeight * heightFactor;
  const billowWidth = foamHalfWidth * s.billowWidthRatio;
  const billowDz = (d - s.foamCenter) / billowWidth;
  const billow =
    s.billowHeight *
    broken *
    envelope *
    Math.exp(-foamAge / s.billowDecay) *
    Math.exp(-(billowDz * billowDz)) *
    dissipate *
    lifeHeight;

  return {
    height: base + billow + swell,
    steepness,
    foam,
    face,
    crest,
    foamAge,
    behindFront,
    envelope,
    broken,
  };
}

export interface FieldSample {
  height: number;
  steepness: number;
  foam: number;
  face: number;
  crest: number;
  foamAge: number;
  behindFront: number;
}

// ---------------------------------------------------------------------------
// Set generation (deterministic, independent parameter draws)
// ---------------------------------------------------------------------------

export function qualityShares(goodWaveShare: number): Record<WaveQuality, number> {
  const g = clamp(goodWaveShare, 0, 1);
  const exceptional = g * 0.28;
  const good = g - exceptional;
  const rest = 1 - g;
  const closeout = rest * 0.26;
  const weak = rest * 0.3;
  const average = rest - closeout - weak;
  return { closeout, weak, average, good, exceptional };
}

// Normalised sub-intervals inside each parameter's configured [min, max].
// Each parameter is drawn independently; no single quality score exists.
const QUALITY_BANDS: Record<
  WaveQuality,
  {
    peelAngle: readonly [number, number];
    peelSpeed: readonly [number, number];
    steepness: readonly [number, number];
    shoulderLength: readonly [number, number];
    consistency: readonly [number, number];
  }
> = {
  closeout: {
    peelAngle: [0, 0.18],
    peelSpeed: [0.62, 0.95],
    steepness: [0.65, 1],
    shoulderLength: [0, 0.22],
    consistency: [0.45, 0.8],
  },
  weak: {
    // <= 30 deg: below the documented rideable peel floor (30 deg at defaults 2..70).
    peelAngle: [0.25, (30 - 2) / (70 - 2)],
    peelSpeed: [0.05, 0.45],
    steepness: [0.1, 0.5],
    shoulderLength: [0.1, 0.45],
    consistency: [0.3, 0.7],
  },
  average: {
    // 30-40 deg: rideable floor to the documented good-wave threshold.
    peelAngle: [(30 - 2) / (70 - 2), (40 - 2) / (70 - 2)],
    peelSpeed: [0.3, 0.7],
    steepness: [0.3, 0.7],
    shoulderLength: [0.3, 0.65],
    consistency: [0.45, 0.85],
  },
  good: {
    // 40-66 deg: exactly the documented good-wave peel range (shared with exceptional).
    peelAngle: [(40 - 2) / (70 - 2), 0.85],
    peelSpeed: [0.25, 0.65],
    steepness: [0.4, 0.8],
    shoulderLength: [0.5, 0.85],
    consistency: [0.6, 0.95],
  },
  exceptional: {
    peelAngle: [0.72, (66 - 2) / (70 - 2)],
    peelSpeed: [0.15, 0.5],
    steepness: [0.45, 0.85],
    shoulderLength: [0.72, 1],
    consistency: [0.8, 1],
  },
};

function drawQuality(rng: Rng, goodWaveShare: number): WaveQuality {
  const shares = qualityShares(goodWaveShare);
  const r = rng();
  let acc = 0;
  for (const q of QUALITY_ORDER) {
    acc += shares[q];
    if (r < acc) return q;
  }
  return "average";
}

function drawBand(
  rng: Rng,
  band: readonly [number, number],
  min: number,
  max: number,
): number {
  const lo = min + (max - min) * band[0];
  const hi = min + (max - min) * band[1];
  return range(rng, lo, hi);
}

function setEnvelope(setSize: number, indexInSet: number): number {
  return setSize === 1 ? 1 : 0.65 + 0.5 * Math.sin((Math.PI * (indexInSet + 0.5)) / setSize);
}

function drawWave(
  params: Params,
  rng: Rng,
  id: string,
  seedLabel: string,
  arrival: number,
  setIndex: number,
  indexInSet: number,
  setSize: number,
  peakOrigin: number,
  peakJitter: number,
  peelDir: number,
): Wave {
  const quality = drawQuality(rng, params.goodWaveShare);
  const band = QUALITY_BANDS[quality];
  const period = range(rng, params.periodMin, params.periodMax);
  const envelope = setEnvelope(setSize, indexInSet);
  const height = Math.min(
    params.heightMax * 1.15,
    range(rng, params.heightMin, params.heightMax) * envelope,
  );
  const peelAngle = drawBand(rng, band.peelAngle, params.peelAngleMin, params.peelAngleMax);
  const peelSpeed = drawBand(rng, band.peelSpeed, params.peelSpeedMin, params.peelSpeedMax);
  const steepness = drawBand(rng, band.steepness, params.steepnessMin, params.steepnessMax);
  const shoulderLength = drawBand(
    rng,
    band.shoulderLength,
    params.shoulderLengthMin,
    params.shoulderLengthMax,
  );
  const consistency = drawBand(
    rng,
    band.consistency,
    params.consistencyMin,
    params.consistencyMax,
  );
  const peakX = peakOrigin + range(rng, -peakJitter, peakJitter);
  return createWave({
    id,
    seed: seedLabel,
    arrival,
    height,
    period,
    peelAngle,
    peelSpeed,
    steepness,
    shoulderLength,
    consistency,
    peakX,
    peelDir,
    quality,
    setIndex,
    indexInSet,
    setSize,
  });
}

/** Generate `count` waves of scheduled sets starting at `startTime`. Pure. */
export function generateWaves(
  params: Params,
  rng: Rng,
  count: number,
  startTime: number,
  seedLabel = "inwave",
  startIndex = 0,
): Wave[] {
  const waves: Wave[] = [];
  const peelDir = params.peelDir >= 0 ? 1 : -1;
  const peakOrigin = -peelDir * (22 + (params.peakJitter * 4) / 18);
  const peakJitter = (params.peakJitter * 3.2) / 18;
  const setMin = Math.max(1, Math.floor(params.wavesPerSetMin));
  const setMax = Math.max(setMin, Math.floor(params.wavesPerSetMax));
  let t = startTime;
  let setIndex = 0;
  let globalIndex = startIndex;
  while (waves.length < count) {
    const setSize = intRange(rng, setMin, setMax);
    for (let i = 0; i < setSize && waves.length < count; i++) {
      const id = `${seedLabel}-${globalIndex}`;
      waves.push(
        drawWave(
          params,
          rng,
          id,
          seedLabel,
          t,
          setIndex,
          i,
          setSize,
          peakOrigin,
          peakJitter,
          peelDir,
        ),
      );
      globalIndex++;
      if (i < setSize - 1) {
        t += range(rng, params.waveGapMin, params.waveGapMax);
      } else {
        t += range(rng, params.lullMin, params.lullMax);
      }
    }
    setIndex++;
  }
  return waves;
}

export function isGoodWave(w: Wave): boolean {
  return w.quality === "good" || w.quality === "exceptional";
}

export function isCloseout(w: Wave): boolean {
  return w.quality === "closeout";
}

// ---------------------------------------------------------------------------
// Living wave field (deterministic per seed)
// ---------------------------------------------------------------------------

const WAVE_GEN_KEYS: readonly (keyof Params)[] = [
  "wavesPerSetMin",
  "wavesPerSetMax",
  "waveGapMin",
  "waveGapMax",
  "lullMin",
  "lullMax",
  "goodWaveShare",
  "peelAngleMin",
  "peelAngleMax",
  "peelSpeedMin",
  "peelSpeedMax",
  "heightMin",
  "heightMax",
  "steepnessMin",
  "steepnessMax",
  "shoulderLengthMin",
  "shoulderLengthMax",
  "consistencyMin",
  "consistencyMax",
  "periodMin",
  "periodMax",
  "peakJitter",
  "peelDir",
];

function waveGenParamsChanged(a: Params, b: Params): boolean {
  return WAVE_GEN_KEYS.some((key) => a[key] !== b[key]);
}

export class WaveField {
  private params: Params;
  private rng: Rng;
  private readonly seedLabel: string;
  private readonly seedInput: string | number;
  private waves: Wave[] = [];
  private nextArrival = 20;
  private nextIndex = 0;
  private setIndex = 0;
  private horizon = 0;
  private peakOrigin = 0;
  private peakJitter = 0;
  private peelDir = -1;

  constructor(params: Params, seed: string | number = "inwave") {
    this.params = { ...params };
    this.seedInput = seed;
    this.seedLabel = String(seed);
    this.rng = rngFromSeed(seed);
    this.applyDerivedParams();
    this.ensureUntil(1800);
  }

  private applyDerivedParams(): void {
    this.peelDir = this.params.peelDir >= 0 ? 1 : -1;
    this.peakOrigin = -this.peelDir * (22 + (this.params.peakJitter * 4) / 18);
    this.peakJitter = (this.params.peakJitter * 3.2) / 18;
  }

  setParams(p: Params): void {
    const next = { ...p };
    const changed = waveGenParamsChanged(this.params, next);
    this.params = next;
    if (!changed) return;
    // Regenerate deterministically from the seed so live ?tune edits to set
    // rhythm, good-wave share and geometry ranges apply immediately.
    this.rng = rngFromSeed(this.seedInput);
    this.waves = [];
    this.nextArrival = 20;
    this.nextIndex = 0;
    this.setIndex = 0;
    this.applyDerivedParams();
    this.ensureUntil(this.horizon);
  }

  private ensureUntil(limit: number): void {
    if (limit > this.horizon) this.horizon = limit;
    const p = this.params;
    const setMin = Math.max(1, Math.floor(p.wavesPerSetMin));
    const setMax = Math.max(setMin, Math.floor(p.wavesPerSetMax));
    while (this.nextArrival < limit) {
      const setSize = intRange(this.rng, setMin, setMax);
      for (let i = 0; i < setSize; i++) {
        const id = `${this.seedLabel}-${this.nextIndex}`;
        this.waves.push(
          drawWave(
            p,
            this.rng,
            id,
            this.seedLabel,
            this.nextArrival,
            this.setIndex,
            i,
            setSize,
            this.peakOrigin,
            this.peakJitter,
            this.peelDir,
          ),
        );
        this.nextIndex++;
        if (i < setSize - 1) {
          this.nextArrival += range(this.rng, p.waveGapMin, p.waveGapMax);
        } else {
          this.nextArrival += range(this.rng, p.lullMin, p.lullMax);
        }
      }
      this.setIndex++;
    }
  }

  /** Waves whose lifecycle overlaps [t - 4, t + 90], ordered by arrival. */
  wavesAt(t: number): readonly Wave[] {
    this.ensureUntil(t + 120);
    const out: Wave[] = [];
    for (const w of this.waves) {
      if (w.endTime < t - 4) continue;
      if (waveStartTime(w) > t + 90) break;
      out.push(w);
    }
    return out;
  }

  /**
   * Waves that can contribute to the visible world band (crest z in
   * [-170, 50]) at time t, nearest to the lineup first, capped at
   * MAX_ACTIVE_WAVES. Both CPU sampling and GPU uniform upload read this same
   * list so surface queries match the rendered surface.
   */
  activeWavesAt(t: number): readonly Wave[] {
    this.ensureUntil(t + 120);
    const active: { w: Wave; dist: number; idx: number }[] = [];
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i]!;
      if (t < waveStartTime(w) || t > w.endTime) continue;
      const crestZ = waveCrestZ(w, t);
      if (crestZ < -170 || crestZ > 50) continue;
      active.push({ w, dist: Math.abs(crestZ), idx: i });
    }
    active.sort((a, b) => a.dist - b.dist || a.idx - b.idx);
    return active.slice(0, MAX_ACTIVE_WAVES).map((entry) => entry.w);
  }

  /** Aggregate surface sample over the active wave list. */
  sample(x: number, z: number, t: number): FieldSample {
    const active = this.activeWavesAt(t);
    let height = 0;
    let steepness = 0;
    let foam = 0;
    let face = 0;
    let crest = 0;
    let foamAge = 0;
    let behindFront = 0;
    for (const w of active) {
      const s = sampleWave(w, x, z, t);
      height += s.height;
      if (s.steepness > steepness) steepness = s.steepness;
      if (s.face > face) face = s.face;
      if (s.crest > crest) crest = s.crest;
      if (s.foam > foam) {
        foam = s.foam;
        foamAge = s.foamAge;
        behindFront = s.behindFront;
      }
    }
    return { height, steepness, foam, face, crest, foamAge, behindFront };
  }

  /** World-fixed geometry snapshots for every active wave at time t. */
  geometryAt(t: number): WaveGeometry[] {
    return this.activeWavesAt(t).map((w) => waveGeometry(w, t));
  }
}

// ---------------------------------------------------------------------------
// Base sea swell (shared with GLSL) and board buoyancy physics
// ---------------------------------------------------------------------------

export const SEA_HEAVE_TERMS = [
  { amp: 0.115, kx: 0.071, kz: 0.113, omega: 0.56, phase: 0 },
  { amp: 0.075, kx: -0.094, kz: 0.079, omega: 0.47, phase: 1.7 },
  // Directions are spread across a fan (min pairwise gap >= 20 deg, mod 180).
  // Terms 1 and 3 used to run parallel within ~1 deg, producing standing
  // stripe moire in the noon glitter. Amplitudes, wavelengths (|k|), omegas
  // and phases are unchanged; only the propagation direction rotated.
  // Directions: 57.9, 140.0, 35.0, 115.0 deg.
  { amp: 0.043, kx: 0.232, kz: 0.1624, omega: 1.08, phase: 3.1 },
  { amp: 0.024, kx: -0.1737, kz: 0.3726, omega: 1.51, phase: 0.4 },
] as const;

export function seaHeight(x: number, z: number, t: number, heave = 1): number {
  let y = 0;
  for (const term of SEA_HEAVE_TERMS) {
    y += term.amp * Math.sin(term.kx * x + term.kz * z - term.omega * t + term.phase);
  }
  return heave * y;
}

export interface BoardState {
  heave: number;
  heaveVel: number;
  pitch: number;
  pitchVel: number;
  roll: number;
  rollVel: number;
}

export function initialBoardState(): BoardState {
  return {
    heave: 0,
    heaveVel: 0,
    pitch: 0,
    pitchVel: 0,
    roll: 0,
    rollVel: 0,
  };
}

export function stepBoard(
  s: BoardState,
  heightAt: (x: number, z: number) => number,
  dt: number,
): BoardState {
  const step = clamp(dt, 0, 0.05);
  const halfLength = 0.96;
  const halfWidth = 0.23;

  const hBow = heightAt(0, -halfLength); // nose is -z (forward)
  const hStern = heightAt(0, halfLength);
  const hRight = heightAt(halfWidth, 0);
  const hLeft = heightAt(-halfWidth, 0);
  const hCenter = heightAt(0, 0);
  const targetHeave = (hBow + hStern + hRight + hLeft + hCenter * 2) / 6 - 0.025;

  const targetPitch = Math.atan2(hBow - hStern, halfLength * 2);
  const targetRoll = Math.atan2(hRight - hLeft, halfWidth * 2);

  const heaveAcc = 30 * (targetHeave - s.heave) - 8.2 * s.heaveVel;
  const pitchAcc = 25 * (targetPitch - s.pitch) - 7.4 * s.pitchVel;
  const rollAcc = 31 * (targetRoll - s.roll) - 8.4 * s.rollVel;

  const heaveVel = s.heaveVel + heaveAcc * step;
  const pitchVel = s.pitchVel + pitchAcc * step;
  const rollVel = s.rollVel + rollAcc * step;

  let heave = s.heave + heaveVel * step;
  let pitch = s.pitch + pitchVel * step;
  let nextPitchVel = pitchVel;
  // The nose stays on the water: it does not submerge in normal
  // floating/paddling. Only a deliberate duck dive, turtle roll, or
  // nose dive (later milestones) may push it under.
  const noseDeckY = heave + Math.sin(pitch) * 1.08 + 0.075;
  const noseClearance = hBow + 0.012;
  if (noseDeckY < noseClearance) {
    const deficit = noseClearance - noseDeckY;
    heave += deficit * 0.65;
    pitch += deficit * 0.45;
    nextPitchVel += deficit * 1.6;
  }
  return {
    heave,
    heaveVel,
    pitch,
    pitchVel: nextPitchVel,
    roll: s.roll + rollVel * step,
    rollVel,
  };
}
