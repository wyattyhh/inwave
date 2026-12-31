// Determinism audit for the seeded RNG layer (src/rng.ts) and the ?seed=
// behaviour it backs. Covers: canonical hash vectors, parity with the
// textbook mulberry32 reference, sequence determinism, statistical quality,
// seed reproducibility through WaveField, and numeric-vs-string seed
// consistency (WaveField labels waves with String(seed), so both forms must
// draw from one stream).
import { test } from "node:test";
import assert from "node:assert/strict";

import { hashSeed, mulberry32, rngFromSeed, range, intRange } from "../src/rng.ts";
import { DEFAULT_PARAMS, WaveField } from "../src/wave.ts";

// ---------------------------------------------------------------------------
// hashSeed: canonical FNV-1a 32-bit test vectors
// ---------------------------------------------------------------------------

test("hashSeed matches canonical FNV-1a 32-bit vectors", () => {
  // https://tools.ietf.org/html/draft-eastlake-fnv — FNV-1a test vectors
  assert.equal(hashSeed(""), 2166136261); // 0x811c9dc5 (offset basis)
  assert.equal(hashSeed("a"), 3826002220); // 0xe40c292c
  assert.equal(hashSeed("hello"), 1335831723); // 0x4f9f2cab
});

test("hashSeed is deterministic and order-sensitive", () => {
  assert.equal(hashSeed("inwave"), hashSeed("inwave"));
  assert.notEqual(hashSeed("inwave"), hashSeed("wavein"));
  assert.notEqual(hashSeed("abc"), hashSeed("abd"));
  assert.notEqual(hashSeed("inwave-shore-v2"), hashSeed("inwave-shore-v3"));
});

// ---------------------------------------------------------------------------
// mulberry32: parity with the textbook reference implementation
// ---------------------------------------------------------------------------

// Reference implementation (tommyettinger / bryc's public mulberry32).
function refMulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("mulberry32 matches the textbook reference exactly", () => {
  for (const seed of [0, 1, 42, 2166136261, 0xffffffff]) {
    const mine = mulberry32(seed);
    const ref = refMulberry32(seed);
    for (let i = 0; i < 1000; i++) {
      assert.equal(mine(), ref(), `seed ${seed} draw ${i}`);
    }
  }
});

test("mulberry32 first draws match verified reference values", () => {
  assert.equal(mulberry32(0)(), 0.26642920868471265);
  assert.equal(mulberry32(42)(), 0.6011037519201636);
});

test("mulberry32 output is in [0, 1), never NaN, for edge seeds", () => {
  for (const seed of [0, 1, 2, 0x7fffffff, 0xffffffff]) {
    const rng = mulberry32(seed);
    for (let i = 0; i < 10000; i++) {
      const v = rng();
      assert.ok(Number.isFinite(v), `seed ${seed} produced non-finite value`);
      assert.ok(v >= 0 && v < 1, `seed ${seed} produced out-of-range value ${v}`);
    }
  }
});

test("mulberry32 seed 0 is not degenerate", () => {
  const rng = mulberry32(0);
  const seen = new Set();
  for (let i = 0; i < 100; i++) seen.add(rng());
  assert.ok(seen.size > 90, `seed 0 collapsed to ${seen.size} distinct values`);
});

// ---------------------------------------------------------------------------
// Determinism: identical seed -> identical stream; distinct seeds -> distinct
// ---------------------------------------------------------------------------

test("same seed reproduces the same sequence exactly", () => {
  const a = rngFromSeed("inwave");
  const b = rngFromSeed("inwave");
  for (let i = 0; i < 100000; i++) assert.equal(a(), b(), `draw ${i}`);
});

test("different seeds produce different streams", () => {
  const a = rngFromSeed("inwave");
  const b = rngFromSeed("review");
  const av = Array.from({ length: 16 }, () => a());
  const bv = Array.from({ length: 16 }, () => b());
  assert.notDeepEqual(av, bv);
});

// ---------------------------------------------------------------------------
// Statistical quality of the raw stream
// ---------------------------------------------------------------------------

test("raw stream is uniform across bins (chi-square sanity)", () => {
  const rng = rngFromSeed("inwave-quality");
  const bins = new Array(20).fill(0);
  const n = 100000;
  for (let i = 0; i < n; i++) bins[Math.min(19, Math.floor(rng() * 20))]++;
  const expected = n / 20;
  let chi2 = 0;
  for (const c of bins) chi2 += ((c - expected) * (c - expected)) / expected;
  // 19 dof: 1% critical value is 36.2; mulberry32 sits far below it.
  assert.ok(chi2 < 36.2, `chi2 ${chi2.toFixed(2)} exceeds the 1% critical value`);
});

test("raw stream mean and lag-1 correlation are negligible", () => {
  const rng = rngFromSeed("inwave-corr");
  const n = 100000;
  const xs = [];
  for (let i = 0; i < n; i++) xs.push(rng());
  const mean = xs.reduce((s, v) => s + v, 0) / n;
  assert.ok(Math.abs(mean - 0.5) < 0.005, `mean ${mean.toFixed(4)} off centre`);
  let cov = 0;
  let var0 = 0;
  for (let i = 1; i < n; i++) {
    cov += (xs[i] - 0.5) * (xs[i - 1] - 0.5);
    var0 += (xs[i - 1] - 0.5) * (xs[i - 1] - 0.5);
  }
  const corr = cov / var0;
  assert.ok(Math.abs(corr) < 0.02, `lag-1 correlation ${corr.toFixed(4)} too high`);
});

// ---------------------------------------------------------------------------
// range / intRange bounds and coverage
// ---------------------------------------------------------------------------

test("range stays inside [min, max) over many draws", () => {
  const rng = rngFromSeed("inwave-range");
  for (let i = 0; i < 50000; i++) {
    const v = range(rng, 8, 14);
    assert.ok(v >= 8 && v < 14, `range produced ${v}`);
  }
});

test("intRange stays inside [min, max] and covers every value", () => {
  const rng = rngFromSeed("inwave-intrange");
  const seen = new Set();
  for (let i = 0; i < 50000; i++) {
    const v = intRange(rng, 1, 8);
    assert.ok(Number.isInteger(v) && v >= 1 && v <= 8, `intRange produced ${v}`);
    seen.add(v);
  }
  assert.deepEqual([...seen].sort(), [1, 2, 3, 4, 5, 6, 7, 8]);
});

// ---------------------------------------------------------------------------
// Seed reproducibility through WaveField (?seed= end-to-end)
// ---------------------------------------------------------------------------

function snapshot(field, t) {
  return field
    .wavesAt(t)
    .map((w) => ({
      id: w.id,
      seed: w.seed,
      arrival: w.arrival,
      height: w.height,
      period: w.period,
      peelAngle: w.peelAngle,
      peelSpeed: w.peelSpeed,
      steepness: w.steepness,
      shoulderLength: w.shoulderLength,
      consistency: w.consistency,
      peakX: w.peakX,
      quality: w.quality,
      setSize: w.setSize,
    }));
}

test("WaveField: same string seed -> identical wave sequence", () => {
  const a = new WaveField(DEFAULT_PARAMS, "inwave");
  const b = new WaveField(DEFAULT_PARAMS, "inwave");
  assert.deepEqual(snapshot(a, 600), snapshot(b, 600));
});

test("WaveField: different seeds -> different wave sequences", () => {
  const a = new WaveField(DEFAULT_PARAMS, "inwave");
  const b = new WaveField(DEFAULT_PARAMS, "review");
  assert.notDeepEqual(snapshot(a, 600), snapshot(b, 600));
});

// main.ts: const seed = search.get("seed") ?? "inwave";
test("?seed=<custom> reaches WaveField and reproduces exactly", () => {
  const seed = new URLSearchParams("?seed=review").get("seed") ?? "inwave";
  const a = new WaveField(DEFAULT_PARAMS, seed);
  const b = new WaveField(DEFAULT_PARAMS, seed);
  assert.equal(seed, "review");
  assert.deepEqual(snapshot(a, 600), snapshot(b, 600));
});

test("?seed absent falls back to the default seed", () => {
  const seed = new URLSearchParams("").get("seed") ?? "inwave";
  assert.equal(seed, "inwave");
});

test("?seed= (empty) still yields a deterministic, working field", () => {
  // Current behaviour: search.get("seed") returns "" and it is used as-is.
  const seed = new URLSearchParams("?seed=").get("seed") ?? "inwave";
  assert.equal(seed, "");
  const a = new WaveField(DEFAULT_PARAMS, seed);
  const b = new WaveField(DEFAULT_PARAMS, seed);
  assert.ok(snapshot(a, 120).length > 0);
  assert.deepEqual(snapshot(a, 600), snapshot(b, 600));
});

// ---------------------------------------------------------------------------
// Numeric vs string seed consistency (proven defect)
// ---------------------------------------------------------------------------

test("numeric seed and its string form share one stream (WaveField labels both String(seed))", () => {
  const a = rngFromSeed(42);
  const b = rngFromSeed("42");
  for (let i = 0; i < 1000; i++) assert.equal(a(), b(), `draw ${i}`);
});

test("WaveField(42) and WaveField('42') do not mint colliding world IDs with different geometry", () => {
  const a = new WaveField(DEFAULT_PARAMS, 42);
  const b = new WaveField(DEFAULT_PARAMS, "42");
  assert.deepEqual(snapshot(a, 600), snapshot(b, 600));
});
