import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { createLandmarkField } from "../src/landmark-mesh.ts";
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

/** Distance from the lineup to the island in world metres (scene.ts pulls it closer). */
const islandWorldDistance = () => {
  const src = readFileSync(new URL("../src/scene.ts", import.meta.url), "utf8");
  const m = src.match(/ISLAND_DISTANCE_FACTOR\s*=\s*([0-9.]+)/);
  return P.islandDistance * (m ? Number(m[1]) : 1);
};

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

test("Lighthouse Point is a rock in the sea, and the tower stands on it", () => {
  const lh = lighthouseLayout(P.islandSize);
  assert.deepEqual(lighthouseLayout(P.islandSize), lh, "deterministic layout");

  // The headland is anchored in the sea: its base ring sits well below the
  // water line, so the point is a rock and never a slab hovering over it.
  assert.ok(lh.world.platformBaseY < 0, `platform base ${lh.world.platformBaseY} m is below sea level`);
  assert.ok(lh.world.buriedBelowSea >= 5, "the rock is anchored well below the water");
  assert.ok(lh.world.platformTopY >= 8 && lh.world.platformTopY <= 22, `summit ${lh.world.platformTopY} m`);

  // The rim breaks down unevenly from the summit: broken rock, not a ruled slab.
  const rimY = lh.headland.rim.map((v) => v.y * LH_SCALE.y);
  assert.ok(Math.max(...rimY) < lh.world.platformTopY, "the rim sits below the summit");
  assert.ok(Math.max(...rimY) - Math.min(...rimY) > 1.5, "the rim height wanders");

  // The tower's footing: the terrace top carries the tower base exactly, and
  // the terrace's body is buried inside the rock (no float, no gap).
  assert.ok(
    Math.abs(lh.body[0].cy - (lh.headland.terrace.cy + lh.headland.terrace.h)) < 1e-9,
    "the tower stands exactly on the terrace",
  );
  assert.ok(lh.headland.terrace.cy * LH_SCALE.y < lh.world.platformTopY, "the terrace is buried in the rock");
  assert.ok(
    lh.headland.terrace.cy * LH_SCALE.y + lh.headland.terrace.h * LH_SCALE.y > 12,
    "the terrace top is a built plinth above the rock",
  );

  // Every boulder sits inside the rock mass (its base is under the summit).
  for (const b of lh.headland.boulders) {
    const top = (b.cy + b.h) * LH_SCALE.y;
    const base = b.cy * LH_SCALE.y;
    assert.ok(top > lh.world.platformTopY - 4, "a boulder pokes out of the platform");
    assert.ok(base < lh.world.platformTopY + 1, "a boulder is not floating above the rock");
  }
});

test("the headland and the island are one landform, with no gap between them", () => {
  const lh = lighthouseLayout(P.islandSize);
  const W = 86 * P.islandSize;
  // The point sits at the island's west end.
  assert.ok(lh.lx < -0.5 * W, "the headland is at the island's west end");
  // The rock's underwater base reaches back under the island's ridge, so the
  // two masses overlap instead of reading as a separate floating islet.
  const baseReach = lh.headland.base.reduce((m, v) => Math.max(m, v.x), -Infinity) * LH_SCALE.x;
  const rockEast = lh.lx * LH_SCALE.x + baseReach;
  const islandWest = -0.5 * W * LH_SCALE.x;
  assert.ok(rockEast > islandWest, `the rock reaches the ridge (${rockEast.toFixed(1)} > ${islandWest.toFixed(1)})`);
  // ...and it overlaps by a real margin, not by a hair.
  assert.ok(rockEast - islandWest > 10, "the rock and the ridge share a wide base");
});

test("the tower clears the rock rim, so it is silhouetted against the sky", () => {
  const lh = lighthouseLayout(P.islandSize);
  const rimMax = Math.max(...lh.headland.rim.map((v) => v.y * LH_SCALE.y));
  assert.ok(lh.world.towerBaseY > rimMax, "the tower stands above the rock's rim");
  // ...and the ridge behind it is lower still, so nothing stands between the
  // tower and the sky.
  const ridgeAtTower = islandCrestHeight(lh.lx / (86 * P.islandSize), P.islandSize) * LH_SCALE.y;
  assert.ok(lh.world.towerBaseY > ridgeAtTower, "the island ridge does not tower over the lighthouse");
});

test("lighthouse reads as a building at 390 m: proportions, scale cue and angular size", () => {
  const lh = lighthouseLayout(P.islandSize);
  const w = lh.world;
  // A believable coastal tower: a 5 m base, ~12 m of white shaft, a gallery
  // that overhangs it and a dark lantern room and roof on top.
  assert.ok(w.baseW >= 4.5 && w.baseW <= 9, `tower base ${w.baseW} m wide`);
  assert.ok(w.totalH >= 10 && w.totalH <= 18, `tower ${w.totalH} m of white shaft`);
  const aspect = w.totalH / w.baseW;
  assert.ok(aspect > 2 && aspect < 4, `height/width aspect ${aspect.toFixed(2)} reads as a building, not a needle`);
  assert.ok(w.galleryW > w.topW, "the gallery deck overhangs the shaft");
  assert.ok(w.lanternW < w.galleryW, "the lantern room sits inside the gallery");
  assert.ok(w.roofH >= 1 && w.roofH <= 3, "the lantern room is capped by a roof");
  for (let i = 1; i < lh.body.length; i++) {
    assert.ok(lh.body[i].w < lh.body[i - 1].w, "the shaft tapers upward like a real lighthouse");
  }

  // The keeper's cottage is the scale cue that stops the tower reading as a
  // bare white stick: a low whitewashed house with a dark roof beside it.
  assert.ok(w.cottageW >= 5 && w.cottageW <= 9, `cottage ${w.cottageW} m wide`);
  assert.ok(w.cottageH > 2 && w.cottageH < w.totalH, "the tower is clearly taller than the cottage");
  assert.ok(lh.cottage.box.h * LH_SCALE.y > 2, "the cottage has walls");
  assert.ok(lh.cottage.roof.h * LH_SCALE.y > 1, "the cottage has a roof");

  // Angular size from the player's position: big enough to read, small enough
  // to stay a distant landmark.
  const dist = islandWorldDistance();
  const ang = (w.towerTopY - w.towerBaseY) / dist;
  assert.ok(ang > 0.02 && ang < 0.06, `the tower subtends ${((ang * 180) / Math.PI).toFixed(2)} deg`);
  // The headland summit clears the horizon line, so the point never sinks
  // into the swell band ("landmarks gone").
  const summit = Math.atan((w.platformTopY - 0.75) / dist);
  assert.ok(summit > 0.02, `the summit sits ${((summit * 180) / Math.PI).toFixed(2)} deg above the horizon`);
});

test("the lighthouse stays visible against the sky at noon, sunset and night", () => {
  const noon = paletteAtHour(12);
  const sunset = paletteAtHour(18.2);
  const night = paletteAtHour(22);
  const haze = Math.min(P.landmarkHaze * 0.72, 0.5); // scene.ts eases the haze
  const dist = islandWorldDistance();
  const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const tower = (pal) => landmarkColor(LANDMARK_BASE.lighthouse, dist, pal, haze, LANDMARK_BASE.nightLighthouse);
  const rock = (pal) => landmarkColor(LANDMARK_BASE.rock, dist, pal, haze, LANDMARK_BASE.nightRock);
  const island = (pal) => landmarkColor(LANDMARK_BASE.island, dist, pal, haze);

  // Noon: the white tower is brighter than the sky it stands against.
  const tNoon = tower(noon);
  assert.ok(luma(tNoon) > luma(noon.skyHorizon) + 0.02, "the tower separates from the noon sky");
  assert.ok(tNoon[0] > tNoon[2], "the tower keeps a warm paint tone against a blue sky");
  // The rock is a darker mass than the island behind it, so the point reads.
  assert.ok(luma(rock(noon)) < luma(island(noon)) - 0.01, "the rock separates from the island");

  // Sunset: the coast melts into the warm haze but the tower stays a value
  // above the horizon.
  assert.ok(luma(tower(sunset)) > luma(sunset.skyHorizon), "the tower still reads at sunset");

  // Night: the tower keeps a moonlit tone, so it is a dark silhouette against
  // the night sky (and not the single floating dot it used to be).
  const tNight = tower(night);
  assert.ok(luma(tNight) < luma(night.skyHorizon) - 0.02, "the tower reads as a silhouette at night");
  assert.ok(luma(tNight) > 0.015, "the tower does not vanish into black");
  assert.ok(luma(tNight) > luma(island(night)) + 0.005, "the tower separates from the island at night");
  assert.ok(luma(rock(night)) > luma(island(night)), "the headland keeps a moonlit mass at night");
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

test("the built island mesh keeps the tower on its rock (no floating geometry)", () => {
  const field = createLandmarkField();
  field.update(paletteAtHour(12), { ...P, landmarkHaze: Math.min(P.landmarkHaze * 0.72, 0.5) });
  const island = field.group.children[2];
  // The transform scene.ts applies to the island group.
  island.scale.set(1.4, 3.4, 1.4);
  island.position.multiplyScalar(0.82);
  island.updateMatrixWorld(true);

  const perMesh = [];
  const v = new THREE.Vector3();
  island.traverse((o) => {
    if (!o.isMesh) return;
    const pos = o.geometry.getAttribute("position");
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      assert.ok(Number.isFinite(v.y), "no NaN in the island geometry");
      lo = Math.min(lo, v.y);
      hi = Math.max(hi, v.y);
    }
    perMesh.push({ lo, hi });
  });
  assert.ok(perMesh.length >= 4, "the island group carries ridge, rock and lighthouse meshes");

  // The headland mesh: anchored below the water and topping out at the summit.
  const rock = perMesh.find((m) => m.lo < -8 && m.lo > -10 && m.hi > 14 && m.hi < 16);
  assert.ok(rock, "the headland rock is part of the island group");
  assert.ok(rock.lo < -8, `the rock reaches ${rock.lo.toFixed(1)} m below sea level`);
  assert.ok(rock.hi <= 16.5, "the rock mass tops out at the summit, not above the tower");
  // The terrace and the tower body start inside the rock mass, so nothing of
  // the built scene hovers over the water.
  const terrace = perMesh.find((m) => m.hi > 15 && m.hi < 16);
  assert.ok(terrace && terrace.lo < rock.hi, "the terrace is bedded into the rock");
  const body = perMesh.find((m) => m.hi > 26 && m.hi < 30);
  assert.ok(body && body.lo < rock.hi, "the tower and the cottage are bedded into the rock");
  assert.ok(body.lo > 8, "the built structures start on the rock, not at sea level");
  // The lantern room and the roof cap the island: the tower is the tallest
  // thing on it and stands clear of the summit.
  const cap = perMesh.find((m) => m.hi > 30 && m.hi < 34 && m.lo > 14);
  assert.ok(cap, "the tower caps the island");
  assert.ok(cap.hi < 35, `the tower tops out at ${cap.hi.toFixed(1)} m`);
  assert.ok(cap.lo > 15, "the lantern room sits on the tower top");
});
