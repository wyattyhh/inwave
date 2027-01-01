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
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);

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
      if (phase === "wait" && t >= trig && state.mode === "LINEUP") phase = "pull";
      if (phase === "pull") {
        if (state.mode === "LINEUP" || state.mode === "TURNING") frame = down();
        else if (state.mode === "SITTING") frame = state.turnDisconnected ? idle() : down();
        else phase = "chase";
      }
      if (phase === "chase" && state.mode === "READY") frame = up();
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

// A pointer held still inside the dead zone reads as idle: it drives no
// strokes and latches no catch, so a resting surfer stays exactly where they
// are (no drift, no ghost pop-up) even though the pointer stays down.
test("soak: held idle pointer drives nothing and never drifts a resting surfer", () => {
  for (let seed = 0; seed < 3; seed++) {
    const field = new WaveField(P, `held-idle-${seed}`);
    const base = createSurfer();
    let state = { ...base, mode: "PADDLE", locomotion: { ...base.locomotion, x: 0, z: 6, yaw: Math.PI, speed: 0 } };
    const held = buildDragFrame(true, 0, 0, 0, VIEW);
    assert.equal(held.active, true);
    assert.equal(held.action, "idle");
    let t = 0;
    for (let i = 0; i < 60 * 30; i++) {
      state = stepSurfer(state, held, DT, t, field, P).state;
      t += DT;
      assert.ok(state.mode === "PADDLE" || state.mode === "LINEUP" || state.mode === "SITTING",
        `held idle pointer must not change mode, got ${state.mode} at t=${t.toFixed(1)}`);
      assert.equal(state.locomotion.speed, 0, `held idle pointer must not drive speed at t=${t.toFixed(1)}`);
      assert.equal(state.locomotion.x, 0, `held idle pointer never drifts x at t=${t.toFixed(1)}`);
      assert.equal(state.locomotion.z, 6, `held idle pointer never drifts z at t=${t.toFixed(1)}`);
      assert.equal(state.pose.popUp, 0, `no ghost pop-up from a held idle pointer at t=${t.toFixed(1)}`);
      assert.equal(state.outcome, null, `no catch latched from a held idle pointer at t=${t.toFixed(1)}`);
    }
  }
});

// After a chase eases off (too-early) the surfer rests prone exactly where
// the chase ended on varied wave seeds, and idle input afterwards never
// drifts them again (no automatic paddle-back any more).
test("soak: chase ease-off rests prone in place across seeds and idle never drifts", () => {
  for (let seed = 0; seed < 6; seed++) {
    const field = new WaveField(P, `settle-soak-${seed}`);
    let state = createSurfer();
    let t = 0;
    let phase = "wait";
    let chasing = false;
    let easedAt = -1;
    const trig = 2.5 + seed * 0.8;
    for (let i = 0; i < 60 * 90 && easedAt < 0; i++) {
      let frame = idle();
      if (phase === "wait" && t >= trig && state.mode === "LINEUP") phase = "pull";
      if (phase === "pull") {
        if (state.mode === "LINEUP" || state.mode === "TURNING") frame = down();
        else if (state.mode === "SITTING") frame = state.turnDisconnected ? idle() : down();
        else {
          phase = "chase";
          chasing = true;
        }
      }
      if (phase === "chase" && state.mode === "READY") frame = up();
      // An encounter or completed cycle can drop the surfer back to LINEUP;
      // the player tries again with the next wave until a chase eases off.
      if (phase === "chase" && state.mode === "LINEUP" && !state.encounter) phase = "pull";
      state = stepSurfer(state, frame, DT, t, field, P).state;
      if (chasing && state.mode === "PADDLE" && !state.encounter && state.outcome !== null) {
        easedAt = t;
      }
      t += DT;
    }
    assert.ok(easedAt >= 0, `seed ${seed}: chase eases off within 90 s`);
    assert.ok(
      state.outcome === "too-early" || state.outcome === "weak",
      `seed ${seed}: ease-off outcome, got ${state.outcome}`,
    );
    assert.equal(state.paddleBack?.active ?? false, false, `seed ${seed}: no automatic paddle-back`);
    // The glide decays to a prone stop, then idle never drifts again.
    let settled = false;
    for (let i = 0; i < 60 * 20 && !settled; i++) {
      state = stepSurfer(state, idle(), DT, t, field, P).state;
      t += DT;
      settled = state.locomotion.speed === 0 && state.pose.popUp < 0.05 &&
        (state.mode === "PADDLE" || state.mode === "LINEUP");
    }
    assert.ok(settled, `seed ${seed}: settles prone within 20 s after the ease-off`);
    const x0 = state.locomotion.x;
    const z0 = state.locomotion.z;
    for (let i = 0; i < 300; i++) {
      state = stepSurfer(state, idle(), DT, t, field, P).state;
      t += DT;
      assert.equal(state.locomotion.x, x0, `seed ${seed}: idle drift in x at +${i} frames`);
      assert.equal(state.locomotion.z, z0, `seed ${seed}: idle drift in z at +${i} frames`);
      assert.equal(state.locomotion.speed, 0, `seed ${seed}: idle speed at +${i} frames`);
    }
  }
});
