// Wind/current forecast for the shared sea surface and floating surfer.
//
// Pure TS: no DOM/Three.js. A forecast is a time-indexed list of wind and
// ocean-current velocities (m/s). Current plus a small wind-driven surface
// drift advects the whole sea horizontally through the time integral of the
// surface velocity; wind also raises a short, direction-aligned chop on top
// of the swell. A calm or absent forecast reproduces the original sea exactly.

/** World-space horizontal vector in the sea plane (x right, z shoreward). */
export interface SurfaceVector {
  x: number;
  z: number;
}

/** Canonical forecast sample: wind and current are velocities (m/s). */
export interface ForecastSample {
  /** Simulation time in seconds. */
  time: number;
  /** Wind velocity (direction the air moves toward), m/s. */
  wind: SurfaceVector;
  /** Ocean current velocity (direction the water moves toward), m/s. */
  current: SurfaceVector;
}

/** Canonical, sorted forecast. Build one with createForecast() for reuse. */
export interface Forecast {
  readonly samples: readonly ForecastSample[];
}

/**
 * Flexible forecast row accepted by createForecast()/normalizeForecast():
 * - time/t (seconds; defaults to 0)
 * - wind/current as { x, z } vectors, { speed, angle } polar vectors (angle
 *   in radians from +x toward +z), or component fields windX/windZ,
 *   currentX/currentZ, windSpeed/currentSpeed + optional windDir/currentDir;
 * - windFromDeg (meteorological "from" compass degrees, north = -z) and
 *   currentDeg (toward compass degrees) as convenient helpers.
 * Units are metres per second throughout.
 */
export interface ForecastPointInput {
  time?: number;
  t?: number;
  wind?: SurfaceVector | { speed: number; angle?: number; dir?: number } | number;
  current?: SurfaceVector | { speed: number; angle?: number; dir?: number } | number;
  windX?: number;
  windZ?: number;
  currentX?: number;
  currentZ?: number;
  windSpeed?: number;
  windDir?: number;
  windFromDeg?: number;
  currentSpeed?: number;
  currentDir?: number;
  currentDeg?: number;
}

export type ForecastInput =
  | Forecast
  | readonly ForecastPointInput[]
  | { readonly samples?: readonly ForecastPointInput[]; readonly points?: readonly ForecastPointInput[] }
  | ForecastPointInput;

const NORMALIZED = Symbol("inwave.forecast.normalized");
const DRIFT_CUMULATIVE = Symbol("inwave.forecast.driftCumulative");

interface PreparedForecast extends Forecast {
  readonly [NORMALIZED]: true;
  readonly [DRIFT_CUMULATIVE]: readonly SurfaceVector[];
}

/** Fraction of wind speed carried by the water surface (classic ~3% drift). */
export const WIND_DRIFT_RATIO = 0.03;

/** Short wind-chop wave constants shared by CPU and GLSL. */
export const WIND_CHOP = {
  /** Wind speed below which no chop is raised (m/s). */
  threshold: 1.5,
  /** Amplitude scale (metres per (m/s)^1.5). */
  coeff: 0.0016,
  /** Upper amplitude clamp (metres). */
  max: 0.3,
  /** Two cross-hatched chop components relative to the wind direction. */
  waves: [
    { wavelength: 8, share: 0.65, angle: 0, phase: 0 },
    { wavelength: 4.4, share: 0.35, angle: 0.55, phase: 1.7 },
  ],
} as const;

const G = 9.81;

function finite(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function parseVectorFields(record: Record<string, unknown>, kind: "wind" | "current"): SurfaceVector {
  const nested = record[kind];
  if (nested && typeof nested === "object") {
    const obj = nested as Record<string, unknown>;
    if (typeof obj.x === "number" || typeof obj.z === "number") {
      return { x: finite(obj.x), z: finite(obj.z) };
    }
    const speed = finite(obj.speed);
    const angleField = typeof obj.angle === "number"
      ? obj.angle
      : typeof obj.dir === "number"
        ? obj.dir
        : undefined;
    if (angleField !== undefined) {
      const angle = finite(angleField);
      return { x: speed * Math.cos(angle), z: speed * Math.sin(angle) };
    }
    // Bare speed with no direction: no horizontal push.
    return { x: 0, z: 0 };
  }

  const xKey = kind === "wind" ? "windX" : "currentX";
  const zKey = kind === "wind" ? "windZ" : "currentZ";
  if (typeof record[xKey] === "number" || typeof record[zKey] === "number") {
    return { x: finite(record[xKey]), z: finite(record[zKey]) };
  }

  const scalarSpeed = typeof nested === "number" ? nested : 0;
  const speedValue = kind === "wind" ? record.windSpeed : record.currentSpeed;
  const speed = finite(speedValue, scalarSpeed);

  if (kind === "wind" && typeof record.windFromDeg === "number") {
    // Meteorological "from" degrees, clockwise from north (-z). Wind blows
    // toward the opposite bearing: from 0 (north) blows toward +z (south).
    const rad = (finite(record.windFromDeg) * Math.PI) / 180;
    return { x: -speed * Math.sin(rad), z: speed * Math.cos(rad) };
  }
  if (kind === "current" && typeof record.currentDeg === "number") {
    // Oceanographic "toward" degrees, clockwise from north (-z).
    const rad = (finite(record.currentDeg) * Math.PI) / 180;
    return { x: speed * Math.sin(rad), z: -speed * Math.cos(rad) };
  }

  const dirValue = kind === "wind" ? record.windDir : record.currentDir;
  if (scalarSpeed !== 0) {
    const angle = finite(dirValue, finite(record.direction, finite(record.angle)));
    return { x: scalarSpeed * Math.cos(angle), z: scalarSpeed * Math.sin(angle) };
  }
  if (speed !== 0) {
    const angle = finite(dirValue, finite(record.direction, finite(record.angle)));
    return { x: speed * Math.cos(angle), z: speed * Math.sin(angle) };
  }
  return { x: 0, z: 0 };
}

function normalizePoint(raw: ForecastPointInput | Record<string, unknown>): ForecastSample {
  const record = raw as Record<string, unknown>;
  const time = finite(record.time, finite(record.t));
  return {
    time,
    wind: parseVectorFields(record, "wind"),
    current: parseVectorFields(record, "current"),
  };
}

/** Surface velocity at a sample: current plus wind-driven surface drift. */
export function surfaceDriftVelocity(wind: SurfaceVector, current: SurfaceVector): SurfaceVector {
  return {
    x: current.x + wind.x * WIND_DRIFT_RATIO,
    z: current.z + wind.z * WIND_DRIFT_RATIO,
  };
}

/** Normalize any accepted forecast shape into a sorted canonical forecast. */
export function createForecast(input: ForecastInput | null | undefined): PreparedForecast {
  if (input && typeof input === "object" && (input as Partial<PreparedForecast>)[NORMALIZED] === true) {
    return input as PreparedForecast;
  }
  let rows: readonly ForecastPointInput[] = [];
  if (Array.isArray(input)) {
    rows = input as readonly ForecastPointInput[];
  } else if (input && typeof input === "object") {
    const record = input as Record<string, unknown>;
    if (Array.isArray(record.samples)) rows = record.samples as readonly ForecastPointInput[];
    else if (Array.isArray(record.points)) rows = record.points as readonly ForecastPointInput[];
    else rows = [input as ForecastPointInput];
  }
  const samples = rows.map((row) => normalizePoint(row as Record<string, unknown>));
  samples.sort((a, b) => a.time - b.time);

  // Cumulative surface drift displacement from simulation t = 0 to each
  // sample time, so advection queries are O(log n) and exact for piecewise
  // linear forecasts.
  const cumulative: SurfaceVector[] = [];
  const first = samples[0];
  if (first) {
    const v0 = surfaceDriftVelocity(first.wind, first.current);
    // Constant extension before the first sample (back to t = 0).
    let cumX = v0.x * first.time;
    let cumZ = v0.z * first.time;
    cumulative.push({ x: cumX, z: cumZ });
    for (let i = 1; i < samples.length; i++) {
      const a = samples[i - 1]!;
      const b = samples[i]!;
      const va = surfaceDriftVelocity(a.wind, a.current);
      const vb = surfaceDriftVelocity(b.wind, b.current);
      const dt = b.time - a.time;
      cumX += ((va.x + vb.x) * 0.5) * dt;
      cumZ += ((va.z + vb.z) * 0.5) * dt;
      cumulative.push({ x: cumX, z: cumZ });
    }
  }
  const prepared = { samples } as unknown as Record<PropertyKey, unknown>;
  Object.defineProperty(prepared, NORMALIZED, { value: true, enumerable: false });
  Object.defineProperty(prepared, DRIFT_CUMULATIVE, { value: cumulative, enumerable: false });
  return prepared as unknown as PreparedForecast;
}

/** Alias for createForecast(): normalize any supported forecast shape. */
export const normalizeForecast = createForecast;

const EMPTY_FORECAST = createForecast([]);

function resolveForecast(forecast: ForecastInput | null | undefined): PreparedForecast {
  if (!forecast) return EMPTY_FORECAST;
  return createForecast(forecast);
}

function lerpVector(a: SurfaceVector, b: SurfaceVector, k: number): SurfaceVector {
  return { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k };
}

/** Sample wind/current at time t; values clamp to the first/last forecast row. */
export function sampleForecast(
  forecast: ForecastInput | null | undefined,
  t: number,
): { wind: SurfaceVector; current: SurfaceVector } {
  const fc = resolveForecast(forecast);
  const samples = fc.samples;
  if (samples.length === 0) {
    return { wind: { x: 0, z: 0 }, current: { x: 0, z: 0 } };
  }
  const first = samples[0]!;
  if (t <= first.time) {
    return { wind: { ...first.wind }, current: { ...first.current } };
  }
  const last = samples[samples.length - 1]!;
  if (t >= last.time) {
    return { wind: { ...last.wind }, current: { ...last.current } };
  }
  // Binary search for the segment containing t.
  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid]!.time <= t) lo = mid;
    else hi = mid;
  }
  const a = samples[lo]!;
  const b = samples[hi]!;
  const span = b.time - a.time;
  const k = span > 0 ? (t - a.time) / span : 0;
  return {
    wind: lerpVector(a.wind, b.wind, k),
    current: lerpVector(a.current, b.current, k),
  };
}

/** Wind velocity at time t (m/s, clamped outside the forecast span). */
export function windAt(forecast: ForecastInput | null | undefined, t: number): SurfaceVector {
  return sampleForecast(forecast, t).wind;
}

/** Ocean current velocity at time t (m/s, clamped outside the forecast span). */
export function currentAt(forecast: ForecastInput | null | undefined, t: number): SurfaceVector {
  return sampleForecast(forecast, t).current;
}

/**
 * Eulerian surface water velocity at time t: current plus the ~3% wind-driven
 * surface drift. The wave field and the floating board both ride this.
 */
export function surfaceDriftAt(
  forecast: ForecastInput | null | undefined,
  t: number,
): SurfaceVector {
  const { wind, current } = sampleForecast(forecast, t);
  return surfaceDriftVelocity(wind, current);
}

/**
 * Cumulative surface drift displacement from simulation time 0 to t (metres).
 * Constant before the first sample and after the last sample; exact trapezoid
 * integral between piecewise-linear forecast rows. Used to advect the sea
 * surface so waves and floating bodies move together.
 */
export function surfaceAdvectionAt(
  forecast: ForecastInput | null | undefined,
  t: number,
): SurfaceVector {
  const fc = resolveForecast(forecast);
  const samples = fc.samples;
  if (samples.length === 0 || !(t > 0)) return { x: 0, z: 0 };
  const cumulative = fc[DRIFT_CUMULATIVE];
  const first = samples[0]!;
  if (t <= first.time) {
    const v0 = surfaceDriftVelocity(first.wind, first.current);
    return { x: v0.x * t, z: v0.z * t };
  }
  const last = samples[samples.length - 1]!;
  const lastCum = cumulative[cumulative.length - 1]!;
  if (t >= last.time) {
    const vLast = surfaceDriftVelocity(last.wind, last.current);
    const dt = t - last.time;
    return { x: lastCum.x + vLast.x * dt, z: lastCum.z + vLast.z * dt };
  }
  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid]!.time <= t) lo = mid;
    else hi = mid;
  }
  const a = samples[lo]!;
  const b = samples[hi]!;
  const va = surfaceDriftVelocity(a.wind, a.current);
  const vb = surfaceDriftVelocity(b.wind, b.current);
  const span = b.time - a.time;
  const k = span > 0 ? (t - a.time) / span : 0;
  const vt = lerpVector(va, vb, k);
  const dt = t - a.time;
  const base = cumulative[lo]!;
  return {
    x: base.x + ((va.x + vt.x) * 0.5) * dt,
    z: base.z + ((va.z + vt.z) * 0.5) * dt,
  };
}

/** Wind-chop amplitude in metres for a given wind velocity vector. */
export function windChopAmplitude(wind: SurfaceVector): number {
  const speed = Math.hypot(wind.x, wind.z);
  const effective = Math.max(0, speed - WIND_CHOP.threshold);
  if (effective <= 0) return 0;
  return Math.min(WIND_CHOP.max, WIND_CHOP.coeff * effective * Math.sqrt(effective));
}

/** Wind chop height at the advected sea point q = (x - drift). */
export function windChopHeight(
  qx: number,
  qz: number,
  t: number,
  wind: SurfaceVector,
  amplitude?: number,
): number {
  const amp = amplitude ?? windChopAmplitude(wind);
  if (amp <= 0) return 0;
  const speed = Math.hypot(wind.x, wind.z);
  const dx = speed > 1e-6 ? wind.x / speed : 0;
  const dz = speed > 1e-6 ? wind.z / speed : 1;
  let y = 0;
  for (const wave of WIND_CHOP.waves) {
    const ca = Math.cos(wave.angle);
    const sa = Math.sin(wave.angle);
    const rx = dx * ca - dz * sa;
    const rz = dx * sa + dz * ca;
    const k = (2 * Math.PI) / wave.wavelength;
    const phaseSpeed = Math.sqrt(G / k);
    y += amp * wave.share * Math.sin(k * (rx * qx + rz * qz - phaseSpeed * t) + wave.phase);
  }
  return y;
}

/** Minimal shape shared with the sea heave terms in wave.ts. */
export interface SeaHeaveTerm {
  readonly amp: number;
  readonly kx: number;
  readonly kz: number;
  readonly omega: number;
  readonly phase: number;
}

/** Forecast-aware sea height: advected swell plus wind chop. */
export function seaHeightWithForecast(
  terms: readonly SeaHeaveTerm[],
  x: number,
  z: number,
  t: number,
  heave: number,
  forecast: ForecastInput | null | undefined,
): number {
  const fc = resolveForecast(forecast);
  const advection = surfaceAdvectionAt(fc, t);
  const qx = x - advection.x;
  const qz = z - advection.z;
  let y = 0;
  for (const term of terms) {
    y += term.amp * Math.sin(term.kx * qx + term.kz * qz - term.omega * t + term.phase);
  }
  y *= heave;
  const wind = sampleForecast(fc, t).wind;
  const amp = windChopAmplitude(wind);
  if (amp > 0) {
    y += heave * windChopHeight(qx, qz, t, wind, amp);
  }
  return y;
}

export interface SurfaceSample {
  /** Sea height at (x, z, t) in metres. */
  height: number;
  /** Wind velocity at t (m/s). */
  wind: SurfaceVector;
  /** Ocean current velocity at t (m/s). */
  current: SurfaceVector;
  /** Eulerian surface drift velocity (current + wind surface drift). */
  drift: SurfaceVector;
  /** Cumulative surface drift displacement from t = 0 to t (metres). */
  advection: SurfaceVector;
  /** Wind-chop amplitude at t (metres, before heaveScale). */
  windChop: number;
}

/** Full surface state at a point: height plus the wind/current driving it. */
export function sampleSurfaceWithTerms(
  terms: readonly SeaHeaveTerm[],
  x: number,
  z: number,
  t: number,
  heaveScale: number,
  forecast: ForecastInput | null | undefined,
): SurfaceSample {
  const { wind, current } = sampleForecast(forecast, t);
  const drift = surfaceDriftVelocity(wind, current);
  const advection = surfaceAdvectionAt(forecast, t);
  return {
    height: seaHeightWithForecast(terms, x, z, t, heaveScale, forecast),
    wind,
    current,
    drift,
    advection,
    windChop: windChopAmplitude(wind),
  };
}
