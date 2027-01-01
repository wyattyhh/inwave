import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SEA_BAND_KEYS,
  createSeaBands,
  createSeaState,
  seaBands,
  seaStateTarget,
  stepSeaBands,
  stepSeaState,
} from "../src/sound.ts";
import { createWave } from "../src/wave.ts";

function makeWave(overrides = {}) {
  return createWave({
    id: "sound-map-wave",
    seed: "sound-map",
    arrival: 60,
    height: 1.4,
    period: 9,
    peelAngle: 55,
    peelSpeed: 2,
    steepness: 0.8,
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

test("sea state maps wave proximity, lateral distance and wind with calm bounds", () => {
  const wave = makeWave();
  const far = seaStateTarget([wave], 0, 0, 30);
  const approach = seaStateTarget([wave], 0, 0, 52);
  const crest = seaStateTarget([wave], 0, 0, 60);
  const passed = seaStateTarget([wave], 0, 0, 80);

  assert.ok(approach.swell > far.swell + 0.1, "swell rises as the set approaches");
  assert.ok(crest.swell > far.swell + 0.3, "crest proximity raises the swell");
  assert.ok(crest.foam > far.foam + 0.2, "breaking crest raises foam hiss");
  assert.ok(crest.wind > far.wind + 0.1, "wave energy stirs the wind layer");
  assert.ok(passed.swell < crest.swell, "swell relaxes after the crest");
  assert.ok(passed.foam < crest.foam, "foam hisses out after the crest");

  for (const s of [far, approach, crest, passed, seaStateTarget([], 0, 0, 0)]) {
    for (const key of ["swell", "wash", "foam", "wind"]) {
      assert.ok(Number.isFinite(s[key]) && s[key] >= 0 && s[key] <= 1, `${key} in 0..1`);
    }
  }

  // Lateral proximity: a wave breaking 300m along the reef is softer than
  // the same wave breaking right in front of the player.
  const near = makeWave({ peakX: 0 });
  const distant = makeWave({ peakX: 300 });
  const a = seaStateTarget([near], 0, 0, 60);
  const b = seaStateTarget([distant], 0, 0, 60);
  assert.ok(a.swell > b.swell, "near break has more swell weight");
  assert.ok(a.foam > b.foam, "near break has more foam weight");
  assert.ok(a.wind > b.wind, "near break stirs more air");

  // No discontinuities or NaNs over a full two-minute sea state sweep.
  let prev = seaStateTarget([wave], 0, 0, 0);
  let maxJump = 0;
  for (let t = 0.1; t <= 120; t += 0.1) {
    const cur = seaStateTarget([wave], 0, 0, t);
    for (const key of ["swell", "wash", "foam", "wind"]) {
      assert.ok(Number.isFinite(cur[key]) && cur[key] >= 0 && cur[key] <= 1);
      maxJump = Math.max(maxJump, Math.abs(cur[key] - prev[key]));
    }
    prev = cur;
  }
  assert.ok(maxJump < 0.1, `sea targets move smoothly (max 0.1s step ${maxJump})`);
  assert.ok(Number.isFinite(seaStateTarget([wave], 0, 0, NaN).wind));
});

test("wash leads foam so a set reads as draw -> crash -> hiss out", () => {
  const wave = makeWave();
  let washPeak = -1;
  let foamPeak = -1;
  let washPeakT = -1;
  let foamPeakT = -1;
  let washOnsetT = -1;
  let foamOnsetT = -1;
  for (let t = 30; t <= 90; t += 0.25) {
    const s = seaStateTarget([wave], 0, 0, t);
    if (s.wash > washPeak) { washPeak = s.wash; washPeakT = t; }
    if (s.foam > foamPeak) { foamPeak = s.foam; foamPeakT = t; }
    if (washOnsetT < 0 && s.wash > 0.3) washOnsetT = t;
    if (foamOnsetT < 0 && s.foam > 0.3) foamOnsetT = t;
  }
  assert.ok(washPeak > 0.4, `wash reaches a musical level (${washPeak.toFixed(3)})`);
  assert.ok(washPeakT < foamPeakT, `wash peaks before foam (${washPeakT} < ${foamPeakT})`);
  assert.ok(foamPeakT - washPeakT >= 1, "wash leads the crash by at least a second");
  assert.ok(washOnsetT < foamOnsetT, "wash starts before foam");
});

test("sea state and band envelopes smooth without snapping or pumping", () => {
  const start = createSeaState();
  const target = { swell: 0.9, wash: 0.9, foam: 0.9, wind: 0.7 };
  const one = stepSeaState(start, target, 1 / 60);
  assert.ok(one.swell > start.swell && one.swell < 0.2);
  assert.ok(one.wash > start.wash && one.wash < 0.2);
  assert.ok(one.foam > start.foam && one.foam < 0.2);
  assert.ok(one.wind > start.wind && one.wind < 0.2);
  assert.deepEqual(stepSeaState(start, target, 0), { ...start });
  assert.ok(Number.isFinite(stepSeaState(start, target, Number.NaN).swell));

  // Volume scales every bus monotonically; volume 0 is silent.
  const sea = { swell: 0.7, wash: 0.5, foam: 0.8, wind: 0.4 };
  const silent = seaBands(sea, 3.1, 0);
  for (const key of SEA_BAND_KEYS) assert.equal(silent[key], 0);
  const soft = seaBands(sea, 3.1, 0.35);
  const loud = seaBands(sea, 3.1, 0.8);
  for (const key of SEA_BAND_KEYS) {
    assert.ok(soft[key] > 0 && loud[key] > soft[key], `${key} scales with volume`);
    assert.ok(loud[key] <= 1, `${key} stays bounded`);
  }
  assert.ok(soft.wind < soft.deep, "wind stays a soft layer under the swell bed");
  assert.ok(Number.isFinite(seaBands(sea, Number.NaN, 0.35).deep));

  // Foam/break crash fast and hiss out slowly; deep swell moves gently.
  const zero = createSeaBands();
  const full = seaBands({ swell: 0.6, wash: 0.6, foam: 0.9, wind: 0.5 }, 0, 0.8);
  let rise = zero;
  let fall = full;
  let riseTime = 0;
  let fallTime = 0;
  for (let i = 0; i < 600; i++) {
    rise = stepSeaBands(rise, full, 1 / 60);
    fall = stepSeaBands(fall, zero, 1 / 60);
    if (rise.foam < full.foam * 0.9) riseTime += 1 / 60;
    if (fall.foam > full.foam * 0.1) fallTime += 1 / 60;
  }
  assert.ok(riseTime < 1, `foam crash blooms in ${riseTime.toFixed(2)}s`);
  assert.ok(fallTime > 2, `whitewater hisses out over ${fallTime.toFixed(2)}s`);
  assert.ok(fallTime > riseTime * 2, "attack/release are clearly asymmetric");
  for (const key of SEA_BAND_KEYS) {
    assert.ok(rise[key] >= 0 && rise[key] <= 1, `${key} bounded on attack`);
    assert.ok(fall[key] >= 0 && fall[key] <= 1, `${key} bounded on release`);
  }
  assert.deepEqual(stepSeaBands(rise, full, 0), rise, "dt=0 holds gains");
  assert.ok(Number.isFinite(stepSeaBands(rise, full, Number.NaN).foam));
});
