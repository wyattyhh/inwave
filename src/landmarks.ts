// Distant world-fixed landmarks: pure placement, bearing and atmosphere maths.
// No DOM, no Three.js. Landmarks sit at fixed world coordinates and serve as
// orientation references: shore behind the lineup (+z), a headland off to the
// left (-x), a low island with a tiny lighthouse off to the right (+x).

import type { Params } from "./params.ts";
import type { Palette, Rgb } from "./time-color.ts";
import { wrapAngle } from "./state-machine.ts";
import { range, rngFromSeed } from "./rng.ts";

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
  building: [0.70, 0.67, 0.60] as Rgb,
  palm: [0.10, 0.18, 0.14] as Rgb,
  headland: [0.12, 0.16, 0.17] as Rgb,
  island: [0.11, 0.17, 0.16] as Rgb,
  lighthouse: [0.80, 0.78, 0.72] as Rgb,
  // Weathered timber pier: dark grey-brown wood, slightly warmer than the
  // headland rock, so it reads as a built structure on the water at dusk.
  pier: [0.30, 0.25, 0.20] as Rgb,
  night: [0.006, 0.012, 0.020] as Rgb,
  // Night silhouette tones: the land band further back is hazier/lighter,
  // while nearer hotel and palm shapes stay darker so they read against it.
  nightLand: [0.012, 0.024, 0.038] as Rgb,
  nightBuilding: [0.0025, 0.005, 0.008] as Rgb,
  nightPalm: [0.002, 0.004, 0.007] as Rgb,
  window: [1.0, 0.52, 0.18] as Rgb,
} as const;

/** Soft warm end of the night-light colour range (the amber end is LANDMARK_BASE.window). */
export const WINDOW_WARM_SOFT: Rgb = [1.0, 0.82, 0.54];
/** Single pale-gold lighthouse lantern, distinct from the shore's scattered amber windows. */
export const LIGHTHOUSE_BEACON_COLOR: Rgb = [1.0, 0.76, 0.42];

/** Centre horizon stays clear: no shore buildings or lit windows inside this band. */
export const SHORE_CENTRE_CLEAR_X = 70;

export interface ShoreBuilding {
  x: number;
  z: number;
  w: number;
  h: number;
  d: number;
  baseY: number;
  wing: boolean;
  /** Per-building brightness multiplier for the shared flat material (vertex tint). */
  tone: number;
  /** Per-building warm/cool shift, -1 cool .. +1 warm (vertex tint). */
  warm: number;
  /** Stepped setback storey on top of the main block. */
  tier: boolean;
  /** Small rooftop mechanical box. */
  deck: boolean;
  /** Slim antenna mast on the rooftop. */
  mast: boolean;
}

export interface ShoreLight {
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  /** Linear scene colour, already scaled by per-window warmth and brightness. */
  color: Rgb;
}

const SHORE_ANCHORS = [-156, -132, -108, -84, 84, 108, 132, 156] as const;

/** Distant shore silhouettes in two loose side clusters, leaving the centre horizon open. */
export function shoreBuildingLayout(shoreDistance: number, shoreSize: number): ShoreBuilding[] {
  const sz = Math.max(0.2, shoreSize);
  const z0 = shoreDistance;
  const rng = rngFromSeed("inwave-shore-v2");
  const layout = SHORE_ANCHORS.map((ax) => {
    const wing = Math.abs(ax) === 132 || Math.abs(ax) === 108;
    return {
      x: ax + range(rng, -4, 4) * sz,
      z: z0 + (wing ? range(rng, 14.5, 17.5) : range(rng, 17, 22)) * sz,
      w: (wing ? range(rng, 14, 18) : range(rng, 5.0, 8.6)) * sz,
      h: (wing ? range(rng, 1.8, 2.5) : range(rng, 2.9, 5.2)) * sz,
      d: (wing ? range(rng, 4.5, 6.0) : range(rng, 4.0, 5.8)) * sz,
      baseY: (wing ? 1.28 : 1.4) * sz,
      wing,
    };
  });
  // Variety pass, drawn after the geometry so the deterministic window-light
  // layout (which re-uses the geometry) is untouched: each block gets its own
  // subtle warm/cool tone, and the taller blocks read as hotels with a
  // stepped setback, rooftop deck or antenna mast instead of plain boxes.
  return layout.map((b) => {
    const tone = range(rng, 0.86, 1.08);
    const warm = range(rng, -1, 1);
    const tall = !b.wing && b.h > 3.4 * sz;
    const tier = !b.wing && rng() < (tall ? 0.7 : 0.25);
    const deck = !tier && rng() < 0.6;
    const mast = !b.wing && tall && rng() < 0.5;
    return { ...b, tone, warm, tier, deck, mast };
  });
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/**
 * Sparse, irregular night windows: most of the shore stays dark, a few buildings
 * carry one or two small warm windows at varied heights, sizes and brightness.
 * Pure so the mesh builder and tests share one deterministic layout.
 */
export function shoreNightLights(shoreDistance: number, shoreSize: number): ShoreLight[] {
  const sz = Math.max(0.2, shoreSize);
  const buildings = shoreBuildingLayout(shoreDistance, sz);
  const rng = rngFromSeed("inwave-shore-lights-v3");
  const lights: ShoreLight[] = [];
  for (const b of buildings) {
    if (rng() > 0.66) continue; // most buildings stay unlit
    const count = 1 + (rng() < 0.45 ? 1 : 0);
    for (let k = 0; k < count; k++) {
      // Mostly small square/tall windows, with the occasional wider lit strip.
      const wide = rng() < 0.25;
      const w = (wide ? range(rng, 1.2, 2.0) : range(rng, 0.45, 1.05)) * sz;
      const h = (wide ? range(rng, 0.38, 0.6) : range(rng, 0.6, 1.2)) * sz;
      // Two windows on one building take opposite sides and different floors.
      const side = count === 1 ? 0 : k === 0 ? -1 : 1;
      const x =
        b.x +
        (side === 0
          ? range(rng, -0.5, 0.5) * Math.max(0.5, b.w - w * 1.7)
          : side * b.w * 0.24 + range(rng, -0.3, 0.3) * sz);
      const y = b.baseY + range(rng, 0.18 + k * 0.28, 0.58 + k * 0.24) * Math.max(0.4, b.h - h);
      const z = b.z - b.d / 2 - 0.05 * sz;
      const tint = mixRgb(LANDMARK_BASE.window, WINDOW_WARM_SOFT, rng());
      // Skewed brightness: most windows read as faint life behind glass, a few
      // late-night anchors stay bright. The t*t spread keeps the rng draw
      // sequence (and therefore the deterministic layout) exactly as before.
      const t = rng();
      const brightness = 0.2 + 0.8 * t * t;
      lights.push({
        x,
        y,
        z,
        w,
        h,
        color: [tint[0] * brightness, tint[1] * brightness, tint[2] * brightness],
      });
    }
  }
  return lights;
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

// --- Pier -------------------------------------------------------------------
// A small timber pier on the right side of the shore: deck on pilings running
// from the sand out into the water, two warm lantern posts at night. It gives
// the right shore cluster a focal point and a "real place" reading, sits far
// behind the lineup (shoreDistance >= 200 m) so it never obstructs gameplay,
// and stays well off the centre horizon (|x| >= SHORE_CENTRE_CLEAR_X).

/** Pier centre line x, between the right building cluster and the clear zone edge. */
export const PIER_CENTRE_X = 118;

export interface PierLantern {
  x: number;
  y: number;
  z: number;
  /** Linear scene colour, brightness already baked in. */
  color: Rgb;
}

export interface PierSpec {
  x: number;
  deckY: number;
  deckW: number;
  /** Landward end (on the sand, z >= shoreDistance). */
  zStart: number;
  /** Seaward end (z < shoreDistance, out over the water). */
  zEnd: number;
  /** Piling stations along the pier centre line. */
  pilingZs: number[];
  lanterns: PierLantern[];
}

/**
 * Deterministic pier layout shared by the mesh builder and tests.
 * Everything is anchored to shoreDistance/shoreSize so ?tune scaling works.
 */
export function pierLayout(shoreDistance: number, shoreSize: number): PierSpec {
  const sz = Math.max(0.2, shoreSize);
  const z0 = shoreDistance;
  const rng = rngFromSeed("inwave-pier-v1");
  const deckY = 1.5 * sz;
  const deckW = 3.2 * sz;
  const zStart = z0 + 7 * sz;
  const zEnd = z0 - 26 * sz;
  // Piling stations every ~5*sz with a small deterministic jitter, paired
  // beams under the deck edges (mesh builder mirrors them to both sides).
  const pilingZs: number[] = [];
  for (let z = zStart - 2.5 * sz; z > zEnd + 1.5 * sz; z -= (4.6 + rng() * 1.2) * sz) {
    pilingZs.push(z);
  }
  // Two lantern posts: one at the seaward end (brighter anchor light), one
  // mid-pier (dimmer). Warm tones between the shore window amber and the
  // soft warm end, never clipped.
  const warm = (base: number, tint: number): Rgb => {
    const m = mixRgb(LANDMARK_BASE.window, WINDOW_WARM_SOFT, tint);
    return [m[0] * base, m[1] * base, m[2] * base];
  };
  return {
    x: PIER_CENTRE_X,
    deckY,
    deckW,
    zStart,
    zEnd,
    pilingZs,
    lanterns: [
      { x: PIER_CENTRE_X - deckW * 0.5, y: deckY + 1.55 * sz, z: zEnd + 2.2 * sz, color: warm(0.85, 0.3) },
      { x: PIER_CENTRE_X + deckW * 0.5, y: deckY + 1.45 * sz, z: z0 - 9 * sz, color: warm(0.55, 0.55) },
    ],
  };
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / Math.max(1e-6, b - a));
  return t * t * (3 - 2 * t);
}

/** Night strength 0..1 used for landmark window / lighthouse lights. */
export function landmarkNight(palette: Palette): number {
  return smoothstep(0.25, 0.85, palette.starAlpha);
}

/** 0 by night, 1 under a low sun: drives dusk haze and warm scatter. */
function lowSunFactor(palette: Palette): number {
  const day = smoothstep(-0.2, 0.02, palette.sunElevation);
  return day * (1 - smoothstep(0.05, 0.6, palette.sunElevation));
}

/** Near layers keep their clarity from here inward. */
const HAZE_FULL_DISTANCE = 170;
/** The haze ramp now spans the whole coast: island, headland and horizon all
 * sit at gradually different depths instead of sharing one flat ghost blend. */
const HAZE_FULL_RANGE = 520;

/**
 * Haze blend 0..1: grows with distance on a gentle long ramp so every layer
 * (sand, palms, hotels, land band, island, headland) keeps a readable
 * silhouette instead of dissolving into one pale ghost band, weakens at night
 * so the dark coast holds its edge, and thickens hard under a low sun so the
 * coast still melts into the warm dusk horizon.
 */
export function landmarkHazeAmount(distance: number, palette: Palette, hazeStrength: number): number {
  const night = landmarkNight(palette);
  const lowSun = lowSunFactor(palette);
  // Smooth (not linear) distance ramp: near layers keep their clarity and the
  // far coast eases into the haze without a visible knee at the band edge.
  const t = clamp01((distance - HAZE_FULL_DISTANCE) / HAZE_FULL_RANGE);
  const distFactor = t * t * (3 - 2 * t);
  // Strong low-sun boost: dusk must still swallow the coast (warm dissolve),
  // while the gentler day ramp keeps the same silhouettes readable.
  const duskBoost = 1 + 2.2 * lowSun;
  return Math.min(0.9, clamp01(hazeStrength * (0.35 + 0.42 * distFactor) * (1 - 0.68 * night) * duskBoost));
}

/** Flat silhouette colour blended toward the horizon/sky colour by distance and time of day. */
export function landmarkColor(
  base: Rgb,
  distance: number,
  palette: Palette,
  hazeStrength: number,
  nightTone: Rgb = LANDMARK_BASE.night,
): Rgb {
  const night = landmarkNight(palette);
  const haze = landmarkHazeAmount(distance, palette, hazeStrength);
  const nb = nightTone;
  const r = base[0] + (nb[0] - base[0]) * night;
  const g = base[1] + (nb[1] - base[1]) * night;
  const b = base[2] + (nb[2] - base[2]) * night;
  const sky = palette.skyHorizon;
  let out = [
    r + (sky[0] - r) * haze,
    g + (sky[1] - g) * haze,
    b + (sky[2] - b) * haze,
  ] as Rgb;
  // Warm forward scatter under a low sun: distant silhouettes pick up a
  // whisper of the sun colour beyond the plain sky blend, adding depth.
  // Smoothed with the same ramp as the haze so the two effects breathe together.
  const wt = clamp01((distance - HAZE_FULL_DISTANCE) / 420);
  const warm = lowSunFactor(palette) * wt * wt * (3 - 2 * wt) * 0.16;
  if (warm > 0) {
    const glitter = palette.glitter;
    out = [
      out[0] + (glitter[0] - out[0]) * warm,
      out[1] + (glitter[1] - out[1]) * warm,
      out[2] + (glitter[2] - out[2]) * warm,
    ];
  }
  return out;
}
