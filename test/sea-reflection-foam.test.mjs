// Regression suite for the owner's two visual bugs (base f4da51d):
//
// (1) After pop-up, two parallel reflection streaks ran to the horizon.
//     Root cause: grazing sky reflection (fresnel(normal) * (1 - faceBlend)),
//     sunPath/tightSpec glitter and sheenN sun/moon paths were all driven by
//     the perturbed wave-face normal and split by faceBlend / geoSlope into
//     two rails. The owner's decision: remove the twin streaks ENTIRELY; a
//     single subtle natural glitter is allowed only if it cannot split.
//
// (2) Calm flat water showed a white foam ring around the board.
//     Root cause: the waterline foam collar was unconditional. It is now
//     gated by board speed / wave energy / catch burst, leaving only a faint
//     contact line on calm water. The speed spray/wake after pop-up is kept.
//
// (3) Moonlight reflection path (Wyatt 2027-01-02): the night sea reflects
//     the moon. The path is allowed back ONLY as one coherent column aligned
//     with the moon azimuth (`iwMoonPathWeight`), built from the world plane
//     and moon horizontal direction - never from the surface normal,
//     faceBlend or geoSlope - so it cannot split into the old twin streaks.
//
// These are shader-parameter tests: the exact display GLSL helpers used by
// src/scene.ts are compiled to JS and evaluated numerically.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { seaDisplayGlsl, rideFeedbackGlsl } from "../src/render/wave-glsl.ts";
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
  `${glslToJs(displayGlsl)}\nreturn { iwNoise2, iwSkyReflectionWeight, iwNaturalGlitter, iwMoonPathWeight, iwWaterlineEnergy, iwWaterlineFoam };`,
)(V2, clamp, mix, smoothstep, Math.max, Math.min, Math.abs, Math.sin, Math.floor, fract, Math.sqrt, (a, b) => a.x * b.x + a.y * b.y + (a.z ?? 0) * (b.z ?? 0));

const ride = new Function(
  "V2",
  "clamp",
  "mix",
  "smoothstepGlsl",
  "smoothstep",
  "max",
  "min",
  "abs",
  "exp",
  "length",
  "noise2",
  "uBoardSpeed",
  "uBoardTurn",
  "uRideBurst",
  `${glslToJs(rideFeedbackGlsl())}
return { boardRideFoam, setUniforms(speed, turn, burst) {
  uBoardSpeed = speed; uBoardTurn = turn; uRideBurst = burst;
} };`,
)(
  V2,
  clamp,
  mix,
  smoothstep,
  smoothstep,
  Math.max,
  Math.min,
  Math.abs,
  Math.exp,
  (v) => Math.hypot(v.x, v.y, v.z ?? 0),
  compiled.iwNoise2,
  0,
  0,
  { x: 0, y: 0, z: 0, w: 0 },
);

// --- (1) Twin streak removal ------------------------------------------------

test("sea shader: every normal/path-splitting streak term is removed", async () => {
  const src = await readFile("src/scene.ts", "utf8");
  const start = src.indexOf("const seaFragment = /* glsl */ `");
  const end = src.indexOf("const skyVertex =", start);
  assert.ok(start >= 0 && end > start, "seaFragment found");
  // Strip comments: the regression note explains the removed terms by name.
  const frag = src.slice(start, end).replace(/\/\/[^\n]*/g, "");

  for (const forbidden of [
    "sunPath",
    "tightSpec",
    "sunReflSmooth",
    "sheenN",
    "sunsetPath",
    "sunsetBroad",
    "moonSpec",
    "fresnel",
    "geoSlope",
    "reflect(-viewDir",
    "ndh",
    "glintColor",
    "goldLinear",
    "goldWarmth",
  ]) {
    assert.ok(!frag.includes(forbidden), `streak term "${forbidden}" still in seaFragment`);
  }
  // No reflection/glitter/specular line may be gated by faceBlend.
  for (const line of frag.split("\n")) {
    if (/\bfaceBlend\b/.test(line)) {
      assert.ok(
        !/reflection|glint|spec|sheen|sunPath|moon/i.test(line),
        `faceBlend still splits a reflection/glitter term: ${line.trim()}`,
      );
    }
  }
  assert.match(frag, /iwSkyReflectionWeight\(farBias\)/, "single distance-only reflection is wired");
  assert.match(frag, /iwNaturalGlitter\(vWorld\.xz, uTime, vViewDist, uGlitterStrength\)/, "single glitter field is wired");
  assert.match(frag, /boardRideFoam\(boardLocal, uTime\)/, "speed spray / foam wake is kept");
});

test("glitter and reflection helpers take no normal, faceBlend or sun-path input", () => {
  // The sole glitter field cannot split: its signature has no surface normal,
  // faceBlend, geoSlope or sun direction, and neither does the reflection weight.
  assert.match(displayGlsl, /float iwSkyReflectionWeight\(float farBias\)/);
  assert.match(displayGlsl, /float iwNaturalGlitter\(vec2 gp, float t, float viewDist, float strength\)/);
  const glitterSrc = displayGlsl.slice(
    displayGlsl.indexOf("float iwNaturalGlitter"),
    displayGlsl.indexOf("float iwWaterlineEnergy"),
  );
  for (const forbidden of ["faceBlend", "nGeo", "sunDir", "sunPath", "geoSlope", "fresnel", "sheen"]) {
    assert.ok(!glitterSrc.includes(forbidden), `iwNaturalGlitter depends on ${forbidden}`);
  }
  assert.equal(compiled.iwSkyReflectionWeight(0), 0.018);
  assert.equal(compiled.iwSkyReflectionWeight(1), 0.066);
  assert.ok(compiled.iwSkyReflectionWeight(0.5) > compiled.iwSkyReflectionWeight(0));
  assert.ok(compiled.iwSkyReflectionWeight(1) > compiled.iwSkyReflectionWeight(0.5));
});

test("single natural glitter: subtle, bounded, and not confined to twin rails", () => {
  let max = 0;
  let sum = 0;
  let lit = 0;
  let n = 0;
  for (const t of [0, 3.7, 11.2]) {
    for (let x = -24; x <= 24; x += 1.5) {
      for (let z = 4; z <= 60; z += 2.0) {
        const g = compiled.iwNaturalGlitter(V2(x, z), t, 30, 1);
        assert.ok(g >= 0 && Number.isFinite(g), "glitter finite and non-negative");
        max = Math.max(max, g);
        sum += g;
        if (g > 0.001) lit++;
        n++;
      }
    }
  }
  assert.ok(max <= 0.22, `glitter must stay subtle (max ${max.toFixed(4)})`);
  assert.ok(max > 0.005, `glitter must still be visible (max ${max.toFixed(4)})`);
  assert.ok(sum / n > 0.0002 && sum / n < 0.03, `mean glitter ${(sum / n).toFixed(5)}`);
  assert.ok(lit / n > 0.02 && lit / n < 0.6, `scattered sparkle, not solid rails (lit ${(lit / n).toFixed(3)})`);
  assert.equal(compiled.iwNaturalGlitter(V2(3, 12), 5, 30, 0), 0, "uGlitterStrength=0 kills glitter");
  assert.ok(
    compiled.iwNaturalGlitter(V2(3, 12), 5, 30, 3) <= 0.22,
    "glitter stays clamped even at max ?tune strength",
  );
  assert.equal(compiled.iwNaturalGlitter(V2(3, 12), 5, 1.0, 1), 0, "near-camera fade");
  assert.equal(compiled.iwNaturalGlitter(V2(3, 12), 5, 300, 1), 0, "far fade");
});

// --- (2) Calm waterline vs riding -------------------------------------------

test("calm waterline foam intensity is near zero; riding state is strong", () => {
  assert.equal(compiled.iwWaterlineEnergy(0, 0, 0), 0, "calm flat water has zero foam energy");
  assert.equal(compiled.iwWaterlineEnergy(0, 0, 1), 1, "pop-up burst carries wake energy");
  assert.equal(compiled.iwWaterlineEnergy(6, 0, 0), 1, "board speed carries wake energy");
  assert.equal(compiled.iwWaterlineEnergy(0, 0.9, 0), 1, "wave energy carries waterline foam");
  assert.ok(compiled.iwWaterlineEnergy(0.4, 0, 0) < 0.4, "slow drift stays near calm");

  // Sample points right on the board waterline around the hull outline.
  const samples = [];
  for (let y = -0.8; y <= 0.8; y += 0.2) {
    for (const x of [-0.28, 0.28]) {
      samples.push({ local: V2(x, y), sdf: 0, world: V2(x * 3.1 + 2, y * 3.1 - 1) });
    }
  }
  for (const t of [0, 2.5, 9.0]) {
    for (const s of samples) {
      const calm = compiled.iwWaterlineFoam(s.local, s.sdf, s.world, t, 0, 0, 0);
      const riding = compiled.iwWaterlineFoam(s.local, s.sdf, s.world, t, 1, 0, 0);
      assert.ok(calm <= 0.05, `calm contact line too white: ${calm.toFixed(4)}`);
      assert.ok(riding > 0.4, `riding waterline foam too weak: ${riding.toFixed(4)}`);
      assert.ok(riding > 8 * Math.max(calm, 1e-4), "riding foam dominates calm contact line");
    }
  }
  const calmMean =
    samples.reduce((a, s) => a + compiled.iwWaterlineFoam(s.local, s.sdf, s.world, 2.5, 0, 0, 0), 0) /
    samples.length;
  const rideMean =
    samples.reduce((a, s) => a + compiled.iwWaterlineFoam(s.local, s.sdf, s.world, 2.5, 1, 0, 0), 0) /
    samples.length;
  assert.ok(calmMean < 0.02, `calm mean foam ${calmMean.toFixed(4)} must be near zero`);
  assert.ok(rideMean > 0.6, `riding mean foam ${rideMean.toFixed(4)}`);
  // Existing whitewater still suppresses the board collar rather than stacking.
  assert.equal(compiled.iwWaterlineFoam(V2(0.28, 0), 0, V2(0, 0), 1, 1, 1, 0), 0);
});

test("speed spray / foam wake after pop-up is preserved as a separate effect", () => {
  // Calm: no speed, no burst, standing gate 0 -> boardRideFoam is exactly 0.
  const calmPoints = [V2(0, 1.5), V2(0.35, 0.5), V2(-0.35, 0.5), V2(0, 4.0)];
  for (const p of calmPoints) {
    assert.equal(ride.boardRideFoam(p, 3.0), 0, "calm board has no ride foam");
  }
  // Riding / pop-up burst: wake, rail spray and catch ring still present.
  ride.setUniforms(6, 0.4, { x: 0.8, y: 0.3, z: 1, w: 0 });
  let max = 0;
  for (const p of calmPoints) {
    for (const t of [2.0, 3.0, 7.5]) {
      const v = ride.boardRideFoam(p, t);
      assert.ok(Number.isFinite(v) && v >= 0 && v <= 0.62);
      max = Math.max(max, v);
    }
  }
  assert.ok(max > 0.05, `speed spray / wake must survive (max ${max.toFixed(4)})`);
});

test("scene.ts wires the calm-vs-riding waterline gate to speed, wave energy and burst", async () => {
  const src = await readFile("src/scene.ts", "utf8");
  assert.match(src, /float waveEnergy = clamp\(max\(max\(foamField, crestField\)/);
  assert.match(src, /iwWaterlineEnergy\(uBoardSpeed, waveEnergy, uRideBurst\.x\)/);
  assert.match(src, /iwWaterlineFoam\(boardLocal, boardSdf, vWorld\.xz, uTime,\s*waterlineEnergy, foamAlpha, nightAmt\)/);
});

// --- (3) Single coherent moon path ------------------------------------------

test("moon path: one column aligned with the moon azimuth, broken into glints", () => {
  // Moon from the scene's night override: sunDir = normalize(0.24, 0.20, -0.95).
  const moonX = 0.24;
  const moonZ = -0.95;
  const w = (x, z, t = 3.2, vd = Math.hypot(x, z), night = 1, strength = 1) =>
    compiled.iwMoonPathWeight(x, z, 0, 0, moonX, moonZ, t, vd, night, strength);
  // Path centre at depth z (z < 0 is sea in front of the camera).
  const pathX = (z) => (moonX / -moonZ) * -z;

  // Off-path water is completely dark: nothing outside the moon column.
  let maxOff = 0;
  for (const z of [-15, -25, -40, -60, -90]) {
    const cx = pathX(z);
    for (let x = -120; x <= 120; x += 0.5) {
      const az = Math.atan2(x, -z);
      const moonAz = Math.atan2(moonX, -moonZ);
      if (Math.abs(az - moonAz) < 0.16) continue;
      maxOff = Math.max(maxOff, w(x, z));
    }
  }
  assert.equal(maxOff, 0, `moon path leaks outside the moon column (max ${maxOff})`);

  // Along the column: real glints with dark gaps (not a solid flat stripe).
  let maxOn = 0;
  let bright = 0;
  let dark = 0;
  let total = 0;
  for (const t of [0, 2.3, 5.1, 9.4]) {
    for (let z = -80; z <= -6; z += 1.5) {
      const cx = pathX(z);
      for (let dx = -1.5; dx <= 1.5; dx += 0.75) {
        const v = w(cx + dx, z, t);
        assert.ok(v >= 0 && v <= 0.85 && Number.isFinite(v), `moon path ${v}`);
        maxOn = Math.max(maxOn, v);
        total++;
        if (v > 0.25) bright++;
        if (v < 0.08) dark++;
      }
    }
  }
  assert.ok(maxOn > 0.5, `moon path glints must be visible (max ${maxOn.toFixed(3)})`);
  assert.ok(maxOn <= 0.85, `moon path stays bounded (max ${maxOn.toFixed(3)})`);
  assert.ok(bright / total > 0.08, `broken glints present (${(bright / total).toFixed(2)})`);
  assert.ok(dark / total > 0.1, `dark gaps break the path (${(dark / total).toFixed(2)})`);

  // Single contiguous path envelope per depth: every bright sample sits inside
  // one lateral wedge around the moon azimuth (no second parallel rail).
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
    assert.ok(Number.isFinite(left), `path present at z=${z}`);
    // No energy in the 1.5 m gap just outside each side of the envelope.
    assert.equal(w(left - 1.5, z), 0, `no rail outside left edge at z=${z}`);
    assert.equal(w(right + 1.5, z), 0, `no rail outside right edge at z=${z}`);
    // The envelope's angular half-width stays a narrow moon column.
    const halfAngle = Math.max(cx - left, right - cx) / -z;
    assert.ok(halfAngle < 0.16, `column stays narrow at z=${z}: ${halfAngle.toFixed(3)} rad`);
  }

  // Alignment follows the moon: rotate the moon to front-left and the column
  // rotates with it (centroid of weighted samples lands on the new azimuth).
  const m2x = -0.6;
  const m2z = -0.8;
  let sumW = 0;
  let sumX = 0;
  for (let z = -70; z <= -8; z += 2) {
    const cx = (m2x / -m2z) * -z;
    for (let dx = -3; dx <= 3; dx += 0.25) {
      const v = compiled.iwMoonPathWeight(cx + dx, z, 0, 0, m2x, m2z, 3.2, Math.hypot(cx + dx, z), 1, 1);
      sumW += v;
      sumX += v * (cx + dx) / -z; // azimuth tangent
    }
  }
  assert.ok(sumW > 0, "rotated moon path present");
  const azMean = sumX / sumW;
  assert.ok(Math.abs(azMean - m2x / -m2z) < 0.02, `path follows moon azimuth (${azMean.toFixed(3)})`);

  // Twinkle: a fixed point on the path visibly shimmers over time.
  const zT = -20;
  const xT = pathX(zT);
  let lo = 1;
  let hi = 0;
  for (let t = 0; t <= 3; t += 0.25) {
    const v = w(xT, zT, t);
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  assert.ok(hi - lo > 0.15, `moon glints twinkle at a fixed point (${hi.toFixed(2)}-${lo.toFixed(2)})`);

  // Gates: day, zero strength, near-camera board zone, far horizon.
  assert.equal(w(0, -30, 3.2, 30, 0, 1), 0, "no moon path in daylight");
  assert.equal(w(0, -30, 3.2, 30, 1, 0), 0, "uGlitterStrength=0 kills the path");
  assert.equal(w(0.5, -1.5, 3.2, 1.5, 1, 1), 0, "no path splotch under the board");
  assert.equal(w(0, -240, 3.2, 240, 1, 1), 0, "path fades out at the horizon haze");
  assert.equal(compiled.iwMoonPathWeight(0, -30, 0, 0, 0, 0, 3.2, 30, 1, 1), 0, "degenerate moon armed safely");
});

test("moon path source: no normal/faceBlend/geoSlope input, single scene wire", async () => {
  const moonSrc = displayGlsl.slice(displayGlsl.indexOf("float iwMoonPathWeight"));
  assert.ok(moonSrc.length > 100, "iwMoonPathWeight present in display GLSL");
  for (const forbidden of ["faceBlend", "nGeo", "geoSlope", "fresnel", "sheen", "sunPath", "reflect("]) {
    assert.ok(!moonSrc.includes(forbidden), `iwMoonPathWeight must not depend on ${forbidden}`);
  }
  assert.match(
    moonSrc,
    /float iwMoonPathWeight\(float px, float pz, float camX, float camZ,\s*float moonX, float moonZ, float t, float viewDist,\s*float nightAmt, float strength\)/,
    "moon path takes only world/camera/moon-plane parameters",
  );
  const src = await readFile("src/scene.ts", "utf8");
  const start = src.indexOf("const seaFragment = /* glsl */ `");
  const end = src.indexOf("const skyVertex =", start);
  const frag = src.slice(start, end).replace(/\/\/[^\n]*/g, "");
  assert.match(
    frag,
    /iwMoonPathWeight\(vWorld\.x, vWorld\.z, cameraPosition\.x, cameraPosition\.z, uSunDir\.x, uSunDir\.z, uTime, vViewDist, nightAmt, uGlitterStrength\)/,
    "moon path wired from world xz + camera xz + moon horizontal direction",
  );
  for (const line of frag.split("\n")) {
    if (/\bfaceBlend\b/.test(line)) {
      assert.ok(!/moon|reflection|glint/i.test(line), `faceBlend must never gate the moon path: ${line.trim()}`);
    }
  }
});
