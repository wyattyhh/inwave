import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_BOARD_PROFILE,
  DEFAULT_PARAMS,
  waveConditionFromWave,
} from "../src/params.ts";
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
import { alignmentRate } from "../src/steering.ts";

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

test("releasing a brief look drag keeps the look (no auto re-centre) and never snaps the board", () => {
  const wave = makeWave({ shoulderLength: 80 });
  const a = startRiding(wave, Math.PI);
  const twin = startRiding(wave, Math.PI);
  // A swipe moves the LOOK, the board only creeps toward it at the
  // board+wave derived alignment rate. The swipe is held long enough for the
  // look to settle on its target before it is released.
  const look = run(a.state, a.t, a.field, right(60), 1.5);
  const auto = run(twin.state, twin.t, twin.field, idle(), 1.5);
  let state = look.state;
  let t = look.t;
  const bound = alignmentRate(DEFAULT_BOARD_PROFILE, waveConditionFromWave(wave));
  assert.equal(state.mode, "RIDING");
  const lookOffset = state.riding.steering.look;
  assert.ok(lookOffset > 0.3, `the look follows the swipe (${lookOffset.toFixed(3)})`);
  assert.ok(Math.abs(wrapAngle(state.pose.gazeYaw - Math.PI)) > 0.3, "camera looks right");
  const yawOff = Math.abs(wrapAngle(state.locomotion.yaw - auto.state.locomotion.yaw));
  assert.ok(
    yawOff <= bound * 1.5 + 1e-6,
    `the board moved ${yawOff.toFixed(4)} rad (alignment bound ${(bound * 1.5).toFixed(4)})`,
  );
  assert.equal(state.riding.trim, 0);

  // Releasing the drag must NOT spring the look back: the owner model adds
  // no auto re-centre, so the look stays where the player left it and the
  // route keeps walking toward it.
  const released = run(state, t, a.field, idle(), 2.0);
  state = released.state;
  assert.equal(state.mode, "RIDING");
  assert.ok(
    Math.abs(state.riding.steering.look - lookOffset) < 0.1,
    `the look moved on release (${lookOffset.toFixed(3)} -> ${state.riding.steering.look.toFixed(3)})`,
  );
  assert.ok(
    Math.abs(wrapAngle(state.pose.gazeYaw - Math.PI)) > 0.3,
    "the camera keeps looking where the player left it",
  );
  assert.ok(
    state.riding.steering.route > 0.05,
    `the route follows the look (${state.riding.steering.route.toFixed(3)})`,
  );
  assert.equal(state.riding.kickOut, null, "a look below the exit angle never kicks out");
});

test("brief looks right then left move the look; the board only follows at the alignment rate", () => {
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
  const lookAtLeft = state.riding.steering.look;
  for (let i = 0; i < 18; i++) {
    state = stepSurfer(state, left(), DT, t, a.field, DEFAULT_PARAMS).state;
    auto = stepSurfer(auto, idle(), DT, tAuto, twin.field, DEFAULT_PARAMS).state;
    t += DT;
    tAuto += DT;
    if (state.riding?.line === "cutback") sawCutback = true;
    if (state.riding?.line === "shoulder") sawShoulder = true;
  }
  // The line label follows the ROUTE, never the look, and the route only ever
  // moves at the board+wave derived alignment rate - so a look can never
  // command a snap.
  const bound = alignmentRate(DEFAULT_BOARD_PROFILE, waveConditionFromWave(wave));
  const elapsed = 36 * DT;
  assert.ok(
    Math.abs(state.riding.steering.route) <= bound * elapsed + 1e-6,
    `the route moved ${Math.abs(state.riding.steering.route).toFixed(4)} rad (bound ${(bound * elapsed).toFixed(4)})`,
  );
  assert.ok(
    Math.abs(wrapAngle(state.locomotion.yaw - auto.locomotion.yaw)) <= bound * elapsed + 1e-6,
    "the board only ever creeps toward the look",
  );
  assert.equal(state.mode, "RIDING");
  assert.ok(Math.abs(state.locomotion.speed - auto.locomotion.speed) < 0.05);
  assert.equal(state.riding.trim, 0);
  // The second swipe asks for the other side: the look target swings back
  // across the line (the look itself is still travelling there).
  assert.ok(
    state.riding.steering.lookTarget < 0,
    `the look target swung left (${state.riding.steering.lookTarget.toFixed(3)})`,
  );
  assert.ok(
    state.riding.steering.look < lookAtLeft,
    `the look is heading left (${state.riding.steering.look.toFixed(3)})`,
  );
});

test("down swipe held through ride exit is consumed and never sits, turns or lies the rider down", () => {
  const wave = makeWave({ shoulderLength: 60 });
  const start = startRiding(wave, 1.2);
  let state = start.state;
  let t = start.t;
  let exitAt = -1;
  const modes = new Set();
  // The 60 m shoulder wave now carries a shore-line ride for ~30 s before the
  // wave dies; run long enough to cover the whole ride and its exit. The
  // assertion is about the held swipe being consumed at the exit - not the
  // ride length - so all post-exit checks below stay unchanged.
  for (let i = 0; i < 60 * 45; i++) {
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
