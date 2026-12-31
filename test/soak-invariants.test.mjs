// Long-horizon simulation soak (30 simulated minutes x 6 seeds = 3 hours).
//
// Drives the real pure simulation stack (WaveField -> stepSurfer -> board
// buoyancy) with a deterministic, wave-aware gesture policy. Every step is
// checked for six long-horizon invariants:
//   1. no NaN / Infinity anywhere in the full state graph or sampled surface
//   2. board nose stays above water outside pearl / turtle-roll states
//   3. yaw angular velocity stays inside the movement law's hard rate limits
//   4. after every miss / ride / encounter the surfer settles prone in place
//      (idle input: speed and pop-up decay to zero, then no drift at all)
//   5. active wave field cap is respected
//   6. no state is stuck: every entered state exits within a bounded time
//
// Notes on the domain: LINEUP / PADDLE are the resting / screensaver states
// (no automatic paddle-back any more - the player paddles manually), so their
// dwell time is only bounded while a settle is pending (or while a gesture is
// held). Pearl is not implemented in this build; TURTLE_ROLL is the
// only nose-submersion exemption. Types imported from src/*.ts are stripped by
// Node's built-in TypeScript support; no DOM, WebGL or audio is required.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  WaveField,
  MAX_ACTIVE_WAVES,
  waveCrestZ,
  initialBoardState as initialClampedBoard,
  stepBoard as stepClampedBoard,
} from "../src/wave.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { rngFromSeed } from "../src/rng.ts";
import { seaHeight } from "../src/sea.ts";
import { initialBoardState, stepBoard, BOARD_DIMS } from "../src/board-physics.ts";

const DT = 1 / 60;
const SOAK_MINUTES = 30;
const SOAK_SECONDS = SOAK_MINUTES * 60;
const STEPS = Math.round(SOAK_SECONDS / DT);
const SEEDS = ["inwave", "soak-01", "soak-02", "soak-03", "soak-04", "soak-05"];
const VIEW = 320;

// Movement law rate limits (src/movement.ts): all drives cap at turnRate.
const YAW_RATE_CAP = DEFAULT_PARAMS.turnRate * 1.6;
const YAW_ACCEL_CAP = DEFAULT_PARAMS.turnRate * 4.5;
// After a miss / ride / encounter the surfer coasts down by inertia and the
// pop-up falls back to prone. Idle input must reach that rest within a bound.
const MAX_SETTLE_SECONDS = 20;
const NOSE_TOLERANCE_M = 0.02;
const MAX_EXAMPLES = 5;

// Board geometry from src/scene.ts (7'8" funboard): halfL 1.17 m, deck mesh
// offset 0.028 + extrude 0.055 + bevel 0.016 + nose rocker 0.055 = 0.154 m
// above the boardGroup origin at the tip (z = -1.17).
const NOSE_HALF_LENGTH = 1.17;
const NOSE_DECK_LOCAL_Y = 0.154;

// Bounded dwell times (seconds) for non-resting states. LINEUP / PADDLE
// (prone rest), SITTING and READY (deliberate rest poses) are excluded because
// idling there is the intended screensaver behaviour; pending settles are
// checked separately by MAX_SETTLE_SECONDS.
const DWELL_BOUNDS = {
  TURNING: 8,
  LIE_DOWN: 3,
  CHASE: DEFAULT_PARAMS.chaseMaxTime + 3,
  TAKEOFF: 6,
  RIDING: 70,
  PUSH_OVER: 4,
  TURTLE_ROLL: 5,
  WIPEOUT: 4,
  POSITIONING: 6,
};

const down = (dx = 0) => buildDragFrame(true, dx, 200, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
const diag = (dx) => buildDragFrame(true, dx, -140, 180, VIEW);
const horiz = (dx) => buildDragFrame(true, dx, 0, 180, VIEW);
const idle = () => idleFrame();

/** Wave-aware deterministic gesture policy; never interrupts a settle. */
function makePolicy(seed, field) {
  const rng = rngFromSeed(`${seed}:soak-policy`);
  let plan = null;
  let nextDecision = 0;
  return (state, t, awaitingSettle) => {
    if (awaitingSettle) {
      plan = null;
      return idle();
    }
    const mode = state.mode;
    if (plan) {
      if (t >= plan.until) {
        plan = null;
      } else if (
        (plan.kind === "turn" &&
          (mode === "READY" || mode === "LIE_DOWN" || mode === "CHASE" ||
            (mode === "TURNING" && state.turnBack))) ||
        (plan.kind === "lie-down" &&
          (mode === "PADDLE" || mode === "POSITIONING" || mode === "TURNING")) ||
        (plan.kind === "chase-start" && (mode === "LIE_DOWN" || mode === "CHASE" || state.encounter)) ||
        (plan.kind === "paddle-out" && state.encounter)
      ) {
        plan = null;
      } else {
        return plan.frame();
      }
    }
    if (mode === "TURNING") return down(0);
    if (mode === "SITTING") {
      if (t < nextDecision) return idle();
      nextDecision = t + 0.25 + rng() * 0.6;
      const r = rng();
      if (r < 0.45) {
        plan = { kind: "lie-down", until: t + 1.2, frame: () => up() };
      } else if (r < 0.8) {
        plan = { kind: "turn", until: t + 6, frame: () => down(0) };
      }
      return plan ? plan.frame() : idle();
    }
    if (mode === "READY") {
      if (t < nextDecision) return idle();
      nextDecision = t + 0.25 + rng() * 0.6;
      const r = rng();
      if (r < 0.55) {
        plan = { kind: "chase-start", until: t + 1.5, frame: () => up() };
      } else {
        // A fresh pull-back in READY undoes the pivot (turn back seaward).
        plan = { kind: "turn", until: t + 1.0, frame: () => down(0) };
      }
      return plan.frame();
    }
    if (mode === "LIE_DOWN" || mode === "PADDLE" || mode === "PUSH_OVER" || mode === "TURTLE_ROLL") {
      return idle();
    }
    if (mode === "LINEUP") {
      // Time the held pull to approaching waves: slow-peel long-wall waves
      // with the crest still well out to sea of the surfer get an early clean
      // catch attempt (exercises TAKEOFF / RIDING / exit); other waves get
      // angled or aborted attempts (exercises misses).
      const waves = field.activeWavesAt(t);
      const clean = waves.find((w) => {
        const gap = waveCrestZ(w, t) - state.locomotion.z;
        return gap > -42 && gap < -38 && w.peelSpeed < 2.2 && w.shoulderLength > 32;
      });
      if (clean) {
        plan = { kind: "clean-turn", until: t + 14, frame: () => down(0) };
        return plan.frame();
      }
      const incoming = waves.find((w) => {
        const gap = waveCrestZ(w, t) - state.locomotion.z;
        return gap > -34 && gap < -20;
      });
      if (incoming) {
        if (rng() < 0.5) {
          plan = { kind: "turn", until: t + 6, frame: () => down(0) };
          return plan.frame();
        }
      }
      if (t < nextDecision) return idle();
      nextDecision = t + 0.25 + rng() * 0.6;
      const r = rng();
      if (r < 0.45) {
        plan = { kind: "turn", until: t + 6, frame: () => down(0) };
      } else if (r < 0.72) {
        plan = { kind: "paddle-out", until: t + 2 + rng() * 3, frame: () => up() };
      } else {
        plan = {
          kind: "positioning",
          until: t + 0.8 + rng() * 1.2,
          frame: () => diag(rng() < 0.5 ? -150 : 150),
        };
      }
      return plan.frame();
    }
    if (t < nextDecision) return idle();
    nextDecision = t + 0.25 + rng() * 0.6;
    if (mode === "CHASE") {
      const r = rng();
      if (r < 0.35) {
        const dir = rng() < 0.5 ? -170 : 170;
        plan = { kind: "chase-angle", until: t + 0.5 + rng() * 1.0, frame: () => horiz(dir) };
      } else if (r < 0.5) {
        plan = { kind: "abort", until: t + 0.45, frame: () => down(0) };
      }
      return plan ? plan.frame() : idle();
    }
    if (mode === "RIDING") {
      if (rng() < 0.45) {
        const dir = rng() < 0.5 ? -140 : 140;
        plan = { kind: "ride-steer", until: t + 0.6 + rng() * 1.2, frame: () => horiz(dir) };
      }
      return plan ? plan.frame() : idle();
    }
    return idle();
  };
}

/** Compact, human-readable state snapshot attached to every violation. */
function snapshot(seed, t, state, board, extra = {}) {
  const loco = state.locomotion;
  const pose = state.pose;
  return {
    seed,
    t: Number(t.toFixed(3)),
    mode: state.mode,
    x: Number(loco.x.toFixed(3)),
    z: Number(loco.z.toFixed(3)),
    yaw: Number(loco.yaw.toFixed(4)),
    yawRate: Number(loco.yawRate.toFixed(4)),
    speed: Number(loco.speed.toFixed(3)),
    chaseAngle: Number(state.chaseAngle.toFixed(3)),
    turnBack: state.turnBack,
    sit: Number(pose.sit.toFixed(3)),
    popUp: Number(pose.popUp.toFixed(3)),
    roll: Number(pose.roll.toFixed(3)),
    encounter: state.encounter?.kind ?? "",
    activeWaveId: state.activeWaveId,
    boardHeave: Number(board.heave.toFixed(3)),
    boardPitch: Number(board.pitch.toFixed(3)),
    ...extra,
  };
}

/** Recursively check every numeric field of the state graph for NaN/Infinity. */
function findNonFinite(value, path, errors, seen = new WeakSet()) {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) errors.push(`${path}=${value}`);
    return;
  }
  if (value === null || typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) findNonFinite(value[i], `${path}[${i}]`, errors, seen);
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    findNonFinite(v, `${path}.${k}`, errors, seen);
  }
}

function formatViolation(title, entries) {
  return `${title} (${entries.length} sample(s)):\n` +
    entries.map((e) => `  ${JSON.stringify(e)}`).join("\n");
}

function runSoak(seed) {
  const params = { ...DEFAULT_PARAMS };
  const field = new WaveField(params, seed);
  const policy = makePolicy(seed, field);
  let state = createSurfer();
  let board = initialBoardState();
  let clampedBoard = initialClampedBoard();
  let t = 0;

  const framesByMode = {};
  const entriesByMode = {};
  const maxDwellByMode = {};
  const trace = [];
  const nanViolations = [];
  const rateViolations = [];
  const accelViolations = [];
  const noseViolations = [];
  const settleViolations = [];
  const driftViolations = [];
  const dwellViolations = [];
  let pendingSettle = null;
  let wasResting = false;
  let prevRest = { x: 0, z: 0 };
  let maxActiveWaves = 0;
  let maxYawRate = 0;
  let maxYawAccel = 0;
  let minNoseClearance = Infinity;
  let minClampedNoseClearance = Infinity;
  let noseFramesBelow = 0;
  let settleCount = 0;
  let maxSettleSeconds = 0;
  let dwellMode = state.mode;
  let dwellStart = 0;
  let prevYawRate = 0;

  for (let i = 0; i < STEPS; i++) {
    const frame = policy(state, t, Boolean(pendingSettle));
    const prevMode = state.mode;
    const res = stepSurfer(state, frame, DT, t, field, params);
    state = res.state;
    t += DT;

    framesByMode[state.mode] = (framesByMode[state.mode] ?? 0) + 1;
    if (state.mode !== prevMode) {
      entriesByMode[state.mode] = (entriesByMode[state.mode] ?? 0) + 1;
    }
    if (state.mode !== dwellMode) {
      const dwell = t - dwellStart;
      maxDwellByMode[dwellMode] = Math.max(maxDwellByMode[dwellMode] ?? 0, dwell);
      const bound = DWELL_BOUNDS[dwellMode];
      if (bound !== undefined && dwell > bound && dwellViolations.length < MAX_EXAMPLES) {
        dwellViolations.push(snapshot(seed, t, state, board, {
          violation: "stuck-state",
          exitedState: dwellMode,
          dwellSeconds: Number(dwell.toFixed(3)),
          boundSeconds: bound,
          trace: trace.slice(),
        }));
      }
      dwellMode = state.mode;
      dwellStart = t;
    }

    // 1. No NaN / Infinity anywhere.
    const finiteErrors = [];
    findNonFinite(state, "surfer", finiteErrors);
    findNonFinite(board, "board", finiteErrors);
    if (finiteErrors.length > 0 && nanViolations.length < MAX_EXAMPLES) {
      nanViolations.push(snapshot(seed, t, state, board, {
        violation: "non-finite",
        fields: finiteErrors.slice(0, 10),
        trace: trace.slice(),
      }));
    }

    // 3. Yaw angular velocity and acceleration limits.
    const rate = state.locomotion.yawRate;
    const accel = Math.abs(rate - prevYawRate) / DT;
    maxYawRate = Math.max(maxYawRate, Math.abs(rate));
    maxYawAccel = Math.max(maxYawAccel, accel);
    const modeCap = params.turnRate;
    if (Math.abs(rate) > modeCap + 1e-6 && rateViolations.length < MAX_EXAMPLES) {
      rateViolations.push(snapshot(seed, t, state, board, {
        violation: "yaw-rate-over-limit",
        modeCap,
        globalCap: YAW_RATE_CAP,
        trace: trace.slice(),
      }));
    }
    if (accel > YAW_ACCEL_CAP + 1e-6 && accelViolations.length < MAX_EXAMPLES) {
      accelViolations.push(snapshot(seed, t, state, board, {
        violation: "yaw-accel-discontinuity",
        accel: Number(accel.toFixed(3)),
        accelCap: Number(YAW_ACCEL_CAP.toFixed(3)),
        prevYawRate: Number(prevYawRate.toFixed(4)),
        prevMode,
        trace: trace.slice(),
      }));
    }
    prevYawRate = rate;

    // 5. Wave field cap.
    const active = field.activeWavesAt(t);
    maxActiveWaves = Math.max(maxActiveWaves, active.length);

    // 4. After a miss / ride / encounter the surfer settles prone in place
    //    under idle input (speed and pop-up decay to zero wherever the water
    //    left them - no automatic paddle-back), and while resting with zero
    //    speed the position never changes again (no drift).
    const settleTriggers =
      (prevMode === "RIDING" || prevMode === "TAKEOFF" || prevMode === "WIPEOUT" ||
        prevMode === "PUSH_OVER" || prevMode === "TURTLE_ROLL" || prevMode === "CHASE") &&
      (state.mode === "PADDLE" || state.mode === "LINEUP");
    if (!pendingSettle && settleTriggers && !state.encounter) {
      pendingSettle = { start: t, reason: prevMode };
    } else if (pendingSettle) {
      const loco = state.locomotion;
      if (
        loco.speed === 0 &&
        state.pose.popUp < 0.05 &&
        (state.mode === "LINEUP" || state.mode === "PADDLE") &&
        !state.encounter
      ) {
        const duration = t - pendingSettle.start;
        settleCount++;
        maxSettleSeconds = Math.max(maxSettleSeconds, duration);
        pendingSettle = null;
      } else if (t - pendingSettle.start > MAX_SETTLE_SECONDS && settleViolations.length < MAX_EXAMPLES) {
        settleViolations.push(snapshot(seed, t, state, board, {
          violation: "no-prone-settle",
          reason: pendingSettle.reason,
          elapsed: Number((t - pendingSettle.start).toFixed(3)),
          boundSeconds: MAX_SETTLE_SECONDS,
          trace: trace.slice(),
        }));
        pendingSettle = null; // avoid repeating the same stuck episode
      }
    }
    const restingNow =
      (state.mode === "LINEUP" || state.mode === "PADDLE") &&
      state.locomotion.speed === 0 &&
      !state.encounter;
    if (restingNow && wasResting) {
      const drift = Math.hypot(
        state.locomotion.x - prevRest.x,
        state.locomotion.z - prevRest.z,
      );
      if (drift > 1e-9 && driftViolations.length < MAX_EXAMPLES) {
        driftViolations.push(snapshot(seed, t, state, board, {
          violation: "idle-drift",
          driftPerFrame: Number(drift.toExponential(2)),
          prevX: prevRest.x,
          prevZ: prevRest.z,
          trace: trace.slice(),
        }));
      }
    }
    if (restingNow) {
      wasResting = true;
      prevRest = { x: state.locomotion.x, z: state.locomotion.z };
    } else {
      wasResting = false;
    }

    // 2. Board nose stays above the water (mirrors scene.ts board buoyancy).
    const px = state.locomotion.x;
    const pz = state.locomotion.z;
    const yaw = state.locomotion.yaw;
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const heightAt = (x, z) => {
      const h = seaHeight(x, z, t, params.seaHeave) + field.sample(x, z, t).height;
      if (!Number.isFinite(h)) finiteErrors.push(`heightAt(${x},${z})=${h}`);
      return h;
    };
    const boardHeightAt = (lx, lz) =>
      heightAt(px + lx * cos - lz * sin, pz + lx * sin + lz * cos);
    board = stepBoard(board, boardHeightAt, DT, BOARD_DIMS);
    // The older nose-clamped board integrator in src/wave.ts (used by
    // test/board-nose.test.mjs) is tracked alongside for comparison.
    clampedBoard = stepClampedBoard(clampedBoard, (x, z) => heightAt(px + x, pz + z), DT);
    const clampedDeck =
      clampedBoard.heave + Math.sin(clampedBoard.pitch) * 1.08 + 0.075;
    minClampedNoseClearance = Math.min(
      minClampedNoseClearance,
      clampedDeck - heightAt(px, pz - 0.96),
    );

    const noseWaterY = boardHeightAt(0, -BOARD_DIMS.length / 2);
    const effectivePitch = board.pitch + state.pose.popUp * 0.07;
    const noseDeckY =
      board.heave +
      Math.sin(effectivePitch) * NOSE_HALF_LENGTH +
      Math.cos(effectivePitch) * NOSE_DECK_LOCAL_Y;
    const clearance = noseDeckY - noseWaterY;
    minNoseClearance = Math.min(minNoseClearance, clearance);
    const exempt = state.mode === "TURTLE_ROLL";
    if (!exempt && clearance < -NOSE_TOLERANCE_M) {
      noseFramesBelow++;
      if (noseViolations.length < MAX_EXAMPLES) {
        noseViolations.push(snapshot(seed, t, state, board, {
          violation: "nose-below-water",
          clearance: Number(clearance.toFixed(4)),
          noseDeckY: Number(noseDeckY.toFixed(4)),
          noseWaterY: Number(noseWaterY.toFixed(4)),
          tolerance: NOSE_TOLERANCE_M,
          trace: trace.slice(),
        }));
      }
    }

    // Rolling compact trace for violation diagnostics (last 12 steps).
    trace.push({
      t: Number(t.toFixed(2)),
      mode: state.mode,
      yaw: Number(yaw.toFixed(3)),
      yawRate: Number(rate.toFixed(3)),
      speed: Number(state.locomotion.speed.toFixed(2)),
      x: Number(px.toFixed(2)),
      z: Number(pz.toFixed(2)),
      roll: Number(state.pose.roll.toFixed(2)),
      enc: state.encounter?.kind ?? "",
      clearance: Number(clearance.toFixed(3)),
    });
    if (trace.length > 12) trace.shift();
  }

  const finalDwell = t - dwellStart;
  maxDwellByMode[dwellMode] = Math.max(maxDwellByMode[dwellMode] ?? 0, finalDwell);
  const dwellBound = DWELL_BOUNDS[dwellMode];
  if (dwellBound !== undefined && finalDwell > dwellBound && dwellViolations.length < MAX_EXAMPLES) {
    dwellViolations.push(snapshot(seed, t, state, board, {
      violation: "stuck-state-at-end",
      exitedState: dwellMode,
      dwellSeconds: Number(finalDwell.toFixed(3)),
      boundSeconds: dwellBound,
      trace: trace.slice(),
    }));
  }

  return {
    seed,
    steps: STEPS,
    simulatedMinutes: SOAK_MINUTES,
    framesByMode,
    entriesByMode,
    maxDwellByMode,
    maxActiveWaves,
    maxYawRate,
    maxYawAccel,
    minNoseClearance,
    minClampedNoseClearance,
    noseFramesBelow,
    settleCount,
    maxSettleSeconds,
    nanViolations,
    rateViolations,
    accelViolations,
    noseViolations,
    settleViolations,
    driftViolations,
    dwellViolations,
  };
}

const reports = SEEDS.map(runSoak);
const all = (key) => reports.flatMap((r) => r[key]);

test("soak: no NaN or Infinity anywhere across all seeds and 30 simulated minutes each", () => {
  const violations = all("nanViolations");
  assert.equal(violations.length, 0, formatViolation("Non-finite state", violations));
});

test("soak: yaw angular velocity stays within the movement law limits", () => {
  const violations = all("rateViolations");
  assert.equal(violations.length, 0, formatViolation("Yaw rate over limit", violations));
  for (const r of reports) {
    assert.ok(r.maxYawRate <= YAW_RATE_CAP + 1e-6, `${r.seed}: max yaw rate ${r.maxYawRate}`);
  }
});

test("soak: after every miss/ride/encounter the surfer settles prone in place, then never drifts", () => {
  const violations = all("settleViolations");
  assert.equal(violations.length, 0, formatViolation("Prone settle failures", violations));
  const drifts = all("driftViolations");
  assert.equal(drifts.length, 0, formatViolation("Idle drift at zero speed", drifts));
  for (const r of reports) {
    assert.ok(r.settleCount > 0, `${r.seed}: expected at least one settle episode`);
  }
});

test("soak: active wave field cap is respected", () => {
  for (const r of reports) {
    assert.ok(
      r.maxActiveWaves <= MAX_ACTIVE_WAVES,
      `${r.seed}: ${r.maxActiveWaves} active waves > cap ${MAX_ACTIVE_WAVES}`,
    );
  }
});

test("soak: state machine never sticks (every state exits within bounded time)", () => {
  const violations = all("dwellViolations");
  assert.equal(violations.length, 0, formatViolation("State dwell bound violations", violations));
});

test("soak: clamped wave.ts board model keeps its nose above water", () => {
  for (const r of reports) {
    assert.ok(
      r.minClampedNoseClearance >= -NOSE_TOLERANCE_M,
      `${r.seed}: clamped board nose clearance ${r.minClampedNoseClearance}`,
    );
  }
});

test("soak: renderer board-physics.ts nose stays above water outside pearl/turtle states", () => {
  const violations = all("noseViolations");
  assert.equal(violations.length, 0, formatViolation("Board nose submersion", violations));
});

// Coverage / diagnostics summary (printed once for the soak report).
const summary = {
  simulatedMinutesPerSeed: SOAK_MINUTES,
  simulatedHoursTotal: (SOAK_MINUTES * SEEDS.length) / 60,
  totalSteps: STEPS * SEEDS.length,
  seeds: SEEDS,
  yawRateCap: YAW_RATE_CAP,
  yawAccelCap: YAW_ACCEL_CAP,
  waveCap: MAX_ACTIVE_WAVES,
  maxSettleSecondsBound: MAX_SETTLE_SECONDS,
  dwellBounds: DWELL_BOUNDS,
  perSeed: reports.map((r) => ({
    seed: r.seed,
    modes: Object.keys(r.framesByMode).sort(),
    entries: r.entriesByMode,
    maxDwell: Object.fromEntries(
      Object.entries(r.maxDwellByMode).map(([k, v]) => [k, Number(v.toFixed(2))]),
    ),
    maxYawRate: Number(r.maxYawRate.toFixed(4)),
    maxYawAccel: Number(r.maxYawAccel.toFixed(2)),
    yawAccelDiscontinuities: r.accelViolations.length,
    maxActiveWaves: r.maxActiveWaves,
    settleCount: r.settleCount,
    maxSettleSeconds: Number(r.maxSettleSeconds.toFixed(2)),
    minNoseClearance: Number(r.minNoseClearance.toFixed(4)),
    minClampedNoseClearance: Number(r.minClampedNoseClearance.toFixed(4)),
    noseFramesBelowWater: r.noseFramesBelow,
  })),
  totals: {
    nanViolations: all("nanViolations").length,
    rateViolations: all("rateViolations").length,
    accelDiscontinuitySamples: all("accelViolations").length,
    settleViolations: all("settleViolations").length,
    driftViolations: all("driftViolations").length,
    dwellViolations: all("dwellViolations").length,
    noseViolations: all("noseViolations").length,
    noseFramesBelowWater: reports.reduce((a, r) => a + r.noseFramesBelow, 0),
  },
};
console.log("SOAK_SUMMARY " + JSON.stringify(summary));
