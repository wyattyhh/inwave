import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer, AUTO_STROKES } from "../src/surfer.ts";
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
    lineupX: 0,
    lineupZ: 0,
  };
  let t = 17.4;
  const seen = [];
  let sawPaddleBack = false;
  let maxRoll = 0;
  let pushEndZ = state.locomotion.z;
  let settled = false;
  for (let i = 0; i < 1200; i++) {
    const frame = state.encounter || state.paddleBack || state.mode === "PUSH_OVER" || state.mode === "TURTLE_ROLL"
      ? idle()
      : up();
    state = stepSurfer(state, frame, DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
    if (state.encounter) {
      const key = `${state.encounter.kind}@${state.encounter.waveId}`;
      if (!seen.includes(key)) seen.push(key);
      pushEndZ = state.encounter.endZ;
    }
    if (state.paddleBack?.active) sawPaddleBack = true;
    maxRoll = Math.max(maxRoll, state.pose.roll);
    if (seen.length > 0 && state.mode === "LINEUP") {
      settled = true;
      break;
    }
  }
  return { state, seen, sawPaddleBack, maxRoll, pushEndZ, settled, wave };
}

test("M4: small oncoming wave pushes over, auto paddle-back returns to anchor", () => {
  const run = encounterRun(0.8);
  assert.deepEqual(run.seen, ["push-over@w-0.8"]);
  assert.equal(run.sawPaddleBack, true, "pushed surfer auto paddles back");
  assert.equal(run.maxRoll, 0, "push-over stays upright");
  assert.ok(run.pushEndZ > -8 + 0.1, "wave shoves the surfer shoreward");
  assert.equal(run.settled, true, "seamless loop back to waiting");
  assert.equal(run.state.mode, "LINEUP");
  assert.equal(run.state.locomotion.x, 0);
  assert.equal(run.state.locomotion.z, 0);
  assert.equal(run.state.locomotion.speed, 0);
  assert.equal(run.state.lastHandledWaveId, run.wave.id);
  assert.equal(AUTO_STROKES, 2);
});

test("M4: big oncoming wave triggers turtle-roll then auto paddle-back", () => {
  const small = encounterRun(0.8);
  const big = encounterRun(1.5);
  assert.deepEqual(big.seen, ["turtle-roll@w-1.5"]);
  assert.ok(big.maxRoll > Math.PI * 1.8, `turtle roll sweeps 360 deg, max roll ${big.maxRoll}`);
  assert.ok(big.pushEndZ > small.pushEndZ + 0.3, "big wave pushes the surfer further back");
  assert.equal(big.sawPaddleBack, true);
  assert.equal(big.settled, true);
  assert.equal(big.state.mode, "LINEUP");
  assert.equal(big.state.locomotion.x, 0);
  assert.equal(big.state.locomotion.z, 0);
  assert.equal(big.state.locomotion.speed, 0);
  assert.ok(big.state.pose.popUp < 0.05, "prone again after turtle-roll");
  assert.equal(big.state.pose.roll, 0);
});

test("M4: repeated push/turtle cycles with different waves never stick", () => {
  const waves = [
    makeWave(0.8, 20, "r1"),
    makeWave(1.5, 70, "r2"),
    makeWave(0.9, 120, "r3"),
  ];
  const field = {
    activeWavesAt: (t) => waves.filter((w) => t >= waveStartTime(w) && t <= w.endTime),
  };
  let state = createSurfer();
  let t = 0;
  const seen = [];
  let returns = 0;
  for (let i = 0; i < 60 * 170 && returns < 3; i++) {
    const frame = state.encounter || state.paddleBack || state.mode === "PUSH_OVER" || state.mode === "TURTLE_ROLL"
      ? idle()
      : up();
    state = stepSurfer(state, frame, DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
    if (state.encounter && !seen.some((s) => s.id === state.encounter.waveId)) {
      seen.push({ id: state.encounter.waveId, kind: state.encounter.kind });
    }
    if (state.mode === "LINEUP" && state.locomotion.speed === 0 && Math.abs(state.locomotion.x) < 1e-9 && Math.abs(state.locomotion.z) < 1e-9) {
      if (returns < seen.length) returns = seen.length;
    }
  }
  assert.deepEqual(seen.map((s) => s.kind), ["push-over", "turtle-roll", "push-over"]);
  assert.equal(returns, 3, "all three encounters returned to the anchor");
  assert.equal(state.mode, "LINEUP");
  assert.equal(state.locomotion.x, 0);
  assert.equal(state.locomotion.z, 0);
  assert.equal(state.locomotion.speed, 0);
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
  assert.equal(state.paddleBack, null);
  assert.equal(state.pose.popUp, 0);
});
