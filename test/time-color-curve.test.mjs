// Visual-layer invariants for the 24h colour curve (src/time-color.ts).
// Derived from the 2026-12-31 visual audit: half-hourly numeric sampling of
// the palette plus review screenshots at 6/9/12/15/18/21/0 facing sea and
// shore (see journal). These lock the curve against regressions; they do not
// invent new design, they assert what the audit verified.
import { test } from "node:test";
import assert from "node:assert/strict";
import { paletteAtHour, luminance } from "../src/time-color.ts";

const KEYS = ["skyTop", "skyHorizon", "seaDeep", "seaShallow", "faceDark", "foam", "glitter"];

function lum(rgb) {
  return luminance(rgb);
}

function maxChannel(rgb) {
  return Math.max(rgb[0], rgb[1], rgb[2]);
}

test("night brightness floor: sea, face and foam stay readable", () => {
  const night = paletteAtHour(1);
  assert.ok(lum(night.seaDeep) >= 0.05, `night seaDeep L=${lum(night.seaDeep)}`);
  assert.ok(lum(night.seaShallow) >= 0.12, `night seaShallow L=${lum(night.seaShallow)}`);
  assert.ok(lum(night.faceDark) >= 0.03, `night faceDark L=${lum(night.faceDark)}`);
  // Foam must read as foam without glare.
  assert.ok(lum(night.foam) >= 0.3 && maxChannel(night.foam) <= 0.55, `night foam ${night.foam}`);
});

test("day sky keeps a visible vertical gradient (no pale sheet)", () => {
  // Audit finding: with near-equal anchors the dome rendered top ~ horizon.
  for (const h of [9, 12, 15]) {
    const p = paletteAtHour(h);
    const ratio = lum(p.skyHorizon) / Math.max(lum(p.skyTop), 1e-4);
    assert.ok(ratio >= 1.6, `h=${h} skyHorizon/skyTop luminance ratio ${ratio.toFixed(2)} < 1.6`);
    assert.ok(maxChannel(p.skyTop) < 0.6, `h=${h} skyTop too bright for a blue zenith`);
  }
});

test("noon horizon stays light but below glare", () => {
  const noon = paletteAtHour(12);
  assert.ok(lum(noon.skyHorizon) >= 0.6, "noon horizon must stay bright");
  assert.ok(maxChannel(noon.skyHorizon) <= 0.87, `noon horizon max channel ${maxChannel(noon.skyHorizon)}`);
});

test("sunset warmth without blowout", () => {
  const dusk = paletteAtHour(18.2);
  // Warm hue: red dominates blue by a wide margin on the horizon.
  assert.ok(dusk.skyHorizon[0] / Math.max(dusk.skyHorizon[2], 1e-4) >= 3, "dusk horizon must read warm");
  // No channel blows out to clipping.
  for (const k of KEYS) {
    assert.ok(maxChannel(dusk[k]) <= 1.0, `dusk ${k} clipped at ${maxChannel(dusk[k])}`);
  }
  assert.ok(maxChannel(dusk.foam) <= 0.82, `dusk foam capped below blown white: ${maxChannel(dusk.foam)}`);
});

test("curve is continuous: no banding jumps at 6-minute sampling", () => {
  const STEP = 1 / 10; // 6 minutes
  const HOPS = Math.round(24 / STEP);
  let prev = null;
  for (let i = 0; i <= HOPS; i++) {
    const p = paletteAtHour((i * STEP) % 24);
    if (prev) {
      for (const k of KEYS) {
        for (let c = 0; c < 3; c++) {
          const d = Math.abs(p[k][c] - prev[k][c]);
          assert.ok(
            d <= 0.1,
            `${k}[${c}] jumps ${(i * STEP).toFixed(1)}h: ${d.toFixed(3)} per 6 min`
          );
        }
      }
      // Luminance must never step harshly on any visible colour.
      for (const k of KEYS) {
        const dl = Math.abs(lum(p[k]) - lum(prev[k]));
        assert.ok(dl <= 0.05, `${k} luminance jumps ${(i * STEP).toFixed(1)}h: ${dl.toFixed(3)} per 6 min`);
      }
    }
    prev = p;
  }
});

test("sun curve: stars only at night, sun above horizon midday", () => {
  assert.equal(paletteAtHour(0).starAlpha, 1);
  assert.equal(paletteAtHour(23.5).starAlpha, 1);
  assert.equal(paletteAtHour(12).starAlpha, 0);
  assert.ok(paletteAtHour(12).sunElevation === 1);
  assert.ok(paletteAtHour(0).sunElevation === -1);
  // No residual star light during full day.
  for (const h of [8, 10, 14, 16]) assert.equal(paletteAtHour(h).starAlpha, 0, `stars at h=${h}`);
});

test("dusk-to-night horizon red decays smoothly, no discontinuous drop", () => {
  // Old curve: red 0.95 -> 0.03 inside one segment (a sudden colour pop right
  // after sunset). The ember anchor spreads the decay into eased stages.
  const STEP = 1 / 10; // 6 minutes
  let prev = null;
  let maxRedStep = 0;
  let maxLumStep = 0;
  for (let i = 0; i <= 300; i++) {
    const h = 17 + i * STEP;
    if (h > 21) break;
    const p = paletteAtHour(h % 24);
    if (prev) {
      maxRedStep = Math.max(maxRedStep, Math.abs(p.skyHorizon[0] - prev.skyHorizon[0]));
      maxLumStep = Math.max(maxLumStep, Math.abs(lum(p.skyHorizon) - lum(prev.skyHorizon)));
      // Horizon red must not rise again once the sun has passed the DUSK anchor.
      if (h >= 18.2 + STEP && h <= 21.0 + STEP) {
        assert.ok(p.skyHorizon[0] <= prev.skyHorizon[0] + 1e-9, `horizon red rises at h=${h.toFixed(1)}`);
      }
    }
    prev = p;
  }
  assert.ok(maxRedStep <= 0.06, `dusk horizon red steps ${maxRedStep.toFixed(3)} per 6 min (limit 0.06)`);
  assert.ok(maxLumStep <= 0.04, `dusk horizon luminance steps ${maxLumStep.toFixed(3)} per 6 min (limit 0.04)`);
});

test("solar arc is smooth and exact", () => {
  // Exact endpoints (floating-point exact, not approximate).
  assert.ok(paletteAtHour(12).sunElevation === 1, "noon elevation must be exactly 1");
  assert.ok(paletteAtHour(0).sunElevation === -1, "midnight elevation must be exactly -1");
  // Sign sanity across the cycle.
  for (const h of [3, 5, 21, 23]) assert.ok(paletteAtHour(h).sunElevation < 0, `sun below horizon at h=${h}`);
  for (const h of [7, 10, 14, 17.5]) assert.ok(paletteAtHour(h).sunElevation > 0, `sun above horizon at h=${h}`);
  // Smoothness: no per-step jump anywhere on a 6-minute grid, and the arc is
  // monotone on each day half (rise to noon, fall to sunset).
  const STEP = 1 / 10;
  let prev = null;
  for (let i = 0; i <= 240; i++) {
    const h = i * STEP;
    const e = paletteAtHour(h % 24).sunElevation;
    if (prev) {
      const d = Math.abs(e - prev.e);
      assert.ok(d <= 0.03, `sun elevation jumps ${d.toFixed(3)} per 6 min at h=${h.toFixed(1)}`);
      if (h > 6.3 + STEP && h < 12 - STEP) assert.ok(e >= prev.e - 1e-9, `sun falls during morning rise at h=${h.toFixed(1)}`);
      if (h > 12 + STEP && h < 18.3 - STEP) assert.ok(e <= prev.e + 1e-9, `sun rises during afternoon fall at h=${h.toFixed(1)}`);
    }
    prev = { e };
  }
});

test("night readability floor holds at every hour of the cycle", () => {
  // The floors are an invariant of the returned palette (not just anchor
  // values): sampled hourly, nothing may dip below the night minimums.
  for (let i = 0; i < 24; i++) {
    const p = paletteAtHour(i);
    assert.ok(lum(p.seaDeep) >= 0.05, `h=${i} seaDeep L=${lum(p.seaDeep).toFixed(3)}`);
    assert.ok(lum(p.seaShallow) >= 0.12, `h=${i} seaShallow L=${lum(p.seaShallow).toFixed(3)}`);
    assert.ok(lum(p.faceDark) >= 0.03, `h=${i} faceDark L=${lum(p.faceDark).toFixed(3)}`);
    assert.ok(lum(p.foam) >= 0.3, `h=${i} foam L=${lum(p.foam).toFixed(3)}`);
  }
  // Deep night keeps foam readable but far from glare.
  for (const h of [0, 1, 23]) {
    const p = paletteAtHour(h);
    assert.ok(maxChannel(p.foam) <= 0.55, `h=${h} night foam channel ${maxChannel(p.foam)}`);
  }
});

test("night sea is deep indigo/navy: blue-dominant and saturated, not grey-blue", () => {
  // Wyatt 2027-01-02: the old night anchors were cyan-grey (green close to
  // blue, low saturation) and rendered as a flat grey-blue sea. Night water
  // must be true deep blue: blue channel clearly dominant over green, red
  // lowest, and saturated enough to read as deep indigo/navy.
  const night = paletteAtHour(1);
  for (const k of ["seaDeep", "seaShallow", "faceDark", "skyHorizon"]) {
    const rgb = night[k];
    const max = maxChannel(rgb);
    const min = Math.min(...rgb);
    const sat = (max - min) / Math.max(max, 1e-4);
    assert.ok(rgb[2] >= rgb[1] * 1.8, `night ${k} must be blue-dominant: ${rgb}`);
    assert.ok(rgb[1] > rgb[0], `night ${k} keeps red lowest: ${rgb}`);
    assert.ok(sat >= 0.7, `night ${k} saturation ${sat.toFixed(3)}`);
  }
  // Foam is moonlit silver-blue, not teal-grey, and still capped below glare.
  assert.ok(night.foam[2] > night.foam[1], `night foam cool blue tint ${night.foam}`);
  assert.ok(maxChannel(night.foam) <= 0.55, `night foam ceiling ${maxChannel(night.foam)}`);
});
