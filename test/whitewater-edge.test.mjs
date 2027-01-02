// Whitewater edge quality proof (owner visual FAIL: dirty slush fringe on the
// whitewater boundary; edge must transition naturally and decay gradually).
//
// The numeric tests compile the exact rendered display helper
// `iwWhitewaterAlpha` from src/render/wave-glsl.ts through the deterministic
// probe evaluator (same formula the sea fragment shader calls), and sample a
// grid across the analytic foamField boundary, peel-front distance and age.
// The tone checks assert the edge compositing in src/scene.ts keeps the thin
// margin clean white instead of pre-mixing it into grey-teal shallow water.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { compileWhitewaterDisplay } from "../scripts/whitewater-density-probe.mjs";

const alphaFn = compileWhitewaterDisplay();
const V2 = (x, y) => ({ x, y });

function edgeStats(foamField, ages = [1, 2.5, 5, 10], behinds = [0, 0.8]) {
  const values = [];
  for (const age of ages) {
    for (const behind of behinds) {
      for (let x = 0; x < 20; x += 0.5) {
        for (const t of [0, 3.3, 7, 11]) {
          values.push(alphaFn(V2(x, 0.5 + x * 0.1), foamField, age, behind, 0.04, t, 0, 1).x);
        }
      }
    }
  }
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  let variance = 0;
  let max = 0;
  for (const v of values) {
    variance += (v - mean) * (v - mean);
    if (v > max) max = v;
  }
  return { mean, max, std: Math.sqrt(variance / values.length) };
}

test("whitewater edge alpha rises smoothly from zero with no isolated slush islands", () => {
  // Outermost margin is essentially transparent: foam must not pop on as
  // detached semi-transparent flecks ahead of the body.
  for (const ff of [0.04, 0.06, 0.08]) {
    const s = edgeStats(ff);
    assert.ok(s.mean <= 0.02, `foamField ${ff}: edge mean alpha ${s.mean.toFixed(3)} > 0.02`);
    assert.ok(s.max <= 0.05, `foamField ${ff}: isolated edge speck alpha ${s.max.toFixed(3)} > 0.05`);
  }
  // One step further in, noise may only modulate the analytic field - it
  // must not cross an additive threshold into bright standalone slush islands
  // (the old additive ramp produced alpha 0.4-0.85 right at foamField 0.09).
  const low = edgeStats(0.10);
  assert.ok(low.mean <= 0.04, `foamField 0.10 mean alpha ${low.mean.toFixed(3)} > 0.04`);
  assert.ok(low.max <= 0.20, `foamField 0.10 isolated slush alpha ${low.max.toFixed(3)} > 0.20`);

  // Gradual transition: the ensemble mean climbs step by step across a wide
  // field band, with no sudden cliff between adjacent samples.
  const fields = [0.10, 0.12, 0.14, 0.16, 0.18, 0.20, 0.24, 0.28, 0.32, 0.40];
  const means = fields.map((ff) => edgeStats(ff).mean);
  let maxStep = 0;
  for (let i = 1; i < means.length; i++) {
    const step = means[i] - means[i - 1];
    assert.ok(step >= -0.015, `mean alpha drops at foamField ${fields[i]}: ${means[i - 1].toFixed(3)} -> ${means[i].toFixed(3)}`);
    maxStep = Math.max(maxStep, step);
  }
  assert.ok(maxStep <= 0.12, `edge alpha jumps ${maxStep.toFixed(3)} between adjacent field samples`);
  // The fade occupies a real band (no razor-thin hard border).
  assert.ok(means[0] <= 0.03, `edge is not near zero at 0.10: ${means[0].toFixed(3)}`);
  assert.ok(means[3] >= 0.07 && means[5] >= 0.15, `edge ramp too abrupt: 0.16=${means[3].toFixed(3)} 0.20=${means[5].toFixed(3)}`);
  assert.ok(means[fields.length - 1] >= 0.35, `interior alpha too weak at 0.40: ${means[means.length - 1].toFixed(3)}`);
});

test("whitewater edge decays gradually with age and stays softly alive", () => {
  const ages = [0.8, 1.5, 2.5, 4.0, 5.5, 7.0, 9.5, 13.0, 16.0];
  let prev = Infinity;
  for (let i = 0; i < ages.length; i++) {
    const s = edgeStats(0.20, [ages[i]], [0.8]);
    assert.ok(s.mean <= prev + 0.01, `edge alpha rises with age ${ages[i]}: ${prev.toFixed(3)} -> ${s.mean.toFixed(3)}`);
    if (i > 0) {
      const drop = prev - s.mean;
      assert.ok(drop <= 0.12, `edge decay jumps ${drop.toFixed(3)} at age ${ages[i]}`);
    }
    prev = s.mean;
  }
  const last = edgeStats(0.20, [16.0], [0.8]);
  assert.ok(last.mean >= 0.12, `late edge faded to nothing (16 s mean ${last.mean.toFixed(3)})`);
  assert.ok(last.max <= 0.90, `late edge slush spike ${last.max.toFixed(3)}`);
});

test("edge shader uses multiplicative foam ramp and calms fine detail at the margin", async () => {
  const waveGlsl = await readFile("src/render/wave-glsl.ts", "utf8");
  // The old additive noise threshold let noise alone toggle full-alpha pixels.
  assert.doesNotMatch(
    waveGlsl,
    /float surface = smoothstep\(0\.09, 0\.19, foamField \+/,
    "additive foamField threshold returned (isolated edge islands)",
  );
  assert.match(waveGlsl, /float edgeField = foamField \*/, "edge ramp must scale the analytic foamField");
  assert.match(waveGlsl, /float surface = smoothstep\(0\.0, 0\.34, edgeField\)/, "wide soft edge ramp missing");
  assert.match(waveGlsl, /float edgeCalm = smoothstep\(0\.03, 0\.24, foamField\)/, "edge detail calm missing");
});

test("scene thin-edge foam tone is clean white, not pre-mixed grey-teal slush", async () => {
  const scene = await readFile("src/scene.ts", "utf8");
  // Old edge tone: thin foam was pre-mixed toward shallowTone, then alpha
  // blended over dark water -> double-darkened grey fringe.
  assert.doesNotMatch(
    scene,
    /foamTone = mix\(foamTone, mix\(foamTone, shallowTone \* 1\.15, 0\.58\), foamThin \* 0\.52\);/,
    "grey-teal thin-foam pre-mix returned",
  );
  assert.match(scene, /vec3 edgeFoamTone = mix\(uFoam \* 0\.96, uFoam, 0\.70\);/);
  assert.match(scene, /float edgeLift = max\(/, "edge lift must combine foamField and foamThin");
  assert.match(scene, /1\.0 - smoothstep\(0\.05, 0\.30, foamField\)/, "edge lift must follow analytic foamField");
  assert.match(scene, /foamTone = mix\(foamTone, edgeFoamTone, clamp\(edgeLift \* 0\.90, 0\.0, 0\.90\)\);/);
  // Foam shadow no longer pulls 42% toward shallowTone; the dirty grey tone
  // was visible across the torn margin even at noon.
  assert.doesNotMatch(scene, /shallowTone \* 1\.08, 0\.42/, "old dirty foam shadow mix returned");
  assert.match(scene, /vec3 foamShadow = mix\(uFoam \* mix\(0\.78, 0\.70, proneAmt\), shallowTone \* 1\.12, 0\.24 - 0\.06 \* proneAmt\);/);
});
