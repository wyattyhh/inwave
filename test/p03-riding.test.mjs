import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { wrapAngle } from "../src/state-machine.ts";
import {
  RIDE,
  classifyRideGaze,
  createRideState,
  forwardOf,
  stepRide,
  yawToward,
} from "../src/riding.ts";
import {
  breakingFrontX,
  createWave,
  generateWaves,
  sampleWave,
  waveCrestZ,
  waveSpeed,
} from "../src/wave.ts";
import { rngFromSeed } from "../src/rng.ts";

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
  // A moderate look against the wave (17 deg on the default gaze range)
  // already engages the cutback line instead of staying on shore.
  assert.equal(classifyRideGaze(Math.PI - 0.3, -1, DEFAULT_PARAMS), "cutback");
  assert.equal(classifyRideGaze(Math.PI - 0.3, 1, DEFAULT_PARAMS), "shoulder");
});

test("riding look drag: head gaze glides with the drag while body and board stay automatic", () => {
  const a = enterRiding();
  const b = enterRiding();
  assert.ok(a.state.pose.popUp > 0.9, `standing pop-up ${a.state.pose.popUp}`);
  let look = a.state;
  let auto = b.state;
  let tLook = a.t;
  let tAuto = b.t;
  // Brief 0.3 s look, inside steerLookOnly 0.35 s: camera-only.
  for (let i = 0; i < 18; i++) {
    look = stepSurfer(look, right(), DT, tLook, a.field, DEFAULT_PARAMS).state;
    auto = stepSurfer(auto, idle(), DT, tAuto, b.field, DEFAULT_PARAMS).state;
    tLook += DT;
    tAuto += DT;
  }
  assert.equal(look.mode, "RIDING");
  const gazeOff = Math.abs(wrapAngle(look.pose.gazeYaw - Math.PI));
  assert.ok(gazeOff > 0.2, `head glance follows the right drag (${gazeOff})`);
  assert.ok(Math.abs(look.pose.glanceYaw) > 0.2, `glance carries the look (${look.pose.glanceYaw})`);
  assert.ok(look.pose.gazePitch >= auto.pose.gazePitch - 1e-9, "right drag does not tilt the camera");
  // Body and board are bit-identical to the idle twin: drag only drives the
  // head glance/camera, never locomotion or the ride line.
  assert.equal(look.pose.boardYaw, look.locomotion.yaw);
  assert.equal(look.pose.bodyYaw, auto.pose.bodyYaw);
  assert.equal(look.locomotion.yaw, auto.locomotion.yaw);
  assert.equal(look.locomotion.speed, auto.locomotion.speed);
  assert.equal(look.riding.line, auto.riding.line);
  assert.equal(look.riding.trim, auto.riding.trim);
  assert.equal(look.riding.targetYaw, auto.riding.targetYaw);
  assert.equal(look.riding.lean, auto.riding.lean);
  assert.ok(Math.abs(look.locomotion.yawRate) <= DEFAULT_PARAMS.turnRate + 1e-6);
});

test("brief looks left/right during a ride only move the head glance and never carve the board", () => {
  const a = enterRiding();
  const b = enterRiding();
  let state = a.state;
  let auto = b.state;
  let t = a.t;
  let tAuto = b.t;
  let sawCutback = false;
  let sawShoulder = false;
  let maxGlance = 0;
  // Each look (0.2 s a side) stays inside RIDE.steerLookOnly: camera-only, no carve.
  for (const drag of [right(), left(), right(), left()]) {
    for (let i = 0; i < 12; i++) {
      state = stepSurfer(state, drag, DT, t, a.field, DEFAULT_PARAMS).state;
      auto = stepSurfer(auto, idle(), DT, tAuto, b.field, DEFAULT_PARAMS).state;
      t += DT;
      tAuto += DT;
      maxGlance = Math.max(maxGlance, Math.abs(wrapAngle(state.pose.gazeYaw - Math.PI)));
      assert.equal(state.riding.line, "shore", "a brief look keeps the automatic shore line");
      if (state.riding.line === "cutback") sawCutback = true;
      if (state.riding.line === "shoulder") sawShoulder = true;
    }
  }
  assert.equal(sawCutback, false, "a brief look never selects the cutback line");
  assert.equal(sawShoulder, false, "a brief look never selects the shoulder line");
  assert.equal(state.mode, "RIDING");
  assert.equal(state.locomotion.yaw, auto.locomotion.yaw, "board heading equals the idle twin");
  assert.equal(state.locomotion.speed, auto.locomotion.speed, "board speed equals the idle twin");
  assert.equal(state.riding.targetYaw, auto.riding.targetYaw, "auto ride target unchanged");
  assert.equal(state.riding.turnOffset, 0, "a brief look never commands a carve");
  assert.equal(state.pose.bodyYaw, auto.pose.bodyYaw, "body stays on the automatic line");
  assert.ok(maxGlance > 0.2, `head glance swung with the drag (${maxGlance})`);
});

test("up and down drags only tilt the camera: no trim, no braking, no weight shift, no lie-down", () => {
  const a = enterRiding();
  const b = enterRiding();
  const c = enterRiding();
  let upState = a.state;
  let downState = b.state;
  let idleState = c.state;
  let tUp = a.t;
  let tDown = b.t;
  let tIdle = c.t;
  for (let i = 0; i < 90; i++) {
    upState = stepSurfer(upState, up(), DT, tUp, a.field, DEFAULT_PARAMS).state;
    downState = stepSurfer(downState, down(), DT, tDown, b.field, DEFAULT_PARAMS).state;
    idleState = stepSurfer(idleState, idle(), DT, tIdle, c.field, DEFAULT_PARAMS).state;
    tUp += DT;
    tDown += DT;
    tIdle += DT;
  }
  for (const s of [upState, downState, idleState]) {
    assert.equal(s.mode, "RIDING");
    assert.equal(s.riding.trim, 0, "rides trim never follows a drag");
    assert.equal(s.pose.weightShift, 0, "weight shift never follows a drag");
  }
  assert.equal(upState.locomotion.yaw, idleState.locomotion.yaw);
  assert.equal(downState.locomotion.yaw, idleState.locomotion.yaw);
  assert.equal(upState.locomotion.speed, idleState.locomotion.speed);
  assert.equal(downState.locomotion.speed, idleState.locomotion.speed);
  assert.equal(upState.riding.targetSpeed, idleState.riding.targetSpeed);
  assert.equal(downState.riding.targetSpeed, idleState.riding.targetSpeed);
  // Camera pitch responds: up drag looks higher, down drag looks onto the deck.
  assert.ok(
    upState.pose.gazePitch < idleState.pose.gazePitch - 0.05,
    `up drag lifts the camera (${upState.pose.gazePitch} vs ${idleState.pose.gazePitch})`,
  );
  assert.ok(
    downState.pose.gazePitch > idleState.pose.gazePitch + 0.2,
    `down drag drops the camera (${downState.pose.gazePitch} vs ${idleState.pose.gazePitch})`,
  );
  // Down swipe never lies the rider down or sits them up.
  assert.ok(downState.pose.popUp >= RIDE.popupThreshold - 1e-6, "still standing after holding down");
  assert.equal(downState.pose.sit, 0);
  assert.equal(downState.pose.pivot, 0);
});

test("ride ends gently: prone in place, no automatic paddle-back, idle holds position", () => {
  const { state: start, t: t0, field } = enterRiding();
  let state = start;
  let t = t0;
  // Let the automatic ride line run until it exits gently; then stay idle.
  let exitT = -1;
  for (let i = 0; i < 1200; i++) {
    state = stepSurfer(state, idle(), DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
    if (exitT < 0 && state.mode !== "RIDING") exitT = t;
    if (exitT >= 0 && t - exitT > 1) break;
  }
  assert.ok(exitT > 0, "ride exits gently");
  // No automatic paddle-back (owner 2026-12-31): the surfer ends up prone
  // right where the ride ended and the player paddles back manually.
  assert.equal(state.paddleBack?.active ?? false, false, "no automatic paddle-back after ride exit");
  // The board coasts down by inertia (GLIDE_TAU) and settles prone in place.
  let settled = false;
  for (let i = 0; i < 60 * 20 && !settled; i++) {
    state = stepSurfer(state, idle(), DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
    settled = state.pose.popUp < 0.05 && state.locomotion.speed === 0;
  }
  assert.ok(settled, "surfer coasts to a prone stop (pop-up and speed settle to zero)");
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

// ---------------------------------------------------------------------------
// Fine-grained riding audit: state timer, pocket/shoulder speed, hysteresis,
// cutback geometry both hands, every gentle exit and cross-class ride sims.
// ---------------------------------------------------------------------------

function auditWave(overrides = {}) {
  return createWave({
    id: "audit-wave",
    seed: "audit",
    arrival: 100,
    height: 1.4,
    period: 11,
    peelAngle: 50,
    peelSpeed: 1.2,
    steepness: 0.7,
    shoulderLength: 40,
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

function rideContext(wave, opts = {}) {
  const t = opts.t;
  const x = opts.x;
  const z = opts.z;
  const gazeYaw = opts.gazeYaw ?? Math.PI;
  const trimInput = opts.trimInput ?? 0;
  const sample = opts.sample ?? sampleWave(wave, x, z, t);
  return { dt: opts.dt ?? DT, t, x, z, yaw: opts.yaw ?? Math.PI, gazeYaw, trimInput, wave, sample, params: DEFAULT_PARAMS };
}

function zeroSample() {
  return {
    height: 0,
    steepness: 0,
    foam: 0,
    face: 0,
    crest: 0,
    foamAge: 0,
    behindFront: 0,
    envelope: 0,
    broken: 0,
  };
}

test("ride state timer counts seconds since RIDING started, not absolute clock time", () => {
  const start = createRideState(123.4);
  assert.equal(start.elapsed, 0, `elapsed starts at zero, got ${start.elapsed}`);
  const stepped = stepRide(start, {
    dt: 0.25,
    t: 123.4,
    x: 0,
    z: 0,
    yaw: Math.PI,
    gazeYaw: Math.PI,
    trimInput: 0,
    wave: null,
    sample: null,
    params: DEFAULT_PARAMS,
  });
  assert.ok(Math.abs(stepped.state.elapsed - 0.25) < 1e-9, `elapsed after 0.25s ${stepped.state.elapsed}`);
});

test("shoulder position spans 0 at the breaking front to 1 at the shoulder end for the current front", () => {
  const wave = auditWave({ peelSpeed: 1.5, shoulderLength: 40 });
  const t = wave.breakStart + 20; // front has peeled 30 m of the 40 m wall
  const crestZ = waveCrestZ(wave, t);
  const front = breakingFrontX(wave, t);
  const L = wave.shoulderLength;
  const z = crestZ + 3.5;

  // Pocket: board exactly at the current breaking front -> 0.
  const atFront = stepRide(createRideState(t), rideContext(wave, { t, x: front, z }));
  assert.equal(atFront.state.line, "shore");
  assert.ok(atFront.state.shoulderPos < 0.02, `pocket shoulderPos ${atFront.state.shoulderPos}`);

  // Near the shoulder end, 0.8 m short of the off-shoulder margin: the
  // remaining rideable wall is 10 m, so 9.2 m ahead is 0.92 of the wall.
  const alongEnd = L - 0.8;
  const xEnd = wave.peakX + wave.peelDir * alongEnd;
  const nearEnd = stepRide(createRideState(t), rideContext(wave, { t, x: xEnd, z }));
  assert.ok(nearEnd.state.exit === null, `near-end should still be riding, exit ${nearEnd.state.exit}`);
  const expected = (alongEnd - 30) / (L - 30);
  assert.ok(
    Math.abs(nearEnd.state.shoulderPos - expected) < 0.01,
    `shoulderPos ${nearEnd.state.shoulderPos} should be ${expected} (0 at front, 1 at shoulder end)`,
  );

  // Pocket speed beats shoulder-end speed with the same trim and face slope.
  assert.ok(
    atFront.state.targetSpeed > nearEnd.state.targetSpeed + 0.25,
    `pocket ${atFront.state.targetSpeed} vs shoulder end ${nearEnd.state.targetSpeed}`,
  );
});

test("gaze-line classification hysteresis holds a line inside the 0.78..1.0 threshold band", () => {
  const wave = auditWave({ peelSpeed: 1.2, shoulderLength: 40 });
  const t = wave.breakStart + 3.5;
  const front = breakingFrontX(wave, t);
  const along = wave.peelDir * 6; // 1.8 m ahead of the front
  const x = wave.peakX + along;
  const z = waveCrestZ(wave, t) + 3.5;
  const T = Math.max(0.2, DEFAULT_PARAMS.gazeYawRange) * RIDE.lineThreshold;
  let state = createRideState(t);
  const step = (fraction) => {
    const res = stepRide(state, rideContext(wave, { t, x, z, gazeYaw: Math.PI + fraction * T }));
    state = res.state;
    return state.line;
  };
  assert.equal(step(0), "shore");
  assert.equal(step(0.9), "shore");
  assert.equal(step(1.01), "shoulder");
  assert.equal(step(0.9), "shoulder", "shoulder holds inside the hysteresis band");
  assert.equal(step(0.79), "shoulder", "shoulder still holds above 0.78 of the switch threshold");
  assert.equal(step(0.7), "shore", "shoulder drops below the hysteresis band");
  assert.equal(step(0.9), "shore", "shore needs the full threshold to re-enter shoulder");
  assert.equal(step(-1.01), "cutback");
  assert.equal(step(-0.9), "cutback", "cutback holds inside the hysteresis band");
  assert.equal(step(-0.7), "shore", "cutback drops below the hysteresis band");
  assert.equal(step(-0.9), "shore", "shore needs the full threshold to re-enter cutback");
  // Fixed front reference is consistent with the wave geometry.
  assert.ok(Math.abs(front - (wave.peakX + wave.peelDir * wave.peelSpeed * (t - wave.breakStart))) < 1e-9);
});

test("trim and pocket speed: high trim, steep face and pocket increase target speed", () => {
  const wave = auditWave({ peelSpeed: 1.2, shoulderLength: 40 });
  const t = wave.breakStart + 3.5;
  const front = breakingFrontX(wave, t);
  const x = front + wave.peelDir * 4; // ahead on the face
  const z = waveCrestZ(wave, t) + 3.5;
  const settle = (trimInput) => {
    let state = createRideState(t);
    for (let i = 0; i < 120; i++) {
      state = stepRide(state, rideContext(wave, { t, x, z, trimInput })).state;
    }
    return state;
  };
  const high = settle(1);
  const low = settle(-1);
  assert.ok(high.trim > 0.95 && low.trim < -0.95, `trim ${high.trim} ${low.trim}`);
  assert.ok(high.targetSpeed > low.targetSpeed + 1.5, `trim speed ${high.targetSpeed} vs ${low.targetSpeed}`);
  assert.ok(high.faceSlope > 0.3, `downhill face slope ${high.faceSlope}`);
  assert.equal(high.line, "shore");
  // Target speed stays inside the configured band.
  assert.ok(low.targetSpeed >= 0.25 && high.targetSpeed <= 9.5);
});

test("cutback steers toward the breaking front on both right and left handers", () => {
  for (const peelDir of [-1, 1]) {
    const wave = auditWave({ peelDir, peelSpeed: 1.2, shoulderLength: 40 });
    const t = wave.breakStart + 3.5;
    const front = breakingFrontX(wave, t);
    const along = wave.peelDir * (wave.peelSpeed * (t - wave.breakStart) + 5);
    const x = wave.peakX + along;
    const z = waveCrestZ(wave, t) + 3.5;
    const gazeYaw = Math.PI + 0.8 / peelDir; // gaze against the wave
    assert.equal(classifyRideGaze(gazeYaw, peelDir, DEFAULT_PARAMS), "cutback");
    const res = stepRide(createRideState(t), rideContext(wave, { t, x, z, gazeYaw }));
    assert.equal(res.state.line, "cutback");
    const dirX = front - x;
    const dirZ = waveCrestZ(wave, t) - z;
    const len = Math.hypot(dirX, dirZ);
    const f = forwardOf(res.state.targetYaw);
    const dot = (f.x * dirX + f.z * dirZ) / len;
    assert.ok(dot > 0.95, `peelDir ${peelDir} cutback heading aims at breaking front, dot ${dot}`);
  }
});

test("cutback exit requires the minimum hold or a clear exit behind the breaking front", () => {
  const wave = auditWave({ peelSpeed: 1.2, shoulderLength: 40 });
  const t = wave.breakStart + 3.5;
  const front = breakingFrontX(wave, t);
  const x = wave.peakX + wave.peelDir * (wave.peelSpeed * (t - wave.breakStart) + 5);
  const z = waveCrestZ(wave, t) + 3.5;
  const gazeYaw = Math.PI - 0.8; // right-hander cutback
  const baseSample = sampleWave(wave, x, z, t);
  let state = stepRide(createRideState(t), rideContext(wave, { t, x, z, gazeYaw })).state;
  assert.equal(state.line, "cutback");
  // Clear exit far behind the front fires immediately.
  const far = stepRide(state, rideContext(wave, {
    t, x, z, gazeYaw,
    sample: { ...baseSample, behindFront: RIDE.cutbackExitBehind + 0.5, face: 1, foam: 0 },
  }));
  assert.equal(far.exit, "cutback-exit");
  assert.equal(far.state.targetSpeed, 0);
  // Just behind the front does not exit before cutbackMinTime ...
  const nearSample = { ...baseSample, behindFront: 1.5, face: 1, foam: 0 };
  state = createRideState(t);
  let exit = null;
  const holdSteps = Math.floor((RIDE.cutbackMinTime - 0.2) / DT);
  for (let i = 0; i < holdSteps; i++) {
    const r = stepRide(state, rideContext(wave, { t, x, z, gazeYaw, sample: nearSample }));
    state = r.state;
    assert.equal(r.exit, null, `premature cutback exit at step ${i}`);
    exit = r.exit;
  }
  // ... then exits once the hold reaches cutbackMinTime behind the front.
  for (let i = 0; i < Math.ceil(0.5 / DT); i++) {
    const r = stepRide(state, rideContext(wave, { t, x, z, gazeYaw, sample: nearSample }));
    state = r.state;
    if (r.exit) { exit = r.exit; break; }
  }
  assert.equal(exit, "cutback-exit");
  // Foam threshold also completes the cutback once the hold is long enough.
  state = createRideState(t);
  state = stepRide(state, rideContext(wave, { t, x, z, gazeYaw })).state;
  state = { ...state, cutbackTime: RIDE.cutbackMinTime + 0.05 };
  const foamy = stepRide(state, rideContext(wave, {
    t, x, z, gazeYaw,
    sample: { ...baseSample, behindFront: 0.5, foam: RIDE.cutbackExitFoam + 0.05, face: 0.2 },
  }));
  assert.equal(foamy.exit, "cutback-exit");
});

test("gentle exits: wave-done, off-shoulder, lost-face after grace, readable resets grace", () => {
  const wave = auditWave({ peelSpeed: 1.2, shoulderLength: 40 });
  const t = wave.breakStart + 3.5;
  const front = breakingFrontX(wave, t);
  const z = waveCrestZ(wave, t) + 3.5;
  // Missing wave/sample ends gently as wave-done.
  const none = stepRide(createRideState(t), {
    dt: DT, t, x: 0, z: 0, yaw: Math.PI, gazeYaw: Math.PI, trimInput: 0,
    wave: null, sample: null, params: DEFAULT_PARAMS,
  });
  assert.equal(none.exit, "wave-done");
  assert.equal(none.state.targetSpeed, 0);
  // Wave continuity (owner spec): peel completion alone does NOT end the
  // ride; wave-done only when energy is spent into whitewater (closeEnd).
  const peelDone = stepRide(createRideState(t), rideContext(wave, {
    t: wave.breakEnd + 0.01, x: front, z,
    sample: { ...zeroSample(), face: 1, steepness: 0.6 },
  }));
  assert.equal(peelDone.exit, null, "peel completion does not end the ride");
  const done = stepRide(createRideState(t), rideContext(wave, {
    t: wave.closeEnd + 0.01, x: front, z,
    sample: { ...zeroSample(), face: 1, steepness: 0.6 },
  }));
  assert.equal(done.exit, "wave-done");
  // Running off the shoulder end ends gently as off-shoulder.
  const xEnd = wave.peakX + wave.peelDir * (wave.shoulderLength - RIDE.shoulderExitMargin + 0.05);
  const off = stepRide(createRideState(t), rideContext(wave, { t, x: xEnd, z }));
  assert.equal(off.exit, "off-shoulder");
  // Off the wave face: lost-face only after the grace period, and a readable
  // frame resets the timer.
  const xFace = front + wave.peelDir * 4;
  let state = createRideState(t);
  const stepsFor = (seconds) => Math.floor(seconds / DT);
  for (let i = 0; i < stepsFor(RIDE.lostFaceGrace - 0.1); i++) {
    const r = stepRide(state, rideContext(wave, { t, x: xFace, z, sample: zeroSample() }));
    assert.equal(r.exit, null, `lost-face exited early at ${i}`);
    state = r.state;
  }
  // One readable frame resets the accumulated off-face time.
  state = stepRide(state, rideContext(wave, {
    t, x: xFace, z,
    sample: { ...zeroSample(), face: 0.5, steepness: 0.5 },
  })).state;
  assert.equal(state.lostFaceTime, 0);
  for (let i = 0; i < stepsFor(RIDE.lostFaceGrace - 0.2); i++) {
    const r = stepRide(state, rideContext(wave, { t, x: xFace, z, sample: zeroSample() }));
    assert.equal(r.exit, null, `reset grace exited at ${i}`);
    state = r.state;
  }
  let lost = null;
  for (let i = 0; i < stepsFor(0.5); i++) {
    const r = stepRide(state, rideContext(wave, { t, x: xFace, z, sample: zeroSample() }));
    state = r.state;
    if (r.exit) { lost = r.exit; break; }
  }
  assert.equal(lost, "lost-face");
});

function startRidingAtWave(wave, t, dragFrame) {
  const frontAlong = Math.max(0, Math.min(wave.shoulderLength, wave.peelSpeed * Math.max(0, t - wave.breakStart)));
  const along = Math.min(wave.shoulderLength - 0.8, frontAlong + Math.min(4, Math.max(1, wave.shoulderLength * 0.25)));
  const x = wave.peakX + wave.peelDir * along;
  const z = waveCrestZ(wave, t) + 3.5;
  const yaw = yawToward(wave.peelDir * RIDE.shoulderLateral, RIDE.shoulderShore);
  const base = createSurfer();
  const field = { activeWavesAt: () => [wave] };
  const state = {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: { ...base.locomotion, x, z, yaw, speed: waveSpeed(wave) * 1.1 },
    pose: { ...base.pose, gazeYaw: Math.PI, bodyYaw: yaw, boardYaw: yaw, popUp: 1, sit: 0 },
    riding: createRideState(t),
  };
  return { state, t, field, dragFrame };
}

function simulateRide(wave, dragFrame, maxSeconds = 30) {
  let { state, t, field } = startRidingAtWave(wave, wave.breakStart + 1, dragFrame);
  let speedSum = 0;
  let n = 0;
  let maxSpeed = 0;
  for (let i = 0; i < maxSeconds * 60; i++) {
    if (state.mode !== "RIDING") break;
    speedSum += state.locomotion.speed;
    maxSpeed = Math.max(maxSpeed, state.locomotion.speed);
    n++;
    // A function supplies a per-frame policy (live steering); a fixed frame
    // keeps the original constant-gesture path for the other tests.
    const frame = typeof dragFrame === "function" ? dragFrame(state, i * DT) : dragFrame;
    state = stepSurfer(state, frame, DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
  }
  return { state, duration: n * DT, avgSpeed: n ? speedSum / n : 0, maxSpeed, ended: state.mode !== "RIDING" };
}

test("simulated rides across all wave classes end gently with bounded durations and speeds", () => {
  const waves = generateWaves(DEFAULT_PARAMS, rngFromSeed("audit-rides"), 80, 100, "audit-rides");
  const classes = ["closeout", "weak", "average", "good", "exceptional"];
  const byClass = Object.fromEntries(classes.map((q) => [q, waves.filter((w) => w.quality === q).slice(0, 3)]));
  for (const q of classes) assert.ok(byClass[q].length >= 2, `enough ${q} waves generated`);
  const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  // Live steering (owner supplement): holding a lateral look continuously is
  // a deliberate over-turn kick-out, not a shoulder-line hold. A constant
  // right hold now crosses the exit angle in ~3.2 s on every class (measured:
  // 14/15 rides kick out at 3.23 s, 195 frames = 3.25 s quantised), so it
  // masks the wave-class difference. Trace the shoulder line the way the live
  // control does: brief right corrections when the heading is short of the
  // shoulder angle, release (camera-only/idle) otherwise; the board then
  // either runs out of shoulder or rides to wave-done per wave class.
  const shoulderOffset = yawToward(
    DEFAULT_PARAMS.peelDir * RIDE.shoulderLateral,
    RIDE.shoulderShore,
  );
  const shoulderLine = (state) => {
    const wave = state.rideWave;
    const target = wave
      ? yawToward(wave.peelDir * RIDE.shoulderLateral, RIDE.shoulderShore)
      : shoulderOffset;
    return wrapAngle(target - state.locomotion.yaw) > 0.15 ? right() : idle();
  };
  const trimUp = buildDragFrame(true, 0, -200, 180, VIEW);
  const trimDown = buildDragFrame(true, 0, 200, 180, VIEW);
  const results = {};
  for (const q of classes) {
    const rides = byClass[q].map((w) => simulateRide(w, shoulderLine));
    for (const r of rides) {
      assert.ok(r.ended, `${q} ride should end within 30 s`);
      assert.equal(r.state.mode, "PADDLE");
      assert.equal(r.state.paddleBack?.active ?? false, false, `${q} ride ends prone in place, no auto paddle-back`);
      assert.ok(r.avgSpeed > 3 && r.avgSpeed < 9.5, `${q} avg speed ${r.avgSpeed}`);
      assert.ok(r.maxSpeed <= 9.5 + 1e-6, `${q} max speed ${r.maxSpeed}`);
      assert.ok(r.duration > 1 && r.duration < 25, `${q} ride duration ${r.duration}`);
    }
    results[q] = { duration: median(rides.map((r) => r.duration)), speed: median(rides.map((r) => r.avgSpeed)) };
  }
  assert.ok(
    results.closeout.duration < results.exceptional.duration,
    `closeout ${results.closeout.duration}s should be shorter than exceptional ${results.exceptional.duration}s`,
  );
  // Vertical drags (up/down) never alter the automatic ride: the trajectory,
  // duration and average speed match exactly (camera-only).
  for (const w of byClass.exceptional) {
    const up = simulateRide(w, trimUp);
    const down = simulateRide(w, trimDown);
    assert.ok(Math.abs(up.duration - down.duration) < 1e-9, `duration ${up.duration} vs ${down.duration}`);
    assert.ok(Math.abs(up.avgSpeed - down.avgSpeed) < 1e-9, `avg speed ${up.avgSpeed} vs ${down.avgSpeed}`);
  }
});

// ---------------------------------------------------------------------------
// Simulation evidence: full stepSurfer rides proving cutback engagement,
// the trim/pocket speed cap, and every gentle exit hand-over to paddle-back.
// ---------------------------------------------------------------------------

function beginRideSim(overrides = {}, position = "front") {
  const wave = createWave({
    id: "sim-wave",
    seed: "sim",
    arrival: 100,
    height: 1.4,
    period: 9,
    peelAngle: 55,
    peelSpeed: 1.2,
    steepness: 0.8,
    shoulderLength: 40,
    consistency: 0.9,
    peakX: 10,
    peelDir: -1,
    quality: "closeout",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
    ...overrides,
  });
  const t = wave.breakStart + 1;
  const frontAlong = Math.max(
    0,
    Math.min(wave.shoulderLength, wave.peelSpeed * Math.max(0, t - wave.breakStart)),
  );
  let along = frontAlong + Math.min(4, Math.max(1, wave.shoulderLength * 0.25));
  if (position === "nearEnd") along = Math.max(frontAlong + 0.5, wave.shoulderLength - 3);
  along = Math.min(wave.shoulderLength - 0.8, Math.max(frontAlong + 0.1, along));
  const x = wave.peakX + wave.peelDir * along;
  const z = waveCrestZ(wave, t) + 3.5;
  const yaw = yawToward(wave.peelDir * RIDE.shoulderLateral, RIDE.shoulderShore);
  const base = createSurfer();
  const state = {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: {
      ...base.locomotion,
      x,
      z,
      yaw,
      speed: waveSpeed(wave) * 1.1,
    },
    pose: { ...base.pose, gazeYaw: Math.PI, bodyYaw: yaw, boardYaw: yaw, popUp: 1, sit: 0 },
    riding: createRideState(t),
  };
  return { wave, state, t, field: { activeWavesAt: () => [wave] } };
}

function runRideSim(overrides, frameFn, position = "front", maxSeconds = 30) {
  let { wave, state, t, field } = beginRideSim(overrides, position);
  const lines = new Set();
  let exit = null;
  let duration = 0;
  let maxSpeed = 0;
  let maxTarget = 0;
  let minTowardFront = 1;
  for (let i = 0; i < maxSeconds * 60; i++) {
    if (state.mode !== "RIDING") break;
    const frame = frameFn();
    const sample = sampleWave(wave, state.locomotion.x, state.locomotion.z, t);
    // Mirror the live riding wiring: after pop-up the drag only moves the
    // camera, so the ride layer always sees neutral steering and trim.
    const rr = stepRide(state.riding, {
      dt: DT,
      t,
      x: state.locomotion.x,
      z: state.locomotion.z,
      yaw: state.locomotion.yaw,
      gazeYaw: Math.PI,
      steerInput: 0,
      trimInput: 0,
      wave,
      sample,
      params: DEFAULT_PARAMS,
    });
    lines.add(rr.state.line);
    maxTarget = Math.max(maxTarget, rr.state.targetSpeed);
    if (rr.exit) exit = rr.exit;
    const forward = forwardOf(state.locomotion.yaw);
    minTowardFront = Math.min(minTowardFront, forward.x * wave.peelDir);
    state = stepSurfer(state, frame, DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
    duration += DT;
    maxSpeed = Math.max(maxSpeed, state.locomotion.speed);
  }
  return { wave, state, lines, exit, duration, maxSpeed, maxTarget, minTowardFront };
}

test("simulation evidence: brief alternating looks never carve the board on either hand", () => {
  for (const peelDir of [-1, 1]) {
    const wave = auditWave({ peelDir, peakX: peelDir < 0 ? 10 : -10, peelSpeed: 1.2, shoulderLength: 40 });
    const t0 = wave.breakStart + 1;
    let { state, t, field } = startRidingAtWave(wave, t0, idle());
    const lines = new Set();
    let minTowardFront = 1;
    let minSpeedForward = 1;
    for (let i = 0; i < 60 * 20 && state.mode === "RIDING"; i++) {
      // Brief looks (0.2 s a side) inside the camera-only window: neither
      // side may engage the carve or change the line.
      const dx = (Math.floor(i / 12) % 2 === 0 ? 1 : -1) * (peelDir < 0 ? 200 : -200);
      state = stepSurfer(state, buildDragFrame(true, dx, 0, 180, VIEW), DT, t, field, DEFAULT_PARAMS).state;
      t += DT;
      if (state.mode !== "RIDING") break;
      lines.add(state.riding.line);
      const forward = forwardOf(state.locomotion.yaw);
      minTowardFront = Math.min(minTowardFront, forward.x * wave.peelDir);
      minSpeedForward = Math.min(minSpeedForward, forward.z);
      assert.equal(state.riding.turnOffset, 0, "a brief look never commands a carve");
      assert.equal(state.riding.kickOut, null, "a brief look never starts a kick-out");
    }
    assert.ok(!lines.has("cutback"), `peelDir ${peelDir} brief looks never enter cutback, saw ${[...lines]}`);
    assert.ok(!lines.has("shoulder"), `peelDir ${peelDir} brief looks never enter shoulder, saw ${[...lines]}`);
    assert.ok(minTowardFront > -0.1, `peelDir ${peelDir} never reverses toward the breaking front (${minTowardFront})`);
    assert.ok(minSpeedForward > 0.5, `peelDir ${peelDir} keeps riding shoreward (${minSpeedForward})`);
    assert.equal(state.mode, "PADDLE", `peelDir ${peelDir} ride ends gently prone`);
    assert.equal(state.paddleBack?.active ?? false, false, `peelDir ${peelDir} no automatic paddle-back`);
  }
});

test("simulation evidence: trim and pocket speed stay under the ride speed cap", () => {
  const wave = createWave({
    id: "cap-wave",
    seed: "cap",
    arrival: 100,
    height: 2.4,
    period: 14,
    peelAngle: 55,
    peelSpeed: 0.5,
    steepness: 0.9,
    shoulderLength: 40,
    consistency: 1,
    peakX: 10,
    peelDir: -1,
    quality: "good",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
  });
  const t = wave.breakStart + 3;
  const front = breakingFrontX(wave, t);
  const z = waveCrestZ(wave, t) + 3.5 + 3.5;
  const settle = (x, trimInput) => {
    let state = createRideState(t);
    for (let i = 0; i < 150; i++) {
      state = stepRide(state, {
        dt: DT,
        t,
        x,
        z,
        yaw: Math.PI,
        gazeYaw: Math.PI,
        trimInput,
        wave,
        sample: sampleWave(wave, x, z, t),
        params: DEFAULT_PARAMS,
      }).state;
    }
    return state;
  };
  const pocketX = front + wave.peelDir;
  const high = settle(pocketX, 1);
  const low = settle(pocketX, -1);
  const neutral = settle(pocketX, 0);
  // The raw bonuses (fast wave + steep face + pocket + high trim) would pass
  // the ceiling, so the result must sit exactly on the cap.
  assert.ok(high.targetSpeed <= RIDE.maxSpeed + 1e-9, `high trim capped at ${high.targetSpeed}`);
  assert.ok(high.targetSpeed >= RIDE.maxSpeed - 1e-6, `cap actually reached, got ${high.targetSpeed}`);
  assert.ok(low.targetSpeed >= RIDE.minSpeed, `low trim floor ${low.targetSpeed}`);
  assert.ok(high.targetSpeed > low.targetSpeed + 0.5, `trim still modulates under the cap ${high.targetSpeed} vs ${low.targetSpeed}`);
  assert.ok(neutral.targetSpeed > low.targetSpeed + 0.25, `neutral trim between low and high ${neutral.targetSpeed} vs ${low.targetSpeed}`);
  const shoulderEndX = wave.peakX + wave.peelDir * (wave.shoulderLength - RIDE.shoulderExitMargin - 0.05);
  const atEnd = settle(shoulderEndX, 0);
  assert.equal(atEnd.exit, null, "near shoulder end is still riding");
  assert.ok(atEnd.targetSpeed <= RIDE.maxSpeed && atEnd.targetSpeed >= RIDE.minSpeed);
  assert.ok(
    neutral.targetSpeed > atEnd.targetSpeed + 0.25,
    `pocket speed ${neutral.targetSpeed} beats shoulder end ${atEnd.targetSpeed}`,
  );
  // Full ride simulation: high trim in the pocket never exceeds the cap.
  const fastWave = { period: 14, height: 2.4, steepness: 0.9, peelSpeed: 0.5, shoulderLength: 40 };
  const sim = runRideSim(fastWave, () => buildDragFrame(true, 200, -200, 180, VIEW), "front");
  assert.equal(sim.state.mode, "PADDLE");
  assert.ok(sim.maxSpeed <= RIDE.maxSpeed + 1e-6, `simulated max speed ${sim.maxSpeed}`);
  assert.ok(sim.maxTarget <= RIDE.maxSpeed + 1e-6, `simulated max target ${sim.maxTarget}`);
});

test("brief looks and vertical drags leave the automatic ride exit unchanged; a sustained hold kicks out", () => {
  const wave = auditWave({ peelSpeed: 1.2, shoulderLength: 40 });
  const base = simulateRide(wave, idle());
  assert.ok(base.ended && base.state.mode === "PADDLE", "idle ride ends gently prone");
  // Vertical drags are camera-only for the whole ride.
  for (const [name, frame] of [["look-up", up()], ["look-down", down()]]) {
    const sim = simulateRide(wave, frame);
    assert.ok(sim.ended, `${name} ride ends within 30 s`);
    assert.equal(sim.state.mode, "PADDLE", `${name} hands over to prone`);
    assert.equal(sim.state.paddleBack?.active ?? false, false, `${name} no automatic paddle-back`);
    assert.ok(
      Math.abs(sim.duration - base.duration) < 1e-9,
      `${name} duration matches idle (${sim.duration} vs ${base.duration})`,
    );
    assert.ok(
      Math.abs(sim.avgSpeed - base.avgSpeed) < 1e-9,
      `${name} avg speed matches idle (${sim.avgSpeed} vs ${base.avgSpeed})`,
    );
  }
  // Run one ride holding a drag for holdSeconds, then idle; also reports
  // whether the over-turn threshold was ever reached.
  function rideWithHold(frame, holdSeconds) {
    let { state, t, field } = startRidingAtWave(wave, wave.breakStart + 1, idle());
    let n = 0;
    let speedSum = 0;
    let maxSpeed = 0;
    let sawKick = false;
    for (let i = 0; i < 60 * 30 && state.mode === "RIDING"; i++) {
      const f = i * DT < holdSeconds ? frame : idle();
      speedSum += state.locomotion.speed;
      maxSpeed = Math.max(maxSpeed, state.locomotion.speed);
      n++;
      state = stepSurfer(state, f, DT, t, field, DEFAULT_PARAMS).state;
      t += DT;
      if (state.riding?.kickOut || (state.riding && state.riding.overAngle >= RIDE.kickoutExitAngle)) sawKick = true;
    }
    return { state, duration: n * DT, avgSpeed: n ? speedSum / n : 0, maxSpeed, sawKick };
  }
  // A brief lateral look (0.3 s) stays inside the camera-only window: identical ride.
  for (const [name, frame] of [["brief-right", right()], ["brief-left", left()]]) {
    const sim = rideWithHold(frame, 0.3);
    assert.equal(sim.sawKick, false, `${name} never reaches the exit angle`);
    assert.ok(
      Math.abs(sim.duration - base.duration) < 1e-9,
      `${name} duration matches idle (${sim.duration} vs ${base.duration})`,
    );
    assert.ok(
      Math.abs(sim.avgSpeed - base.avgSpeed) < 1e-9,
      `${name} avg speed matches idle (${sim.avgSpeed} vs ${base.avgSpeed})`,
    );
  }
  // A sustained lateral hold (owner supplement) carves past the exit angle
  // and kicks out early into the prone manual paddle-back.
  for (const [name, frame] of [["hold-right", right()], ["hold-left", left()]]) {
    const sim = rideWithHold(frame, 30);
    assert.equal(sim.sawKick, true, `${name} reaches the exit angle`);
    assert.equal(sim.state.mode, "PADDLE", `${name} hands over to prone`);
    assert.equal(sim.state.paddleBack?.active ?? false, false, `${name} no automatic paddle-back`);
    assert.ok(
      sim.duration < base.duration - 0.5,
      `${name} kicks out before the automatic wave exit (${sim.duration} vs ${base.duration})`,
    );
    assert.ok(sim.maxSpeed <= RIDE.maxSpeed + 1e-6, `${name} max speed ${sim.maxSpeed}`);
  }
});
