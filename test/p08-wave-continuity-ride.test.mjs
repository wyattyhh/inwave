// p08 — wave continuity along the RIDDEN trajectory (owner spec 2027-01-01),
// driven through the full stepSurfer pipeline on the real seeded WaveField.
//
//   1. The ridden wave NEVER pops: the same wave stays under the rider for
//      every riding frame (no mid-ride cull or swap), and the geometry
//      sampled at the rider changes gradually (no per-frame pop).
//   2. The ride's gentle end is energy spent into whitewater: the closeout
//      whitewater keeps travelling past the rider for at least several board
//      lengths, decaying gradually (no single-frame drop, no re-appearance).
//
// Board length reference: BOARD_DIMS.length = 2.34 m.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { BOARD_DIMS } from "../src/board-physics.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, setOutcomeOverride, stepSurfer } from "../src/surfer.ts";
import { WaveField, sampleWave, waveCrestZ, breakingFrontX } from "../src/wave.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const BOARDS = BOARD_DIMS.length;
const MIN_RIDING_FRAMES = 100;
const idle = () => idleFrame();
const down = (dx = 0) => buildDragFrame(true, dx, 180, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);

/** Scripted production journey on the real field until the ride ends. */
function journey(waveQuality, maxRides = 1) {
  const field = new WaveField(P, "naive-player");
  const rides = [];
  setOutcomeOverride(() => "ride");
  outer: for (const wave of field.wavesAt(40)) {
    if (rides.length >= maxRides) break;
    if (wave.quality !== waveQuality) continue;
    let state = createSurfer();
    let t = wave.arrival - 6.8;
    let phase = "turn";
    let riding = false;
    const rec = {
      wave,
      startT: null,
      exitT: null,
      firstWaveId: null,
      takeoffFrames: 0,
      ridingFramesMeasured: 0,
      idChanges: 0,
      memberGaps: 0,
      memberPrev: null,
      minFaceFoam: 1,
      maxFoamJump: 0,
      maxHeightJump: 0,
      prevFoam: null,
      prevHeight: null,
      exitX: null,
      exitZ: null,
      lastKickOut: false,
    };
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
      // TAKEOFF is the pop-up onto the wave, not the end of the ride: the
      // journey stays in the ride through TAKEOFF -> RIDING and only exits
      // when the state machine leaves both (gentle end / kick-out).
      const inRide = state.mode === "RIDING" || state.mode === "TAKEOFF";
      if (!riding && inRide) {
        riding = true;
        rec.startT = t;
        rec.firstWaveId = state.rideWave?.id ?? null;
      }
      if (riding) {
        if (inRide) {
          if (state.mode === "TAKEOFF") rec.takeoffFrames++;
          else rec.ridingFramesMeasured++;
          if (state.rideWave?.id !== rec.firstWaveId) rec.idChanges++;
          const member = field.activeWavesAt(t).some((w) => w.id === rec.firstWaveId);
          if (rec.memberPrev === true && !member) rec.memberGaps++;
          rec.memberPrev = member;
          const s = sampleWave(state.rideWave, state.locomotion.x, state.locomotion.z, t);
          if (rec.prevFoam !== null) {
            rec.maxFoamJump = Math.max(rec.maxFoamJump, Math.abs(s.foam - rec.prevFoam));
            rec.maxHeightJump = Math.max(rec.maxHeightJump, Math.abs(s.height - rec.prevHeight));
          }
          rec.prevFoam = s.foam;
          rec.prevHeight = s.height;
          rec.minFaceFoam = Math.min(rec.minFaceFoam, s.face + s.foam);
          rec.lastKickOut = state.riding?.kickOut != null;
        } else {
          rec.exitT = t;
          rec.exitX = state.locomotion.x;
          rec.exitZ = state.locomotion.z;
          rides.push(rec);
          riding = false;
          break outer;
        }
      }
    }
  }
  setOutcomeOverride(null);
  return rides;
}

test("p08: the ridden wave never pops — one wave, no cull, gradual geometry under the rider", () => {
  const rides = [...journey("good"), ...journey("exceptional")];
  assert.ok(rides.length >= 2, `got ${rides.length} rides`);
  for (const r of rides) {
    assert.ok(r.ridingFramesMeasured > MIN_RIDING_FRAMES,
      `${r.wave.quality}: only ${r.ridingFramesMeasured} RIDING frames measured (${r.takeoffFrames} TAKEOFF frames); journey did not ride`);
    assert.ok(r.exitT !== null, `${r.wave.quality} ride never reached a gentle end`);
    assert.equal(r.idChanges, 0, `${r.wave.quality}: the ridden wave was swapped mid-ride`);
    assert.equal(r.memberGaps, 0, `${r.wave.quality}: ridden wave culled from the field mid-ride`);
    assert.ok(
      r.minFaceFoam > 0.02,
      `${r.wave.quality}: face+foam at the rider dipped to ${r.minFaceFoam.toFixed(3)}`,
    );
    assert.ok(
      r.maxFoamJump <= 0.02,
      `${r.wave.quality}: whitewater foam jumped ${r.maxFoamJump.toFixed(3)} in one frame under the rider`,
    );
    assert.ok(
      r.maxHeightJump <= 0.05,
      `${r.wave.quality}: wave height jumped ${r.maxHeightJump.toFixed(3)} m in one frame under the rider`,
    );
  }
});

test("p08: closeout whitewater keeps travelling past the rider, decaying gradually", () => {
  const rides = [...journey("good"), ...journey("exceptional")];
  assert.ok(rides.length >= 2, `got ${rides.length} rides`);
  for (const r of rides) {
    assert.ok(r.ridingFramesMeasured > MIN_RIDING_FRAMES,
      `${r.wave.quality}: only ${r.ridingFramesMeasured} RIDING frames measured; journey did not ride`);
    const field = new WaveField(P, "naive-player");
    // Follow the spent closeout whitewater just behind the travelling break
    // front of the ridden wave (the front is where the foam is fresh; the
    // water at the rider's exit x may have been spent for a while, which is
    // exactly the gradual decay the spec asks for).
    let travel = null;
    let prevFoam = null;
    let maxJump = 0;
    let foamSamples = [];
    let t = r.exitT;
    const startCrest = waveCrestZ(r.wave, t);
    while (t < r.wave.endTime + 2) {
      const fx = breakingFrontX(r.wave, t);
      const cz = waveCrestZ(r.wave, t);
      const foam = field.sample(fx, cz + 2, t).foam;
      if (prevFoam !== null) maxJump = Math.max(maxJump, Math.abs(foam - prevFoam));
      prevFoam = foam;
      foamSamples.push({ t, foam });
      if (foam < 0.02) {
        travel = cz - startCrest;
        break;
      }
      t += DT;
    }
    if (travel === null) travel = waveCrestZ(r.wave, t) - startCrest;
    // Split the foam history into early/late halves to prove gradual decay.
    const half = Math.floor(foamSamples.length / 2);
    const avg = (list) =>
      list.length ? list.reduce((a, b) => a + b.foam, 0) / list.length : 0;
    const earlyFoam = avg(foamSamples.slice(0, half));
    const lateFoam = avg(foamSamples.slice(half));
    assert.ok(
      travel >= 5 * BOARDS,
      `${r.wave.quality}: whitewater only persisted for ${(travel / BOARDS).toFixed(1)} board lengths past the ride`,
    );
    assert.ok(
      maxJump <= 0.02,
      `${r.wave.quality}: whitewater foam jumped ${maxJump.toFixed(3)} in one frame after the ride`,
    );
    assert.ok(
      lateFoam <= earlyFoam + 0.02,
      `${r.wave.quality}: whitewater did not decay (early ${earlyFoam.toFixed(3)} -> late ${lateFoam.toFixed(3)})`,
    );
  }
});
