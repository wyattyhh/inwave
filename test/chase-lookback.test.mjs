// Owner bug regression: during the post-turn chase, swiping left/right looks
// back with the head ONLY. The board heading must never turn from the swipe;
// it automatically uses the board profile's recommended takeoff angle toward
// the wave side (15 deg funboard reef, capped at 30 deg). Paddling out still
// steers left/right as needed. Only input/surfer/pose + tests are touched.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import {
  BOARD_PROFILES,
  createSurfer,
  recommendedTakeoffAngle,
  stepSurfer,
} from "../src/surfer.ts";
import { wrapAngle } from "../src/state-machine.ts";
import { createWave, waveCrestZ, waveStartTime } from "../src/wave.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const idle = () => idleFrame();
const down = () => buildDragFrame(true, 0, 200, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
const left = () => buildDragFrame(true, -160, 0, 180, VIEW);
const right = () => buildDragFrame(true, 160, 0, 180, VIEW);

function makeWave() {
  return createWave({
    id: "w",
    seed: "test",
    arrival: 25,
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
}

function makeField(wave) {
  return {
    activeWavesAt: (t) =>
      t >= waveStartTime(wave) && t <= wave.endTime && waveCrestZ(wave, t) <= 30 ? [wave] : [],
  };
}

/** Script prone -> hold pivot -> READY -> forward drag until the chase starts. */
function runToChase(params = P) {
  const wave = makeWave();
  const field = makeField(wave);
  let state = createSurfer();
  let t = 0;
  let phase = "wait";
  for (let i = 0; i < 60 * 30; i++) {
    let frame = idle();
    if (phase === "wait" && t >= 7 && state.mode === "LINEUP") phase = "pull";
    if (phase === "pull") {
      if (state.mode === "LINEUP" || state.mode === "SITTING" || state.mode === "TURNING") frame = down();
      else phase = "chase";
    }
    if (phase === "chase") {
      if (state.mode === "READY") frame = up();
      else if (state.mode === "LIE_DOWN" || state.mode === "CHASE") frame = up();
    }
    state = stepSurfer(state, frame, DT, t, field, params).state;
    t += DT;
    if (state.mode === "CHASE") return { state, t, field, params };
  }
  throw new Error(`never reached CHASE (last ${state.mode})`);
}

/** Step a state for `seconds` under a frame plan, returning state and yaw trace. */
function branch(start, plan, seconds = 1.6) {
  let state = start.state;
  let t = start.t;
  const yaws = [];
  const glances = [];
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    state = stepSurfer(state, plan(i, t), DT, t, start.field, start.params).state;
    yaws.push(state.locomotion.yaw);
    glances.push(state.pose.glanceYaw);
    t += DT;
  }
  return { state, yaws, glances };
}

test("chase: swipe left/right changes only head glance, never the board heading", () => {
  const start = runToChase();
  assert.equal(start.state.mode, "CHASE");
  const expected = recommendedTakeoffAngle(P.peelDir, P);
  const cap = (BOARD_PROFILES.funboard.reef.maxTakeoffAngleDeg * Math.PI) / 180;
  assert.ok(Math.abs(expected - (15 * Math.PI) / 180) < 1e-9);
  assert.ok(Math.abs(expected) <= cap + 1e-9);

  const base = branch(start, () => idle());
  const lookLeft = branch(start, () => left());
  const lookRight = branch(start, () => right());

  // Board heading is identical frame-for-frame across idle, left and right
  // look-back swipes: the swipe never reaches the movement layer.
  let maxDiff = 0;
  for (let i = 0; i < base.yaws.length; i++) {
    maxDiff = Math.max(
      maxDiff,
      Math.abs(wrapAngle(lookLeft.yaws[i] - base.yaws[i])),
      Math.abs(wrapAngle(lookRight.yaws[i] - base.yaws[i])),
    );
  }
  assert.ok(maxDiff < 1e-9, `board yaw independent of look-back swipe (max diff ${maxDiff.toExponential(2)})`);

  // Board heading sits on the automatic profile takeoff angle, inside the cap.
  for (const r of [base, lookLeft, lookRight]) {
    const off = wrapAngle(r.state.locomotion.yaw - Math.PI);
    assert.ok(Math.abs(r.state.chaseAngle - expected) < 1e-9, `chaseAngle stays ${expected.toFixed(3)}`);
    assert.ok(Math.abs(off - expected) < 0.05, `board heading on profile line (${off.toFixed(3)})`);
    assert.ok(Math.abs(off) <= cap + 0.02, `board heading inside 30 deg cap (${off.toFixed(3)})`);
  }

  // Head glance does look back in the swiped direction, both ways.
  assert.ok(lookLeft.state.pose.glanceYaw < -0.5, `left glance ${lookLeft.state.pose.glanceYaw.toFixed(2)}`);
  assert.ok(lookRight.state.pose.glanceYaw > 0.5, `right glance ${lookRight.state.pose.glanceYaw.toFixed(2)}`);
  assert.ok(Math.abs(base.state.pose.glanceYaw) < 0.4, "idle glance stays near forward/peak bias");
  // The body follows the board line, never the glance.
  for (const r of [lookLeft, lookRight]) {
    assert.ok(
      Math.abs(wrapAngle(r.state.pose.bodyYaw - r.state.locomotion.yaw)) < 0.05,
      "torso/body heading stays on the board line",
    );
  }
  // Gaze = base gaze + head-only glance, so look-back reads over the shoulder.
  assert.ok(wrapAngle(lookLeft.state.pose.gazeYaw - lookLeft.state.locomotion.yaw) < -0.5);
  assert.ok(wrapAngle(lookRight.state.pose.gazeYaw - lookRight.state.locomotion.yaw) > 0.5);
});

test("chase: left-hander mirrors the profile takeoff angle toward its wave side", () => {
  const wave = createWave({
    id: "left",
    seed: "test",
    arrival: 25,
    height: 1.4,
    period: 9,
    peelAngle: 55,
    peelSpeed: 0.3,
    steepness: 0.8,
    shoulderLength: 50,
    consistency: 0.9,
    peakX: -10,
    peelDir: 1,
    quality: "good",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
  });
  const field = makeField(wave);
  const params = { ...P, peelDir: 1 };
  let state = createSurfer();
  let t = 0;
  let phase = "wait";
  for (let i = 0; i < 60 * 30; i++) {
    let frame = idle();
    if (phase === "wait" && t >= 7 && state.mode === "LINEUP") phase = "pull";
    if (phase === "pull") {
      if (state.mode === "LINEUP" || state.mode === "SITTING" || state.mode === "TURNING") frame = down();
      else phase = "chase";
    }
    if (phase === "chase") {
      if (state.mode === "READY" || state.mode === "LIE_DOWN" || state.mode === "CHASE") frame = up();
    }
    state = stepSurfer(state, frame, DT, t, field, params).state;
    t += DT;
    if (state.mode === "CHASE") break;
  }
  assert.equal(state.mode, "CHASE");
  const expected = recommendedTakeoffAngle(1, params); // -15 deg, mirrored left
  assert.ok(expected < 0, "left-hander takeoff angles left");
  assert.ok(Math.abs(state.chaseAngle - expected) < 1e-6, `left-hander auto angle ${state.chaseAngle}`);
});

test("paddling out still steers left/right (steering is only disabled in the chase)", () => {
  const empty = { activeWavesAt: () => [] };
  for (const [name, drag, sign] of [["right", right, 1], ["left", left, -1]]) {
    let state = createSurfer();
    let t = 0;
    // Prone diagonal/horizontal drag enters POSITIONING and steers the board.
    for (let i = 0; i < 90; i++) {
      state = stepSurfer(state, drag(), DT, t, empty, P).state;
      t += DT;
    }
    assert.equal(state.mode, "POSITIONING", `${name}: prone paddle-out positioning`);
    assert.ok(sign * state.locomotion.yaw > 0.15, `${name}: board steered (${state.locomotion.yaw.toFixed(3)})`);
    assert.ok(state.locomotion.speed > 0.05, `${name}: keeps paddling forward`);
    assert.ok(state.chaseAngle === 0, `${name}: paddling out does not use a chase takeoff line`);
  }
});
