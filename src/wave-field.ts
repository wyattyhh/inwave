// Analytic parametric reef wave field — the core asset.
// Each wave is a parameter set; rendering and gameplay read the same
// equations, so the picture is honest: a wave that looks good is good.
//
// Coordinates: x along the reef. Facing shore (+z) the rider's right is -x,
// so a right-hander peels toward -x: peelDir defaults to -1.
// z toward shore, lineup near z = 0, waves travel in +z.
// Quality is the peel angle: 0° closeout, ~30° rideable floor,
// 45–66° comfortable (Walker 1974; Hutt, Black & Mead 2001).

import type { Params } from "./params.ts";
import { intRange, range, rngFromSeed, type Rng } from "./rng.ts";

export interface Wave {
  /** Time (s) the crest reaches the lineup (z = 0). */
  arrival: number;
  height: number; // metres
  period: number; // seconds
  peelAngle: number; // degrees
  peakX: number; // where breaking starts
  setIndex: number;
  indexInSet: number;
  setSize: number;
}

export interface WaveSample {
  height: number; // metres above mean sea level
  steepness: number; // 0..~1.5, face slope factor
  foam: number; // 0..1 broken whitewater mask
  face: number; // 0..1 unbroken face factor (the rideable wall)
}

export const GRAVITY = 9.81;
/** Seconds before arrival that breaking starts at the peak. */
export const BREAK_LEAD = 7;

export function waveSpeed(w: Pick<Wave, "period">): number {
  // Shallow reef celerity, gentler than deep-water phase speed.
  return Math.min(6.5, Math.max(3.5, 0.45 * w.period));
}

export function peelSpeed(w: Wave): number {
  const rad = (Math.max(w.peelAngle, 2) * Math.PI) / 180;
  return waveSpeed(w) / Math.sin(rad);
}

export function isGoodWave(w: Wave): boolean {
  return w.peelAngle >= 40 && w.peelAngle <= 66;
}
export function isCloseout(w: Wave): boolean {
  return w.peelAngle < 15;
}

function drawPeelAngle(rng: Rng, goodShare: number): number {
  if (rng() < goodShare) return range(rng, 40, 66);
  const r = rng();
  if (r < 0.4) return range(rng, 2, 14); // closeout: whole line dumps
  if (r < 0.75) return range(rng, 15, 30); // soft / crumbly
  return range(rng, 67, 85); // slow, fat shoulder
}

/** Generate `count` waves of scheduled sets starting after `startTime`. Pure. */
export function generateWaves(params: Params, rng: Rng, count: number, startTime: number): Wave[] {
  const waves: Wave[] = [];
  let t = startTime;
  let setIndex = 0;
  while (waves.length < count) {
    const setSize = intRange(rng, params.wavesPerSetMin, params.wavesPerSetMax);
    for (let i = 0; i < setSize && waves.length < count; i++) {
      // Middle waves of a set run biggest (set physics: group envelope).
      const envelope = setSize === 1 ? 1 : 0.65 + 0.5 * Math.sin((Math.PI * (i + 0.5)) / setSize);
      const height = Math.min(
        params.heightMax * 1.15,
        range(rng, params.heightMin, params.heightMax) * envelope,
      );
      waves.push({
        arrival: t,
        height,
        period: range(rng, params.periodMin, params.periodMax),
        peelAngle: drawPeelAngle(rng, params.goodWaveShare),
        peakX: range(rng, -params.peakJitter, params.peakJitter),
        setIndex,
        indexInSet: i,
        setSize,
      });
      t += range(rng, params.waveGapMin, params.waveGapMax);
    }
    setIndex++;
    t += range(rng, params.lullMin, params.lullMax);
  }
  return waves;
}

/** Crest z position at time t (lineup is z = 0, waves travel +z). */
export function crestZ(w: Wave, t: number): number {
  return waveSpeed(w) * (t - w.arrival);
}

/** Peel front x at time t; breaking starts at the peak BREAK_LEAD s before arrival. */
export function peelFrontX(w: Wave, t: number, peelDir: number): number {
  const breakStart = w.arrival - BREAK_LEAD;
  if (t <= breakStart) return w.peakX - peelDir * 1e6; // nothing broken yet
  return w.peakX + peelDir * peelSpeed(w) * (t - breakStart);
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Sample one wave's contribution at (x, z, t). */
export function sampleWave(w: Wave, x: number, z: number, t: number, peelDir: number): WaveSample {
  const c = waveSpeed(w);
  const wavelength = c * w.period;
  const dz = z - crestZ(w, t);
  // Asymmetric ridge: gentle back, steep face on the shore side (dz > 0).
  const widthBack = wavelength / 5;
  const widthFace = wavelength / 11;
  const width = dz > 0 ? widthFace : widthBack;
  const ridge = Math.exp(-(dz * dz) / (width * width));
  if (ridge < 0.001) return { height: 0, steepness: 0, foam: 0, face: 0 };

  // Along-crest envelope: long tapering shoulder in the peel direction,
  // short falloff behind the peak. Shoulder length grows with peel angle.
  const along = peelDir * (x - w.peakX); // >0 toward the shoulder
  const shoulderLen = 25 + w.peelAngle * 1.6; // metres of rideable wall
  const envelope =
    along >= 0
      ? 1 - 0.75 * smoothstep(shoulderLen * 0.55, shoulderLen, along)
      : 1 - 0.9 * smoothstep(0, 22, -along);
  if (envelope <= 0.01) return { height: 0, steepness: 0, foam: 0, face: 0 };

  // Broken behind the peel front: height collapses, foam appears.
  const front = peelFrontX(w, t, peelDir);
  const behindFront = peelDir * (front - x); // >0 means already broken here
  const broken = smoothstep(2, 10, behindFront);
  const heightFactor = 1 - 0.72 * broken;

  const height = w.height * ridge * envelope * heightFactor;
  // Face steepness: strongest on the unbroken shore-side face near the crest.
  const faceBand = Math.exp(-((dz - widthFace * 0.7) ** 2) / (widthFace * widthFace));
  const steepness = (w.height / Math.max(widthFace, 1)) * 6 * faceBand * ridge * envelope * (1 - broken);
  const foam = broken * ridge * envelope * smoothstep(-widthFace, widthFace * 1.5, dz);
  const face = faceBand * ridge * envelope * (1 - broken);

  return { height, steepness, foam, face };
}

/** A living wave field: lazily scheduled sets around the current time. */
export class WaveField {
  private waves: Wave[] = [];
  private generatedUntil = -Infinity;
  private readonly rng: Rng;
  private params: Params;

  constructor(params: Params, seed: string | number = "inwave") {
    this.params = params;
    this.rng = rngFromSeed(seed);
  }

  setParams(params: Params): void {
    this.params = params;
  }

  /** Ensure waves exist covering [t - 60, t + 240]. */
  private ensure(t: number): void {
    if (this.generatedUntil === -Infinity) {
      // First set arrives soon after opening, so the screensaver is alive.
      const first = generateWaves(this.params, this.rng, 24, t + 12);
      this.waves.push(...first);
      this.generatedUntil = first[first.length - 1]?.arrival ?? t;
    }
    while (this.generatedUntil < t + 240) {
      const more = generateWaves(this.params, this.rng, 24, this.generatedUntil + this.params.lullMin);
      this.waves.push(...more);
      this.generatedUntil = more[more.length - 1]?.arrival ?? this.generatedUntil;
    }
    // Prune waves long past.
    while (this.waves.length > 0 && (this.waves[0]?.arrival ?? Infinity) < t - 90) {
      this.waves.shift();
    }
  }

  wavesAt(t: number): readonly Wave[] {
    this.ensure(t);
    return this.waves;
  }

  sample(x: number, z: number, t: number): WaveSample {
    this.ensure(t);
    let height = 0;
    let steepness = 0;
    let foam = 0;
    let face = 0;
    for (const w of this.waves) {
      if (Math.abs(t - w.arrival) > w.period * 2.2) continue;
      const s = sampleWave(w, x, z, t, this.params.peelDir);
      height += s.height;
      steepness = Math.max(steepness, s.steepness);
      foam = Math.max(foam, s.foam);
      face = Math.max(face, s.face);
    }
    return { height, steepness, foam: Math.min(1, foam), face: Math.min(1, face) };
  }
}
