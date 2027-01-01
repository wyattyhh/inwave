// Catch angle balance (fixed right-hander, automatic board-profile takeoff).
//
// On a fixed right-hander the open shoulder lies to the rider's right of
// straight-to-shore (positive takeoff angle, along the peel) and the peak /
// closeout lies to the left (negative angle, against the peel). The open
// shoulder is the natural line and the board profile auto-applies it (15 deg
// for the funboard reef, capped at 30 deg); swipe only looks back. These tests
// quantify the gates/probability across takeoff angle directly, verify the
// left-hander mirrors wave-relative, and audit the deterministic feasible
// catch window in milliseconds for the auto-applied profile line.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import {
  BOARD_PROFILES,
  createSurfer,
  recommendedTakeoffAngle,
  stepSurfer,
  setOutcomeOverride,
} from "../src/surfer.ts";
import { createWave, waveCrestZ, waveStartTime } from "../src/wave.ts";
import { catchProbability, evaluateCatchGates } from "../src/catch-window.ts";

const VIEW = 320;
const DT = 1 / 60;
// Audit lines at +/-0.7 rad stay reachable through the tunable reference
// cap (default is now 30 deg = 0.5236 rad for the 7'8 funboard); this keeps
// the catch-window physics pins comparable across the cap change.
const P = { ...DEFAULT_PARAMS, chaseAngleMax: 0.7 };
/**
 * Default pull trigger (s): the wave crest reaches the lineup at 20 s. The
 * full manual flow (0.8 s hold anticipation -> pivot -> auto-lie READY ->
 * forward drag) takes ~5.4 s before the chase starts, so the trigger sits
 * ~5.8 s ahead of the crest and offset 0 lands inside the shoulder / straight
 * windows.
 */
// The 0.8 s hold commits on the exact threshold frame (no one-frame lag), so
// the pull trigger is shifted one frame to keep the same catch phase.
const DEFAULT_TRIGGER = 14.2 + DT - 1e-6;
const idle = () => idleFrame();
const down = (dx = 0) => buildDragFrame(true, dx, 200, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
const hold = (dx) => buildDragFrame(true, dx, 0, 180, VIEW);

const ANGLES = [-0.7, -0.5, -0.35, 0, 0.35, 0.5, 0.7];
// Grid across the feasible catch window, where the shoulder line opens
// earlier than straight and the peak line stays narrower.
const OFFSETS = [];
for (let o = -9; o <= 0.2501; o += 0.25) OFFSETS.push(Number(o.toFixed(2)));

/** Fixed right-hander: peelDir -1 peels toward -x (the rider's right). */
function makeWave(overrides = {}) {
  return createWave({
    id: "fixed-right",
    seed: "test",
    arrival: 20,
    height: 1.4,
    period: 9,
    peelAngle: 55,
    peelSpeed: 0.5,
    steepness: 0.8,
    shoulderLength: 50,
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

function makeField(wave) {
  // Mirrors the real field's visible band.
  return {
    activeWavesAt: (t) =>
      t >= waveStartTime(wave) && t <= wave.endTime && waveCrestZ(wave, t) <= 30 ? [wave] : [],
  };
}

/**
 * Full hold-based sequence: idle -> held pull-back (sit-up -> pivot commit)
 * -> READY -> forward drag starts the lie-down/kick -> hands-free chase on
 * the automatic board-profile line. Returns whether takeoff fired inside the
 * chase, the takeoff time, and the chase angle the board used.
 */
function runCatch({ offset = 0, wave = makeWave(), params = P, until = 46, lookBack = null } = {}) {
  const field = makeField(wave);
  let state = createSurfer();
  let t = 0;
  let phase = "wait";
  let caught = false;
  let takeoffTime = -1;
  let chaseStarted = false;
  let chaseAngle = 0;
  for (let i = 0; i < 60 * until; i++) {
    let frame = idle();
    if (phase === "wait" && t >= DEFAULT_TRIGGER + offset && state.mode === "LINEUP") {
      phase = "pull";
    }
    if (phase === "pull") {
      if (state.mode === "LINEUP" || state.mode === "SITTING" || state.mode === "TURNING") frame = down(0);
      else phase = "chase";
    }
    if (phase === "chase") {
      if (state.mode === "READY") frame = up();
      else if (state.mode === "LIE_DOWN" || state.mode === "CHASE") {
        if (state.mode === "CHASE") chaseStarted = true;
        // Optional look-back swipe: must not change the board line.
        frame = lookBack !== null ? buildDragFrame(true, lookBack, 0, 180, VIEW) : idle();
      }
    }
    const res = stepSurfer(state, frame, DT, t, field, params);
    state = res.state;
    if ((state.mode === "LIE_DOWN" || state.mode === "CHASE") && state.chaseAngle !== 0) {
      chaseAngle = state.chaseAngle;
    }
    if (state.mode === "TAKEOFF" && !caught) {
      caught = true;
      takeoffTime = t;
    }
    if (state.mode === "RIDING") break;
    // Chase timed out and settled back prone in place.
    if (chaseStarted && state.mode === "LINEUP") break;
    t += DT;
  }
  return { caught, takeoffTime, chaseAngle };
}

test("BOARD_PROFILES: funboard reef recommends 15 deg toward the wave side, capped at 30 deg", () => {
  const profile = BOARD_PROFILES.funboard.reef;
  assert.equal(profile.recommendedTakeoffAngleDeg, 15);
  assert.equal(profile.maxTakeoffAngleDeg, 30);
  const right = recommendedTakeoffAngle(P.peelDir, P); // peelDir -1 right-hander
  const left = recommendedTakeoffAngle(1, P); // left-hander mirror
  assert.ok(Math.abs(right - (15 * Math.PI) / 180) < 1e-9, `right-hander angle ${right}`);
  assert.ok(Math.abs(left + (15 * Math.PI) / 180) < 1e-9, `left-hander mirrors ${left}`);
  // Live tune can tighten the cap below the profile recommendation.
  const tight = recommendedTakeoffAngle(P.peelDir, { ...P, chaseAngleMax: 0.1 });
  assert.ok(Math.abs(tight) <= 0.1 + 1e-9, `tighter tune cap respected ${tight}`);
  const wide = recommendedTakeoffAngle(P.peelDir, { ...P, chaseAngleMax: 1.5 });
  assert.ok(Math.abs(wide) <= (30 * Math.PI) / 180 + 1e-9, `profile cap still wins ${wide}`);
});

test("catch angle balance: open shoulder is the natural line, peak side is harder", () => {
  const wave = makeWave();
  const sample = { face: 0.45, foam: 0.05, broken: 0.1 };
  const at = (angle, w = wave) =>
    catchProbability(w, sample, { x: 0, z: 0, yaw: Math.PI + angle, speed: 3 }, P);
  const right = at(0.7);
  const straight = at(0);
  const left = at(-0.7);
  assert.ok(right >= straight && straight > left, `shoulder ${right.toFixed(2)} >= straight ${straight.toFixed(2)} > peak ${left.toFixed(2)}`);
  assert.ok(right - left >= 0.1, `shoulder vs peak probability gap ${(right - left).toFixed(2)}`);
  assert.ok(left >= 0.3, `peak side stays possible: p ${left.toFixed(2)}`);
  // Probabilistic outcomes: no angle is certain, none is hopeless.
  assert.ok(right < 0.99 && left > 0.02, "success stays probabilistic on every line");
});

test("catch angle balance mirrors for a left-hander (wave-relative, not hardcoded)", () => {
  const wave = makeWave({ id: "fixed-left", peelDir: 1, peakX: -10 });
  const sample = { face: 0.45, foam: 0.05, broken: 0.1 };
  const at = (angle) =>
    catchProbability(wave, sample, { x: 0, z: 0, yaw: Math.PI + angle, speed: 3 }, P);
  // Left-hander: the shoulder is now the negative (left) takeoff angle.
  const shoulder = at(-0.7);
  const straight = at(0);
  const peak = at(0.7);
  assert.ok(shoulder >= straight && straight > peak, `left shoulder ${shoulder.toFixed(2)} > peak ${peak.toFixed(2)}`);
  assert.ok(shoulder - peak >= 0.1, `left-hander shoulder vs peak gap ${(shoulder - peak).toFixed(2)}`);
  assert.ok(peak >= 0.3, `left-hander peak side stays possible: p ${peak.toFixed(2)}`);
  // Gameplay applies the mirrored auto line on the left-hander too.
  const r = runCatch({ wave: makeWave({ id: "fixed-left", peelDir: 1, peakX: -10 }) });
  assert.ok(r.caught, "left-hander auto profile line catches");
  assert.ok(Math.abs(r.chaseAngle - recommendedTakeoffAngle(1, P)) < 1e-6,
    `left-hander board line mirrors (${r.chaseAngle})`);
});

test("auto profile chase catches at default timing right- and left-handed; look-back swipe does not change the line", () => {
  for (const [name, wave, expected] of [
    ["right", makeWave(), recommendedTakeoffAngle(-1, P)],
    ["left", makeWave({ id: "fixed-left", peelDir: 1, peakX: -10 }), recommendedTakeoffAngle(1, P)],
  ]) {
    for (const lookBack of [null, -160, 160]) {
      const r = runCatch({ wave, lookBack });
      assert.ok(r.caught, `${name} lookBack=${lookBack}: caught at default timing`);
      assert.ok(Math.abs(r.chaseAngle - expected) < 1e-6,
        `${name} lookBack=${lookBack}: board line stays ${expected.toFixed(3)}, got ${r.chaseAngle.toFixed(3)}`);
    }
  }
});

test("catch gates carry the takeoff line in hidden margins, not a meter", () => {
  const wave = makeWave();
  const sample = { face: 0.45, foam: 0.05, broken: 0.1 };
  const player = (yaw) => ({ x: 0, z: 0, yaw, speed: 3 });
  const right = evaluateCatchGates(player(Math.PI + 0.6), wave, sample, P);
  const left = evaluateCatchGates(player(Math.PI - 0.6), wave, sample, P);
  for (const [name, g] of [["shoulder", right], ["peak", left]]) {
    assert.ok(g.faceZone && g.heading && g.speed, `${name} angled line stays inside the window`);
    assert.ok(g.faceMargin >= 0 && g.faceMargin <= 1, `${name} face margin normalised`);
    assert.ok(g.headingMargin >= 0 && g.headingMargin <= 1, `${name} heading margin normalised`);
  }
  assert.ok(
    right.headingMargin > left.headingMargin,
    `shoulder heading margin ${right.headingMargin.toFixed(3)} > peak ${left.headingMargin.toFixed(3)}`,
  );
  assert.ok(
    right.faceMargin > left.faceMargin,
    `shoulder face margin ${right.faceMargin.toFixed(3)} > peak ${left.faceMargin.toFixed(3)}`,
  );
});

// ---------------------------------------------------------------------------
// Timing-window audit: quality class x auto profile takeoff angle, in ms.
// Quality shapes are the midpoints of QUALITY_BANDS in src/wave.ts mapped onto
// DEFAULT_PARAMS, on the same physically catchable peel geometry as makeWave()
// so the audit isolates the catch gates (not peak placement or peel speed).
// ---------------------------------------------------------------------------
const QUALITY_SHAPE = {
  closeout: { peelAngle: 8.1, steepness: 0.86, consistency: 0.625 },
  weak: { peelAngle: 24.5, steepness: 0.44, consistency: 0.53 },
  average: { peelAngle: 35.0, steepness: 0.60, consistency: 0.65 },
  good: { peelAngle: 49.9, steepness: 0.68, consistency: 0.775 },
  exceptional: { peelAngle: 58.5, steepness: 0.72, consistency: 0.90 },
};

function qualityShapeWave(quality) {
  return makeWave({ id: `quality-${quality}`, quality, ...QUALITY_SHAPE[quality] });
}

const AUDIT_OFFSETS = [];
for (let o = -11; o <= 2.0001; o += 1 / 60) AUDIT_OFFSETS.push(Number(o.toFixed(4)));

/** Catchable trigger window in ms, plus its too-early / too-late boundaries.
 * The deterministic envelope is measured with outcome sampling forced to
 * success so the pins describe when a catch is possible, not how lucky. */
function measureWindow(wave, lookBack = null) {
  setOutcomeOverride(() => "ride");
  let lo = null;
  let hi = null;
  let count = 0;
  for (const offset of AUDIT_OFFSETS) {
    if (runCatch({ offset, wave, lookBack }).caught) {
      if (lo === null) lo = offset;
      hi = offset;
      count++;
    }
  }
  setOutcomeOverride(null);
  return {
    lo,
    hi,
    contiguous: count === 0 || count === Math.round((hi - lo) * 60) + 1,
    ms: count === 0 ? 0 : Math.round((hi - lo) * 1000 + 1000 / 60),
  };
}

test("catch angle balance: contiguous timing windows and too-early/too-late boundaries (ms)", () => {
  const w = makeWave();
  const right = measureWindow(w);
  const rightLookLeft = measureWindow(w, -160);
  const rightLookRight = measureWindow(w, 160);
  const left = measureWindow(makeWave({ id: "fixed-left", peelDir: 1, peakX: -10 }));
  for (const [name, win] of [
    ["right", right],
    ["right look left", rightLookLeft],
    ["right look right", rightLookRight],
    ["left", left],
  ]) {
    assert.ok(win.contiguous, `${name}: catch window must be a single contiguous interval`);
    assert.ok(win.lo > AUDIT_OFFSETS[0], `${name}: too-early triggers must not catch`);
    assert.ok(win.hi < AUDIT_OFFSETS[AUDIT_OFFSETS.length - 1], `${name}: too-late triggers must not catch`);
    assert.ok(win.lo <= 0 && win.hi >= 0, `${name}: default timing sits inside the window`);
    assert.ok(win.ms >= 3000, `${name}: window is usable (${win.ms}ms)`);
  }
  // Look-back swipe does not widen, narrow or shift the catch window at all.
  assert.equal(rightLookLeft.ms, right.ms, "left look-back keeps the same catch window");
  assert.equal(rightLookRight.ms, right.ms, "right look-back keeps the same catch window");
  // Mirrored left-hander has the same wave-relative window (within a frame).
  assert.ok(Math.abs(left.ms - right.ms) <= 100, `mirrored window ${left.ms}ms vs ${right.ms}ms`);
});

/** Quantified catchable window (ms) per quality class on the auto profile line. */
const QUALITY_WINDOWS_MS = {
  closeout: 8067,
  weak: 9200,
  average: 8717,
  good: 8517,
  exceptional: 8450,
};

test("catch timing windows per quality class (ms)", () => {
  for (const [quality, expected] of Object.entries(QUALITY_WINDOWS_MS)) {
    const wave = qualityShapeWave(quality);
    const win = measureWindow(wave);
    assert.ok(win.contiguous, `${quality}: catch window must be contiguous`);
    assert.ok(Math.abs(win.ms - expected) <= 200, `${quality}: ${win.ms}ms vs pinned ${expected}ms (+/-200ms)`);
    assert.ok(win.lo <= 0 && win.hi >= 0, `${quality}: default timing catches at the auto profile line`);
    // Look-back swipe leaves the catch window unchanged at quality class too.
    const looked = measureWindow(wave, -160);
    assert.equal(looked.ms, win.ms, `${quality}: look-back does not shift the window`);
  }
});
