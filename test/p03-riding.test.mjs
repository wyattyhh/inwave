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

test("ride ends gently: prone in place, no automatic paddle-back, idle holds position", () => {
  const { state: start, t: t0, field } = enterRiding();
  let state = start;
  let t = t0;
  // Hold a cutback until it exits cleanly; then leave the player idle.
  let exitT = -1;
  for (let i = 0; i < 1200; i++) {
    const frame = state.mode === "RIDING" ? left() : idle();
    state = stepSurfer(state, frame, DT, t, field, DEFAULT_PARAMS).state;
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
  // Peel complete / wave over ends as wave-done.
  const done = stepRide(createRideState(t), rideContext(wave, {
    t: wave.breakEnd + 0.01, x: front, z,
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
    state = stepSurfer(state, dragFrame, DT, t, field, DEFAULT_PARAMS).state;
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
  const shoulder = buildDragFrame(true, 200, 0, 180, VIEW);
  const trimUp = buildDragFrame(true, 200, -200, 180, VIEW);
  const trimDown = buildDragFrame(true, 200, 200, 180, VIEW);
  const results = {};
  for (const q of classes) {
    const rides = byClass[q].map((w) => simulateRide(w, shoulder));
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
  const up = byClass.exceptional.map((w) => simulateRide(w, trimUp));
  const down = byClass.exceptional.map((w) => simulateRide(w, trimDown));
  assert.ok(
    median(up.map((r) => r.avgSpeed)) > median(down.map((r) => r.avgSpeed)) + 0.3,
    "trimming high is faster than trimming low across exceptional rides",
  );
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
    const lookY = frame.active ? frame.dirY * frame.distance : 0;
    const sample = sampleWave(wave, state.locomotion.x, state.locomotion.z, t);
    const rr = stepRide(state.riding, {
      dt: DT,
      t,
      x: state.locomotion.x,
      z: state.locomotion.z,
      yaw: state.locomotion.yaw,
      gazeYaw: state.pose.gazeYaw,
      trimInput: Math.max(-1, Math.min(1, -lookY)),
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

test("simulation evidence: cutback engages, reverses heading and exits cleanly on both hands", () => {
  for (const peelDir of [-1, 1]) {
    const cutbackFrame = () => buildDragFrame(true, 200 * peelDir, 0, 180, VIEW);
    const sim = runRideSim({ peelDir, peakX: peelDir < 0 ? 10 : -10 }, cutbackFrame, "front");
    assert.ok(sim.lines.has("cutback"), `peelDir ${peelDir} cutback line engaged, saw ${[...sim.lines]}`);
    assert.ok(
      sim.minTowardFront < -0.5,
      `peelDir ${peelDir} board reversed toward the breaking front, min progress ${sim.minTowardFront}`,
    );
    assert.equal(sim.exit, "cutback-exit", `peelDir ${peelDir} exit ${sim.exit}`);
    assert.equal(sim.state.mode, "PADDLE", `peelDir ${peelDir} handed over to prone`);
    assert.equal(sim.state.paddleBack?.active ?? false, false, `peelDir ${peelDir} no automatic paddle-back`);
    assert.ok(sim.duration > RIDE.cutbackMinTime, `peelDir ${peelDir} cutback held ${sim.duration}`);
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

test("simulation evidence: every gentle exit engages and hands over to paddle-back", () => {
  const cases = [
    {
      exit: "off-shoulder",
      overrides: {},
      position: "nearEnd",
      frame: () => buildDragFrame(true, 200, 0, 180, VIEW),
    },
    {
      exit: "lost-face",
      overrides: {},
      position: "front",
      frame: () => idleFrame(),
    },
    {
      exit: "cutback-exit",
      overrides: {},
      position: "front",
      frame: () => buildDragFrame(true, -200, 0, 180, VIEW),
    },
    {
      exit: "wave-done",
      overrides: { shoulderLength: 14, peelSpeed: 3 },
      position: "front",
      frame: () => buildDragFrame(true, 0, -200, 180, VIEW),
    },
  ];
  for (const c of cases) {
    const sim = runRideSim(c.overrides, c.frame, c.position);
    assert.equal(sim.exit, c.exit, `${c.exit} exit engaged, got ${sim.exit}`);
    assert.equal(sim.state.mode, "PADDLE", `${c.exit} left RIDING`);
    assert.equal(sim.state.paddleBack?.active ?? false, false, `${c.exit} no automatic paddle-back`);
    assert.ok(sim.duration > 0 && sim.duration < 25, `${c.exit} duration ${sim.duration}`);
    assert.ok(sim.maxSpeed <= RIDE.maxSpeed + 1e-6, `${c.exit} max speed ${sim.maxSpeed}`);
  }
});
