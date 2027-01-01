// Wave geometry core — pure TypeScript, zero Three.js dependency.
//
// A multi-parameter analytic reef wave field. Each wave carries geometry
// parameters (peelAngle, peelSpeed, height, steepness, shoulderLength,
// consistency) — never collapsed into a single quality score. peelAngle is
// the reef contour angle; the breaking front's peel speed along the crest is
// derived from it (lower contour angle peels faster / closes out, higher
// angle gives a slower, longer wall). Geometry lives in world coordinates:
// the peak and shoulder extent are fixed in the world, the breaking front
// advances along the wave at peelSpeed, and the player or camera never moves
// the wave.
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
//   wall          the whole crest line reads as one broad reef wall: near-full
//                 height from the broken back through the head along the
//                 shoulder, easing down naturally at the tail — never a
//                 triangular mound peaked at the peak
//   head          the peak itself, where breaking starts; carries a gentle
//                 height rise so the player can read where the wave begins
//   tail          where the shoulder ends and fades into the continuing
//                 swell row
//   whitewater    broken part behind the breaking front, ageing from blanket
//                 through tearing and lace to veil by time-since-breaking
//   lip           the pitching curl of the breaking wall: a bump just
//                 shoreward of the crest line where the wave is actively
//                 pitching at the advancing front, scaling with height and
//                 steepness; ahead of the front the unbroken wall rises
//                 glassy-smooth into the same lip
//   spray         fine seaward crest-field tail blown off the pitching lip,
//                 rendered as scattered crest flecks just seaward of the lip
//   swell line    the crest line itself continues as unbroken rolling swell
//                 across the whole view on both sides of the breaking
//                 section (same period and travel speed); foam only where
//                 the wave is actually breaking
//
// Rendering and gameplay read these same equations. src/render/wave-glsl.ts
// generates the GLSL mirror from WAVE_SHAPE / LIFECYCLE / SEA_HEAVE_TERMS and
// test/parity.test.mjs numerically evaluates that generated GLSL against the
// CPU sample below.

import { seaHeightWithForecast, type ForecastInput } from "./forecast.ts";
import { DEFAULT_PARAMS, type Params } from "./params.ts";
import { range, rngFromSeed, rayleigh, rayleighWaveHeight, type Rng } from "./rng.ts";

export { DEFAULT_PARAMS };
export type { Params };
export { rayleigh, rayleighWaveHeight };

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
  heightScale: 2.9,
  // Broad-reef-wall crest envelope: the wave reads as one long, wide wall
  // with a gentle head and tail, not a mound peaked at the peak or a chain
  // of separate mounds. Ahead of the peak the wall holds full height over
  // wallHoldAhead of the shoulder, then eases down to wallTailLevel by the
  // shoulder end and fades to zero over shoulderEndFade — that fade is the
  // tail. Behind the peak the broken whitewater wall holds height over
  // wallBackHold of the back extent, eases to wallBackLevel by shoulderBack
  // and fades over shoulderBackFade. A gentle, broad gaussian rise at the
  // head (headRise over headWidth metres) marks the peak as a landmark
  // without separating it from the rest of the wall.
  wallHoldAhead: 0.74,
  wallTailLevel: 0.68,
  wallBackHold: 0.58,
  wallBackLevel: 0.82,
  headRise: 0.12,
  headWidth: 6,
  // Clean-face decay across the head: behind the peak the crest is broken
  // whitewater, not rideable face, so the face/steepness amplitude fades out
  // over shoulderBack metres while the wall height continues. Keeps the
  // peak-side takeoff harder than the open shoulder (catch-angle balance).
  faceBackDecay: 0.9,
  shoulderBack: 26,
  shoulderEndFade: 14,
  shoulderBackFade: 16,
  // Along-crest lumpiness floor: a weak wall carries a gentle height sway,
  // never separate mounds - the crest stays one continuous reef wall.
  consistencyLump: 0.26,
  lumpFreq: 0.3,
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
  // Lifecycle wall heights: raised so a forming wave already stands into a
  // readable wall + lip from the lineup timing (the old 0.25/0.75 kept the
  // approach a low hump until the last seconds before breaking).
  approachHeight: 0.42,
  formingHeight: 0.95,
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
  // Curling wall face: the shoreward face uses a power-law profile instead of
  // the symmetric gaussian, so the upper face is steep and holds water up
  // under the lip while the lower face eases into the trough (concave curl
  // the facet shading reads as curvature). The seaward back keeps the rounded
  // gaussian swell profile. Both branches are 1 at the crest line, so the
  // surface stays continuous. faceCurlPow 3.35 pushes the upper face close
  // to vertical under the lip so the wall reads as a wall from the lineup.
  faceCurlPow: 3.35,
  // Pitching-lip curl: a bump just shoreward of the crest line, live only
  // where the wave is actively pitching at the advancing front — it builds
  // over lipGateAhead metres ahead of the front, is full at the front, and
  // has collapsed by lipGateBack metres behind it. Amplitude scales with the
  // wall (height x heightScale) and with wave steepness, so bigger, steeper
  // waves curl harder; weak gutless waves stay soft-shouldered. Raised
  // amplitude/width and an earlier gate so the pitching lip is visible from
  // the lineup while the front is still building.
  lipCurlHeight: 0.36,
  lipCurlZ: 0.9,
  lipCurlWidth: 1.75,
  lipSteepFloor: 0.45,
  lipSteepGain: 0.55,
  lipGateAhead: 6.5,
  lipGateNear: 0.6,
  lipGateBackEdge: 0.3,
  lipGateBack: 2.8,
  // Crest lip line + spray (visual crest field only — no gameplay reads):
  // the thin crest line no longer dies exactly at the front. It survives
  // briefly over the fresh whitewater as breaking lace (crestBehindFade),
  // concentrates toward the advancing front (crestFrontBoost within
  // crestFrontSpan metres), and carries a seaward spray tail blown off the
  // pitching lip: sprayHeight tall, centred sprayZ seaward of the crest line,
  // sprayWidth wide, and gated to the actively breaking section (full within
  // sprayNear of the front, starting sprayAhead out, gone sprayBehind behind).
  crestBehindFade: 0.72,
  crestFrontBoost: 0.85,
  crestFrontSpan: 7,
  sprayHeight: 0.45,
  sprayZ: -1.2,
  sprayWidth: 2.0,
  sprayAhead: 12,
  sprayNear: 2.2,
  sprayBehind0: 0.15,
  sprayBehind: 2.2,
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

// Wave-continuity visibility (owner spec update: a wave never pops out of
// existence). Waves contribute to the world while their crest line is inside
// the visible band; at both band edges the wave's whole contribution fades
// over `fadeWidth` metres of crest travel and reaches exactly 0 AT the edge,
// so the active-wave cull is never visible. Shoreward, the whitewater keeps
// travelling with the crest through this fade — the closeout whitewater
// decays gradually over several board lengths instead of vanishing.
export const WAVE_VISIBILITY = {
  /** Metres seaward of the lineup where waves start contributing. */
  seawardEdge: -170,
  /** Metres shoreward of the lineup where waves stop contributing. */
  shoreEdge: 80,
  /** Metres of gradual decay before each edge (fade spans [edge - fadeWidth, edge]). */
  fadeWidth: 20,
} as const;

/** Gradual 0..1 visibility ramp at the band edges; 1 everywhere in between. */
export function waveVisibilityFade(crestZ: number): number {
  const v = WAVE_VISIBILITY;
  return (
    smoothstep(v.seawardEdge, v.seawardEdge + v.fadeWidth, crestZ) *
    (1 - smoothstep(v.shoreEdge - v.fadeWidth, v.shoreEdge, crestZ))
  );
}

/** Maximum number of waves uploaded to the GPU / sampled by CPU at once. */
export const MAX_ACTIVE_WAVES = 8;

// ---------------------------------------------------------------------------
// Forecast swell + two-component beat envelope (research model)
// ---------------------------------------------------------------------------
//
// Individual wave heights in a narrow-banded sea follow a Rayleigh
// distribution. With Hs the significant wave height (mean of the tallest
// third), the Rayleigh scale is sigma = Hs / 2:
//   p(H) = (H / sigma^2) * exp(-H^2 / (2 sigma^2))
// so E[H] = 0.6267 Hs and P(H > Hs) = exp(-2) ~= 0.135.
//
// Sets and lulls are not scheduled with a fixed wave count. Two swell trains
// with slightly different periods (periodS * (1 -/+ periodSpread)) superpose;
// their beat envelope cos^2(pi * beatFrequency * t + phase) slowly raises and
// lowers every arriving wave's height and quality while leaving the long-run
// mean and good-wave share at their configured targets. One beat cycle is
// one set: its first/last waves sit in the low envelope (lull edges), the
// middle of the set sits at the envelope peak. Set size is therefore an
// emergent result of beat period / arrival cadence, never a fixed count.

export const SWELL_BEAT = {
  /** Fraction by which the two swell periods differ from forecast periodS. */
  periodSpread: 0.14,
  /** Uniform jitter on each wave's arrival interval (fraction of carrier period). */
  arrivalJitter: 0.12,
  /** Uniform jitter on each wave's own period (fraction of forecast period). */
  periodJitter: 0.04,
  /** Peak height modulation depth: envelope high = 1+depth, low = 1-depth. */
  heightDepth: 0.25,
  /** Tilt of the conditional good-wave share across the envelope. */
  qualityTilt: 0.8,
} as const;

export interface SwellBeat {
  periodA: number;
  periodB: number;
  carrierPeriod: number;
  beatFrequency: number;
  beatPeriod: number;
}

/** The two slightly detuned swell components behind the forecast period. */
export function swellBeat(periodS: number): SwellBeat {
  const t = Math.max(periodS, 0.1);
  const spread = SWELL_BEAT.periodSpread;
  const periodA = t * (1 - spread);
  const periodB = t * (1 + spread);
  const fA = 1 / periodA;
  const fB = 1 / periodB;
  const carrierPeriod = 2 / (fA + fB);
  const beatFrequency = Math.abs(fA - fB);
  const beatPeriod = beatFrequency > 0 ? 1 / beatFrequency : t;
  return { periodA, periodB, carrierPeriod, beatFrequency, beatPeriod };
}

/** Normalised beat envelope 0..1 (time mean 0.5); 1 at set peak, 0 at lull centre. */
export function beatEnvelope(t: number, beat: SwellBeat, phase = 0): number {
  return 0.5 * (1 + Math.cos(2 * Math.PI * beat.beatFrequency * t + phase));
}

/**
 * Conditional good-wave share at a point in the beat envelope. The tilt
 * vanishes at goodWaveShare 0 and 1 and averages to the configured share over
 * a full beat cycle (envelope mean 0.5), so tuning stays linear and bounded.
 */
export function localGoodShare(goodWaveShare: number, envelope: number): number {
  const g = clamp(goodWaveShare, 0, 1);
  const e = clamp(envelope, 0, 1);
  return clamp(g + SWELL_BEAT.qualityTilt * g * (1 - g) * (2 * e - 1), 0, 1);
}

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
  /** Geometry parameters; peelSpeed is derived from peelAngle on generation. */
  height: number; // metres
  period: number; // seconds; sets wavelength and wave travel speed
  peelAngle: number; // degrees; reef contour angle (closeout tendency)
  peelSpeed: number; // m/s; breaking front advance along the wave, derived from peelAngle
  steepness: number; // 0..1 face steepness
  shoulderLength: number; // metres of unbroken rideable wall from the peak
  consistency: number; // 0..1 along-crest regularity
  /** Beat envelope 0..1 at arrival: 1 at a set peak, 0 at a lull centre. */
  envelope: number;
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
  /** Optional explicit override; generated waves derive it from peelAngle. */
  peelSpeed?: number;
  steepness: number;
  shoulderLength: number;
  consistency: number;
  peakX: number;
  peelDir: number;
  quality: WaveQuality;
  setIndex: number;
  indexInSet: number;
  setSize: number;
  /** Optional beat envelope metadata; defaults to 0.5 for hand-built waves. */
  envelope?: number;
}

export interface WaveSample {
  height: number; // metres above mean sea level
  steepness: number; // 0..1 face steepness factor
  foam: number; // 0..1 whitewater coverage mask
  face: number; // 0..1 unbroken face factor
  crest: number; // 0..1 crest lip-line + spray factor (visual crest field)
  foamAge: number; // seconds since the breaking front passed this point
  behindFront: number; // metres behind the breaking front (>0 broken side)
  envelope: number; // along-crest wall envelope (1 = full wall height, up to 1 + headRise at the head)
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

/**
 * Peel speed derived from the reef contour angle: a low contour angle
 * (closeout) runs fast along the crest, a high angle (long open wall) peels
 * slowly. The configured peel-angle span maps monotonically onto the
 * configured peel-speed range, so peelSpeed is never an independent draw.
 */
export function peelSpeedFromAngle(
  peelAngle: number,
  params: Pick<Params, "peelAngleMin" | "peelAngleMax" | "peelSpeedMin" | "peelSpeedMax"> = DEFAULT_PARAMS,
): number {
  const angleLo = Math.min(params.peelAngleMin, params.peelAngleMax);
  const angleHi = Math.max(params.peelAngleMin, params.peelAngleMax);
  const speedLo = Math.min(params.peelSpeedMin, params.peelSpeedMax);
  const speedHi = Math.max(params.peelSpeedMin, params.peelSpeedMax);
  const u = angleHi > angleLo ? clamp((peelAngle - angleLo) / (angleHi - angleLo), 0, 1) : 0.5;
  return speedHi - u * (speedHi - speedLo);
}

export function createWave(spec: WaveSpec): Wave {
  const peelDir = spec.peelDir >= 0 ? 1 : -1;
  const peelSpeed = Number.isFinite(spec.peelSpeed)
    ? Math.max(spec.peelSpeed as number, 0.05)
    : Math.max(peelSpeedFromAngle(spec.peelAngle), 0.05);
  const shoulderLength = Math.max(spec.shoulderLength, 1);
  const breakStart = spec.arrival - LIFECYCLE.breakLead;
  const breakEnd = breakStart + shoulderLength / peelSpeed;
  const closeEnd = breakEnd + LIFECYCLE.closeDuration;
  const endTime = closeEnd + LIFECYCLE.dissipateDuration;
  const peakZ = waveSpeed(spec) * (breakStart - spec.arrival);
  return {
    ...spec,
    envelope: spec.envelope ?? 0.5,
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
// Surf-report forecast input (Surfline-shaped)
// ---------------------------------------------------------------------------

// A clean forecast-shaped input so a live surf report (Surfline-style: swell
// height / period / direction, wind speed / direction, tide height) can drive
// wave conditions later. All values are physical with real units: metres,
// seconds, knots, compass degrees (direction the swell/wind comes FROM).
export interface SurfForecast {
  /** Surf-report wave height (face height), metres. Typical reef day 1-1.5. */
  swellHeight: number;
  /** Dominant swell period, seconds. */
  swellPeriod: number;
  /** Compass degrees the swell comes FROM (0 = N, 90 = E, 180 = S). */
  swellDirection: number;
  /** Wind speed, knots. */
  windSpeed: number;
  /** Compass degrees the wind blows FROM. */
  windDirection: number;
  /** Tide height relative to mean sea level, metres (-1.2 .. 1.2 typical). */
  tideHeight: number;
}

/** Compass bearing (degrees FROM) the reef faces open ocean: the direction a
 *  clean groundswell arrives from at this break. */
export const REEF_OFFSHORE_BEARING = 200;

/** Default forecast: a typical 1-1.5 m reef day (owner, 2026-12-31). */
export const TYPICAL_REEF_DAY: SurfForecast = {
  swellHeight: 1.25,
  swellPeriod: 11,
  swellDirection: 200,
  windSpeed: 8,
  windDirection: 190,
  tideHeight: 0.4,
};

function angularGapDeg(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
}

/** Convert a surf-report forecast into wave-generation params. Pure.
 *  TYPICAL_REEF_DAY maps onto DEFAULT_PARAMS (height band 1.0-1.5 m). */
export function forecastToParams(f: SurfForecast, base: Params = DEFAULT_PARAMS): Params {
  const out = { ...base };

  // Swell height -> wave height band (face height, metres). +-20% around the
  // report so sets read bigger/smaller than the day's average.
  const h = clamp(f.swellHeight, 0.2, 6);
  out.heightMin = clamp(0.8 * h, 0.2, 6);
  out.heightMax = clamp(1.2 * h, 0.25, 6.5);

  // Swell period -> period band (seconds): +-1.5 s around the report.
  const p = clamp(f.swellPeriod, 6, 22);
  out.periodMin = clamp(p - 1.5, 6, 22);
  out.periodMax = clamp(p + 1.5, 6.5, 22);

  // Wind: offshore (blowing FROM the same sector the swell comes FROM)
  // cleans the along-crest wall; onshore chops it up. Strength saturates at
  // 15 kt so gales do not run away with the shape.
  const windStrength = clamp(f.windSpeed / 15, 0, 1);
  const windAlign =
    (Math.cos((angularGapDeg(f.windDirection, f.swellDirection) * Math.PI) / 180) * windStrength);
  const offshore = Math.max(0, windAlign);
  const onshore = Math.max(0, -windAlign);
  out.consistencyMin = clamp(base.consistencyMin + 0.35 * offshore - 0.3 * onshore, 0, 1);
  out.consistencyMax = clamp(base.consistencyMax + 0.2 * offshore - 0.4 * onshore, 0, 1);

  // Swell direction vs the reef's offshore bearing: an aligned groundswell
  // exposes the reef (more good waves); shadowed angles reduce it.
  const exposure = clamp(
    Math.cos((angularGapDeg(f.swellDirection, REEF_OFFSHORE_BEARING) * Math.PI) / 180),
    0,
    1,
  );
  out.goodWaveShare = clamp(base.goodWaveShare * (0.55 + 0.45 * exposure), 0, 1);

  // Tide: mid tide breaks best on a reef; extreme lows/highs shorten the
  // rideable wall (tideHeight measured within +-1.2 m of mean sea level).
  const tideQuality = clamp(1 - Math.abs(f.tideHeight) / 1.2, 0, 1);
  out.shoulderLengthMin = base.shoulderLengthMin * (0.7 + 0.3 * tideQuality);
  out.shoulderLengthMax = base.shoulderLengthMax * (0.8 + 0.2 * tideQuality);

  // Turtle-roll threshold tracks the day's size: only waves clearly bigger
  // than the reported face height flip you.
  out.pushOverHeight = 1.3 * h;
  return out;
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
  // Broad-reef-wall envelope (see WAVE_SHAPE): one long wall along the crest
  // line with a readable head (the peak, where breaking starts) and tail
  // (where the shoulder fades) — never a mound that peaks at the peak and
  // decays both ways. The far-field swell row beyond both fades is handled
  // separately by the swellShare term below.
  const headBump =
    1 + s.headRise * Math.exp(-(along * along) / (s.headWidth * s.headWidth));
  const tailHold = shoulderLen * s.wallHoldAhead;
  const tailEase =
    1 - (1 - s.wallTailLevel) * smoothstep(tailHold, shoulderLen, along);
  const envAhead =
    tailEase *
    (1 - smoothstep(shoulderLen, shoulderLen + s.shoulderEndFade, along));
  const backHold = s.shoulderBack * s.wallBackHold;
  const backEase =
    1 - (1 - s.wallBackLevel) * smoothstep(backHold, s.shoulderBack, -along);
  const envBehind =
    backEase *
    (1 - smoothstep(s.shoulderBack, s.shoulderBack + s.shoulderBackFade, -along));
  const envelope = clamp(
    (along >= 0 ? envAhead : envBehind) * headBump,
    0,
    1 + s.headRise,
  );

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
  // Curling wall: shoreward face is a power-law profile — steeper upper face
  // that holds water up under the lip, easing into the trough below. The
  // seaward back stays a rounded rolling swell. Both are 1 at d = 0.
  const profile =
    d > 0
      ? Math.exp(-Math.pow(d / widthFace, s.faceCurlPow))
      : Math.exp(-(d * d) / (widthBack * widthBack));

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
      height: swell * waveVisibilityFade(crestZ),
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
  // Clean face lives on the shoulder side of the head; across the head into
  // the broken back the rideable face (and the steepness that comes with it)
  // fades out — that section is whitewater, not rideable wall.
  const faceBack =
    1 - s.faceBackDecay * smoothstep(0, s.shoulderBack, -along);
  const approachGate =
    s.faceApproachLo +
    s.faceApproachGain * smoothstep(s.faceApproachStart, s.faceApproachEnd, -crestZ);
  const face = clamp(faceBand * envelope * unbroken * faceBack * approachGate * closingFade, 0, 1);

  const steepBand = Math.exp(-(d * d) / (widthFace * widthFace * s.steepBandWidth));
  const steepness = clamp(
    steepBand *
      envelope *
      unbroken *
      faceBack *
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

  // Crest lip line + spray: the thin lip line along the unbroken crest, kept
  // faintly alive over the fresh whitewater just behind the front (breaking
  // lace), concentrated toward the actively breaking front, plus a seaward
  // spray tail blown off the pitching lip. Visual field only (crest flecks /
  // lace in the renderer and the sound's break energy) — gameplay gates read
  // foam/face/broken, which are unchanged.
  const crestBase =
    Math.exp(-(d * d) / (widthFace * widthFace * s.crestWidthFactor)) * envelope;
  const crestBehind = 1 - s.crestBehindFade * broken;
  const frontBoost =
    1 +
    s.crestFrontBoost *
      smoothstep(0, 1.5, breakAge) *
      (1 - smoothstep(0, s.crestFrontSpan, Math.abs(behindFront)));
  const crestLip =
    crestBase * crestBehind * frontBoost * closingFade *
    smoothstep(0, s.crestRise, breakAge) * lifeHeight;
  const spraySteep = 0.45 + 0.55 * w.steepness;
  const sprayGate =
    smoothstep(-s.sprayAhead, -s.sprayNear, behindFront) *
    (1 - smoothstep(s.sprayBehind0, s.sprayBehind, behindFront));
  const sprayDz = d - s.sprayZ;
  const crestSpray =
    s.sprayHeight * spraySteep * smoothstep(0, 1.5, breakAge) * closingFade *
    dissipate * envelope * lump * lifeHeight * sprayGate *
    Math.exp(-(sprayDz * sprayDz) / (s.sprayWidth * s.sprayWidth));
  const crest = clamp(crestLip + crestSpray, 0, 1);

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

  // Pitching-lip curl: a bump just shoreward of the crest line where the wave
  // is actively pitching at the breaking front. It builds ahead of the front,
  // is full at the front, and has collapsed a couple of metres behind it
  // (where the billow/whitewater takes over). Amplitude scales with the wall
  // height and the wave's own steepness; pre-break (brokenGate 0) and spent
  // waves carry no curl, so forming swell stays glassy-smooth.
  const lipSteep = s.lipSteepFloor + s.lipSteepGain * w.steepness;
  const lipGate =
    smoothstep(-s.lipGateAhead, -s.lipGateNear, behindFront) *
    (1 - smoothstep(s.lipGateBackEdge, s.lipGateBack, behindFront));
  const lipDz = d - s.lipCurlZ;
  const curl =
    w.height *
    s.heightScale *
    s.lipCurlHeight *
    lipSteep *
    brokenGate *
    closingFade *
    dissipate *
    envelope *
    lump *
    lifeHeight *
    lipGate *
    Math.exp(-(lipDz * lipDz) / (s.lipCurlWidth * s.lipCurlWidth));

  // Wave-continuity visibility (owner spec): every visible channel fades
  // gradually to 0 at the active-band edges, so the wave never pops out of
  // existence when the field stops listing it. Gate inputs (behindFront,
  // envelope, broken, foamAge) are unchanged.
  const visibility = waveVisibilityFade(crestZ);

  return {
    height: (base + billow + swell + curl) * visibility,
    steepness: steepness * visibility,
    foam: foam * visibility,
    face: face * visibility,
    crest: crest * visibility,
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
    steepness: readonly [number, number];
    shoulderLength: readonly [number, number];
    consistency: readonly [number, number];
  }
> = {
  closeout: {
    peelAngle: [0, 0.18],
    steepness: [0.65, 1],
    shoulderLength: [0, 0.22],
    consistency: [0.45, 0.8],
  },
  weak: {
    // <= 30 deg: below the documented rideable peel floor (30 deg at defaults 2..70).
    peelAngle: [0.25, (30 - 2) / (70 - 2)],
    steepness: [0.1, 0.5],
    shoulderLength: [0.1, 0.45],
    consistency: [0.3, 0.7],
  },
  average: {
    // 30-40 deg: rideable floor to the documented good-wave threshold.
    peelAngle: [(30 - 2) / (70 - 2), (40 - 2) / (70 - 2)],
    steepness: [0.3, 0.7],
    shoulderLength: [0.3, 0.65],
    consistency: [0.45, 0.85],
  },
  good: {
    // 40-66 deg: exactly the documented good-wave peel range (shared with exceptional).
    peelAngle: [(40 - 2) / (70 - 2), 0.85],
    steepness: [0.4, 0.8],
    shoulderLength: [0.5, 0.85],
    consistency: [0.6, 0.95],
  },
  exceptional: {
    peelAngle: [0.72, (66 - 2) / (70 - 2)],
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

function drawWave(
  params: Params,
  rng: Rng,
  id: string,
  seedLabel: string,
  arrival: number,
  peakOrigin: number,
  peakJitter: number,
  peelDir: number,
  beat: SwellBeat,
  beatPhase: number,
): Wave {
  const envelope = beatEnvelope(arrival, beat, beatPhase);
  const quality = drawQuality(rng, localGoodShare(params.goodWaveShare, envelope));
  const band = QUALITY_BANDS[quality];
  const period = Math.max(
    0.1,
    params.periodS * (1 + (rng() * 2 - 1) * SWELL_BEAT.periodJitter),
  );
  // Rayleigh height around forecast Hs, modulated by the beat envelope and
  // capped at the tallest-wave bound so no rogue outlier escapes the model.
  const rayleighHeight = rayleighWaveHeight(rng, params.swellHeightM);
  const heightFactor = 1 + SWELL_BEAT.heightDepth * (2 * envelope - 1);
  const heightCap = Math.max(params.heightMax, 0.05) * 1.15;
  const height = Math.min(heightCap, Math.max(1e-4, rayleighHeight * heightFactor));
  const peelAngle = drawBand(rng, band.peelAngle, params.peelAngleMin, params.peelAngleMax);
  // Peel speed is not an independent draw: it is derived from the reef
  // contour angle (peelAngle). The legacy RNG draw is still consumed so the
  // rest of the seeded sequence (sets, arrivals, heights, ...) stays stable.
  range(rng, params.peelSpeedMin, params.peelSpeedMax);
  const peelSpeed = peelSpeedFromAngle(peelAngle, params);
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
    envelope,
    peakX,
    peelDir,
    quality,
    setIndex: 0,
    indexInSet: 0,
    setSize: 1,
  });
}

/**
 * Group waves into emergent sets: one beat cycle is one set, bounded at the
 * envelope minima (lull centres). The first/last waves sit in the low
 * envelope, the middle sits at the set peak; set size is however many waves
 * the arrival cadence placed in that cycle, never a fixed draw.
 */
function assignSets(waves: Wave[], beat: SwellBeat, beatPhase: number): void {
  if (!waves.length) return;
  // Envelope minima occur where 2*pi*beatFrequency*t + phase = pi + 2*pi*k.
  const tMin0 = (0.5 - beatPhase / (2 * Math.PI)) * beat.beatPeriod;
  const groups = new Map<number, Wave[]>();
  for (const w of waves) {
    const cycle = Math.floor((w.arrival - tMin0) / beat.beatPeriod + 1e-9);
    let group = groups.get(cycle);
    if (!group) {
      group = [];
      groups.set(cycle, group);
    }
    group.push(w);
  }
  const cycles = [...groups.keys()].sort((a, b) => a - b);
  cycles.forEach((cycle, setIndex) => {
    const group = groups.get(cycle)!;
    group.forEach((w, indexInSet) => {
      w.setIndex = setIndex;
      w.indexInSet = indexInSet;
      w.setSize = group.length;
    });
  });
}

function nextArrivalInterval(rng: Rng, beat: SwellBeat): number {
  return beat.carrierPeriod * (1 + (rng() * 2 - 1) * SWELL_BEAT.arrivalJitter);
}

/** Generate `count` waves of the beat-driven train starting at `startTime`. Pure. */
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
  const beat = swellBeat(params.periodS);
  const beatPhase = rng() * Math.PI * 2;
  let t = startTime;
  let globalIndex = startIndex;
  while (waves.length < count) {
    const id = `${seedLabel}-${globalIndex}`;
    waves.push(
      drawWave(params, rng, id, seedLabel, t, peakOrigin, peakJitter, peelDir, beat, beatPhase),
    );
    globalIndex++;
    t += nextArrivalInterval(rng, beat);
  }
  assignSets(waves, beat, beatPhase);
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
  "swellHeightM",
  "periodS",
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
  private horizon = 0;
  private peakOrigin = 0;
  private peakJitter = 0;
  private peelDir = -1;
  private beat: SwellBeat = swellBeat(DEFAULT_PARAMS.periodS);
  private beatPhase = 0;

  constructor(params: Params, seed: string | number = "inwave") {
    this.params = { ...params };
    this.seedInput = seed;
    this.seedLabel = String(seed);
    this.rng = rngFromSeed(seed);
    this.resetStream();
    this.ensureUntil(1800);
  }

  private applyDerivedParams(): void {
    this.peelDir = this.params.peelDir >= 0 ? 1 : -1;
    this.peakOrigin = -this.peelDir * (22 + (this.params.peakJitter * 4) / 18);
    this.peakJitter = (this.params.peakJitter * 3.2) / 18;
  }

  private resetStream(): void {
    this.rng = rngFromSeed(this.seedInput);
    this.applyDerivedParams();
    this.beat = swellBeat(this.params.periodS);
    this.beatPhase = this.rng() * Math.PI * 2;
    this.waves = [];
    this.nextArrival = 20;
    this.nextIndex = 0;
  }

  setParams(p: Params): void {
    const next = { ...p };
    const changed = waveGenParamsChanged(this.params, next);
    this.params = next;
    if (!changed) return;
    // Regenerate deterministically from the seed so live ?tune edits to the
    // forecast swell, good-wave share and geometry ranges apply immediately.
    this.resetStream();
    this.ensureUntil(this.horizon);
  }

  private ensureUntil(limit: number): void {
    if (limit > this.horizon) this.horizon = limit;
    const p = this.params;
    let added = false;
    while (this.nextArrival < limit) {
      const id = `${this.seedLabel}-${this.nextIndex}`;
      this.waves.push(
        drawWave(
          p,
          this.rng,
          id,
          this.seedLabel,
          this.nextArrival,
          this.peakOrigin,
          this.peakJitter,
          this.peelDir,
          this.beat,
          this.beatPhase,
        ),
      );
      this.nextIndex++;
      this.nextArrival += nextArrivalInterval(this.rng, this.beat);
      added = true;
    }
    if (added) assignSets(this.waves, this.beat, this.beatPhase);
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
   * Waves that can contribute to the visible world band (crest z within
   * WAVE_VISIBILITY edges) at time t, nearest to the lineup first, capped at
   * MAX_ACTIVE_WAVES. Both CPU sampling and GPU uniform upload read this same
   * list so surface queries match the rendered surface.
   */
  activeWavesAt(t: number): readonly Wave[] {
    this.ensureUntil(t + 120);
    const active: { w: Wave; dist: number; idx: number }[] = [];
    const seawardEdge = WAVE_VISIBILITY.seawardEdge;
    const shoreEdge = WAVE_VISIBILITY.shoreEdge;
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i]!;
      if (t < waveStartTime(w) || t > w.endTime) continue;
      const crestZ = waveCrestZ(w, t);
      if (crestZ < seawardEdge || crestZ > shoreEdge) continue;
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
// Base sea swell (shared with GLSL)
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

export function seaHeight(
  x: number,
  z: number,
  t: number,
  heave = 1,
  forecast: ForecastInput | null | undefined = null,
): number {
  if (!forecast) {
    let y = 0;
    for (const term of SEA_HEAVE_TERMS) {
      y += term.amp * Math.sin(term.kx * x + term.kz * z - term.omega * t + term.phase);
    }
    return heave * y;
  }
  return seaHeightWithForecast(SEA_HEAVE_TERMS, x, z, t, heave, forecast);
}

// Board buoyancy lives in one place: src/board-physics.ts. Re-export the
// tested model here so legacy imports from wave.ts keep working while every
// caller (including src/scene.ts) shares the same live implementation.
export {
  BOARD_DIMS,
  NOSE_CLEARANCE,
  NOSE_DECK_OFFSET,
  NOSE_PROBE,
  allowsNoseSubmerge,
  initialBoardState,
  stepBoard,
} from "./board-physics.ts";
export type { BoardDims, BoardState, BoardStepOptions } from "./board-physics.ts";
