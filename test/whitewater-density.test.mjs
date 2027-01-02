// S3 whitewater density / lifecycle proof (Wyatt rule: once broken, a wave
// stays a LONG whitewater zone decaying gradually far down the wave - never
// sparse transparent foam, never a vanishing wall).
//
// The density probe compiles the exact GLSL helper the sea fragment shader
// calls (iwWhitewaterAlpha in src/render/wave-glsl.ts) through
// test/glsl-eval.mjs and feeds it the real CPU wave equation state from
// production seeded schedules. The method (sample set, ages, display inputs)
// is documented at the top of scripts/whitewater-density-probe.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  WAVE_SHAPE,
  WAVE_VISIBILITY,
  WaveField,
  createWave,
  sampleWave,
  waveCrestZ,
  waveSpeed,
} from "../src/wave.ts";
import {
  MAX_WAVES,
  packWaves,
  seaDisplayGlsl,
  seaHeightGlsl,
  waveFieldGlsl,
} from "../src/render/wave-glsl.ts";
import { compileGlsl } from "./glsl-eval.mjs";
import {
  compileWhitewaterDisplay,
  measureWhitewaterDensity,
} from "../scripts/whitewater-density-probe.mjs";

test("whitewater display density meets the long-lived lace-zone targets", () => {
  const m = measureWhitewaterDensity();
  assert.equal(m.waves, 15, "production seeded good/exceptional waves sampled");
  assert.ok(m.n > 10000, `sample set size ${m.n}`);

  // Lace rework (wb-foam-lace): the whitewater keeps a dense connected body
  // (before the lace rework: mean 0.632, >0.5 72.6%, flat white 12.6%) but
  // no longer reads as a snow blanket: thin lace edges/veil are translucent
  // (alpha ramp starts higher), the torn structure is stronger and the
  // front dissolves into filaments + fine spray.
  // Thresholds restored to the pre-wb-foam-lace (7bd09e7) values by
  // wb-continuity-guard: the lace rework measured mean 0.539, >0.5 59.3%,
  // >0.1 88.7%, so the tighter bounds pass on the current tree and the
  // loosened ones were pure guard erosion. The genuinely tightened bounds
  // from that slice (mean upper 0.75, std >= 0.24, flatWhite < 0.10) stay.
  assert.ok(m.meanAlpha >= 0.45 && m.meanAlpha <= 0.75, `mean alpha ${m.meanAlpha.toFixed(3)} outside 0.45..0.75`);
  assert.ok(m.fracGt05 >= 0.55, `alpha > 0.5 on ${(m.fracGt05 * 100).toFixed(1)}% < 55%`);
  // The zone never goes sparse-transparent: most samples keep visible foam.
  assert.ok(m.fracGt01 >= 0.85, `alpha > 0.1 on ${(m.fracGt01 * 100).toFixed(1)}% < 85%`);
  // Lace still reads: holes stay torn open but not dominant.
  assert.ok(m.fracOpenHoleGt05 <= 0.20, `openHole > 0.5 on ${(m.fracOpenHoleGt05 * 100).toFixed(1)}% > 20%`);
  // Texture variance preserved (strengthened: lace > blanket variance) and
  // the flat white-out sheet is now rare, not just uncommon.
  assert.ok(m.stdAlpha >= 0.24, `alpha std ${m.stdAlpha.toFixed(3)} < 0.24`);
  assert.ok(m.fracFlatWhite < 0.10, `flat white ${(m.fracFlatWhite * 100).toFixed(1)}% >= 10%`);
  // Old whitewater (> 9.5 s) stays visibly alive and decay ordering is strict.
  assert.ok(m.oldMean >= 0.30, `old (>9.5s) mean alpha ${m.oldMean.toFixed(3)} < 0.30`);
  assert.ok(
    m.freshMean > m.midMean && m.midMean > m.oldMean,
    `fresh ${m.freshMean.toFixed(3)} > mid ${m.midMean.toFixed(3)} > old ${m.oldMean.toFixed(3)}`,
  );
  // Decay is gradual AND readable: fresh front clearly brighter than the
  // aged veil (measured gap 0.21 on the lace model; 0.16 on the blanket).
  assert.ok(m.freshMean > m.oldMean + 0.10, `fresh-old decay contrast ${m.freshMean.toFixed(3)} - ${m.oldMean.toFixed(3)} <= 0.10`);
});

test("baseline probe reproduces the pre-S3 model and restores lifecycle constants", () => {
  const before = [WAVE_SHAPE.foamVeilAge, WAVE_SHAPE.foamFadeSpan];
  const base = measureWhitewaterDensity({ baseline: true });
  assert.deepEqual([WAVE_SHAPE.foamVeilAge, WAVE_SHAPE.foamFadeSpan], before, "baseline probe restored constants");
  const now = measureWhitewaterDensity();
  // The display + lifecycle changes actually move the rendered metric.
  assert.ok(now.meanAlpha > base.meanAlpha + 0.25, `mean ${base.meanAlpha.toFixed(3)} -> ${now.meanAlpha.toFixed(3)}`);
  assert.ok(now.fracGt05 > base.fracGt05 + 0.3, `>0.5 ${base.fracGt05.toFixed(2)} -> ${now.fracGt05.toFixed(2)}`);
  assert.ok(now.fracOpenHoleGt05 < base.fracOpenHoleGt05 - 0.15, "holes reduced");
  assert.ok(now.oldMean > base.oldMean + 0.25, `old ${base.oldMean.toFixed(3)} -> ${now.oldMean.toFixed(3)}`);
  assert.ok(base.freshMean > base.midMean && base.midMean > base.oldMean, "baseline ordering sanity");
});

test("scene calls the shared whitewater display helper (single rendered formula)", async () => {
  const scene = await readFile("src/scene.ts", "utf8");
  assert.match(
    scene,
    /vec4 ww = iwWhitewaterAlpha\(vec2\(foamAlong, foamD\), foamField, foamAge, foamBehind,\s*pixelWorld, uTime, lowSunAmt, proneAmt\)/,
  );
  assert.match(scene, /foamAlpha = ww\.x;/);
  assert.doesNotMatch(scene, /float churn = mix\(/, "coverage math must live only in iwWhitewaterAlpha");
  const display = seaDisplayGlsl();
  assert.match(display, /vec4 iwWhitewaterAlpha\(vec2 foamTex, float foamField, float foamAge, float foamBehind,/);
  assert.match(display, /return vec4\(foamAlpha, openHole, litRaw, fleckMix\);/);
  const start = display.indexOf("vec4 iwWhitewaterAlpha(");
  const end = display.indexOf("// Foam patch texture", start);
  const body = display.slice(start, end);
  assert.ok(body.includes("iwSceneNoise2("), "helper uses the scene hash/noise mirror");
  assert.ok(body.includes("iwSceneHash21("), "Voronoi cells use the scene hash mirror");
  assert.ok(!body.includes("iwNoise2("), "must not use the older display noise hash");
  assert.ok(!body.includes("iwHash21("), "must not use the older display cell hash");
});

test("CPU/GLSL wave foam parity through the extended old-foam lifecycle", () => {
  const wave = createWave({
    id: "density-life-wave", seed: "density-life", arrival: 100, height: 1.4, period: 11,
    peelAngle: 50, peelSpeed: 1.2, steepness: 0.7, shoulderLength: 40,
    consistency: 0.9, peakX: 10, peelDir: -1, quality: "good",
    setIndex: 0, indexInSet: 1, setSize: 4,
  });
  const packed = packWaves([wave]);
  const core = [], peel = [], misc = [];
  for (let i = 0; i < MAX_WAVES; i++) {
    const o = i * 4;
    core.push({ x: packed.core[o], y: packed.core[o + 1], z: packed.core[o + 2], w: packed.core[o + 3] });
    peel.push({ x: packed.peel[o], y: packed.peel[o + 1], z: packed.peel[o + 2], w: packed.peel[o + 3] });
    misc.push({ x: packed.misc[o], y: packed.misc[o + 1], z: packed.misc[o + 2], w: packed.misc[o + 3] });
  }
  const gpu = compileGlsl(waveFieldGlsl() + "\n" + seaHeightGlsl(), { core, peel, misc, count: packed.count });
  const x = wave.peakX + wave.peelDir * 10;
  const tPass = wave.breakStart + 10 / wave.peelSpeed;
  let checked = 0;
  let maxErr = 0;
  let aliveAt16 = 0;
  for (const age of [4.0, 7.0, 9.5, 11.0, 13.0, 16.0]) {
    const t = tPass + age;
    if (t > wave.endTime) continue;
    const cz = waveCrestZ(wave, t);
    for (const d of [-1.5, 0.5, 2.5, 4.5, 6.5, 8.5]) {
      const cpu = sampleWave(wave, x, cz + d, t);
      const g = gpu.sampleFieldGlsl({ x, y: cz + d }, t);
      const err = Math.abs(cpu.foam - g.z);
      maxErr = Math.max(maxErr, err);
      checked++;
      if (age >= 16 && cpu.foam > aliveAt16) aliveAt16 = cpu.foam;
    }
  }
  assert.ok(checked >= 30, `checked ${checked} lifecycle samples`);
  assert.ok(maxErr <= 1e-5, `CPU/GLSL foam max error ${maxErr.toExponential(2)}`);
  assert.ok(aliveAt16 > 0.20, `old whitewater (16 s) still alive: max foam ${aliveAt16.toFixed(3)}`);
  // The GLSL mirror is generated from the same lifecycle constants.
  const glsl = waveFieldGlsl();
  assert.ok(
    glsl.includes("smoothstepGlsl(8.0, 80.0, foamAge)"),
    "GLSL veil fade mirrors WAVE_SHAPE.foamVeilAge=8 * foamFadeSpan=10 (8..80 s)",
  );
  assert.ok(WAVE_SHAPE.foamVeilAge * WAVE_SHAPE.foamFadeSpan >= 40, "veil fade is long-lived");
});

test("closeout whitewater display alpha stays visible >= 5 board lengths past closeEnd", () => {
  const alphaFn = compileWhitewaterDisplay();
  const B = WAVE_VISIBILITY.boardLength;
  const V2 = (x, y) => ({ x, y });
  let audited = 0;
  for (const seed of ["inwave", "naive-player", "seed-3"]) {
    const field = new WaveField(DEFAULT_PARAMS, seed);
    let perSeed = 0;
    for (const wave of field.waves) {
      if (wave.arrival > 600 || perSeed >= 4) break;
      if (wave.quality !== "good" && wave.quality !== "exceptional") continue;
      if (waveCrestZ(wave, wave.closeEnd) > WAVE_VISIBILITY.shoreEdge - WAVE_VISIBILITY.fadeWidth) continue;
      perSeed++;
      audited++;
      const fx = wave.peakX + wave.peelDir * Math.max(2, wave.shoulderLength - 1);
      const c = waveSpeed(wave);
      const halfW = Math.max(WAVE_SHAPE.foamWidthMin, c * wave.period * WAVE_SHAPE.foamWidthRatio);
      const ln5 = Math.sqrt(Math.log(5));
      const dMin = WAVE_SHAPE.foamCenter - WAVE_SHAPE.foamBackRatio * halfW * ln5;
      const dMax = WAVE_SHAPE.foamCenter + WAVE_SHAPE.foamCascadeRatio * halfW * ln5;
      const meanAlphaAt = (extraBoards) => {
        const t = wave.closeEnd + (extraBoards * B) / c;
        const cz = waveCrestZ(wave, t);
        let sum = 0;
        for (let j = 0; j < 10; j++) {
          const d = dMin + ((dMax - dMin) * j) / 9;
          const s = sampleWave(wave, fx, cz + d, t);
          const r = alphaFn(
            V2(wave.shoulderLength, d), Math.max(0, Math.min(1, s.foam)),
            s.foamAge, s.behindFront, 0.04, t, 0, 1,
          );
          sum += r.x;
        }
        return sum / 10;
      };
      const a0 = meanAlphaAt(0);
      const a5 = meanAlphaAt(5);
      assert.ok(a0 >= 0.30, `${seed}/${wave.id}: closeout alpha ${a0.toFixed(3)} < 0.30`);
      assert.ok(a5 >= 0.20, `${seed}/${wave.id}: alpha 5 boards past closeEnd ${a5.toFixed(3)} < 0.20`);
    }
  }
  assert.ok(audited >= 6, `audited ${audited} closeouts`);
});
