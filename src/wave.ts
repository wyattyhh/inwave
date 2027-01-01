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
import { range, rngFromSeed, rayleigh, rayleighWaveHeight, intRange, type Rng } from "./rng.ts";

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
  // the wave's explicit rideable width core (coreWidth), then eases down to
  // wallTailLevel by the shoulder end and fades to zero over shoulderEndFade
  // — that fade is the tail. wallHoldAhead is the default core-width ratio
  // for hand-built waves that do not set coreWidth explicitly. Behind the
  // peak the broken whitewater wall holds height over wallBackHold of the
  // back extent, eases to wallBackLevel by shoulderBack and fades over
  // shoulderBackFade. A gentle, broad gaussian rise at the head (headRise
  // over headWidth metres) marks the peak as a landmark without separating
  // it from the rest of the wall.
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
  // Distance truncation from the crest line, in wavelengths. The old hard
  // gate at 0.55 lambda stepped every channel to zero on one frame; the
  // contribution now fades smoothly to zero across [truncFadeRatio,
  // truncRatio] and is exactly zero beyond.
  truncRatio: 0.55,
  truncFadeRatio: 0.45,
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
  /** Board lengths of guaranteed full-visibility whitewater run after closeEnd (spec >= 5). */
  closeoutRunBoards: 5,
  /** Board length metres, mirrors BOARD_DIMS.length (parity-tested). */
  boardLength: 2.34,
} as const;

/** Per-wave shoreward fade end: never closer than closeoutRunBoards past closeEnd. */
export function waveShoreFadeEnd(w: Wave): number {
  const v = WAVE_VISIBILITY;
  const breakEnd = w.breakStart + Math.max(w.shoulderLength, 1) / Math.max(w.peelSpeed, 0.05);
  const closeEndCrestZ = waveSpeed(w) * (breakEnd + LIFECYCLE.closeDuration - w.arrival);
  const run = v.closeoutRunBoards * v.boardLength;
  return Math.max(v.shoreEdge, closeEndCrestZ + run + v.fadeWidth);
}

/** Gradual 0..1 visibility ramp at the band edges; 1 everywhere in between. */
export function waveVisibilityFade(crestZ: number, wave?: Wave): number {
  const v = WAVE_VISIBILITY;
  const shoreEnd = wave ? waveShoreFadeEnd(wave) : v.shoreEdge;
  return (
    smoothstep(v.seawardEdge, v.seawardEdge + v.fadeWidth, crestZ) *
    (1 - smoothstep(shoreEnd - v.fadeWidth, shoreEnd, crestZ))
  );
}

/**
 * Smooth 0..1 truncation window in the cross-crest (d) direction: 1 inside
 * `truncFadeRatio` wavelengths of the crest, easing to exactly 0 at
 * `truncRatio` wavelengths instead of stepping off a hard cutoff.
 */
export function waveTruncationFade(d: number, wavelength: number): number {
  const s = WAVE_SHAPE;
  const hi = wavelength * s.truncRatio;
  const dAbs = Math.abs(d);
  if (dAbs >= hi) return 0;
  return 1 - smoothstep(wavelength * s.truncFadeRatio, hi, dAbs);
}

/** Maximum number of waves uploaded to the GPU / sampled by CPU at once. */
export const MAX_ACTIVE_WAVES = 8;

// Cap-cull guard (owner rule: no wave, especially the ridden wave, may pop
// out of existence when the field holds more candidates than the 8-wave GPU
// budget). Selection is by a continuous importance score: visibility fade x
// lifecycle activity x a gentle near-lineup bonus (the ridden wall and the
// fresh breaking waves stay longest). Waves that are admitted or evicted
// carry a smooth per-wave fade (`capFade`, packed into the spare fourth
// uniform channel), ramped against the best excluded wave's score, so a wave
// can only appear/disappear while its contribution is already zero.
export const WAVE_CAP = {
  /** Bonus for waves near the lineup (protects the ridden wall under pressure). */
  lineupBonus: 0.06,
  lineupScale: 25,
  /** Explicit pin boost when the caller passes the ridden/protected wave. */
  protectedBoost: 4,
  /** Seconds for a displaced wave to fade out before its slot is reused. */
  fadeOutSeconds: 2.5,
  /** Seconds for a waiting wave to fade into its slot. */
  fadeInSeconds: 2.5,
} as const;

// ---------------------------------------------------------------------------
// Two-level set randomness (research model)
// ---------------------------------------------------------------------------
//
// Waves are generated in sets by a two-level random model (see the
// WaveSetScheduler below):
//   Level 1 (per set)  — set size, set energy (a 0..1 draw that bands the
//                        set's heights and tilts its good-wave share), the set
//                        quality class and the baseline height/period/
//                        direction/width/peel parameters are drawn once per
//                        set.
//   Level 2 (per wave) — each wave then jitters a small amount around the
//                        set baseline (height hump + small per-wave jitter,
//                        period, peel angle, width, steepness, consistency,
//                        peak position) and draws its in-set gap.
// Between sets the scheduler inserts a lull: a calm spell with no waves,
// whose duration is drawn inside the configured [lullMin, lullMax] bounds.
// The very first set after start/reset is fixed and deterministic: it is
// guaranteed good (rideable, pleasant heights) and consumes no randomness at
// all, so the opening experience is identical for every seed.

export const SET_RANDOMNESS = {
  /** Peak height modulation depth: set envelope high = 1+depth, low = 1-depth. */
  heightDepth: 0.25,
  /** Tilt of the conditional good-wave share across the set envelope. */
  qualityTilt: 0.8,
  /**
   * Level-1 set baseline period swing around the forecast period (fraction).
   * A set is generated from one period baseline, so all waves in the set share
   * the same swell rhythm; the next set draws a new baseline.
   */
  setPeriodJitter: 0.03,
  /** Level-2 period jitter around the set baseline (fraction, scaled by perWaveVariance). */
  perWavePeriodJitter: 0.008,
  /**
   * Fixed opening-set envelope hump: opening envelope = firstSetEnergy +
   * humpBoost * (hump - 0.5). Randomized sets use the zero-mean height hump
   * below (withinHeightHump) on top of their set baseline.
   */
  humpBoost: 0.3,
  /** Height hump amplitude across the set positions (fraction of set baseline). */
  withinHeightHump: 0.15,
  /** Level-2 height jitter span around the set baseline (fraction, scaled by perWaveVariance). */
  perWaveHeightJitter: 0.08,
  /** Level-2 peel-angle jitter around the set baseline (fraction of peel range, scaled by perWaveVariance). */
  perWavePeelJitter: 0.03,
  /** Level-2 steepness jitter around the set baseline (fraction of steepness range, scaled by perWaveVariance). */
  perWaveSteepnessJitter: 0.05,
  /** Level-2 shoulder-width jitter around the set baseline (fraction of shoulder range, scaled by perWaveVariance). */
  perWaveWidthJitter: 0.05,
  /** Level-2 core-width jitter around the set baseline (fraction of baseline core, scaled by perWaveVariance). */
  perWaveCoreJitter: 0.08,
  /** Level-2 consistency jitter around the set baseline (fraction of consistency range, scaled by perWaveVariance). */
  perWaveConsistencyJitter: 0.06,
  /** Level-2 peak-position jitter inside the set (fraction of peak jitter band, scaled by perWaveVariance). */
  perWavePeakJitter: 0.25,
} as const;

/**
 * Conditional good-wave share at a point in the set envelope. The tilt
 * vanishes at goodWaveShare 0 and 1 and averages to the configured share over
 * the envelope distribution (mean envelope 0.5), so tuning stays linear and
 * bounded.
 */
export function localGoodShare(goodWaveShare: number, envelope: number): number {
  const g = clamp(goodWaveShare, 0, 1);
  const e = clamp(envelope, 0, 1);
  return clamp(SET_RANDOMNESS.qualityTilt * g * (1 - g) * (2 * e - 1) + g, 0, 1);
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
  /** Beat/set envelope 0..1: 1 at a strong set peak, 0 at a weak set. */
  envelope: number;
  /** Level-1 set energy draw this wave's set was generated from (0..1). */
  setEnergy: number;
  /**
   * Rideable width core (metres): the along-strip distance past the peak over
   * which the face holds full rideable quality before easing into the
   * shoulder tail. Distinct from the total/shoulder width (shoulderLength);
   * the wall envelope tapers across [coreWidth, shoulderLength].
   */
  coreWidth: number;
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
  /**
   * Transient render weight 0..1 written by WaveField.activeWavesAt(t) as the
   * cap-cull guard; default 1 when absent. Mirrored to GLSL misc.w.
   */
  capFade?: number;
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
  /** Optional beat/set envelope metadata; defaults to 0.5 for hand-built waves. */
  envelope?: number;
  /** Optional set energy metadata; defaults to 0.5 for hand-built waves. */
  setEnergy?: number;
  /**
   * Optional explicit rideable core width (metres past the peak). Defaults to
   * the legacy wall hold (shoulderLength * WAVE_SHAPE.wallHoldAhead) so
   * hand-built waves render exactly as before the core became explicit.
   */
  coreWidth?: number;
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
  core: number; // 0..1 rideable width-core taper at this along-strip position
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
  /** Peel-point progression along the strip (0..1 of the shoulder length). */
  peelProgress: number;
  /** Open rideable core ahead of the breaking front (world x span + width). */
  core: {
    startX: number;
    endX: number;
    width: number;
  };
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
  const coreWidth = Number.isFinite(spec.coreWidth)
    ? clamp(spec.coreWidth as number, 1, shoulderLength)
    : Math.min(shoulderLength, Math.max(1, shoulderLength * WAVE_SHAPE.wallHoldAhead));
  const breakStart = spec.arrival - LIFECYCLE.breakLead;
  const breakEnd = breakStart + shoulderLength / peelSpeed;
  const closeEnd = breakEnd + LIFECYCLE.closeDuration;
  const endTime = closeEnd + LIFECYCLE.dissipateDuration;
  const peakZ = waveSpeed(spec) * (breakStart - spec.arrival);
  return {
    ...spec,
    envelope: spec.envelope ?? 0.5,
    setEnergy: spec.setEnergy ?? 0.5,
    peelDir,
    peelSpeed,
    shoulderLength,
    coreWidth,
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

// ---------------------------------------------------------------------------
// Long-strip wave entity: peel point + rideable width core
// ---------------------------------------------------------------------------
//
// A wave is one persistent strip anchored in the world: its shape, energy and
// core are fixed state at creation and every derived quantity is a pure
// function of time, so nothing is regenerated per frame and nothing jumps.
// The peel point advances along the strip at the wave's peelSpeed (a
// controlled, tunable speed; direction from peelDir) and divides the strip
// into the broken whitewater behind it and the open face ahead of it. The
// width core is the along-strip distance past the peak over which the face
// holds full rideable quality, tapering smoothly into the shoulder tail.

/** Peel point state at time t: pure in t, so progression is frame-rate independent. */
export interface PeelPoint {
  /** Along-strip distance from the peak (metres, clamped to the shoulder). */
  along: number;
  /** World position of the peel point on the crest line. */
  x: number;
  z: number;
  /** 0..1 fraction of the strip the peel has traversed. */
  progress: number;
}

export function peelPoint(w: Wave, t: number): PeelPoint {
  const along = clamp((t - w.breakStart) * w.peelSpeed, 0, w.shoulderLength);
  return {
    along,
    x: w.peakX + w.peelDir * along,
    z: waveCrestZ(w, t),
    progress: clamp(along / Math.max(w.shoulderLength, 1e-6), 0, 1),
  };
}

/**
 * Rideable-core taper factor along the strip (1 = full-quality core, easing
 * smoothly to wallTailLevel by the shoulder end). Pure in `along`; the wall
 * envelope multiplies this so a shorter core shortens the full-height wall.
 */
export function coreTaperAt(
  w: Pick<Wave, "coreWidth" | "shoulderLength">,
  along: number,
): number {
  const shoulderLen = Math.max(w.shoulderLength, 1);
  const hold = clamp(w.coreWidth, 1, shoulderLen);
  return 1 - (1 - WAVE_SHAPE.wallTailLevel) * smoothstep(hold, shoulderLen, along);
}

export function wavePeak(w: Wave): WorldPoint {
  return { x: w.peakX, z: w.peakZ };
}

export function waveGeometry(w: Wave, t: number): WaveGeometry {
  const crestZ = waveCrestZ(w, t);
  const frontX = breakingFrontX(w, t);
  const peel = peelPoint(w, t);
  const shoulderEndX = w.peakX + w.peelDir * w.shoulderLength;
  const remaining = Math.max(0, w.peelDir * (shoulderEndX - frontX));
  // Open core: from the peel point to the end of the width core. Before the
  // peel reaches the core end the whole core is open ahead of the front;
  // afterwards the core end is world-fixed and the front eats into it.
  const coreEndAlong = Math.max(peel.along, w.coreWidth);
  const coreEndX = w.peakX + w.peelDir * Math.min(coreEndAlong, w.shoulderLength);
  const whiteBackX = w.peakX - w.peelDir * WAVE_SHAPE.shoulderBack;
  const brokenLength = t < w.breakStart ? 0 : Math.max(0, w.peelDir * (frontX - whiteBackX));
  return {
    id: w.id,
    phase: wavePhase(w, t),
    peelDir: w.peelDir,
    peak: { x: w.peakX, z: w.peakZ },
    breakingFront: { x: frontX, z: crestZ },
    crestZ,
    peelProgress: peel.progress,
    core: {
      startX: frontX,
      endX: coreEndX,
      width: Math.max(0, w.peelDir * (coreEndX - frontX)),
    },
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
    core: 0,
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
  const dAbs = Math.abs(d);
  if (dAbs >= wavelength * s.truncRatio) return zeroSample();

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
  // decays both ways. The full-height hold is the wave's explicit rideable
  // width core (coreWidth): the wall holds full height across the core, then
  // eases across the remaining strip via the core taper. The far-field swell
  // row beyond both fades is handled separately by the swellShare term below.
  const headBump =
    1 + s.headRise * Math.exp(-(along * along) / (s.headWidth * s.headWidth));
  const tailEase = coreTaperAt(w, along);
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
  // Life onset: face/steepness ease in over the approach ramp instead of
  // stepping in at the wave's first visible frame.
  const lifeRise = smoothstep(lifeStart, formStart, t);
  const face = clamp(faceBand * envelope * unbroken * faceBack * approachGate * closingFade * lifeRise, 0, 1);

  const steepBand = Math.exp(-(d * d) / (widthFace * widthFace * s.steepBandWidth));
  const steepness = clamp(
    steepBand *
      envelope *
      unbroken *
      faceBack *
      (s.steepFloor + s.steepRange * w.steepness) *
      (s.steepLifeBase + s.steepLifeGain * smoothstep(formStart, w.breakStart, t)) *
      closingFade *
      lifeRise,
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
  const visibility =
    waveVisibilityFade(crestZ, w) * waveTruncationFade(d, wavelength) * (w.capFade ?? 1);

  return {
    height: (base + billow + swell + curl) * visibility,
    steepness: steepness * visibility,
    foam: foam * visibility,
    face: face * visibility,
    crest: crest * visibility,
    foamAge,
    behindFront,
    envelope,
    core: coreTaperAt(w, along),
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
  /** Rideable width-core taper of the strongest contributing wave (0..1). */
  core: number;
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

/**
 * Per-quality scale on the drawn core width: closeouts have a short rideable
 * core, exceptional walls hold the full drawn width. The core stays capped at
 * the wave's shoulder length.
 */
const CORE_QUALITY_FACTOR: Record<WaveQuality, number> = {
  closeout: 0.35,
  weak: 0.6,
  average: 0.85,
  good: 1,
  exceptional: 1.05,
};

/** Fixed (RNG-free) fraction draws for the guaranteed opening set. */
const FIRST_SET_FRACTIONS = {
  peelAngle: 0.6,
  steepness: 0.6,
  shoulderLength: 0.85,
  consistency: 0.9,
  coreWidth: 0.8,
  /** Heights sit between 55% and 90% of the day's height band. */
  heightLo: 0.55,
  heightSpan: 0.35,
} as const;

/** Quality pattern of the fixed opening set (always good or exceptional). */
const FIRST_SET_QUALITY: readonly WaveQuality[] = [
  "exceptional",
  "good",
  "good",
  "exceptional",
];

function bandFraction(
  band: readonly [number, number],
  min: number,
  max: number,
  fraction: number,
): number {
  const f = clamp(fraction, 0, 1);
  return min + (max - min) * (band[0] + (band[1] - band[0]) * f);
}

/**
 * Clamp a jittered within-set value inside its quality band. The tiny inset
 * keeps a band boundary (e.g. average <= 40 deg vs good >= 40 deg) from
 * landing on the neighbouring class through floating-point rounding.
 */
function clampBand(value: number, lo: number, hi: number): number {
  const a = Math.min(lo, hi);
  const b = Math.max(lo, hi);
  const inset = Math.min(1e-6, (b - a) * 0.01);
  return clamp(value, a + inset, b - inset);
}

/**
 * Within-set envelope hump: first/last waves of a set sit lower, the middle
 * sits at the set peak. A single-wave set reads as a full peak.
 */
function setHump(positionInSet: number, setSize: number): number {
  return setSize > 1
    ? 0.5 - 0.5 * Math.cos((2 * Math.PI * positionInSet) / setSize)
    : 1;
}

/**
 * Two-level set generator (level 1 = the set, level 2 = each wave inside it).
 *
 * A single stateful scheduler drives both the pure `generateWaves` helper and
 * the live `WaveField`, so both always produce the identical schedule for a
 * seed. State advances one wave per `next()` call; arrivals move forward
 * monotonically through in-set gaps and inter-set lulls.
 *
 * The first set it emits is the fixed opening set: deterministic (consumes no
 * randomness), guaranteed good, arriving without a preceding lull, so the
 * opening experience is reliable on every seed. Every later set draws its
 * level-1 properties (size, energy), inserts a randomized lull first, then
 * draws each wave at level 2 around the set values.
 */
export class WaveSetScheduler {
  private readonly params: Params;
  private readonly rng: Rng;
  private readonly seedLabel: string;
  private nextIndex: number;
  private nextArrival: number;
  private setIndex = 0;
  private positionInSet = 0;
  private setSize = 1;
  private setEnergy = 0.5;
  private wavesLeft = 0;
  private readonly peakOrigin: number;
  private readonly peakJitter: number;
  private readonly peelDir: number;
  // Level-1 set baseline: drawn once per set, every wave in the set jitters
  // only a small amount around these values.
  private setQuality: WaveQuality = "good";
  private setHeight = 0;
  private setPeriod = 9;
  private setPeelDir = -1;
  private setPeakX = 0;
  private setPeelAngle = 45;
  private setSteepness = 0.6;
  private setShoulderLength = 30;
  private setConsistency = 0.8;
  private setCoreWidth = 20;

  constructor(
    params: Params,
    rng: Rng,
    seedLabel = "inwave",
    startTime = 20,
    startIndex = 0,
  ) {
    this.params = params;
    this.rng = rng;
    this.seedLabel = seedLabel;
    this.nextIndex = startIndex;
    this.nextArrival = startTime;
    this.peelDir = params.peelDir >= 0 ? 1 : -1;
    this.peakOrigin = -this.peelDir * (22 + (params.peakJitter * 4) / 18);
    this.peakJitter = (params.peakJitter * 3.2) / 18;
  }

  /** Arrival time the next `next()` call will emit (drives look-ahead buffering). */
  get nextWaveArrival(): number {
    return this.nextArrival;
  }

  private beginSet(): void {
    if (this.setIndex > 0) {
      // Lull before every set after the opening one: a calm spell inside the
      // configured bounds, then the level-1 draws for the new set.
      this.nextArrival += range(
        this.rng,
        Math.min(this.params.lullMin, this.params.lullMax),
        Math.max(this.params.lullMin, this.params.lullMax),
      );
      this.setSize = intRange(
        this.rng,
        Math.min(this.params.wavesPerSetMin, this.params.wavesPerSetMax),
        Math.max(this.params.wavesPerSetMin, this.params.wavesPerSetMax),
      );
      this.setEnergy = range(
        this.rng,
        Math.min(this.params.setEnergyMin, this.params.setEnergyMax),
        Math.max(this.params.setEnergyMin, this.params.setEnergyMax),
      );
      this.drawSetBaseline();
    } else {
      // Fixed opening set: no lull, no randomness, guaranteed good.
      this.setSize = Math.max(1, Math.round(this.params.firstSetSize));
      this.setEnergy = clamp(this.params.firstSetEnergy, 0, 1);
    }
    this.positionInSet = 0;
    this.wavesLeft = this.setSize;
  }

  /**
   * Level-1 draw: the set's baseline parameters (height, period, direction,
   * width, peel) plus the set's quality class, all drawn once before its
   * waves. Every wave in the set is generated by small level-2 jitter around
   * these values, so waves within a set read as one consistent group while
   * the next set gets a fresh baseline.
   */
  private drawSetBaseline(): void {
    const p = this.params;
    const rng = this.rng;
    // Quality is drawn from the set energy envelope, so strong sets carry a
    // better good-wave share while the long-run share stays goodWaveShare.
    this.setQuality = drawQuality(rng, localGoodShare(p.goodWaveShare, clamp(this.setEnergy, 0, 1)));
    const band = QUALITY_BANDS[this.setQuality];
    const heightCap = Math.max(p.heightMax, 0.05) * 1.15;
    const rayleighHeight = rayleighWaveHeight(rng, p.swellHeightM);
    const heightFactor = 1 + SET_RANDOMNESS.heightDepth * (2 * this.setEnergy - 1);
    this.setHeight = Math.min(heightCap, Math.max(1e-4, rayleighHeight * heightFactor));
    this.setPeriod = Math.max(
      0.1,
      p.periodS * (1 + (rng() * 2 - 1) * SET_RANDOMNESS.setPeriodJitter),
    );
    // Direction baseline: the set's peel direction and peak anchor.
    this.setPeelDir = rng() < 0.5 ? 1 : -1;
    const peakJitter = (p.peakJitter * 3.2) / 18;
    const origin = -this.setPeelDir * (22 + (p.peakJitter * 4) / 18);
    this.setPeakX = origin + range(rng, -peakJitter, peakJitter);
    this.setPeelAngle = drawBand(rng, band.peelAngle, p.peelAngleMin, p.peelAngleMax);
    this.setSteepness = drawBand(rng, band.steepness, p.steepnessMin, p.steepnessMax);
    this.setShoulderLength = Math.max(
      1,
      drawBand(rng, band.shoulderLength, p.shoulderLengthMin, p.shoulderLengthMax),
    );
    this.setConsistency = drawBand(rng, band.consistency, p.consistencyMin, p.consistencyMax);
    const coreLo = Math.min(p.coreWidthMin, p.coreWidthMax);
    const coreHi = Math.max(p.coreWidthMin, p.coreWidthMax);
    this.setCoreWidth = Math.max(
      1,
      Math.min(
        range(rng, coreLo, coreHi) * CORE_QUALITY_FACTOR[this.setQuality],
        this.setShoulderLength,
      ),
    );
  }

  /** Draw one wave of the fixed, deterministic opening set (no RNG calls). */
  private drawFirstSetWave(): Wave {
    const p = this.params;
    const i = this.positionInSet;
    const quality = FIRST_SET_QUALITY[i % FIRST_SET_QUALITY.length]!;
    const band = QUALITY_BANDS[quality];
    const f = FIRST_SET_FRACTIONS;
    const envelope = clamp(
      this.setEnergy + SET_RANDOMNESS.humpBoost * (setHump(i, this.setSize) - 0.5),
      0,
      1,
    );
    const shoulderLength = bandFraction(
      band.shoulderLength,
      p.shoulderLengthMin,
      p.shoulderLengthMax,
      f.shoulderLength,
    );
    // Pleasant opening heights: a mid-band height that rises with the set
    // energy and the within-set hump, always inside the day's height band.
    const height = clamp(
      p.heightMin +
        (p.heightMax - p.heightMin) *
          clamp(
            (f.heightLo + f.heightSpan * setHump(i, this.setSize)) *
              (0.5 + this.setEnergy * 0.7),
            0.1,
            1,
          ),
      0.2,
      Math.max(p.heightMax, 0.05) * 1.15,
    );
    return createWave({
      id: `${this.seedLabel}-${this.nextIndex++}`,
      seed: this.seedLabel,
      arrival: this.nextArrival,
      height,
      period: p.periodS,
      peelAngle: bandFraction(band.peelAngle, p.peelAngleMin, p.peelAngleMax, f.peelAngle),
      // Peel speed derives from the reef contour angle under the LIVE tuning
      // ranges (createWave's default derivation would use DEFAULT_PARAMS).
      peelSpeed: Math.max(
        peelSpeedFromAngle(
          bandFraction(band.peelAngle, p.peelAngleMin, p.peelAngleMax, f.peelAngle),
          p,
        ),
        0.05,
      ),
      steepness: bandFraction(band.steepness, p.steepnessMin, p.steepnessMax, f.steepness),
      shoulderLength,
      consistency: bandFraction(
        band.consistency,
        p.consistencyMin,
        p.consistencyMax,
        f.consistency,
      ),
      coreWidth: Math.max(1, Math.min(shoulderLength * f.coreWidth, shoulderLength)),
      envelope,
      setEnergy: this.setEnergy,
      peakX: this.peakOrigin,
      peelDir: this.peelDir,
      quality,
      setIndex: this.setIndex,
      indexInSet: i,
      setSize: this.setSize,
    });
  }

  /** Draw one randomized (level-2) wave around the current set's baseline. */
  private drawRandomWave(): Wave {
    const p = this.params;
    const rng = this.rng;
    const variance = clamp(p.perWaveVariance, 0, 1);
    // Set envelope is the level-1 set energy; within-set waves share it.
    const envelope = clamp(this.setEnergy, 0, 1);
    const hump = setHump(this.positionInSet, this.setSize);
    let humpMean = 0;
    for (let i = 0; i < this.setSize; i++) humpMean += setHump(i, this.setSize);
    humpMean /= Math.max(1, this.setSize);
    const humpFactor = 1 + SET_RANDOMNESS.withinHeightHump * (hump - humpMean);
    const band = QUALITY_BANDS[this.setQuality];
    const heightCap = Math.max(p.heightMax, 0.05) * 1.15;
    const heightJitter = 1 + SET_RANDOMNESS.perWaveHeightJitter * variance * (rng() * 2 - 1);
    const height = Math.min(
      heightCap,
      Math.max(1e-4, this.setHeight * humpFactor * heightJitter),
    );
    const period = Math.max(
      0.1,
      this.setPeriod *
        (1 + (rng() * 2 - 1) * SET_RANDOMNESS.perWavePeriodJitter * variance),
    );
    const peelAngleLo = bandFraction(band.peelAngle, p.peelAngleMin, p.peelAngleMax, 0);
    const peelAngleHi = bandFraction(band.peelAngle, p.peelAngleMin, p.peelAngleMax, 1);
    const peelAngle = clampBand(
      this.setPeelAngle +
        (rng() * 2 - 1) *
          SET_RANDOMNESS.perWavePeelJitter *
          Math.abs(p.peelAngleMax - p.peelAngleMin) *
          variance,
      peelAngleLo,
      peelAngleHi,
    );
    const peelSpeed = Math.max(peelSpeedFromAngle(peelAngle, p), 0.05);
    const steepLo = bandFraction(band.steepness, p.steepnessMin, p.steepnessMax, 0);
    const steepHi = bandFraction(band.steepness, p.steepnessMin, p.steepnessMax, 1);
    const steepness = clampBand(
      this.setSteepness +
        (rng() * 2 - 1) *
          SET_RANDOMNESS.perWaveSteepnessJitter *
          Math.abs(p.steepnessMax - p.steepnessMin) *
          variance,
      steepLo,
      steepHi,
    );
    const widthLo = bandFraction(band.shoulderLength, p.shoulderLengthMin, p.shoulderLengthMax, 0);
    const widthHi = bandFraction(band.shoulderLength, p.shoulderLengthMin, p.shoulderLengthMax, 1);
    const shoulderLength = Math.max(
      1,
      clampBand(
        this.setShoulderLength +
          (rng() * 2 - 1) *
            SET_RANDOMNESS.perWaveWidthJitter *
            Math.abs(p.shoulderLengthMax - p.shoulderLengthMin) *
            variance,
        widthLo,
        widthHi,
      ),
    );
    const consLo = bandFraction(band.consistency, p.consistencyMin, p.consistencyMax, 0);
    const consHi = bandFraction(band.consistency, p.consistencyMin, p.consistencyMax, 1);
    const consistency = clampBand(
      this.setConsistency +
        (rng() * 2 - 1) *
          SET_RANDOMNESS.perWaveConsistencyJitter *
          Math.abs(p.consistencyMax - p.consistencyMin) *
          variance,
      consLo,
      consHi,
    );
    const coreWidth = Math.max(
      1,
      Math.min(
        this.setCoreWidth *
          (1 + (rng() * 2 - 1) * SET_RANDOMNESS.perWaveCoreJitter * variance),
        shoulderLength,
      ),
    );
    const peakJitter = (p.peakJitter * 3.2) / 18;
    const peakX =
      this.setPeakX +
      (rng() * 2 - 1) * peakJitter * SET_RANDOMNESS.perWavePeakJitter * variance;
    return createWave({
      id: `${this.seedLabel}-${this.nextIndex++}`,
      seed: this.seedLabel,
      arrival: this.nextArrival,
      height,
      period,
      peelAngle,
      peelSpeed,
      steepness,
      shoulderLength,
      consistency,
      coreWidth,
      envelope,
      setEnergy: this.setEnergy,
      peakX,
      peelDir: this.setPeelDir,
      quality: this.setQuality,
      setIndex: this.setIndex,
      indexInSet: this.positionInSet,
      setSize: this.setSize,
    });
  }

  /** Emit the next wave in the schedule, advancing set state and arrivals. */
  next(): Wave {
    if (this.wavesLeft <= 0) this.beginSet();
    const wave = this.setIndex === 0 ? this.drawFirstSetWave() : this.drawRandomWave();
    this.positionInSet++;
    this.wavesLeft--;
    if (this.wavesLeft <= 0) {
      this.setIndex++;
    } else if (this.setIndex === 0) {
      // Fixed in-set gap for the opening set: deterministic, never a draw.
      const gapLo = Math.min(this.params.waveGapMin, this.params.waveGapMax);
      const gapHi = Math.max(this.params.waveGapMin, this.params.waveGapMax);
      this.nextArrival += clamp((gapLo + gapHi) / 2, 1, 30);
    } else {
      // Level-2 arrival jitter: each in-set gap is drawn inside the bounds
      // the set-level model fixed for this set.
      const gapLo = Math.min(this.params.waveGapMin, this.params.waveGapMax);
      const gapHi = Math.max(this.params.waveGapMin, this.params.waveGapMax);
      this.nextArrival += range(this.rng, gapLo, gapHi);
    }
    return wave;
  }
}

/** Generate `count` waves of the set-driven schedule starting at `startTime`. Pure. */
export function generateWaves(
  params: Params,
  rng: Rng,
  count: number,
  startTime: number,
  seedLabel = "inwave",
  startIndex = 0,
): Wave[] {
  const scheduler = new WaveSetScheduler(params, rng, seedLabel, startTime, startIndex);
  const waves: Wave[] = [];
  for (let i = 0; i < count; i++) waves.push(scheduler.next());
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
  "setEnergyMin",
  "setEnergyMax",
  "perWaveVariance",
  "coreWidthMin",
  "coreWidthMax",
  "firstSetSize",
  "firstSetEnergy",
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
  private readonly seedLabel: string;
  private readonly seedInput: string | number;
  private scheduler: WaveSetScheduler = new WaveSetScheduler(DEFAULT_PARAMS, rngFromSeed("inwave"));
  private waves: Wave[] = [];
  private horizon = 0;
  private protectedWaveId: string | null = null;
  /** Cap-cull fade state: wave id -> current render weight (listed waves only). */
  private capWeights = new Map<string, number>();
  /** Candidate ids from the previous activeWavesAt tick (detects overflow waiters). */
  private capPrevCandidates = new Set<string>();
  private capLastT: number | null = null;

  constructor(params: Params, seed: string | number = "inwave") {
    this.params = { ...params };
    this.seedInput = seed;
    this.seedLabel = String(seed);
    this.resetStream();
    this.ensureUntil(1800);
  }

  private resetStream(): void {
    // One stateful scheduler owns the whole set/wave schedule; the field only
    // buffers the waves it has emitted. Same seed + params = same schedule.
    this.scheduler = new WaveSetScheduler(
      this.params,
      rngFromSeed(this.seedInput),
      this.seedLabel,
      20,
    );
    this.waves = [];
  }

  setParams(p: Params): void {
    const next = { ...p };
    const changed = waveGenParamsChanged(this.params, next);
    this.params = next;
    if (!changed) return;
    // Regenerate deterministically from the seed so live ?tune edits to the
    // set rhythm, forecast swell, good-wave share and geometry ranges apply
    // immediately.
    this.resetStream();
    this.ensureUntil(this.horizon);
  }

  private ensureUntil(limit: number): void {
    if (limit > this.horizon) this.horizon = limit;
    while (this.scheduler.nextWaveArrival < limit) {
      this.waves.push(this.scheduler.next());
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

  /** Pin a wave (the ridden wall) so the cap guard always keeps it listed. */
  protectWave(wave: Wave | string | null): void {
    this.protectedWaveId = typeof wave === "string" ? wave : wave ? wave.id : null;
  }

  /**
   * Waves that can contribute to the visible world band (crest z within
   * WAVE_VISIBILITY edges) at time t, nearest to the lineup first, capped at
   * MAX_ACTIVE_WAVES. Both CPU sampling and GPU uniform upload read this same
   * list so surface queries match the rendered surface.
   */
  activeWavesAt(t: number, protectedWave?: Wave | string | null): readonly Wave[] {
    this.ensureUntil(t + 120);
    for (const w of this.waves) w.capFade = 1;
    const active: { w: Wave; dist: number; idx: number; score: number }[] = [];
    const activeIds = new Set<string>();
    const seawardEdge = WAVE_VISIBILITY.seawardEdge;
    const protectedId =
      typeof protectedWave === "string"
        ? protectedWave
        : protectedWave
          ? protectedWave.id
          : this.protectedWaveId;
    const cap = WAVE_CAP;
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i]!;
      if (t < waveStartTime(w) || t > w.endTime) continue;
      const crestZ = waveCrestZ(w, t);
      if (crestZ < seawardEdge || crestZ > waveShoreFadeEnd(w)) continue;
      // Continuous importance score. Every factor eases to 0 when the wave
      // enters/leaves the band or its lifecycle; near-lineup waves (the wall
      // being ridden / freshest break) outrank far swell under cap pressure.
      const vis = waveVisibilityFade(crestZ, w);
      const formStart = w.breakStart - LIFECYCLE.formLead;
      const lifeStart = formStart - LIFECYCLE.approachLead;
      const lifeGate =
        smoothstep(lifeStart, formStart, t) * (1 - smoothstep(w.closeEnd, w.endTime, t));
      const lineupBonus = cap.lineupBonus / (1 + Math.abs(crestZ) / cap.lineupScale);
      const pin = protectedId !== null && w.id === protectedId ? cap.protectedBoost : 0;
      const score = vis * lifeGate * (1 + lineupBonus) + pin;
      active.push({ w, dist: Math.abs(crestZ), idx: i, score });
      activeIds.add(w.id);
    }
    const byScore = [...active].sort((a, b) => b.score - a.score || a.idx - b.idx);
    const desired = byScore.slice(0, MAX_ACTIVE_WAVES);
    const desiredSet = new Set(desired.map((c) => c.w.id));

    const dt = this.capLastT === null ? null : t - this.capLastT;
    // First query or a non-monotonic/jumped clock: initialise at steady
    // state (top MAX at full weight) instead of animating from an arbitrary
    // history, so history-free queries stay deterministic.
    if (dt === null || dt < -1e-9 || dt > 2) {
      this.capWeights.clear();
      for (const c of desired) this.capWeights.set(c.w.id, 1);
    } else if (dt > 0) {
      const step = Math.min(dt, 0.25);
      // Drop listed waves whose lifecycle/band contribution has ended.
      for (const id of [...this.capWeights.keys()]) {
        if (!activeIds.has(id)) this.capWeights.delete(id);
      }
      // Ramp listed waves toward their target (keep = 1, displaced = 0).
      let freed = false;
      for (const [id, wt] of [...this.capWeights.entries()]) {
        if (desiredSet.has(id)) {
          const next = Math.min(1, wt + step / cap.fadeInSeconds);
          if (next !== wt) this.capWeights.set(id, next);
        } else {
          const next = Math.max(0, wt - step / cap.fadeOutSeconds);
          if (next <= 0) {
            this.capWeights.delete(id);
            freed = true;
          } else if (next !== wt) {
            this.capWeights.set(id, next);
          }
        }
      }
      // Fill any free slots with the best waiting desired waves. A wave that
      // was already a candidate last tick (i.e. waited behind the cap) fades
      // in from 0; a naturally entering wave is already faded by its own
      // visibility/lifecycle ramp and enters at full weight.
      void freed;
      for (const c of desired) {
        if (this.capWeights.size >= MAX_ACTIVE_WAVES) break;
        const id = c.w.id;
        if (this.capWeights.has(id)) continue;
        const waited = this.capPrevCandidates.has(id);
        this.capWeights.set(id, waited ? 0 : 1);
      }
    }

    this.capPrevCandidates = activeIds;
    this.capLastT = t;

    // Publish the fade onto the canonical wave objects: listed waves carry
    // their weight, capped-out candidates carry 0, others stay 1.
    const listed: Wave[] = [];
    for (const w of this.waves) {
      if (activeIds.has(w.id)) w.capFade = 0;
    }
    for (const id of this.capWeights.keys()) {
      const entry = byScore.find((c) => c.w.id === id);
      if (entry) {
        entry.w.capFade = this.capWeights.get(id) ?? 0;
        listed.push(entry.w);
      }
    }
    listed.sort((a, b) => {
      const da = Math.abs(waveCrestZ(a, t));
      const db = Math.abs(waveCrestZ(b, t));
      return da - db || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
    return listed;
  }

  /** Aggregate surface sample over the active wave list. */
  sample(x: number, z: number, t: number): FieldSample {
    const active = this.activeWavesAt(t);
    let height = 0;
    let steepness = 0;
    let foam = 0;
    let face = 0;
    let crest = 0;
    let core = 0;
    let foamAge = 0;
    let behindFront = 0;
    for (const w of active) {
      const s = sampleWave(w, x, z, t);
      height += s.height;
      if (s.steepness > steepness) steepness = s.steepness;
      if (s.face > face) face = s.face;
      if (s.crest > crest) crest = s.crest;
      if (s.core > core) core = s.core;
      if (s.foam > foam) {
        foam = s.foam;
        foamAge = s.foamAge;
        behindFront = s.behindFront;
      }
    }
    return { height, steepness, foam, face, crest, foamAge, behindFront, core };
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
