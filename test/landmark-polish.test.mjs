// Display-layer polish for the distant landmarks: the lighthouse lamp must
// behave like a real coastal light (lit at dusk, a restrained warm halo at
// night, never a searchlight beam) and the lighthouse rock must read as wet
// stone growing out of the sea (a dark waterline band, not one flat fill).
// Pure/three-only, node-safe: no DOM, no rendering.

import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { createLandmarkField, landmarkMaterials } from "../src/landmark-mesh.ts";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  LH_BEACON_HALO,
  LH_SCALE,
  LH_TOWER,
  LIGHTHOUSE_BEACON_COLOR,
  beaconIntensity,
  lighthouseLayout,
} from "../src/landmarks.ts";
import { paletteAtHour } from "../src/time-color.ts";

const P = { ...DEFAULT_PARAMS };
const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

// --- The lamp is lit at dusk, not only at full dark --------------------------

test("beaconIntensity: off at noon, lit as the sun crosses the horizon, full at night", () => {
  const noon = paletteAtHour(12);
  const lateAfternoon = paletteAtHour(17.5);
  const sunset = paletteAtHour(18.2);
  const dusk = paletteAtHour(19);
  const night = paletteAtHour(22);

  assert.ok(beaconIntensity(noon) < 0.01, "the lamp is off under the midday sun");
  assert.ok(beaconIntensity(lateAfternoon) < 0.01, "still off before the sun reaches the horizon");
  const sunsetI = beaconIntensity(sunset);
  assert.ok(sunsetI > 0.05 && sunsetI < 0.35, `sunset intensity ${sunsetI.toFixed(2)} eases on`);
  assert.ok(beaconIntensity(dusk) > 0.99, "fully lit once the sun is well down");
  assert.equal(beaconIntensity(night), 1, "full through the night");
});

test("the lamp ramp is consistent with the horizon: brighter sun, dimmer lamp", () => {
  const hours = [10, 12, 17.5, 18.2, 19, 20, 22];
  let prev = -1;
  for (const h of hours) {
    const i = beaconIntensity(paletteAtHour(h));
    assert.ok(i >= 0 && i <= 1, `intensity ${i} in range at ${h}h`);
    assert.ok(i >= prev - 1e-9, `lamp never dims back on at ${h}h (monotonic through the evening)`);
    prev = i;
  }
});

// --- The halo is restrained --------------------------------------------------

test("the beacon halo is capped and small: a bloom, not a searchlight beam", () => {
  // Pane width in post-stretch world metres (the lantern pane it wraps).
  const lh = lighthouseLayout(P.islandSize);
  const paneW = lh.beacon.w * LH_SCALE.x;
  const paneH = lh.beacon.h * LH_SCALE.y;

  assert.ok(LH_BEACON_HALO.maxOpacity <= 0.4, `halo opacity cap ${LH_BEACON_HALO.maxOpacity}`);
  for (const layer of [LH_BEACON_HALO.core, LH_BEACON_HALO.bloom]) {
    const wRatio = layer.w / paneW;
    const hRatio = layer.h / paneH;
    assert.ok(wRatio > 1.5 && wRatio < 6, `halo width ${wRatio.toFixed(1)}x the pane`);
    assert.ok(hRatio > 1.5 && hRatio < 6, `halo height ${hRatio.toFixed(1)}x the pane`);
    assert.ok(layer.strength < 1, "halo layers stay dimmer than the pane colour");
  }
  // Peak additive contribution stays well below the pane itself, so the pane
  // reads as the lamp and the halo as haze scattering around it.
  const peakAdd = (LH_BEACON_HALO.core.strength + LH_BEACON_HALO.bloom.strength) * LH_BEACON_HALO.maxOpacity;
  assert.ok(peakAdd < 0.95, `peak halo add ${peakAdd.toFixed(2)} below the pane`);
  // Warm, never clipped.
  assert.ok(LH_BEACON_HALO.core.strength * LIGHTHOUSE_BEACON_COLOR[0] <= 1, "core colour never clips");
});

test("the halo colour is the lamp colour: warm, pale gold, not white", () => {
  const c = LIGHTHOUSE_BEACON_COLOR;
  assert.ok(c[0] > c[1] && c[1] > c[2], "warm channel ordering");
  assert.ok(luma(c) < 0.75, "pale gold, not blown white");
});

// --- Built field: three light channels with three different schedules --------

const ISLAND_CHILD = 2;

function findMeshes(field, material) {
  const found = [];
  field.group.children[ISLAND_CHILD].traverse((o) => {
    if (o.isMesh && o.material === material) found.push(o);
  });
  return found;
}

function bboxLocal(mesh) {
  const pos = mesh.geometry.getAttribute("position");
  const box = new THREE.Box3().setFromBufferAttribute(pos);
  return box;
}

test("noon: windows, lamps and halo are all off", () => {
  const field = createLandmarkField();
  field.update(paletteAtHour(12), { ...P });
  assert.equal(landmarkMaterials.lights.visible, false, "windows off at noon");
  assert.equal(landmarkMaterials.beacon.visible, false, "lamps off at noon");
  assert.equal(landmarkMaterials.beaconGlow.visible, false, "halo off at noon");
});

test("dusk: lamps and halo come on first, shore windows wait for full dark", () => {
  const field = createLandmarkField();
  field.update(paletteAtHour(18.2), { ...P });
  assert.equal(landmarkMaterials.beacon.visible, true, "lamps lit at dusk");
  assert.equal(landmarkMaterials.beaconGlow.visible, true, "halo eases on with the lamp");
  assert.equal(landmarkMaterials.lights.visible, false, "windows still dark at dusk");
});

test("night: all channels on, halo capped, pane brighter than the halo", () => {
  const field = createLandmarkField();
  field.update(paletteAtHour(22), { ...P });
  assert.equal(landmarkMaterials.lights.visible, true);
  assert.equal(landmarkMaterials.beacon.visible, true);
  assert.equal(landmarkMaterials.beaconGlow.visible, true);
  assert.ok(landmarkMaterials.beacon.opacity > landmarkMaterials.beaconGlow.opacity, "the pane outshines its halo");
  assert.ok(
    landmarkMaterials.beaconGlow.opacity <= LH_BEACON_HALO.maxOpacity + 1e-9,
    `halo opacity ${landmarkMaterials.beaconGlow.opacity} stays capped`,
  );
  assert.ok(landmarkMaterials.beaconGlow.opacity > 0.1, "the halo is actually present at night");
  assert.equal(landmarkMaterials.beaconGlow.blending, THREE.AdditiveBlending, "additive bloom");
  assert.equal(landmarkMaterials.beaconGlow.depthWrite, false, "glow never occludes");
});

test("the halo texture is a procedural radial falloff (no external assets)", () => {
  const tex = landmarkMaterials.beaconGlow.map;
  assert.ok(tex instanceof THREE.DataTexture, "generated DataTexture, not a loaded image");
  const data = tex.image.data;
  const size = tex.image.width;
  const at = (x, y) => data[(y * size + x) * 4 + 3];
  const mid = Math.floor(size / 2);
  assert.equal(at(mid, mid), 255, "full alpha at the centre");
  assert.equal(at(0, 0), 0, "zero at the corner rim");
  assert.equal(at(size - 1, size - 1), 0, "zero at the corner rim");
  assert.equal(at(mid, 0), 0, "zero at the rim edge midpoint");
  const half = at(mid, Math.floor(size / 4));
  assert.ok(half > 0 && half < 255, `smooth falloff at the mid-radius (${half})`);
});

test("the halo quads sit centred on the lantern pane, facing the sea", () => {
  const field = createLandmarkField();
  field.update(paletteAtHour(22), { ...P });
  const glowMeshes = findMeshes(field, landmarkMaterials.beaconGlow);
  assert.equal(glowMeshes.length, 1, "one halo mesh on the island");
  const lh = lighthouseLayout(P.islandSize);
  const mesh = glowMeshes[0];
  const box = bboxLocal(mesh);
  const cx = (box.min.x + box.max.x) / 2;
  const cy = (box.min.y + box.max.y) / 2;
  const paneCentreY = lh.beacon.y + lh.beacon.h / 2;
  assert.ok(Math.abs(cx - lh.beacon.x) < 1e-6, "centred on the pane in x");
  assert.ok(Math.abs(cy - paneCentreY) < 1e-6, "centred on the pane in y");
  assert.ok(box.max.z > lh.beacon.z, "in front of the pane, on the seaward face");
  const worldW = (box.max.x - box.min.x) * LH_SCALE.x;
  const worldH = (box.max.y - box.min.y) * LH_SCALE.y;
  assert.ok(Math.abs(worldW - LH_BEACON_HALO.bloom.w) < 1e-4, `outer halo ${worldW.toFixed(2)} m wide`);
  assert.ok(Math.abs(worldH - LH_BEACON_HALO.bloom.h) < 1e-4, `outer halo ${worldH.toFixed(2)} m tall`);
});

test("the lighthouse pane lives in the dusk lamp channel, the cottage window in the night channel", () => {
  const field = createLandmarkField();
  field.update(paletteAtHour(22), { ...P });
  const lampMeshes = findMeshes(field, landmarkMaterials.beacon);
  assert.equal(lampMeshes.length, 1, "one lamp mesh on the island");
  // The lamp mesh carries exactly one warm pane: the lighthouse lantern.
  const pane = lampMeshes[0];
  const col = pane.geometry.getAttribute("color");
  assert.ok(col.count > 0, "the pane has vertex colours");
  for (let i = 0; i < col.count; i++) {
    assert.ok(Math.abs(col.getX(i) - LIGHTHOUSE_BEACON_COLOR[0]) < 1e-6, "pane colour is the lamp colour");
  }
  // The cottage window stays in the night window channel (islandLights mesh).
  const windowMeshes = findMeshes(field, landmarkMaterials.lights);
  assert.ok(windowMeshes.length >= 1, "the island still carries its night windows");
});

test("pier lanterns are lit by the dusk lamp channel too", () => {
  const field = createLandmarkField();
  field.update(paletteAtHour(18.2), { ...P });
  const shore = field.group.children[0];
  const pierLamps = [];
  shore.traverse((o) => {
    if (o.isMesh && o.material === landmarkMaterials.beacon) pierLamps.push(o);
  });
  assert.equal(pierLamps.length, 1, "one pier lamp mesh");
  const col = pierLamps[0].geometry.getAttribute("color");
  assert.equal(col.count, 12, "two lantern panes (2 quads) at the two stations");
  for (let i = 0; i < col.count; i += 3) {
    const r = col.getX(i);
    const g = col.getY(i);
    const b = col.getZ(i);
    assert.ok(r > g && g > b, "warm pier lantern tone");
  }
});

// --- The rock reads as wet stone in the sea ----------------------------------

test("the lighthouse rock carries a wet waterline band darker than its dry top", () => {
  const field = createLandmarkField();
  field.update(paletteAtHour(12), { ...P });
  // The headland rock mesh: the rock-material mesh whose geometry dips below
  // sea level (the terrace/boulder mesh sits entirely on the platform).
  const rockMeshes = findMeshes(field, landmarkMaterials.rock);
  assert.ok(rockMeshes.length >= 1, "the rock meshes exist");
  const headland = rockMeshes.find((m) => bboxLocal(m).min.y * LH_SCALE.y < -5);
  assert.ok(headland, "the wave-cut headland mesh is present");
  const pos = headland.geometry.getAttribute("position");
  const col = headland.geometry.getAttribute("color");
  assert.ok(col && col.count === pos.count, "every vertex carries a tint");

  let wetSum = 0;
  let wetN = 0;
  let drySum = 0;
  let dryN = 0;
  let minR = Infinity;
  let maxR = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const yWorld = pos.getY(i) * LH_SCALE.y;
    const r = col.getX(i);
    minR = Math.min(minR, r);
    maxR = Math.max(maxR, r);
    if (yWorld < 1.5) {
      wetSum += r;
      wetN++;
    } else if (yWorld > 6) {
      drySum += r;
      dryN++;
    }
  }
  assert.ok(minR < 0.75, `wet band tint ${minR.toFixed(2)} darkens the waterline`);
  assert.ok(maxR > 0.9, `dry top tint ${maxR.toFixed(2)} stays full`);
  assert.ok(wetN > 0 && dryN > 0, "both bands exist in the mesh");
  assert.ok(wetSum / wetN < drySum / dryN - 0.15, "the waterline band is clearly darker than the top");
});

test("every vertex-coloured landmark mesh has a complete colour attribute", () => {
  const field = createLandmarkField();
  field.update(paletteAtHour(12), { ...P });
  field.group.traverse((o) => {
    if (!o.isMesh) return;
    if (!o.material.vertexColors) return;
    const pos = o.geometry.getAttribute("position");
    const col = o.geometry.getAttribute("color");
    assert.ok(col, `${o.name || "mesh"} with vertexColors must have a colour attribute`);
    assert.equal(col.count, pos.count, "colour count matches position count");
    assert.equal(col.itemSize, 3, "rgb vertex colours");
  });
});
