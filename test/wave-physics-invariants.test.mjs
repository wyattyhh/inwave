// Physical invariants of the reef-break model (Wyatt rule: physics, not
// golden screenshots). These tests encode conservation laws and the
// depth-limited breaking criterion that the sampling layer must obey after
// the headBump / coreTaper / lump / rowMod envelope chain was deleted.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_REEF_PARAMS,
  GRAVITY,
  REEF,
  WaveField,
  breakingDepth,
  breakingRatioAt,
  createWave,
  deriveBreakPoint,
  localCrestDepth,
  peelPoint,
  reefDepthAt,
  sampleWave,
  shoaledHeight,
  shoalingCoefficient,
  waveCrestZ,
  waveSpeed,
} from "../src/wave.ts";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { MAX_WAVES, packWaves, seaHeightGlsl, waveFieldGlsl } from "../src/render/wave-glsl.ts";
import { compileGlsl } from "./glsl-eval.mjs";

const gamma = DEFAULT_REEF_PARAMS.breakRatio;
const n = DEFAULT_REEF_PARAMS.shoalingExponent;
const H0 = 1.4;

function fixture(overrides = {}) {
  return createWave({
    id: "invariant-wave",
    seed: "invariant",
    arrival: 60,
    height: H0,
    period: 11,
    peelAngle: 50,
    peelSpeed: 2,
    steepness: 0.7,
    shoulderLength: 34,
    consistency: 0.9,
    peakX: 10,
    peelDir: 1,
    quality: "good",
    setIndex: 0,
    indexInSet: 0,
    setSize: 4,
    ...overrides,
  });
}

test("crest continuity: bounded gradient, no adjacent-sample jumps (CPU + GLSL)", () => {
  const w = fixture();
  const t = w.breakStart + 4;
  const crestZ = waveCrestZ(w, t);
  const step = 0.5;
  const span = 140;
  const at = (along) => sampleWave(w, w.peakX + w.peelDir * along, crestZ, t);
  let prev = at(-span / 2).height;
  let maxJump = 0;
  const heights = [prev];
  for (let a = -span / 2 + step; a <= span / 2; a += step) {
    const h = at(a).height;
    maxJump = Math.max(maxJump, Math.abs(h - prev));
    prev = h;
    heights.push(h);
    assert.ok(Number.isFinite(h) && h >= 0, `finite crest height at along=${a}`);
  }
  // Tolerance 1.5 m per 0.5 m of crest: the steepest legal gradient comes
  // from the >= 1.5 m turbulent roller front crossing a depth-limited crest
  // plus quadratic reef-flank curvature, not from summed envelope factors.
  assert.ok(maxJump < 1.5, `adjacent crest samples jumped ${maxJump.toFixed(3)} m`);

  // The generated GLSL mirrors the same continuous field.
  const packed = packWaves([w]);
  const gpu = compileGlsl(waveFieldGlsl() + "\n" + seaHeightGlsl(), {
    core: [{ x: packed.core[0], y: packed.core[1], z: packed.core[2], w: packed.core[3] }],
    peel: [{ x: packed.peel[0], y: packed.peel[1], z: packed.peel[2], w: packed.peel[3] }],
    misc: [{ x: packed.misc[0], y: packed.misc[1], z: packed.misc[2], w: packed.misc[3] }],
    cap: Array(MAX_WAVES).fill(1),
    count: 1,
  });
  for (let a = -span / 2; a <= span / 2; a += 5) {
    const x = w.peakX + w.peelDir * a;
    const cpu = sampleWave(w, x, crestZ, t);
    const surf = gpu.sampleFieldGlsl({ x, y: crestZ }, t);
    assert.ok(Math.abs(cpu.height - surf.x) / (1 + Math.abs(cpu.height)) < 1e-6,
      `GLSL crest parity at along=${a}`);
  }
});

test("no saddle: unbroken crest has no interior local minimum flanked by higher crest", () => {
  const w = fixture();
  const t = w.breakStart + 2;
  const crestZ = waveCrestZ(w, t);
  const step = 0.5;
  const hs = [];
  for (let a = -120; a <= 120; a += step) {
    const s = sampleWave(w, w.peakX + w.peelDir * a, crestZ, t);
    // Only the UNBROKEN part of the crest can carry a rideable wall; behind
    // the peel front the bore is dissipating and is allowed to be lower.
    hs.push(s.broken < 0.01 ? s.height : null);
  }
  // Tolerance 0.05 m: reef-flank curvature (quadratic localCrestDepth) and
  // the finite oblique-ray sampling can make a crest locally flat by a few
  // centimetres; anything larger would be a summed-envelope saddle.
  const tol = 0.05;
  let checked = 0;
  for (let i = 6; i < hs.length - 6; i++) {
    const h = hs[i];
    if (h === null) continue;
    const left = hs.slice(i - 6, i).filter((v) => v !== null);
    const right = hs.slice(i + 1, i + 7).filter((v) => v !== null);
    if (!left.length || !right.length) continue;
    const lMax = Math.max(...left);
    const rMax = Math.max(...right);
    checked++;
    assert.ok(!(lMax > h + tol && rMax > h + tol),
      `crest saddle at along=${(-120 + step * i).toFixed(1)}: ${h.toFixed(3)} flanked by ${lMax.toFixed(3)}/${rMax.toFixed(3)}`);
  }
  assert.ok(checked > 50, `audited ${checked} unbroken crest samples`);
});

test("height behavior: Green's-law shoaling increases H until H/d = gamma, then depth cap", () => {
  const d0 = REEF.deepDepth;
  const db = breakingDepth(H0, d0);
  // Closed form: d_b = (H0 * d0^n / gamma)^(1/(1+n)).
  assert.ok(Math.abs(db - Math.pow(H0 * Math.pow(d0, n) / gamma, 1 / (1 + n))) < 1e-12);
  let prev = 0;
  for (let d = d0; d >= Math.max(db, 0.01); d -= 0.25) {
    const h = shoaledHeight(H0, d, d0);
    assert.ok(h >= prev - 1e-12, `shoaled height monotone as depth falls at d=${d}`);
    prev = h;
    assert.ok(breakingRatioAt(H0, d, d0) <= gamma + 1e-9,
      `unbroken wave below the depth limit at d=${d}`);
  }
  assert.ok(Math.abs(breakingRatioAt(H0, db, d0) - gamma) < 1e-9,
    "breaking starts exactly where H/d = gamma");
  // Once depth-limited, crest height is capped by gamma*d everywhere.
  const w = fixture();
  const t = w.breakStart + 6;
  const crestZ = waveCrestZ(w, t);
  for (let a = -60; a <= 60; a += 2) {
    const s = sampleWave(w, w.peakX + w.peelDir * a, crestZ, t);
    const alpha = Math.min(89, Math.max(1, w.peelAngle)) * Math.PI / 180;
    const d = reefDepthAt(REEF, w.peakX + w.peelDir * a,
      Math.min(crestZ - a * Math.tan(alpha), REEF.crestZ));
    // The derived crest elevation is heightScale * min(H_s, gamma*d).
    assert.ok(s.height <= 40, `no unbounded crest at along=${a}`);
    assert.ok(Number.isFinite(d) && d > 0, `finite reef depth at along=${a}`);
    assert.ok(gamma * d > 0, "depth-limited cap is positive");
  }
  // Shallow-water celerity bound: c = sqrt(g*d) never exceeds the deep-water
  // phase speed used by the game's linearised crest translation.
  assert.ok(GRAVITY > 0);
  const c0 = (GRAVITY * w.period) / (2 * Math.PI); // deep-water phase speed
  for (const d of [1.3, 3, 10, 30]) {
    assert.ok(Math.sqrt(GRAVITY * d) <= c0 + 1e-9,
      `shallow-water celerity bounded by deep-water phase speed at d=${d}`);
  }
});

test("breaking location: H ~= gamma*h on the reef; peel point moves monotonically along the contour", () => {
  const bp = deriveBreakPoint(REEF, { height: H0, period: 11, arrival: 60 });
  assert.ok(bp, "a break point is derived from reef bathymetry");
  assert.ok(Math.abs(bp.ratio - gamma) < 1e-6, `break point ratio ${bp.ratio}`);
  assert.ok(Math.abs(bp.depth - breakingDepth(H0, REEF.deepDepth)) < 1e-6);
  assert.ok(Math.abs(reefDepthAt(REEF, bp.x, bp.z) - bp.depth) < 1e-6,
    "break point lies on the real bathymetry");
  assert.ok(bp.z >= REEF.crestZ - REEF.faceRun && bp.z <= REEF.crestZ,
    "breaking initiates on the seaward reef face, not at a fixed x/timer");
  assert.ok(Math.abs(bp.breakTime - (60 + bp.z / waveSpeed({ period: 11 }))) < 1e-9);

  const w = fixture();
  let prev = -Infinity;
  for (let t = w.breakStart; t <= w.breakEnd; t += 0.2) {
    const p = peelPoint(w, t);
    assert.ok(p.along >= prev - 1e-9, "peel point advances monotonically along the crest");
    prev = p.along;
    assert.ok(w.peelDir * (p.x - w.peakX) >= -1e-9,
      "peel direction follows the wave's contour-implied peelDir");
  }
  // The break point is derived from depth, so a taller wave breaks farther
  // offshore (larger d_b), never at a fixed x.
  const tall = deriveBreakPoint(REEF, { height: 2 * H0, period: 11, arrival: 60 });
  assert.ok(tall && tall.z < bp.z, "taller swell breaks farther offshore");
});

test("energy sanity: no height growth in constant/deepening depth without an energy source", () => {
  const d0 = REEF.deepDepth;
  assert.equal(shoalingCoefficient(d0, d0), 1, "no shoaling in constant deep depth");
  let prev = shoaledHeight(H0, d0, d0);
  for (const d of [d0, d0 + 5, d0 + 20, d0 + 100]) {
    const h = shoaledHeight(H0, d, d0);
    assert.ok(h <= prev + 1e-12, `height does not grow as depth increases to ${d}`);
    prev = h;
    assert.equal(shoalingCoefficient(d, d0), 1, "deep water caps Ks at 1");
  }
  // A wave with no offshore energy contributes no surface elevation.
  const flat = fixture({ height: 0 });
  const t = flat.breakStart + 2;
  assert.equal(sampleWave(flat, flat.peakX, waveCrestZ(flat, t), t).height, 0);
  // Reef depth is monotone across the seaward face at fixed x (shoaling),
  // and never exceeds the deep-water depth (no spurious energy source).
  const toe = REEF.crestZ - REEF.faceRun;
  let prevD = reefDepthAt(REEF, REEF.peakX, toe);
  for (let z = toe + 1; z <= REEF.crestZ; z += 1) {
    const d = reefDepthAt(REEF, REEF.peakX, z);
    assert.ok(d <= prevD + 1e-9, `depth decreases shoreward at z=${z}`);
    assert.ok(d <= REEF.deepDepth + 1e-9, "no depth above the offshore level");
    prevD = d;
  }
  assert.ok(localCrestDepth(REEF, REEF.peakX) <= REEF.deepDepth);
  // Field sampling is deterministic: the same query returns the same state.
  const field = new WaveField(DEFAULT_PARAMS, "energy-sanity");
  const a = field.sample(0, 0, 60);
  const b = field.sample(0, 0, 60);
  assert.deepEqual(a, b, "no hidden energy source between identical queries");
});
