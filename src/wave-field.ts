// Compatibility re-export: the single wave geometry core lives in wave.ts.
export * from "./wave.ts";

import {
  DEFAULT_PARAMS,
  isCloseout,
  isGoodWave,
  qualityShares,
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
