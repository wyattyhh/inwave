// Opening-wave readability — pure TypeScript, zero Three.js.
//
// Part of the wave module (scheduling / set generation family). It answers
// three owner questions about the first minute of the game, all of them
// measured against the SAME analytic wave equation the renderer and the
// gameplay read (src/wave.ts `sampleWave`), never against a visual guess:
//
//   1. How long until a wave is READABLE from the prone idle spawn view?
//      (readable = standing crest + breaking structure, inside the spawn
//      frustum, close enough for the shape to resolve)
//   2. Does the wave's crest line have a SADDLE (a dip between two crests)
//      along the rideable wall?
//   3. Does the schedule ever leave the sea empty for too long (lull cap)?
//
// The spawn view constants mirror the player's prone idle camera in
// src/scene.ts (prone framing: FOV 68 + 3.5 deg landscape, 84 + 3.5*1.15
// portrait, eye 0.45 m above the deck, looking seaward at -z). The test
// test/opening-wave.test.mjs re-checks those numbers against the scene
// source so the two cannot drift apart.

import { LIFECYCLE, sampleWave, waveCrestZ, waveSpeed, type Wave } from "./wave.ts";

/** World point the player occupies while idling prone in the lineup. */
export interface SpawnView {
  /** World x of the spawn point (the lineup anchor). */
  x: number;
  /** World z of the spawn point (the lineup anchor). */
  z: number;
  /** Eye height above the mean sea surface (prone, on the deck). */
  eyeY: number;
  /** Horizontal field of view in degrees. */
  fovDeg: number;
}

/**
 * The prone idle spawn views.
 *
 * `fovDeg` mirrors src/scene.ts: the prone framing is
 * `camera.aspect < 1 ? 84 : 68` plus `proneWiden = 3.5` (x1.15 in portrait).
 * The spawn view faces the open sea (-z): waves arrive from -z and travel
 * shoreward (+z), and the idle prone gaze (yaw 0) looks down -z.
 */
export const SPAWN_VIEW_LANDSCAPE: SpawnView = {
  x: 0,
  z: 0,
  eyeY: 0.45,
  fovDeg: 71.5,
};

export const SPAWN_VIEW_PORTRAIT: SpawnView = {
  x: 0,
  z: 0,
  eyeY: 0.45,
  fovDeg: 88.025,
};

/** Default spawn view: the landscape (narrower) frustum — the stricter one. */
export const SPAWN_VIEW: SpawnView = SPAWN_VIEW_LANDSCAPE;

/** Half-angle of the spawn view's forward cone (radians). */
export function spawnHalfAngle(view: SpawnView): number {
  return (view.fovDeg * Math.PI) / 360;
}

/**
 * True when the world point is inside the spawn view's forward frustum
 * (a cone around the seaward gaze, opening with distance).
 */
export function inSpawnFrustum(view: SpawnView, x: number, z: number): boolean {
  const dz = view.z - z;
  if (dz <= 0.5) return false;
  const halfWidth = Math.tan(spawnHalfAngle(view)) * dz;
  return Math.abs(x - view.x) <= halfWidth;
}

/** Half-width (m) of the spawn frustum at a given distance in front of it. */
export function spawnFrustumHalfWidth(view: SpawnView, distance: number): number {
  return Math.tan(spawnHalfAngle(view)) * Math.max(distance, 0);
}

/**
 * Readability thresholds.
 *
 * `standM`    a crest has to stand this far above the surrounding sea
 *              surface before it reads as a wave rather than a ripple.
 * `foam`      breaking structure (the whitewater line) is what makes a
 *              swell read as a wave; a smooth unbroken line on the horizon
 *              does not.
 * `rangeM`    beyond this distance the wall's shape merges into the horizon
 *              haze and stops resolving: at 45 m an 8 m wall still subtends
 *              ~10 deg (a readable band of the frame), at 80 m the same
 *              wall is a ~6 deg line.
 * `visibleM`  the range at which a STANDING, BREAKING wave still reads as a
 *              wave in the frame. The horizon fog only starts at 150 m
 *              (src/scene.ts), so a wave inside this range is unfogged and
 *              its breaking line is unmistakable — this is the "the player
 *              can see a wave" distance, the looser of the two measures.
 */
export const READABLE = {
  /** Minimum crest height above the local sea surface (m). */
  standM: 0.8,
  /** Minimum breaking structure (foam, 0..1) for the wave to read as breaking. */
  foam: 0.05,
  /** Maximum distance from the spawn point at which the shape resolves (m). */
  rangeM: 45,
  /** Maximum distance at which a breaking wave still reads in the frame (m). */
  visibleM: 120,
} as const;

export interface ReadableWaveHit {
  wave: Wave;
  /** World x of the readable point on the crest line. */
  x: number;
  /** World z of the crest line at that point. */
  z: number;
  /** Crest height above the local sea surface (m). */
  height: number;
  /** Breaking structure at that point (0..1). */
  foam: number;
  /** Distance from the spawn point (m). */
  distance: number;
}

/** Minimal field surface the measurement needs (WaveField satisfies it). */
export interface WaveFieldLike {
  activeWavesAt(t: number): readonly Wave[];
}

/** Along-crest sampling step of the readability scan (m). */
const READABLE_STEP_M = 0.5;

/**
 * The along-crest extent of a wave: from the tail end of the rideable wall
 * to the broken back behind the head. Mirrors the envelope terms in
 * src/wave.ts (core taper, shoulder fade, back hold).
 */
export function crestBandSpan(w: Wave): { from: number; to: number } {
  const back = 26; // WAVE_SHAPE.shoulderBack
  const fade = 14; // WAVE_SHAPE.shoulderEndFade
  const dir = w.peelDir >= 0 ? 1 : -1;
  return {
    from: w.peakX - dir * (w.shoulderLength + fade),
    to: w.peakX + dir * (back + 16),
  };
}

/**
 * Scan one wave's crest band for a readable point from the spawn view.
 * Returns the best (tallest) readable point, or null.
 */
export function findReadablePoint(
  wave: Wave,
  t: number,
  view: SpawnView = SPAWN_VIEW,
  options: { rangeM?: number } = {},
): ReadableWaveHit | null {
  const rangeM = options.rangeM ?? READABLE.rangeM;
  const crestZ = waveCrestZ(wave, t);
  const { from, to } = crestBandSpan(wave);
  const step = READABLE_STEP_M * (wave.peelDir >= 0 ? 1 : -1);
  let best: ReadableWaveHit | null = null;
  for (let x = from; step > 0 ? x <= to : x >= to; x += step) {
    const distance = Math.hypot(x - view.x, crestZ - view.z);
    if (distance > rangeM) continue;
    if (!inSpawnFrustum(view, x, crestZ)) continue;
    const s = sampleWave(wave, x, crestZ, t);
    if (s.height < READABLE.standM) continue;
    if (s.foam < READABLE.foam) continue;
    if (!best || s.height > best.height) {
      best = { wave, x, z: crestZ, height: s.height, foam: s.foam, distance };
    }
  }
  return best;
}

/**
 * The first readable wave in the field at time t (best hit across waves),
 * or null when nothing reads yet.
 */
export function findReadableWave(
  field: WaveFieldLike,
  t: number,
  view: SpawnView = SPAWN_VIEW,
  options: { rangeM?: number } = {},
): ReadableWaveHit | null {
  let best: ReadableWaveHit | null = null;
  for (const wave of field.activeWavesAt(t)) {
    const hit = findReadablePoint(wave, t, view, options);
    if (hit && (!best || hit.height > best.height)) best = hit;
  }
  return best;
}

export interface FirstReadableResult {
  /** Seconds from open until the first readable wave (null if none). */
  seconds: number | null;
  /** The readable hit that ended the search. */
  hit: ReadableWaveHit | null;
  /** Sample count the scan took (dt * steps). */
  steps: number;
}

/**
 * Deterministic time-to-first-readable-wave from the prone idle open.
 *
 * The clock starts at t = 0 (the page open) and steps at a fixed dt, so the
 * number is reproducible for a given seed and parameter set.
 */
export function timeToFirstReadableWave(
  field: WaveFieldLike,
  options: { dt?: number; maxSeconds?: number; view?: SpawnView; rangeM?: number } = {},
): FirstReadableResult {
  const dt = options.ddt ?? 1 / 60;
  const maxSeconds = options.maxSeconds ?? 180;
  const view = options.view ?? SPAWN_VIEW;
  const steps = Math.ceil(maxSeconds / dt);
  for (let i = 0; i <= steps; i++) {
    const t = i * dt;
    const hit =
      options.rangeM === undefined
        ? findReadableWave(field, t, view)
        : findReadableWave(field, t, view, { rangeM: options.rangeM });
    if (hit) return { seconds: t, hit, steps: i + 1 };
  }
  return { seconds: null, hit: null, steps };
}

export interface CrestProfilePoint {
  x: number;
  height: number;
}

/**
 * The crest profile of one wave at time t: the wave's own height along its
 * crest line (the line the player reads as the top of the wave), sampled
 * across the rideable wall from the head to the shoulder end.
 */
export function crestProfile(
  wave: Wave,
  t: number,
  options: { stepM?: number; fromHead?: boolean } = {},
): CrestProfilePoint[] {
  const step = options.stepM ?? 0.5;
  const crestZ = waveCrestZ(wave, t);
  const dir = wave.peelDir >= 0 ? 1 : -1;
  // From the head (peak) along the peel direction to the shoulder end: the
  // rideable wall, which must read as one continuous ramp without a hole.
  const start = wave.peakX;
  const end = wave.peakX + dir * wave.shoulderLength;
  const points: CrestProfilePoint[] = [];
  const n = Math.max(1, Math.round(Math.abs(end - start) / step));
  for (let i = 0; i <= n; i++) {
    const x = start + dir * (i * step);
    points.push({ x, height: sampleWave(wave, x, crestZ, t).height });
  }
  return points;
}

export interface SaddleReport {
  /** Number of interior dips (local minima) found on the crest profile. */
  count: number;
  /** Deepest dip as a fraction of the lower of its two neighbouring crests. */
  maxDepth: number;
  /** x of the deepest dip (0 when there is none). */
  deepestX: number;
  /** Height of the deepest dip (0 when there is none). */
  deepestHeight: number;
  /** Smallest crest height on the profile (m). */
  minHeight: number;
  /** Largest crest height on the profile (m). */
  maxHeight: number;
}

/**
 * Saddles on a crest profile: an interior dip that sits below BOTH of the
 * crests that flank it. The depth is measured against the lower of the two
 * flanking crests, so a shallow wobble is a small number and a hole in the
 * wall is a large one.
 */
export function crestSaddles(profile: readonly CrestProfilePoint[]): SaddleReport {
  const report: SaddleReport = {
    count: 0,
    maxDepth: 0,
    deepestX: 0,
    deepestHeight: 0,
    minHeight: Infinity,
    maxHeight: -Infinity,
  };
  for (const p of profile) {
    if (p.height < report.minHeight) report.minHeight = p.height;
    if (p.height > report.maxHeight) report.maxHeight = p.height;
  }
  if (profile.length < 3) return report;
  const isMin = (i: number): boolean =>
    profile[i]!.height < profile[i - 1]!.height && profile[i]!.height < profile[i + 1]!.height;
  for (let i = 1; i < profile.length - 1; i++) {
    if (!isMin(i)) continue;
    // Nearest local maximum on each side.
    let left = profile[i - 1]!.height;
    for (let j = i - 1; j > 0; j--) {
      if (profile[j]!.height > profile[j - 1]!.height) {
        left = profile[j]!.height;
        break;
      }
    }
    let right = profile[i + 1]!.height;
    for (let j = i + 1; j < profile.length - 1; j++) {
      if (profile[j]!.height > profile[j + 1]!.height) {
        right = profile[j]!.height;
        break;
      }
    }
    const flank = Math.min(left, right);
    if (flank <= 0) continue;
    const depth = (flank - profile[i]!.height) / flank;
    if (depth <= 0) continue;
    report.count++;
    if (depth > report.maxDepth) {
      report.maxDepth = depth;
      report.deepestX = profile[i]!.x;
      report.deepestHeight = profile[i]!.height;
    }
  }
  return report;
}

/** Distance (m) the wave's head breaks from the lineup (waveSpeed * breakLead). */
export function headBreakDistance(w: Wave): number {
  return waveSpeed(w) * LIFECYCLE.breakLead;
}