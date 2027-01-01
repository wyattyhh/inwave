// PHYSICS UPDATE (Wyatt rule): the old rowMod undulation (a cos(2*pi*along/
// wavelength) multiplier) and the left/right parity it produced were a
// free-standing envelope hack. The crest line now continues as ONE connected
// swell line whose height at every along-crest position is derived from the
// local reef depth via Green's law and the depth limit H = gamma*d. There is
// no wavelength-periodic modulation: the depth field is monotone along the
// oblique crest ray, so the unbroken crest has no interior local minimum.
// Foam stays gated to the depth-limited breaking contour and the generated
// GLSL must match the CPU sample exactly.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PARAMS,
  REEF,
  reefDepthAt,
  shoalingCoefficient,
  createWave,
  sampleWave,
  waveCrestZ,
  waveSpeed,
} from "../src/wave.ts";
import { MAX_WAVES, packWaves, seaHeightGlsl, waveFieldGlsl } from "../src/render/wave-glsl.ts";
import { compileGlsl } from "./glsl-eval.mjs";

function controlledWave(peelDir) {
  return createWave({
    id: `swell-row-${peelDir}`,
    seed: "swell-row",
    arrival: 20,
    height: 1.2,
    period: 10,
    peelAngle: 50,
    peelSpeed: 4,
    steepness: 0.6,
    shoulderLength: 30,
    consistency: 1, // lump = 1 everywhere, isolates the row undulation
    peakX: 0,
    peelDir,
    quality: "good",
    setIndex: 0,
    indexInSet: 0,
    setSize: 1,
  });
}

// Mid-peel: front is advancing, both the broken section and the far-field
// swell row are fully alive. Wavelength = speed * period = 4.5 * 10 = 45 m.
const T = 10;

test("unbroken swell line is continuous and its height follows local reef depth", () => {
  for (const peelDir of [-1, 1]) {
    const w = controlledWave(peelDir);
    const t = T;
    const crestZ = waveCrestZ(w, t);
    const at = (along) => sampleWave(w, w.peakX + w.peelDir * along, crestZ, t);
    // Crest continuity: bounded gradient, no adjacent-sample jumps.
    let prev = at(-4 * 45).height;
    let maxStep = 0;
    let minH = Infinity;
    let maxH = 0;
    const hs = [];
    for (let along = -4 * 45 + 0.5; along <= 4 * 45; along += 0.5) {
      const h = at(along).height;
      maxStep = Math.max(maxStep, Math.abs(h - prev));
      prev = h;
      minH = Math.min(minH, h);
      maxH = Math.max(maxH, h);
      hs.push(h);
    }
    // Tolerance 1.5 m per 0.5 m of crest: the steepest legal gradient is
    // the turbulent roller front transition (width >= 1.5 m) crossing a
    // ~10 m depth-limited crest, plus the quadratic reef flank curvature.
    // No envelope steps (a hard gate would jump the full crest height).
    assert.ok(maxStep < 1.5, `crest jumped ${maxStep.toFixed(3)} m in 0.5 m of crest`);
    assert.ok(maxH > 0.8, `swell line carries a real wave (max ${maxH.toFixed(2)})`);
    // No saddle on the unbroken crest: no interior local minimum flanked by
    // higher crest on both sides beyond the 0.05 m reef-geometry tolerance.
    const tol = 0.05;
    for (let i = 5; i < hs.length - 5; i++) {
      const left = Math.max(...hs.slice(i - 5, i));
      const right = Math.max(...hs.slice(i + 1, i + 6));
      assert.ok(
        !(left > hs[i] + tol && right > hs[i] + tol),
        `crest saddle at along=${(-4 * 45 + 0.5 * (i + 1)).toFixed(1)}: ${hs[i].toFixed(3)} flanked by ${left.toFixed(3)}/${right.toFixed(3)}`,
      );
    }
    // The sample's core channel IS Green's-law Ks at the local depth.
    const alpha = Math.min(89, Math.max(1, w.peelAngle)) * Math.PI / 180;
    for (const along of [-90, -45, 0, 45, 90]) {
      const x = w.peakX + w.peelDir * along;
      const d = reefDepthAt(REEF, x, Math.min(crestZ - along * Math.tan(alpha), REEF.crestZ));
      const ks = shoalingCoefficient(d, REEF.deepDepth);
      assert.ok(Math.abs(at(along).core - ks) < 1e-6, `Ks at along=${along}`);
    }
  }
});

test("no wavelength-periodic row modulation: crest height follows local depth", () => {
  const w = controlledWave(-1);
  const t = T;
  const crestZ = waveCrestZ(w, t);
  const at = (along) => sampleWave(w, w.peakX + w.peelDir * along, crestZ, t);
  const wavelength = waveSpeed(w) * w.period;
  const alpha = Math.min(89, Math.max(1, w.peelAngle)) * Math.PI / 180;
  const depthAt = (along) => reefDepthAt(REEF, w.peakX + w.peelDir * along,
    Math.min(crestZ - along * Math.tan(alpha), REEF.crestZ));
  // A rowMod cos(2*pi*along/lambda) envelope would force equal heights at
  // k*lambda regardless of depth. Physically each sample carries Ks from
  // its own local depth (reef flank curvature makes depth non-monotone).
  for (let k = -4; k <= 4; k++) {
    const along = k * wavelength;
    const ks = shoalingCoefficient(depthAt(along), REEF.deepDepth);
    assert.ok(Math.abs(at(along).core - ks) < 1e-6, `Ks derived from local depth at k=${k}`);
  }
  const h = (k) => at(k * wavelength).height;
  const d = (k) => depthAt(k * wavelength);
  assert.ok(
    !(Math.abs(h(2) - h(3)) < 1e-9 && Math.abs(d(2) - d(3)) > 1e-6),
    "constant-amplitude wavelength-periodic row (rowMod) is gone",
  );
});

test("foam only where breaking: none on the continuing swell row", () => {
  for (const peelDir of [-1, 1]) {
    const w = controlledWave(peelDir);
    const t = T;
    const crestZ = waveCrestZ(w, t);
    const wavelength = waveSpeed(w) * w.period;
    const frontAlong = Math.min(w.peelSpeed * (t - w.breakStart), w.shoulderLength);
    // Inside the broken section: foam present behind the front.
    const brokenPoint = sampleWave(w, w.peakX + w.peelDir * (frontAlong - 4), crestZ, t);
    assert.ok(brokenPoint.foam > 0.2, `broken section has no foam (peelDir ${peelDir}): ${brokenPoint.foam}`);
    // Far swell row on both sides: no foam at crests or troughs.
    for (const k of [2, 3]) {
      for (const phase of [0, 0.5]) {
        const along = (k + phase) * wavelength;
        const left = sampleWave(w, w.peakX - peelDir * -along, crestZ, t);
        const right = sampleWave(w, w.peakX + peelDir * along, crestZ, t);
        assert.equal(left.foam, 0, `foam leaked onto left swell row k=${k} phase=${phase}`);
        assert.equal(right.foam, 0, `foam leaked onto right swell row k=${k} phase=${phase}`);
      }
    }
  }
});

test("generated GLSL matches the CPU swell row on the crest line", () => {
  const w = controlledWave(-1);
  const t = T;
  const crestZ = waveCrestZ(w, t);
  const waves = [w];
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
  const gpu = compileGlsl(waveFieldGlsl() + "\n" + seaHeightGlsl(), {
    core,
    peel,
    misc,
    count: packed.count,
  });
  const wavelength = waveSpeed(w) * w.period;
  for (const along of [0, 0.5, 1, 1.5, 2, 2.5, 3, -1.5, -2.5, 2.25, -2.25].map((k) => k * wavelength)) {
    const x = w.peakX + w.peelDir * along;
    const cpu = sampleWave(w, x, crestZ, t);
    const surf = gpu.sampleFieldGlsl({ x, y: crestZ }, t);
    const err = Math.abs(cpu.height - surf.x) / (1 + Math.abs(cpu.height));
    assert.ok(err < 1e-6, `GLSL swell row mismatch at along=${along.toFixed(1)}: cpu=${cpu.height} gpu=${surf.x}`);
  }
});
