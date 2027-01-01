// Exhaustive state-transition audit for src/state-machine.ts.
// Contract sources: AGENTS.md, specs/001-inwave-homepage/plan.md, STATE.md,
// and the state/layer comments in src/state-machine.ts and src/surfer.ts.
//
// The pure matrix is 13 states x 4 DragActions x 2 turnDisconnected x
// 2 takeoff = 208 cells. Watchdog exits owned by the orchestrator (hold
// thresholds, turn completion, lie-down duration, chase timeout, pop-up,
// ride exit, encounter duration, prone settle) are audited through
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
    for (const takeoff of FLAGS) {
      CONTEXTS.push({ action, turnDisconnected, takeoff });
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

test("exhaustive 13 x 16 transition matrix: every cell is defined, valid and deterministic", () => {
  assert.equal(SURFER_STATES.length, 13);
  assert.equal(new Set(SURFER_STATES).size, SURFER_STATES.length);
  assert.equal(CONTEXTS.length, 16);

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
  assert.equal(cells, 208);
  assert.equal(nexts.size, SURFER_STATES.length, "every state must be reachable as a target of some cell");
  assert.ok(edges.size >= 20, `expected a non-trivial matrix, got ${edges.size} distinct edges`);
  console.log(`state-matrix coverage: ${cells}/208 cells, ${edges.size} distinct edges, ${nexts.size}/13 target states`);
});

test("catch event (takeoff) interrupts LIE_DOWN / CHASE and all manual states; automatic states hold", () => {
  for (const prev of SURFER_STATES) {
    const expected = prev === "RIDING" || prev === "PUSH_OVER" || prev === "TURTLE_ROLL" ||
      prev === "WIPEOUT" || prev === "TAKEOFF"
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

test("fresh pull-down aborts LIE_DOWN / CHASE into TURNING; consumed pull keeps the chase", () => {
  const freshTurn = { action: "turn", turnDisconnected: false, takeoff: false };
  for (const prev of ["LIE_DOWN", "CHASE"]) {
    assert.equal(resolveState(prev, freshTurn), "TURNING", `fresh turn must abort ${prev}`);
    for (const ctx of CONTEXTS.filter((c) => !c.takeoff && c.action !== "turn")) {
      assert.equal(resolveState(prev, ctx), prev, `${prev} is hands-free for ${ctx.action}`);
    }
    const consumed = { ...freshTurn, turnDisconnected: true };
    assert.equal(resolveState(prev, consumed), prev, `turn edge already consumed from ${prev}`);
  }
});

test("manual states respond to every input sector; swipe-down sits up and hold-gated pivot stays with the orchestrator", () => {
  const clean = { turnDisconnected: false, takeoff: false };
  for (const prev of ["LINEUP", "POSITIONING", "PADDLE"]) {
    assert.equal(resolveState(prev, { ...clean, action: "paddle" }), "PADDLE");
    assert.equal(resolveState(prev, { ...clean, action: "positioning" }), "POSITIONING");
    // A down swipe/drag sits the prone surfer up immediately; the board turn
    // itself stays hold-gated with acceleration inertia.
    assert.equal(resolveState(prev, { ...clean, action: "turn" }), "SITTING");
    assert.equal(
      resolveState(prev, { action: "turn", turnDisconnected: true, takeoff: false }),
      "LINEUP",
      "a consumed pull never re-triggers the sit-up",
    );
    // A consumed down gesture keeps the surfer prone idle.
    assert.equal(
      resolveState(prev, { action: "turn", turnDisconnected: true, takeoff: false }),
      "LINEUP",
      "consumed down gesture stays prone idle",
    );
    assert.equal(resolveState(prev, { ...clean, action: "idle" }), "LINEUP");
  }
  for (const ctx of CONTEXTS.filter((c) => !c.takeoff)) {
    // TURNING is fully orchestrator-owned in the pure matrix.
    assert.equal(resolveState("TURNING", ctx), "TURNING", `TURNING owns the board for ${JSON.stringify(ctx)}`);
  }
  for (const ctx of CONTEXTS.filter((c) => !c.takeoff && c.action === "idle")) {
    assert.equal(resolveState("SITTING", ctx), "SITTING", "sitting rests on idle");
    assert.equal(resolveState("READY", ctx), "READY", "ready waits on idle");
  }
  assert.equal(resolveState("SITTING", { ...clean, action: "paddle" }), "PADDLE", "sitting + forward lies back down");
  assert.equal(resolveState("SITTING", { ...clean, action: "positioning" }), "POSITIONING");
  assert.equal(resolveState("SITTING", { ...clean, action: "turn" }), "SITTING", "pivot trigger is hold-gated");
  assert.equal(resolveState("READY", { ...clean, action: "paddle" }), "LIE_DOWN", "forward drag starts the chase");
  assert.equal(resolveState("READY", { ...clean, action: "positioning" }), "READY", "sideways only fine-tunes the angle");
  assert.equal(
    resolveState("READY", { ...clean, action: "turn" }),
    "TURNING",
    "a fresh pull-back in READY turns back around",
  );
  assert.equal(
    resolveState("READY", { action: "turn", turnDisconnected: true, takeoff: false }),
    "READY",
    "the consumed pivot gesture keeps READY waiting",
  );
  for (const prev of ["RIDING", "PUSH_OVER", "TURTLE_ROLL", "WIPEOUT", "TAKEOFF"]) {
    for (const ctx of CONTEXTS) {
      assert.equal(resolveState(prev, ctx), prev, `${prev} owns the board until its watchdog exit`);
    }
  }
});

test("angle helpers stay well-defined across the +/-PI branch cut", () => {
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

test("watchdog paths: hold commit, TURNING, LIE_DOWN and CHASE always exit within bounded time", () => {
  let state = createSurfer();
  // A down swipe sits up immediately, then holding commits the pivot out of
  // the same continuous motion at turnHold.
  const sat = runUntil(state, down(), (s) => s.mode === "SITTING", 120);
  assert.equal(sat.reached, true, "a down swipe sits the surfer up");
  assert.equal(sat.steps, 1, "the sit-up body action is immediate on input");
  assert.equal(sat.state.turnDisconnected, false, "the same held gesture continues");
  const committed = runUntil(sat.state, down(), (s) => s.mode === "TURNING", 240, sat.t);
  assert.equal(committed.reached, true, "keeping the pull held triggers the pivot");
  const completed = runUntil(committed.state, down(), (s) => s.mode !== "TURNING", 600, committed.t);
  assert.equal(completed.reached, true, "committed pivot watchdog reaches completion");
  assert.equal(completed.state.mode, "READY");

  // READY waits forever on idle, auto-lies prone out of the seated pivot,
  // and only a forward drag starts the chase.
  const lying = runUntil(completed.state, idle(), (s) => s.pose.sit < 0.15, 240, completed.t);
  assert.equal(lying.reached, true, "READY auto-lies prone without input");
  assert.equal(lying.state.mode, "READY", "auto-lie stays in READY");
  const waiting = runUntil(lying.state, idle(), (s) => s.mode !== "READY", 240, lying.t);
  assert.equal(waiting.reached, false, "no auto chase from READY");
  const lie = runUntil(completed.state, up(), (s) => s.mode === "LIE_DOWN", 4, completed.t);
  assert.equal(lie.reached, true, "forward drag starts the lie-down");
  const chase = runUntil(lie.state, up(), (s) => s.mode === "CHASE", 120, lie.t);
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
  assert.equal(timeout.state.paddleBack?.active ?? false, false, "no automatic paddle-back after the chase");
  assert.equal(timeout.state.outcome, "too-early");
  // The surfer eases off exactly where the chase ended: under idle input the
  const still = runUntil(timeout.state, idle(), (s) => s.locomotion.speed === 0, 1200, timeout.t);
  assert.equal(still.reached, true, "the eased-off glide decays to a stop");
  const x0 = still.state.locomotion.x;
  const z0 = still.state.locomotion.z;
  let drifts = false;
  let s2 = still.state;
  let t2 = still.t;
  for (let i = 0; i < 300; i++) {
    s2 = step(s2, idle(), t2).state;
    t2 += DT;
    if (s2.locomotion.x !== x0 || s2.locomotion.z !== z0) drifts = true;
  }
  assert.equal(drifts, false, "idle after easing off never drifts");

  // Fresh pull-down during CHASE aborts back to the sitting pose.
  const aborted = runUntil(chase.state, down(), (s) => s.mode === "TURNING", 1, chase.t);
  assert.equal(aborted.reached, true, "CHASE remains interruptible by a fresh pull-down");
  assert.equal(aborted.state.turnBack, true);
  const back = runUntil(aborted.state, down(), (s) => s.mode === "SITTING", 600, aborted.t);
  assert.equal(back.reached, true, "abort turn-back completes into SITTING");

  // Once the pivot is triggered it cannot be interrupted: drag-up, drag-down
  // or idle mid-pivot all keep turning to shore and complete into READY.
  let mid = createSurfer();
  const midSat = runUntil(mid, down(), (s) => s.mode === "TURNING", 240);
  mid = runUntil(midSat.state, down(), (s) => s.locomotion.yaw > 0.3, 120, midSat.t).state;
  const turnUp = step(mid, up(), 10);
  assert.equal(turnUp.state.mode, "TURNING", "drag-up does not interrupt the triggered pivot");
  assert.equal(turnUp.state.turnBack, false, "the triggered pivot never reverses");
  const done = runUntil(turnUp.state, idle(), (s) => s.mode === "READY", 600, 10);
  assert.equal(done.reached, true, "triggered pivot completes fully into READY");
  assert.equal(done.state.turnBack, false);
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

  // Wave dissipation / riding exit -> prone in place, no automatic return.
  const exit = runUntil(
    { ...riding.state, rideWave: null, riding: null },
    idle(),
    (s) => s.mode === "PADDLE",
    2,
    riding.t,
  );
  assert.equal(exit.reached, true, "RIDING exit watchdog returns prone in place");
  assert.equal(exit.state.paddleBack?.active ?? false, false, "no automatic paddle-back after a ride");
  // The post-ride glide coasts down to a prone stop, then idle never drifts.
  let s3 = exit.state;
  let t3 = exit.t;
  let settledRide = false;
  for (let i = 0; i < 60 * 20 && !settledRide; i++) {
    s3 = step(s3, idle(), t3).state;
    t3 += DT;
    settledRide = s3.locomotion.speed === 0 && s3.pose.popUp < 0.05;
  }
  assert.ok(settledRide, "post-ride glide settles prone in place");
  const rx = s3.locomotion.x;
  const rz = s3.locomotion.z;
  for (let i = 0; i < 300; i++) {
    s3 = step(s3, idle(), t3).state;
    t3 += DT;
    assert.equal(s3.locomotion.speed, 0);
    assert.equal(s3.locomotion.x, rx);
    assert.equal(s3.locomotion.z, rz);
  }

  // TAKEOFF wave-expiry watchdog (no ride wave) -> prone lineup.
  const expired = step({ ...takeoff.state, rideWave: null }, idle(), takeoff.t, field);
  assert.equal(expired.state.mode, "LINEUP");

  // Exposure watchdogs: small wave push-over, big wave turtle-roll. The
  // surfer recovers prone exactly where the encounter left them.
  for (const [height, kind] of [[0.8, "PUSH_OVER"], [3.0, "TURTLE_ROLL"]]) {
    const w = makeWave(height, 20, `audit-${height}`);
    const encounterField = { activeWavesAt: (t) => (t >= 14 && t <= w.endTime ? [w] : []) };
    let s = {
      ...createSurfer(),
      mode: "PADDLE",
      locomotion: { ...createSurfer().locomotion, x: 0, z: -8, yaw: 0, speed: 1.2 },
    };
    let t = 17.4;
    let seen = false;
    let settled = false;
    for (let i = 0; i < 1200; i++) {
      const frame = s.encounter || s.mode === "PUSH_OVER" || s.mode === "TURTLE_ROLL"
        ? idle()
        : up();
      s = step(s, frame, t, encounterField).state;
      t += DT;
      if (s.mode === kind) seen = true;
      if (seen && s.mode === "LINEUP" && s.encounter === null && s.locomotion.speed === 0) {
        settled = true;
        break;
      }
    }
    assert.equal(seen, true, `${kind} watchdog must be reachable`);
    assert.equal(settled, true, `${kind} encounter watchdog must return to a prone rest`);
    assert.equal(s.paddleBack?.active ?? false, false, "no automatic paddle-back after an encounter");
  }
});

test("watchdog path: CHASE too-late whitewater hands off to an encounter, then rests prone", () => {
  const wave = makeWave(1.5, 20, "audit-too-late");
  const field = { activeWavesAt: (t) => (t >= 14 && t <= wave.endTime ? [wave] : []) };
  let state = {
    ...createSurfer(),
    mode: "CHASE",
    locomotion: { ...createSurfer().locomotion, x: 0, z: 0, yaw: Math.PI, speed: 1.2 },
  };
  const hit = runUntil(state, idle(), (s) => s.mode === "TURTLE_ROLL" || s.mode === "PUSH_OVER" || s.mode === "WIPEOUT", 120, 20, field);
  assert.equal(hit.reached, true, "too-late whitewater interrupts CHASE into an encounter");
  const settled = runUntil(hit.state, idle(), (s) => s.mode === "LINEUP" && s.encounter === null, 1200, hit.t, field);
  assert.equal(settled.reached, true, "too-late encounter returns to a prone rest");
  assert.equal(settled.state.locomotion.speed, 0);
});
