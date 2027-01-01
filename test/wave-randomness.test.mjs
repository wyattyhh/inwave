// Distribution and groupiness tests for the set-based wave randomness model:
// Rayleigh per-wave heights around forecast Hs (capped), two-level set
// generation (level 1 = the set, level 2 = each wave inside it), randomized
// lulls between sets, and a fixed guaranteed-good opening set.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS, cloneParams, paramsFromSearch } from "../src/params.ts";
import { rayleigh, rayleighWaveHeight, rngFromSeed } from "../src/rng.ts";
import {
  OPENING,
  SET_RANDOMNESS,
  WaveField,
  generateWaves,
  isGoodWave,
  localGoodShare,
  qualityShares,
} from "../src/wave.ts";
import { auditSchedule, scheduleFeelIssues } from "../src/wave-field.ts";

const RAYLEIGH_MEAN_RATIO = Math.sqrt(Math.PI / 2) / 2; // 0.626657 Hs
const RAYLEIGH_SECOND = 0.5; // E[H^2] / Hs^2 for sigma = Hs/2
const RAYLEIGH_EXCEED = Math.exp(-2); // P(H > Hs) ~= 0.1353

function mean(values) {
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function variance(values) {
  const m = mean(values);
  return values.reduce((s, v) => s + (v - m) ** 2, 0) / Math.max(1, values.length);
}

function std(values) {
  return Math.sqrt(variance(values));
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

  // Set-envelope modulation keeps the long-run mean on the Rayleigh value;
  // the cap clips only the extreme tail.
  assert.ok(
    Math.abs(m / hs - RAYLEIGH_MEAN_RATIO) < 0.025,
    `generated mean ratio ${(m / hs).toFixed(4)}`,
  );
  assert.ok(
    Math.abs(m2 / (hs * hs) - RAYLEIGH_SECOND) < 0.05,
    `generated second moment ratio ${(m2 / (hs * hs)).toFixed(4)}`,
  );
  assert.ok(
    Math.abs(exceed - RAYLEIGH_EXCEED) < 0.03,
    `generated exceedance ${exceed.toFixed(4)}`,
  );
  assert.ok(heights.every((h) => h > 0), "every wave has positive height");
  assert.ok(
    heights.every((h) => h <= cap + 1e-9),
    `every wave stays under the cap ${cap}`,
  );
  const atCap = heights.filter((h) => h >= cap - 1e-9).length / heights.length;
  assert.ok(atCap > 0.001 && atCap < 0.06, `cap clips only the tail (${(atCap * 100).toFixed(2)}%)`);

  // Changing the forecast Hs scales the height distribution; changing the
  // cap clips it. Neither alters the arrival/envelope schedule.
  const base = cloneParams(DEFAULT_PARAMS);
  base.heightMax = 50; // keep the cap out of the way
  base.swellHeightM = 1;
  const one = generateWaves(base, rngFromSeed("height-scale"), 5000, 20);
  const three = cloneParams(base);
  three.swellHeightM = 3;
  const scaled = generateWaves(three, rngFromSeed("height-scale"), 5000, 20);
  // The fixed opening set ignores the forecast by design; the randomized
  // schedule scales exactly with Hs.
  const randomOne = one.filter((w) => w.setIndex > 0);
  const randomScaled = scaled.filter((w) => w.setIndex > 0);
  assert.ok(
    Math.abs(mean(randomScaled.map((w) => w.height)) / mean(randomOne.map((w) => w.height)) - 3) < 0.01,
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
});

test("two-level sets: level-1 bounds hold, lulls separate sets, per-wave draws stay inside", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const waves = generateWaves(params, rngFromSeed("groupiness"), 4000, 20);

  // Set bookkeeping: contiguous indexInSet, declared setSize equals group
  // size. The final group is skipped: a count-bounded draw may truncate it.
  const groups = new Map();
  for (const w of waves) {
    if (!groups.has(w.setIndex)) groups.set(w.setIndex, []);
    groups.get(w.setIndex).push(w);
  }
  const indices = [...groups.keys()].sort((a, b) => a - b);
  for (let i = 1; i < indices.length; i++) assert.equal(indices[i], indices[i - 1] + 1, "sets are consecutive");
  const sizes = [];
  const gaps = [];
  const lulls = [];
  // The opening fixture (setIndex 0) is one fixed perfect wave, not a level-1
  // draw; randomized sets start at setIndex 1.
  for (const setIndex of indices.slice(1, -1)) {
    const group = groups.get(setIndex);
    sizes.push(group.length);
    group.forEach((w, i) => {
      assert.equal(w.indexInSet, i, "indexInSet is contiguous");
      assert.equal(w.setSize, group.length, "setSize equals actual group size");
    });
  }
  for (let i = 1; i < waves.length; i++) {
    const gap = waves[i].arrival - waves[i - 1].arrival;
    if (waves[i].setIndex === waves[i - 1].setIndex) gaps.push(gap);
    else lulls.push(gap);
  }

  // Level 1: set sizes drawn inside the configured bounds.
  for (const size of sizes) {
    assert.ok(
      size >= params.wavesPerSetMin && size <= params.wavesPerSetMax,
      `set size ${size} inside [${params.wavesPerSetMin}, ${params.wavesPerSetMax}]`,
    );
  }
  assert.ok(new Set(sizes).size >= 2, `set sizes vary (${[...new Set(sizes)].join(",")})`);

  // Level 2: in-set gaps drawn inside the configured bounds.
  for (const gap of gaps) {
    assert.ok(gap >= params.waveGapMin - 1e-9 && gap <= params.waveGapMax + 1e-9, `in-set gap ${gap.toFixed(2)}`);
  }

  // Lulls: every set boundary inserts a calm spell inside the bounds, and
  // every lull reads longer than every in-set gap.
  assert.ok(lulls.length > 100, `lulls sampled (${lulls.length})`);
  for (const lull of lulls) {
    assert.ok(lull >= params.lullMin - 1e-9 && lull <= params.lullMax + 1e-9, `lull ${lull.toFixed(2)}`);
  }
  assert.ok(Math.min(...lulls) > Math.max(...gaps), "lulls never overlap in-set gaps");

  // Within a set every wave shares one set baseline: one quality class,
  // one direction, and geometry that moves only a little around the set
  // baseline. Middle-of-set waves still read a touch taller than the edges
  // (zero-mean within-set hump), without changing the long-run height mean.
  // The fixed opening set (index 0) is the hand-built testing set; every
  // randomized set after it is drawn from one level-1 baseline.
  for (const setIndex of indices.slice(1, -1)) {
    const group = groups.get(setIndex);
    assert.equal(new Set(group.map((w) => w.quality)).size, 1, `set ${setIndex} shares one quality class`);
    assert.equal(new Set(group.map((w) => w.peelDir)).size, 1, `set ${setIndex} shares one direction`);
  }
  const byPos = { first: [], middle: [], last: [] };
  for (const w of waves) {
    if (w.setIndex === 0) continue; // fixed opening fixture, not a set draw
    const bucket =
      w.indexInSet === 0 ? "first" : w.indexInSet === w.setSize - 1 ? "last" : "middle";
    byPos[bucket].push(w);
  }
  assert.ok(byPos.middle.length > 300, "middle waves sampled");
  assert.ok(mean(byPos.middle.map((w) => w.height)) > mean(byPos.first.map((w) => w.height)) * 1.05);
  assert.ok(mean(byPos.middle.map((w) => w.height)) > mean(byPos.last.map((w) => w.height)), "middle waves taller than last");
});

test("set energy bands heights and quality, seeded and deterministic", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const waves = generateWaves(params, rngFromSeed("set-energy"), 4000, 20);

  // Envelope derives from set energy x within-set hump: stronger sets carry
  // taller waves with a better good share.
  const strong = waves.filter((w) => w.setEnergy >= 0.7);
  const weak = waves.filter((w) => w.setEnergy <= 0.3);
  assert.ok(strong.length > 200 && weak.length > 200, "both strong and weak sets sampled");
  assert.ok(
    mean(strong.map((w) => w.height)) > mean(weak.map((w) => w.height)) * 1.1,
    `strong sets taller: ${mean(strong.map((w) => w.height)).toFixed(2)} vs ${mean(weak.map((w) => w.height)).toFixed(2)}`,
  );
  const share = (arr) => arr.filter(isGoodWave).length / arr.length;
  assert.ok(share(strong) > share(weak) + 0.05, "strong sets hold a better good-wave share");
  assert.ok(Math.abs(share(waves) - params.goodWaveShare) < 0.03, `overall good share ${share(waves)}`);

  // Height vs envelope correlation is positive and seeded reproducibly.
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

  // Same seed reproduces the whole schedule; a different seed does not.
  const again = generateWaves(params, rngFromSeed("set-energy"), 4000, 20);
  assert.deepEqual(
    waves.map((w) => [w.id, w.arrival, w.height, w.quality, w.setIndex]),
    again.map((w) => [w.id, w.arrival, w.height, w.quality, w.setIndex]),
  );
  const other = generateWaves(params, rngFromSeed("set-energy-2"), 4000, 20);
  assert.notDeepEqual(waves.map((w) => w.height), other.map((w) => w.height));

  // The generated schedule passes the design-intent feel audit.
  const metrics = auditSchedule(waves, params);
  assert.deepEqual(scheduleFeelIssues(metrics, params), [], `feel issues: ${scheduleFeelIssues(metrics, params).join("; ")}`);
});

test("lull duration tracks its configured bounds", () => {
  const base = cloneParams(DEFAULT_PARAMS);
  for (const [lo, hi] of [
    [10, 14],
    [30, 60],
  ]) {
    const p = cloneParams(base);
    p.lullMin = lo;
    p.lullMax = hi;
    const waves = generateWaves(p, rngFromSeed(`lull-${lo}-${hi}`), 2500, 20);
    const lulls = [];
    for (let i = 1; i < waves.length; i++) {
      if (waves[i].setIndex !== waves[i - 1].setIndex) lulls.push(waves[i].arrival - waves[i - 1].arrival);
    }
    assert.ok(lulls.length > 80, `lulls sampled for [${lo}, ${hi}] (${lulls.length})`);
    for (const lull of lulls) {
      assert.ok(lull >= lo - 1e-9 && lull <= hi + 1e-9, `lull ${lull.toFixed(2)} inside [${lo}, ${hi}]`);
    }
  }
});

test("good-wave share stays playable across tuning under set modulation", () => {
  for (const g of [0, 0.2, 0.35, 0.5, 0.8, 1]) {
    const p = cloneParams(DEFAULT_PARAMS);
    p.goodWaveShare = g;
    const waves = generateWaves(p, rngFromSeed(`good-share-${g}`), 12000, 20);
    // The fixed opening set is guaranteed good by design and must not count
    // toward the tunable long-run share.
    const randomWaves = waves.filter((w) => w.setIndex > 0);
    const share = randomWaves.filter(isGoodWave).length / randomWaves.length;
    if (g === 0 || g === 1) {
      assert.equal(share, g, `good wave share exact at ${g}`);
    } else {
      assert.ok(Math.abs(share - g) < 0.03, `good share ${share} vs target ${g}`);
    }
    const shares = qualityShares(g);
    const counts = {};
    for (const w of randomWaves) counts[w.quality] = (counts[w.quality] ?? 0) + 1;
    for (const [q, target] of Object.entries(shares)) {
      const got = (counts[q] ?? 0) / randomWaves.length;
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
  const a = generateWaves(params, rngFromSeed("determinism-new"), 300, OPENING.firstArrival, "determinism-new");
  const b = generateWaves(params, rngFromSeed("determinism-new"), 300, OPENING.firstArrival, "determinism-new");
  assert.deepEqual(a.map((w) => fields.map((f) => w[f])), b.map((w) => fields.map((f) => w[f])));
  const c = generateWaves(params, rngFromSeed("other-seed"), 300, OPENING.firstArrival, "determinism-new");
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

test("set randomness constants stay in the tunable research regime", () => {
  assert.ok(SET_RANDOMNESS.heightDepth > 0 && SET_RANDOMNESS.heightDepth < 0.5);
  assert.ok(SET_RANDOMNESS.qualityTilt > 0 && SET_RANDOMNESS.qualityTilt <= 1);
  assert.ok(SET_RANDOMNESS.humpBoost > 0 && SET_RANDOMNESS.humpBoost < 0.4, "hump separates set edges from the peak");
  // Conditional good-wave share stays bounded and averages to the configured
  // share across the envelope distribution.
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

test("two-level baseline: waves vary small within a set, baselines change between sets", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const seeds = ["base-1", "base-2", "base-3", "base-4", "base-5", "base-6"];
  const withinVar = {};
  const totalVar = {};
  const setMeans = {};
  const fields = ["height", "period", "peelAngle", "peelSpeed", "shoulderLength", "coreWidth", "steepness", "consistency"];
  for (const f of fields) {
    withinVar[f] = [];
    totalVar[f] = [];
    setMeans[f] = [];
  }
  const dirWithin = [];
  const dirAcross = new Set();
  const qualityWithin = [];
  const sizes = new Set();
  const gapList = [];
  const lullList = [];
  for (const seed of seeds) {
    const waves = generateWaves(params, rngFromSeed(seed), 2500, 20);
    const groups = new Map();
    for (const w of waves) {
      if (!groups.has(w.setIndex)) groups.set(w.setIndex, []);
      groups.get(w.setIndex).push(w);
    }
    const setIdx = [...groups.keys()].sort((a, b) => a - b).slice(1, -1);
    for (const si of setIdx) {
      const group = groups.get(si);
      sizes.add(group.length);
      dirWithin.push(new Set(group.map((w) => w.peelDir)).size);
      qualityWithin.push(new Set(group.map((w) => w.quality)).size);
      for (const w of group) dirAcross.add(w.peelDir);
      for (const f of fields) {
        const values = group.map((w) => w[f]);
        const m = mean(values);
        withinVar[f].push(mean(values.map((v) => (v - m) ** 2)));
        setMeans[f].push(m);
        totalVar[f].push(...values);
      }
    }
    for (let i = 1; i < waves.length; i++) {
      const gap = waves[i].arrival - waves[i - 1].arrival;
      if (waves[i].setIndex === waves[i - 1].setIndex) gapList.push(gap);
      else lullList.push(gap);
    }
  }
  assert.ok(dirWithin.every((n) => n === 1), "direction is set-constant");
  assert.equal(dirAcross.size, 2, "direction baseline varies between sets (left and right handers occur)");
  assert.ok(qualityWithin.every((n) => n === 1), "quality class is set-constant");
  assert.ok(sizes.size >= 3, "set sizes still vary");

  for (const f of fields) {
    const w = mean(withinVar[f]);
    const t = variance(totalVar[f]);
    const bw = variance(setMeans[f]);
    assert.ok(
      w / t < 0.05,
      `${f}: within-set variance share ${(w / t).toFixed(3)} should be small (< 0.05)`,
    );
    assert.ok(
      bw > w * 4,
      `${f}: between-set baseline variance ${bw.toFixed(4)} should dominate within-set ${w.toFixed(4)}`,
    );
  }
  // Small in absolute terms too: within-set height spread ~5% of the mean,
  // period <0.5%, peel ~1 degree, width ~0.5 m.
  const meanHeight = mean(totalVar.height);
  assert.ok(Math.sqrt(mean(withinVar.height)) / meanHeight < 0.12, "within-set height std small vs mean");
  assert.ok(Math.sqrt(mean(withinVar.period)) < 0.3, "within-set period std < 0.3 s");
  assert.ok(Math.sqrt(mean(withinVar.peelAngle)) < 2, "within-set peel std < 2 deg");
  assert.ok(Math.sqrt(mean(withinVar.shoulderLength)) < 2, "within-set shoulder std < 2 m");

  // Intervals are not a metronome: in-set gaps and lulls are spread out, and
  // lulls remain clearly longer than every in-set gap.
  const cv = (arr) => std(arr) / mean(arr);
  assert.ok(gapList.length > 5000 && lullList.length > 500);
  assert.ok(cv(gapList) > 0.08, `in-set gap CV ${cv(gapList).toFixed(3)} (not a metronome)`);
  assert.ok(cv(lullList) > 0.1, `lull CV ${cv(lullList).toFixed(3)} (not a metronome)`);
  assert.ok(new Set(gapList.map((g) => g.toFixed(2))).size > 100, "in-set gaps vary continuously");
  assert.ok(new Set(lullList.map((g) => g.toFixed(2))).size > 100, "lulls vary continuously");
  assert.ok(Math.min(...lullList) > Math.max(...gapList), "every lull outlasts every in-set gap");
  for (const l of lullList) {
    assert.ok(l >= params.lullMin - 1e-9 && l <= params.lullMax + 1e-9, `lull ${l} in bounds`);
  }
});