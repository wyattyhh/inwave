import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer, AUTO_STROKES } from "../src/surfer.ts";
import { wrapAngle } from "../src/state-machine.ts";
import { classifyRideGaze } from "../src/riding.ts";
import { createWave } from "../src/wave.ts";

const VIEW = 320;
const DT = 1 / 60;
const up = (speed = 180) => buildDragFrame(true, 0, -200, speed, VIEW);
const down = (speed = 180) => buildDragFrame(true, 0, 200, speed, VIEW);
const right = (speed = 180) => buildDragFrame(true, 200, 0, speed, VIEW);
const left = (speed = 180) => buildDragFrame(true, -200, 0, speed, VIEW);
const idle = () => idleFrame();

function makeWave() {
  return createWave({
    id: "ride-wave",
    seed: "test",
    arrival: 100,
    height: 1.4,
    period: 9,
    peelAngle: 55,
    peelSpeed: 0.5,
    steepness: 0.8,
    shoulderLength: 60,
    consistency: 0.9,
    peakX: 10,
    peelDir: -1,
    quality: "good",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
  });
}

function enterRiding() {
  const wave = makeWave();
  const field = { activeWavesAt: () => [wave] };
  let state = createSurfer();
  state = {
    ...state,
    mode: "PADDLE",
    locomotion: { ...state.locomotion, x: 0, z: 0, yaw: Math.PI, speed: 1.5 },
    pose: { ...state.pose, gazeYaw: Math.PI, bodyYaw: Math.PI, boardYaw: Math.PI },
  };
  let t = 99;
  for (let i = 0; i < 900; i++) {
    const res = stepSurfer(state, up(), DT, t, field, DEFAULT_PARAMS);
    state = res.state;
    t += DT;
    if (state.mode === "RIDING") return { state, t, field, wave };
  }
  throw new Error("never reached RIDING");
}

test("riding gaze classification: shoulder, shore, cutback", () => {
  // Right-hander (peelDir -1): shoulder is to the right of shore-facing.
  assert.equal(classifyRideGaze(Math.PI, -1, DEFAULT_PARAMS), "shore");
  assert.equal(classifyRideGaze(Math.PI + 0.8, -1, DEFAULT_PARAMS), "shoulder");
  assert.equal(classifyRideGaze(Math.PI - 0.8, -1, DEFAULT_PARAMS), "cutback");
  // Left-hander hook mirrors the shoulder side.
  assert.equal(classifyRideGaze(Math.PI - 0.8, 1, DEFAULT_PARAMS), "shoulder");
  assert.equal(classifyRideGaze(Math.PI + 0.8, 1, DEFAULT_PARAMS), "cutback");
});

test("riding lag chain: gaze leads, body delays, board follows by inertia", () => {
  const { state: start, t: t0, field } = enterRiding();
  assert.ok(start.pose.popUp > 0.9, `standing pop-up ${start.pose.popUp}`);
  let state = start;
  let t = t0;
  for (let i = 0; i < 12; i++) {
    state = stepSurfer(state, right(), DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
  }
  const gazeLag = Math.abs(wrapAngle(state.pose.gazeYaw - Math.PI));
  const bodyLag = Math.abs(wrapAngle(state.pose.bodyYaw - Math.PI));
  const boardLag = Math.abs(wrapAngle(state.locomotion.yaw - Math.PI));
  assert.ok(gazeLag > bodyLag && bodyLag > boardLag, `gaze ${gazeLag} body ${bodyLag} board ${boardLag}`);
  assert.equal(state.pose.boardYaw, state.locomotion.yaw);
  assert.ok(state.riding.line === "shoulder", `line ${state.riding.line}`);
  // Heading rate stays capped by the turn-rate parameter (inertia, no snap).
  assert.ok(Math.abs(state.locomotion.yawRate) <= DEFAULT_PARAMS.turnRate + 1e-6);
  assert.ok(Math.abs(state.locomotion.yawRate) < DEFAULT_PARAMS.turnRate * 0.5, "heading builds by inertia");
});

test("cutback reverses heading toward the breaking front when looking against the wave", () => {
  const { state: start, t: t0, field } = enterRiding();
  let state = start;
  let t = t0;
  // Build up shoulder travel first (heading with negative forward.x).
  for (let i = 0; i < 120; i++) {
    state = stepSurfer(state, right(), DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
  }
  assert.equal(state.mode, "RIDING");
  assert.ok(Math.sin(state.locomotion.yaw) < -0.2, "travelling toward shoulder (-x)");

  // Now look back against the wave: the board must reverse toward the front (+x).
  let reversed = false;
  let sawCutback = false;
  let maxForwardX = -1;
  for (let i = 0; i < 150; i++) {
    state = stepSurfer(state, left(), DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
    if (state.mode !== "RIDING") break;
    if (state.riding.line === "cutback") sawCutback = true;
    maxForwardX = Math.max(maxForwardX, Math.sin(state.locomotion.yaw));
    if (Math.sin(state.locomotion.yaw) > 0.5) reversed = true;
  }
  assert.ok(sawCutback, "gaze against the wave selects the cutback line");
  assert.ok(reversed, `heading reversed toward front, max forward.x ${maxForwardX}`);
});

test("trim modulates ride speed and weight shift", () => {
  const a = enterRiding();
  const b = enterRiding();
  let fast = a.state;
  let slow = b.state;
  let tFast = a.t;
  let tSlow = b.t;
  for (let i = 0; i < 90; i++) {
    fast = stepSurfer(fast, up(), DT, tFast, a.field, DEFAULT_PARAMS).state;
    slow = stepSurfer(slow, down(), DT, tSlow, b.field, DEFAULT_PARAMS).state;
    tFast += DT;
    tSlow += DT;
  }
  assert.equal(fast.mode, "RIDING");
  assert.equal(slow.mode, "RIDING");
  assert.ok(fast.riding.trim > 0.7 && slow.riding.trim < -0.7, "trim follows drag direction");
  assert.ok(fast.locomotion.speed > slow.locomotion.speed + 0.8, `trim speed fast ${fast.locomotion.speed} slow ${slow.locomotion.speed}`);
  assert.ok(fast.pose.weightShift > 0.4 && slow.pose.weightShift < -0.4, "weight shifts with trim");
});

test("ride ends gently: two-stroke automatic paddle back, then idle anchor", () => {
  const { state: start, t: t0, field } = enterRiding();
  let state = start;
  let t = t0;
  // Hold a cutback until it exits cleanly; then let the automatic return run.
  let sawPaddleBack = false;
  let sawLineup = false;
  let strokesObserved = 0;
  let maxPopAfterExit = 1;
  for (let i = 0; i < 1200; i++) {
    const frame = state.mode === "RIDING" ? left() : idle();
    state = stepSurfer(state, frame, DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
    if (state.mode === "PADDLE" && state.paddleBack?.active) {
      sawPaddleBack = true;
      strokesObserved = Math.max(strokesObserved, state.paddleBack.strokesDone);
      maxPopAfterExit = Math.min(maxPopAfterExit, state.pose.popUp);
    }
    if (sawPaddleBack && state.mode === "LINEUP") {
      sawLineup = true;
      break;
    }
  }
  assert.ok(sawPaddleBack, "ride exit transitions into prone paddle-back");
  assert.ok(strokesObserved <= AUTO_STROKES, `automatic strokes ${strokesObserved}`);
  assert.equal(AUTO_STROKES, 2);
  assert.ok(sawLineup, "paddle-back settles into LINEUP");
  assert.equal(state.mode, "LINEUP");
  assert.equal(state.locomotion.speed, 0);
  assert.ok(state.pose.popUp < 0.05, `pop-up falls prone ${state.pose.popUp}`);
  assert.ok(maxPopAfterExit < 1, "pop-up falls after ride exit");
  // Idle anchor: exact position holds with no drift forever.
  const x = state.locomotion.x;
  const z = state.locomotion.z;
  for (let i = 0; i < 600; i++) {
    state = stepSurfer(state, idle(), DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
  }
  assert.equal(state.locomotion.x, x);
  assert.equal(state.locomotion.z, z);
  assert.equal(state.locomotion.speed, 0);
});
