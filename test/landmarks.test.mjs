import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  HEADLAND_BEARING,
  ISLAND_BEARING,
  LANDMARK_BASE,
  landmarkBearing,
  landmarkColor,
  landmarkHazeAmount,
  landmarkNight,
  landmarkPlacements,
  landmarkRelativeBearing,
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
  // Moving sideways changes the bearing to the island.
  const moved = landmarkBearing(p.island.x, p.island.z, 30, 0);
  assert.ok(Math.abs(wrapAngle(moved - b0)) > 0.05, "lateral move shifts the bearing");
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
