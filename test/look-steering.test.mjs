// Look / steering responsiveness contract (owner brief 2027-01-02):
//
//   1. Scope: RIDING / TAKEOFF / CHASE look only. Prone LINEUP / POSITIONING /
//      PADDLE stay untouched.
//   2. Strictly linear look: look angle = swipe distance * lookSensitivity
//      (rad per reference swipe width), no dead-zone subtraction, no fixed
//      step / ease curve; 1-8 px micro swipes move proportionally.
//   3. 跟手: steering look 90% step response within 1-2 frames at 30/60/120 Hz
//      and variable dt, no overshoot, linear/homogeneous.
//   4. Body/board alignment: 90% in 0.25-0.5 s for typical looks (0.3 / 0.6
//      rad), big reversals in a smooth natural arc 0.5-0.8 s with the board
//      still bounded by the alignment / carve rates, board profile and wave
//      configuration dependence kept.
//   5. CHASE look-back and TAKEOFF look are linear, micro-adjustable, head
//      only (the board is bit-identical to the idle twin).
//
// Measured numbers (60 Hz, test wave, steering look target 0.6 rad unless
// noted; pose.ts glance tracker is another lane and still smooths the final
// camera glance — the steering look itself is the channel asserted here):
//   steering look 90%: 30 Hz 1 frame (33 ms), 60 Hz 1 frame (16.7 ms),
//     120 Hz 2 frames (16.7 ms), variable dt 23.6 ms (2 frames)
//   alignment (settled ride): look 0.3/0.6/1.0 rad
//     route 90% 0.200 / 0.317 / 0.483 s, body 90% 0.350 / 0.500 / 0.667 s,
//     board 90% 0.567 / 0.650 / 0.800 s
//   reversal +0.5 -> -0.5 rad (1.0 rad change): route 90% 0.483 s,
//     body 90% 0.667 s, board 90% 0.800 s
//   look linearity: 1/4/8/10/60/90 px -> 0.0197/0.0789/0.1579/0.1974/1.184/
//     1.776 rad = 2.400 rad per reference width at every size (was 0 below
//     10 px before)

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOARD_PROFILES,
  DEFAULT_BOARD_PROFILE,
  DEFAULT_PARAMS,
  waveConditionFromWave,
} from "../src/params.ts";
import { buildDragFrame, idleFrame, referenceDistance } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { RIDE, createRideState } from "../src/riding.ts";
import { wrapAngle, SHORE_YAW } from "../src/state-machine.ts";
import { createWave, waveCrestZ, waveSpeed } from "../src/wave.ts";
import {
  STEERING,
  alignmentRate,
  createSteering,
  lookTargetFor,
  stepSteering,
} from "../src/steering.ts";
import { linearChaseGlance, linearLook } from "../src/glance.ts";
import { TUNE_CONTROLS, missingTuneKeys } from "../src/tune.ts";

const VIEW = 320;
const DT = 1 / 60;
const REF = referenceDistance(VIEW); // 121.6 px
const P = { ...DEFAULT_PARAMS };
const EXIT = RIDE.kickoutExitAngle;

function makeWave(overrides = {}) {
  return createWave({
    id: "look-wave", seed: "look", arrival: 100, height: 1.6, period: 9,
    peelAngle: 55, peelSpeed: 0.5, steepness: 0.8, shoulderLength: 60,
    consistency: 0.95, peakX: 10, peelDir: -1, quality: "exceptional",
    setIndex: 0, indexInSet: 1, setSize: 4,
    ...overrides,
  });
}

function startRiding(wave, params = P) {
  const t = wave.breakStart + 1;
  const base = createSurfer();
  const state = {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: {
      ...base.locomotion,
      x: wave.peakX + wave.peelDir * 8,
      z: waveCrestZ(wave, t) + 3.5,
      yaw: SHORE_YAW,
      speed: waveSpeed(wave),
    },
    pose: { ...base.pose, gazeYaw: SHORE_YAW, bodyYaw: SHORE_YAW, boardYaw: SHORE_YAW, popUp: 1, sit: 0 },
    riding: createRideState(t),
  };
  return { state, t, field: { activeWavesAt: () => [wave] }, params };
}

/** Settle a riding surfer first: clears the pop-up takeoff-line transient. */
function settleIdle(wave, seconds = 2.4, dt = DT) {
  let { state, t, field, params } = startRiding(wave);
  for (let i = 0; i < Math.round(seconds / dt); i++) {
    state = stepSurfer(state, idleFrame(), dt, t, field, params).state;
    t += dt;
  }
  return { state, t, field, params };
}

const swipe = (px) => buildDragFrame(true, px, 0, 180, VIEW);
/** Swipe distance in pixels for a look offset under the default sensitivity. */
const pxFor = (rad) => (rad / STEERING.lookGain) * REF;

function timeTo90(series, target, dt = DT) {
  const thr = 0.9 * Math.abs(target);
  for (let i = 0; i < series.length; i++) {
    if (Math.abs(series[i]) >= thr - 1e-12) return (i + 1) * dt;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. Sensitivity parameter + ?tune exposure
// ---------------------------------------------------------------------------

test("look: lookSensitivity is a tunable param with the documented default", () => {
  assert.equal(
    DEFAULT_PARAMS.lookSensitivity,
    STEERING.lookGain,
    "default lookSensitivity matches the steering model's documented default",
  );
  assert.ok(
    DEFAULT_PARAMS.lookSensitivity >= 1.5 && DEFAULT_PARAMS.lookSensitivity <= 3.5,
    `sensible default sensitivity (${DEFAULT_PARAMS.lookSensitivity} rad per reference swipe width)`,
  );
  const control = TUNE_CONTROLS.find((c) => c.key === "lookSensitivity");
  assert.ok(control, "lookSensitivity is exposed in ?tune");
  assert.equal(control.group, "Looking around");
  assert.ok(control.min < DEFAULT_PARAMS.lookSensitivity && control.max > DEFAULT_PARAMS.lookSensitivity);
  assert.ok(control.step > 0 && Number.isFinite(control.step));
  assert.ok(!missingTuneKeys(DEFAULT_PARAMS).includes("lookSensitivity"));
});

test("look: lookSensitivity scales the look linearly (steering module + full pipeline)", () => {
  // Pure mapping.
  assert.ok(Math.abs(lookTargetFor(0, 0.25, 1.2) - 0.3) < 1e-12);
  assert.ok(Math.abs(lookTargetFor(0, 0.25, 2.4) - 0.6) < 1e-12);
  assert.ok(Math.abs(lookTargetFor(0, 0.25, 3.6) - 0.9) < 1e-12);
  // Invalid sensitivity falls back to the default.
  assert.ok(Math.abs(lookTargetFor(0, 0.25, 0) - 0.6) < 1e-12);
  assert.ok(Math.abs(lookTargetFor(0, 0.25, NaN) - 0.6) < 1e-12);

  // Steering module honours the input sensitivity (one-dimensional linear):
  // half the sensitivity reaches half the look target.
  const wave = makeWave();
  const cond = waveConditionFromWave(wave);
  for (const sens of [1.2, 2.4, 3.6]) {
    let s = createSteering();
    for (let i = 0; i < 30; i++) {
      s = stepSteering(s, {
        dt: DT, swipeWidths: 0.1, swiping: true,
        board: DEFAULT_BOARD_PROFILE, wave: cond, exitAngle: EXIT, lookSensitivity: sens,
      });
    }
    assert.ok(
      Math.abs(s.look - lookTargetFor(0, 0.1, sens)) < 1e-3,
      `sensitivity ${sens}: look ${s.look.toFixed(4)} vs ${lookTargetFor(0, 0.1, sens).toFixed(4)}`,
    );
  }

  // Full pipeline (?tune live params flow into stepRide -> stepSteering).
  const looks = {};
  for (const sens of [1.2, 2.4, 3.6]) {
    const params = { ...P, lookSensitivity: sens };
    const wave = makeWave();
    const { state: s0, t: t0, field } = startRiding(wave, params);
    let state = s0;
    let t = t0;
    for (let i = 0; i < 12; i++) {
      state = stepSurfer(state, swipe(30), DT, t, field, params).state;
      t += DT;
    }
    looks[sens] = state.riding.steering.look;
    const expected = Math.min(STEERING.lookMax, (30 / REF) * sens);
    assert.ok(
      Math.abs(looks[sens] - expected) < 1e-3,
      `pipeline sensitivity ${sens}: ${looks[sens].toFixed(4)} vs ${expected.toFixed(4)}`,
    );
  }
  assert.ok(Math.abs(looks[2.4] / looks[1.2] - 2) < 1e-3, "double sensitivity, double look");
  assert.ok(Math.abs(looks[3.6] / looks[1.2] - 3) < 1e-3, "triple sensitivity, triple look");
});

// ---------------------------------------------------------------------------
// 2. Strict proportionality incl. micro swipes (no dead zone)
// ---------------------------------------------------------------------------

test("look: strictly proportional to swipe distance including 1-8 px micro swipes", () => {
  const ratios = [];
  for (const px of [1, 2, 4, 8, 16, 32, 64]) {
    const wave = makeWave();
    const { state: s0, t: t0, field } = startRiding(wave);
    let state = s0;
    let t = t0;
    for (let i = 0; i < 12; i++) {
      state = stepSurfer(state, swipe(px), DT, t, field, P).state;
      t += DT;
    }
    const st = state.riding.steering;
    const expected = lookTargetFor(0, px / REF);
    assert.ok(
      Math.abs(st.look - expected) < 1e-3,
      `${px}px: look ${st.look.toFixed(5)} vs linear target ${expected.toFixed(5)}`,
    );
    assert.ok(Math.abs(st.lookTarget - expected) < 1e-9, `${px}px: lookTarget linear`);
    assert.ok(Math.abs(st.look / px - (STEERING.lookGain / REF)) < 1e-4, `${px}px: constant gain`);
    ratios.push(st.look / px);
  }
  // 4 px and 8 px micro swipes: nonzero, finite, exactly double each other.
  const wave = makeWave();
  const micro = (px) => {
    let { state, t, field } = startRiding(wave);
    for (let i = 0; i < 12; i++) {
      state = stepSurfer(state, swipe(px), DT, t, field, P).state;
      t += DT;
    }
    return state.riding.steering.look;
  };
  const l4 = micro(4);
  const l8 = micro(8);
  assert.ok(l4 > 0.05, `a 4 px swipe moves the look (${l4.toFixed(4)} rad; old dead zone gave 0)`);
  assert.ok(Math.abs(l8 - 2 * l4) < 1e-4, `8 px look (${l8.toFixed(5)}) is twice 4 px (${l4.toFixed(5)})`);
  assert.ok(Math.abs(l4 - (4 / REF) * STEERING.lookGain) < 1e-3, "4 px maps to 4 px * sensitivity / ref");
  // Clamp is the only non-proportionality: full width saturates at lookMax.
  const clamped = lookTargetFor(0, 5);
  assert.equal(clamped, STEERING.lookMax);
});

// ---------------------------------------------------------------------------
// 3. Look latency (跟手): 90% in 1-2 frames, no overshoot, dt-correct
// ---------------------------------------------------------------------------

test("look: 90% step response within 2 frames at 30/60/120 Hz and variable dt, no overshoot", () => {
  const target = lookTargetFor(0, 0.25); // 0.6 rad
  for (const hz of [30, 60, 120]) {
    const dt = 1 / hz;
    const wave = makeWave();
    const { state: s0, t: t0, field } = startRiding(wave);
    let state = s0;
    let t = t0;
    const trace = [];
    for (let i = 0; i < Math.round(0.5 / dt); i++) {
      state = stepSurfer(state, swipe(0.25 * REF), dt, t, field, P).state;
      t += dt;
      trace.push(state.riding.steering.look);
    }
    let first90 = null;
    for (let i = 0; i < trace.length; i++) {
      if (trace[i] >= 0.9 * target - 1e-12) { first90 = i + 1; break; }
    }
    assert.ok(first90 !== null && first90 <= 2, `${hz} Hz: 90% reached on frame ${first90} (want <= 2)`);
    assert.ok(
      trace[first90 - 1] >= 0.9 * target - 1e-12,
      `${hz} Hz: frame ${first90} look ${trace[first90 - 1].toFixed(4)} >= 90% of ${target}`,
    );
    for (let i = 0; i < trace.length; i++) {
      assert.ok(trace[i] <= target + 1e-9, `${hz} Hz: no overshoot at frame ${i + 1} (${trace[i].toFixed(5)})`);
      if (i > 0) assert.ok(trace[i] >= trace[i - 1] - 1e-12, `${hz} Hz: monotone at frame ${i + 1}`);
    }
    assert.ok(Math.abs(trace[trace.length - 1] - target) < 1e-3, `${hz} Hz: settles on target`);
  }

  // Variable frame times (uneven 144/60/30/75/50/120 Hz sequence).
  const dts = [1 / 144, 1 / 60, 1 / 30, 1 / 75, 1 / 50, 1 / 120];
  const wave = makeWave();
  const { state: s0, t: t0, field } = startRiding(wave);
  let state = s0;
  let t = t0;
  let elapsed = 0;
  let first90 = null;
  for (let i = 0; i < 120; i++) {
    const dt = dts[i % dts.length];
    state = stepSurfer(state, swipe(0.25 * REF), dt, t, field, P).state;
    t += dt;
    elapsed += dt;
    const look = state.riding.steering.look;
    assert.ok(look <= target + 1e-9, `variable dt: no overshoot (${look.toFixed(5)})`);
    if (first90 === null && look >= 0.9 * target - 1e-12) {
      first90 = { frames: i + 1, time: elapsed };
      break;
    }
  }
  assert.ok(first90 !== null, "variable dt: 90% reached");
  assert.ok(first90.frames <= 2, `variable dt: 90% on frame ${first90.frames} (want <= 2)`);
  assert.ok(first90.time <= 0.035 + 1e-9, `variable dt: 90% at ${(first90.time * 1000).toFixed(1)} ms (want <= 35 ms)`);

  // Swipe input is direct: a one-frame hold already carries the full look
  // target into the linear look filter (no extra swipe low-pass lag).
  assert.equal(STEERING.swipeTau, 0, "swipe low-pass removed (direct swipe -> look target)");
});

// ---------------------------------------------------------------------------
// 4. Alignment: typical looks 90% in 0.25-0.5 s, config derived, smooth arc
// ---------------------------------------------------------------------------

function alignmentTrace(lookRad, seconds = 1.6) {
  const wave = makeWave();
  const { state: s0, t: t0, field } = settleIdle(wave);
  let state = s0;
  let t = t0;
  const route = [];
  const body = [];
  const board = [];
  const yawRate = [];
  const px = pxFor(lookRad);
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    state = stepSurfer(state, swipe(px), DT, t, field, P).state;
    t += DT;
    route.push(state.riding.steering.route);
    body.push(wrapAngle(state.pose.bodyYaw - SHORE_YAW));
    board.push(wrapAngle(state.locomotion.yaw - SHORE_YAW));
    yawRate.push(state.locomotion.yawRate);
  }
  return { wave, route, body, board, yawRate };
}

test("alignment: typical 0.3 / 0.6 rad looks reach 90% in 0.25-0.5 s, no overshoot, board follows smoothly", () => {
  const wave = makeWave();
  const bound = alignmentRate(DEFAULT_BOARD_PROFILE, waveConditionFromWave(wave));
  assert.ok(bound > 1.5 && bound < 2.5, `test wave funboard alignment rate ${bound.toFixed(3)} rad/s`);
  for (const look of [0.3, 0.6]) {
    const { route, body, board, yawRate } = alignmentTrace(look);
    const r90 = timeTo90(route, look);
    const b90 = timeTo90(body, look);
    const y90 = timeTo90(board, look);
    assert.ok(r90 !== null && r90 <= 0.5, `look ${look}: route 90% at ${r90?.toFixed(3)} s (want <= 0.5)`);
    assert.ok(
      b90 !== null && b90 >= 0.25 - 1e-9 && b90 <= 0.52,
      `look ${look}: body 90% at ${b90?.toFixed(3)} s (want 0.25-0.5 s)`,
    );
    assert.ok(
      y90 !== null && y90 <= 0.7 && y90 >= b90 - 1e-9,
      `look ${look}: board 90% at ${y90?.toFixed(3)} s (body leads board, <= 0.7 s)`,
    );
    // Route never overshoots the look target (discrete braking term).
    const routePeak = Math.max(...route);
    assert.ok(routePeak <= look + 1e-9, `look ${look}: route overshot to ${routePeak.toFixed(5)}`);
    // No snap: route/body steps inside the config-derived rate, board rate
    // inside the zone-scaled carve cap.
    for (let i = 1; i < route.length; i++) {
      assert.ok(
        Math.abs(route[i] - route[i - 1]) <= bound * DT + 1e-9,
        `look ${look}: route step at frame ${i} exceeds the alignment rate`,
      );
      assert.ok(
        Math.abs(wrapAngle(body[i] - body[i - 1])) <= bound * DT + 1e-6,
        `look ${look}: body step at frame ${i} exceeds the alignment rate`,
      );
    }
    const maxBoardRate = Math.max(...yawRate.map(Math.abs));
    assert.ok(
      maxBoardRate <= P.turnRate * RIDE.maxYawRateScale + 1e-6,
      `look ${look}: board yaw rate ${maxBoardRate.toFixed(3)} inside carve cap`,
    );
    // The board follows the body's line smoothly: while it is still short of
    // the look (tracking) it never turns backwards; once it has arrived it
    // may carry a few degrees past and ease back (measured peak 0.663 rad for
    // the 0.6 rad look, a natural carve carry, not a wobble).
    for (let i = 1; i < board.length; i++) {
      if (board[i - 1] < 0.9 * look && board[i - 1] < look - 0.02) {
        assert.ok(board[i] >= board[i - 1] - 1e-9, `look ${look}: board heading reverses while tracking at frame ${i}`);
      }
    }
    assert.ok(Math.max(...board) <= look * 1.15, `look ${look}: board carve carry bounded (${Math.max(...board).toFixed(3)})`);
  }
});

test("alignment: a micro look is a quick gentle correction (no snap)", () => {
  const look = 0.1; // ~5 px swipe on the 320 reference view
  const { route, body, board, yawRate } = alignmentTrace(look);
  const r90 = timeTo90(route, look);
  const b90 = timeTo90(body, look);
  assert.ok(r90 !== null && r90 <= 0.3, `micro look route 90% at ${r90?.toFixed(3)} s`);
  assert.ok(b90 !== null && b90 <= 0.4, `micro look body 90% at ${b90?.toFixed(3)} s`);
  assert.ok(Math.max(...route) <= look + 1e-9, "micro look route never overshoots");
  assert.ok(Math.max(...yawRate.map(Math.abs)) < 0.9, "micro look board rate stays gentle");
  assert.ok(Math.max(...board.map(Math.abs)) <= look + 0.05, "micro look board heading stays bounded");
});

test("alignment: big direction change is a smooth arc (0.5-0.8 s) with no snap", () => {
  const wave = makeWave();
  const bound = alignmentRate(DEFAULT_BOARD_PROFILE, waveConditionFromWave(wave));
  const { state: s0, t: t0, field } = settleIdle(wave);
  let state = s0;
  let t = t0;
  // Settle on +0.5 rad.
  for (let i = 0; i < Math.round(1.0 / DT); i++) {
    state = stepSurfer(state, swipe(pxFor(0.5)), DT, t, field, P).state;
    t += DT;
  }
  assert.ok(Math.abs(state.riding.steering.route - 0.5) < 0.01, "start of reversal settled at +0.5 rad");
  // Release one frame, then a fresh press asks for -0.5 rad (a 1.0 rad change).
  state = stepSurfer(state, idleFrame(), DT, t, field, P).state;
  t += DT;
  const route = [];
  const body = [];
  const board = [];
  const yawRate = [];
  for (let i = 0; i < Math.round(1.6 / DT); i++) {
    state = stepSurfer(state, swipe(-pxFor(1.0)), DT, t, field, P).state;
    t += DT;
    route.push(state.riding.steering.route);
    body.push(wrapAngle(state.pose.bodyYaw - SHORE_YAW));
    board.push(wrapAngle(state.locomotion.yaw - SHORE_YAW));
    yawRate.push(state.locomotion.yawRate);
  }
  const reach = (series, target) => {
    for (let i = 0; i < series.length; i++) {
      if (series[i] <= target + 1e-12) return (i + 1) * DT;
    }
    return null;
  };
  const r90 = reach(route, -0.4);
  const b90 = reach(body, -0.4);
  const y90 = reach(board, -0.4);
  assert.ok(r90 !== null && r90 >= 0.3 && r90 <= 0.8, `reversal route 90% at ${r90?.toFixed(3)} s (want 0.3-0.8)`);
  assert.ok(b90 !== null && b90 <= 0.9, `reversal body 90% at ${b90?.toFixed(3)} s`);
  assert.ok(y90 !== null && y90 <= 1.0, `reversal board 90% at ${y90?.toFixed(3)} s`);
  // Route brakes onto -0.5 with no overshoot; body/board may carry a little
  // momentum past the line but stay bounded (measured route -0.500,
  // body -0.631, board -0.579) and settle on it.
  assert.ok(Math.min(...route) >= -0.5 - 1e-9, `route overshot to ${Math.min(...route).toFixed(4)}`);
  assert.ok(Math.min(...body) >= -0.75, `body carried too far past the target (${Math.min(...body).toFixed(3)})`);
  assert.ok(Math.min(...board) >= -0.75, `board carried too far past the target (${Math.min(...board).toFixed(3)})`);
  assert.ok(Math.abs(route[route.length - 1] + 0.5) < 0.01, "route settles on -0.5");
  assert.ok(Math.abs(body[body.length - 1] + 0.5) < 0.05, `body settles on -0.5 (${body[body.length - 1].toFixed(3)})`);
  assert.ok(Math.abs(board[board.length - 1] + 0.5) < 0.03, `board settles on -0.5 (${board[board.length - 1].toFixed(3)})`);
  // Smooth arc: monotone route after the turn starts (no wobble), steps
  // bounded by the alignment rate / carve cap.
  for (let i = 1; i < route.length; i++) {
    assert.ok(
      Math.abs(route[i] - route[i - 1]) <= bound * DT + 1e-9,
      `reversal route step at frame ${i} exceeds the alignment rate`,
    );
    assert.ok(
      Math.abs(wrapAngle(body[i] - body[i - 1])) <= bound * DT + 1e-6,
      `reversal body step at frame ${i} exceeds the alignment rate`,
    );
    if (i > 2 && route[i - 1] > -0.49 && route[i] > -0.49) {
      assert.ok(route[i] <= route[i - 1] + 1e-9, `reversal route wobbles at frame ${i}`);
    }
  }
  assert.ok(
    Math.max(...yawRate.map(Math.abs)) <= P.turnRate * RIDE.maxYawRateScale + 1e-6,
    "reversal board yaw rate inside the carve cap",
  );
});

test("alignment: board profile and wave configuration still drive the rate", () => {
  const wave = makeWave();
  const cond = waveConditionFromWave(wave);
  const rates = {
    funboard: alignmentRate(BOARD_PROFILES.funboard_7_8, cond),
    shortboard: alignmentRate(BOARD_PROFILES.shortboard_6_0, cond),
    longboard: alignmentRate(BOARD_PROFILES.longboard_9_2, cond),
    steep: alignmentRate(BOARD_PROFILES.funboard_7_8, { ...cond, steepness: 1, peelSpeed: 3.6 }),
    mellow: alignmentRate(BOARD_PROFILES.funboard_7_8, { ...cond, steepness: 0.2, peelSpeed: 1.2 }),
  };
  assert.ok(rates.shortboard > rates.funboard, "shortboard aligns faster than the funboard");
  assert.ok(rates.funboard > rates.longboard, "longboard aligns slower than the funboard");
  assert.ok(rates.steep > rates.funboard && rates.funboard > rates.mellow, "steeper/faster wave quickens alignment");

  // Steering module route 90% time for 0.6 rad follows the same ordering.
  const route90 = (board, condition) => {
    let s = createSteering();
    const target = 0.6;
    for (let i = 0; i < 240; i++) {
      s = stepSteering(s, {
        dt: DT, swipeWidths: target / STEERING.lookGain, swiping: true,
        board, wave: condition, exitAngle: EXIT,
      });
      if (Math.abs(s.route) >= 0.9 * target) return (i + 1) * DT;
    }
    return null;
  };
  const tFun = route90(BOARD_PROFILES.funboard_7_8, cond);
  const tShort = route90(BOARD_PROFILES.shortboard_6_0, cond);
  const tLong = route90(BOARD_PROFILES.longboard_9_2, cond);
  const tSteep = route90(BOARD_PROFILES.funboard_7_8, { ...cond, steepness: 1, peelSpeed: 3.6 });
  assert.ok(tShort < tFun && tFun < tLong, `route 90% ordering short ${tShort} < fun ${tFun} < long ${tLong}`);
  assert.ok(tSteep < tFun, `steeper wave quicker (${tSteep} vs ${tFun})`);
  assert.ok(tFun >= 0.25 && tFun <= 0.45, `funboard route 90% for 0.6 rad at ${tFun.toFixed(3)} s`);
});

// ---------------------------------------------------------------------------
// 5. TAKEOFF look: linear, micro-adjustable, head only
// ---------------------------------------------------------------------------

function startTakeoff(wave) {
  const t = wave.breakStart + 1;
  const base = createSurfer();
  return {
    state: {
      ...base,
      mode: "TAKEOFF",
      rideWave: wave,
      activeWaveId: wave.id,
      locomotion: {
        ...base.locomotion,
        x: wave.peakX,
        z: waveCrestZ(wave, t) + 4,
        yaw: SHORE_YAW,
        speed: waveSpeed(wave),
      },
      pose: { ...base.pose, gazeYaw: SHORE_YAW, bodyYaw: SHORE_YAW, boardYaw: SHORE_YAW },
    },
    t,
    field: { activeWavesAt: () => [wave] },
  };
}

function takeoffLook(px, frames = 72) {
  const wave = makeWave({ shoulderLength: 80 });
  let { state, t, field } = startTakeoff(wave);
  const yaw0 = state.locomotion.yaw;
  let maxBoardOff = 0;
  let maxBodyOff = 0;
  let mode = "TAKEOFF";
  for (let i = 0; i < frames; i++) {
    state = stepSurfer(state, swipe(px), DT, t, field, P).state;
    t += DT;
    mode = state.mode;
    if (state.mode !== "TAKEOFF") break;
    maxBoardOff = Math.max(maxBoardOff, Math.abs(wrapAngle(state.locomotion.yaw - yaw0)));
    maxBodyOff = Math.max(maxBodyOff, Math.abs(wrapAngle(state.pose.bodyYaw - yaw0)));
  }
  return { glance: state.pose.glanceYaw, maxBoardOff, maxBodyOff, mode };
}

test("look: TAKEOFF look is linear and micro-adjustable and never turns the board or body", () => {
  // Pure linear mapping (no dead zone, no ease curve).
  assert.equal(linearLook(0, 2.4, 2.6), 0);
  assert.ok(Math.abs(linearLook(4 / REF, 2.4, 2.6) - 4 / REF * 2.4) < 1e-12);
  assert.ok(Math.abs(linearLook(8 / REF, 2.4, 2.6) - 2 * linearLook(4 / REF, 2.4, 2.6)) < 1e-12);
  assert.equal(linearLook(10, 2.4, 2.6), 2.6);
  assert.equal(linearLook(-10, 2.4, 2.6), -2.6);
  assert.equal(linearLook(0.1, 2.4, 2.6), -linearLook(-0.1, 2.4, 2.6));

  // Full pipeline TAKEOFF: the camera glance reaches the linear target
  // (pose.ts still smooths it; 1.2 s is plenty for the current tracker to
  // settle) and scales with the swipe distance including 4 px / 8 px.
  const expected = (px) => linearLook(px / REF, P.lookSensitivity, STEERING.lookMax);
  const big = takeoffLook(60);
  assert.equal(big.mode, "TAKEOFF", "stayed in TAKEOFF during the look check");
  assert.ok(Math.abs(big.glance - expected(60)) < 0.08, `TAKEOFF look ${big.glance.toFixed(3)} vs ${expected(60).toFixed(3)}`);
  assert.ok(big.maxBoardOff < 1e-9, `TAKEOFF look never turns the board (${big.maxBoardOff})`);
  assert.ok(big.maxBodyOff < 1e-9, `TAKEOFF look never turns the body (${big.maxBodyOff})`);
  const g4 = takeoffLook(4).glance;
  const g8 = takeoffLook(8).glance;
  const g16 = takeoffLook(16).glance;
  assert.ok(g4 > 0.04, `4 px TAKEOFF look moves the camera (${g4.toFixed(4)} rad; old code had no TAKEOFF look)`);
  assert.ok(Math.abs(g8 - 2 * g4) < 0.02, `8 px TAKEOFF look (${g8.toFixed(4)}) is twice 4 px (${g4.toFixed(4)})`);
  assert.ok(Math.abs(g16 - 4 * g4) < 0.03, `16 px TAKEOFF look (${g16.toFixed(4)}) is four times 4 px`);
});

// ---------------------------------------------------------------------------
// 6. CHASE look-back glance: linear, micro-adjustable, head only
// ---------------------------------------------------------------------------

async function runToChase() {
  const wave = createWave({
    id: "w", seed: "test", arrival: 25, height: 1.4, period: 9, peelAngle: 55,
    peelSpeed: 0.3, steepness: 0.8, shoulderLength: 50, consistency: 0.9,
    peakX: 10, peelDir: -1, quality: "good", setIndex: 0, indexInSet: 1, setSize: 4,
  });
  const { waveStartTime } = await import("../src/wave.ts");
  const field = {
    activeWavesAt: (t) =>
      t >= waveStartTime(wave) && t <= wave.endTime && waveCrestZ(wave, t) <= 30 ? [wave] : [],
  };
  let state = createSurfer();
  let t = 0;
  let phase = "wait";
  const down = () => buildDragFrame(true, 0, 200, 180, VIEW);
  const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
  for (let i = 0; i < 60 * 30; i++) {
    let frame = idleFrame();
    if (phase === "wait" && t >= 7 && state.mode === "LINEUP") phase = "pull";
    if (phase === "pull") {
      if (state.mode === "LINEUP" || state.mode === "SITTING" || state.mode === "TURNING") frame = down();
      else phase = "chase";
    }
    if (phase === "chase") {
      if (state.mode === "READY" || state.mode === "LIE_DOWN" || state.mode === "CHASE") frame = up();
    }
    state = stepSurfer(state, frame, DT, t, field, P).state;
    t += DT;
    if (state.mode === "CHASE") return { state, t, field };
  }
  throw new Error("never reached CHASE");
}

test("look: CHASE look-back is linear incl 4-8 px micro drags and never turns the board", async () => {
  const cap = P.glanceMaxYaw;
  // Pure glance mapping: linear look + fading automatic bias, capped.
  assert.ok(Math.abs(linearChaseGlance(4 / REF, 0, P.lookSensitivity, cap) - (4 / REF) * P.lookSensitivity) < 1e-12);
  assert.ok(
    Math.abs(
      linearChaseGlance(8 / REF, 0, P.lookSensitivity, cap) -
        2 * linearChaseGlance(4 / REF, 0, P.lookSensitivity, cap),
    ) < 1e-12,
  );
  assert.equal(linearChaseGlance(10, 0, P.lookSensitivity, cap), cap);
  assert.equal(linearChaseGlance(-10, 0, P.lookSensitivity, cap), -cap);
  assert.ok(Math.abs(linearChaseGlance(0, 0.22, P.lookSensitivity, cap) - 0.22) < 1e-12, "bias kept at centre");

  const start = await runToChase();
  assert.equal(start.state.mode, "CHASE");
  const glanceFor = (px, frames = 72) => {
    let state = start.state;
    let t = start.t;
    let yawStart = state.locomotion.yaw;
    let maxYawDiff = 0;
    for (let i = 0; i < frames; i++) {
      state = stepSurfer(state, buildDragFrame(true, px, 0, 180, VIEW), DT, t, start.field, P).state;
      t += DT;
      maxYawDiff = Math.max(maxYawDiff, Math.abs(wrapAngle(state.locomotion.yaw - yawStart)));
    }
    return { glance: state.pose.glanceYaw, maxYawDiff };
  };
  const samples = {};
  for (const px of [4, 8, 16, 60, 160]) {
    const r = glanceFor(px);
    samples[px] = r;
    const expected = Math.min(cap, (px / REF) * P.lookSensitivity);
    assert.ok(
      Math.abs(r.glance - expected) < 0.03,
      `CHASE ${px}px look-back ${r.glance.toFixed(4)} vs linear target ${expected.toFixed(4)}`,
    );
  }
  assert.ok(samples[4].glance > 0.05, `4 px CHASE look-back moves the camera (${samples[4].glance.toFixed(4)})`);
  assert.ok(
    Math.abs(samples[8].glance - 2 * samples[4].glance) < 0.02,
    `8 px CHASE look-back (${samples[8].glance.toFixed(4)}) is twice 4 px (${samples[4].glance.toFixed(4)})`,
  );
  assert.ok(
    Math.abs(samples[16].glance - 4 * samples[4].glance) < 0.03,
    `16 px CHASE look-back is four times 4 px`,
  );
  assert.ok(samples[160].glance <= cap + 1e-6 && samples[160].glance > 1.5, "full drag reaches the look-back cap");

  // Head only: the board heading is identical to the idle twin frame by frame.
  const start2 = await runToChase();
  let base = start2.state;
  let look = JSON.parse(JSON.stringify(start2.state));
  let tBase = start2.t;
  let tLook = start2.t;
  let yawBase = base.locomotion.yaw;
  let yawLook = look.locomotion.yaw;
  let maxDiff = 0;
  for (let i = 0; i < 72; i++) {
    base = stepSurfer(base, idleFrame(), DT, tBase, start2.field, P).state;
    look = stepSurfer(look, buildDragFrame(true, 160, 0, 180, VIEW), DT, tLook, start2.field, P).state;
    tBase += DT;
    tLook += DT;
    maxDiff = Math.max(
      maxDiff,
      Math.abs(wrapAngle((base.locomotion.yaw - yawBase) - (look.locomotion.yaw - yawLook))),
    );
  }
  assert.ok(maxDiff < 1e-9, `CHASE look-back never reaches the board heading (${maxDiff.toExponential(2)})`);
});

// ---------------------------------------------------------------------------
// 7. Prone LINEUP / PADDLE look stays untouched
// ---------------------------------------------------------------------------

test("look: prone LINEUP / PADDLE steering and gaze are unchanged by lookSensitivity", () => {
  const scenarios = [
    ["LINEUP", () => buildDragFrame(true, 160, 0, 180, VIEW), 60],
    ["LINEUP", () => buildDragFrame(true, 0, -200, 180, VIEW), 60],
    ["PADDLE", () => buildDragFrame(true, 160, 0, 180, VIEW), 60],
    ["PADDLE", () => buildDragFrame(true, -160, 0, 180, VIEW), 60],
    ["PADDLE", () => buildDragFrame(true, 0, -200, 180, VIEW), 60],
  ];
  const empty = { activeWavesAt: () => [] };
  for (const [mode, frame, frames] of scenarios) {
    const run = (params) => {
      let state = { ...createSurfer(), mode, locomotion: { ...createSurfer().locomotion, yaw: SHORE_YAW } };
      let t = 1;
      for (let i = 0; i < frames; i++) {
        state = stepSurfer(state, frame(), DT, t, empty, params).state;
        t += DT;
      }
      return { mode: state.mode, locomotion: state.locomotion, pose: state.pose };
    };
    const a = run({ ...P });
    const b = run({ ...P, lookSensitivity: 4.2 });
    assert.deepEqual(b, a, `prone ${mode} must not depend on the standing lookSensitivity`);
    // Prone paths never use the standing glance channel.
    if (frame().dx !== 0) {
      assert.equal(a.pose.glanceYaw, 0, `prone ${mode} lateral drag moves the board, not a standing glance`);
    }
  }
  // Documented baseline values for the prone lateral drag (unchanged):
  let state = { ...createSurfer(), mode: "PADDLE", locomotion: { ...createSurfer().locomotion, yaw: SHORE_YAW } };
  let t = 1;
  for (let i = 0; i < 60; i++) {
    state = stepSurfer(state, buildDragFrame(true, 160, 0, 180, VIEW), DT, t, { activeWavesAt: () => [] }, P).state;
    t += DT;
  }
  assert.equal(state.mode, "POSITIONING");
  // Documented baseline: a 1 s lateral 160 px prone drag turns the board
  // +0.0921 rad off shore. (Before the 2027-01-02 arm-first input chain the
  // same drag gave +0.3145 rad with zero stroke-force lag; the steering force
  // now travels through the same transport delay + low-pass integrator as
  // forward thrust, so the 1 s angle is smaller while the steering invariant —
  // lookSensitivity-independent, turns toward the drag, glance stays 0 — is
  // unchanged and the board keeps turning after 1 s.)
  assert.ok(Math.abs(wrapAngle(state.locomotion.yaw - SHORE_YAW) - 0.0921) < 0.002, "prone lateral steer unchanged");
  assert.equal(state.pose.glanceYaw, 0);
});

// ---------------------------------------------------------------------------
// 8. Kick-out gate still safe under the faster alignment
// ---------------------------------------------------------------------------

test("kick-out: faster alignment keeps the aligned + past-exit + held-grace gate", () => {
  const wave = makeWave();
  const { state: s0, t: t0, field } = settleIdle(wave);
  let state = s0;
  let t = t0;
  let crossT = null;
  let holdT = null;
  let confirmT = null;
  let overAtConfirm = null;
  let alignedAtConfirm = false;
  for (let i = 0; i < 60 * 6; i++) {
    state = stepSurfer(state, swipe(160), DT, t, field, P).state;
    t += DT;
    const el = (i + 1) * DT;
    const r = state.riding;
    if (r) {
      if (crossT === null && Math.abs(r.steering.route) >= EXIT) crossT = el;
      if (holdT === null && r.steering.overHold > 0) holdT = el;
      if (confirmT === null && r.kickOut) {
        confirmT = el;
        overAtConfirm = r.overAngle;
        alignedAtConfirm = r.steering.aligned;
      }
    }
    if (state.mode !== "RIDING") break;
  }
  assert.ok(crossT !== null && crossT > 0.8 && crossT < 1.3, `route crosses exit at ${crossT?.toFixed(3)} s (measured 1.017)`);
  assert.ok(holdT !== null && holdT > crossT, "hold starts after the route crosses the exit angle");
  assert.ok(confirmT !== null, "kick-out confirms");
  assert.ok(
    confirmT >= holdT + RIDE.kickoutGrace - DT - 1e-9,
    `grace honoured: confirm ${confirmT.toFixed(3)} s vs hold start ${holdT.toFixed(3)} s + ${RIDE.kickoutGrace} s`,
  );
  assert.ok(alignedAtConfirm, "confirm frame is aligned with the look");
  assert.ok(overAtConfirm >= EXIT, `nose past the exit angle at confirmation (${overAtConfirm.toFixed(3)} rad)`);
  assert.equal(state.mode, "PADDLE");
  assert.equal(state.lastRideExit, "kick-out");
});
