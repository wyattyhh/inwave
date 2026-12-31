// Catch angle balance (fixed right-hander).
//
// On a fixed right-hander the open shoulder lies to the rider's right of
// straight-to-shore (positive takeoff angle, along the peel) and the peak /
// closeout lies to the left (negative angle, against the peel). The open
// shoulder is the natural takeoff line; the peak side stays possible but has
// to be harder. These tests quantify catch success across takeoff angle and
// trigger timing offset under the owner's manual-chase control scheme and the
// probabilistic catch model (seeded outcome sampling), plus the deterministic
// feasible-window envelope in milliseconds (measured with sampling forced to
// success) before and after the catch-window tuning.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  buildDragFrame,
  idleFrame,
  MIN_REFERENCE_PX,
  REFERENCE_FRACTION,
} from "../src/input.ts";
import { createSurfer, stepSurfer, setOutcomeOverride } from "../src/surfer.ts";
import { createWave, waveCrestZ, waveStartTime } from "../src/wave.ts";
import { GLANCE } from "../src/glance.ts";
import { evaluateCatchGates } from "../src/catch-window.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
/**
 * Default pull trigger (s): the wave crest reaches the lineup at 20 s. The
 * full manual flow (hold -> pivot -> READY -> forward drag) takes ~5.5 s
 * before the chase starts, so the naive trigger sits ~7.5 s ahead of the
 * crest and offset 0 lands inside the shoulder / straight windows.
 */
const DEFAULT_TRIGGER = 12.5;
const REF = Math.max(MIN_REFERENCE_PX, VIEW * REFERENCE_FRACTION);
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
 * Full hold-based sequence: idle -> held pull-back (sit-up -> pivot commit)
 * -> READY -> forward drag starts the lie-down/kick -> chase with the angled
 * line held. Returns whether takeoff fired inside the chase and the takeoff
 * time.
 */
function runCatch({ angle, offset = 0, wave = makeWave(), params = P, until = 46 }) {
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
      phase = "pull";
    }
    if (phase === "pull") {
      if (state.mode === "LINEUP" || state.mode === "SITTING" || state.mode === "TURNING") frame = down(dx);
      else phase = "chase";
    }
    if (phase === "chase") {
      if (state.mode === "READY") frame = up();
      else if (state.mode === "LIE_DOWN" || state.mode === "CHASE") {
        if (state.mode === "CHASE") chaseStarted = true;
        frame = angle !== 0 ? hold(dx) : idle();
      }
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
    }
    rates[angle] = caught / OFFSETS.length;
    const atDefault = runCatch({ angle, offset: 0, wave });
    defaultTime[angle] = atDefault.caught ? atDefault.takeoffTime : -1;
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
  assert.ok(right >= 0.5, `shoulder (+0.7) catch rate ${right.toFixed(2)} (want >= 0.50)`);
  assert.ok(
    right - left >= 0.1,
    `shoulder ${right.toFixed(2)} vs peak ${left.toFixed(2)}: gap ${(right - left).toFixed(2)} (want >= 0.10)`,
  );
  assert.ok(
    straight - left >= 0.1,
    `peak ${left.toFixed(2)} should sit below straight ${straight.toFixed(2)}`,
  );
  assert.ok(left >= 0.3, `peak side must stay possible: rate ${left.toFixed(2)} (want >= 0.30)`);
  // Probabilistic outcomes: no angle is certain, none is hopeless.
  assert.ok(right < 0.95 && left > 0.05, "success stays probabilistic on every line");
});

test("catch angle balance: shoulder takeoff is faster, peak takeoff stays possible at default timing", () => {
  const { defaultTime } = measureGrid();
  const right = defaultTime[0.7];
  const straight = defaultTime[0];
  const left = defaultTime[-0.7];
  assert.ok(right > 0 && straight > 0 && left > 0, `all three lines catch at default timing (${right}, ${straight}, ${left})`);
  assert.ok(right <= straight, `shoulder takeoff ${right.toFixed(2)} should not trail straight ${straight.toFixed(2)}`);
  assert.ok(right <= left, `shoulder takeoff ${right.toFixed(2)} should not trail peak ${left.toFixed(2)}`);
  assert.ok(left <= straight + 0.15, `peak takeoff ${left.toFixed(2)} should stay near straight ${straight.toFixed(2)}`);
});

test("catch angle balance mirrors for a left-hander (wave-relative, not hardcoded)", () => {
  const { rates, defaultTime } = measureGrid({ id: "fixed-left", peelDir: 1, peakX: -10 });
  // Left-hander: the shoulder is now the negative (left) takeoff angle.
  const shoulder = rates[-0.7];
  const peak = rates[0.7];
  assert.ok(shoulder >= 0.5, `left-hander shoulder (-0.7) rate ${shoulder.toFixed(2)} (want >= 0.50)`);
  assert.ok(
    shoulder - peak >= 0.1,
    `left-hander shoulder ${shoulder.toFixed(2)} vs peak ${peak.toFixed(2)} gap ${(shoulder - peak).toFixed(2)} (want >= 0.10)`,
  );
  assert.ok(peak >= 0.3, `left-hander peak side stays possible: rate ${peak.toFixed(2)}`);
  assert.ok(defaultTime[-0.7] > 0, "left-hander shoulder line catches at default timing");
  if (defaultTime[0.7] > 0) {
    assert.ok(
      defaultTime[-0.7] <= defaultTime[0.7],
      `left-hander shoulder takeoff ${defaultTime[-0.7].toFixed(2)} should not trail peak ${defaultTime[0.7].toFixed(2)}`,
    );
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
// Timing-window audit: quality class x takeoff angle, in milliseconds.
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
const AUDIT_ANGLES = [-0.7, 0, 0.7];

/** Catchable trigger window in ms, plus its too-early / too-late boundaries.
 * The deterministic envelope is measured with outcome sampling forced to
 * success so the pins describe when a catch is possible, not how lucky. */
function measureWindow(wave, angle) {
  setOutcomeOverride(() => "ride");
  let lo = null;
  let hi = null;
  let count = 0;
  for (const offset of AUDIT_OFFSETS) {
    if (runCatch({ angle, offset, wave }).caught) {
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
  const windows = AUDIT_ANGLES.map((angle) => ({ angle, ...measureWindow(w, angle) }));
  for (const win of windows) {
    assert.ok(win.contiguous, `angle ${win.angle}: catch window must be a single contiguous interval`);
    assert.ok(win.lo > AUDIT_OFFSETS[0], `angle ${win.angle}: too-early triggers must not catch`);
    assert.ok(win.hi < AUDIT_OFFSETS[AUDIT_OFFSETS.length - 1], `angle ${win.angle}: too-late triggers must not catch`);
  }
  const peak = windows[0];
  const straight = windows[1];
  const shoulder = windows[2];
  assert.ok(
    shoulder.ms >= peak.ms + 1500,
    `shoulder window ${shoulder.ms}ms vs peak ${peak.ms}ms (want >= +1500ms)`,
  );
  assert.ok(
    shoulder.lo <= peak.lo - 1.5,
    `shoulder too-early boundary ${shoulder.lo.toFixed(2)}s vs peak ${peak.lo.toFixed(2)}s`,
  );
  assert.ok(
    shoulder.hi >= peak.hi,
    `shoulder too-late boundary ${shoulder.hi.toFixed(2)}s vs peak ${peak.hi.toFixed(2)}s`,
  );
  assert.ok(shoulder.lo <= 0 && shoulder.hi >= 0, "default timing sits inside the shoulder window");
  assert.ok(straight.lo <= 0 && straight.hi >= 0, "default timing sits inside the straight window");
});

/** Quantified catchable window (ms) at [-0.7, 0, +0.7] per quality class. */
const QUALITY_WINDOWS_MS = {
  closeout: { "-0.7": 6700, 0: 8000, "0.7": 8900 },
  weak: { "-0.7": 7600, 0: 9017, "0.7": 10100 },
  average: { "-0.7": 7117, 0: 8633, "0.7": 9583 },
  good: { "-0.7": 6967, 0: 8417, "0.7": 9367 },
  exceptional: { "-0.7": 6867, 0: 8317, "0.7": 9300 },
};

test("catch timing windows per quality class and angle (ms)", () => {
  for (const [quality, expected] of Object.entries(QUALITY_WINDOWS_MS)) {
    const wave = qualityShapeWave(quality);
    const wins = {};
    for (const angle of AUDIT_ANGLES) {
      const win = measureWindow(wave, angle);
      wins[angle] = win;
      assert.ok(win.contiguous, `${quality} angle ${angle}: catch window must be contiguous`);
      assert.ok(
        Math.abs(win.ms - expected[angle]) <= 200,
        `${quality} angle ${angle}: ${win.ms}ms vs pinned ${expected[angle]}ms (+/-200ms)`,
      );
    }
    const peak = wins[-0.7];
    const shoulder = wins[0.7];
    assert.ok(
      shoulder.ms >= peak.ms + 1500,
      `${quality}: shoulder ${shoulder.ms}ms vs peak ${peak.ms}ms (want >= +1500ms)`,
    );
    assert.ok(peak.ms > 0, `${quality}: peak side must stay possible`);
    assert.ok(shoulder.lo <= 0 && shoulder.hi >= 0, `${quality}: default timing catches on the shoulder`);
  }
});
