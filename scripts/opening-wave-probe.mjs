// Opening-wave readability probe.
//
// Measures the three owner-facing numbers of the opening wave, against the
// same analytic wave equation the renderer and the gameplay read:
//
//   1. time to the first READABLE wave from the prone idle open
//      (standing crest + breaking structure, inside the spawn frustum,
//      close enough for the shape to resolve),
//   2. the deepest SADDLE (dip) on the opening wave's crest profile,
//   3. the longest gap between two consecutive wave arrivals (lull cap),
//   4. prone forward-view composition in BOTH landscape (844x390) and
//      portrait (390x844): foam/face/crest coverage of the projected sea
//      grid at t=0/6 (landscape) and t=4/5/6 (portrait), persistence over
//      t=0..10 s, and the readable window before the crest passes the camera.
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
  FORWARD_COVERAGE_TARGETS,
  crestProfile,
  crestSaddles,
  forwardViewCoverage,
  headBreakDistance,
  readableWindowBeforeCrestPasses,
  spawnHalfAngle,
  timeToFirstReadableWave,
  worstForwardChannel,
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

  // --- 4. prone forward-view composition across both orientations --------
  // Share of the world sea lattice projected through the actual prone
  // landscape (844x390) and portrait (390x844) cameras carrying foam, face
  // or crest, plus persistence t=0..10 s and the readable window before the
  // crest passes the camera.
  const forwardField = new WaveField(DEFAULT_PARAMS, seed);
  const coverageAt = (orientation, t) => {
    const c = forwardViewCoverage(forwardField, t, orientation);
    return {
      t,
      foamPct: +c.foamPct.toFixed(3),
      facePct: +c.facePct.toFixed(3),
      crestPct: +c.crestPct.toFixed(3),
      samples: c.samples,
    };
  };
  const forward = {
    landscape: FORWARD_COVERAGE_TARGETS.landscape.atSeconds.map((t) => coverageAt("landscape", t)),
    portrait: FORWARD_COVERAGE_TARGETS.portrait.atSeconds.map((t) => coverageAt("portrait", t)),
    worstLandscape: worstForwardChannel(forwardField, "landscape", { dt: 0.5 }),
    worstPortrait: worstForwardChannel(forwardField, "portrait", { dt: 0.5 }),
  };
  forward.targetsMet =
    forward.landscape.every(
      (c) =>
        c.foamPct >= FORWARD_COVERAGE_TARGETS.landscape.foamPct &&
        c.facePct >= FORWARD_COVERAGE_TARGETS.landscape.facePct,
    ) &&
    forward.portrait.every(
      (c) =>
        c.foamPct >= FORWARD_COVERAGE_TARGETS.portrait.foamPct &&
        c.facePct >= FORWARD_COVERAGE_TARGETS.portrait.facePct,
    ) &&
    forward.worstLandscape.pct >= FORWARD_COVERAGE_TARGETS.persistence.maxChannelPct &&
    forward.worstPortrait.pct >= FORWARD_COVERAGE_TARGETS.persistence.maxChannelPct;
  const windowField = new WaveField(DEFAULT_PARAMS, seed);
  const readableWindow = head
    ? readableWindowBeforeCrestPasses(windowField, head, { maxSeconds: MAX_SECONDS })
    : { firstReadableSeconds: null, crestPassesCameraSeconds: null, windowSeconds: null };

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
    opening: head
      ? {
          arrival: head.arrival,
          peakX: head.peakX,
          breakStart: +head.breakStart.toFixed(3),
          breakEnd: +head.breakEnd.toFixed(3),
          peakZ: +head.peakZ.toFixed(2),
          height: +head.height.toFixed(3),
          period: head.period,
          peelAngle: +head.peelAngle.toFixed(2),
          peelSpeed: +head.peelSpeed.toFixed(3),
          steepness: +head.steepness.toFixed(3),
          shoulderLength: +head.shoulderLength.toFixed(2),
        }
      : null,
    forward,
    readableWindow: {
      firstReadableSeconds:
        readableWindow.firstReadableSeconds === null
          ? null
          : +readableWindow.firstReadableSeconds.toFixed(2),
      crestPassesCameraSeconds:
        readableWindow.crestPassesCameraSeconds === null
          ? null
          : +readableWindow.crestPassesCameraSeconds.toFixed(2),
      windowSeconds:
        readableWindow.windowSeconds === null ? null : +readableWindow.windowSeconds.toFixed(2),
    },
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
  if (r.opening) {
    const o = r.opening;
    console.log(
      `  opening fixture: arrival ${o.arrival} s, peakX ${o.peakX} m, breakStart ${fmt(o.breakStart, 2)} s, peel ${fmt(o.peelAngle, 1)} deg @ ${fmt(o.peelSpeed, 2)} m/s, steepness ${fmt(o.steepness, 2)}, height ${fmt(o.height, 2)} m`,
    );
  }
  for (const c of r.forward.landscape) {
    console.log(
      `  forward landscape @${fmt(c.t, 0)}s: foam ${fmt(c.foamPct, 2)}% face ${fmt(c.facePct, 2)}% crest ${fmt(c.crestPct, 2)}% (bar >= ${FORWARD_COVERAGE_TARGETS.landscape.foamPct}/${FORWARD_COVERAGE_TARGETS.landscape.facePct}%)`,
    );
  }
  for (const c of r.forward.portrait) {
    console.log(
      `  forward portrait @${fmt(c.t, 0)}s: foam ${fmt(c.foamPct, 2)}% face ${fmt(c.facePct, 2)}% crest ${fmt(c.crestPct, 2)}% (bar >= ${FORWARD_COVERAGE_TARGETS.portrait.foamPct}/${FORWARD_COVERAGE_TARGETS.portrait.facePct}%)`,
    );
  }
  console.log(
    `  persistence t=0..10 s (strongest channel): landscape ${fmt(r.forward.worstLandscape.pct, 2)}% (${r.forward.worstLandscape.channel} @${fmt(r.forward.worstLandscape.t, 1)}s), portrait ${fmt(r.forward.worstPortrait.pct, 2)}% (${r.forward.worstPortrait.channel} @${fmt(r.forward.worstPortrait.t, 1)}s) (bar >= ${FORWARD_COVERAGE_TARGETS.persistence.maxChannelPct}%)`,
  );
  console.log(
    `  readable window before crest passes camera: first ${fmt(r.readableWindow.firstReadableSeconds, 2)} s -> crest passes ${fmt(r.readableWindow.crestPassesCameraSeconds, 2)} s = ${fmt(r.readableWindow.windowSeconds, 2)} s (bar >= ${FORWARD_COVERAGE_TARGETS.readableWindowSeconds} s); forward composition targets met: ${r.forward.targetsMet}`,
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