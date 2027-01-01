// Forecast-driven wind/current: shared sea surface response and surfer drift.
// Covers forecast normalization/interpolation, surface advection + wind chop,
// CPU/GLSL parity, and wind/current acting on the surfer in every posture.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  WIND_CHOP,
  WIND_DRIFT_RATIO,
  createForecast,
  currentAt,
  gerstnerGlsl,
  sampleForecast,
  sampleSurface,
  seaHeight,
  surfaceAdvectionAt,
  surfaceDriftAt,
  surfaceDriftVelocity,
  windAt,
  windChopAmplitude,
} from "../src/sea.ts";
import {
  SURFER_ENVIRONMENT,
  createSurfer,
  stepSurfer,
  surferDriftVelocity,
  surferExposure,
} from "../src/surfer.ts";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { glslToJs } from "./glsl-eval.mjs";

const DT = 1 / 60;
const EMPTY_FIELD = { activeWavesAt: () => [] };
const idle = () => idleFrame();
const up = () => buildDragFrame(true, 0, -200, 180, 320);

function close(actual, expected, eps = 1e-9, msg = "") {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${msg} expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`,
  );
}

test("forecast accepts vectors, component fields, polar pairs and compass degrees", () => {
  const fromVectors = createForecast([
    { t: 0, wind: { x: 3, z: 4 }, current: { x: 0.5, z: 0 } },
    { time: 10, windX: 5, windZ: 0, currentX: 0, currentZ: 1 },
  ]);
  assert.equal(fromVectors.samples.length, 2);
  assert.equal(fromVectors.samples[0].time, 0);
  assert.deepEqual(fromVectors.samples[0].wind, { x: 3, z: 4 });
  assert.deepEqual(fromVectors.samples[1].current, { x: 0, z: 1 });

  const unsorted = createForecast({
    samples: [
      { time: 20, windSpeed: 4, windDir: 0, currentSpeed: 1, currentDir: Math.PI / 2 },
      { time: 10, wind: { speed: 6, angle: Math.PI / 2 }, current: { speed: 2, dir: 0 } },
    ],
  });
  assert.deepEqual(unsorted.samples.map((s) => s.time), [10, 20]);
  close(unsorted.samples[0].wind.x, 0, 1e-12);
  close(unsorted.samples[0].wind.z, 6, 1e-12);
  close(unsorted.samples[0].current.x, 2, 1e-12);
  close(unsorted.samples[1].current.x, 0, 1e-12);
  close(unsorted.samples[1].current.z, 1, 1e-12);

  // Meteorological wind from north (-z) blows toward +z; current toward east is +x.
  const compass = createForecast({
    time: 0,
    windSpeed: 10,
    windFromDeg: 0,
    currentSpeed: 2,
    currentDeg: 90,
  });
  close(compass.samples[0].wind.x, 0, 1e-12);
  close(compass.samples[0].wind.z, 10, 1e-12);
  close(compass.samples[0].current.x, 2, 1e-12);
  close(compass.samples[0].current.z, 0, 1e-12);
});

test("forecast sampling interpolates linearly and clamps outside its span", () => {
  const forecast = [
    { time: 0, windX: 2, windZ: 0, currentX: 0, currentZ: 0.4 },
    { time: 10, windX: 6, windZ: 4, currentX: 1, currentZ: 0.8 },
  ];
  const at5 = sampleForecast(forecast, 5);
  close(at5.wind.x, 4);
  close(at5.wind.z, 2);
  close(at5.current.x, 0.5);
  close(at5.current.z, 0.6);

  // Before first / after last sample: clamped, never extrapolated.
  assert.deepEqual(sampleForecast(forecast, -100), sampleForecast(forecast, 0));
  assert.deepEqual(sampleForecast(forecast, 999), sampleForecast(forecast, 10));
  const w5 = windAt(forecast, 5);
  close(w5.x, 4);
  close(w5.z, 2);
  const c5 = currentAt(forecast, 5);
  close(c5.x, 0.5);
  close(c5.z, 0.6);
  assert.deepEqual(sampleForecast(null, 12), { wind: { x: 0, z: 0 }, current: { x: 0, z: 0 } });
});

test("absent, null and zero forecast reproduce the original sea exactly", () => {
  const zero = [{ time: 0, windX: 0, windZ: 0, currentX: 0, currentZ: 0 }];
  for (const t of [0, 3.7, 42, 180]) {
    for (const [x, z] of [[0, 0], [12.5, -4], [-31, 22.75], [100, -80]]) {
      const legacy = seaHeight(x, z, t, 1);
      assert.equal(seaHeight(x, z, t, 1, null), legacy);
      assert.equal(seaHeight(x, z, t, 1, zero), legacy);
      assert.equal(seaHeight(x, z, t, 0.7, undefined), seaHeight(x, z, t, 0.7));
    }
  }
});

test("current advects the surface by the cumulative drift integral", () => {
  const forecast = [{ time: 0, currentX: 0.5, currentZ: -0.25, windX: 0, windZ: 0 }];
  for (const t of [1, 7.5, 20]) {
    const drift = surfaceAdvectionAt(forecast, t);
    close(drift.x, 0.5 * t, 1e-9);
    close(drift.z, -0.25 * t, 1e-9);
    for (const [x, z] of [[0, 0], [9, -14], [-20, 35]]) {
      const advected = seaHeight(x, z, t, 1, forecast);
      const shifted = seaHeight(x - drift.x, z - drift.z, t, 1);
      close(advected, shifted, 1e-12, "constant current equals sampling upstream");
    }
  }

  // Piecewise-linear varying current: exact trapezoid integration.
  const ramp = [
    { time: 0, currentX: 1, currentZ: 0 },
    { time: 10, currentX: 2, currentZ: 1 },
    { time: 20, currentX: 0, currentZ: 0 },
  ];
  const at5 = surfaceAdvectionAt(ramp, 5); // avg 1 -> 1.5 over 5s = 6.25
  close(at5.x, 6.25, 1e-9);
  close(at5.z, 1.25, 1e-9);
  const at15 = surfaceAdvectionAt(ramp, 15); // 0..10 avg 2->1? x: avg 1..2 = 15; 10..15 avg 2..1 = 7.5
  close(at15.x, 22.5, 1e-9);
  close(at15.z, 8.75, 1e-9);
  const at30 = surfaceAdvectionAt(ramp, 30); // last sample holds at 0
  close(at30.x, surfaceAdvectionAt(ramp, 20).x, 1e-9);
});

test("wind adds surface drift and direction-aligned chop that grows with speed", () => {
  const calm = windChopAmplitude({ x: 0, z: 0 });
  assert.equal(calm, 0);
  assert.equal(windChopAmplitude({ x: WIND_CHOP.threshold * 0.9, z: 0 }), 0);
  const light = windChopAmplitude({ x: 0, z: 6 });
  const strong = windChopAmplitude({ x: 0, z: 15 });
  const storm = windChopAmplitude({ x: 0, z: 80 });
  assert.ok(light > 0 && strong > light, "chop grows with wind speed");
  assert.equal(storm, WIND_CHOP.max, "chop amplitude is capped");

  const windOnly = [{ time: 0, windX: 0, windZ: 10, currentX: 0, currentZ: 0 }];
  const drift = surfaceDriftAt(windOnly, 4);
  close(drift.x, 0, 1e-12);
  close(drift.z, 10 * WIND_DRIFT_RATIO, 1e-12);
  const adv = surfaceAdvectionAt(windOnly, 4);
  close(adv.z, 10 * WIND_DRIFT_RATIO * 4, 1e-9);

  // Chop is zero at calm wind and nonzero once wind raises it; direction
  // changes the chop pattern while amplitude stays the same.
  const calmFc = [{ time: 0, currentX: 0, currentZ: 0 }];
  const windZ = [{ time: 0, windX: 0, windZ: 12 }];
  const windX = [{ time: 0, windX: 12, windZ: 0 }];
  let sawChop = false;
  for (let i = 0; i < 80; i++) {
    const x = -indexHat(i * 1.7);
    const z = indexHat(i * 0.9);
    const hCalm = seaHeight(x, z, 2.5, 1, calmFc);
    const hWindZ = seaHeight(x, z, 2.5, 1, windZ);
    const hWindX = seaHeight(x, z, 2.5, 1, windX);
    // Remove the shared surface drift by comparing to the advected calm sea.
    const advZ = surfaceAdvectionAt(windZ, 2.5);
    const advX = surfaceAdvectionAt(windX, 2.5);
    const baseZ = seaHeight(x - advZ.x, z - advZ.z, 2.5, 1);
    const baseX = seaHeight(x - advX.x, z - advX.z, 2.5, 1);
    close(hCalm, seaHeight(x, z, 2.5, 1), 1e-9);
    if (Math.abs(hWindZ - baseZ) > 1e-5 || Math.abs(hWindX - baseX) > 1e-5) sawChop = true;
  }
  assert.ok(sawChop, "wind raises a visible chop on the surface");
  const sample = sampleSurface(3, -7, 2.5, 1, windZ);
  close(sample.wind.z, 12, 1e-12);
  close(sample.current.x, 0, 1e-12);
  close(sample.windChop, windChopAmplitude({ x: 0, z: 12 }), 1e-12);
});

function indexHat(i) {
  return ((i * 37) % 41) - 20;
}

test("GPU surface GLSL mirrors the CPU sea height with drift and wind chop", () => {
  const glsl = gerstnerGlsl();
  assert.match(glsl, /uniform vec2 uSeaDrift/);
  assert.match(glsl, /uniform vec2 uWind/);
  assert.match(glsl, /seaSurfaceHeightGlsl/);
  const js = glslToJs(glsl) + "\nreturn { seaSurfaceHeightGlsl, seaHeightGlsl };";
  const build = (uSeaDrift, uWind) =>
    new Function(
      "uSeaDrift",
      "uWind",
      "V2",
      "max",
      "min",
      "sqrt",
      "sin",
      "cos",
      "dot",
      "length",
      js,
    )(
      uSeaDrift,
      uWind,
      (x, y) => ({ x, y }),
      Math.max,
      Math.min,
      Math.sqrt,
      Math.sin,
      Math.cos,
      (a, b) => a.x * b.x + a.y * b.y,
      (v) => Math.hypot(v.x, v.y),
    );
  const forecast = [
    { time: 0, windX: 4, windZ: 9, currentX: 0.4, currentZ: 0.3 },
    { time: 12, windX: 10, windZ: -3, currentX: 0.1, currentZ: 0.6 },
  ];
  for (const t of [0, 3.3, 10, 20]) {
    const drift = surfaceAdvectionAt(forecast, t);
    const wind = windAt(forecast, t);
    const gpu = build({ x: drift.x, y: drift.z }, { x: wind.x, y: wind.z });
    for (const [x, z] of [[0, 0], [15, -8], [-24, 31], [63, 12]]) {
      const cpu = seaHeight(x, z, t, 1, forecast);
      const mirrored = gpu.seaSurfaceHeightGlsl({ x, y: z }, t);
      const err = Math.abs(cpu - mirrored) / (1 + Math.abs(cpu));
      assert.ok(err < 2e-3, `surface GLSL mismatch at t=${t} (${x},${z}): cpu=${cpu} gpu=${mirrored}`);
    }
  }
  // Zero uniforms keep the legacy sea untouched.
  const gpu = build({ x: 0, y: 0 }, { x: 0, y: 0 });
  for (const [x, z] of [[0, 0], [8, 13]]) {
    close(gpu.seaHeightGlsl({ x, y: z }, 5), seaHeight(x, z, 5, 1), 1e-5);
    close(gpu.seaSurfaceHeightGlsl({ x, y: z }, 5), seaHeight(x, z, 5, 1), 1e-5);
  }
});

test("calm forecast leaves the idle surfer exactly where they are", () => {
  const zero = [{ time: 0, windX: 0, windZ: 0, currentX: 0, currentZ: 0 }];
  let state = createSurfer(zero);
  let t = 0;
  for (let i = 0; i < 240; i++) {
    state = stepSurfer(state, idle(), DT, t, EMPTY_FIELD, DEFAULT_PARAMS).state;
    t += DT;
  }
  assert.equal(state.locomotion.x, 0);
  assert.equal(state.locomotion.z, 0);
  assert.equal(state.mode, "LINEUP");
});

test("current carries the prone surfer at surface drift speed and agrees with sea advection", () => {
  const forecast = [{ time: 0, currentX: 0.4, currentZ: -0.2, windX: 0, windZ: 0 }];
  let state = createSurfer();
  let t = 0;
  const duration = 10;
  const steps = Math.round(duration / DT);
  for (let i = 0; i < steps; i++) {
    state = stepSurfer(state, idle(), DT, t, EMPTY_FIELD, DEFAULT_PARAMS, forecast).state;
    t += DT;
  }
  const adv = surfaceAdvectionAt(forecast, t);
  close(state.locomotion.x, forecast[0].currentX * t, 1e-6);
  close(state.locomotion.z, forecast[0].currentZ * t, 1e-6);
  close(state.locomotion.x, adv.x, 1e-6);
  close(state.locomotion.z, adv.z, 1e-6);
  assert.equal(state.forecast, forecast, "per-step override is carried in state");
  assert.equal(state.mode, "LINEUP");
});

test("wind leeway scales with exposure: prone < sitting < standing", () => {
  const forecast = [{ time: 0, windX: 3, windZ: 4, currentX: 0, currentZ: 0 }];
  const windSpeed = 5;
  const prone = surferDriftVelocity(forecast, 1, { sit: 0, popUp: 0 });
  const sitting = surferDriftVelocity(forecast, 1, { sit: 1, popUp: 0 });
  const standing = surferDriftVelocity(forecast, 1, { sit: 0, popUp: 1 });
  const dirX = 3 / windSpeed;
  const dirZ = 4 / windSpeed;
  // Surface drift already carries 3% of wind; extra leeway is exposure-scaled.
  const expected = (exposure) =>
    windSpeed * (WIND_DRIFT_RATIO + SURFER_ENVIRONMENT.windLeeway * exposure);
  close(prone.x, dirX * expected(SURFER_ENVIRONMENT.proneExposure), 1e-12);
  close(prone.z, dirZ * expected(SURFER_ENVIRONMENT.proneExposure), 1e-12);
  close(sitting.x, dirX * expected(1), 1e-12);
  close(standing.x, dirX * expected(SURFER_ENVIRONMENT.proneExposure + SURFER_ENVIRONMENT.standExposure), 1e-12);
  assert.ok(surferExposure({ sit: 0, popUp: 0 }) < surferExposure({ sit: 1, popUp: 0 }));
  assert.ok(surferExposure({ sit: 1, popUp: 0 }) < surferExposure({ sit: 0, popUp: 1 }));

  // Proneness: warm up sit tension -> actual pose exposure reaches sitting.
  let state = createSurfer(forecast);
  let t = 0;
  const down = () => buildDragFrame(true, 0, 200, 180, 320);
  for (let i = 0; i < 20; i++) {
    state = stepSurfer(state, down(), DT, t, EMPTY_FIELD, DEFAULT_PARAMS).state;
    t += DT;
  }
  const expectedProne = SURFER_ENVIRONMENT.proneExposure;
  assert.ok(surferExposure(state.pose) >= expectedProne, "pose exposure starts at prone or above");
});

test("time-varying forecast switches drift on mid-run and varies paddling ground track", () => {
  // Current is zero for 0..5s, then 1 m/s shoreward for 5..15s.
  const forecast = [
    { time: 0, currentX: 0, currentZ: 0 },
    { time: 5, currentX: 0, currentZ: 0 },
    { time: 6, currentX: 0, currentZ: 1 },
    { time: 15, currentX: 0, currentZ: 1 },
  ];
  let state = createSurfer(forecast);
  let t = 0;
  const steps = Math.round(15 / DT);
  for (let i = 0; i < steps; i++) {
    state = stepSurfer(state, idle(), DT, t, EMPTY_FIELD, DEFAULT_PARAMS).state;
    t += DT;
  }
  const expected = surfaceAdvectionAt(forecast, t).z;
  // Explicit Euler at 60 Hz over the linear 5->6 s ramp differs by one left
  // Riemann half-step (<= 0.5 * dt * 1 m/s ~ 0.0083 m).
  close(state.locomotion.z, expected, 0.02);
  assert.ok(state.locomotion.z > 8, `drift mostly happens after the switch (${state.locomotion.z})`);
  assert.equal(state.locomotion.x, 0);

  // Paddle forward in a side current: the current adds to ground displacement
  // without changing board-through-water speed.
  const side = [{ time: 0, currentX: 0.6, currentZ: 0, windX: 0, windZ: 0 }];
  const run = (fc, seconds) => {
    let s = createSurfer(fc);
    let clock = 0;
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      s = stepSurfer(s, up(), DT, clock, EMPTY_FIELD, DEFAULT_PARAMS).state;
      clock += DT;
    }
    return { s, clock };
  };
  const calmRun = run(null, 3);
  const currentRun = run(side, 3);
  close(currentRun.clock, calmRun.clock, 1e-12);
  close(currentRun.s.locomotion.z, calmRun.s.locomotion.z, 1e-5, "side current leaves forward track");
  close(currentRun.s.locomotion.x, calmRun.s.locomotion.x + 0.6 * currentRun.clock, 1e-4, "current offsets ground track");
  close(currentRun.s.locomotion.speed, calmRun.s.locomotion.speed, 1e-9, "paddling speed is relative to the water");
});
