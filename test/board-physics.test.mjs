import { test } from "node:test";
import assert from "node:assert/strict";
import { initialBoardState, stepBoard } from "../src/board-physics.ts";

test("board settles floating on flat water", () => {
  let s = initialBoardState();
  for (let i = 0; i < 600; i++) s = stepBoard(s, () => 0, 1 / 60);
  assert.ok(Math.abs(s.heave - 0.055) < 0.005, `heave ${s.heave}`);
  assert.ok(Math.abs(s.pitch - 0.035) < 0.005);
  assert.ok(Math.abs(s.roll) < 0.005);
});

test("board pitches and rolls toward the water plane, with lag", () => {
  let s = initialBoardState();
  // Slope: nose side higher, left rail higher.
  const slope = (x, z) => -z * 0.1 - x * 0.2;
  s = stepBoard(s, slope, 1 / 60);
  assert.ok(s.pitch > 0 && s.pitch < 0.1, "pitch responds but lags the target");
  for (let i = 0; i < 600; i++) s = stepBoard(s, slope, 1 / 60);
  assert.ok(Math.abs(s.pitch - (Math.atan(0.1) + 0.035)) < 0.01, `pitch ${s.pitch}`);
  assert.ok(Math.abs(s.roll - Math.atan(0.2)) < 0.01, `roll ${s.roll}`);
});

test("board follows a passing swell without exploding", () => {
  let s = initialBoardState();
  let maxHeave = -Infinity;
  for (let i = 0; i < 1200; i++) {
    const t = i / 60;
    s = stepBoard(s, (x, z) => 0.35 * Math.sin(t * 0.9 - z * 0.15), 1 / 60);
    maxHeave = Math.max(maxHeave, s.heave);
    assert.ok(Number.isFinite(s.heave) && Math.abs(s.heave) < 1);
  }
  assert.ok(maxHeave > 0.2, "board rises with the swell");
});
