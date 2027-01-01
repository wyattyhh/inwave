import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { wrapAngle } from "../src/state-machine.ts";
import {
  RIDE,
  createRideState,
  forwardOf,
  stepRide,
  yawToward,
} from "../src/riding.ts";
import { createWave, sampleWave, waveCrestZ, waveSpeed } from "../src/wave.ts";

const VIEW = 320;
const DT = 1 / 60;
const right = (dx = 200) => buildDragFrame(true, dx, 0, 180, VIEW);
const left = (dx = 200) => buildDragFrame(true, -dx, 0, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
const down = () => buildDragFrame(true, 0, 200, 180, VIEW);
const idle = () => idleFrame();

function makeWave(overrides = {}) {
  return createWave({
    id: "steer-wave",
    seed: "steer",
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
    ...overrides,
  });
}

function startRiding(wave, yaw, poseOverrides = {}) {
  const t = wave.breakStart + 1;
  const frontAlong = Math.max(
    0,
    Math.min(wave.shoulderLength, wave.peelSpeed * Math.max(0, t - wave.breakStart)),
  );
  const along = Math.min(
    wave.shoulderLength - 0.8,
    Math.max(frontAlong + 0.1, frontAlong + Math.min(4, Math.max(1, wave.shoulderLength * 0.25))),
  );
  const x = wave.peakX + wave.peelDir * along;
  const z = waveCrestZ(wave, t) + 3.5;
  const base = createSurfer();
  const state = {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: { ...base.locomotion, x, z, yaw, speed: waveSpeed(wave) * 1.1 },
    pose: {
      ...base.pose,
      gazeYaw: Math.PI,
      bodyYaw: yaw,
      boardYaw: yaw,
      popUp: 1,
      sit: 0,
      ...poseOverrides,
    },
    riding: createRideState(t),
  };
  return { state, t, field: { activeWavesAt: () => [wave] }, wave };
}

function run(state, t, field, frame, seconds) {
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    if (state.mode !== "RIDING") break;
    state = stepSurfer(state, frame, DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
  }
  return { state, t };
}

test("riding with no input uses neutral gaze: takeoff angle releases to shore, residual glance never steers", () => {
  const wave = makeWave({ shoulderLength: 80 });
  const startYaw = yawToward(wave.peelDir * RIDE.shoulderLateral, RIDE.shoulderShore);
  // Include residual pose gaze/glance from the chase/takeoff handoff: with no
  // live steering input the gaze maps to neutral shore and never steers the
  // board from the residual glance.
  let { state, t, field } = startRiding(wave, startYaw, {
    gazeYaw: Math.PI + 0.35,
    glanceYaw: 0.5,
  });
  state = stepSurfer(state, idle(), DT, t, field, DEFAULT_PARAMS).state;
  t += DT;
  assert.equal(state.mode, "RIDING");
  assert.equal(state.riding.line, "shore");
  assert.ok(
    Math.abs(Math.abs(wrapAngle(state.riding.targetYaw - Math.PI)) - RIDE.takeoffAngle) < 0.02,
    "fresh pop-up holds the default angled takeoff line",
  );
  for (let i = 0; i < 180; i++) {
    if (state.mode !== "RIDING") break;
    state = stepSurfer(state, idle(), DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
  }
  assert.equal(state.mode, "RIDING", "still riding after the takeoff hold");
  assert.equal(state.riding.line, "shore");
  assert.ok(
    Math.abs(wrapAngle(state.riding.targetYaw - Math.PI)) < 0.02,
    "neutral gaze releases to straight-to-shore after the takeoff hold",
  );
});

test("riding vertical drags only tilt the camera: no trim, no speed change, never lies down", () => {
  const wave = makeWave({ shoulderLength: 80 });
  const a = startRiding(wave, 1.2);
  const b = startRiding(wave, 1.2);
  const c = startRiding(wave, 1.2);
  const fast = run(a.state, a.t, a.field, up(), 1.5).state;
  const slow = run(b.state, b.t, b.field, down(), 1.5).state;
  const neutral = run(c.state, c.t, c.field, idle(), 1.5).state;
  assert.equal(fast.mode, "RIDING");
  assert.equal(slow.mode, "RIDING");
  assert.equal(neutral.mode, "RIDING");
  assert.equal(fast.locomotion.yaw, neutral.locomotion.yaw, "up drag never steers");
  assert.equal(slow.locomotion.yaw, neutral.locomotion.yaw, "down drag never steers");
  assert.equal(fast.locomotion.speed, neutral.locomotion.speed, "up drag never trims or accelerates");
  assert.equal(slow.locomotion.speed, neutral.locomotion.speed, "down swipe never brakes");
  assert.equal(fast.riding.trim, 0, "trim stays neutral");
  assert.equal(slow.riding.trim, 0, "trim stays neutral");
  assert.equal(fast.pose.weightShift, 0, "no weight shift on up drag");
  assert.equal(slow.pose.weightShift, 0, "no weight shift on down swipe");
  // Vertical camera look still responds: up lifts, down drops onto the deck.
  assert.ok(fast.pose.gazePitch < neutral.pose.gazePitch - 0.05, `up look ${fast.pose.gazePitch} vs ${neutral.pose.gazePitch}`);
  assert.ok(slow.pose.gazePitch > neutral.pose.gazePitch + 0.2, `down look ${slow.pose.gazePitch} vs ${neutral.pose.gazePitch}`);
  // Swipe down must never lie the rider down / sit them up.
  assert.ok(slow.pose.popUp >= RIDE.popupThreshold - 1e-6, "still standing after a held down swipe");
  assert.equal(slow.pose.sit, 0);
  assert.equal(slow.pose.pivot, 0);
});

test("releasing a brief look drag eases the camera back forward without steering the board", () => {
  const wave = makeWave({ shoulderLength: 80 });
  const a = startRiding(wave, Math.PI);
  const twin = startRiding(wave, Math.PI);
  // 0.3 s look: inside RIDE.steerLookOnly (0.35 s), so camera-only.
  const look = run(a.state, a.t, a.field, right(), 0.3);
  const auto = run(twin.state, twin.t, twin.field, idle(), 0.3);
  let state = look.state;
  let t = look.t;
  assert.equal(state.mode, "RIDING");
  assert.equal(state.riding.line, "shore", "look drag keeps the automatic shore line");
  assert.ok(Math.abs(wrapAngle(state.pose.gazeYaw - Math.PI)) > 0.3, "camera looks right");
  assert.equal(state.locomotion.yaw, auto.state.locomotion.yaw, "board equals the idle twin");
  assert.equal(state.riding.targetYaw, auto.state.riding.targetYaw);
  assert.equal(state.riding.trim, 0);

  const released = run(state, t, a.field, idle(), 2.0);
  state = released.state;
  t = released.t;
  assert.equal(state.mode, "RIDING");
  assert.equal(state.riding.line, "shore");
  assert.ok(
    Math.abs(wrapAngle(state.pose.gazeYaw - Math.PI)) <= 0.15,
    `camera eases back forward (${wrapAngle(state.pose.gazeYaw - Math.PI)})`,
  );
  assert.ok(
    Math.abs(wrapAngle(state.riding.targetYaw - Math.PI)) < 0.05,
    "auto target stays neutral shore",
  );
});

test("brief looks right then left only move the head glance; the board never carves or cuts back", () => {
  const wave = makeWave({ shoulderLength: 80 });
  const a = startRiding(wave, Math.PI);
  const twin = startRiding(wave, Math.PI);
  let state = a.state;
  let auto = twin.state;
  let t = a.t;
  let tAuto = twin.t;
  let sawCutback = false;
  let sawShoulder = false;
  // 0.3 s right then 0.3 s left: both inside the camera-only window (0.35 s).
  for (let i = 0; i < 18; i++) {
    state = stepSurfer(state, right(), DT, t, a.field, DEFAULT_PARAMS).state;
    auto = stepSurfer(auto, idle(), DT, tAuto, twin.field, DEFAULT_PARAMS).state;
    t += DT;
    tAuto += DT;
    if (state.riding?.line === "shoulder") sawShoulder = true;
  }
  assert.equal(state.mode, "RIDING");
  assert.ok(wrapAngle(state.pose.gazeYaw - Math.PI) > 0.3, "camera looks right");
  for (let i = 0; i < 18; i++) {
    state = stepSurfer(state, left(), DT, t, a.field, DEFAULT_PARAMS).state;
    auto = stepSurfer(auto, idle(), DT, tAuto, twin.field, DEFAULT_PARAMS).state;
    t += DT;
    tAuto += DT;
    if (state.riding?.line === "cutback") sawCutback = true;
    if (state.riding?.line === "shoulder") sawShoulder = true;
  }
  assert.equal(sawCutback, false, "a brief look never selects cutback");
  assert.equal(sawShoulder, false, "a brief look never selects shoulder");
  assert.equal(state.mode, "RIDING");
  assert.equal(state.locomotion.yaw, auto.locomotion.yaw, "board equals the idle twin");
  assert.equal(state.locomotion.speed, auto.locomotion.speed);
  assert.equal(state.riding.targetYaw, auto.riding.targetYaw);
  assert.equal(state.riding.turnOffset, 0, "no carve commanded");
  assert.equal(state.riding.trim, 0);
  assert.ok(
    wrapAngle(state.pose.gazeYaw - Math.PI) < -0.1,
    `camera look swings left (${wrapAngle(state.pose.gazeYaw - Math.PI)})`,
  );
});

test("down swipe held through ride exit is consumed and never sits, turns or lies the rider down", () => {
  const wave = makeWave({ shoulderLength: 60 });
  const start = startRiding(wave, 1.2);
  let state = start.state;
  let t = start.t;
  let exitAt = -1;
  const modes = new Set();
  for (let i = 0; i < 60 * 15; i++) {
    state = stepSurfer(state, down(), DT, t, start.field, DEFAULT_PARAMS).state;
    t += DT;
    modes.add(state.mode);
    if (exitAt < 0 && state.mode !== "RIDING") exitAt = t;
    if (exitAt >= 0 && t - exitAt > 2) break;
  }
  assert.ok(exitAt > 0, `ride ended while the down swipe was held (modes ${[...modes].join(",")})`);
  assert.equal(modes.has("RIDING"), true);
  for (const bad of ["SITTING", "TURNING", "READY", "LIE_DOWN", "CHASE"]) {
    assert.equal(modes.has(bad), false, `held down swipe must never enter ${bad}: ${[...modes].join(",")}`);
  }
  assert.ok(state.mode === "PADDLE" || state.mode === "LINEUP", `ends prone (${state.mode})`);
  assert.equal(state.pose.pivot, 0);
  // Release and confirm a fresh down swipe still sits the prone surfer up.
  state = stepSurfer(state, idle(), DT, t, start.field, DEFAULT_PARAMS).state;
  t += DT;
  state = stepSurfer(state, down(), DT, t, start.field, DEFAULT_PARAMS).state;
  assert.equal(state.mode, "SITTING", "a fresh down swipe after release still sits up");
});

test("stepRide: zero steer input uses neutral shore gaze, residual gaze is ignored, trim only changes speed", () => {
  const wave = makeWave();
  const t = wave.breakStart + 1;
  const x = wave.peakX + wave.peelDir * 3;
  const z = waveCrestZ(wave, t) + 3;
  const sample = sampleWave(wave, x, z, t);
  const yaw = 1.2;
  const base = {
    dt: DT,
    t,
    x,
    z,
    yaw,
    gazeYaw: Math.PI + 0.35,
    steerInput: 0,
    trimInput: 0,
    wave,
    sample,
    params: DEFAULT_PARAMS,
  };
  const neutral = stepRide(createRideState(t), base);
  assert.equal(neutral.state.line, "shore");
  assert.ok(
    Math.abs(Math.abs(wrapAngle(neutral.state.targetYaw - Math.PI)) - RIDE.takeoffAngle) < 0.02,
    "zero steer starts on the default angled takeoff line, ignoring residual gaze",
  );
  const high = stepRide(createRideState(t), { ...base, trimInput: 1 });
  const low = stepRide(createRideState(t), { ...base, trimInput: -1 });
  assert.ok(
    Math.abs(wrapAngle(high.state.targetYaw - neutral.state.targetYaw)) < 1e-12,
    "trim high does not steer",
  );
  assert.ok(
    Math.abs(wrapAngle(low.state.targetYaw - neutral.state.targetYaw)) < 1e-12,
    "trim low does not steer",
  );
  let highState = createRideState(t);
  let lowState = createRideState(t);
  for (let i = 0; i < 120; i++) {
    highState = stepRide(highState, { ...base, trimInput: 1 }).state;
    lowState = stepRide(lowState, { ...base, trimInput: -1 }).state;
  }
  assert.ok(highState.targetSpeed > lowState.targetSpeed + 1.5, "trim changes target speed");
});
