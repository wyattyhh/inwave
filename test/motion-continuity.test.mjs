import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import {
  createSurfer,
  stepSurfer,
  setOutcomeOverride,
} from "../src/surfer.ts";
import { wrapAngle } from "../src/state-machine.ts";
import { createWave, waveCrestZ, waveStartTime } from "../src/wave.ts";
import { STROKE_RATE_MAX } from "../src/movement.ts";

// Movement-grace audit (#4): one scripted pass through the whole loop
//   sit -> seated turn -> READY lie-down -> lie-down/kick -> chase look-back
//   (left then right) -> catch -> pop-up -> ride -> exit -> manual paddle
// Measures position jumps, angular velocity, acceleration and jerk for every
// pose/heading channel at 30/60/120 Hz and variable frame times.
//
// Measured maxima BEFORE this fix (60 Hz / 120 Hz):
//   gaze/glance yaw : v 10.33/10.22 rad/s, a 414.7/727.9, j 22 974/88 490
//   base gaze       : v  2.55/2.67,        a 150.7/314.7, j 10 453/40 830
//   body yaw        : v  1.39/1.39,        a  47.2/ 95.6, j  2 993/12 137
//   gaze pitch      : v  1.47/1.50,        a 105.1/214.1, j  9 968/40 212
//   pop-up / lift   : v  1.79/1.80,        a 107.5/216.5, j  6 640/26 375
//   kick            : v  6.08/6.08,        a 111.1/111.2, j  2 196/ 4 923
//   board yaw       : v  1.40, a 2.78, j 40.6 (already bounded by movement)
//   READY auto-lie  : sit snapped 1 -> 0 in a single frame.
// AFTER: the same harness (thresholds below are the asserted bounds).

const VIEW = 320;
const down = (dx = 0) => buildDragFrame(true, dx, 200, 180, VIEW);
const up = (dx = 0) => buildDragFrame(true, dx, -200, 180, VIEW);
const right = () => buildDragFrame(true, 160, 0, 180, VIEW);
const left = () => buildDragFrame(true, -160, 0, 180, VIEW);
const idle = () => idleFrame();

function makeWave() {
  return createWave({
    id: "w",
    seed: "test",
    arrival: 20,
    height: 1.4,
    period: 9,
    peelAngle: 55,
    peelSpeed: 0.3,
    steepness: 0.8,
    shoulderLength: 50,
    consistency: 0.9,
    peakX: 10,
    peelDir: -1,
    quality: "good",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
  });
}

function makeField(wave) {
  return {
    activeWavesAt: (t) =>
      t >= waveStartTime(wave) && t <= wave.endTime && waveCrestZ(wave, t) <= 30 ? [wave] : [],
  };
}

/**
 * Drive the real surfer through the full loop, ending with a short manual
 * paddle so the stroke cycle is exercised after the ride exit.
 */
function runSequence(dts) {
  const wave = makeWave();
  const field = makeField(wave);
  const params = { ...DEFAULT_PARAMS, chaseMaxTime: 20 };
  setOutcomeOverride(() => "ride");
  let state = createSurfer();
  let t = 0;
  let phase = "wait";
  let dragUntil = 0;
  let exitT = -1;
  let readyAt = -1;
  const rows = [];
  const first = new Map();
  try {
    for (let i = 0; i < 30000; i++) {
      const dt = dts[i % dts.length];
      let frame = idle();
      if (phase === "wait" && t >= 7 && state.mode === "LINEUP") phase = "pull";
      if (phase === "pull") {
        if (state.mode === "LINEUP" || state.mode === "TURNING") frame = down(0);
        else if (state.mode === "SITTING") frame = state.turnDisconnected ? idle() : down(0);
        else {
          phase = "chase";
          dragUntil = t + 0.2;
        }
      }
      if (phase === "chase") {
        if (state.mode === "READY") {
          // Wait out the READY beat (0.8 s) so the auto lie-down is observable.
          if (readyAt < 0) readyAt = t;
          frame = t - readyAt >= 0.8 ? up() : idle();
        }
        else if (state.mode === "LIE_DOWN" || state.mode === "CHASE") {
          const tc = t - dragUntil;
          if (state.mode === "CHASE") {
            if (tc >= 0 && tc < 0.35) frame = left();
            else if (tc >= 0.8 && tc < 1.15) frame = right();
            else if (waveCrestZ(wave, t) - state.locomotion.z > 2.5) frame = up();
            else frame = idle();
          } else if (waveCrestZ(wave, t) - state.locomotion.z > 2.5) {
            frame = up();
          }
        }
      }
      if (phase === "post") {
        const tp = t - exitT;
        if (tp >= 0.3 && tp < 2.3) frame = up();
        else frame = idle();
      }
      const prev = state;
      state = stepSurfer(state, frame, dt, t, field, params).state;
      rows.push({ t, dt, prev, cur: state, frame });
      if (!first.has(state.mode)) first.set(state.mode, t);
      t += dt;
      if (phase === "chase" && first.has("RIDING") &&
          (state.mode === "PADDLE" || state.mode === "LINEUP")) {
        phase = "post";
        exitT = t;
      }
      if (phase === "post" && t - exitT > 4) break;
      if (t > 100) break;
    }
  } finally {
    setOutcomeOverride(null);
  }
  return { rows, first, exitT };
}

const ANGULAR = new Set(["gazeYaw", "baseGaze", "glanceYaw", "bodyYaw", "boardYaw", "gazePitch"]);
const FIELDS = [
  "gazeYaw", "baseGaze", "glanceYaw", "bodyYaw", "boardYaw",
  "gazePitch", "popUp", "lift", "kick", "pivot", "sit", "roll",
  "speed", "strokePhase", "poseStrokePhase",
];

function sample(st, f) {
  if (f === "boardYaw") return st.locomotion.yaw;
  if (f === "speed") return st.locomotion.speed;
  if (f === "strokePhase") return st.locomotion.strokePhase;
  if (f === "poseStrokePhase") return st.pose.strokePhase;
  if (f === "baseGaze") return st.pose.gazeYaw - st.pose.glanceYaw;
  return st.pose[f];
}

function stepDelta(f, a, b) {
  if (f === "strokePhase" || f === "poseStrokePhase") {
    let d = b - a;
    if (d < -0.5) d += 1;
    else if (d > 0.5) d -= 1;
    return d;
  }
  return ANGULAR.has(f) ? wrapAngle(b - a) : b - a;
}

/** Per-channel maxima: step, velocity, acceleration and jerk. */
function measure(rows, fieldNames = FIELDS) {
  const out = {};
  for (const f of fieldNames) {
    const vals = [];
    let maxStep = 0;
    let maxV = 0;
    let maxA = 0;
    let maxJ = 0;
    let transitionStep = 0;
    let transitionRate = 0;
    for (const r of rows) {
      const a = sample(r.prev, f);
      const b = sample(r.cur, f);
      if (a === undefined || b === undefined) continue;
      const d = stepDelta(f, a, b);
      const v = d / r.dt;
      maxStep = Math.max(maxStep, Math.abs(d));
      maxV = Math.max(maxV, Math.abs(v));
      if (r.prev.mode !== r.cur.mode) {
        transitionStep = Math.max(transitionStep, Math.abs(d));
        transitionRate = Math.max(transitionRate, Math.abs(v));
      }
      vals.push({ mid: r.t + r.dt / 2, v });
    }
    let prevA = null;
    let prevMid = 0;
    for (let i = 1; i < vals.length; i++) {
      const c = vals[i];
      const p = vals[i - 1];
      const gap = c.mid - p.mid;
      const a = (c.v - p.v) / gap;
      maxA = Math.max(maxA, Math.abs(a));
      if (prevA !== null) {
        // Jerk spans half of each adjacent acceleration interval.
        const jGap = (c.mid + p.mid) / 2 - prevMid;
        maxJ = Math.max(maxJ, Math.abs((a - prevA) / jGap));
      }
      prevA = a;
      prevMid = (c.mid + p.mid) / 2;
    }
    out[f] = { maxStep, maxV, maxA, maxJ, transitionStep, transitionRate };
  }
  return out;
}

function maxOf(rows, fn) {
  let m = 0;
  for (const r of rows) m = Math.max(m, fn(r.cur, r));
  return m;
}

function assertSequence(seq, label) {
  const need = ["SITTING", "TURNING", "READY", "LIE_DOWN", "CHASE", "TAKEOFF", "RIDING"];
  let prevT = -1;
  for (const mode of need) {
    const t = seq.first.get(mode);
    assert.ok(t !== undefined && t > prevT, `${label}: ${mode} reached in order (t=${t})`);
    if (t !== undefined) prevT = t;
  }
  assert.ok(seq.exitT > 0, `${label}: ride exits`);
  const rows = seq.rows;
  // Look-back really goes over the shoulder, pop-up reaches standing, kick fires.
  assert.ok(maxOf(rows, (s) => Math.abs(s.pose.glanceYaw)) > 1.2, `${label}: look-back glance`);
  assert.ok(maxOf(rows, (s) => s.pose.popUp) > 0.95, `${label}: pop-up reaches standing`);
  assert.ok(maxOf(rows, (s) => s.pose.kick) > 0.5, `${label}: kick pulses`);
  assert.ok(maxOf(rows, (s) => s.pose.pivot) > 0.45, `${label}: pivot nose lift`);
  // Roll is untouched by the normal loop (encounter rolls live elsewhere).
  assert.equal(maxOf(rows, (s) => Math.abs(s.pose.roll)), 0, `${label}: roll stays 0`);
  // Immediate sit-up on the swipe is the owner decision...
  const sitRow = rows.find((r) => r.cur.mode === "SITTING");
  assert.ok(sitRow && sitRow.cur.pose.sit === 1, `${label}: sit-up is immediate on input`);
  // ...but lying back down is continuous: no single-frame 1 -> 0 snap, and the
  // posture is flat and calm by the end of READY's 0.8 s beat.
  let maxLieDrop = 0;
  let readyT = -1;
  let readySit = -1;
  let monotoneDown = true;
  for (let i = 1; i < rows.length; i++) {
    const p = rows[i - 1].cur;
    const c = rows[i].cur;
    if (seq.first.has("READY") && c.mode === "READY") {
      if (readyT < 0) readyT = 0;
      readyT += rows[i].dt;
      if (readyT >= 0.8 && readySit < 0) readySit = c.pose.sit;
    }
    if (rows[i].prev.mode !== "SITTING" && rows[i].prev.mode !== "TURNING" &&
        seq.first.has("READY") && rows[i].t >= seq.first.get("READY")) {
      if (c.pose.sit > p.pose.sit + 1e-9) monotoneDown = false;
      maxLieDrop = Math.max(maxLieDrop, p.pose.sit - c.pose.sit);
    }
  }
  assert.ok(monotoneDown, `${label}: lie-down never re-sits`);
  assert.ok(maxLieDrop < 0.125, `${label}: lie-down drop is blended (${maxLieDrop.toFixed(3)}/frame)`);
  assert.ok(readySit >= 0 && readySit <= 0.1, `${label}: READY settles prone (${readySit.toFixed(3)})`);
  assert.equal(rows.at(-1).cur.pose.sit, 0, `${label}: settles flat prone`);
  // Paddle stroke phase never jumps: every step advances by at most the max
  // cadence, including pauses/resumes across turns, chase and ride exit.
  let maxPhaseStep = 0;
  let sawManualPostExit = false;
  let sawPhaseMove = false;
  for (const r of rows) {
    const d = stepDelta("strokePhase", r.prev.locomotion.strokePhase, r.cur.locomotion.strokePhase);
    if (r.cur.locomotion.strokeRate > 0 || d !== 0) sawPhaseMove = true;
    maxPhaseStep = Math.max(maxPhaseStep, Math.abs(d) / r.dt);
    if (r.t > seq.exitT && r.cur.locomotion.strokeRate > 0) sawManualPostExit = true;
  }
  assert.ok(sawManualPostExit, `${label}: manual paddle resumes after ride exit (no auto paddle-back)`);
  assert.ok(sawPhaseMove, `${label}: stroke phase moves`);
  assert.ok(maxPhaseStep <= STROKE_RATE_MAX * 1.001 + 1e-9,
    `${label}: stroke phase rate bounded (${maxPhaseStep.toFixed(3)} cycles/s)`);
  return { maxLieDrop, readySit };
}

const FIXED = [
  ["30 Hz", [1 / 30]],
  ["60 Hz", [1 / 60]],
  ["120 Hz", [1 / 120]],
];

// Bounds held at every fixed cadence. Angular values rad, rad/s, rad/s^2, rad/s^3.
const BOUNDS = {
  // Camera look (owner 2027-01-02): CHASE/TAKEOFF/RIDING run the fast exact
  // 3-stage linear cascade (STANDING_LOOK_TAU 4 ms) so a look target is
  // tracked 90% within 1-2 frames. In this loop the CHASE->TAKEOFF hand-off
  // steps the small automatic peak bias (measured ~0.22 rad) back to 0, which
  // the fast channel resolves in 1-2 frames: measured at 30/60/120 Hz
  // glanceYaw maxV 6.53/10.37/11.60, maxA 196/622/1096, maxJ 11 691/64 938/
  // 140 676 (old slow tracker: maxV 2.49, maxA 21.46, maxJ 1288). The bounds
  // keep ~10-15% headroom over the measured fast-look maxima; the slow glide
  // tracker (LINEUP/PADDLE/READY/TURNING) keeps its old bounds in
  // test/pose-look.test.mjs (first step < 0.02 rad, rate <= GLANCE_MAX_RATE,
  // 90% >= 0.3 s), and pose-look asserts fast look monotone/no-overshoot.
  gazeYaw: { maxV: 12.0, maxA: 1150, maxJ: 150000 },
  glanceYaw: { maxV: 12.0, maxA: 1150, maxJ: 150000 },
  baseGaze: { maxV: 1.55, maxA: 7.0, maxJ: 270 },
  // Standing body follower (rate-limited reference + critically damped
  // filter, BODY_RATE_TAU 0.2 s, BODY_FILTER_TAU 0.03 s): velocity is bounded
  // by the alignment rate (2.057 rad/s in this loop), acceleration by
  // alignmentRate / BODY_RATE_TAU = 10.29 rad/s^2, jerk emerges from the
  // second-order filter. Measured 30/60/120 Hz: maxV 1.673/1.656/1.646, maxA
  // 9.52/9.76/9.91, maxJ 286/384/447 (two-stage follower is monotone with zero
  // overshoot; pose-look.test.mjs asserts that directly).
  bodyYaw: { maxV: 2.1, maxA: 10.5, maxJ: 500 },
  // Board carve (owner 2027-01-02): the riding board follows the faster
  // body/route alignment with yawTau 0.10 s and a carve rate cap of
  // 1.7 * turnRate; its angular acceleration is still bounded by the
  // locomotion law (4.5 * turnRate = 6.3 rad/s^2). Measured in this loop:
  // maxA 4.46-4.49 rad/s^2, maxJ 83-101 rad/s^3 (was 3.0 / 50 before).
  boardYaw: { maxV: 1.42, maxA: 6.4, maxJ: 110 },
  gazePitch: { maxV: 1.0, maxA: 12.0, maxJ: 360 },
  popUp: { maxV: 0.8, maxA: 2.0, maxJ: 25 },
  lift: { maxV: 0.8, maxA: 2.0, maxJ: 25 },
  kick: { maxV: 4.5, maxA: 65, maxJ: 1200 },
  pivot: { maxV: 1.25, maxA: 5.5, maxJ: 80 },
  speed: { maxV: 6.8 },
};

for (const [label, dts] of FIXED) {
  test(`full loop motion is continuous with bounded derivatives at ${label}`, () => {
    const seq = runSequence(dts);
    assertSequence(seq, label);
    const m = measure(seq.rows);
    const dtMax = Math.max(...dts);
    for (const [f, b] of Object.entries(BOUNDS)) {
      const r = m[f];
      const tag = `${label} ${f}`;
      assert.ok(r.maxV <= b.maxV, `${tag}: velocity ${r.maxV.toFixed(3)} <= ${b.maxV}`);
      if (b.maxA !== undefined) assert.ok(r.maxA <= b.maxA, `${tag}: accel ${r.maxA.toFixed(2)} <= ${b.maxA}`);
      if (b.maxJ !== undefined) assert.ok(r.maxJ <= b.maxJ, `${tag}: jerk ${r.maxJ.toFixed(1)} <= ${b.maxJ}`);
      // A mode hand-off never carries a bigger step or rate than the channel's
      // bound: transitions blend from the current pose instead of snapping.
      if (ANGULAR.has(f)) {
        assert.ok(r.transitionRate <= b.maxV + 1e-6,
          `${tag}: hand-off rate ${r.transitionRate.toFixed(3)} <= ${b.maxV}`);
        assert.ok(r.transitionStep <= b.maxV * dtMax + 1e-6,
          `${tag}: hand-off step ${r.transitionStep.toFixed(4)} <= ${(b.maxV * dtMax).toFixed(4)}`);
      }
    }
    // Speed is continuous through catch and ride exit (no teleport).
    assert.ok(m.speed.maxStep <= 6.8 * dtMax + 1e-6,
      `${label}: speed step ${m.speed.maxStep.toFixed(4)} <= ${(6.8 * dtMax).toFixed(4)}`);
    // Pose stroke phase advances at the INPUT cadence (never board speed),
    // bounded by the max cadence — the same cap the locomotion phase asserts.
    assert.ok(m.poseStrokePhase.maxV <= STROKE_RATE_MAX * 1.001 + 1e-9,
      `${label}: pose stroke phase rate ${m.poseStrokePhase.maxV.toFixed(3)} <= ${STROKE_RATE_MAX}`);
  });
}

test("full loop motion stays continuous under variable frame times", () => {
  const dts = [1 / 144, 1 / 60, 1 / 30, 1 / 75, 1 / 50, 1 / 120];
  const seq = runSequence(dts);
  assertSequence(seq, "variable dt");
  const m = measure(seq.rows);
  const dtMax = Math.max(...dts);
  // Slightly looser jerk bounds than fixed-rate runs because finite
  // differences over uneven intervals carry larger truncation spikes; the
  // continuous trajectory and velocity/acceleration caps are the same.
  const varBounds = {
    // Fast camera look under uneven frames: measured gazeYaw/glanceYaw maxV
    // 9.63, maxA 578, maxJ 69 858 (same CHASE->TAKEOFF peak-bias hand-off as
    // the fixed cadences; bounds keep ~20% headroom for the uneven gaps).
    gazeYaw: { maxV: 12, maxA: 760, maxJ: 90000 },
    glanceYaw: { maxV: 12, maxA: 760, maxJ: 90000 },
    baseGaze: { maxV: 1.55, maxA: 12, maxJ: 900 },
    // Two-stage body follower under uneven dt: measured maxV 1.751, maxA
    // 15.33, maxJ 1061 (finite differences over uneven gaps inflate accel/jerk
    // relative to the 30/60/120 Hz runs; velocity stays inside the 2.057 rad/s
    // alignment rate).
    bodyYaw: { maxV: 2.1, maxA: 16, maxJ: 1300 },
    // Measured under uneven frame times: boardYaw maxA 6.43, maxJ 278
    // (finite differences over unequal intervals inflate both; the control
    // limits are 6.3 rad/s^2 and the yaw-rate follow time constants).
    boardYaw: { maxV: 1.42, maxA: 8.0, maxJ: 320 },
    gazePitch: { maxV: 1.0, maxA: 16, maxJ: 800 },
    popUp: { maxV: 0.8, maxA: 3.0, maxJ: 180 },
    lift: { maxV: 0.8, maxA: 3.0, maxJ: 180 },
    kick: { maxV: 4.7, maxA: 80, maxJ: 4800 },
    pivot: { maxV: 1.25, maxA: 8.5, maxJ: 750 },
    speed: { maxV: 6.8 },
  };
  for (const [f, b] of Object.entries(varBounds)) {
    const r = m[f];
    assert.ok(r.maxV <= b.maxV, `variable dt ${f}: velocity ${r.maxV.toFixed(3)} <= ${b.maxV}`);
    if (b.maxA !== undefined) assert.ok(r.maxA <= b.maxA, `variable dt ${f}: accel ${r.maxA.toFixed(2)} <= ${b.maxA}`);
    if (b.maxJ !== undefined) assert.ok(r.maxJ <= b.maxJ, `variable dt ${f}: jerk ${r.maxJ.toFixed(1)} <= ${b.maxJ}`);
    if (ANGULAR.has(f)) {
      assert.ok(r.transitionStep <= b.maxV * dtMax + 1e-6,
        `variable dt ${f}: hand-off step ${r.transitionStep.toFixed(4)}`);
    }
  }
});

test("seated pivot keeps the lag order gaze leads body leads board", () => {
  // Hold the pull past the anticipation beat so the pivot starts from rest,
  // then sample the first second of the seated turn.
  const DT = 1 / 60;
  let state = createSurfer();
  let t = 0;
  for (let i = 0; i < 420; i++) {
    state = stepSurfer(state, idle(), DT, t, null, DEFAULT_PARAMS).state;
    t += DT;
  }
  let guard = 0;
  while (state.mode !== "TURNING" && guard++ < 240) {
    state = stepSurfer(state, down(0), DT, t, null, DEFAULT_PARAMS).state;
    t += DT;
  }
  assert.equal(state.mode, "TURNING", "held pull triggers the seated pivot");
  let prevGazeLead = 0;
  let prevBodyLead = 0;
  for (let step = 0; step < 48; step++) {
    state = stepSurfer(state, down(0), DT, t, null, DEFAULT_PARAMS).state;
    t += DT;
    const gaze = Math.abs(state.pose.gazeYaw - 0);
    const body = Math.abs(state.pose.bodyYaw);
    const board = Math.abs(state.pose.boardYaw);
    if (step >= 11) {
      // From ~0.2 s in (the lag ramp completes), the head is ahead of the
      // torso, which is ahead of the board, with growing separation.
      assert.ok(gaze > body, `step ${step}: gaze ${gaze.toFixed(3)} > body ${body.toFixed(3)}`);
      assert.ok(body > board, `step ${step}: body ${body.toFixed(3)} > board ${board.toFixed(3)}`);
    }
    if (step >= 12) {
      assert.ok(gaze - body >= prevGazeLead - 0.02, `step ${step}: gaze lead not collapsing`);
      assert.ok(body - board >= prevBodyLead - 0.02, `step ${step}: body lead not collapsing`);
    }
    prevGazeLead = gaze - body;
    prevBodyLead = body - board;
  }
  assert.equal(state.pose.boardYaw, state.locomotion.yaw, "pose board heading tracks the locomotion heading");
});
