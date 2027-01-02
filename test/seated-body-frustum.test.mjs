// Seated / standing / prone body rig regression suite.
//
// Owner-approved body-rig v2 contract enforced here:
//   1. No torso mesh is built, mounted or rendered in any state; the torso
//      numbers in body-pose.ts survive only as invisible shoulder-root
//      anchors so arm roots keep their placement.
//   2. Seated hips sit low on the deck, thighs lie nearly flat to LOW knees
//      (slightly above the hips, near the rails), and the shins/feet hang
//      outboard of the rails with ankles/feet fully below the calm waterline
//      and positive hull clearance (never through the hull).
//   3. Seated body anchors + hands stay inside both portrait and landscape
//      frusta with the camera and body in the SAME board pitch frame, with
//      the horizon visible in the seated view, and the hands rest on the
//      rail edges beside the hips/knees (outside the knees).
//   4. The prone -> seated and seated -> standing leg blends are smooth and
//      non-penetrating across 20 sample steps at every tested board pitch.
//   5. Standing keeps the complete skeleton: shared limb lengths, flat deck
//      feet (footPitch 0), invisible torso anchors, arms attached.
//   6. Prone portrait arms enter from the bottom with the full forearm/hand
//      skin inside the frame and no portrait width shrink.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import {
  BOARD_OUTLINE,
  BODY_LIMBS,
  CALM_WATERLINE_Y,
  DECK_TOP_Y,
  TORSO_CAPSULE,
  blendedLegAnchors,
  boardHullHalfWidth,
  boardFrameLook,
  boardFramePoint,
  deckSurfaceY,
  footOriginForAnkle,
  proneLegAnchors,
  seatCameraPitch,
  seatedBodyPose,
  seatedLegAnchors,
  standingBodyPose,
  torsoShoulder,
} from "../src/body-pose.ts";
import { createArm, bindArm, poseArmAndHand, sampleArmCycle, OUTLINE_WIDTH } from "../src/arms.ts";
import { ARM_HAND_Z, ARM_HEADS, ARM_TAILS } from "../src/arm-mesh-data.ts";
import { BASE_GAZE_PITCH } from "../src/pose.ts";

// SIT_GAZE_PITCH from the gameplay pose layer (untouched by this slice).
const SIT_GAZE_PITCH = 0.36;
const BASE_LANDSCAPE_FOV = 68;
const BASE_PORTRAIT_FOV = 84;
const VIEWPORTS = [
  { name: "landscape", aspect: 844 / 390, baseFov: BASE_LANDSCAPE_FOV },
  { name: "portrait", aspect: 390 / 844, baseFov: BASE_PORTRAIT_FOV },
];
// Calm lineup through a steep breaking face under the board (measured peak).
const BOARD_PITCHES = [-0.25, 0, 0.058, 0.25, 0.518];
// Calm equilibrium pitch band (stepBoard: heave 0.055, pitch +-0.035).
const CALM_PITCHES = [-0.035, 0, 0.035];
const HORIZON_CALM_PITCHES = [-0.058, 0, 0.058];

const REST_HEAD = (i) =>
  new THREE.Vector3(ARM_HEADS[i * 3], ARM_HEADS[i * 3 + 1], ARM_HEADS[i * 3 + 2]);
const REST_TAIL = (i) =>
  new THREE.Vector3(ARM_TAILS[i * 3], ARM_TAILS[i * 3 + 1], ARM_TAILS[i * 3 + 2]);

function pitchApply(p, boardPitch) {
  const c = Math.cos(boardPitch);
  const s = Math.sin(boardPitch);
  return new THREE.Vector3(p.x, p.y * c - p.z * s, p.y * s + p.z * c);
}

function project(camera, world) {
  return world.clone().project(camera);
}

function boardHullBottomAt(z) {
  return BOARD_OUTLINE.hullBottomY + (deckSurfaceY(z) - DECK_TOP_Y);
}

/** True when a board-local point lies inside the solid hull. */
function insideHull(p) {
  const hw = boardHullHalfWidth(p.z);
  if (hw <= 0) return false;
  const top = deckSurfaceY(p.z);
  const bot = boardHullBottomAt(p.z);
  return Math.abs(p.x) < hw && p.y < top && p.y > bot;
}

/** Signed clearance from the solid hull (positive = outside). */
function hullClearance(p) {
  const hw = boardHullHalfWidth(p.z);
  if (hw <= 0) return Infinity;
  const top = deckSurfaceY(p.z);
  const bot = boardHullBottomAt(p.z);
  if (insideHull(p)) {
    return -Math.min(hw - Math.abs(p.x), top - p.y, p.y - bot);
  }
  return Math.max(Math.abs(p.x) - hw, p.y - top, bot - p.y);
}

/** Calm local waterline height at board-local z for a given board pitch. */
function localWaterline(z, boardPitch) {
  return (CALM_WATERLINE_Y + z * Math.sin(boardPitch)) / Math.cos(boardPitch);
}

// Foot mesh bbox in its own local space (same footGeo as scene.ts, before
// footScale), used for conservative collision/frustum corner checks.
const FOOT_BBOX = {
  x: [-0.0753, 0.0726],
  y: [0.094, 0.146],
  z: [-0.1701, 0.1668],
};

function footCorners(leg) {
  const s = BODY_LIMBS.footScale;
  const cp = Math.cos(leg.footPitch);
  const sp = Math.sin(leg.footPitch);
  const cy = Math.cos(leg.footYaw);
  const sy = Math.sin(leg.footYaw);
  const out = [];
  for (const lx of FOOT_BBOX.x) {
    for (const ly of FOOT_BBOX.y) {
      for (const lz of FOOT_BBOX.z) {
        const x1 = lx * cy + lz * sy;
        const z1 = -lx * sy + lz * cy;
        const y2 = ly * cp - z1 * sp;
        const z2 = ly * sp + z1 * cp;
        out.push(new THREE.Vector3(leg.foot.x + s * x1, leg.foot.y + s * y2, leg.foot.z + s * z2));
      }
    }
  }
  return out;
}

// Conservative sampled surface cloud for a rendered leg chain. Radii mirror
// the scene geometries (thigh loft profile * thighSlim, knee sphere, tapered
// shin cylinder, foot bbox corners).
const THIGH_PROFILE = [
  [0.0, 0.05],
  [0.12, 0.066],
  [0.3, 0.071],
  [0.55, 0.066],
  [0.78, 0.057],
  [0.92, 0.051],
  [1.0, 0.047],
];
function thighRadiusAt(t) {
  let i = 0;
  while (i < THIGH_PROFILE.length - 2 && t > THIGH_PROFILE[i + 1][0]) i++;
  const a = THIGH_PROFILE[i];
  const b = THIGH_PROFILE[i + 1];
  const u = Math.max(0, Math.min(1, (t - a[0]) / Math.max(1e-5, b[0] - a[0])));
  const sm = u * u * (3 - 2 * u);
  return a[1] + (b[1] - a[1]) * sm;
}
function ringCloud(a, b, radiusAt, rings = 8, radial = 8) {
  const axis = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z);
  const len = axis.length() || 1;
  axis.multiplyScalar(1 / len);
  const ref = Math.abs(axis.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = new THREE.Vector3().crossVectors(axis, ref).normalize();
  const v = new THREE.Vector3().crossVectors(axis, u).normalize();
  const out = [];
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const r = radiusAt(t);
    const c = new THREE.Vector3(
      a.x + (b.x - a.x) * t,
      a.y + (b.y - a.y) * t,
      a.z + (b.z - a.z) * t,
    );
    for (let j = 0; j < radial; j++) {
      const ang = (j / radial) * Math.PI * 2;
      out.push(c.clone()
        .addScaledVector(u, Math.cos(ang) * r)
        .addScaledVector(v, Math.sin(ang) * r));
    }
  }
  return out;
}
function sphereCloud(center, radius, rings = 4, radial = 8) {
  const out = [];
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const phi = t * Math.PI;
    const rr = Math.sin(phi) * radius;
    const y = center.y - Math.cos(phi) * radius;
    for (let j = 0; j < radial; j++) {
      const ang = (j / radial) * Math.PI * 2;
      out.push(new THREE.Vector3(center.x + Math.cos(ang) * rr, y, center.z + Math.sin(ang) * rr));
    }
  }
  return out;
}
function legCloud(base, legSitS, popUpS) {
  const thighSlim = 1 + (0.78 - 1) * legSitS;
  const thigh = ringCloud(base.hip, base.knee, (t) => thighRadiusAt(t) * thighSlim);
  const kneeStretch = 1.06 + (1.1 - 1.06) * popUpS;
  const knee = sphereCloud(base.knee, 0.044 * Math.max(1, kneeStretch));
  const shinTop = { x: base.knee.x, y: base.knee.y - 0.01, z: base.knee.z };
  const shin = ringCloud(
    shinTop,
    base.ankle,
    (t) => BODY_LIMBS.shinRadiusKnee + (BODY_LIMBS.shinRadiusAnkle - BODY_LIMBS.shinRadiusKnee) * t,
  );
  return [...thigh, ...knee, ...shin, ...footCorners(base)];
}

function limbCloudClearance(base, legSitS, popUpS) {
  let inside = 0;
  let min = Infinity;
  let worst = null;
  for (const p of legCloud(base, legSitS, popUpS)) {
    if (insideHull(p)) inside++;
    const c = hullClearance(p);
    if (c < min) {
      min = c;
      worst = p.toArray().map((v) => Number(v.toFixed(4)));
    }
  }
  return { inside, min, worst };
}

function makeRigPair() {
  const boardGroup = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial();
  const left = createArm(-1, mat);
  const right = createArm(1, mat);
  boardGroup.add(left.group, right.group);
  boardGroup.updateMatrixWorld(true);
  bindArm(left, boardGroup);
  bindArm(right, boardGroup);
  return { boardGroup, left, right };
}

/** Camera + body share the board pitch frame (scene.ts seatCameraPitch). */
function seatedCamera(viewport, pose, boardPitch = 0) {
  const camera = new THREE.PerspectiveCamera(
    viewport.baseFov + pose.fovWiden,
    viewport.aspect,
    0.05,
    1100,
  );
  const seatPitch = seatCameraPitch(boardPitch, 0, 0, 1);
  const eye = boardFramePoint({ x: 0, y: pose.eyeY, z: pose.eyeZ }, 0, seatPitch);
  const look = boardFrameLook(0, 0, SIT_GAZE_PITCH + pose.framingPitch, seatPitch);
  camera.position.set(eye.x, eye.y, eye.z);
  camera.lookAt(eye.x + look.x, eye.y + look.y, eye.z + look.z);
  camera.updateMatrixWorld(true);
  return camera;
}

/** Skinned arm vertices in board-local space (dominant bone id kept). */
function skinnedArmPoints(rig) {
  const pos = rig.mesh.geometry.getAttribute("position");
  const si = rig.mesh.geometry.getAttribute("skinIndex");
  const sw = rig.mesh.geometry.getAttribute("skinWeight");
  const v = new THREE.Vector3();
  const acc = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const out = [];
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    acc.set(0, 0, 0);
    let dom = 0;
    let bw = -1;
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k);
      if (w === 0) continue;
      const bi = si.getComponent(i, k);
      if (w > bw) {
        bw = w;
        dom = bi;
      }
      tmp.copy(v).applyMatrix4(rig.bones[bi].matrix).multiplyScalar(w);
      acc.add(tmp);
    }
    out.push({ p: acc.clone(), dom });
  }
  return out;
}

test("no torso mesh or material is rendered in any first-person state", async () => {
  const [sceneSrc, poseSrc] = await Promise.all([
    readFile("src/scene.ts", "utf8"),
    readFile("src/body-pose.ts", "utf8"),
  ]);
  for (const forbidden of [
    "torsoMesh",
    "torsoMaterial",
    "torsoOpacity",
    "torsoBob",
    "torsoSeat",
    "torsoStand",
    "TORSO_CAPSULE",
  ]) {
    assert.ok(
      !sceneSrc.includes(forbidden),
      `scene.ts must not reference rendered torso state "${forbidden}"`,
    );
  }
  assert.ok(
    !/new\s+THREE\.(?:Mesh|Group)\([^)]*torso/i.test(sceneSrc),
    "scene.ts must not create a torso mesh/group",
  );
  assert.match(sceneSrc, /occluders = \[boardMesh\]/);
  assert.match(sceneSrc, /traceBoardOutline\(shape\)/);
  assert.match(sceneSrc, /const widthScale = 1;/);
  assert.match(sceneSrc, /localClippingEnabled = true/);
  assert.match(poseSrc, /never rendered/i);
  // The torso data itself still exists as invisible shoulder-root anchors.
  const seated = seatedBodyPose(false, 0);
  const stand = standingBodyPose(false, 0);
  assert.ok(seated.torso && stand.torso, "invisible torso anchors must stay available");
});

test("seated hips/knees are low on the deck and calves/feet hang underwater outside the hull", () => {
  for (const portrait of [false, true]) {
    const p = seatedBodyPose(portrait, 0);
    const tag = portrait ? "portrait" : "landscape";

    // Low hips on the deck.
    const hipDeck = p.hipY - deckSurfaceY(p.hipZ);
    assert.ok(hipDeck >= 0.06 && hipDeck <= 0.09, `${tag}: hips low on deck (got ${hipDeck.toFixed(4)} m)`);
    assert.ok(p.hipY - deckSurfaceY(p.hipZ) < 0.14, `${tag}: hips must not be raised high off the deck`);

    // Low knee slightly above the hip, near the rail; thighs nearly flat.
    const kneeAboveHip = p.kneeY - p.hipY;
    assert.ok(
      kneeAboveHip >= 0.02 && kneeAboveHip <= 0.09,
      `${tag}: low knee just above hip (got ${kneeAboveHip.toFixed(4)} m)`,
    );
    const kneeDeck = p.kneeY - deckSurfaceY(p.kneeZ);
    assert.ok(kneeDeck >= 0.08, `${tag}: knee must clear the deck (got ${kneeDeck.toFixed(4)} m)`);
    const kneeRail = boardHullHalfWidth(p.kneeZ);
    assert.ok(p.kneeX > p.hipX && p.kneeX > 0.24 && p.kneeX < kneeRail, `${tag}: kneeX ${p.kneeX.toFixed(3)} near rail ${kneeRail.toFixed(3)}`);
    assert.ok(
      Math.abs(kneeRail - p.kneeX) <= 0.05,
      `${tag}: knee must sit near the rail (knee ${p.kneeX.toFixed(3)} vs rail ${kneeRail.toFixed(3)})`,
    );

    // Exact shared thigh/shin lengths via solveKnee.
    const thigh = Math.hypot(p.kneeX - p.hipX, p.kneeY - p.hipY, p.kneeZ - p.hipZ);
    const shin = Math.hypot(p.ankleX - p.kneeX, p.ankleY - p.kneeY, p.ankleZ - p.kneeZ);
    assert.ok(Math.abs(thigh - BODY_LIMBS.thigh) < 1e-6, `${tag}: thigh ${thigh}`);
    assert.ok(Math.abs(shin - BODY_LIMBS.shin) < 1e-6, `${tag}: shin ${shin}`);

    // Ankles clearly underwater at the calm waterline (with calm pitch band).
    for (const pitch of CALM_PITCHES) {
      const wlAnkle = localWaterline(p.ankleZ, pitch);
      assert.ok(
        p.ankleY <= wlAnkle - 0.005,
        `${tag} pitch=${pitch}: ankle must be clearly underwater (ankle ${p.ankleY.toFixed(3)} vs waterline ${wlAnkle.toFixed(3)})`,
      );
      const corners = footCorners(seatedLegAnchors(p, 1));
      const maxFootY = Math.max(...corners.map((c) => c.y));
      assert.ok(
        maxFootY <= wlAnkle - 0.01,
        `${tag} pitch=${pitch}: feet must be fully submerged (top ${maxFootY.toFixed(3)} vs waterline ${wlAnkle.toFixed(3)})`,
      );
    }
    const corners = footCorners(seatedLegAnchors(p, 1));
    const maxFootY = Math.max(...corners.map((c) => c.y));
    assert.ok(
      maxFootY <= CALM_WATERLINE_Y - 0.02,
      `${tag}: foot top must sit well below the calm waterline (top ${maxFootY.toFixed(3)})`,
    );
    assert.ok(p.footPitch < -0.4 && p.footPitch > -0.95, `${tag}: relaxed toes-down underwater footPitch ${p.footPitch}`);

    // Shins/feet clear the hull laterally with positive clearance.
    for (const side of [-1, 1]) {
      const leg = seatedLegAnchors(p, side);
      const cloud = limbCloudClearance(leg, 1, 0);
      assert.equal(cloud.inside, 0, `${tag} side=${side}: seated limb inside hull at ${cloud.worst}`);
      assert.ok(
        cloud.min > 0.005,
        `${tag} side=${side}: seated limb hull clearance too small (${cloud.min.toFixed(4)} m at ${cloud.worst})`,
      );
      // The shin crosses the rail underwater: its surface stays outboard.
      const shinMid = {
        x: (leg.knee.x + leg.ankle.x) * 0.5,
        y: (leg.knee.y + leg.ankle.y) * 0.5,
        z: (leg.knee.z + leg.ankle.z) * 0.5,
      };
      assert.ok(
        Math.abs(shinMid.x) > boardHullHalfWidth(shinMid.z),
        `${tag}: shin mid must be outboard of the hull rail`,
      );
      for (const c of footCorners(leg)) {
        assert.equal(insideHull(c), false, `${tag}: foot corner inside hull`);
        assert.ok(hullClearance(c) > 0, `${tag}: foot corner not clear of hull`);
      }
    }
  }
});

test("seated body reads inside portrait and landscape frusta with horizon visible", () => {
  for (const viewport of VIEWPORTS) {
    const portrait = viewport.name === "portrait";
    for (const boardPitch of BOARD_PITCHES) {
      const p = seatedBodyPose(portrait, boardPitch);
      const camera = seatedCamera(viewport, p, boardPitch);
      const tag = `${viewport.name} pitch=${boardPitch}`;
      const anchor = (v) => pitchApply(v, boardPitch);
      const points = [];
      for (const side of [-1, 1]) {
        const leg = seatedLegAnchors(p, side);
        points.push(
          ["hip", leg.hip],
          ["thighMid", {
            x: (leg.hip.x + leg.knee.x) / 2,
            y: (leg.hip.y + leg.knee.y) / 2,
            z: (leg.hip.z + leg.knee.z) / 2,
          }],
          ["knee", leg.knee],
          ["ankle", leg.ankle],
          ["foot", leg.foot],
        );
        for (const c of footCorners(leg)) points.push(["footCorner", c]);
      }
      for (const [part, local] of points) {
        const ndc = project(camera, anchor(local));
        assert.ok(
          Math.abs(ndc.x) <= 0.95 && Math.abs(ndc.y) <= 0.95 && ndc.z > -1 && ndc.z < 1,
          `${tag}: ${part} outside frustum (ndc ${ndc.x.toFixed(3)}, ${ndc.y.toFixed(3)}, ${ndc.z.toFixed(3)})`,
        );
      }
      const knee = project(camera, anchor({ x: p.kneeX, y: p.kneeY, z: p.kneeZ }));
      const foot = project(camera, anchor({ x: p.footX, y: p.footY, z: p.footZ }));
      const footOuter = Math.max(
        ...footCorners(seatedLegAnchors(p, 1))
          .map((c) => Math.abs(project(camera, anchor(c)).x)),
      );
      assert.ok(
        foot.y <= knee.y - 0.1,
        `${tag}: feet must read clearly below the knees (foot ${foot.y.toFixed(3)} vs knee ${knee.y.toFixed(3)})`,
      );
      assert.ok(
        footOuter > Math.abs(knee.x) + 0.02,
        `${tag}: feet must separate laterally from the knees (${footOuter.toFixed(3)} vs ${Math.abs(knee.x).toFixed(3)})`,
      );
    }
    // Horizon stays in the framed seated view across calm board pitches.
    const p = seatedBodyPose(portrait, 0);
    for (const boardPitch of HORIZON_CALM_PITCHES) {
      const camera = seatedCamera(viewport, p, boardPitch);
      const fovRad = (viewport.baseFov + p.fovWiden) * Math.PI / 360;
      const downPitch = SIT_GAZE_PITCH + p.framingPitch - seatCameraPitch(boardPitch, 0, 0, 1);
      const horizonNdcY = Math.tan(downPitch) / Math.tan(fovRad);
      assert.ok(
        horizonNdcY > 0.15 && horizonNdcY <= 0.95,
        `${viewport.name} pitch=${boardPitch}: seated horizon must stay visible (ndc y ${horizonNdcY.toFixed(3)})`,
      );
      assert.ok(Number.isFinite(camera.position.y));
    }
  }
});

test("seated hands rest on the rail edges beside the hips/knees, inside both frusta", () => {
  const { boardGroup, left, right } = makeRigPair();
  const params = new Array(10).fill(0);
  sampleArmCycle(0.1, 0.02, params);
  // Hostile steep-wave water surface well below the board: seated hands must
  // ride the deck/rails, not follow the sea like prone paddling hands.
  const lowWaterY = () => -0.6;
  const seated = seatedBodyPose(false, 0);

  for (const rig of [left, right]) {
    poseArmAndHand(rig, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, boardGroup, 1);
  }
  const w = right.wristWorld;
  const palm = right.palmCenterWorld;
  assert.ok(
    w.y - deckSurfaceY(w.z) >= 0.03,
    `seated wrist must sit >0.03 m above the deck (got ${(w.y - deckSurfaceY(w.z)).toFixed(4)} m)`,
  );
  assert.ok(
    palm.y >= deckSurfaceY(palm.z) - 0.01,
    `seated palm must rest on/above the rail, not through the deck (got ${(palm.y - deckSurfaceY(palm.z)).toFixed(4)} m)`,
  );
  const railHW = boardHullHalfWidth(w.z);
  assert.ok(
    Math.abs(w.x) >= railHW,
    `seated wrist must sit on the rail edge/cap (wrist x ${w.x.toFixed(3)} vs rail ${railHW.toFixed(3)})`,
  );
  assert.ok(
    Math.abs(w.x) - seated.kneeX >= 0.03,
    `seated wrists must sit outboard of the knees (wrist x ${w.x.toFixed(3)} vs knee ${seated.kneeX.toFixed(3)})`,
  );
  for (const rig of [left, right]) {
    for (const { p } of skinnedArmPoints(rig)) {
      assert.equal(insideHull(p), false, `seated arm vertex inside hull at ${p.toArray().join(",")}`);
      assert.ok(hullClearance(p) > 0, `seated arm vertex not clear of hull (${hullClearance(p).toFixed(4)})`);
      if (rig.side > 0) {
        assert.ok(p.x > 0.02, `right seated arm crossed centreline (x=${p.x.toFixed(3)})`);
      } else {
        assert.ok(p.x < -0.02, `left seated arm crossed centreline (x=${p.x.toFixed(3)})`);
      }
    }
  }

  for (const viewport of VIEWPORTS) {
    const portrait = viewport.name === "portrait";
    const sit = seatedBodyPose(portrait, 0);
    for (const boardPitch of BOARD_PITCHES) {
      const camera = seatedCamera(viewport, sit, boardPitch);
      const tag = `${viewport.name} pitch=${boardPitch}`;
      const { boardGroup: bg, left: l, right: r } = makeRigPair();
      poseArmAndHand(l, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, bg, 1);
      poseArmAndHand(r, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, bg, 1);
      const wP = pitchApply(r.wristWorld, boardPitch).project(camera);
      const kneeP = pitchApply({ x: sit.kneeX, y: sit.kneeY, z: sit.kneeZ }, boardPitch).project(camera);
      assert.ok(
        Math.abs(wP.x) > Math.abs(kneeP.x) + (portrait ? 0.05 : 0.015),
        `${tag}: hands must read on the rails outside the knees (wrist ${Math.abs(wP.x).toFixed(3)} vs knee ${Math.abs(kneeP.x).toFixed(3)})`,
      );
      for (const rig of [l, r]) {
        for (const { p, dom } of skinnedArmPoints(rig)) {
          const q = project(camera, pitchApply(p, boardPitch));
          assert.ok(
            Math.abs(q.x) <= 0.95 && Math.abs(q.y) <= 0.95 && q.z > -1 && q.z < 1,
            `${tag}: seated arm${dom >= 1 ? " forearm/hand" : ""} clipped at frame edge (ndc ${q.x.toFixed(3)}, ${q.y.toFixed(3)})`,
          );
          if (rig.side > 0) assert.ok(p.x > 0.02, `${tag}: right seated arm crossed centreline`);
          if (rig.side < 0) assert.ok(p.x < -0.02, `${tag}: left seated arm crossed centreline`);
        }
      }
    }
  }

  // No snap at the prone -> seated hand-reference hand-off.
  poseArmAndHand(right, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, boardGroup, 0);
  let prevY = right.wristWorld.y;
  for (let i = 1; i <= 20; i++) {
    const sit = i / 20;
    poseArmAndHand(right, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, boardGroup, sit);
    assert.ok(
      Math.abs(right.wristWorld.y - prevY) < 0.05,
      `seated hand ref snaps at sit=${sit.toFixed(2)} (${Math.abs(right.wristWorld.y - prevY).toFixed(4)} m)`,
    );
    prevY = right.wristWorld.y;
  }
});

test("seated rail hands keep readable non-foreshortened fingers in both viewports", () => {
  // Same seated rail pose and shipped cameras as the frustum test above. The
  // old seated hand pointed the fingers down the view ray with a converging
  // splay table and a 3.4 mm contour, welding the four digits into a mitten.
  const params = new Array(10).fill(0);
  sampleArmCycle(0.1, 0.02, params);
  const lowWaterY = () => -0.6;
  for (const viewport of VIEWPORTS) {
    const portrait = viewport.name === "portrait";
    const sit = seatedBodyPose(portrait, 0);
    const { boardGroup, right } = makeRigPair();
    poseArmAndHand(right, params, 0, 1, 0, -0.6, lowWaterY, 1 / 60, boardGroup, 1);
    const camera = seatedCamera(viewport, sit, 0);
    const w = portrait ? 390 : 844;
    const h = portrait ? 844 : 390;
    const scr = (v) => {
      const p = v.clone().project(camera);
      return [(p.x * 0.5 + 0.5) * w, (-p.y * 0.5 + 0.5) * h];
    };
    const focalPx = (h / 2) / Math.tan((camera.fov * Math.PI / 180) / 2);

    const knuckle = REST_HEAD(9).applyMatrix4(right.bones[9].matrix);
    const tip = REST_TAIL(11).applyMatrix4(right.bones[11].matrix);
    const trueLen = knuckle.distanceTo(tip);
    const p0 = scr(knuckle);
    const p1 = scr(tip);
    const projLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const depth = camera.position.distanceTo(knuckle);
    const foreshort = (projLen * depth / focalPx) / trueLen;
    assert.ok(
      foreshort > 0.5,
      `${viewport.name}: seated fingers point down the view ray (foreshortening ${foreshort.toFixed(3)}, projected ${projLen.toFixed(1)} px)`,
    );

    const q = new THREE.Quaternion();
    right.bones[2].matrix.decompose(new THREE.Vector3(), q, new THREE.Vector3());
    const dorsal = new THREE.Vector3(ARM_HAND_Z[0], ARM_HAND_Z[1], ARM_HAND_Z[2])
      .applyQuaternion(q).normalize();
    const toCam = camera.position.clone().sub(right.wristWorld).normalize();
    const dorsalVis = dorsal.dot(toCam);
    assert.ok(
      dorsalVis > 0.55,
      `${viewport.name}: seated hand edge-on to camera (dorsal ${dorsalVis.toFixed(3)})`,
    );

    const tips = right.fingerTipWorld.map(scr);
    let minSep = Infinity;
    for (let f = 0; f < 3; f++) {
      minSep = Math.min(minSep, Math.hypot(tips[f + 1][0] - tips[f][0], tips[f + 1][1] - tips[f][1]));
    }
    assert.ok(minSep > 8, `${viewport.name}: seated fingertips merge (${minSep.toFixed(1)} px)`);

    const points = skinnedArmPoints(right);
    const clouds = [];
    for (let f = 1; f <= 4; f++) {
      const bi0 = 3 + f * 3;
      clouds.push(
        points
          .filter(({ dom }) => dom === bi0 + 1 || dom === bi0 + 2)
          .map(({ p }) => scr(p)),
      );
    }
    let gapMid = Infinity;
    for (let f = 0; f < 3; f++) {
      for (const a of clouds[f]) {
        for (const b of clouds[f + 1]) {
          gapMid = Math.min(gapMid, Math.hypot(a[0] - b[0], a[1] - b[1]));
        }
      }
    }
    const outlinePx = OUTLINE_WIDTH * focalPx / depth;
    const skinGapAfterOutline = gapMid - 2 * outlinePx;
    assert.ok(
      skinGapAfterOutline > 0.8,
      `${viewport.name}: seated finger contour weld (skin gap ${skinGapAfterOutline.toFixed(2)} px, outline ${(2 * outlinePx).toFixed(2)} px)`,
    );

    let maxNdc = 0;
    for (const { p, dom } of points) {
      if (dom < 3) continue;
      const q2 = p.clone().project(camera);
      maxNdc = Math.max(maxNdc, Math.abs(q2.x), Math.abs(q2.y));
    }
    assert.ok(maxNdc <= 0.95, `${viewport.name}: seated hand clipped by frame (max |ndc| ${maxNdc.toFixed(3)})`);
  }
});

test("seated shoulder anchors are invisible torso-root data and match arm roots", () => {
  for (const portrait of [false, true]) {
    const p = seatedBodyPose(portrait, 0);
    for (const side of [-1, 1]) {
      const sh = torsoShoulder(p.torso, side);
      const expectedX = side * p.shoulderX;
      assert.ok(Math.abs(sh.x - expectedX) < 1e-9, "stored shoulder x must match anchor geometry");
      assert.ok(Math.abs(sh.y - p.shoulderY) < 1e-9 && Math.abs(sh.z - p.shoulderZ) < 1e-9);
      const surfaceX =
        TORSO_CAPSULE.radius * TORSO_CAPSULE.xScale * Math.abs(p.torso.scaleX);
      assert.ok(
        Math.abs(sh.x) > surfaceX * 0.85 && Math.abs(sh.x) <= surfaceX + 1e-6,
        `seated shoulder anchor x ${sh.x.toFixed(3)} must sit on the anchor surface ${surfaceX.toFixed(3)}`,
      );
    }
    const { boardGroup, right } = makeRigPair();
    const params = new Array(10).fill(0);
    sampleArmCycle(0.1, 0.02, params);
    poseArmAndHand(right, params, 0, 1, 0, 0, () => 0, 1 / 60, boardGroup, 1);
    const shoulder = REST_HEAD(0).applyMatrix4(right.bones[0].matrix);
    assert.ok(
      Math.abs(shoulder.x - p.shoulderX) < 1e-5 &&
        Math.abs(shoulder.y - p.shoulderY) < 1e-5 &&
        Math.abs(shoulder.z - p.shoulderZ) < 1e-5,
      `arm root (${shoulder.toArray().map((v) => v.toFixed(3))}) out of sync with invisible seated shoulder anchor`,
    );
  }
});

test("prone -> seated and seated -> standing leg blends are smooth and clear the hull", () => {
  for (const portrait of [false, true]) {
    const seated = seatedBodyPose(portrait, 0);
    const stand = standingBodyPose(portrait, 0);
    for (const boardPitch of BOARD_PITCHES) {
      for (const side of [-1, 1]) {
        const range = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
        const transitions = [
          ["prone->seated", false],
          ["seated->standing", true],
        ];
        for (const [name, toStand] of transitions) {
          let worst = Infinity;
          let worstStep = 0;
          let prev = null;
          for (const i of range) {
            const t = i / 20;
            const sitS = toStand ? 1 : t;
            const popUpS = toStand ? t : 0;
            const base = blendedLegAnchors(seated, stand, side, sitS, popUpS);
            const cloud = limbCloudClearance(base, sitS, popUpS);
            assert.equal(
              cloud.inside,
              0,
              `${portrait ? "portrait" : "landscape"} pitch=${boardPitch} ${name} step=${i} side=${side}: limb penetrates hull at ${cloud.worst}`,
            );
            assert.ok(
              cloud.min > 0.002,
              `${portrait ? "portrait" : "landscape"} pitch=${boardPitch} ${name} step=${i} side=${side}: hull clearance ${cloud.min.toFixed(4)} m at ${cloud.worst}`,
            );
            worst = Math.min(worst, cloud.min);
            if (prev) {
              worstStep = Math.max(
                worstStep,
                Math.hypot(base.foot.x - prev.foot.x, base.foot.y - prev.foot.y, base.foot.z - prev.foot.z),
                Math.hypot(base.ankle.x - prev.ankle.x, base.ankle.y - prev.ankle.y, base.ankle.z - prev.ankle.z),
                Math.hypot(base.knee.x - prev.knee.x, base.knee.y - prev.knee.y, base.knee.z - prev.knee.z),
              );
            }
            prev = base;
          }
          assert.ok(worstStep < 0.25, `${name} side=${side}: leg blend jumps ${worstStep.toFixed(3)} m per step`);
        }
      }
    }
    // Endpoints exactly match the canonical poses.
    const prone = proneLegAnchors(1);
    const sitLeg = seatedLegAnchors(seated, 1);
    const upLeg = blendedLegAnchors(seated, stand, 1, 1, 1);
    const standLeg = stand.legs.right;
    handoff("prone->seated start", blendedLegAnchors(seated, stand, 1, 0, 0), prone);
    handoff("prone->seated end", blendedLegAnchors(seated, stand, 1, 1, 0), sitLeg);
    handoff("seated->standing end", upLeg, standLeg);
    assert.equal(prone.footPitch, 0, "prone feet stay flat/tucked");
    assert.equal(standLeg.footPitch, 0, "standing feet stay flat on the deck");
    assert.ok(sitLeg.footPitch < -0.4, "seated feet hang toes-down underwater");
  }
});

function handoff(label, a, b) {
  for (const key of ["hip", "knee", "ankle", "foot"]) {
    assert.ok(
      Math.abs(a[key].x - b[key].x) < 1e-9 &&
        Math.abs(a[key].y - b[key].y) < 1e-9 &&
        Math.abs(a[key].z - b[key].z) < 1e-9,
      `${label}: ${key} anchor mismatch`,
    );
  }
  assert.ok(Math.abs(a.footYaw - b.footYaw) < 1e-9, `${label}: footYaw mismatch`);
  assert.ok(Math.abs(a.footPitch - b.footPitch) < 1e-9, `${label}: footPitch mismatch`);
}

test("standing rig is complete: shared limbs, deck feet, invisible torso anchors, attached arms", () => {
  const stand = standingBodyPose(false, 0);
  const standPortrait = standingBodyPose(true, 0);
  const lUpper = REST_HEAD(0).distanceTo(REST_HEAD(1));
  const lFore = REST_HEAD(1).distanceTo(REST_HEAD(2));
  assert.equal(stand.footScale, BODY_LIMBS.footScale);
  assert.equal(stand.footSoleOffset, BODY_LIMBS.footSoleOffset);
  assert.ok(stand.legs.left.foot.z < stand.legs.right.foot.z, "left/front foot ahead of right");
  for (const side of ["left", "right"]) {
    const leg = stand.legs[side];
    const thigh = Math.hypot(
      leg.knee.x - leg.hip.x, leg.knee.y - leg.hip.y, leg.knee.z - leg.hip.z,
    );
    const shin = Math.hypot(
      leg.ankle.x - leg.knee.x, leg.ankle.y - leg.knee.y, leg.ankle.z - leg.knee.z,
    );
    assert.ok(Math.abs(thigh - BODY_LIMBS.thigh) < 1e-6, `${side}: thigh length ${thigh}`);
    assert.ok(Math.abs(shin - BODY_LIMBS.shin) < 1e-6, `${side}: shin length ${shin}`);
    assert.ok(leg.knee.y < leg.hip.y - 0.02, `${side}: knee must stay below the hip`);
    assert.ok(leg.knee.y > leg.ankle.y + 0.05, `${side}: knee above the ankle`);
    assert.ok(
      leg.ankle.y - deckSurfaceY(leg.ankle.z) >= 0.06,
      `${side}: standing ankle must clear the deck`,
    );
    const soleY = leg.foot.y + stand.footSoleOffset;
    assert.ok(
      Math.abs(soleY - deckSurfaceY(leg.foot.z) - 0.004) < 0.002,
      `${side}: standing sole must rest 4 mm above the deck`,
    );
    assert.ok(
      Math.abs((leg.ankle.z - leg.foot.z) - BODY_LIMBS.footForward) < 1e-6,
      `${side}: foot origin must sit footForward ahead of the ankle`,
    );
    assert.ok(
      (side === "left" ? leg.footYaw > 0 : leg.footYaw < 0),
      `${side}: standing foot must splay outward`,
    );
    assert.equal(leg.footPitch, 0, `${side}: standing foot behaviour unchanged (flat)`);
  }
  // Invisible torso anchor data still positions the standing shoulders below
  // the eye; it is never mounted as a rendered torso mesh (static check above).
  const torso = stand.torso;
  const half = TORSO_CAPSULE.halfHeight * torso.scaleY;
  const top = torso.y + half * Math.cos(torso.rotX);
  assert.ok(top < stand.eyeY && stand.eyeY - top >= 0.03, "invisible torso anchor stays below the eye");
  for (const [side, key] of [[-1, "left"], [1, "right"]]) {
    const sh = torsoShoulder(torso, side);
    const stored = stand.shoulders[key];
    assert.ok(
      Math.abs(sh.x - stored.x) < 1e-9 &&
        Math.abs(sh.y - stored.y) < 1e-9 &&
        Math.abs(sh.z - stored.z) < 1e-9,
      `standing ${key} shoulder must sit on the invisible torso anchor surface`,
    );
    assert.ok(
      stand.eyeY - stored.y >= 0.12 && stand.eyeY - stored.y <= 0.25,
      `standing ${key} shoulder must sit under the eye by a neck+head (got ${(stand.eyeY - stored.y).toFixed(3)})`,
    );
    const surfaceX = TORSO_CAPSULE.radius * TORSO_CAPSULE.xScale * torso.scaleX;
    assert.ok(
      Math.abs(stored.x) > surfaceX * 0.85 && Math.abs(stored.x) <= surfaceX + 1e-6,
      `standing ${key} shoulder x must be on the anchor surface`,
    );
  }
  assert.ok(
    Math.abs(stand.eyeY - standPortrait.eyeY) < 1e-9 &&
      Math.abs(stand.legs.left.foot.z - standPortrait.legs.left.foot.z) < 1e-9,
    "standing anchors are one skeleton for both orientations",
  );
  // Standing arms are present, attached to the standing shoulder anchors, and
  // keep exact bone lengths with relaxed hands beside the hips.
  const { boardGroup, right } = makeRigPair();
  const params = new Array(10).fill(0);
  sampleArmCycle(0, 0, params);
  poseArmAndHand(right, params, 0, 1, 1, 0, () => 0, 1 / 60, boardGroup, 0);
  const s = REST_HEAD(0).applyMatrix4(right.bones[0].matrix);
  const e = REST_HEAD(1).applyMatrix4(right.bones[1].matrix);
  const w = REST_HEAD(2).applyMatrix4(right.bones[2].matrix);
  const expect = stand.shoulders.right;
  assert.ok(
    Math.abs(s.x - expect.x) < 1e-5 &&
      Math.abs(s.y - expect.y) < 1e-5 &&
      Math.abs(s.z - expect.z) < 1e-5,
    `standing arm root out of sync with invisible shoulder anchor: ${s.toArray().map((v) => v.toFixed(3))}`,
  );
  assert.ok(Math.abs(s.distanceTo(e) - lUpper) < 1e-5, "standing upper arm length");
  assert.ok(Math.abs(e.distanceTo(w) - lFore) < 1e-5, "standing forearm length");
  assert.ok(s.x > 0 && e.x > 0 && w.x > 0, "standing right arm must stay on its own side");
  assert.ok(
    w.y - deckSurfaceY(w.z) >= 0.15,
    `standing wrist must sit clear above the deck (got ${(w.y - deckSurfaceY(w.z)).toFixed(3)} m)`,
  );
});

test("prone portrait rest hand reads inside the frame, arms stay own-side, no width shrink", () => {
  const { boardGroup, left, right } = makeRigPair();
  const params = new Array(10).fill(0);
  // Shipped portrait prone camera: FOV 84 + 18 = 102, eye z = 0.04,
  // framing lift 0.085 below BASE_GAZE_PITCH.
  const camera = new THREE.PerspectiveCamera(102, 390 / 844, 0.05, 1100);
  const pitch = BASE_GAZE_PITCH - 0.085;
  camera.position.set(0, 0.45, 0.04);
  camera.lookAt(0, 0.45 - Math.sin(pitch), 0.04 - Math.cos(pitch));
  camera.updateMatrixWorld(true);

  const checkArms = (blend, u, label) => {
    sampleArmCycle(u, blend, params);
    for (const rig of [left, right]) {
      // widthScale is deliberately ignored: 0.55 must equal 1.
      poseArmAndHand(rig, params, 0, 0.55, 0, 0, () => 0, 1 / 60, boardGroup, 0);
      const wrist55 = rig.wristWorld.clone();
      poseArmAndHand(rig, params, 0, 1, 0, 0, () => 0, 1 / 60, boardGroup, 0);
      assert.ok(wrist55.distanceTo(rig.wristWorld) < 1e-9, `${label}: widthScale must be ignored`);
      const points = skinnedArmPoints(rig);
      for (const { p } of points) {
        if (rig.side > 0) {
          assert.ok(p.x > 0.02, `${label}: right prone arm crossed centreline (${p.x.toFixed(3)})`);
        } else {
          assert.ok(p.x < -0.02, `${label}: left prone arm crossed centreline (${p.x.toFixed(3)})`);
        }
      }
      if (blend === 0) {
        // A-deck rest: hand/wrist vertices fully inside the portrait frame;
        // the forearm sheath may run out the lower edge (see arms.test.mjs).
        const hand = points.filter(({ dom }) => dom >= 2);
        assert.ok(hand.length > 0, `${label}: arm must have hand vertices`);
        for (const { p } of hand) {
          const q = project(camera, p);
          assert.ok(
            Math.abs(q.x) <= 0.95 && Math.abs(q.y) <= 0.95 && q.z > -1 && q.z < 1,
            `${label}: portrait rest hand off screen (ndc ${q.x.toFixed(3)}, ${q.y.toFixed(3)})`,
          );
        }
      }
    }
  };

  // Rest (paddleBlend 0).
  for (let i = 0; i < 4; i++) checkArms(0, i / 4, `rest u=${(i / 4).toFixed(2)}`);
  // Recovery arc (u 0.45..0.85, paddleBlend 1).
  for (let i = 0; i <= 40; i++) {
    const u = 0.45 + i * 0.01;
    checkArms(1, u, `recovery u=${u.toFixed(2)}`);
  }
});
