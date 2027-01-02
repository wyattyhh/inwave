import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  DEFAULT_PARAMS,
  SEA_HEAVE_TERMS,
  WaveField,
  seaHeight,
} from "../src/wave.ts";
import { rngFromSeed } from "../src/rng.ts";
import {
  MAX_WAVES,
  packWaves,
  seaHeightGlsl,
  waveFieldGlsl,
} from "../src/render/wave-glsl.ts";
import { compileGlsl } from "./glsl-eval.mjs";

function compileField(field, t) {
  const waves = field.activeWavesAt(t);
  const packed = packWaves(waves);
  const core = [];
  const peel = [];
  const misc = [];
  for (let i = 0; i < MAX_WAVES; i++) {
    const o = i * 4;
    core.push({ x: packed.core[o], y: packed.core[o + 1], z: packed.core[o + 2], w: packed.core[o + 3] });
    peel.push({ x: packed.peel[o], y: packed.peel[o + 1], z: packed.peel[o + 2], w: packed.peel[o + 3] });
    misc.push({ x: packed.misc[o], y: packed.misc[o + 1], z: packed.misc[o + 2], w: packed.misc[o + 3] });
  }
  const glsl = waveFieldGlsl() + "\n" + seaHeightGlsl();
  return compileGlsl(glsl, { core, peel, misc, cap: Array.from(packed.cap), count: packed.count });
}

test("CPU surface queries match the generated GPU GLSL numerically", () => {
  const field = new WaveField(DEFAULT_PARAMS, "parity");
  const rng = rngFromSeed("parity-points");
  let samples = 0;
  let maxErr = 0;
  for (const t of [0, 4, 12, 20, 26, 38, 60, 140, 420]) {
    const gpu = compileField(field, t);
    for (let k = 0; k < 300; k++) {
      const x = -120 + rng() * 240;
      const z = -180 + rng() * 240;
      const cpu = field.sample(x, z, t);
      const surf = gpu.sampleFieldGlsl({ x, y: z }, t);
      const info = gpu.sampleFieldInfoGlsl({ x, y: z }, t);
      const pairs = [
        ["height", cpu.height, surf.x],
        ["steepness", cpu.steepness, surf.y],
        ["foam", cpu.foam, surf.z],
        ["face", cpu.face, surf.w],
        ["crest", cpu.crest, info.w],
        ["foamAge", cpu.foamAge, info.y],
        ["behindFront", cpu.behindFront, info.z],
      ];
      for (const [name, a, b] of pairs) {
        const err = Math.abs(a - b) / (1 + Math.abs(a));
        samples++;
        if (err > maxErr) maxErr = err;
        assert.ok(err < 1e-3, `${name} mismatch at t=${t} (${x.toFixed(2)}, ${z.toFixed(2)}): cpu=${a} gpu=${b}`);
      }
      // Base swell parity (CPU seaHeight vs generated GLSL baseHeight).
      const baseCpu = seaHeight(x, z, t, 1);
      const baseGpu = gpu.baseHeight({ x, y: z }, t);
      assert.ok(Math.abs(baseCpu - baseGpu) < 1e-9, `baseHeight mismatch ${baseCpu} vs ${baseGpu}`);
    }
  }
  assert.ok(samples > 10000);
  assert.ok(maxErr < 1e-4, `max relative parity error ${maxErr}`);
});

test("scene consumes the generated GLSL and shared wave list (no divergent shader)", async () => {
  const scene = await readFile("src/scene.ts", "utf8");
  assert.match(scene, /waveFieldGlsl\(\)/);
  assert.match(scene, /seaHeightGlsl\(\)/);
  assert.match(scene, /packWavesInto\(/);
  assert.match(scene, /activeWavesAt\(/);
  assert.match(scene, /sampleWaveGlsl\(/);
  assert.doesNotMatch(scene, /uWaveMeta/);
  assert.equal(MAX_WAVES, 8);
});

test("sea heave directions are spread (no near-parallel striping pair)", () => {
  // Crest orientation is the wavevector direction mod 180 deg. Two terms
  // closer than 20 deg produce standing stripe moire in the noon glitter
  // (the old terms 1 and 3 ran parallel within ~1 deg).
  const dirs = SEA_HEAVE_TERMS.map(
    (t) => (Math.atan2(t.kz, t.kx) * 180) / Math.PI,
  );
  assert.equal(dirs.length, 4);
  const minGap = 20;
  for (let i = 0; i < dirs.length; i++) {
    for (let j = i + 1; j < dirs.length; j++) {
      const gap = (Math.abs(dirs[i] - dirs[j]) % 180);
      const oriented = Math.min(gap, 180 - gap);
      assert.ok(
        oriented >= minGap,
        `heave terms ${i} and ${j} are near-parallel: ${dirs[i].toFixed(2)} vs ${dirs[j].toFixed(2)} deg (gap ${oriented.toFixed(2)} < ${minGap})`,
      );
    }
  }
  // Every term still travels shoreward (positive kz), as before the fix.
  for (const t of SEA_HEAVE_TERMS) {
    assert.ok(t.kz > 0, `heave term kz must stay positive, got ${t.kz}`);
  }
});
