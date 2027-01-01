// Compatibility re-export: the single wave geometry core lives in wave.ts.
export * from "./wave.ts";

import { DEFAULT_REEF_PARAMS, type ReefParams } from "./params.ts";
import {
  DEFAULT_PARAMS,
  isCloseout,
  isGoodWave,
  qualityShares,
  waveSpeed,
  type Params,
  type Wave,
} from "./wave.ts";

/** Quantitative rhythm, set/lull feel and quality summary of a wave schedule. */
export interface ScheduleMetrics {
  waveCount: number;
  setCount: number;
  windowSeconds: number;
  wavesPerMinute: number;
  setSizeMin: number;
  setSizeMax: number;
  setSizeMean: number;
  gapMin: number;
  gapMax: number;
  gapMean: number;
  lullMin: number;
  lullMax: number;
  lullMean: number;
  lullStd: number;
  /** lullMin - gapMax: > 0 means every lull reads longer than every in-set gap. */
  separation: number;
  /** lullMean / gapMean: how strongly arrivals group into sets. */
  contrast: number;
  longestLull: number;
  goodShare: number;
  exceptionalShare: number;
  closeoutShare: number;
  /** Share in the documented 40-66 deg good peel range (at default peel bounds). */
  peelDefinedGoodShare: number;
}

function mean(values: readonly number[]): number {
  return values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0;
}

function std(values: readonly number[]): number {
  if (!values.length) return 0;
  const m = mean(values);
  return Math.sqrt(mean(values.map((v) => (v - m) ** 2)));
}

function minMax(values: readonly number[]): [number, number] {
  if (!values.length) return [0, 0];
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

/** Mean arrival rate implied by the configured set rhythm. */
export function expectedWavesPerMinute(params: Params): number {
  const setMin = Math.max(1, Math.floor(params.wavesPerSetMin));
  const setMax = Math.max(setMin, Math.floor(params.wavesPerSetMax));
  const meanSetSize = (setMin + setMax) / 2;
  const meanGap =
    (Math.min(params.waveGapMin, params.waveGapMax) +
      Math.max(params.waveGapMin, params.waveGapMax)) /
    2;
  const meanLull =
    (Math.min(params.lullMin, params.lullMax) +
      Math.max(params.lullMin, params.lullMax)) /
    2;
  const cycle = (meanSetSize - 1) * meanGap + meanLull;
  return cycle > 0 ? (60 * meanSetSize) / cycle : 0;
}

/** Audit a seed's arrival schedule (in arrival order), without touching geometry. */
export function auditSchedule(
  waves: readonly Wave[],
  params: Params = DEFAULT_PARAMS,
  windowSeconds?: number,
): ScheduleMetrics {
  const sets = new Map<number, number>();
  const gaps: number[] = [];
  const lulls: number[] = [];
  for (let i = 0; i < waves.length; i++) {
    const w = waves[i]!;
    // Declared set size, so a window boundary truncating the last set does
    // not masquerade as a 1-wave set.
    sets.set(w.setIndex, w.setSize);
    if (i > 0) {
      const prev = waves[i - 1]!;
      const gap = w.arrival - prev.arrival;
      if (w.setIndex === prev.setIndex) gaps.push(gap);
      else lulls.push(gap);
    }
  }
  const sizes = [...sets.values()];
  const [gapMin, gapMax] = minMax(gaps);
  const [lullMin, lullMax] = minMax(lulls);
  const gapMean = mean(gaps);
  const lullMean = mean(lulls);
  const span =
    windowSeconds ??
    (waves.length > 1 ? waves[waves.length - 1]!.arrival - waves[0]!.arrival : 0);
  const n = waves.length;
  const good = waves.filter(isGoodWave).length;
  const exceptional = waves.filter((w) => w.quality === "exceptional").length;
  const closeout = waves.filter(isCloseout).length;
  const peelGood = waves.filter(
    (w) => w.peelAngle >= 40 - 1e-9 && w.peelAngle <= 66 + 1e-9,
  ).length;
  return {
    waveCount: n,
    setCount: sets.size,
    windowSeconds: span,
    wavesPerMinute: span > 0 ? (n / span) * 60 : 0,
    setSizeMin: sizes.length ? Math.min(...sizes) : 0,
    setSizeMax: sizes.length ? Math.max(...sizes) : 0,
    setSizeMean: mean(sizes),
    gapMin,
    gapMax,
    gapMean,
    lullMin,
    lullMax,
    lullMean,
    lullStd: std(lulls),
    separation: gaps.length ? lullMin - gapMax : lullMin,
    contrast: gapMean > 0 ? lullMean / gapMean : lulls.length ? Infinity : 0,
    longestLull: lullMax,
    goodShare: n ? good / n : 0,
    exceptionalShare: n ? exceptional / n : 0,
    closeoutShare: n ? closeout / n : 0,
    peelDefinedGoodShare: n ? peelGood / n : 0,
  };
}

/** Design-intent violations for a schedule audit; empty means the feel holds. */
export function scheduleFeelIssues(m: ScheduleMetrics, params: Params): string[] {
  const issues: string[] = [];
  if (m.waveCount === 0) return ["no waves in schedule"];
  const eps = 1e-6;
  const setMin = Math.max(1, Math.floor(params.wavesPerSetMin));
  const setMax = Math.max(setMin, Math.floor(params.wavesPerSetMax));
  const gapLo = Math.min(params.waveGapMin, params.waveGapMax);
  const gapHi = Math.max(params.waveGapMin, params.waveGapMax);
  const lullLo = Math.min(params.lullMin, params.lullMax);
  const lullHi = Math.max(params.lullMin, params.lullMax);
  if (m.setSizeMin < setMin - eps || m.setSizeMax > setMax + eps) {
    issues.push("set size outside configured range");
  }
  if (m.gapMin < gapLo - eps || m.gapMax > gapHi + eps) {
    issues.push("in-set gap outside configured range");
  }
  if (m.lullMin < lullLo - eps || m.lullMax > lullHi + eps) {
    issues.push("lull outside configured range");
  }
  if (m.separation <= 0) issues.push("lulls overlap in-set gaps");
  if (m.contrast > 0 && m.contrast < 2) issues.push("set/lull contrast too weak");
  if (Math.abs(m.wavesPerMinute - expectedWavesPerMinute(params)) > 1) {
    issues.push("waves per minute drifted from schedule");
  }
  // Quality shares are only statistically meaningful over a large enough
  // sample; a 10-minute window (~35 waves) has ~0.08 sampling noise.
  if (m.waveCount >= 200) {
    if (Math.abs(m.goodShare - params.goodWaveShare) > 0.05) {
      issues.push("good wave share drifted from target");
    }
    const shares = qualityShares(params.goodWaveShare);
    if (Math.abs(m.closeoutShare - shares.closeout) > 0.05) {
      issues.push("closeout share drifted from target");
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Reef bathymetry, Green's-law shoaling and the H/d breaking criterion
// ---------------------------------------------------------------------------
//
// A wave approaching from deep water shoals as the reef face rises: Green's
// law gives H(d) = H0 * (d0 / d)^n (n = 1/4), so H/d grows as depth falls.
// Breaking starts where the shoaled height reaches the depth limit
// H / d = breakRatio (~0.78, McCowan's criterion). Solving that condition for
// depth yields the breaking depth for an incoming offshore wave; walking the
// bathymetry seaward-to-shoreward finds where the reef first reaches it. The
// shallowest part of the reef reaches breaking depth first, so the derived
// point is the wave peak, fixed in the world by the reef.

/** Two-dimensional reef bathymetry (metres; +z is shoreward). */
export interface ReefBathymetry {
  /** Offshore depth at the seaward toe of the reef. */
  deepDepth: number;
  /** Shallowest depth at the reef peak (x = peakX). */
  crestDepth: number;
  /** How much the crest deepens at |x - peakX| = width. */
  flankRise: number;
  /** Along-reef scale of the peak. */
  width: number;
  /** World x of the shallowest point of the reef. */
  peakX: number;
  /** World z of the reef crest line. */
  crestZ: number;
  /** Horizontal run of the seaward reef face from toe to crest. */
  faceRun: number;
  /** Depth behind the reef crest (shoreward). */
  lagoonDepth: number;
  /** Horizontal run from the crest to the lagoon depth. */
  lagoonRun: number;
}

/** Build the world-fixed reef bathymetry from the current params. */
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

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function smoothstep01(x: number): number {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
}

/**
 * Local crest depth along the reef: shallowest at the peak and deepening
 * quadratically along the flanks, capped at the offshore depth so the reef
 * fades into deep water far from the peak.
 */
function localCrestDepth(b: ReefBathymetry, x: number): number {
  const deep = Math.max(b.deepDepth, 1e-6);
  const dx = (x - b.peakX) / Math.max(Math.abs(b.width), 1e-6);
  const rise = Math.max(0, b.flankRise) * dx * dx;
  const depth = Math.max(0, b.crestDepth) + rise;
  return Math.min(deep, depth);
}

/**
 * Still-water depth at world point (x, z). Depth decreases smoothly across
 * the seaward reef face to the crest, then deepens into the lagoon behind it.
 */
export function reefDepthAt(b: ReefBathymetry, x: number, z: number): number {
  const deep = Math.max(b.deepDepth, 1e-6);
  const crest = localCrestDepth(b, x);
  const faceRun = Math.max(b.faceRun, 1e-6);
  const toeZ = b.crestZ - faceRun;
  if (z <= toeZ) return deep;
  if (z <= b.crestZ) {
    const progress = (z - toeZ) / faceRun;
    return deep + (crest - deep) * smoothstep01(progress);
  }
  const lagoonRun = Math.max(b.lagoonRun, 1e-6);
  const progress = clamp01((z - b.crestZ) / lagoonRun);
  return crest + (b.lagoonDepth - crest) * smoothstep01(progress);
}

/** Green's-law shoaling coefficient Ks = (deepDepth / depth)^exponent. */
export function shoalingCoefficient(
  depth: number,
  deepDepth: number,
  exponent: number = DEFAULT_REEF_PARAMS.shoalingExponent,
): number {
  if (depth <= 0) return Infinity;
  if (deepDepth <= 0) return 1;
  // No de-shoaling in water deeper than the offshore reference.
  const d = Math.min(depth, deepDepth);
  return Math.pow(deepDepth / d, Math.max(0, exponent));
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
  if (depth <= 0) return Infinity;
  return shoaledHeight(offshoreHeight, depth, deepDepth, exponent) / depth;
}

/**
 * Depth at which a shoaling wave first reaches H / d = breakRatio.
 * Closed-form from H0 * (d0 / d)^n / d = breakRatio.
 */
export function breakingDepth(
  offshoreHeight: number,
  deepDepth: number,
  breakRatio: number = DEFAULT_REEF_PARAMS.breakRatio,
  exponent: number = DEFAULT_REEF_PARAMS.shoalingExponent,
): number {
  if (!(offshoreHeight > 0) || !(deepDepth > 0) || !(breakRatio > 0)) return 0;
  const n = Math.max(0, exponent);
  const numerator = offshoreHeight * Math.pow(deepDepth, n);
  return Math.pow(numerator / breakRatio, 1 / (1 + n));
}

/** World-fixed first breaking point derived from the reef depth profile. */
export interface BreakPoint {
  /** World x of the first breaking point (the wave peak). */
  x: number;
  /** World z of the first breaking point (crest travels +z). */
  z: number;
  /** Local still-water depth at the break point (m). */
  depth: number;
  /** Shoaled wave height at the break point (m). */
  height: number;
  /** Shoaled H/d at the break point (~breakRatio). */
  ratio: number;
  /** Breaking depth solved from the H/d criterion before locating it on the reef. */
  breakDepth: number;
  offshoreHeight: number;
  period: number;
  /** Time the crest reaches the break point (s). */
  breakTime: number;
}

export interface BreakOptions {
  breakRatio?: number;
  shoalingExponent?: number;
}

/**
 * Derive the first breaking point of an incoming wave from the reef
 * bathymetry. The wave shoals over the seaward reef face; the break point is
 * where the shallowest along-reef section first reaches H/d = breakRatio.
 * Returns null when the reef never gets shallow enough to break the wave.
 */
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
  const faceRun = Math.max(b.faceRun, 1e-6);
  const toeZ = b.crestZ - faceRun;

  const dBreak = breakingDepth(wave.height, deep, gamma, exponent);
  if (!(dBreak > 0)) return null;
  // The shallowest reef depth cannot reach the breaking depth: no break.
  const shallowest = localCrestDepth(b, b.peakX);
  if (dBreak < shallowest) return null;

  // A wave already over the limit at the offshore reference breaks at the
  // toe; otherwise the crossing is inside the face.
  const targetDepth = Math.min(dBreak, deep);

  // For a fixed x, depth falls monotonically from deep at the toe to the
  // local crest depth, so bisection finds the seaward-most crossing.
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

  // Scan along the reef for the earliest (most offshore) break, then refine
  // the peak x with a ternary search inside the best grid cell.
  const span = 4 * Math.max(Math.abs(b.width), 1);
  const steps = 400;
  const cell = (2 * span) / steps;
  let bestX = b.peakX;
  let bestZ = breakZAt(bestX);
  if (!Number.isFinite(bestZ)) return null;
  for (let i = 0; i <= steps; i++) {
    const x = b.peakX - span + i * cell;
    const z = breakZAt(x);
    if (z < bestZ) {
      bestZ = z;
      bestX = x;
    }
  }
  let lo = Math.max(b.peakX - span, bestX - cell);
  let hi = Math.min(b.peakX + span, bestX + cell);
  for (let i = 0; i < 50; i++) {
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
