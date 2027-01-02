// Crest spray (wb-crest-spray) display-model tests.
//
// The spray lives entirely in the display layer: the exact GLSL helper the
// sea fragment shader calls (iwCrestSpray in src/render/wave-glsl.ts) is
// compiled here through test/glsl-eval.mjs and evaluated numerically, the
// same method as the whitewater density probe. The assertions pin down the
// three acceptance rules for this slice:
//   1. the spray hugs the peel front and its strength rises with face
//      steepness and peel speed,
//   2. the layer auto-dims at night and dissolves with distance,
//   3. it can NEVER read as snow: the droplet grain is masked by the mist
//      band, both alphas stay capped, and the band keeps the wave face
//      legible through it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { seaDisplayGlsl } from "../src/render/wave-glsl.ts";
import { glslToJs } from "./glsl-eval.mjs";

const V2 = (x, y) => ({ x, y: y ?? x });
const V4 = (x, y, z, w) => ({ x, y, z, w });
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const mix = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Compile seaDisplayGlsl() and return its display helpers (JS-evaluated). */
function compileSprayDisplay() {
  const js = glslToJs(seaDisplayGlsl());
  const fn = new Function(
    "V2", "V4", "clamp", "mix", "smoothstep", "max", "min", "abs", "sqrt",
    "floor", "fract", "exp", "sin", "cos", "dot", "length",
    `${js}\nreturn { iwCrestSpray, iwWhitewaterAlpha };`,
  )(
    V2, V4, clamp, mix, smoothstep, Math.max, Math.min, Math.abs, Math.sqrt,
    Math.floor, (x) => x - Math.floor(x), Math.exp, Math.sin, Math.cos,
    (a, b) => a.x * b.x + a.y * b.y, (v) => Math.hypot(v.x, v.y, v.z ?? 0),
  );
  return fn;
}

// Standard sample inputs: a good, fast wave seen from a typical near view at
// noon. behindFront is the only axis most tests sweep.
function spray(fn, behindFront, over = {}) {
  const o = {
    along: 4.0,
    steep: 0.75,
    peelSpd: 2.4,
    alive: 1,
    worldXZ: V2(5.0, -3.0),
    t: 12.0,
    pixelWorld: 0.04,
    viewDist: 12,
    nightAmt: 0,
    lowSunAmt: 0,
    ...over,
  };
  return fn.iwCrestSpray(
    behindFront, o.along, o.steep, o.peelSpd, o.alive, o.worldXZ, o.t,
    o.pixelWorld, o.viewDist, o.nightAmt, o.lowSunAmt,
  );
}

test("crest spray helper is present, pure and deterministic", () => {
  const fn = compileSprayDisplay();
  assert.equal(typeof fn.iwCrestSpray, "function", "iwCrestSpray missing from seaDisplayGlsl");
  const a = spray(fn, -0.8);
  const b = spray(fn, -0.8);
  assert.equal(a.x, b.x);
  assert.equal(a.y, b.y);
  assert.ok(a.x > 0.02, `mist alpha ${a.x} should be live in the band`);
});

test("mist band hugs the peel front: zero far ahead, zero behind the lip", () => {
  const fn = compileSprayDisplay();
  assert.equal(spray(fn, -14).x, 0, "mist must be zero well ahead of the front");
  assert.equal(spray(fn, 9).x, 0, "mist must be zero behind the whitewater front");
  assert.equal(spray(fn, 9).y, 0, "droplets must be zero behind the whitewater front");
  // The peak of the band sits at/just ahead of the front, never metres out.
  let best = { bf: 0, mist: -1 };
  for (let bf = -8; bf <= 6; bf += 0.1) {
    const m = spray(fn, bf).x;
    if (m > best.mist) best = { bf, mist: m };
  }
  assert.ok(best.bf >= -3.4 && best.bf <= 1.8, `mist peak at behindFront ${best.bf}, outside the front band`);
});

test("strength rises with face steepness and peel speed", () => {
  const fn = compileSprayDisplay();
  // Band maxima over a sweep: the droplet grain is sparse by design, so a
  // single fixed point can legitimately hold zero droplets.
  const bandMax = (over) => {
    let mist = 0;
    let drop = 0;
    for (let bf = -3.2; bf <= 1.45; bf += 0.1) {
      const r = spray(fn, bf, over);
      mist = Math.max(mist, r.x);
      drop = Math.max(drop, r.y);
    }
    return { mist, drop };
  };
  const weak = bandMax({ steep: 0.12, peelSpd: 0.7 });
  const strong = bandMax({ steep: 0.92, peelSpd: 3.0 });
  assert.ok(strong.mist > weak.mist * 1.5, `steep/fast mist ${strong.mist} vs weak/slow mist ${weak.mist}`);
  assert.ok(strong.drop > weak.drop, `droplet grain ${strong.drop} vs ${weak.drop}`);
  // Peel speed alone must move the strength (fixed steepness, fixed noise frame).
  const slow = bandMax({ peelSpd: 0.8 });
  const fast = bandMax({ peelSpd: 3.0 });
  assert.ok(fast.mist > slow.mist, `fast-peel mist ${fast.mist} should beat slow-peel ${slow.mist}`);
});

test("spray only exists on a living, breaking wave", () => {
  const fn = compileSprayDisplay();
  const dead = spray(fn, -0.8, { alive: 0 });
  assert.equal(dead.x, 0, "no mist from a dead wave");
  assert.equal(dead.y, 0, "no droplets from a dead wave");
});

test("night auto-dims the spray and distance dissolves it", () => {
  const fn = compileSprayDisplay();
  // Compare band maxima over a sweep: the droplet grain is sparse, so a
  // single fixed point can legitimately hold zero droplets.
  const bandMax = (over) => {
    let mist = 0;
    let drop = 0;
    for (let bf = -3.2; bf <= 1.45; bf += 0.1) {
      const r = spray(fn, bf, over);
      mist = Math.max(mist, r.x);
      drop = Math.max(drop, r.y);
    }
    return { mist, drop };
  };
  const day = bandMax({});
  const night = bandMax({ nightAmt: 1 });
  assert.ok(night.mist < day.mist * 0.62, `night mist ${night.mist} not dimmed enough vs day ${day.mist}`);
  assert.ok(night.drop <= day.drop * 0.62, `night droplets ${night.drop} not dimmed enough vs ${day.drop}`);
  const near = bandMax({ viewDist: 10 });
  const far = bandMax({ viewDist: 240 });
  assert.ok(far.mist < near.mist * 0.45, `far mist ${far.mist} must dissolve (near ${near.mist})`);
  assert.ok(far.drop < near.drop * 0.45, `far droplets ${far.drop} must dissolve (near ${near.drop})`);
});

test("never snow: droplets are mist-masked, sparse, and both alphas stay capped", () => {
  const fn = compileSprayDisplay();
  // Sweep the whole band across a realistic parameter range.
  let n = 0;
  let dropLive = 0;
  let mistHot = 0;
  let mistSum = 0;
  let dropFree = 0;
  for (const steep of [0.1, 0.4, 0.75, 1.0]) {
    for (const peelSpd of [0.7, 1.6, 2.6, 3.4]) {
      for (const t of [4.0, 12.0, 27.0]) {
        for (let bf = -3.2; bf <= 1.45; bf += 0.15) {
          for (let along = -16; along <= 16; along += 1.1) {
            const r = spray(fn, bf, { steep, peelSpd, t, along, worldXZ: V2(along * 1.3, bf * 2.0) });
            n++;
            mistSum += r.x;
            if (r.y > 0.04) dropLive++;
            if (r.x > 0.30) mistHot++;
            if (r.y > 0.02 && r.x <= 0.01) dropFree++;
            assert.ok(r.x <= 0.3401, `mist alpha ${r.x} exceeds the 0.34 cap`);
            assert.ok(r.y <= 0.1601, `droplet alpha ${r.y} exceeds the 0.16 cap`);
            assert.ok(r.y <= r.x + 0.02, `droplet ${r.y} outruns its mist mask ${r.x} (snow risk)`);
          }
        }
      }
    }
  }
  const dropFrac = dropLive / n;
  const hotFrac = mistHot / n;
  const meanMist = mistSum / n;
  // Droplet grain stays a sparse accent, never a snow blanket.
  assert.ok(dropFrac < 0.45, `droplet coverage ${(dropFrac * 100).toFixed(1)}% > 45% (snow risk)`);
  // The mist band stays translucent: mostly torn haze, rarely near its cap.
  assert.ok(hotFrac < 0.30, `mist > 0.30 on ${(hotFrac * 100).toFixed(1)}% of band samples (painted stripe risk)`);
  assert.ok(meanMist < 0.20, `mean in-band mist ${meanMist.toFixed(3)} too dense to read the face through`);
  // No free speckle on open water: droplets always ride mist.
  assert.equal(dropFree, 0, "droplets found without mist under them (snow)");
});

test("scene shader wires the spray behind the whitewater, never on top", async () => {
  const scene = await readFile(new URL("../src/scene.ts", import.meta.url), "utf8");
  assert.ok(scene.includes("iwCrestSpray("), "sea fragment shader never calls iwCrestSpray");
  // Compositing gate: the mist must be killed over the foam body and damped
  // when the camera sits inside the foam.
  assert.ok(scene.includes("crestSprayMist *= sprayGate"), "spray compositing gate missing");
  assert.ok(
    scene.includes("float sprayGate = (1.0 - foamAlpha) * (1.0 - 0.85 * camInFoam);"),
    "spray gate must exclude the whitewater body and the camera-in-foam case",
  );
  // The per-wave call rides the wave loop's own front coordinate (inf.y =
  // behindFront), so the band tracks the travelling peel, not a static line.
  assert.ok(
    /iwCrestSpray\(\s*inf\.y/.test(scene),
    "iwCrestSpray must be fed the per-wave behindFront (inf.y)",
  );
});

test("iwWhitewaterAlpha stays untouched by this slice", async () => {
  const glsl = seaDisplayGlsl();
  // Anchor lines from the shipped whitewater model: if a later edit changes
  // its internals these anchors fail, keeping the slice boundary honest.
  for (const anchor of [
    "vec4 iwWhitewaterAlpha(vec2 foamTex, float foamField, float foamAge, float foamBehind,",
    "float foamAlphaRaw = smoothstep(0.16, 0.60, cover) * mix(0.80, 0.95, fresh);",
    "float foamAlpha = clamp(max(foamAlphaRaw, fleck * 0.82), 0.0, foamCap);",
    "float fleckMix = clamp(fleck - foamAlphaRaw * 0.5, 0.0, 0.55);",
  ]) {
    assert.ok(glsl.includes(anchor), `iwWhitewaterAlpha anchor missing: ${anchor}`);
  }
});
