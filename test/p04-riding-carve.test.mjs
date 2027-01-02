import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_BOARD_PROFILE,
  DEFAULT_PARAMS,
  RIDE_CAMERA,
  waveConditionFromWave,
} from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { alignmentRate } from "../src/steering.ts";
import { createSurfer, stepSurfer, setOutcomeOverride } from "../src/surfer.ts";
import {
  RIDE,
  createRideState,
  forwardOf,
  stepRide,
} from "../src/riding.ts";
import {
  breakingFrontX,
  createWave,
  sampleWave,
  waveCrestZ,
} from "../src/wave.ts";
import { RIDE_CAMERA as SCENE_RIDE_CAMERA, ridingFov } from "../src/scene.ts";
import { HUMAN, proneBodyPose, standingBodyPose } from "../src/body-pose.ts";
import { wrapAngle } from "../src/state-machine.ts";

const VIEW = 320;
const DT = 1 / 60;
const up = (speed = 180) => buildDragFrame(true, 0, -200, speed, VIEW);
const right = (speed = 180) => buildDragFrame(true, 200, 0, speed, VIEW);
const left = (speed = 180) => buildDragFrame(true, -200, 0, speed, VIEW);
const down = (speed = 180) => buildDragFrame(true, 0, 200, speed, VIEW);
const idle = () => idleFrame();

function makeWave(overrides = {}) {
  return createWave({
    id: "carve-wave",
    seed: "carve",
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

function facePoint(wave, t = wave.breakStart + 3.5) {
  const front = breakingFrontX(wave, t);
  return {
    t,
    x: front + wave.peelDir * 4,
    z: waveCrestZ(wave, t) + 3.5,
  };
}

function rideCtx(wave, p, gazeYaw, overrides = {}) {
  return {
    dt: DT,
    t: p.t,
    x: p.x,
    z: p.z,
    yaw: Math.PI,
    gazeYaw,
    trimInput: 0,
    wave,
    sample: sampleWave(wave, p.x, p.z, p.t),
    params: DEFAULT_PARAMS,
    ...overrides,
  };
}

function settleRide(wave, p, gazeYaw, steps = 300, overrides = {}) {
  let state = createRideState(p.t);
  for (let i = 0; i < steps; i++) {
    state = stepRide(state, rideCtx(wave, p, gazeYaw, overrides)).state;
  }
  return state;
}

function offsetFromShore(yaw) {
  return Math.atan2(Math.sin(yaw - Math.PI), Math.cos(yaw - Math.PI));
}

function enterRiding(waveOverride = {}) {
  const wave = makeWave(waveOverride);
  const field = { activeWavesAt: () => [wave] };
  let state = createSurfer();
  state = {
    ...state,
    mode: "PADDLE",
    locomotion: { ...state.locomotion, x: 0, z: 0, yaw: Math.PI, speed: 1.5 },
    pose: { ...state.pose, gazeYaw: Math.PI, bodyYaw: Math.PI, boardYaw: Math.PI },
  };
  let t = 99;
  // Catch outcome is probabilistic in production; force success (repo hook)
  // so this test exercises the ride, not the RNG seed (catch retune 2027-01-01).
  setOutcomeOverride(() => "ride");
  try {
    for (let i = 0; i < 900; i++) {
      const res = stepSurfer(state, up(), DT, t, field, DEFAULT_PARAMS);
      state = res.state;
      t += DT;
      if (state.mode === "RIDING") return { state, t, field, wave };
    }
  } finally {
    setOutcomeOverride(null);
  }
  throw new Error("never reached RIDING");
}

test("riding camera is wider and lower, framing the wave shoulder and whitewater", () => {
  // Wider glass: the standing ride opens the vertical FOV well past the base
  // first-person camera on both landscape and portrait screens.
  assert.equal(ridingFov(16 / 9, 0), 68);
  assert.equal(ridingFov(9 / 16, 0), 80);
  assert.ok(ridingFov(16 / 9, 1) >= 80, `landscape riding FOV ${ridingFov(16 / 9, 1)}`);
  assert.ok(ridingFov(9 / 16, 1) >= 90, `portrait riding FOV ${ridingFov(9 / 16, 1)}`);
  assert.ok(ridingFov(16 / 9, 1) > ridingFov(16 / 9, 0) + 10);
  assert.ok(ridingFov(9 / 16, 1) > ridingFov(9 / 16, 0) + 10);
  // Blend is monotonic and bounded between the base and riding framings.
  let prev = -1;
  for (let i = 0; i <= 10; i++) {
    const f = ridingFov(16 / 9, i / 10);
    assert.ok(f >= prev - 1e-9, `fov blend monotonic at ${i / 10}`);
    prev = f;
  }
  assert.equal(ridingFov(16 / 9, 5), ridingFov(16 / 9, 1));
  assert.equal(ridingFov(16 / 9, -2), ridingFov(16 / 9, 0));

  // Lower eye: the riding eye is the standing skeleton's crouched eye anchor
  // (1.78 m human proportions), well below the 1.66 m upright eye and shifted
  // back toward the tail relative to the prone eye; the gaze pitch lift still
  // raises the eye line toward the shoulder/whitewater instead of the deck.
  const proneEye = proneBodyPose(false, 0).eye;
  const standing = standingBodyPose(false, 0);
  const rideEye = standing.eye;
  assert.ok(
    rideEye.y <= 1.48 && rideEye.y < HUMAN.eyeHeight - 0.2,
    `riding eye height ${rideEye.y} (upright eye ${HUMAN.eyeHeight})`,
  );
  assert.ok(
    rideEye.y > proneEye.y + 0.5,
    `riding eye must stand well above the prone eye (${rideEye.y} vs ${proneEye.y})`,
  );
  assert.ok(
    rideEye.z > proneEye.z + 0.1,
    `riding eye shifts back over the tail relative to prone (${rideEye.z} vs ${proneEye.z})`,
  );
  assert.ok(RIDE_CAMERA.gazePitchLift >= 0.08, `riding gaze pitch lift ${RIDE_CAMERA.gazePitchLift}`);
  // The old independent eye-height constants are gone: the camera reads the
  // skeleton eye anchor instead of RIDE_CAMERA.standEyeY/Z.
  assert.equal("standEyeY" in RIDE_CAMERA || "standEyeZ" in RIDE_CAMERA, false);
  // The camera constants are shared with the scene and stay sane.
  assert.equal(SCENE_RIDE_CAMERA, RIDE_CAMERA);
  assert.ok(RIDE_CAMERA.fovLandscape > 68 && RIDE_CAMERA.fovPortrait > 80);
  assert.ok(RIDE_CAMERA.boardLeanRoll > 0 && RIDE_CAMERA.cameraLeanRoll > 0);
  assert.ok(RIDE_CAMERA.lateralShift > 0 && RIDE_CAMERA.blendTau > 0);
});

test("default pop-up shoots off at an angled takeoff toward the open shoulder", () => {
  // Initial state is already seeded on the angled takeoff line (right-hander).
  const seed = createRideState(0);
  assert.ok(offsetFromShore(seed.targetYaw) > 0.4, `seeded takeoff angle ${offsetFromShore(seed.targetYaw)}`);

  // Right-hander: shoulder is to the right of shore-facing, so the default
  // pop-up line angles positive (toward -x / the unbroken wall).
  const waveR = makeWave({ peelDir: -1 });
  const pR = facePoint(waveR);
  let sR = createRideState(pR.t);
  sR = stepRide(sR, rideCtx(waveR, pR, Math.PI, { yaw: Math.PI })).state;
  const offR = offsetFromShore(sR.targetYaw);
  assert.ok(
    Math.abs(offR - RIDE.takeoffAngle) < 0.05,
    `right-hander default takeoff offset ${offR} vs ${RIDE.takeoffAngle}`,
  );
  assert.equal(sR.line, "shore");
  assert.ok(sR.rail > 0.05, "angled pop-up immediately engages the rail");

  // Left-hander mirrors the angle toward its open shoulder (-x is now the
  // cutback side), so the default pop-up offset is negative.
  const waveL = makeWave({ peelDir: 1, peakX: -10 });
  const pL = facePoint(waveL);
  let sL = createRideState(pL.t);
  sL = stepRide(sL, rideCtx(waveL, pL, Math.PI, { yaw: Math.PI })).state;
  const offL = offsetFromShore(sL.targetYaw);
  assert.ok(
    Math.abs(offL + RIDE.takeoffAngle) < 0.05,
    `left-hander default takeoff offset ${offL} vs ${-RIDE.takeoffAngle}`,
  );

  // The default angled line holds briefly at pop-up, then neutral gaze eases
  // back to straight-to-shore (the player carves right to keep the angle).
  let later = sR;
  for (let i = 0; i < 150; i++) {
    later = stepRide(later, rideCtx(waveR, pR, Math.PI, { yaw: Math.PI })).state;
  }
  assert.ok(later.elapsed > RIDE.takeoffHold + RIDE.takeoffRelease);
  assert.ok(
    Math.abs(offsetFromShore(later.targetYaw)) < 0.05,
    `neutral gaze releases to shore after takeoff hold, offset ${offsetFromShore(later.targetYaw)}`,
  );
});

test("gaze moves first: the board lean and heading chase the look direction", () => {
  const wave = makeWave();
  const p = facePoint(wave);

  // Continuous look-where-you-go: moderate gaze maps proportionally to the
  // target heading; a hard look saturates at the carve arc instead of spinning.
  const moderate = settleRide(wave, p, Math.PI + 0.3);
  assert.equal(moderate.line, "shoulder");
  assert.ok(
    Math.abs(offsetFromShore(moderate.targetYaw) - 0.3) < 0.04,
    `moderate gaze target offset ${offsetFromShore(moderate.targetYaw)}`,
  );
  const hard = settleRide(wave, p, Math.PI + 0.9);
  assert.ok(
    Math.abs(offsetFromShore(hard.targetYaw) - RIDE.maxCarveAngle) < 0.02,
    `hard look clamps to carve arc ${offsetFromShore(hard.targetYaw)}`,
  );
  assert.ok(moderate.lean > 0.3, `right look leans right, lean ${moderate.lean}`);
  assert.ok(hard.lean > moderate.lean, "harder carve leans deeper");

  // Cutback (look back against the wave) aims at the breaking front and leans
  // the opposite way, on both right and left handers.
  for (const peelDir of [-1, 1]) {
    const w = makeWave({ peelDir, peakX: peelDir < 0 ? 10 : -10 });
    const q = facePoint(w);
    const gazeYaw = Math.PI + 0.5 / peelDir;
    const cut = settleRide(w, q, gazeYaw, 30);
    assert.equal(cut.line, "cutback");
    const front = breakingFrontX(w, q.t);
    const dirX = front - q.x;
    const dirZ = waveCrestZ(w, q.t) - q.z;
    const len = Math.hypot(dirX, dirZ);
    const f = forwardOf(cut.targetYaw);
    const dot = (f.x * dirX + f.z * dirZ) / len;
    assert.ok(dot > 0.95, `cutback aims at breaking front, dot ${dot}`);
    const turnSign = Math.sign(offsetFromShore(cut.targetYaw));
    assert.ok(
      cut.lean * turnSign > 0.05,
      `cutback leans into the turn, lean ${cut.lean} turnSign ${turnSign}`,
    );
  }

  // Live wiring after pop-up (owner steering model): a right drag moves the
  // LOOK; the body and the route follow it slowly, at the board+wave derived
  // alignment rate, and the board follows them by inertia.
  const { state: start, t: t0, field } = enterRiding();
  const twin = enterRiding();
  let state = start;
  let auto = twin.state;
  let t = t0;
  let tAuto = twin.t;
  for (let i = 0; i < 18; i++) {
    state = stepSurfer(state, right(), DT, t, field, DEFAULT_PARAMS).state;
    auto = stepSurfer(auto, idle(), DT, tAuto, twin.field, DEFAULT_PARAMS).state;
    t += DT;
    tAuto += DT;
  }
  const gazeOff = Math.abs(offsetFromShore(state.pose.gazeYaw));
  assert.ok(gazeOff > 0.2, `the camera follows the right drag (${gazeOff})`);
  assert.ok(Math.abs(state.pose.glanceYaw) > 0.2, "the look rides the head-only glance channel");
  // The body and the board may only have crept toward the look, and only at
  // the alignment rate - the look never snaps the ride.
  const bound = alignmentRate(DEFAULT_BOARD_PROFILE, waveConditionFromWave(wave));
  const elapsed = 18 * DT;
  const bodyOff = Math.abs(wrapAngle(state.pose.bodyYaw - auto.pose.bodyYaw));
  assert.ok(
    bodyOff <= bound * elapsed + 1e-6,
    `the body moved ${bodyOff.toFixed(4)} rad (alignment bound ${(bound * elapsed).toFixed(4)})`,
  );
  const yawOff = Math.abs(wrapAngle(state.locomotion.yaw - auto.locomotion.yaw));
  assert.ok(
    yawOff <= bound * elapsed + 1e-6,
    `the board heading moved ${yawOff.toFixed(4)} rad (alignment bound ${(bound * elapsed).toFixed(4)})`,
  );
  assert.ok(
    Math.abs(state.riding.steering.look) > bodyOff,
    "the look leads the body",
  );
  assert.equal(state.riding.kickOut, null, "a look never kicks the rider out");
});

test("rail engagement and momentum: carving forward/right keeps speed, flat tracking bleeds it", () => {
  const wave = makeWave();
  const p = facePoint(wave);
  const neutral = settleRide(wave, p, Math.PI);
  const carved = settleRide(wave, p, Math.PI + RIDE.maxCarveAngle);

  // Rail: carving across the face bites and holds; pointing straight to shore
  // leaves the rail nearly flat.
  assert.ok(neutral.rail < 0.15, `flat shore rail ${neutral.rail}`);
  assert.ok(carved.rail > 0.95, `carved rail ${carved.rail}`);
  // Momentum: the aligned carve retains nearly all momentum; flat tracking
  // bleeds a meaningful share even at the same wave position and trim.
  assert.ok(carved.momentum > 0.96, `carved momentum ${carved.momentum}`);
  assert.ok(neutral.momentum < 0.82, `neutral momentum ${neutral.momentum}`);
  assert.ok(carved.momentum > neutral.momentum + 0.15);
  // Speed: the carved line carries more target speed and actual ride speed.
  assert.ok(carved.targetSpeed > neutral.targetSpeed + 0.2,
    `carved target ${carved.targetSpeed} vs neutral ${neutral.targetSpeed}`);
  assert.ok(carved.speed > neutral.speed + 0.2);
  assert.ok(carved.targetSpeed <= RIDE.maxSpeed && carved.targetSpeed >= RIDE.minSpeed);

  // Momentum carries through the hand-off: after switching back to flat
  // tracking it decays with inertia rather than snapping, and the rail eases
  // out over multiple frames.
  let after = carved;
  const early = [];
  for (let i = 0; i < 18; i++) {
    after = stepRide(after, rideCtx(wave, p, Math.PI)).state;
    early.push(after.momentum);
  }
  assert.ok(after.momentum < carved.momentum, "momentum bleeds after leaving the carve");
  assert.ok(after.momentum > 0.9, `momentum carries at 0.3s, got ${after.momentum}`);
  assert.ok(early[0] > early[early.length - 1], "momentum decays smoothly");
  assert.ok(after.rail < carved.rail && after.rail > 0.2, `rail releases gradually ${after.rail}`);

  // Physics state is deterministic, bounded, dt-consistent, and frozen at dt=0.
  const dtA = settleRide(wave, p, Math.PI + 0.62, 60);
  let dtB = createRideState(p.t);
  for (let i = 0; i < 120; i++) {
    dtB = stepRide(dtB, rideCtx(wave, p, Math.PI + 0.62, { dt: 1 / 120 })).state;
  }
  for (const key of ["lean", "rail", "momentum", "targetSpeed"]) {
    assert.ok(Number.isFinite(dtA[key]) && Number.isFinite(dtB[key]), `${key} finite`);
    assert.ok(Math.abs(dtA[key] - dtB[key]) < 0.04, `${key} dt-consistent ${dtA[key]} vs ${dtB[key]}`);
  }
  assert.ok(Math.abs(dtA.lean) <= 1 && dtA.rail >= 0 && dtA.rail <= 1 && dtA.momentum >= 0 && dtA.momentum <= 1);
  const frozen = stepRide(dtA, rideCtx(wave, p, Math.PI + 0.62, { dt: 0 }));
  assert.deepEqual(frozen.state, dtA);
});

test("full ride: angled pop-up, camera-only drags keep the auto line, idle loses the face", () => {
  // Default pop-up: entering RIDING seeds the angled takeoff target and the
  // board starts turning toward the open shoulder without any sideways drag.
  const a = enterRiding();
  assert.equal(a.state.mode, "RIDING");
  assert.ok(offsetFromShore(a.state.riding.targetYaw) >= RIDE.takeoffAngle * 0.9);
  let idleState = a.state;
  let tIdle = a.t;
  for (let i = 0; i < 48; i++) {
    idleState = stepSurfer(idleState, idle(), DT, tIdle, a.field, DEFAULT_PARAMS).state;
    tIdle += DT;
  }
  assert.equal(idleState.mode, "RIDING");
  assert.ok(
    offsetFromShore(idleState.locomotion.yaw) > 0.1,
    `default pop-up turns onto the angled line, yaw offset ${offsetFromShore(idleState.locomotion.yaw)}`,
  );
  // Let the brief default takeoff hold release so idle is truly flat tracking.
  for (let i = 0; i < 102; i++) {
    idleState = stepSurfer(idleState, idle(), DT, tIdle, a.field, DEFAULT_PARAMS).state;
    tIdle += DT;
  }
  assert.equal(idleState.mode, "RIDING");

  // A brief drag (0.3 s) after pop-up: a vertical drag is camera-only (the
  // pitch), a lateral one moves the LOOK - and the body/route follow it
  // slowly, so the board may only differ from the idle twin by the
  // alignment rate. Either way the rider stays standing on the wave. A
  // sustained over-turn kicks out - covered by test/kickout.test.mjs.
  const drags = [
    ["right", right()],
    ["left", left()],
    ["up", up()],
    ["down", down()],
    ["up-right", buildDragFrame(true, 200, -200, 180, VIEW)],
    ["down-right", buildDragFrame(true, 200, 200, 180, VIEW)],
  ];
  for (const [name, drag] of drags) {
    const b = enterRiding();
    const twin = enterRiding();
    let s = b.state;
    let auto = twin.state;
    let t = b.t;
    let tAuto = twin.t;
    for (let i = 0; i < 18; i++) {
      s = stepSurfer(s, drag, DT, t, b.field, DEFAULT_PARAMS).state;
      auto = stepSurfer(auto, idle(), DT, tAuto, twin.field, DEFAULT_PARAMS).state;
      t += DT;
      tAuto += DT;
    }
    assert.equal(s.mode, "RIDING", `${name} stays riding`);
    // The automatic ride state is untouched: no trim, no brake, no posture
    // change, no turn-driven exit.
    assert.equal(s.riding.trim, 0, `${name} never trims`);
    assert.equal(s.riding.kickOut, null, `${name} never kicks out`);
    assert.ok(s.pose.popUp >= RIDE.popupThreshold - 1e-6, `${name} stays standing`);
    assert.equal(s.pose.sit, 0, `${name} never sits or lies down`);
    // A vertical drag is camera-only: the ride is bit-identical to the idle
    // twin. A lateral one only moves the look, so the board may differ from
    // the twin by the alignment rate and no more.
    const bound = alignmentRate(DEFAULT_BOARD_PROFILE, waveConditionFromWave(b.wave));
    const elapsed = 18 * DT;
    const yawOff = Math.abs(wrapAngle(s.locomotion.yaw - auto.locomotion.yaw));
    if (drag.dx === 0) {
      assert.equal(s.locomotion.yaw, auto.locomotion.yaw, `${name} never steers the board`);
      assert.equal(s.locomotion.speed, auto.locomotion.speed, `${name} never trims or brakes`);
      assert.equal(s.riding.lean, auto.riding.lean, `${name} keeps the auto lean`);
      assert.equal(s.riding.rail, auto.riding.rail, `${name} keeps the auto rail`);
    } else {
      assert.ok(
        yawOff <= bound * elapsed + 1e-6,
        `${name} steers only at the alignment rate (${yawOff.toFixed(4)} rad)`,
      );
      assert.ok(
        Math.abs(s.locomotion.speed - auto.locomotion.speed) < 0.05,
        `${name} never trims or brakes`,
      );
      // The board may lean into the pending carve (measured 0.562 rad on the
      // cutback side after 0.3 s; the shoulder side is still on the animated
      // takeoff line in this window, 0.000 rad). Lean stays inside its -1..1
      // bound and is the ride's own carve lean, not a posture change.
      assert.ok(
        Math.abs(s.riding.lean - auto.riding.lean) < 0.8 && Math.abs(s.riding.lean) <= 1 + 1e-9,
        `${name} leans only into its own carve (${(s.riding.lean - auto.riding.lean).toFixed(3)})`,
      );
    }
  }

  // Idle with no carve at all eventually loses the face gently (prone, no
  // wipeout/penalty).
  let idleExit = a.state;
  let tExit = a.t;
  let steps = 0;
  while (idleExit.mode === "RIDING" && steps < 60 * 30) {
    idleExit = stepSurfer(idleExit, idle(), DT, tExit, a.field, DEFAULT_PARAMS).state;
    tExit += DT;
    steps++;
  }
  assert.notEqual(idleExit.mode, "RIDING");
  assert.equal(idleExit.paddleBack?.active ?? false, false);
});
