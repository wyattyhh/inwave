import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  HEADLAND_BEARING,
  ISLAND_BEARING,
  ISLAND_PROFILE,
  ISLAND_RIDGE,
  LANDMARK_BASE,
  LH_SCALE,
  LIGHTHOUSE_BEACON_COLOR,
  SHORE_CENTRE_CLEAR_X,
  WINDOW_WARM_SOFT,
  islandCrestHeight,
  landmarkBearing,
  landmarkColor,
  landmarkHazeAmount,
  landmarkNight,
  landmarkPlacements,
  landmarkRelativeBearing,
  lighthouseLayout,
  shoreBuildingLayout,
  shoreNightLights,
} from "../src/landmarks.ts";
import { wrapAngle } from "../src/state-machine.ts";
import { paletteAtHour } from "../src/time-color.ts";

const P = { ...DEFAULT_PARAMS };

test("landmarks are world-fixed: shore behind the lineup, headland left, island right", () => {
  const p = landmarkPlacements(P);
  assert.ok(p.shore.z > 100, "shore far shoreward (+z)");
  assert.equal(p.shore.x, 0);
  assert.ok(p.headland.x < 0 && p.headland.z < 0, "headland ahead-left");
  assert.ok(p.island.x > 0 && p.island.z < 0, "island ahead-right");
  assert.ok(p.shore.distance >= 150, "shore well offshore, still distant");

  const bShore = landmarkBearing(p.shore.x, p.shore.z, 0, 0);
  const bHead = landmarkBearing(p.headland.x, p.headland.z, 0, 0);
  const bIsle = landmarkBearing(p.island.x, p.island.z, 0, 0);
  assert.ok(Math.abs(Math.abs(bShore) - Math.PI) < 1e-9, `shore bearing ${bShore}`);
  assert.ok(Math.abs(wrapAngle(bHead - HEADLAND_BEARING)) < 1e-6);
  assert.ok(Math.abs(wrapAngle(bIsle - ISLAND_BEARING)) < 1e-6);

  // Facing the sea: headland at the left edge, island at the right edge.
  assert.ok(landmarkRelativeBearing(bHead, 0) < -0.6);
  assert.ok(landmarkRelativeBearing(bIsle, 0) > 0.6);
  // Turned to face the shore the sides swap in view.
  assert.ok(landmarkRelativeBearing(bHead, Math.PI) > 0);
  assert.ok(landmarkRelativeBearing(bIsle, Math.PI) < 0);
});

test("bearings change with player yaw and position (true parallax, not glued to the sky)", () => {
  const p = landmarkPlacements(P);
  const b0 = landmarkBearing(p.island.x, p.island.z, 0, 0);
  assert.ok(Math.abs(wrapAngle(landmarkRelativeBearing(b0, 0.5) - (b0 - 0.5))) < 1e-9);
  // Moving sideways changes the bearing to the island (smaller at the farther default distance).
  const moved = landmarkBearing(p.island.x, p.island.z, 30, 0);
  assert.ok(Math.abs(wrapAngle(moved - b0)) > 0.04, "lateral move shifts the bearing");
  // Moving shoreward changes the bearing to the headland.
  const bz0 = landmarkBearing(p.headland.x, p.headland.z, 0, 0);
  const bz1 = landmarkBearing(p.headland.x, p.headland.z, 0, 25);
  assert.ok(Math.abs(wrapAngle(bz1 - bz0)) > 0.02, "paddling shifts the bearing");
  // The shore landmark stays on the +z side as a fixed world position.
  assert.ok(p.shore.z === P.shoreDistance);
});

test("distance and size params move and scale landmarks without changing bearings", () => {
  const base = landmarkPlacements(P);
  const far = landmarkPlacements({ ...P, islandDistance: 600, headlandDistance: 700, shoreDistance: 300 });
  assert.equal(far.island.distance, 600);
  assert.equal(far.headland.distance, 700);
  assert.equal(far.shore.z, 300);
  assert.ok(Math.abs(far.island.x / far.island.z - base.island.x / base.island.z) < 1e-9);
  assert.ok(Math.abs(far.headland.x / far.headland.z - base.headland.x / base.headland.z) < 1e-9);
});

test("haze blends toward the horizon colour; night keeps silhouettes dark with a few lights", () => {
  const noon = paletteAtHour(12);
  const sunset = paletteAtHour(18.2);
  const night = paletteAtHour(22);
  const haze = P.landmarkHaze;

  assert.ok(landmarkHazeAmount(900, noon, haze) > landmarkHazeAmount(150, noon, haze));
  assert.ok(landmarkHazeAmount(500, night, haze) < landmarkHazeAmount(500, noon, haze), "night keeps silhouettes");

  const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
  const near = landmarkColor(LANDMARK_BASE.sand, 120, noon, haze);
  const far = landmarkColor(LANDMARK_BASE.sand, 900, noon, haze);
  assert.ok(dist(far, noon.skyHorizon) < dist(near, noon.skyHorizon), "farther blends closer to the sky");
  assert.ok(dist(landmarkColor(LANDMARK_BASE.sand, 900, sunset, haze), sunset.skyHorizon) < 0.45, "sunset haze is warm");
  assert.ok(dist(landmarkColor(LANDMARK_BASE.sand, 900, sunset, haze), sunset.skyHorizon) < dist(landmarkColor(LANDMARK_BASE.sand, 900, sunset, haze), noon.skyHorizon), "sunset haze blends toward the sunset horizon");

  const luma = (c) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
  const landNoon = landmarkColor(LANDMARK_BASE.land, 500, noon, haze);
  const landNight = landmarkColor(LANDMARK_BASE.land, 500, night, haze);
  assert.ok(luma(landNight) < luma(landNoon), "night silhouettes darker");
  assert.ok(luma(landNight) < 0.05, `night silhouette luma ${luma(landNight)}`);

  assert.ok(landmarkNight(night) > 0.5);
  assert.ok(landmarkNight(noon) < 0.05);

  // hazeStrength = 0 keeps the flat base colour (tunable).
  const raw = landmarkColor(LANDMARK_BASE.sand, 500, noon, 0);
  assert.ok(dist(raw, LANDMARK_BASE.sand) < 1e-9);
});

test("default landmark params keep the coast distant, small and hazy", () => {
  assert.ok(P.shoreDistance >= 200, "shore is far offshore");
  assert.ok(P.headlandDistance >= 500 && P.islandDistance >= 450, "headland and island are distant");
  assert.ok(P.shoreSize <= 1 && P.headlandSize <= 1 && P.islandSize <= 1, "silhouettes stay small");
  assert.ok(P.landmarkHaze >= 0.65, "haze is generous by default");
  assert.ok(P.landmarkLights > 0 && P.landmarkLights <= 0.9, "night lights are restrained");
});

test("shore silhouettes and night windows leave the centre horizon clean", () => {
  const buildings = shoreBuildingLayout(P.shoreDistance, P.shoreSize);
  const lights = shoreNightLights(P.shoreDistance, P.shoreSize);
  assert.ok(buildings.length >= 6 && buildings.length <= 10, "a handful of indistinct blocks");
  for (const b of buildings) {
    assert.ok(Math.abs(b.x) - b.w / 2 >= SHORE_CENTRE_CLEAR_X, `building at ${b.x} stays off-centre`);
    assert.ok(b.h <= 5 * P.shoreSize, "small low silhouettes");
  }
  for (const light of lights) {
    assert.ok(Math.abs(light.x) >= SHORE_CENTRE_CLEAR_X, `window at ${light.x} stays off-centre`);
  }
});

test("night windows are sparse, varied and warm instead of an even row of dots", () => {
  const sz = P.shoreSize;
  const lights = shoreNightLights(P.shoreDistance, P.shoreSize);
  assert.deepEqual(lights, shoreNightLights(P.shoreDistance, P.shoreSize), "deterministic layout");
  assert.ok(lights.length >= 5 && lights.length <= 10, `sparse count ${lights.length}`);

  const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const lumas = lights.map((l) => luma(l.color));
  assert.ok(Math.max(...lumas) / Math.min(...lumas) > 2, "brightness varies from dim to warm");
  const widths = lights.map((l) => l.w);
  const aspects = lights.map((l) => l.w / l.h);
  const ys = lights.map((l) => l.y);
  assert.ok(Math.max(...widths) - Math.min(...widths) > 0.5 * sz, "window sizes vary");
  assert.ok(Math.max(...aspects) / Math.min(...aspects) > 2, "window shapes vary");
  assert.ok(Math.max(...ys) - Math.min(...ys) > 0.8 * sz, "floors vary, not a flat row");
  for (const l of lights) {
    assert.ok(l.color[0] > l.color[1] && l.color[1] > l.color[2], "warm window tone");
    assert.ok(l.color[0] <= 1, "window brightness never clips");
  }
  // Two windows on the same building never merge into one bright blob.
  for (let i = 0; i < lights.length; i++) {
    for (let j = i + 1; j < lights.length; j++) {
      const a = lights[i];
      const b = lights[j];
      const overlap =
        Math.abs(a.z - b.z) < 1e-6 &&
        Math.abs(a.x - b.x) < (a.w + b.w) / 2 &&
        Math.abs(a.y - b.y) < (a.h + b.h) / 2;
      assert.equal(overlap, false, "lit windows stay separated");
    }
  }
  // Single pale-gold lighthouse lantern, distinct from the shore's amber windows.
  assert.ok(LIGHTHOUSE_BEACON_COLOR[1] / LIGHTHOUSE_BEACON_COLOR[0] > 0.65, "pale warm beacon");
  assert.ok(LANDMARK_BASE.window[1] / LANDMARK_BASE.window[0] < 0.6, "amber shore windows");
});

test("haze thickens under a low sun, dissolving the sunset coast while night stays dark", () => {
  const noon = paletteAtHour(12);
  const sunset = paletteAtHour(18.2);
  const night = paletteAtHour(22);
  const shoreD = P.shoreDistance + 20;
  const haze = P.landmarkHaze;

  assert.ok(
    landmarkHazeAmount(shoreD, sunset, haze) > landmarkHazeAmount(shoreD, noon, haze) + 0.3,
    "low sun adds haze",
  );
  assert.ok(
    landmarkHazeAmount(shoreD, night, haze) < landmarkHazeAmount(shoreD, noon, haze),
    "night keeps silhouettes",
  );
  assert.ok(landmarkHazeAmount(900, sunset, 1) <= 0.9, "haze is capped");

  const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
  const sunsetCoast = landmarkColor(LANDMARK_BASE.building, shoreD, sunset, haze);
  const noonCoast = landmarkColor(LANDMARK_BASE.building, shoreD, noon, haze);
  assert.ok(dist(sunsetCoast, sunset.skyHorizon) < 0.18, "sunset coast melts into the warm horizon");
  assert.ok(dist(noonCoast, noon.skyHorizon) < 0.4, "noon coast stays soft");
  const nightCoast = landmarkColor(LANDMARK_BASE.building, shoreD, night, haze);
  const luma = (c) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
  assert.ok(luma(nightCoast) < 0.05, "night coast stays a dark silhouette");
});

test("night silhouettes read as distant buildings and palms without brightening lights", () => {
  const night = paletteAtHour(22);
  const noon = paletteAtHour(12);
  const sunset = paletteAtHour(18.2);
  const haze = P.landmarkHaze;
  const luma = (c) => c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11;
  const sd = P.shoreDistance;

  // The land band sits behind the coast (hazier/lighter), hotels and palms
  // in front are darker, so they separate from both the band and the sky.
  const land = landmarkColor(LANDMARK_BASE.land, sd + 38, night, haze, LANDMARK_BASE.nightLand);
  const building = landmarkColor(LANDMARK_BASE.building, sd + 20, night, haze, LANDMARK_BASE.nightBuilding);
  const palm = landmarkColor(LANDMARK_BASE.palm, sd + 12, night, haze, LANDMARK_BASE.nightPalm);
  const skyLuma = luma(night.skyHorizon);

  assert.ok(luma(land) > luma(building) + 0.01, "hotels read against the land band");
  assert.ok(luma(land) > luma(palm) + 0.01, "palms read against the land band");
  assert.ok(skyLuma - luma(building) > 0.06, "hotels have silhouette contrast against the night sky");
  assert.ok(skyLuma - luma(palm) > 0.06, "palms have silhouette contrast against the night sky");
  assert.ok(luma(land) < 0.05 && luma(building) < 0.03 && luma(palm) < 0.03, "still dark night silhouettes");
  const hazeAmount = landmarkHazeAmount(sd + 20, night, haze);
  assert.ok(hazeAmount > 0.05 && hazeAmount < 0.2, `night landmark haze ${hazeAmount} stays soft`);

  // Night tones do not touch noon or sunset silhouettes.
  for (const day of [noon, sunset]) {
    for (const [base, tone] of [
      [LANDMARK_BASE.land, LANDMARK_BASE.nightLand],
      [LANDMARK_BASE.building, LANDMARK_BASE.nightBuilding],
      [LANDMARK_BASE.palm, LANDMARK_BASE.nightPalm],
    ]) {
      const withTone = landmarkColor(base, sd + 20, day, haze, tone);
      const plain = landmarkColor(base, sd + 20, day, haze);
      assert.ok(Math.abs(withTone[0] - plain[0]) + Math.abs(withTone[1] - plain[1]) + Math.abs(withTone[2] - plain[2]) < 1e-9);
    }
  }

  // Buildings stay small, and night windows remain sparse and unchanged.
  const buildings = shoreBuildingLayout(sd, P.shoreSize);
  assert.ok(Math.max(...buildings.map((b) => b.h)) <= 6 * P.shoreSize, "buildings remain small");
  const lights = shoreNightLights(sd, P.shoreSize);
  assert.ok(lights.length >= 5 && lights.length <= 10, "night lights stay sparse");
});

// --- Lighthouse grounding (Wyatt 2027-01-01 harsh FAIL: white stick floating) ---

test("lighthouse stretch stays in sync with scene.ts island readability scale", () => {
  const src = readFileSync(new URL("../src/scene.ts", import.meta.url), "utf8");
  const m = src.match(/ISLAND_READABILITY_SCALE\s*=\s*new THREE\.Vector3\(([^)]*)\)/);
  assert.ok(
    m,
    "scene.ts must define ISLAND_READABILITY_SCALE as Vector3(x, y, z) — update landmarks.ts LH_SCALE together with it",
  );
  const v = m[1].split(",").map(Number);
  assert.deepEqual(
    v,
    [LH_SCALE.x, LH_SCALE.y, LH_SCALE.z],
    "scene.ts ISLAND_READABILITY_SCALE drifted from landmarks.ts LH_SCALE — lighthouse world-metre proportions are specified against it",
  );
});

test("island crest helper matches the ridge profile exactly", () => {
  assert.equal(islandCrestHeight(-0.5, P.islandSize), ISLAND_PROFILE[0] * 11 * P.islandSize);
  assert.ok(Math.abs(islandCrestHeight(0.5, P.islandSize) - ISLAND_PROFILE[14] * 11 * P.islandSize) < 1e-9);
  assert.ok(islandCrestHeight(0, P.islandSize) > islandCrestHeight(-0.2, P.islandSize), "peaks near u=0");
  assert.ok(islandCrestHeight(0, P.islandSize) > islandCrestHeight(0.2, P.islandSize));
  assert.ok(Math.abs(islandCrestHeight(-0.06, P.islandSize) - 0.9748 * 11 * P.islandSize) < 1e-9);
});

test("lighthouse is grounded: interlocked plinth fused into the ridge, tower on the footing", () => {
  const lh = lighthouseLayout(P.islandSize);
  assert.deepEqual(lighthouseLayout(P.islandSize), lh, "deterministic layout");

  // Steps interlock: each base sits below the step below's top (no seams, no gaps).
  const [s1, s2, s3] = lh.plinth;
  assert.ok(s2.cy < s1.cy + s1.h, "mid step overlaps the buried apron");
  assert.ok(s3.cy < s2.cy + s2.h, "footing collar overlaps the mid step");
  assert.ok(Math.abs(lh.body[0].cy - (s3.cy + s3.h)) < 1e-9, "tower footing sits exactly on the top plinth step");
  assert.ok(s1.cy + s1.h > lh.crestY, "apron crowns the crest line (visible summit rock)");

  // The apron's bottom face is buried below the ridge's front-slope surface
  // across the whole footprint (worst case: lowest crest at the x edges).
  const sz = P.islandSize;
  const W = 86 * sz;
  const frontZ = ISLAND_RIDGE.frontZFactor * sz;
  const halfD = s1.d / 2;
  for (const u of [(lh.lx - halfD) / W, lh.lx / W, (lh.lx + halfD) / W]) {
    const crest = islandCrestHeight(u, sz);
    const terrainFront = crest - ((crest - ISLAND_RIDGE.baseY) / frontZ) * halfD;
    assert.ok(
      s1.cy < terrainFront,
      `apron base ${s1.cy.toFixed(2)} buried below the front-slope surface ${terrainFront.toFixed(2)} at u=${u.toFixed(3)}`,
    );
  }
  // ...and below the back-slope surface too.
  const backZ = Math.abs(ISLAND_RIDGE.backZFactor) * sz;
  const terrainBack = lh.crestY - ((lh.crestY - ISLAND_RIDGE.baseY) / backZ) * halfD;
  assert.ok(s1.cy < terrainBack, "apron base buried below the back slope as well");

  // The lighthouse stays on the summit mass: footing only a few metres above the crest.
  assert.ok(lh.world.footingY - lh.world.crestY >= 0 && lh.world.footingY - lh.world.crestY <= 6);
});

test("lighthouse reads as a building, not a stick: believable post-stretch proportions", () => {
  const lh = lighthouseLayout(P.islandSize);
  const w = lh.world;
  assert.ok(w.baseW >= 4.5 && w.baseW <= 9, `tower base ${w.baseW} m wide (the old stretched stick was 2.27 m)`);
  assert.ok(w.totalH >= 12 && w.totalH <= 20, `tower ${w.totalH} m tall above its footing`);
  const aspect = w.totalH / w.baseW;
  assert.ok(aspect > 2 && aspect < 4, `height/width aspect ${aspect.toFixed(2)} reads as a building, not a needle`);
  assert.ok(w.towerTopY > 45 && w.towerTopY < 60, `tower top ${w.towerTopY.toFixed(1)} m still clears the swell horizon (old ~54.7)`);
  assert.ok(w.plinthBaseW > w.baseW, "rock plinth is wider than the tower base");
  assert.ok(w.plinthTopW >= w.baseW - 1, "footing collar meets the tower base");
  for (let i = 1; i < lh.body.length; i++) {
    assert.ok(lh.body[i].w < lh.body[i - 1].w, "tower tapers upward like a real lighthouse");
  }
  // Caps: gallery wider than the body top, lantern room inside it.
  assert.ok(lh.cap[0].w > lh.body[2].w, "gallery deck overhangs the tower top");
  assert.ok(lh.cap[1].w < lh.cap[0].w, "lantern room inside the gallery");
  // ?tune scaling keeps the assembly anchored to the ridge.
  const big = lighthouseLayout(1.4);
  assert.ok(big.crestY > lh.crestY && big.lx < 0, "layout follows islandSize");
});

test("beacon is a lantern-sized warm pane inside the lantern room, never blown white", () => {
  const lh = lighthouseLayout(P.islandSize);
  const bw = lh.beacon.w * LH_SCALE.x;
  const bh = lh.beacon.h * LH_SCALE.y;
  assert.ok(bw >= 1 && bw <= 3, `beacon width ${bw.toFixed(2)} m (old y-stretched pane was 3.21 m tall)`);
  assert.ok(bh >= 0.8 && bh <= 3, `beacon height ${bh.toFixed(2)} m`);
  const lantern = lh.cap[1];
  assert.ok(lh.beacon.y >= lantern.cy && lh.beacon.y + lh.beacon.h <= lantern.cy + lantern.h, "pane inside the lantern room");
  assert.ok(lh.beacon.z > lantern.cz + lantern.d / 2, "pane on the seaward face");

  const c = LIGHTHOUSE_BEACON_COLOR;
  const luma = (x) => 0.2126 * x[0] + 0.7152 * x[1] + 0.0722 * x[2];
  assert.ok(luma(c) < 0.75, `beacon luminance ${luma(c).toFixed(2)} stays warm, not blown white`);
  assert.ok(c[0] > c[1] && c[1] > c[2], "warm amber ordering");
  assert.ok(c[2] / c[0] < 0.45, "blue channel pulled down (old 0.42 read pale/white)");
  assert.ok(c.every((v) => v <= 1), "no channel clips");
});
