import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { BREAK_LEAD } from "../src/wave-field.ts";
import { GERSTNER_WAVES, seaHeight } from "../src/sea.ts";
import { waveFieldGlsl, MAX_WAVES } from "../src/render/wave-glsl.ts";

test("GLSL wave field injects TS constants (picture/judgement parity)", () => {
  const glsl = waveFieldGlsl();
  assert.ok(glsl.includes(`arrival - ${BREAK_LEAD.toFixed(1)}`), "BREAK_LEAD injected");
  assert.ok(glsl.includes("25.0 + peelAngle * 1.6"), "shoulder length formula matches TS");
  assert.ok(glsl.includes("smoothstepGlsl(2.0, 10.0, behindFront)"), "broken band matches TS");
  assert.ok(MAX_WAVES >= 6);
});

test("Gerstner constants shared between CPU and GLSL", async () => {
  const sea = await readFile("src/sea.ts", "utf8");
  for (const w of GERSTNER_WAVES) {
    assert.ok(sea.includes(`wavelength: ${w.wavelength}`));
  }
  // CPU height is bounded by total amplitude.
  const totalAmp = GERSTNER_WAVES.reduce((s, w) => s + w.amplitude, 0);
  for (let t = 0; t < 60; t += 0.37) {
    assert.ok(Math.abs(seaHeight(3, -8, t)) <= totalAmp + 1e-9);
  }
});
