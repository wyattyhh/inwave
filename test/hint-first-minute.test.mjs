// End-to-end first-minute hint acceptance: drive the real stepSurfer pipeline
// with pointer drag frames and verify that each hint appears only in its
// state-machine phase and disappears the moment the player performs it.
// Hint UI is a pure reflection of the state machine — no gameplay feedback.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import {
  HINT_STEPS,
  advanceHintController,
  createHintController,
} from "../src/hint.ts";

const DT = 1 / 60;
const VIEW = 320;
const P = DEFAULT_PARAMS;
const EMPTY = { activeWavesAt: () => [] };
const idle = () => idleFrame();
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
const down = () => buildDragFrame(true, 0, 200, 180, VIEW);

function run(frames, plan, { state = createSurfer(), ctrl = createHintController(null), t = 0 } = {}) {
  const seen = [];
  const persisted = [];
  let elapsedMs = t * 1000;
  for (let i = 0; i < frames; i++) {
    state = stepSurfer(state, plan(i), DT, t, EMPTY, P).state;
    elapsedMs += DT * 1000;
    const next = advanceHintController(ctrl, state.mode, elapsedMs);
    ctrl = next.controller;
    if (next.persist !== null) persisted.push(next.persist);
    seen.push({ mode: state.mode, step: ctrl.step });
    t += DT;
  }
  return { state, ctrl, seen, persisted, t, elapsedMs };
}

test("opening journey: each hint tracks its state and clears on completion", () => {
  // 1. Prone, facing the sea -> paddle hint.
  let run1 = run(2, idle);
  assert.equal(run1.state.mode, "LINEUP");
  assert.equal(run1.seen[0].step, "paddle");
  assert.equal(run1.persisted[0], "seen");

  // 2. Drag up: as soon as the surfer enters PADDLE the hint is gone.
  run1 = run(35, up, run1);
  assert.equal(run1.state.mode, "PADDLE");
  assert.equal(run1.seen.at(-1).step, null, "paddle hint vanishes on completion");
  assert.ok(run1.seen.some((s) => s.mode === "PADDLE" && s.step === null));

  // 3. Release, then pull down and hold: SITTING gets the turn hint, the
  //    committed TURNING pivot is silent, READY gets the chase hint.
  const released = run(2, idle, run1);
  const turned = run(600, down, released);
  const sitting = turned.seen.filter((s) => s.mode === "SITTING");
  assert.ok(sitting.length > 0, "reaches SITTING");
  assert.ok(sitting.some((s) => s.step === "turn"), "turn hint appears in SITTING");
  const turning = turned.seen.filter((s) => s.mode === "TURNING");
  assert.ok(turning.length > 0, "reaches TURNING");
  assert.ok(turning.every((s) => s.step === null), "turn hint vanishes as soon as the pivot commits");
  assert.equal(turned.state.mode, "READY");
  assert.equal(turned.seen.at(-1).step, "chase", "READY asks for the forward drag");

  // 4. Release then drag up: the chase starts hands-free, so the chase hint
  //    disappears immediately and never returns in LIE_DOWN / CHASE.
  const released2 = run(2, idle, turned);
  const chasing = run(90, up, released2);
  assert.ok(["LIE_DOWN", "CHASE", "PADDLE"].includes(chasing.state.mode));
  assert.equal(chasing.seen.at(-1).step, null, "chase hint vanishes on completion");
  assert.ok(chasing.seen.every((s) => s.mode !== "CHASE" && s.mode !== "LIE_DOWN" ? true : s.step === null));
  assert.equal(chasing.ctrl.shown.join(","), "paddle,turn,chase", "each step shown once only");
});

test("first ride hint vanishes on exit and retires the onboarding permanently", () => {
  let ctrl = createHintController(null);
  ctrl = advanceHintController(ctrl, "LINEUP", 0).controller;
  ctrl = advanceHintController(ctrl, "PADDLE", 500).controller;
  ctrl = advanceHintController(ctrl, "SITTING", 900).controller;
  ctrl = advanceHintController(ctrl, "TURNING", 1200).controller;
  ctrl = advanceHintController(ctrl, "READY", 4000).controller;
  ctrl = advanceHintController(ctrl, "CHASE", 5000).controller;

  const riding = advanceHintController(ctrl, "RIDING", 7000);
  assert.equal(riding.controller.step, "ride");
  assert.equal(riding.persist, null);
  assert.equal(HINT_STEPS.ride, "Look along the shoulder.");

  const exit = advanceHintController(riding.controller, "PADDLE", 18_000);
  assert.equal(exit.controller.step, null);
  assert.equal(exit.controller.done, true);
  assert.equal(exit.persist, "paddled");

  // No further state ever brings a hint back in this session.
  for (const mode of ["LINEUP", "SITTING", "READY", "RIDING"]) {
    assert.equal(advanceHintController(exit.controller, mode, 20_000).controller.step, null);
  }
});
