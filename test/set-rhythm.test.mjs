// Set-rhythm regression lock (owner cadence, 2027-01-02):
//   - in-set wave spacing 12-18 s
//   - inter-set lull 30-55 s
//   - the opening set stays the fixed, deterministic good-wave fixture
//
// The shipped scheduler already draws straight inside the configured bounds
// (no hidden caps). These tests simulate the real generator across seeds and
// pin both the bounds and the distribution shape, so a future change that
// narrows, caps or otherwise distorts the rhythm fails here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS, cloneParams } from "../src/params.ts";
import { rngFromSeed } from "../src/rng.ts";
import {
  OPENING,
  WaveField,
  auditSchedule,
  expectedWavesPerMinute,
  generateWaves,
  isGoodWave,
  scheduleFeelIssues,
} from "../src/wave-field.ts";

const SEEDS = Array.from({ length: 12 }, (_, i) => `rhythm-${i}`);

function mean(values) {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

function quantile(sorted, q) {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
}

function collectCadence(waves) {
  const gaps = [];
  const lulls = [];
  for (let i = 1; i < waves.length; i++) {
    const gap = waves[i].arrival - waves[i - 1].arrival;
    if (waves[i].setIndex === waves[i - 1].setIndex) gaps.push(gap);
    else lulls.push(gap);
  }
  return { gaps, lulls };
}

function binCounts(values, lo, hi, bins) {
  const counts = Array(bins).fill(0);
  for (const value of values) {
    const bin = Math.min(bins - 1, Math.floor(((value - lo) / (hi - lo)) * bins));
    counts[bin]++;
  }
  return counts;
}

test("shipped rhythm defaults match the owner cadence", () => {
  const p = DEFAULT_PARAMS;
  assert.equal(p.waveGapMin, 12, "in-set gap min");
  assert.equal(p.waveGapMax, 18, "in-set gap max");
  assert.equal(p.lullMin, 30, "lull min");
  assert.equal(p.lullMax, 55, "lull max");
  // Opening fixture remains one fixed good wave.
  assert.equal(Math.round(p.firstSetSize), 1, "opening set is one wave");
  assert.equal(p.firstSetEnergy, 0.85, "opening set energy stays fixed");
  // Mean set 4, mean gap 15, mean lull 42.5 -> 60 * 4 / (3 * 15 + 42.5).
  const expected = expectedWavesPerMinute(p);
  assert.ok(Math.abs(expected - 2.742857) < 1e-5, `expected waves/min ${expected}`);
});

test("simulated schedule keeps in-set gaps 12-18 s and lulls 30-55 s across seeds", () => {
  const p = cloneParams(DEFAULT_PARAMS);
  const allGaps = [];
  const allLulls = [];
  const allSizes = [];

  for (const seed of SEEDS) {
    const waves = generateWaves(p, rngFromSeed(seed), 300, OPENING.firstArrival, seed);
    const { gaps, lulls } = collectCadence(waves);
    allGaps.push(...gaps);
    allLulls.push(...lulls);

    const sets = new Map();
    for (const w of waves) sets.set(w.setIndex, w.setSize);
    for (const [setIndex, size] of sets) {
      if (setIndex > 0) allSizes.push(size);
    }

    for (const gap of gaps) {
      assert.ok(gap >= 12 - 1e-9 && gap <= 18 + 1e-9, `${seed}: in-set gap ${gap.toFixed(3)} s`);
    }
    for (const lull of lulls) {
      assert.ok(lull >= 30 - 1e-9 && lull <= 55 + 1e-9, `${seed}: lull ${lull.toFixed(3)} s`);
    }
    assert.ok(
      Math.min(...lulls) > Math.max(...gaps),
      `${seed}: every lull reads longer than every in-set gap`,
    );
  }

  assert.ok(allGaps.length > 2000, `in-set gaps sampled (${allGaps.length})`);
  assert.ok(allLulls.length > 700, `lulls sampled (${allLulls.length})`);
  for (const size of allSizes) {
    assert.ok(size >= p.wavesPerSetMin && size <= p.wavesPerSetMax, `set size ${size}`);
  }

  // Distribution shape: centered near the configured midpoints, with both
  // ends of each range actually sampled and no empty histogram bin.
  const sortedGaps = [...allGaps].sort((a, b) => a - b);
  const sortedLulls = [...allLulls].sort((a, b) => a - b);
  assert.ok(Math.abs(mean(allGaps) - 15) < 0.5, `in-set gap mean ${mean(allGaps).toFixed(3)} s`);
  assert.ok(Math.abs(mean(allLulls) - 42.5) < 1.5, `lull mean ${mean(allLulls).toFixed(3)} s`);
  assert.ok(sortedGaps[0] < 12.5 && sortedGaps[sortedGaps.length - 1] > 17.5, "in-set gaps reach both ends");
  assert.ok(sortedLulls[0] < 32 && sortedLulls[sortedLulls.length - 1] > 53, "lulls reach both ends");
  assert.ok(quantile(sortedGaps, 0.05) < 13.2, "in-set gap lower tail populated");
  assert.ok(quantile(sortedGaps, 0.95) > 16.8, "in-set gap upper tail populated");
  assert.ok(quantile(sortedLulls, 0.05) < 34, "lull lower tail populated");
  assert.ok(quantile(sortedLulls, 0.95) > 51, "lull upper tail populated");
  assert.ok(
    binCounts(allGaps, 12, 18, 10).every((n) => n > 0),
    "in-set gaps cover every 0.6 s bin of 12-18 s",
  );
  assert.ok(
    binCounts(allLulls, 30, 55, 10).every((n) => n > 0),
    "lulls cover every 2.5 s bin of 30-55 s",
  );
});

test("live WaveField schedule matches the same rhythm and passes the feel audit", () => {
  const p = cloneParams(DEFAULT_PARAMS);
  for (const seed of SEEDS.slice(0, 4)) {
    const waves = new WaveField(p, seed).schedule();
    const { gaps, lulls } = collectCadence(waves);
    assert.ok(gaps.length > 40 && lulls.length > 15, `${seed}: live schedule sampled`);
    for (const gap of gaps) {
      assert.ok(gap >= 12 - 1e-9 && gap <= 18 + 1e-9, `${seed}: live in-set gap ${gap.toFixed(3)} s`);
    }
    for (const lull of lulls) {
      assert.ok(lull >= 30 - 1e-9 && lull <= 55 + 1e-9, `${seed}: live lull ${lull.toFixed(3)} s`);
    }
    const metrics = auditSchedule(waves, p);
    assert.ok(metrics.separation > 0, `${seed}: lullMin - gapMax = ${metrics.separation.toFixed(2)}`);
    assert.ok(metrics.contrast > 2, `${seed}: lull/gap contrast ${metrics.contrast.toFixed(2)}`);
    assert.ok(
      Math.abs(metrics.wavesPerMinute - expectedWavesPerMinute(p)) < 0.25,
      `${seed}: waves/min ${metrics.wavesPerMinute.toFixed(3)}`,
    );
    assert.deepEqual(scheduleFeelIssues(metrics, p), [], `${seed}: feel audit`);
  }
});

test("opening set stays the fixed deterministic good wave before the realistic rhythm", () => {
  const p = cloneParams(DEFAULT_PARAMS);
  const openingKeys = [];

  for (const seed of SEEDS) {
    const waves = new WaveField(p, seed).schedule();
    const set0 = waves.filter((w) => w.setIndex === 0);
    assert.equal(set0.length, Math.round(p.firstSetSize), `${seed}: opening set size`);
    assert.equal(set0[0].arrival, OPENING.firstArrival, `${seed}: opening wave has no preceding lull`);
    assert.ok(set0.every(isGoodWave), `${seed}: opening wave is good`);
    assert.equal(waves[0].setIndex, 0, `${seed}: opening wave is first in the schedule`);

    // First set boundary after the opener is a normal lull in [30, 55] s.
    const set1 = waves.find((w) => w.setIndex === 1);
    assert.ok(set1, `${seed}: randomized set follows the opener`);
    const lull = set1.arrival - set0[set0.length - 1].arrival;
    assert.ok(lull >= 30 - 1e-9 && lull <= 55 + 1e-9, `${seed}: post-opening lull ${lull.toFixed(3)} s`);

    openingKeys.push(
      set0
        .map((w) =>
          [w.arrival, w.quality, w.height, w.period, w.peelAngle, w.steepness, w.shoulderLength, w.peelDir].join("|"),
        )
        .join(";"),
    );
  }

  assert.equal(new Set(openingKeys).size, 1, "opening fixture is identical on every seed");
});

test("tuned gap and lull bounds are honoured without hidden caps", () => {
  const p = cloneParams(DEFAULT_PARAMS);
  p.waveGapMin = 20;
  p.waveGapMax = 25;
  p.lullMin = 60;
  p.lullMax = 75;

  const waves = generateWaves(p, rngFromSeed("tuned-rhythm"), 300, OPENING.firstArrival, "tuned-rhythm");
  const { gaps, lulls } = collectCadence(waves);
  assert.ok(gaps.length > 150 && lulls.length > 40, "tuned schedule sampled");
  for (const gap of gaps) {
    assert.ok(gap >= 20 - 1e-9 && gap <= 25 + 1e-9, `tuned in-set gap ${gap.toFixed(3)} s`);
  }
  for (const lull of lulls) {
    assert.ok(lull >= 60 - 1e-9 && lull <= 75 + 1e-9, `tuned lull ${lull.toFixed(3)} s`);
  }
  assert.ok(Math.abs(mean(gaps) - 22.5) < 1.5, `tuned gap mean ${mean(gaps).toFixed(3)} s`);
  assert.ok(Math.abs(mean(lulls) - 67.5) < 3, `tuned lull mean ${mean(lulls).toFixed(3)} s`);
  assert.ok(Math.min(...lulls) > Math.max(...gaps), "tuned lulls stay separated from gaps");
});
