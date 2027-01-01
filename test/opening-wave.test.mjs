// Opening-wave readability (owner: "the first set on open is a fixed good
// set"; harsh acceptance found no readable wave arriving in the first
// minute of the prone idle view).
//
// Four rules are asserted here, all against the same analytic wave equation
// the renderer and the gameplay read (src/wave.ts `sampleWave`):
//
//   1. TIME TO FIRST READABLE WAVE <= 8 s from the prone idle open,
//      deterministic (same number on every seed).
//   2. The first set is FIXED and GOOD: identical on every seed, every wave
//      good or exceptional, no lull in front of it.
//   3. The wave's CREST BAND sits inside the spawn frustum: the head breaks
//      within the player's forward cone and the band crosses the view.
//   4. LULLS ARE CAPPED and the crest profile has NO SADDLE (a dip between
//      two crests) beyond a small percentage.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_PARAMS, cloneParams } from "../src/params.ts";
import { rngFromSeed } from "../src/rng.ts";
import {
  LIFECYCLE,
  OPENING,
  WaveField,
  generateWaves,
  isGoodWave,
  waveCrestZ,
  waveSpeed,
} from "../src/wave.ts";
import {
  READABLE,
  SPAWN_VIEW,
  SPAWN_VIEW_LANDSCAPE,
  SPAWN_VIEW_PORTRAIT,
  crestProfile,
  crestSaddles,
  findReadableWave,
  headBreakDistance,
  inSpawnFrustum,
  spawnHalfAngle,
  timeToFirstReadableWave,
} from "../src/opening.ts";

/** The acceptance bar: a readable wave within ~8 s of the open. */
const MAX_FIRST_READABLE_SECONDS = 8;
/**
 * The crest profile may dip at most this much below its flanking crests.
 *
 * Measured over 4 seeds x 60 waves x 5 phases of the whole schedule, the
 * worst dip on the wave's crest line is 3.45 % (the wave's own "consistency"
 * sway) and 2.25 % on the unbroken rideable wall; the bar leaves headroom
 * for tuning but stays far below the 35.9 % the pre-fix model produced.
 */
const MAX_SADDLE_FRACTION = 0.05;

const SEEDS = ["inwave", "naive-player", "opening-seed-3", "opening-seed-4"];

test("the first readable wave arrives within 8 s of the prone idle open, on every seed", () => {
  const measured = [];
  for (const seed of SEEDS) {
    const field = new WaveField(cloneParams(DEFAULT_PARAMS), seed);
    const result = timeToFirstReadableWave(field, { maxSeconds: 120 });
    assert.ok(result.seconds !== null, `${seed}: no readable wave in 120 s`);
    assert.ok(
      result.seconds <= MAX_FIRST_READABLE_SECONDS,
      `${seed}: first readable wave only after ${result.seconds.toFixed(2)} s`,
    );
    assert.ok(result.hit, `${seed}: readable hit missing`);
    // The readable wave is a good one, and it is standing and breaking.
    assert.ok(isGoodWave(result.hit.wave), `${seed}: readable wave is ${result.hit.wave.quality}`);
    assert.ok(result.hit.height >= READABLE.standM, `${seed}: readable crest too low`);
    assert.ok(result.hit.foam >= READABLE.foam, `${seed}: readable wave is not breaking`);
    assert.ok(result.hit.distance <= READABLE.rangeM, `${seed}: readable wave out of range`);
    assert.ok(
      inSpawnFrustum(SPAWN_VIEW, result.hit.x, result.hit.z),
      `${seed}: readable point outside the spawn frustum`,
    );
    measured.push(result.seconds);
  }
  // Deterministic: the opening set consumes no randomness, so every seed
  // measures the same time-to-first-readable-wave.
  assert.ok(
    measured.every((t) => Math.abs(t - measured[0]) < 1e-9),
    `time-to-first-readable-wave differs per seed: ${measured.map((t) => t.toFixed(2)).join(", ")}`,
  );
  // The looser "the player can SEE a wave" measure: the opening wave is
  // already standing and breaking in the forward view at the open.
  const field = new WaveField(cloneParams(DEFAULT_PARAMS), "inwave");
  const seen = timeToFirstReadableWave(field, { maxSeconds: 120, rangeM: READABLE.visibleM });
  assert.ok(seen.seconds !== null, "no wave visible in the first two minutes");
  assert.ok(seen.seconds <= 1, `first visible wave only after ${seen.seconds.toFixed(2)} s`);
});

test("the readable wave exists from the open: the opening set is already breaking in view", () => {
  const field = new WaveField(cloneParams(DEFAULT_PARAMS), "inwave");
  const opening = field.schedule().filter((w) => w.setIndex === 0);
  assert.ok(opening.length >= 1, "opening set exists");
  const first = opening[0];
  // The head breaks LIFECYCLE.breakLead seconds before the crest reaches the
  // lineup, so at t = 0 the wall is already standing and peeling.
  assert.ok(first.breakStart <= 0, `opening wave has not broken yet (breakStart ${first.breakStart})`);
  assert.ok(first.arrival === OPENING.firstArrival, `opening arrival ${first.arrival}`);
  // Its crest band is inside the player's forward view from the open: at
  // t = 0 the crest is still seaward of the lineup, one arrival away.
  const crestZ = waveCrestZ(first, 0);
  assert.ok(crestZ < 0, "the opening crest is not seaward of the lineup at t=0");
  assert.ok(
    inSpawnFrustum(SPAWN_VIEW, first.peakX, crestZ),
    "the opening head is outside the spawn frustum at t=0",
  );
  // The wave reads on the very first frames: it is already standing and
  // breaking in the forward view when the page opens (the strict "the
  // shape resolves within 45 m" measure is reached at 4.67 s).
  const visible = findReadableWave(field, 0.1, SPAWN_VIEW, { rangeM: READABLE.visibleM });
  assert.ok(visible, "no visible wave at t=0.1 s");
  assert.equal(visible.wave.id, first.id, "the opening wave is not the one in view");
});

test("the first set is fixed, good and identical on every seed", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const key = (w) =>
    [
      w.arrival, w.height, w.period, w.peelAngle, w.peelSpeed, w.steepness,
      w.shoulderLength, w.consistency, w.coreWidth, w.peakX, w.peelDir,
      w.quality, w.setIndex, w.indexInSet, w.setSize,
    ].join("|");
  const seeds = [...SEEDS, 42, "zzz"];
  const sets = seeds.map((seed) =>
    generateWaves(params, rngFromSeed(String(seed)), 20, OPENING.firstArrival, String(seed))
      .filter((w) => w.setIndex === 0)
      .map(key)
      .join("\n"),
  );
  for (const set of sets.slice(1)) {
    assert.equal(set, sets[0], "the opening set differs between seeds");
  }
  const opening = generateWaves(params, rngFromSeed("inwave"), 20, OPENING.firstArrival, "inwave").filter(
    (w) => w.setIndex === 0,
  );
  assert.equal(opening.length, Math.round(params.firstSetSize), "opening set size");
  for (const w of opening) {
    assert.ok(isGoodWave(w), `opening wave is ${w.quality}`);
    assert.ok(w.height >= params.heightMin - 1e-9, `opening height ${w.height}`);
    assert.ok(w.peelAngle >= 40 - 1e-9 && w.peelAngle <= 66 + 1e-9, `opening peel ${w.peelAngle}`);
  }
  // The opening set starts without a lull and keeps a fixed, friendly gap.
  assert.equal(opening[0].arrival, OPENING.firstArrival, "no lull in front of the opening set");
  for (let i = 1; i < opening.length; i++) {
    const gap = opening[i].arrival - opening[i - 1].arrival;
    assert.ok(gap > 0 && gap <= OPENING.gapCap, `opening gap ${gap}`);
  }
});

test("the wave head breaks inside the player's forward view", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  const halfAngle = spawnHalfAngle(SPAWN_VIEW);
  for (const seed of SEEDS) {
    const field = new WaveField(params, seed);
    for (const w of field.schedule().slice(0, 40)) {
      const distance = headBreakDistance(w);
      const angle = Math.atan2(Math.abs(w.peakX), distance);
      assert.ok(
        angle < halfAngle,
        `${seed}/${w.id}: head breaks ${((angle * 180) / Math.PI).toFixed(1)} deg off axis (frustum ${((halfAngle * 180) / Math.PI).toFixed(1)} deg)`,
      );
    }
  }
  // The clamp holds even with a wild peak jitter: the set anchor and every
  // per-wave jitter are clamped to the spawn frustum at the wave's own
  // break distance.
  const wild = cloneParams(DEFAULT_PARAMS);
  wild.peakJitter = 400;
  const field = new WaveField(wild, "wild-peak");
  for (const w of field.schedule().slice(0, 40)) {
    const angle = Math.atan2(Math.abs(w.peakX), headBreakDistance(w));
    assert.ok(
      angle <= spawnHalfAngle(SPAWN_VIEW) + 1e-9,
      `peak clamp failed: head breaks ${((angle * 180) / Math.PI).toFixed(1)} deg off axis`,
    );
  }
});

test("lulls are capped: the sea never goes empty for long", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  for (const seed of SEEDS) {
    const field = new WaveField(params, seed);
    const waves = field.schedule();
    for (let i = 1; i < waves.length; i++) {
      const gap = waves[i].arrival - waves[i - 1].arrival;
      const sameSet = waves[i].setIndex === waves[i - 1].setIndex;
      const cap = sameSet ? OPENING.gapCap : OPENING.lullCap;
      assert.ok(gap <= cap + 1e-9, `${seed}: gap ${gap.toFixed(2)} s over the ${cap} s cap`);
      if (!sameSet) {
        // A lull still outlasts every in-set gap, so the sets read as groups.
        assert.ok(
          gap >= params.lullMin - 1e-9,
          `${seed}: lull ${gap.toFixed(2)} s below the configured minimum`,
        );
      }
    }
  }
  // The configured lull bounds cannot buy a dead spell in the shipped
  // rhythm either: the cap trims the top of the configured range. A
  // configured minimum above the cap is an explicit tune of the set rhythm
  // and still wins (the lull keeps tracking its configured bounds).
  const wide = cloneParams(DEFAULT_PARAMS);
  wide.lullMin = 30;
  wide.lullMax = 90;
  const field = new WaveField(wide, "wide-lull");
  const waves = field.schedule();
  for (let i = 1; i < waves.length; i++) {
    if (waves[i].setIndex === waves[i - 1].setIndex) continue;
    const lull = waves[i].arrival - waves[i - 1].arrival;
    assert.ok(lull <= wide.lullMin + 1e-9, `wide-lull lull ${lull.toFixed(2)} s over the tune`);
  }
  // The shipped rhythm (lullMin 15 / lullMax 23) never exceeds the cap.
  const shipped = new WaveField(cloneParams(DEFAULT_PARAMS), "shipped-lull");
  const shippedWaves = shipped.schedule();
  for (let i = 1; i < shippedWaves.length; i++) {
    if (shippedWaves[i].setIndex === shippedWaves[i - 1].setIndex) continue;
    const lull = shippedWaves[i].arrival - shippedWaves[i - 1].arrival;
    assert.ok(
      lull <= OPENING.lullCap + 1e-9,
      `shipped lull ${lull.toFixed(2)} s over the ${OPENING.lullCap} s cap`,
    );
  }
});

test("the crest profile has no saddle: no dip between two crests", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  for (const seed of SEEDS) {
    const field = new WaveField(params, seed);
    for (const w of field.schedule().slice(0, 60)) {
      for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
        const t = w.breakStart + (w.breakEnd - w.breakStart) * frac;
        const saddles = crestSaddles(crestProfile(w, t));
        assert.ok(
          saddles.maxDepth <= MAX_SADDLE_FRACTION,
          `${seed}/${w.id} @${t.toFixed(1)}s: crest saddle ${(saddles.maxDepth * 100).toFixed(2)}% deep`,
        );
      }
    }
  }
});

test("the spawn view constants still match the player's prone camera", () => {
  // The measurement is only meaningful if the view it uses is the view the
  // player has: read the framing numbers straight out of src/scene.ts.
  const scene = readFileSync(new URL("../src/scene.ts", import.meta.url), "utf8");
  const eye = /const proneY = ([0-9.]+)/.exec(scene);
  const fov = /camera\.aspect < 1 \? ([0-9]+) : ([0-9]+)/.exec(scene);
  const widen = /const proneWiden = ([0-9.]+)/.exec(scene);
  const widenFactor = /camera\.aspect < 1 \? ([0-9.]+) : 1\)/.exec(scene);
  assert.ok(eye && fov && widen && widenFactor, "could not read the prone framing out of scene.ts");
  assert.equal(SPAWN_VIEW.eyeY, Number(eye[1]), "spawn eye height drifted from the scene");
  assert.equal(
    SPAWN_VIEW_LANDSCAPE.fovDeg,
    Number(fov[2]) + Number(widen[1]),
    "landscape spawn FOV drifted from the scene",
  );
  assert.equal(
    SPAWN_VIEW_PORTRAIT.fovDeg,
    Number(fov[1]) + Number(widen[1]) * Number(widenFactor[1]),
    "portrait spawn FOV drifted from the scene",
  );
  // The landscape frustum is the stricter one: a readable wave in landscape
  // reads in portrait too.
  assert.ok(SPAWN_VIEW_PORTRAIT.fovDeg > SPAWN_VIEW_LANDSCAPE.fovDeg, "portrait frustum wider");
});

test("the opening policy constants match the wave lifecycle", () => {
  // The opening wave's head must break before the open, so the wall is
  // standing and peeling while the player looks up.
  assert.ok(
    OPENING.firstArrival <= LIFECYCLE.breakLead,
    "the first wave would still be unbroken when the game opens",
  );
  assert.ok(OPENING.firstGap > 0 && OPENING.firstGap <= OPENING.gapCap, "opening gap out of bounds");
  assert.ok(OPENING.lullCap >= OPENING.gapCap, "the lull cap must not be tighter than the gap cap");
});