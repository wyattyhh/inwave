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
// src/scene.ts (prone framing: FOV 68 + 3.5 deg landscape, 84 + 18 deg
// portrait, eye at the prone skeleton eye anchor ~0.443 m above the board
// origin, looking seaward at -z). The test
// test/opening-wave.test.mjs re-checks those numbers against the scene
// source so the two cannot drift apart.

import { LIFECYCLE, sampleWave, waveCrestZ, waveSpeed, type Wave } from "./wave.ts";
import { proneBodyPose } from "./body-pose.ts";

/** Prone idle skeleton eye height above the deck (single source: body-pose). */
const PRONE_EYE_Y = proneBodyPose(false, 0).eye.y;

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
 * `camera.aspect < 1 ? 84 : 68` plus `proneWiden` (3.5 landscape, 18 portrait).
 * The spawn view faces the open sea (-z): waves arrive from -z and travel
 * shoreward (+z), and the idle prone gaze (yaw 0) looks down -z.
 */
export const SPAWN_VIEW_LANDSCAPE: SpawnView = {
  x: 0,
  z: 0,
  eyeY: PRONE_EYE_Y,
  fovDeg: 71.5,
};

export const SPAWN_VIEW_PORTRAIT: SpawnView = {
  x: 0,
  z: 0,
  eyeY: PRONE_EYE_Y,
  fovDeg: 102,
};

/** Default spawn view: the landscape (narrower) frustum — the stricter one. */
export const SPAWN_VIEW: SpawnView = SPAWN_VIEW_LANDSCAPE;

/**
 * Prone forward-view projection for the opening-wave composition proof.
 *
 * The scene's camera.fov is a VERTICAL field of view (Three.js perspective
 * camera), so the horizontal half-angle depends on the viewport aspect:
 * landscape 844x390 (FOV 71.5) sees ~+/-57 deg horizontally, portrait
 * 390x844 (FOV 102) sees ~+/-30 deg horizontally. The prone camera sits 0.45 m above the deck and pitches down
 * 0.05 rad (BASE_GAZE_PITCH 0.135 minus the 0.085 rad prone framing lift in
 * src/scene.ts), looking seaward along -z.
 */
export const FORWARD_VIEWS = {
  landscape: { width: 844, height: 390, fovDeg: SPAWN_VIEW_LANDSCAPE.fovDeg },
  portrait: { width: 390, height: 844, fovDeg: SPAWN_VIEW_PORTRAIT.fovDeg },
} as const;

export type ForwardOrientation = keyof typeof FORWARD_VIEWS;

/** Prone camera pitch below the horizon at the idle spawn (radians, down). */
export const PRONE_FORWARD_PITCH_DOWN = 0.05;

/**
 * World lattice projected through the prone forward camera. One metre
 * resolution over the visible sea in front of the lineup ([x, z] metres).
 */
export const FORWARD_GRID = {
  xMin: -60,
  xMax: 60,
  zMin: -100,
  zMax: 0,
  stepM: 1,
} as const;

/** Channel masks of the forward-view composition check. */
export const FORWARD_COVERAGE_MASKS = {
  foam: 0.05,
  face: 0.2,
  crest: 0.3,
} as const;

/**
 * Acceptance targets (percent of the projected in-frame grid points).
 * Landscape requires breaking whitewater and rideable face at the open and
 * at t=6; portrait's narrower frame needs the breaking head and face through
 * t=4..6; persistence requires at least one channel through t=0..10.
 */
export const FORWARD_COVERAGE_TARGETS = {
  landscape: { atSeconds: [0, 6], foamPct: 5, facePct: 5 },
  portrait: { atSeconds: [4, 5, 6], foamPct: 4, facePct: 7 },
  persistence: { fromSeconds: 0, toSeconds: 10, maxChannelPct: 3 },
  readableWindowSeconds: 8,
} as const;

export interface ForwardCoverage {
  orientation: ForwardOrientation;
  t: number;
  /** In-frame grid points that make up the denominator. */
  samples: number;
  foamPct: number;
  facePct: number;
  crestPct: number;
}

/**
 * Project the forward sea lattice through the prone spawn camera at time t
 * and measure the share of in-frame points carrying breaking foam, unbroken
 * face and crest lip. Uses the real CPU wave field (active waves at t, each
 * sampled with `sampleWave`, aggregated the same way `WaveField.sample` is)
 * and the wave surface height `max(0, height)` above the mean sea.
 */
export function forwardViewCoverage(
  field: WaveFieldLike,
  t: number,
  orientation: ForwardOrientation,
  options: { stepM?: number; view?: SpawnView } = {},
): ForwardCoverage {
  const layout = FORWARD_VIEWS[orientation];
  const view = options.view ?? SPAWN_VIEW;
  const step = Math.max(options.stepM ?? FORWARD_GRID.stepM, 0.1);
  const aspect = layout.width / layout.height;
  const tanV = Math.tan((layout.fovDeg * Math.PI) / 360);
  const tanH = tanV * aspect;
  const cosP = Math.cos(PRONE_FORWARD_PITCH_DOWN);
  const sinP = Math.sin(PRONE_FORWARD_PITCH_DOWN);
  const active = field.activeWavesAt(t);
  let samples = 0;
  let foam = 0;
  let face = 0;
  let crest = 0;
  for (let x = FORWARD_GRID.xMin; x <= FORWARD_GRID.xMax; x += step) {
    for (let z = FORWARD_GRID.zMin; z <= FORWARD_GRID.zMax; z += step) {
      // Aggregate the active CPU wave samples exactly like WaveField.sample.
      let height = 0;
      let sFoam = 0;
      let sFace = 0;
      let sCrest = 0;
      for (const w of active) {
        const s = sampleWave(w, x, z, t);
        height += s.height;
        if (s.foam > sFoam) sFoam = s.foam;
        if (s.face > sFace) sFace = s.face;
        if (s.crest > sCrest) sCrest = s.crest;
      }
      const y = Math.max(0, height);
      const dx = x - view.x;
      const dz = z - view.z;
      const dy = y - view.eyeY;
      // Camera-space coordinates: forward = -z, pitched down by pitchDown.
      const forward = -dz * cosP - dy * sinP;
      if (forward <= 0.1) continue;
      const up = dy * cosP - dz * sinP;
      if (Math.abs(dx / forward) > tanH) continue;
      if (Math.abs(up / forward) > tanV) continue;
      samples++;
      if (sFoam >= FORWARD_COVERAGE_MASKS.foam) foam++;
      if (sFace >= FORWARD_COVERAGE_MASKS.face) face++;
      if (sCrest >= FORWARD_COVERAGE_MASKS.crest) crest++;
    }
  }
  const pct = (n: number): number => (samples > 0 ? (n / samples) * 100 : 0);
  return {
    orientation,
    t,
    samples,
    foamPct: pct(foam),
    facePct: pct(face),
    crestPct: pct(crest),
  };
}

/** Worst (minimum) single-channel coverage over t in [fromSeconds, toSeconds]. */
export function worstForwardChannel(
  field: WaveFieldLike,
  orientation: ForwardOrientation,
  options: { fromSeconds?: number; toSeconds?: number; dt?: number } = {},
): { t: number; channel: "foam" | "face" | "crest"; pct: number } {
  const from = options.fromSeconds ?? FORWARD_COVERAGE_TARGETS.persistence.fromSeconds;
  const to = options.toSeconds ?? FORWARD_COVERAGE_TARGETS.persistence.toSeconds;
  const dt = options.dt ?? 1;
  const steps = Math.max(1, Math.round((to - from) / dt));
  let worst = { t: from, channel: "crest" as "foam" | "face" | "crest", pct: Infinity };
  for (let i = 0; i <= steps; i++) {
    const t = from + ((to - from) * i) / steps;
    const c = forwardViewCoverage(field, t, orientation);
    const channels: Array<["foam" | "face" | "crest", number]> = [
      ["foam", c.foamPct],
      ["face", c.facePct],
      ["crest", c.crestPct],
    ];
    // Use the strongest channel at this t (the bar is "at least one of ...").
    channels.sort((a, b) => b[1] - a[1]);
    const best = channels[0]!;
    if (best[1] < worst.pct) worst = { t, channel: best[0], pct: best[1] };
  }
  return worst;
}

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
  const dt = options.dt ?? 1 / 60;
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

export interface ReadableWindowResult {
  /** Seconds from open until the wave first reads from the spawn view. */
  firstReadableSeconds: number | null;
  /** Seconds from open until the wave crest reaches the spawn camera. */
  crestPassesCameraSeconds: number;
  /** Readable seconds before the crest passes the camera (null if never readable). */
  windowSeconds: number | null;
}

/**
 * The readable window of one wave before its crest passes the spawn camera:
 * from the first readable frame (same measure as timeToFirstReadableWave) to
 * the moment the crest reaches the camera's z. Used as the persistence proof
 * for the fixed opening wave.
 */
export function readableWindowBeforeCrestPasses(
  field: WaveFieldLike,
  wave: Wave,
  options: { dt?: number; maxSeconds?: number; view?: SpawnView; rangeM?: number } = {},
): ReadableWindowResult {
  const view = options.view ?? SPAWN_VIEW;
  const first = timeToFirstReadableWave(field, options);
  const crestPassesCameraSeconds =
    wave.arrival + view.z / Math.max(waveSpeed(wave), 1e-6);
  return {
    firstReadableSeconds: first.seconds,
    crestPassesCameraSeconds,
    windowSeconds:
      first.seconds === null ? null : crestPassesCameraSeconds - first.seconds,
  };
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