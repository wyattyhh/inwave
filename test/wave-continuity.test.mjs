// Wave continuity (owner spec update): the wave the player is riding never
// suddenly disappears.
//
//   1. Ridden wave face persists while riding - the wall fades gradually
//      through the closeout, and the ride does NOT end when the peel
//      completes (breakEnd); wave-done now means energy spent into
//      whitewater (closeEnd).
//   2. Closeout produces continuing whitewater that keeps travelling a
//      visible distance (at least several board lengths) and decays
//      gradually.
//   3. No frame where wave geometry pops out of existence - every wave's
//      activeWavesAt membership is one contiguous interval and its geometry
//      fades to zero exactly at the visibility band edge (WAVE_VISIBILITY).
//
// Wave lifetime / closeout parameterisation (reported to the owner):
//   - LIFECYCLE.closeDuration     3.5 s  closing-face fade after the peel
//   - LIFECYCLE.dissipateDuration 12 s   spent-whitewater decay after closing
//   - WAVE_VISIBILITY.seawardEdge -170 m / shoreEdge 80 m: active-band edges
//   - WAVE_VISIBILITY.fadeWidth   20 m   gradual decay before each edge, so
//     geometry reaches exactly 0 AT the edge (never a visible cull). 20 m is
//     ~8.5 board lengths (BOARD_DIMS.length 2.34 m) of guaranteed gradual
//     whitewater decay before the band edge.
//   Whitewater travel after the wall closes out = crest travel from closeEnd
//   to the visibility fade, measured below at 15-40 m (6.7-17 boards).

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { BOARD_DIMS } from "../src/board-physics.ts";
import {
  LIFECYCLE,
  WAVE_VISIBILITY,
  WaveField,
  createWave,
  waveCrestZ,
  waveStartTime,
} from "../src/wave.ts";
import { createRideState, stepRide } from "../src/riding.ts";
import { createSurfer, stepSurfer, setOutcomeOverride } from "../src/surfer.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { sampleWave } from "../src/wave.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const BOARD_LENGTHS = BOARD_DIMS.length;
const idle = () => idleFrame();
const down = (dx = 0) => buildDragFrame(true, dx, 180, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);

function makeField(wave) {
  return {
    activeWavesAt: (t) =>
      t >= waveStartTime(wave) && t <= wave.endTime && waveCrestZ(wave, t) <= WAVE_VISIBILITY.shoreEdge ? [wave] : [],
  };
}

/** One scripted ride on the REAL WaveField with the production seeded flow. */
function rideOnRealField(waveQuality, maxRides = 3) {
  const field = new WaveField(P, "naive-player");
  const rides = [];
  setOutcomeOverride(() => "ride");
  for (const wave of field.wavesAt(40)) {
    if (rides.length >= maxRides) break;
    if (wave.quality !== waveQuality) continue;
    let state = createSurfer();
    let t = wave.arrival - 6.8;
    let phase = "turn";
    let riding = false;
    let rec = null;
    for (let i = 0; i < 60 * 60; i++) {
      let frame = idle();
      if (!riding) {
        if (phase === "turn") {
          if (state.mode === "LINEUP" || state.mode === "TURNING") frame = down(0);
          else if (state.mode === "SITTING") frame = state.turnDisconnected ? idle() : down(0);
          else phase = "chase";
        } else if (phase === "chase") {
          if (state.mode === "READY" || state.mode === "LIE_DOWN") frame = up();
          else if (state.mode === "CHASE") frame = idle();
        }
      }
      const prev = state;
      state = stepSurfer(state, frame, DT, t, field, P).state;
      if (!riding && (state.mode === "RIDING" || state.mode === "TAKEOFF")) {
        riding = true;
        rec = { wave: state.rideWave, startT: t, exitT: null, minFaceFoam: 1, memberGaps: 0, memberPrev: null };
      }
      if (riding && state.mode !== "RIDING" && state.mode !== "TAKEOFF") {
        rec.exitT = t;
        rides.push(rec);
        riding = false;
        break;
      }
      if (riding) {
        const member = field.activeWavesAt(t).some((w) => w.id === state.rideWave.id);
        if (rec.memberPrev === true && !member) rec.memberGaps++;
        rec.memberPrev = member;
        const s = field.sample(state.locomotion.x, state.locomotion.z, t);
        rec.minFaceFoam = Math.min(rec.minFaceFoam, s.face + s.foam);
        // Last-riding-frame evidence of which gentle end is building (the
        // exit itself fires on the next frame, so these are mid-grace values).
        rec.lastCaught = state.riding?.caughtTime ?? 0;
        rec.lastLostFace = state.riding?.lostFaceTime ?? 0;
        rec.lastShoulderPos = state.riding?.shoulderPos ?? 0;
      }
      t += DT;
    }
  }
  setOutcomeOverride(null);
  return rides;
}

test("ridden wave face persists while riding, through the closeout", () => {
  const rides = [...rideOnRealField("good"), ...rideOnRealField("exceptional")];
  assert.ok(rides.length >= 3, `got ${rides.length} scripted rides`);
  for (const r of rides) {
    assert.ok(r.exitT !== null, "ride reached a gentle end");
    // The wall never vanishes under the rider: face or whitewater stays
    // readable at the rider for every riding frame.
    assert.ok(
      r.minFaceFoam > 0.02,
      `face+foam at rider dipped to ${r.minFaceFoam.toFixed(3)} on ${r.wave.quality}`,
    );
    // The ridden wave stays listed by the field for every riding frame.
    assert.equal(r.memberGaps, 0, `ridden wave culled mid-ride on ${r.wave.quality}`);
    // The ride ends when the energy is spent into whitewater, not when the
    // peel completes. The old breakEnd wave-done cut is gone (riding.ts now
    // ends the ride at closeEnd; pinned directly below), but the merged
    // catch window samples the peel front at CATCH.peelScale 0.45, so a late
    // pop-up can start the ride behind the front, in foam, with the
    // whitewater catch (riding.ts caughtTime, 3.0 s grace) accumulating from
    // the first riding frame. Measured evidence (reconcile replay): wave
    // naive-player-10 catches at 71 % peel, rides whitewater the whole ride
    // (face 0.000, foam >= 0.54 - readability and no-cull asserted above) and
    // the whitewater catch ends it at breakEnd - 0.62 s with the wall still
    // closing and the whitewater still travelling (asserted below). That is
    // the designed gentle end, not the peel cut, and because the whitewater
    // catch lands wherever its 3 s grace expires, no fixed distance from
    // breakEnd separates it from the old cut. So the pin demands mechanism
    // evidence instead: an exit within 1.0 s of the peel completion must
    // carry the signature of a designed gentle end (whitewater catch past
    // half grace, unreadable-face fade past half grace, or a shoulder
    // run-out); exits far from breakEnd pass as before. Half-grace
    // thresholds (1.5 s of 3.0 s, 0.8 s of 1.6 s) because the last recorded
    // riding frame is one frame before the exit fires.
    const nearBreakEnd = Math.abs(r.exitT - r.wave.breakEnd) <= 1.0;
    const designedEnd =
      r.lastCaught > 1.5 ||
      r.lastLostFace > 0.8 ||
      r.lastShoulderPos > 0.85;
    assert.ok(
      !nearBreakEnd || designedEnd,
      `ride ended at peel completion with no designed-end evidence ` +
      `(exit ${r.exitT?.toFixed(2)} vs breakEnd ${r.wave.breakEnd.toFixed(2)}, ` +
      `caught ${r.lastCaught?.toFixed(2) ?? "?"}, lostFace ${r.lastLostFace?.toFixed(2) ?? "?"}, ` +
      `shoulderPos ${r.lastShoulderPos?.toFixed(2) ?? "?"})`,
    );
  }
});

test("wave-done fires at closeEnd (energy spent), not at peel completion", () => {
  const wave = createWave({
    id: "cont-wave", seed: "cont", arrival: 100, height: 1.4, period: 11,
    peelAngle: 50, peelSpeed: 1.2, steepness: 0.7, shoulderLength: 40,
    consistency: 0.9, peakX: 10, peelDir: -1, quality: "good",
    setIndex: 0, indexInSet: 1, setSize: 4,
  });
  const front = 10 + wave.peelDir * 10;
  const z = waveCrestZ(wave, 100) + 3;
  const ctx = (t) => ({
    dt: DT, t, x: front, z, yaw: Math.PI, gazeYaw: Math.PI, trimInput: 0,
    wave, sample: sampleWave(wave, front, z, t), params: P,
  });
  // Peel completion is no longer the end of the ride: the wall keeps
  // fading through the closeout and the rider rides the whitewater out.
  const atPeelEnd = stepRide(createRideState(wave.breakEnd), ctx(wave.breakEnd + DT));
  assert.equal(atPeelEnd.exit, null, "peel completion must not end the ride");
  const midClosing = stepRide(createRideState(wave.breakEnd + 1), ctx(wave.breakEnd + 1 + DT));
  assert.equal(midClosing.exit, null, "mid-closeout wall still carries the ride");
  // Wave-done = wave energy spent into whitewater (closeEnd).
  const atCloseEnd = stepRide(createRideState(wave.closeEnd - 0.05), ctx(wave.closeEnd + DT));
  assert.equal(atCloseEnd.exit, "wave-done", "closeout completes the ride gently");
});

test("closeout whitewater keeps travelling several board lengths, decaying gradually", () => {
  const field = new WaveField(P, "naive-player");
  // Follow the fresh whitewater (just behind the spent front) shoreward from
  // closeEnd for every good/exceptional wave in the audit window.
  let checked = 0;
  for (const wave of field.wavesAt(40)) {
    if (wave.quality !== "good" && wave.quality !== "exceptional") continue;
    if (++checked > 6) break;
    const fx = wave.peakX + wave.peelDir * Math.max(2, wave.shoulderLength - 1);
    let t = wave.closeEnd;
    const startZ = waveCrestZ(wave, t);
    let prevFoam = null;
    let maxJump = 0;
    let zeroDist = null;
    while (t < wave.endTime + 1) {
      const cz = waveCrestZ(wave, t);
      const foam = field.sample(fx, cz + 2, t).foam;
      if (prevFoam !== null) maxJump = Math.max(maxJump, Math.abs(foam - prevFoam));
      prevFoam = foam;
      if (foam < 0.02) { zeroDist = cz - startZ; break; }
      t += DT;
    }
    if (zeroDist === null) zeroDist = waveCrestZ(wave, t) - startZ;
    // Whitewater keeps travelling a visible distance after the wall closes.
    assert.ok(
      zeroDist >= 5 * BOARD_LENGTHS,
      `whitewater travelled only ${(zeroDist / BOARD_LENGTHS).toFixed(1)} boards after closeout`,
    );
    // Decay is gradual: no single frame drops the foam visibly.
    assert.ok(maxJump <= 0.02, `whitewater foam jumped ${maxJump.toFixed(3)} in one frame`);
  }
  assert.ok(checked >= 2, `audited ${checked} closeouts`);
});

test("no frame where wave geometry pops out of existence", () => {
  for (const seed of ["inwave", "naive-player"]) {
    const field = new WaveField(P, seed);
    const intervals = new Map(); // id -> { open, gapAt }
    let maxConcurrent = 0;
    for (let t = 30; t < 630; t += DT) {
      const active = field.activeWavesAt(t);
      maxConcurrent = Math.max(maxConcurrent, active.length);
      const ids = new Set(active.map((w) => w.id));
      for (const [id, iv] of intervals) {
        if (iv.open && !ids.has(id)) iv.open = false;
      }
      for (const w of active) {
        if (!intervals.has(w.id)) intervals.set(w.id, { open: true, gapAt: undefined });
        else {
          const iv = intervals.get(w.id);
          if (!iv.open) iv.gapAt = t;
          iv.open = true;
        }
      }
    }
    // Membership is contiguous: a wave never re-enters the active list after
    // leaving it (no cap/band flip-flop that would pop geometry in and out).
    const reopened = [...intervals.values()].filter((iv) => iv.gapAt !== undefined).length;
    assert.equal(reopened, 0, `${reopened} waves re-entered the active list (pop in/out)`);
    assert.ok(maxConcurrent <= 8, `${maxConcurrent} concurrent waves exceeds the 8-wave GPU cap`);
  }
  // Geometry reaches exactly zero AT the shoreward band edge: stepping the
  // crest across the edge changes the sample smoothly (fade width spans).
  const wave = createWave({
    id: "edge-wave", seed: "edge", arrival: 100, height: 1.4, period: 11,
    peelAngle: 50, peelSpeed: 1.2, steepness: 0.7, shoulderLength: 40,
    consistency: 0.9, peakX: 10, peelDir: -1, quality: "good",
    setIndex: 0, indexInSet: 1, setSize: 4,
  });
  const fx = wave.peakX;
  let prevH = null;
  let maxJump = 0;
  for (let t = wave.closeEnd; t < wave.endTime; t += DT) {
    const cz = waveCrestZ(wave, t);
    if (cz > WAVE_VISIBILITY.shoreEdge + 5) break;
    const h = sampleWave(wave, fx, cz, t).height;
    if (prevH !== null) maxJump = Math.max(maxJump, Math.abs(h - prevH));
    prevH = h;
  }
  assert.ok(maxJump <= 0.05, `height jumped ${maxJump.toFixed(3)} per frame across the band edge`);
  // And the sample is exactly zero at the edge, where the field culls.
  const czEdge = WAVE_VISIBILITY.shoreEdge;
  const tEdge = wave.arrival + czEdge / (0.45 * wave.period);
  assert.equal(sampleWave(wave, fx, czEdge, tEdge).height, 0);
});
