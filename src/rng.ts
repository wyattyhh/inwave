// Seedable RNG (mulberry32) so wave generation is reproducible
// for tests and deterministic review screenshots (?seed=).

export type Rng = () => number; // uniform [0, 1)

export function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function rngFromSeed(seed: string | number): Rng {
  // Always hash the string form. WaveField labels waves with String(seed),
  // so numeric seed 42 and string seed "42" must draw from one stream —
  // otherwise the same world ID prefix would describe two different wave
  // sequences (proven by test/rng-determinism.test.mjs).
  return mulberry32(hashSeed(String(seed)));
}

export function range(rng: Rng, min: number, max: number): number {
  return min + rng() * (max - min);
}

export function intRange(rng: Rng, min: number, max: number): number {
  return Math.floor(range(rng, min, max + 1));
}
