// Paddling propulsion stroke curve.
//
// Prone paddling thrust is no longer a flat target speed: the movement layer
// owns a continuous stroke cycle (catch -> pull power -> release -> recovery)
// and multiplies the manual paddle target by a smooth, mean-preserving curve.
// The board's exponential inertia filters the pulses into a gentle surge, so
// the feel is "each stroke pushes the board" without twitching or overspeed.
// Assist drives (chase / riding / auto paddle) and wave drive are prescribed
// whole-board drives, not arm strokes, and stay unmodulated.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { createIntent } from "../src/intent.ts";
import {
  STROKE_HARMONIC,
  STROKE_MEAN,
  STROKE_PEAK_PHASE,
  STROKE_RATE_MAX,
  STROKE_RATE_MIN,
  STROKE_REST_PHASE,
  STROKE_SWING,
  createLocomotion,
  stepLocomotion,
  strokeCadence,
  strokePropulsion,
} from "../src/movement.ts";

const DT = 1 / 60;
const idleIntent = () => createIntent();
const held = (action, patch = {}) => ({
  ...createIntent(),
  active: true,
  action,
  distance: 1,
  effort: 1,
  ...patch,
});
const loco = (prev, overrides = {}) =>
  stepLocomotion(prev, {
    intent: idleIntent(),
    mode: "LINEUP",
    dt: DT,
    params: DEFAULT_PARAMS,
    waveDrive: null,
    ...overrides,
  });

test("stroke curve is smooth, periodic, mean-preserving and peaks on the pull", () => {
  const N = 4096;
  const eps = 1e-3;
  let sum = 0;
  let peak = -Infinity;
  let peakAt = 0;
  let trough = Infinity;
  let troughAt = 0;
  let maxStep = 0;
  let maxCurvature = 0;
  assert.ok(Number.isFinite(strokePropulsion(0)), "curve is finite at 0");
  assert.ok(Number.isFinite(strokePropulsion(-0.3)), "curve is finite at negative phase");
  // Periodicity: the curve wraps seamlessly in both directions.
  for (let i = 0; i < 256; i++) {
    const p = i / 256;
    assert.ok(Math.abs(strokePropulsion(p) - strokePropulsion(p + 1)) < 1e-12, `periodic at ${p}`);
    assert.ok(Math.abs(strokePropulsion(p) - strokePropulsion(p - 3)) < 1e-12, `periodic -3 at ${p}`);
  }
  // Mean, bounds, peak/trough placement and C1/C2 smoothness over the cycle.
  for (let i = 0; i < N; i++) {
    const p = i / N;
    const v = strokePropulsion(p);
    sum += v;
    if (v > peak) {
      peak = v;
      peakAt = p;
    }
    if (v < trough) {
      trough = v;
      troughAt = p;
    }
    const fwd = strokePropulsion(p + eps);
    maxStep = Math.max(maxStep, Math.abs(fwd - v));
    maxCurvature = Math.max(
      maxCurvature,
      Math.abs(strokePropulsion(p + eps) - 2 * v + strokePropulsion(p - eps)),
    );
    assert.ok(v > 0.8 && v < 1.2, `thrust factor stays in a sane range at ${p}: ${v}`);
  }
  const mean = sum / N;
  assert.ok(Math.abs(mean - STROKE_MEAN) < 1e-3, `cycle mean ${mean.toFixed(4)} == STROKE_MEAN ${STROKE_MEAN}`);
  assert.ok(Math.abs(peak - (STROKE_MEAN + STROKE_SWING)) < 1e-3, `peak ${peak.toFixed(4)}`);
  assert.ok(Math.abs(peakAt - STROKE_PEAK_PHASE) < 0.01, `peak sits on the pull phase (${peakAt.toFixed(3)})`);
  // Recovery is the long, low-thrust part of the stroke, roughly half a cycle later.
  assert.ok(troughAt > 0.58 && troughAt < 0.78, `trough sits in recovery (${troughAt.toFixed(3)})`);
  assert.ok(peak - trough > 0.15, `curve has a readable pulse (${(peak - trough).toFixed(3)})`);
  assert.ok(peak - trough < 0.3, `curve stays gentle (${(peak - trough).toFixed(3)})`);
  // C1 continuity: finite-difference slope is nearly identical on both sides of
  // the wrap (no corner where one stroke hands over to the next).
  const slope = (p) => (strokePropulsion(p + eps) - strokePropulsion(p - eps)) / (2 * eps);
  assert.ok(Math.abs(slope(0) - slope(1)) < 1e-6, "derivative joins seamlessly at the wrap");
  assert.ok(Math.abs(slope(0)) < 1 + STROKE_HARMONIC, "boundary slope is moderate");
  // Smooth (C-infinity): per-step change and curvature are tiny.
  assert.ok(maxStep < 2e-3, `max step change ${maxStep.toExponential(2)}`);
  assert.ok(maxCurvature < 2e-5, `max curvature ${maxCurvature.toExponential(2)}`);
});

test("stroke cadence rises with throttle and stays inside the stroke range", () => {
  assert.equal(strokeCadence(0), STROKE_RATE_MIN);
  assert.equal(strokeCadence(1), STROKE_RATE_MAX);
  assert.equal(strokeCadence(1.15), STROKE_RATE_MAX, "over-throttle is clamped");
  assert.ok(STROKE_RATE_MIN > 0.5 && STROKE_RATE_MAX < 1.5, "human prone cadence range");
  let prev = -1;
  for (let t = 0; t <= 1; t += 0.05) {
    const r = strokeCadence(t);
    assert.ok(r >= prev, "cadence is monotonic in throttle");
    assert.ok(r >= STROKE_RATE_MIN - 1e-12 && r <= STROKE_RATE_MAX + 1e-12);
    prev = r;
  }
  assert.ok(strokeCadence(0.25) > STROKE_RATE_MIN && strokeCadence(0.25) < STROKE_RATE_MAX);
});

test("manual paddle advances the stroke phase at the throttle cadence and wraps cleanly", () => {
  const paddle = held("paddle", { forward: 1 });
  let s = createLocomotion();
  assert.equal(s.strokePhase, STROKE_REST_PHASE);
  assert.equal(s.propulsion, 0);
  assert.equal(s.strokeRate, 0);

  let unwrapped = 0;
  let wraps = 0;
  let prevPhase = s.strokePhase;
  for (let i = 0; i < 300; i++) {
    s = loco(s, { intent: paddle, mode: "PADDLE" });
    const stepPhase = s.strokePhase - prevPhase;
    const wrapped = stepPhase < -0.5 ? stepPhase + 1 : stepPhase;
    assert.ok(wrapped > 0, "phase advances while paddling");
    assert.ok(
      Math.abs(wrapped - STROKE_RATE_MAX * DT) < 1e-9,
      `phase step ${wrapped} equals cadence * dt`,
    );
    if (stepPhase < 0) wraps++;
    unwrapped += wrapped;
    assert.ok(s.strokePhase >= 0 && s.strokePhase < 1, "phase stays in [0, 1)");
    assert.equal(s.strokeRate, STROKE_RATE_MAX);
    assert.ok(
      Math.abs(s.propulsion - strokePropulsion(s.strokePhase)) < 1e-12,
      "reported propulsion is the curve sampled at the phase",
    );
    prevPhase = s.strokePhase;
  }
  assert.ok(wraps >= 5, `cycle wraps cleanly (${wraps} wraps in 5 s)`);
  assert.ok(
    Math.abs(unwrapped - STROKE_RATE_MAX * 5) < 1e-6,
    `phase integrates cadence over time (${unwrapped.toFixed(6)})`,
  );

  // Light throttle: slower cadence, proportionally less thrust.
  let light = createLocomotion();
  for (let i = 0; i < 120; i++) light = loco(light, { intent: held("paddle", { forward: 0.3 }), mode: "PADDLE" });
  assert.equal(light.strokeRate, strokeCadence(0.3));
  assert.ok(light.strokeRate < STROKE_RATE_MAX - 0.1, "light paddle strokes slower");
  const expected = (STROKE_REST_PHASE + 120 * DT * strokeCadence(0.3)) % 1;
  assert.ok(Math.abs(light.strokePhase - expected) < 1e-9, "light phase matches its cadence");
});

test("stroke propulsion modulates the paddle target: gentle surge, no overspeed, mean cruise kept", () => {
  const paddle = held("paddle", { forward: 1 });
  const speedCap = DEFAULT_PARAMS.paddleSpeed;
  let s = createLocomotion();
  const warmup = 8;
  const seconds = 20;
  const steps = Math.round(seconds / DT);
  let minSpeed = Infinity;
  let maxSpeed = -Infinity;
  let sumSpeed = 0;
  let count = 0;
  let minProp = Infinity;
  let maxProp = -Infinity;
  let maxSpeedStep = 0;
  let maxAccelStep = 0;
  let prevSpeed = 0;
  let prevAccel = 0;
  for (let i = 0; i < steps; i++) {
    s = loco(s, { intent: paddle, mode: "PADDLE" });
    const dSpeed = Math.abs(s.speed - prevSpeed);
    const dAccel = Math.abs(s.acceleration - prevAccel);
    prevSpeed = s.speed;
    prevAccel = s.acceleration;
    if (i * DT >= warmup) {
      maxSpeedStep = Math.max(maxSpeedStep, dSpeed);
      maxAccelStep = Math.max(maxAccelStep, dAccel);
      minSpeed = Math.min(minSpeed, s.speed);
      maxSpeed = Math.max(maxSpeed, s.speed);
      sumSpeed += s.speed;
      count++;
      minProp = Math.min(minProp, s.propulsion);
      maxProp = Math.max(maxProp, s.propulsion);
    }
    assert.ok(Number.isFinite(s.speed) && s.speed >= 0, "speed stays finite and non-negative");
    assert.ok(s.speed <= speedCap * 1.01, `no overspeed (${s.speed.toFixed(4)} > ${speedCap})`);
  }
  const meanSpeed = sumSpeed / count;
  // Mean cruise lands on STROKE_MEAN * paddleSpeed, far above the readable
  // minimum and under the old no-overspeed ceiling.
  assert.ok(
    meanSpeed > speedCap * STROKE_MEAN * 0.96 && meanSpeed < speedCap * STROKE_MEAN * 1.04,
    `mean cruise ${meanSpeed.toFixed(3)} ~ STROKE_MEAN * paddleSpeed (${(speedCap * STROKE_MEAN).toFixed(3)})`,
  );
  assert.ok(meanSpeed > speedCap * 0.8, "cruise still comfortably above 80% paddleSpeed");
  // The thrust curve pulses loudly; board inertia turns it into a subtle surge.
  assert.ok(maxProp - minProp > 0.15, `thrust pulses through the cycle (${(maxProp - minProp).toFixed(3)})`);
  const surge = maxSpeed - minSpeed;
  assert.ok(surge > 0.005, `speed shows a stroke-synchronous surge (${surge.toFixed(4)} m/s)`);
  assert.ok(surge < speedCap * 0.08, `inertia keeps the surge gentle (${surge.toFixed(4)} m/s)`);
  // Smoothness: per-frame speed and reported acceleration changes stay tiny.
  assert.ok(maxSpeedStep < 0.02, `speed steps stay smooth (${maxSpeedStep.toFixed(4)})`);
  assert.ok(maxAccelStep < 0.05, `acceleration stays continuous (${maxAccelStep.toFixed(4)})`);
});

test("stroke cycle is deterministic and frame-rate independent", () => {
  const paddle = held("paddle", { forward: 1 });
  // Each dt group sums to an exact wall-time span (1/15 s or 1/10 s), so
  // every cadence reaches the same total time with no partial-step overshoot.
  function run(dts) {
    let s = createLocomotion();
    const groups = Math.round(8 / dts.reduce((a, b) => a + b, 0));
    for (let g = 0; g < groups; g++) {
      for (const dt of dts) s = loco(s, { intent: paddle, mode: "PADDLE", dt });
    }
    return s;
  }
  const fixed = run([DT]);
  const alt1 = run([1 / 30, 1 / 60, 1 / 60]);
  const alt2 = run([1 / 120, 1 / 120, 1 / 60, 1 / 60, 1 / 60, 1 / 60]);
  for (const [label, r] of [["alt1", alt1], ["alt2", alt2]]) {
    const dPhase = Math.abs(r.strokePhase - fixed.strokePhase);
    assert.ok(Math.min(dPhase, 1 - dPhase) < 0.005, `${label}: phase matches fixed step (${dPhase.toFixed(5)})`);
    assert.ok(Math.abs(r.speed - fixed.speed) < 0.02, `${label}: speed matches fixed step`);
    assert.ok(
      Math.abs(r.z - fixed.z) < 0.05,
      `${label}: distance matches fixed step (${Math.abs(r.z - fixed.z).toFixed(4)} m)`,
    );
  }
  // Determinism: identical runs are bit-identical.
  const again = run([DT]);
  assert.deepEqual(again, fixed);
});

test("release freezes the stroke and coasts to an exact stop; resuming continues the cycle", () => {
  const paddle = held("paddle", { forward: 1 });
  let s = createLocomotion();
  for (let i = 0; i < 240; i++) s = loco(s, { intent: paddle, mode: "PADDLE" });
  const cruise = s.speed;
  const frozenPhase = s.strokePhase;
  assert.ok(cruise > DEFAULT_PARAMS.paddleSpeed * 0.85, `at cruise before release (${cruise.toFixed(3)})`);

  // Release: no arm stroke, phase frozen, propulsion zero, monotonic glide.
  let prev = cruise;
  let sawFrozen = false;
  for (let i = 0; i < 600; i++) {
    s = loco(s, { mode: "LINEUP" });
    assert.equal(s.propulsion, 0, "no propulsion when released");
    assert.equal(s.strokeRate, 0, "no cadence when released");
    assert.equal(s.strokePhase, frozenPhase, "phase freezes while resting");
    if (s.speed > 0) sawFrozen = true;
    assert.ok(s.speed <= prev + 1e-12 && s.speed >= 0, "coasting decays monotonically");
    prev = s.speed;
  }
  assert.ok(sawFrozen, "board coasted before stopping");
  assert.equal(s.speed, 0, "exact stop");
  const restX = s.x;
  const restZ = s.z;
  for (let i = 0; i < 120; i++) s = loco(s, { mode: "LINEUP" });
  assert.equal(s.speed, 0, "no input means no drift");
  assert.equal(s.x, restX);
  assert.equal(s.z, restZ);
  assert.equal(s.strokePhase, frozenPhase, "phase still frozen at rest");

  // Resume: the cycle continues from the frozen phase with a smooth build-up.
  const beforeResume = s;
  s = loco(s, { intent: paddle, mode: "PADDLE" });
  const expectedPhase = (frozenPhase + DT * STROKE_RATE_MAX) % 1;
  assert.ok(Math.abs(s.strokePhase - expectedPhase) < 1e-12, "resume continues, never resets the phase");
  assert.ok(
    Math.abs(s.propulsion - strokePropulsion(expectedPhase)) < 1e-12,
    "resumed propulsion samples the continued curve",
  );
  assert.ok(s.speed > 0 && s.speed < 0.06, `resume builds from rest smoothly (${s.speed.toFixed(4)})`);
  assert.ok(s.speed < beforeResume.speed + 0.06, "no speed snap on resume");
});

test("assist and wave drives are prescribed drives, not stroke-modulated", () => {
  // Assist: constant target, untouched by the stroke curve, no phase movement.
  const target = DEFAULT_PARAMS.paddleSpeed;
  let s = createLocomotion();
  for (let i = 0; i < 600; i++) {
    s = loco(s, {
      mode: "PADDLE",
      assist: { targetSpeed: target, desiredYaw: 0, maxYawRate: 0, effort: 1, speedTauUp: 0.5, speedTauDown: 0.6 },
    });
    assert.equal(s.propulsion, 0, "assist drive has no stroke modulation");
    assert.equal(s.strokeRate, 0, "assist drive has no stroke cadence");
    assert.equal(s.strokePhase, STROKE_REST_PHASE, "assist drive leaves the phase untouched");
  }
  assert.ok(Math.abs(s.speed - target) < 1e-6, `assist reaches its exact target (${s.speed.toFixed(5)})`);

  // Wave drive in TAKEOFF: pushed speed untouched, phase untouched.
  let w = createLocomotion();
  for (let i = 0; i < 300; i++) {
    w = loco(w, { mode: "TAKEOFF", waveDrive: { strength: 1, driveSpeed: 4 } });
    assert.equal(w.propulsion, 0, "wave drive has no stroke modulation");
    assert.equal(w.strokeRate, 0);
    assert.equal(w.strokePhase, STROKE_REST_PHASE);
  }
  assert.ok(w.speed > 3.9 && w.speed < 4, `wave drive target untouched (${w.speed.toFixed(3)})`);

  // Manual paddle plus an active wave drive keeps the stronger drive.
  const paddle = held("paddle", { forward: 1 });
  let m = createLocomotion();
  for (let i = 0; i < 180; i++) m = loco(m, { intent: paddle, mode: "PADDLE" });
  const withWave = loco(m, {
    intent: paddle,
    mode: "PADDLE",
    waveDrive: { strength: 1, driveSpeed: 4 },
  });
  assert.ok(
    Math.abs(withWave.propulsion - strokePropulsion(withWave.strokePhase)) < 1e-12,
    "arm stroke still reported alongside wave drive",
  );
});

test("mode switches keep stroke phase and propulsion continuous", () => {
  const paddle = held("paddle", { forward: 1 });
  const diag = held("positioning", { forward: 0.7, lateral: 0.4, dirX: 0.5, dirY: -0.7 });
  let s = createLocomotion();
  for (let i = 0; i < 180; i++) s = loco(s, { intent: paddle, mode: "PADDLE" });
  const cruiseZ = s.z;
  assert.ok(cruiseZ < -2, "travelled while paddling");

  // PADDLE -> POSITIONING: diagonal paddle still strokes, but at its own
  // throttle and scaled target; phase and propulsion stay continuous.
  let prevPhase = s.strokePhase;
  let prevProp = s.propulsion;
  let prevSpeed = s.speed;
  for (let i = 0; i < 120; i++) {
    s = loco(s, { intent: diag, mode: "POSITIONING" });
    const dPhase = ((s.strokePhase - prevPhase + 1) % 1);
    assert.ok(dPhase >= 0 && dPhase <= STROKE_RATE_MAX * DT + 1e-9, "no phase jump");
    assert.ok(Math.abs(s.propulsion - prevProp) < 0.02, "propulsion continuous across the mode switch");
    assert.ok(Math.abs(s.speed - prevSpeed) < 0.03, "speed continuous across the mode switch");
    assert.ok(
      Math.abs(s.propulsion - strokePropulsion(s.strokePhase)) < 1e-12,
      "positioning paddling also uses the stroke curve",
    );
    prevPhase = s.strokePhase;
    prevProp = s.propulsion;
    prevSpeed = s.speed;
  }
  assert.ok(s.yaw > 0.1, "diagonal paddle still steers");
  assert.ok(s.x > 0.05, "diagonal paddle still moves laterally");

  // POSITIONING -> TURNING: arms stop, phase freezes at its current value.
  const frozenPhase = s.strokePhase;
  const turning = loco(s, { intent: held("turn", { turn: 1 }), mode: "TURNING", turnCommitted: true });
  assert.equal(turning.propulsion, 0, "turning stops the arm stroke");
  assert.equal(turning.strokeRate, 0);
  assert.equal(turning.strokePhase, frozenPhase, "phase holds through the turn");

  // TURNING -> PADDLE resumes from that exact phase.
  const resumed = loco(turning, { intent: paddle, mode: "PADDLE" });
  const expected = (frozenPhase + DT * strokeCadence(1)) % 1;
  assert.ok(Math.abs(resumed.strokePhase - expected) < 1e-12, "phase resumes from frozen value");
  assert.ok(resumed.speed >= 0 && resumed.speed < turning.speed + 0.08, "speed resumes smoothly");
});
