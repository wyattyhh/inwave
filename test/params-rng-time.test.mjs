import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS, paramsFromSearch } from "../src/params.ts";
import { rngFromSeed, range, intRange } from "../src/rng.ts";
import { paletteAtHour } from "../src/time-color.ts";

test("paramsFromSearch applies numeric overrides and ignores junk", () => {
  const p = paramsFromSearch("?goodWaveShare=0.5&heightMax=2&bogus=9&paddleSpeed=abc");
  assert.equal(p.goodWaveShare, 0.5);
  assert.equal(p.heightMax, 2);
  assert.equal(p.paddleSpeed, DEFAULT_PARAMS.paddleSpeed);
});

test("seeded RNG is reproducible and in range", () => {
  const a = rngFromSeed("inwave");
  const b = rngFromSeed("inwave");
  for (let i = 0; i < 100; i++) {
    const v = a();
    assert.equal(v, b());
    assert.ok(v >= 0 && v < 1);
  }
  const rng = rngFromSeed(42);
  for (let i = 0; i < 1000; i++) {
    const n = intRange(rng, 3, 5);
    assert.ok(n >= 3 && n <= 5);
    const r = range(rng, 8, 14);
    assert.ok(r >= 8 && r < 14);
  }
});

test("palette anchors: noon bright, night floored with stars", () => {
  const noon = paletteAtHour(12);
  assert.equal(noon.sunElevation, 1);
  assert.equal(noon.starAlpha, 0);
  const night = paletteAtHour(0);
  assert.equal(night.sunElevation, -1);
  assert.equal(night.starAlpha, 1);
  // Brightness floor: night sea is dark but never black.
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  assert.ok(lum(night.seaDeep) > 0.05, `night seaDeep luminance ${lum(night.seaDeep)}`);
  assert.ok(lum(night.seaShallow) > lum(night.seaDeep));
  assert.ok(lum(noon.seaShallow) > lum(night.seaShallow));
});

test("palette interpolation is continuous across midnight", () => {
  const before = paletteAtHour(23.99);
  const after = paletteAtHour(0.01);
  for (const key of ["skyTop", "seaDeep", "foam"]) {
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(before[key][i] - after[key][i]) < 0.02, `${key}[${i}] jumps at midnight`);
    }
  }
});
