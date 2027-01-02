// Distant landmark geometry: merged low-poly flat-colour silhouettes with
// atmospheric haze (blended toward the sky horizon colour each frame) and
// tiny warm window / lighthouse lights at night. World-fixed: the group sits
// at the world origin (never parented to the camera or sky), so turning and
// moving changes bearings and parallax naturally. Negligible draw cost.

import * as THREE from "three";
import type { Params } from "./params.ts";
import type { Palette, Rgb } from "./time-color.ts";
import {
  ISLAND_PROFILE,
  ISLAND_RIDGE,
  LANDMARK_BASE,
  LH_BEACON_HALO,
  LH_SCALE,
  LIGHTHOUSE_BEACON_COLOR,
  beaconIntensity,
  landmarkColor,
  landmarkNight,
  landmarkPlacements,
  lighthouseLayout,
  pierLayout,
  shoreBuildingLayout,
  shoreNightLights,
  type HeadlandSpec,
  type HeadlandVertex,
  type PierSpec,
} from "./landmarks.ts";
import { range, rngFromSeed } from "./rng.ts";

type Vec3 = [number, number, number];

function sm(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

class Builder {
  private pos: number[] = [];
  private col: number[] = [];

  tri(a: Vec3, b: Vec3, c: Vec3, color?: Rgb): void {
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    if (color) {
      for (let i = 0; i < 3; i++) this.col.push(color[0], color[1], color[2]);
    }
  }

  /** Triangle with per-vertex colours (shading inside one flat material). */
  triV(a: Vec3, b: Vec3, c: Vec3, ca: Rgb, cb: Rgb, cc: Rgb): void {
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    this.col.push(ca[0], ca[1], ca[2], cb[0], cb[1], cb[2], cc[0], cc[1], cc[2]);
  }

  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, color?: Rgb): void {
    this.tri(a, b, c, color);
    this.tri(a, c, d, color);
  }

  /** Quad with per-vertex colours at the four corners. */
  quadV(a: Vec3, b: Vec3, c: Vec3, d: Vec3, ca: Rgb, cb: Rgb, cc: Rgb, cd: Rgb): void {
    this.triV(a, b, c, ca, cb, cc);
    this.triV(a, c, d, ca, cc, cd);
  }

  /** Axis-aligned box with its base at y = cy. */
  box(cx: number, cy: number, cz: number, w: number, h: number, d: number, color?: Rgb): void {
    const x0 = cx - w / 2;
    const x1 = cx + w / 2;
    const y0 = cy;
    const y1 = cy + h;
    const z0 = cz - d / 2;
    const z1 = cz + d / 2;
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], color); // front (-z)
    this.quad([x1, y0, z1], [x0, y0, z1], [x0, y1, z1], [x1, y1, z1], color); // back
    this.quad([x0, y0, z1], [x0, y0, z0], [x0, y1, z0], [x0, y1, z1], color); // left
    this.quad([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], color); // right
    this.quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], color); // top
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    if (this.col.length === this.pos.length) {
      geometry.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    }
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/** Low-poly ridge: crest polyline at z=0, slopes down to front/back bases. */
function addRidge(
  b: Builder,
  xs: readonly number[],
  hs: readonly number[],
  frontZ: number,
  backZ: number,
  baseY: number,
): void {
  for (let i = 0; i < xs.length - 1; i++) {
    const x0 = xs[i]!;
    const x1 = xs[i + 1]!;
    const h0 = hs[i]!;
    const h1 = hs[i + 1]!;
    b.quad([x0, baseY, frontZ], [x1, baseY, frontZ], [x1, h1, 0], [x0, h0, 0]);
    b.quad([x0, h0, 0], [x1, h1, 0], [x1, baseY, backZ], [x0, baseY, backZ]);
  }
}

function ridgeStations(width: number, heights: readonly number[], scaleY: number): { xs: number[]; hs: number[] } {
  const n = heights.length;
  const xs: number[] = [];
  const hs: number[] = [];
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1) - 0.5;
    xs.push(u * width);
    hs.push(heights[i]! * scaleY);
  }
  return { xs, hs };
}

function addRidgeProfile(
  b: Builder,
  width: number,
  heights: readonly number[],
  scaleY: number,
  frontZ: number,
  backZ: number,
  baseY: number,
  offsetX = 0,
): void {
  const { xs, hs } = ridgeStations(width, heights, scaleY);
  const shifted = xs.map((x) => x + offsetX);
  addRidge(b, shifted, hs, frontZ, backZ, baseY);
}

const HEADLAND_PROFILE = [
  0.03, 0.07, 0.14, 0.34, 0.74, 0.95, 1.0, 0.97, 0.88, 0.72, 0.5, 0.3, 0.16, 0.07, 0.02,
] as const;

/**
 * Wet-rock vertex tint for the lighthouse headland: the flanks darken toward
 * the waterline (spray-soaked stone) and ease to the dry platform tone above,
 * with a faint angular banding so the rock reads as stone rather than
 * cardboard. The tints multiply the animated material colour, so the shading
 * holds at noon, dusk and night and visually bolts the rock into the sea.
 */
function rockVertexTint(v: HeadlandVertex): Rgb {
  const yWorld = v.y * LH_SCALE.y;
  const dry = sm(2.2, 6.5, yWorld);
  const band = 0.94 + 0.06 * Math.sin(Math.atan2(v.z, v.x) * 3.1 + yWorld * 0.6);
  const t = Math.min(1, (0.58 + 0.42 * dry) * band);
  return [t, t, Math.min(1, t * 1.04)];
}

/**
 * Procedural radial falloff for the beacon halo (no external assets: a 64x64
 * RGBA grid generated at startup). Alpha is a smooth ramp from full at the
 * centre to zero at the rim, so the additive quads read as one soft bloom.
 */
function makeHaloTexture(size = 64): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const half = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot((x - half) / half, (y - half) / half);
      const t = Math.max(0, 1 - d);
      const a = t * t * (3 - 2 * t);
      const i = (y * size + x) * 4;
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = Math.round(a * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

/**
 * Rock headland: a flat wave-cut top, a broken mid ring and an underwater
 * base ring, so the platform reads as a rock that grows out of the sea and
 * carries the lighthouse instead of a slab floating over the water.
 */
function buildLighthouseRock(spec: HeadlandSpec): THREE.BufferGeometry {
  const b = new Builder();
  const n = spec.rim.length;
  const cx = spec.cx;
  const cz = spec.cz;
  const at = (v: HeadlandVertex): Vec3 => [cx + v.x, v.y, cz + v.z];
  // Per-vertex wet/dry tints: the summit stays dry, the flanks darken toward
  // the waterline and the underwater base is the darkest band of all, so the
  // mass visibly grows out of the sea instead of touching it at one line.
  const centreTint = rockVertexTint({ x: 0, y: spec.centerY, z: 0 });
  const rimT = spec.rim.map(rockVertexTint);
  const midT = spec.mid.map(rockVertexTint);
  const baseT = spec.base.map(rockVertexTint);
  // Flat summit: a fan from the high centre out to the irregular, lower rim.
  const centre: Vec3 = [cx, spec.centerY, cz];
  for (let i = 0; i < n; i++) {
    b.triV(centre, at(spec.rim[i]!), at(spec.rim[(i + 1) % n]!), centreTint, rimT[i]!, rimT[(i + 1) % n]!);
  }
  // Flanks: rim -> mid -> base ring.
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    b.quadV(at(spec.rim[i]!), at(spec.rim[j]!), at(spec.mid[j]!), at(spec.mid[i]!), rimT[i]!, rimT[j]!, midT[j]!, midT[i]!);
    b.quadV(at(spec.mid[i]!), at(spec.mid[j]!), at(spec.base[j]!), at(spec.base[i]!), midT[i]!, midT[j]!, baseT[j]!, baseT[i]!);
  }
  return b.build();
}

/** Four-sided pyramid (hip roof) with a square base at y = cy and an apex above it. */
function addPyramid(
  b: Builder,
  cx: number,
  cy: number,
  cz: number,
  w: number,
  h: number,
  d: number,
  color?: Rgb,
): void {
  const x0 = cx - w / 2;
  const x1 = cx + w / 2;
  const z0 = cz - d / 2;
  const z1 = cz + d / 2;
  const apex: Vec3 = [cx, cy + h, cz];
  b.tri([x0, cy, z0], [x1, cy, z0], apex, color);
  b.tri([x1, cy, z1], [x0, cy, z1], apex, color);
  b.tri([x0, cy, z1], [x0, cy, z0], apex, color);
  b.tri([x1, cy, z0], [x1, cy, z1], apex, color);
}

interface Built {
  root: THREE.Group;
  dispose(): void;
}

/** Per-building tint for the shared flat hotel material (multiplies the palette colour). */
function buildingTint(tone: number, warm: number): Rgb {
  return [tone * (1 + 0.05 * warm), tone * (1 + 0.012 * warm), tone * (1 - 0.06 * warm)];
}

/** Gentle wobble of the waterline so the beach edge never reads as a ruled line. */
function shoreEdgeWobble(x: number, sz: number): number {
  return (0.55 * Math.sin(x * 0.021 + 0.7) + 0.35 * Math.sin(x * 0.052 + 2.1)) * 1.4 * sz;
}

function buildShore(shoreDistance: number, shoreSize: number, lightsOut: Builder, lampsOut: Builder): THREE.Group {
  const sz = Math.max(0.2, shoreSize);
  const z0 = shoreDistance;
  const xMin = -340;
  const xMax = 340;
  const segs = 34;

  // Pale sand strip: gentle slope from the waterline up to the back of the
  // beach. Two bands give it depth: a darker damp strip at the waterline that
  // ties the beach into the sea, and dry sand above with a soft tone drift.
  const sandBackZ = z0 + 9 * sz;
  const sandBackY = 1.35 * sz;
  const sandY = (frontZ: number, z: number): number =>
    -1 + ((z - frontZ) / (sandBackZ - frontZ)) * (sandBackY + 1);
  const wetTone: Rgb = [0.66, 0.69, 0.75];
  const sand = new Builder();
  for (let i = 0; i < segs; i++) {
    const xa = xMin + ((xMax - xMin) * i) / segs;
    const xb = xMin + ((xMax - xMin) * (i + 1)) / segs;
    const za = z0 + shoreEdgeWobble(xa, sz);
    const zb = z0 + shoreEdgeWobble(xb, sz);
    const wetZa = za + 2.4 * sz;
    const wetZb = zb + 2.4 * sz;
    // Thin brighter foam-edge line along the top of the wet band: the residue
    // of the last breaker, so the beach edge reads as surf washing in rather
    // than a hard colour step between sea and sand.
    const foamZa = wetZa - 0.8 * sz;
    const foamZb = wetZb - 0.8 * sz;
    const foam = 1.12 + 0.05 * Math.sin(xa * 0.05 + 1.7);
    const foamTone: Rgb = [foam + 0.04, foam + 0.02, foam - 0.06];
    sand.quad([xa, -1, za], [xb, -1, zb], [xb, sandY(zb, foamZb), foamZb], [xa, sandY(za, foamZa), foamZa], wetTone);
    sand.quad(
      [xa, sandY(za, foamZa), foamZa],
      [xb, sandY(zb, foamZb), foamZb],
      [xb, sandY(zb, wetZb), wetZb],
      [xa, sandY(za, wetZa), wetZa],
      foamTone,
    );
    const m = 0.97 + 0.05 * Math.sin(xa * 0.013 + 1.3) + 0.03 * Math.sin(xa * 0.041);
    const w = Math.sin(xa * 0.007 + 0.5);
    const dry: Rgb = [m * (1 + 0.025 * w), m, m * (1 - 0.025 * w)];
    sand.quad([xa, sandY(za, wetZa), wetZa], [xb, sandY(zb, wetZb), wetZb], [xb, sandBackY, sandBackZ], [xa, sandBackY, sandBackZ], dry);
  }

  // Low coastal land band behind the sand, with a soft deterministic skyline.
  // Per-segment vertex tint gives the band a gentle long-wavelength tone
  // drift so it never reads as one flat painted strip.
  const land = new Builder();
  const landCrestZ = z0 + 19 * sz;
  const landBackZ = z0 + 58 * sz;
  const landTop = (x: number): number =>
    (2.35 + 0.34 * Math.sin(x * 0.037 + 1.1) + 0.2 * Math.sin(x * 0.091 + 0.3) + 0.1 * Math.sin(x * 0.17)) * sz;
  const landTone = (x: number): Rgb => {
    const t = 0.96 + 0.045 * Math.sin(x * 0.019 + 0.8) + 0.03 * Math.sin(x * 0.053 + 2.4);
    const w = Math.sin(x * 0.006 + 1.9);
    return [t * (1 + 0.02 * w), t, t * (1 - 0.02 * w)];
  };
  for (let i = 0; i < segs; i++) {
    const xa = xMin + ((xMax - xMin) * i) / segs;
    const xb = xMin + ((xMax - xMin) * (i + 1)) / segs;
    const ha = landTop(xa);
    const hb = landTop(xb);
    const tone = landTone((xa + xb) / 2);
    land.quad([xa, sandBackY, sandBackZ], [xb, sandBackY, sandBackZ], [xb, hb, landCrestZ], [xa, ha, landCrestZ], tone);
    land.quad([xa, ha, landCrestZ], [xb, hb, landCrestZ], [xb, hb, landBackZ], [xa, ha, landBackZ], tone);
    land.quad([xa, ha, landBackZ], [xb, hb, landBackZ], [xb, -2, landBackZ], [xa, -2, landBackZ], tone);
  }

  // Small indistinct hotel / resort blocks in two side clusters; the middle
  // of the shoreline stays open so the centre horizon is clean. Each block
  // carries its own subtle tone, and taller blocks read as hotels through a
  // stepped setback storey, rooftop deck or antenna mast instead of a box.
  const buildings = new Builder();
  for (const b of shoreBuildingLayout(shoreDistance, shoreSize)) {
    const tint = buildingTint(b.tone, b.warm);
    if (b.tier) {
      const mainH = b.h * 0.72;
      buildings.box(b.x, b.baseY, b.z, b.w, mainH, b.d, tint);
      buildings.box(b.x, b.baseY + mainH, b.z, b.w * 0.62, b.h * 0.36, b.d * 0.62, tint);
    } else {
      buildings.box(b.x, b.baseY, b.z, b.w, b.h, b.d, tint);
    }
    if (!b.tier && b.deck) {
      buildings.box(b.x, b.baseY + b.h, b.z, b.w * 0.4, 0.6 * sz, b.d * 0.45, tint);
    }
    if (b.mast) {
      buildings.box(b.x, b.baseY + b.h, b.z, 0.12 * sz, 1.5 * sz, 0.12 * sz, tint);
    }
  }
  // Sparse, varied warm windows on the viewer-facing side, only lit at night.
  for (const light of shoreNightLights(shoreDistance, shoreSize)) {
    lightsOut.quad(
      [light.x - light.w / 2, light.y, light.z],
      [light.x + light.w / 2, light.y, light.z],
      [light.x + light.w / 2, light.y + light.h, light.z],
      [light.x - light.w / 2, light.y + light.h, light.z],
      light.color,
    );
  }

  // Palm silhouettes along the beach: slim curved trunks with arced fronds.
  const palms = new Builder();
  const addPalm = (px: number, pz: number, baseY: number, h: number, prng: () => number): void => {
    const lean = (prng() * 2 - 1) * 0.9 * sz;
    const leanZ = (prng() * 2 - 1) * 0.5 * sz;
    const sway = (prng() * 2 - 1) * 0.3 * sz;
    const tw0 = 0.26 * sz;
    // Three chained trunk segments with an accelerating lean.
    let cx = px;
    let cz = pz;
    let cy = baseY;
    let half = tw0;
    const N = 3;
    for (let i = 1; i <= N; i++) {
      const t = i / N;
      const nx = px + lean * t * t + sway * t;
      const nz = pz + leanZ * t * t;
      const ny = baseY + h * t;
      const nh = tw0 * (1 - 0.55 * t);
      palms.quad([cx - half, cy, cz], [cx + half, cy, cz], [nx + nh, ny, nz], [nx - nh, ny, nz]);
      palms.quad([cx, cy, cz - half], [cx, cy, cz + half], [nx, ny, nz + nh], [nx, ny, nz - nh]);
      cx = nx;
      cz = nz;
      cy = ny;
      half = nh;
    }
    const topX = cx;
    const topY = cy;
    const topZ = cz;
    // Coconut cluster under the crown.
    const cr = 0.17 * sz;
    palms.quad([topX - cr, topY - cr, topZ], [topX + cr, topY - cr, topZ], [topX + cr, topY + cr, topZ], [topX - cr, topY + cr, topZ]);
    palms.quad([topX, topY - cr, topZ - cr], [topX, topY - cr, topZ + cr], [topX, topY + cr, topZ + cr], [topX, topY + cr, topZ - cr]);
    // Crown fronds: inner half rises, outer half droops into an arc.
    const fronds = 7;
    for (let f = 0; f < fronds; f++) {
      const ang = (f / fronds) * Math.PI * 2 + 0.35 + prng() * 0.3;
      const len = (1.7 + prng() * 0.7) * sz;
      const dx = Math.cos(ang);
      const dz = Math.sin(ang);
      const rise = (0.3 + 0.25 * Math.abs(dx)) * len;
      const droop = (0.55 + 0.35 * Math.abs(dx)) * len;
      const midX = topX + dx * len * 0.55;
      const midZ = topZ + dz * len * 0.55;
      const midY = topY + rise * 0.55;
      const tipX = topX + dx * len;
      const tipZ = topZ + dz * len * 0.55;
      const tipY = topY + rise - droop;
      const px = -dz * 0.22 * sz;
      const pz = dx * 0.14 * sz;
      palms.tri([topX - px, topY, topZ - pz], [topX + px, topY, topZ + pz], [midX, midY, midZ]);
      palms.tri([midX - px, midY, midZ - pz], [midX + px, midY, midZ + pz], [tipX, tipY, tipZ]);
    }
  };
  const prng = rngFromSeed("inwave-shore-palms-v1");
  // Main line beside the two clusters.
  const palmX = [-166, -149, -135, -118, -102, -84, 82, 100, 116, 133, 150, 166];
  for (const pxBase of palmX) {
    const px = pxBase + (prng() * 2 - 1) * 3.5 * sz;
    const pz = z0 + (9.5 + prng() * 5) * sz;
    addPalm(px, pz, 1.1 * sz, (4.4 + prng() * 1.6) * sz, prng);
    if (prng() < 0.6) {
      addPalm(px + (1.4 + prng() * 1.4) * sz * (prng() < 0.5 ? -1 : 1), pz + (1 + prng()) * sz, 1.05 * sz, (3.6 + prng() * 1.2) * sz, prng);
    }
  }
  // A few singles down on the open sand near the water's edge.
  for (const bx of [-150, -96, 88, 148]) {
    const px = bx + (prng() * 2 - 1) * 4 * sz;
    const pz = z0 + (4.5 + prng() * 3.5) * sz;
    addPalm(px, pz, 0.85 * sz, (3.6 + prng() * 1.0) * sz, prng);
  }
  // Sparse smaller row behind the buildings (reads as further inland).
  for (const bx of [-160, -118, 106, 158]) {
    const px = bx + (prng() * 2 - 1) * 4 * sz;
    const pz = z0 + (24 + prng() * 6) * sz;
    addPalm(px, pz, 1.2 * sz, (3.2 + prng() * 1.0) * sz, prng);
  }

  const group = new THREE.Group();
  const add = (builder: Builder, material: THREE.Material): void => {
    const mesh = new THREE.Mesh(builder.build(), material);
    mesh.frustumCulled = false;
    group.add(mesh);
  };
  add(sand, materials.sand);
  add(land, materials.land);
  add(buildings, materials.building);
  add(palms, materials.palm);
  // Timber pier on the right side of the shore: a focal silhouette running
  // out over the water, with warm lanterns at night.
  group.add(buildPier(pierLayout(shoreDistance, shoreSize), lightsOut, lampsOut));
  return group;
}

/** Timber pier: deck slab, paired pilings to the seabed, lantern posts. */
function buildPier(spec: PierSpec, lightsOut: Builder, lampsOut: Builder): THREE.Group {
  const b = new Builder();
  const len = spec.zStart - spec.zEnd;
  const deckH = 0.45;
  // Deck slab: one long box from the sand out over the water, with a thin
  // darker edge band on the seaward face so the tip reads at distance.
  b.box(spec.x, spec.deckY - deckH, (spec.zStart + spec.zEnd) / 2, spec.deckW, deckH, len);
  // Paired pilings under each station, from deck down to below the surface.
  const pW = 0.42;
  for (const pz of spec.pilingZs) {
    const half = spec.deckW / 2 - pW;
    b.box(spec.x - half, -1.2, pz, pW, spec.deckY + 1.2, pW);
    b.box(spec.x + half, -1.2, pz, pW, spec.deckY + 1.2, pW);
  }
  // Handrail posts along both edges (skip near the lantern stations).
  const postH = 0.9;
  for (const pz of spec.pilingZs) {
    if (spec.lanterns.some((l) => Math.abs(l.z - pz) < 3)) continue;
    const half = spec.deckW / 2 - 0.25;
    b.box(spec.x - half, spec.deckY, pz, 0.16, postH, 0.16);
    b.box(spec.x + half, spec.deckY, pz, 0.16, postH, 0.16);
  }
  // Lantern posts: slim mast up from the deck edge with a small cross arm.
  // The panes go to the lamp channel: like the lighthouse lantern, pier lamps
  // are lit at dusk (beaconIntensity), not only once full night falls.
  for (const l of spec.lanterns) {
    const mastH = l.y - spec.deckY;
    b.box(l.x, spec.deckY, l.z, 0.16, mastH, 0.16);
    // Lantern pane quad into the shared lamp geometry.
    const w = 0.5;
    const h = 0.45;
    lampsOut.quad(
      [l.x - w / 2, l.y - h / 2, l.z - 0.3],
      [l.x + w / 2, l.y - h / 2, l.z - 0.3],
      [l.x + w / 2, l.y + h / 2, l.z - 0.3],
      [l.x - w / 2, l.y + h / 2, l.z - 0.3],
      l.color,
    );
  }
  const mesh = new THREE.Mesh(b.build(), materials.pier);
  mesh.frustumCulled = false;
  const group = new THREE.Group();
  group.add(mesh);
  return group;
}

function buildHeadland(size: number): THREE.Group {
  const sz = Math.max(0.2, size);
  const b = new Builder();
  const W = 150 * sz;
  const H = 26 * sz;
  // Mid bluff between the main crest and the far back ridge: a third layer at
  // its own haze depth, so the mass reads as stepped ridges receding inland.
  const mid = new Builder();
  addRidgeProfile(mid, W * 0.78, HEADLAND_PROFILE, H * 0.7, 34 * sz, -38 * sz, -4, -W * 0.22);
  const midMesh = new THREE.Mesh(mid.build(), materials.headlandMid);
  midMesh.frustumCulled = false;
  // Hazier back ridge behind the mid bluff completes the layered depth.
  const back = new Builder();
  addRidgeProfile(back, W * 0.92, HEADLAND_PROFILE, H * 0.55, 55 * sz, -60 * sz, -4, -W * 0.1);
  const backMesh = new THREE.Mesh(back.build(), materials.headlandBack);
  backMesh.frustumCulled = false;
  addRidgeProfile(b, W, HEADLAND_PROFILE, H, 20 * sz, -24 * sz, -4);
  // Small sea stack off the tip for a readable cliff silhouette.
  addRidgeProfile(b, 22 * sz, [0.1, 0.5, 0.85, 1.0, 0.7, 0.25, 0.05], 5.2 * sz, 8 * sz, -8 * sz, -4, W * 0.56);
  const mesh = new THREE.Mesh(b.build(), materials.headland);
  mesh.frustumCulled = false;
  const group = new THREE.Group();
  group.add(backMesh, midMesh, mesh);
  return group;
}

function buildIsland(size: number, lightsOut: Builder, lampsOut: Builder, glowOut: Builder): THREE.Group {
  const sz = Math.max(0.2, size);
  const b = new Builder();
  const W = 86 * sz;
  const H = 11 * sz;
  // Mid hill layer between the main ridge and the far hill, plus a small
  // offshore rock islet: both sit at their own haze depth, so the island
  // reads as low hills and rocks strung along a reef rather than one mound.
  const mid = new Builder();
  addRidgeProfile(mid, W * 0.6, ISLAND_PROFILE, H * 0.66, 26 * sz, -30 * sz, -4, -W * 0.1);
  const midMesh = new THREE.Mesh(mid.build(), materials.islandMid);
  midMesh.frustumCulled = false;
  // Low hazier hill behind the main ridge, offset to one side.
  const back = new Builder();
  addRidgeProfile(back, W * 0.72, ISLAND_PROFILE, H * 0.5, 45 * sz, -50 * sz, -4, W * 0.18);
  const backMesh = new THREE.Mesh(back.build(), materials.islandBack);
  backMesh.frustumCulled = false;
  addRidgeProfile(b, W, ISLAND_PROFILE, H, ISLAND_RIDGE.frontZFactor * sz, ISLAND_RIDGE.backZFactor * sz, ISLAND_RIDGE.baseY);
  // Low shoulder on the right of the island.
  addRidgeProfile(b, 30 * sz, [0.1, 0.45, 0.8, 1.0, 0.75, 0.4, 0.1], 5 * sz, 7 * sz, -8 * sz, -4, W * 0.34);

  // Lighthouse Point: a rock headland carrying the tower, the keeper's
  // cottage and the lantern. The rock is a wave-cut platform (flat top, broken
  // flanks, an underwater base ring) that the island's ridge dives into, so
  // rock, tower and island are one landform and nothing floats.
  const lh = lighthouseLayout(sz);
  const headlandMesh = new THREE.Mesh(buildLighthouseRock(lh.headland), materials.rock);
  headlandMesh.frustumCulled = false;
  const rock = new Builder();
  // Terrace and boulders carry their own slight stone-to-stone tint (the rock
  // material is vertex-coloured), so the built plinth and the strewn boulders
  // read as separate stones bedded in one rock mass instead of one flat fill.
  const stoneTint = (cx: number, cz: number): Rgb => {
    const t = 0.8 + 0.15 * (Math.sin(cx * 37.7 + cz * 17.3) * 0.5 + 0.5);
    return [t, t, t];
  };
  rock.box(
    lh.headland.terrace.cx,
    lh.headland.terrace.cy,
    lh.headland.terrace.cz,
    lh.headland.terrace.w,
    lh.headland.terrace.h,
    lh.headland.terrace.d,
    stoneTint(lh.headland.terrace.cx, lh.headland.terrace.cz),
  );
  for (const b of lh.headland.boulders) {
    rock.box(b.cx, b.cy, b.cz, b.w, b.h, b.d, stoneTint(b.cx, b.cz));
  }
  const terraceMesh = new THREE.Mesh(rock.build(), materials.rock);
  terraceMesh.frustumCulled = false;
  // White tower and the keeper's cottage share one whitewashed material.
  const white = new Builder();
  for (const s of lh.body) white.box(s.cx, s.cy, s.cz, s.w, s.h, s.d);
  white.box(lh.cottage.box.cx, lh.cottage.box.cy, lh.cottage.box.cz, lh.cottage.box.w, lh.cottage.box.h, lh.cottage.box.d);
  const whiteMesh = new THREE.Mesh(white.build(), materials.lighthouse);
  whiteMesh.frustumCulled = false;
  // Dark gallery deck, lantern room, hip roof and the cottage roof.
  const cap = new Builder();
  for (const s of lh.cap) cap.box(s.cx, s.cy, s.cz, s.w, s.h, s.d);
  addPyramid(cap, lh.roof.cx, lh.roof.cy, lh.roof.cz, lh.roof.w, lh.roof.h, lh.roof.d);
  addPyramid(
    cap,
    lh.cottage.roof.cx,
    lh.cottage.roof.cy,
    lh.cottage.roof.cz,
    lh.cottage.roof.w,
    lh.cottage.roof.h,
    lh.cottage.roof.d,
  );
  const capMesh = new THREE.Mesh(cap.build(), materials.lighthouseCap);
  capMesh.frustumCulled = false;
  // Warm lantern pane (lit from dusk, see beaconIntensity) and the keeper's
  // cottage window (full dark, with the shore windows) are separate channels.
  const bw = lh.beacon.w;
  const bh = lh.beacon.h;
  const bx = lh.beacon.x;
  const by = lh.beacon.y;
  const bz = lh.beacon.z;
  lampsOut.quad(
    [bx - bw / 2, by, bz],
    [bx + bw / 2, by, bz],
    [bx + bw / 2, by + bh, bz],
    [bx - bw / 2, by + bh, bz],
    LIGHTHOUSE_BEACON_COLOR,
  );
  // Restrained night halo: two soft radial quads centred on the lantern pane,
  // additive and capped by LH_BEACON_HALO.maxOpacity, so the lamp blooms
  // gently into the haze without reading as a searchlight beam.
  const paneCentreY = by + bh / 2;
  const haloQuad = (wWorld: number, hWorld: number, strength: number): void => {
    // The halo is specified in post-stretch world metres (like the tower);
    // convert to island-local units so the island group's stretch lands it.
    const hw = wWorld / LH_SCALE.x / 2;
    const hh = hWorld / LH_SCALE.y / 2;
    const z = bz + 0.1 / LH_SCALE.x;
    glowOut.quad(
      [bx - hw, paneCentreY - hh, z],
      [bx + hw, paneCentreY - hh, z],
      [bx + hw, paneCentreY + hh, z],
      [bx - hw, paneCentreY + hh, z],
      [
        LIGHTHOUSE_BEACON_COLOR[0] * strength,
        LIGHTHOUSE_BEACON_COLOR[1] * strength,
        LIGHTHOUSE_BEACON_COLOR[2] * strength,
      ],
    );
  };
  haloQuad(LH_BEACON_HALO.core.w, LH_BEACON_HALO.core.h, LH_BEACON_HALO.core.strength);
  haloQuad(LH_BEACON_HALO.bloom.w, LH_BEACON_HALO.bloom.h, LH_BEACON_HALO.bloom.strength);
  const ww = lh.window.w;
  const wh = lh.window.h;
  const wx0 = lh.window.x;
  const wy0 = lh.window.y;
  const wz0 = lh.window.z;
  lightsOut.quad(
    [wx0 - ww / 2, wy0, wz0],
    [wx0 + ww / 2, wy0, wz0],
    [wx0 + ww / 2, wy0 + wh, wz0],
    [wx0 - ww / 2, wy0 + wh, wz0],
    LIGHTHOUSE_BEACON_COLOR,
  );

  const group = new THREE.Group();
  const island = new THREE.Mesh(b.build(), materials.island);
  island.frustumCulled = false;
  group.add(backMesh, midMesh, island, headlandMesh, terraceMesh, whiteMesh, capMesh);
  return group;
}

const materials = {
  sand: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, vertexColors: true }),
  land: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, vertexColors: true }),
  building: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, vertexColors: true }),
  palm: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  pier: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  headland: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  headlandMid: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  headlandBack: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  island: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  islandMid: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  islandBack: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  rock: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, vertexColors: true }),
  lighthouse: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  lighthouseCap: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  lights: new THREE.MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: THREE.DoubleSide,
  }),
  // Lamps lit at dusk (lighthouse lantern, pier lanterns): one channel so the
  // coast lights come on in a believable order — lamps at sunset, windows at
  // full dark.
  beacon: new THREE.MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: THREE.DoubleSide,
  }),
  // Restrained additive halo around the lighthouse lantern: a procedural
  // radial falloff, opacity capped by LH_BEACON_HALO.maxOpacity, so the lamp
  // blooms into the night haze without becoming a searchlight beam.
  beaconGlow: new THREE.MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    map: makeHaloTexture(),
  }),
};

export { materials as landmarkMaterials };

function setColor(
  material: THREE.MeshBasicMaterial,
  base: Rgb,
  distance: number,
  palette: Palette,
  haze: number,
  nightTone?: Rgb,
): void {
  const c = landmarkColor(base, distance, palette, haze, nightTone);
  material.color.setRGB(c[0], c[1], c[2]);
}

export interface LandmarkField {
  group: THREE.Group;
  update(palette: Palette, params: Params): void;
}

export function createLandmarkField(): LandmarkField {
  const group = new THREE.Group();
  group.name = "landmarks";
  let builtKey = "";
  let shore: THREE.Group | null = null;
  let headland: THREE.Group | null = null;
  let island: THREE.Group | null = null;
  let shoreLights: THREE.Mesh | null = null;
  let islandLights: THREE.Mesh | null = null;
  let shoreLamps: THREE.Mesh | null = null;
  let islandLamps: THREE.Mesh | null = null;
  let islandGlowMesh: THREE.Mesh | null = null;

  const clear = (): void => {
    for (const child of [...group.children]) {
      group.remove(child);
      child.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh) mesh.geometry.dispose();
      });
    }
    shore = null;
    headland = null;
    island = null;
    shoreLights = null;
    islandLights = null;
    shoreLamps = null;
    islandLamps = null;
    islandGlowMesh = null;
  };

  const rebuild = (params: Params): void => {
    clear();
    const p = landmarkPlacements(params);
    const shoreLightBuilder = new Builder();
    const shoreLampBuilder = new Builder();
    shore = buildShore(p.shore.distance, params.shoreSize, shoreLightBuilder, shoreLampBuilder);
    shoreLights = new THREE.Mesh(shoreLightBuilder.build(), materials.lights);
    shoreLights.frustumCulled = false;
    shoreLights.renderOrder = 2;
    shore.add(shoreLights);
    shoreLamps = new THREE.Mesh(shoreLampBuilder.build(), materials.beacon);
    shoreLamps.frustumCulled = false;
    shoreLamps.renderOrder = 2;
    shore.add(shoreLamps);
    group.add(shore);

    headland = buildHeadland(params.headlandSize);
    headland.position.set(p.headland.x, 0, p.headland.z);
    headland.rotation.y = p.headland.facingYaw;
    group.add(headland);

    const islandLightBuilder = new Builder();
    const islandLampBuilder = new Builder();
    const islandGlowBuilder = new Builder();
    island = buildIsland(params.islandSize, islandLightBuilder, islandLampBuilder, islandGlowBuilder);
    island.position.set(p.island.x, 0, p.island.z);
    island.rotation.y = p.island.facingYaw;
    islandLights = new THREE.Mesh(islandLightBuilder.build(), materials.lights);
    islandLights.frustumCulled = false;
    islandLights.renderOrder = 2;
    island.add(islandLights);
    islandLamps = new THREE.Mesh(islandLampBuilder.build(), materials.beacon);
    islandLamps.frustumCulled = false;
    islandLamps.renderOrder = 2;
    island.add(islandLamps);
    islandGlowMesh = new THREE.Mesh(islandGlowBuilder.build(), materials.beaconGlow);
    islandGlowMesh.frustumCulled = false;
    islandGlowMesh.renderOrder = 3;
    island.add(islandGlowMesh);
    group.add(island);
  };

  return {
    group,
    update(palette: Palette, params: Params): void {
      const key = [
        params.shoreDistance,
        params.shoreSize,
        params.headlandDistance,
        params.headlandSize,
        params.islandDistance,
        params.islandSize,
      ].join(",");
      if (key !== builtKey) {
        builtKey = key;
        rebuild(params);
      }
      const p = landmarkPlacements(params);
      const haze = params.landmarkHaze;
      // Layered aerial perspective: each shore layer sits at a slightly
      // different haze depth (sand nearest, land band farthest) so the strip
      // separates into beach / hotels / back land instead of one flat band.
      setColor(materials.sand, LANDMARK_BASE.sand, p.shore.distance + 2, palette, haze);
      setColor(materials.palm, LANDMARK_BASE.palm, p.shore.distance + 10, palette, haze, LANDMARK_BASE.nightPalm);
      setColor(materials.building, LANDMARK_BASE.building, p.shore.distance + 24, palette, haze, LANDMARK_BASE.nightBuilding);
      // The pier sits at the shoreline reaching a little seaward: slightly
      // nearer than the sand, so it keeps a touch more clarity than the beach.
      setColor(materials.pier, LANDMARK_BASE.pier, p.shore.distance - 6, palette, haze, LANDMARK_BASE.nightBuilding);
      // The land band sits behind the coast so it stays hazier/lighter at night,
      // giving buildings and palms a readable dark silhouette against it.
      setColor(materials.land, LANDMARK_BASE.land, p.shore.distance + 42, palette, haze, LANDMARK_BASE.nightLand);
      setColor(materials.headland, LANDMARK_BASE.headland, p.headland.distance, palette, haze);
      setColor(materials.headlandMid, LANDMARK_BASE.headland, p.headland.distance + 36, palette, haze);
      setColor(materials.headlandBack, LANDMARK_BASE.headland, p.headland.distance + 80, palette, haze);
      setColor(materials.island, LANDMARK_BASE.island, p.island.distance, palette, haze);
      setColor(materials.islandMid, LANDMARK_BASE.island, p.island.distance + 26, palette, haze);
      setColor(materials.islandBack, LANDMARK_BASE.island, p.island.distance + 70, palette, haze);
      // The lighthouse headland sits at the island's own depth: the rock keeps
      // a lighter night mass than the island so the point still separates from
      // the ridge behind it after dark.
      setColor(materials.rock, LANDMARK_BASE.rock, p.island.distance, palette, haze, LANDMARK_BASE.nightRock);
      // The white tower keeps a moonlit night tone, so it reads as a structure
      // against the night sky instead of a single floating dot.
      setColor(materials.lighthouse, LANDMARK_BASE.lighthouse, p.island.distance, palette, haze, LANDMARK_BASE.nightLighthouse);
      // The cap stays a dark slate silhouette at every hour so the warm beacon
      // pane reads against it at night instead of merging into a white tower.
      setColor(materials.lighthouseCap, LANDMARK_BASE.lighthouseCap, p.island.distance, palette, haze, LANDMARK_BASE.nightBuilding);

      const night = landmarkNight(palette);
      const lights = Math.min(1, Math.max(0, params.landmarkLights));
      const opacity = night * lights * 0.9;
      materials.lights.opacity = opacity;
      materials.lights.visible = opacity > 0.01;
      if (shoreLights) shoreLights.visible = materials.lights.visible;
      if (islandLights) islandLights.visible = materials.lights.visible;
      // Lamps (lighthouse lantern, pier lanterns) are lit from dusk on, and
      // the lighthouse carries a restrained additive halo through the night.
      const lamp = beaconIntensity(palette) * lights;
      materials.beacon.opacity = Math.min(1, lamp * 0.95);
      materials.beacon.visible = materials.beacon.opacity > 0.01;
      const glow = beaconIntensity(palette) * lights * LH_BEACON_HALO.maxOpacity;
      materials.beaconGlow.opacity = glow;
      materials.beaconGlow.visible = glow > 0.01;
      if (shoreLamps) shoreLamps.visible = materials.beacon.visible;
      if (islandLamps) islandLamps.visible = materials.beacon.visible;
      if (islandGlowMesh) islandGlowMesh.visible = materials.beaconGlow.visible;
    },
  };
}
