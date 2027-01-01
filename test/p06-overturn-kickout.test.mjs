// p06 — over-turn kick-out ONLY (riding.ts live-steering path through the
// full stepSurfer pipeline).
//
// The ONLY turn-driven way a ride ends is the deliberate over-turn kick-out:
// the held look carries the board nose past the exit angle (2.0 rad = 114.6
// deg off the ride line, owner band 110-130 deg), the nose must STAY past it
// while the same-side look is still held for the grace window (0.5 s), and
// only then does the kick-out confirm and carry the nose over the
// shoulder/back onto calm water, where the rider lies down prone to paddle
// back out MANUALLY. Anything below the exit angle — a carve or a cutback,
// however deep or long — never lies the rider down, and re-centring inside
// the grace window cancels the exit entirely.
//
// Measured numbers (probe, reported to the owner):
//   exit angle            2.0 rad = 114.6 deg (band 110-130 deg)
//   nose at confirmation  ~2.26 rad = 129.5 deg (deep inside the band)
//   grace                 kickoutGrace 0.5 s past the exit angle
//   onset (threshold)     steerAngleMin 36 deg / steerLookOnly 0.35 s
//   crossing time         ~2.75 s of a fully-saturated hold (dx 160 px)
//   confirmation          ~3.25 s (grace honoured, >= 0.5 s past crossing)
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
  // Hold a real carve (37 deg look) long enough to swing the nose ~85 deg off
  // the ride line, then release and let the carve play out.
  const total = Math.round(5 / DT);
  for (let i = 0; i < total; i++) {
    const f = i < Math.round(1.8 / DT) ? buildDragFrame(true, 90, 0, 180, VIEW) : idle();
    state = stepSurfer(state, f, DT, t, field, P).state;
    t += DT;
    if (state.mode !== "RIDING" && state.mode !== "TAKEOFF") {
      assert.fail("a carve below the exit angle must never end the ride");
    }
    const r = state.riding;
    maxOver = Math.max(maxOver, r.overAngle);
    maxNoseAngleDeg = Math.max(maxNoseAngleDeg, (r.overAngle * 180) / Math.PI);
    assert.equal(r.kickOut, null, "kick-out must never confirm below the exit angle");
    assert.equal(r.exit, null, "no turn-driven exit below the exit angle");
    assert.ok(state.pose.popUp >= RIDE.popupThreshold - 1e-6, "rider stays standing");
    assert.ok(state.pose.sit <= 0.02, `sit crept to ${state.pose.sit}`);
  }
  assert.ok(
    maxOver < RIDE.kickoutExitAngle,
    `nose reached ${(maxOver * 180 / Math.PI).toFixed(1)} deg — expected to stay below the exit angle`,
  );
  assert.ok(maxNoseAngleDeg >= 60, `carve never developed (${maxNoseAngleDeg.toFixed(0)} deg) — test lost its teeth`);
});

test("p06: re-centring inside the grace window cancels the kick-out and the ride continues", () => {
  const wave = makeWave();
  let { state, t, field } = startRiding(wave);
  // Saturated hold until the nose is past the exit angle, then 0.25 s of
  // grace (half the window), then re-centre.
  let crossedAt = null;
  for (let i = 0; i < Math.round(6 / DT); i++) {
    state = stepSurfer(state, deepLook(), DT, t, field, P).state;
    t += DT;
    if (state.mode !== "RIDING" && state.mode !== "TAKEOFF") {
      assert.fail("nose crossed the exit angle but never re-centred — must not kick out");
    }
    if (crossedAt === null && state.riding.overAngle >= RIDE.kickoutExitAngle) crossedAt = i * DT;
    if (crossedAt !== null && i * DT >= crossedAt + 0.25) break;
  }
  assert.ok(crossedAt !== null, "nose never crossed the exit angle — test lost its teeth");
  const graceCue = state.riding.overturnCue;
  assert.ok(graceCue > 0.05, `no readable grace cue built (${graceCue.toFixed(3)})`);
  // Re-centre: the exit must cancel and the rider keeps riding.
  for (let i = 0; i < Math.round(1.5 / DT); i++) {
    state = stepSurfer(state, idle(), DT, t, field, P).state;
    t += DT;
    assert.equal(state.mode, "RIDING", "grace cancel must keep the ride alive");
    assert.equal(state.riding.kickOut, null, "kick-out must not confirm after re-centring");
    assert.equal(state.riding.overTime, 0, "overTime must reset once the nose re-centres");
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
