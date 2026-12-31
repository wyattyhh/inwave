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
