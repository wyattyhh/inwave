import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  buildDragFrame,
  classifyDrag,
  idleFrame,
} from "../src/input.ts";
import { createIntent, stepIntent } from "../src/intent.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";

const VIEW = 320;
const DT = 1 / 60;
const drag = (dx, dy, speed = 180) => buildDragFrame(true, dx, dy, speed, VIEW);
const idle = () => idleFrame();
const EMPTY_FIELD = { activeWavesAt: () => [] };

function run(state, frame, seconds, field = null) {
  let res = { state, takeoff: false };
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    res = stepSurfer(res.state, frame, DT, i * DT, field, DEFAULT_PARAMS);
  }
  return res.state;
}

test("drag sectors: up paddle, diagonal positioning, down turn, dead zone idle", () => {
  assert.equal(classifyDrag(0, -40), "paddle");
  assert.equal(classifyDrag(8, -60), "paddle");
  assert.equal(classifyDrag(50, -50), "positioning");
  assert.equal(classifyDrag(-60, -30), "positioning");
  assert.equal(classifyDrag(0, 60), "turn");
  assert.equal(classifyDrag(-12, 50), "turn");
  assert.equal(classifyDrag(3, 4), "idle");

  const up = drag(0, -200);
  assert.equal(up.action, "paddle");
  assert.equal(up.distance, 1);
  assert.ok(Math.abs(up.dirY + 1) < 1e-9);
  const half = drag(0, -80);
  assert.ok(half.distance > 0.2 && half.distance < 0.7, `distance ${half.distance}`);
  const down = drag(0, 200);
  assert.equal(down.action, "turn");
});

test("intent is continuous: pointer speed changes intent rate, release decays gradually", () => {
  const slow = stepIntent(createIntent(), drag(0, -200, 20), DT);
  const fast = stepIntent(createIntent(), drag(0, -200, 1500), DT);
  assert.ok(fast.forward > slow.forward * 1.5, `fast ${fast.forward} slow ${slow.forward}`);

  let intent = createIntent();
  for (let i = 0; i < 120; i++) intent = stepIntent(intent, drag(0, -200), DT);
  assert.ok(intent.forward > 0.9 && intent.effort > 0.9);
  assert.equal(intent.release, 0);
  const before = intent.forward;
  const released = stepIntent(intent, idle(), DT);
  assert.ok(released.forward > before * 0.9, "release must not snap the intent to zero");
  assert.ok(released.release > 0 && released.release < 0.2, `release ${released.release}`);
  for (let i = 0; i < 180; i++) intent = stepIntent(intent, idle(), DT);
  assert.ok(intent.forward < 0.05 && intent.effort < 0.05);
  assert.ok(intent.release > 0.95);
});

test("locomotion: progressive acceleration, natural deceleration, smooth stop", () => {
  let state = createSurfer();
  state = stepSurfer(state, drag(0, -200), DT, 0, null, DEFAULT_PARAMS).state;
  assert.equal(state.mode, "PADDLE");
  assert.ok(state.locomotion.speed > 0 && state.locomotion.speed < 0.15, `first frame speed ${state.locomotion.speed}`);
  state = run(state, drag(0, -200), 1.0);
  assert.ok(state.locomotion.speed > 0.4, `speed builds ${state.locomotion.speed}`);
  assert.ok(state.locomotion.speed < DEFAULT_PARAMS.paddleSpeed * 0.78, "no instant max speed");
  assert.ok(state.locomotion.acceleration > 0);
  state = run(state, drag(0, -200), 6.0);
  // Manual paddling while seated facing the sea is a calm, slow shuffle.
  const shuffleCruise = DEFAULT_PARAMS.paddleSpeed * DEFAULT_PARAMS.sitShuffleScale;
  assert.ok(state.locomotion.speed > shuffleCruise * 0.94, `cruise ${state.locomotion.speed}`);
  assert.ok(state.locomotion.speed < DEFAULT_PARAMS.paddleSpeed * 0.7, "seated shuffle stays calm");

  // Release: coast with inertia, then come to an exact stop (no drift).
  const cruise = state.locomotion.speed;
  const beforePos = { x: state.locomotion.x, z: state.locomotion.z };
  state = stepSurfer(state, idle(), DT, 100, null, DEFAULT_PARAMS).state;
  assert.equal(state.mode, "LINEUP");
  assert.ok(state.locomotion.speed > cruise * 0.98, "release does not stop instantly");
  state = run(state, idle(), 0.5);
  assert.ok(state.locomotion.speed < cruise * 0.95 && state.locomotion.speed > cruise * 0.5, "natural deceleration");
  assert.ok(state.locomotion.z < beforePos.z, "still gliding from inertia");
  state = run(state, idle(), 12);
  assert.equal(state.locomotion.speed, 0);
  const stopped = { x: state.locomotion.x, z: state.locomotion.z };
  state = run(state, idle(), 3);
  assert.equal(state.locomotion.x, stopped.x, "position holds after stop");
  assert.equal(state.locomotion.z, stopped.z, "position holds after stop");
});

test("idle lineup anchor: no input means no drift forever", () => {
  let state = createSurfer();
  const field = { activeWavesAt: () => [] };
  for (let i = 0; i < 6000; i++) {
    const res = stepSurfer(state, idle(), DT, i * DT, field, DEFAULT_PARAMS);
    assert.equal(res.takeoff, false);
    state = res.state;
    assert.equal(state.locomotion.x, 0, `x drifted at ${i * DT}s`);
    assert.equal(state.locomotion.z, 0, `z drifted at ${i * DT}s`);
    assert.equal(state.locomotion.yaw, 0, "yaw drifted at lineup");
    assert.equal(state.locomotion.speed, 0);
    assert.equal(state.mode, "LINEUP");
  }
  assert.equal(state.pose.popUp, 0);
});

test("inertia layers: gaze leads, body delays, board follows by inertia", () => {
  let state = createSurfer();
  state = stepSurfer(state, drag(0, 200), DT, 0, null, DEFAULT_PARAMS).state;
  assert.equal(state.mode, "TURNING");
  // Board heading cannot snap: first frame yaw/rate are small.
  assert.ok(state.locomotion.yaw > 0 && state.locomotion.yaw < 0.02, `first yaw ${state.locomotion.yaw}`);
  assert.ok(state.locomotion.yawRate < DEFAULT_PARAMS.turnRate * 0.15, `first yawRate ${state.locomotion.yawRate}`);
  // Step to 0.2s and compare the lag chain.
  for (let i = 1; i <= 12; i++) {
    state = stepSurfer(state, drag(0, 200), DT, i * DT, null, DEFAULT_PARAMS).state;
  }
  const gaze = Math.abs(state.pose.gazeYaw);
  const body = Math.abs(state.pose.bodyYaw);
  const board = Math.abs(state.pose.boardYaw);
  assert.ok(gaze > body && body > board, `lag chain gaze=${gaze} body=${body} board=${board}`);
  assert.equal(state.pose.boardYaw, state.locomotion.yaw);
  // Velocity/heading are outputs of actual movement, so pose effort is delayed too.
  const poseEffortBefore = state.pose.effort;
  state = stepSurfer(state, drag(0, 200), DT, 1, null, DEFAULT_PARAMS).state;
  assert.ok(state.pose.effort >= poseEffortBefore - 1e-9);
});

test("diagonal drag positions sideways with forward component", () => {
  let state = createSurfer();
  const diag = drag(130, -130);
  assert.equal(diag.action, "positioning");
  state = stepSurfer(state, diag, DT, 0, null, DEFAULT_PARAMS).state;
  assert.equal(state.mode, "POSITIONING");
  state = run(state, diag, 1.4);
  assert.equal(state.mode, "POSITIONING");
  assert.ok(state.locomotion.speed > 0.2, "diagonal paddle moves forward");
  assert.ok(state.locomotion.x > 0.05, `lateral x ${state.locomotion.x}`);
  assert.ok(state.locomotion.z < -0.2, `forward z ${state.locomotion.z}`);
  assert.ok(state.locomotion.yaw > 0);
});
