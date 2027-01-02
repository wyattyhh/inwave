// Arm naturalness assertions (src/arm-stroke.ts) — owner feedback 2027-01-02:
// "手臂动作解耦不太自然，继续优化", then phone playtest 2027-01-02
// "手臂解耦: 手部动作先行, 板才慢慢开始位移": hands must lead the board, so the
// onset/rise were sped up (cadenceTau 0.045, blendTau 0.06) while keeping the
// critically damped, no-snap, dt-exact character. Structural decoupling from
// board speed stays (see arm-stroke.test.mjs). Measured on this tree:
//
//   channel                         old baseline      now (arm-first)
//   cadence step 0.70->1.25         0.55 cyc/s snap   0.094 cyc/s max/frame
//   max phase ang. accel @60Hz      207.35 rad/s^2    35.42 rad/s^2
//   max phase ang. accel @30/60/120 103.7/207/415     32.34/35.42/35.73
//   start-from-rest 50% cadence     16.7 ms (snap)    83 ms (critically damped)
//   start-from-rest 50% blend       167 ms            50 ms
//   stop: phase coast after stop    0 cycles          0.25 cycles
//   stop: max ang. decel @60Hz      471.24 rad/s^2    28.83 rad/s^2
//   CHASE->RIDING cadence snap      1.25 cyc/s        0.076 cyc/s max/frame
//   one-sided drift offset error    0.20 (stuck)      0.065 -> 0.005 in 6 s
//   dt spread 30/60/120 (step)      2.7e-15           1e-16 (analytic)
//
// Thresholds leave margin around the measured values; they are not tuned to
// the last digit, just tight enough to reject the old metronome behavior.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ARM_STROKE,
  createArmStroke,
  stepArmStroke,
} from "../src/arm-stroke.ts";
import { createLocomotion, stepLocomotion, strokeCadence } from "../src/movement.ts";
import { createIntent } from "../src/intent.ts";
import { DEFAULT_PARAMS } from "../src/params.ts";

const DT = 1 / 60;

function wrapHalf(x) {
  let w = x % 1;
  if (w >= 0.5) w -= 1;
  if (w < -0.5) w += 1;
  return w;
}

/**
 * Step the arm stroke over [0, seconds]. `inputAt(t0)` is evaluated on the
 * command active at the start of each frame interval [t0, t0 + dt], so
 * command switches land at the same wall time at every frame rate.
 */
function run(dt, seconds, inputAt, state = createArmStroke()) {
  const frames = [];
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) {
    const t0 = i * dt;
    const t = (i + 1) * dt;
    const prev = state;
    state = stepArmStroke(state, { dt, ...inputAt(t0) });
    frames.push({ t0, t, dt, prev, cur: state });
  }
  return { frames, state };
}

function angleAccelStats(frames, side = "right") {
  let maxStep = 0; // cadence change per frame (cycles/s)
  let maxAngAccel = 0; // rad/s^2
  let maxAdvance = 0;
  let prevCadence = null;
  let prevDt = DT;
  let minCadence = Infinity;
  for (const f of frames) {
    const adv = wrapHalf(f.cur[side].phase - f.prev[side].phase);
    const cadence = adv / f.dt;
    maxAdvance = Math.max(maxAdvance, Math.abs(adv));
    minCadence = Math.min(minCadence, cadence);
    if (prevCadence !== null) {
      const dv = Math.abs(cadence - prevCadence);
      maxStep = Math.max(maxStep, dv);
      maxAngAccel = Math.max(maxAngAccel, (dv / ((prevDt + f.dt) / 2)) * 2 * Math.PI);
    }
    prevCadence = cadence;
    prevDt = f.dt;
  }
  return { maxStep, maxAngAccel, maxAdvance, minCadence };
}

function advanceBetween(frames, t0, t1, side = "right") {
  let adv = 0;
  for (const f of frames) {
    if (f.t0 < t0 - 1e-9 || f.t > t1 + 1e-9) continue;
    adv += wrapHalf(f.cur[side].phase - f.prev[side].phase);
  }
  return adv;
}

function timeTo(frames, t0, pick, level) {
  for (const f of frames) {
    if (f.t <= t0 + 1e-9) continue;
    if (pick(f) >= level) return (f.t - t0) * 1000;
  }
  return Infinity;
}

const rightRate = (f) => f.cur.right.rate;
const rightBlend = (f) => f.cur.right.blend;

test("cadence step change accelerates smoothly and settles to the command (no metronome snap)", () => {
  const { frames, state } = run(DT, 5, (t) => {
    const r = t < 2.0 - 1e-9 ? 0.7 : 1.25;
    return { leftRate: r, rightRate: r };
  });
  const s = angleAccelStats(frames);
  // Old code snapped the whole 0.55 cycles/s step in one frame.
  assert.ok(s.maxStep <= 0.12, `per-frame cadence change ${s.maxStep.toFixed(4)} <= 0.12 cycles/s`);
  assert.ok(s.maxAngAccel <= 50, `max phase angular accel ${s.maxAngAccel.toFixed(2)} <= 50 rad/s^2 (old snap 207)`);
  assert.ok(s.minCadence >= -1e-9, "cadence never negative");

  // Step response: visible start within ~0.15 s, settled within ~0.3 s.
  const lvl = (frac) => 0.7 + frac * (1.25 - 0.7);
  const t50 = timeTo(frames, 2.0, rightRate, lvl(0.5));
  const t90 = timeTo(frames, 2.0, rightRate, lvl(0.9));
  const t95 = timeTo(frames, 2.0, rightRate, lvl(0.95));
  assert.ok(t50 <= 110, `50% of step at ${t50.toFixed(1)} ms <= 110 ms`);
  assert.ok(t90 <= 250, `90% of step at ${t90.toFixed(1)} ms <= 250 ms`);
  assert.ok(t95 <= 300, `95% of step at ${t95.toFixed(1)} ms <= 300 ms`);
  assert.ok(t50 >= 60, `not instant: 50% of step at ${t50.toFixed(1)} ms >= 60 ms`);

  // Monotone rise (critically damped, no overshoot), settled at the command.
  let prev = 0.7;
  for (const f of frames) {
    if (f.t0 < 2.0 - 1e-9) continue;
    assert.ok(f.cur.right.rate >= prev - 1e-9, "cadence rises monotonically after the step");
    assert.ok(f.cur.right.rate <= 1.25 + 1e-9, "cadence never overshoots the command");
    prev = f.cur.right.rate;
  }
  assert.ok(Math.abs(advanceBetween(frames, 4.0, 5.0) - 1.25) <= 1e-3, "settled realized cadence = command");
  assert.ok(Math.abs(state.right.rate - 1.25) <= 1e-3);
});

test("start from rest eases in: phase advances gently while amplitude rises (responsive, not snapped)", () => {
  const { frames } = run(DT, 3, (t) =>
    t < 0.5 - 1e-9
      ? { leftRate: 0, rightRate: 0 }
      : { leftRate: 1.25, rightRate: 1.25 },
  );
  const first = frames.find((f) => f.t0 >= 0.5 - 1e-9);
  assert.ok(first.cur.right.rate > 0, "arms start moving on the first frame (responsive)");
  assert.ok(first.cur.right.rate < 0.10, `first-frame cadence ${first.cur.right.rate.toFixed(4)} < 0.10 (eased, not a snap)`);
  assert.ok(first.cur.right.blend > 0 && first.cur.right.blend < 0.30, "blend eases in from rest");

  const t50 = timeTo(frames, 0.5, rightRate, 0.5 * 1.25);
  const t90 = timeTo(frames, 0.5, rightRate, 0.9 * 1.25);
  const t95 = timeTo(frames, 0.5, rightRate, 0.95 * 1.25);
  assert.ok(t50 <= 110, `50% cadence at ${t50.toFixed(1)} ms <= 110 ms`);
  assert.ok(t90 <= 250, `90% cadence at ${t90.toFixed(1)} ms <= 250 ms`);
  assert.ok(t95 <= 300, `95% cadence at ${t95.toFixed(1)} ms <= 300 ms`);

  // Blend rise: faster now (hands lead the board): ~50 ms to half, ~180 ms to 95%.
  const b50 = timeTo(frames, 0.5, rightBlend, 0.5);
  const b90 = timeTo(frames, 0.5, rightBlend, 0.9);
  const b95 = timeTo(frames, 0.5, rightBlend, 0.95);
  assert.ok(b50 <= 120, `50% blend at ${b50.toFixed(1)} ms <= 120 ms`);
  assert.ok(b90 <= 250, `90% blend at ${b90.toFixed(1)} ms <= 250 ms`);
  assert.ok(b95 <= 320, `95% blend at ${b95.toFixed(1)} ms <= 320 ms`);
  let prevBlend = 0;
  for (const f of frames) {
    if (f.t0 < 0.5 - 1e-9) continue;
    assert.ok(f.cur.right.blend >= prevBlend - 1e-9, "blend rises monotonically");
    prevBlend = f.cur.right.blend;
  }

  // First strokes travel less than a metronome would (old: 0.125 / 0.25
  // cycles in the first 0.1 / 0.2 s) but still move noticeably.
  const c01 = advanceBetween(frames, 0.5, 0.6);
  const c02 = advanceBetween(frames, 0.5, 0.7);
  assert.ok(c01 >= 0.01 && c01 <= 0.05, `cycles in first 0.1 s ${c01.toFixed(4)} in [0.01, 0.05]`);
  assert.ok(c02 >= 0.06 && c02 <= 0.16, `cycles in first 0.2 s ${c02.toFixed(4)} in [0.06, 0.16]`);

  // Phase stays small while the amplitude is still low (hands ease into water).
  let lowBlendAdvance = 0;
  for (const f of frames) {
    if (f.t0 < 0.5 - 1e-9 || f.t > 1.5) continue;
    if (f.cur.right.blend < 0.5) lowBlendAdvance += wrapHalf(f.cur.right.phase - f.prev.right.phase);
  }
  assert.ok(lowBlendAdvance <= 0.08, `cycles while blend<0.5 ${lowBlendAdvance.toFixed(4)} <= 0.08 (old 0.1875)`);
});

test("stop settles gracefully: the arm finishes its stroke while easing out, never freezes mid-stroke", () => {
  const { frames } = run(DT, 4.5, (t) =>
    t < 2.5 - 1e-9
      ? { leftRate: 1.25, rightRate: 1.25 }
      : { leftRate: 0, rightRate: 0 },
  );
  const after = frames.filter((f) => f.t0 >= 2.5 - 1e-9);
  const s = angleAccelStats(after);
  // Old code zeroed cadence in one frame (1.25 cycles/s jump, 471 rad/s^2)
  // and froze the phase immediately while blend was still ~1.
  assert.ok(s.maxStep <= 0.13, `per-frame cadence change ${s.maxStep.toFixed(4)} <= 0.13 cycles/s`);
  assert.ok(s.maxAngAccel <= 70, `max phase angular decel ${s.maxAngAccel.toFixed(2)} <= 70 rad/s^2 (old 471)`);
  assert.ok(s.minCadence >= -1e-9, "cadence never goes negative");

  let prevRate = 1.25;
  let prevBlend = 1;
  for (const f of after) {
    assert.ok(f.cur.right.rate <= prevRate + 1e-9, "cadence decreases monotonically after stop");
    assert.ok(f.cur.right.rate >= 0);
    assert.ok(f.cur.right.blend <= prevBlend + 1e-9, "blend decreases monotonically after stop");
    assert.ok(
      Math.abs(wrapHalf(f.cur.right.phase - f.prev.right.phase)) <= 1.25 * DT + 1e-9,
      "phase step never exceeds the cadence bound",
    );
    prevRate = f.cur.right.rate;
    prevBlend = f.cur.right.blend;
  }

  // The arm coasts about a quarter stroke (finishing the pull/recovery it was
  // in) instead of freezing dead at full amplitude.
  const coast = advanceBetween(frames, 2.5, 4.5);
  assert.ok(coast >= 0.18 && coast <= 0.32, `phase coast after stop ${coast.toFixed(4)} cycles in [0.18, 0.32] (old 0)`);
  assert.ok(advanceBetween(frames, 2.5, 2.6) >= 0.05, "phase keeps travelling during the first 0.1 s of release");
  assert.ok(advanceBetween(frames, 3.5, 4.5) <= 0.01, "phase has settled 1 s after stop");

  // Amplitude fades smoothly: still substantial at +0.1 s, gone by ~1.1 s.
  const at = (t) => frames.find((f) => f.t0 <= t + 1e-9 && f.t >= t - 1e-9);
  assert.ok(at(2.6).cur.right.blend > 0.5, "blend still > 0.5 at stop+0.1 s (no snap to rest)");
  const b05 = timeTo(frames, 2.5, (f) => -rightBlend(f), -0.05);
  assert.ok(b05 <= 1100, `blend < 0.05 at ${b05.toFixed(1)} ms <= 1100 ms after stop`);
});

test("resume after stop continues from the settled phase and ramps back up smoothly", () => {
  const { frames } = run(DT, 5, (t) =>
    t < 1.0 - 1e-9
      ? { leftRate: 1.25, rightRate: 1.25 }
      : t < 2.5 - 1e-9
        ? { leftRate: 0, rightRate: 0 }
        : { leftRate: 1.25, rightRate: 1.25 },
  );
  const resume = frames.find((f) => f.t0 >= 2.5 - 1e-9);
  // Continues exactly from the previous phase: no jump on the resume frame.
  assert.ok(
    Math.abs(wrapHalf(resume.cur.right.phase - resume.prev.right.phase)) <= 0.01,
    "phase continues from the settled phase (no resume jump)",
  );
  assert.ok(resume.cur.right.rate < 0.10, "cadence restarts from rest, not the old command");
  const s = angleAccelStats(frames.filter((f) => f.t0 >= 2.5 - 1e-9));
  assert.ok(s.maxStep <= 0.20, `per-frame cadence change ${s.maxStep.toFixed(4)} <= 0.20 cycles/s on resume`);
  assert.ok(s.maxAngAccel <= 80, `max ang accel ${s.maxAngAccel.toFixed(2)} <= 80 rad/s^2 on resume`);
  const t50 = timeTo(frames, 2.5, rightRate, 0.5 * 1.25);
  assert.ok(t50 <= 120, `resume 50% cadence at ${t50.toFixed(1)} ms <= 120 ms`);
  assert.ok(Math.abs(advanceBetween(frames, 4.5, 5.0) / 0.5 - 1.25) <= 1e-3, "settles back to full cadence");
});

test("mode change CHASE cadence -> TAKEOFF/RIDING braced arms does not jerk the arms", () => {
  const { frames } = run(DT, 3.0, (t) =>
    t < 1.5 - 1e-9
      ? { leftRate: 1.25, rightRate: 1.25, leftBlend: 1, rightBlend: 1 }
      : { leftRate: 0, rightRate: 0, leftBlend: 0, rightBlend: 0 },
  );
  const change = frames.find((f) => f.t0 >= 1.5 - 1e-9);
  assert.ok(change.cur.right.rate > 1.15, "cadence does not zero in one frame at the mode change");
  assert.ok(change.cur.right.blend > 0.85, "blend does not snap to 0 at the mode change");
  const after = frames.filter((f) => f.t0 >= 1.5 - 1e-9);
  const s = angleAccelStats(after);
  assert.ok(s.maxStep <= 0.15, `per-frame cadence change ${s.maxStep.toFixed(4)} <= 0.15 cycles/s (old 1.25)`);
  assert.ok(s.maxAngAccel <= 70, `max phase angular decel ${s.maxAngAccel.toFixed(2)} <= 70 rad/s^2 (old 471)`);
  assert.ok(s.minCadence >= -1e-9);

  // Arms finish about a quarter stroke then settle into the brace.
  const coast = advanceBetween(frames, 1.5, 3.0);
  assert.ok(coast >= 0.18 && coast <= 0.32, `phase coast after mode change ${coast.toFixed(4)} cycles`);
  const last = frames.at(-1);
  assert.ok(last.cur.right.rate < 0.003, `cadence settled to rest (${last.cur.right.rate.toExponential(1)} cycles/s)`);
  assert.ok(last.cur.right.blend < 0.02, `blend settled to brace (${last.cur.right.blend.toFixed(4)})`);
  // No teleport: every frame's phase advance is bounded by the command cadence.
  for (const f of frames) {
    assert.ok(
      Math.abs(wrapHalf(f.cur.right.phase - f.prev.right.phase)) <= 1.25 * DT + 1e-9,
      "no phase jump across the mode change",
    );
  }
});

test("dt correctness: 30/60/120 Hz agree and frame-rate spikes disappear", () => {
  const phases = {};
  const blends = {};
  const accels = {};
  for (const hz of [30, 60, 120]) {
    const dt = 1 / hz;
    // Step cadence at t=1.0, sample at t=2.5 (frame-aligned at all rates).
    const stepRun = run(dt, 2.5, (t) => {
      const r = t < 1.0 - 1e-9 ? 0.7 : 1.25;
      return { leftRate: r, rightRate: r };
    });
    phases[hz] = stepRun.state.right.phase;
    blends[hz] = stepRun.state.right.blend;
    accels[hz] = angleAccelStats(stepRun.frames).maxAngAccel;
    // Start from rest at t=0.5, sample at t=1.0.
    const startRun = run(dt, 1.0, (t) =>
      t < 0.5 - 1e-9
        ? { leftRate: 0, rightRate: 0 }
        : { leftRate: 1.25, rightRate: 1.25 },
    );
    phases[`s${hz}`] = startRun.state.right.phase;
    blends[`s${hz}`] = startRun.state.right.blend;
  }
  const spread = (a, b, c) => Math.max(Math.abs(a - b), Math.abs(a - c), Math.abs(b - c));
  assert.ok(spread(phases[30], phases[60], phases[120]) < 1e-6, "step final phase identical across 30/60/120 Hz");
  assert.ok(spread(blends[30], blends[60], blends[120]) < 1e-6, "blend identical across 30/60/120 Hz");
  assert.ok(spread(phases.s30, phases.s60, phases.s120) < 1e-6, "start phase identical across 30/60/120 Hz");
  assert.ok(spread(blends.s30, blends.s60, blends.s120) < 1e-6, "start blend identical across 30/60/120 Hz");
  // Old code: 103.7 / 207.4 / 414.7 rad/s^2 — a 4x frame-rate-dependent spike.
  const maxA = Math.max(accels[30], accels[60], accels[120]);
  const minA = Math.min(accels[30], accels[60], accels[120]);
  assert.ok(maxA <= 50, `max angular accel ${maxA.toFixed(2)} <= 50 rad/s^2`);
  assert.ok(maxA / minA <= 1.15, `angular accel frame-rate consistency ${minA.toFixed(2)}..${maxA.toFixed(2)} rad/s^2`);

  // Alternation coupling at fixed 30/60/120 Hz over 6 s.
  const couple = {};
  for (const hz of [30, 60, 120]) {
    const dt = 1 / hz;
    const r = run(dt, 6, (t) =>
      t < 1.0 - 1e-9
        ? { leftRate: 1.1, rightRate: 0 }
        : { leftRate: 1.1, rightRate: 1.1 },
    );
    couple[hz] = r.state;
  }
  assert.ok(
    spread(couple[30].left.phase, couple[60].left.phase, couple[120].left.phase) < 1e-3,
    "coupled left phase consistent across 30/60/120 Hz (measured 2.8e-5)",
  );
  assert.ok(
    spread(couple[30].right.phase, couple[60].right.phase, couple[120].right.phase) < 1e-3,
    "coupled right phase consistent across 30/60/120 Hz (measured 2.8e-5)",
  );
});

test("left/right alternation flows: coupling restores half-cycle offset without stalling either arm", () => {
  const { frames } = run(DT, 12, (t) =>
    t < 1.0 - 1e-9
      ? { leftRate: 1.1, rightRate: 0 }
      : { leftRate: 1.1, rightRate: 1.1 },
  );
  const errorAt = (t) => {
    const f = frames.find((x) => x.t0 <= t + 1e-9 && x.t >= t - 1e-9);
    return Math.abs(wrapHalf(f.cur.left.phase - f.cur.right.phase - ARM_STROKE.alternateOffset));
  };
  // The one-sided burst leaves the arms out of alternation; when the right arm
  // ramps back up it drifts a little further, then the coupling pulls the
  // pair back to the half-cycle offset with ~2 s time constant.
  const e0 = errorAt(2.0); // 1 s after both commands (right arm settled)
  assert.ok(e0 > 0.02, `one-sided burst produced a real offset error (${e0.toFixed(4)})`);
  const e2 = errorAt(4.0);
  const e4 = errorAt(6.0);
  const e8 = errorAt(10.0);
  assert.ok(e2 < 0.55 * e0, `error decays: ${e0.toFixed(4)} -> ${e2.toFixed(4)} after 2 s more`);
  assert.ok(e4 < 0.25 * e0, `error decays: ${e4.toFixed(4)} after 4 s more`);
  assert.ok(e8 < 0.05, `alternation restored: error ${e8.toFixed(4)} after 8 s more`);

  // Every frame both arms keep moving forward and stay close to their own
  // cadence: the coupling (max +/-25 % share of the slower arm) never stalls
  // or reverses an arm.
  for (const f of frames) {
    for (const side of ["left", "right"]) {
      const adv = wrapHalf(f.cur[side].phase - f.prev[side].phase);
      assert.ok(adv >= 0, `${side} arm never moves backwards`);
      assert.ok(adv <= 1.25 * 1.1 * DT + 1e-9, `${side} arm phase step stays within cadence + coupling share`);
    }
  }
  // Once both arms are stroking steadily, the coupling nudge is gentle (well
  // below the cadence itself) and each arm still tracks its own command.
  let maxDev = 0;
  for (const f of frames) {
    if (f.t0 < 1.8) continue;
    for (const side of ["left", "right"]) {
      const cad = wrapHalf(f.cur[side].phase - f.prev[side].phase) / f.dt;
      maxDev = Math.max(maxDev, Math.abs(cad - 1.1));
      assert.ok(Math.abs(f.cur[side].rate - 1.1) <= 1e-3, `${side} cadence stays at its own 1.1 command`);
    }
  }
  assert.ok(maxDev <= 0.05, `coupling phase-velocity nudge ${maxDev.toFixed(4)} <= 0.05 cycles/s`);

  // One-sided input from rest: the resting arm is untouched bit-for-bit.
  const one = run(1 / 60, 5, () => ({ leftRate: 1.1, rightRate: 0 }));
  for (const f of one.frames) {
    assert.equal(f.cur.right.phase, 0, "resting arm stays frozen under one-sided input");
    assert.equal(f.cur.right.rate, 0, "resting arm cadence stays zero");
  }
});

test("end-to-end decoupling: identical input cadence gives bit-identical arms regardless of board speed", () => {
  // Two locomotion runs with different board speeds / inertia, same input
  // throttle: the arm animation trajectory must be bit-identical.
  const make = (speed0) => {
    let loco = { ...createLocomotion(), speed: speed0 };
    let arms = createArmStroke();
    const phases = [];
    for (let i = 0; i < Math.round(3 / DT); i++) {
      loco = stepLocomotion(loco, {
        intent: { ...createIntent(), forward: 1 },
        mode: "PADDLE",
        dt: DT,
        params: DEFAULT_PARAMS,
        waveDrive: null,
      });
      arms = stepArmStroke(arms, {
        dt: DT,
        leftRate: loco.armRate,
        rightRate: loco.armRate,
      });
      phases.push(arms.right.phase);
    }
    return { loco, phases, rate: loco.armRate };
  };
  const cold = make(0);
  const fast = make(5);
  const command = strokeCadence(1);
  assert.ok(Math.abs(cold.rate - command) <= 1e-9);
  assert.ok(Math.abs(fast.rate - command) <= 1e-9);
  assert.ok(fast.loco.speed > cold.loco.speed + 0.5, "board speeds really differ");
  for (let i = 0; i < cold.phases.length; i++) {
    assert.equal(fast.phases[i], cold.phases[i], "arm phase trajectory bit-identical across board speeds");
  }
});
