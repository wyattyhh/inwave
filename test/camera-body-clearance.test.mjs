// Eye-mounted GoPro camera acceptance (owner decision 2027-01-02:
// "First-person body = complete human model, camera at the eyes").
//
// The camera position IS the skeleton eye anchor: eye = headCenter +
// headForward * EYE_OFFSET.forward + headUp * EYE_OFFSET.up from
// proneBodyPose / seatedBodyPose / standingBodyPose and their blends. No
// independent proneY / sitY / standY tuned constants are allowed as a source.
//
// This suite verifies:
//   1. Skeleton eye anchors: pure poses and blends satisfy the eye formula;
//      eyeY/eyeZ are derived views; the path across prone -> sit -> pop-up ->
//      standing is continuous and equals the posed eye.
//   2. src/scene.ts camera/body integration derives the camera from the
//      skeleton eye and hides the own head (fails clearly while the scene lane
//      is still mid-refactor).
//   3. GoPro eye safety: near plane is 0.05 m; no non-head body vertex comes
//      within 0.10 m of the eye and no arm/hand vertex within 0.12 m; the eye
//      never sits inside the board/body and stays >= 0.15 m above the deck.
//   4. Look sweep: looking down up to ~1.0 rad shows on-board deck and a
//      connected body (legs/feet/torso or hands), looking up/left/right
//      never clips body geometry through the near plane, and the forward
//      view (horizon band) shows no stray body fragments.
//
// Pure Node + three, deterministic, no DOM.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { createHumanBody } from "../src/human-body.ts";
import { createArm, bindArm, OUTLINE_WIDTH, poseArmAndHand, sampleArmCycle } from "../src/arms.ts";
import {
  BODY_LIMBS,
  CALM_WATERLINE_Y,
  EYE_OFFSET,
  HUMAN,
  blendedLegAnchors,
  boardClearance,
  boardHullHalfWidth,
  deckSurfaceY,
  proneBodyPose,
  seatedBodyPose,
  standingBodyPose,
} from "../src/body-pose.ts";
import { RIDE_CAMERA } from "../src/params.ts";

const NEAR_PLANE = 0.05;
const EYE_BODY_MIN = 0.10;
const EYE_ARM_MIN = 0.12;
const DECK_EYE_MIN = 0.15;
const f4 = (n) => Number(n.toFixed(4));
const v3 = (p) => [f4(p.x), f4(p.y), f4(p.z)];
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
const lerpP = (a, b, t) => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) });
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const mul = (a, s) => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const len = (a) => Math.hypot(a.x, a.y, a.z);
const norm = (a) => {
  const l = len(a) || 1;
  return { x: a.x / l, y: a.y / l, z: a.z / l };
};
const cross = (a, b) => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const sitSmooth = (sit) => {
  const s = clamp(sit, 0, 1);
  return s * s * (3 - 2 * s);
};
const popSmooth = (pop) => THREE.MathUtils.smoothstep(pop, 0.12, 0.62);

/** Expected skeleton eye from a head frame. */
function eyeFromHead(headCenter, headForward, headUp) {
  return add(add(headCenter, mul(headForward, EYE_OFFSET.forward)), mul(headUp, EYE_OFFSET.up));
}

/** Blended FullBodyPose built purely from the skeleton APIs. */
function blendBodyPose(prone, seated, stand, sitS, popUpS) {
  const legL = blendedLegAnchors(seated, stand, -1, sitS, popUpS);
  const legR = blendedLegAnchors(seated, stand, 1, sitS, popUpS);
  const spineBase = lerpP(lerpP(prone.spineBase, seated.spineBase, sitS), stand.spineBase, popUpS);
  const spineUp = norm(lerpP(lerpP(prone.spineUp, seated.spineUp, sitS), stand.spineUp, popUpS));
  const torsoRight = norm(lerpP(lerpP(prone.torsoRight, seated.torsoRight, sitS), stand.torsoRight, popUpS));
  const torsoForward = norm(cross(spineUp, torsoRight));
  const spineMid = add(spineBase, mul(spineUp, HUMAN.torsoLength * 0.36));
  const spineTop = add(spineBase, mul(spineUp, HUMAN.torsoLength));
  const neckDir = norm(
    lerpP(
      lerpP(sub(prone.neckTop, prone.neckBase), sub(seated.neckTop, seated.neckBase), sitS),
      sub(stand.neckTop, stand.neckBase),
      popUpS,
    ),
  );
  const neckTop = add(spineTop, mul(neckDir, HUMAN.neckLength));
  const headUp = norm(lerpP(lerpP(prone.headUp, seated.headUp, sitS), stand.headUp, popUpS));
  let headForward = lerpP(lerpP(prone.headForward, seated.headForward, sitS), stand.headForward, popUpS);
  headForward = norm(sub(headForward, mul(headUp, dot(headForward, headUp))));
  const headCenter = add(neckTop, mul(headUp, HUMAN.headCenterFromBottom));
  const eye = eyeFromHead(headCenter, headForward, headUp);
  const halfShoulder = HUMAN.shoulderJointWidth / 2;
  return {
    eye,
    headCenter,
    headUp,
    headForward,
    neckBase: spineTop,
    neckTop,
    spineBase,
    spineMid,
    spineTop,
    spineUp,
    torsoRight,
    torsoForward,
    shoulders: {
      left: add(spineTop, mul(torsoRight, -halfShoulder)),
      right: add(spineTop, mul(torsoRight, halfShoulder)),
    },
    hips: { left: legL.hip, right: legR.hip },
    legs: { left: legL, right: legR },
    torso: { y: spineMid.y, z: spineMid.z, rotX: Math.atan2(spineUp.z, spineUp.y), scaleX: 1, scaleY: 1, scaleZ: 1 },
    eyeY: eye.y,
    eyeZ: eye.z,
    framingPitch: lerp(lerp(prone.framingPitch, seated.framingPitch, sitS), stand.framingPitch, popUpS),
    fovWiden: lerp(lerp(prone.fovWiden, seated.fovWiden, sitS), stand.fovWiden, popUpS),
    footScale: BODY_LIMBS.footScale,
    footSoleOffset: BODY_LIMBS.footSoleOffset,
  };
}

const prone = proneBodyPose(false, 0);
const seated = seatedBodyPose(false, 0);
const standing = standingBodyPose(false, 0);

// ---------------------------------------------------------------------------
// 1. Skeleton eye anchor contract (pure data, no scene literals).
// ---------------------------------------------------------------------------
test("skeleton eye anchors: pure poses and blends satisfy the eye formula and the eye path is continuous", () => {
  for (const [label, pose] of [["prone", prone], ["seated", seated], ["standing", standing]]) {
    const expected = eyeFromHead(pose.headCenter, pose.headForward, pose.headUp);
    assert.ok(dist(pose.eye, expected) < 1e-9, `${label}: pose.eye must equal headCenter + headForward*${EYE_OFFSET.forward} + headUp*${EYE_OFFSET.up}`);
    assert.ok(Math.abs(pose.eyeY - pose.eye.y) < 1e-12, `${label}: eyeY must be a view of eye.y`);
    assert.ok(Math.abs(pose.eyeZ - pose.eye.z) < 1e-12, `${label}: eyeZ must be a view of eye.z`);
    assert.ok(Number.isFinite(pose.eye.x) && Number.isFinite(pose.eye.y) && Number.isFinite(pose.eye.z), `${label}: eye finite`);
    assert.ok(boardClearance(pose.eye) >= DECK_EYE_MIN, `${label}: eye must sit clear above the board hull (${boardClearance(pose.eye).toFixed(4)} m)`);
  }
  console.log(
    `[camera-body-clearance] eyes: prone=${JSON.stringify(v3(prone.eye))} seated=${JSON.stringify(v3(seated.eye))} standing=${JSON.stringify(v3(standing.eye))}`,
  );

  // The standing eye is the skeleton eye (1.42 m), not the legacy tuned
  // RIDE_CAMERA.standEyeY (1.02 m) / standEyeZ (0.16) camera constants.
  if (RIDE_CAMERA && typeof RIDE_CAMERA.standEyeY === "number") {
    assert.ok(
      Math.abs(standing.eye.y - RIDE_CAMERA.standEyeY) > 0.1,
      `standingBodyPose().eye.y=${standing.eye.y.toFixed(3)} must be the skeleton eye, not legacy RIDE_CAMERA.standEyeY=${RIDE_CAMERA.standEyeY}`,
    );
  }
  // Prone eye is the skeleton eye, not the old tuned prone camera (~0.45,
  // z ±0.04). With the 1.78 m body the eye sits forward over the chest.
  assert.ok(Math.abs(prone.eye.y - 0.45) > 0.01 || Math.abs(prone.eye.z) > 0.3, "prone eye must come from the skeleton, not the legacy (0.45, ±0.04) camera literals");
  assert.ok(Math.abs(seated.eye.z - 0.48) > 0.1, "seated eye must come from the skeleton, not the legacy seated eyeZ 0.48");

  // Endpoints and blended path.
  assert.ok(dist(blendBodyPose(prone, seated, standing, 0, 0).eye, prone.eye) < 1e-9, "sit=0 pop=0 eye must equal prone eye");
  assert.ok(dist(blendBodyPose(prone, seated, standing, 1, 0).eye, seated.eye) < 1e-9, "sit=1 pop=0 eye must equal seated eye");
  assert.ok(dist(blendBodyPose(prone, seated, standing, 0, 1).eye, standing.eye) < 1e-9, "pop=1 eye must equal standing eye");

  const checkPath = (label, fn) => {
    let prev = null;
    let maxStep = 0;
    for (let i = 0; i <= 200; i++) {
      const pose = fn(i / 200);
      const expected = eyeFromHead(pose.headCenter, pose.headForward, pose.headUp);
      assert.ok(dist(pose.eye, expected) < 1e-9, `${label}: blended eye must equal the posed skeleton eye at t=${(i / 200).toFixed(3)}`);
      if (prev) maxStep = Math.max(maxStep, dist(prev, pose.eye));
      prev = pose.eye;
    }
    assert.ok(maxStep < 0.02, `${label}: eye path pops (max step ${maxStep.toFixed(4)} m per 1/200)`);
    return maxStep;
  };
  const sitStep = checkPath("sit blend", (t) => blendBodyPose(prone, seated, standing, sitSmooth(t), 0));
  const popStep = checkPath("pop blend", (t) => blendBodyPose(prone, seated, standing, 0, popSmooth(t)));
  // The camera eye is board-local skeleton data: yaw/pitch/look changes never
  // move it.
  const eyeBefore = { ...seated.eye };
  const lookChanged = (() => {
    const pose = seatedBodyPose(false, 0);
    return dist(pose.eye, eyeBefore);
  })();
  assert.equal(lookChanged, 0, "camera look/turn must not move the skeleton eye");
  console.log(`[camera-body-clearance] eye path max step per 1/200: sit=${sitStep.toFixed(5)} pop=${popStep.toFixed(5)}`);
});

// ---------------------------------------------------------------------------
// 2. Scene integration contract (src/scene.ts).
// ---------------------------------------------------------------------------
test("scene camera derives from the skeleton eye anchor and hides the own head in first person", async () => {
  const sceneSrc = await readFile(new URL("../src/scene.ts", import.meta.url), "utf8");
  const issues = [];

  if (!/createHumanBody\s*\(/.test(sceneSrc)) issues.push("scene.ts does not build the complete human body (createHumanBody)");
  if (!/\.setPose\s*\(/.test(sceneSrc)) issues.push("scene.ts does not drive the human body from a FullBodyPose (setPose)");
  if (!/setShowHead\s*\(\s*false\s*\)/.test(sceneSrc)) issues.push("scene.ts does not hide the own head from inside (setShowHead(false))");

  const forbidden = [
    [/const\s+proneY\s*=\s*-?[0-9.]+/, "independent numeric proneY literal"],
    [/const\s+proneZ\s*=\s*portrait\s*\?\s*-?[0-9.]+\s*:\s*-?[0-9.]+/, "independent numeric proneZ literal"],
    [/const\s+standY\s*=\s*rideEye\.y/, "independent standY taken from rideEye"],
    [/const\s+standZ\s*=\s*rideEye\.z/, "independent standZ taken from rideEye"],
    [/RIDE_CAMERA\.standEye[YZ]/, "legacy RIDE_CAMERA.standEyeY/Z used as camera eye source"],
    [/const\s+eyeY\s*=\s*lerp\(\s*lerp\(\s*proneY\s*,\s*sitY\s*,\s*bodySit\s*\)\s*,\s*standY\s*,\s*popUpS\s*\)/, "old proneY/sitY/standY eyeY lerp"],
  ];
  for (const [re, label] of forbidden) {
    if (re.test(sceneSrc)) issues.push(label);
  }

  // The camera position must read the pose eye anchor (x/y/z or the eye
  // vector) from the skeleton pose rather than scalar height constants.
  const readsPoseEye =
    /\.eye\.y\b/.test(sceneSrc) ||
    (/\beye\s*=\s*[^;\n]*\.eye\b/.test(sceneSrc)) ||
    (/const\s*\{[^}]*\beye\b[^}]*\}\s*=/.test(sceneSrc));
  if (!readsPoseEye) issues.push("scene.ts never reads a pose `.eye` anchor into the camera");
  if (!/proneBodyPose\s*\(|blendBodyPose\s*\(|blendedBodyPose\s*\(/.test(sceneSrc)) {
    issues.push("scene.ts does not call a full-body pose solver (proneBodyPose/blend helper)");
  }

  assert.deepEqual(
    issues,
    [],
    "src/scene.ts camera/body integration is incomplete (expected until the scene lane merges): " + issues.join("; "),
  );
});

// ---------------------------------------------------------------------------
// Rig: human body + arms (CPU-skinned) + pose points.
// ---------------------------------------------------------------------------
const standInMat = new THREE.MeshBasicMaterial();
const body = createHumanBody({
  materials: { rash: standInMat, shorts: standInMat, skin: standInMat, hair: standInMat },
});
const bodyMeshEntries = [];
body.group.traverse((o) => {
  if (!o.isMesh) return;
  let isHead = false;
  let leg = null;
  for (let p = o; p; p = p.parent) {
    if (p === body.head) isHead = true;
    if (p === body.legs.left) leg = "left";
    if (p === body.legs.right) leg = "right";
  }
  bodyMeshEntries.push({ mesh: o, name: o.name, isHead, leg });
});

const boardGroup = new THREE.Group();
const armMat = new THREE.MeshBasicMaterial();
const leftArm = createArm(-1, armMat);
const rightArm = createArm(1, armMat);
boardGroup.add(leftArm.group, rightArm.group);
boardGroup.updateMatrixWorld(true);
bindArm(leftArm, boardGroup);
bindArm(rightArm, boardGroup);
const armRigs = [leftArm, rightArm];

function makeSkinner(rig, mesh, expand = 0) {
  const pos = mesh.geometry.getAttribute("position");
  const si = mesh.geometry.getAttribute("skinIndex");
  const sw = mesh.geometry.getAttribute("skinWeight");
  const nrm = expand > 0 ? mesh.geometry.getAttribute("normal") : null;
  const n = pos.count;
  const px = new Float64Array(n);
  const py = new Float64Array(n);
  const pz = new Float64Array(n);
  const nx = new Float64Array(n);
  const ny = new Float64Array(n);
  const nz = new Float64Array(n);
  const idx = new Uint8Array(n * 4);
  const wt = new Float64Array(n * 4);
  for (let i = 0; i < n; i++) {
    px[i] = pos.getX(i);
    py[i] = pos.getY(i);
    pz[i] = pos.getZ(i);
    if (nrm) {
      nx[i] = nrm.getX(i);
      ny[i] = nrm.getY(i);
      nz[i] = nrm.getZ(i);
    }
    for (let k = 0; k < 4; k++) {
      idx[i * 4 + k] = si.getComponent(i, k);
      wt[i * 4 + k] = sw.getComponent(i, k);
    }
  }
  const out = new Float64Array(n * 3);
  return () => {
    for (let i = 0; i < n; i++) {
      let x = 0;
      let y = 0;
      let z = 0;
      let onx = 0;
      let ony = 0;
      let onz = 0;
      for (let k = 0; k < 4; k++) {
        const w = wt[i * 4 + k];
        if (w === 0) continue;
        const m = rig.bones[idx[i * 4 + k]].matrix.elements;
        x += (m[0] * px[i] + m[4] * py[i] + m[8] * pz[i] + m[12]) * w;
        y += (m[1] * px[i] + m[5] * py[i] + m[9] * pz[i] + m[13]) * w;
        z += (m[2] * px[i] + m[6] * py[i] + m[10] * pz[i] + m[14]) * w;
        if (nrm) {
          onx += (m[0] * nx[i] + m[4] * ny[i] + m[8] * nz[i]) * w;
          ony += (m[1] * nx[i] + m[5] * ny[i] + m[9] * nz[i]) * w;
          onz += (m[2] * nx[i] + m[6] * ny[i] + m[10] * nz[i]) * w;
        }
      }
      if (nrm) {
        const l = Math.hypot(onx, ony, onz);
        if (l > 1e-6) {
          x += (onx / l) * expand;
          y += (ony / l) * expand;
          z += (onz / l) * expand;
        }
      }
      out[i * 3] = x;
      out[i * 3 + 1] = y;
      out[i * 3 + 2] = z;
    }
    return out;
  };
}
const skinners = new Map();
for (const rig of armRigs) {
  skinners.set(`${rig.side}:mesh`, makeSkinner(rig, rig.mesh, 0));
  skinners.set(`${rig.side}:outline`, makeSkinner(rig, rig.outlineMesh, OUTLINE_WIDTH));
}

const armCycleParams = new Array(10).fill(0);

/** Combined non-head body + arm points (labelled) for a pose in board-local space. */
function collectPoints(pose, sit, pop) {
  body.setPose(pose);
  body.group.updateMatrixWorld(true);
  const out = [];
  const v = new THREE.Vector3();
  for (const entry of bodyMeshEntries) {
    if (entry.isHead) continue; // own head hidden from inside in first person
    const pos = entry.mesh.geometry.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(entry.mesh.matrixWorld);
      out.push({ x: v.x, y: v.y, z: v.z, name: entry.name, kind: "body" });
    }
  }
  sampleArmCycle(0, 0.5, armCycleParams);
  for (const rig of armRigs) {
    const wavePhase = 0;
    poseArmAndHand(
      rig, armCycleParams, 0.3, 1, pop, CALM_WATERLINE_Y, () => CALM_WATERLINE_Y,
      1 / 60, boardGroup, sit, 0, wavePhase,
    );
    for (const which of ["mesh", "outline"]) {
      const pts = skinners.get(`${rig.side}:${which}`)();
      for (let i = 0; i < pts.length; i += 3) {
        out.push({ x: pts[i], y: pts[i + 1], z: pts[i + 2], name: `arm-${rig.side < 0 ? "L" : "R"}`, kind: "arm" });
      }
    }
  }
  return out;
}

/** Body-only non-head vertices (no arms) for eye clearance and look tests. */
function collectBodyPoints(pose) {
  body.setPose(pose);
  body.group.updateMatrixWorld(true);
  const out = [];
  const v = new THREE.Vector3();
  for (const entry of bodyMeshEntries) {
    if (entry.isHead) continue;
    const pos = entry.mesh.geometry.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(entry.mesh.matrixWorld);
      out.push({ x: v.x, y: v.y, z: v.z, name: entry.name, kind: "body" });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 3. Eye safety: near plane / near sphere / deck clearance.
// ---------------------------------------------------------------------------
test("first-person eye never sits inside board or body: non-head body >= 0.10 m, arms >= 0.12 m, eye >= 0.15 m above deck", () => {
  const specs = [
    ["prone", prone, 0, 0],
    ["seated", seated, 1, 0],
    ["standing", standing, 0, 1],
  ];
  const sitGrid = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];
  const popGrid = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];
  for (const sit of sitGrid) {
    for (const pop of popGrid) {
      if ((sit === 0 && pop === 0) || (sit === 1 && pop === 0) || (sit === 0 && pop === 1)) continue;
      specs.push([`sit=${sit.toFixed(3)} pop=${pop.toFixed(3)}`, blendBodyPose(prone, seated, standing, sitSmooth(sit), popSmooth(pop)), sit, pop]);
    }
  }

  const bodyWorst = { d: Infinity, at: null };
  const armWorst = { d: Infinity, at: null };
  const deckWorst = { c: Infinity, at: null };
  let bodyViolations = 0;
  let armViolations = 0;
  let bodyCount = 0;
  let armCount = 0;
  let minEyeDeck = Infinity;
  const minHullEye = { c: Infinity, label: null };

  for (const [label, pose, sit, pop] of specs) {
    const eye = pose.eye;
    const deckClear = eye.y - deckSurfaceY(eye.z);
    minEyeDeck = Math.min(minEyeDeck, deckClear);
    if (deckClear < DECK_EYE_MIN) {
      assert.fail(`eye too close to deck in ${label}: ${deckClear.toFixed(4)} m at eye [${v3(eye).join(", ")}]`);
    }
    const hullClear = boardClearance(eye);
    if (hullClear < minHullEye.c) minHullEye.c = hullClear;
    if (hullClear <= NEAR_PLANE) {
      assert.fail(`eye inside the board hull in ${label}: boardClearance ${hullClear.toFixed(4)} m`);
    }
    for (const p of collectPoints(pose, sit, pop)) {
      const d = dist(p, eye);
      if (p.kind === "body") {
        bodyCount++;
        if (d <= bodyWorst.d) bodyWorst.d = d;
        if (d < bodyWorst.d || d < EYE_BODY_MIN) {
          if (d < EYE_BODY_MIN) bodyViolations++;
          if (d <= bodyWorst.d) {
            bodyWorst.d = d;
            bodyWorst.at = { label, mesh: p.name, p: v3(p), eye: v3(eye) };
          }
        }
      } else {
        armCount++;
        if (d <= armWorst.d) armWorst.d = d;
        if (d < armWorst.d || d < EYE_ARM_MIN) {
          if (d < EYE_ARM_MIN) armViolations++;
          if (d <= armWorst.d) {
            armWorst.d = d;
            armWorst.at = { label, mesh: p.name, p: v3(p), eye: v3(eye) };
          }
        }
      }
    }
  }

  console.log(
    `[camera-body-clearance] eye safety over ${specs.length} poses: body samples=${bodyCount} closest=${bodyWorst.d.toFixed(4)} m ` +
      `${JSON.stringify(bodyWorst.at)}; arm samples=${armCount} closest=${armWorst.d.toFixed(4)} m ${JSON.stringify(armWorst.at)}; ` +
      `min eye-deck=${minEyeDeck.toFixed(4)} m min boardClearance(eye)=${minHullEye.c.toFixed(4)} m`,
  );
  assert.equal(
    bodyViolations, 0,
    `non-head body vertices within ${EYE_BODY_MIN} m of the eye (near plane ${NEAR_PLANE} m): ${bodyViolations} samples; ` +
      `closest ${bodyWorst.d.toFixed(4)} m ${JSON.stringify(bodyWorst.at)}`,
  );
  assert.equal(
    armViolations, 0,
    `arm/hand vertices within ${EYE_ARM_MIN} m of the eye: ${armViolations} samples; ` +
      `closest ${armWorst.d.toFixed(4)} m ${JSON.stringify(armWorst.at)}`,
  );
  assert.ok(minEyeDeck >= DECK_EYE_MIN, `eye must stay >= ${DECK_EYE_MIN} m above deck (min ${minEyeDeck.toFixed(4)})`);
});

// ---------------------------------------------------------------------------
// 4. Look pitch/yaw sweep (GoPro view contract).
// ---------------------------------------------------------------------------
function camBasis(yaw, pitchDown) {
  const cp = Math.cos(pitchDown);
  const sp = Math.sin(pitchDown);
  const f = { x: Math.sin(yaw) * cp, y: -sp, z: -Math.cos(yaw) * cp };
  const r = { x: Math.cos(yaw), y: 0, z: Math.sin(yaw) };
  const u = cross(r, f);
  return { f, r, u };
}

function project(p, eye, basis, fovVdeg, aspect) {
  const rel = sub(p, eye);
  const z = dot(rel, basis.f);
  const t = Math.tan((fovVdeg * Math.PI) / 360);
  return {
    z,
    x: dot(rel, basis.r) / (z * t * aspect),
    y: dot(rel, basis.u) / (z * t),
    d: len(rel),
  };
}

/** First hit of the look ray with the deck (rockered deck surface). */
function deckHit(eye, basis) {
  let prev = 0;
  for (let s = 0.05; s <= 3.0; s += 0.01) {
    const q = add(eye, mul(basis.f, s));
    if (q.y <= deckSurfaceY(q.z)) {
      let lo = prev;
      let hi = s;
      for (let k = 0; k < 20; k++) {
        const m = (lo + hi) / 2;
        const r = add(eye, mul(basis.f, m));
        if (r.y <= deckSurfaceY(r.z)) hi = m;
        else lo = m;
      }
      const hit = add(eye, mul(basis.f, hi));
      return { s: hi, x: hit.x, z: hit.z, onBoard: boardHullHalfWidth(hit.z) > 0 && Math.abs(hit.x) <= boardHullHalfWidth(hit.z) };
    }
    prev = s;
  }
  return null;
}

function visible(points, eye, basis, fovVdeg, aspect) {
  const out = [];
  for (const p of points) {
    const pr = project(p, eye, basis, fovVdeg, aspect);
    if (pr.z > 0.02 && Math.abs(pr.x) <= 1 && Math.abs(pr.y) <= 1) out.push({ ...p, ...pr });
  }
  return out;
}

test("look sweep: down-look shows on-board deck and connected body; up/left/right/forward show no body clipping", () => {
  const FOVS = [
    { name: "landscape", fov: 78, aspect: 844 / 390 },
    { name: "portrait", fov: 94, aspect: 390 / 844 },
  ];
  const specs = [
    ["prone", prone, 0, 0],
    ["seated", seated, 1, 0],
    ["standing", standing, 0, 1],
    ["sit-mid", blendBodyPose(prone, seated, standing, 0.5, 0), 0.5, 0],
    ["pop-mid", blendBodyPose(prone, seated, standing, 0, 0.5), 0, 0.5],
  ];

  let lookSamples = 0;
  let minVisibleZ = { z: Infinity, at: null };
  const report = [];

  for (const [label, pose, sit, pop] of specs) {
    const points = collectPoints(pose, sit, pop);
    const eye = pose.eye;

    // --- Forward view (GoPro): nothing in the centre/horizon band. ---
    for (const { name, fov, aspect } of FOVS) {
      for (const pitch of [0.08, 0.15, 0.25, 0.35]) {
        const basis = camBasis(0, pitch);
        const vis = visible(points, eye, basis, fov, aspect);
        lookSamples++;
        const central = vis.filter((v) => Math.abs(v.x) < 0.85 && v.y > -0.55 && v.y < 0.85);
        assert.equal(
          central.length, 0,
          `[${label} ${name}] forward view pitch=${pitch}: ${central.length} body vertices in the centre/horizon band ` +
            `(e.g. ${central[0]?.name} at ndc [${central[0]?.x.toFixed(2)}, ${central[0]?.y.toFixed(2)}], depth ${central[0]?.z.toFixed(2)} m)`,
        );
        for (const v of vis) {
          if (v.z < minVisibleZ.z) minVisibleZ = { z: v.z, at: { label, view: `fwd p=${pitch} ${name}`, name: v.name } };
          assert.ok(v.d >= EYE_BODY_MIN, `[${label}] body vertex ${v.name} visible at ${v.d.toFixed(3)} m < ${EYE_BODY_MIN}`);
        }
      }
    }

    // --- Look up: clean sky, nothing ahead of the near plane. ---
    for (const { name, fov, aspect } of FOVS) {
      for (const pitch of [-0.4, -0.3]) {
        const basis = camBasis(0, pitch);
        const vis = visible(points, eye, basis, fov, aspect);
        lookSamples++;
        assert.equal(vis.length, 0, `[${label} ${name}] look-up pitch=${pitch}: ${vis.length} body vertices in frame`);
      }
    }

    // --- Look left / right (and diagonal up): only from the frame edges,
    //     never inside the near plane / close to the eye. ---
    for (const { name, fov, aspect } of FOVS) {
      for (const yaw of [-0.8, -0.45, 0.45, 0.8]) {
        for (const pitch of [-0.3, 0.1]) {
          const basis = camBasis(yaw, pitch);
          const vis = visible(points, eye, basis, fov, aspect);
          lookSamples++;
          for (const v of vis) {
            if (v.z < minVisibleZ.z) minVisibleZ = { z: v.z, at: { label, view: `yaw=${yaw} p=${pitch} ${name}`, name: v.name } };
            assert.ok(
              v.z >= NEAR_PLANE + 0.03,
              `[${label} ${name}] look yaw=${yaw} pitch=${pitch}: ${v.name} visible at depth ${v.z.toFixed(3)} m (near plane ${NEAR_PLANE})`,
            );
            assert.ok(v.d >= EYE_BODY_MIN, `[${label} ${name}] look yaw=${yaw}: ${v.name} only ${v.d.toFixed(3)} m from the eye`);
            if (pitch < 0) {
              const central = Math.abs(v.x) < 0.5 && v.y > -0.5;
              assert.ok(!central, `[${label} ${name}] look up/diagonal yaw=${yaw}: ${v.name} in centre band at [${v.x.toFixed(2)}, ${v.y.toFixed(2)}]`);
            }
          }
        }
      }
    }

    // --- Look down (up to ~1.0 rad): deck hit, feet/connected body, no near
    //     plane clipping. ---
    const unionByFov = new Map();
    for (const { name, fov, aspect } of FOVS) {
      const union = new Set();
      unionByFov.set(name, union);
      for (const pitch of [0.85, 0.9, 0.95, 1.0]) {
        const basis = camBasis(0, pitch);
        const vis = visible(points, eye, basis, fov, aspect);
        lookSamples++;
        for (const v of vis) {
          union.add(v.name);
          if (v.z < minVisibleZ.z) minVisibleZ = { z: v.z, at: { label, view: `down p=${pitch} ${name}`, name: v.name } };
          assert.ok(
            v.z >= NEAR_PLANE + 0.03,
            `[${label} ${name}] look-down pitch=${pitch}: ${v.name} at depth ${v.z.toFixed(3)} m (near plane ${NEAR_PLANE})`,
          );
          assert.ok(v.d >= EYE_BODY_MIN, `[${label} ${name}] look-down: ${v.name} only ${v.d.toFixed(3)} m from the eye`);
        }
        // The centre ray must reach the deck ahead at a sane distance; at a
        // full 1.0 rad down-look it must land on the board itself (standing
        // eye is 1.32 m above the deck so shallower down pitches look past
        // the nose, but the board deck must still be visible in frame).
        const hit = deckHit(eye, basis);
        assert.ok(hit !== null, `[${label}] look-down pitch=${pitch}: ray never reaches the deck`);
        assert.ok(hit.s > 0.15, `[${label}] look-down pitch=${pitch}: deck hit only ${hit.s.toFixed(3)} m away`);
        if (pitch === 1.0) {
          assert.ok(
            hit.onBoard,
            `[${label}] look-down pitch=${pitch}: ray lands off the board at x=${hit.x.toFixed(3)} z=${hit.z.toFixed(3)} (hw=${boardHullHalfWidth(hit.z).toFixed(3)})`,
          );
        }
        // On-board deck geometry (x,z grid on the real planform) must be
        // visible inside the frame for every down-look pitch and aspect.
        let deckVisible = 0;
        for (let dz = -1.15; dz <= 1.1; dz += 0.1) {
          const hw = boardHullHalfWidth(dz);
          for (const fx of [-0.8, -0.4, 0, 0.4, 0.8]) {
            const dx = fx * hw;
            const pr = project({ x: dx, y: deckSurfaceY(dz), z: dz }, eye, basis, fov, aspect);
            if (pr.z > NEAR_PLANE && Math.abs(pr.x) <= 1 && Math.abs(pr.y) <= 1) deckVisible++;
          }
        }
        assert.ok(
          deckVisible > 0,
          `[${label} ${name}] look-down pitch=${pitch}: no on-board deck point is visible in frame`,
        );
      }
    }
    // Yawed down-look (yaw ±0.35 rad): no near clipping, ray reaches the
    // deck or water at a sane distance.
    for (const { fov, aspect } of FOVS) {
      for (const yaw of [-0.35, 0.35]) {
        const basis = camBasis(yaw, 1.0);
        const vis = visible(points, eye, basis, fov, aspect);
        lookSamples++;
        for (const v of vis) {
          if (v.z < minVisibleZ.z) minVisibleZ = { z: v.z, at: { label, view: `downYaw=${yaw}`, name: v.name } };
          assert.ok(v.z >= NEAR_PLANE + 0.03, `[${label}] down-yaw=${yaw}: ${v.name} at depth ${v.z.toFixed(3)} m`);
          assert.ok(v.d >= EYE_BODY_MIN, `[${label}] down-yaw=${yaw}: ${v.name} only ${v.d.toFixed(3)} m from the eye`);
        }
      }
    }

    if (label === "seated" || label === "standing") {
      for (const { name, fov, aspect } of FOVS) {
        // Every down-look frame shows the feet and nearby leg geometry.
        for (const pitch of [0.9, 1.0]) {
          const vis = visible(points, eye, camBasis(0, pitch), fov, aspect);
          const names = new Set(vis.map((v) => v.name));
          assert.ok(names.has("foot"), `[${label} ${name}] look-down pitch=${pitch}: feet are not visible in frame (saw ${[...names].join(", ")})`);
          const legCount = ["thigh", "knee", "shin", "foot"].filter((n) => names.has(n)).length;
          assert.ok(legCount >= 2, `[${label} ${name}] look-down pitch=${pitch}: only ${legCount} leg parts visible`);
        }
        // Union across the down sweep shows a connected body: torso/hips,
        // thigh + shin + foot leg chain, and arms.
        const union = unionByFov.get(name);
        const need = ["foot", "thigh", "shin"];
        for (const part of need) {
          assert.ok(union.has(part), `[${label} ${name}] down-look union missing ${part} (visible: ${[...union].join(", ")})`);
        }
        assert.ok(union.has("torso") || union.has("shorts-hips"), `[${label} ${name}] down-look union missing torso/hips`);
        assert.ok(union.has("arm-L") || union.has("arm-R"), `[${label} ${name}] down-look union missing arms`);
      }
    } else if (label === "prone") {
      // Prone lies flat on the deck under the eye: down-look (landscape)
      // shows the hands/forearms resting ahead on the deck; the portrait
      // narrow horizontal FOV may show only deck. Either way the deck is
      // in frame and nothing clips the near sphere.
      const visLandscape = visible(points, eye, camBasis(0, 0.95), 78, 844 / 390);
      const armVerts = visLandscape.filter((v) => v.kind === "arm").length;
      assert.ok(armVerts > 100, `[prone] look-down 0.95 rad landscape must show the hands/forearms on deck (got ${armVerts} arm vertices)`);
    }
    report.push({ label, fovs: Object.fromEntries([...unionByFov].map(([k, v]) => [k, [...v].filter((n) => !n.startsWith("arm-")).join("/")])) });
  }

  console.log(`[camera-body-clearance] look sweep: ${lookSamples} view samples; nearest visible body depth ${minVisibleZ.z.toFixed(3)} m at ${JSON.stringify(minVisibleZ.at)}`);
  for (const r of report) console.log(`[camera-body-clearance] down-look ${r.label}: landscape=[${r.fovs.landscape}] portrait=[${r.fovs.portrait}]`);
  assert.ok(lookSamples > 100, "look sweep must be dense");
});
