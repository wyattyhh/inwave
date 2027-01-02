// Sea light-path / relief / haze slice (branch wb-light-path).
//
// Display-only shading tests: the exact display GLSL helpers used by
// src/scene.ts are compiled to JS and evaluated numerically.
//
//   - Sun light path: a single coherent world-plane column aligned with the
//     sun azimuth (same geometric construction as the moon path), broken into
//     glints. No surface normal / faceBlend / geoSlope input, so it cannot
//     split into the old twin rails.
//   - Wave-face relief: sun-facing flanks lift, lee flanks fall into shade,
//     keeping the split readable at noon/dusk and gentler under moonlight.
//   - Distant sea haze: layered distance fade so far water dissolves toward
//     the horizon and recedes instead of holding a hard band.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { seaDisplayGlsl } from "../src/render/wave-glsl.ts";
import { glslToJs } from "./glsl-eval.mjs";

const V2 = (x, y) => ({ x, y });
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const mix = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const fract = (x) => x - Math.floor(x);

const displayGlsl = seaDisplayGlsl();
const compiled = new Function(
  "V2",
  "clamp",
  "mix",
  "smoothstep",
  "max",
  "min",
  "abs",
  "sin",
  "floor",
  "fract",
  "sqrt",
  "dot",
  `${glslToJs(displayGlsl)}\nreturn { iwSunColumnWeight, iwFaceReliefWeight, iwSeaHazeWeight, iwMoonPathWeight };`,
)(
  V2,
  clamp,
  mix,
  smoothstep,
  Math.max,
  Math.min,
  Math.abs,
  Math.sin,
  Math.floor,
  fract,
  Math.sqrt,
  (a, b) => a.x * b.x + a.y * b.y + (a.z ?? 0) * (b.z ?? 0),
);

// --- Sun light path ---------------------------------------------------------

test("sun path: one coherent column aligned with the sun azimuth, broken into glints", () => {
  // Dusk sun from the scene: sunDir = (-0.199, 0.025, -0.98) normalized in xz.
  const sunX = -0.199;
  const sunZ = -0.98;
  const w = (x, z, t = 3.2, vd = Math.hypot(x, z), sunAmt = 1, lowSun = 0.6, strength = 1) =>
    compiled.iwSunColumnWeight(x, z, 0, 0, sunX, sunZ, t, vd, sunAmt, lowSun, strength);
  const pathX = (z) => (sunX / -sunZ) * -z;

  // Off-path water is dark: nothing outside the sun column.
  let maxOff = 0;
  for (const z of [-15, -25, -40, -60, -90]) {
    for (let x = -120; x <= 120; x += 0.5) {
      const az = Math.atan2(x, -z);
      const sunAz = Math.atan2(sunX, -sunZ);
      if (Math.abs(az - sunAz) < 0.2) continue;
      maxOff = Math.max(maxOff, w(x, z));
    }
  }
  assert.equal(maxOff, 0, `sun path leaks outside the sun column (max ${maxOff})`);

  // Along the column: real glints with dark gaps, bounded.
  let maxOn = 0;
  let bright = 0;
  let dark = 0;
  let total = 0;
  for (const t of [0, 2.3, 5.1, 9.4]) {
    for (let z = -80; z <= -6; z += 1.5) {
      const cx = pathX(z);
      for (let dx = -1.5; dx <= 1.5; dx += 0.75) {
        const v = w(cx + dx, z, t);
        assert.ok(v >= 0 && v <= 0.8 && Number.isFinite(v), `sun path ${v}`);
        maxOn = Math.max(maxOn, v);
        total++;
        if (v > 0.25) bright++;
        if (v < 0.08) dark++;
      }
    }
  }
  assert.ok(maxOn > 0.5, `sun path glints visible (max ${maxOn.toFixed(3)})`);
  assert.ok(maxOn <= 0.8, `sun path stays bounded (max ${maxOn.toFixed(3)})`);
  assert.ok(bright / total > 0.08, `broken glints present (${(bright / total).toFixed(2)})`);
  assert.ok(dark / total > 0.1, `dark gaps break the path (${(dark / total).toFixed(2)})`);

  // Single contiguous envelope per depth: no second parallel rail.
  for (const z of [-20, -35, -55, -75]) {
    const cx = pathX(z);
    let left = Infinity;
    let right = -Infinity;
    for (let x = cx - 40; x <= cx + 40; x += 0.25) {
      if (w(x, z) > 0.02) {
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }
    assert.ok(Number.isFinite(left), `sun path present at z=${z}`);
    assert.equal(w(left - 1.5, z), 0, `no rail outside left edge at z=${z}`);
    assert.equal(w(right + 1.5, z), 0, `no rail outside right edge at z=${z}`);
    const halfAngle = Math.max(cx - left, right - cx) / -z;
    assert.ok(halfAngle < 0.16, `sun column stays narrow at z=${z}: ${halfAngle.toFixed(3)} rad`);
  }

  // Alignment follows the sun azimuth.
  const s2x = 0.62;
  const s2z = -0.78;
  let sumW = 0;
  let sumX = 0;
  for (let z = -70; z <= -8; z += 2) {
    const cx = (s2x / -s2z) * -z;
    for (let dx = -3; dx <= 3; dx += 0.25) {
      const v = compiled.iwSunColumnWeight(cx + dx, z, 0, 0, s2x, s2z, 3.2, Math.hypot(cx + dx, z), 1, 0.6, 1);
      sumW += v;
      sumX += (v * (cx + dx)) / -z;
    }
  }
  assert.ok(sumW > 0, "rotated sun path present");
  const azMean = sumX / sumW;
  assert.ok(Math.abs(azMean - s2x / -s2z) < 0.02, `path follows sun azimuth (${azMean.toFixed(3)})`);

  // Twinkle at a fixed point on the path.
  const zT = -20;
  const xT = pathX(zT);
  let lo = 1;
  let hi = 0;
  for (let t = 0; t <= 3; t += 0.25) {
    const v = w(xT, zT, t);
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  assert.ok(hi - lo > 0.15, `sun glints twinkle at a fixed point (${hi.toFixed(2)}-${lo.toFixed(2)})`);

  // Low sun widens the path slightly and warms it in the scene wiring.
  const widthAt = (lowSun) => {
    const z = -35;
    const cx = pathX(z);
    let left = Infinity;
    let right = -Infinity;
    for (let x = cx - 20; x <= cx + 20; x += 0.1) {
      if (compiled.iwSunColumnWeight(x, z, 0, 0, sunX, sunZ, 3.2, Math.hypot(x, z), 1, lowSun, 1) > 0.02) {
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }
    return right - left;
  };
  assert.ok(widthAt(1) > widthAt(0), "low sun widens the path");

  // Gates: night/dark sun, zero strength, under the board, far horizon, degenerate.
  assert.equal(w(0, -30, 3.2, 30, 0, 0.6, 1), 0, "no sun path at night (sunAmt 0)");
  assert.equal(w(0, -30, 3.2, 30, 1, 0.6, 0), 0, "uGlitterStrength=0 kills the path");
  assert.equal(w(pathX(-1.5), -1.5, 3.2, 1.5, 1, 0.6, 1), 0, "no path splotch under the board");
  assert.equal(w(pathX(-300), -300, 3.2, 300, 1, 0.6, 1), 0, "path fades out at the horizon haze");
  assert.equal(compiled.iwSunColumnWeight(0, -30, 0, 0, 0, 0, 3.2, 30, 1, 0.6, 1), 0, "degenerate sun armed safely");
});

test("sun path source: geometric-only helper, single scene wire, no faceBlend gate", async () => {
  const sunSrc = displayGlsl.slice(
    displayGlsl.indexOf("float iwSunColumnWeight"),
    displayGlsl.indexOf("float iwFaceReliefWeight"),
  );
  assert.ok(sunSrc.length > 100, "iwSunColumnWeight present in display GLSL");
  for (const forbidden of ["faceBlend", "nGeo", "geoSlope", "fresnel", "sheen", "sunPath", "reflect("]) {
    assert.ok(!sunSrc.includes(forbidden), `iwSunColumnWeight must not depend on ${forbidden}`);
  }
  assert.match(
    sunSrc,
    /float iwSunColumnWeight\(float px, float pz, float camX, float camZ,\s*float sunX, float sunZ, float t, float viewDist,\s*float sunAmt, float lowSunAmt, float strength\)/,
    "sun path takes only world/camera/light-plane parameters",
  );
  const src = await readFile("src/scene.ts", "utf8");
  const start = src.indexOf("const seaFragment = /* glsl */ `");
  const end = src.indexOf("const skyVertex =", start);
  const frag = src.slice(start, end).replace(/\/\/[^\n]*/g, "");
  assert.equal((frag.match(/iwSunColumnWeight\(/g) ?? []).length, 1, "single sun path wire");
  assert.match(frag, /float sunBeamAmt = \(1\.0 - nightAmt\) \* smoothstep\(-0\.12, 0\.02, uSunDir\.y\)/);
  assert.match(
    frag,
    /iwSunColumnWeight\(vWorld\.x, vWorld\.z, cameraPosition\.x, cameraPosition\.z, beamDir\.x, beamDir\.y, uTime, vViewDist, sunBeamAmt, lowSunAmt, uGlitterStrength\)/,
    "sun path wired from world xz + camera xz + safe sun direction",
  );
  assert.match(frag, /vec3 sunBeamTone = mix\(vec3\(1\.0, 0\.95, 0\.80\), vec3\(1\.0, 0\.56, 0\.24\), lowSunAmt \* 0\.85\)/);
  for (const line of frag.split("\n")) {
    if (/sunColumn|sunBeamTone/.test(line)) {
      assert.ok(!/\bfaceBlend\b/.test(line), `faceBlend must never gate the sun path: ${line.trim()}`);
    }
  }
});

// --- Wave-face lit/shade relief --------------------------------------------

test("face relief: sun-facing flank lifts, lee flank shades, night eases the split", () => {
  const dayLit = compiled.iwFaceReliefWeight(1, 1, 0, 0);
  const dayLee = compiled.iwFaceReliefWeight(-1, 1, 0, 0);
  assert.ok(dayLit > 1.25 && dayLit <= 1.38, `day lit flank ${dayLit}`);
  assert.ok(dayLee >= 0.62 && dayLee < 0.75, `day lee flank ${dayLee}`);
  assert.ok(dayLit - dayLee > 0.55, `day face contrast ${(dayLit - dayLee).toFixed(3)}`);
  assert.equal(compiled.iwFaceReliefWeight(0, 1, 0, 0), 1, "flat water is neutral");
  assert.ok(Math.abs(dayLit + dayLee - 2) < 1e-9, "split is balanced around 1");

  const duskDelta =
    compiled.iwFaceReliefWeight(1, 0, 1, 0) - compiled.iwFaceReliefWeight(-1, 0, 1, 0);
  const nightLit = compiled.iwFaceReliefWeight(1, 0, 0, 1);
  const nightLee = compiled.iwFaceReliefWeight(-1, 0, 0, 1);
  const nightDelta = nightLit - nightLee;
  assert.ok(duskDelta > 0.5, `dusk relief readable (${duskDelta.toFixed(3)})`);
  assert.ok(nightDelta > 0.25, `night relief still readable (${nightDelta.toFixed(3)})`);
  assert.ok(nightDelta < dayLit - dayLee, "night split gentler than day");
  for (const facing of [-2, -1, -0.5, 0, 0.5, 1, 2]) {
    for (const [sh, ls, n] of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.5, 0.5, 0.3]]) {
      const v = compiled.iwFaceReliefWeight(facing, sh, ls, n);
      assert.ok(Number.isFinite(v) && v >= 0.62 && v <= 1.38, `bounded relief ${v}`);
    }
  }
});

test("face relief wired into the sea face tone via the wave-face normal and sun azimuth", async () => {
  const src = await readFile("src/scene.ts", "utf8");
  const start = src.indexOf("const seaFragment = /* glsl */ `");
  const end = src.indexOf("const skyVertex =", start);
  const frag = src.slice(start, end).replace(/\/\/[^\n]*/g, "");
  assert.match(
    frag,
    /float faceFacing = clamp\(dot\(normalize\(vec2\(nGeo\.x, nGeo\.z\) \+ vec2\(1e-5\)\), sunH2\), -1\.0, 1\.0\)/,
  );
  assert.match(frag, /float faceRelief = iwFaceReliefWeight\(faceFacing, sunHigh, lowSunAmt, nightAmt\)/);
  assert.match(frag, /faceTone \*= faceRelief/);
});

// --- Distant sea haze -------------------------------------------------------

test("sea haze: starts in mid distance, rises monotonically, saturates below sky sheet", () => {
  assert.equal(compiled.iwSeaHazeWeight(0, 0, 0), 0);
  assert.equal(compiled.iwSeaHazeWeight(35, 0, 0), 0);
  const day = [45, 60, 100, 150, 200, 260, 310, 400].map((d) => compiled.iwSeaHazeWeight(d, 0, 0));
  for (let i = 1; i < day.length; i++) {
    assert.ok(day[i] >= day[i - 1], `day haze monotonic at index ${i}: ${day[i - 1]} -> ${day[i]}`);
  }
  assert.ok(day[2] > 0.04 && day[2] < 0.15, `mid-distance haze soft (100m ${day[2].toFixed(3)})`);
  assert.ok(day[6] >= 0.65 && day[6] <= 0.82, `far water recedes (310m ${day[6].toFixed(3)})`);
  assert.ok(day[7] <= 0.82, "haze capped below a flat sheet");
  assert.ok(day[2] < day[4] && day[4] < day[6], "layer gradient present");
  const dusk = compiled.iwSeaHazeWeight(310, 1, 0);
  const night = compiled.iwSeaHazeWeight(310, 0, 1);
  assert.ok(dusk > day[6], `dusk haze denser (${dusk.toFixed(3)} > ${day[6].toFixed(3)})`);
  assert.ok(night > 0.5 && night < day[6], `night haze thinner but still recedes (${night.toFixed(3)})`);
  assert.ok(dusk <= 0.82 && night <= 0.82, "haze stays bounded");
});

test("sea haze wired into the horizon fog pass", async () => {
  const src = await readFile("src/scene.ts", "utf8");
  const start = src.indexOf("const seaFragment = /* glsl */ `");
  const end = src.indexOf("const skyVertex =", start);
  const frag = src.slice(start, end).replace(/\/\/[^\n]*/g, "");
  assert.match(frag, /float fog = iwSeaHazeWeight\(vViewDist, lowSunAmt, nightAmt\)/);
  assert.match(frag, /col = mix\(col, fogTone, fog\)/);
});
