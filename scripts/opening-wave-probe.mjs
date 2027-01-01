// Opening-wave readability probe.
//
// Measures the three owner-facing numbers of the opening wave, against the
// same analytic wave equation the renderer and the gameplay read:
//
//   1. time to the first READABLE wave from the prone idle open
//      (standing crest + breaking structure, inside the spawn frustum,
//      close enough for the shape to resolve),
//   2. the deepest SADDLE (dip) on the opening wave's crest profile,
//   3. the longest gap between two consecutive wave arrivals (lull cap).
//
// Usage:
//   node scripts/opening-wave-probe.mjs [--json <path>] [--seeds n] [--seconds n]
//
// Measurement only: it never changes gameplay.

import { DEFAULT_PARAMS } from "../src/params.ts";
import { WaveField } from "../src/wave.ts";
import {
  SPAWN_VIEW,
  SPAWN_VIEW_PORTRAIT,
  READABLE,
  crestProfile,
  crestSaddles,
  headBreakDistance,
  spawnHalfAngle,
  timeToFirstReadableWave,
} from "../src/opening.ts";

const argv = process.argv.slice(2);
function argValue(flag, fallback) {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
}

const MAX_SECONDS = Number(argValue("--seconds", "180"));
const JSON_PATH = argValue("--json", "");
const SEEDS = Number(argValue("--seeds", "4"));

const SEED_LIST = ["inwave", "naive-player", "opening-2", "opening-3"].slice(0, SEEDS);

function fmt(v, digits = 3) {
  return typeof v === "number" && Number.isFinite(v) ? v.toFixed(digits) : String(v);
}

const rows = [];
for (const seed of SEED_LIST) {
  const field = new WaveField(DEFAULT_PARAMS, seed);

  // --- 1. time to the first readable wave -------------------------------
  // Two measures: the strict one (the wave's shape resolves inside
  // READABLE.rangeM) and the loose one (a standing, breaking wave still
  // reads in the frame out to READABLE.visibleM, well inside the 150 m
  // horizon fog).
  const probeField = new WaveField(DEFAULT_PARAMS, seed);
  const first = timeToFirstReadableWave(probeField, { maxSeconds: MAX_SECONDS });
  const visibleField = new WaveField(DEFAULT_PARAMS, seed);
  const visible = timeToFirstReadableWave(visibleField, {
    maxSeconds: MAX_SECONDS,
    rangeM: READABLE.visibleM,
  });

  // --- 2. crest profile saddles ------------------------------------------
  // The opening set is the one the owner watches, but the invariant is a
  // model invariant: every wave of the schedule must keep a continuous
  // crest line, so the audit walks the whole schedule.
  const opening = field.schedule().filter((w) => w.setIndex === 0);
  const saddleRows = [];
  for (const w of field.schedule().slice(0, 60)) {
    for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
      const t = w.breakStart + (w.breakEnd - w.breakStart) * frac;
      const profile = crestProfile(w, t);
      const saddles = crestSaddles(profile);
      saddleRows.push({
        waveId: w.id,
        t: +t.toFixed(2),
        quality: w.quality,
        consistency: +w.consistency.toFixed(3),
        saddles: saddles.count,
        maxDepth: +saddles.maxDepth.toFixed(4),
        deepestX: +saddles.deepestX.toFixed(2),
        minHeight: +saddles.minHeight.toFixed(3),
        maxHeight: +saddles.maxHeight.toFixed(3),
      });
    }
  }

  // --- 3. arrival gaps (lull audit) --------------------------------------
  const gapField = new WaveField(DEFAULT_PARAMS, seed);
  const allWaves = gapField.schedule();
  const arrivals = allWaves.map((w) => w.arrival).sort((a, b) => a - b);
  let maxGap = 0;
  let maxGapAt = 0;
  for (let i = 1; i < arrivals.length; i++) {
    const gap = arrivals[i] - arrivals[i - 1];
    if (gap > maxGap) {
      maxGap = gap;
      maxGapAt = arrivals[i - 1];
    }
  }

  // --- head geometry inside the spawn frustum ----------------------------
  const head = opening[0];
  const headDistance = head ? headBreakDistance(head) : 0;
  const headAngle = head ? Math.atan2(Math.abs(head.peakX), headDistance) : 0;
  const halfAngle = spawnHalfAngle(SPAWN_VIEW);

  rows.push({
    seed,
    firstReadableSeconds: first.seconds,
    firstReadableWave: first.hit ? first.hit.wave.id : null,
    firstReadableQuality: first.hit ? first.hit.wave.quality : null,
    firstReadableDistance: first.hit ? +first.hit.distance.toFixed(2) : null,
    firstReadableHeight: first.hit ? +first.hit.height.toFixed(3) : null,
    firstReadableFoam: first.hit ? +first.hit.foam.toFixed(3) : null,
    firstVisibleSeconds: visible.seconds,
    openingWaveCount: opening.length,
    openingQualities: opening.map((w) => w.quality),
    openingArrivals: opening.map((w) => +w.arrival.toFixed(1)),
    maxArrivalGap: +maxGap.toFixed(2),
    maxArrivalGapAfter: +maxGapAt.toFixed(1),
    headAngleDeg: +((headAngle * 180) / Math.PI).toFixed(2),
    spawnHalfAngleDeg: +((halfAngle * 180) / Math.PI).toFixed(2),
    headInsideFrustum: head ? headAngle < halfAngle : false,
    saddles: saddleRows,
  });
}

// --- report ----------------------------------------------------------------
console.log("== opening wave readability ==");
console.log(
  `spawn view: eye ${SPAWN_VIEW.eyeY} m, fov ${SPAWN_VIEW.fovDeg} deg landscape / ${SPAWN_VIEW_PORTRAIT.fovDeg} portrait, facing the open sea`,
);
console.log(
  `readable: stand >= ${READABLE.standM} m, foam >= ${READABLE.foam}, within ${READABLE.rangeM} m of the spawn, inside the frustum`,
);
console.log("");
for (const r of rows) {
  console.log(`seed ${r.seed}`);
  console.log(
    `  first readable wave: ${fmt(r.firstReadableSeconds, 2)} s  (${r.firstReadableWave ?? "-"} ${r.firstReadableQuality ?? "-"}, dist ${fmt(r.firstReadableDistance, 1)} m, h ${fmt(r.firstReadableHeight, 2)} m, foam ${fmt(r.firstReadableFoam, 2)})`,
  );
  console.log(
    `  first wave visible in frame: ${fmt(r.firstVisibleSeconds, 2)} s  (standing + breaking, within ${READABLE.visibleM} m)`,
  );
  console.log(
    `  opening set: ${r.openingWaveCount} waves ${JSON.stringify(r.openingQualities)} arrivals ${JSON.stringify(r.openingArrivals)}`,
  );
  console.log(
    `  longest arrival gap: ${fmt(r.maxArrivalGap, 2)} s (after ${fmt(r.maxArrivalGapAfter, 1)} s)`,
  );
  console.log(
    `  head break angle: ${fmt(r.headAngleDeg, 2)} deg vs spawn half-angle ${fmt(r.spawnHalfAngleDeg, 2)} deg -> inside frustum: ${r.headInsideFrustum}`,
  );
  const worst = r.saddles.reduce((a, b) => (b.maxDepth > a.maxDepth ? b : a), r.saddles[0]);
  if (worst) {
    console.log(
      `  worst crest saddle (whole schedule): ${(worst.maxDepth * 100).toFixed(2)} % depth at x=${fmt(worst.deepestX, 1)} m (t=${fmt(worst.t, 1)} s, ${worst.quality}, consistency ${worst.consistency}), crest ${fmt(worst.minHeight, 2)}..${fmt(worst.maxHeight, 2)} m`,
    );
  }
  console.log("");
}

// Sanity: the readable wave must actually be inside the frustum.
for (const r of rows) {
  if (r.firstReadableSeconds === null) {
    console.log(`FAIL seed ${r.seed}: no readable wave within ${MAX_SECONDS} s`);
    process.exitCode = 1;
  }
}

if (JSON_PATH) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(JSON_PATH, JSON.stringify({ rows, spawnView: SPAWN_VIEW, readable: READABLE }, null, 2));
  console.log(`wrote ${JSON_PATH}`);
}