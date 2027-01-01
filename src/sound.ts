// Sound state + sea-state mapping (pure, no WebAudio at module load).
// The procedural ocean sound defaults OFF; audio.ts is only dynamically
// imported after the first toggle click, so normal visitors download nothing
// audio-related and no AudioContext exists before consent.
//
// The pure layer here owns both the wave-field -> sea-state mapping and the
// sea-state -> gain-band envelopes, so the sound design can be verified
// numerically without a browser or AudioContext.

import { breakingFrontX, sampleWave, waveCrestZ, type Wave } from "./wave.ts";

export const SOUND_DEFAULT_ENABLED = false;

export interface SoundToggleState {
  enabled: boolean;
}

export function createSoundToggle(enabled = SOUND_DEFAULT_ENABLED): SoundToggleState {
  return { enabled };
}

export function toggleSound(state: SoundToggleState): SoundToggleState {
  return { enabled: !state.enabled };
}

export function soundToggleLabel(enabled: boolean): string {
  return enabled ? "Ocean sound on" : "Ocean sound off";
}

export interface SeaState {
  /** Slow swell energy 0..1. */
  swell: number;
  /**
   * Rising-face wash 0..1: the drawn-out "draw" of an approaching face.
   * Builds while the crest is still seaward and hands off to `foam` as the
   * front breaks, so the sound anticipates the crash instead of jumping
   * straight into hiss.
   */
  wash: number;
  /** Whitewater / breaking foam energy 0..1. */
  foam: number;
  /** Light onshore air / wind 0..1; optional for older callers and tests. */
  wind?: number;
}

/** Named gain buses of the procedural ocean graph (all 0..~1 before master). */
export interface SeaBands {
  /** Deep rolling body of the sea. */
  deep: number;
  /** Sub-bass weight under the swell. */
  sub: number;
  /** Mid swell movement. */
  swell: number;
  /** Rising-face draw. */
  wash: number;
  /** Breaking whitewater hiss. */
  foam: number;
  /** Low body of a breaking crash. */
  break: number;
  /** Soft airy wind over the surface. */
  wind: number;
}

export const SEA_BAND_KEYS: readonly (keyof SeaBands)[] = [
  "deep", "sub", "swell", "wash", "foam", "break", "wind",
];

export function createSeaState(): SeaState {
  return { swell: 0.14, wash: 0.02, foam: 0.02, wind: 0.1 };
}

export function createSeaBands(): SeaBands {
  return { deep: 0, sub: 0, swell: 0, wash: 0, foam: 0, break: 0, wind: 0 };
}

function clamp01(x: number): number {
  return Number.isFinite(x) ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0;
}

function clampGain(x: number): number {
  return Number.isFinite(x) ? Math.max(0, x) : 0;
}

/** Smooth 0..1 ramp between edges (Hermite), for zipper-free sound gates. */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Map the live wave field near the player to calm sound targets. Set proximity
 * raises the swell bed; a crest arriving/passing raises foam hiss; the lateral
 * distance to the peeling break softens waves breaking far along the reef.
 * `wind` follows the same sea energy with a slow, unhurried breeze of its own.
 */
export function seaStateTarget(
  waves: readonly Wave[],
  x: number,
  z: number,
  t: number,
): SeaState {
  let swellMax = 0;
  let swellSum = 0;
  let washMax = 0;
  let foamMax = 0;
  let windMax = 0;
  const safeT = Number.isFinite(t) ? t : 0;
  for (const w of waves) {
    const crestZ = waveCrestZ(w, safeT);
    const gap = crestZ - z; // < 0: crest still seaward (approaching); > 0: passed
    const prox = gap < 0
      ? Math.exp(-(gap * gap) / (52 * 52))
      : Math.exp(-(gap * gap) / (22 * 22));
    // Distance from the active breaking stretch (peak -> peeling front), with
    // a wide sigma so nearby waves stay full while far-away breaks soften.
    const frontX = breakingFrontX(w, safeT);
    const breakCentreX = (w.peakX + frontX) * 0.5;
    const dx = x - breakCentreX;
    const lateral = Math.exp(-(dx * dx) / (110 * 110));
    const hNorm = clamp01((w.height - 0.35) / 1.25);
    const phaseWeight =
      safeT < w.breakStart - 2 ? 0.5 : safeT > w.endTime - 1 ? 0.15 : 1;
    const energy = hNorm * prox * lateral * phaseWeight;
    if (energy > swellMax) swellMax = energy;
    swellSum += energy;

    // Anticipation: the face "draws" while the crest is still seaward and
    // relaxes as the front passes, peaking a couple of seconds BEFORE the
    // foam gate below. Together they give the sound a rise -> crash -> hiss
    // out arc instead of a single hiss step.
    const washGate = smoothstep(-42, -10, gap) * (1 - smoothstep(-4, 20, gap));
    const washEnergy = washGate * (0.35 + 0.65 * hNorm) * (0.55 + 0.45 * lateral);
    if (washEnergy > washMax) washMax = washEnergy;

    const s = sampleWave(w, x, z, safeT);
    // Breaking-foam gate, smoothed instead of a binary step so the hiss
    // blooms in as the front arrives and relaxes as it passes (no zipper).
    const frontRise = smoothstep(-14, -2, gap);
    const frontFall = 1 - smoothstep(18, 52, gap);
    const breakNear = safeT > w.breakStart ? 0.25 + 0.75 * frontRise * frontFall : 0.25;
    const foamEnergy =
      clamp01((s.foam * 0.8 + s.crest * 0.35) * breakNear * (0.55 + 0.45 * lateral)) *
      (0.35 + 0.65 * hNorm);
    if (foamEnergy > foamMax) foamMax = foamEnergy;

    // Wind rides over the set: steeper, closer faces stir a little more air,
    // but it never becomes a storm.
    const windEnergy = prox * lateral * (0.35 + 0.4 * hNorm + 0.25 * clamp01(w.steepness));
    if (windEnergy > windMax) windMax = windEnergy;
  }
  // Two incommensurate slow terms make the ambient breeze breathe without a
  // perceptible cycle.
  const breeze = 0.5 + 0.5 * Math.sin(safeT * 0.11) * Math.cos(safeT * 0.047 + 0.8);
  return {
    swell: clamp01(0.15 + 0.58 * swellMax + 0.16 * Math.min(1, swellSum)),
    wash: clamp01(0.02 + 0.75 * washMax),
    foam: clamp01(0.025 + 0.9 * foamMax),
    wind: clamp01(0.08 + 0.28 * windMax + 0.06 * breeze),
  };
}

/** Smooth audio control targets with calm inertia (no abrupt jumps). */
export function stepSeaState(prev: SeaState, target: SeaState, dt: number): SeaState {
  const step = Number.isFinite(dt) ? Math.max(0, dt) : 0;
  if (step <= 0) return { ...prev, wind: prev.wind ?? 0.1 };
  const kSwell = 1 - Math.exp(-step / 1.9);
  const kWash = 1 - Math.exp(-step / 1.5);
  const kFoam = 1 - Math.exp(-step / 0.85);
  const kWind = 1 - Math.exp(-step / 2.4);
  return {
    swell: prev.swell + (clamp01(target.swell) - prev.swell) * kSwell,
    wash: prev.wash + (clamp01(target.wash ?? 0) - prev.wash) * kWash,
    foam: prev.foam + (clamp01(target.foam) - prev.foam) * kFoam,
    wind: (prev.wind ?? 0.1) + (clamp01(target.wind ?? 0.1) - (prev.wind ?? 0.1)) * kWind,
  };
}

/**
 * Map a smoothed sea state + slow LFO phase to the seven gain buses.
 * Incommensurate LFOs (7s..40s) keep the surf alive without a loop feel; the
 * result is deterministic and finite for any input.
 */
export function seaBands(sea: SeaState, phase: number, volume: number): SeaBands {
  const v = clamp01(volume);
  const s = clamp01(sea.swell);
  const w = clamp01(sea.wash ?? 0);
  const f = clamp01(sea.foam);
  const windVal = clamp01(sea.wind ?? 0.1);
  const p = Number.isFinite(phase) ? phase : 0;
  const slowA = 0.5 + 0.5 * Math.sin(p * 0.41);
  const slowB = 0.5 + 0.5 * Math.sin(p * 0.27 + 1.7);
  const slowSet = 0.5 + 0.5 * Math.sin(p * 0.16 + 4.2);
  const slow = slowA * 0.5 + slowB * 0.3 + slowSet * 0.2;
  const foamLfo = 0.72 + 0.28 * (0.5 + 0.5 * Math.sin(p * 0.73 + 2.1));
  const breakLfo = 0.68 + 0.32 * (0.5 + 0.5 * Math.sin(p * 0.53 + 0.9));
  const windLfo = 0.76 + 0.24 * (0.5 + 0.5 * Math.sin(p * 0.11 + 0.4));
  return {
    deep: v * (0.16 + 0.38 * s) * (0.72 + 0.28 * slow),
    sub: v * (0.10 + 0.30 * s) * (0.65 + 0.35 * slowSet),
    swell: v * (0.085 + 0.28 * s) * (0.58 + 0.42 * slowB),
    wash: v * (0.04 + 0.28 * w + 0.035 * s) * (0.65 + 0.35 * slowA),
    foam: v * (0.018 + 0.27 * f + 0.045 * s * s) * foamLfo,
    break: v * (0.012 + 0.20 * f * f) * breakLfo,
    wind: v * (0.014 + 0.085 * windVal + 0.02 * s) * windLfo,
  };
}

/** Per-band attack / release time constants (seconds). */
const BAND_TAU: Record<keyof SeaBands, { attack: number; release: number }> = {
  deep: { attack: 1.6, release: 1.9 },
  sub: { attack: 2.0, release: 2.3 },
  swell: { attack: 1.3, release: 1.6 },
  wash: { attack: 0.45, release: 1.1 },
  // A break blooms quickly (the crash) and hisses out slowly (lingering
  // whitewater). Asymmetry lives here, not in flipping AudioParam constants.
  foam: { attack: 0.28, release: 1.25 },
  break: { attack: 0.36, release: 1.6 },
  wind: { attack: 2.4, release: 2.8 },
};

/**
 * Asymmetric exponential follower for the gain buses. Scheduling the result
 * with one fixed smoothing constant on the audio thread gives continuous
 * slopes and no pumping near equilibrium.
 */
export function stepSeaBands(prev: SeaBands, target: SeaBands, dt: number): SeaBands {
  const step = Number.isFinite(dt) ? Math.max(0, dt) : 0;
  const out = createSeaBands();
  for (const key of SEA_BAND_KEYS) {
    const before = clampGain(prev[key]);
    const goal = clampGain(target[key]);
    if (step <= 0) {
      out[key] = before;
      continue;
    }
    const tau = goal > before ? BAND_TAU[key].attack : BAND_TAU[key].release;
    const k = 1 - Math.exp(-step / tau);
    out[key] = before + (goal - before) * k;
  }
  return out;
}
