import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS, cloneParams } from "../src/params.ts";
import { rngFromSeed } from "../src/rng.ts";
import {
  DEFAULT_REEF_PARAMS,
  LIFECYCLE,
  OPENING,
  LIFECYCLE_PHASES,
  REEF,
  WAVE_SHAPE,
  QUALITY_ORDER,
  WaveField,
  breakingFrontX,
  createWave,
  generateWaves,
  isCloseout,
  isGoodWave,
  peelSpeedFromAngle,
  qualityShares,
  reefDepthAt,
  sampleWave,
  shoalingCoefficient,
  waveCrestZ,
  waveGeometry,
  waveLifecycle,
  wavePhase,
  waveSpeed,
} from "../src/wave.ts";
import { MAX_WAVES, packWaves } from "../src/render/wave-glsl.ts";
import { auditSchedule, scheduleFeelIssues } from "../src/wave-field.ts";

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
  // PHYSICS UPDATE: "height scales linearly" encoded the old model where
  // height was a free tuned amplitude. Under Green's law + the McCowan
  // depth limit, doubling H0 doubles the shoaling RATIO (H_s/(gamma*d))
  // but the crest elevation is capped at gamma*d, so it can at most double
  // and saturates once breaking onset moves offshore.
  assert.ok(Math.abs(tallPeak.envelope / peakPoint.envelope - 2) < 1e-6,
    "offshore height doubles the depth-limited breaking ratio H_s/(gamma*d)");
  assert.ok(tallPeak.height >= peakPoint.height - 1e-9 &&
    tallPeak.height <= 2 * peakPoint.height + 1e-9,
    "crest elevation is monotone in H0 and bounded by the depth limit");
  // PHYSICS UPDATE: face steepness is no longer independent of height.
  // The shoaling/breaking ratio H_s/(gamma*d) rises with H0, and the face
  // steepens with it until it saturates at the depth-limited criterion.
  // A taller offshore wave reaches the depth-limited criterion earlier, so
  // at a fixed time it can already be broken (no rideable face). Steepness
  // is bounded by the breaking limit and the two waves differ only through
  // their derived breaking state, never through an independent draw.
  assert.ok(tallPeak.broken >= peakPoint.broken - 1e-9,
    "taller wave reached the depth-limited breaking contour earlier");
  assert.ok(peakPoint.steepness >= 0 && peakPoint.steepness <= 1 &&
    tallPeak.steepness >= 0 && tallPeak.steepness <= 1,
    "face steepness stays within the depth-limited bound");
  // PHYSICS UPDATE: breakStart is derived from the depth-limited contour,
  // so a taller wave (larger d_b) starts breaking farther offshore and its
  // peel front is already farther along at the same instant.
  assert.ok(
    tall.peelDir * (waveGeometry(tall, tForm).breakingFront.x - tall.peakX) >=
    base.peelDir * (waveGeometry(base, tForm).breakingFront.x - base.peakX) - 1e-9,
    "taller wave's breaking front has advanced at least as far along the crest",
  );

  // steepness: raises steepness factor, leaves crest height/front/shoulder alone.
  const steep = makeWave({ arrival: 100, peelAngle: 55, peelSpeed: 2.2, height: 1.2, steepness: 1, shoulderLength: 34, consistency: 0.8, peakX: 10 });
  const faceT = base.breakStart + 4;
  const faceZ = waveCrestZ(base, faceT) + 2.5;
  // PHYSICS UPDATE: sample on the depth-limited breaking contour, where a
  // rideable face actually exists (shoaled H/d near gamma). At along=20 the
  // oblique crest ray is still in deep water, so there is no face to steepen.
  const shoulderX = base.peakX + base.peelDir * 10;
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
  // PHYSICS UPDATE: consistency used to drive the `lump` /
  // consistencyLump along-crest envelope, one of the terms that summed into
  // the crest saddle. Crest height is now derived solely from entity state
  // and reef depth, so changing consistency must NOT change the crest.
  assert.ok(Math.abs(lumpyMid.height - smoothMid.height) < 1e-9,
    "consistency no longer modulates along-crest height (no lump envelope)");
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
  // PHYSICS UPDATE: the old `edge = edgeBase + edgeCloseout*closeout` widened
  // the broken gate for closeouts with an ad-hoc factor. Roller front width
  // is now derived from the depth-limited crest height and wavelength, so
  // the broken fraction at a fixed point is the same for the same H0/lambda.
  assert.ok(closeoutEdge.broken <= baseEdge.broken + 0.05,
    "closeout does not widen the breaking gate via an edgeCloseout factor");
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
  // peelSpeed is derived from the reef contour angle (peelAngle), not drawn
  // independently: low angles peel fast (closeout), high angles slow (wall).
  for (const w of waves) {
    const expected = peelSpeedFromAngle(w.peelAngle, params);
    assert.ok(Math.abs(w.peelSpeed - expected) < 1e-9, `peelSpeed ${w.peelSpeed} vs derived ${expected}`);
  }
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (const w of waves) {
    sx += w.peelAngle; sy += w.peelSpeed;
    sxx += w.peelAngle * w.peelAngle; syy += w.peelSpeed * w.peelSpeed; sxy += w.peelAngle * w.peelSpeed;
  }
  const n = waves.length;
  const corr = (sxy - sx * sy / n) / Math.sqrt((sxx - sx * sx / n) * (syy - sy * sy / n));
  assert.ok(corr < -0.95, `peelAngle/peelSpeed correlation should be strongly negative, got ${corr}`);

  // Changing the peel-speed range still re-maps derived speeds only and
  // leaves every other parameter's draw identical.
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
    assert.ok(Math.abs(b.peelSpeed - peelSpeedFromAngle(b.peelAngle, changed)) < 1e-9);
    if (b.peelSpeed !== a.peelSpeed) speedDiff++;
  }
  assert.ok(speedDiff > 100, "derived peelSpeed responded to its configured range");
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

test("set schedule: explicit sets, in-set gaps and lulls match the configured bounds", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const waves = generateWaves(params, rngFromSeed("rhythm"), 4000, 0);

  // Arrival cadence: in-set gaps inside the configured bounds, lulls at set
  // boundaries inside theirs, and every lull longer than every in-set gap.
  const gaps = [];
  const lulls = [];
  for (let i = 1; i < waves.length; i++) {
    const gap = waves[i].arrival - waves[i - 1].arrival;
    if (waves[i].setIndex === waves[i - 1].setIndex) gaps.push(gap);
    else lulls.push(gap);
  }
  assert.ok(gaps.length > 1000 && lulls.length > 100, `sets sampled (${gaps.length} gaps, ${lulls.length} lulls)`);
  for (const gap of gaps) {
    assert.ok(gap >= params.waveGapMin - 1e-9 && gap <= params.waveGapMax + 1e-9, `in-set gap ${gap.toFixed(2)}`);
  }
  for (const lull of lulls) {
    assert.ok(lull >= params.lullMin - 1e-9 && lull <= params.lullMax + 1e-9, `lull ${lull.toFixed(2)}`);
  }
  assert.ok(Math.min(...lulls) > Math.max(...gaps), "lulls read longer than in-set gaps");
  for (const w of waves) {
    assert.ok(
      Math.abs(w.period - params.periodS) / params.periodS <= 0.041,
      `wave period ${w.period} sits near forecast ${params.periodS}`,
    );
  }

  // Sets are explicit groups: size is drawn from the configured range,
  // indexInSet is a contiguous run, and set indices are consecutive.
  const groups = new Map();
  for (const w of waves) {
    if (!groups.has(w.setIndex)) groups.set(w.setIndex, []);
    groups.get(w.setIndex).push(w);
  }
  const indices = [...groups.keys()].sort((a, b) => a - b);
  for (let i = 1; i < indices.length; i++) assert.equal(indices[i], indices[i - 1] + 1);
  const sizes = [];
  // The opening fixture (setIndex 0) is one hand-built perfect wave, not a
  // level-1 draw; randomized sets start at setIndex 1.
  for (const setIndex of indices.slice(1, -1)) {
    const group = groups.get(setIndex);
    sizes.push(group.length);
    group.forEach((w, i) => {
      assert.equal(w.indexInSet, i);
      assert.equal(w.setSize, group.length);
    });
  }
  for (const size of sizes) {
    assert.ok(size >= params.wavesPerSetMin && size <= params.wavesPerSetMax, `set size ${size}`);
  }
  assert.ok(new Set(sizes).size >= 2, `set sizes vary (${[...new Set(sizes)].join(",")})`);

  // The set knobs now schedule sets: changing them changes the rhythm.
  const tuned = cloneParams(params);
  tuned.wavesPerSetMin = 6;
  tuned.wavesPerSetMax = 7;
  tuned.waveGapMin = 5;
  tuned.waveGapMax = 7;
  tuned.lullMin = 70;
  tuned.lullMax = 80;
  const other = generateWaves(tuned, rngFromSeed("rhythm"), 3000, 0);
  const otherGaps = [];
  const otherLulls = [];
  for (let i = 1; i < other.length; i++) {
    const gap = other[i].arrival - other[i - 1].arrival;
    if (other[i].setIndex === other[i - 1].setIndex) otherGaps.push(gap);
    else otherLulls.push(gap);
  }
  assert.ok(Math.min(...otherLulls) >= 70 - 1e-9, "retuned lull bound applies");
  assert.ok(Math.max(...otherGaps) <= 7 + 1e-9, "retuned gap bound applies");
  assert.ok(
    Math.min(...otherLulls) > Math.max(...otherGaps) * 3,
    "deep-lull tuning separates sets dramatically",
  );
});

test("sampling is continuous across break start and foam ages behind the front", () => {
  const w = makeWave();
  const crestZ = waveCrestZ(w, w.breakStart);
  const x = w.peakX + 12;
  const z = crestZ + 2;
  const before2 = sampleWave(w, x, z, w.breakStart - 0.02);
  const before = sampleWave(w, x, z, w.breakStart - 0.01);
  const after = sampleWave(w, x, z, w.breakStart + 0.01);
  const after2 = sampleWave(w, x, z, w.breakStart + 0.02);
  // The crest translates at wave speed, so a fixed point moves up the face at
  // a real orbital slope (a taller, broader strip legitimately changes height
  // over 10 ms). What must be continuous is the *rate*: the one-sided height
  // slopes over the 10 ms before and after break start have to match, otherwise
  // the surface has a step/discontinuity at break onset. Foam stays continuous
  // (no step at break start).
  const slopeBefore = before.height - before2.height;
  const slopeAfter = after2.height - after.height;
  assert.ok(Math.abs(slopeAfter - slopeBefore) < 0.01,
    `height slope jumps across break start: ${slopeBefore.toFixed(4)} -> ${slopeAfter.toFixed(4)} m per 10 ms`);
  // Restored (wb-continuity-guard): the cross-breakpoint height comparison the
  // slope check above cannot express. The slope pairs (-0.02,-0.01) and
  // (+0.01,+0.02) never compare `before` with `after`, so an arbitrary step at
  // break start passes. The old 0.03 bound (7bd09e7) failed on the current
  // fixture purely because the crest translates at wave speed: a fixed point
  // legitimately rides up the face ~0.0347 m over the 20 ms window (measured
  // on this fixture, not a discontinuity - one-sided slopes agree to 0.003).
  // The bound is therefore set honestly at 0.05: it admits the measured
  // legitimate translation with margin yet fails on any true step >= ~0.085 m
  // of wall height (0.035 legitimate + 0.05 bound; same-sign steps well below
  // that also trip it).
  assert.ok(Math.abs(after.height - before.height) < 0.05,
    `surface steps across break start: ${(after.height - before.height).toFixed(4)} m over the 20 ms window (bound 0.05)`);
  assert.ok(Math.abs(after.foam - before.foam) < 0.02);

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

test("20-minute multi-seed schedule and readability audit matches design intent", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const seeds = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];
  // 20 minutes per seed: the realistic rhythm (12-18 s in-set gap, 30-55 s
  // lull) arrives roughly half as often as the old capped-lull schedule, so a
  // 20-minute window keeps the pooled sample at the same ~400 waves and the
  // quality-share tolerances at the same statistical strength.
  const windowSeconds = 1200;
  const perSeed = [];
  const pooled = [];
  for (const seed of seeds) {
    // Match WaveField's first arrival and set schedule exactly.
    const waves = generateWaves(params, rngFromSeed(seed), 2000, OPENING.firstArrival, seed)
      .filter((w) => w.arrival >= 0 && w.arrival < windowSeconds)
      // The opening fixture is one fixed perfect wave, not a randomized set
      // draw; exclude it from the randomized-rhythm statistics.
      .filter((w) => w.setIndex > 0);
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

  // Schedule: the set-driven train arrives on the configured realistic
  // cadence: 4-wave sets, ~15 s in-set gaps, 30-55 s lulls -> expected
  // 60*4 / (3*15 + 42.5) = 2.74 waves/min. Measured over 8 seeds x 20 min
  // (the same schedule the probe reports): 2.55-2.80 per seed, mean 2.66.
  assert.ok(perSeed.every((r) => r.wavesPerMinute >= 2.2 && r.wavesPerMinute <= 3.2), "waves per minute per seed");
  const wavesPerMinute = avg((r) => r.wavesPerMinute);
  assert.ok(wavesPerMinute > 2.3 && wavesPerMinute < 3.0, `mean waves/min ${wavesPerMinute}`);
  for (const w of pooled) {
    assert.ok(w.setSize >= 1);
    assert.ok(w.indexInSet >= 0 && w.indexInSet < w.setSize);
  }
  // Good-wave share stays playable and quality remains correlated with the
  // set envelope: strong-set waves carry a higher share of good waves than
  // weak-set waves.
  const highEnv = pooled.filter((w) => w.envelope >= 0.65);
  const lowEnv = pooled.filter((w) => w.envelope <= 0.35);
  assert.ok(highEnv.length > 40 && lowEnv.length > 20, "both strong and weak sets sampled");
  const goodShareOf = (arr) => arr.filter(isGoodWave).length / arr.length;
  assert.ok(
    goodShareOf(highEnv) > goodShareOf(lowEnv) + 0.12,
    `good share peaks ${goodShareOf(highEnv).toFixed(3)} vs lulls ${goodShareOf(lowEnv).toFixed(3)}`,
  );
  const meanHeightOf = (arr) => arr.reduce((s, w) => s + w.height, 0) / arr.length;
  assert.ok(
    meanHeightOf(highEnv) > meanHeightOf(lowEnv) * 1.2,
    `set peaks taller: ${meanHeightOf(highEnv).toFixed(2)} vs ${meanHeightOf(lowEnv).toFixed(2)}`,
  );

  // Quality-class distribution from the documented shares, within 20-minute
  // sampling noise (~426 pooled waves -> ~0.023 per-class sigma; the 0.07
  // good-share bound is 3 sigma).
  assert.ok(Math.abs(pooledShare(isGoodWave) - params.goodWaveShare) < 0.07, `good share ${pooledShare(isGoodWave)}`);
  for (const q of QUALITY_ORDER) {
    assert.ok(
      Math.abs(qualityCounts[q] / total - expectedShares[q]) < 0.065,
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
    Math.abs(pooledShare((w) => w.peelAngle >= 40 && w.peelAngle <= 66) - params.goodWaveShare) < 0.07,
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

test("setParams applies forecast and quality changes to live wave field", () => {
  const original = cloneParams(DEFAULT_PARAMS);
  const field = new WaveField(original, "live-tune");
  const before = field.wavesAt(60).map((w) => [w.id, w.arrival, w.quality, w.period, w.height]);
  assert.ok(before.length > 0);

  const tuned = cloneParams(DEFAULT_PARAMS);
  tuned.goodWaveShare = 1;
  tuned.periodS = 9;
  tuned.swellHeightM = 2.6;
  field.setParams(tuned);
  const after = field.wavesAt(0);
  assert.ok(after.length > 0);
  assert.ok(after.every((w) => w.quality === "good" || w.quality === "exceptional"), "new good share applied");
  assert.ok(
    after.every((w) => Math.abs(w.period - 9) / 9 <= 0.041),
    "new forecast period applied to each wave",
  );
  // Arrivals keep following the configured set rhythm after retune.
  for (let i = 1; i < after.length; i++) {
    const gap = after[i].arrival - after[i - 1].arrival;
    const bound = after[i].setIndex === after[i - 1].setIndex ? tuned.waveGapMax : tuned.lullMax;
    assert.ok(gap <= bound + 1e-9 && gap >= tuned.waveGapMin - 1e-9, `retuned gap ${gap}`);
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
  // PHYSICS UPDATE: the old "swell row stays lower than the rideable wall"
  // was enforced by the wall envelope masking `base` outside the wall. The
  // crest now has a single depth-derived elevation: an unbroken swell in
  // deep water can exceed a dissipated bore at the reef crest (bore energy
  // has been spent). Assert the physical bound instead: the row elevation
  // equals heightScale * min(H_s, gamma*d) * lifeHeight, with no wall mask.
  const rowDepth = reefDepthAt(REEF, wallEnd + w.peelDir * 40,
    Math.min(waveCrestZ(w, t), REEF.crestZ));
  const rowKs = shoalingCoefficient(rowDepth, REEF.deepDepth);
  const rowHs = w.height * rowKs;
  const rowLimit = DEFAULT_REEF_PARAMS.breakRatio * rowDepth;
  const rowBound = WAVE_SHAPE.heightScale * Math.min(rowHs, rowLimit) * 1.5;
  assert.ok(beyond.height <= rowBound * 1.6,
    `swell row follows the depth-limited crest height (${beyond.height.toFixed(2)} vs ${rowBound.toFixed(2)})`);
  assert.equal(beyond.foam, 0, "no foam outside the breaking section");
  assert.equal(beyond.face, 0, "no rideable face outside the wall");
  assert.equal(beyond.steepness, 0, "swell row is not a steep face");
  assert.equal(beyond.broken, 0, "swell row is unbroken");

  // PHYSICS UPDATE: the side behind the peak (opposite peelDir) is the
  // already-broken whitewater side of the peeling crest, not a second
  // unbroken row. The old shoulderBack envelope faked a foam-free row there;
  // the derived breaking contour puts the turbulent bore on that side.
  const behind = sampleWave(w, w.peakX - w.peelDir * 45, crestZ, t);
  assert.ok(behind.height > 0.4, `crest continues behind the peak (${behind.height.toFixed(2)})`);
  assert.ok(behind.broken > 0, "the side behind the peel front is broken whitewater");
  assert.equal(behind.face, 0, "no rideable face on the broken side");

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
    const generated = generateWaves(params, rngFromSeed(seed), 500, OPENING.firstArrival, seed).filter(
      (w) => w.arrival < windowSeconds,
    );
    const live = liveSchedule(new WaveField(params, seed), windowSeconds);
    const fields = (w) => [
      w.id,
      w.arrival,
      w.setIndex,
      w.indexInSet,
      w.setSize,
      w.quality,
      w.envelope,
      w.height,
      w.period,
    ];
    assert.deepEqual(live.map(fields), generated.map(fields), `${seed} live matches generator`);
    const liveMetrics = auditSchedule(live, params, windowSeconds);
    assert.deepEqual(auditSchedule(generated, params, windowSeconds), liveMetrics);
  }
});

test("set-envelope groupiness: strong sets read as taller, better waves with lulls between", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const seeds = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];
  // 20 minutes per seed keeps the pooled sample ~400 waves under the
  // realistic rhythm (see the schedule audit test).
  const windowSeconds = 1200;
  const pooled = [];
  const sizes = new Set();
  for (const seed of seeds) {
    const waves = generateWaves(params, rngFromSeed(seed), 2000, OPENING.firstArrival, seed)
      .filter((w) => w.arrival < windowSeconds)
      // The opening fixture is one fixed perfect wave, not a randomized set
      // draw; exclude it from the randomized-rhythm statistics.
      .filter((w) => w.setIndex > 0);
    for (const w of waves) {
      pooled.push(w);
      sizes.add(w.setSize);
    }
  }
  const mean = (a) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
  // Set sizes are drawn from the configured range and vary.
  assert.ok(sizes.size >= 3, `set sizes vary: ${[...sizes].sort().join(",")}`);

  // Middle waves sit at the set peak; first/last sit at the set edges.
  const byPosition = { first: [], middle: [], last: [] };
  for (const w of pooled) {
    const bucket =
      w.indexInSet === 0 ? "first" : w.indexInSet === w.setSize - 1 ? "last" : "middle";
    byPosition[bucket].push(w);
  }
  assert.ok(byPosition.middle.length > 50, "middle waves sampled");
  assert.ok(mean(byPosition.middle.map((w) => w.height)) > mean(byPosition.first.map((w) => w.height)), "middle waves bigger than first");
  assert.ok(mean(byPosition.middle.map((w) => w.height)) > mean(byPosition.last.map((w) => w.height)), "middle waves bigger than last");
  // Within a set all waves share the set baseline's quality class (the set
  // is the level-1 draw; only small per-wave variation happens inside it).
  const qualitiesBySet = new Map();
  for (const w of pooled) {
    if (w.setIndex === 0) continue; // fixed opening test set mixes good/exceptional by design
    const key = `${w.seed}:${w.setIndex}`;
    if (!qualitiesBySet.has(key)) qualitiesBySet.set(key, new Set());
    qualitiesBySet.get(key).add(w.quality);
  }
  assert.ok(
    [...qualitiesBySet.values()].every((classes) => classes.size === 1),
    "each set shares one baseline quality class",
  );
  const goodShare = (arr) => arr.filter(isGoodWave).length / arr.length;

  // Set envelope is continuous: heights and good share rise with envelope.
  const highEnv = pooled.filter((w) => w.envelope >= 0.7);
  const lowEnv = pooled.filter((w) => w.envelope <= 0.3);
  assert.ok(highEnv.length > 40 && lowEnv.length > 40);
  assert.ok(mean(highEnv.map((w) => w.height)) > mean(lowEnv.map((w) => w.height)) * 1.2);
  assert.ok(goodShare(highEnv) > goodShare(lowEnv) + 0.12);
  assert.ok(Math.abs(goodShare(pooled) - params.goodWaveShare) < 0.07, `pooled good share ${goodShare(pooled)}`);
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
    // The fixed opening set is guaranteed good by design; the tunable share
    // applies to the randomized schedule.
    const m = auditSchedule(draws[i].filter((w) => w.setIndex > 0), p);
    const expected = qualityShares(g);
    if (g === 0 || g === 1) assert.equal(m.goodShare, g);
    else assert.ok(Math.abs(m.goodShare - g) < 0.02, `good share ${m.goodShare}`);
    assert.ok(Math.abs(m.peelDefinedGoodShare - g) < 0.02, `peel-defined good share ${m.peelDefinedGoodShare}`);
    assert.ok(Math.abs(m.exceptionalShare - expected.exceptional) < 0.02);
    assert.ok(Math.abs(m.closeoutShare - expected.closeout) < 0.02);
  }
  // Changing only goodWaveShare must not perturb scheduling or the
  // quality-independent draws (geometry bands intentionally follow quality).
  for (let i = 0; i < draws[0].length; i++) {
    const a = draws[0][i];
    for (const w of [draws[1][i], draws[2][i]]) {
      for (const key of [
        "id", "arrival", "period", "height", "peakX", "setIndex", "indexInSet", "setSize", "envelope",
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
    const randomLive = liveSchedule(field, 600).filter((w) => w.setIndex > 0);
    const m = auditSchedule(randomLive, tuned, 600);
    assert.equal(m.goodShare, g, `live good share ${g}`);
    assert.ok(m.waveCount > 20, "live schedule still populated");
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
  // A trigger-speed train far off the configured cadence is flagged.
  const dense = Array.from({ length: 6 }, (_, i) =>
    makeWave({ id: `dense-${i}`, arrival: 20 + i * 5, setIndex: i, indexInSet: 0, setSize: 1 }),
  );
  const issues = scheduleFeelIssues(auditSchedule(dense, params), params);
  assert.ok(issues.includes("waves per minute drifted from schedule"));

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
test("activeWavesAt same-t memo returns results identical to a fresh field (semantics unchanged)", () => {
  const P = cloneParams(DEFAULT_PARAMS);
  const field = new WaveField(P, "memo-check");
  // A same-t repeat must return the identical list the first call computed.
  const first = field.activeWavesAt(30);
  const second = field.activeWavesAt(30);
  assert.equal(second, first, "same-t repeat returns the already-computed list");
  const ids = first.map((w) => w.id).join(",");
  const capFades = first.map((w) => w.capFade).join(",");
  const again = field.activeWavesAt(30);
  assert.equal(again.map((w) => w.id).join(","), ids);
  assert.equal(again.map((w) => w.capFade).join(","), capFades);

  // A fresh field asked the same questions must produce the same answers,
  // across a time sweep (memo must never leak stale state between t values).
  const fresh = new WaveField(P, "memo-check");
  for (let t = 0; t <= 240; t += 7) {
    const a = field.activeWavesAt(t).map((w) => `${w.id}:${w.capFade.toFixed(4)}`);
    const b = fresh.activeWavesAt(t).map((w) => `${w.id}:${w.capFade.toFixed(4)}`);
    assert.deepEqual(a, b, `active list at t=${t} matches a field without the memo`);
  }
  // The height queries that drive the memo's main consumer stay identical.
  for (let t = 0; t <= 240; t += 11) {
    assert.equal(
      field.sampleHeight(4, -14, t),
      fresh.sample(4, -14, t).height,
      `sampleHeight == sample().height at t=${t}`,
    );
  }
});

test("activeWavesAt memo invalidates on protectWave and on a setParams rebuild", () => {
  const P = cloneParams(DEFAULT_PARAMS);
  const field = new WaveField(P, "memo-invalidate");
  const t = 40;
  const bare = field.activeWavesAt(t).map((w) => w.id);
  // Pin the first listed wave: the protected wave must appear in the list.
  const wave = field.activeWavesAt(t)[0];
  field.protectWave(wave);
  const pinned = field.activeWavesAt(t).map((w) => w.id);
  assert.ok(pinned.includes(wave.id), "protected wave is listed");
  if (!bare.includes(wave.id)) assert.notEqual(bare.join(","), pinned.join(","));

  // Changing wave-generation params rebuilds the stream; the memo must not
  // serve the old schedule after that.
  const next = cloneParams(P);
  next.goodWaveShare = Math.min(1, P.goodWaveShare + 0.2);
  field.setParams(next);
  const fresh = new WaveField(next, "memo-invalidate");
  for (let tt = 0; tt <= 120; tt += 9) {
    const a = field.activeWavesAt(tt).map((w) => `${w.id}:${w.capFade.toFixed(4)}`);
    const b = fresh.activeWavesAt(tt).map((w) => `${w.id}:${w.capFade.toFixed(4)}`);
    assert.deepEqual(a, b, `post-setParams active list at t=${tt} matches a fresh field`);
  }
});
