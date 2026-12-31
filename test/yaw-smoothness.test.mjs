import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { wrapAngle } from "../src/state-machine.ts";
import { createWave, waveCrestZ, waveStartTime } from "../src/wave.ts";
import { createIntent } from "../src/intent.ts";
import { createLocomotion, stepLocomotion } from "../src/movement.ts";

// Numeric smoothness regression for the board heading: a full turn + look-back
// + angled takeoff must never twitch, snap or oscillate. The board yaw comes
// only from the movement layer (rate + acceleration limited, dt-correct) and
// is fully decoupled from gaze.

const VIEW = 320;
const down = (dx = 0) => buildDragFrame(true, dx, 200, 180, VIEW);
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
 * Scripted run: sit -> pull down (seated turn) -> release -> auto chase with
 * look-back left, then look-back right (reversing the angled takeoff line),
 * then hands-free into the catch. `dts[i % dts.length]` gives the frame time
 * (variable dt). Derivatives use an effective frame time floored at 1/60 s so
 * short frames do not amplify finite-difference noise.
 */
function run(dts, params = DEFAULT_PARAMS) {
  const wave = makeWave();
  const field = makeField(wave);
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
    if (phase === "wait" && t >= 10 && state.mode === "LINEUP") phase = "turn";
    if (phase === "turn") {
      if (state.mode === "TURNING" || state.mode === "LINEUP") frame = down(0);
      else {
        phase = "chase";
        dragUntil = t + 0.3;
      }
    }
    if (phase === "chase" && (state.mode === "LIE_DOWN" || state.mode === "CHASE")) {
      if (t >= dragUntil && t < dragUntil + 1.2) frame = left();
      else if (t >= dragUntil + 1.8 && t < dragUntil + 3.0) frame = right();
      else frame = idle();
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
  // The right drag reverses the line: the surfer catches on a right angle.
  assert.ok(r.lastChaseAngle > 0.6, `takeoff on an angled line (${r.lastChaseAngle.toFixed(2)})`);
  assert.ok(r.endAngle > 0.3, `board heading angled at takeoff (${r.endAngle.toFixed(2)})`);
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
