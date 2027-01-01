// The chase gesture state machine and the owner's intuitive controls
// (AGENTS.md, "Intuitive controls principle", Wyatt 2027-01-01):
//
//   1. pull down              -> sit up
//   2. pull down held 0.8 s  -> continuous automatic turn, the opposite arm
//                                waving, then the automatic prone lie-down
//   3. swipe up               -> sit -> prone; prone facing shore -> sprint chase
//   4. locked in, left/right  -> head look + takeoff angle only (never steering)
//   5. pull hold              -> abandon the shoreward line and turn back
//
// Part A unit-tests the pure gesture machine (src/gesture-machine.ts): every
// transition above plus the invalid / no-op ones. Part B drives the whole
// stepSurfer pipeline and asserts the physical result of the same
// transitions, the 0.8 s hold threshold, the turn timing and the turn
// direction (including the opposite-arm wave and the turn-back direction).

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, recommendedTakeoffAngle, stepSurfer } from "../src/surfer.ts";
import {
  CHASE_GESTURES,
  LOCKED_IN_STATES,
  TURN_HOLD_SECONDS,
  classifyChaseGesture,
  createChaseGestureState,
  isLockedIn,
  isProneState,
  stepChaseGesture,
  turnSignToward,
  turnWaveArm,
} from "../src/gesture-machine.ts";
import { wrapAngle, SHORE_YAW } from "../src/state-machine.ts";
import { createRideState } from "../src/riding.ts";
import { createWave, waveCrestZ, waveSpeed } from "../src/wave.ts";

const DT = 1 / 60;
const VIEW = 320;
const P = DEFAULT_PARAMS;
const EMPTY = { activeWavesAt: () => [] };
const idle = () => idleFrame();
const down = () => buildDragFrame(true, 0, 200, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
const left = () => buildDragFrame(true, -160, 0, 180, VIEW);
const right = () => buildDragFrame(true, 160, 0, 180, VIEW);

function stepState(state, frame, t, field = EMPTY) {
  return stepSurfer(state, frame, DT, t, field, P).state;
}

/** Drive the gesture machine the way the surfer does: the mode follows the result. */
function driveGesture(steps, opts = {}) {
  const { mode = "LINEUP", yaw = 0, frame = down } = opts;
  let g = createChaseGestureState();
  let m = mode;
  const trace = [];
  for (let i = 0; i < steps; i++) {
    const f = frame();
    const r = stepChaseGesture(g, {
      mode: m,
      action: f.action,
      active: f.active,
      dt: DT,
      hold: TURN_HOLD_SECONDS,
      yaw,
    });
    g = r.state;
    if (r.sitUp) m = "SITTING";
    if (r.turn) m = "TURNING";
    trace.push(r);
  }
  return { state: g, mode: m, trace };
}

/** One gesture step with sensible defaults (prone, pulling down). */
function gesture(overrides = {}) {
  return stepChaseGesture(createChaseGestureState(), {
    mode: "LINEUP",
    action: "turn",
    active: true,
    dt: DT,
    hold: TURN_HOLD_SECONDS,
    yaw: 0,
    ...overrides,
  });
}

/** Prone -> held pull -> committed pivot -> READY facing shore. */
function runToReady() {
  let state = createSurfer();
  let t = 0;
  let frames = 0;
  for (; frames < 1200 && state.mode !== "READY"; frames++) {
    state = stepState(state, down(), t);
    t += DT;
  }
  assert.equal(state.mode, "READY", "the pull-hold reaches READY");
  // Release the pointer so the next pull is a FRESH gesture (the committed
  // turn consumed the one that is still held), and let the automatic
  // lie-down settle so the surfer is fully prone again.
  for (let i = 0; i < 60; i++) {
    state = stepState(state, idle(), t);
    t += DT;
  }
  assert.ok(state.pose.sit < 0.15, `READY settles prone (${state.pose.sit.toFixed(3)})`);
  return { state, t, frames };
}

/** Step a state under a frame plan, returning the state and the yaw/glance traces. */
function branch(start, plan, frames = 120) {
  let state = start.state;
  let t = start.t ?? 0;
  const yaws = [];
  const glances = [];
  const bodies = [];
  for (let i = 0; i < frames; i++) {
    state = stepState(state, plan(i, t), t);
    yaws.push(state.locomotion.yaw);
    glances.push(state.pose.glanceYaw);
    bodies.push(state.pose.bodyYaw);
    t += DT;
  }
  return { state, yaws, glances, bodies };
}

// ---------------------------------------------------------------------------
// Part A - the gesture state machine (pure)
// ---------------------------------------------------------------------------

test("gesture machine: a drag resolves to exactly one gesture sector", () => {
  assert.deepEqual([...CHASE_GESTURES], ["idle", "pull", "sprint", "sideways"]);
  assert.equal(classifyChaseGesture("idle", false), "idle");
  assert.equal(classifyChaseGesture("turn", true), "pull");
  assert.equal(classifyChaseGesture("paddle", true), "sprint");
  assert.equal(classifyChaseGesture("positioning", true), "sideways");
  // A released pointer is never a gesture, whatever the last sector was.
  assert.equal(classifyChaseGesture("turn", false), "idle");
  assert.equal(classifyChaseGesture("paddle", false), "idle");
});

test("gesture machine: the pull-down sits the prone surfer up at once, with no turn", () => {
  const r = gesture();
  assert.equal(r.sitUp, true, "the pull-down is a body action on the input frame");
  assert.equal(r.turn, null, "a single pull never turns the board");
  assert.equal(r.turnSign, 0);
  assert.equal(r.waveArm, 0);
  assert.ok(r.state.holdTime > 0, "the hold progress is tracked");
  assert.equal(r.state.gesture, "pull");
  assert.equal(r.state.spent, false);
});

test("gesture machine: the held pull commits the automatic turn exactly at the 0.8 s threshold", () => {
  assert.equal(TURN_HOLD_SECONDS, 0.8);
  const { trace } = driveGesture(120);
  const commit = trace.findIndex((r) => r.turn !== null);
  assert.ok(commit >= 0, "the held pull commits a turn");
  // Nothing happens before the threshold.
  for (let i = 0; i < commit; i++) {
    assert.equal(trace[i].turn, null, `no turn before the threshold (frame ${i})`);
  }
  // The commit lands on the frame the hold reaches the threshold.
  const heldAtCommit = (commit + 1) * DT;
  assert.ok(
    heldAtCommit >= TURN_HOLD_SECONDS - 1e-6,
    `the turn waits for the full hold (${heldAtCommit.toFixed(4)} s)`,
  );
  assert.ok(
    heldAtCommit <= TURN_HOLD_SECONDS + 2 * DT,
    `the turn commits right at the threshold (${heldAtCommit.toFixed(4)} s)`,
  );
  const turn = trace[commit];
  assert.equal(turn.turn, "shoreward");
  assert.equal(turn.turnSign, 1, "the shoreward turn from yaw 0 turns right");
  assert.equal(turn.waveArm, -1, "the LEFT arm waves (opposite the right turn)");
  assert.equal(turn.state.spent, true, "the committed gesture is consumed");
});

test("gesture machine: releasing the pull before the threshold cancels the automatic turn", () => {
  const { trace, state } = driveGesture(30); // 0.5 s of hold, well under 0.8 s
  assert.equal(trace.at(-1).turn, null, "no turn before the threshold");
  assert.ok(state.holdTime > 0, "the partial hold was accumulating");
  // Release: the hold is cancelled and nothing turns.
  const released = stepChaseGesture(state, {
    mode: "SITTING",
    action: "idle",
    active: false,
    dt: DT,
    hold: TURN_HOLD_SECONDS,
    yaw: 0,
  });
  assert.equal(released.turn, null);
  assert.equal(released.sitUp, false);
  assert.equal(released.state.holdTime, 0, "the partial hold is cancelled on release");
  assert.equal(released.state.spent, false, "a cancelled gesture is not spent");
});

test("gesture machine: a committed gesture is spent and can never fire a second turn", () => {
  const { trace } = driveGesture(180);
  const commit = trace.findIndex((r) => r.turn !== null);
  assert.ok(commit >= 0);
  for (let i = commit + 1; i < trace.length; i++) {
    assert.equal(trace[i].turn, null, `the consumed hold never fires again (frame ${i})`);
    assert.equal(trace[i].state.spent, true);
  }
  // Leaving the down sector re-arms the gesture for the next pull.
  const rearmed = stepChaseGesture(trace.at(-1).state, {
    mode: "SITTING",
    action: "paddle",
    active: true,
    dt: DT,
    hold: TURN_HOLD_SECONDS,
    yaw: 0,
  });
  assert.equal(rearmed.state.spent, false, "a fresh gesture is armed again");
});

test("gesture machine: a fresh pull while locked in abandons the shoreward line and turns back", () => {
  // The shore turn settles a little short of the branch cut (yaw ~3.13), so
  // the turn back to the sea is a left turn: the RIGHT arm waves.
  for (const mode of LOCKED_IN_STATES) {
    assert.equal(isLockedIn(mode), true, `${mode} is locked in`);
    const r = gesture({ mode, yaw: 3.13 });
    assert.equal(r.turn, "seaward", `${mode}: the pull abandons the shoreward line`);
    assert.equal(r.turnSign, -1, `${mode}: the turn-back from shore is a left turn`);
    assert.equal(r.waveArm, 1, `${mode}: the RIGHT arm waves (opposite the left turn)`);
    assert.equal(r.sitUp, false, `${mode}: the abandon is not a sit-up`);
    assert.equal(r.state.spent, true);
    assert.equal(r.state.holdTime, 0, `${mode}: the abandon carries no hold progress`);
  }
});

test("gesture machine: invalid gestures are no-ops", () => {
  // A sideways drag never sits the surfer up and never turns.
  const side = gesture({ action: "positioning" });
  assert.equal(side.sitUp, false);
  assert.equal(side.turn, null);
  assert.equal(side.state.gesture, "sideways");

  // An up swipe never sits the surfer up and never turns.
  const sprint = gesture({ action: "paddle" });
  assert.equal(sprint.sitUp, false);
  assert.equal(sprint.turn, null);
  assert.equal(sprint.state.gesture, "sprint");

  // A released pointer does nothing at all.
  const released = gesture({ action: "idle", active: false });
  assert.equal(released.sitUp, false);
  assert.equal(released.turn, null);
  assert.equal(released.state.holdTime, 0);

  // The pop-up owns the drag: a down swipe there is camera-only.
  const popUp = gesture({ mode: "TAKEOFF", popUp: true });
  assert.equal(popUp.sitUp, false, "the pop-up is never sat down by a swipe");
  assert.equal(popUp.turn, null, "the pop-up never turns the board");
  assert.equal(popUp.state.spent, true, "the pop-up consumes the down drag");

  // A standing rider is never sat up by a down swipe (TAKEOFF/RIDING).
  assert.equal(isProneState("RIDING"), false);
  assert.equal(isProneState("TAKEOFF"), false);
  assert.equal(isProneState("LINEUP"), true);
  assert.equal(isProneState("SITTING"), false);

  // dt = 0 freezes the machine: no hold progress, no turn.
  const frozen = gesture({ dt: 0 });
  assert.equal(frozen.state.holdTime, 0, "a zero-length step accumulates no hold");
  assert.equal(frozen.turn, null, "a zero-length step never commits a turn");
});

test("gesture machine: the turn sign follows the shortest path (no branch-cut flip)", () => {
  assert.equal(turnSignToward(Math.PI, 0), 1, "toward shore from yaw 0 is a right turn");
  assert.equal(turnSignToward(Math.PI, 2.0), 1);
  assert.equal(turnSignToward(Math.PI, -2.0), -1);
  assert.equal(turnSignToward(0, 3.13), -1, "back to the sea from a completed shore turn is a left turn");
  assert.equal(turnSignToward(Math.PI, Math.PI), 0, "already there: no turn");
  assert.equal(turnWaveArm(1), -1, "a right turn waves the left arm");
  assert.equal(turnWaveArm(-1), 1, "a left turn waves the right arm");
  assert.equal(turnWaveArm(0), 0);
});

// ---------------------------------------------------------------------------
// Part B - the same transitions through the whole surfer pipeline
// ---------------------------------------------------------------------------

test("behaviour 1: pull down = sit up (the body answers at once, the board keeps its inertia)", () => {
  let state = createSurfer();
  assert.equal(state.mode, "LINEUP");
  const seated = stepState(state, down(), 0);
  assert.equal(seated.mode, "SITTING", "the pull-down sits the surfer up immediately");
  assert.equal(seated.pose.sit, 1, "the sit posture is immediate (no slow ramp)");
  assert.ok(Math.abs(seated.locomotion.yaw) < 1e-9, "the board does not turn on the sit-up");
  assert.ok(seated.locomotion.speed < 0.2, "the board carries no speed from the gesture");

  // The same gesture out of a paddle: the body sits, the board keeps gliding.
  let paddling = createSurfer();
  for (let i = 0; i < 90; i++) paddling = stepState(paddling, up(), i * DT);
  assert.equal(paddling.mode, "PADDLE");
  const speedBefore = paddling.locomotion.speed;
  const interrupted = stepState(paddling, down(), 2);
  assert.equal(interrupted.mode, "SITTING");
  assert.ok(interrupted.locomotion.speed > speedBefore * 0.9, "the board keeps gliding");
});

test("behaviour 2: pull + hold 0.8 s = one continuous automatic turn, opposite arm waving, then automatic prone", () => {
  // One continuous pull: the surfer sits up at once and the turn commits
  // exactly at the 0.8 s threshold.
  let state = createSurfer();
  let t = 0;
  let seatedFrames = 0;
  let committedAt = -1;
  let holdAtCommit = 0;
  const yaws = [];
  const rates = [];
  const waveSides = new Set();
  let wavePeak = 0;
  for (let i = 0; i < 1800; i++) {
    const before = state;
    state = stepState(state, down(), t);
    t += DT;
    if (before.mode === "SITTING" && state.mode === "TURNING") {
      committedAt = i;
      holdAtCommit = before.holdTime;
    }
    if (state.mode === "SITTING") seatedFrames++;
    if (state.mode === "TURNING") {
      yaws.push(state.locomotion.yaw);
      rates.push(Math.abs(state.locomotion.yawRate));
      waveSides.add(state.pose.waveArmSide);
      wavePeak = Math.max(wavePeak, state.pose.waveArm);
    }
    if (state.mode === "READY") break;
  }
  assert.ok(committedAt >= 0, "the held pull commits the automatic turn");
  assert.equal(state.mode, "READY", "the turn completes into the automatic prone lie-down");

  // The 0.8 s hold threshold: the surfer is seated for exactly the threshold
  // and the turn takes over on the next frame.
  assert.ok(
    Math.abs(seatedFrames * DT - P.turnHold) <= 2 * DT,
    `the turn commits at the 0.8 s threshold (${seatedFrames} seated frames = ${(seatedFrames * DT).toFixed(3)} s)`,
  );
  assert.ok(
    holdAtCommit < P.turnHold - 1e-6,
    `the previous frame's hold was still below the threshold (${holdAtCommit.toFixed(4)} s): the commit used THIS frame's hold`,
  );

  // Turn timing: it takes real time (never an instant flip, never endless).
  const turnSeconds = yaws.length * DT;
  assert.ok(turnSeconds > 1.2, `the turn is a real rotation (${turnSeconds.toFixed(2)} s)`);
  assert.ok(turnSeconds < 10, `the turn completes in reasonable time (${turnSeconds.toFixed(2)} s)`);

  // Continuity: the heading only ever increases (a right turn) and never snaps.
  for (let i = 1; i < yaws.length; i++) {
    const step = wrapAngle(yaws[i] - yaws[i - 1]);
    assert.ok(step >= -1e-9, `the turn never reverses (frame ${i})`);
    assert.ok(
      Math.abs(step) <= P.turnRate * DT + 1e-6,
      `no heading snap: ${Math.abs(step).toFixed(5)} rad/frame`,
    );
  }
  for (const rate of rates) {
    assert.ok(rate <= P.turnRate + 1e-6, `the heading rate stays inside the cap (${rate})`);
  }
  assert.ok(Math.abs(wrapAngle(state.locomotion.yaw - Math.PI)) < 0.03, "it ends facing shore");

  // The wave is on the arm OPPOSITE the turn: the turn is to the right, so
  // the LEFT arm waves.
  assert.ok(wavePeak > 0.8, `the opposite arm waves clearly (${wavePeak.toFixed(2)})`);
  assert.deepEqual([...waveSides], [-1], "only the left arm waves during the right turn");

  // Automatic prone at the end: the surfer lies back down on its own.
  assert.ok(state.pose.sit < 0.99, `the lie-down starts right out of the turn (${state.pose.sit.toFixed(3)})`);
  assert.equal(state.turnSign, 0, "the turn is over, no direction is carried");
  for (let i = 0; i < 180; i++) {
    state = stepState(state, idle(), t);
    t += DT;
  }
  assert.ok(state.pose.sit < 0.15, `READY auto-lies prone (${state.pose.sit.toFixed(3)})`);
  assert.ok(state.pose.waveArm < 0.05, `the wave settles when the turn ends (${state.pose.waveArm})`);
});

test("behaviour 3: swipe up = sit -> prone, and prone facing shore = sprint chase", () => {
  // Sitting + swipe up: the surfer lies back down on the board.
  let state = createSurfer();
  state = stepState(state, down(), 0);
  assert.equal(state.mode, "SITTING");
  state = stepState(state, up(), DT);
  assert.equal(state.mode, "PADDLE", "the swipe up lies the surfer back down prone");
  for (let i = 0; i < 30; i++) {
    state = stepState(state, idle(), DT * (i + 2));
  }
  assert.ok(state.pose.sit < 0.5, `the sit posture eases back down (${state.pose.sit.toFixed(2)})`);

  // Prone facing shore (READY) + swipe up: the sprint / catch paddle.
  const { state: ready, t: t0 } = runToReady();
  assert.equal(ready.mode, "READY");
  assert.ok(ready.pose.sit < 0.15, "READY is prone, facing shore");
  let chase = stepState(ready, up(), t0);
  assert.equal(chase.mode, "LIE_DOWN", "the swipe up starts the lie-down kick");
  let t = t0 + DT;
  for (let i = 0; i < 180 && chase.mode !== "CHASE"; i++) {
    chase = stepState(chase, idle(), t);
    t += DT;
  }
  assert.equal(chase.mode, "CHASE", "the sprint runs hands-free from there");
  const z0 = chase.locomotion.z;
  for (let i = 0; i < 180; i++) {
    chase = stepState(chase, idle(), t);
    t += DT;
  }
  assert.ok(chase.locomotion.speed > 0.5, `the chase sprints (${chase.locomotion.speed})`);
  assert.ok(chase.locomotion.z > z0, "the chase paddles toward shore");
});

test("behaviour 4: locked in, left/right is a head look + takeoff angle only - it never steers the board or the body", () => {
  const { state: ready, t: t0 } = runToReady();
  let chase = stepState(ready, up(), t0);
  let t = t0 + DT;
  for (let i = 0; i < 180 && chase.mode !== "CHASE"; i++) {
    chase = stepState(chase, idle(), t);
    t += DT;
  }
  assert.equal(chase.mode, "CHASE");
  const start = { state: chase, t };

  const base = branch(start, () => idle());
  const lookLeft = branch(start, () => left());
  const lookRight = branch(start, () => right());

  // The board heading is identical frame-for-frame: the swipe never reaches
  // the movement layer, so it cannot steer or turn the board.
  let maxDiff = 0;
  for (let i = 0; i < base.yaws.length; i++) {
    maxDiff = Math.max(
      maxDiff,
      Math.abs(wrapAngle(lookLeft.yaws[i] - base.yaws[i])),
      Math.abs(wrapAngle(lookRight.yaws[i] - base.yaws[i])),
    );
  }
  assert.ok(maxDiff < 1e-9, `the board heading is independent of the look swipe (${maxDiff})`);

  // The head looks back over the shoulder, both ways.
  assert.ok(lookLeft.state.pose.glanceYaw < -0.5, `left glance ${lookLeft.state.pose.glanceYaw.toFixed(2)}`);
  assert.ok(lookRight.state.pose.glanceYaw > 0.5, `right glance ${lookRight.state.pose.glanceYaw.toFixed(2)}`);
  assert.ok(Math.abs(base.state.pose.glanceYaw) < 0.4, "idle keeps the head forward");

  // The body never follows the look: it stays on the board line.
  for (const r of [lookLeft, lookRight]) {
    assert.ok(
      Math.abs(wrapAngle(r.state.pose.bodyYaw - r.state.locomotion.yaw)) < 0.05,
      "the torso stays on the board line, the head alone looks back",
    );
  }

  // The takeoff angle is the automatic board-profile line inside its cap -
  // the swipe never becomes a steering input.
  const expected = recommendedTakeoffAngle(P.peelDir, P);
  for (const r of [base, lookLeft, lookRight]) {
    assert.ok(
      Math.abs(r.state.chaseAngle - expected) < 1e-9,
      `the takeoff angle stays the automatic profile line (${r.state.chaseAngle})`,
    );
    assert.ok(Math.abs(wrapAngle(r.state.locomotion.yaw - Math.PI - expected)) < 0.06, "the board rides that line");
  }
});

test("behaviour 5: the pull-hold abandons the shoreward line and turns back; releasing early cancels the turn", () => {  // Releasing before the threshold: the automatic turn is cancelled and the
  // surfer stays sitting facing the sea.
  let state = createSurfer();
  state = stepState(state, down(), 0);
  for (let i = 0; i < 30; i++) state = stepState(state, down(), (i + 1) * DT);
  assert.equal(state.mode, "SITTING", "still seated before the threshold");
  assert.ok(state.holdTime > 0, "the hold was accumulating");
  state = stepState(state, idle(), 1);
  assert.equal(state.mode, "SITTING", "the released hold never turns");
  assert.equal(state.holdTime, 0, "the cancelled hold is dropped");

  // The abandon from the locked-in shoreward line.
  const { state: ready, t: t0 } = runToReady();
  const shoreYaw = ready.locomotion.yaw;
  let back = stepState(ready, down(), t0);
  assert.equal(back.mode, "TURNING", "the pull abandons the shoreward line");
  assert.equal(back.turnBack, true, "the abandon targets the sea, not the shore");
  assert.equal(back.turnSign, -1, "the turn-back is a left turn");
  assert.equal(back.pose.waveArmSide, 1, "the RIGHT arm waves (opposite the left turn-back)");

  // The turn-back is continuous and ends seaward, sitting up.
  let t = t0 + DT;
  const yaws = [];
  for (let i = 0; i < 1200 && back.mode !== "SITTING"; i++) {
    back = stepState(back, down(), t);
    t += DT;
    if (back.mode === "TURNING") yaws.push(back.locomotion.yaw);
  }
  assert.equal(back.mode, "SITTING", "the turn-back settles sitting");
  assert.equal(back.turnBack, false);
  assert.ok(Math.abs(wrapAngle(back.locomotion.yaw)) < 0.03, `faces seaward (${back.locomotion.yaw})`);
  assert.ok(back.pose.sit > 0.5, "sitting back up facing the sea");
  for (let i = 1; i < yaws.length; i++) {
    const step = wrapAngle(yaws[i] - yaws[i - 1]);
    assert.ok(step <= 1e-9, `the turn-back never reverses (frame ${i})`);
  }
  assert.ok(
    Math.abs(wrapAngle(shoreYaw - back.locomotion.yaw)) > 2.5,
    "the turn-back really rotates the board back to the sea",
  );

  // The consumed abandon cannot fire twice: the same held pull leaves the
  // surfer sitting, it does not start a second turn.
  for (let i = 0; i < 120; i++) {
    back = stepState(back, down(), t);
    t += DT;
    assert.equal(back.mode, "SITTING", "the consumed pull cannot accumulate a new hold");
    assert.equal(back.holdTime, 0);
  }
});

test("no-op transitions through the pipeline: invalid gestures never change the physical state", () => {
  // Leaving the down sector cancels a partial hold: the turn never commits.
  let state = createSurfer();
  let t = 0;
  for (let i = 0; i < 18; i++) {
    state = stepState(state, down(), t);
    t += DT;
  }
  assert.equal(state.mode, "SITTING");
  assert.ok(state.holdTime > 0, "the hold was building");
  state = stepState(state, up(), t);
  t += DT;
  assert.equal(state.holdTime, 0, "leaving the down sector drops the hold");
  assert.notEqual(state.mode, "TURNING", "the cancelled hold never turns");

  // A swipe up during the committed pivot changes nothing: the turn runs on.
  state = createSurfer();
  t = 0;
  let committed = false;
  for (let i = 0; i < 1200; i++) {
    const before = state;
    state = stepState(state, down(), t);
    t += DT;
    if (before.mode === "SITTING" && state.mode === "TURNING") {
      committed = true;
      break;
    }
  }
  assert.ok(committed, "the held pull commits the pivot");
  for (let i = 0; i < 1200; i++) {
    const wasTurning = state.mode === "TURNING";
    state = stepState(state, i % 2 === 0 ? up() : down(), t);
    t += DT;
    if (wasTurning) {
      assert.equal(state.turnBack, false, "no input turns the committed pivot back");
      assert.ok(state.mode === "TURNING" || state.mode === "READY", "the pivot completes, never aborts");
    }
    if (state.mode !== "TURNING") break;
  }
  assert.equal(state.mode, "READY", "the pivot still completes into READY");

  // A pull-down during the ride is camera-only: it never sits the standing
  // rider down and never turns the board.
  const wave = createWave({
    id: "chase-controls-wave", seed: "cc", arrival: 100, height: 1.6, period: 9,
    peelAngle: 55, peelSpeed: 0.5, steepness: 0.8, shoulderLength: 60,
    consistency: 0.95, peakX: 10, peelDir: -1, quality: "exceptional",
    setIndex: 0, indexInSet: 1, setSize: 4,
  });
  const base = createSurfer();
  const rideT = wave.breakStart + 1;
  let riding = {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: {
      ...base.locomotion,
      x: wave.peakX + wave.peelDir * 8,
      z: waveCrestZ(wave, rideT) + 3.5,
      yaw: SHORE_YAW,
      speed: waveSpeed(wave),
    },
    pose: { ...base.pose, gazeYaw: Math.PI, popUp: 1, sit: 0 },
    riding: createRideState(rideT),
  };
  const field = { activeWavesAt: () => [wave] };
  const rideState = () => ({
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: {
      ...base.locomotion,
      x: wave.peakX + wave.peelDir * 8,
      z: waveCrestZ(wave, rideT) + 3.5,
      yaw: SHORE_YAW,
      speed: waveSpeed(wave),
    },
    pose: { ...base.pose, gazeYaw: Math.PI, popUp: 1, sit: 0 },
    riding: createRideState(rideT),
  });
  // Two identical rides: one with a held down swipe, one without. The swipe
  // is camera-only, so the board line must be identical frame for frame.
  let withSwipe = rideState();
  let withoutSwipe = rideState();
  for (let i = 0; i < 120; i++) {
    withSwipe = stepSurfer(withSwipe, down(), DT, rideT + i * DT, field, P).state;
    withoutSwipe = stepSurfer(withoutSwipe, idle(), DT, rideT + i * DT, field, P).state;
    assert.equal(withSwipe.mode, "RIDING", "the rider stays standing");
    assert.ok(withSwipe.pose.sit < 0.02, `a down swipe never sits the rider up (${withSwipe.pose.sit})`);
    assert.ok(withSwipe.pose.pivot < 0.02, `a down swipe never starts a pivot (${withSwipe.pose.pivot})`);
    assert.ok(
      Math.abs(wrapAngle(withSwipe.locomotion.yaw - withoutSwipe.locomotion.yaw)) < 1e-9,
      "a down swipe never turns the board during the ride",
    );
  }
});
