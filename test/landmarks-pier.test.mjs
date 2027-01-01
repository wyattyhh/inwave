// Visual-layer invariants for the shore pier (src/landmarks.ts pierLayout):
// deterministic, off-centre so the middle horizon stays clean, reaching out
// over the water, small enough to stay a backdrop, and lanterns warm and
// unclipped so they read with the existing night-light family.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  LANDMARK_BASE,
  PIER_CENTRE_X,
  SHORE_CENTRE_CLEAR_X,
  WINDOW_WARM_SOFT,
  pierLayout,
} from "../src/landmarks.ts";

const P = { ...DEFAULT_PARAMS };

test("pier layout is deterministic", () => {
  const a = pierLayout(P.shoreDistance, P.shoreSize);
  const b = pierLayout(P.shoreDistance, P.shoreSize);
  assert.deepEqual(a, b);
});

test("pier sits off-centre and reaches from the sand out over the water", () => {
  const p = pierLayout(P.shoreDistance, P.shoreSize);
  assert.ok(Math.abs(p.x) >= SHORE_CENTRE_CLEAR_X, `pier x ${p.x} must stay off-centre`);
  assert.equal(p.x, PIER_CENTRE_X);
  assert.ok(p.zStart >= P.shoreDistance, "landward end starts on the sand");
  assert.ok(p.zEnd < P.shoreDistance - 10, "seaward end reaches out over the water");
  assert.ok(p.zEnd > 0, "pier stays far behind the lineup");
  assert.ok(p.deckW < 8, "deck is a narrow silhouette, not a wall");
  assert.ok(p.pilingZs.length >= 3 && p.pilingZs.length <= 12, `piling count ${p.pilingZs.length}`);
  for (const z of p.pilingZs) {
    assert.ok(z < p.zStart && z > p.zEnd, `piling at ${z} lies within the deck run`);
  }
});

test("pier follows shoreDistance and shoreSize scaling", () => {
  const base = pierLayout(P.shoreDistance, P.shoreSize);
  const moved = pierLayout(300, 1.4);
  // Landward offset scales with shoreSize (7*sz above the shoreline).
  assert.ok(Math.abs(moved.zStart - 300 - 7 * 1.4) < 1e-9);
  assert.ok(Math.abs(base.zStart - P.shoreDistance - 7 * P.shoreSize) < 1e-9);
  assert.ok(moved.deckW > base.deckW, "larger shore size scales the pier up");
  assert.equal(moved.x, base.x);
});

test("pier lanterns are sparse, warm and unclipped like the shore windows", () => {
  const p = pierLayout(P.shoreDistance, P.shoreSize);
  assert.ok(p.lanterns.length >= 1 && p.lanterns.length <= 4, `lantern count ${p.lanterns.length}`);
  for (const l of p.lanterns) {
    assert.ok(Math.abs(l.x) >= SHORE_CENTRE_CLEAR_X, `lantern x ${l.x} stays off-centre`);
    assert.ok(l.color[0] > l.color[1] && l.color[1] > l.color[2], "warm lantern tone");
    assert.ok(l.color[0] <= 1, "lantern brightness never clips");
    assert.ok(l.color[1] / l.color[0] > WINDOW_WARM_SOFT[1] / WINDOW_WARM_SOFT[0] * 0.5, "not pure amber");
    assert.ok(l.y > p.deckY, "lantern sits above the deck");
    assert.ok(l.z <= p.zStart && l.z >= p.zEnd, "lantern on the pier");
  }
  // The seaward anchor light reads brighter than the mid-pier one.
  const lumas = p.lanterns.map((l) => 0.2126 * l.color[0] + 0.7152 * l.color[1] + 0.0722 * l.color[2]);
  assert.ok(lumas[0] > lumas[1], "seaward lantern is the brighter anchor");
});

test("pier silhouette colour family is distinct from rock and hotels", () => {
  const luma = (c) => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
  assert.ok(luma(LANDMARK_BASE.pier) > luma(LANDMARK_BASE.headland), "timber reads lighter than headland rock");
  assert.ok(luma(LANDMARK_BASE.pier) < luma(LANDMARK_BASE.building), "timber reads darker than hotels");
});
