import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS, cloneParams } from "../src/params.ts";
import { createWave, generateWaves, sampleWave, waveSpeed } from "../src/wave.ts";
import { rngFromSeed } from "../src/rng.ts";
import {
  CATCH,
  createCatchState,
  evaluateCatchGates,
  requiredCatchSpeed,
  stepCatchWindow,
} from "../src/catch-window.ts";

function makeWave(overrides = {}) {
  return createWave({
    id: "catch-wave",
    seed: "test",
    arrival: 100,
    height: 1.4,
    period: 9, // waveSpeed = 4.05 m/s
    peelAngle: 55,
    peelSpeed: 2.2,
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

const WAVE = makeWave();
const SAMPLE = { face: 0.85, foam: 0.05, broken: 0.1 };
const PLAYER = { x: 0, z: 0, yaw: Math.PI, speed: 1.5 };
const DT = 1 / 60;

test("catch gates require face zone, heading alignment and enough speed", () => {
  const ok = evaluateCatchGates(PLAYER, WAVE, SAMPLE, DEFAULT_PARAMS);
  assert.equal(ok.faceZone, true);
  assert.equal(ok.heading, true);
  assert.equal(ok.speed, true);

  // Face zone: outside the face, or already whitewater, or broken.
  assert.equal(evaluateCatchGates(PLAYER, WAVE, { ...SAMPLE, face: 0.05 }, DEFAULT_PARAMS).faceZone, false);
  assert.equal(evaluateCatchGates(PLAYER, WAVE, { ...SAMPLE, foam: 0.8 }, DEFAULT_PARAMS).faceZone, false);
  assert.equal(evaluateCatchGates(PLAYER, WAVE, { ...SAMPLE, broken: 0.8 }, DEFAULT_PARAMS).faceZone, false);

  // Heading: facing out to sea or sideways is not aligned with wave travel.
  assert.equal(evaluateCatchGates({ ...PLAYER, yaw: 0 }, WAVE, SAMPLE, DEFAULT_PARAMS).heading, false);
  assert.equal(evaluateCatchGates({ ...PLAYER, yaw: Math.PI / 2 }, WAVE, SAMPLE, DEFAULT_PARAMS).heading, false);
  // Facing shore with a partial angle inside tolerance still reads as aligned.
  assert.equal(evaluateCatchGates({ ...PLAYER, yaw: Math.PI * 0.72 }, WAVE, SAMPLE, DEFAULT_PARAMS).heading, true);

  // Speed: slower than the paddle-capability threshold fails. Tuned gentle
  // requirement: a good wave demands roughly 0.97 m/s at defaults.
  const req = requiredCatchSpeed(WAVE, DEFAULT_PARAMS);
  assert.ok(req > 0.7 && req < 1.2, `required speed ${req}`);
  assert.equal(evaluateCatchGates({ ...PLAYER, speed: req * 0.5 }, WAVE, SAMPLE, DEFAULT_PARAMS).speed, false);
  assert.equal(evaluateCatchGates({ ...PLAYER, speed: req * 1.05 }, WAVE, SAMPLE, DEFAULT_PARAMS).speed, true);
});

test("long-period waves stay catchable at stated paddle capability", () => {
  const longWave = makeWave({ period: 14, id: "long-wave" }); // waveSpeed = 6.3 m/s
  const req = requiredCatchSpeed(longWave, DEFAULT_PARAMS);
  assert.ok(req > requiredCatchSpeed(WAVE, DEFAULT_PARAMS), "longer wave demands more speed");
  assert.ok(req <= DEFAULT_PARAMS.paddleSpeed, `required ${req} must be reachable at paddle ${DEFAULT_PARAMS.paddleSpeed}`);
  const fullStroke = { ...PLAYER, speed: DEFAULT_PARAMS.paddleSpeed };
  assert.equal(evaluateCatchGates(fullStroke, longWave, SAMPLE, DEFAULT_PARAMS).speed, true);
  // Raising generosity still lowers the bar.
  const generous = cloneParams(DEFAULT_PARAMS);
  generous.catchGenerosity = 1.5;
  assert.ok(requiredCatchSpeed(longWave, generous) < req);
});

test("hidden catchability tuning widens the window without showing a meter", () => {
  const tight = cloneParams(DEFAULT_PARAMS);
  tight.catchGenerosity = 1;
  const generous = cloneParams(DEFAULT_PARAMS);
  generous.catchGenerosity = 1.6;
  const slow = { ...PLAYER, speed: 0.75 };
  assert.equal(evaluateCatchGates(slow, WAVE, SAMPLE, tight).speed, false);
  assert.equal(evaluateCatchGates(slow, WAVE, SAMPLE, generous).speed, true);
  assert.ok(requiredCatchSpeed(WAVE, generous) < requiredCatchSpeed(WAVE, tight));
  const st = stepCatchWindow(createCatchState(), {
    dt: DT, t: 0, player: PLAYER, wave: WAVE, sample: SAMPLE, params: tight,
  }).state;
  assert.ok(st.catchability >= 0 && st.catchability <= 1, "hidden catchability stays normalised");
});

test("window progresses approach -> propulsion established -> takeoff, sustained", () => {
  let state = createCatchState();
  const transitions = [];
  const takeoffEvents = [];
  let lastPhase = state.phase;
  for (let i = 0; i < 240; i++) {
    const res = stepCatchWindow(state, {
      dt: DT,
      t: i * DT,
      player: PLAYER,
      wave: WAVE,
      sample: SAMPLE,
      params: DEFAULT_PARAMS,
    });
    state = res.state;
    if (state.phase !== lastPhase) {
      transitions.push(state.phase);
      lastPhase = state.phase;
    }
    if (res.takeoff) takeoffEvents.push(i);
    if (res.takeoff) assert.equal(takeoffEvents.length, 1, "takeoff fires once");
  }
  assert.deepEqual(transitions, ["approach", "propulsion", "takeoff"]);
  assert.equal(takeoffEvents.length, 1);
  assert.equal(state.phase, "takeoff");
  assert.ok(state.takeoffTime >= 0);
  assert.ok(state.approachTime >= CATCH.approachMin - 1e-9);
  assert.ok(state.sustainTime >= CATCH.sustainTime - 1e-9);
  assert.ok(state.propulsion >= CATCH.propulsionEstablish);
  assert.ok(Number.isFinite(state.relativeSpeed));
});

test("sustained propulsion resets if the window is left before it is established", () => {
  // Short pulses inside the window, gaps outside: never a sustained catch.
  let state = createCatchState();
  let everTakeoff = false;
  for (let i = 0; i < 900; i++) {
    const inWindow = i % 36 < 18; // 0.3s inside, 0.3s outside (< 0.7s sustain)
    const sample = inWindow ? SAMPLE : { face: 0, foam: 0.9, broken: 0.9 };
    const res = stepCatchWindow(state, {
      dt: DT,
      t: i * DT,
      player: PLAYER,
      wave: WAVE,
      sample,
      params: DEFAULT_PARAMS,
    });
    state = res.state;
    if (res.takeoff) everTakeoff = true;
  }
  assert.equal(everTakeoff, false, "interrupted windows must not accumulate into takeoff");
  assert.notEqual(state.phase, "takeoff");
});

test("no catch outside the window: face, heading, speed, or no wave", () => {
  const cases = [
    { label: "no face", sample: { face: 0, foam: 0, broken: 0 }, player: PLAYER },
    { label: "whitewater", sample: { face: 0.8, foam: 0.9, broken: 0.9 }, player: PLAYER },
    { label: "wrong heading", sample: SAMPLE, player: { ...PLAYER, yaw: 0 } },
    { label: "too slow", sample: SAMPLE, player: { ...PLAYER, speed: 0.2 } },
  ];
  for (const c of cases) {
    let state = createCatchState();
    let caught = false;
    for (let i = 0; i < 600; i++) {
      const res = stepCatchWindow(state, {
        dt: DT,
        t: i * DT,
        player: c.player,
        wave: WAVE,
        sample: c.sample,
        params: DEFAULT_PARAMS,
      });
      state = res.state;
      if (res.takeoff || state.phase === "takeoff") caught = true;
    }
    assert.equal(caught, false, `${c.label} must not catch`);
    assert.equal(state.phase, "none", `${c.label} stays closed`);
  }
  let state = createCatchState();
  for (let i = 0; i < 300; i++) {
    const res = stepCatchWindow(state, {
      dt: DT, t: i * DT, player: PLAYER, wave: null, sample: null, params: DEFAULT_PARAMS,
    });
    state = res.state;
    assert.equal(res.takeoff, false);
    assert.equal(state.phase, "none");
  }
});

test("leaving the window mid-approach closes it and restarts cleanly", () => {
  let state = createCatchState();
  for (let i = 0; i < 20; i++) {
    state = stepCatchWindow(state, {
      dt: DT, t: i * DT, player: PLAYER, wave: WAVE, sample: SAMPLE, params: DEFAULT_PARAMS,
    }).state;
  }
  assert.ok(state.phase === "approach" || state.phase === "propulsion");
  const resOut = stepCatchWindow(state, {
    dt: DT, t: 1, player: PLAYER, wave: WAVE, sample: { face: 0, foam: 1, broken: 1 }, params: DEFAULT_PARAMS,
  });
  assert.equal(resOut.takeoff, false);
  assert.equal(resOut.state.phase, "none");
  assert.equal(resOut.state.sustainTime, 0);
  // Re-entering starts again from approach, not an instant carry-over.
  const resBack = stepCatchWindow(resOut.state, {
    dt: DT, t: 1.02, player: PLAYER, wave: WAVE, sample: SAMPLE, params: DEFAULT_PARAMS,
  });
  assert.equal(resBack.takeoff, false);
  assert.equal(resBack.state.phase, "approach");
});

test("catch propulsion reads wave steepness: flat faces take longer to establish", () => {
  // Identical face/foam/broken gates and player, differing only in wave
  // steepness from the same analytic wave equation. A flat, weak face must not
  // establish propulsion as quickly as a steep face (spec plan: catch reads
  // face steepness at the surfer's x).
  const takeoffMs = (wave) => {
    let state = createCatchState();
    for (let i = 0; i < 300; i++) {
      const res = stepCatchWindow(state, {
        dt: DT, t: i * DT, player: PLAYER, wave, sample: SAMPLE, params: DEFAULT_PARAMS,
      });
      state = res.state;
      if (res.takeoff) return (i + 1) * DT * 1000;
    }
    return Infinity;
  };
  const flat = makeWave({ id: "flat-face", steepness: 0.2, peelSpeed: 0.5, shoulderLength: 50 });
  const steep = makeWave({ id: "steep-face", steepness: 0.9, peelSpeed: 0.5, shoulderLength: 50 });
  const flatMs = takeoffMs(flat);
  const steepMs = takeoffMs(steep);
  assert.ok(Number.isFinite(flatMs) && Number.isFinite(steepMs), "both faces catch at full coverage");
  assert.ok(
    flatMs >= steepMs + 150,
    `flat face ${flatMs.toFixed(0)}ms should take >= 150ms longer than steep ${steepMs.toFixed(0)}ms`,
  );
  const flatSample = sampleWave(flat, 0, 2, 99.8);
  const steepSample = sampleWave(steep, 0, 2, 99.8);
  assert.ok(Math.abs(flatSample.face - steepSample.face) < 0.01, "matched face band");
  assert.ok(steepSample.steepness > flatSample.steepness + 0.25, "distinct face steepness");
});

test("requiredCatchSpeed stays within paddle reach and monotonic over g in [0.5, 2]", () => {
  // `?tune` exposes catchGenerosity 0.5..2 and paddleSpeed 0.4..3.5; the
  // requirement must never exceed full-throttle reach on any wave in the
  // real deterministic field (incl. the longest-period set waves).
  const field = generateWaves(DEFAULT_PARAMS, rngFromSeed("naive-player"), 160, 20);
  const waves = [WAVE, makeWave({ period: 14, id: "long-wave" }), ...field];
  const gs = [0.5, 0.65, 0.85, 1, 1.5, 2];
  const reach = (params) => Math.max(CATCH.minSpeed, CATCH.reachRatio * params.paddleSpeed);

  for (const paddleSpeed of [0.4, 1.6, 3.5]) {
    const byG = gs.map((g) => {
      const params = cloneParams(DEFAULT_PARAMS);
      params.paddleSpeed = paddleSpeed;
      params.catchGenerosity = g;
      return { g, params, reachable: reach(params) };
    });
    for (const wave of waves) {
      let prev = Infinity;
      for (const { g, params, reachable } of byG) {
        const req = requiredCatchSpeed(wave, params);
        assert.ok(Number.isFinite(req), `finite requirement at g=${g}, paddle=${paddleSpeed}`);
        assert.ok(req <= reachable + 1e-12, `required ${req} > reachable ${reachable} at g=${g}, paddle=${paddleSpeed}`);
        assert.ok(req <= prev + 1e-12, `required speed must not rise as generosity grows (g=${g})`);
        prev = req;
        if (g === 1) {
          const demand = Math.max(CATCH.minSpeed, waveSpeed(wave) * CATCH.speedRatio);
          assert.equal(req, Math.min(demand, reachable), "g=1 anchor formula unchanged");
        }
        if (g < 1) {
          // Full reachable speed always clears the speed gate, even at g=0.5.
          assert.equal(
            evaluateCatchGates({ ...PLAYER, speed: reachable }, wave, SAMPLE, params).speed,
            true,
            `wave stays catchable at reachable speed (g=${g}, paddle=${paddleSpeed})`,
          );
        }
      }
    }
  }
});

test("tighter generosity is monotonically harder yet still catchable", () => {
  const reachable = Math.max(CATCH.minSpeed, CATCH.reachRatio * DEFAULT_PARAMS.paddleSpeed);
  const fullStroke = { ...PLAYER, speed: reachable };
  const takeoffAt = (g) => {
    const params = cloneParams(DEFAULT_PARAMS);
    params.catchGenerosity = g;
    let state = createCatchState();
    for (let i = 0; i < 600; i++) {
      const res = stepCatchWindow(state, {
        dt: DT, t: i * DT, player: fullStroke, wave: WAVE, sample: SAMPLE, params,
      });
      state = res.state;
      if (res.takeoff) return (i + 1) * DT;
    }
    return Infinity;
  };
  const gs = [0.5, 0.85, 1, 2];
  const times = gs.map(takeoffAt);
  for (let i = 0; i < gs.length; i++) {
    assert.ok(Number.isFinite(times[i]), `g=${gs[i]} still reaches takeoff at reachable speed`);
    if (i > 0) {
      assert.ok(
        times[i] < times[i - 1],
        `g=${gs[i]} (${times[i].toFixed(3)}s) must take off no later than g=${gs[i - 1]} (${times[i - 1].toFixed(3)}s)`,
      );
    }
  }
});
