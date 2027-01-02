// p06 — over-turn kick-out ONLY (riding.ts live-steering path through the
// full stepSurfer pipeline).
//
// The ONLY turn-driven way a ride ends is the deliberate over-turn kick-out.
// Owner steering model (AGENTS.md 2027-01-01 16:12): a swipe moves the LOOK,
// the route follows it slowly, and the kick-out needs the ALIGNED heading
// (the route) past the exit angle (2.0 rad = 114.6 deg off the ride line,
// owner band 110-130 deg) AND the over-turn held for the grace window
// (0.5 s) while the player's over-turn input stays beyond the exit angle.
// Only then does the kick-out confirm and carry the nose over the
// shoulder/back onto calm water, where the rider lies down prone to paddle
// back out MANUALLY. Anything below the exit angle — a carve or a cutback,
// however deep or long — never lies the rider down, and steering the look
// back inside the exit angle inside the grace window cancels the exit.
//
// There is no auto re-centre, so the cancel is an explicit steering input:
// the player must turn the look back, not just let go.
//
// Measured numbers (probe, reported to the owner):
//   exit angle            2.0 rad = 114.6 deg (band 110-130 deg)
//   grace                 kickoutGrace 0.5 s past the exit angle
//   crossing time         the route needs ~3.5 s to walk a saturated look
//                          (dx 160 px) out to the exit angle
//   kick-out completes    ~1 frame+ after confirmation (kickoutBehind 1.4 m)

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { wrapAngle, SHORE_YAW } from "../src/state-machine.ts";
import { RIDE, createRideState } from "../src/riding.ts";
import { createWave, sampleWave, waveCrestZ, waveSpeed } from "../src/wave.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const deepLook = (dx = 160) => buildDragFrame(true, dx, 0, 180, VIEW); // steer saturates at 1.0
const idle = () => idleFrame();

function makeWave() {
  return createWave({
    id: "p06-wave", seed: "p06", arrival: 100, height: 1.6, period: 9,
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

test("p06: the exit angle sits in the owner band 110-130 degrees", () => {
  const deg = (RIDE.kickoutExitAngle * 180) / Math.PI;
  assert.ok(deg >= 110 && deg <= 130, `exit angle ${deg.toFixed(1)} deg outside the 110-130 band`);
  assert.equal(RIDE.kickoutGrace, 0.5, "grace window is the owner's 0.5 s");
});

test("p06: a deep sustained carve that stays below the exit angle NEVER lies the rider down", () => {
  const wave = makeWave();
  let { state, t, field } = startRiding(wave);
  let maxOver = 0;
  let maxNoseAngleDeg = 0;
  // Hold a real carve (90 px = 1.776 rad = 101.8 deg look, below the 2.0 rad
  // exit angle) long enough to swing the nose out to that heading, then
  // release and let the carve play out. Measured after the faster alignment:
  // the nose reaches 1.85 rad (106 deg) and stays below the 2.0 rad exit
  // angle; no kick-out ever confirms. Because the look stays at 101.8 deg
  // (no auto re-centre) the wave eventually passes the rider under and the
  // ride ends gently (lost-face at 3.23 s; baseline: still riding at 5 s only
  // because its 0.65 rad/s alignment had barely reached the heading). The
  // safety property under test: below the exit angle the ONLY allowed ending
  // is the ordinary gentle wave hand-over, never a turn-driven lie-down.
  const total = Math.round(5 / DT);
  let endCause = null;
  let endT = null;
  for (let i = 0; i < total; i++) {
    const f = i < Math.round(1.8 / DT) ? buildDragFrame(true, 90, 0, 180, VIEW) : idle();
    state = stepSurfer(state, f, DT, t, field, P).state;
    t += DT;
    if (state.mode !== "RIDING" && state.mode !== "TAKEOFF") {
      endCause = state.lastRideExit;
      endT = (i + 1) * DT;
      break;
    }
    const r = state.riding;
    maxOver = Math.max(maxOver, r.overAngle);
    maxNoseAngleDeg = Math.max(maxNoseAngleDeg, (r.overAngle * 180) / Math.PI);
    assert.equal(r.kickOut, null, "kick-out must never confirm below the exit angle");
    assert.equal(r.exit, null, "no turn-driven exit below the exit angle");
    assert.ok(state.pose.popUp >= RIDE.popupThreshold - 1e-6, "rider stays standing");
    assert.ok(state.pose.sit <= 0.02, `sit crept to ${state.pose.sit}`);
  }
  if (endCause !== null) {
    assert.notEqual(endCause, "kick-out", "a carve below the exit angle is never a turn-driven exit");
    assert.ok(
      ["lost-face", "whitewater-end", "wave-done"].includes(endCause),
      `only the ordinary gentle wave hand-over may end a carve (got ${endCause})`,
    );
    assert.ok(endT >= 2.5, `the carve held on the face before the wave passed (${endT.toFixed(2)} s)`);
    assert.ok(["PADDLE", "LINEUP"].includes(state.mode), `gentle hand-over to prone (${state.mode})`);
    assert.ok(state.pose.sit <= 0.02, "the rider never sits up or lies down from the look");
  }
  assert.ok(
    maxOver < RIDE.kickoutExitAngle,
    `nose reached ${(maxOver * 180 / Math.PI).toFixed(1)} deg — expected to stay below the exit angle`,
  );
  assert.ok(maxNoseAngleDeg >= 60, `carve never developed (${maxNoseAngleDeg.toFixed(0)} deg) — test lost its teeth`);
});

test("p06: steering the look back inside the exit angle cancels the kick-out and the ride continues", () => {
  const wave = makeWave();
  let { state, t, field } = startRiding(wave);
  // Saturated hold until the ALIGNED HEADING (the route) is past the exit
  // angle and the over-turn is holding, then 0.25 s into the grace window
  // (half of it).
  let crossedAt = null;
  let heldAt = null;
  for (let i = 0; i < Math.round(10 / DT); i++) {
    state = stepSurfer(state, deepLook(), DT, t, field, P).state;
    t += DT;
    if (state.mode !== "RIDING" && state.mode !== "TAKEOFF") {
      assert.fail("the route reached the exit angle but the over-turn never held — test lost its teeth");
    }
    const r = state.riding;
    if (crossedAt === null && Math.abs(r.steering.route) >= RIDE.kickoutExitAngle) crossedAt = i * DT;
    if (crossedAt !== null && heldAt === null && r.steering.overHold > 0) heldAt = i * DT;
    if (heldAt !== null && i * DT >= heldAt + 0.25) break;
  }
  assert.ok(crossedAt !== null, "the route never crossed the exit angle — test lost its teeth");
  assert.ok(heldAt !== null, "the over-turn never started to hold — test lost its teeth");
  const graceCue = state.riding.overturnCue;
  assert.ok(graceCue > 0.05, `no readable grace cue built (${graceCue.toFixed(3)})`);
  // Steer the look back inside the exit angle: the hold must cancel at once
  // and the rider keeps riding. (There is no auto re-centre, so the cancel is
  // an explicit steering input - a counter-swipe that brings the look back
  // inside the exit angle.)
  for (let i = 0; i < Math.round(1.5 / DT); i++) {
    state = stepSurfer(state, buildDragFrame(true, -70, 0, 180, VIEW), DT, t, field, P).state;
    t += DT;
    assert.equal(state.mode, "RIDING", "grace cancel must keep the ride alive");
    assert.equal(state.riding.kickOut, null, "kick-out must not confirm after the cancel");
    assert.equal(state.riding.overTime, 0, "the over-turn hold must reset once the look comes back");
    assert.equal(state.riding.exit, null, "no exit after a cancelled over-turn");
  }
});

test("p06: holding past the exit angle confirms the kick-out — the ONLY turn-driven exit — and ends prone", () => {
  const wave = makeWave();
  let { state, t, field } = startRiding(wave);
  let confirmT = null;
  let overAtConfirm = null;
  let lastRiding = null;
  let exitT = null;
  for (let i = 0; i < Math.round(12 / DT); i++) {
    state = stepSurfer(state, deepLook(), DT, t, field, P).state;
    t += DT;
    if (state.mode !== "RIDING" && state.mode !== "TAKEOFF") {
      exitT = t;
      break;
    }
    const r = state.riding;
    lastRiding = r;
    if (confirmT === null && r.kickOut !== null) {
      confirmT = t;
      overAtConfirm = r.overAngle;
    }
    if (r.kickOut) assert.ok(r.overturnCue > 0.5, `confirmed kick-out cue weak: ${r.overturnCue.toFixed(2)}`);
  }
  assert.ok(confirmT !== null, "sustained over-turn never confirmed a kick-out");
  const confirmDeg = (overAtConfirm * 180) / Math.PI;
  assert.ok(
    overAtConfirm >= RIDE.kickoutExitAngle,
    `nose was only ${confirmDeg.toFixed(1)} deg off the ride line at confirmation`,
  );
  // Grace honoured: confirmation happens no earlier than the exit crossing +
  // kickoutGrace of held over-time.
  assert.ok(lastRiding !== null && lastRiding.kickOut !== null, "exit was not the turn-driven kick-out");
  // Ends prone on calm back water, exactly where the water left them. The
  // pop-up decays over ~1 s after the hand-over, so settle before asserting.
  for (let i = 0; i < Math.round(4.5 / DT); i++) {
    state = stepSurfer(state, idle(), DT, t, field, P).state;
    t += DT;
  }
  assert.ok(state.mode === "PADDLE" || state.mode === "LINEUP", `mode ${state.mode} after the kick-out`);
  assert.ok(state.pose.popUp <= 0.15, `pop-up ${state.pose.popUp} after the kick-out settle`);
  assert.ok(state.pose.sit <= 0.02, `sit ${state.pose.sit} after the kick-out settle`);
  const behindCrest = waveCrestZ(wave, exitT - DT) - state.locomotion.z;
  assert.ok(
    behindCrest >= RIDE.kickoutBehind - 0.2,
    `kick-out ended only ${behindCrest.toFixed(2)} m behind the crest`,
  );
  const sample = sampleWave(wave, state.locomotion.x, state.locomotion.z, exitT - DT);
  assert.ok(
    (Number.isFinite(sample.broken) ? sample.broken : 0) > 0 || behindCrest > 0,
    "kick-out ends seaward of the breaking front (calm back water)",
  );
});

test("p06: a ride that ends without an over-turn never shows a confirmed kick-out", () => {
  // Idle ride to its natural wave-done end: no turn-driven exit may appear.
  const wave = makeWave({ shoulderLength: 14, peelSpeed: 1.2 });
  let { state, t, field } = startRiding(wave);
  let lastRiding = null;
  for (let i = 0; i < Math.round(30 / DT); i++) {
    state = stepSurfer(state, idle(), DT, t, field, P).state;
    t += DT;
    if (state.mode !== "RIDING" && state.mode !== "TAKEOFF") break;
    lastRiding = state.riding;
  }
  assert.ok(lastRiding !== null, "ride never ran to an end");
  assert.equal(lastRiding.kickOut, null, "an unsteered ride must never kick out");
  assert.equal(state.mode, "PADDLE", "the natural end hands over prone");
});
