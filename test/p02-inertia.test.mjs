import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  buildDragFrame,
  classifyDrag,
  idleFrame,
} from "../src/input.ts";
import { createIntent, stepIntent } from "../src/intent.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { wrapAngle } from "../src/state-machine.ts";
import {
  ACCEL_TAU,
  GLIDE_TAU,
  STOP_SPEED,
  createLocomotion,
  stepLocomotion,
} from "../src/movement.ts";

const VIEW = 320;
const DT = 1 / 60;
const drag = (dx, dy, speed = 180) => buildDragFrame(true, dx, dy, speed, VIEW);
const idle = () => idleFrame();
const EMPTY_FIELD = { activeWavesAt: () => [] };

function run(state, frame, seconds, field = null) {
  let res = { state, takeoff: false };
  const steps = Math.round(seconds / DT);
  for (let i = 0; i < steps; i++) {
    res = stepSurfer(res.state, frame, DT, i * DT, field, DEFAULT_PARAMS);
  }
  return res.state;
}

test("drag sectors: up paddle, diagonal positioning, down turn, dead zone idle", () => {
  assert.equal(classifyDrag(0, -40), "paddle");
  assert.equal(classifyDrag(8, -60), "paddle");
  assert.equal(classifyDrag(50, -50), "positioning");
  assert.equal(classifyDrag(-60, -30), "positioning");
  assert.equal(classifyDrag(0, 60), "turn");
  assert.equal(classifyDrag(-12, 50), "turn");
  assert.equal(classifyDrag(3, 4), "idle");

  const up = drag(0, -200);
  assert.equal(up.action, "paddle");
  assert.equal(up.distance, 1);
  assert.ok(Math.abs(up.dirY + 1) < 1e-9);
  const half = drag(0, -80);
  assert.ok(half.distance > 0.2 && half.distance < 0.7, `distance ${half.distance}`);
  const down = drag(0, 200);
  assert.equal(down.action, "turn");
});

test("intent is continuous: pointer speed changes intent rate, release decays gradually", () => {
  const slow = stepIntent(createIntent(), drag(0, -200, 20), DT);
  const fast = stepIntent(createIntent(), drag(0, -200, 1500), DT);
  assert.ok(fast.forward > slow.forward * 1.5, `fast ${fast.forward} slow ${slow.forward}`);

  let intent = createIntent();
  for (let i = 0; i < 120; i++) intent = stepIntent(intent, drag(0, -200), DT);
  assert.ok(intent.forward > 0.9 && intent.effort > 0.9);
  assert.equal(intent.release, 0);
  const before = intent.forward;
  const released = stepIntent(intent, idle(), DT);
  assert.ok(released.forward > before * 0.9, "release must not snap the intent to zero");
  assert.ok(released.release > 0 && released.release < 0.2, `release ${released.release}`);
  for (let i = 0; i < 180; i++) intent = stepIntent(intent, idle(), DT);
  assert.ok(intent.forward < 0.05 && intent.effort < 0.05);
  assert.ok(intent.release > 0.95);
});

test("locomotion: progressive acceleration, natural deceleration, smooth stop", () => {
  let state = createSurfer();
  state = stepSurfer(state, drag(0, -200), DT, 0, null, DEFAULT_PARAMS).state;
  assert.equal(state.mode, "PADDLE");
  assert.ok(state.locomotion.speed > 0 && state.locomotion.speed < 0.15, `first frame speed ${state.locomotion.speed}`);
  // Arm-first chain (2027-01-02): the stroke thrust reaches the board only
  // through the movement layer's transport delay + low-pass integrator, so
  // after 1.0 s the board has built ~25% of cruise (measured 0.368 m/s);
  // progressive acceleration still holds and no instant max speed.
  state = run(state, drag(0, -200), 1.0);
  assert.ok(state.locomotion.speed > 0.3, `speed builds ${state.locomotion.speed}`);
  assert.ok(state.locomotion.speed < DEFAULT_PARAMS.paddleSpeed * 0.78, "no instant max speed");
  assert.ok(state.locomotion.acceleration > 0);
  state = run(state, drag(0, -200), 6.0);
  // Prone paddling at full drag cruises just under paddleSpeed (ACCEL_TAU
  // has long converged after ~7 s).
  assert.ok(state.locomotion.speed > DEFAULT_PARAMS.paddleSpeed * 0.8, `cruise ${state.locomotion.speed}`);
  assert.ok(state.locomotion.speed < DEFAULT_PARAMS.paddleSpeed * 1.01, "no overspeed");

  // Release: coast with inertia, then come to an exact stop (no drift).
  const cruise = state.locomotion.speed;
  const beforePos = { x: state.locomotion.x, z: state.locomotion.z };
  state = stepSurfer(state, idle(), DT, 100, null, DEFAULT_PARAMS).state;
  assert.equal(state.mode, "LINEUP");
  assert.ok(state.locomotion.speed > cruise * 0.98, "release does not stop instantly");
  state = run(state, idle(), 0.5);
  assert.ok(state.locomotion.speed < cruise * 0.95 && state.locomotion.speed > cruise * 0.5, "natural deceleration");
  assert.ok(state.locomotion.z < beforePos.z, "still gliding from inertia");
  state = run(state, idle(), 12);
  assert.equal(state.locomotion.speed, 0);
  const stopped = { x: state.locomotion.x, z: state.locomotion.z };
  state = run(state, idle(), 3);
  assert.equal(state.locomotion.x, stopped.x, "position holds after stop");
  assert.equal(state.locomotion.z, stopped.z, "position holds after stop");
});

test("idle lineup anchor: no input means no drift forever", () => {
  let state = createSurfer();
  const field = { activeWavesAt: () => [] };
  for (let i = 0; i < 6000; i++) {
    const res = stepSurfer(state, idle(), DT, i * DT, field, DEFAULT_PARAMS);
    assert.equal(res.takeoff, false);
    state = res.state;
    assert.equal(state.locomotion.x, 0, `x drifted at ${i * DT}s`);
    assert.equal(state.locomotion.z, 0, `z drifted at ${i * DT}s`);
    assert.equal(state.locomotion.yaw, 0, "yaw drifted at lineup");
    assert.equal(state.locomotion.speed, 0);
    assert.equal(state.mode, "LINEUP");
  }
  assert.equal(state.pose.popUp, 0);
});

test("inertia layers: gaze leads, body delays, board follows by inertia", () => {
  // Hold the pull-back past the 0.8 s anticipation to trigger the seated
  // pivot; the yaw then sweeps with the documented lag chain (gaze > body >
  // board).
  let state = createSurfer();
  state = stepSurfer(state, drag(0, 200), DT, 0, null, DEFAULT_PARAMS).state;
  assert.equal(state.mode, "SITTING", "down swipe sits up immediately");
  assert.equal(state.pose.sit, 1, "body action is immediate on input");
  let triggerStep = -1;
  for (let i = 1; i <= 180; i++) {
    state = stepSurfer(state, drag(0, 200), DT, i * DT, null, DEFAULT_PARAMS).state;
    if (state.mode === "TURNING") {
      triggerStep = i;
      break;
    }
  }
  assert.ok(triggerStep > 0, "held pull triggers the pivot");
  assert.ok(
    Math.abs(triggerStep * DT - DEFAULT_PARAMS.turnHold) <= 2 * DT + 1e-9,
    `pivot triggers on the 0.8 s anticipation beat (${(triggerStep * DT).toFixed(3)} s)`,
  );
  // Board heading cannot snap: the entry frame yaw/rate are small.
  assert.ok(state.locomotion.yaw > 0 && state.locomotion.yaw < 0.02, `first yaw ${state.locomotion.yaw}`);
  assert.ok(state.locomotion.yawRate < DEFAULT_PARAMS.turnRate * 0.15, `first yawRate ${state.locomotion.yawRate}`);
  // Step 0.2 s into the pivot and compare the lag chain.
  for (let k = 1; k <= 12; k++) {
    state = stepSurfer(state, drag(0, 200), DT, (triggerStep + k) * DT, null, DEFAULT_PARAMS).state;
  }
  const gaze = Math.abs(state.pose.gazeYaw);
  const body = Math.abs(state.pose.bodyYaw);
  const board = Math.abs(state.pose.boardYaw);
  assert.ok(gaze > body && body > board, `lag chain gaze=${gaze} body=${body} board=${board}`);
  assert.equal(state.pose.boardYaw, state.locomotion.yaw);
  // Velocity/heading are outputs of actual movement, so pose effort is delayed too.
  const poseEffortBefore = state.pose.effort;
  state = stepSurfer(state, drag(0, 200), DT, (triggerStep + 13) * DT, null, DEFAULT_PARAMS).state;
  assert.ok(state.pose.effort >= poseEffortBefore - 1e-9);
});

test("diagonal drag positions sideways with forward component", () => {
  let state = createSurfer();
  const diag = drag(130, -130);
  assert.equal(diag.action, "positioning");
  state = stepSurfer(state, diag, DT, 0, null, DEFAULT_PARAMS).state;
  assert.equal(state.mode, "POSITIONING");
  // Arm-first chain (2027-01-02): diagonal steering force is delayed +
  // integrated like forward thrust, so allow 2.4 s for the board to displace
  // the same >0.05 m laterally (the invariant is unchanged).
  state = run(state, diag, 2.4);
  assert.equal(state.mode, "POSITIONING");
  assert.ok(state.locomotion.speed > 0.2, "diagonal paddle moves forward");
  assert.ok(state.locomotion.x > 0.05, `lateral x ${state.locomotion.x}`);
  assert.ok(state.locomotion.z < -0.2, `forward z ${state.locomotion.z}`);
  assert.ok(state.locomotion.yaw > 0);
});


// --- Fine-grained inertia audit (docs/movement-inertia.md) -----------------
// Direct movement-layer step-response tests: documented time constants,
// interruptibility and critically damped assist steering.

const idleIntent = () => createIntent();
const held = (action, patch = {}) => ({
  ...createIntent(),
  active: true,
  action,
  distance: 1,
  effort: 1,
  ...patch,
});
const loco = (prev, overrides = {}) =>
  stepLocomotion(prev, {
    intent: idleIntent(),
    mode: "LINEUP",
    dt: DT,
    params: DEFAULT_PARAMS,
    waveDrive: null,
    ...overrides,
  });

test("movement time constants match the documented exponential accel/glide law", () => {
  const target = DEFAULT_PARAMS.paddleSpeed; // constant drive at full paddle speed
  const nAccel = Math.round(ACCEL_TAU / DT);
  assert.ok(Math.abs(nAccel * DT - ACCEL_TAU) < 1e-9, "ACCEL_TAU aligns with a frame count");

  // The speed law itself is a pure exponential with ACCEL_TAU. Manual arm
  // paddling multiplies its target by the periodic stroke curve (covered in
  // paddling-stroke-curve.test.mjs), so the bare law is checked with a
  // constant prescribed drive (assist path, which is never stroke-modulated).
  let s = createLocomotion();
  const drive = { targetSpeed: target, desiredYaw: 0, maxYawRate: 0, effort: 1 };
  for (let i = 0; i < nAccel; i++) s = loco(s, { mode: "PADDLE", assist: drive });
  assert.ok(
    Math.abs(s.speed / target - (1 - Math.exp(-1))) < 1e-9,
    `speed after ACCEL_TAU is 63.2% of target (${(s.speed / target).toFixed(6)})`,
  );
  assert.ok(s.acceleration > 0, "acceleration reported while speeding up");

  // Release: glide decay with GLIDE_TAU, monotonic, never reverses.
  const cruise = s.speed;
  const nGlide = Math.round(GLIDE_TAU / DT);
  let prevSpeed = cruise;
  for (let i = 0; i < nGlide; i++) {
    s = loco(s, { mode: "LINEUP" });
    assert.ok(s.speed <= prevSpeed + 1e-12, "glide decays monotonically");
    assert.ok(s.speed >= 0, "speed never goes negative");
    prevSpeed = s.speed;
  }
  assert.ok(
    Math.abs(s.speed / cruise - Math.exp(-1)) < 1e-9,
    `speed after GLIDE_TAU is 36.8% of cruise (${(s.speed / cruise).toFixed(6)})`,
  );

  // STOP_SPEED cutoff stops the board exactly, then position holds.
  let t = GLIDE_TAU;
  let stoppedAt = null;
  let stopX = 0;
  let stopZ = 0;
  for (let i = 0; i < 900; i++) {
    s = loco(s, { mode: "LINEUP" });
    t += DT;
    if (s.speed === 0 && stoppedAt === null) {
      stoppedAt = t;
      stopX = s.x;
      stopZ = s.z;
    }
  }
  const expectedStop = GLIDE_TAU * Math.log(cruise / STOP_SPEED);
  assert.ok(stoppedAt !== null, "board comes to rest");
  assert.ok(
    Math.abs(stoppedAt - expectedStop) <= 2 * DT,
    `stop time matches tau*ln(v/STOP_SPEED): ${stoppedAt.toFixed(3)} vs ${expectedStop.toFixed(3)}`,
  );
  assert.equal(s.x, stopX, "no residual drift after stop");
  assert.equal(s.z, stopZ, "no residual drift after stop");
});

test("releasing steering input decays heading rate smoothly without a snap", () => {
  let s = createLocomotion();
  const diag = held("positioning", { dirX: 1, lateral: 1, forward: 0 });
  for (let i = 0; i < 120; i++) s = loco(s, { intent: diag, mode: "POSITIONING" });
  const steadyRate = s.yawRate;
  const steadyYaw = s.yaw;
  assert.ok(steadyRate > 0.8, `steering reaches its rate cap (${steadyRate.toFixed(3)})`);
  let prevRate = steadyRate;
  let prevYaw = steadyYaw;
  let maxDrop = 0;
  for (let i = 0; i < 90; i++) {
    s = loco(s, { intent: idleIntent(), mode: "LINEUP" });
    assert.ok(s.yawRate <= prevRate + 1e-12 && s.yawRate >= 0, "rate decays monotonically");
    maxDrop = Math.max(maxDrop, prevRate - s.yawRate);
    assert.ok(Math.abs(wrapAngle(s.yaw - prevYaw)) <= DEFAULT_PARAMS.turnRate * DT + 1e-9);
    prevRate = s.yawRate;
    prevYaw = s.yaw;
  }
  assert.ok(maxDrop < 0.12, `first-frame rate drop is inertia-limited (${maxDrop.toFixed(3)} rad/s)`);
  assert.ok(prevYaw > steadyYaw + 0.05, "heading keeps moving while the rate decays");
  assert.ok(Math.abs(s.yawRate) < 0.002, "heading rate settles to rest");
});

test("assist steering is critically damped: no overshoot, wobble or slow ringing", () => {
  function assistRun(desiredYaw, { yawTau = 0.5, maxYawRate = 1.19, dt = DT, seconds = 12 } = {}) {
    let s = createLocomotion();
    const dir = desiredYaw >= 0 ? 1 : -1;
    let overshoot = 0;
    let rateFlips = 0;
    let lastSign = 0;
    let settle = null;
    let maxRate = 0;
    let maxAcc = 0;
    let prevRate = 0;
    const steps = Math.round(seconds / dt);
    for (let i = 0; i < steps; i++) {
      s = stepLocomotion(s, {
        intent: idleIntent(),
        mode: "PADDLE",
        dt,
        params: DEFAULT_PARAMS,
        waveDrive: null,
        assist: {
          targetSpeed: 0,
          desiredYaw,
          maxYawRate,
          effort: 0.2,
          yawTau,
          speedTauUp: 0.42,
          speedTauDown: 0.6,
        },
      });
      const err = wrapAngle(desiredYaw - s.yaw);
      overshoot = Math.max(overshoot, dir * wrapAngle(s.yaw - desiredYaw));
      maxRate = Math.max(maxRate, Math.abs(s.yawRate));
      maxAcc = Math.max(maxAcc, Math.abs((s.yawRate - prevRate) / dt));
      prevRate = s.yawRate;
      if (Math.abs(s.yawRate) > 0.02) {
        const sign = Math.sign(s.yawRate);
        if (lastSign !== 0 && sign !== lastSign) rateFlips++;
        lastSign = sign;
      }
      const t = (i + 1) * dt;
      if (settle === null && Math.abs(err) < 0.03 && Math.abs(s.yawRate) < 0.05) settle = t;
    }
    return { yaw: s.yaw, yawRate: s.yawRate, overshoot, rateFlips, settle, maxRate, maxAcc };
  }

  // Covers the three real assist drives: chase (0.5 s), riding (0.45 s),
  // paddle-back (0.35 s), plus a full shoreward half-turn and a negative turn.
  const cases = [
    { desired: Math.PI / 2, yawTau: 0.5, maxYawRate: 1.19, maxSettle: 3.8 },
    { desired: Math.PI, yawTau: 0.5, maxYawRate: 1.19, maxSettle: 5.5 },
    { desired: -Math.PI / 2, yawTau: 0.5, maxYawRate: 1.19, maxSettle: 3.8 },
    { desired: Math.PI / 2, yawTau: 0.45, maxYawRate: 1.4, maxSettle: 3.5 },
    { desired: Math.PI / 2, yawTau: 0.35, maxYawRate: 2.24, maxSettle: 2.8 },
  ];
  for (const c of cases) {
    const r = assistRun(c.desired, { yawTau: c.yawTau, maxYawRate: c.maxYawRate });
    const label = `desired=${c.desired.toFixed(2)} tau=${c.yawTau} cap=${c.maxYawRate}`;
    assert.ok(r.overshoot < 0.005, `${label}: no heading overshoot (${r.overshoot.toFixed(4)} rad)`);
    assert.equal(r.rateFlips, 0, `${label}: no yaw-rate sign flips / wobble (${r.rateFlips})`);
    assert.ok(r.settle !== null && r.settle < c.maxSettle, `${label}: settles in ${r.settle}s`);
    assert.ok(Math.abs(wrapAngle(c.desired - r.yaw)) < 0.002, `${label}: heading arrives`);
    assert.ok(r.maxRate <= c.maxYawRate * 1.01, `${label}: rate within cap ${r.maxRate.toFixed(3)}`);
    assert.ok(r.maxAcc <= DEFAULT_PARAMS.turnRate * 4.5 + 1e-6, `${label}: accel bounded ${r.maxAcc.toFixed(2)}`);
  }
});

test("mode interrupts blend from the actual state: continuous heading and speed", () => {
  const maxTurn = DEFAULT_PARAMS.turnRate;
  const accelLimit = Math.max(1.2, maxTurn * 4.5);
  let s = createLocomotion();
  const paddle = held("paddle", { forward: 1 });
  for (let i = 0; i < 90; i++) s = loco(s, { intent: paddle, mode: "PADDLE" });

  // Forward -> committed turn: speed bleeds off by inertia, yaw starts small.
  const cruise = s.speed;
  const yawBefore = s.yaw;
  s = loco(s, { intent: held("turn", { turn: 1 }), mode: "TURNING", turnCommitted: true });
  assert.ok(s.speed < cruise && s.speed > cruise * 0.97, `turn eases speed (${s.speed.toFixed(3)})`);
  const firstTurnStep = Math.abs(wrapAngle(s.yaw - yawBefore));
  assert.ok(firstTurnStep > 0 && firstTurnStep <= maxTurn * DT + 1e-9, "turn starts from rest");
  assert.ok(Math.abs(s.yawRate) <= accelLimit * DT + 1e-9, "first turn rate is acceleration-limited");

  let prev = s;
  let maxYawStep = 0;
  let maxRateStep = 0;
  let maxSpeedStep = 0;
  let speedWhenAborted = 0;

  function advance(next, label) {
    const dYaw = Math.abs(wrapAngle(next.yaw - prev.yaw));
    const dRate = Math.abs(next.yawRate - prev.yawRate);
    const dSpeed = Math.abs(next.speed - prev.speed);
    maxYawStep = Math.max(maxYawStep, dYaw);
    maxRateStep = Math.max(maxRateStep, dRate);
    maxSpeedStep = Math.max(maxSpeedStep, dSpeed);
    assert.ok(dYaw <= maxTurn * DT + 1e-9, `${label}: yaw step ${dYaw}`);
    assert.ok(dRate <= accelLimit * DT + 1e-9, `${label}: rate jump ${dRate}`);
    assert.ok(Number.isFinite(next.x) && Number.isFinite(next.z), `${label}: finite pose`);
    assert.ok(next.speed >= 0, `${label}: no reverse speed`);
    prev = next;
  }

  // Held committed turn for 0.5 s.
  for (let i = 0; i < 30; i++) {
    s = loco(s, { intent: held("turn", { turn: 1 }), mode: "TURNING", turnCommitted: true });
    advance(s, "turn");
  }
  assert.ok(Math.abs(s.yawRate) > 0.5, "turn builds heading rate");

  // Interrupt mid-turn with an abort back seaward: rate reverses smoothly.
  for (let i = 0; i < 30; i++) {
    s = loco(s, {
      intent: held("turn", { turn: 1 }),
      mode: "TURNING",
      turnBack: true,
      turnCommitted: true,
    });
    advance(s, "turnBack");
  }
  if (s.yawRate < 0) assert.ok(s.yawRate > -maxTurn, "abort respects rate cap");

  // Interrupt into manual paddle: heading settles, speed builds smoothly.
  speedWhenAborted = s.speed;
  let firstPaddle = loco(s, { intent: paddle, mode: "PADDLE" });
  advance(firstPaddle, "paddle");
  assert.ok(firstPaddle.speed > 0 && firstPaddle.speed < speedWhenAborted + 0.05, "paddle resumes smoothly");
  for (let i = 0; i < 90; i++) {
    s = loco(s, { intent: paddle, mode: "PADDLE" });
    advance(s, "paddle");
  }
  assert.ok(Math.abs(s.yawRate) < 0.002, "heading rate settles to zero after interrupt");

  // Interrupt to idle: coast, no instant stop or reversal.
  const beforeIdle = s;
  let released = loco(s, { intent: idleIntent(), mode: "LINEUP" });
  advance(released, "release");
  assert.ok(released.speed < beforeIdle.speed && released.speed > beforeIdle.speed * 0.95, "release coasts");
  assert.ok(maxYawStep <= maxTurn * DT + 1e-9);
  assert.ok(maxRateStep <= accelLimit * DT + 1e-9);
  assert.ok(maxSpeedStep <= 0.03, `speed steps stay smooth (${maxSpeedStep.toFixed(4)})`);
});

test("graceful accel/decel: continuous acceleration, coasting when wave drive vanishes", () => {
  const cadences = [
    [DT],
    [1 / 144, 1 / 60, 1 / 30, 1 / 75, 1 / 50, 1 / 120],
  ];
  for (const dts of cadences) {
    let s = createLocomotion();
    let t = 0;
    let prevAcc = 0;
    let maxAcc = 0;
    let maxAccStep = 0;
    let accelMonotonic = true;
    let glideMonotonic = true;
    let prevAccelSpeed = 0;
    let prevGlideSpeed = Infinity;
    let coastStartedAt = null;
    let coastStartSpeed = 0;
    for (let i = 0; i < 4000; i++) {
      const dt = dts[i % dts.length];
      // 0-1.25s paddle up, 1.25-2.5s coast to rest, 2.5-4.5s wave drive,
      // then TAKEOFF with the wave gone: the board must coast, not freeze.
      const mode = t < 1.25 ? "PADDLE" : t < 2.5 ? "LINEUP" : "TAKEOFF";
      const waveDrive = mode === "TAKEOFF" && t < 4.5
        ? { strength: 1, driveSpeed: 4 }
        : null;
      s = stepLocomotion(s, {
        intent: mode === "PADDLE" ? held("paddle", { forward: 1 }) : idleIntent(),
        mode,
        dt,
        params: DEFAULT_PARAMS,
        waveDrive,
      });
      const accStep = Math.abs(s.acceleration - prevAcc);
      maxAcc = Math.max(maxAcc, Math.abs(s.acceleration));
      maxAccStep = Math.max(maxAccStep, accStep);
      assert.ok(Number.isFinite(s.speed) && s.speed >= 0, "speed stays finite and non-negative");
      if (mode === "PADDLE" && t < 1.2) {
        if (s.speed + 1e-9 < prevAccelSpeed) accelMonotonic = false;
        prevAccelSpeed = s.speed;
      }
      if (mode === "LINEUP") {
        if (s.speed > prevGlideSpeed + 1e-9) glideMonotonic = false;
        prevGlideSpeed = s.speed;
      }
      if (mode === "TAKEOFF" && !waveDrive) {
        if (coastStartedAt === null) {
          coastStartedAt = t;
          coastStartSpeed = s.speed;
        }
        if (s.speed > coastStartSpeed + 1e-9) glideMonotonic = false;
        coastStartSpeed = s.speed;
      }
      prevAcc = s.acceleration;
      t += dt;
      if (t > 18) break;
    }
    assert.ok(accelMonotonic, "paddle acceleration is progressive and monotonic");
    assert.ok(glideMonotonic, "coasting never accelerates or reverses");
    assert.ok(maxAcc < 2.5, `linear acceleration stays bounded (${maxAcc.toFixed(3)} m/s^2)`);
    assert.ok(maxAccStep < 0.4, `reported acceleration is continuous (${maxAccStep.toFixed(4)} m/s^2/frame)`);
    assert.ok(coastStartedAt !== null && s.speed === 0,
      `board coasts to an exact stop after wave drive vanishes (${s.speed.toFixed(4)} m/s)`);
  }
});

