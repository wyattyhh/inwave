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
//   - WAVE_VISIBILITY.seawardEdge -170 m / shoreEdge 80 m: global active-band
//     edges; shoreward the edge is PER-WAVE (waveShoreFadeEnd): pushed out so
//     the closeout whitewater always runs >= closeoutRunBoards (5) board
//     lengths (boardLength 2.34 m = 11.7 m) past closeEnd at full visibility
//     before the gradual fadeWidth (20 m) decay, regardless of crestZ at
//     closeEnd. Geometry reaches exactly 0 AT each wave's own fade end, so
//     the active-wave cull is never visible.
//   Whitewater travel after the wall closes out = crest travel from closeEnd
//   to the visibility fade, measured below across 12 seeds (multi-seed test):
//   every good/exceptional closeout now runs >= 5 boards (was 0.00-3.09 boards
//   on 38/278 waves, 11 at 0, before the per-wave extension).

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { BOARD_DIMS } from "../src/board-physics.ts";
import {
  LIFECYCLE,
  MAX_ACTIVE_WAVES,
  WAVE_CAP,
  WAVE_SHAPE,
  WAVE_VISIBILITY,
  WaveField,
  createWave,
  sampleWave,
  waveCrestZ,
  waveShoreFadeEnd,
  waveSpeed,
  waveStartTime,
  waveTruncationFade,
} from "../src/wave.ts";
import { MAX_WAVES, packWaves, seaHeightGlsl, waveFieldGlsl } from "../src/render/wave-glsl.ts";
import { compileGlsl } from "./glsl-eval.mjs";
import { createRideState, stepRide } from "../src/riding.ts";
import { createSurfer, stepSurfer, setOutcomeOverride } from "../src/surfer.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";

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
  // Realistic rhythm (2027-01-01): scan the buffered schedule so good and
  // exceptional rides are found beyond wavesAt(40)'s short buffer window.
  for (const wave of field.schedule()) {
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
        rec.lastCaughtHeld = state.riding?.caughtHeld === true;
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
    // riding frame is one frame before the exit fires. caughtHeld is the
    // designed whitewater gentle end: once the 3 s catch grace has completed
    // the sticky flag stays set while the board is behind the front, and the
    // ride ends when the foam at the rider falls under whitewaterSpentFoam
    // (e.g. naive-player-16: caughtHeld true, foam 0.125 -> 0.12, exit
    // whitewater-end 0.33 s past breakEnd with caughtTime 0).
    const nearBreakEnd = Math.abs(r.exitT - r.wave.breakEnd) <= 1.0;
    const designedEnd =
      r.lastCaught > 1.5 ||
      r.lastCaughtHeld === true ||
      r.lastLostFace > 0.8 ||
      r.lastShoulderPos > 0.85;
    assert.ok(
      !nearBreakEnd || designedEnd,
      `ride ended at peel completion with no designed-end evidence ` +
      `(exit ${r.exitT?.toFixed(2)} vs breakEnd ${r.wave.breakEnd.toFixed(2)}, ` +
      `caught ${r.lastCaught?.toFixed(2) ?? "?"}, held ${r.lastCaughtHeld}, ` +
      `lostFace ${r.lastLostFace?.toFixed(2) ?? "?"}, ` +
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
  // Scan the buffered schedule: with the realistic 30-55 s lull a good wave
  // is not guaranteed inside wavesAt(40)'s short buffer window.
  for (const wave of field.schedule()) {
    if (wave.quality !== "good" && wave.quality !== "exceptional") continue;
    // Only auditable closeouts: the whitewater must still be inside the
    // visible band when the wall closes (waves whose crest already crossed
    // the shoreward fade before closeEnd close out off-screen).
    if (waveCrestZ(wave, wave.closeEnd) > WAVE_VISIBILITY.shoreEdge - WAVE_VISIBILITY.fadeWidth) {
      continue;
    }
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
  const shoreEnd = waveShoreFadeEnd(wave);
  let prevH = null;
  let maxJump = 0;
  for (let t = wave.closeEnd; t < wave.endTime; t += DT) {
    const cz = waveCrestZ(wave, t);
    if (cz > shoreEnd + 5) break;
    const h = sampleWave(wave, fx, cz, t).height;
    if (prevH !== null) maxJump = Math.max(maxJump, Math.abs(h - prevH));
    prevH = h;
  }
  assert.ok(maxJump <= 0.05, `height jumped ${maxJump.toFixed(3)} per frame across the band edge`);
  // And the sample is exactly zero at the wave's own fade end, where the
  // field culls it (the per-wave closeout extension can push the edge past
  // the global shoreEdge; the cull and the zero coincide either way).
  const czEdge = shoreEnd;
  const tEdge = wave.arrival + czEdge / (0.45 * wave.period);
  assert.equal(sampleWave(wave, fx, czEdge, tEdge).height, 0);
});

test("per-wave shoreward fade: closeout whitewater runs >= 5 boards past closeEnd at ANY crestZ (CPU + GLSL)", () => {
  // A wave that closes out with its crest far beyond the global shoreEdge
  // (crestZ at closeEnd ~103 m): the old fixed 80 m edge truncated its
  // whitewater to zero length. The extension must give a full 5-board run
  // plus a gradual 20 m decay, with CPU/GLSL parity through the fade.
  const w = createWave({
    id: "fade-ext-wave", seed: "fade-ext", arrival: 100, height: 1.4, period: 11,
    peelAngle: 50, peelSpeed: 1.2, steepness: 0.7, shoulderLength: 40,
    consistency: 0.9, peakX: 10, peelDir: -1, quality: "good",
    setIndex: 0, indexInSet: 1, setSize: 4,
  });
  const run = WAVE_VISIBILITY.closeoutRunBoards * WAVE_VISIBILITY.boardLength;
  const closeEndCrestZ = waveCrestZ(w, w.closeEnd);
  assert.ok(closeEndCrestZ > WAVE_VISIBILITY.shoreEdge, "fixture must close out beyond the global edge");
  const fx = w.peakX + w.peelDir * (w.shoulderLength - 1);
  // Full-visibility run through the guaranteed span after closeEnd.
  for (const extra of [0, run / 2, run]) {
    const z = closeEndCrestZ + extra;
    const t = w.arrival + z / waveSpeed(w);
    const foam = sampleWave(w, fx, z + 2, t).foam;
    assert.ok(
      foam >= 0.02,
      `whitewater foam ${foam.toFixed(3)} < 0.02 at closeEnd + ${(extra / BOARD_DIMS.length).toFixed(1)} boards`,
    );
  }
  // Exactly zero at (and beyond) the wave's own fade end.
  const end = waveShoreFadeEnd(w);
  const tEnd = w.arrival + end / waveSpeed(w);
  assert.equal(sampleWave(w, fx, end, tEnd).height, 0);
  assert.equal(sampleWave(w, fx, end + 5, tEnd + 1).height, 0);
  assert.equal(sampleWave(w, fx, end, tEnd).foam, 0);
  // CPU/GLSL parity through the extended fade band.
  const packed = packWaves([w]);
  const core = [], peel = [], misc = [];
  for (let i = 0; i < MAX_WAVES; i++) {
    const o = i * 4;
    core.push({ x: packed.core[o], y: packed.core[o + 1], z: packed.core[o + 2], w: packed.core[o + 3] });
    peel.push({ x: packed.peel[o], y: packed.peel[o + 1], z: packed.peel[o + 2], w: packed.peel[o + 3] });
    misc.push({ x: packed.misc[o], y: packed.misc[o + 1], z: packed.misc[o + 2], w: packed.misc[o + 3] });
  }
  const gpu = compileGlsl(waveFieldGlsl() + "\n" + seaHeightGlsl(), { core, peel, misc, count: packed.count });
  for (const extra of [0, run, run + 5, run + 10, run + 15, run + WAVE_VISIBILITY.fadeWidth]) {
    const z = closeEndCrestZ + extra;
    const t = w.arrival + z / waveSpeed(w);
    const cpu = sampleWave(w, fx, z + 2, t);
    const g = gpu.sampleFieldGlsl({ x: fx, y: z + 2 }, t);
    assert.ok(
      Math.abs(cpu.height - g.x) <= 1e-4 * (1 + Math.abs(cpu.height)),
      `height parity at closeEnd + ${extra.toFixed(1)} m (cpu ${cpu.height.toFixed(5)} vs glsl ${g.x.toFixed(5)})`,
    );
    assert.ok(Math.abs(cpu.foam - g.z) <= 1e-5, `foam parity at closeEnd + ${extra.toFixed(1)} m`);
  }
  // Gradual decay through the fade: no single frame drops the foam visibly.
  let prevFoam = null;
  let maxJump = 0;
  for (let t = w.closeEnd; t <= tEnd + DT; t += DT) {
    const z = waveCrestZ(w, t);
    if (z > end) break;
    const foam = sampleWave(w, fx, z + 2, t).foam;
    if (prevFoam !== null) maxJump = Math.max(maxJump, Math.abs(foam - prevFoam));
    prevFoam = foam;
  }
  assert.ok(maxJump <= 0.02, `extended-fade foam jumped ${maxJump.toFixed(3)} in one frame`);
});

test("WAVE_VISIBILITY.boardLength mirrors BOARD_DIMS.length (no drift)", () => {
  assert.equal(WAVE_VISIBILITY.boardLength, BOARD_DIMS.length);
});

test("multi-seed audit: every good/exceptional closeout runs >= 5 boards with gradual decay (incl default seed 'inwave')", () => {
  const SEEDS = [
    "inwave", "naive-player", "seed-3", "seed-7", "seed-11", "seed-19",
    "seed-23", "seed-42", "seed-97", "surf-day", "reef-check", "wyatt",
  ];
  const WINDOW_T = 600;
  const MAX_WAVES_PER_SEED = 6;
  let checked = 0;
  let minBoards = Infinity;
  for (const seed of SEEDS) {
    const field = new WaveField(P, seed);
    let perSeed = 0;
    for (const wave of field.waves) {
      if (wave.arrival > WINDOW_T || perSeed >= MAX_WAVES_PER_SEED) break;
      if (wave.quality !== "good" && wave.quality !== "exceptional") continue;
      perSeed++;
      checked++;
      const fx = wave.peakX + wave.peelDir * Math.max(2, wave.shoulderLength - 1);
      let t = wave.closeEnd;
      const startZ = waveCrestZ(wave, t);
      let prevFoam = null;
      let maxJump = 0;
      let zeroDist = null;
      while (t < wave.endTime + 1) {
        const foam = field.sample(fx, waveCrestZ(wave, t) + 2, t).foam;
        if (prevFoam !== null) maxJump = Math.max(maxJump, Math.abs(foam - prevFoam));
        prevFoam = foam;
        if (foam < 0.02) { zeroDist = waveCrestZ(wave, t) - startZ; break; }
        t += DT;
      }
      if (zeroDist === null) zeroDist = waveCrestZ(wave, t) - startZ;
      const boards = zeroDist / BOARD_DIMS.length;
      minBoards = Math.min(minBoards, boards);
      assert.ok(
        boards >= 5,
        `${seed}/${wave.id} (${wave.quality}): whitewater travelled only ${boards.toFixed(1)} boards after closeout`,
      );
      assert.ok(
        maxJump <= 0.02,
        `${seed}/${wave.id}: whitewater foam jumped ${maxJump.toFixed(3)} in one frame`,
      );
    }
  }
  assert.ok(checked >= 60, `audited only ${checked} closeouts across ${SEEDS.length} seeds`);
  assert.ok(minBoards >= 5, `worst closeout run ${minBoards.toFixed(2)} boards`);
});

// ---------------------------------------------------------------------------
// Truncation smoothing + cap-cull guard (Wyatt 2027-01-01)
// ---------------------------------------------------------------------------

function compileSingleWave(w, t) {
  const packed = packWaves([w]);
  const core = [];
  const peel = [];
  const misc = [];
  for (let i = 0; i < MAX_WAVES; i++) {
    const o = i * 4;
    core.push({ x: packed.core[o], y: packed.core[o + 1], z: packed.core[o + 2], w: packed.core[o + 3] });
    peel.push({ x: packed.peel[o], y: packed.peel[o + 1], z: packed.peel[o + 2], w: packed.peel[o + 3] });
    misc.push({ x: packed.misc[o], y: packed.misc[o + 1], z: packed.misc[o + 2], w: packed.misc[o + 3] });
  }
  return compileGlsl(waveFieldGlsl() + "\n" + seaHeightGlsl(), {
    core,
    peel,
    misc,
    count: packed.count,
  });
}

test("cross-crest truncation eases to zero — no 0.55-lambda geometry step (CPU + GLSL)", () => {
  const w = createWave({
    id: "trunc-wave", seed: "trunc", arrival: 100, height: 1.5, period: 9,
    peelAngle: 50, peelSpeed: 2, steepness: 0.7, shoulderLength: 40,
    consistency: 0.9, peakX: 0, peelDir: -1, quality: "good",
    setIndex: 0, indexInSet: 1, setSize: 4,
  });
  const c = waveSpeed(w);
  const lam = c * w.period;
  const t = w.arrival - 2;
  const cz = waveCrestZ(w, t);
  const hi = WAVE_SHAPE.truncRatio * lam;
  const lo = WAVE_SHAPE.truncFadeRatio * lam;
  assert.equal(waveTruncationFade(0, lam), 1);
  assert.equal(waveTruncationFade(lo, lam), 1);
  assert.equal(waveTruncationFade(hi, lam), 0);
  assert.ok(waveTruncationFade(0.5 * (lo + hi), lam) > 0);
  assert.ok(waveTruncationFade(0.5 * (lo + hi), lam) < 1);

  // Beyond the truncation distance the sample is exactly zero on both sides.
  assert.equal(sampleWave(w, 0, cz + hi + 0.01, t).height, 0);
  assert.equal(sampleWave(w, 0, cz - hi - 0.01, t).height, 0);

  // Sweep the fade band at one-frame travel resolution: nothing steps.
  let prev = null;
  const maxJump = { height: 0, foam: 0, face: 0, steepness: 0 };
  const frameStep = (c / 60) * 1.0;
  for (let dd = 0.35 * lam; dd <= 0.56 * lam; dd += frameStep) {
    const s = sampleWave(w, 0, cz + dd, t);
    if (prev) {
      maxJump.height = Math.max(maxJump.height, Math.abs(s.height - prev.height));
      maxJump.foam = Math.max(maxJump.foam, Math.abs(s.foam - prev.foam));
      maxJump.face = Math.max(maxJump.face, Math.abs(s.face - prev.face));
      maxJump.steepness = Math.max(maxJump.steepness, Math.abs(s.steepness - prev.steepness));
    }
    prev = s;
  }
  // Well inside the existing per-frame height bound (<= 0.05 m); the old
  // hard gate dropped ~0.109 m at this same boundary in a single frame.
  assert.ok(maxJump.height <= 0.02, `height jumped ${maxJump.height.toFixed(4)} m across truncation fade`);
  // S3 long-lived whitewater veil keeps ~2x more foam at this age (foamFade
  // 0.48 -> 0.96), so the same smooth spatial fade is ~2x larger in absolute
  // alpha (0.0017 -> 0.0036, ~7% relative per frame); the bound tracks the
  // foam amplitude (was 0.003 at the old half-strength veil).
  assert.ok(maxJump.foam <= 0.005, `foam jumped ${maxJump.foam.toFixed(4)} across truncation fade`);
  assert.ok(maxJump.face <= 0.005 && maxJump.steepness <= 0.005);
  // The old hard gate dropped ~0.1 m here in one frame; the smoothed tail is small.
  assert.ok(Math.abs(sampleWave(w, 0, cz + hi - 0.05, t).height) <= 0.005);

  // CPU/GPU parity through the fade band (and zero beyond).
  const gpu = compileSingleWave(w, t);
  for (const k of [0.2, 0.3, 0.35, 0.4, 0.45, 0.5, 0.53, 0.545, 0.55, 0.56]) {
    const z = cz + k * lam;
    const cpu = sampleWave(w, 0, z, t);
    const g = gpu.sampleFieldGlsl({ x: 0, y: z }, t);
    assert.ok(Math.abs(cpu.height - g.x) <= 1e-4 * (1 + Math.abs(cpu.height)), `height parity k=${k}`);
    assert.ok(Math.abs(cpu.foam - g.z) <= 1e-5, `foam parity k=${k}`);
    assert.ok(Math.abs(cpu.face - g.w) <= 1e-5, `face parity k=${k}`);
    assert.ok(Math.abs(cpu.steepness - g.y) <= 1e-5, `steepness parity k=${k}`);
  }
});

test("wave lifecycle onset eases face/steepness in — no first-frame geometry pop", () => {
  const w = createWave({
    id: "onset-wave", seed: "onset", arrival: 100, height: 1.4, period: 11,
    peelAngle: 50, peelSpeed: 1.2, steepness: 0.7, shoulderLength: 40,
    consistency: 0.9, peakX: 0, peelDir: -1, quality: "good",
    setIndex: 0, indexInSet: 1, setSize: 4,
  });
  const start = waveStartTime(w);
  let prev = null;
  const maxJump = { height: 0, face: 0, steepness: 0, foam: 0 };
  for (let i = 0; i < 180; i++) {
    const t = start + i / 60;
    const crestZ = waveCrestZ(w, t);
    const s = sampleWave(w, w.peakX - 5, crestZ, t);
    if (prev) {
      maxJump.height = Math.max(maxJump.height, Math.abs(s.height - prev.height));
      maxJump.face = Math.max(maxJump.face, Math.abs(s.face - prev.face));
      maxJump.steepness = Math.max(maxJump.steepness, Math.abs(s.steepness - prev.steepness));
      maxJump.foam = Math.max(maxJump.foam, Math.abs(s.foam - prev.foam));
    }
    prev = s;
  }
  assert.ok(maxJump.height <= 0.02, `onset height jumped ${maxJump.height.toFixed(4)}`);
  assert.ok(maxJump.face <= 0.01, `onset face jumped ${maxJump.face.toFixed(4)}`);
  assert.ok(maxJump.steepness <= 0.01, `onset steepness jumped ${maxJump.steepness.toFixed(4)}`);
  assert.ok(maxJump.foam <= 0.005, `onset foam jumped ${maxJump.foam.toFixed(4)}`);
});

test("MAX_ACTIVE_WAVES cap guard fades waves individually — no abrupt cull, ridden wall kept", () => {
  // Dense schedule so candidate count exceeds the 8-wave GPU cap.
  const dense = { ...P, periodS: 5, wavesPerSetMin: 8, wavesPerSetMax: 8, waveGapMin: 2, waveGapMax: 3, lullMin: 2, lullMax: 3 };
  const field = new WaveField(dense, "dense-cap");
  let prev = null;
  let maxWeightStep = 0;
  let reentryWeight = 0;
  const seen = new Set();
  let capFaded = false;
  const maxLeaveContribution = { height: 0, foam: 0, face: 0 };
  for (let i = 0; i < 60 * 50; i++) {
    const t = 20 + i / 60;
    const active = field.activeWavesAt(t);
    assert.ok(active.length <= MAX_ACTIVE_WAVES, `${active.length} active waves over cap`);
    const map = new Map(active.map((w) => [w.id, { w, f: w.capFade ?? 1 }]));
    if (prev) {
      for (const [id, o] of map) {
        const p = prev.get(id);
        if (p) maxWeightStep = Math.max(maxWeightStep, Math.abs(o.f - p.f));
        else if (seen.has(id)) reentryWeight = Math.max(reentryWeight, o.f);
      }
      for (const [id, p] of prev) {
        if (map.has(id)) continue;
        // A wave can drop out naturally at its band/lifecycle edge (already
        // zero contribution), or under cap pressure after fading to zero.
        if (p.f > 0.02) {
          const cz = waveCrestZ(p.w, t - 1 / 60);
          const s = sampleWave(p.w, p.w.peakX, cz, t - 1 / 60);
          maxLeaveContribution.height = Math.max(maxLeaveContribution.height, Math.abs(s.height));
          maxLeaveContribution.foam = Math.max(maxLeaveContribution.foam, s.foam);
          maxLeaveContribution.face = Math.max(maxLeaveContribution.face, s.face);
        }
      }
    }
    for (const id of map.keys()) seen.add(id);
    for (const o of map.values()) if (o.f < 0.999) capFaded = true;
    prev = map;
  }
  assert.ok(capFaded, "dense schedule never exercised the cap fade path");
  const fadeStep = 1 / 60 / WAVE_CAP.fadeOutSeconds + 1e-6;
  assert.ok(maxWeightStep <= fadeStep + 0.002, `cap weight stepped ${maxWeightStep.toFixed(4)} in one frame`);
  assert.ok(reentryWeight <= 0.01, `culled wave re-entered at weight ${reentryWeight.toFixed(3)}`);
  assert.ok(
    maxLeaveContribution.height <= 0.01 &&
      maxLeaveContribution.foam <= 0.01 &&
      maxLeaveContribution.face <= 0.01,
    `a visible wave popped on leave (h ${maxLeaveContribution.height.toFixed(3)}, ` +
      `foam ${maxLeaveContribution.foam.toFixed(3)}, face ${maxLeaveContribution.face.toFixed(3)})`,
  );

  // The fresh wall nearest the lineup (where the rider is) keeps full weight
  // through the overflow, and an explicitly pinned ridden wave never drops.
  let wallFrames = 0;
  const probe = new WaveField(dense, "dense-cap");
  for (let i = 0; i < 60 * 30; i++) {
    const t = 20 + i / 60;
    const active = probe.activeWavesAt(t).filter((w) => t < w.closeEnd);
    if (!active.length) continue;
    const near = [...active].sort(
      (a, b) => Math.abs(waveCrestZ(a, t)) - Math.abs(waveCrestZ(b, t)),
    )[0];
    if (Math.abs(waveCrestZ(near, t)) >= 30) continue;
    wallFrames++;
    assert.equal(near.capFade ?? 1, 1, `near-lineup wall faded under cap at t=${t.toFixed(2)}`);
  }
  assert.ok(wallFrames > 60, `only ${wallFrames} near-lineup wall frames surveyed`);

  const pinnedField = new WaveField(dense, "dense-cap");
  const t0 = 25;
  const candidates = pinnedField.activeWavesAt(t0);
  const target = candidates.find((w) => t0 < w.closeEnd) ?? candidates[0];
  pinnedField.protectWave(target.id);
  let listed = 0;
  let checked = 0;
  // Pinned wave must stay listed while inside the visible band; past
  // shoreEdge its visibility is 0 by design (closeout lane owns extension).
  for (let t = t0 + 1 / 60; t < target.endTime && waveCrestZ(target, t) <= 80; t += 1 / 60) {
    const w = pinnedField.activeWavesAt(t).find((x) => x.id === target.id);
    checked++;
    if (w) {
      listed++;
      assert.equal(w.capFade ?? 1, 1, `pinned ridden wave faded at t=${t.toFixed(2)}`);
    }
  }
  assert.ok(checked > 60, "pinned wave window too short");
  assert.equal(listed, checked, "pinned ridden wave was culled mid-life");
});
