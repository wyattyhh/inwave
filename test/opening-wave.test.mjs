// Opening-wave readability (owner: "just one perfect opening wave, like test
// code; realistic rhythm after that"; harsh acceptance found no readable wave
// arriving in the first minute of the prone idle view).
//
// Four rules are asserted here, all against the same analytic wave equation
// the renderer and the gameplay read (src/wave.ts `sampleWave`):
//
//   1. TIME TO FIRST READABLE WAVE <= 8 s from the prone idle open,
//      deterministic (same number on every seed).
//   2. The opening is ONE FIXED PERFECT WAVE fixture: identical on every
//      seed, exceptional quality, no lull in front of it.
//   3. The wave's CREST BAND sits inside the spawn frustum: the head breaks
//      within the player's forward cone and the band crosses the view.
//   4. AFTER the opening wave the rhythm is the configured realistic one
//      (in-set gap inside [waveGapMin, waveGapMax], lull inside [lullMin,
//      lullMax], no caps) and the crest profile has NO SADDLE (a dip between
//      two crests) beyond a small percentage.
//   5. The opening wave READS AS A RAISED WALL in the actual prone forward
//      camera in both landscape (844x390) and portrait (390x844), with a
//      readable window of at least 8 s before its crest passes the camera.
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
  FORWARD_VIEWS,
  FORWARD_COVERAGE_TARGETS,
  PRONE_FORWARD_PITCH_DOWN,
  READABLE,
  SPAWN_VIEW,
  SPAWN_VIEW_LANDSCAPE,
  SPAWN_VIEW_PORTRAIT,
  crestProfile,
  crestSaddles,
  findReadableWave,
  forwardViewCoverage,
  headBreakDistance,
  inSpawnFrustum,
  readableWindowBeforeCrestPasses,
  spawnHalfAngle,
  timeToFirstReadableWave,
  worstForwardChannel,
} from "../src/opening.ts";
import { BASE_GAZE_PITCH } from "../src/pose.ts";
import { proneBodyPose } from "../src/body-pose.ts";

/** The acceptance bar: a readable wave within ~8 s of the open. */
const MAX_FIRST_READABLE_SECONDS = 8;
/**
 * The crest profile may dip at most this much below its flanking crests.
 *
 * Measured over 4 seeds x 60 waves x 5 phases of the whole schedule, the
 * worst dip on the wave's crest line is 2.20 % (the wave's own "consistency"
 * sway; opening-wave-probe reports 1.83-2.20 % over the whole schedule); the
 * bar leaves headroom for tuning but stays far below the 35.9 % the pre-fix
 * model produced.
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
  // shape resolves within 45 m" measure is reached at 5.03 s).
  const visible = findReadableWave(field, 0.1, SPAWN_VIEW, { rangeM: READABLE.visibleM });
  assert.ok(visible, "no visible wave at t=0.1 s");
  assert.equal(visible.wave.id, first.id, "the opening wave is not the one in view");
});

test("the opening is one fixed perfect wave, identical on every seed", () => {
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
    assert.equal(set, sets[0], "the opening wave differs between seeds");
  }
  const opening = generateWaves(params, rngFromSeed("inwave"), 20, OPENING.firstArrival, "inwave").filter(
    (w) => w.setIndex === 0,
  );
  // Owner (2027-01-01): exactly one perfect opening wave as a test fixture.
  assert.equal(opening.length, 1, "the opening fixture is a single wave");
  assert.equal(Math.round(params.firstSetSize), 1, "shipped firstSetSize is 1");
  const w0 = opening[0];
  assert.equal(w0.quality, "exceptional", `opening wave is ${w0.quality}`);
  assert.ok(w0.height >= params.heightMin - 1e-9, `opening height ${w0.height}`);
  assert.ok(w0.peelAngle >= 40 - 1e-9 && w0.peelAngle <= 66 + 1e-9, `opening peel ${w0.peelAngle}`);
  // The opening wave arrives without a lull in front of it.
  assert.equal(w0.arrival, OPENING.firstArrival, "no lull in front of the opening wave");
});

test("the opening wave reads as a raised wall in both prone forward views", () => {
  for (const seed of SEEDS) {
    const field = new WaveField(cloneParams(DEFAULT_PARAMS), seed);
    const opening = field.schedule().find((w) => w.setIndex === 0);
    assert.ok(opening, `${seed}: opening wave exists`);

    // Landscape 844x390: breaking whitewater and rideable face at the open
    // and at t = 6 s.
    for (const t of FORWARD_COVERAGE_TARGETS.landscape.atSeconds) {
      const c = forwardViewCoverage(field, t, "landscape");
      assert.ok(
        c.foamPct >= FORWARD_COVERAGE_TARGETS.landscape.foamPct,
        `${seed}/landscape @${t}s: foam ${c.foamPct.toFixed(2)}% < ${FORWARD_COVERAGE_TARGETS.landscape.foamPct}%`,
      );
      assert.ok(
        c.facePct >= FORWARD_COVERAGE_TARGETS.landscape.facePct,
        `${seed}/landscape @${t}s: face ${c.facePct.toFixed(2)}% < ${FORWARD_COVERAGE_TARGETS.landscape.facePct}%`,
      );
    }

    // Portrait 390x844: the narrow horizontal frame still sees the breaking
    // head and face through t = 4..6 s.
    for (const t of FORWARD_COVERAGE_TARGETS.portrait.atSeconds) {
      const c = forwardViewCoverage(field, t, "portrait");
      assert.ok(
        c.foamPct >= FORWARD_COVERAGE_TARGETS.portrait.foamPct,
        `${seed}/portrait @${t}s: foam ${c.foamPct.toFixed(2)}% < ${FORWARD_COVERAGE_TARGETS.portrait.foamPct}%`,
      );
      assert.ok(
        c.facePct >= FORWARD_COVERAGE_TARGETS.portrait.facePct,
        `${seed}/portrait @${t}s: face ${c.facePct.toFixed(2)}% < ${FORWARD_COVERAGE_TARGETS.portrait.facePct}%`,
      );
    }

    // Persistence: every t in 0..10 s keeps at least one of face/foam/crest
    // reading over >= 3% of the forward grid in both orientations.
    for (const orientation of ["landscape", "portrait"]) {
      const worst = worstForwardChannel(field, orientation, { dt: 0.1 });
      assert.ok(
        worst.pct >= FORWARD_COVERAGE_TARGETS.persistence.maxChannelPct,
        `${seed}/${orientation}: weakest signal ${worst.pct.toFixed(2)}% (${worst.channel}) at t=${worst.t.toFixed(1)}s`,
      );
    }

    // Readable window: readable for >= 8 s before the crest passes the camera.
    const first = timeToFirstReadableWave(field, { maxSeconds: 120 });
    assert.equal(first.hit?.wave.id, opening.id, `${seed}: first readable is not the opener`);
    const win = readableWindowBeforeCrestPasses(field, opening);
    assert.ok(win.firstReadableSeconds !== null, `${seed}: never readable`);
    assert.ok(win.firstReadableSeconds <= 8, `${seed}: first readable ${win.firstReadableSeconds.toFixed(2)}s`);
    assert.ok(win.windowSeconds !== null, `${seed}: no readable window`);
    assert.ok(
      win.windowSeconds >= FORWARD_COVERAGE_TARGETS.readableWindowSeconds,
      `${seed}: readable window ${win.windowSeconds.toFixed(2)}s < ${FORWARD_COVERAGE_TARGETS.readableWindowSeconds}s`,
    );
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

test("after the opening wave the rhythm is realistic: configured gap and lull bounds, no caps", () => {
  const params = cloneParams(DEFAULT_PARAMS);
  // Shipped realistic rhythm (owner playtest 2027-01-01).
  assert.equal(params.waveGapMin, 12, "shipped in-set gap min");
  assert.equal(params.waveGapMax, 18, "shipped in-set gap max");
  assert.equal(params.lullMin, 30, "shipped lull min");
  assert.equal(params.lullMax, 55, "shipped lull max");
  for (const seed of SEEDS) {
    const field = new WaveField(params, seed);
    const waves = field.schedule();
    for (let i = 1; i < waves.length; i++) {
      const gap = waves[i].arrival - waves[i - 1].arrival;
      const sameSet = waves[i].setIndex === waves[i - 1].setIndex;
      if (sameSet) {
        assert.ok(
          gap >= params.waveGapMin - 1e-9 && gap <= params.waveGapMax + 1e-9,
          `${seed}: in-set gap ${gap.toFixed(2)} s outside [${params.waveGapMin}, ${params.waveGapMax}]`,
        );
      } else {
        assert.ok(
          gap >= params.lullMin - 1e-9 && gap <= params.lullMax + 1e-9,
          `${seed}: lull ${gap.toFixed(2)} s outside [${params.lullMin}, ${params.lullMax}]`,
        );
      }
    }
  }
  // Tuned bounds are honoured as configured (no hidden cap trims the range).
  const wide = cloneParams(DEFAULT_PARAMS);
  wide.lullMin = 30;
  wide.lullMax = 90;
  const wideWaves = new WaveField(wide, "wide-lull").schedule();
  let wideLulls = 0;
  for (let i = 1; i < wideWaves.length; i++) {
    if (wideWaves[i].setIndex === wideWaves[i - 1].setIndex) continue;
    const lull = wideWaves[i].arrival - wideWaves[i - 1].arrival;
    assert.ok(lull >= wide.lullMin - 1e-9 && lull <= wide.lullMax + 1e-9, `wide-lull lull ${lull.toFixed(2)} s`);
    wideLulls++;
  }
  assert.ok(wideLulls > 0, "wide-lull lulls sampled");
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
  // player has: the prone eye is the authoritative skeleton's eye anchor
  // (body-pose proneBodyPose().eye) that scene.ts feeds the camera, and the
  // FOV/framing numbers are read straight out of src/scene.ts.
  const scene = readFileSync(new URL("../src/scene.ts", import.meta.url), "utf8");
  assert.ok(
    /const camWorld = boardFramePointFull\(bodyPose\.eye, yaw, boardPitchTotal, boardRollTotal\);/.test(scene) &&
      !/const proneY\s*=/.test(scene),
    "scene.ts camera must read the skeleton eye anchor, not an independent proneY literal",
  );
  const eye = proneBodyPose(false, 0).eye;
  const fov = /const nonRideFov = \(camera\.aspect < 1 \? ([0-9]+) : ([0-9]+)\) \+ proneWiden/.exec(scene);
  const widen = /const proneWiden = \(camera\.aspect < 1 \? ([0-9.]+) : ([0-9.]+)\)/.exec(scene);
  assert.ok(fov && widen, "could not read the prone framing out of scene.ts");
  // SPAWN_VIEW.eyeY mirrors the prone camera eye height in board-local space;
  // the skeleton eye is the single source for it (old literal 0.45 is stale).
  assert.equal(SPAWN_VIEW.eyeY, eye.y, "spawn eye height drifted from the skeleton eye anchor");
  assert.equal(
    SPAWN_VIEW_LANDSCAPE.fovDeg,
    Number(fov[2]) + Number(widen[2]),
    "landscape spawn FOV drifted from the scene",
  );
  assert.equal(
    SPAWN_VIEW_PORTRAIT.fovDeg,
    Number(fov[1]) + Number(widen[1]),
    "portrait spawn FOV drifted from the scene",
  );
  // The landscape frustum is the stricter one: a readable wave in landscape
  // reads in portrait too.
  assert.ok(SPAWN_VIEW_PORTRAIT.fovDeg > SPAWN_VIEW_LANDSCAPE.fovDeg, "portrait frustum wider");

  // Forward-view grid orientation and prone pitch must mirror scene.ts and
  // pose.ts too (prone gaze minus the scene's prone framing lift).
  const lift = /camPitch -= proneFrame \* ([0-9.]+)/.exec(scene);
  assert.ok(lift, "could not read the prone framing lift out of scene.ts");
  assert.equal(FORWARD_VIEWS.landscape.width, 844, "landscape reference width");
  assert.equal(FORWARD_VIEWS.landscape.height, 390, "landscape reference height");
  assert.equal(FORWARD_VIEWS.portrait.width, 390, "portrait reference width");
  assert.equal(FORWARD_VIEWS.portrait.height, 844, "portrait reference height");
  assert.equal(FORWARD_VIEWS.landscape.fovDeg, SPAWN_VIEW_LANDSCAPE.fovDeg);
  assert.equal(FORWARD_VIEWS.portrait.fovDeg, SPAWN_VIEW_PORTRAIT.fovDeg);
  assert.ok(
    Math.abs(PRONE_FORWARD_PITCH_DOWN - (BASE_GAZE_PITCH - Number(lift[1]))) < 1e-9,
    "prone forward pitch drifted from pose.ts BASE_GAZE_PITCH minus the scene lift",
  );
});

test("the opening policy constants match the wave lifecycle", () => {
  // The opening wave's head must break before the open, so the wall is
  // standing and peeling while the player looks up.
  assert.ok(
    OPENING.firstArrival <= LIFECYCLE.breakLead,
    "the first wave would still be unbroken when the game opens",
  );
});