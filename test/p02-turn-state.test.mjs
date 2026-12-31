import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { TURN_COMMIT_ANGLE, createSurfer, stepSurfer } from "../src/surfer.ts";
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

test("drag up during the seated pull aborts back to sitting facing the sea", () => {
  let state = createSurfer();
  let res = { state, takeoff: false };
  for (let i = 0; i < 48; i++) {
    res = step(res.state, down(), i * DT);
    assert.equal(res.state.mode, "TURNING");
  }
  const yawMid = res.state.locomotion.yaw;
  assert.ok(yawMid > 0.3 && yawMid < Math.PI - 0.6, `mid-turn yaw ${yawMid}`);

  // Drag up mid-turn: the pull is aborted and the board turns back to the
  // seaward sitting lineup instead of paddling off sideways.
  res = step(res.state, up(), 1.0);
  assert.equal(res.state.mode, "TURNING");
  assert.equal(res.state.turnBack, true);
  let t = 1.0 + DT;
  for (let i = 0; i < 600 && res.state.mode !== "LINEUP"; i++) {
    res = step(res.state, idle(), t);
    t += DT;
  }
  state = res.state;
  assert.equal(state.mode, "LINEUP");
  assert.equal(state.turnBack, false);
  assert.ok(Math.abs(state.locomotion.yaw) < 0.03, `faces sea again, yaw ${state.locomotion.yaw}`);
  assert.ok(state.pose.sit > 0.5, "still sitting");
  assert.equal(state.locomotion.speed, 0);
});

test("released pull after the commit threshold finishes the turn; a tiny flick eases back", () => {
  // A normal drag (held ~0.8 s) then released: the turn keeps going on its own
  // and commits into lie-down + automatic chase.
  let state = createSurfer();
  let res = { state, takeoff: false };
  let t = 0;
  for (let i = 0; i < 48; i++) {
    res = step(res.state, down(), t);
    t += DT;
  }
  assert.ok(res.state.mode === "TURNING");
  assert.ok(res.state.locomotion.yaw > TURN_COMMIT_ANGLE, `past commit threshold ${res.state.locomotion.yaw}`);
  let reachedLie = false;
  for (let i = 0; i < 600; i++) {
    res = step(res.state, idle(), t);
    t += DT;
    if (res.state.mode === "LIE_DOWN") {
      reachedLie = true;
      break;
    }
    assert.equal(res.state.mode, "TURNING");
  }
  assert.ok(reachedLie, "released pull commits into LIE_DOWN");
  assert.ok(Math.abs(res.state.locomotion.yaw - Math.PI) < 0.03, `shore yaw ${res.state.locomotion.yaw}`);
  for (let i = 0; i < 120; i++) {
    res = step(res.state, idle(), t);
    t += DT;
  }
  assert.equal(res.state.mode, "CHASE");

  // Tiny flick: released before the commit threshold → eases back to the sea.
  let flick = createSurfer();
  let r2 = { state: flick, takeoff: false };
  let t2 = 0;
  for (let i = 0; i < 3; i++) {
    r2 = step(r2.state, down(), t2);
    t2 += DT;
  }
  assert.ok(Math.abs(r2.state.locomotion.yaw) < TURN_COMMIT_ANGLE, "flick below threshold");
  let backToLineup = false;
  for (let i = 0; i < 600; i++) {
    r2 = step(r2.state, idle(), t2);
    t2 += DT;
    if (r2.state.mode === "LINEUP") {
      backToLineup = true;
      break;
    }
  }
  assert.ok(backToLineup, "uncommitted flick eases back to LINEUP");
  assert.ok(Math.abs(r2.state.locomotion.yaw) < 0.03, `faces sea ${r2.state.locomotion.yaw}`);
  assert.ok(r2.state.pose.sit > 0.5, "sitting");
});

test("completed turn starts automatic chase hands-free; abort turn-back returns to sitting lineup", () => {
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
  assert.equal(state.mode, "LIE_DOWN");
  assert.equal(state.turnDisconnected, true);
  assert.ok(Math.abs(state.locomotion.yaw - Math.PI) < 0.03, `shore yaw ${state.locomotion.yaw}`);

  // Holding down after completion consumes nothing: the lie-down starts and
  // the automatic catch paddle takes over without any further input.
  for (let i = 0; i < 180; i++) {
    res = step(res.state, down(), t);
    t += DT;
    assert.equal(res.state.turnDisconnected, true);
    assert.ok(Math.abs(res.state.locomotion.yaw - Math.PI) < 0.05, "chase keeps shore heading");
    assert.notEqual(res.state.mode, "TURNING");
  }
  state = res.state;
  assert.equal(state.mode, "CHASE");
  const chaseZ = state.locomotion.z;
  assert.ok(state.locomotion.speed > 0.5, "auto chase builds speed");

  // Release: chase continues hands-free toward shore.
  res = step(res.state, idle(), t);
  t += DT;
  assert.equal(res.state.turnDisconnected, false);
  const z0 = res.state.locomotion.z;
  for (let i = 0; i < 120; i++) {
    res = step(res.state, idle(), t);
    t += DT;
  }
  state = res.state;
  assert.equal(state.mode, "CHASE");
  assert.ok(state.locomotion.z > z0 + 0.5, `paddles toward shore (+z), z0=${z0}`);
  assert.ok(chaseZ < z0, "chase had already advanced shoreward");

  // Fresh pull down during the chase aborts: turn back seaward, then sit.
  res = step(res.state, down(), t);
  t += DT;
  assert.equal(res.state.mode, "TURNING");
  assert.equal(res.state.turnBack, true);
  for (let i = 0; i < 600 && res.state.mode !== "LINEUP"; i++) {
    res = step(res.state, down(), t);
    t += DT;
  }
  state = res.state;
  assert.equal(state.mode, "LINEUP");
  assert.equal(state.turnBack, false);
  assert.ok(Math.abs(state.locomotion.yaw) < 0.03, `faces seaward after abort, yaw ${state.locomotion.yaw}`);
  assert.ok(state.pose.sit > 0.5, "sitting back up in lineup");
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
