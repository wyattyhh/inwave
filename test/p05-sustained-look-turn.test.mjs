// p05 — sustained-look turn (owner control supplement, riding.ts stepRide
// live-steering path driven through the full stepSurfer pipeline).
//
// A brief lateral look (held < steerLookOnly or softer than steerAngleMin) is
// CAMERA-ONLY: the board keeps its automatic ride line and never carves. A
// sustained look past the threshold (~37 deg drag look held > 0.35 s) starts
// a GENTLE carve: the carve command slews (steerSlew cap), the body turns
// first and the board follows by inertia, the heading rate stays inside the
// ride turn cap. Re-centring (input back to centre) stops the turn: the
// command slews back to 0 and the heading settles without a snap.
//
// Owner spec (2027-01-01): onset ~0.35 s of sustained look past ~35-40 deg.
// Measured numbers reported below (probe + assertions):
//   threshold look angle        steerAngleMin 36 deg = 0.628 rad
//                               (probe look dx 90 @ 320 px = 37.0 deg; dx 85
//                               = 34.7 deg stays camera-only even held 1 s)
//   camera-only hold threshold  steerLookOnly 0.35 s  (brief = 0.3 s)
//   carve onset (measured)      0.367 s at 60 Hz (first frame past 0.35 s;
//                               zero carve command through 0.35 s)
//   heading first departs       ~0.53 s after the hold starts
//   full-carve ramp             turnRamp 1.2 s -> full command at ~1.55 s
//                               (same envelope as before: 0.6 + 0.95)
//   command slew cap            steerSlew 2.2 rad/s  (0.0367 rad/frame)
//   heading rate cap            turnRate * maxYawRateScale = 1.4 rad/s
//                              (measured max 1.26 rad/s during the kick-out
//                               probe, ~1.09 rad/s during a sustained carve)
//   release re-centre           turnOffset back < 0.05 rad within 1.0 s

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
const look = (dx = 90) => buildDragFrame(true, dx, 0, 180, VIEW); // steer ~0.72 -> ~37 deg gaze look
const idle = () => idleFrame();

/** Long clean right-hander: breakEnd = breakStart + 120 s, so steering tests
 * never run out of wave. */
function makeWave() {
  return createWave({
    id: "p05-wave", seed: "p05", arrival: 100, height: 1.6, period: 9,
    peelAngle: 55, peelSpeed: 0.5, steepness: 0.8, shoulderLength: 60,
    consistency: 0.95, peakX: 10, peelDir: -1, quality: "exceptional",
    setIndex: 0, indexInSet: 1, setSize: 4,
  });
}

/** Stand a surfer up on the wave and drive it through the real pipeline. */
function startRiding(wave) {
  const t = wave.breakStart + 1;
  const x = wave.peakX + wave.peelDir * 8;
  const z = waveCrestZ(wave, t) + 3.5;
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

/** Drive two identical rides, one with the drag, one idle, and return both
 * heading traces so the drag effect is isolated from the auto ride line. */
function paired(seconds, dragFrame, holdSeconds) {
  const wave = makeWave();
  const traces = [];
  for (const useDrag of [false, true]) {
    let { state, t, field } = startRiding(wave);
    const headings = [];
    let turnOffsets = [];
    let maxRate = 0;
    let prevYaw = state.locomotion.yaw;
    let exited = false;
    const frames = Math.round(seconds / DT);
    for (let i = 0; i < frames; i++) {
      const holdT = i * DT;
      const f = useDrag && holdT < holdSeconds ? dragFrame() : idle();
      state = stepSurfer(state, f, DT, t, field, P).state;
      t += DT;
      if (state.mode !== "RIDING" && state.mode !== "TAKEOFF") { exited = true; break; }
      headings.push(wrapAngle(state.locomotion.yaw));
      turnOffsets.push(state.riding.turnOffset);
      maxRate = Math.max(maxRate, Math.abs(wrapAngle(state.locomotion.yaw - prevYaw)) / DT);
      prevYaw = state.locomotion.yaw;
    }
    traces.push({ headings, turnOffsets, maxRate, exited, state });
  }
  return traces;
}

const STEER_SLEW_PER_FRAME = RIDE.steerSlew * DT;

test("p05: brief look (37 deg, 0.3 s) is camera-only — zero carve command, heading follows the auto line", () => {
  const [control, dragged] = paired(1.4, () => look(90), 0.3);
  assert.equal(dragged.exited, false, "brief look never ends the ride");
  // Camera-only: the carve command never leaves zero (slew from 0 to 0 is 0).
  const maxTurn = Math.max(...dragged.turnOffsets.map(Math.abs));
  assert.equal(maxTurn, 0, `carve command moved to ${maxTurn.toFixed(4)} rad`);
  // And the heading trace matches the idle control ride line for turn drift.
  let maxDev = 0;
  for (let i = 0; i < dragged.headings.length; i++) {
    maxDev = Math.max(maxDev, Math.abs(wrapAngle(dragged.headings[i] - control.headings[i])));
  }
  assert.ok(maxDev <= 0.1, `heading deviated ${maxDev.toFixed(3)} rad from the idle control`);
  assert.ok(dragged.state.riding !== null && dragged.state.pose.popUp >= RIDE.popupThreshold - 1e-6);
});

test("p05: onset is 0.35 s past the 36 deg threshold; soft or brief looks stay camera-only", () => {
  // Threshold angle: a 34.7 deg look (dx 85) held 1.0 s stays camera-only.
  const [softControl, soft] = paired(1.5, () => look(85), 1.0);
  const softTurn = Math.max(...soft.turnOffsets.map(Math.abs));
  assert.equal(softTurn, 0, `a look below 36 deg carved (${softTurn.toFixed(4)} rad)`);
  let softDev = 0;
  for (let i = 0; i < soft.headings.length; i++) {
    softDev = Math.max(softDev, Math.abs(wrapAngle(soft.headings[i] - softControl.headings[i])));
  }
  assert.ok(softDev <= 0.1, `soft look moved the board off the idle line (${softDev.toFixed(3)} rad)`);

  // Sustained look above the angle threshold: the carve command is exactly 0
  // through 0.35 s and first becomes nonzero at the next 60 Hz frame (0.367 s).
  const wave = makeWave();
  let { state, t, field } = startRiding(wave);
  let firstAt = -1;
  let firstHold = 0;
  const frames = Math.round(0.6 / DT);
  for (let i = 0; i < frames; i++) {
    state = stepSurfer(state, look(90), DT, t, field, P).state;
    t += DT;
    const cmd = Math.abs(state.riding.turnOffset);
    if (i * DT + DT <= 0.35 + 1e-9) {
      assert.equal(cmd, 0, `carve command moved inside 0.35 s (${cmd.toFixed(4)} rad at ${(i * DT + DT).toFixed(3)} s)`);
    }
    if (firstAt < 0 && cmd > 0) {
      firstAt = i * DT + DT;
      firstHold = state.riding.steerHold;
    }
  }
  assert.ok(firstAt > 0, "sustained look above 36 deg never started the carve");
  assert.ok(
    firstAt >= 0.35 - 1e-9 && firstAt <= 0.4 + 1e-9,
    `measured carve onset ${firstAt.toFixed(3)} s outside ~0.35 s (steerLookOnly ${RIDE.steerLookOnly})`,
  );
  assert.ok(firstHold >= RIDE.steerLookOnly - 1e-9, `hold at onset ${firstHold.toFixed(3)} s below threshold`);
});

test("p05: sustained look (37 deg held) carves gently after the camera-only hold", () => {
  const HOLD = 1.8;
  const [control, dragged] = paired(2.0, () => look(90), HOLD);
  assert.equal(dragged.exited, false, "a sustained look below the exit angle keeps riding");
  // Carve onset is delayed by the camera-only hold: still zero through the
  // 0.35 s hold threshold, engaged shortly after.
  const at = (s) => Math.round(s / DT);
  const before = Math.max(...dragged.turnOffsets.slice(0, at(0.35)).map(Math.abs));
  const after = Math.max(...dragged.turnOffsets.slice(at(0.5), at(0.8)).map(Math.abs));
  assert.equal(before, 0, `carve command moved early: ${before.toFixed(4)} rad at 0.35 s hold`);
  assert.ok(after > 0.05, `carve did not engage after steerLookOnly (reached ${after.toFixed(3)} rad)`);
  // Gentle: the command slews (no snap) and the heading rate stays in cap.
  let maxJump = 0;
  for (let i = 1; i < dragged.turnOffsets.length; i++) {
    maxJump = Math.max(maxJump, Math.abs(dragged.turnOffsets[i] - dragged.turnOffsets[i - 1]));
  }
  assert.ok(
    maxJump <= STEER_SLEW_PER_FRAME + 1e-9,
    `carve command jumped ${maxJump.toFixed(4)} rad/frame (cap ${STEER_SLEW_PER_FRAME.toFixed(4)})`,
  );
  const rateCap = P.turnRate * RIDE.maxYawRateScale;
  assert.ok(
    dragged.maxRate <= rateCap + 1e-9,
    `heading rate ${dragged.maxRate.toFixed(2)} rad/s exceeded the ride cap ${rateCap}`,
  );
  // The board actually carved: measurably off the idle control line.
  let maxDev = 0;
  for (let i = 0; i < Math.min(dragged.headings.length, control.headings.length); i++) {
    maxDev = Math.max(maxDev, Math.abs(wrapAngle(dragged.headings[i] - control.headings[i])));
  }
  assert.ok(maxDev >= 0.3, `sustained look carved only ${maxDev.toFixed(3)} rad off the control line`);
});

test("p05: re-centring stops the carve — command slews back and the heading settles", () => {
  const wave = makeWave();
  let { state, t, field } = startRiding(wave);
  // Sustained look long enough to carve, then centre.
  for (let i = 0; i < Math.round(1.8 / DT); i++) {
    state = stepSurfer(state, look(90), DT, t, field, P).state;
    t += DT;
  }
  assert.equal(state.mode, "RIDING");
  const carvedOffset = Math.abs(state.riding.turnOffset);
  assert.ok(carvedOffset > 0.3, `carve did not build (${carvedOffset.toFixed(2)} rad)`);
  // Centre: release to idle, the command slews back and the board settles.
  // Inertia is honoured (boardYawLag 0.55 s + yaw tau), so the nose swings
  // through the carve before the command and heading settle.
  let settleRate = 0;
  let prevYaw = state.locomotion.yaw;
  for (let i = 0; i < Math.round(3.0 / DT); i++) {
    state = stepSurfer(state, idle(), DT, t, field, P).state;
    t += DT;
    assert.equal(state.mode, "RIDING", "re-centring must never end the ride");
    settleRate = Math.abs(wrapAngle(state.locomotion.yaw - prevYaw)) / DT;
    prevYaw = state.locomotion.yaw;
  }
  const remaining = Math.abs(state.riding.turnOffset);
  assert.ok(remaining < 0.05, `carve command still ${remaining.toFixed(3)} rad after 3 s centred`);
  assert.ok(settleRate < 0.2, `heading still turning at ${settleRate.toFixed(3)} rad/s after centring (cap 0.2)`);
  // And the ride continues normally on the auto line.
  assert.ok(state.riding.exit === null, "exit must stay null after re-centring");
});
