// Distant landmark geometry: merged low-poly flat-colour silhouettes with
// atmospheric haze (blended toward the sky horizon colour each frame) and
// tiny warm window / lighthouse lights at night. World-fixed: the group sits
// at the world origin (never parented to the camera or sky), so turning and
// moving changes bearings and parallax naturally. Negligible draw cost.

import * as THREE from "three";
import type { Params } from "./params.ts";
import type { Palette, Rgb } from "./time-color.ts";
import {
  LANDMARK_BASE,
  landmarkColor,
  landmarkNight,
  landmarkPlacements,
} from "./landmarks.ts";
import { rngFromSeed } from "./rng.ts";

type Vec3 = [number, number, number];

class Builder {
  private pos: number[] = [];

  tri(a: Vec3, b: Vec3, c: Vec3): void {
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  }

  quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3): void {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }

  /** Axis-aligned box with its base at y = cy. */
  box(cx: number, cy: number, cz: number, w: number, h: number, d: number): void {
    const x0 = cx - w / 2;
    const x1 = cx + w / 2;
    const y0 = cy;
    const y1 = cy + h;
    const z0 = cz - d / 2;
    const z1 = cz + d / 2;
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]); // front (-z)
    this.quad([x1, y0, z1], [x0, y0, z1], [x0, y1, z1], [x1, y1, z1]); // back
    this.quad([x0, y0, z1], [x0, y0, z0], [x0, y1, z0], [x0, y1, z1]); // left
    this.quad([x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]); // right
    this.quad([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]); // top
  }

  build(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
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

const ISLAND_PROFILE = [
  0.05, 0.16, 0.34, 0.55, 0.74, 0.88, 0.97, 1.0, 0.92, 0.78, 0.6, 0.42, 0.26, 0.12, 0.04,
] as const;

interface Built {
  root: THREE.Group;
  dispose(): void;
}

function buildShore(shoreDistance: number, shoreSize: number, lightsOut: Builder): THREE.Group {
  const sz = Math.max(0.2, shoreSize);
  const z0 = shoreDistance;
  const xMin = -340;
  const xMax = 340;
  const segs = 34;

  // Pale sand strip: gentle slope from the waterline up to the back of the beach.
  const sand = new Builder();
  const sandBackZ = z0 + 9 * sz;
  const sandBackY = 1.35 * sz;
  for (let i = 0; i < segs; i++) {
    const xa = xMin + ((xMax - xMin) * i) / segs;
    const xb = xMin + ((xMax - xMin) * (i + 1)) / segs;
    sand.quad([xa, -1.0, z0], [xb, -1.0, z0], [xb, sandBackY, sandBackZ], [xa, sandBackY, sandBackZ]);
  }

  // Low coastal land band behind the sand, with a soft deterministic skyline.
  const land = new Builder();
  const landCrestZ = z0 + 19 * sz;
  const landBackZ = z0 + 58 * sz;
  const landTop = (x: number): number =>
    (2.35 + 0.34 * Math.sin(x * 0.037 + 1.1) + 0.2 * Math.sin(x * 0.091 + 0.3) + 0.1 * Math.sin(x * 0.17)) * sz;
  for (let i = 0; i < segs; i++) {
    const xa = xMin + ((xMax - xMin) * i) / segs;
    const xb = xMin + ((xMax - xMin) * (i + 1)) / segs;
    const ha = landTop(xa);
    const hb = landTop(xb);
    land.quad([xa, sandBackY, sandBackZ], [xb, sandBackY, sandBackZ], [xb, hb, landCrestZ], [xa, ha, landCrestZ]);
    land.quad([xa, ha, landCrestZ], [xb, hb, landCrestZ], [xb, hb, landBackZ], [xa, ha, landBackZ]);
    land.quad([xa, ha, landBackZ], [xb, hb, landBackZ], [xb, -2, landBackZ], [xa, -2, landBackZ]);
  }

  // Tiny indistinct hotel / resort blocks and palm silhouettes.
  const buildings = new Builder();
  const palms = new Builder();
  const rng = rngFromSeed("inwave-shore-v1");
  const hotelX = [-118, -86, -52, -24, 10, 42, 74, 108, 136];
  for (const baseX of hotelX) {
    const bx = baseX + (rng() - 0.5) * 8;
    const w = (5.5 + rng() * 5.0) * sz;
    const d = (5.0 + rng() * 3.0) * sz;
    const h = (3.8 + rng() * 2.6) * sz;
    const bz = z0 + (19 + rng() * 8) * sz;
    const baseY = 1.55 * sz;
    buildings.box(bx, baseY, bz, w, h, d);
    // A few tiny warm windows on the viewer-facing side, only lit at night.
    const winCount = 2 + Math.floor(rng() * 3);
    for (let k = 0; k < winCount; k++) {
      const wx = bx + (rng() - 0.5) * Math.max(0.5, w - 2.2 * sz);
      const wy = baseY + (1.3 + rng() * Math.max(0.4, h - 2.2)) * sz;
      const ww = 0.95 * sz;
      const wh = 0.7 * sz;
      const wz = bz - d / 2 - 0.05;
      lightsOut.quad([wx - ww / 2, wy, wz], [wx + ww / 2, wy, wz], [wx + ww / 2, wy + wh, wz], [wx - ww / 2, wy + wh, wz]);
    }
  }
  // Two long low resort wings.
  for (const baseX of [-66, 58]) {
    const bx = baseX + (rng() - 0.5) * 10;
    const w = (17 + rng() * 6) * sz;
    const d = (5.5 + rng() * 2) * sz;
    const h = (2.3 + rng() * 0.8) * sz;
    const bz = z0 + (16.5 + rng() * 4) * sz;
    buildings.box(bx, 1.45 * sz, bz, w, h, d);
    for (let k = 0; k < 3; k++) {
      const wx = bx + (k - 1) * w * 0.28 + (rng() - 0.5) * 1.2 * sz;
      const wy = 1.45 * sz + h * 0.45;
      const ww = 0.9 * sz;
      const wh = 0.65 * sz;
      const wz = bz - d / 2 - 0.05;
      lightsOut.quad([wx - ww / 2, wy, wz], [wx + ww / 2, wy, wz], [wx + ww / 2, wy + wh, wz], [wx - ww / 2, wy + wh, wz]);
    }
  }

  // Palm silhouettes: slim leaning trunks with a drooping star crown.
  for (let p = 0; p < 20; p++) {
    const px = -158 + (p / 19) * 316 + (rng() - 0.5) * 10;
    const pz = z0 + (11.5 + rng() * 8.5) * sz;
    const baseY = 1.15 * sz;
    const h = (4.6 + rng() * 1.9) * sz;
    const lean = (rng() - 0.5) * 1.1 * sz;
    const topX = px + lean;
    const topY = baseY + h;
    const tw = 0.13 * sz;
    // Two crossed trunk quads.
    palms.quad([px - tw, baseY, pz], [px + tw, baseY, pz], [topX + tw * 0.7, topY, pz], [topX - tw * 0.7, topY, pz]);
    palms.quad([px, baseY, pz - tw], [px, baseY, pz + tw], [topX, topY, pz + tw * 0.7], [topX, topY, pz - tw * 0.7]);
    // Crown fronds.
    const fronds = 6;
    for (let f = 0; f < fronds; f++) {
      const ang = (f / fronds) * Math.PI * 2 + 0.35 + rng() * 0.25;
      const len = (1.35 + rng() * 0.55) * sz;
      const dx = Math.cos(ang) * len;
      const dz = Math.sin(ang) * len * 0.45;
      const droop = (0.2 + 0.55 * Math.abs(Math.cos(ang))) * len;
      const tip: Vec3 = [topX + dx, topY + 0.18 * len - droop, pz + dz];
      const perpX = -Math.sin(ang) * 0.16 * sz;
      const perpZ = Math.cos(ang) * 0.1 * sz;
      palms.tri([topX - perpX, topY, pz - perpZ], [topX + perpX, topY, pz + perpZ], tip);
    }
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
  return group;
}

function buildHeadland(size: number): THREE.Group {
  const sz = Math.max(0.2, size);
  const b = new Builder();
  const W = 150 * sz;
  const H = 26 * sz;
  addRidgeProfile(b, W, HEADLAND_PROFILE, H, 20 * sz, -24 * sz, -4);
  // Small sea stack off the tip for a readable cliff silhouette.
  addRidgeProfile(b, 22 * sz, [0.1, 0.5, 0.85, 1.0, 0.7, 0.25, 0.05], 5.2 * sz, 8 * sz, -8 * sz, -4, W * 0.56);
  const mesh = new THREE.Mesh(b.build(), materials.headland);
  mesh.frustumCulled = false;
  const group = new THREE.Group();
  group.add(mesh);
  return group;
}

function buildIsland(size: number, lightsOut: Builder): THREE.Group {
  const sz = Math.max(0.2, size);
  const b = new Builder();
  const W = 86 * sz;
  const H = 11 * sz;
  addRidgeProfile(b, W, ISLAND_PROFILE, H, 15 * sz, -18 * sz, -4);
  // Low shoulder on the right of the island.
  addRidgeProfile(b, 30 * sz, [0.1, 0.45, 0.8, 1.0, 0.75, 0.4, 0.1], 5 * sz, 7 * sz, -8 * sz, -4, W * 0.34);

  // Tiny lighthouse on the crest.
  const lx = -W * 0.06;
  const lz = 0;
  const towerBase = H * 0.86;
  const towerH = 9 * sz;
  const towerW = 2.2 * sz;
  const light = new Builder();
  light.box(lx, towerBase, lz, towerW, towerH, towerW);
  light.box(lx, towerBase + towerH, lz, towerW * 1.45, 1.5 * sz, towerW * 1.45);
  const beaconY = towerBase + towerH + 2.4 * sz;
  const bw = 1.9 * sz;
  const bz = lz + towerW * 0.5 + 0.1;
  lightsOut.quad([lx - bw / 2, beaconY - bw / 2, bz], [lx + bw / 2, beaconY - bw / 2, bz], [lx + bw / 2, beaconY + bw / 2, bz], [lx - bw / 2, beaconY + bw / 2, bz]);

  const group = new THREE.Group();
  const island = new THREE.Mesh(b.build(), materials.island);
  island.frustumCulled = false;
  const lighthouse = new THREE.Mesh(light.build(), materials.lighthouse);
  lighthouse.frustumCulled = false;
  group.add(island, lighthouse);
  return group;
}

const materials = {
  sand: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  land: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  building: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  palm: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  headland: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  island: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  lighthouse: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  lights: new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: THREE.DoubleSide,
  }),
};

function setColor(material: THREE.MeshBasicMaterial, base: Rgb, distance: number, palette: Palette, haze: number): void {
  const c = landmarkColor(base, distance, palette, haze);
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
  };

  const rebuild = (params: Params): void => {
    clear();
    const p = landmarkPlacements(params);
    const shoreLightBuilder = new Builder();
    shore = buildShore(p.shore.distance, params.shoreSize, shoreLightBuilder);
    shoreLights = new THREE.Mesh(shoreLightBuilder.build(), materials.lights);
    shoreLights.frustumCulled = false;
    shoreLights.renderOrder = 2;
    shore.add(shoreLights);
    group.add(shore);

    headland = buildHeadland(params.headlandSize);
    headland.position.set(p.headland.x, 0, p.headland.z);
    headland.rotation.y = p.headland.facingYaw;
    group.add(headland);

    const islandLightBuilder = new Builder();
    island = buildIsland(params.islandSize, islandLightBuilder);
    island.position.set(p.island.x, 0, p.island.z);
    island.rotation.y = p.island.facingYaw;
    islandLights = new THREE.Mesh(islandLightBuilder.build(), materials.lights);
    islandLights.frustumCulled = false;
    islandLights.renderOrder = 2;
    island.add(islandLights);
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
      setColor(materials.sand, LANDMARK_BASE.sand, p.shore.distance + 5, palette, haze);
      setColor(materials.land, LANDMARK_BASE.land, p.shore.distance + 22, palette, haze);
      setColor(materials.building, LANDMARK_BASE.building, p.shore.distance + 24, palette, haze);
      setColor(materials.palm, LANDMARK_BASE.palm, p.shore.distance + 14, palette, haze);
      setColor(materials.headland, LANDMARK_BASE.headland, p.headland.distance, palette, haze);
      setColor(materials.island, LANDMARK_BASE.island, p.island.distance, palette, haze);
      setColor(materials.lighthouse, LANDMARK_BASE.lighthouse, p.island.distance, palette, haze);

      const night = landmarkNight(palette);
      const lights = Math.min(1, Math.max(0, params.landmarkLights));
      const opacity = night * lights * 0.92;
      materials.lights.color.setRGB(LANDMARK_BASE.window[0], LANDMARK_BASE.window[1], LANDMARK_BASE.window[2]);
      materials.lights.opacity = opacity;
      materials.lights.visible = opacity > 0.01;
      if (shoreLights) shoreLights.visible = materials.lights.visible;
      if (islandLights) islandLights.visible = materials.lights.visible;
    },
  };
}
