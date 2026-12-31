import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { createWave, waveStartTime, WaveField } from "../src/wave.ts";

const VIEW = 320;
const DT = 1 / 60;
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
const idle = () => idleFrame();

function makeWave(height, arrival, id) {
  return createWave({
    id,
    seed: "m4-test",
    arrival,
    height,
    period: 9,
    peelAngle: 55,
    peelSpeed: 2.2,
    steepness: 0.8,
    shoulderLength: 40,
    consistency: 0.9,
    peakX: 10,
    peelDir: -1,
    quality: "good",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
  });
}

function encounterRun(height) {
  const wave = makeWave(height, 20, `w-${height}`);
  const field = { activeWavesAt: (t) => (t >= waveStartTime(wave) && t <= wave.endTime ? [wave] : []) };
  let state = {
    ...createSurfer(),
    mode: "PADDLE",
    locomotion: { ...createSurfer().locomotion, x: 0, z: -8, yaw: 0, speed: 1.2 },
  };
  let t = 17.4;
  const seen = [];
  let maxRoll = 0;
  let pushEndZ = state.locomotion.z;
  let settled = false;
  for (let i = 0; i < 1200; i++) {
    const frame = state.encounter || state.mode === "PUSH_OVER" || state.mode === "TURTLE_ROLL"
      ? idle()
      : up();
    state = stepSurfer(state, frame, DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
    if (state.encounter) {
      const key = `${state.encounter.kind}@${state.encounter.waveId}`;
      if (!seen.includes(key)) seen.push(key);
      pushEndZ = state.encounter.endZ;
    }
    maxRoll = Math.max(maxRoll, state.pose.roll);
    if (seen.length > 0 && state.mode === "LINEUP") {
      settled = true;
      break;
    }
  }
  return { state, seen, maxRoll, pushEndZ, settled, wave };
}

test("M4: small oncoming wave pushes over and the surfer recovers prone in place", () => {
  const run = encounterRun(0.8);
  assert.deepEqual(run.seen, ["push-over@w-0.8"]);
  assert.equal(run.maxRoll, 0, "push-over stays upright");
  assert.ok(run.pushEndZ > -8 + 0.1, "wave shoves the surfer shoreward");
  assert.equal(run.settled, true, "seamless recovery to waiting");
  assert.equal(run.state.mode, "LINEUP");
  // No automatic paddle-back (owner 2026-12-31): the surfer stays exactly
  // where the water left them and drifts nowhere while idle.
  assert.equal(run.state.locomotion.x, 0);
  assert.ok(Math.abs(run.state.locomotion.z - run.pushEndZ) < 1e-6, `stays at the push position ${run.state.locomotion.z}`);
  assert.equal(run.state.locomotion.speed, 0);
  assert.equal(run.state.lastHandledWaveId, run.wave.id);
});

test("M4: big oncoming wave triggers turtle-roll then recovers prone in place", () => {
  const small = encounterRun(0.8);
  // 3.0 m sits above the default pushOverHeight 2.4 (raised with the taller
  // default sets); 0.8 m stays a push-over.
  const big = encounterRun(3.0);
  assert.deepEqual(big.seen, ["turtle-roll@w-3"]);
  assert.ok(big.maxRoll > Math.PI * 1.8, `turtle roll sweeps 360 deg, max roll ${big.maxRoll}`);
  assert.ok(big.pushEndZ > small.pushEndZ + 0.3, "big wave pushes the surfer further back");
  assert.equal(big.settled, true);
  assert.equal(big.state.mode, "LINEUP");
  assert.ok(Math.abs(big.state.locomotion.z - big.pushEndZ) < 1e-6, "stays where the roll ended");
  assert.equal(big.state.locomotion.speed, 0);
  assert.ok(big.state.pose.popUp < 0.05, "prone again after turtle-roll");
  assert.equal(big.state.pose.roll, 0);
});

test("M4: repeated push/turtle cycles with different waves never stick", () => {
  const waves = [
    makeWave(0.8, 20, "r1"),
    makeWave(3.0, 45, "r2"),
    makeWave(0.9, 70, "r3"),
  ];
  const field = {
    activeWavesAt: (t) => waves.filter((w) => t >= waveStartTime(w) && t <= w.endTime),
  };
  let state = createSurfer();
  let t = 0;
  const seen = [];
  let settledAt = -1;
  for (let i = 0; i < 60 * 170 && settledAt < 0; i++) {
    const frame = state.encounter || state.mode === "PUSH_OVER" || state.mode === "TURTLE_ROLL"
      ? idle()
      : up();
    state = stepSurfer(state, frame, DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
    if (state.encounter && !seen.some((s) => s.id === state.encounter.waveId)) {
      seen.push({ id: state.encounter.waveId, kind: state.encounter.kind });
    }
    if (seen.length >= 3 && state.mode === "LINEUP" && state.locomotion.speed === 0) {
      settledAt = t;
      break;
    }
  }
  assert.deepEqual(seen.map((s) => s.kind), ["push-over", "turtle-roll", "push-over"]);
  assert.ok(settledAt > 0, "all three encounters recovered prone in place");
  assert.equal(state.mode, "LINEUP");
  assert.equal(state.locomotion.speed, 0);
  // The manual paddle-out (player dragging forward) restarts cleanly each
  // cycle; idle after recovery never drifts.
  const z0 = state.locomotion.z;
  for (let i = 0; i < 300; i++) {
    state = stepSurfer(state, idle(), DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
    assert.equal(state.mode, "LINEUP");
    assert.equal(state.locomotion.speed, 0);
    assert.equal(state.locomotion.z, z0);
  }
});

test("M4: 15-minute unattended idle soak stays calm and drift-free in LINEUP", () => {
  const field = new WaveField(DEFAULT_PARAMS, "m4-soak");
  let state = createSurfer();
  const frame = idle();
  let takeoffs = 0;
  for (let i = 0; i < 900 * 60; i++) {
    const res = stepSurfer(state, frame, DT, i * DT, field, DEFAULT_PARAMS);
    state = res.state;
    if (res.takeoff) takeoffs++;
    assert.equal(state.mode, "LINEUP");
    assert.equal(state.locomotion.x, 0);
    assert.equal(state.locomotion.z, 0);
    assert.equal(state.locomotion.speed, 0);
  }
  assert.equal(takeoffs, 0);
  assert.equal(state.encounter, null);
  assert.equal(state.outcome, null);
  assert.equal(state.pose.popUp, 0);
});
