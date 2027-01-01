import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, recommendedTakeoffAngle, stepSurfer, setOutcomeOverride } from "../src/surfer.ts";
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

const SIT_STEPS = Math.ceil(DEFAULT_PARAMS.turnHold / DT);
const TRIGGER_STEPS = SIT_STEPS + 2;

test("prone sectors: LINEUP -> PADDLE / POSITIONING; a down swipe sits up immediately", () => {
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

  // A down swipe/drag sits up immediately; the board heading keeps its
  // inertia and does not turn on the sit-up itself.
  res = step(state, down(), 0.3);
  state = res.state;
  assert.equal(state.mode, "SITTING", "a fresh down swipe sits the surfer up immediately");
  assert.ok(state.pose.sit > 0.99, `sit posture snaps on input ${state.pose.sit}`);
  assert.ok(state.holdTime > 0, "hold progress is tracked");
  assert.ok(Math.abs(state.locomotion.yaw) < 0.01, "a lone down swipe does not turn the board");
});

test("swipe-down sits up immediately; continuing the hold commits the pivot at turnHold", () => {
  let state = createSurfer();
  let res = step(state, down(), 0);
  assert.equal(res.state.mode, "SITTING", "the first down input frame sits the surfer up");
  assert.equal(res.state.pose.sit, 1, "sit posture is immediate (no slow ramp)");
  assert.ok(Math.abs(res.state.locomotion.yaw) < 0.01, "board yaw still starts from rest");
  for (let i = 1; i < SIT_STEPS - 1; i++) {
    res = step(res.state, down(), i * DT);
    assert.equal(res.state.mode, "SITTING", `seated while the hold builds (${i})`);
    assert.equal(res.state.turnDisconnected, false, "same held gesture continues");
  }
  // Release before the pivot commits: stays sitting facing the sea.
  for (let i = 0; i < 60; i++) {
    res = step(res.state, idle(), 1 + i * DT);
  }
  assert.equal(res.state.mode, "SITTING", "release before turnHold stays seated");
  assert.ok(res.state.pose.sit > 0.99, `sitting pose holds ${res.state.pose.sit}`);

  // Keep holding past the 0.8 s anticipation beat: the pivot triggers right
  // out of the sit-up (one fluid motion, no 2.5 s seated stop).
  let hold = createSurfer();
  let r2 = { state: hold, takeoff: false };
  for (let i = 0; i < TRIGGER_STEPS; i++) {
    r2 = step(r2.state, down(), i * DT);
  }
  assert.equal(r2.state.mode, "TURNING", "holding past turnHold triggers the pivot");
  assert.equal(r2.state.turnBack, false);
  assert.equal(r2.state.turnDisconnected, true, "the gesture is consumed by the trigger");
});

test("swipe-down interrupts paddling into immediate sitting while the board keeps gliding", () => {
  let state = createSurfer();
  let res = { state, takeoff: false };
  // Build forward speed while prone.
  for (let i = 0; i < 90; i++) {
    res = step(res.state, up(), i * DT);
  }
  state = res.state;
  assert.equal(state.mode, "PADDLE");
  const speedBefore = state.locomotion.speed;
  assert.ok(speedBefore > 0.4, `cruising ${speedBefore}`);
  // A down swipe sits the body up on the same frame; only the board keeps its
  // acceleration/glide inertia (no speed or heading snap).
  res = step(state, down(), 1.5);
  state = res.state;
  assert.equal(state.mode, "SITTING");
  assert.equal(state.pose.sit, 1, "body sits up immediately on input");
  assert.ok(state.locomotion.speed > speedBefore * 0.93, `board keeps gliding ${state.locomotion.speed}`);
  assert.ok(Math.abs(wrapAngle(state.locomotion.yaw)) < 0.01, "board heading still starts from rest");
  const zSit = state.locomotion.z;
  res = step(state, idle(), 1.5 + DT);
  assert.ok(res.state.locomotion.z < zSit, "board still coasts forward after the body sits up");
  assert.equal(res.state.mode, "SITTING");
});

test("short swipe-down sits up immediately and stays sitting on release", () => {
  let state = createSurfer();
  let res = step(state, down(), 0);
  assert.equal(res.state.mode, "SITTING");
  res = step(res.state, idle(), 0.5);
  assert.equal(res.state.mode, "SITTING");
  assert.ok(res.state.pose.sit > 0.99, `stays sitting ${res.state.pose.sit}`);
  assert.equal(res.state.locomotion.yaw, 0, "no accidental yaw");
});

test("sitting + swipe up lies prone; sitting idle stays seated", () => {
  let state = createSurfer();
  let res = step(state, down(), 0);
  state = res.state;
  assert.equal(state.mode, "SITTING", "a down swipe sits up immediately");
  // Release on the beat: stays seated facing the sea.
  for (let i = 0; i < 120; i++) {
    state = step(state, idle(), 1 + i * DT).state;
    assert.equal(state.mode, "SITTING", "sitting is a stable rest state");
  }
  assert.ok(state.pose.sit > 0.9, `sitting pose settles ${state.pose.sit}`);

  state = step(state, up(), 3.5).state;
  assert.equal(state.mode, "PADDLE", "sitting + swipe up lies prone and paddles");
  state = step(state, idle(), 3.6).state;
  assert.equal(state.mode, "LINEUP", "release settles prone in the lineup");
});

test("committed pivot is uninterruptible: drag up, release and pull all keep turning to READY", () => {
  let state = createSurfer();
  let res = { state, takeoff: false };
  for (let i = 0; i < TRIGGER_STEPS + 30; i++) {
    res = step(res.state, down(), i * DT);
  }
  assert.equal(res.state.mode, "TURNING");
  const yawMid = res.state.locomotion.yaw;
  assert.ok(yawMid > 0.25 && yawMid < Math.PI - 0.6, `mid-pivot yaw ${yawMid}`);

  // Drag up mid-pivot: the trigger is committed, so the pivot continues to
  // shore instead of aborting or paddling off sideways.
  res = step(res.state, up(), 1.0);
  assert.equal(res.state.mode, "TURNING");
  assert.equal(res.state.turnBack, false);
  assert.ok(res.state.locomotion.yaw >= yawMid, "heading keeps turning shoreward");
  let t = 1.0 + DT;
  for (let i = 0; i < 600 && res.state.mode !== "READY"; i++) {
    res = step(res.state, i % 2 === 0 ? up() : down(), t);
    t += DT;
    if (res.state.mode === "TURNING") {
      assert.equal(res.state.turnBack, false, "no input can turn the committed pivot back");
    }
  }
  state = res.state;
  assert.equal(state.mode, "READY");
  assert.ok(Math.abs(wrapAngle(state.locomotion.yaw - Math.PI)) < 0.03, `faces shore, yaw ${state.locomotion.yaw}`);
  assert.ok(state.pose.sit < 0.99, "auto-lie starts right out of the turn");
});

test("prone -> pull -> turn is one continuous motion; completion auto-lies prone and forward drag starts the chase", () => {
  let state = createSurfer();
  let res = { state, takeoff: false };
  let t = 0;
  let wasTurning = false;
  let completedAt = -1;
  let sitFrames = 0;
  let firstSitFrame = -1;
  let prevPivot = 0;
  for (let i = 0; i < 900; i++) {
    res = step(res.state, down(), t);
    t += DT;
    if (res.state.mode === "SITTING") {
      sitFrames++;
      if (firstSitFrame < 0) firstSitFrame = i;
    }
    if (res.state.mode === "TURNING") {
      wasTurning = true;
      assert.ok(res.state.pose.pivot >= prevPivot - 0.02, "pivot weight-back does not dip at the trigger");
    }
    prevPivot = res.state.pose.pivot;
    if (wasTurning && res.state.mode !== "TURNING") {
      completedAt = i;
      break;
    }
  }
  assert.ok(completedAt > 0, "turn completed");
  assert.equal(firstSitFrame, 0, "the down swipe sits the surfer up immediately");
  assert.ok(
    sitFrames >= SIT_STEPS - 1 && sitFrames <= SIT_STEPS + 2,
    `the hold builds seated for ~turnHold then pivots fluidly (${sitFrames} SITTING frames)`,
  );
  state = res.state;
  assert.equal(state.mode, "READY");
  assert.equal(state.turnDisconnected, true);
  assert.ok(Math.abs(state.locomotion.yaw - Math.PI) < 0.03, `shore yaw ${state.locomotion.yaw}`);

  // The chase does NOT start by itself: holding the still-consumed pull from
  // the pivot (turnDisconnected=true) keeps the surfer in READY, and the
  // surfer auto-lies prone out of the seated pivot (no seated stop waiting
  // for input). A fresh pull-back after release is a new gesture and turns
  // back seaward (covered in its own regression test below).
  let tAfter = t;
  for (let i = 0; i < 60; i++) {
    res = step(res.state, down(), tAfter);
    tAfter += DT;
    assert.equal(res.state.mode, "READY", "the consumed pull does not retrigger anything");
  }
  for (let i = 0; i < 240; i++) {
    res = step(res.state, idle(), tAfter);
    tAfter += DT;
    assert.equal(res.state.mode, "READY", "READY waits for the player");
  }
  assert.ok(res.state.pose.sit < 0.15, `READY auto-lies prone ${res.state.pose.sit}`);
  assert.ok(res.state.pose.pivot < 0.05, `pivot settles prone ${res.state.pose.pivot}`);

  // A forward drag starts the lie-down/kick and the catch paddle takes over
  // hands-free. The chase auto-applies the board profile takeoff angle toward
  // the wave side (15 deg for the funboard reef, capped at 30 deg).
  res = step(res.state, up(), tAfter);
  tAfter += DT;
  assert.equal(res.state.mode, "LIE_DOWN", "forward swipe manually starts the chase");
  state = res.state;
  for (let i = 0; i < 180; i++) {
    state = step(state, idle(), tAfter).state;
    tAfter += DT;
    assert.equal(state.turnDisconnected, false);
    const yawOff = Math.abs(wrapAngle(state.locomotion.yaw - Math.PI));
    const profileAngle = Math.abs(recommendedTakeoffAngle(DEFAULT_PARAMS.peelDir, DEFAULT_PARAMS));
    assert.ok(yawOff <= profileAngle + 0.05, `chase stays on the capped profile line (${yawOff.toFixed(3)} rad)`);
    assert.notEqual(state.mode, "TURNING");
  }
  assert.equal(state.mode, "CHASE");
  const expectedYaw = Math.PI + recommendedTakeoffAngle(DEFAULT_PARAMS.peelDir, DEFAULT_PARAMS);
  assert.ok(
    Math.abs(wrapAngle(state.locomotion.yaw - expectedYaw)) < 0.05,
    `chase settles on the auto profile takeoff line (${state.locomotion.yaw.toFixed(3)})`,
  );
  assert.ok(state.locomotion.speed > 0.5, "chase builds speed hands-free");

  // Release: chase continues hands-free toward shore.
  state = step(state, idle(), tAfter).state;
  tAfter += DT;
  const z0 = state.locomotion.z;
  for (let i = 0; i < 120; i++) {
    state = step(state, idle(), tAfter).state;
    tAfter += DT;
  }
  assert.equal(state.mode, "CHASE");
  assert.ok(state.locomotion.z > z0 + 0.5, `paddles toward shore (+z), z0=${z0}`);

  // Fresh pull down during the chase aborts: turn back seaward, then sit.
  state = step(state, down(), tAfter).state;
  tAfter += DT;
  assert.equal(state.mode, "TURNING");
  assert.equal(state.turnBack, true);
  for (let i = 0; i < 600 && state.mode !== "SITTING"; i++) {
    state = step(state, down(), tAfter).state;
    tAfter += DT;
  }
  assert.equal(state.mode, "SITTING");
  assert.equal(state.turnBack, false);
  assert.ok(Math.abs(state.locomotion.yaw) < 0.03, `faces seaward after abort, yaw ${state.locomotion.yaw}`);
  assert.ok(state.pose.sit > 0.5, "sitting back up facing the sea");
});

test("hold anticipation: nose/weight progress builds through 0.8 s, release eases it back", () => {
  let state = createSurfer();
  let t = 0;
  let prevPivot = state.pose.pivot;
  const samples = [];
  const holdSteps = Math.floor(DEFAULT_PARAMS.turnHold / DT) - 2;
  for (let i = 0; i < holdSteps; i++) {
    state = step(state, down(), t).state;
    t += DT;
    assert.equal(state.mode, "SITTING", "sits up immediately before the 0.8 s beat");
    assert.equal(state.pose.sit, 1, "sitting posture is immediate on input");
    assert.ok(state.holdTime > 0, "hold progress is tracked");
    assert.ok(state.pose.pivot >= prevPivot - 1e-9, `anticipation rises monotonically (${state.pose.pivot})`);
    prevPivot = state.pose.pivot;
    samples.push(state.pose.pivot);
  }
  assert.ok(samples[0] > 0 && samples[0] < 0.05, `early progress starts gently ${samples[0]}`);
  assert.ok(
    samples[samples.length - 1] > samples[0] * 5 && samples[samples.length - 1] > 0.3,
    `anticipation is clearly visible before trigger ${samples[samples.length - 1]}`,
  );

  // Release before turnHold: interruptible, pivot eases back (no snap to 0)
  // and the surfer remains sitting facing the sea.
  state = step(state, idle(), t).state;
  t += DT;
  assert.equal(state.mode, "SITTING", "release before 0.8 s cancels the pivot hold, staying seated");
  assert.equal(state.holdTime, 0);
  assert.ok(state.pose.pivot > 0.1, "anticipation eases back instead of snapping");
  const afterRelease = state.pose.pivot;
  state = step(state, idle(), t).state;
  t += DT;
  assert.ok(state.pose.pivot < afterRelease && state.pose.pivot > 0, "release decays smoothly");
  for (let i = 0; i < 180; i++) {
    state = step(state, idle(), t).state;
    t += DT;
  }
  assert.ok(state.pose.pivot < 0.02, `anticipation settles back to rest ${state.pose.pivot}`);
  assert.equal(state.mode, "SITTING");

  // Fresh full hold: at trigger the anticipation carries into the pivot
  // without a dip, then turns uninterruptibly.
  let s2 = createSurfer();
  t = 0.1;
  let pivotBeforeTrigger = s2.pose.pivot;
  for (let i = 0; i < TRIGGER_STEPS + 5; i++) {
    if (s2.mode !== "TURNING") pivotBeforeTrigger = s2.pose.pivot;
    s2 = step(s2, down(), t).state;
    t += DT;
    if (s2.mode === "TURNING") break;
  }
  assert.equal(s2.mode, "TURNING");
  assert.ok(s2.pose.pivot >= pivotBeforeTrigger, `pivot carries across trigger (${s2.pose.pivot} >= ${pivotBeforeTrigger})`);
  // Uninterruptible after trigger: up drag cannot reverse it.
  s2 = step(s2, up(), t).state;
  assert.equal(s2.mode, "TURNING");
  assert.equal(s2.turnBack, false);
  let ready = s2;
  for (let i = 0; i < 600 && ready.mode !== "READY"; i++) {
    ready = step(ready, idle(), t).state;
    t += DT;
  }
  assert.equal(ready.mode, "READY", "turn still completes fully after the trigger");
});

test("old 0.8/2.5s hold thresholds are gone; new turnHold lives in params", () => {
  assert.equal(DEFAULT_PARAMS.turnHold, 0.8);
  for (const oldKey of ["sitUpHold", "turnHoldProne", "turnHoldSitting"]) {
    assert.equal(Object.prototype.hasOwnProperty.call(DEFAULT_PARAMS, oldKey), false, `${oldKey} removed`);
  }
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

test("READY fresh pull-back turns seaward (turnBack=true, yaw 0) and settles SITTING", () => {
  let state = createSurfer();
  let res = { state, takeoff: false };
  let t = 0;
  // Prone -> held pull -> committed pivot -> READY facing shore.
  for (let i = 0; i < TRIGGER_STEPS + 20; i++) {
    res = step(res.state, down(), t);
    t += DT;
  }
  assert.equal(res.state.mode, "TURNING");
  for (let i = 0; i < 600 && res.state.mode !== "READY"; i++) {
    res = step(res.state, down(), t);
    t += DT;
  }
  state = res.state;
  assert.equal(state.mode, "READY");
  assert.ok(Math.abs(wrapAngle(state.locomotion.yaw - Math.PI)) < 0.03);
  assert.equal(state.turnDisconnected, true, "the pivot gesture is consumed");
  assert.equal(state.holdTime, 0);

  // The consumed gesture keeps READY waiting (no hold accumulation).
  for (let i = 0; i < 120; i++) {
    state = step(state, down(), t).state;
    t += DT;
    assert.equal(state.mode, "READY", "the consumed pull never re-triggers");
    assert.equal(state.holdTime, 0);
  }
  state = step(state, idle(), t).state;
  t += DT;
  assert.equal(state.turnDisconnected, false, "release arms a fresh gesture");

  // Fresh pull-back from READY: abort the shoreward line, turn back seaward.
  const shoreYaw = state.locomotion.yaw;
  state = step(state, down(), t).state;
  t += DT;
  assert.equal(state.mode, "TURNING");
  assert.equal(state.turnBack, true, "READY abort targets yaw 0, not shore");
  assert.equal(state.turnDisconnected, true, "the fresh pull is consumed");
  assert.equal(state.holdTime, 0, "abort does not accumulate hold progress");
  assert.ok(state.pose.sit > 0.99, "sits up on the fresh pull");

  let yawAt1s = state.locomotion.yaw;
  let turnFrames = 0;
  for (let i = 0; i < 240 && state.mode !== "SITTING"; i++) {
    state = step(state, down(), t).state;
    t += DT;
    turnFrames++;
    if (state.mode === "TURNING") {
      assert.equal(state.turnBack, true, "uninterruptible abort stays seaward");
    }
    if (i === 60) yawAt1s = state.locomotion.yaw;
  }
  const turned = Math.abs(wrapAngle(state.locomotion.yaw - shoreYaw));
  assert.ok(turnFrames > 30, `turn-back is a real rotation, not an instant bounce (${turnFrames} frames)`);
  assert.ok(
    Math.abs(wrapAngle(yawAt1s - shoreYaw)) > 0.6,
    `yaw moves substantively within 1 s (${yawAt1s.toFixed(3)} from ${shoreYaw.toFixed(3)})`,
  );
  assert.ok(turned > 2.5, `READY pull-back turns yaw ${turned.toFixed(3)} rad back toward the sea`);
  assert.equal(state.mode, "SITTING");
  assert.equal(state.turnBack, false);
  assert.ok(Math.abs(wrapAngle(state.locomotion.yaw)) < 0.03, `faces seaward, yaw ${state.locomotion.yaw}`);
  assert.ok(state.pose.sit > 0.5, "sitting back up facing the sea");

  // Holding the same consumed pull in SITTING does not start a fresh shoreward pivot.
  for (let i = 0; i < 120; i++) {
    state = step(state, down(), t).state;
    t += DT;
    assert.equal(state.mode, "SITTING", "consumed gesture cannot accumulate holdTime");
    assert.equal(state.holdTime, 0);
  }
  // Release and a normal held pull still completes the original shoreward pivot.
  state = step(state, idle(), t).state;
  t += DT;
  for (let i = 0; i < TRIGGER_STEPS + 20; i++) {
    state = step(state, down(), t).state;
    t += DT;
  }
  assert.equal(state.mode, "TURNING");
  assert.equal(state.turnBack, false, "normal pivot still targets shore");
  for (let i = 0; i < 600 && state.mode !== "READY"; i++) {
    state = step(state, down(), t).state;
    t += DT;
  }
  assert.equal(state.mode, "READY");
  assert.ok(Math.abs(wrapAngle(state.locomotion.yaw - Math.PI)) < 0.03);
});
