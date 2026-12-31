// Sound state + sea-state mapping (pure, no WebAudio at module load).
// The procedural ocean sound defaults OFF; audio.ts is only dynamically
// imported after the first toggle click, so normal visitors download nothing
// audio-related and no AudioContext exists before consent.

import { sampleWave, waveCrestZ, type Wave } from "./wave.ts";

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
  /** Whitewater / breaking foam energy 0..1. */
  foam: number;
}

export function createSeaState(): SeaState {
  return { swell: 0.14, foam: 0.02 };
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** Smooth 0..1 ramp between edges (Hermite), for zipper-free sound gates. */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Map the live wave field near the player to calm sound targets. Set
 * proximity raises the swell bed; a crest arriving/passing raises foam hiss.
 */
export function seaStateTarget(
  waves: readonly Wave[],
  x: number,
  z: number,
  t: number,
): SeaState {
  let swellMax = 0;
  let swellSum = 0;
  let foamMax = 0;
  for (const w of waves) {
    const crestZ = waveCrestZ(w, t);
    const gap = crestZ - z; // < 0: crest still seaward (approaching); > 0: passed
    const prox = gap < 0
      ? Math.exp(-(gap * gap) / (52 * 52))
      : Math.exp(-(gap * gap) / (20 * 20));
    const hNorm = clamp01((w.height - 0.35) / 1.25);
    const phaseWeight =
      t < w.breakStart - 2 ? 0.5 : t > w.endTime - 1 ? 0.15 : 1;
    const energy = hNorm * prox * phaseWeight;
    if (energy > swellMax) swellMax = energy;
    swellSum += energy;

    const s = sampleWave(w, x, z, t);
    // Breaking-foam gate, smoothed instead of a binary step so the hiss
    // blooms in as the front arrives and relaxes as it passes (no zipper).
    const frontRise = smoothstep(-14, -2, gap);
    const frontFall = 1 - smoothstep(16, 42, gap);
    const breakNear = t > w.breakStart ? 0.25 + 0.75 * frontRise * frontFall : 0.25;
    const foamEnergy = clamp01((s.foam * 0.8 + s.crest * 0.35) * breakNear) * (0.35 + 0.65 * hNorm);
    if (foamEnergy > foamMax) foamMax = foamEnergy;
  }
  return {
    swell: clamp01(0.15 + 0.58 * swellMax + 0.16 * Math.min(1, swellSum)),
    foam: clamp01(0.025 + 0.9 * foamMax),
  };
}

/** Smooth audio control targets with calm inertia (no abrupt jumps). */
export function stepSeaState(prev: SeaState, target: SeaState, dt: number): SeaState {
  const step = Math.max(0, dt);
  if (step <= 0) return { ...prev };
  const kSwell = 1 - Math.exp(-step / 1.9);
  const kFoam = 1 - Math.exp(-step / 0.85);
  return {
    swell: prev.swell + (clamp01(target.swell) - prev.swell) * kSwell,
    foam: prev.foam + (clamp01(target.foam) - prev.foam) * kFoam,
  };
}
