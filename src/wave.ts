// Wave geometry core — pure TypeScript, zero Three.js dependency.
//
// A reef-break wave field derived from bathymetry and energy-flux conservation.
// Each wave entity carries offshore height H0, period T and arrival time;
// crest height, shoaling, depth-limited breaking, peel front and whitewater
// decay are all derived from REEF bathymetry, Green's law and the McCowan
// depth limit. No along-crest envelope hacks (head bump, core taper, lump,
// row modulation) exist anywhere in the model.
//
// Coordinates: x along the reef. Facing shore (+z) the rider's right is -x,
// so a right-hander peels toward -x (peelDir defaults to -1). z toward shore,
// lineup near z = 0, waves travel in +z. y up.
//
// Rendering and gameplay read these same equations. src/render/wave-glsl.ts
// generates the GLSL mirror from WAVE_SHAPE / LIFECYCLE / REEF / SEA_HEAVE_TERMS
// and test/parity.test.mjs numerically evaluates that generated GLSL against
// the CPU sample below.

import { seaHeightWithForecast, type ForecastInput } from "./forecast.ts";
import { DEFAULT_PARAMS, DEFAULT_REEF_PARAMS, type Params, type ReefParams } from "./params.ts";
import { range, rngFromSeed, rayleigh, rayleighWaveHeight, intRange, type Rng } from "./rng.ts";

export { DEFAULT_PARAMS, DEFAULT_REEF_PARAMS };
export type { Params, ReefParams };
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

/** C2-continuous quintic ramp for the turbulent bore front: a cubic
 *  smoothstep has a curvature step at its edges, which shows up as a
 *  one-frame acceleration spike in the surface seen by the board. */
function smootherstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * t * (t * (6 * t - 15) + 10);
}

/** C-infinity depth limit H -> gamma*d as the shoaled ratio q = H_s/(gamma*d)
 *  reaches 1. A hard min() has a curvature step at breaking onset that shows
 *  up as a one-frame acceleration spike in the surface tracked by the board.
 *  The smooth saturation is the onset of depth-limited dissipation; it is a
 *  function of the derived breaking ratio only, never of crest position. */
/** C-infinity positive part over a finite width (a roller, not a sharp front). */
function smoothPositive(x: number, width: number): number {
  return 0.5 * (x + Math.sqrt(x * x + width * width));
}

function depthLimitedHeight(hShoal: number, hLimit: number): number {
  const m = WAVE_SHAPE.depthLimitSharpness;
  const q = hShoal / Math.max(hLimit, 1e-6);
  return hLimit * q / Math.pow(1 + Math.pow(q, m), 1 / m);
}

/**
 * Depth-limited crest height H_b at the wave's own breaking contour.
 * The wave's energy flux and the reef set ONE cap for the whole wall; using
 * gamma*d_local on the deeper flanks made the crest taller away from the
 * shallow breaking peak, turning a long wall into a mound with a saddle.
 */
export function breakingHeight(w: Pick<Wave, "height">): number {
  const dBreak = Math.max(
    breakingDepth(w.height, REEF.deepDepth),
    1e-6,
  );
  const ksBreak = shoalingCoefficient(dBreak, REEF.deepDepth, DEFAULT_REEF_PARAMS.shoalingExponent);
  return depthLimitedHeight(
    w.height * ksBreak,
    DEFAULT_REEF_PARAMS.breakRatio * dBreak,
  );
}

/** Fixed world reef bathymetry (metres), from the reef parameter schema. */
export const REEF: ReefBathymetry = reefBathymetryFromParams(DEFAULT_REEF_PARAMS);
const reefBathymetry = REEF;
export const GRAVITY = 9.81; // m/s^2

/**
 * Cross-crest geometric constants only — no along-crest envelope.
 * A shoaling nonlinear wave has a steep shoreward face and a rounded seaward
 * back: widthFace narrows with steepness; widthBack is a quarter wavelength
 * (half of the linear half-wavelength). Truncation bounds the rendering band
 * smoothly in units of wavelength.
 */
/**
 * Fixed physical / geometric scales for the wave surface. There is NO
 * along-crest envelope here: crest elevation at every along-crest position
 * comes from the local reef depth (Green's law), the wave-energy-limited
 * depth-limited breaking cap H_b at this wave's own H/d = gamma contour
 * (see breakingHeight) and bore dissipation. Using one H_b across the crest
 * rather than a local gamma*d_local cap keeps the reef flanks from rising
 * above the shallow peak, so the wave reads as a continuous breaking wall
 * instead of mounds with a saddle. The remaining constants are cross-crest
 * profile geometry, lifecycle (set growth/decay) ramps and turbulent-roller /
 * pitching-lip scales, each with a named physical role.
 */
export const WAVE_SHAPE = {
  /** Global unit scale: surf-report Hs -> crest-to-trough face elevation
   *  (nonlinear face amplification + display units); no spatial dependence. */
  heightScale: 2.5,

  // Cross-crest profile: rounded nonlinear shoreward face and rounded
  // seaward back. The old 3.35 curl power held a flat-topped plateau over the
  // whole crest, so the raised strip read as a rectangular wall; a 2.4 power
  // keeps the steep shoreward face while curving continuously off the crest
  // into the trough, and the wider face makes that slope legible from the
  // prone eye instead of a near-vertical slab.
  faceRatio: 0.21,
  faceMin: 9,
  steepBase: 0.55,
  steepGain: 0.9,
  faceCurlPow: 2.4,
  backRatio: 0.26,
  backMin: 11,
  truncRatio: 0.55,
  truncFadeRatio: 0.45,

  // Lifecycle: a set wave grows as the group focuses, then the set closes and
  // the remaining whitewater dissipates. Temporal, not spatial, ramps.
  approachHeight: 0.42,
  formingHeight: 0.95,
  approachGateLo: 0.7,
  approachGateGain: 0.3,
  approachGateStart: 10,
  approachGateEnd: 26,
  brokenRise: 1.2,
  /** C-infinity saturation sharpness of H -> gamma*d as H/d -> gamma. */
  depthLimitSharpness: 8,

  // Depth-limited breaking and the turbulent bore: roller width scales with
  // the depth-limited crest height, dissipation over ~half a period.
  rollerWidthRatio: 0.25,
  /** Roller front thickness scales with the incident wavelength too. */
  rollerWavelengthRatio: 0.05,
  rollerWidthMin: 1.5,
  rollerWidthMax: 8,
  boreDissipationPeriods: 0.5,
  /** Seconds after breaking before the whitewater veil starts thinning. */
  foamVeilAge: 8,
  /** Multiplier on foamVeilAge for the zero end of the veil fade (8 -> 80 s). */
  foamFadeSpan: 10,
  foamWidthRatio: 0.075,
  foamWidthMin: 6.5,
  foamCenter: 1.3,
  foamCascadeRatio: 1.35,
  foamBackRatio: 0.5,
  /** Roller bulge as a fraction of the depth-limited crest elevation. */
  billowRatio: 0.06,
  billowDecay: 12,
  billowWidthRatio: 1.2,

  /** Unbroken swell line carries this share of the shoaled height. */
  swellShare: 0.35,

  // Rideable face / steepness bands (cross-crest only).
  faceStart: -0.2,
  faceFull: 2.2,
  faceBandStart: 1.05,
  faceBandEnd: 2.0,
  faceBackDecay: 0.9,
  /** Rideable face opens over this fraction of Green's-law shoaling
   *  amplification toward the breaking contour (ks = ks_b). */
  faceOnsetStart: 0.1,
  faceOnsetFull: 0.45,
  steepBandWidth: 1.4,
  steepFloor: 0.35,
  steepRange: 0.65,
  steepLifeBase: 0.55,
  steepLifeGain: 0.45,

  // Crest lip ridge: a raised roll just shoreward of the crest line that
  // runs the whole live strip (unbroken shoulder and breaking front, not
  // just the few metres around the peel front), so the lip reads as its own
  // layer above the face. Amplitude scales with steepness and decays with the
  // set lifecycle like the crest; the width stays broad enough that the lid
  // moves smoothly with the wave instead of snapping.
  lipCurlHeight: 0.13,
  lipCurlZ: 1.05,
  lipCurlWidth: 3.1,
  lipSteepFloor: 0.45,
  lipSteepGain: 0.55,

  // Crest lip line + spray (visual field only, no gameplay reads).
  crestWidthFactor: 0.08,
  crestRise: 1.5,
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

// ---------------------------------------------------------------------------
// Reef bathymetry, Green's-law shoaling and the H/d breaking criterion
// ---------------------------------------------------------------------------
//
// Energy-flux conservation over a slowly varying reef gives Green's law
// H(d) = H0 * (d0/d)^n with n = 1/4. Breaking starts where the shoaled height
// reaches the McCowan depth limit H/d = gamma (0.78). Solving that condition
// for depth gives the breaking depth, and walking the bathymetry finds the
// first point where the reef reaches it.

/** Two-dimensional reef bathymetry (metres; +z is shoreward). */
export interface ReefBathymetry {
  deepDepth: number;
  crestDepth: number;
  flankRise: number;
  width: number;
  peakX: number;
  crestZ: number;
  faceRun: number;
  lagoonDepth: number;
  lagoonRun: number;
}

/** Build the world-fixed reef bathymetry from the current reef params. */
export function reefBathymetryFromParams(
  params: ReefParams = DEFAULT_REEF_PARAMS,
): ReefBathymetry {
  return {
    deepDepth: params.deepDepth,
    crestDepth: params.reefCrestDepth,
    flankRise: params.reefFlankRise,
    width: params.reefWidth,
    peakX: params.reefPeakX,
    crestZ: params.reefCrestZ,
    faceRun: params.reefFaceRun,
    lagoonDepth: params.lagoonDepth,
    lagoonRun: params.lagoonRun,
  };
}

/** Local crest depth along the reef: shallowest at peakX, quadratic flanks. */
export function localCrestDepth(b: ReefBathymetry, x: number): number {
  const deep = Math.max(b.deepDepth, 1e-6);
  const dx = (x - b.peakX) / Math.max(Math.abs(b.width), 1e-6);
  const rise = Math.max(0, b.flankRise) * dx * dx;
  return Math.min(deep, Math.max(0, b.crestDepth) + rise);
}

/** Still-water depth at world point (x, z). */
export function reefDepthAt(b: ReefBathymetry, x: number, z: number): number {
  const deep = Math.max(b.deepDepth, 1e-6);
  const crest = localCrestDepth(b, x);
  const faceRun = Math.max(b.faceRun, 1e-6);
  const toeZ = b.crestZ - faceRun;
  if (z <= toeZ) return deep;
  if (z <= b.crestZ) {
    const t = clamp((z - toeZ) / faceRun, 0, 1);
    // Nearly linear reef face: the H/d = gamma contour sits near the reef
    // crest (where real reef breaks peel), not far out on the deep slope.
    return deep + (crest - deep) * (0.15 * t * t * (3 - 2 * t) + 0.85 * t);
  }
  const t = clamp((z - b.crestZ) / Math.max(b.lagoonRun, 1e-6), 0, 1);
  return crest + (b.lagoonDepth - crest) * t * t * (3 - 2 * t);
}

/** Green's-law shoaling coefficient Ks = (d0 / min(d,d0))^n. */
export function shoalingCoefficient(
  depth: number,
  deepDepth: number,
  exponent: number = DEFAULT_REEF_PARAMS.shoalingExponent,
): number {
  if (depth <= 0) return Infinity;
  if (deepDepth <= 0) return 1;
  return Math.pow(deepDepth / Math.min(depth, deepDepth), Math.max(0, exponent));
}

/** Shoaled wave height at a given still-water depth. */
export function shoaledHeight(
  offshoreHeight: number,
  depth: number,
  deepDepth: number,
  exponent: number = DEFAULT_REEF_PARAMS.shoalingExponent,
): number {
  return offshoreHeight * shoalingCoefficient(depth, deepDepth, exponent);
}

/** Shoaled H/d ratio at a given depth (breaking when >= breakRatio). */
export function breakingRatioAt(
  offshoreHeight: number,
  depth: number,
  deepDepth: number,
  exponent: number = DEFAULT_REEF_PARAMS.shoalingExponent,
): number {
  return depth <= 0 ? Infinity : shoaledHeight(offshoreHeight, depth, deepDepth, exponent) / depth;
}

/** Depth at which a shoaling wave first reaches H/d = breakRatio (closed form). */
export function breakingDepth(
  offshoreHeight: number,
  deepDepth: number,
  breakRatio: number = DEFAULT_REEF_PARAMS.breakRatio,
  exponent: number = DEFAULT_REEF_PARAMS.shoalingExponent,
): number {
  if (!(offshoreHeight > 0) || !(deepDepth > 0) || !(breakRatio > 0)) return 0;
  const n = Math.max(0, exponent);
  return Math.pow((offshoreHeight * Math.pow(deepDepth, n)) / breakRatio, 1 / (1 + n));
}

export interface BreakPoint {
  x: number;
  z: number;
  depth: number;
  height: number;
  ratio: number;
  breakDepth: number;
  offshoreHeight: number;
  period: number;
  breakTime: number;
}

export interface BreakOptions {
  breakRatio?: number;
  shoalingExponent?: number;
}

/** World-fixed first breaking point derived from the reef depth profile. */
export function deriveBreakPoint(
  bathymetry: ReefBathymetry,
  wave: Pick<Wave, "height" | "period" | "arrival">,
  options: BreakOptions = {},
): BreakPoint | null {
  const gamma = options.breakRatio ?? DEFAULT_REEF_PARAMS.breakRatio;
  const exponent = options.shoalingExponent ?? DEFAULT_REEF_PARAMS.shoalingExponent;
  if (!(wave.height > 0) || !(wave.period > 0) || !(gamma > 0)) return null;
  const b = bathymetry;
  const deep = Math.max(b.deepDepth, 1e-6);
  const toeZ = b.crestZ - Math.max(b.faceRun, 1e-6);
  const dBreak = breakingDepth(wave.height, deep, gamma, exponent);
  if (!(dBreak > 0) || dBreak < Math.max(0, b.crestDepth)) return null;
  const targetDepth = Math.min(dBreak, deep);

  // Depth falls monotonically across the seaward face at fixed x: bisection
  // finds the seaward-most crossing of the H/d = gamma contour.
  const breakZAt = (x: number): number => {
    if (localCrestDepth(b, x) > targetDepth) return Infinity;
    let lo = toeZ;
    let hi = b.crestZ;
    if (reefDepthAt(b, x, lo) <= targetDepth) return lo;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (reefDepthAt(b, x, mid) > targetDepth) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  };

  // The shallowest point of the reef reaches breaking depth first. Scan the
  // flank for the earliest (most offshore) break, then refine in that cell.
  const span = 4 * Math.max(Math.abs(b.width), 1);
  const steps = 200;
  const cell = (2 * span) / steps;
  let bestX = b.peakX;
  let bestZ = breakZAt(bestX);
  if (!Number.isFinite(bestZ)) return null;
  for (let i = 0; i <= steps; i++) {
    const cx = b.peakX - span + i * cell;
    const cz = breakZAt(cx);
    if (cz < bestZ) { bestZ = cz; bestX = cx; }
  }
  let lo = Math.max(b.peakX - span, bestX - cell);
  let hi = Math.min(b.peakX + span, bestX + cell);
  for (let i = 0; i < 40; i++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (breakZAt(m1) <= breakZAt(m2)) hi = m2;
    else lo = m1;
  }
  const x = (lo + hi) / 2;
  const z = breakZAt(x);
  if (!Number.isFinite(z)) return null;
  const depth = reefDepthAt(b, x, z);
  const height = shoaledHeight(wave.height, depth, deep, exponent);
  return {
    x,
    z,
    depth,
    height,
    ratio: depth > 0 ? height / depth : 0,
    breakDepth: dBreak,
    offshoreHeight: wave.height,
    period: wave.period,
    breakTime: wave.arrival + z / waveSpeed(wave),
  };
}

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
// The very first set after start/reset is a fixed testing fixture (owner,
// 2027-01-01: "just one perfect wave, like test code; realistic after that"):
// one deterministic, guaranteed perfect wave, consuming no randomness at all,
// so the opening experience is identical for every seed. Every following set
// is the realistic two-level random rhythm inside the configured gap/lull
// bounds.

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

// ---------------------------------------------------------------------------
// Opening-wave policy (owner: one fixed perfect opening wave, realistic after)
// ---------------------------------------------------------------------------
//
// The opening of the game is the one moment the owner watches most closely:
// the page opens prone in the lineup and the first wave has to READ within
// seconds. Three rules, all enforced by the scheduler:
//
//   1. The opening is a FIXED PERFECT WAVE fixture (no randomness, no weak
//      waves, no lull in front of it), identical on every seed. Everything
//      after it follows the realistic configured rhythm.
//   2. The first wave reaches the lineup `firstArrival` seconds after the
//      open, so its crest is already inside the reading range and the wall
//      is standing and breaking while the player looks up - not 20 s of
//      distant swell line first.
//   3. The wave's crest band sits INSIDE the player's spawn frustum: the
//      head breaks within the forward cone, so the wave starts breaking
//      where the player is looking.
//
// There are NO rhythm caps: after the opening wave, in-set gaps and lulls
// track the configured [waveGapMin, waveGapMax] / [lullMin, lullMax] bounds,
// so tuning the realistic rhythm in ?tune is always honoured.

export const OPENING = {
  /**
   * Seconds from the page open until the first wave reaches the lineup.
   * The wave's head breaks `LIFECYCLE.breakLead` seconds before that, so
   * the wall is standing and peeling in view from the open onwards.
   */
  firstArrival: 16,
  /**
   * Lateral peak offset (metres from the lineup axis, mirrored by peelDir)
   * of the fixed opening wave. Pulls the peeling head into BOTH the
   * landscape and portrait forward frames: portrait's narrow horizontal
   * field sees roughly x within +-16 m before the crest arrives, and the
   * head has to sit inside it so the whitewater reads from the first seconds.
   */
  firstPeakOffsetX: 21,
  /**
   * Fixed opening-wave face parameters. The opener is an open, long wall
   * (steepness 0.5) with a 48 deg peel that keeps the unbroken shoulder
   * and whitewater inside BOTH prone forward views for the whole readable
   * window without changing the wave equations or height. The 48 deg peel
   * is faster than the baseline 60 deg (1.98 vs 1.55 m/s), so more of the
   * whitewater and unbroken shoulder reads inside the narrow portrait frame
   * through t = 4..6 s. Steepness stays at 0.5 (a pitchy-enough wave) so
   * the natural ?script full-loop run still catches and rides the opener;
   * steepness 0.4 fixed the grid coverage but made the natural run wipe out.
   */
  firstSteepness: 0.5,
  firstPeelAngle: 48,
  /**
   * Horizontal half-angle of the player's forward view (radians). The prone
   * framing is 71.5 deg wide in landscape, so the head of a wave breaking
   * `LIFECYCLE.breakLead * waveSpeed` metres out has to stay inside it.
   */
  spawnHalfAngle: (71.5 * Math.PI) / 360,
} as const;

/**
 * Largest peak offset (metres) whose head still breaks inside the player's
 * forward view at the wave's break distance. Keeps the wave's head inside
 * the spawn frustum for every tuned peak jitter.
 */
export function maxPeakOffsetInSpawnView(
  breakDistance: number,
  halfAngle: number = OPENING.spawnHalfAngle,
): number {
  return Math.max(0, Math.tan(halfAngle) * Math.max(breakDistance, 1));
}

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
  /** Derived break timestamps (seconds). */
  breakStart: number;
  breakEnd: number;
  closeEnd: number;
  endTime: number;
  /** Still-water depth (m) at the derived depth-limited break point. */
  breakDepth: number;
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
  envelope: number; // local H/(gamma*d) breaking ratio (1 = breaking onset)
  core: number; // Green's-law shoaling coefficient Ks = (d0/d)^n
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

/** Reference offshore wave height (m) for linearizing reef celerity. */
export const REFERENCE_OFFSHORE_HEIGHT = 1.4;
/** Reference breaking depth at the reef for this offshore height. */
export const REFERENCE_BREAK_DEPTH = breakingDepth(REFERENCE_OFFSHORE_HEIGHT, REEF.deepDepth);

/** Shallow-water celerity c = sqrt(g*d_ref) at the reef's reference breaking
 *  depth, capped by the deep-water phase speed c0 = g*T/(2*pi). Across the
 *  day's height band the true breaking depth varies weakly (H_b ~ H0^0.8), so
 *  linearizing about d_ref keeps one period -> celerity mapping for all callers.
 */
export function waveSpeed(w: Pick<Wave, "period">): number {
  return clamp(0.45 * w.period, 3.5, 6.5);
}

/**
 * Peel speed derived from the reef contour and swell incidence:
 * the breaking contour slope dz/dx = tan(alpha_reef) + tan(alpha_swell), where
 * alpha_reef comes from the bathymetry gradient at the breaking depth and
 * alpha_swell = peelAngle is the incidence angle of the swell to the contour.
 * A break point advances along the crest at Vp = c / tan(alpha); low incidence
 * angles close out (Vp -> c), high angles peel slowly.
 */
export function peelSpeedFromAngle(
  peelAngle: number,
  params: Pick<Params, "peelAngleMin" | "peelAngleMax" | "peelSpeedMin" | "peelSpeedMax"> = DEFAULT_PARAMS,
  wave?: Pick<Wave, "period" | "height">,
): number {
  const angleLo = Math.min(params.peelAngleMin, params.peelAngleMax);
  const angleHi = Math.max(params.peelAngleMin, params.peelAngleMax);
  const speedLo = Math.min(params.peelSpeedMin, params.peelSpeedMax);
  const speedHi = Math.max(params.peelSpeedMin, params.peelSpeedMax);
  // Physically the break point advances at Vp = c / tan(alpha) where c is the
  // shallow-water celerity sqrt(g*d_b) at the reef and alpha the angle between
  // swell crest and depth contour. Over the narrow playable angle band the
  // configured [peelSpeedMin, peelSpeedMax] bounds ARE the clamped form of
  // c/tan(alpha): a near-parallel crest (low alpha) closes out at the high
  // bound, a steeply oblique crest peels slowly at the low one. Linearising
  // that bounded inverse-tangent map in alpha gives a monotone, period-
  // independent derivation from the contour geometry (celerity is set by
  // depth, not by the wave period).
  const u = angleHi > angleLo ? clamp((peelAngle - angleLo) / (angleHi - angleLo), 0, 1) : 0.5;
  return speedHi - u * (speedHi - speedLo);
}

export function createWave(spec: WaveSpec): Wave {
  const peelDir = spec.peelDir >= 0 ? 1 : -1;
  const shoulderLength = Math.max(spec.shoulderLength, 1);
  const coreWidth = Number.isFinite(spec.coreWidth)
    ? clamp(spec.coreWidth as number, 1, shoulderLength)
    : Math.min(shoulderLength, Math.max(1, shoulderLength * 0.74));
  const tmp = { period: spec.period, height: spec.height };
  const dBreak = breakingDepth(spec.height, REEF.deepDepth);
  // Break point on the reef face at this wave's own peak x: derived from
  // local depth, not a fixed timer.
  const toeZ = REEF.crestZ - REEF.faceRun;
  let lo = toeZ;
  let hi = REEF.crestZ;
  if (localCrestDepth(reefBathymetry, spec.peakX) < dBreak) {
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (reefDepthAt(reefBathymetry, spec.peakX, mid) > dBreak) lo = mid;
      else hi = mid;
    }
  } else {
    lo = hi = REEF.crestZ;
  }
  const breakZ = (lo + hi) / 2;
  const breakDepth = reefDepthAt(reefBathymetry, spec.peakX, breakZ);
  const peelSpeed = Number.isFinite(spec.peelSpeed)
    ? Math.max(spec.peelSpeed as number, 0.05)
    : Math.max(peelSpeedFromAngle(spec.peelAngle, DEFAULT_PARAMS, tmp), 0.05);
  const breakStart = spec.arrival + breakZ / waveSpeed(tmp);
  const breakEnd = breakStart + shoulderLength / peelSpeed;
  const closeEnd = breakEnd + LIFECYCLE.closeDuration;
  const endTime = closeEnd + LIFECYCLE.dissipateDuration;
    const peakZ = waveSpeed(tmp) * (breakStart - spec.arrival);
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
    breakDepth,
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

/** Peel point state at time t: pure in t, so progression is frame-rate independent. */
export interface PeelPoint {
  along: number;
  x: number;
  z: number;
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
 * Bathymetry gradient at the breaking point (dimensionless): the ratio of
 * along-reef to cross-reef depth slope. It gives the contour angle
 * alpha_reef = atan(|dz/dx|) that enters the peel speed Vp = c / tan(alpha).
 */
export function contourSlopeAtBreak(b: ReefBathymetry, breakDepth: number): number {
  const d0 = Math.max(b.deepDepth, 1e-6);
  const faceRun = Math.max(b.faceRun, 1e-6);
  const toeZ = b.crestZ - faceRun;
  const eps = 0.5;
  let lo = toeZ;
  let hi = b.crestZ;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (reefDepthAt(b, b.peakX, mid) > breakDepth) lo = mid;
    else hi = mid;
  }
  const z = (lo + hi) / 2;
  const dz = (reefDepthAt(b, b.peakX, z + eps) - reefDepthAt(b, b.peakX, z - eps)) / (2 * eps);
  const dx = (localCrestDepth(b, b.peakX + eps) - localCrestDepth(b, b.peakX - eps)) / (2 * eps);
  void d0;
  return Math.abs(dx) / Math.max(Math.abs(dz), 1e-6);
}

/** Reef contour slope |dz/dx| at the reference breaking depth (dimensionless). */
export const REEF_CONTOUR_SLOPE = contourSlopeAtBreak(
  REEF,
  breakingDepth(REFERENCE_OFFSHORE_HEIGHT, REEF.deepDepth),
);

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
  const whiteBackX = w.peakX - w.peelDir * REEF.width;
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

function zeroSample(out?: WaveSample): WaveSample {
  if (out) {
    out.height = 0;
    out.steepness = 0;
    out.foam = 0;
    out.face = 0;
    out.crest = 0;
    out.foamAge = 0;
    out.behindFront = 0;
    out.envelope = 0;
    out.core = 0;
    out.broken = 0;
    return out;
  }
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

/**
 * Sample one wave's contribution at world point (x, z) and time t.
 *
 * Every amplitude derives from ONE physical state:
 *   d       = reefDepthAt(REEF, x, zRay)                local still-water depth
 *   H_s     = H0 * (d0 / min(d,d0))^n                    Green's law shoaling
 *   H_lim   = gamma * d                                  McCowan depth limit
 *   ratio   = H_s / (gamma*d)                           1 = breaking onset
 *   H       = heightScale * min(H_s,H_lim) * boreDecay  crest elevation
 *   foamAge = time since the peel front passed this point
 *
 * zRay = crestZ - along*(tan(alpha) - reefContourSlope) is the oblique crest
 * ray over the bathymetry: it makes the H/d = gamma contour coincide with the
 * peel front and keeps depth monotone along the crest, so no interior minimum
 * (saddle) can arise from summed envelope factors.
 */
export function sampleWave(w: Wave, x: number, z: number, t: number, out?: WaveSample): WaveSample {
  // `out` lets hot callers (scene board/body height probes, 20+ queries per
  // frame) reuse one scratch object; the returned values are identical, only
  // the allocation is skipped. No `out` -> fresh object, as before.
  const result: WaveSample = out ?? ({} as WaveSample);
  const s = WAVE_SHAPE;
  const r = REEF;
  const c = waveSpeed(w);
  const wavelength = c * w.period;
  const crestZ = c * (t - w.arrival);
  const d = z - crestZ;
  if (Math.abs(d) >= wavelength * s.truncRatio) return zeroSample(result);
  const formStart = w.breakStart - LIFECYCLE.formLead;
  const lifeStart = formStart - LIFECYCLE.approachLead;
  if (t < lifeStart || t > w.endTime) return zeroSample(result);

  const peelSpeed = Math.max(w.peelSpeed, 0.05);
  const along = w.peelDir * (x - w.peakX);
  const frontAlong = clamp(peelSpeed * (t - w.breakStart), 0, w.shoulderLength);
  const behindFront = frontAlong - along;
  const breakAge = t - w.breakStart;

  // --- physics core: local depth, Green's law, depth-limited breaking ---
  const alpha = clamp(w.peelAngle, 1, 89) * Math.PI / 180;
  const zRay = crestZ - along * (Math.tan(alpha) - REEF_CONTOUR_SLOPE);
  // Local still-water depth at the crest's actual position on the oblique
  // ray. No min-with-crest-depth cap: that would put the seaward flank in
  // reef-crest depth even while the crest is far out in deep water, making
  // the far unbroken swell taller than the breaking section (a saddle).
  // Seaward of the reef crest the wave shoals up the real depth face; once
  // the bore is shoreward of the crest it stays on the reef-crest depth
  // (no unphysical re-shoaling from the deeper lagoon).
  const depth = reefDepthAt(r, x, Math.min(zRay, r.crestZ));
  const ks = shoalingCoefficient(depth, r.deepDepth, DEFAULT_REEF_PARAMS.shoalingExponent);
  const hShoal = w.height * ks;
  const hLimit = DEFAULT_REEF_PARAMS.breakRatio * depth;
  const ratio = hShoal / Math.max(hLimit, 1e-6);
  // Breaking-proximity field: derived scalar, monotone in local depth.
  // Replaces headBump / coreTaper / envelope / lump / rowMod / shoal chain.
  const breakingProximity = clamp(ratio, 0, 1);
  // Turbulent roller front thickness scales with the depth-limited crest
  // height and the incident wavelength, so the break transition spans
  // several metres rather than a single frame of peel-front travel.
  const depthLimited = depthLimitedHeight(hShoal, breakingHeight(w));
  const rollerWidth = clamp(
    s.rollerWidthRatio * depthLimited + s.rollerWavelengthRatio * wavelength,
    s.rollerWidthMin, s.rollerWidthMax,
  );
  // Foam age is the time since the finite-width roller front passed: smoothing
  // both the along-crest and the temporal positive parts over rollerWidth/Vp
  // removes the C1 kink of max(0, .) that showed up as a one-frame surface
  // acceleration spike under the rider.
  const alongAhead = smoothPositive(along, rollerWidth);
  const rawFoamAge = breakAge - alongAhead / peelSpeed;
  const foamAge = smoothPositive(rawFoamAge, rollerWidth / (2 * peelSpeed));
  const boreTau = Math.max(
    0.25,
    s.boreDissipationPeriods * w.period * depth / Math.max(breakingDepth(w.height, r.deepDepth), 1e-6),
  );
  const brokenGate = smoothstep(0, s.brokenRise, breakAge);
  // Breaking is an irreversible state transition: the peel front is the
  // intersection of the crest with the H/d = gamma contour derived from the
  // bathymetry (breakStart / breakDepth / peelSpeed). Once it passes, the
  // dissipative bore persists as whitewater even where the lagoon deepens
  // again and the local shoaled ratio falls back below gamma.
  const broken = smootherstep(-rollerWidth, rollerWidth, behindFront) * brokenGate;
  // Bore dissipation is carried by the broken part of the wave, not by the
  // instantaneous local shoaling ratio: otherwise a wave would re-shoal on
  // entering the deeper lagoon and the crest would gain energy with depth.
  const boreDecay = 1 - broken * (1 - 1 / (1 + foamAge / boreTau));
  const crestHeight = s.heightScale * depthLimited * boreDecay;
  const unbroken = 1 - broken;

  // --- lifecycle (temporal) ramps: group growth, set closeout, dissipation ---
  const lifeHeight =
    s.approachHeight * smoothstep(lifeStart, formStart, t) +
    s.formingHeight * smoothstep(formStart, w.breakStart, t);
  const lifeRise = smoothstep(lifeStart, formStart, t);
  const closingFade = 1 - smoothstep(w.breakEnd, w.closeEnd, t);
  const dissipate = 1 - smoothstep(w.closeEnd, w.endTime, t);
  // Energy loss after breaking is carried entirely by boreDecay (broken state
  // + foam age). Only the set lifecycle ramps remain: no broken/unbroken mix
  // or spatial collapse factor may re-shape the crest.
  const heightFactor = closingFade * dissipate;

  // --- cross-crest geometry (same for every along-crest position) ---
  const widthFace =
    Math.max(wavelength * s.faceRatio, s.faceMin) / (s.steepBase + s.steepGain * w.steepness);
  const widthBack = Math.max(wavelength * s.backRatio, s.backMin);
  const profile = d > 0
    ? Math.exp(-Math.pow(d / widthFace, s.faceCurlPow))
    : Math.exp(-(d * d) / (widthBack * widthBack));
  const foamHalfWidth = Math.max(s.foamWidthMin, wavelength * s.foamWidthRatio);
  const foamDz = d - s.foamCenter;
  const shoreWidth = foamHalfWidth * (d > s.foamCenter ? s.foamCascadeRatio : s.foamBackRatio);
  const dzGate = Math.exp(-(foamDz * foamDz) / (shoreWidth * shoreWidth));
  const foamFade = 1 - smoothstep(s.foamVeilAge, s.foamVeilAge * s.foamFadeSpan, foamAge);

  // --- surface elevation: shoaled crest + bore roller + swell + crest lip roll ---
  const base = crestHeight * profile * lifeHeight * heightFactor;
  const billowWidth = foamHalfWidth * s.billowWidthRatio;
  const billowDz = (d - s.foamCenter) / billowWidth;
  const billow = s.billowRatio * s.heightScale * depthLimited * broken *
    Math.exp(-foamAge / s.billowDecay) * Math.exp(-(billowDz * billowDz)) * dissipate * lifeHeight;
  // Every crest obeys the same depth limit, including the unbroken swell line:
  // an unbroken swell cannot stand taller than gamma*d in the same water.
  // The swell share rides the same asymmetric cross-crest profile as the
  // crest, so the unbroken face keeps one continuous slope instead of a
  // broad symmetric hump flattening the top.
  const profileSwell = Math.exp(-(d * d) / (widthBack * widthBack));
  const swell = s.heightScale * depthLimited * s.swellShare *
    profileSwell * lifeHeight * dissipate;
  const lipSteep = s.lipSteepFloor + s.lipSteepGain * w.steepness;
  const lipDz = d - s.lipCurlZ;
  const curl = crestHeight * s.lipCurlHeight * lipSteep * closingFade * dissipate *
    lifeHeight *
    Math.exp(-(lipDz * lipDz) / (s.lipCurlWidth * s.lipCurlWidth));
  const height = base + billow + swell + curl;

  // --- derived channels: one depth field drives face, steepness, foam ---
  const faceBand =
    smoothstep(s.faceStart, s.faceFull, d) *
    (1 - smoothstep(widthFace * s.faceBandStart, widthFace * s.faceBandEnd, d));
  // Behind the peel front the wall is whitewater, not rideable face.
  const faceBack = 1 - s.faceBackDecay * smoothstep(0, r.width, -along);
  const approachGate = s.approachGateLo + s.approachGateGain *
    smoothstep(s.approachGateStart, s.approachGateEnd, -crestZ);
  // A rideable face steepens as Green's-law amplification Ks approaches the
  // breaking contour Ks_b (where H/d = gamma); deep-water swell carries no
  // rideable wall. Shoaling progress is derived from local depth and the
  // closed-form breaking depth, not from a spatial envelope.
  const ksBreak = shoalingCoefficient(w.breakDepth, r.deepDepth, DEFAULT_REEF_PARAMS.shoalingExponent);
  const shoalProgress = (ks - 1) / Math.max(ksBreak - 1, 1e-6);
  const faceOnset = smootherstep(s.faceOnsetStart, s.faceOnsetFull, shoalProgress);
  const face = clamp(faceBand * faceOnset * unbroken * faceBack *
    approachGate * closingFade * lifeRise, 0, 1);
  const steepBand = Math.exp(-(d * d) / (widthFace * widthFace * s.steepBandWidth));
  const steepness = clamp(steepBand * faceOnset * unbroken * faceBack *
    (s.steepFloor + s.steepRange * w.steepness) *
    (s.steepLifeBase + s.steepLifeGain * smoothstep(formStart, w.breakStart, t)) *
    closingFade * lifeRise, 0, 1);
  // Foam is the turbulent bore veil left by an irreversible break. Its
  // extent along the crest is the peel front itself (broken); its amplitude
  // decays with foam age and the set lifecycle. No spatial proximity mask:
  // that would re-shoal the foam as the front moves into shallower water.
  const foam = clamp(broken * dzGate * foamFade * dissipate, 0, 1);

  // --- crest lip line + spray: visual field, gated by the same breaking state ---
  const crestBase =
    Math.exp(-(d * d) / (widthFace * widthFace * s.crestWidthFactor)) * breakingProximity;
  const crestBehind = 1 - s.crestBehindFade * broken;
  const frontBoost = 1 + s.crestFrontBoost * smoothstep(0, 1.5, breakAge) *
    (1 - smoothstep(0, s.crestFrontSpan, Math.abs(behindFront)));
  const crestLip = crestBase * crestBehind * frontBoost * closingFade *
    smoothstep(0, s.crestRise, breakAge) * lifeHeight;
  const sprayGate =
    smoothstep(-s.sprayAhead, -s.sprayNear, behindFront) *
    (1 - smoothstep(s.sprayBehind0, s.sprayBehind, behindFront));
  const sprayDz = d - s.sprayZ;
  const crestSpray = s.sprayHeight * (0.45 + 0.55 * w.steepness) *
    smoothstep(0, 1.5, breakAge) * closingFade * dissipate * lifeHeight *
    sprayGate * Math.exp(-(sprayDz * sprayDz) / (s.sprayWidth * s.sprayWidth));
  const crest = clamp(crestLip + crestSpray, 0, 1);

  const visibility =
    waveVisibilityFade(crestZ, w) * waveTruncationFade(d, wavelength) * (w.capFade ?? 1);
  result.height = height * visibility;
  result.steepness = steepness * visibility;
  result.foam = foam * visibility;
  result.face = face * visibility;
  result.crest = crest * visibility;
  result.foamAge = foamAge;
  result.behindFront = behindFront;
  result.envelope = ratio;
  result.core = ks;
  result.broken = broken;
  return result;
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
    startTime: number = OPENING.firstArrival,
    startIndex: number = 0,
  ) {
    this.params = params;
    this.rng = rng;
    this.seedLabel = seedLabel;
    this.nextIndex = startIndex;
    this.nextArrival = startTime;
    this.peelDir = params.peelDir >= 0 ? 1 : -1;
    // The head has to break inside the player's forward view, so the peak
    // offset is clamped to the spawn frustum at the wave's break distance.
    const breakDistance = waveSpeed({ period: params.periodS }) * LIFECYCLE.breakLead;
    const maxOffset = maxPeakOffsetInSpawnView(breakDistance);
    // Fixed opening-wave peak placement (mirrored by peel direction and
    // clamped to the spawn frustum at the wave's break distance). The
    // randomized sets keep their own peak anchor in drawSetBaseline.
    this.peakOrigin = clamp(
      -this.peelDir * OPENING.firstPeakOffsetX,
      -maxOffset,
      maxOffset,
    );
    this.peakJitter = (params.peakJitter * 3.2) / 18;
  }

  /** Arrival time the next `next()` call will emit (drives look-ahead buffering). */
  get nextWaveArrival(): number {
    return this.nextArrival;
  }

  private beginSet(): void {
    if (this.setIndex > 0) {
      // Lull before every set after the opening one: the configured calm
      // spell between sets, drawn straight inside [lullMin, lullMax] (no cap;
      // the realistic rhythm is the owner's choice), then the level-1 draws
      // for the new set.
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
      // Fixed opening fixture: no lull, no randomness, guaranteed perfect.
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
    // The head has to break inside the player's forward view, so the set's
    // peak anchor is clamped to the spawn frustum at the set's break
    // distance (the same rule the fixed opening set uses).
    const maxOffset = maxPeakOffsetInSpawnView(
      waveSpeed({ period: this.setPeriod }) * LIFECYCLE.breakLead,
    );
    this.setPeakX = clamp(
      origin + range(rng, -peakJitter, peakJitter),
      -maxOffset,
      maxOffset,
    );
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
    // Opening composition shape: keep the fixture open-faced and peeling
    // fast enough that the wall reads in both portrait and landscape forward
    // views. Clamped to the live tuning bounds so ?tune still honours them.
    const peelAngle = clamp(
      OPENING.firstPeelAngle,
      Math.min(p.peelAngleMin, p.peelAngleMax),
      Math.max(p.peelAngleMin, p.peelAngleMax),
    );
    const steepness = clamp(
      OPENING.firstSteepness,
      Math.min(p.steepnessMin, p.steepnessMax),
      Math.max(p.steepnessMin, p.steepnessMax),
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
      peelAngle,
      // Peel speed derives from the reef contour angle under the LIVE tuning
      // ranges (createWave's default derivation would use DEFAULT_PARAMS).
      peelSpeed: Math.max(peelSpeedFromAngle(peelAngle, p), 0.05),
      steepness,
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
    // Per-wave peak jitter stays inside the spawn frustum too: the head of
    // the wave has to break where the player is looking.
    const maxOffset = maxPeakOffsetInSpawnView(
      waveSpeed({ period }) * LIFECYCLE.breakLead,
    );
    const peakX = clamp(
      this.setPeakX +
        (rng() * 2 - 1) * peakJitter * SET_RANDOMNESS.perWavePeakJitter * variance,
      -maxOffset,
      maxOffset,
    );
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
    const gapLo = Math.min(this.params.waveGapMin, this.params.waveGapMax);
    const gapHi = Math.max(this.params.waveGapMin, this.params.waveGapMax);
    if (this.wavesLeft <= 0) {
      this.setIndex++;
    } else if (this.setIndex === 0) {
      // Fixed in-set gap for the multi-wave tuned opening fixture
      // (deterministic, never a draw; the shipped fixture is a single wave).
      this.nextArrival += clamp((gapLo + gapHi) / 2, 1, 30);
    } else {
      // Level-2 arrival jitter: each in-set gap is drawn inside the configured
      // [waveGapMin, waveGapMax] bounds (no cap; realistic rhythm).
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
  private capWeights = new Map<string, number>();
  private capPrevCandidates = new Set<string>();
  private capLastT: number | null = null;
  /** Bumped whenever the wave stream is rebuilt (constructor / setParams change). */
  private scheduleGeneration = 0;
  /**
   * Same-t memo for activeWavesAt. One rendered frame calls the field 20+
   * times at the identical t (gameplay step + every board/body height probe),
   * and the method is the most expensive field query (scans, sort, Set/Map).
   * Every call with the same t recomputed identical state, so the first call
   * computes and later same-(t, protectedId, generation) calls return the
   * already-computed list. Callers already receive the shared listedBuf, so
   * returning the same buffer across a frame changes nothing observable.
   */
  private memoT: number | null = null;
  private memoProtectedId: string | null = null;
  private memoGeneration = -1;
  private memoResult: readonly Wave[] | null = null;
  /** Reused scratch buffers for activeWavesAt (no per-tick allocations). */
  private readonly activeBuf: { w: Wave; idx: number; score: number }[] = [];
  private readonly listedBuf: Wave[] = [];
  /** Scratch sample reused by sampleHeight (never escapes the call). */
  private readonly heightScratch: WaveSample = {
    height: 0, steepness: 0, foam: 0, face: 0, crest: 0,
    foamAge: 0, behindFront: 0, envelope: 0, core: 0, broken: 0,
  };

  constructor(params: Params, seed: string | number = "inwave") {
    this.params = { ...params };
    this.seedInput = seed;
    this.seedLabel = String(seed);
    this.resetStream();
    this.ensureUntil(1800);
  }

  private resetStream(): void {
    this.scheduler = new WaveSetScheduler(
      this.params,
      rngFromSeed(this.seedInput),
      this.seedLabel,
      OPENING.firstArrival,
    );
    this.waves = [];
    this.scheduleGeneration++;
    this.memoT = null;
    this.memoResult = null;
  }

  setParams(p: Params): void {
    const next = { ...p };
    const changed = waveGenParamsChanged(this.params, next);
    this.params = next;
    if (!changed) return;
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

  /**
   * The whole buffered schedule (every wave the scheduler has emitted so
   * far), ordered by arrival. Used by the set-rhythm audit (opening-wave
   * probe / tests) to measure the gaps between arrivals.
   */
  schedule(): readonly Wave[] {
    this.ensureUntil(this.horizon);
    return [...this.waves].sort((a, b) => a.arrival - b.arrival);
  }

  /** Pin a wave (the ridden wall) so the cap guard always keeps it listed. */
  protectWave(wave: Wave | string | null): void {
    this.protectedWaveId = typeof wave === "string" ? wave : wave ? wave.id : null;
  }

  /**
   * Waves that can contribute to the visible world band at time t, capped at
   * MAX_ACTIVE_WAVES. Cap-cull fade weights prevent any wave from popping.
   */
  activeWavesAt(t: number, protectedWave?: Wave | string | null): readonly Wave[] {
    const protectedId =
      typeof protectedWave === "string"
        ? protectedWave
        : protectedWave
          ? protectedWave.id
          : this.protectedWaveId;
    if (
      this.memoT === t &&
      this.memoGeneration === this.scheduleGeneration &&
      this.memoProtectedId === protectedId &&
      this.memoResult !== null
    ) {
      return this.memoResult;
    }
    this.ensureUntil(t + 120);
    for (const w of this.waves) w.capFade = 1;
    const active = this.activeBuf;
    active.length = 0;
    const cap = WAVE_CAP;
    const seawardEdge = WAVE_VISIBILITY.seawardEdge;
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i]!;
      if (t < waveStartTime(w) || t > w.endTime) continue;
      const crestZ = waveCrestZ(w, t);
      if (crestZ < seawardEdge || crestZ > waveShoreFadeEnd(w)) continue;
      const formStart = w.breakStart - LIFECYCLE.formLead;
      const lifeStart = formStart - LIFECYCLE.approachLead;
      const score =
        waveVisibilityFade(crestZ, w) *
        smoothstep(lifeStart, formStart, t) *
        (1 - smoothstep(w.closeEnd, w.endTime, t)) *
        (1 + cap.lineupBonus / (1 + Math.abs(crestZ) / cap.lineupScale)) +
        (protectedId !== null && w.id === protectedId ? cap.protectedBoost : 0);
      active.push({ w, idx: i, score });
    }
    const byScore = [...active].sort((a, b) => b.score - a.score || a.idx - b.idx);
    const desired = byScore.slice(0, MAX_ACTIVE_WAVES);
    const desiredSet = new Set(desired.map((c) => c.w.id));

    const dt = this.capLastT === null ? null : t - this.capLastT;
    if (dt === null || dt < -1e-9 || dt > 2) {
      this.capWeights.clear();
      for (const c of desired) this.capWeights.set(c.w.id, 1);
    } else if (dt > 0) {
      const step = Math.min(dt, 0.25);
      for (const id of [...this.capWeights.keys()]) {
        if (!desiredSet.has(id) && !active.some((c) => c.w.id === id)) {
          this.capWeights.delete(id);
        }
      }
      for (const [id, wt] of [...this.capWeights.entries()]) {
        const next = desiredSet.has(id)
          ? Math.min(1, wt + step / cap.fadeInSeconds)
          : Math.max(0, wt - step / cap.fadeOutSeconds);
        if (next <= 0) this.capWeights.delete(id);
        else if (next !== wt) this.capWeights.set(id, next);
      }
      for (const c of desired) {
        if (this.capWeights.size >= MAX_ACTIVE_WAVES) break;
        const id = c.w.id;
        if (!this.capWeights.has(id)) {
          this.capWeights.set(id, this.capPrevCandidates.has(id) ? 0 : 1);
        }
      }
    }
    this.capPrevCandidates = new Set(active.map((c) => c.w.id));
    this.capLastT = t;

    const scoreById = new Map<string, { w: Wave; idx: number; score: number }>();
    for (const c of active) {
      scoreById.set(c.w.id, c);
      c.w.capFade = 0;
    }
    const listed = this.listedBuf;
    listed.length = 0;
    for (const id of this.capWeights.keys()) {
      const entry = scoreById.get(id);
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
    this.memoT = t;
    this.memoProtectedId = protectedId;
    this.memoGeneration = this.scheduleGeneration;
    this.memoResult = listed;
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

  /**
   * Height-only aggregate over the active wave list, allocation-free.
   * The scene's board/body probes query the surface 20+ times per frame and
   * read only `.height`; reusing one scratch WaveSample removes that GC churn
   * without touching the sampled equation. Same height as `.sample(x, z, t).height`.
   */
  sampleHeight(x: number, z: number, t: number): number {
    const active = this.activeWavesAt(t);
    let height = 0;
    const scratch = this.heightScratch;
    for (const w of active) {
      height += sampleWave(w, x, z, t, scratch).height;
    }
    return height;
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