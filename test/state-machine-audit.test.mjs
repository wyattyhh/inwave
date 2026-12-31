// Exhaustive state-transition audit for src/state-machine.ts.
// Contract sources: AGENTS.md, specs/001-inwave-homepage/plan.md, STATE.md,
// and the state/layer comments in src/state-machine.ts and src/surfer.ts.
//
// The pure matrix is 10 states x 4 DragActions x 2 turnDisconnected x
// 2 turnAtShore x 2 takeoff = 320 cells. Watchdog exits owned by the
// orchestrator (turn completion, lie-down duration, chase timeout, pop-up,
// ride exit, encounter duration, paddle-back settlement) are audited through
// stepSurfer so no state is left without a bounded escape.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AT_SHORE_EPS,
  SHORE_YAW,
  SURFER_STATES,
  isAtShore,
  resolveState,
  shoreTargetYaw,
  wrapAngle,
} from "../src/state-machine.ts";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { LIE_DOWN_DURATION, createSurfer, stepSurfer } from "../src/surfer.ts";
import { createWave } from "../src/wave.ts";

const VIEW = 320;
const DT = 1 / 60;
const ACTIONS = ["idle", "paddle", "positioning", "turn"];
const FLAGS = [false, true];
const EMPTY_FIELD = { activeWavesAt: () => [] };

const CONTEXTS = [];
for (const action of ACTIONS) {
  for (const turnDisconnected of FLAGS) {
    for (const turnAtShore of FLAGS) {
      for (const takeoff of FLAGS) {
        CONTEXTS.push({ action, turnDisconnected, turnAtShore, takeoff });
      }
    }
  }
}

const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
const down = () => buildDragFrame(true, 0, 200, 180, VIEW);
const idle = () => idleFrame();

function step(state, frame, t, field = EMPTY_FIELD, params = DEFAULT_PARAMS) {
  return stepSurfer(state, frame, DT, t, field, params);
}

function runUntil(state, frame, predicate, maxSteps, t0 = 0, field = EMPTY_FIELD) {
  let t = t0;
  for (let i = 0; i < maxSteps; i++) {
    const res = step(state, frame, t, field);
    state = res.state;
    t += DT;
    if (predicate(state, res)) return { state, steps: i + 1, t, reached: true };
  }
  return { state, steps: maxSteps, t, reached: false };
}

function makeWave(height, arrival, id) {
  return createWave({
    id,
    seed: "state-audit",
    arrival,
    height,
    period: 9,
    peelAngle: 55,
    peelSpeed: 2.2,
    steepness: 0.8,
    shoulderLength: 40,
    consistency: 0.9,
    peakX: 10,
    peelDir: -1,
    quality: "good",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
  });
}

function catchWave() {
  return createWave({
    id: "audit-takeoff-wave",
    seed: "audit",
    arrival: 100,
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

test("exhaustive 10 x 32 transition matrix: every cell is defined, valid and deterministic", () => {
  assert.equal(SURFER_STATES.length, 10);
  assert.equal(new Set(SURFER_STATES).size, SURFER_STATES.length);
  assert.equal(CONTEXTS.length, 32);

  const edges = new Set();
  const nexts = new Set();
  let cells = 0;
  for (const prev of SURFER_STATES) {
    for (const ctx of CONTEXTS) {
      const next = resolveState(prev, ctx);
      assert.ok(SURFER_STATES.includes(next), `undefined/invalid transition from ${prev} with ${JSON.stringify(ctx)} -> ${String(next)}`);
      assert.equal(resolveState(prev, ctx), next, "transition must be pure and deterministic");
      assert.ok(SURFER_STATES.includes(resolveState(next, ctx)), "closure: next state must also resolve cleanly");
      edges.add(`${prev}->${next}`);
      nexts.add(next);
      cells++;
    }
  }
  assert.equal(cells, 320);
  assert.equal(nexts.size, SURFER_STATES.length, "every state must be reachable as a target of some cell");
  assert.ok(edges.size >= 20, `expected a non-trivial matrix, got ${edges.size} distinct edges`);
  console.log(`state-matrix coverage: ${cells}/320 cells, ${edges.size} distinct edges, ${nexts.size}/10 target states`);
});

test("catch event (takeoff) interrupts LIE_DOWN / CHASE and all manual states; automatic states hold", () => {
  for (const prev of SURFER_STATES) {
    const expected = prev === "RIDING" || prev === "PUSH_OVER" || prev === "TURTLE_ROLL" || prev === "TAKEOFF"
      ? prev
      : "TAKEOFF";
    for (const base of CONTEXTS.filter((c) => !c.takeoff)) {
      const ctx = { ...base, takeoff: true };
      assert.equal(
        resolveState(prev, ctx),
        expected,
        `takeoff from ${prev} with ${JSON.stringify(ctx)}`,
      );
    }
  }
});

test("fresh pull-down aborts LIE_DOWN / CHASE into TURNING; consumed pull keeps the auto chase", () => {
  const freshTurn = { action: "turn", turnDisconnected: false, turnAtShore: false, takeoff: false };
    for (const prev of ["LIE_DOWN", "CHASE"]) {
      assert.equal(resolveState(prev, freshTurn), "TURNING", `fresh turn must abort ${prev}`);
      for (const ctx of CONTEXTS.filter((c) => !c.takeoff && c.action !== "turn")) {
      assert.equal(resolveState(prev, ctx), prev, `${prev} is hands-free for ${ctx.action}`);
    }
    for (const consumed of [
      { ...freshTurn, turnDisconnected: true },
      { ...freshTurn, turnAtShore: true },
      { ...freshTurn, turnDisconnected: true, turnAtShore: true },
    ]) {
      assert.equal(resolveState(prev, consumed), prev, `turn edge already consumed from ${prev}`);
    }
  }
});

test("manual states respond to every input sector; turn completion/disconnect never sticks in TURNING", () => {
  const clean = { turnDisconnected: false, turnAtShore: false, takeoff: false };
  for (const prev of ["LINEUP", "POSITIONING", "TURNING", "PADDLE"]) {
    assert.equal(resolveState(prev, { ...clean, action: "paddle" }), "PADDLE");
    assert.equal(resolveState(prev, { ...clean, action: "positioning" }), "POSITIONING");
    assert.equal(resolveState(prev, { ...clean, action: "turn" }), "TURNING");
    assert.equal(resolveState(prev, { ...clean, action: "idle" }), "LINEUP");
  }
  for (const prev of ["RIDING", "PUSH_OVER", "TURTLE_ROLL", "TAKEOFF"]) {
    for (const ctx of CONTEXTS) {
      assert.equal(resolveState(prev, ctx), prev, `${prev} owns the board until its watchdog exit`);
    }
  }
  for (const turnCtx of [
    { action: "turn", turnDisconnected: true, turnAtShore: false, takeoff: false },
    { action: "turn", turnDisconnected: false, turnAtShore: true, takeoff: false },
    { action: "turn", turnDisconnected: true, turnAtShore: true, takeoff: false },
  ]) {
    assert.equal(resolveState("TURNING", turnCtx), "LINEUP", "completed/consumed turn releases TURNING");
  }
});

test("angle helpers stay well-defined across the +/-PI branch cut used by turnAtShore", () => {
  for (let k = -5; k <= 5; k++) {
    for (const a of [0, 0.1, -0.1, Math.PI - 0.01, -Math.PI + 0.01, Math.PI, -Math.PI]) {
      const w = wrapAngle(a + k * Math.PI * 2);
      assert.ok(Number.isFinite(w) && w > -Math.PI && w <= Math.PI, `wrapAngle(${a + k * Math.PI * 2}) = ${w}`);
      assert.equal(isAtShore(w), Math.abs(Math.abs(w) - Math.PI) <= AT_SHORE_EPS);
    }
  }
  assert.equal(isAtShore(Math.PI), true);
  assert.equal(isAtShore(-Math.PI), true);
  assert.equal(isAtShore(SHORE_YAW), true);
  assert.equal(isAtShore(0), false);
  assert.equal(isAtShore(Math.PI - AT_SHORE_EPS * 0.5), true);
  assert.equal(isAtShore(Math.PI - AT_SHORE_EPS * 2), false);
  assert.ok(Math.abs(wrapAngle(shoreTargetYaw(0.1) - SHORE_YAW)) < 1e-9);
  assert.ok(Math.abs(wrapAngle(shoreTargetYaw(-0.1) + SHORE_YAW)) < 1e-9);
});

test("watchdog paths: TURNING, LIE_DOWN and CHASE always exit within bounded time", () => {
  let state = createSurfer();
  const committed = runUntil(state, down(), (s) => s.mode !== "TURNING", 600);
  assert.equal(committed.reached, true, "TURNING commit watchdog reaches completion");
  assert.equal(committed.state.mode, "LIE_DOWN");

  const chase = runUntil(committed.state, idle(), (s) => s.mode === "CHASE", 120);
  assert.equal(chase.reached, true, "LIE_DOWN duration watchdog enters CHASE");
  assert.ok(chase.steps <= Math.ceil(LIE_DOWN_DURATION / DT) + 2);

  const timeout = runUntil(
    chase.state,
    idle(),
    (s) => s.mode !== "CHASE",
    Math.ceil(Math.max(0.5, DEFAULT_PARAMS.chaseMaxTime) / DT) + 5,
    chase.t,
  );
  assert.equal(timeout.reached, true, "CHASE too-early watchdog eases off");
  assert.equal(timeout.state.mode, "PADDLE");
  assert.equal(timeout.state.paddleBack?.active, true);
  const settled = runUntil(timeout.state, idle(), (s) => s.mode === "LINEUP", 1200, timeout.t);
  assert.equal(settled.reached, true, "paddle-back settles back into LINEUP");

  // Fresh pull-down during CHASE aborts back to the sitting lineup.
  const aborted = runUntil(chase.state, down(), (s) => s.mode === "TURNING", 1, chase.t);
  assert.equal(aborted.reached, true, "CHASE remains interruptible by a fresh pull-down");
  assert.equal(aborted.state.turnBack, true);
  const back = runUntil(aborted.state, down(), (s) => s.mode === "LINEUP", 600, aborted.t);
  assert.equal(back.reached, true, "abort turn-back completes into LINEUP");

  // Drag-up during TURNING aborts the pull and returns to sitting seaward.
  let mid = createSurfer();
  mid = runUntil(mid, down(), (s) => s.locomotion.yaw > 0.3, 60).state;
  const turnAbort = step(mid, up(), 1);
  assert.equal(turnAbort.state.mode, "TURNING");
  assert.equal(turnAbort.state.turnBack, true);
  const backFromMid = runUntil(turnAbort.state, idle(), (s) => s.mode === "LINEUP", 600, 1);
  assert.equal(backFromMid.reached, true, "interrupted TURNING returns to LINEUP");
});

test("watchdog paths: TAKEOFF, RIDING, PUSH_OVER and TURTLE_ROLL all escape", () => {
  const wave = catchWave();
  const field = { activeWavesAt: () => [wave] };
  let state = {
    ...createSurfer(),
    mode: "PADDLE",
    locomotion: { ...createSurfer().locomotion, x: 0, z: 0, yaw: Math.PI, speed: 1.5 },
    pose: {
      ...createSurfer().pose,
      gazeYaw: Math.PI,
      bodyYaw: Math.PI,
      boardYaw: Math.PI,
    },
  };
  const takeoff = runUntil(state, up(), (s) => s.mode === "TAKEOFF", 180, 99, field);
  assert.equal(takeoff.reached, true, "established propulsion enters TAKEOFF");
  const riding = runUntil(takeoff.state, idle(), (s) => s.mode === "RIDING", 300, takeoff.t, field);
  assert.equal(riding.reached, true, "pop-up watchdog enters RIDING");

  // Wave dissipation / riding exit -> automatic paddle-back -> lineup.
  const exit = runUntil(
    { ...riding.state, rideWave: null, riding: null },
    idle(),
    (s) => s.mode === "PADDLE" && Boolean(s.paddleBack?.active),
    2,
    riding.t,
  );
  assert.equal(exit.reached, true, "RIDING exit watchdog starts paddle-back");
  const home = runUntil(exit.state, idle(), (s) => s.mode === "LINEUP", 1200, exit.t);
  assert.equal(home.reached, true, "paddle-back returns from a ride to LINEUP");

  // TAKEOFF wave-expiry watchdog (no ride wave) -> sitting lineup.
  const expired = step({ ...takeoff.state, rideWave: null }, idle(), takeoff.t, field);
  assert.equal(expired.state.mode, "LINEUP");

  // Exposure watchdogs: small wave push-over, big wave turtle-roll.
  for (const [height, kind] of [[0.8, "PUSH_OVER"], [1.5, "TURTLE_ROLL"]]) {
    const w = makeWave(height, 20, `audit-${height}`);
    const encounterField = { activeWavesAt: (t) => (t >= 14 && t <= w.endTime ? [w] : []) };
    let s = {
      ...createSurfer(),
      mode: "PADDLE",
      locomotion: { ...createSurfer().locomotion, x: 0, z: -8, yaw: 0, speed: 1.2 },
      lineupX: 0,
      lineupZ: 0,
    };
    let t = 17.4;
    let seen = false;
    let settled = false;
    for (let i = 0; i < 1200; i++) {
      const frame = s.encounter || s.paddleBack || s.mode === "PUSH_OVER" || s.mode === "TURTLE_ROLL"
        ? idle()
        : up();
      s = step(s, frame, t, encounterField).state;
      t += DT;
      if (s.mode === kind) seen = true;
      if (seen && s.mode === "LINEUP" && s.encounter === null && s.paddleBack === null) {
        settled = true;
        break;
      }
    }
    assert.equal(seen, true, `${kind} watchdog must be reachable`);
    assert.equal(settled, true, `${kind} encounter watchdog must return to LINEUP`);
  }
});

test("watchdog path: CHASE too-late whitewater hands off to an encounter, then returns to LINEUP", () => {
  const wave = makeWave(1.5, 20, "audit-too-late");
  const field = { activeWavesAt: (t) => (t >= 14 && t <= wave.endTime ? [wave] : []) };
  let state = {
    ...createSurfer(),
    mode: "CHASE",
    locomotion: { ...createSurfer().locomotion, x: 0, z: 0, yaw: Math.PI, speed: 1.2 },
    lineupX: 0,
    lineupZ: 0,
  };
  const hit = runUntil(state, idle(), (s) => s.mode === "TURTLE_ROLL" || s.mode === "PUSH_OVER", 120, 20, field);
  assert.equal(hit.reached, true, "too-late whitewater interrupts CHASE into an encounter");
  const settled = runUntil(hit.state, idle(), (s) => s.mode === "LINEUP", 1200, hit.t, field);
  assert.equal(settled.reached, true, "too-late encounter returns to LINEUP");
});
