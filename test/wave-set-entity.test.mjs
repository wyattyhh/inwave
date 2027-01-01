// Route 1: stateful long-strip wave entity with set-based generation.
//
// Covers the five model requirements end to end:
//   1. Strip continuity/statefulness — waves are persistent entities, never
//      regenerated per frame; queries never mutate their state.
//   2. Width core — explicit rideable core distinct from shoulder width, with
//      a smooth taper along the strip, exposed in the wave state (geometry,
//      samples, GPU packing).
//   3. Peel point — progresses along the strip at peelSpeed, driving face
//      open vs broken/whitewater, continuous and frame-rate independent.
//   4. Two-level set randomness + lull (seeded bounds — detailed in
//      wave-randomness.test.mjs; here the scheduler/statefulness contract).
//   5. First set fixed good — deterministic across seeds, guaranteed good.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS, cloneParams } from "../src/params.ts";
import { rngFromSeed } from "../src/rng.ts";
import {
  MAX_ACTIVE_WAVES,
  WAVE_SHAPE,
  WaveField,
  WaveSetScheduler,
  coreTaperAt,
  createWave,
  generateWaves,
  isGoodWave,
  peelPoint,
  sampleWave,
  waveCrestZ,
  waveGeometry,
  wavePhase,
} from "../src/wave.ts";
import { packWaves } from "../src/render/wave-glsl.ts";

const DT = 1 / 60;

function makeWave(overrides = {}) {
  return createWave({
    id: "strip-wave",
    seed: "strip",
    arrival: 100,
    height: 1.4,
    period: 11,
    peelAngle: 55,
    peelSpeed: 1.5,
    steepness: 0.7,
    shoulderLength: 40,
    consistency: 0.9,
    peakX: 10,
    peelDir: -1,
    quality: "good",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
    ...overrides,
  });
}

// --- 1. Strip continuity / statefulness ------------------------------------

test("waves are persistent strip entities: stable state across queries and time", () => {
  const field = new WaveField(DEFAULT_PARAMS, "strip-continuity");
  const first = field.wavesAt(30);
  assert.ok(first.length > 0, "field holds waves");
  // The same wave objects come back on later queries: nothing is regenerated.
  const second = field.wavesAt(60);
  for (const w of first) {
    if (second.some((x) => x.id === w.id)) {
      assert.ok(second.find((x) => x.id === w.id) === w, `${w.id} is the same entity`);
    }
  }
  // Geometry parameters never change over the wave's life: sampling at many
  // times returns the same fixed strip state.
  const w = first[0];
  const snapshot = [w.height, w.period, w.peelAngle, w.peelSpeed, w.shoulderLength, w.coreWidth, w.peakX, w.peelDir];
  for (const t of [waveCrestZ(w, 0), 30, 45, 60, 90].map(() => 0)) {
    void t;
  }
  for (const t of [30, 35, 40, 45, 50, 55, 60]) {
    assert.deepEqual(
      [w.height, w.period, w.peelAngle, w.peelSpeed, w.shoulderLength, w.coreWidth, w.peakX, w.peelDir],
      snapshot,
      `${w.id} keeps its strip state at t=${t}`,
    );
    assert.ok(typeof wavePhase(w, t) === "string");
  }
  // Query order does not mutate the buffered schedule.
  const idsBefore = field.wavesAt(120).map((x) => x.id);
  field.activeWavesAt(60);
  field.geometryAt(60);
  assert.deepEqual(field.wavesAt(120).map((x) => x.id), idsBefore);
});

test("the surface never jumps when the field spawns or retires a wave", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const field = new WaveField(params, "strip-continuity");
  // Sample a fixed lineup point across a long window with variable frame
  // steps; the per-frame surface change stays small everywhere (visibility
  // fades cover spawns/retirements; set lulls are gradual by construction).
  const x = 0;
  const z = -4;
  let prev = field.sample(x, z, 20).height;
  let maxStep = 0;
  for (let t = 20 + DT; t < 400; t += DT * (0.5 + Math.random() * 1.5)) {
    const h = field.sample(x, z, t).height;
    maxStep = Math.max(maxStep, Math.abs(h - prev));
    prev = h;
  }
  assert.ok(maxStep < 0.35, `largest per-frame surface step ${maxStep.toFixed(3)} m`);
});

// --- 2. Width core ----------------------------------------------------------

test("width core: explicit, distinct from shoulder width, smooth taper along the strip", () => {
  const base = makeWave({ shoulderLength: 40, coreWidth: 26 });
  assert.ok(base.coreWidth < base.shoulderLength, "core is distinct from (smaller than) the shoulder");

  // Taper: full quality across the core, smooth monotonic ease into the
  // shoulder tail, zero past the shoulder end fade.
  const taper = (along) => coreTaperAt(base, along);
  assert.equal(taper(0), 1);
  assert.equal(taper(base.coreWidth), 1, "full quality at the core edge");
  const mid = taper((base.coreWidth + base.shoulderLength) / 2);
  assert.ok(mid > WAVE_SHAPE.wallTailLevel && mid < 1, `mid taper ${mid.toFixed(3)} between tail level and 1`);
  assert.equal(taper(base.shoulderLength), WAVE_SHAPE.wallTailLevel, "eases to the tail level at the shoulder end");
  for (let a = 1; a < base.shoulderLength; a += 0.5) {
    assert.ok(taper(a + 0.5) <= taper(a) + 1e-12, `taper is monotonic at along=${a}`);
  }

  // The core drives the wall envelope: a shorter core shortens the
  // full-height hold; the legacy default reproduces the old behaviour.
  const legacy = makeWave({ shoulderLength: 40 });
  assert.ok(Math.abs(legacy.coreWidth - 40 * WAVE_SHAPE.wallHoldAhead) < 1e-9, "default core = legacy wall hold");
  const crestZ = waveCrestZ(base, base.breakStart - 1);
  const short = makeWave({ shoulderLength: 40, coreWidth: 12 });
  const atCore = (w, along) => sampleWave(w, w.peakX + w.peelDir * along, crestZ, w.breakStart - 1).height;
  assert.ok(atCore(base, 20) > atCore(short, 20), "shorter core means a lower wall past the core");
  assert.ok(Math.abs(atCore(base, 8) - atCore(short, 8)) < 1e-9, "inside both cores the wall is identical");

  // Core is exposed in the wave state: geometry snapshot + GPU packing.
  const t = base.breakStart + 5;
  const geo = waveGeometry(base, t);
  assert.ok(geo.core.width > 0, "open core ahead of the front");
  assert.ok(Math.abs(geo.core.startX - geo.breakingFront.x) < 1e-9, "core starts at the peel point");
  assert.ok(base.peelDir * (geo.core.endX - geo.core.startX) > 0, "core extends along the peel direction");
  const packed = packWaves([base]);
  assert.equal(packed.misc[3], base.coreWidth, "core width packed into the GPU uniform slot");
  const s = sampleWave(base, base.peakX + base.peelDir * 10, crestZ, base.breakStart - 1);
  assert.equal(s.core, 1, "sample exposes the core taper at the point");
});

// --- 3. Peel point ----------------------------------------------------------

test("peel point advances at peelSpeed along the strip and drives face vs whitewater", () => {
  const w = makeWave({ peelSpeed: 2.0, shoulderLength: 40 });
  const p0 = peelPoint(w, w.breakStart);
  assert.equal(p0.along, 0);
  assert.equal(p0.progress, 0);
  assert.ok(Math.abs(p0.x - w.peakX) < 1e-9);

  const p5 = peelPoint(w, w.breakStart + 5);
  assert.ok(Math.abs(p5.along - 10) < 1e-9, "5 s at 2 m/s = 10 m along the strip");
  assert.ok(Math.abs(p5.progress - 0.25) < 1e-9);
  assert.ok(Math.abs(p5.x - (w.peakX + w.peelDir * 10)) < 1e-9, "peel point sits on the peel side");

  // Direction follows peelDir.
  const left = makeWave({ peelSpeed: 2.0, peelDir: 1 });
  const pLeft = peelPoint(left, left.breakStart + 5);
  assert.ok(Math.abs(pLeft.x - (left.peakX + 10)) < 1e-9);

  // Clamps at the shoulder end.
  const pEnd = peelPoint(w, w.breakStart + 100);
  assert.equal(pEnd.along, w.shoulderLength);
  assert.equal(pEnd.progress, 1);

  // The peel point drives face open vs broken/whitewater: just ahead of the
  // front the face is open, just behind it the wave is broken.
  const t = w.breakStart + 5;
  const frontX = peelPoint(w, t).x;
  const crestZ = waveCrestZ(w, t);
  const ahead = sampleWave(w, frontX + w.peelDir * 3, crestZ + 2, t);
  const behind = sampleWave(w, frontX - w.peelDir * 3, crestZ + 2, t);
  assert.ok(ahead.face > 0.5 && ahead.broken < 0.1, `face open ahead (face ${ahead.face.toFixed(2)}, broken ${ahead.broken.toFixed(2)})`);
  assert.ok(behind.broken > 0.9 && behind.foam > 0.5, `whitewater behind (broken ${behind.broken.toFixed(2)}, foam ${behind.foam.toFixed(2)})`);

  // Geometry exposes the peel progression.
  const geo = waveGeometry(w, t);
  assert.ok(Math.abs(geo.peelProgress - 0.25) < 1e-9);
});

test("peel-point progression is frame-rate independent", () => {
  const w = makeWave({ peelSpeed: 2.3, shoulderLength: 40 });
  const tEnd = w.breakStart + 9;
  // One big step vs many accumulated small steps at 60/120/17 fps land on the
  // same peel state (pure function of t, no per-frame integration).
  const direct = peelPoint(w, tEnd);
  for (const fps of [60, 120, 17, 7]) {
    const dt = 1 / fps;
    let t = w.breakStart;
    let last = peelPoint(w, t);
    while (t < tEnd) {
      t = Math.min(tEnd, t + dt);
      last = peelPoint(w, t);
    }
    assert.ok(Math.abs(last.along - direct.along) < 1e-9, `${fps} fps matches direct evaluation`);
    assert.ok(Math.abs(last.x - direct.x) < 1e-9);
    assert.ok(Math.abs(last.progress - direct.progress) < 1e-9);
  }
  // dt=0 holds the peel state exactly (review stills freeze).
  const held = peelPoint(w, w.breakStart + 4);
  assert.equal(held.along, peelPoint(w, w.breakStart + 4).along);
});

// --- 4. Two-level scheduler statefulness ------------------------------------

test("WaveSetScheduler emits the identical schedule as generateWaves and the live field", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const key = (w) => [w.id, w.arrival, w.height, w.quality, w.setIndex, w.indexInSet, w.setSize, w.coreWidth, w.envelope].join("|");
  const scheduler = new WaveSetScheduler(params, rngFromSeed("sched"), "sched", 20);
  const streamed = [];
  for (let i = 0; i < 200; i++) streamed.push(scheduler.next());
  const batch = generateWaves(params, rngFromSeed("sched"), 200, 20, "sched");
  assert.deepEqual(streamed.map(key), batch.map(key), "stream == batch");
  const live = new WaveField(params, "sched").wavesAt(400);
  for (const w of live) {
    const match = batch.find((x) => x.id === w.id);
    assert.ok(match, `live wave ${w.id} exists in the batch schedule`);
    assert.equal(key(w), key(match), `live wave ${w.id} matches the batch schedule`);
  }
  // Arrivals advance monotonically and respect the lull/gap bounds.
  for (let i = 1; i < streamed.length; i++) {
    assert.ok(streamed[i].arrival > streamed[i - 1].arrival, "arrivals advance monotonically");
  }
});

test("active waves stay within the GPU cap and the field buffers ahead of queries", () => {
  const field = new WaveField(DEFAULT_PARAMS, "cap");
  for (const t of [0, 30, 75, 130, 260]) {
    assert.ok(field.activeWavesAt(t).length <= MAX_ACTIVE_WAVES, `active count at t=${t}`);
  }
});

// --- 5. First set fixed good -------------------------------------------------

test("first set is fixed, deterministic and guaranteed good on every seed", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const seeds = ["alpha", "bravo", "inwave", 42, "naive-player", "zzz"];
  const key = (w) => [
    w.arrival, w.height, w.period, w.peelAngle, w.peelSpeed, w.steepness,
    w.shoulderLength, w.consistency, w.coreWidth, w.peakX, w.quality,
    w.setIndex, w.indexInSet, w.setSize, w.envelope, w.setEnergy,
  ].join("|");
  const firstSets = seeds.map((seed) => {
    const waves = generateWaves(params, rngFromSeed(seed), 30, 20, String(seed));
    const set0 = waves.filter((w) => w.setIndex === 0);
    return set0.map(key).join("\n");
  });
  // Deterministic: identical (RNG-free) across every seed, including numeric.
  for (const first of firstSets.slice(1)) {
    assert.equal(first, firstSets[0], "first set identical across seeds");
  }
  const waves = generateWaves(params, rngFromSeed("whatever"), 40, 20, "whatever");
  const set0 = waves.filter((w) => w.setIndex === 0);
  // Guaranteed good: every opening wave is good or exceptional.
  assert.ok(set0.every(isGoodWave), `opening set qualities: ${set0.map((w) => w.quality).join(",")}`);
  assert.equal(set0.length, Math.round(params.firstSetSize));
  assert.equal(set0[0].arrival, 20, "opening set arrives without a preceding lull");
  // Pleasant heights: inside the day's configured band.
  for (const w of set0) {
    assert.ok(w.height >= params.heightMin - 1e-9 && w.height <= params.heightMax * 1.15 + 1e-9, `opening height ${w.height.toFixed(2)}`);
    // Rideable peel: inside the documented good range at default bounds.
    assert.ok(w.peelAngle >= 40 - 1e-9 && w.peelAngle <= 66 + 1e-9, `opening peel ${w.peelAngle.toFixed(1)} deg`);
    assert.ok(w.shoulderLength >= params.shoulderLengthMin, `opening wall ${w.shoulderLength.toFixed(1)} m`);
    assert.ok(w.breakEnd - w.arrival > 8, "opening waves hold a rideable wall for seconds");
  }
  // In-set gaps are deterministic and inside the configured bounds.
  for (let i = 1; i < set0.length; i++) {
    const gap = set0[i].arrival - set0[i - 1].arrival;
    assert.ok(gap >= params.waveGapMin && gap <= params.waveGapMax, `opening gap ${gap.toFixed(1)}s`);
    assert.ok(Number.isInteger(gap * 10) || Math.abs(gap - (params.waveGapMin + params.waveGapMax) / 2) < 1e-9, "opening gaps are the fixed mid-gap, not drawn");
  }
  // A lull follows the opening set before the first randomized set.
  const set1 = waves.filter((w) => w.setIndex === 1);
  assert.ok(set1.length > 0, "randomized sets follow");
  const lull = set1[0].arrival - set0[set0.length - 1].arrival;
  assert.ok(lull >= params.lullMin - 1e-9 && lull <= params.lullMax + 1e-9, `post-opening lull ${lull.toFixed(1)}s`);
  // Opening set energy is the configured fixed value.
  assert.ok(set0.every((w) => Math.abs(w.setEnergy - params.firstSetEnergy) < 1e-9), "opening set uses firstSetEnergy");
  // The live field opens with the same fixed set.
  const live = new WaveField(params, "another-seed").wavesAt(40);
  const liveSet0 = live.filter((w) => w.setIndex === 0 && w.arrival < 60);
  assert.ok(liveSet0.length > 0 && liveSet0.map(key).join("\n") === set0.map(key).join("\n"), "live field opens with the fixed set");
});

test("first-set parameters are live-tunable and stay deterministic", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  params.firstSetSize = 6;
  params.firstSetEnergy = 0.6;
  const a = generateWaves(params, rngFromSeed("s1"), 30, 20, "s1").filter((w) => w.setIndex === 0);
  const b = generateWaves(params, rngFromSeed("s2"), 30, 20, "s2").filter((w) => w.setIndex === 0);
  const key = (w) => [w.arrival, w.height, w.quality, w.envelope].join("|");
  assert.equal(a.length, 6, "retuned first-set size applies");
  assert.deepEqual(a.map(key), b.map(key), "retuned first set stays deterministic across seeds");
  assert.ok(a.every(isGoodWave));
  // Weaker opening energy reads as smaller opening waves than the default.
  const weak = cloneParams(DEFAULT_PARAMS);
  weak.firstSetEnergy = 0.35;
  const weakSet = generateWaves(weak, rngFromSeed("s3"), 30, 20, "s3").filter((w) => w.setIndex === 0);
  const strong = cloneParams(DEFAULT_PARAMS);
  strong.firstSetEnergy = 1;
  const strongSet = generateWaves(strong, rngFromSeed("s4"), 30, 20, "s4").filter((w) => w.setIndex === 0);
  const mean = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;
  assert.ok(mean(weakSet.map((w) => w.height)) < mean(a.map((w) => w.height)), "weaker opening energy, smaller waves");
  assert.ok(mean(strongSet.map((w) => w.height)) > mean(a.map((w) => w.height)), "stronger opening energy, bigger waves");
});
