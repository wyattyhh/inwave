import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { CHASE, createSurfer, stepSurfer, setOutcomeOverride } from "../src/surfer.ts";
import { createWave, sampleWave } from "../src/wave.ts";
import { wrapAngle } from "../src/state-machine.ts";

const VIEW = 320;
const DT = 1 / 60;
const up = (speed = 180) => buildDragFrame(true, 0, -200, speed, VIEW);
const down = (speed = 180) => buildDragFrame(true, 0, 200, speed, VIEW);
const idle = () => idleFrame();
const EMPTY_FIELD = { activeWavesAt: () => [] };

function step(state, frame, t, field = EMPTY_FIELD) {
  return stepSurfer(state, frame, DT, t, field, DEFAULT_PARAMS);
}

const HOLD_STEPS = Math.ceil(DEFAULT_PARAMS.turnHoldProne / DT) + 3;
const SIT_STEPS = Math.ceil(DEFAULT_PARAMS.sitUpHold / DT);

test("prone sectors: LINEUP -> PADDLE / POSITIONING; a down drag begins a hold", () => {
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
  // A down drag alone stays prone: the hold has not reached the sit-up
  // threshold yet.
  res = step(state, down(), 0.3);
  state = res.state;
  assert.equal(state.mode, "LINEUP");
  assert.ok(Math.abs(state.locomotion.yaw) < 0.01, "a lone down drag does not turn the board");
});

test("hold thresholds: prone sit-up at sitUpHold, pivot commit at turnHoldProne", () => {
  let state = createSurfer();
  let res = { state, takeoff: false };
  for (let i = 0; i < SIT_STEPS - 1; i++) {
    res = step(res.state, down(), i * DT);
    assert.equal(res.state.mode, "LINEUP", "below the sit-up hold nothing happens");
  }
  res = step(res.state, down(), SIT_STEPS * DT);
  assert.equal(res.state.mode, "SITTING", "holding the pull sits the surfer up");
  // Release between the thresholds: stays sitting facing the sea.
  res = step(res.state, idle(), 1.0);
  assert.equal(res.state.mode, "SITTING");
  let t = 1.0 + DT;
  for (let i = 0; i < 120; i++) {
    res = step(res.state, idle(), t);
    t += DT;
    assert.equal(res.state.mode, "SITTING", "sitting is a stable rest state");
  }
  assert.ok(res.state.pose.sit > 0.9, `sitting pose settles ${res.state.pose.sit}`);

  // Continue the same hold: the pivot commits at the full prone hold time.
  let hold = createSurfer();
  let r2 = { state: hold, takeoff: false };
  for (let i = 0; i < HOLD_STEPS; i++) {
    r2 = step(r2.state, down(), i * DT);
  }
  assert.equal(r2.state.mode, "TURNING", "holding to turnHoldProne commits the pivot");
  assert.equal(r2.state.turnBack, false);
  assert.equal(r2.state.turnDisconnected, true, "the gesture is consumed by the commit");
});

test("release before the sit-up threshold is nothing: the surfer stays prone", () => {
  let state = createSurfer();
  let res = { state, takeoff: false };
  for (let i = 0; i < Math.floor(SIT_STEPS / 2); i++) {
    res = step(res.state, down(), i * DT);
  }
  assert.equal(res.state.mode, "LINEUP");
  res = step(res.state, idle(), 0.5);
  assert.equal(res.state.mode, "LINEUP");
  assert.ok(res.state.pose.sit < 0.35, `still prone ${res.state.pose.sit}`);
  assert.equal(res.state.locomotion.yaw, 0, "no accidental yaw");
});

test("drag up during the committed pivot interrupts back to sitting facing the sea", () => {
  let state = createSurfer();
  let res = { state, takeoff: false };
  for (let i = 0; i < HOLD_STEPS + 30; i++) {
    res = step(res.state, down(), i * DT);
  }
  assert.equal(res.state.mode, "TURNING");
  const yawMid = res.state.locomotion.yaw;
  assert.ok(yawMid > 0.25 && yawMid < Math.PI - 0.6, `mid-pivot yaw ${yawMid}`);

  // Drag up mid-pivot: the pivot is aborted and the board turns back to the
  // seaward sitting pose instead of paddling off sideways.
  res = step(res.state, up(), 1.0);
  assert.equal(res.state.mode, "TURNING");
  assert.equal(res.state.turnBack, true);
  let t = 1.0 + DT;
  for (let i = 0; i < 600 && res.state.mode !== "SITTING"; i++) {
    res = step(res.state, idle(), t);
    t += DT;
  }
  state = res.state;
  assert.equal(state.mode, "SITTING");
  assert.equal(state.turnBack, false);
  assert.ok(Math.abs(state.locomotion.yaw) < 0.03, `faces sea again, yaw ${state.locomotion.yaw}`);
  assert.ok(state.pose.sit > 0.5, "still sitting");
  assert.equal(state.locomotion.speed, 0);
});

test("committed pivot completes into READY facing shore; forward drag starts the chase", () => {
  let state = createSurfer();
  let res = { state, takeoff: false };
  let t = 0;
  let wasTurning = false;
  let completedAt = -1;
  for (let i = 0; i < 900; i++) {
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
  assert.equal(state.mode, "READY");
  assert.equal(state.turnDisconnected, true);
  assert.ok(Math.abs(state.locomotion.yaw - Math.PI) < 0.03, `shore yaw ${state.locomotion.yaw}`);

  // The chase does NOT start by itself: waiting idle (or holding the consumed
  // pull) keeps the surfer in READY facing shore.
  let tAfter = t;
  for (let i = 0; i < 240; i++) {
    res = step(res.state, idle(), tAfter);
    tAfter += DT;
    assert.equal(res.state.mode, "READY", "READY waits for the player");
  }
  for (let i = 0; i < 60; i++) {
    res = step(res.state, down(), tAfter);
    tAfter += DT;
    assert.equal(res.state.mode, "READY", "a consumed pull does not retrigger anything");
  }

  // A forward drag starts the lie-down/kick and the catch paddle takes over
  // hands-free. The chase carries only a slight shoulder-ward heading assist,
  // never a full turn away from shore.
  res = step(res.state, up(), tAfter);
  tAfter += DT;
  assert.equal(res.state.mode, "LIE_DOWN", "forward drag starts the catch paddle");
  for (let i = 0; i < 180; i++) {
    res = step(res.state, idle(), tAfter);
    tAfter += DT;
    assert.equal(res.state.turnDisconnected, false);
    const yawOff = Math.abs(wrapAngle(res.state.locomotion.yaw - Math.PI));
    assert.ok(yawOff <= CHASE.shoulderAssist + 0.05, `chase keeps a near-shore heading (${yawOff.toFixed(3)} rad)`);
    assert.notEqual(res.state.mode, "TURNING");
  }
  state = res.state;
  assert.equal(state.mode, "CHASE");
  assert.ok(
    Math.abs(wrapAngle(state.locomotion.yaw - (Math.PI + CHASE.shoulderAssist))) < 0.05,
    `chase eases toward the shoulder line (${state.locomotion.yaw.toFixed(3)})`,
  );
  const chaseZ = state.locomotion.z;
  assert.ok(state.locomotion.speed > 0.5, "chase builds speed hands-free");

  // Release: chase continues hands-free toward shore.
  res = step(res.state, idle(), tAfter);
  tAfter += DT;
  const z0 = res.state.locomotion.z;
  for (let i = 0; i < 120; i++) {
    res = step(res.state, idle(), tAfter);
    tAfter += DT;
  }
  state = res.state;
  assert.equal(state.mode, "CHASE");
  assert.ok(state.locomotion.z > z0 + 0.5, `paddles toward shore (+z), z0=${z0}`);
  assert.ok(chaseZ < z0, "chase had already advanced shoreward");

  // Fresh pull down during the chase aborts: turn back seaward, then sit.
  res = step(res.state, down(), tAfter);
  tAfter += DT;
  assert.equal(res.state.mode, "TURNING");
  assert.equal(res.state.turnBack, true);
  for (let i = 0; i < 600 && res.state.mode !== "SITTING"; i++) {
    res = step(res.state, down(), tAfter);
    tAfter += DT;
  }
  state = res.state;
  assert.equal(state.mode, "SITTING");
  assert.equal(state.turnBack, false);
  assert.ok(Math.abs(state.locomotion.yaw) < 0.03, `faces seaward after abort, yaw ${state.locomotion.yaw}`);
  assert.ok(state.pose.sit > 0.5, "sitting back up facing the sea");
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
  // The window decides when a catch is possible; force the sampled outcome to
  // a ride so this test exercises the deterministic takeoff machinery.
  setOutcomeOverride(() => "ride");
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
  setOutcomeOverride(null);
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
