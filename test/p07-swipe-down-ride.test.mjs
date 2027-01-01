// p07 — swipe-down during a ride NEVER lies the rider down or sits them up
// (surfer.ts stepRidingSurfer camera-only drag scheme + exit consumption).
//
// After pop-up every drag direction only sways the camera/gaze. A down swipe
// (the prone sit-up / seated-pivot sector) must never sit, pivot or lie the
// standing rider down, must never steer the board, and must be CONSUMED if it
// is still held when the ride ends (wave-done or kick-out) so the prone
// rider cannot pop back up into sitting from the same gesture.
//
// Reported numbers: gaze pitch during a held down swipe reaches the deck
// (>= 0.65 rad, same value the script harness ride-down step asserts); sit
// and pivot stay at 0 (<= 0.02 tolerance); the board line/trim/target stay
// on the automatic ride line.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { wrapAngle, SHORE_YAW } from "../src/state-machine.ts";
import { RIDE, createRideState } from "../src/riding.ts";
import { createWave, waveCrestZ, waveSpeed } from "../src/wave.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const down = (dy = 200) => buildDragFrame(true, 0, dy, 180, VIEW);
const idle = () => idleFrame();

function makeWave(overrides = {}) {
  return createWave({
    id: "p07-wave", seed: "p07", arrival: 100, height: 1.6, period: 9,
    peelAngle: 55, peelSpeed: 0.5, steepness: 0.8, shoulderLength: 60,
    consistency: 0.95, peakX: 10, peelDir: -1, quality: "exceptional",
    setIndex: 0, indexInSet: 1, setSize: 4, ...overrides,
  });
}

function startRiding(wave, { tOverride = null, zBehindCrest = 3.5 } = {}) {
  const t = tOverride ?? wave.breakStart + 1;
  const x = wave.peakX + wave.peelDir * 8;
  const z = waveCrestZ(wave, t) + zBehindCrest;
  const base = createSurfer();
  const state = {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: { ...base.locomotion, x, z, yaw: SHORE_YAW, speed: waveSpeed(wave) },
    pose: { ...base.pose, gazeYaw: Math.PI, popUp: 1, sit: 0 },
    riding: createRideState(t),
  };
  return { state, t, field: { activeWavesAt: () => [wave] } };
}

/** Assert the standing invariants for every riding frame of a drive. The
 * first 1.7 s are an idle settle so the takeoff-angle release window
 * (takeoffHold + takeoffRelease = 1.5 s) is cleared before the swipes. */
function driveWithDownSwipes(label, swipePlan, seconds, wave) {
  let { state, t, field } = startRiding(wave);
  for (let i = 0; i < Math.round(1.7 / DT); i++) {
    state = stepSurfer(state, idle(), DT, t, field, P).state;
    t += DT;
    assert.equal(state.mode, "RIDING", `${label}: left RIDING during the settle`);
  }
  let maxSit = 0;
  let maxPivot = 0;
  let maxPitch = 0;
  let frames = 0;
  const total = Math.round(seconds / DT);
  for (let i = 0; i < total; i++) {
    const holdT = i * DT;
    const f = swipePlan(holdT);
    state = stepSurfer(state, f, DT, t, field, P).state;
    t += DT;
    if (state.mode !== "RIDING" && state.mode !== "TAKEOFF") break;
    frames++;
    maxSit = Math.max(maxSit, state.pose.sit);
    maxPivot = Math.max(maxPivot, state.pose.pivot);
    maxPitch = Math.max(maxPitch, state.pose.gazePitch);
    assert.equal(state.mode, "RIDING", `${label}: left RIDING at +${holdT.toFixed(2)}s`);
    assert.ok(
      state.pose.popUp >= RIDE.popupThreshold - 1e-6,
      `${label}: pop-up fell to ${state.pose.popUp.toFixed(2)}`,
    );
    assert.ok(state.pose.sit <= 0.02, `${label}: sit rose to ${state.pose.sit.toFixed(3)}`);
    assert.ok(state.pose.pivot <= 0.02, `${label}: pivot rose to ${state.pose.pivot.toFixed(3)}`);
    // The board keeps its automatic line: no trim, no steer from the swipe.
    const r = state.riding;
    assert.equal(r.line, "shore", `${label}: line switched to ${r.line}`);
    assert.ok(Math.abs(r.trim) <= 0.01, `${label}: trim moved to ${r.trim.toFixed(3)}`);
    assert.ok(
      Math.abs(wrapAngle(r.targetYaw - Math.PI)) <= 0.05,
      `${label}: target yaw moved to ${wrapAngle(r.targetYaw - Math.PI).toFixed(3)}`,
    );
  }
  return { state, frames, maxSit, maxPivot, maxPitch };
}

test("p07: repeated fresh down swipes never sit, pivot or steer the standing rider", () => {
  const wave = makeWave();
  const plan = (holdT) => {
    const phase = holdT % 0.8;
    return phase < 0.4 ? down() : idle(); // 0.4 s swipe, 0.4 s release, x4+
  };
  const { state: endState, frames, maxSit, maxPivot, maxPitch } = driveWithDownSwipes(
    "fresh-swipe", plan, 4.0, wave,
  );
  assert.ok(frames > 100, `ride ended after ${frames} frames — swipes must never end it`);
  assert.equal(endState.mode, "RIDING");
  assert.equal(maxSit, 0, `max sit ${maxSit}`);
  assert.equal(maxPivot, 0, `max pivot ${maxPivot}`);
  assert.ok(maxPitch >= 0.65, `down swipes never looked down onto the deck (${maxPitch.toFixed(2)})`);
});

test("p07: a long held down swipe only looks the camera down — the ride line is untouched", () => {
  const wave = makeWave();
  const plan = () => down();
  const { state, frames, maxSit, maxPivot, maxPitch } = driveWithDownSwipes("held-down", plan, 2.5, wave);
  assert.ok(frames > 140, `ride ended after ${frames} frames`);
  assert.equal(state.mode, "RIDING");
  assert.equal(maxSit, 0);
  assert.equal(maxPivot, 0);
  assert.ok(maxPitch >= 0.65, `held down swipe gaze pitch only ${maxPitch.toFixed(2)}`);
});

test("p07: a down swipe still held at the wave-done exit is consumed — the prone rider never sits up", () => {
  // Long wave; start the ride 0.8 s before closeEnd so the FIRST gentle end
  // is wave-done (whitewater-catch and lost-face need longer than 0.8 s to
  // accumulate their graces). Hold the down swipe through the exit.
  const wave = makeWave();
  let { state, t, field } = startRiding(wave, { tOverride: wave.closeEnd - 0.8 });
  let exited = false;
  let sawDisconnected = false;
  for (let i = 0; i < Math.round(7 / DT); i++) {
    state = stepSurfer(state, down(), DT, t, field, P).state;
    t += DT;
    if (!exited && state.mode !== "RIDING" && state.mode !== "TAKEOFF") exited = true;
    if (exited) {
      sawDisconnected = sawDisconnected || state.turnDisconnected === true;
      assert.ok(
        state.mode !== "SITTING" && state.mode !== "TURNING",
        `held down swipe sat the prone rider up into ${state.mode}`,
      );
      assert.ok(state.pose.sit <= 0.02, `sit ${state.pose.sit} after exit`);
      assert.ok(state.pose.pivot <= 0.02, `pivot ${state.pose.pivot} after exit`);
      // pop-up decays over ~1 s after the hand-over; require prone once settled.
      if (i * DT > 5.0) {
        assert.ok(state.pose.popUp <= 0.15, `pop-up ${state.pose.popUp} — rider must end prone`);
      }
    }
  }
  assert.ok(exited, "ride never reached its wave-done end");
  assert.ok(sawDisconnected, "the held down swipe was not consumed at ride exit");
});

test("p07: a down swipe held through a kick-out exit is consumed — never sits, pivots or lies down again", () => {
  const wave = makeWave();
  let { state, t, field } = startRiding(wave);
  // Inject the confirmed kick-out with the board already on calm back water
  // (same construction the grace path produces), then hold the down swipe.
  const crestZ = waveCrestZ(wave, t);
  state = {
    ...state,
    locomotion: { ...state.locomotion, z: crestZ - RIDE.kickoutBehind - 0.4 },
    riding: { ...state.riding, kickOut: { dir: 1, time: 0.2 } },
  };
  let exited = false;
  let sawDisconnected = false;
  for (let i = 0; i < Math.round(7 / DT); i++) {
    state = stepSurfer(state, down(), DT, t, field, P).state;
    t += DT;
    if (!exited && state.mode !== "RIDING" && state.mode !== "TAKEOFF") exited = true;
    if (exited) {
      sawDisconnected = sawDisconnected || state.turnDisconnected === true;
      assert.ok(
        state.mode !== "SITTING" && state.mode !== "TURNING",
        `held down swipe sat the kicked-out rider up into ${state.mode}`,
      );
      assert.ok(state.pose.sit <= 0.02, `sit ${state.pose.sit} after kick-out exit`);
      assert.ok(state.pose.pivot <= 0.02, `pivot ${state.pose.pivot} after kick-out exit`);
      if (i * DT > 5.0) {
        assert.ok(state.pose.popUp <= 0.15, `pop-up ${state.pose.popUp} after kick-out settle`);
      }
    }
  }
  assert.ok(exited, "kick-out never completed from the injected state");
  assert.ok(sawDisconnected, "held down swipe was not consumed at the kick-out exit");
});
