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
  // Exposed rock of the lighthouse headland: a dark warm stone that stays
  // clearly darker than the island's green mass, so the point reads as rock
  // and the white tower on it keeps its contrast.
  rock: [0.115, 0.105, 0.09] as Rgb,
  // Warm off-white tower paint: brighter and warmer than the noon sky, so the
  // silhouette never dissolves into a pale horizon.
  lighthouse: [0.84, 0.80, 0.71] as Rgb,
  // Dark slate gallery deck / lantern room / roof: a lighthouse is a lantern
  // in a dark cap on a white tower, not one white stick.
  lighthouseCap: [0.27, 0.31, 0.33] as Rgb,
  // Weathered timber pier: dark grey-brown wood, slightly warmer than the
  // headland rock, so it reads as a built structure on the water at dusk.
  pier: [0.30, 0.25, 0.20] as Rgb,
  night: [0.006, 0.012, 0.020] as Rgb,
  // Night tones of the lighthouse headland and tower. The rock keeps a
  // slightly lighter mass than the island so the point still separates from
  // the ridge behind it, and the white tower keeps a moonlit tone so it
  // reads as a structure against the night sky instead of a floating dot.
  nightRock: [0.020, 0.026, 0.032] as Rgb,
  nightLighthouse: [0.026, 0.032, 0.040] as Rgb,
  // Night silhouette tones: the land band further back is hazier/lighter,
  // while nearer hotel and palm shapes stay darker so they read against it.
  nightLand: [0.012, 0.024, 0.038] as Rgb,
  nightBuilding: [0.0025, 0.005, 0.008] as Rgb,
  nightPalm: [0.002, 0.004, 0.007] as Rgb,
  window: [1.0, 0.52, 0.18] as Rgb,
} as const;

/** Soft warm end of the night-light colour range (the amber end is LANDMARK_BASE.window). */
export const WINDOW_WARM_SOFT: Rgb = [1.0, 0.82, 0.54];
/** Single pale-gold lighthouse lantern, distinct from the shore's scattered amber windows.
 * Warmer and dimmer than before (luminance ~0.72): reads as a lit lamp behind
 * glass in a dark lantern room, never a blown white dot. */
export const LIGHTHOUSE_BEACON_COLOR: Rgb = [1.0, 0.68, 0.24];

/**
 * Restrained halo of the lighthouse lamp at night, in post-stretch world
 * metres. Two soft radial quads centred on the lantern pane — a small warm
 * core and a faint outer bloom — additive and capped well below the pane
 * brightness, so the lamp blooms gently into the night haze like light
 * scattering in moist sea air, never a searchlight beam.
 */
export const LH_BEACON_HALO = {
  core: { w: 4.6, h: 3.8, strength: 0.6 },
  bloom: { w: 9.0, h: 7.0, strength: 0.3 },
  maxOpacity: 0.34,
} as const;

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

// --- Island ridge + lighthouse ----------------------------------------------
// Pure layout shared by the mesh builder and tests (same pattern as pierLayout).

/** Main island ridge crest profile, bottom-up stations across the ridge width. */
export const ISLAND_PROFILE = [
  0.05, 0.16, 0.34, 0.55, 0.74, 0.88, 0.97, 1.0, 0.92, 0.78, 0.6, 0.42, 0.26, 0.12, 0.04,
] as const;

/** Main island ridge slope geometry in island-size (sz) units, as built by buildIsland. */
export const ISLAND_RIDGE = { frontZFactor: 15, backZFactor: -18, baseY: -4 } as const;

/** Crest height (island-local y, before the scene's island group stretch) at u ∈ [-0.5, 0.5] of the main ridge width. */
export function islandCrestHeight(u: number, islandSize: number): number {
  const n = ISLAND_PROFILE.length;
  const t = Math.min(1, Math.max(0, u + 0.5)) * (n - 1);
  const i = Math.min(n - 2, Math.floor(t));
  const f = t - i;
  const h = ISLAND_PROFILE[i]! + (ISLAND_PROFILE[i + 1]! - ISLAND_PROFILE[i]!) * f;
  return h * 11 * islandSize;
}

// scene.ts stretches the island group by ISLAND_READABILITY_SCALE (1.4, 3.4, 1.4)
// so the low ridge clears the swell and reads on the horizon. Under that
// stretch the old tower became a 2.27 m wide, 23 m tall white needle emerging
// bare from the cone tip — the "white stick hovering above the water" FAIL.
// The lighthouse assembly is therefore specified in post-stretch WORLD metres
// (what the player actually sees) and converted back to island-local units
// here. Keep LH_SCALE in sync with ISLAND_READABILITY_SCALE in scene.ts —
// enforced by test/landmarks.test.mjs.
export const LH_SCALE = { x: 1.4, y: 3.4, z: 1.4 } as const;

export interface LighthouseBox {
  /** Island-local centre/base (box base at y = cy) and size; world = local * LH_SCALE. */
  cx: number;
  cy: number;
  cz: number;
  w: number;
  h: number;
  d: number;
}

/** A headland rim vertex in world metres relative to the platform centre. */
export interface HeadlandVertex {
  x: number;
  y: number;
  z: number;
}

export interface HeadlandSpec {
  /** Island-local centre of the headland platform. */
  cx: number;
  cz: number;
  /** Flat platform top (world metres) and the depth it grows from below the water. */
  topY: number;
  baseY: number;
  /** Island-local y of the summit (the platform's high point). */
  centerY: number;
  /** Platform rim (top edge), the broken mid ring and the underwater base ring. */
  rim: HeadlandVertex[];
  mid: HeadlandVertex[];
  base: HeadlandVertex[];
  /** Boulders strewn on the platform and its flanks (island-local boxes). */
  boulders: LighthouseBox[];
  /** Flat stone terrace the tower stands on (island-local box). */
  terrace: LighthouseBox;
}

export interface LighthouseSpec {
  /** Island-local position of the lighthouse centre. */
  lx: number;
  lz: number;
  /** The rocky headland the lighthouse stands on (never a floating tower). */
  headland: HeadlandSpec;
  /** White tower sections, bottom-up; the base sits exactly on the terrace. */
  body: LighthouseBox[];
  /** Dark gallery deck and lantern room, bottom-up. */
  cap: LighthouseBox[];
  /** Dark hip roof over the lantern room (square base, apex at the centre). */
  roof: LighthouseBox;
  /** Keeper's cottage: whitewashed walls and a dark roof. */
  cottage: { box: LighthouseBox; roof: LighthouseBox };
  /** Warm lantern pane on the seaward (+z) face of the lantern room. */
  beacon: { x: number; y: number; z: number; w: number; h: number };
  /** Warm cottage window on the seaward face. */
  window: { x: number; y: number; z: number; w: number; h: number };
  /** Post-stretch world metres (player-visible) for tests and reports. */
  world: {
    platformTopY: number;
    platformBaseY: number;
    platformRx: number;
    platformRz: number;
    baseRx: number;
    baseRz: number;
    buriedBelowSea: number;
    towerBaseY: number;
    towerTopY: number;
    baseW: number;
    topW: number;
    totalH: number;
    galleryW: number;
    lanternW: number;
    lanternH: number;
    roofH: number;
    cottageW: number;
    cottageH: number;
  };
}

/** Where the headland sits along the island ridge (fraction of the ridge width). */
export const LH_HEADLAND_U = -0.62;
/** Summit height of the headland and the depth it grows from below the sea (world m). */
export const LH_PLATFORM_TOP_Y = 15;
export const LH_PLATFORM_BASE_Y = -9;
/** Summit plan radius along / across the ridge axis (world m). */
export const LH_PLATFORM_R = { x: 24, z: 10 } as const;
/** Underwater base ring radius (world m) — the flanks fall away to here. */
export const LH_PLATFORM_BASE_R = { x: 54, z: 28 } as const;
/** White tower proportions (world m): base width, top width and segment heights. */
export const LH_TOWER = {
  segments: [
    { h: 5.0, w: 5.2 },
    { h: 4.0, w: 4.3 },
    { h: 3.5, w: 3.5 },
  ],
  gallery: { h: 0.7, w: 6.0 },
  lantern: { h: 2.2, w: 3.4 },
  roof: { h: 1.6, w: 4.4 },
} as const;

/**
 * "Lighthouse Point": the island's west end carries a broad wave-cut rock
 * platform 14 m above the water, and the lighthouse grows out of it — the
 * island's ridge dives into the platform's east edge, so tower, rock and
 * island are one landform. Every size is given in post-stretch world metres:
 * a 5.2 m white tower on a 15 m rock, tall enough to read at 390 m and small
 * enough to read as a building rather than a needle.
 */
export function lighthouseLayout(islandSize: number): LighthouseSpec {
  const sz = Math.max(0.2, islandSize);
  const W = 86 * sz;
  const wx = (m: number): number => m / LH_SCALE.x;
  const wy = (m: number): number => m / LH_SCALE.y;
  const lx = LH_HEADLAND_U * W;
  const lz = 0;

  // Headland rim: an irregular polygon around a high summit, flanks broken by
  // a mid ring and finishing on an underwater base ring. Deterministic so the
  // mesh builder and the tests always agree.
  const rng = rngFromSeed("inwave-lighthouse-headland-v1");
  const sides = 11;
  const rim: HeadlandVertex[] = [];
  const mid: HeadlandVertex[] = [];
  const base: HeadlandVertex[] = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2 + 0.21;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const jx = 1 + range(rng, -0.16, 0.16);
    const jz = 1 + range(rng, -0.2, 0.2);
    // The rim is not a ruled line: it breaks down unevenly from the summit,
    // so the headland reads as a rocky hill and not as a cut slab.
    const rimY = LH_PLATFORM_TOP_Y + range(rng, -7, -3);
    rim.push({ x: wx(cos * LH_PLATFORM_R.x * jx), y: wy(rimY), z: wx(sin * LH_PLATFORM_R.z * jz) });
    const mx = LH_PLATFORM_R.x + (LH_PLATFORM_BASE_R.x - LH_PLATFORM_R.x) * 0.45;
    const mz = LH_PLATFORM_R.z + (LH_PLATFORM_BASE_R.z - LH_PLATFORM_R.z) * 0.45;
    mid.push({
      x: wx(cos * mx * (1 + range(rng, -0.1, 0.1))),
      y: wy(4 + range(rng, -1.6, 1.6)),
      z: wx(sin * mz * (1 + range(rng, -0.1, 0.1))),
    });
    base.push({
      x: wx(cos * LH_PLATFORM_BASE_R.x * (1 + range(rng, -0.14, 0.14))),
      y: wy(LH_PLATFORM_BASE_Y),
      z: wx(sin * LH_PLATFORM_BASE_R.z * (1 + range(rng, -0.16, 0.16))),
    });
  }

  // Boulders strewn over the platform and its upper flanks: they break the
  // flat top and the clean trapezoid silhouette of the headland.
  const boulders: LighthouseBox[] = [];
  for (let i = 0; i < 9; i++) {
    const a = range(rng, 0, Math.PI * 2);
    const r = range(rng, 0.35, 0.95);
    const bx = wx(Math.cos(a) * LH_PLATFORM_R.x * r);
    const bz = wx(Math.sin(a) * LH_PLATFORM_R.z * r);
    const bw = wx(range(rng, 1.6, 4.2));
    const bh = wy(range(rng, 1.0, 2.6));
    // Sit the boulder on the platform: its base is buried a little so it can
    // never hover over the rock.
    boulders.push({
      cx: lx + bx,
      cy: wy(LH_PLATFORM_TOP_Y + range(rng, -3.4, -1.6)) - bh * 0.35,
      cz: lz + bz,
      w: bw,
      h: bh,
      d: bw * range(rng, 0.7, 1.2),
    });
  }

  // Flat stone terrace: its top is just above the platform's top, its body is
  // buried in the rock, so the tower always grows out of something solid.
  const terrace: LighthouseBox = {
    cx: lx,
    cy: wy(LH_PLATFORM_TOP_Y + 0.4) - wy(3.9),
    cz: lz,
    w: wx(15),
    h: wy(3.9),
    d: wx(9.5),
  };

  // White tower: three tapered sections standing on the terrace.
  let y = wy(LH_PLATFORM_TOP_Y + 0.4);
  const seg = (hWorld: number, wWorld: number): LighthouseBox => {
    const box: LighthouseBox = { cx: lx, cy: y, cz: lz, w: wx(wWorld), h: wy(hWorld), d: wx(wWorld) };
    y += wy(hWorld);
    return box;
  };
  const body = LH_TOWER.segments.map((s) => seg(s.h, s.w));
  const cap = [seg(LH_TOWER.gallery.h, LH_TOWER.gallery.w), seg(LH_TOWER.lantern.h, LH_TOWER.lantern.w)];
  const roof = seg(LH_TOWER.roof.h, LH_TOWER.roof.w);

  // Warm lantern pane centred on the lantern room's seaward (+z) face.
  const lantern = cap[1]!;
  const beacon = {
    x: lx,
    y: lantern.cy + wy(LH_TOWER.lantern.h * 0.28),
    z: lz + wx(LH_TOWER.lantern.w) / 2 + wx(0.06),
    w: wx(LH_TOWER.lantern.w * 0.78),
    h: wy(LH_TOWER.lantern.h * 0.62),
  };

  // Keeper's cottage a little lower down the platform: it gives the tower a
  // human scale reference, so the tower reads as a building and not a stick.
  const cotX = lx - wx(11);
  const cotZ = lz + wx(5);
  const cottageBox: LighthouseBox = {
    cx: cotX,
    cy: wy(LH_PLATFORM_TOP_Y - 2.6),
    cz: cotZ,
    w: wx(6.5),
    h: wy(3.2),
    d: wx(4.8),
  };
  const cottageRoof: LighthouseBox = {
    cx: cotX,
    cy: cottageBox.cy + cottageBox.h,
    cz: cotZ,
    w: wx(7.3),
    h: wy(1.6),
    d: wx(5.6),
  };
  const window = {
    x: cotX,
    y: cottageBox.cy + wy(1.1),
    z: cotZ + wx(4.8) / 2 + wx(0.06),
    w: wx(1.3),
    h: wy(0.9),
  };

  return {
    lx,
    lz,
    headland: {
      cx: lx,
      cz: lz,
      topY: LH_PLATFORM_TOP_Y,
      baseY: LH_PLATFORM_BASE_Y,
      centerY: wy(LH_PLATFORM_TOP_Y),
      rim,
      mid,
      base,
      boulders,
      terrace,
    },
    body,
    cap,
    roof,
    cottage: { box: cottageBox, roof: cottageRoof },
    beacon,
    window,
    world: {
      platformTopY: LH_PLATFORM_TOP_Y,
      platformBaseY: LH_PLATFORM_BASE_Y,
      platformRx: LH_PLATFORM_R.x,
      platformRz: LH_PLATFORM_R.z,
      baseRx: LH_PLATFORM_BASE_R.x,
      baseRz: LH_PLATFORM_BASE_R.z,
      buriedBelowSea: -LH_PLATFORM_BASE_Y,
      towerBaseY: LH_PLATFORM_TOP_Y + 0.4,
      towerTopY:
        LH_PLATFORM_TOP_Y +
        0.4 +
        LH_TOWER.segments.reduce((s, x) => s + x.h, 0) +
        LH_TOWER.gallery.h +
        LH_TOWER.lantern.h +
        LH_TOWER.roof.h,
      baseW: LH_TOWER.segments[0]!.w,
      topW: LH_TOWER.segments[LH_TOWER.segments.length - 1]!.w,
      totalH: LH_TOWER.segments.reduce((s, x) => s + x.h, 0),
      galleryW: LH_TOWER.gallery.w,
      lanternW: LH_TOWER.lantern.w,
      lanternH: LH_TOWER.lantern.h,
      roofH: LH_TOWER.roof.h,
      cottageW: 6.5,
      cottageH: 3.2,
    },
  };
}


function smoothstep(a: number, b: number, x: number): number {  const t = clamp01((x - a) / Math.max(1e-6, b - a));
  return t * t * (3 - 2 * t);
}

/** Night strength 0..1 used for landmark window / lighthouse lights. */
export function landmarkNight(palette: Palette): number {
  return smoothstep(0.25, 0.85, palette.starAlpha);
}

/**
 * Lamp ramp 0..1 for the lighthouse lantern and the pier lanterns: 0 under a
 * daytime sun, lit as the sun drops through the horizon, 1 through the night.
 * Real coastal lamps are lit at dusk — earlier than the shore windows, which
 * wait for full dark (landmarkNight) — so the point keeps its living-place
 * reading through the evening and the lights come on in a believable order.
 */
export function beaconIntensity(palette: Palette): number {
  return 1 - smoothstep(-0.10, 0.06, palette.sunElevation);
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
