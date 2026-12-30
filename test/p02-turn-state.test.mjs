import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { createWave, sampleWave } from "../src/wave.ts";

const VIEW = 320;
const DT = 1 / 60;
const up = (speed = 180) => buildDragFrame(true, 0, -200, speed, VIEW);
const down = (speed = 180) => buildDragFrame(true, 0, 200, speed, VIEW);
const idle = () => idleFrame();
const EMPTY_FIELD = { activeWavesAt: () => [] };

function step(state, frame, t, field = EMPTY_FIELD) {
  return stepSurfer(state, frame, DT, t, field, DEFAULT_PARAMS);
}

test("state transitions follow drag sectors: LINEUP -> PADDLE / POSITIONING / TURNING", () => {
  let state = createSurfer();
  assert.equal(state.mode, "LINEUP");
  let res = step(state, up(), 0);
  state = res.state;
  assert.equal(state.mode, "PADDLE");
  res = step(state, buildDragFrame(true, 120, -120, 180, VIEW), 0.1);
  state = res.state;
  assert.equal(state.mode, "POSITIONING");
  res = step(state, idle(), 0.2);
  state = res.state;
  assert.equal(state.mode, "LINEUP");
  res = step(state, down(), 0.3);
  state = res.state;
  assert.equal(state.mode, "TURNING");
});

test("down-drag turn can be interrupted by pushing up; heading freezes intermediate", () => {
  let state = createSurfer();
  let res = { state, takeoff: false };
  for (let i = 0; i < 48; i++) {
    res = step(res.state, down(), i * DT);
    assert.equal(res.state.mode, "TURNING");
  }
  const yawAtInterrupt = res.state.locomotion.yaw;
  assert.ok(yawAtInterrupt > 0.3 && yawAtInterrupt < Math.PI - 0.6, `mid-turn yaw ${yawAtInterrupt}`);

  // Push up mid-turn without releasing: turn stops and paddling starts from
  // the current actual heading (never force-finishes the old turn).
  res = step(res.state, up(), 1.0);
  assert.equal(res.state.mode, "PADDLE");
  const yawAfterSwitch = res.state.locomotion.yaw;
  assert.ok(yawAfterSwitch < Math.PI - 0.5, "turn did not complete");
  const startPos = { x: res.state.locomotion.x, z: res.state.locomotion.z };
  for (let i = 0; i < 150; i++) {
    res = step(res.state, up(), 1.1 + i * DT);
  }
  state = res.state;
  assert.equal(state.mode, "PADDLE");
  assert.ok(state.locomotion.speed > 0.5, "paddling continues along intermediate heading");
  assert.ok(Math.abs(state.locomotion.yaw - yawAfterSwitch) < 0.4, "heading settles near intermediate angle");
  assert.ok(state.locomotion.yaw > 0.2 && state.locomotion.yaw < Math.PI - 0.4, `frozen yaw ${state.locomotion.yaw}`);
  // Moves along the partially turned heading (not straight out, not shoreward).
  assert.ok(state.locomotion.x > startPos.x + 0.1, "moves along intermediate x");
  assert.ok(state.locomotion.z < startPos.z - 0.1, "moves along intermediate z");
});

test("down-drag turn interrupted by release freezes heading and holds position", () => {
  let state = createSurfer();
  let res = { state, takeoff: false };
  for (let i = 0; i < 54; i++) res = step(res.state, down(), i * DT);
  const yawMid = res.state.locomotion.yaw;
  assert.ok(yawMid > 0.3 && yawMid < Math.PI - 0.5, `mid-turn yaw ${yawMid}`);
  res = step(res.state, idle(), 1.0);
  assert.equal(res.state.mode, "LINEUP");
  for (let i = 0; i < 240; i++) res = step(res.state, idle(), 1.1 + i * DT);
  state = res.state;
  assert.equal(state.mode, "LINEUP");
  const settledYaw = state.locomotion.yaw;
  assert.ok(settledYaw > 0.2 && settledYaw < Math.PI - 0.4, `interrupted yaw ${settledYaw}`);
  assert.ok(Math.abs(settledYaw - yawMid) < 0.45, "coasts a little then freezes");
  assert.equal(state.locomotion.speed, 0);
  assert.equal(state.locomotion.yawRate, 0);
  // After coasting stops, no further rotation or drift.
  const px = state.locomotion.x;
  const pz = state.locomotion.z;
  for (let i = 0; i < 120; i++) res = step(res.state, idle(), 6 + i * DT);
  assert.equal(res.state.locomotion.yaw, settledYaw);
  assert.equal(res.state.locomotion.x, px);
  assert.equal(res.state.locomotion.z, pz);

  // A fresh down-drag after leaving the sector resumes the turn from here.
  res = step(res.state, down(), 8);
  assert.equal(res.state.mode, "TURNING");
  assert.ok(res.state.locomotion.yaw >= settledYaw - 1e-6, "resumes from current intermediate heading");
});

test("completed turn disconnects: holding down does not re-trigger, fresh up paddles shoreward", () => {
  let state = createSurfer();
  let res = { state, takeoff: false };
  let t = 0;
  let wasTurning = false;
  let completedAt = -1;
  for (let i = 0; i < 600; i++) {
    res = step(res.state, down(), t);
    t += DT;
    if (res.state.mode === "TURNING") wasTurning = true;
    if (wasTurning && res.state.mode !== "TURNING") {
      completedAt = i;
      break;
    }
  }
  assert.ok(completedAt > 0, "turn completed");
  state = res.state;
  assert.equal(state.mode, "LINEUP");
  assert.equal(state.turnDisconnected, true);
  assert.ok(Math.abs(state.locomotion.yaw - Math.PI) < 0.03, `shore yaw ${state.locomotion.yaw}`);
  const parked = { x: state.locomotion.x, z: state.locomotion.z, yaw: state.locomotion.yaw };

  // Holding down after completion consumes nothing and never restarts turn.
  for (let i = 0; i < 180; i++) {
    res = step(res.state, down(), t);
    t += DT;
    assert.equal(res.state.mode, "LINEUP");
    assert.equal(res.state.turnDisconnected, true);
    assert.equal(res.state.locomotion.yaw, parked.yaw);
    assert.equal(res.state.locomotion.x, parked.x);
    assert.equal(res.state.locomotion.z, parked.z);
  }

  // Release, then a fresh push up is the commitment: paddle toward shore.
  res = step(res.state, idle(), t);
  t += DT;
  assert.equal(res.state.turnDisconnected, false);
  for (let i = 0; i < 6; i++) {
    res = step(res.state, up(), t);
    t += DT;
  }
  assert.equal(res.state.mode, "PADDLE");
  const z0 = res.state.locomotion.z;
  for (let i = 0; i < 120; i++) {
    res = step(res.state, up(), t);
    t += DT;
  }
  state = res.state;
  assert.equal(state.mode, "PADDLE");
  assert.ok(state.locomotion.speed > 0.5, "paddles after fresh up");
  assert.ok(state.locomotion.z > z0 + 0.3, "paddles toward shore (+z)");
});

test("auto pop-up: catch window takeoff enters TAKEOFF without input and raises pose", () => {
  // A slow-peeling wave puts the surfer on its unbroken face at (0, 0).
  const wave = createWave({
    id: "takeoff-wave",
    seed: "test",
    arrival: 100,
    height: 1.4,
    period: 9,
    peelAngle: 55,
    peelSpeed: 0.3,
    steepness: 0.8,
    shoulderLength: 50,
    consistency: 0.9,
    peakX: 10,
    peelDir: -1,
    quality: "good",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
  });
  const field = { activeWavesAt: () => [wave] };
  const sample = sampleWave(wave, 0, 0, 99);
  assert.ok(sample.face > 0.65 && sample.foam < 0.1, `synthetic face sample ${sample.face} ${sample.foam}`);

  let state = createSurfer();
  state = {
    ...state,
    mode: "PADDLE",
    locomotion: { ...state.locomotion, x: 0, z: 0, yaw: Math.PI, speed: 1.5 },
    pose: { ...state.pose, gazeYaw: Math.PI, bodyYaw: Math.PI, boardYaw: Math.PI },
  };
  let t = 99;
  let takeoffs = 0;
  let takeoffStep = -1;
  for (let i = 0; i < 180; i++) {
    const res = step(state, up(), t, field);
    state = res.state;
    t += DT;
    if (res.takeoff) {
      takeoffs++;
      takeoffStep = i;
    }
    if (state.mode === "TAKEOFF") break;
  }
  assert.equal(takeoffs, 1, "takeoff fires once");
  assert.ok(takeoffStep > 10, "takeoff needs sustained propulsion, not a single frame");
  assert.equal(state.mode, "TAKEOFF");
  assert.equal(state.catch.phase, "takeoff");
  assert.ok(state.catch.catchability >= 0 && state.catch.catchability <= 1);

  // No input required: pop-up rises progressively and latches.
  const pop0 = state.pose.popUp;
  for (let i = 0; i < 90; i++) {
    const res = step(state, idle(), t, field);
    assert.equal(res.takeoff, false);
    state = res.state;
    t += DT;
    assert.equal(state.mode, "TAKEOFF");
  }
  assert.ok(state.pose.popUp > pop0, "pop-up rises");
  assert.ok(state.pose.popUp > 0.6, `pop-up pose ${state.pose.popUp}`);
});
