import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS, cloneParams } from "../src/params.ts";
import { rngFromSeed } from "../src/rng.ts";
import {
  LIFECYCLE,
  LIFECYCLE_PHASES,
  QUALITY_ORDER,
  WaveField,
  breakingFrontX,
  createWave,
  generateWaves,
  isCloseout,
  isGoodWave,
  qualityShares,
  sampleWave,
  waveCrestZ,
  waveGeometry,
  waveLifecycle,
  wavePhase,
  waveSpeed,
} from "../src/wave.ts";
import { MAX_WAVES, packWaves } from "../src/render/wave-glsl.ts";
import {
  auditSchedule,
  expectedWavesPerMinute,
  scheduleFeelIssues,
} from "../src/wave-field.ts";

function liveSchedule(field, windowSeconds) {
  const byId = new Map();
  // WaveField.wavesAt(t) is a lifecycle window, not an arrival list; walk it
  // so the audit sees every wave that arrived inside [0, windowSeconds).
  for (let t = 0; t <= windowSeconds + 20; t += 20) {
    for (const w of field.wavesAt(t)) {
      if (w.arrival >= 0 && w.arrival < windowSeconds) byId.set(w.id, w);
    }
  }
  return [...byId.values()].sort((a, b) => a.arrival - b.arrival);
}

function makeWave(overrides = {}) {
  return createWave({
    id: "test-wave",
    seed: "test",
    arrival: 100,
    height: 1.4,
    period: 12,
    peelAngle: 55,
    peelSpeed: 2.4,
    steepness: 0.7,
    shoulderLength: 34,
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

test("breaking front advances at peelSpeed and clamps at the shoulder end", () => {
  const w = makeWave({ peelSpeed: 2.4, shoulderLength: 30 });
  const t1 = w.breakStart + 2;
  const t2 = w.breakStart + 8;
  const g1 = waveGeometry(w, t1);
  const g2 = waveGeometry(w, t2);
  assert.equal(g1.phase, "peeling");
  assert.equal(g2.phase, "peeling");
  const speed = (g2.breakingFront.x - g1.breakingFront.x) / (t2 - t1);
  assert.ok(Math.abs(speed - w.peelDir * 2.4) < 1e-9, `front speed ${speed}`);
  // Front z rides the crest line, which travels with wave speed.
  assert.ok(Math.abs(g2.breakingFront.z - waveCrestZ(w, t2)) < 1e-9);
  // Advance rate is independent of peelAngle.
  const other = makeWave({ peelSpeed: 2.4, shoulderLength: 30, peelAngle: 15 });
  const o1 = waveGeometry(other, t1);
  const o2 = waveGeometry(other, t2);
  const otherSpeed = (o2.breakingFront.x - o1.breakingFront.x) / (t2 - t1);
  assert.ok(Math.abs(otherSpeed - speed) < 1e-9);
  // Clamped at the world-fixed shoulder end after peeling finishes.
  const late = waveGeometry(w, w.breakEnd + 1);
  assert.equal(late.phase, "closing");
  assert.ok(Math.abs(late.breakingFront.x - late.shoulder.endX) < 1e-9);
  assert.equal(late.shoulder.remaining, 0);
});

test("world-fixed geometry is invariant under player/camera movement", () => {
  const w = makeWave();
  const t = w.breakStart + 5;
  const g = waveGeometry(w, t);
  // Peak and shoulder end are fixed world coordinates, not time/player relative.
  const g0 = waveGeometry(w, w.breakStart - 2);
  const gLate = waveGeometry(w, w.breakStart + 9);
  assert.deepEqual(g.peak, g0.peak);
  assert.deepEqual(g.peak, gLate.peak);
  assert.equal(g.shoulder.endX, g0.shoulder.endX);
  assert.equal(g.shoulder.endX, gLate.shoulder.endX);
  assert.ok(Math.abs(g.shoulder.endX - (w.peakX + w.peelDir * w.shoulderLength)) < 1e-9);
  assert.ok(Math.abs(g.peak.x - w.peakX) < 1e-9);
  assert.ok(Math.abs(g.peak.z - w.peakZ) < 1e-9);
  // Whitewater sits behind the breaking front in world space.
  assert.ok(Math.abs(g.whitewater.endX - g.breakingFront.x) < 1e-9);
  assert.ok(w.peelDir * (g.breakingFront.x - g.whitewater.startX) > 0);

  const field = new WaveField(DEFAULT_PARAMS, "invariance");
  const snapshot = (player) => ({
    geometry: field.geometryAt(t),
    sample: field.sample(0, 0, t),
    packed: Array.from(packWaves(field.activeWavesAt(t)).core),
    playerEcho: player, // player state never feeds back into wave geometry
  });
  const a = snapshot({ x: 0, z: 0, yaw: 0, cameraY: 0.6 });
  const b = snapshot({ x: 42, z: -18, yaw: 2.1, cameraY: 3.4 });
  assert.deepEqual(b.geometry, a.geometry);
  assert.deepEqual(b.sample, a.sample);
  assert.deepEqual(b.packed, a.packed);
});

test("independent wave parameters each drive their own geometry", () => {
  const base = makeWave({ arrival: 100, peelAngle: 55, peelSpeed: 2.2, height: 1.2, steepness: 0.5, shoulderLength: 34, consistency: 0.8, peakX: 10 });
  const tForm = base.breakStart - 1;
  const crestZ = waveCrestZ(base, tForm);
  const peakPoint = sampleWave(base, base.peakX, crestZ, tForm);

  // height: scales wave height only.
  const tall = makeWave({ arrival: 100, peelAngle: 55, peelSpeed: 2.2, height: 2.4, steepness: 0.5, shoulderLength: 34, consistency: 0.8, peakX: 10 });
  const tallPeak = sampleWave(tall, tall.peakX, crestZ, tForm);
  assert.ok(Math.abs(tallPeak.height / peakPoint.height - 2) < 1e-6, "height scales linearly");
  assert.ok(Math.abs(tallPeak.steepness - peakPoint.steepness) < 1e-9);
  assert.equal(waveGeometry(tall, tForm).breakingFront.x, waveGeometry(base, tForm).breakingFront.x);

  // steepness: raises steepness factor, leaves crest height/front/shoulder alone.
  const steep = makeWave({ arrival: 100, peelAngle: 55, peelSpeed: 2.2, height: 1.2, steepness: 1, shoulderLength: 34, consistency: 0.8, peakX: 10 });
  const faceT = base.breakStart + 4;
  const faceZ = waveCrestZ(base, faceT) + 2.5;
  const shoulderX = base.peakX + base.peelDir * 20;
  const baseFace = sampleWave(base, shoulderX, faceZ, faceT);
  const steepFace = sampleWave(steep, shoulderX, faceZ, faceT);
  assert.ok(steepFace.steepness > baseFace.steepness * 1.15, `steep ${steepFace.steepness} vs ${baseFace.steepness}`);
  assert.ok(Math.abs(steepFace.height - baseFace.height) < 0.25, "steepness only reshapes the face");
  assert.equal(waveGeometry(steep, faceT).breakingFront.x, waveGeometry(base, faceT).breakingFront.x);
  assert.equal(waveGeometry(steep, faceT).shoulder.endX, waveGeometry(base, faceT).shoulder.endX);

  // shoulderLength: moves the world-fixed shoulder end only.
  const long = makeWave({ arrival: 100, peelAngle: 55, peelSpeed: 2.2, height: 1.2, steepness: 0.5, shoulderLength: 50, consistency: 0.8, peakX: 10 });
  assert.equal(waveGeometry(long, faceT).shoulder.endX, waveGeometry(base, faceT).shoulder.endX - 16);
  assert.equal(waveGeometry(long, faceT).breakingFront.x, waveGeometry(base, faceT).breakingFront.x);
  assert.ok(Math.abs(sampleWave(long, long.peakX, crestZ, tForm).height - peakPoint.height) < 1e-9);

  // consistency: changes along-crest lumpiness only, not the peak or front.
  const lumpy = makeWave({ arrival: 100, peelAngle: 55, peelSpeed: 2.2, height: 1.2, steepness: 0.5, shoulderLength: 34, consistency: 0.2, peakX: 10 });
  const midAlong = base.peakX + base.peelDir * 18;
  const smoothMid = sampleWave(base, midAlong, crestZ, tForm);
  const lumpyMid = sampleWave(lumpy, midAlong, crestZ, tForm);
  assert.ok(Math.abs(lumpyMid.height - smoothMid.height) > 0.01, "consistency changes along-crest height");
  assert.ok(Math.abs(sampleWave(lumpy, lumpy.peakX, crestZ, tForm).height - peakPoint.height) < 1e-9);
  assert.equal(waveGeometry(lumpy, tForm).breakingFront.x, waveGeometry(base, tForm).breakingFront.x);
  assert.equal(waveGeometry(lumpy, tForm).shoulder.endX, waveGeometry(base, tForm).shoulder.endX);

  // peelAngle: closeout spreads the broken edge further along the crest;
  // front advance stays identical.
  const closeout = makeWave({ arrival: 100, peelAngle: 5, peelSpeed: 2.2, height: 1.2, steepness: 0.5, shoulderLength: 34, consistency: 0.8, peakX: 10 });
  const tEdge = base.breakStart + 5;
  const aheadX = base.peakX + base.peelDir * (2.2 * 5 + 2); // 2m ahead of the front
  const zEdge = waveCrestZ(base, tEdge);
  const baseEdge = sampleWave(base, aheadX, zEdge, tEdge);
  const closeoutEdge = sampleWave(closeout, aheadX, zEdge, tEdge);
  assert.ok(closeoutEdge.broken > baseEdge.broken + 0.05, "closeout breaks wider along the crest");
  assert.equal(breakingFrontX(closeout, tEdge), breakingFrontX(base, tEdge));

  // peelSpeed: front advance rate changes; pre-break crest shape is unchanged.
  const fast = makeWave({ arrival: 100, peelAngle: 55, peelSpeed: 3.4, height: 1.2, steepness: 0.5, shoulderLength: 34, consistency: 0.8, peakX: 10 });
  const dt = 4;
  const baseAdvance = breakingFrontX(base, base.breakStart + dt) - breakingFrontX(base, base.breakStart);
  const fastAdvance = breakingFrontX(fast, fast.breakStart + dt) - breakingFrontX(fast, fast.breakStart);
  assert.ok(Math.abs(fastAdvance / baseAdvance - 3.4 / 2.2) < 1e-9);
  assert.ok(Math.abs(sampleWave(fast, fast.peakX, crestZ, tForm).height - peakPoint.height) < 1e-9);
  assert.equal(waveGeometry(fast, tForm).shoulder.endX, waveGeometry(base, tForm).shoulder.endX);
});

test("generated parameter distributions and independence", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const waves = generateWaves(params, rngFromSeed("distribution"), 10000, 0);
  assert.equal(waves.length, 10000);
  const goodShare = waves.filter(isGoodWave).length / waves.length;
  assert.ok(Math.abs(goodShare - params.goodWaveShare) < 0.02, `good share ${goodShare}`);
  const closeoutShare = waves.filter(isCloseout).length / waves.length;
  assert.ok(closeoutShare > 0.1 && closeoutShare < 0.3, `closeout share ${closeoutShare}`);
  const counts = Object.fromEntries(QUALITY_ORDER.map((q) => [q, 0]));
  for (const w of waves) counts[w.quality]++;
  const shares = qualityShares(params.goodWaveShare);
  for (const q of QUALITY_ORDER) {
    assert.ok(counts[q] > 0, `quality ${q} present`);
    assert.ok(Math.abs(counts[q] / waves.length - shares[q]) < 0.02, `${q} share`);
  }
  for (const w of waves) {
    assert.ok(w.peelAngle >= params.peelAngleMin - 1e-9 && w.peelAngle <= params.peelAngleMax + 1e-9);
    assert.ok(w.peelSpeed >= params.peelSpeedMin - 1e-9 && w.peelSpeed <= params.peelSpeedMax + 1e-9);
    assert.ok(w.steepness >= params.steepnessMin - 1e-9 && w.steepness <= params.steepnessMax + 1e-9);
    assert.ok(w.shoulderLength >= params.shoulderLengthMin - 1e-9 && w.shoulderLength <= params.shoulderLengthMax + 1e-9);
    assert.ok(w.consistency >= params.consistencyMin - 1e-9 && w.consistency <= params.consistencyMax + 1e-9);
    assert.ok(w.height > 0 && w.height <= params.heightMax * 1.15 + 1e-9);
  }
  // peelSpeed is a separate draw, not a function of peelAngle (no single score).
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (const w of waves) {
    sx += w.peelAngle; sy += w.peelSpeed;
    sxx += w.peelAngle * w.peelAngle; syy += w.peelSpeed * w.peelSpeed; sxy += w.peelAngle * w.peelSpeed;
  }
  const n = waves.length;
  const corr = (sxy - sx * sy / n) / Math.sqrt((sxx - sx * sx / n) * (syy - sy * sy / n));
  assert.ok(Math.abs(corr) < 0.85, `peelAngle/peelSpeed correlation ${corr}`);

  // Changing one parameter's range leaves every other parameter's draw identical.
  const changed = cloneParams(params);
  changed.peelSpeedMax = 3.0;
  const wavesB = generateWaves(changed, rngFromSeed("distribution"), 10000, 0);
  let speedDiff = 0;
  for (let i = 0; i < waves.length; i++) {
    const a = waves[i];
    const b = wavesB[i];
    assert.equal(b.arrival, a.arrival);
    assert.equal(b.period, a.period);
    assert.equal(b.height, a.height);
    assert.equal(b.peelAngle, a.peelAngle);
    assert.equal(b.steepness, a.steepness);
    assert.equal(b.shoulderLength, a.shoulderLength);
    assert.equal(b.consistency, a.consistency);
    assert.equal(b.quality, a.quality);
    if (b.peelSpeed !== a.peelSpeed) speedDiff++;
  }
  assert.ok(speedDiff > 100, "peelSpeed distribution responded to its own range");
});

test("lifecycle transitions are ordered and deterministic", () => {
  const w = makeWave();
  const formStart = w.breakStart - LIFECYCLE.formLead;
  const checkpoints = [
    [formStart - 1, "approaching"],
    [formStart, "forming"],
    [w.breakStart, "peeling"],
    [w.breakEnd, "closing"],
    [w.closeEnd, "dissipating"],
  ];
  for (const [t, phase] of checkpoints) assert.equal(wavePhase(w, t), phase, `phase at ${t}`);
  assert.deepEqual(
    [formStart - 1, formStart + 0.5, w.breakStart + 0.5, w.breakEnd + 0.5, w.closeEnd + 0.5].map((t) => wavePhase(w, t)),
    LIFECYCLE_PHASES,
  );
  const lc = waveLifecycle(w, w.breakStart + 1);
  assert.equal(lc.phase, "peeling");
  assert.ok(lc.progress > 0 && lc.progress < 1);
  assert.ok(Math.abs(lc.breakEnd - w.breakEnd) < 1e-12);

  // Same seed reproduces the same wave sequence, ids and geometry.
  const a = new WaveField(DEFAULT_PARAMS, "determinism");
  const b = new WaveField(DEFAULT_PARAMS, "determinism");
  const seqA = a.wavesAt(60).map((x) => [x.id, x.arrival, x.height, x.peelAngle, x.peelSpeed, x.steepness, x.shoulderLength, x.consistency, x.peakX]);
  const seqB = b.wavesAt(60).map((x) => [x.id, x.arrival, x.height, x.peelAngle, x.peelSpeed, x.steepness, x.shoulderLength, x.consistency, x.peakX]);
  assert.deepEqual(seqA, seqB);
  assert.deepEqual(a.geometryAt(26), b.geometryAt(26));
  assert.deepEqual(a.sample(4, -12, 26), b.sample(4, -12, 26));
  // Query order does not change the generated sequence.
  const c = new WaveField(DEFAULT_PARAMS, "determinism");
  const d = new WaveField(DEFAULT_PARAMS, "determinism");
  c.wavesAt(3600);
  const lateC = c.wavesAt(3600).map((x) => x.id);
  d.wavesAt(0);
  const lateD = d.wavesAt(3600).map((x) => x.id);
  assert.deepEqual(lateC, lateD);
  const other = new WaveField(DEFAULT_PARAMS, "other-seed");
  assert.notDeepEqual(other.wavesAt(60).map((x) => x.id), a.wavesAt(60).map((x) => x.id));
});

test("set rhythm: gaps inside sets shorter than lulls", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const waves = generateWaves(params, rngFromSeed("rhythm"), 2000, 0);
  const inSet = [];
  const lulls = [];
  for (let i = 1; i < waves.length; i++) {
    const gap = waves[i].arrival - waves[i - 1].arrival;
    if (waves[i].setIndex === waves[i - 1].setIndex) inSet.push(gap);
    else lulls.push(gap);
  }
  const avg = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  assert.ok(avg(inSet) >= params.waveGapMin && avg(inSet) <= params.waveGapMax);
  assert.ok(avg(lulls) > avg(inSet) + params.lullMin * 0.8);
  for (const w of waves) {
    assert.ok(w.setSize >= params.wavesPerSetMin && w.setSize <= params.wavesPerSetMax);
  }
});

test("sampling is continuous across break start and foam ages behind the front", () => {
  const w = makeWave();
  const crestZ = waveCrestZ(w, w.breakStart);
  const before = sampleWave(w, w.peakX + 12, crestZ + 2, w.breakStart - 0.01);
  const after = sampleWave(w, w.peakX + 12, crestZ + 2, w.breakStart + 0.01);
  assert.ok(Math.abs(before.height - after.height) < 0.02);
  assert.ok(Math.abs(before.foam - after.foam) < 0.02);

  // Point behind the breaking front: foam age grows with time since breaking.
  const t1 = w.breakStart + 2;
  const xBehind = w.peakX - w.peelDir * 1; // just behind the front at t1
  const s1 = sampleWave(w, xBehind, waveCrestZ(w, t1) + 2, t1);
  const t2 = t1 + 3;
  const s2 = sampleWave(w, xBehind, waveCrestZ(w, t2) + 2, t2);
  assert.ok(s1.foamAge >= 0);
  assert.ok(s2.foamAge > s1.foamAge + 2.5, `foam age ${s1.foamAge} -> ${s2.foamAge}`);
  assert.ok(s1.behindFront > 0);
});

test("active wave list is capped and deterministic for GPU upload", () => {
  const field = new WaveField(DEFAULT_PARAMS, "upload");
  for (const t of [0, 20, 60, 120]) {
    const active = field.activeWavesAt(t);
    assert.ok(active.length <= MAX_WAVES);
    const packed = packWaves(active);
    assert.equal(packed.count, active.length);
  }
});

test("10-minute multi-seed schedule and readability audit matches design intent", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const seeds = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];
  const windowSeconds = 600;
  const perSeed = [];
  const pooled = [];
  for (const seed of seeds) {
    // Match WaveField's first arrival (20 s) and set schedule exactly.
    const waves = generateWaves(params, rngFromSeed(seed), 500, 20, seed).filter(
      (w) => w.arrival >= 0 && w.arrival < windowSeconds,
    );
    pooled.push(...waves);
    const n = waves.length;
    const lulls = [];
    const gaps = [];
    for (let i = 1; i < waves.length; i++) {
      const gap = waves[i].arrival - waves[i - 1].arrival;
      if (waves[i].setIndex === waves[i - 1].setIndex) gaps.push(gap);
      else lulls.push(gap);
    }
    perSeed.push({
      seed,
      n,
      wavesPerMinute: n / (windowSeconds / 60),
      good: waves.filter(isGoodWave).length / n,
      closeout: waves.filter(isCloseout).length / n,
      peelInGoodRange: waves.filter((w) => w.peelAngle >= 40 - 1e-9 && w.peelAngle <= 66 + 1e-9).length / n,
      lullAvg: lulls.reduce((s, v) => s + v, 0) / lulls.length,
      lullMin: Math.min(...lulls),
      lullMax: Math.max(...lulls),
      gapMin: Math.min(...gaps),
      gapMax: Math.max(...gaps),
    });
  }

  const avg = (f) => perSeed.reduce((s, r) => s + f(r), 0) / perSeed.length;
  const total = pooled.length;
  const pooledShare = (pred) => pooled.filter(pred).length / total;
  const qualityCounts = Object.fromEntries(QUALITY_ORDER.map((q) => [q, pooled.filter((w) => w.quality === q).length]));
  const expectedShares = qualityShares(params.goodWaveShare);

  // Schedule: 3-5 waves/set, 8-14 s in-set gaps, 20-45 s lulls, ~3-4 waves/min.
  assert.ok(perSeed.every((r) => r.wavesPerMinute >= 2.8 && r.wavesPerMinute <= 4.6), "waves per minute per seed");
  const wavesPerMinute = avg((r) => r.wavesPerMinute);
  assert.ok(wavesPerMinute > 3.2 && wavesPerMinute < 4.2, `mean waves/min ${wavesPerMinute}`);
  assert.ok(avg((r) => r.lullAvg) >= 28 && avg((r) => r.lullAvg) <= 37, "mean lull near 32.5 s");
  for (const r of perSeed) {
    assert.ok(r.lullMin >= params.lullMin - 1e-9, `${r.seed} lull min ${r.lullMin}`);
    assert.ok(r.lullMax <= params.lullMax + 1e-9, `${r.seed} lull max ${r.lullMax}`);
    assert.ok(r.gapMin >= params.waveGapMin - 1e-9, `${r.seed} gap min ${r.gapMin}`);
    assert.ok(r.gapMax <= params.waveGapMax + 1e-9, `${r.seed} gap max ${r.gapMax}`);
  }
  for (const w of pooled) {
    assert.ok(w.setSize >= params.wavesPerSetMin && w.setSize <= params.wavesPerSetMax);
  }

  // Quality-class distribution from the documented shares, within 10-minute sampling noise.
  assert.ok(Math.abs(pooledShare(isGoodWave) - params.goodWaveShare) < 0.05, `good share ${pooledShare(isGoodWave)}`);
  for (const q of QUALITY_ORDER) {
    assert.ok(
      Math.abs(qualityCounts[q] / total - expectedShares[q]) < 0.04,
      `${q} share ${qualityCounts[q] / total} vs ${expectedShares[q]}`,
    );
  }
  const closeoutShare = pooledShare(isCloseout);
  assert.ok(closeoutShare > 0.1 && closeoutShare < 0.25, `closeout share ${closeoutShare}`);

  // Readability: the documented good-wave range is peel 40-66 deg; quality
  // labels must agree with it instead of drifting above/below the range.
  const closeoutWaves = pooled.filter(isCloseout);
  assert.ok(closeoutWaves.every((w) => w.peelAngle < 20), "closeout waves peel near 0 deg");
  const goodWaves = pooled.filter(isGoodWave);
  assert.ok(
    goodWaves.every((w) => w.peelAngle >= 40 - 1e-9 && w.peelAngle <= 66 + 1e-9),
    "good/exceptional waves stay inside the documented 40-66 deg peel range",
  );
  const otherInGoodRange = pooled.filter(
    (w) => !isGoodWave(w) && w.peelAngle >= 40 - 1e-9 && w.peelAngle <= 66 + 1e-9,
  );
  assert.equal(otherInGoodRange.length, 0, "non-good classes stay below the 40 deg good threshold");
  assert.ok(
    Math.abs(pooledShare((w) => w.peelAngle >= 40 && w.peelAngle <= 66) - params.goodWaveShare) < 0.05,
    "peel-angle-defined good share matches goodWaveShare",
  );

  // Peel speed vs catch difficulty: faster peel must shorten the clean
  // shoulder lifetime (shoulderLength / peelSpeed), and higher quality
  // classes must not peel faster than lower-quality rideable classes.
  const mean = (arr) => arr.reduce((s, v) => s + v, 0) / arr.length;
  const classMeanSpeed = Object.fromEntries(
    QUALITY_ORDER.map((q) => [q, mean(pooled.filter((w) => w.quality === q).map((w) => w.peelSpeed))]),
  );
  assert.ok(classMeanSpeed.closeout > classMeanSpeed.average, "closeout peels faster than average");
  assert.ok(classMeanSpeed.average > classMeanSpeed.good, "average peels faster than good");
  assert.ok(classMeanSpeed.good > classMeanSpeed.exceptional, "good peels faster than exceptional");
  const xs = pooled.map((w) => w.peelSpeed);
  const ys = pooled.map((w) => w.shoulderLength / w.peelSpeed);
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < pooled.length; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    dx += (xs[i] - mx) ** 2;
    dy += (ys[i] - my) ** 2;
  }
  const corr = num / Math.sqrt(dx * dy);
  assert.ok(corr < -0.5, `peelSpeed vs clean-shoulder lifetime correlation ${corr}`);
});

test("setParams applies schedule and quality changes to live wave field", () => {
  const original = cloneParams(DEFAULT_PARAMS);
  const field = new WaveField(original, "live-tune");
  const before = field.wavesAt(60).map((w) => [w.id, w.arrival, w.quality]);
  assert.ok(before.length > 0);

  const tuned = cloneParams(DEFAULT_PARAMS);
  tuned.wavesPerSetMin = 1;
  tuned.wavesPerSetMax = 1;
  tuned.lullMin = 5;
  tuned.lullMax = 5;
  tuned.goodWaveShare = 1;
  field.setParams(tuned);
  const after = field.wavesAt(0);
  assert.ok(after.length > 0);
  assert.ok(after.every((w) => w.quality === "good" || w.quality === "exceptional"), "new good share applied");
  for (let i = 1; i < after.length; i++) {
    assert.ok(Math.abs(after[i].arrival - after[i - 1].arrival - 5) < 1e-9, "new single-wave set lull applied");
  }
  // Same params again is a no-op and leaves the sequence untouched.
  field.setParams(cloneParams(tuned));
  assert.deepEqual(field.wavesAt(0).map((w) => w.id), after.map((w) => w.id));
});

test("swell row continues along the crest line on both sides of the rideable wall", () => {
  const w = makeWave({ height: 1.8, shoulderLength: 30, consistency: 0.9 });
  const t = w.breakStart + 4; // mid-peel
  const crestZ = waveCrestZ(w, t);
  const peak = sampleWave(w, w.peakX, crestZ, t);
  const wallEnd = w.peakX + w.peelDir * w.shoulderLength;

  // Beyond the shoulder end (down the peel line): unbroken swell continues
  // with real height and the same rhythm, but no foam, face or whitewater.
  const beyond = sampleWave(w, wallEnd + w.peelDir * 40, crestZ, t);
  assert.ok(beyond.height > 0.4, `swell row continues beyond the shoulder end (${beyond.height.toFixed(2)})`);
  assert.ok(beyond.height < peak.height * 0.6, "swell row stays lower than the rideable wall");
  assert.equal(beyond.foam, 0, "no foam outside the breaking section");
  assert.equal(beyond.face, 0, "no rideable face outside the wall");
  assert.equal(beyond.steepness, 0, "swell row is not a steep face");
  assert.equal(beyond.broken, 0, "swell row is unbroken");

  // Behind the peak on the opposite side: the row continues the same way.
  const behind = sampleWave(w, w.peakX - w.peelDir * 45, crestZ, t);
  assert.ok(behind.height > 0.4, `swell row continues behind the peak (${behind.height.toFixed(2)})`);
  assert.equal(behind.foam, 0);
  assert.equal(behind.face, 0);

  // Same rhythm: the row rides the same crest line as the breaking section,
  // decaying away from it exactly like a travelling swell.
  const offCrest = sampleWave(w, wallEnd + w.peelDir * 40, crestZ + 18, t);
  assert.ok(offCrest.height < beyond.height * 0.5, "swell row is confined to the crest line band");

  // Before breaking: the whole crest line already rises as an unbroken swell row.
  const tForm = w.breakStart - 2;
  const preBeyond = sampleWave(w, wallEnd + w.peelDir * 40, waveCrestZ(w, tForm), tForm);
  assert.ok(preBeyond.height > 0.2, `swell row forms ahead of breaking (${preBeyond.height.toFixed(2)})`);
  assert.equal(preBeyond.foam, 0);
});

test("schedule rhythm audit: live WaveField matches generateWaves over 10 minutes", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const seeds = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];
  const windowSeconds = 600;
  for (const seed of seeds) {
    const generated = generateWaves(params, rngFromSeed(seed), 500, 20, seed).filter(
      (w) => w.arrival < windowSeconds,
    );
    const live = liveSchedule(new WaveField(params, seed), windowSeconds);
    const fields = (w) => [w.id, w.arrival, w.setIndex, w.setSize, w.quality];
    assert.deepEqual(live.map(fields), generated.map(fields), `${seed} live matches generator`);
    const liveMetrics = auditSchedule(live, params, windowSeconds);
    assert.deepEqual(auditSchedule(generated, params, windowSeconds), liveMetrics);
    assert.deepEqual(scheduleFeelIssues(liveMetrics, params), [], `${seed} feel`);
  }
});

test("set/lull feel: sets read as groups with bounded quiet spells and a middle peak", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const seeds = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];
  const windowSeconds = 600;
  const bySeed = seeds.map((seed) => {
    const waves = generateWaves(params, rngFromSeed(seed), 500, 20, seed).filter(
      (w) => w.arrival < windowSeconds,
    );
    return { waves, metrics: auditSchedule(waves, params, windowSeconds) };
  });
  const audits = bySeed.map((r) => r.metrics);
  const avg = (f) => audits.reduce((s, m) => s + f(m), 0) / audits.length;
  assert.ok(Math.min(...audits.map((m) => m.separation)) > 0, "every lull exceeds every in-set gap");
  assert.ok(Math.min(...audits.map((m) => m.contrast)) >= 2, "lulls read at least twice the in-set gap");
  assert.ok(Math.max(...audits.map((m) => m.longestLull)) <= params.lullMax + 1e-9);
  assert.ok(Math.min(...audits.map((m) => m.lullStd)) > 0, "lulls vary rather than ticking metronomically");
  assert.ok(avg((m) => m.wavesPerMinute) > 3.2 && avg((m) => m.wavesPerMinute) < 4.2);
  assert.ok(avg((m) => m.lullMean) >= 28 && avg((m) => m.lullMean) <= 37);
  assert.ok(Math.abs(avg((m) => m.wavesPerMinute) - expectedWavesPerMinute(params)) < 0.5);

  // Position in set: middle waves are the tallest on average (first/last smaller).
  const byPosition = { first: [], middle: [], last: [] };
  for (const { waves } of bySeed) {
    for (const w of waves) {
      const bucket =
        w.indexInSet === 0 ? "first" : w.indexInSet === w.setSize - 1 ? "last" : "middle";
      byPosition[bucket].push(w.height);
    }
  }
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  assert.ok(mean(byPosition.middle) > mean(byPosition.first) + 0.1, "middle waves bigger than first");
  assert.ok(mean(byPosition.middle) > mean(byPosition.last) + 0.1, "middle waves bigger than last");
});

test("good wave share tracks tuning and leaves other draws untouched", () => {
  const base = cloneParams(DEFAULT_PARAMS);
  const shares = [0, 0.35, 1];
  const draws = shares.map((g) => {
    const p = cloneParams(base);
    p.goodWaveShare = g;
    return generateWaves(p, rngFromSeed("share"), 10000, 0);
  });
  for (let i = 0; i < shares.length; i++) {
    const g = shares[i];
    const p = cloneParams(base);
    p.goodWaveShare = g;
    const m = auditSchedule(draws[i], p);
    const expected = qualityShares(g);
    if (g === 0 || g === 1) assert.equal(m.goodShare, g);
    else assert.ok(Math.abs(m.goodShare - g) < 0.02, `good share ${m.goodShare}`);
    assert.ok(Math.abs(m.peelDefinedGoodShare - g) < 0.02, `peel-defined good share ${m.peelDefinedGoodShare}`);
    assert.ok(Math.abs(m.exceptionalShare - expected.exceptional) < 0.02);
    assert.ok(Math.abs(m.closeoutShare - expected.closeout) < 0.02);
    assert.deepEqual(scheduleFeelIssues(m, p), [], `feel at goodWaveShare ${g}`);
  }
  // Changing only goodWaveShare must not perturb scheduling or the
  // quality-independent draws (geometry bands intentionally follow quality).
  for (let i = 0; i < draws[0].length; i++) {
    const a = draws[0][i];
    for (const w of [draws[1][i], draws[2][i]]) {
      for (const key of [
        "id", "arrival", "period", "height", "peakX", "setIndex", "indexInSet", "setSize",
      ]) {
        assert.equal(w[key], a[key], `${key} unchanged at wave ${i}`);
      }
    }
  }
  // Live retune applies immediately at both ends of the range.
  const field = new WaveField(base, "live-share");
  for (const g of [0, 1]) {
    const tuned = cloneParams(base);
    tuned.goodWaveShare = g;
    field.setParams(tuned);
    const m = auditSchedule(liveSchedule(field, 600), tuned, 600);
    assert.equal(m.goodShare, g, `live good share ${g}`);
    assert.ok(m.setSizeMin >= tuned.wavesPerSetMin && m.setSizeMax <= tuned.wavesPerSetMax);
    assert.ok(m.gapMin >= tuned.waveGapMin - 1e-9 && m.gapMax <= tuned.waveGapMax + 1e-9);
    assert.ok(m.lullMin >= tuned.lullMin - 1e-9 && m.lullMax <= tuned.lullMax + 1e-9);
  }
});

test("schedule audit catches degenerate rhythm and handles empty schedules", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const empty = auditSchedule([], params, 600);
  assert.equal(empty.waveCount, 0);
  assert.equal(empty.wavesPerMinute, 0);
  assert.ok(Number.isFinite(empty.separation));
  assert.deepEqual(scheduleFeelIssues(empty, params), ["no waves in schedule"]);

  // In-set gaps longer than lulls: the set boundary no longer reads.
  const arrivals = [20, 60, 100, 120, 160, 200];
  const bad = arrivals.map((arrival, i) =>
    makeWave({
      id: `bad-${i}`,
      arrival,
      setIndex: Math.floor(i / 3),
      indexInSet: i % 3,
      setSize: 3,
    }),
  );
  const m = auditSchedule(bad, params);
  assert.equal(m.separation, -20);
  const issues = scheduleFeelIssues(m, params);
  assert.ok(issues.includes("lulls overlap in-set gaps"));
  assert.ok(issues.includes("in-set gap outside configured range"));

  // Quality-share drift is enforced once the sample is large enough.
  const allGood = Array.from({ length: 300 }, (_, i) =>
    makeWave({ id: `good-${i}`, arrival: 20 + i * 11, quality: "good" }),
  );
  assert.ok(
    scheduleFeelIssues(auditSchedule(allGood, params), params).includes(
      "good wave share drifted from target",
    ),
  );
});
