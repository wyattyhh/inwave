import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { rngFromSeed } from "../src/rng.ts";
import {
  generateWaves, peelSpeed, waveSpeed, isGoodWave, isCloseout,
  sampleWave, peelFrontX, WaveField, BREAK_LEAD,
} from "../src/wave-field.ts";

test("peel speed follows c / sin(alpha); closeouts peel fastest", () => {
  const base = { arrival: 100, height: 1.2, period: 12, peakX: 0, setIndex: 0, indexInSet: 0, setSize: 4 };
  const good = { ...base, peelAngle: 55 };
  const closeout = { ...base, peelAngle: 5 };
  const expected = waveSpeed(good) / Math.sin((55 * Math.PI) / 180);
  assert.ok(Math.abs(peelSpeed(good) - expected) < 1e-9);
  assert.ok(peelSpeed(closeout) > peelSpeed(good) * 4);
});

test("generated quality distribution matches goodWaveShare", () => {
  const waves = generateWaves(DEFAULT_PARAMS, rngFromSeed("dist"), 10000, 0);
  const good = waves.filter(isGoodWave).length / waves.length;
  assert.ok(Math.abs(good - DEFAULT_PARAMS.goodWaveShare) < 0.02, `good share ${good}`);
  const closeouts = waves.filter(isCloseout).length / waves.length;
  assert.ok(closeouts > 0.15 && closeouts < 0.35, `closeout share ${closeouts}`);
});

test("set rhythm: gaps inside sets shorter than lulls", () => {
  const waves = generateWaves(DEFAULT_PARAMS, rngFromSeed("rhythm"), 2000, 0);
  let inSet = [];
  let lulls = [];
  for (let i = 1; i < waves.length; i++) {
    const gap = waves[i].arrival - waves[i - 1].arrival;
    if (waves[i].setIndex === waves[i - 1].setIndex) inSet.push(gap);
    else lulls.push(gap);
  }
  const avg = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  assert.ok(avg(inSet) >= DEFAULT_PARAMS.waveGapMin && avg(inSet) <= DEFAULT_PARAMS.waveGapMax);
  assert.ok(avg(lulls) > avg(inSet) + DEFAULT_PARAMS.lullMin * 0.8);
  for (const w of waves) {
    assert.ok(w.setSize >= DEFAULT_PARAMS.wavesPerSetMin && w.setSize <= DEFAULT_PARAMS.wavesPerSetMax);
  }
});

test("sample: face ahead of peel front, foam behind it", () => {
  const w = { arrival: 100, height: 1.4, period: 12, peelAngle: 55, peakX: 0, setIndex: 0, indexInSet: 1, setSize: 4 };
  const t = 100 - BREAK_LEAD + 4; // breaking for 4s, crest near lineup
  const front = peelFrontX(w, t, 1);
  assert.ok(front > 10, `front ${front}`);
  const crestZAt = waveSpeed(w) * (t - w.arrival);
  const shoulder = sampleWave(w, front + 25, crestZAt + 3, t, 1);
  const broken = sampleWave(w, front - 25, crestZAt + 3, t, 1);
  assert.ok(shoulder.face > 0.3, `shoulder face ${shoulder.face}`);
  assert.ok(shoulder.foam < 0.1, `shoulder foam ${shoulder.foam}`);
  assert.ok(broken.foam > shoulder.foam, `broken foam ${broken.foam}`);
  assert.ok(broken.height < shoulder.height, "broken section collapses");
});

test("closeout shoulder is short, good wave shoulder is long", () => {
  const mk = (peelAngle) => ({ arrival: 100, height: 1.4, period: 12, peelAngle, peakX: 0, setIndex: 0, indexInSet: 1, setSize: 4 });
  const t = 100 - BREAK_LEAD; // breaking just starting at the peak
  const crestZAt = waveSpeed(mk(55)) * (t - 100);
  const far = 70;
  const good = sampleWave(mk(55), far, crestZAt + 3, t, 1);
  const closeout = sampleWave(mk(5), far, crestZAt + 3, t, 1);
  assert.ok(good.face > closeout.face * 2, `good ${good.face} vs closeout ${closeout.face}`);
});

test("WaveField is deterministic per seed and stays populated", () => {
  const a = new WaveField(DEFAULT_PARAMS, "seed-1");
  const b = new WaveField(DEFAULT_PARAMS, "seed-1");
  const wa = a.wavesAt(0).map((w) => [w.arrival, w.peelAngle]);
  const wb = b.wavesAt(0).map((w) => [w.arrival, w.peelAngle]);
  assert.deepEqual(wa, wb);
  const later = a.wavesAt(3600);
  assert.ok(later.length > 0);
  assert.ok(later.some((w) => w.arrival > 3600));
  const s = a.sample(0, 0, 3600);
  assert.ok(Number.isFinite(s.height));
});

test("sampling is continuous across break start", () => {
  const w = { arrival: 100, height: 1.4, period: 12, peelAngle: 55, peakX: 0, setIndex: 0, indexInSet: 1, setSize: 4 };
  const t0 = 100 - BREAK_LEAD;
  const before = sampleWave(w, 0, -20, t0 - 0.01, 1);
  const after = sampleWave(w, 0, -20, t0 + 0.01, 1);
  assert.ok(Math.abs(before.height - after.height) < 0.05);
  assert.ok(Math.abs(before.foam - after.foam) < 0.05);
});
