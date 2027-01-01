import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_REEF_PARAMS,
  cloneReefParams,
  reefParamsFromSearch,
} from "../src/params.ts";
import { waveSpeed } from "../src/wave.ts";
import {
  breakingDepth,
  breakingRatioAt,
  deriveBreakPoint,
  reefBathymetryFromParams,
  reefDepthAt,
  shoaledHeight,
  shoalingCoefficient,
} from "../src/wave-field.ts";

const openReef = reefBathymetryFromParams(DEFAULT_REEF_PARAMS);

test("bathymetry: reef shallows to the peak and deepens along the flanks and lagoon", () => {
  const b = openReef;
  const deep = DEFAULT_REEF_PARAMS.deepDepth;
  const toeZ = b.crestZ - b.faceRun;

  // Seaward of the toe is deep water; the reef face climbs to the crest.
  assert.ok(Math.abs(reefDepthAt(b, b.peakX, toeZ - 50) - deep) < 1e-9);
  assert.ok(Math.abs(reefDepthAt(b, b.peakX, toeZ) - deep) < 1e-9);
  let prev = reefDepthAt(b, b.peakX, toeZ);
  for (let z = toeZ + 1; z <= b.crestZ; z += 1) {
    const d = reefDepthAt(b, b.peakX, z);
    assert.ok(d <= prev + 1e-9, `depth must not deepen seaward on the face at z=${z}`);
    prev = d;
  }
  assert.ok(Math.abs(reefDepthAt(b, b.peakX, b.crestZ) - b.crestDepth) < 1e-9);

  // Peak is the shallowest point across the reef; flanks and lagoon are deeper.
  const flank = reefDepthAt(b, b.peakX + b.width, b.crestZ);
  assert.ok(flank > reefDepthAt(b, b.peakX, b.crestZ));
  const far = reefDepthAt(b, b.peakX + 4 * b.width, b.crestZ);
  assert.ok(Math.abs(far - deep) < 1e-9, "reef fades into deep water far along x");
  assert.ok(reefDepthAt(b, b.peakX, b.crestZ + b.lagoonRun) > reefDepthAt(b, b.peakX, b.crestZ));
});

test("Green's-law shoaling: Ks = (d0 / d)^1/4 and height grows shoreward", () => {
  const d0 = DEFAULT_REEF_PARAMS.deepDepth;
  assert.equal(shoalingCoefficient(d0, d0), 1);
  assert.equal(shoalingCoefficient(d0 + 20, d0), 1, "no de-shoaling in deeper water");
  assert.ok(Math.abs(shoalingCoefficient(d0 / 2, d0) - 2 ** 0.25) < 1e-12);
  assert.ok(Math.abs(shoalingCoefficient(d0 / 4, d0) - 4 ** 0.25) < 1e-12);

  const h0 = 1.4;
  const shallow = d0 * 0.1;
  const deep = d0;
  assert.ok(shoaledHeight(h0, shallow, d0) > shoaledHeight(h0, deep, d0));
  assert.ok(
    Math.abs(shoaledHeight(h0, shallow, d0) - h0 * (d0 / shallow) ** 0.25) < 1e-12,
  );
  assert.equal(shoalingCoefficient(0, d0), Infinity);
});

test("breaking criterion H/d = 0.78 yields the breaking depth in closed form", () => {
  const gamma = DEFAULT_REEF_PARAMS.breakRatio;
  assert.ok(Math.abs(gamma - 0.78) < 1e-12);
  const d0 = DEFAULT_REEF_PARAMS.deepDepth;
  for (const h0 of [0.6, 1.2, 2, 3.5]) {
    const dBreak = breakingDepth(h0, d0);
    const expected = (h0 * d0 ** 0.25 / gamma) ** (1 / 1.25);
    assert.ok(Math.abs(dBreak - expected) < 1e-12);
    // The criterion is satisfied exactly at the derived depth.
    assert.ok(Math.abs(shoaledHeight(h0, dBreak, d0) / dBreak - gamma) < 1e-12);
    assert.ok(Math.abs(breakingRatioAt(h0, dBreak, d0) - gamma) < 1e-12);
    // Seaward of it the wave is stable; shoreward of it the wave breaks.
    assert.ok(breakingRatioAt(h0, dBreak * 1.1, d0) < gamma);
    assert.ok(breakingRatioAt(h0, dBreak * 0.9, d0) > gamma);
  }
  // Degenerate inputs do not produce a break depth.
  assert.equal(breakingDepth(0, d0), 0);
  assert.equal(breakingDepth(1, 0), 0);
  assert.equal(breakingDepth(1, d0, 0), 0);
});

test("break point is derived from reef bathymetry where shoaled H/d reaches 0.78", () => {
  const p = deriveBreakPoint(openReef, { height: 1.5, period: 12, arrival: 100 });
  assert.ok(p);
  const { breakRatio } = DEFAULT_REEF_PARAMS;
  const toeZ = openReef.crestZ - openReef.faceRun;
  assert.ok(p.z > toeZ && p.z < openReef.crestZ, "breaks on the seaward reef face");
  assert.ok(Math.abs(p.x - openReef.peakX) < 1e-3, "peak is the shallowest reef point");
  assert.ok(Math.abs(p.ratio - breakRatio) < 1e-4, `H/d at break ${p.ratio}`);
  assert.ok(Math.abs(p.depth - p.breakDepth) < 1e-3);
  assert.ok(Math.abs(p.depth - reefDepthAt(openReef, p.x, p.z)) < 1e-9);
  assert.ok(Math.abs(p.height - shoaledHeight(1.5, p.depth, openReef.deepDepth)) < 1e-9);
  // The crest reaches the break point before the lineup (z = 0).
  assert.ok(Math.abs(p.breakTime - (100 + p.z / waveSpeed({ period: 12 }))) < 1e-9);
  assert.ok(p.breakTime < 100);
});

test("break point moves offshore and into deeper water as the wave grows", () => {
  const heights = [0.8, 1.2, 1.8, 2.6];
  const points = heights.map((height) =>
    deriveBreakPoint(openReef, { height, period: 11, arrival: 60 }),
  );
  for (const p of points) assert.ok(p);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    assert.ok(b.breakDepth > a.breakDepth, "larger wave breaks in deeper water");
    assert.ok(b.depth > a.depth);
    assert.ok(b.z < a.z, "larger wave breaks further offshore (more negative z)");
    assert.ok(b.height > a.height);
    assert.ok(Math.abs(b.ratio - DEFAULT_REEF_PARAMS.breakRatio) < 1e-4);
  }

  // A wave too small to reach 0.78 over this reef never breaks.
  const tiny = deriveBreakPoint(openReef, { height: 0.35, period: 11, arrival: 60 });
  assert.equal(tiny, null);
});

test("break point follows reef peak position, crest depth and break-ratio tuning", () => {
  // Moving the shallowest point along the reef moves the derived peak with it.
  const shifted = { ...openReef, peakX: openReef.peakX - 35 };
  const pShift = deriveBreakPoint(shifted, { height: 1.5, period: 12, arrival: 50 });
  assert.ok(pShift);
  assert.ok(Math.abs(pShift.x - shifted.peakX) < 1e-3);

  // A shallower reef breaks the same wave further offshore at shallower depth.
  const shallowReef = { ...openReef, crestDepth: openReef.crestDepth - 0.4 };
  const pBase = deriveBreakPoint(openReef, { height: 1.5, period: 12, arrival: 50 });
  const pShallow = deriveBreakPoint(shallowReef, { height: 1.5, period: 12, arrival: 50 });
  assert.ok(pBase && pShallow);
  assert.ok(pShallow.z < pBase.z);
  assert.ok(Math.abs(pShallow.ratio - DEFAULT_REEF_PARAMS.breakRatio) < 1e-4);

  // Raising the breaking limit means breaking sooner (shallower, closer to crest).
  const highLimit = deriveBreakPoint(
    openReef,
    { height: 1.5, period: 12, arrival: 50 },
    { breakRatio: 0.9 },
  );
  assert.ok(highLimit && pBase);
  assert.ok(highLimit.breakDepth < pBase.breakDepth);
  assert.ok(highLimit.z > pBase.z);
  assert.ok(Math.abs(highLimit.ratio - 0.9) < 1e-4);
});

test("a wave already at the depth limit breaks at the reef toe, and bad inputs are rejected", () => {
  const b = openReef;
  const toeZ = b.crestZ - b.faceRun;
  const huge = deriveBreakPoint(b, { height: 40, period: 12, arrival: 50 });
  assert.ok(huge);
  assert.ok(Math.abs(huge.z - toeZ) < 1e-3, "already-breaking wave breaks at the toe");
  assert.ok(Math.abs(huge.depth - b.deepDepth) < 1e-6);
  assert.ok(huge.ratio > DEFAULT_REEF_PARAMS.breakRatio);
  assert.equal(deriveBreakPoint(b, { height: 0, period: 12, arrival: 50 }), null);
  assert.equal(deriveBreakPoint(b, { height: 1.5, period: 0, arrival: 50 }), null);
  assert.equal(
    deriveBreakPoint(b, { height: 1.5, period: 12, arrival: 50 }, { breakRatio: 0 }),
    null,
  );
});

test("reef bathymetry and breaking params are tunable through Params and search overrides", () => {
  const p = reefParamsFromSearch("?breakRatio=0.7&deepDepth=24&reefCrestZ=-72&reefPeakX=15");
  assert.equal(p.breakRatio, 0.7);
  assert.equal(p.deepDepth, 24);
  assert.equal(p.reefCrestZ, -72);
  assert.equal(p.reefPeakX, 15);
  const b = reefBathymetryFromParams(p);
  assert.equal(b.deepDepth, 24);
  assert.equal(b.crestZ, -72);
  assert.equal(b.peakX, 15);

  // A custom reef config changes the derived break point, not a hard-coded one.
  const tuned = cloneReefParams(DEFAULT_REEF_PARAMS);
  tuned.reefCrestDepth = 0.8;
  tuned.breakRatio = 0.7;
  const tunedPoint = deriveBreakPoint(
    reefBathymetryFromParams(tuned),
    { height: 1.4, period: 12, arrival: 50 },
    { breakRatio: tuned.breakRatio },
  );
  assert.ok(tunedPoint);
  assert.ok(Math.abs(tunedPoint.ratio - 0.7) < 1e-4);
});
