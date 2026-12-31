// LEFT SWELL fix: the swell line left of the breaking section used to drop
// too fast into flat water. The crest line must now continue as a row of
// waves on BOTH sides of the breaking section (left/right parity, undulating
// at the wave's own wavelength, no decay), with foam gated to the breaking
// section only, and the generated GLSL must match the CPU sample exactly.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PARAMS,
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

test("swell line continues as a row of waves on both sides (left/right parity)", () => {
  for (const peelDir of [-1, 1]) {
    const w = controlledWave(peelDir);
    const t = T;
    const crestZ = waveCrestZ(w, t);
    const wavelength = waveSpeed(w) * w.period;
    // Far-field row points beyond both envelopes (right > shoulderLen + fade
    // = 40, left > shoulderBack + fade = 38): bump crests at k*wavelength,
    // troughs at (k + 0.5)*wavelength.
    const at = (along) => sampleWave(w, w.peakX + w.peelDir * along, crestZ, t);
    for (const k of [2, 3]) {
      const crestL = at(-k * wavelength);
      const crestR = at(k * wavelength);
      const troughL = at(-(k + 0.5) * wavelength);
      const troughR = at((k + 0.5) * wavelength);
      // Left/right parity: the row of waves is symmetric about the peak.
      assert.ok(
        Math.abs(crestL.height - crestR.height) < 1e-9,
        `crest height asymmetry k=${k}: left ${crestL.height} vs right ${crestR.height}`,
      );
      assert.ok(
        Math.abs(troughL.height - troughR.height) < 1e-9,
        `trough height asymmetry k=${k}: left ${troughL.height} vs right ${troughR.height}`,
      );
      // It is a ROW OF WAVES, not flat water: crest clearly above trough.
      assert.ok(crestL.height > troughL.height * 2, `left row flat at k=${k}: ${crestL.height} vs ${troughL.height}`);
      assert.ok(crestR.height > troughR.height * 2, `right row flat at k=${k}: ${crestR.height} vs ${troughR.height}`);
      // The row carries a real wave (does not collapse toward zero).
      assert.ok(crestL.height > 0.8, `left row swell too small at k=${k}: ${crestL.height}`);
      assert.ok(crestR.height > 0.8, `right row swell too small at k=${k}: ${crestR.height}`);
    }
    // No decay with distance: consecutive crests of the row keep the same
    // amplitude, so the swell line continues instead of dropping away.
    const h2 = at(2 * wavelength).height;
    const h3 = at(3 * wavelength).height;
    const h4 = at(4 * wavelength).height;
    assert.ok(Math.abs(h2 - h3) < 1e-9 && Math.abs(h3 - h4) < 1e-9, `row decays: ${h2} ${h3} ${h4}`);
  }
});

test("row undulation runs at the wave's own wavelength, crest at the breaking section", () => {
  const w = controlledWave(-1);
  const t = T;
  const crestZ = waveCrestZ(w, t);
  const wavelength = waveSpeed(w) * w.period;
  const at = (along) => sampleWave(w, w.peakX + w.peelDir * along, crestZ, t);
  // Period of the row equals the wave's wavelength: half-way between crests
  // is a trough, one wavelength further is a crest again.
  const crest = at(2 * wavelength).height;
  const mid = at(2.25 * wavelength).height;
  const trough = at(2.5 * wavelength).height;
  const crestAgain = at(3 * wavelength).height;
  assert.ok(mid < crest && mid < crestAgain, "row is not periodic at the wave wavelength");
  assert.ok(trough < mid, "trough is at half wavelength");
  assert.ok(Math.abs(crest - crestAgain) < 1e-9, "row crest repeats each wavelength");
  // The undulation peaks at the breaking section (along = 0) so the wall
  // blends into the row without a step: the swell component is at full
  // amplitude there, i.e. larger than at the row's mid-slope.
  assert.ok(at(0).height > mid, "row does not peak at the breaking section");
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
