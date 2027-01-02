// Whitewater density / lifecycle probe.
//
// Deterministic, GPU-free measurement of the rendered whitewater coverage
// and alpha model. The display model is the exact GLSL function
// `iwWhitewaterAlpha` from src/render/wave-glsl.ts (same function the sea
// fragment shader calls), compiled here through test/glsl-eval.mjs; the wave
// foam state comes from the CPU wave equation `sampleWave` (src/wave.ts).
//
// Sample set ("broken-zone whitewater samples"):
//   - real seeded WaveField schedule, good / exceptional waves arriving in
//     the first 240 s (uses the production schedule, no hand-made wave);
//   - along-crest positions behind the peel front: 8 evenly spaced points
//     along [1, min(shoulderLength, 40)] m from the peak;
//   - across-crest offsets d = z - crestZ uniformly spaced over the foam
//     footprint where the base dzGate >= 0.20 (same width formula as
//     wave.ts: foamHalfWidth = max(foamHalfWidth, wavelength * foamWidthRatio)),
//     10 points;
//   - foam ages [0.8, 1.5, 2.5, 4.0, 5.5, 7.0, 9.5, 11.0, 13.0, 16.0] s after
//     the peel front passed that along position;
//   - kept samples: broken >= 0.9, wave visibility >= 0.5, t <= endTime.
//   - display inputs: pixelWorld = 0.04 m (typical 20-30 m phone view),
//     noon palette (lowSunAmt = 0), prone view (proneAmt = 1), uWaveFade = 1.
//
// Metrics: mean alpha, fraction alpha > 0.5, fraction alpha > 0.1,
// fraction openHole > 0.5, alpha std (texture variance), fraction flat white
// (alpha >= 0.85), and fresh / mid / old (foamAge > 9.5 s) mean alpha.
// Baseline mode (--baseline) evaluates the pre-S3 display model and life
// cycle (foamVeilAge 9.5 / foamFadeSpan 1.9, old hole/churn/veil coverage)
// through the same sample set, so before/after numbers share one method.
// Usage: node scripts/whitewater-density-probe.mjs [--baseline] [--json out.json]
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  WAVE_SHAPE,
  WaveField,
  sampleWave,
  waveCrestZ,
  waveVisibilityFade,
  waveSpeed,
} from "../src/wave.ts";
import { seaDisplayGlsl } from "../src/render/wave-glsl.ts";
import { glslToJs } from "../test/glsl-eval.mjs";

const V2 = (x, y) => ({ x, y });
const V4 = (x, y, z, w) => ({ x, y, z, w });
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const mix = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// Pre-S3 whitewater display model: the same function with the old coverage
// lines and old lifecycle constants restored (everything else, including the
// scene hash/noise and lighting inputs, is identical).
function baselineDisplayGlsl() {
  const pairs = [
    [
      "float holeR = mix(0.15, 0.28, ageT) * (0.75 + 0.45 * clump);",
      "float holeR = mix(0.30, 0.52, ageT) * (0.75 + 0.50 * clump);",
    ],
    [
      "float foamHoleCut = openHole * mix(0.55, 0.45, ageT);",
      "float foamHoleCut = openHole * mix(0.82, 1.0, ageT);",
    ],
    [
      "float churn = mix(0.50, 0.88, fresh) * body;",
      "float churn = mix(0.16, 0.86, fresh) * body;",
    ],
    [
      "float veil = body * (0.70 + 0.30 * web) * mix(1.0, 0.80, ageT);",
      "float veil = body * web * mix(0.78, 1.12, ageT);",
    ],
    [
      "float cover = max(churn * (1.0 - foamHoleCut), veil * (1.0 - 0.55 * foamHoleCut));",
      "float cover = max(churn * (1.0 - foamHoleCut), veil * (1.0 - 0.45 * foamHoleCut));",
    ],
    [
      "cover *= 1.0 - 0.30 * midOpen * (0.25 + 0.75 * ageT);",
      "cover *= 1.0 - 0.38 * midOpen * (0.25 + 0.75 * ageT);",
    ],
    [
      "cover *= 0.82 + 0.36 * frothCell;",
      "cover *= 0.80 + 0.40 * frothCell;",
    ],
  ];
  let glsl = seaDisplayGlsl();
  for (const [current, old] of pairs) {
    if (!glsl.includes(current)) throw new Error(`baseline probe anchor missing: ${current}`);
    glsl = glsl.replace(current, old);
  }
  return glsl;
}

const compiledCache = new Map();
export function compileWhitewaterDisplay(variant = "current") {
  if (compiledCache.has(variant)) return compiledCache.get(variant);
  const glsl = variant === "baseline" ? baselineDisplayGlsl() : seaDisplayGlsl();
  const js = glslToJs(glsl);
  const fn = new Function(
    "V2", "V4", "clamp", "mix", "smoothstep", "max", "min", "abs", "sqrt",
    "floor", "fract", "exp", "sin", "cos", "dot", "length", "float",
    `${js}\nreturn { iwWhitewaterAlpha };`,
  )(
    V2, V4, clamp, mix, smoothstep, Math.max, Math.min, Math.abs, Math.sqrt,
    Math.floor, (x) => x - Math.floor(x), Math.exp, Math.sin, Math.cos,
    (a, b) => a.x * b.x + a.y * b.y, (v) => Math.hypot(v.x, v.y, v.z ?? 0),
    (x) => x,
  );
  compiledCache.set(variant, fn.iwWhitewaterAlpha);
  return fn.iwWhitewaterAlpha;
}

export const PROBE_SEEDS = ["inwave", "naive-player", "seed-3"];
export const PROBE_AG = 0.04;
const AGES = [0.8, 1.5, 2.5, 4.0, 5.5, 7.0, 9.5, 11.0, 13.0, 16.0];

function stats(values) {
  const n = values.length;
  if (!n) return null;
  let sum = 0;
  for (const v of values) sum += v;
  const mean = sum / n;
  let varSum = 0;
  for (const v of values) varSum += (v - mean) * (v - mean);
  return { n, mean, std: Math.sqrt(varSum / n) };
}

export function measureWhitewaterDensity(options = {}) {
  const seeds = options.seeds ?? PROBE_SEEDS;
  const horizon = options.horizonS ?? 240;
  const baseline = options.baseline === true;
  const alphaFn = compileWhitewaterDisplay(baseline ? "baseline" : "current");
  const savedLifecycle = baseline
    ? [WAVE_SHAPE.foamVeilAge, WAVE_SHAPE.foamFadeSpan]
    : null;
  if (baseline) {
    WAVE_SHAPE.foamVeilAge = 9.5;
    WAVE_SHAPE.foamFadeSpan = 1.9;
  }
  try {
    return measureLoop(seeds, horizon, alphaFn);
  } finally {
    if (savedLifecycle) {
      WAVE_SHAPE.foamVeilAge = savedLifecycle[0];
      WAVE_SHAPE.foamFadeSpan = savedLifecycle[1];
    }
  }
}

function measureLoop(seeds, horizon, alphaFn) {
  const alpha = [];
  const fresh = [];
  const mid = [];
  const old = [];
  const holeHigh = [];
  let flatWhite = 0;
  let waveCount = 0;
  let sampleCount = 0;
  for (const seed of seeds) {
    const field = new WaveField(DEFAULT_PARAMS, seed);
    for (const wave of field.schedule()) {
      if (wave.arrival > horizon) break;
      if (wave.quality !== "good" && wave.quality !== "exceptional") continue;
      waveCount++;
      const alongMax = Math.min(wave.shoulderLength, 40);
      const alongs = [];
      for (let k = 0; k < 8; k++) {
        alongs.push(1 + ((alongMax - 1) * k) / 7);
      }
      const c = waveSpeed(wave);
      const wavelength = c * wave.period;
      const halfW = Math.max(WAVE_SHAPE.foamWidthMin, wavelength * WAVE_SHAPE.foamWidthRatio);
      const ln5 = Math.sqrt(Math.log(5));
      const dMin = WAVE_SHAPE.foamCenter - WAVE_SHAPE.foamBackRatio * halfW * ln5;
      const dMax = WAVE_SHAPE.foamCenter + WAVE_SHAPE.foamCascadeRatio * halfW * ln5;
      for (const along of alongs) {
        const x = wave.peakX + wave.peelDir * along;
        const tPass = wave.breakStart + along / Math.max(wave.peelSpeed, 0.05);
        for (const age of AGES) {
          const t = tPass + age;
          if (t > wave.endTime - 1e-6) continue;
          const crestZ = waveCrestZ(wave, t);
          if (waveVisibilityFade(crestZ, wave) < 0.5) continue;
          for (let j = 0; j < 10; j++) {
            const d = dMin + ((dMax - dMin) * j) / 9;
            const s = sampleWave(wave, x, crestZ + d, t);
            if (s.broken < 0.9) continue;
            const foamField = clamp(s.foam, 0, 1);
            const r = alphaFn(
              V2(along, d), foamField, s.foamAge, s.behindFront,
              PROBE_AG, t, 0, 1,
            );
            const a = r.x;
            const hole = r.y;
            alpha.push(a);
            if (a > 0.5) sampleCount++;
            if (hole > 0.5) holeHigh.push(1);
            else holeHigh.push(0);
            if (a >= 0.85) flatWhite++;
            if (s.foamAge <= 2.5) fresh.push(a);
            else if (s.foamAge >= 4.0 && s.foamAge <= 7.0) mid.push(a);
            if (s.foamAge > 9.5) old.push(a);
          }
        }
      }
    }
  }
  const all = stats(alpha);
  const fr = stats(fresh);
  const md = stats(mid);
  const od = stats(old);
  const hole = stats(holeHigh);
  const exceed50 = alpha.filter((a) => a > 0.5).length / alpha.length;
  const exceed10 = alpha.filter((a) => a > 0.1).length / alpha.length;
  return {
    waves: waveCount,
    n: all?.n ?? 0,
    meanAlpha: all?.mean ?? 0,
    stdAlpha: all?.std ?? 0,
    fracGt05: exceed50,
    fracGt01: exceed10,
    fracOpenHoleGt05: hole?.mean ?? 0,
    fracFlatWhite: flatWhite / Math.max(alpha.length, 1),
    freshMean: fr?.mean ?? 0,
    midMean: md?.mean ?? 0,
    oldMean: od?.mean ?? 0,
    freshN: fr?.n ?? 0,
    midN: md?.n ?? 0,
    oldN: od?.n ?? 0,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const baseline = args.includes("--baseline") || args.includes("--old");
  const jsonIdx = args.indexOf("--json");
  const res = measureWhitewaterDensity({ baseline });
  const label = baseline ? "BEFORE(baseline 9.5/1.9)" : "AFTER";
  console.log(`[${label}] waves=${res.waves} n=${res.n}`);
  console.log(
    `  meanAlpha=${res.meanAlpha.toFixed(3)} std=${res.stdAlpha.toFixed(3)}` +
    ` alpha>0.5=${(res.fracGt05 * 100).toFixed(1)}% alpha>0.1=${(res.fracGt01 * 100).toFixed(1)}%` +
    ` openHole>0.5=${(res.fracOpenHoleGt05 * 100).toFixed(1)}% flatWhite=${(res.fracFlatWhite * 100).toFixed(1)}%`,
  );
  console.log(
    `  fresh=${res.freshMean.toFixed(3)} (n=${res.freshN}) mid=${res.midMean.toFixed(3)} (n=${res.midN})` +
    ` old(>9.5s)=${res.oldMean.toFixed(3)} (n=${res.oldN})`,
  );
  if (jsonIdx >= 0 && args[jsonIdx + 1]) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(args[jsonIdx + 1], JSON.stringify(res, null, 2));
  }
}
