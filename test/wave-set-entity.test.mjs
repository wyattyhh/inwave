// Route 1: stateful long-strip wave entity with set-based generation.
//
// Covers the five model requirements end to end:
//   1. Strip continuity/statefulness — waves are persistent entities, never
//      regenerated per frame; queries never mutate their state.
//   2. Width core — explicit rideable core distinct from shoulder width.
//      PHYSICS UPDATE: the old coreTaperAt along-crest envelope (and its
//      wallTailLevel / wallHoldAhead constants) was a free-standing height
//      multiplier that summed with headBump/lump/rowMod into a crest saddle.
//      The crest height is now derived from local reef depth via Green's law
//      and the depth limit H = gamma*d, so `core` in a sample is the
//      shoaling coefficient Ks = (d0/d)^n, not a taper weight. The core is
//      still exposed in wave state / geometry / GPU packing.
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
  OPENING,
  WAVE_SHAPE,
  WaveField,
  WaveSetScheduler,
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
import { REEF, reefDepthAt, shoalingCoefficient } from "../src/wave.ts";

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

test("width core: explicit, distinct from shoulder; crest derived from reef depth", () => {
  const base = makeWave({ shoulderLength: 40, coreWidth: 26 });
  assert.ok(base.coreWidth < base.shoulderLength, "core is distinct from (smaller than) the shoulder");

  // PHYSICS: no coreTaper. Along-crest crest height comes from the local
  // still-water depth on the oblique crest ray. Green's law gives
  // Ks = (d0 / min(d,d0))^n and the McCowan depth limit caps H at gamma*d.
  // `sample.core` now exposes Ks rather than a wall-envelope taper weight.
  const crestZ = waveCrestZ(base, base.breakStart - 1);
  const at = (along) => sampleWave(base, base.peakX + base.peelDir * along, crestZ, base.breakStart - 1);
  const alpha = Math.max(1, Math.min(89, base.peelAngle)) * Math.PI / 180;
  let prevDepth = null;
  for (let a = 0; a <= 60; a += 1) {
    const x = base.peakX + base.peelDir * a;
    const zRay = crestZ - a * Math.tan(alpha);
    const d = reefDepthAt(REEF, x, Math.min(zRay, REEF.crestZ));
    const ks = shoalingCoefficient(d, REEF.deepDepth);
    assert.ok(Math.abs(at(a).core - ks) < 1e-6, `sample core is Green's-law Ks at along=${a}`);
    if (prevDepth !== null) {
      // Depth is monotone seaward-to-shoreward along the ray, so Ks is
      // monotone too: no interior extremum from a summed taper envelope.
      assert.ok(d >= prevDepth - 1e-9, `depth monotone along crest at ${a}`);
    }
    prevDepth = d;
  }
  // Crest continuity: bounded gradient, no jumps between adjacent samples.
  let prevH = at(-40).height;
  let maxStep = 0;
  for (let a = -39.5; a <= 40; a += 0.5) {
    const h = at(a).height;
    maxStep = Math.max(maxStep, Math.abs(h - prevH));
    prevH = h;
  }
  // Tolerance 1.0 m per 0.5 m of crest: the steepest legal gradient is set
  // by the reef face slope and the turbulent roller front width (both >= 1.5
  // m), not by a taper envelope. No adjacent-sample jump is permitted.
  assert.ok(maxStep < 1.0, `crest height step ${maxStep.toFixed(3)} m per 0.5 m of crest`);

  // Core is exposed in the wave state: geometry snapshot + GPU packing.
  const t = base.breakStart + 5;
  const geo = waveGeometry(base, t);
  assert.ok(geo.core.width > 0, "open core ahead of the front");
  assert.ok(Math.abs(geo.core.startX - geo.breakingFront.x) < 1e-9, "core starts at the peel point");
  assert.ok(base.peelDir * (geo.core.endX - geo.core.startX) > 0, "core extends along the peel direction");
  const packed = packWaves([base]);
  assert.equal(packed.misc[3], base.coreWidth, "core width packed into the GPU uniform slot");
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
  const scheduler = new WaveSetScheduler(params, rngFromSeed("sched"), "sched", OPENING.firstArrival);
  const streamed = [];
  for (let i = 0; i < 200; i++) streamed.push(scheduler.next());
  const batch = generateWaves(params, rngFromSeed("sched"), 200, OPENING.firstArrival, "sched");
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
    const waves = generateWaves(params, rngFromSeed(seed), 30, OPENING.firstArrival, String(seed));
    const set0 = waves.filter((w) => w.setIndex === 0);
    return set0.map(key).join("\n");
  });
  // Deterministic: identical (RNG-free) across every seed, including numeric.
  for (const first of firstSets.slice(1)) {
    assert.equal(first, firstSets[0], "first set identical across seeds");
  }
  const waves = generateWaves(params, rngFromSeed("whatever"), 40, OPENING.firstArrival, "whatever");
  const set0 = waves.filter((w) => w.setIndex === 0);
  // Guaranteed good: every opening wave is good or exceptional.
  assert.ok(set0.every(isGoodWave), `opening set qualities: ${set0.map((w) => w.quality).join(",")}`);
  assert.equal(set0.length, Math.round(params.firstSetSize));
  assert.equal(set0[0].arrival, OPENING.firstArrival, "opening set arrives without a preceding lull");
  // Pleasant heights: inside the day's configured band.
  for (const w of set0) {
    assert.ok(w.height >= params.heightMin - 1e-9 && w.height <= params.heightMax * 1.15 + 1e-9, `opening height ${w.height.toFixed(2)}`);
    // Rideable peel: inside the documented good range at default bounds.
    assert.ok(w.peelAngle >= 40 - 1e-9 && w.peelAngle <= 66 + 1e-9, `opening peel ${w.peelAngle.toFixed(1)} deg`);
    assert.ok(w.shoulderLength >= params.shoulderLengthMin, `opening wall ${w.shoulderLength.toFixed(1)} m`);
    // PHYSICS UPDATE: the old "breakEnd - arrival > 8" pinned the fixed
    // 16 s break-lead timer. Breaking now starts where the shoaled H/d
    // reaches gamma on the reef face (breakStart derived from bathymetry),
    // and the wall lasts the contour-derived peel duration shoulderLength/
    // peelSpeed. Assert the physical duration instead of the timer offset.
    assert.ok(
      Math.abs((w.breakEnd - w.breakStart) - w.shoulderLength / w.peelSpeed) < 1e-9,
      "opening wall lasts the contour-derived peel duration",
    );
    assert.ok(w.breakStart < w.arrival && w.arrival < w.closeEnd,
      "the lineup arrival falls inside the wave's peeling phase");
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
  const a = generateWaves(params, rngFromSeed("s1"), 30, OPENING.firstArrival, "s1").filter((w) => w.setIndex === 0);
  const b = generateWaves(params, rngFromSeed("s2"), 30, OPENING.firstArrival, "s2").filter((w) => w.setIndex === 0);
  const key = (w) => [w.arrival, w.height, w.quality, w.envelope].join("|");
  assert.equal(a.length, 6, "retuned first-set size applies");
  assert.deepEqual(a.map(key), b.map(key), "retuned first set stays deterministic across seeds");
  assert.ok(a.every(isGoodWave));
  // Weaker opening energy reads as smaller opening waves than the default
  // (same fixture size, so only the energy differs).
  const weak = cloneParams(DEFAULT_PARAMS);
  weak.firstSetSize = 6;
  weak.firstSetEnergy = 0.35;
  const weakSet = generateWaves(weak, rngFromSeed("s3"), 30, OPENING.firstArrival, "s3").filter((w) => w.setIndex === 0);
  const strong = cloneParams(DEFAULT_PARAMS);
  strong.firstSetSize = 6;
  strong.firstSetEnergy = 1;
  const strongSet = generateWaves(strong, rngFromSeed("s4"), 30, OPENING.firstArrival, "s4").filter((w) => w.setIndex === 0);
  const mean = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;
  assert.ok(mean(weakSet.map((w) => w.height)) < mean(a.map((w) => w.height)), "weaker opening energy, smaller waves");
  assert.ok(mean(strongSet.map((w) => w.height)) > mean(a.map((w) => w.height)), "stronger opening energy, bigger waves");
});