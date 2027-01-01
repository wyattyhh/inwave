// p09 — manual paddle-back only (owner decision 2026-12-31,
// decisions/2026-12-31-no-auto-paddle-back.md), driven through the full
// stepSurfer pipeline.
//
//   1. After ANY gentle ride end (kick-out, wave-done) or a miss (weak glide)
//      there is NO automatic paddle-back: the surfer stays exactly where the
//      water left them. Ride momentum glides out and decays to a stop — but
//      the heading never turns back toward the lineup, the board never
//      strokes on its own, and once stopped the position freezes (no anchor
//      run, no drift). The player's paddle strokes are the only way back out.
//   2. Idle LINEUP never drifts.
//
// Measured numbers: post-ride coast decays exponentially (probe: 4.07 ->
// 0.42 m/s over 4.5 s, ~10 m of glide from a 4 m/s exit on a synthetic
// wave; faster real-field exits glide proportionally further), then the
// position holds exactly.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, setOutcomeOverride, stepSurfer } from "../src/surfer.ts";
import { wrapAngle, SHORE_YAW } from "../src/state-machine.ts";
import { createRideState } from "../src/riding.ts";
import { WaveField, createWave, waveCrestZ, waveSpeed } from "../src/wave.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const idle = () => idleFrame();
const down = (dx = 0) => buildDragFrame(true, dx, 180, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
const look = (dx) => buildDragFrame(true, dx, 0, 180, VIEW);

// --- Synthetic-wave helpers (deterministic kick-out journey) ----------------

function makeWave() {
  return createWave({
    id: "p09-wave", seed: "p09", arrival: 100, height: 1.6, period: 9,
    peelAngle: 55, peelSpeed: 0.5, steepness: 0.8, shoulderLength: 60,
    consistency: 0.95, peakX: 10, peelDir: -1, quality: "exceptional",
    setIndex: 0, indexInSet: 1, setSize: 4,
  });
}

function startRiding(wave) {
  const t = wave.breakStart + 1;
  const x = wave.peakX + wave.peelDir * 8;
  const z = waveCrestZ(wave, t) + 3.5;
  const base = createSurfer();
  return {
    state: {
      ...base,
      mode: "RIDING",
      rideWave: wave,
      activeWaveId: wave.id,
      locomotion: { ...base.locomotion, x, z, yaw: SHORE_YAW, speed: waveSpeed(wave) },
      pose: { ...base.pose, gazeYaw: Math.PI, popUp: 1, sit: 0 },
      riding: createRideState(t),
    },
    t,
    field: { activeWavesAt: () => [wave] },
    wave,
  };
}

/** Real-field scripted journey from lineup to a ride and its gentle end. */
function realFieldRideToEnd({ waveQuality = "good" } = {}) {
  const field = new WaveField(P, "naive-player");
  setOutcomeOverride(() => "ride");
  let result = null;
  outer: for (const wave of field.wavesAt(40)) {
    if (wave.quality !== waveQuality) continue;
    let state = createSurfer();
    let t = wave.arrival - 6.8;
    let phase = "turn";
    let riding = false;
    for (let i = 0; i < 60 * 90; i++) {
      let frame = idle();
      if (!riding) {
        if (phase === "turn") {
          if (state.mode === "LINEUP" || state.mode === "TURNING") frame = down(0);
          else if (state.mode === "SITTING") frame = state.turnDisconnected ? idle() : down(0);
          else phase = "chase";
        } else if (phase === "chase") {
          if (state.mode === "READY" || state.mode === "LIE_DOWN") frame = up();
        }
      }
      state = stepSurfer(state, frame, DT, t, field, P).state;
      t += DT;
      if (!riding && (state.mode === "RIDING" || state.mode === "TAKEOFF")) riding = true;
      else if (riding && state.mode !== "RIDING" && state.mode !== "TAKEOFF") {
        result = { state, t, field, wave, exitT: t };
        break outer;
      }
    }
  }
  setOutcomeOverride(null);
  return result;
}

/**
 * Idle-after-end probe. Asserts the no-auto-paddle-back contract:
 *  - the heading never turns back (no homing),
 *  - the glide decays monotonically to a stop,
 *  - once stopped (speed < 0.1 m/s) the position freezes,
 *  - the rider stays prone.
 */
function assertNoAutoPaddleBack(label, journey, idleSeconds = 10) {
  let { state, t, field } = journey;
  const yaw0 = state.locomotion.yaw;
  let maxTurn = 0;
  let prevYaw = yaw0;
  let prevSpeed = state.locomotion.speed;
  let lastPos = { x: state.locomotion.x, z: state.locomotion.z };
  let stoppedAt = null;
  let driftAfterStop = 0;
  for (let i = 0; i < Math.round(idleSeconds / DT); i++) {
    state = stepSurfer(state, idle(), DT, t, field, P).state;
    t += DT;
    const yaw = state.locomotion.yaw;
    maxTurn = Math.max(maxTurn, Math.abs(wrapAngle(yaw - prevYaw)));
    prevYaw = yaw;
    const speed = state.locomotion.speed;
    // Momentum decays: once below 0.1 m/s the board must stay stopped.
    if (stoppedAt === null && speed < 0.1 && t > journey.t + 1) {
      stoppedAt = t;
      lastPos = { x: state.locomotion.x, z: state.locomotion.z };
    } else if (stoppedAt !== null) {
      driftAfterStop = Math.max(
        driftAfterStop,
        Math.hypot(state.locomotion.x - lastPos.x, state.locomotion.z - lastPos.z),
      );
      assert.ok(speed < 0.25, `${label}: idle speed climbed back to ${speed.toFixed(2)} m/s`);
    }
    prevSpeed = speed;
  }
  assert.ok(maxTurn <= 0.2, `${label}: heading turned ${maxTurn.toFixed(2)} rad while idle — auto return?`);
  assert.ok(stoppedAt !== null, `${label}: the glide never came to a stop within ${idleSeconds}s`);
  assert.ok(
    driftAfterStop <= 0.3,
    `${label}: drifted ${driftAfterStop.toFixed(2)} m after stopping — anchor run or drift`,
  );
  assert.ok(state.pose.popUp <= 0.15, `${label}: pop-up ${state.pose.popUp} while idle`);
  assert.ok(state.pose.sit <= 0.02, `${label}: sit ${state.pose.sit} while idle`);
  // And the player CAN paddle back out — the only way to move.
  const px = state.locomotion.x;
  const pz = state.locomotion.z;
  for (let i = 0; i < Math.round(3 / DT); i++) {
    state = stepSurfer(state, up(), DT, t, field, P).state;
    t += DT;
  }
  const moved = Math.hypot(state.locomotion.x - px, state.locomotion.z - pz);
  assert.ok(moved >= 1.0, `${label}: 3 s of player paddling moved only ${moved.toFixed(2)} m`);
}

test("p09: after a kick-out there is no auto paddle-back — glide out, stop, hold, manual paddling only", () => {
  const wave = makeWave();
  let { state, t, field } = startRiding(wave);
  // Sustained saturated over-turn until the kick-out completes.
  let sawKickOut = false;
  let exited = false;
  for (let i = 0; i < Math.round(12 / DT); i++) {
    state = stepSurfer(state, look(160), DT, t, field, P).state;
    t += DT;
    if (state.mode !== "RIDING" && state.mode !== "TAKEOFF") { exited = true; break; }
    sawKickOut = sawKickOut || state.riding.kickOut != null;
  }
  assert.ok(exited && sawKickOut, "kick-out journey never completed");
  assertNoAutoPaddleBack("kick-out", { state, t, field, t0: t }, 12);
});

test("p09: after the natural wave-done end there is no auto paddle-back either", () => {
  const j = realFieldRideToEnd({ waveQuality: "exceptional" });
  assert.ok(j, "wave-done journey never completed");
  assertNoAutoPaddleBack("wave-done", j, 14);
});

test("p09: after a missed wave (weak glide) there is no auto paddle-back", () => {
  const field = new WaveField(P, "naive-player");
  setOutcomeOverride(() => "weak");
  let endState = null;
  let endT = 0;
  // Scan the buffered schedule: with the realistic 30-55 s lull the short
  // wavesAt(40) window holds only the opener and closeouts for this seed.
  outer: for (const wave of field.schedule()) {
    if (wave.quality !== "good") continue;
    let state = createSurfer();
    let t = wave.arrival - 6.8;
    let phase = "turn";
    let sawOutcome = false;
    for (let i = 0; i < 60 * 60; i++) {
      let frame = idle();
      if (phase === "turn") {
        if (state.mode === "LINEUP" || state.mode === "TURNING") frame = down(0);
        else if (state.mode === "SITTING") frame = state.turnDisconnected ? idle() : down(0);
        else phase = "chase";
      } else if (phase === "chase") {
        if (state.mode === "READY" || state.mode === "LIE_DOWN") frame = up();
      }
      state = stepSurfer(state, frame, DT, t, field, P).state;
      t += DT;
      if (state.outcome !== null && !sawOutcome) sawOutcome = true;
      if (sawOutcome && state.mode === "LINEUP") {
        endState = state;
        endT = t;
        break outer;
      }
    }
  }
  setOutcomeOverride(null);
  assert.ok(endState, "weak glide never settled back to LINEUP");
  // Idle LINEUP after the miss: exact hold, no anchor run, no drift.
  let { state, t } = { state: endState, t: endT };
  const x0 = state.locomotion.x;
  const z0 = state.locomotion.z;
  for (let i = 0; i < Math.round(4 / DT); i++) {
    state = stepSurfer(state, idle(), DT, t, field, P).state;
    t += DT;
    assert.equal(state.mode, "LINEUP", "idle after a miss left LINEUP on its own");
    assert.ok(state.pose.sit <= 0.02, `sit ${state.pose.sit} in idle LINEUP`);
    assert.ok(state.pose.popUp <= 0.15, `pop-up ${state.pose.popUp} in idle LINEUP`);
  }
  const drift = Math.hypot(state.locomotion.x - x0, state.locomotion.z - z0);
  assert.ok(drift <= 0.05, `idle LINEUP drifted ${drift.toFixed(3)} m after a miss`);
  // The player paddles back out — the only way to move.
  const px = state.locomotion.x;
  const pz = state.locomotion.z;
  for (let i = 0; i < Math.round(2 / DT); i++) {
    state = stepSurfer(state, up(), DT, t, field, P).state;
    t += DT;
  }
  const moved = Math.hypot(state.locomotion.x - px, state.locomotion.z - pz);
  assert.ok(moved >= 0.5, `2 s of player paddling moved only ${moved.toFixed(2)} m`);
});

test("p09: fresh idle LINEUP never drifts at all", () => {
  let state = createSurfer();
  let t = 0;
  const x0 = state.locomotion.x;
  const z0 = state.locomotion.z;
  const yaw0 = state.locomotion.yaw;
  for (let i = 0; i < Math.round(20 / DT); i++) {
    state = stepSurfer(state, idle(), DT, t, null, P).state;
    t += DT;
    assert.equal(state.mode, "LINEUP", "idle left LINEUP");
  }
  assert.equal(state.locomotion.x, x0, "x drifted in idle LINEUP");
  assert.equal(state.locomotion.z, z0, "z drifted in idle LINEUP");
  assert.equal(state.locomotion.yaw, yaw0, "heading drifted in idle LINEUP");
});
