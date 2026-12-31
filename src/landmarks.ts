// Distant world-fixed landmarks: pure placement, bearing and atmosphere maths.
// No DOM, no Three.js. Landmarks sit at fixed world coordinates and serve as
// orientation references: shore behind the lineup (+z), a headland off to the
// left (-x), a low island with a tiny lighthouse off to the right (+x).

import type { Params } from "./params.ts";
import type { Palette, Rgb } from "./time-color.ts";
import { wrapAngle } from "./state-machine.ts";

export type LandmarkId = "shore" | "headland" | "island";

/** Bearing (yaw convention: 0 seaward -z, + right) from the lineup to each side landmark. */
export const HEADLAND_BEARING = (-46 * Math.PI) / 180;
export const ISLAND_BEARING = (44 * Math.PI) / 180;

export interface LandmarkPlacement {
  id: LandmarkId;
  /** World position (x, z); y is sea level. */
  x: number;
  z: number;
  distance: number;
  /** Mesh rotation.y so the local +z silhouette face looks back at the lineup. */
  facingYaw: number;
}

export function landmarkPlacements(params: Params): Record<LandmarkId, LandmarkPlacement> {
  const shoreZ = params.shoreDistance;
  const hd = params.headlandDistance;
  const id = params.islandDistance;
  return {
    shore: {
      id: "shore",
      x: 0,
      z: shoreZ,
      distance: shoreZ,
      facingYaw: Math.PI,
    },
    headland: {
      id: "headland",
      x: hd * Math.sin(HEADLAND_BEARING),
      z: -hd * Math.cos(HEADLAND_BEARING),
      distance: hd,
      facingYaw: -HEADLAND_BEARING,
    },
    island: {
      id: "island",
      x: id * Math.sin(ISLAND_BEARING),
      z: -id * Math.cos(ISLAND_BEARING),
      distance: id,
      facingYaw: -ISLAND_BEARING,
    },
  };
}

/** World yaw bearing from a player position to a world point (0 = seaward -z, + = right). */
export function landmarkBearing(lx: number, lz: number, playerX: number, playerZ: number): number {
  return Math.atan2(lx - playerX, -(lz - playerZ));
}

/** Bearing relative to the player's facing yaw (rad, wrapped). */
export function landmarkRelativeBearing(bearing: number, playerYaw: number): number {
  return wrapAngle(bearing - playerYaw);
}

// Flat linear base colours (scene working space) before haze.
export const LANDMARK_BASE = {
  sand: [0.78, 0.70, 0.54] as Rgb,
  land: [0.17, 0.26, 0.21] as Rgb,
  building: [0.74, 0.70, 0.62] as Rgb,
  palm: [0.10, 0.18, 0.14] as Rgb,
  headland: [0.12, 0.16, 0.17] as Rgb,
  island: [0.11, 0.17, 0.16] as Rgb,
  lighthouse: [0.80, 0.78, 0.72] as Rgb,
  night: [0.006, 0.012, 0.020] as Rgb,
  window: [1.0, 0.5, 0.16] as Rgb,
} as const;

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / Math.max(1e-6, b - a));
  return t * t * (3 - 2 * t);
}

/** Haze blend 0..1: grows with distance, softens at night so silhouettes stay dark. */
export function landmarkHazeAmount(distance: number, palette: Palette, hazeStrength: number): number {
  const night = smoothstep(0.25, 0.85, palette.starAlpha);
  const distFactor = clamp01((distance - 120) / 420);
  return clamp01(hazeStrength * (0.35 + 0.5 * distFactor) * (1 - 0.45 * night));
}

/** Flat silhouette colour blended toward the horizon/sky colour by distance and time of day. */
export function landmarkColor(base: Rgb, distance: number, palette: Palette, hazeStrength: number): Rgb {
  const night = smoothstep(0.25, 0.85, palette.starAlpha);
  const haze = landmarkHazeAmount(distance, palette, hazeStrength);
  const nb = LANDMARK_BASE.night;
  const r = base[0] + (nb[0] - base[0]) * night;
  const g = base[1] + (nb[1] - base[1]) * night;
  const b = base[2] + (nb[2] - base[2]) * night;
  const sky = palette.skyHorizon;
  return [
    r + (sky[0] - r) * haze,
    g + (sky[1] - g) * haze,
    b + (sky[2] - b) * haze,
  ];
}

/** Night strength 0..1 used for landmark window / lighthouse lights. */
export function landmarkNight(palette: Palette): number {
  return smoothstep(0.25, 0.85, palette.starAlpha);
}
