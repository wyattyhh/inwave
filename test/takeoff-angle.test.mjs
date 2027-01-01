// Analytic angled-takeoff system: board profile + forecast wave conditions ->
// recommended takeoff angle + cap, with horizontal swipe scaling inside the
// cap while the gaze still looks back diagonally over the same shoulder.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOARD_PROFILES,
  DEFAULT_BOARD_PROFILE,
  DEFAULT_PARAMS,
  forecastWaveCondition,
  matchTakeoffAngle,
  waveTakeoffSeverity,
  WAVE_TAKEOFF_RANGES,
} from "../src/params.ts";
import { buildDragFrame, idleFrame, referenceDistance } from "../src/input.ts";
import { createIntent, stepIntent } from "../src/intent.ts";
import { BOARD_PROFILES as SURFER_BOARD_PROFILES, createSurfer, recommendedTakeoffAngle, stepSurfer } from "../src/surfer.ts";
import { wrapAngle } from "../src/state-machine.ts";

const VIEW = 320;
const DT = 1 / 60;
const DEG = 180 / Math.PI;
const down = () => buildDragFrame(true, 0, 200, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
const sideways = (dx) => buildDragFrame(true, dx, 0, 180, VIEW);
const idle = () => idleFrame();

// --- Mapping function + schema ---------------------------------------------

test("takeoff mapping defaults: 7'8 funboard on default forecast -> ~15 deg recommended / 30 deg cap", () => {
  const p = DEFAULT_BOARD_PROFILE;
  assert.equal(p.type, "funboard");
  assert.equal(p.lengthIn, 92);
  assert.ok(p.rocker > 0.3 && p.rocker < 0.6, "medium rocker");
  const ref = forecastWaveCondition(DEFAULT_PARAMS);
  const m = matchTakeoffAngle(p, ref, DEFAULT_PARAMS);
  assert.ok(Math.abs(m.recommendedAngleDeg - 15) < 0.6, `recommended ${m.recommendedAngleDeg.toFixed(2)} deg`);
  assert.ok(Math.abs(m.capDeg - 30) < 0.6, `cap ${m.capDeg.toFixed(2)} deg`);
  assert.ok(m.recommendedAngle <= m.cap + 1e-9, "recommended fits inside the cap");
  assert.ok(Math.abs(m.cap - DEFAULT_PARAMS.chaseAngleMax) < 1e-9, "default cap is the tunable reference cap");
});

test("takeoff mapping is extensible via config table and custom board profiles", () => {
  const ids = Object.keys(BOARD_PROFILES);
  assert.ok(ids.length >= 4, "quiver config table ships multiple boards");
  assert.ok(ids.includes("funboard_7_8"));
  const ref = forecastWaveCondition(DEFAULT_PARAMS);
  const fun = matchTakeoffAngle("funboard_7_8", ref, DEFAULT_PARAMS);
  const long = matchTakeoffAngle("longboard_9_2", ref, DEFAULT_PARAMS);
  const fish = matchTakeoffAngle("fish_5_8", ref, DEFAULT_PARAMS);
  // Longer board = wider line / higher cap; fish tighter.
  assert.ok(long.recommendedAngle > fun.recommendedAngle + 0.1, `longboard ${long.recommendedAngle} > funboard ${fun.recommendedAngle}`);
  assert.ok(long.cap > fun.cap, "longboard cap wider");
  assert.ok(fish.cap < fun.cap, "fish cap tighter");
  // A brand-new board object works with No code change (data-only config).
  const custom = { ...DEFAULT_BOARD_PROFILE, id: "test_9_6", label: "9'6 test", capDeg: 42, baseAngleDeg: 22 };
  const cm = matchTakeoffAngle(custom, ref, DEFAULT_PARAMS);
  assert.ok(Math.abs(cm.capDeg - 42) < 0.6, `custom cap ${cm.capDeg}`);
  assert.ok(Math.abs(cm.recommendedAngleDeg - 22) < 0.6, `custom recommended ${cm.recommendedAngleDeg}`);
});

test("takeoff mapping responds monotonically to wave conditions", () => {
  const ref = forecastWaveCondition(DEFAULT_PARAMS);
  const mellow = { height: 0.9, steepness: 0.25, peelSpeed: 1.3, period: 9.2 };
  const typical = { height: 1.3, steepness: 0.55, peelSpeed: 2.0, period: 11 };
  const double = { height: 2.4, steepness: 0.9, peelSpeed: 3.4, period: 13.8 };
  const sev = (w) => waveTakeoffSeverity(w);
  assert.ok(sev(mellow) < sev(typical) && sev(typical) < sev(double));
  assert.ok(sev(ref) >= 0 && sev(ref) <= 1);
  const a = matchTakeoffAngle("funboard_7_8", mellow, DEFAULT_PARAMS);
  const b = matchTakeoffAngle("funboard_7_8", typical, DEFAULT_PARAMS);
  const c = matchTakeoffAngle("funboard_7_8", double, DEFAULT_PARAMS);
  assert.ok(a.recommendedAngleDeg < b.recommendedAngleDeg && b.recommendedAngleDeg < c.recommendedAngleDeg,
    `recommended rises with wave energy: ${a.recommendedAngleDeg.toFixed(1)} < ${b.recommendedAngleDeg.toFixed(1)} < ${c.recommendedAngleDeg.toFixed(1)}`);
  assert.ok(a.capDeg < c.capDeg, "cap rises with steep/fast wave energy");
  assert.ok(b.recommendedAngleDeg >= 10 && b.recommendedAngleDeg <= 20, `typical reef wave ~10-20 deg (${b.recommendedAngleDeg.toFixed(1)})`);
  assert.ok(c.recommendedAngleDeg >= 15 && c.recommendedAngleDeg <= 30, `steep/fast wave 15-30 deg (${c.recommendedAngleDeg.toFixed(1)})`);
  assert.ok(a.capDeg >= 25 && c.capDeg <= 35, "funboard reef caps stay near 30 deg");
  for (const m of [a, b, c]) {
    assert.ok(m.recommendedAngle <= m.cap + 1e-9);
    assert.ok(Number.isFinite(m.cap) && m.cap > 0);
    const lo = (WAVE_TAKEOFF_RANGES.height[0] + WAVE_TAKEOFF_RANGES.height[1]) / 2;
    void lo;
  }
});

test("takeoff cap stays tunable through params.chaseAngleMax (proportional reference)", () => {
  const ref = forecastWaveCondition(DEFAULT_PARAMS);
  const tight = { ...DEFAULT_PARAMS, chaseAngleMax: 0.35 };
  const wide = { ...DEFAULT_PARAMS, chaseAngleMax: 0.9 };
  const a = matchTakeoffAngle("funboard_7_8", ref, tight);
  const b = matchTakeoffAngle("funboard_7_8", ref, wide);
  assert.ok(Math.abs(a.cap - 0.35) < 1e-6, `tight cap ${a.cap}`);
  assert.ok(Math.abs(b.cap - 0.9) < 1e-6, `wide cap ${b.cap}`);
  assert.ok(a.recommendedAngle <= a.cap + 1e-9);
  assert.ok(b.recommendedAngle <= b.cap + 1e-9);
});

// --- Swipe behaviour during chase after the turn ---------------------------
// The takeoff line is automatic from the board profile (15 deg toward the
// wave side, capped at 30 deg); a sideways swipe only looks back with the head
// and never turns the board heading.

function startChase(params = DEFAULT_PARAMS) {
  let state = createSurfer();
  let t = 0;
  let phase = "pull";
  for (let i = 0; i < 60 * 30; i++) {
    let frame = idle();
    if (phase === "pull") {
      if (state.mode === "LINEUP") frame = down();
      else if (state.mode === "SITTING") frame = state.turnDisconnected ? idle() : down();
      else if (state.mode === "TURNING") frame = down();
      else phase = "chase";
    }
    if (phase === "chase") {
      if (state.mode === "READY") frame = up();
      else if (state.mode === "LIE_DOWN") frame = up();
      else if (state.mode === "CHASE") break;
      else if (state.mode === "PADDLE" || state.mode === "LINEUP") throw new Error(`unexpected ${state.mode}`);
    }
    state = stepSurfer(state, frame, DT, t, null, params).state;
    t += DT;
  }
  assert.equal(state.mode, "CHASE", "reached CHASE after turn");
  return { state, t };
}

test("chase swipe: board stays on the auto profile line for both swipe directions", () => {
  const ref = referenceDistance(VIEW);
  for (const [name, dx] of [["full-right", 4 * ref], ["full-left", -4 * ref], ["right", 0.5 * ref], ["left", -0.5 * ref]]) {
    const params = { ...DEFAULT_PARAMS, chaseMaxTime: 30 };
    const { state, t } = startChase(params);
    const expected = recommendedTakeoffAngle(params.peelDir, params);
    const cap = (SURFER_BOARD_PROFILES.funboard.reef.maxTakeoffAngleDeg * Math.PI) / 180;
    let s = state;
    let tt = t;
    let maxBoardOffset = 0;
    for (let i = 0; i < Math.ceil(1.6 / DT); i++) {
      s = stepSurfer(s, sideways(dx), DT, tt, null, params).state;
      maxBoardOffset = Math.max(maxBoardOffset, Math.abs(wrapAngle(s.locomotion.yaw - Math.PI)));
      tt += DT;
    }
    assert.ok(Math.abs(s.chaseAngle - expected) < 1e-9, `${name}: chaseAngle stays ${expected.toFixed(3)}`);
    assert.ok(Math.abs(maxBoardOffset - Math.abs(expected)) < 0.06, `${name}: board stays on profile line (${maxBoardOffset.toFixed(3)})`);
    assert.ok(maxBoardOffset <= cap + 0.01, `${name}: board inside the 30 deg cap`);
    assert.ok(maxBoardOffset < Math.PI / 2 - 0.4, `${name}: board never goes lateral`);
  }
});

test("chase swipe: look-back is head-only and looks diagonally over the same shoulder", () => {
  const params = { ...DEFAULT_PARAMS, chaseMaxTime: 30 };
  const { state, t } = startChase(params);
  const expected = recommendedTakeoffAngle(params.peelDir, params);
  let s = state;
  let tt = t;
  for (let i = 0; i < Math.ceil(1.6 / DT); i++) {
    s = stepSurfer(s, sideways(160), DT, tt, null, params).state;
    tt += DT;
  }
  const boardOff = wrapAngle(s.locomotion.yaw - Math.PI);
  assert.ok(Math.abs(boardOff - expected) < 0.05, `board follows auto profile line (${boardOff.toFixed(3)})`);
  const gazeRel = wrapAngle(s.pose.gazeYaw - s.locomotion.yaw);
  const gazeOff = 2 * Math.PI - Math.abs(wrapAngle(s.pose.gazeYaw - Math.PI));
  void gazeOff;
  assert.ok(gazeRel > 0.7, `gaze looks back over the right shoulder relative to board (${gazeRel.toFixed(2)} rad)`);
  // Board angle + capped glance looks almost straight back over the shoulder.
  const gazeFromShore = wrapAngle(s.pose.gazeYaw - Math.PI);
  assert.ok(gazeFromShore > 2.0 && gazeFromShore < Math.PI, `gaze looks back toward the wave (${(gazeFromShore * DEG).toFixed(0)} deg)`);
});

test("chase swipe obeys a tuned cap (chaseAngleMax) and stays inside it", () => {
  const params = { ...DEFAULT_PARAMS, chaseAngleMax: 0.35, chaseMaxTime: 30 };
  const { state, t } = startChase(params);
  const expected = recommendedTakeoffAngle(params.peelDir, params);
  assert.ok(Math.abs(expected) <= 0.35 + 1e-9, `recommended tightened to cap (${expected})`);
  let s = state;
  let tt = t;
  for (let i = 0; i < Math.ceil(1.6 / DT); i++) {
    s = stepSurfer(s, sideways(400), DT, tt, null, params).state;
    tt += DT;
  }
  assert.ok(Math.abs(s.chaseAngle) <= 0.35 + 1e-9, `chaseAngle capped ${s.chaseAngle}`);
  assert.ok(Math.abs(wrapAngle(s.locomotion.yaw - Math.PI)) <= 0.35 + 0.01, "board heading stays inside tuned cap");
});

test("intent offsetX is a bounded +/-1 swipe channel (long drags cannot exceed it)", () => {
  const ref = referenceDistance(VIEW);
  let intent = createIntent();
  const huge = buildDragFrame(true, -40 * ref, 0, 0, VIEW);
  for (let i = 0; i < 600; i++) intent = stepIntent(intent, huge, DT);
  assert.ok(intent.offsetX >= -1 - 1e-9 && intent.offsetX <= 1 + 1e-9, `offsetX bounded ${intent.offsetX}`);
  assert.ok(intent.offsetX < -0.999, "settles at the -1 edge");
  let pos = createIntent();
  for (let i = 0; i < 600; i++) pos = stepIntent(pos, buildDragFrame(true, 40 * ref, 0, 0, VIEW), DT);
  assert.ok(pos.offsetX > 0.999 && pos.offsetX <= 1 + 1e-9);
});
