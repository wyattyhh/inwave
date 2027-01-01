// Regression tests for the three proven findings of the interrogate review
// (branch fix/interrogate-findings-1900, base 3876133).
//
// Each test is written against the owner spec and fails on the base commit:
//   1. Off-shoulder exit fires early while the wave face is still live (normal
//      carve must never exit; only a sustained over-turn kick-out or the wave's
//      gradual whitewater decay ends a ride).
//   2. stepSteering residue: the swipe low-pass / steering state is not fully
//      reset between frames and rides, so a zero-distance press inherits an old
//      swipe and a finished ride hands back stale steering state.
//   3. stepChaseGesture commits the turn one frame late because it compares the
//      PREVIOUS frame's holdTime against the threshold instead of this frame's.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PARAMS,
  DEFAULT_BOARD_PROFILE,
  waveConditionFromWave,
} from "../src/params.ts";
import { buildDragFrame, idleFrame, referenceDistance } from "../src/input.ts";
import { SHORE_YAW, wrapAngle } from "../src/state-machine.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { createWave, waveCrestZ, waveSpeed } from "../src/wave.ts";
import { RIDE, createRideState, stepRide } from "../src/riding.ts";
import { createSteering, stepSteering } from "../src/steering.ts";
import {
  TURN_HOLD_SECONDS,
  createChaseGestureState,
  stepChaseGesture,
} from "../src/gesture-machine.ts";
import { WaveField } from "../src/wave.ts";
import { journey } from "../scripts/ride-duration-probe.mjs";

const DT = 1 / 60;
const VIEW = 320;
const REF_PX = referenceDistance(VIEW);

function makeWave() {
  return createWave({
    id: "interrogate-wave",
    seed: "interrogate",
    arrival: 100,
    height: 1.6,
    period: 9,
    peelAngle: 55,
    peelSpeed: 0.5,
    steepness: 0.8,
    shoulderLength: 60,
    consistency: 0.95,
    peakX: 10,
    peelDir: -1,
    quality: "exceptional",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
  });
}

function startRiding(wave) {
  const t = wave.breakStart + 1;
  const base = createSurfer();
  const state = {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: {
      ...base.locomotion,
      x: wave.peakX + wave.peelDir * 8,
      z: waveCrestZ(wave, t) + 3.5,
      yaw: SHORE_YAW,
      speed: waveSpeed(wave),
    },
    pose: {
      ...base.pose,
      gazeYaw: SHORE_YAW,
      bodyYaw: SHORE_YAW,
      boardYaw: SHORE_YAW,
      popUp: 1,
      sit: 0,
    },
    riding: createRideState(t),
  };
  return { state, t, field: { activeWavesAt: () => [wave] } };
}

// ---------------------------------------------------------------------------
// Finding 1: early off-shoulder exit
// ---------------------------------------------------------------------------

test("finding 1: a normal carve never exits off-shoulder while the wave face is still live", () => {
  const wave = makeWave();
  const t = wave.breakStart + 3;
  const z = waveCrestZ(wave, t) + 3.5;
  // The geometric shoulder-end margin: 0.65 m short of shoulderLength.
  const along = wave.shoulderLength - RIDE.shoulderExitMargin + 0.05;
  const x = wave.peakX + wave.peelDir * along;
  // A live, unbroken face at the pocket (sample from the same analytic wave).
  const sample = {
    face: 0.42,
    steepness: 0.18,
    foam: 0.07,
    broken: 0.2,
    behindFront: -0.68,
    height: 2.0,
  };
  const res = stepRide(createRideState(t), {
    dt: DT,
    t,
    x,
    z,
    yaw: SHORE_YAW,
    gazeYaw: SHORE_YAW,
    steerInput: 0.2,
    steerWidth: 0.2,
    steerActive: true,
    trimInput: 0,
    wave,
    sample,
    params: DEFAULT_PARAMS,
  });
  assert.equal(
    res.exit,
    null,
    `normal carve exited early (${res.exit}) at along ${along.toFixed(2)} with live face ${sample.face}`,
  );
});

test("finding 1: production journey does not end at a live pocket before the wave peels out", () => {
  const field = new WaveField(DEFAULT_PARAMS, "scan-seed-7");
  // Opening fixture ids shift with the schedule; pick the first good wave in
  // the live field rather than a hard-coded id.
  const wave = field.wavesAt(40).find((w) => w.quality === "good");
  assert.ok(wave, "the seeded good wave exists");
  const rec = journey("scan-seed-7", wave);
  assert.ok(rec, "the catch fired");
  assert.notEqual(
    rec.exit,
    "off-shoulder",
    `ride ended early as off-shoulder after ${rec.duration.toFixed(2)} s`,
  );
  assert.ok(
    ["wave-done", "whitewater-end", "kick-out"].includes(rec.exit),
    `ride ended with a spec wave-frame ending, got ${rec.exit}`,
  );
  // The last riding frame must show spent wave energy, never a live pocket.
  const last = rec.last;
  assert.ok(
    last.t >= wave.closeEnd - 1e-6 ||
      last.face <= RIDE.faceReadable ||
      last.foam <= RIDE.whitewaterSpentFoam,
    `ride ended while the wave was still live (t ${last.t.toFixed(2)} < closeEnd ${wave.closeEnd.toFixed(2)}, face ${last.face.toFixed(3)}, foam ${last.foam.toFixed(3)})`,
  );
});

// ---------------------------------------------------------------------------
// Finding 2: stepSteering residue between frames / rides
// ---------------------------------------------------------------------------

test("finding 2: a fresh zero-distance press inherits no swipe low-pass residue", () => {
  const wave = makeWave();
  let { state, t, field } = startRiding(wave);
  const swipe = (px, active) => buildDragFrame(active, px, 0, 180, VIEW);
  // One held swipe frame, then release, then a zero-distance press.
  state = stepSurfer(state, swipe(REF_PX, true), DT, t, field, DEFAULT_PARAMS).state;
  t += DT;
  state = stepSurfer(state, idleFrame(), DT, t, field, DEFAULT_PARAMS).state;
  t += DT;
  assert.equal(state.mode, "RIDING");
  const pressLook = state.riding.steering.look;
  state = stepSurfer(state, swipe(0, true), DT, t, field, DEFAULT_PARAMS).state;
  const st = state.riding.steering;
  assert.ok(
    Math.abs(st.lookTarget - pressLook) < 1e-6,
    `a zero-distance press inherited ${(st.lookTarget - pressLook).toFixed(4)} rad of stale look target (swipe residue ${st.swipe.toFixed(4)})`,
  );
  assert.equal(st.swipe, 0, "the swipe low-pass is reset on a fresh press");
});

test("finding 2: finished ride resets steering state instead of carrying residue", () => {
  const wave = makeWave();
  const t = wave.breakStart + 3;
  const z = waveCrestZ(wave, t) + 3.5;
  const x = wave.peakX + wave.peelDir * 8;
  let state = createRideState(t);
  state = stepRide(state, {
    dt: DT, t, x, z, yaw: SHORE_YAW, gazeYaw: SHORE_YAW,
    steerInput: 0.6, steerWidth: 0.6, steerActive: true,
    trimInput: 0, wave, sample: {
      face: 0.9, steepness: 0.5, foam: 0, broken: 0, behindFront: -3, height: 2,
    },
    params: DEFAULT_PARAMS,
  }).state;
  assert.ok(Math.abs(state.steering.swipe) > 0, "the swipe low-pass was active");
  assert.ok(Math.abs(state.steering.lookTarget) > 0, "the look target was active");
  const done = stepRide(state, {
    dt: DT, t, x, z, yaw: SHORE_YAW, gazeYaw: SHORE_YAW,
    steerInput: 0, steerWidth: 0, steerActive: false,
    trimInput: 0, wave: null, sample: null, params: DEFAULT_PARAMS,
  });
  assert.equal(done.exit, "wave-done");
  assert.deepEqual(
    done.state.steering,
    createSteering(),
    "the finished ride carries no steering residue into the next ride",
  );
});

// ---------------------------------------------------------------------------
// Finding 3: stepChaseGesture prev-frame holdTime
// ---------------------------------------------------------------------------

test("finding 3: the pull-hold turn commits on the exact frame the current hold reaches the threshold", () => {
  const frames = Math.round(TURN_HOLD_SECONDS / DT); // 48 frames = 0.8 s
  let state = createChaseGestureState();
  let commitFrame = -1;
  for (let i = 0; i < frames; i++) {
    const step = stepChaseGesture(state, {
      mode: "SITTING",
      action: "turn",
      active: true,
      dt: DT,
      hold: TURN_HOLD_SECONDS,
      yaw: 0,
    });
    state = step.state;
    if (step.turn !== null) {
      commitFrame = i;
      assert.equal(step.turn, "shoreward");
      break;
    }
  }
  assert.equal(
    commitFrame,
    frames - 1,
    `the turn committed on frame ${commitFrame >= 0 ? commitFrame + 1 : "none"} instead of frame ${frames} (one-frame lag of ${DT.toFixed(4)} s)`,
  );
  assert.equal(state.holdTime, 0, "the committed hold is consumed");
});
