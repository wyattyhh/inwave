// Distribution and groupiness tests for the research-based wave randomness
// upgrade: Rayleigh per-wave heights around forecast Hs (capped), and sets /
// lulls emerging from the beat of two slightly detuned swell components.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS, cloneParams, paramsFromSearch } from "../src/params.ts";
import { rayleigh, rayleighWaveHeight, rngFromSeed } from "../src/rng.ts";
import {
  SWELL_BEAT,
  WaveField,
  beatEnvelope,
  generateWaves,
  isGoodWave,
  localGoodShare,
  qualityShares,
  swellBeat,
} from "../src/wave.ts";

const RAYLEIGH_MEAN_RATIO = Math.sqrt(Math.PI / 2) / 2; // 0.626657 Hs
const RAYLEIGH_SECOND = 0.5; // E[H^2] / Hs^2 for sigma = Hs/2
const RAYLEIGH_EXCEED = Math.exp(-2); // P(H > Hs) ~= 0.1353

function mean(values) {
  return values.reduce((s, v) => s + v, 0) / values.length;
}

test("Rayleigh sampler matches theoretical moments, tail and scaling", () => {
  const scale = 1.5;
  const rng = rngFromSeed("rayleigh-stats");
  const n = 200000;
  let sum = 0;
  let sumSq = 0;
  let over = 0;
  for (let i = 0; i < n; i++) {
    const x = rayleigh(rng, scale);
    assert.ok(Number.isFinite(x) && x >= 0);
    sum += x;
    sumSq += x * x;
    if (x > 2 * scale) over++;
  }
  const expectedMean = scale * Math.sqrt(Math.PI / 2);
  assert.ok(Math.abs(sum / n / expectedMean - 1) < 0.01, `mean ${sum / n} vs ${expectedMean}`);
  assert.ok(Math.abs(sumSq / n / (scale * scale) - 2) < 0.03, "second moment 2*sigma^2");
  assert.ok(Math.abs(over / n - Math.exp(-2)) < 0.005, `tail ${over / n}`);

  // Seeded reproducibility and linear scaling in Hs.
  const a = rngFromSeed("rayleigh-seq");
  const b = rngFromSeed("rayleigh-seq");
  for (let i = 0; i < 100; i++) assert.equal(rayleigh(a, 1), rayleigh(b, 1));
  const c = rngFromSeed("rayleigh-hs");
  const d = rngFromSeed("rayleigh-hs");
  for (let i = 0; i < 100; i++) {
    const h1 = rayleighWaveHeight(c, 1.2);
    const h2 = rayleighWaveHeight(d, 2.4);
    assert.ok(Math.abs(h2 / h1 - 2) < 1e-12, "Hs scaling is exact for the same stream");
  }
});

test("pure wave-height sampler has Rayleigh mean, second moment and exceedance", () => {
  const rng = rngFromSeed("rayleigh-waves");
  const hs = 2.4;
  const n = 200000;
  let sum = 0;
  let sumSq = 0;
  let over = 0;
  for (let i = 0; i < n; i++) {
    const h = rayleighWaveHeight(rng, hs);
    sum += h;
    sumSq += h * h;
    if (h > hs) over++;
  }
  const m = sum / n;
  assert.ok(
    Math.abs(m / hs - RAYLEIGH_MEAN_RATIO) < 0.01,
    `mean ratio ${(m / hs).toFixed(4)} vs ${RAYLEIGH_MEAN_RATIO.toFixed(4)}`,
  );
  assert.ok(
    Math.abs(sumSq / n / (hs * hs) - RAYLEIGH_SECOND) < 0.02,
    `second moment ratio ${(sumSq / n / (hs * hs)).toFixed(4)}`,
  );
  assert.ok(
    Math.abs(over / n - RAYLEIGH_EXCEED) < 0.008,
    `P(H>Hs) ${(over / n).toFixed(4)} vs ${RAYLEIGH_EXCEED.toFixed(4)}`,
  );
});

test("generated heights follow Rayleigh around forecast swell height Hs, capped", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const hs = params.swellHeightM;
  const cap = params.heightMax * 1.15;
  const waves = generateWaves(params, rngFromSeed("height-stats"), 30000, 20);
  const heights = waves.map((w) => w.height);
  const m = mean(heights);
  const m2 = mean(heights.map((h) => h * h));
  const exceed = heights.filter((h) => h > hs).length / heights.length;

  // Envelope modulates the conditional height, but keeps the long-run mean
  // on the Rayleigh value; cap clips only the extreme tail.
  assert.ok(
    Math.abs(m / hs - RAYLEIGH_MEAN_RATIO) < 0.025,
    `generated mean ratio ${(m / hs).toFixed(4)}`,
  );
  assert.ok(
    Math.abs(m2 / (hs * hs) - RAYLEIGH_SECOND) < 0.04,
    `generated second moment ratio ${(m2 / (hs * hs)).toFixed(4)}`,
  );
  assert.ok(
    Math.abs(exceed - RAYLEIGH_EXCEED) < 0.025,
    `generated exceedance ${exceed.toFixed(4)}`,
  );
  assert.ok(heights.every((h) => h > 0), "every wave has positive height");
  assert.ok(
    heights.every((h) => h <= cap + 1e-9),
    `every wave stays under the cap ${cap}`,
  );
  const atCap = heights.filter((h) => h >= cap - 1e-9).length / heights.length;
  assert.ok(atCap > 0.002 && atCap < 0.06, `cap clips only the tail (${(atCap * 100).toFixed(2)}%)`);

  // Changing the forecast Hs scales the height distribution; changing the
  // cap clips it. Neither alters the arrival/envelope schedule.
  const base = cloneParams(DEFAULT_PARAMS);
  base.heightMax = 50; // keep the cap out of the way
  base.swellHeightM = 1;
  const one = generateWaves(base, rngFromSeed("height-scale"), 5000, 20);
  const three = cloneParams(base);
  three.swellHeightM = 3;
  const scaled = generateWaves(three, rngFromSeed("height-scale"), 5000, 20);
  assert.ok(
    Math.abs(mean(scaled.map((w) => w.height)) / mean(one.map((w) => w.height)) - 3) < 0.01,
    "mean wave height scales with forecast Hs",
  );
  for (let i = 0; i < one.length; i++) {
    assert.equal(scaled[i].arrival, one[i].arrival, "height change leaves arrivals untouched");
    assert.equal(scaled[i].envelope, one[i].envelope, "height change leaves envelope untouched");
  }

  const extreme = cloneParams(DEFAULT_PARAMS);
  extreme.swellHeightM = 100;
  const huge = generateWaves(extreme, rngFromSeed("height-cap"), 500, 20);
  assert.ok(huge.every((w) => w.height <= cap + 1e-9), "extreme forecast is capped");
  const pinned = huge.filter((w) => Math.abs(w.height - cap) < 1e-9).length / huge.length;
  assert.ok(pinned > 0.9, `cap pins the extreme distribution (${pinned})`);
});

test("two-swell beat: envelope is periodic, bounded and centred", () => {
  const beat = swellBeat(12);
  assert.ok(beat.periodA !== beat.periodB, "components have distinct periods");
  assert.ok(beat.periodA > 0 && beat.periodB > 0);
  assert.ok(Math.abs(beat.periodA - 12) / 12 < 0.2);
  assert.ok(Math.abs(beat.periodB - 12) / 12 < 0.2);
  assert.ok(beat.beatPeriod > 12, "beat period is slower than the waves");
  assert.ok(
    Math.abs(beat.beatPeriod - 1 / Math.abs(1 / beat.periodA - 1 / beat.periodB)) < 1e-9,
  );

  // Envelope mean 0.5, full range reached, repeats every beat period.
  const grid = 20000;
  const span = beat.beatPeriod * 10;
  let sum = 0;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < grid; i++) {
    const t = (i / grid) * span;
    const e = beatEnvelope(t, beat, 0.7);
    assert.ok(e >= 0 && e <= 1, `envelope ${e} in [0,1]`);
    sum += e;
    lo = Math.min(lo, e);
    hi = Math.max(hi, e);
  }
  assert.ok(Math.abs(sum / grid - 0.5) < 0.002, `envelope mean ${sum / grid}`);
  assert.ok(lo < 0.01 && hi > 0.99, "envelope spans the full lull-to-peak range");
  for (const t of [0, 3.2, 17.5, 44.1]) {
    assert.ok(
      Math.abs(beatEnvelope(t + beat.beatPeriod, beat, 0.7) - beatEnvelope(t, beat, 0.7)) < 1e-9,
      "envelope repeats at the beat period",
    );
  }

  // Conditional good-wave share stays bounded for every tuning value and
  // averages to the configured share over a full beat cycle.
  for (let g = 0; g <= 1.0001; g += 0.1) {
    for (let e = 0; e <= 1.0001; e += 0.1) {
      const s = localGoodShare(g, e);
      assert.ok(s >= 0 && s <= 1, `local share ${s} in [0,1] at g=${g} e=${e}`);
    }
    let acc = 0;
    for (let i = 0; i < 2000; i++) acc += localGoodShare(g, (i + 0.5) / 2000);
    assert.ok(
      Math.abs(acc / 2000 - g) < 0.002,
      `mean local share ${acc / 2000} matches g ${g}`,
    );
    assert.equal(localGoodShare(g, 0.5), g, "neutral envelope keeps nominal share");
    if (g === 0 || g === 1) {
      assert.equal(localGoodShare(g, 0), g);
      assert.equal(localGoodShare(g, 1), g);
    }
  }
});

test("sets and lulls emerge from the beat envelope with no fixed count", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const beat = swellBeat(params.periodS);
  const waves = generateWaves(params, rngFromSeed("groupiness"), 5000, 20);

  // Set bookkeeping is consistent and emergent: group sizes vary, cover the
  // beat cycle, and are not drawn from the legacy wavesPerSet bounds.
  const groups = new Map();
  for (const w of waves) {
    if (!groups.has(w.setIndex)) groups.set(w.setIndex, []);
    groups.get(w.setIndex).push(w);
  }
  const sizes = new Set();
  for (const group of groups.values()) {
    sizes.add(group.length);
    group.forEach((w, i) => {
      assert.equal(w.indexInSet, i, "indexInSet is contiguous");
      assert.equal(w.setSize, group.length, "setSize equals actual group size");
    });
  }
  assert.ok(sizes.size >= 2, `set sizes vary (${[...sizes].join(",")})`);
  assert.ok(Math.max(...sizes) >= 4, "sets are real groups, not single waves");
  const span = (waves[waves.length - 1].arrival - waves[0].arrival) / groups.size;
  assert.ok(Math.abs(span - beat.beatPeriod) / beat.beatPeriod < 0.1, `set span ${span} vs beat ${beat.beatPeriod}`);

  // The middle of a set sits near the envelope peak: taller and better waves
  // than the first/last lull-edge waves.
  const byPos = { first: [], middle: [], last: [] };
  for (const w of waves) {
    const bucket =
      w.indexInSet === 0 ? "first" : w.indexInSet === w.setSize - 1 ? "last" : "middle";
    byPos[bucket].push(w);
  }
  const postMean = (arr, f) => mean(arr.map(f));
  assert.ok(postMean(byPos.middle, (w) => w.height) > postMean(byPos.first, (w) => w.height) * 1.1);
  assert.ok(postMean(byPos.middle, (w) => w.height) > postMean(byPos.last, (w) => w.height) * 1.1);
  assert.ok(postMean(byPos.middle, (w) => w.envelope) > postMean(byPos.first, (w) => w.envelope) + 0.1);

  // Envelope modulates both height and quality continuously.
  const high = waves.filter((w) => w.envelope >= 0.75);
  const low = waves.filter((w) => w.envelope <= 0.25);
  assert.ok(high.length > 300 && low.length > 300);
  assert.ok(postMean(high, (w) => w.height) > postMean(low, (w) => w.height) * 1.25);
  const goodShare = (arr) => arr.filter(isGoodWave).length / arr.length;
  assert.ok(goodShare(high) > goodShare(low) + 0.15, "set peaks favor good waves");
  assert.ok(Math.abs(goodShare(waves) - params.goodWaveShare) < 0.03, `overall good share ${goodShare(waves)}`);

  // Height/envelope correlation is positive and seeded reproducibly.
  const hs = waves.map((w) => w.height);
  const es = waves.map((w) => w.envelope);
  const mh = mean(hs);
  const me = mean(es);
  let cov = 0;
  let vh = 0;
  let ve = 0;
  for (let i = 0; i < waves.length; i++) {
    cov += (hs[i] - mh) * (es[i] - me);
    vh += (hs[i] - mh) ** 2;
    ve += (es[i] - me) ** 2;
  }
  const corr = cov / Math.sqrt(vh * ve);
  assert.ok(corr > 0.2, `height vs envelope correlation ${corr.toFixed(3)}`);
});

test("good-wave share stays playable across tuning under envelope modulation", () => {
  for (const g of [0, 0.2, 0.35, 0.5, 0.8, 1]) {
    const p = cloneParams(DEFAULT_PARAMS);
    p.goodWaveShare = g;
    const waves = generateWaves(p, rngFromSeed(`good-share-${g}`), 12000, 20);
    const share = waves.filter(isGoodWave).length / waves.length;
    if (g === 0 || g === 1) {
      assert.equal(share, g, `good wave share exact at ${g}`);
    } else {
      assert.ok(Math.abs(share - g) < 0.03, `good share ${share} vs target ${g}`);
    }
    const shares = qualityShares(g);
    const counts = {};
    for (const w of waves) counts[w.quality] = (counts[w.quality] ?? 0) + 1;
    for (const [q, target] of Object.entries(shares)) {
      const got = (counts[q] ?? 0) / waves.length;
      assert.ok(
        Math.abs(got - target) < 0.035,
        `quality ${q} share ${got.toFixed(3)} vs ${target.toFixed(3)} at goodWaveShare ${g}`,
      );
    }
  }
});

test("new wave randomness is seeded/deterministic and forecast params merge locally", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  assert.ok(params.swellHeightM > 0 && params.periodS > 0);
  const parsed = paramsFromSearch("?swellHeightM=2.5&periodS=14");
  assert.equal(parsed.swellHeightM, 2.5);
  assert.equal(parsed.periodS, 14);

  const fields = ["id", "arrival", "height", "period", "quality", "envelope", "setIndex", "indexInSet", "setSize"];
  const a = generateWaves(params, rngFromSeed("determinism-new"), 300, 20, "determinism-new");
  const b = generateWaves(params, rngFromSeed("determinism-new"), 300, 20, "determinism-new");
  assert.deepEqual(a.map((w) => fields.map((f) => w[f])), b.map((w) => fields.map((f) => w[f])));
  const c = generateWaves(params, rngFromSeed("other-seed"), 300, 20, "determinism-new");
  assert.notDeepEqual(a.map((w) => w.height), c.map((w) => w.height));

  // Live WaveField draws from the same seeded stream as generateWaves.
  const live = new WaveField(params, "determinism-new");
  const liveWaves = live.wavesAt(60);
  for (const w of liveWaves) {
    const g = a.find((x) => x.id === w.id);
    assert.ok(g, `generated wave ${w.id} exists`);
    assert.deepEqual(fields.map((f) => w[f]), fields.map((f) => g[f]));
  }
});

test("beat constants stay in the research 'slightly different periods' regime", () => {
  assert.ok(SWELL_BEAT.periodSpread > 0 && SWELL_BEAT.periodSpread < 0.25);
  assert.ok(SWELL_BEAT.heightDepth > 0 && SWELL_BEAT.heightDepth < 0.5);
  const beat = swellBeat(12);
  assert.ok(beat.beatPeriod > 12 * 2 && beat.beatPeriod < 12 * 12);
});
