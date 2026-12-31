import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { initialBoardState, stepBoard } from "../src/board-physics.ts";
import { WaveField, seaHeight } from "../src/wave.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const down = () => buildDragFrame(true, 0, 200, 180, VIEW);
const idle = () => idleFrame();

function boardSurface(x, z, yaw, t, field) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const heightAt = (wx, wz) =>
    seaHeight(wx, wz, t, P.seaHeave) + field.sample(wx, wz, t).height;
  return (lx, lz) => heightAt(x + lx * c - lz * s, z + lx * s + lz * c);
}

// The board nose must ride on the surface outside the deliberate pearl /
// turtle states. This soaks the seated pull-around and automatic chase on
// real wave fields with the buoyancy model.
test("soak: nose never submerges outside pearl/turtle across seeds", () => {
  let worst = 0;
  for (let seed = 0; seed < 4; seed++) {
    const field = new WaveField(P, `nose-soak-${seed}`);
    let state = createSurfer();
    let board = initialBoardState();
    let t = 0;
    let phase = "wait";
    const trig = 2 + seed * 1.7;
    for (let i = 0; i < 60 * 30; i++) {
      let frame = idle();
      if (phase === "wait" && t >= trig && state.mode === "LINEUP") phase = "turn";
      if (phase === "turn") {
        if (state.mode === "TURNING" || state.mode === "LINEUP") frame = down();
        else phase = "chase";
      }
      state = stepSurfer(state, frame, DT, t, field, P).state;
      const { x, z, yaw } = state.locomotion;
      const boardH = boardSurface(x, z, yaw, t, field);
      board = stepBoard(board, boardH, DT);
      if (state.mode !== "TURTLE_ROLL") {
        // Same nose deck probe the visual board uses (1.08m ahead).
        const noseDeckY = board.heave + Math.sin(board.pitch) * 1.08 + 0.075;
        const depth = noseDeckY - boardH(0, -1.08);
        worst = Math.min(worst, depth);
        assert.ok(
          depth >= -0.02,
          `seed ${seed} t=${t.toFixed(2)} mode=${state.mode}: nose depth ${depth.toFixed(3)} (board ${JSON.stringify(board)})`,
        );
      }
      t += DT;
    }
  }
  assert.ok(worst >= -0.02, `worst nose depth ${worst}`);
});

// A pointer held still inside the dead zone is not a fresh drag: it must not
// cancel the automatic return, otherwise the surfer settles at the wrong
// place and the lineup anchor silently drifts.
test("soak: held idle pointer does not cancel automatic return to lineup anchor", () => {
  const base = createSurfer();
  let state = {
    ...base,
    mode: "PADDLE",
    locomotion: { ...base.locomotion, x: 0, z: 6, yaw: Math.PI, speed: 1 },
    lineupX: 0,
    lineupZ: 0,
    paddleBack: {
      active: true,
      strokesDone: 0,
      strokePhase: 0,
      anchorX: 0,
      anchorZ: 0,
      coasting: false,
    },
  };
  const held = buildDragFrame(true, 0, 0, 0, VIEW);
  assert.equal(held.active, true);
  assert.equal(held.action, "idle");
  let t = 0;
  let returned = false;
  for (let i = 0; i < 60 * 30; i++) {
    state = stepSurfer(state, held, DT, t, null, P).state;
    t += DT;
    if (state.mode === "LINEUP") {
      returned = true;
      break;
    }
  }
  assert.ok(returned, "returned to LINEUP within 30s");
  assert.equal(state.mode, "LINEUP");
  assert.ok(Math.abs(state.locomotion.x - 0) < 1e-6, `x at anchor ${state.locomotion.x}`);
  assert.ok(Math.abs(state.locomotion.z - 0) < 1e-6, `z at anchor ${state.locomotion.z}`);
  assert.equal(state.paddleBack, null);
});

// Normal automatic return after a chase (timeout, abort or ride exit) always
// reaches the exact anchor within the 75s watchdog on varied wave seeds.
test("soak: automatic return reaches the exact lineup anchor within 75s across seeds", () => {
  for (let seed = 0; seed < 6; seed++) {
    const field = new WaveField(P, `anchor-soak-${seed}`);
    let state = createSurfer();
    let t = 0;
    let phase = "wait";
    let leftAt = -1;
    let returnedAt = -1;
    let chasing = false;
    const trig = 2.5 + seed * 0.8;
    for (let i = 0; i < 60 * 90; i++) {
      let frame = idle();
      if (phase === "wait" && t >= trig && state.mode === "LINEUP") phase = "turn";
      if (phase === "turn") {
        if (state.mode === "TURNING" || state.mode === "LINEUP") frame = down();
        else if (state.mode === "LIE_DOWN" || state.mode === "CHASE") {
          phase = "chase";
          chasing = true;
        }
      }
      if (chasing && (state.mode === "PUSH_OVER" || state.mode === "TURTLE_ROLL" || state.mode === "RIDING")) {
        frame = idle();
      }
      state = stepSurfer(state, frame, DT, t, field, P).state;
      if (state.mode !== "LINEUP" && leftAt < 0) leftAt = t;
      if (leftAt >= 0 && state.mode === "LINEUP" && state.locomotion.speed === 0) {
        returnedAt = t;
        break;
      }
      t += DT;
    }
    assert.ok(leftAt >= 0, `seed ${seed}: left lineup`);
    assert.ok(returnedAt >= 0 && returnedAt - leftAt <= 75, `seed ${seed}: returned in ${(returnedAt - leftAt).toFixed(1)}s`);
    assert.equal(state.mode, "LINEUP");
    assert.ok(Math.abs(state.locomotion.x) < 1e-9, `seed ${seed}: x ${state.locomotion.x}`);
    assert.ok(Math.abs(state.locomotion.z) < 1e-9, `seed ${seed}: z ${state.locomotion.z}`);
    assert.equal(state.locomotion.speed, 0);
  }
});
