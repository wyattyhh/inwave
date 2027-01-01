// Explicit shape assertions for the reconciled wave physics (Wyatt screenshots:
// "waves still look like mounds" -> a long breaking wall/face with a defined
// peak, continuous crest, no saddle and no gaps).
//
// These are geometric assertions on the same CPU/GLSL surface the renderer and
// gameplay read — no golden screenshots, no tuned visual-only mask. They are
// deliberately strict enough to fail on the mound-shaped gamma*d_local model
// (crest dipped at the shallow peak and rose into flank hills), and to pass on
// the wave-energy-limited breaking wall.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  WaveField,
  breakingFrontX,
  sampleWave,
  waveCrestZ,
} from "../src/wave.ts";
import { MAX_WAVES, packWaves, waveFieldGlsl, seaHeightGlsl } from "../src/render/wave-glsl.ts";
import { compileGlsl } from "./glsl-eval.mjs";

const STEP = 0.5;
const SPAN = 60; // metres on each side of the peak along the crest
const WALL_SAMPLES = Math.round((2 * SPAN) / STEP) + 1;

function crestProfile(w, t) {
  const crestZ = waveCrestZ(w, t);
  const out = [];
  for (let i = 0; i < WALL_SAMPLES; i++) {
    const along = -SPAN + i * STEP;
    const x = w.peakX + w.peelDir * along;
    out.push({ along, x, ...sampleWave(w, x, crestZ, t) });
  }
  return out;
}

function gpuField(w, t) {
  const packed = packWaves([w]);
  const core = [], peel = [], misc = [];
  for (let i = 0; i < MAX_WAVES; i++) {
    const o = i * 4;
    core.push({ x: packed.core[o], y: packed.core[o + 1], z: packed.core[o + 2], w: packed.core[o + 3] });
    peel.push({ x: packed.peel[o], y: packed.peel[o + 1], z: packed.peel[o + 2], w: packed.peel[o + 3] });
    misc.push({ x: packed.misc[o], y: packed.misc[o + 1], z: packed.misc[o + 2], w: packed.misc[o + 3] });
  }
  return compileGlsl(waveFieldGlsl() + "\n" + seaHeightGlsl(), {
    core, peel, misc, cap: Array.from(packed.cap), count: packed.count,
  });
}

function firstGoodWaves(seed) {
  const field = new WaveField(DEFAULT_PARAMS, seed);
  return field.wavesAt(40)
    .filter((w) => w.quality === "good" || w.quality === "exceptional")
    .slice(0, 3);
}

test("crest continuity: no breaks, gaps or steps along the crest (CPU + GLSL)", () => {
  for (const w of firstGoodWaves("inwave")) {
    for (const dt of [0, 4, 8]) {
      const t = w.breakStart + dt;
      const crestZ = waveCrestZ(w, t);
      const profile = crestProfile(w, t);
      const gpu = gpuField(w, t);
      const peak = Math.max(...profile.map((p) => p.height));
      let maxStep = 0;
      let minHeight = Infinity;
      for (let i = 0; i < profile.length; i++) {
        const p = profile[i];
        assert.ok(Number.isFinite(p.height), `finite crest height at along=${p.along}`);
        // The whole 120 m crest band is a continuous wave surface: no zero
        // gaps, no missing span between the tail and the shoulder.
        assert.ok(p.height > 0.35 * peak,
          `crest gap at along=${p.along}: ${p.height.toFixed(3)} vs peak ${peak.toFixed(3)}`);
        minHeight = Math.min(minHeight, p.height);
        if (i > 0) {
          const step = Math.abs(p.height - profile[i - 1].height);
          maxStep = Math.max(maxStep, step);
          assert.ok(step < 1.0,
            `crest step ${step.toFixed(3)} m per ${STEP} m at along=${p.along} (dt=${dt})`);
        }
        // The generated GLSL draws the same continuous crest.
        const surf = gpu.sampleFieldGlsl({ x: p.x, y: crestZ }, t);
        assert.ok(Math.abs(p.height - surf.x) / (1 + peak) < 1e-4,
          `CPU/GLSL crest mismatch at along=${p.along}: ${p.height.toFixed(3)} vs ${surf.x.toFixed(3)}`);
      }
      assert.ok(minHeight > 0.35 * peak && maxStep < 1.0);
    }
  }
});

test("no saddle: no saddle-shaped dip in the wave surface along the crest", () => {
  // A saddle-shaped dip flanked by higher crest on both sides is the signature
  // of the old gamma*d_local flank model (peak dipped between two flank hills).
  // Audit the WHOLE crest (tight 0.02 m tolerance ahead of the peel front,
  // 0.05 m across the dissipating bore behind it).
  for (const w of firstGoodWaves("inwave")) {
    for (const dt of [0, 4, 8]) {
      const t = w.breakStart + dt;
      const profile = crestProfile(w, t);
      const frontAlong = w.peelDir * (breakingFrontX(w, t) - w.peakX);
      let checked = 0;
      for (let i = 6; i < profile.length - 6; i++) {
        const tol = profile[i].along >= frontAlong - 2 ? 0.02 : 0.05;
        const h = profile[i].height;
        const left = Math.max(...profile.slice(i - 6, i).map((p) => p.height));
        const right = Math.max(...profile.slice(i + 1, i + 7).map((p) => p.height));
        checked++;
        assert.ok(!(left > h + tol && right > h + tol),
          `crest saddle at along=${profile[i].along} (dt=${dt}): ${h.toFixed(3)} flanked by ${left.toFixed(3)}/${right.toFixed(3)}`);
      }
      assert.ok(checked > 100, `only ${checked} crest samples audited`);
    }
  }
});

test("long wall: the continuous high-crest face is a long wall, not a short mound", () => {
  for (const w of firstGoodWaves("inwave")) {
    // At break onset the whole face is unbroken: measure the contiguous span
    // holding at least 75% of peak height (a mound would be narrow and peaked).
    const t = w.breakStart;
    const profile = crestProfile(w, t);
    const peak = Math.max(...profile.map((p) => p.height));
    let run = 0, longest = 0;
    for (const p of profile) {
      if (p.height >= 0.75 * peak) { run += STEP; longest = Math.max(longest, run); }
      else run = 0;
    }
    assert.ok(longest >= 45,
      `${w.id}: high-crest wall only ${longest.toFixed(1)} m long (peak ${peak.toFixed(2)} m) — reads as a mound`);
    // Also mid-peel: the unbroken shoulder remains a long, continuous face,
    // many board lengths wide rather than a short bump.
    const tMid = w.breakStart + 4;
    const mid = crestProfile(w, tMid);
    const midPeak = Math.max(...mid.map((p) => p.height));
    const frontAlong = w.peelDir * (breakingFrontX(w, tMid) - w.peakX);
    let runMid = 0, longestMid = 0;
    for (const p of mid) {
      if (p.along >= frontAlong - 2 && p.height >= 0.6 * midPeak) {
        runMid += STEP; longestMid = Math.max(longestMid, runMid);
      } else runMid = 0;
    }
    assert.ok(longestMid >= 25,
      `${w.id}: mid-peel unbroken wall only ${longestMid.toFixed(1)} m long (peak ${midPeak.toFixed(2)} m) — reads as a mound`);
  }
});
