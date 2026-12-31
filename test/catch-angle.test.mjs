// Catch angle balance (fixed right-hander).
//
// On a fixed right-hander the open shoulder lies to the rider's right of
// straight-to-shore (positive takeoff angle, along the peel) and the peak /
// closeout lies to the left (negative angle, against the peel). The open
// shoulder is the natural takeoff line; the peak side stays possible but has
// to be harder. These tests quantify catch success across takeoff angle and
// trigger timing offset, before and after the catch-window tuning, and pin the
// wave-relative (mirrors for a left-hander) hidden margins.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  buildDragFrame,
  idleFrame,
  MIN_REFERENCE_PX,
  REFERENCE_FRACTION,
} from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { createWave, waveCrestZ, waveStartTime } from "../src/wave.ts";
import { GLANCE } from "../src/glance.ts";
import { evaluateCatchGates } from "../src/catch-window.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
/** Default pull trigger (s): the wave crest reaches the lineup at 20 s. */
const DEFAULT_TRIGGER = 14;
const REF = Math.max(MIN_REFERENCE_PX, VIEW * REFERENCE_FRACTION);
const idle = () => idleFrame();
const down = (dx = 0) => buildDragFrame(true, dx, 200, 180, VIEW);
const hold = (dx) => buildDragFrame(true, dx, 0, 180, VIEW);

const ANGLES = [-0.7, -0.5, -0.35, 0, 0.35, 0.5, 0.7];
const OFFSETS = [];
for (let o = -3; o <= 1.0001; o += 0.25) OFFSETS.push(Number(o.toFixed(2)));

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

function inverseSmoothstep(x) {
  const g = Math.min(1, Math.max(0, x));
  return 0.5 - Math.sin(Math.asin(1 - 2 * g) / 3);
}

/** Horizontal drag offset (px) that commits the requested takeoff angle. */
function dragForAngle(angle, maxAngle = P.chaseAngleMax) {
  const amount = Math.min(1, Math.abs(angle) / Math.max(1e-6, maxAngle));
  if (amount <= 0) return 0;
  const k = inverseSmoothstep(amount);
  const norm = GLANCE.deadZone + k * (GLANCE.fullOffset - GLANCE.deadZone);
  return Math.sign(angle) * norm * REF;
}

/**
 * Full sitting sequence: idle -> pull down (with the angled line held) ->
 * lie-down/kick -> hands-free automatic chase. Returns whether takeoff fired
 * inside the chase and the takeoff time.
 */
function runCatch({ angle, offset = 0, wave = makeWave(), params = P, until = 40 }) {
  const field = makeField(wave);
  const dx = dragForAngle(angle, params.chaseAngleMax);
  let state = createSurfer();
  let t = 0;
  let phase = "wait";
  let caught = false;
  let takeoffTime = -1;
  let chaseStarted = false;
  for (let i = 0; i < 60 * until; i++) {
    let frame = idle();
    if (phase === "wait" && t >= DEFAULT_TRIGGER + offset && state.mode === "LINEUP") {
      phase = "turn";
    }
    if (phase === "turn") {
      if (state.mode === "TURNING" || state.mode === "LINEUP") frame = down(dx);
      else phase = "chase";
    }
    if (phase === "chase" && (state.mode === "LIE_DOWN" || state.mode === "CHASE")) {
      if (state.mode === "CHASE") chaseStarted = true;
      frame = angle !== 0 ? hold(dx) : idle();
    }
    const res = stepSurfer(state, frame, DT, t, field, params);
    state = res.state;
    if (state.mode === "TAKEOFF" && !caught) {
      caught = true;
      takeoffTime = t;
    }
    if (state.mode === "RIDING") break;
    // Chase timed out and the automatic paddle-back settled back in LINEUP.
    if (chaseStarted && state.mode === "LINEUP") break;
    t += DT;
  }
  return { caught, takeoffTime };
}

const gridCache = new Map();

/** Catch success grid: rates per angle across the timing offsets + default times. */
function measureGrid(waveOverrides = {}) {
  const key = JSON.stringify(waveOverrides);
  if (gridCache.has(key)) return gridCache.get(key);
  const wave = makeWave(waveOverrides);
  const rates = {};
  const defaultTime = {};
  for (const angle of ANGLES) {
    let caught = 0;
    for (const offset of OFFSETS) {
      const r = runCatch({ angle, offset, wave });
      if (r.caught) caught++;
      if (offset === 0) defaultTime[angle] = r.caught ? r.takeoffTime : -1;
    }
    rates[angle] = caught / OFFSETS.length;
  }
  const out = { rates, defaultTime, wave };
  gridCache.set(key, out);
  return out;
}

test("catch angle balance: open shoulder is the natural line, peak side is harder", () => {
  const { rates } = measureGrid();
  const right = rates[0.7];
  const straight = rates[0];
  const left = rates[-0.7];
  assert.ok(right >= 0.9, `shoulder (+0.7) catch rate ${right.toFixed(2)} (want >= 0.90)`);
  assert.ok(right >= straight, `shoulder ${right.toFixed(2)} should not trail straight ${straight.toFixed(2)}`);
  assert.ok(
    right - left >= 0.35,
    `shoulder ${right.toFixed(2)} vs peak ${left.toFixed(2)}: gap ${(right - left).toFixed(2)} (want >= 0.35)`,
  );
  assert.ok(
    straight - left >= 0.2,
    `peak ${left.toFixed(2)} should sit well below straight ${straight.toFixed(2)}`,
  );
  assert.ok(left >= 0.3, `peak side must stay possible: rate ${left.toFixed(2)} (want >= 0.30)`);
});

test("catch angle balance: shoulder takeoff is faster, peak takeoff stays possible at default timing", () => {
  const { defaultTime } = measureGrid();
  const right = defaultTime[0.7];
  const straight = defaultTime[0];
  const left = defaultTime[-0.7];
  assert.ok(right > 0 && straight > 0 && left > 0, `all three lines catch at default timing (${right}, ${straight}, ${left})`);
  assert.ok(right <= straight - 0.1, `shoulder takeoff ${right.toFixed(2)} should beat straight ${straight.toFixed(2)} by >= 0.10s`);
  assert.ok(right <= left - 0.1, `shoulder takeoff ${right.toFixed(2)} should beat peak ${left.toFixed(2)} by >= 0.10s`);
  assert.ok(left <= straight + 0.15, `peak takeoff ${left.toFixed(2)} should stay near straight ${straight.toFixed(2)}`);
});

test("catch angle balance mirrors for a left-hander (wave-relative, not hardcoded)", () => {
  const { rates, defaultTime } = measureGrid({ id: "fixed-left", peelDir: 1, peakX: -10 });
  // Left-hander: the shoulder is now the negative (left) takeoff angle.
  const shoulder = rates[-0.7];
  const peak = rates[0.7];
  assert.ok(shoulder >= 0.9, `left-hander shoulder (-0.7) rate ${shoulder.toFixed(2)} (want >= 0.90)`);
  assert.ok(
    shoulder - peak >= 0.35,
    `left-hander shoulder ${shoulder.toFixed(2)} vs peak ${peak.toFixed(2)} gap ${(shoulder - peak).toFixed(2)} (want >= 0.35)`,
  );
  assert.ok(peak >= 0.3, `left-hander peak side stays possible: rate ${peak.toFixed(2)}`);
  assert.ok(defaultTime[0.7] > 0, "left-hander peak line still catches at default timing");
  assert.ok(
    defaultTime[-0.7] <= defaultTime[0.7] - 0.1,
    `left-hander shoulder takeoff ${defaultTime[-0.7].toFixed(2)} should beat peak ${defaultTime[0.7].toFixed(2)} by >= 0.10s`,
  );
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
