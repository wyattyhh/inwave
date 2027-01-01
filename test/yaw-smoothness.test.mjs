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
import { wrapAngle } from "../src/state-machine.ts";
import { createWave, waveCrestZ, waveStartTime } from "../src/wave.ts";
import { createIntent } from "../src/intent.ts";
import {
  TURN_COMPLETE_ANGLE,
  createLocomotion,
  stepLocomotion,
} from "../src/movement.ts";

// Numeric smoothness regression for the board heading: a full turn + look-back
// + angled takeoff must never twitch, snap or oscillate. The board yaw comes
// only from the movement layer (rate + acceleration limited, dt-correct) and
// is fully decoupled from gaze.

const VIEW = 320;
const down = (dx = 0) => buildDragFrame(true, dx, 200, 180, VIEW);
const right = () => buildDragFrame(true, 160, 0, 180, VIEW);
const left = () => buildDragFrame(true, -160, 0, 180, VIEW);
const idle = () => idleFrame();
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);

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
 * Scripted run: prone -> hold pull-back (sit up + pivot trigger in one motion)
 * (pivot trigger) -> READY ->
 * forward drag starts the chase with look-back left, then look-back right
 * (head only; the automatic profile takeoff line must not move), then
 * hands-free into the catch.
 * `dts[i % dts.length]` gives the frame time (variable dt). Derivatives use
 * an effective frame time floored at 1/60 s so short frames do not amplify
 * finite-difference noise.
 */
function run(dts, params = { ...DEFAULT_PARAMS, chaseMaxTime: 9 }) {
  const wave = makeWave();
  const field = makeField(wave);
  // Force deterministic catches: the outcome is seeded from the exact trigger
  // millisecond, so a different frame cadence can sample "weak" for a nearly
  // identical trajectory. This audit is about yaw smoothness, not luck.
  setOutcomeOverride(() => "ride");
  let state = createSurfer();
  let t = 0;
  let phase = "wait";
  let dragUntil = 0;
  let prevYaw = state.locomotion.yaw;
  let prevRate = state.locomotion.yawRate;
  let prevAcc = 0;
  let prevMode = state.mode;
  let maxDYaw = 0;
  let maxRate = 0;
  let maxAcc = 0;
  let maxJerk = 0;
  let signFlips = 0;
  let lastSign = 0;
  let lastFlipT = -Infinity;
  let minFlipGap = Infinity;
  let maxStepAtTransition = 0;
  let maxRateJumpAtTransition = 0;
  let maxGlance = 0;
  let lastChaseAngle = 0;
  const yaws = [];
  const modes = new Set();
  for (let i = 0; i < 9000; i++) {
    const dt = dts[i % dts.length];
    let frame = idle();
    // The 0.8 s hold now commits on the exact threshold frame (no one-frame
    // lag), so the pull trigger shifts two frames to stay inside the catch
    // window on this 60 fps scripted run.
    if (phase === "wait" && t >= 7 + 2 / 60 - 1e-6 && state.mode === "LINEUP") phase = "pull";
    if (phase === "pull") {
      if (state.mode === "LINEUP" || state.mode === "TURNING") frame = down(0);
      else if (state.mode === "SITTING") {
        // Keep the pull held on the sit-up beat to trigger the pivot.
        frame = state.turnDisconnected ? idle() : down(0);
      } else {
        phase = "chase";
        dragUntil = t + 0.3;
      }
    }
    if (phase === "chase") {
      if (state.mode === "READY") frame = up();
      else if (state.mode === "LIE_DOWN" || state.mode === "CHASE") {
        // Adaptive chase: stroke while the crest is still ahead, then glide
        // as it closes in, so any frame cadence arrives inside the window
        // instead of either falling behind or stroking past the crest.
        if (t >= dragUntil && t < dragUntil + 1.2) frame = left();
        else if (t >= dragUntil + 1.8 && t < dragUntil + 3.0) frame = right();
        else if (waveCrestZ(wave, t) - state.locomotion.z > 2.5) frame = up();
        else frame = idle();
      }
    }
    if (state.mode === "CHASE") lastChaseAngle = state.chaseAngle;
    state = stepSurfer(state, frame, dt, t, field, params).state;
    modes.add(state.mode);
    const yaw = state.locomotion.yaw;
    const rate = state.locomotion.yawRate;
    const dYaw = wrapAngle(yaw - prevYaw);
    const dRate = rate - prevRate;
    const edt = Math.max(dt, 1 / 60);
    const acc = dRate / edt;
    const jerk = (acc - prevAcc) / edt;
    if (state.mode !== prevMode) {
      maxStepAtTransition = Math.max(maxStepAtTransition, Math.abs(dYaw));
      maxRateJumpAtTransition = Math.max(maxRateJumpAtTransition, Math.abs(dRate));
    }
    maxDYaw = Math.max(maxDYaw, Math.abs(dYaw));
    maxRate = Math.max(maxRate, Math.abs(rate));
    maxAcc = Math.max(maxAcc, Math.abs(acc));
    if (i > 2) maxJerk = Math.max(maxJerk, Math.abs(jerk));
    // Sign flips of the yaw rate (ignoring tiny numerical noise) reveal
    // left-right oscillation; the deliberate drag reversals plus one damped
    // settle are spaced far apart.
    if (Math.abs(rate) > 0.05) {
      const s = Math.sign(rate);
      if (lastSign !== 0 && s !== lastSign) {
        signFlips++;
        minFlipGap = Math.min(minFlipGap, t - lastFlipT);
        lastFlipT = t;
      }
      lastSign = s;
    }
    maxGlance = Math.max(maxGlance, Math.abs(state.pose.glanceYaw));
    yaws.push(yaw);
    prevYaw = yaw;
    prevRate = rate;
    prevAcc = acc;
    prevMode = state.mode;
    t += dt;
    if (t > 60 || state.mode === "TAKEOFF") break;
  }
  setOutcomeOverride(null);
  return {
    maxDYaw,
    maxRate,
    maxAcc,
    maxJerk,
    signFlips,
    minFlipGap,
    maxStepAtTransition,
    maxRateJumpAtTransition,
    maxGlance,
    yaws,
    modes,
    endMode: state.mode,
    endAngle: wrapAngle(state.locomotion.yaw - Math.PI),
    lastChaseAngle,
  };
}

test("board yaw stays smooth through turn, look-back and angled takeoff at 60 fps", () => {
  const r = run([1 / 60]);
  // The script actually exercises the full sequence: seated turn -> lie-down
  // -> chase with look-back both ways -> angled catch.
  for (const m of ["TURNING", "LIE_DOWN", "CHASE", "TAKEOFF"]) {
    assert.ok(r.modes.has(m), `sequence reaches ${m} (${[...r.modes].join(",")})`);
  }
  assert.ok(r.maxGlance > 1.0, `look-back actually glances over the shoulder (${r.maxGlance.toFixed(2)} rad)`);
  // Both look-back drags leave the board on the automatic profile takeoff
  // line (15 deg funboard reef, capped at 30 deg): swipe never turns it.
  const expected = recommendedTakeoffAngle(DEFAULT_PARAMS.peelDir, DEFAULT_PARAMS);
  const cap = (BOARD_PROFILES.funboard.reef.maxTakeoffAngleDeg * Math.PI) / 180;
  assert.ok(Math.abs(r.lastChaseAngle - expected) < 1e-9,
    `auto profile takeoff line (${r.lastChaseAngle.toFixed(3)} vs ${expected.toFixed(3)})`);
  assert.ok(Math.abs(r.endAngle) <= cap + 0.02, `board stays inside the 30 deg cap (${r.endAngle.toFixed(2)})`);
  assert.ok(Math.abs(r.endAngle - expected) < 0.12,
    `board heading matches the auto profile line at takeoff (${r.endAngle.toFixed(2)})`);
  // No single-frame yaw jump, no rate spike, bounded acceleration/jerk.
  assert.ok(r.maxDYaw < 0.04, `max yaw step per frame ${r.maxDYaw.toFixed(4)} rad`);
  assert.ok(r.maxRate <= DEFAULT_PARAMS.turnRate * 1.01, `yaw rate within limit ${r.maxRate.toFixed(3)} rad/s`);
  assert.ok(r.maxAcc < 3.2, `bounded angular acceleration ${r.maxAcc.toFixed(2)} rad/s^2`);
  assert.ok(r.maxJerk < 300, `bounded angular jerk ${r.maxJerk.toFixed(1)} rad/s^3`);
  // No left/right oscillation: only deliberate reversals and one damped settle.
  assert.ok(r.signFlips <= 4, `no yaw-rate sign-flip oscillation (${r.signFlips} flips)`);
  assert.ok(r.minFlipGap > 0.4, `rate sign flips are far apart (${r.minFlipGap.toFixed(2)} s)`);
  // State transitions carry the heading through continuously.
  assert.ok(r.maxStepAtTransition < 0.02, `no yaw snap at transitions ${r.maxStepAtTransition.toFixed(4)} rad`);
  assert.ok(r.maxRateJumpAtTransition < 0.06, `no rate jump at transitions ${r.maxRateJumpAtTransition.toFixed(3)} rad/s`);
});

test("board yaw stays smooth and dt-correct under variable frame times", () => {
  const r = run([1 / 144, 1 / 60, 1 / 30, 1 / 75, 1 / 50, 1 / 120]);
  for (const m of ["TURNING", "LIE_DOWN", "CHASE", "TAKEOFF"]) {
    assert.ok(r.modes.has(m), `sequence reaches ${m} (${[...r.modes].join(",")})`);
  }
  // Frame steps scale with dt (a 30 fps frame moves more per frame than 60 fps)
  // while the underlying motion stays bounded.
  assert.ok(r.maxDYaw < 0.08, `max yaw step per frame ${r.maxDYaw.toFixed(4)} rad`);
  assert.ok(r.maxRate <= DEFAULT_PARAMS.turnRate * 1.01, `yaw rate within limit ${r.maxRate.toFixed(3)} rad/s`);
  assert.ok(r.maxAcc < 3.2, `bounded angular acceleration ${r.maxAcc.toFixed(2)} rad/s^2`);
  assert.ok(r.maxJerk < 300, `bounded angular jerk ${r.maxJerk.toFixed(1)} rad/s^3`);
  assert.ok(r.signFlips <= 4, `no yaw-rate sign-flip oscillation (${r.signFlips} flips)`);
  assert.ok(r.minFlipGap > 0.4, `rate sign flips are far apart (${r.minFlipGap.toFixed(2)} s)`);
  assert.ok(r.maxStepAtTransition < 0.02, `no yaw snap at transitions ${r.maxStepAtTransition.toFixed(4)} rad`);
  assert.ok(r.maxRateJumpAtTransition < 0.06, `no rate jump at transitions ${r.maxRateJumpAtTransition.toFixed(3)} rad/s`);
});

test("board yaw is fully decoupled from gaze yaw (glance bias and glance cap never touch it)", () => {
  const base = run([1 / 60], DEFAULT_PARAMS);
  const noBias = run([1 / 60], { ...DEFAULT_PARAMS, glanceBias: 0 });
  const wideGlance = run([1 / 60], { ...DEFAULT_PARAMS, glanceMaxYaw: 2.6 });
  const narrowGlance = run([1 / 60], { ...DEFAULT_PARAMS, glanceMaxYaw: 0.8 });
  // Gaze differs a lot between these runs...
  assert.ok(base.maxGlance > 1.0);
  assert.ok(narrowGlance.maxGlance <= 0.8 + 1e-6, `narrow glance capped ${narrowGlance.maxGlance.toFixed(2)}`);
  assert.ok(wideGlance.maxGlance > base.maxGlance + 0.2, "wider glance actually looks further");
  // ...yet the board heading trajectory is identical frame for frame.
  const n = Math.min(base.yaws.length, noBias.yaws.length, wideGlance.yaws.length, narrowGlance.yaws.length);
  let maxDiff = 0;
  for (let i = 0; i < n; i++) {
    maxDiff = Math.max(
      maxDiff,
      Math.abs(wrapAngle(base.yaws[i] - noBias.yaws[i])),
      Math.abs(wrapAngle(base.yaws[i] - wideGlance.yaws[i])),
      Math.abs(wrapAngle(base.yaws[i] - narrowGlance.yaws[i])),
    );
  }
  assert.ok(maxDiff < 1e-12, `board yaw independent of glance (max diff ${maxDiff.toExponential(2)})`);
});


test("assist steering stays critically damped and dt-correct under variable frame times", () => {
  // The chase / ride / paddle-back drives steer with an assist target heading
  // (PI + chase angle here). The arrival must be damped: no overshoot around
  // the target line and no left-right wobble, at any frame cadence.
  const dts = [1 / 144, 1 / 60, 1 / 30, 1 / 75, 1 / 50, 1 / 120];
  const desired = Math.PI + 0.35;
  const turnDir = Math.sign(wrapAngle(desired));
  const maxYawRate = DEFAULT_PARAMS.turnRate * 0.85;
  let s = createLocomotion();
  let t = 0;
  let prevYaw = s.yaw;
  let prevRate = s.yawRate;
  let prevAcc = 0;
  let maxDYaw = 0;
  let maxRate = 0;
  let maxAcc = 0;
  let maxJerk = 0;
  let flips = 0;
  let lastSign = 0;
  let overshoot = 0;
  let settle = null;
  for (let i = 0; i < 3600; i++) {
    const dt = dts[i % dts.length];
    s = stepLocomotion(s, {
      intent: createIntent(),
      mode: "CHASE",
      dt,
      params: DEFAULT_PARAMS,
      waveDrive: null,
      assist: {
        targetSpeed: 0.8,
        desiredYaw: desired,
        maxYawRate,
        effort: 1.15,
        speedTauUp: 0.42,
        speedTauDown: 0.6,
        yawTau: 0.5,
      },
    });
    const yaw = s.yaw;
    const rate = s.yawRate;
    const dYaw = Math.abs(wrapAngle(yaw - prevYaw));
    const acc = (rate - prevRate) / dt;
    const jerk = (acc - prevAcc) / dt;
    maxDYaw = Math.max(maxDYaw, dYaw);
    maxRate = Math.max(maxRate, Math.abs(rate));
    maxAcc = Math.max(maxAcc, Math.abs(acc));
    if (i > 2 && dt > 1e-4) maxJerk = Math.max(maxJerk, Math.abs(jerk));
    overshoot = Math.max(overshoot, turnDir * wrapAngle(yaw - desired));
    if (Math.abs(rate) > 0.02) {
      const sign = Math.sign(rate);
      if (lastSign !== 0 && sign !== lastSign) flips++;
      lastSign = sign;
    }
    const err = wrapAngle(desired - yaw);
    if (settle === null && Math.abs(err) < 0.03 && Math.abs(rate) < 0.05) settle = t;
    prevYaw = yaw;
    prevRate = rate;
    prevAcc = acc;
    t += dt;
    if (t > 14) break;
  }
  assert.ok(settle !== null && settle < 5.6, `assist heading settles (${settle}s)`);
  assert.ok(overshoot < 0.005, `no overshoot around the target line (${overshoot.toFixed(4)} rad)`);
  assert.equal(flips, 0, `no yaw-rate wobble (${flips} sign flips)`);
  assert.ok(maxDYaw < 0.06, `max per-frame yaw step ${maxDYaw.toFixed(4)} rad`);
  assert.ok(maxRate <= maxYawRate * 1.01, `rate within cap ${maxRate.toFixed(3)} rad/s`);
  assert.ok(maxAcc < 3.2, `bounded angular acceleration ${maxAcc.toFixed(2)} rad/s^2`);
  assert.ok(maxJerk < 300, `bounded angular jerk ${maxJerk.toFixed(1)} rad/s^3`);
  assert.ok(Math.abs(wrapAngle(desired - s.yaw)) < 0.01, "heading arrives on the line");
});

// --- Numeric yaw-twitch audit (movement layer, direct step response) --------
// A committed turn hands off to LIE_DOWN at turnCompleted. Completion is a
// signal only: it must never snap yaw or zero yawRate in one frame, and a
// later lower rate cap (tune change / tighter assist) must bleed off at the
// angular-acceleration limit instead of jumping.

const ANGULAR_ACCEL_LIMIT = Math.max(1.2, DEFAULT_PARAMS.turnRate * 4.5);
const CADENCES = [
  [1 / 60],
  [1 / 144, 1 / 60, 1 / 30, 1 / 75, 1 / 50, 1 / 120],
];

test("turn completion is continuous: no yaw or rate snap at the hand-off", () => {
  for (const dts of CADENCES) {
    let s = createLocomotion();
    let t = 0;
    let prevYaw = s.yaw;
    let prevRate = 0;
    let prevAcc = 0;
    let completion = null;
    let maxAccViolation = -Infinity;
    let maxJerk = 0;
    let flips = 0;
    let lastSign = 0;
    for (let i = 0; i < 2000; i++) {
      const dt = dts[i % dts.length];
      s = stepLocomotion(s, {
        intent: createIntent(),
        mode: "TURNING",
        dt,
        params: DEFAULT_PARAMS,
        waveDrive: null,
        turnCommitted: true,
      });
      const dYaw = Math.abs(wrapAngle(s.yaw - prevYaw));
      const dRate = Math.abs(s.yawRate - prevRate);
      maxAccViolation = Math.max(maxAccViolation, dRate - ANGULAR_ACCEL_LIMIT * dt);
      const edt = Math.max(dt, 1 / 60);
      const acc = (s.yawRate - prevRate) / edt;
      if (i > 2) maxJerk = Math.max(maxJerk, Math.abs((acc - prevAcc) / edt));
      if (Math.abs(s.yawRate) > 0.02) {
        const sign = Math.sign(s.yawRate);
        if (lastSign !== 0 && sign !== lastSign) flips++;
        lastSign = sign;
      }
      prevYaw = s.yaw;
      prevRate = s.yawRate;
      prevAcc = acc;
      t += dt;
      if (s.turnCompleted) {
        completion = {
          t,
          dYaw,
          dRate,
          jerk: i > 2 ? Math.abs((acc - prevAcc) / edt) : 0,
          rate: s.yawRate,
        };
        break;
      }
    }
    assert.ok(completion !== null, `committed turn completes (${dts.length} cadence)`);
    assert.ok(Math.abs(wrapAngle(Math.PI - s.yaw)) < TURN_COMPLETE_ANGLE + 1e-9,
      `heading arrives within the completion cone (${Math.abs(wrapAngle(Math.PI - s.yaw)).toFixed(5)})`);
    // The completion step moves by yawRate*dt (<= 0.001 rad) and changes rate
    // by <= accelLimit*dt, not by the old 0.012 rad / 0.035 rad/s snap.
    assert.ok(completion.dYaw < 0.002, `no yaw snap at completion (${completion.dYaw.toFixed(5)} rad)`);
    assert.ok(completion.dRate < 0.005, `no rate zeroing at completion (${completion.dRate.toFixed(5)} rad/s)`);
    assert.ok(completion.jerk < 10, `no jerk spike at completion (${completion.jerk.toFixed(1)} rad/s^3)`);
    assert.ok(maxAccViolation <= 1e-9, `angular acceleration never exceeds the limit (${maxAccViolation.toFixed(4)})`);
    assert.ok(maxJerk < 120, `angular jerk stays bounded (${maxJerk.toFixed(1)} rad/s^3)`);
    assert.equal(flips, 0, "no yaw-rate sign flip / oscillation around the branch cut");
  }
});

test("lower rate cap bleeds off at the angular-acceleration limit (no rate snap)", () => {
  for (const dts of CADENCES) {
    let s = createLocomotion();
    for (let i = 0; i < 72; i++) {
      s = stepLocomotion(s, {
        intent: createIntent(),
        mode: "TURNING",
        dt: 1 / 60,
        params: DEFAULT_PARAMS,
        waveDrive: null,
        turnCommitted: true,
      });
    }
    const startRate = s.yawRate;
    assert.ok(startRate > DEFAULT_PARAMS.turnRate * 0.9, `turn built momentum (${startRate.toFixed(3)})`);
    let maxDrop = 0;
    let maxAccViolation = -Infinity;
    let flips = 0;
    let lastSign = 0;
    let prevYaw = s.yaw;
    let t = 0;
    for (let i = 0; i < 600; i++) {
      const dt = dts[i % dts.length];
      const prevRate = s.yawRate;
      s = stepLocomotion(s, {
        intent: createIntent(),
        mode: "CHASE",
        dt,
        params: DEFAULT_PARAMS,
        waveDrive: null,
        assist: {
          targetSpeed: 1,
          desiredYaw: Math.PI,
          maxYawRate: 0.5,
          effort: 1,
          yawTau: 0.5,
        },
      });
      const drop = prevRate - s.yawRate;
      maxDrop = Math.max(maxDrop, Math.abs(drop));
      maxAccViolation = Math.max(maxAccViolation, Math.abs(s.yawRate - prevRate) - ANGULAR_ACCEL_LIMIT * dt);
      if (Math.abs(s.yawRate) > 0.02) {
        const sign = Math.sign(s.yawRate);
        if (lastSign !== 0 && sign !== lastSign) flips++;
        lastSign = sign;
      }
      assert.ok(Math.abs(wrapAngle(s.yaw - prevYaw)) < DEFAULT_PARAMS.turnRate * dt + 1e-9,
        "heading keeps moving continuously while the rate bleeds off");
      prevYaw = s.yaw;
      t += dt;
      if (t > 5) break;
    }
    assert.ok(maxDrop <= ANGULAR_ACCEL_LIMIT * (1 / 144) + 1e-9,
      `first-frame rate drop is acceleration-limited (${maxDrop.toFixed(4)} rad/s)`);
    assert.ok(maxAccViolation <= 1e-9, `no angular-acceleration violation (${maxAccViolation.toFixed(4)})`);
    assert.equal(flips, 0, "rate decays without reversing");
    assert.ok(Math.abs(s.yawRate) < 0.002, `rate settles below the new cap (${s.yawRate.toFixed(4)})`);
    assert.ok(Math.abs(wrapAngle(Math.PI - s.yaw)) < 0.01, "heading arrives on the assist line");
  }
});
