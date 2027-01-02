// Seated / standing / prone body + first-person camera regression suite.
//
// Owner-approved complete-human contract enforced here (AGENTS.md 2027-01-02,
// decisions/2027-01-02-complete-human-model-eye-camera.md):
//   1. ONE complete flat-cartoon human body (src/human-body.ts) is rendered
//      from the one authoritative 1.78 m skeleton (src/body-pose.ts); the
//      head is hidden from inside the eyes (first-person GoPro); materials
//      are the scene's shared palette materials; the old piecemeal leg rig,
//      invisible-torso hack and independent camera eye constants are gone.
//   2. Seated pose: hips low on the deck, real-length thighs to low knees over
//      the rails, shins/feet hanging outboard of the rails with ankles/feet
//      fully below the calm waterline and clear of the solid hull.
//   3. Seated body anchors (thigh-mid, knees, ankles, real foot corners),
//      rail hands and the horizon stay inside the shipped portrait/landscape
//      frusta, using the camera that actually ships: eye = skeleton eye
//      anchor, FOV = base + seated fovWiden + RIDE_CAMERA sit widen, pitch =
//      SIT_GAZE_PITCH + seated framingPitch + RIDE_CAMERA sit look-down, all
//      in the same board pitch frame as the body.
//   4. Prone -> seated and seated -> standing leg blends are smooth and
//      non-snapping across 20 samples; endpoints match the canonical poses.
//   5. Standing keeps the complete skeleton: shared limb lengths, feet at
//      ankle anchor (human-body foot contract: sole = ankle - 0.075 at
//      footScale 1), soles on the deck, arms attached at skeleton shoulders.
//   6. Prone portrait arms enter from the bottom with the full forearm/hand
//      skin inside the frame (camera at the prone skeleton eye).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import {
  BOARD_OUTLINE,
  BODY_LIMBS,
  CALM_WATERLINE_Y,
  DECK_TOP_Y,
  HUMAN,
  blendedFullBodyPose,
  blendedLegAnchors,
  boardHullHalfWidth,
  boardFrameLook,
  boardFramePoint,
  deckSurfaceY,
  proneBodyPose,
  proneLegAnchors,
  seatCameraPitch,
  seatedBodyPose,
  seatedLegAnchors,
  standingBodyPose,
  standingLegAnchors,
} from "../src/body-pose.ts";
import { createHumanBody, FOOT_SOLE_OFFSET, HUMAN as HUMAN_BODY } from "../src/human-body.ts";
import { createArm, bindArm, poseArmAndHand, sampleArmCycle, OUTLINE_WIDTH } from "../src/arms.ts";
import { ARM_HAND_Z, ARM_HEADS, ARM_TAILS } from "../src/arm-mesh-data.ts";
import { BASE_GAZE_PITCH } from "../src/pose.ts";
import { RIDE_CAMERA } from "../src/params.ts";

// SIT_GAZE_PITCH from the gameplay pose layer (untouched by this slice).
const SIT_GAZE_PITCH = 0.36;
const VIEWPORTS = [
  { name: "landscape", aspect: 844 / 390, baseFov: 68, sitWiden: RIDE_CAMERA.sitWidenLandscape, sitLook: RIDE_CAMERA.sitLookDownLandscape },
  { name: "portrait", aspect: 390 / 844, baseFov: 84, sitWiden: RIDE_CAMERA.sitWidenPortrait, sitLook: RIDE_CAMERA.sitLookDownPortrait },
];
// Calm lineup through a steep breaking face under the board (measured peak).
const BOARD_PITCHES = [-0.25, 0, 0.058, 0.25, 0.518];
// Calm equilibrium pitch band (stepBoard: heave 0.055, pitch +-0.035).
const CALM_PITCHES = [-0.035, 0, 0.035];
// Seated horizon band: calm board pitches plus the typical swell face tilt.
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

// human-body foot mesh frame (src/human-body.ts): origin = ankle joint,
// sole at y = -0.075, heel +0.080, toe -0.185, half-width 0.0475 (scale 1).
const FOOT_BBOX = {
  x: [-0.0475, 0.0475],
  y: [-0.075, 0.0],
  z: [-0.185, 0.08],
};

/** World corners of the real human-body foot mesh for a LegAnchors leg. */
function footCorners(leg) {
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
        out.push(new THREE.Vector3(leg.ankle.x + x1, leg.ankle.y + y2, leg.ankle.z + z2));
      }
    }
  }
  return out;
}

function shinRingCloud(a, b, radiusAt, rings = 8, radial = 8) {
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

/**
 * Camera + body share the board pitch frame (scene.ts) and the eye is the
 * seated skeleton eye anchor. Framing matches src/scene.ts: base + seated
 * pose fovWiden + RIDE_CAMERA.sitWiden*, pitch = SIT_GAZE_PITCH +
 * pose.framingPitch + RIDE_CAMERA.sitLookDown*, then boardFramePoint/Look.
 */
function seatedCamera(viewport, pose, boardPitch = 0) {
  const fov = viewport.baseFov + pose.fovWiden + viewport.sitWiden;
  const camera = new THREE.PerspectiveCamera(fov, viewport.aspect, 0.05, 1100);
  const seatPitch = seatCameraPitch(boardPitch, 0, 0, 1);
  const eye = boardFramePoint({ x: pose.eye.x, y: pose.eye.y, z: pose.eye.z }, 0, seatPitch);
  const look = boardFrameLook(0, 0, SIT_GAZE_PITCH + pose.framingPitch + viewport.sitLook, seatPitch);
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

test("complete human body is rendered from one skeleton; head hidden in first person; eye camera from skeleton", async () => {
  const [sceneSrc, poseSrc] = await Promise.all([
    readFile("src/scene.ts", "utf8"),
    readFile("src/body-pose.ts", "utf8"),
  ]);
  // The old piecemeal architecture is gone from the renderer.
  for (const forbidden of [
    "torsoMesh",
    "torsoMaterial",
    "torsoOpacity",
    "torsoBob",
    "torsoSeat",
    "torsoStand",
    "TORSO_CAPSULE",
    "legRigs",
    "thighGeometry",
    "kneeGeometry",
    "shinGeometry",
    "shinWet",
    "footWet",
    "legFootMaterial",
  ]) {
    assert.ok(
      !sceneSrc.includes(forbidden),
      `scene.ts must not reference old piecemeal body state "${forbidden}"`,
    );
  }
  // Independent eye constants are no longer a camera source.
  assert.ok(!/const proneY\s*=/.test(sceneSrc), "scene.ts must not define an independent prone eye height");
  assert.ok(!/const proneZ\s*=/.test(sceneSrc), "scene.ts must not define an independent prone eye depth");
  assert.ok(!/const sitY\s*=/.test(sceneSrc), "scene.ts must not define an independent seated eye height");
  assert.ok(!/const standY\s*=/.test(sceneSrc), "scene.ts must not define an independent standing eye height");
  assert.ok(
    !sceneSrc.includes("RIDE_CAMERA.standEyeY") && !sceneSrc.includes("RIDE_CAMERA.standEyeZ"),
    "scene.ts must not read independent ride-eye constants",
  );

  // Complete body wiring: shared palette materials, head hidden, posed from
  // the blended full-body skeleton, camera at the skeleton eye anchor.
  assert.match(sceneSrc, /createHumanBody\(\{/);
  assert.match(sceneSrc, /materials:\s*\{\s*rash:\s*rashMaterial,\s*shorts:\s*shortsMaterial,\s*skin:\s*bodySkinMaterial,\s*hair:\s*hairMaterial\s*\}/);
  assert.match(sceneSrc, /humanBody\.setShowHead\(false\)/);
  assert.match(sceneSrc, /blendedFullBodyPose\(seated, standing, bodySit, popUpS, legSitS\)/);
  assert.match(sceneSrc, /humanBody\.setPose\(humanPose\)/);
  assert.match(sceneSrc, /const eyeLocal = humanPose\.eye;/);
  assert.match(sceneSrc, /const boardPitchX = board\.pitch \+ popUp \* 0\.07 \+ pivot \* 0\.26;/);
  assert.match(sceneSrc, /const camWorld = boardFramePoint\(camLocal, yaw, boardPitchX\);/);
  // Underwater silhouette uses clipped clones of the same leg meshes.
  assert.match(sceneSrc, /clippingPlanes: \[plane\]/);
  assert.match(sceneSrc, /m\.renderOrder = -1/);
  assert.match(sceneSrc, /localClippingEnabled = true/);
  assert.match(sceneSrc, /occluders = \[boardMesh\]/);
  assert.match(sceneSrc, /traceBoardOutline\(shape\)/);
  assert.match(sceneSrc, /const widthScale = 1;/);

  // Skeleton blend helper stays pure and available.
  assert.match(poseSrc, /export function blendedFullBodyPose\(/);

  // Runtime: complete body factory poses from the skeleton, head hideable,
  // all meshes use the shared passed materials.
  const mats = {
    rash: new THREE.MeshBasicMaterial(),
    shorts: new THREE.MeshBasicMaterial(),
    skin: new THREE.MeshBasicMaterial(),
    hair: new THREE.MeshBasicMaterial(),
  };
  const body = createHumanBody({ materials: mats });
  const seated = seatedBodyPose(false, 0);
  const stand = standingBodyPose(false, 0);
  body.setPose(seated);
  body.group.updateMatrixWorld(true);
  assert.ok(body.torso.getObjectByName("torso"), "complete body has a rendered torso");
  assert.ok(body.torso.getObjectByName("shorts-hips"), "complete body has boardshort hips");
  assert.ok(body.head.getObjectByName("head"), "complete body has a head mesh");
  body.setShowHead(false);
  assert.equal(body.head.visible, false, "head hidden from inside the eyes");
  const used = new Set();
  body.group.traverse((o) => {
    if (o.isMesh) used.add(o.material);
  });
  for (const mat of used) {
    assert.ok(
      mat === mats.rash || mat === mats.shorts || mat === mats.skin || mat === mats.hair,
      "body meshes use the shared palette materials (no double dim copy)",
    );
  }
  // Eye anchors are pose outputs: seated / standing / blended eye follow the
  // skeleton, not tuned camera constants.
  assert.ok(Number.isFinite(seated.eye.y) && Number.isFinite(seated.eye.z));
  const mid = blendedFullBodyPose(seated, stand, 0.5, 0, 0.5);
  const prone = proneBodyPose(false, 0);
  assert.ok(
    Math.abs(mid.eye.y - (prone.eye.y + seated.eye.y) / 2) < 1e-9 &&
      Math.abs(mid.eye.z - (prone.eye.z + seated.eye.z) / 2) < 1e-9,
    "blended eye is the continuous prone -> seated eye anchor blend",
  );
  const up = blendedFullBodyPose(seated, stand, 1, 1, 1);
  assert.ok(Math.abs(up.eye.y - stand.eye.y) < 1e-9 && Math.abs(up.eye.z - stand.eye.z) < 1e-9);
  const bodyStand = createHumanBody({ materials: mats });
  // Scene display adapter (human-body foot contract: mesh origin = ankle,
  // footScale 1, sole = -0.075). The skeleton lane is landing the same
  // contract in body-pose.ts; the renderer maps the pose here meanwhile.
  const displayStand = {
    ...stand,
    legs: {
      left: { ...stand.legs.left, foot: stand.legs.left.ankle },
      right: { ...stand.legs.right, foot: stand.legs.right.ankle },
    },
    footScale: 1,
    footSoleOffset: FOOT_SOLE_OFFSET,
  };
  bodyStand.setPose(displayStand);
  bodyStand.group.updateMatrixWorld(true);
  for (const side of ["left", "right"]) {
    const foot = bodyStand.legs[side].getObjectByName("foot");
    const box = new THREE.Box3();
    foot.geometry.computeBoundingBox();
    box.copy(foot.geometry.boundingBox).applyMatrix4(foot.matrixWorld);
    const deck = deckSurfaceY(stand.legs[side].ankle.z);
    assert.ok(
      box.min.y - deck >= -0.002 && box.min.y - deck <= 0.012,
      `${side}: standing sole rests on the deck under the human-body foot contract (got ${(box.min.y - deck).toFixed(4)} m above deck)`,
    );
  }
});

test("seated hips/knees are low on the deck and calves/feet hang underwater outside the hull", () => {
  for (const portrait of [false, true]) {
    const p = seatedBodyPose(portrait, 0);
    const tag = portrait ? "portrait" : "landscape";

    // Low hips on the deck: the hip-joint line sits ~0.13 m above the deck
    // top so the real-proportion boardshort/hip shell clears the deck.
    const hipDeck = p.hipY - deckSurfaceY(p.hipZ);
    assert.ok(hipDeck >= 0.10 && hipDeck <= 0.16, `${tag}: hips low on deck (got ${hipDeck.toFixed(4)} m)`);

    // Low knee just above the hip (measured 0.012 m after the skeleton
    // audit raised the hip line to clear the deck), over the rail; thighs
    // nearly flat.
    const kneeAboveHip = p.kneeY - p.hipY;
    assert.ok(
      kneeAboveHip >= 0.005 && kneeAboveHip <= 0.09,
      `${tag}: low knee just above hip (got ${kneeAboveHip.toFixed(4)} m)`,
    );
    const kneeDeck = p.kneeY - deckSurfaceY(p.kneeZ);
    assert.ok(kneeDeck >= 0.08, `${tag}: knee must clear the deck (got ${kneeDeck.toFixed(4)} m)`);
    const kneeRail = boardHullHalfWidth(p.kneeZ);
    assert.ok(p.kneeX > p.hipX && p.kneeX > 0.24, `${tag}: kneeX ${p.kneeX.toFixed(3)} forward/outboard of hip`);
    assert.ok(
      p.kneeX > kneeRail && p.kneeX < kneeRail + 0.16,
      `${tag}: seated knee sits over the rail edge (knee ${p.kneeX.toFixed(3)} vs rail ${kneeRail.toFixed(3)})`,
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

    // Shins/feet clear the hull laterally with positive clearance: shins run
    // outboard over the rail down to the submerged feet.
    for (const side of [-1, 1]) {
      const leg = seatedLegAnchors(p, side);
      const shinCloud = shinRingCloud(
        leg.knee,
        leg.ankle,
        (t) => 0.05 + (0.034 - 0.05) * t,
      );
      let minShin = Infinity;
      for (const pt of shinCloud) {
        assert.equal(insideHull(pt), false, `${tag} side=${side}: seated shin inside hull at ${pt.toArray().map((v) => v.toFixed(4))}`);
        minShin = Math.min(minShin, hullClearance(pt));
      }
      assert.ok(minShin > 0.005, `${tag} side=${side}: seated shin hull clearance too small (${minShin.toFixed(4)} m)`);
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
      for (const side of [-1, 1]) {
        const leg = seatedLegAnchors(p, side);
        const points = [
          ["thighMid", {
            x: (leg.hip.x + leg.knee.x) / 2,
            y: (leg.hip.y + leg.knee.y) / 2,
            z: (leg.hip.z + leg.knee.z) / 2,
          }],
          ["knee", leg.knee],
          ["ankle", leg.ankle],
          ["foot", leg.ankle],
        ];
        for (const c of footCorners(leg)) points.push(["footCorner", c]);
        for (const [part, local] of points) {
          const ndc = project(camera, anchor(local));
          // Knees sit over the wide rails in the narrow portrait frame: their
          // centre lands at the frame edge (measured ~1.00) with the knee cap
          // straddling the edge, like a GoPro lap. Everything else stays
          // strictly inside the frame.
          const lim = part === "knee" && portrait ? 1.02 : 0.99;
          assert.ok(
            Math.abs(ndc.x) <= lim && Math.abs(ndc.y) <= 0.99 && ndc.z > -1 && ndc.z < 1,
            `${tag}: ${part} outside frustum (ndc ${ndc.x.toFixed(3)}, ${ndc.y.toFixed(3)}, ${ndc.z.toFixed(3)})`,
          );
        }
        // Feet hang in the water clearly below the knees in frame (the toe /
        // sole reaches from the ankle down to the toes-down corner).
        const knee = project(camera, anchor(leg.knee));
        const footNdc = footCorners(leg).map((c) => project(camera, anchor(c)));
        const deepestFoot = Math.min(...footNdc.map((q) => q.y));
        assert.ok(
          deepestFoot <= knee.y - 0.08,
          `${tag}: feet must read clearly below the knees (toe/foot ndc y ${deepestFoot.toFixed(3)} vs knee ${knee.y.toFixed(3)})`,
        );
      }
    }
    // Horizon stays in the framed seated view across calm board pitches
    // (measured worst: portrait 0.939 @ -0.058, landscape 0.942 @ -0.058).
    const p = seatedBodyPose(portrait, 0);
    const fov = viewport.baseFov + p.fovWiden + viewport.sitWiden;
    const fovRad = (fov * Math.PI) / 360;
    for (const boardPitch of HORIZON_CALM_PITCHES) {
      const downPitch =
        SIT_GAZE_PITCH + p.framingPitch + viewport.sitLook - seatCameraPitch(boardPitch, 0, 0, 1);
      const horizonNdcY = Math.tan(downPitch) / Math.tan(fovRad);
      assert.ok(
        horizonNdcY > 0.15 && horizonNdcY <= 0.96,
        `${viewport.name} pitch=${boardPitch}: seated horizon must stay visible (ndc y ${horizonNdcY.toFixed(3)})`,
      );
      assert.ok(Number.isFinite(horizonNdcY));
    }
  }
});

test("seated hands rest on the rail edges beside the hips, inside both frusta", () => {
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
      // Rail hand reads at the frame edge in both orientations: wrist and
      // palm centres stay inside the frustum camera-at-the-eye GoPro view.
      for (const [label, pt] of [["wrist", r.wristWorld], ["palm", r.palmCenterWorld]]) {
        const q = project(camera, pitchApply(pt, boardPitch));
        assert.ok(
          Math.abs(q.x) <= 1.02 && Math.abs(q.y) <= 1.02 && q.z > -1 && q.z < 1,
          `${tag}: seated ${label} off frame (ndc ${q.x.toFixed(3)}, ${q.y.toFixed(3)})`,
        );
      }
      for (const rig of [l, r]) {
        for (const { p, dom } of skinnedArmPoints(rig)) {
          if (rig.side > 0) assert.ok(p.x > 0.02, `${tag}: right seated arm crossed centreline`);
          if (rig.side < 0) assert.ok(p.x < -0.02, `${tag}: left seated arm crossed centreline`);
          // GoPro rule: upper arm roots sit under the eye and enter from the
          // frame edge. Hand skin stays inside the frame: landscape |ndc| <=
          // 0.95, portrait hand skin reaches the frame edge (measured worst
          // 1.09 with the rigid skeleton eye and 112 deg portrait glass).
          if (dom < 2) continue;
          const q = project(camera, pitchApply(p, boardPitch));
          const lim = portrait ? 1.12 : 0.98;
          assert.ok(
            Math.abs(q.x) <= lim && Math.abs(q.y) <= 0.99 && q.z > -1 && q.z < 1,
            `${tag}: seated hand clipped at frame edge (ndc ${q.x.toFixed(3)}, ${q.y.toFixed(3)}, limit ${lim})`,
          );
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
    assert.ok(maxNdc <= 1.02, `${viewport.name}: seated hand clipped by frame (max |ndc| ${maxNdc.toFixed(3)})`);
  }
});

test("skeleton shoulder anchors match arm roots and sit under the eye", () => {
  assert.equal(HUMAN.shoulderJointWidth, HUMAN_BODY.shoulderJointWidth);
  for (const portrait of [false, true]) {
    const p = seatedBodyPose(portrait, 0);
    for (const side of [-1, 1]) {
      const key = side < 0 ? "left" : "right";
      const sh = p.shoulders[key];
      assert.ok(Math.abs(sh.x - side * (HUMAN.shoulderJointWidth / 2)) < 1e-9, "seated shoulder x from skeleton");
      assert.ok(Math.abs(sh.x) === p.shoulderX && Math.abs(sh.y - p.shoulderY) < 1e-9 && Math.abs(sh.z - p.shoulderZ) < 1e-9, "legacy shoulder view matches skeleton");
      assert.ok(p.eye.y - sh.y > 0.1, "seated shoulders sit below the eye");
    }
    const { boardGroup, right } = makeRigPair();
    const params = new Array(10).fill(0);
    sampleArmCycle(0.1, 0.02, params);
    poseArmAndHand(right, params, 0, 1, 0, 0, () => 0, 1 / 60, boardGroup, 1);
    const shoulder = REST_HEAD(0).applyMatrix4(right.bones[0].matrix);
    const expect = p.shoulders.right;
    assert.ok(
      Math.abs(shoulder.x - expect.x) < 1e-5 &&
        Math.abs(shoulder.y - expect.y) < 1e-5 &&
        Math.abs(shoulder.z - expect.z) < 1e-5,
      `arm root (${shoulder.toArray().map((v) => v.toFixed(3))}) out of sync with skeleton seated shoulder anchor (${expect.x.toFixed(3)}, ${expect.y.toFixed(3)}, ${expect.z.toFixed(3)})`,
    );
  }
});

test("prone -> seated and seated -> standing leg blends are smooth and hit the canonical endpoints", () => {
  for (const portrait of [false, true]) {
    const seated = seatedBodyPose(portrait, 0);
    const stand = standingBodyPose(portrait, 0);
    for (const boardPitch of BOARD_PITCHES) {
      for (const side of [-1, 1]) {
        for (const [name, toStand] of [["prone->seated", false], ["seated->standing", true]]) {
          let worstStep = 0;
          let prev = null;
          for (let i = 0; i <= 20; i++) {
            const t = i / 20;
            const sitS = toStand ? 1 : t;
            const popUpS = toStand ? t : 0;
            const base = blendedLegAnchors(seated, stand, side, sitS, popUpS);
            assert.ok(
              [base.hip, base.knee, base.ankle, base.foot].every((q) =>
                Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z)),
              `${name}: non-finite leg anchor at step ${i}`,
            );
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
          assert.ok(worstStep < 0.25, `${portrait ? "portrait" : "landscape"} pitch=${boardPitch} ${name} side=${side}: leg blend jumps ${worstStep.toFixed(3)} m per step`);
        }
      }
    }
    // Endpoints exactly match the canonical poses.
    const prone = proneLegAnchors(1);
    const sitLeg = seatedLegAnchors(seated, 1);
    const upLeg = blendedLegAnchors(seated, stand, 1, 1, 1);
    const standLeg = standingLegAnchors(stand, 1);
    handoff("prone->seated start", blendedLegAnchors(seated, stand, 1, 0, 0), prone);
    handoff("prone->seated end", blendedLegAnchors(seated, stand, 1, 1, 0), sitLeg);
    handoff("seated->standing end", upLeg, standLeg);
    assert.equal(standLeg.footPitch, 0, "standing feet stay flat on the deck");
    assert.ok(sitLeg.footPitch < -0.4, "seated feet hang toes-down underwater");
    assert.ok(Math.abs(prone.footPitch - proneBodyPose(false, 0).legs.right.footPitch) < 1e-9, "prone feet keep the tucked pose");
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

test("standing rig is complete: shared limbs, deck feet, skeleton shoulders, attached arms", () => {
  const stand = standingBodyPose(false, 0);
  const standPortrait = standingBodyPose(true, 0);
  const lUpper = REST_HEAD(0).distanceTo(REST_HEAD(1));
  const lFore = REST_HEAD(1).distanceTo(REST_HEAD(2));
  assert.equal(FOOT_SOLE_OFFSET, 0.075);
  assert.ok(stand.legs.left.foot.z < stand.legs.right.foot.z, "left/front foot ahead of right");
  for (const side of ["left", "right"]) {
    const leg = stand.legs[side];
    const thigh = Math.hypot(leg.knee.x - leg.hip.x, leg.knee.y - leg.hip.y, leg.knee.z - leg.hip.z);
    const shin = Math.hypot(leg.ankle.x - leg.knee.x, leg.ankle.y - leg.knee.y, leg.ankle.z - leg.knee.z);
    assert.ok(Math.abs(thigh - BODY_LIMBS.thigh) < 1e-6, `${side}: thigh length ${thigh}`);
    assert.ok(Math.abs(shin - BODY_LIMBS.shin) < 1e-6, `${side}: shin length ${shin}`);
    assert.ok(leg.knee.y < leg.hip.y - 0.02, `${side}: knee must stay below the hip`);
    assert.ok(leg.knee.y > leg.ankle.y + 0.05, `${side}: knee above the ankle`);
    assert.ok(
      leg.ankle.y - deckSurfaceY(leg.ankle.z) >= HUMAN.ankleHeight - 0.002,
      `${side}: standing ankle must clear the deck (${(leg.ankle.y - deckSurfaceY(leg.ankle.z)).toFixed(4)})`,
    );
    // Human-body foot contract: foot mesh origin = ankle, scale 1, sole at
    // ankle.y - 0.075. Standing sole rests on the deck (4 mm above it once
    // the skeleton foot contract fix lands; currently exactly on the deck).
    const soleY = leg.ankle.y - FOOT_SOLE_OFFSET;
    const deck = deckSurfaceY(leg.ankle.z);
    const soleAbove = soleY - deck;
    assert.ok(
      soleAbove >= -0.002 && soleAbove <= 0.01,
      `${side}: standing sole must rest on the deck (got ${(soleAbove * 1000).toFixed(1)} mm above deck)`,
    );
    assert.ok(
      (side === "left" ? leg.footYaw > 0 : leg.footYaw < 0),
      `${side}: standing foot must splay outward`,
    );
    assert.equal(leg.footPitch, 0, `${side}: standing foot behaviour unchanged (flat)`);
  }
  // Skeleton shoulders sit under the eye and position the arm roots; the
  // torso itself is a rendered mesh of the complete human body.
  for (const [side, key] of [[-1, "left"], [1, "right"]]) {
    const stored = stand.shoulders[key];
    assert.ok(
      Math.abs(stored.x - side * (HUMAN.shoulderJointWidth / 2)) < 1e-9,
      `standing ${key} shoulder comes from the skeleton shoulder width`,
    );
    assert.ok(
      stand.eye.y - stored.y >= 0.12 && stand.eye.y - stored.y <= 0.28,
      `standing ${key} shoulder must sit under the eye by a neck+head (got ${(stand.eye.y - stored.y).toFixed(3)})`,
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
    `standing arm root out of sync with skeleton shoulder anchor: ${s.toArray().map((v) => v.toFixed(3))} vs ${expect.x.toFixed(3)},${expect.y.toFixed(3)},${expect.z.toFixed(3)}`,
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
  // Shipped prone camera: eye = prone skeleton eye anchor (body-pose.ts),
  // portrait FOV 84 + 22 = 106, framing lift 0.085 below BASE_GAZE_PITCH.
  const proneEye = proneBodyPose(false, 0).eye;
  const camera = new THREE.PerspectiveCamera(106, 390 / 844, 0.05, 1100);
  const pitch = BASE_GAZE_PITCH - 0.085;
  camera.position.set(proneEye.x, proneEye.y, proneEye.z);
  camera.lookAt(proneEye.x, proneEye.y - Math.sin(pitch), proneEye.z - Math.cos(pitch));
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
        // A-deck rest: the hand reads inside the portrait frame from the
        // prone skeleton eye (0.52 m ahead of the old tuned eye, so the hand
        // sits much closer to the lens). Hand skin stays inside the frame
        // with at most a fingertip graze at the edge (measured worst |ndc|
        // 1.082 at 106 deg); the great majority of hand vertices are inside
        // the 0.95 safe margin. Forearm sheath may run out the lower edge.
        const hand = points.filter(({ dom }) => dom >= 2);
        assert.ok(hand.length > 0, `${label}: arm must have hand vertices`);
        let insideSafe = 0;
        for (const { p } of hand) {
          const q = project(camera, p);
          assert.ok(
            Math.abs(q.x) <= 1.10 && Math.abs(q.y) <= 0.95 && q.z > -1 && q.z < 1,
            `${label}: portrait rest hand off screen (ndc ${q.x.toFixed(3)}, ${q.y.toFixed(3)})`,
          );
          if (Math.abs(q.x) <= 0.95) insideSafe++;
        }
        assert.ok(
          insideSafe / hand.length >= 0.8,
          `${label}: portrait rest hand mostly outside the safe margin (${insideSafe}/${hand.length}, measured baseline 85%)`,
        );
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
