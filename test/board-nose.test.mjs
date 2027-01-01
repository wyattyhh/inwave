import { test } from "node:test";
import assert from "node:assert/strict";
import { initialBoardState, stepBoard } from "../src/board-physics.ts";

test("nose stays on the water in steep chop", () => {
  let s = initialBoardState();
  for (let i = 0; i < 1800; i++) {
    const t = i / 60;
    const heightAt = (x, z) => 0.4 * Math.sin(t * 1.7 - z * 0.9) + 0.15 * Math.sin(t * 2.9 + x * 2);
    s = stepBoard(s, heightAt, 1 / 60);
    const noseDeckY = s.heave + Math.sin(s.pitch) * 1.08 + 0.075;
    assert.ok(noseDeckY >= heightAt(0, -0.96) - 0.02, `nose submerged at ${t}: ${noseDeckY} vs ${heightAt(0, -0.96)}`);
  }
});
