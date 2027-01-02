// Complete human-model no-clipping acceptance (owner rules:
// "Correct-layer rule", "First-person body = complete human model, camera at
// the eyes", GoPro visibility, strict no clipping / 穿模).
//
// This suite drives the REAL module outputs:
//   - createHumanBody() + setPose(FullBodyPose) from src/human-body.ts for
//     torso, boardshorts hips, shoulder caps, neck, head, thighs, knees,
//     shins and feet (every mesh vertex, not a proxy cloud).
//   - proneBodyPose / seatedBodyPose / standingBodyPose + blendedLegAnchors
//     from src/body-pose.ts for the 1.78 m skeleton.
//   - createArm / bindArm / poseArmAndHand / sampleArmCycle from src/arms.ts
//     for the skinned arm + hand mesh and its posed-normal outline shell.
//
// Checks (all strict; every threshold is a hard gate):
//   1. Every human-body mesh vertex clears the solid board hull by >= 0.002 m
//      in prone, seated, standing and across a sit x pop blend grid.
//   2. Endpoint contracts: standing soles rest 4 mm above the deck (never
//      sink), prone legs/feet stay above the deck, seated submerged calves and
//      feet stay outboard of the hull.
//   3. Arms/hands (mesh + outline) never penetrate the body volumes
//      (torso loft, shorts hips shell, shoulder caps, neck, thighs, knees,
//      shins, feet) through prone rest/stroke, seated + wave, standing +
//      brace, and sit/pop transitions (>= 0.002 m clearance).
//   4. First-person eye safety: no non-head body vertex is closer than 0.10 m
//      (near plane is 0.05 m), no arm/hand vertex closer than 0.12 m, and the
//      eye stays above the deck (>= 0.15 m) in every pose and blend.
//
// Pure Node + three, deterministic, no DOM.

import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { createHumanBody } from "../src/human-body.ts";
import { createArm, bindArm, OUTLINE_WIDTH, poseArmAndHand, sampleArmCycle } from "../src/arms.ts";
import {
  BOARD_OUTLINE,
  BODY_LIMBS,
  CALM_WATERLINE_Y,
  DECK_TOP_Y,
  EYE_OFFSET,
  HUMAN,
  blendedLegAnchors,
  boardHullHalfWidth,
  deckSurfaceY,
  proneBodyPose,
  seatedBodyPose,
  seatedLegAnchors,
  standingBodyPose,
  standingLegAnchors,
} from "../src/body-pose.ts";

const CLEAR_MIN = 0.002;
const ARM_BODY_MIN = 0.002;
const EYE_MIN = 0.10;
const ARM_EYE_MIN = 0.12;
const DECK_EYE_MIN = 0.15;
const SIDES = [-1, 1];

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

// ---------------------------------------------------------------------------
// Solid board hull (same definition as body-clipping / body-pose).
// ---------------------------------------------------------------------------
function boardHullBottomAt(z) {
  return BOARD_OUTLINE.hullBottomY + (deckSurfaceY(z) - DECK_TOP_Y);
}

/** Signed clearance from the solid board hull (positive = outside). */
function hullClearance(p) {
  const hw = boardHullHalfWidth(p.z);
  if (hw <= 0) return Infinity;
  const top = deckSurfaceY(p.z);
  const bot = boardHullBottomAt(p.z);
  const side = Math.abs(p.x) - hw;
  if (side < 0 && p.y < top && p.y > bot) {
    return -Math.min(hw - Math.abs(p.x), top - p.y, p.y - bot);
  }
  return Math.max(side, p.y - top, bot - p.y);
}

// ---------------------------------------------------------------------------
// Blended FullBodyPose from the authoritative skeleton anchors (the same
// construction the renderer uses: smoothstepped sit weight -> pop weight).
// ---------------------------------------------------------------------------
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
  const eye = add(add(headCenter, mul(headForward, EYE_OFFSET.forward)), mul(headUp, EYE_OFFSET.up));
  const halfShoulder = HUMAN.shoulderJointWidth / 2;
  const framingPitch = lerp(lerp(prone.framingPitch, seated.framingPitch, sitS), stand.framingPitch, popUpS);
  const fovWiden = lerp(lerp(prone.fovWiden, seated.fovWiden, sitS), stand.fovWiden, popUpS);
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
    framingPitch,
    fovWiden,
    footScale: BODY_LIMBS.footScale,
    footSoleOffset: BODY_LIMBS.footSoleOffset,
  };
}

// ---------------------------------------------------------------------------
// Human-body rig with flat MeshBasicMaterial stand-ins (no textures, no DOM).
// ---------------------------------------------------------------------------
const standInMat = new THREE.MeshBasicMaterial();
const body = createHumanBody({
  materials: { rash: standInMat, shorts: standInMat, skin: standInMat, hair: standInMat },
});

const bodyMeshes = [];
body.group.traverse((o) => {
  if (!o.isMesh) return;
  let isHead = false;
  let leg = null;
  for (let p = o; p; p = p.parent) {
    if (p === body.head) isHead = true;
    if (p === body.legs.left) leg = "left";
    if (p === body.legs.right) leg = "right";
  }
  bodyMeshes.push({
    mesh: o,
    name: o.name,
    isHead,
    leg,
    count: o.geometry.getAttribute("position").count,
  });
});

/** All human-body mesh vertices in board-local space for the given pose. */
function humanVertices(pose) {
  body.setPose(pose);
  body.group.updateMatrixWorld(true);
  const out = [];
  const v = new THREE.Vector3();
  for (const entry of bodyMeshes) {
    const pos = entry.mesh.geometry.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(entry.mesh.matrixWorld);
      out.push({ x: v.x, y: v.y, z: v.z, name: entry.name, isHead: entry.isHead, leg: entry.leg });
    }
  }
  return out;
}

function hullTracker() {
  return {
    worst: { c: Infinity, at: null },
    violations: 0,
    samples: 0,
    inside: 0,
    add(p, meta, clearMin = CLEAR_MIN) {
      this.samples++;
      const c = hullClearance(p);
      if (c < this.worst.c) this.worst = { c, at: { ...meta, mesh: p.name ?? meta.mesh, p: v3(p) } };
      if (c < clearMin) {
        this.violations++;
        if (c < 0) {
          const hw = boardHullHalfWidth(p.z);
          if (hw > 0 && Math.abs(p.x) < hw && p.y < deckSurfaceY(p.z) && p.y > boardHullBottomAt(p.z)) this.inside++;
        }
      }
      return c;
    },
    report(label) {
      const w = this.worst.at;
      return (
        `${label}: ${this.violations} vertices under ${CLEAR_MIN} m clearance ` +
        `(${this.inside} strictly inside hull); worst ${this.worst.c.toFixed(4)} m ` +
        `(mesh=${w?.mesh} pose=${w?.label} p=[${w?.p?.join(", ")}])`
      );
    },
  };
}

const RAW_SIT = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];
const RAW_POP = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];
const sitSmooth = (sit) => {
  const s = clamp(sit, 0, 1);
  return s * s * (3 - 2 * s);
};
const popSmooth = (pop) => THREE.MathUtils.smoothstep(pop, 0.12, 0.62);

// ---------------------------------------------------------------------------
// Test 1: full human body vs the solid board hull (pure poses + dense grid).
// ---------------------------------------------------------------------------
test("complete human body clears the solid board hull in prone, seated, standing and all sit/pop blends", () => {
  const prone = proneBodyPose(false, 0);
  const seated = seatedBodyPose(false, 0);
  const standing = standingBodyPose(false, 0);
  const tracker = hullTracker();

  for (const [label, pose] of [["prone", prone], ["seated", seated], ["standing", standing]]) {
    const pure = hullTracker();
    for (const p of humanVertices(pose)) {
      tracker.add(p, { label });
      pure.add(p, { label });
    }
    console.log(
      `[body-full-clipping] pure ${label}: worst hull clearance ${pure.worst.c.toFixed(4)} m ` +
        `(${pure.worst.at.mesh} at [${pure.worst.at.p.join(", ")}]), ${pure.violations} vertices under ${CLEAR_MIN}`,
    );
  }

  const N = 8;
  for (let i = 0; i <= N; i++) {
    const sit = i / N;
    const sitS = sitSmooth(sit);
    for (let j = 0; j <= N; j++) {
      const pop = j / N;
      const popUpS = popSmooth(pop);
      const pose = blendBodyPose(prone, seated, standing, sitS, popUpS);
      const label = `sit=${sit.toFixed(3)} pop=${pop.toFixed(3)}`;
      for (const p of humanVertices(pose)) tracker.add(p, { label });
    }
  }

  console.log(`[body-full-clipping] hull: samples=${tracker.samples} worst=${tracker.worst.c.toFixed(4)} at ${JSON.stringify(tracker.worst.at)}`);
  assert.ok(tracker.samples > 50000, "body hull scan must be dense");
  assert.equal(tracker.violations, 0, tracker.report("complete human body vs board hull"));
});

// ---------------------------------------------------------------------------
// Test 2: endpoint deck/water contracts for the legs and feet.
// ---------------------------------------------------------------------------
test("feet and legs obey deck/water endpoint contracts (standing soles 4 mm above deck, prone above deck, seated outboard submerged)", () => {
  const seated = seatedBodyPose(false, 0);
  const standing = standingBodyPose(false, 0);
  const prone = proneBodyPose(false, 0);
  const failures = [];

  // Standing: both soles rest 4 mm above the local deck, flat, never sinking.
  const standingVerts = humanVertices(standing);
  for (const side of SIDES) {
    const leg = standingLegAnchors(standing, side);
    if (leg.footPitch !== 0) failures.push(`standing side=${side}: foot must be flat (footPitch ${leg.footPitch})`);
    const footVerts = standingVerts.filter((v) => v.leg === (side < 0 ? "left" : "right") && v.name === "foot");
    let minVertClear = Infinity;
    let minAt = null;
    for (const v of footVerts) {
      const clear = v.y - deckSurfaceY(v.z);
      if (clear < minVertClear) {
        minVertClear = clear;
        minAt = v;
      }
    }
    console.log(
      `[body-full-clipping] standing foot side=${side}: sole clearance ${minVertClear.toFixed(4)} m at [${minAt.x.toFixed(3)}, ${minAt.y.toFixed(3)}, ${minAt.z.toFixed(3)}]`,
    );
    if (!(minVertClear >= CLEAR_MIN)) {
      failures.push(
        `standing side=${side}: foot mesh sinks into the deck by ${(-minVertClear).toFixed(4)} m ` +
          `(sole contact - deck = ${minVertClear.toFixed(4)} at [${minAt.x.toFixed(3)}, ${minAt.y.toFixed(3)}, ${minAt.z.toFixed(3)}])`,
      );
    }
    if (!(Math.abs(minVertClear - 0.004) <= 0.002)) {
      failures.push(`standing side=${side}: sole must rest 4 mm above the deck (measured ${minVertClear.toFixed(4)} m)`);
    }
    const soleAboveDeck = leg.foot.y - BODY_LIMBS.footSoleOffset - deckSurfaceY(leg.foot.z);
    if (!(Math.abs(soleAboveDeck - 0.004) <= 0.002)) {
      failures.push(`standing side=${side}: skeleton sole anchor must be 4 mm above deck (got ${soleAboveDeck.toFixed(4)} m)`);
    }
  }

  // Prone: every leg/foot mesh vertex stays strictly above the deck.
  const proneVerts = humanVertices(prone);
  let proneWorst = { c: Infinity, at: null };
  for (const v of proneVerts) {
    if (!v.leg) continue;
    const clear = hullClearance(v);
    if (clear < proneWorst.c) proneWorst = { c: clear, at: v };
  }
  console.log(`[body-full-clipping] prone legs/feet worst hull clearance ${proneWorst.c.toFixed(4)} (${proneWorst.at.name})`);
  if (!(proneWorst.c >= CLEAR_MIN)) {
    failures.push(
      `prone legs/feet clip the deck/hull: worst clearance ${proneWorst.c.toFixed(4)} m ` +
        `(${proneWorst.at.name} at [${v3(proneWorst.at).join(", ")}])`,
    );
  }

  // Seated: submerged calves/feet hang below the calm waterline and strictly
  // outboard of the hull rail.
  const seatedVerts = humanVertices(seated);
  let minOutboard = { m: Infinity, at: null };
  let minFootY = Infinity;
  let outboardViolations = 0;
  for (const v of seatedVerts) {
    if (!v.leg) continue;
    if (v.name !== "shin" && v.name !== "foot" && v.name !== "knee") continue;
    if (v.name === "foot") minFootY = Math.min(minFootY, v.y);
    if (v.y >= deckSurfaceY(v.z)) continue;
    const outboard = Math.abs(v.x) - boardHullHalfWidth(v.z);
    if (outboard < minOutboard.m) minOutboard = { m: outboard, at: v };
    if (outboard < CLEAR_MIN) outboardViolations++;
  }
  if (outboardViolations > 0) {
    failures.push(
      `seated submerged calf/foot: ${outboardViolations} vertices not outboard of the hull ` +
        `(min margin ${minOutboard.m.toFixed(4)} at [${v3(minOutboard.at).join(", ")}])`,
    );
  }
  if (!(minFootY < CALM_WATERLINE_Y)) {
    failures.push(`seated feet must hang submerged below calm waterline ${CALM_WATERLINE_Y} (lowest foot vertex y=${minFootY.toFixed(3)})`);
  }
  console.log(
    `[body-full-clipping] seated submerged outboard margin ${minOutboard.m.toFixed(4)} m at [${v3(minOutboard.at).join(", ")}], lowest foot y=${minFootY.toFixed(3)}`,
  );

  // Skeleton leg anchors must agree with the finished human-body foot contract
  // (shin end = body ankle anchor; foot mesh ankle joint = foot anchor).
  for (const side of SIDES) {
    const leg = standingLegAnchors(standing, side);
    const name = side < 0 ? "left" : "right";
    const shinVerts = standingVerts.filter((v) => v.leg === name && v.name === "shin");
    const footVerts = standingVerts.filter((v) => v.leg === name && v.name === "foot");
    let gap = Infinity;
    for (const s of shinVerts) {
      for (const f of footVerts) {
        const d = Math.hypot(s.x - f.x, s.y - f.y, s.z - f.z);
        if (d < gap) gap = d;
      }
    }
    if (!(gap <= 0.03)) {
      failures.push(
        `standing side=${side}: shin and foot meshes are detached (minimum vertex gap ${gap.toFixed(4)} m > 0.03; ` +
          `ankle=[${v3(leg.ankle).join(", ")}] foot anchor=[${v3(leg.foot).join(", ")}])`,
      );
    }
  }
  assert.deepEqual(failures, [], failures.join(" | "));
});

// ---------------------------------------------------------------------------
// Arm rig + CPU skinning (same linear blend skinning the GPU uses).
// ---------------------------------------------------------------------------
const boardGroup = new THREE.Group();
const armMat = new THREE.MeshBasicMaterial();
const leftArm = createArm(-1, armMat);
const rightArm = createArm(1, armMat);
boardGroup.add(leftArm.group, rightArm.group);
boardGroup.updateMatrixWorld(true);
bindArm(leftArm, boardGroup);
bindArm(rightArm, boardGroup);
const armRigs = [leftArm, rightArm];

/** Preallocated CPU skinning; `expand` mirrors the outline vertex shader. */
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

function poseArms(params, sit, pop, waveSide = 0, wavePhase = 0) {
  for (const rig of armRigs) {
    const wave = waveSide && rig.side === waveSide ? 1 : 0;
    poseArmAndHand(
      rig, params, 0.3, 1, pop, CALM_WATERLINE_Y, () => CALM_WATERLINE_Y,
      1 / 60, boardGroup, sit, wave, wavePhase,
    );
  }
}

// ---------------------------------------------------------------------------
// Body collision volumes mirroring src/human-body.ts geometry (torso loft,
// shorts hips loft, shoulder caps, neck, tapered thigh/shin, knee sphere,
// foot wedge box) evaluated from the posed skeleton anchors.
// ---------------------------------------------------------------------------
const TORSO_RINGS = [
  [0.0, 0.168, 0.098, 0],
  [0.07, 0.158, 0.096, 0],
  [0.14, 0.148, 0.094, 0],
  [0.22, 0.145, 0.095, 0],
  [0.3, 0.152, 0.102, 0],
  [0.38, 0.166, 0.112, 0],
  [0.45, 0.19, 0.116, 0],
  [0.495, 0.208, 0.108, 0],
  [0.51, 0.188, 0.095, 0],
];
const SHORTS_RINGS = [
  [-0.085, 0.15, 0.092, 0.004],
  [-0.055, 0.172, 0.104, 0.002],
  [-0.015, 0.181, 0.11, 0],
  [0.035, 0.18, 0.11, 0],
  [0.085, 0.172, 0.104, 0],
  [0.125, 0.16, 0.098, 0],
];
const THIGH_R = [[0, 0.09], [0.15, 0.088], [0.45, 0.08], [0.8, 0.071], [1, 0.066]];
const SHIN_R = [[0, 0.05], [0.12, 0.052], [0.45, 0.048], [0.8, 0.039], [1, 0.034]];

function profileAt(t, prof) {
  t = clamp(t, 0, 1);
  let i = 0;
  while (i < prof.length - 2 && t > prof[i + 1][0]) i++;
  const a = prof[i];
  const b = prof[i + 1];
  const u = clamp((t - a[0]) / Math.max(1e-5, b[0] - a[0]), 0, 1);
  return lerp(a[1], b[1], u);
}

function makeLoftClear(rings, origin, up, right, fwd, yScale) {
  // rings: [y, rx, rz, cz]; local z = back = -fwd
  const y0 = rings[0][0];
  const y1 = rings[rings.length - 1][0];
  return (x, y, z) => {
    const dx = x - origin.x;
    const dy = y - origin.y;
    const dz = z - origin.z;
    const ly = (dx * up.x + dy * up.y + dz * up.z) / yScale;
    const lx = dx * right.x + dy * right.y + dz * right.z;
    const lz = -(dx * fwd.x + dy * fwd.y + dz * fwd.z);
    if (ly < y0) {
      const r = rings[0];
      const cz = r[3];
      const q = Math.hypot(lx / r[1], (lz - cz) / r[2]);
      const radial = Math.max(0, q - 1) * Math.min(r[1], r[2]);
      const dyEnd = y0 - ly;
      return radial > 0 ? Math.hypot(dyEnd, radial) : dyEnd;
    }
    if (ly > y1) {
      const r = rings[rings.length - 1];
      const cz = r[3];
      const q = Math.hypot(lx / r[1], (lz - cz) / r[2]);
      const radial = Math.max(0, q - 1) * Math.min(r[1], r[2]);
      const dyEnd = ly - y1;
      return radial > 0 ? Math.hypot(dyEnd, radial) : dyEnd;
    }
    let i = 0;
    while (i < rings.length - 2 && ly > rings[i + 1][0]) i++;
    const a = rings[i];
    const b = rings[i + 1];
    const t = clamp((ly - a[0]) / (b[0] - a[0]), 0, 1);
    const rx = lerp(a[1], b[1], t);
    const rz = lerp(a[2], b[2], t);
    const cz = lerp(a[3], b[3], t);
    const q = Math.hypot(lx / rx, (lz - cz) / rz);
    return (q - 1) * Math.min(rx, rz);
  };
}

function segClear(px, py, pz, a, b, rFn) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const l2 = abx * abx + aby * aby + abz * abz;
  let t = l2 > 0 ? ((px - a.x) * abx + (py - a.y) * aby + (pz - a.z) * abz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const cx = a.x + abx * t;
  const cy = a.y + aby * t;
  const cz = a.z + abz * t;
  return Math.hypot(px - cx, py - cy, pz - cz) - rFn(t);
}

function footBoxClear(px, py, pz, leg, footScale, footSoleOffset) {
  const s = clamp(footScale, 0.25, 2.5);
  const sole = footSoleOffset > 0.01 ? footSoleOffset : 0.075 * s;
  const sy = clamp(sole / 0.075, 0.25, 2.5);
  const dx = (px - leg.foot.x) / s;
  const dy = (py - leg.foot.y) / sy;
  const dz = (pz - leg.foot.z) / s;
  const cp = Math.cos(leg.footPitch);
  const sp = Math.sin(leg.footPitch);
  const cy = Math.cos(leg.footYaw);
  const syw = Math.sin(leg.footYaw);
  const y1 = dy * cp + dz * sp;
  const z1 = -dy * sp + dz * cp;
  const lx = dx * cy - z1 * syw;
  const ly = y1;
  const lz = dx * syw + z1 * cy;
  const bx0 = -0.0475;
  const bx1 = 0.0475;
  const by0 = -0.075;
  const by1 = 0;
  const bz0 = -0.185;
  const bz1 = 0.08;
  if (lx > bx0 && lx < bx1 && ly > by0 && ly < by1 && lz > bz0 && lz < bz1) {
    return -Math.min(lx - bx0, bx1 - lx, ly - by0, by1 - ly, lz - bz0, bz1 - lz) * Math.min(s, sy);
  }
  const ox = Math.max(bx0 - lx, 0, lx - bx1);
  const oy = Math.max(by0 - ly, 0, ly - by1);
  const oz = Math.max(bz0 - lz, 0, lz - bz1);
  return Math.hypot(ox, oy, oz) * Math.min(s, sy);
}

function makeBodyVolumes(pose) {
  const spineScale = clamp(len(sub(pose.spineTop, pose.spineBase)) / 0.51, 0.6, 1.4);
  const vols = [];
  const torsoClear = makeLoftClear(TORSO_RINGS, pose.spineBase, pose.spineUp, pose.torsoRight, pose.torsoForward, spineScale);
  vols.push({ part: "torso", clear: torsoClear });
  const shortsClear = makeLoftClear(SHORTS_RINGS, pose.spineBase, pose.spineUp, pose.torsoRight, pose.torsoForward, 1);
  vols.push({ part: "shorts-hips", clear: shortsClear });
  for (const [part, s] of [["shoulder-cap-left", pose.shoulders.left], ["shoulder-cap-right", pose.shoulders.right]]) {
    vols.push({
      part,
      clear: (x, y, z) => Math.hypot(x - s.x, y - s.y, z - s.z) - 0.06,
    });
  }
  const nb = pose.neckBase;
  const nt = pose.neckTop;
  vols.push({
    part: "neck",
    clear: (x, y, z) => segClear(x, y, z, nb, nt, () => 0.055),
  });
  for (const side of ["left", "right"]) {
    const leg = pose.legs[side];
    const td = norm(sub(leg.knee, leg.hip));
    const tA = add(leg.hip, mul(td, -0.03));
    const tB = add(leg.knee, mul(td, 0.015));
    vols.push({
      part: `thigh-${side}`,
      clear: (x, y, z) => segClear(x, y, z, tA, tB, (t) => profileAt(t, THIGH_R)),
    });
    const knee = leg.knee;
    vols.push({
      part: `knee-${side}`,
      clear: (x, y, z) => Math.hypot(x - knee.x, y - knee.y, z - knee.z) - 0.051,
    });
    const sd = norm(sub(leg.ankle, leg.knee));
    const sA = add(leg.knee, mul(sd, -0.02));
    const ankle = leg.ankle;
    vols.push({
      part: `shin-${side}`,
      clear: (x, y, z) => segClear(x, y, z, sA, ankle, (t) => profileAt(t, SHIN_R)),
    });
    vols.push({
      part: `foot-${side}`,
      clear: (x, y, z) => footBoxClear(x, y, z, leg, pose.footScale, pose.footSoleOffset),
    });
  }
  return vols;
}

function makeArmBodyTracker() {
  return {
    worst: { c: Infinity, at: null },
    violations: 0,
    samples: 0,
    add(c, meta) {
      this.samples++;
      if (c < this.worst.c) this.worst = { c, at: { ...meta, p: v3(meta.p) } };
      if (c < ARM_BODY_MIN) this.violations++;
    },
    report(label) {
      const w = this.worst.at;
      return (
        `${label}: ${this.violations} arm/body vertex violations under ${ARM_BODY_MIN} m; ` +
        `worst clearance ${this.worst.c.toFixed(4)} m (part=${w?.part} armSide=${w?.armSide} ` +
        `which=${w?.which} pose=${w?.label} sit=${w?.sit} pop=${w?.pop} blend=${w?.blend} u=${w?.u} ` +
        `wave=${w?.wave} phase=${w?.phase} mod=${w?.mod} vertex=${w?.vertex} at [${w?.p?.join(", ")}])`
      );
    },
  };
}

function checkArmBody(tracker, spec) {
  const { label, pose, sit, pop, blends, us, wave = 0, wavePhases = [0], mods = [null], vertexStride = 1 } = spec;
  const vols = makeBodyVolumes(pose);
  const params = new Array(10).fill(0);
  for (const mod of mods) {
    for (const blend of blends) {
      for (const u of us) {
        sampleArmCycle(u, blend, params);
        if (mod) {
          params[0] += mod.wristX;
          params[1] += mod.wristZ;
          params[6] += mod.yawOut;
          params[7] += mod.roll;
        }
        for (const waveSide of wavePhases) {
          poseArms(params, sit, pop, wave ? waveSide : 0, spec.wavePhase ?? 0);
          for (const rig of armRigs) {
            for (const which of ["mesh", "outline"]) {
              const pts = skinners.get(`${rig.side}:${which}`)();
              for (let i = 0; i < pts.length; i += 3 * vertexStride) {
                const x = pts[i];
                const y = pts[i + 1];
                const z = pts[i + 2];
                for (const vol of vols) {
                  const c = vol.clear(x, y, z);
                  if (c < tracker.worst.c || c < ARM_BODY_MIN) {
                    tracker.add(c, {
                      part: vol.part, armSide: rig.side, which, label, sit, pop, blend, u,
                      wave: wave ? waveSide : 0, phase: spec.wavePhase ?? 0,
                      mod: mod?.tag ?? "none", vertex: i / 3, p: { x, y, z },
                    });
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}

const US_8 = Array.from({ length: 8 }, (_, i) => i / 8);
const BLENDS = [0, 0.5, 1];
const BRACE_VARIANTS = [
  { tag: "neutral", wristX: 0, wristZ: 0, yawOut: 0, roll: 0 },
  { tag: "braceIn", wristX: 0.06, wristZ: -0.16, yawOut: -0.12, roll: 0.1 },
  { tag: "braceOut", wristX: -0.03, wristZ: 0.07, yawOut: 0.45, roll: 0.3 },
];

// ---------------------------------------------------------------------------
// Test 3a: arms vs full body in prone (rest, stroke blends, phases).
// ---------------------------------------------------------------------------
test("prone arms and hands never penetrate the complete human body across rest and paddling strokes", () => {
  const prone = proneBodyPose(false, 0);
  const tracker = makeArmBodyTracker();
  checkArmBody(tracker, {
    label: "prone", pose: prone, sit: 0, pop: 0,
    blends: BLENDS, us: US_8, wavePhases: [0],
  });
  console.log(`[body-full-clipping] prone arm/body worst ${tracker.worst.c.toFixed(4)} at ${JSON.stringify(tracker.worst.at)}`);
  assert.equal(tracker.violations, 0, tracker.report("prone arms vs full body"));
});

// ---------------------------------------------------------------------------
// Test 3b: arms vs full body seated + opposite-arm wave.
// ---------------------------------------------------------------------------
test("seated arms and hands never penetrate the complete human body (rest + wave)", () => {
  const seated = seatedBodyPose(false, 0);
  const tracker = makeArmBodyTracker();
  for (const side of SIDES) {
    for (const phase of US_8) {
      checkArmBody(tracker, {
        label: `seated-wave-${side}-${phase}`, pose: seated, sit: 1, pop: 0,
        blends: [0], us: [0], wave: true, wavePhases: [side], wavePhase: phase,
      });
    }
  }
  console.log(`[body-full-clipping] seated arm/body worst ${tracker.worst.c.toFixed(4)} at ${JSON.stringify(tracker.worst.at)}`);
  assert.equal(tracker.violations, 0, tracker.report("seated arms vs full body"));
});

// ---------------------------------------------------------------------------
// Test 3c: arms vs full body standing + brace modulation.
// ---------------------------------------------------------------------------
test("standing arms and hands never penetrate the complete human body across brace variations", () => {
  const standing = standingBodyPose(false, 0);
  const tracker = makeArmBodyTracker();
  checkArmBody(tracker, {
    label: "standing", pose: standing, sit: 0, pop: 1,
    blends: BLENDS, us: [0, 0.25, 0.5, 0.75], mods: BRACE_VARIANTS, wavePhases: [0],
  });
  console.log(`[body-full-clipping] standing arm/body worst ${tracker.worst.c.toFixed(4)} at ${JSON.stringify(tracker.worst.at)}`);
  assert.equal(tracker.violations, 0, tracker.report("standing arms vs full body"));
});

// ---------------------------------------------------------------------------
// Test 3d: arms vs full body across sit/pop transitions and pop-up path.
// ---------------------------------------------------------------------------
test("arms and hands never penetrate the complete human body across sit/pop transitions", () => {
  const prone = proneBodyPose(false, 0);
  const seated = seatedBodyPose(false, 0);
  const standing = standingBodyPose(false, 0);
  const tracker = makeArmBodyTracker();
  const sitGrid = [0, 0.25, 0.5, 0.75, 1];
  const popGrid = [0, 0.25, 0.5, 0.75, 1];

  for (const sit of sitGrid) {
    const sitS = sitSmooth(sit);
    for (const pop of popGrid) {
      const popUpS = popSmooth(pop);
      if (sit === 0 && pop === 0) continue; // prone covered by 3a
      if (sit === 1 && pop === 0) continue; // seated covered by 3b
      if (sit === 0 && pop === 1) continue; // standing covered by 3c
      const pose = blendBodyPose(prone, seated, standing, sitS, popUpS);
      checkArmBody(tracker, {
        label: `blend sit=${sit} pop=${pop}`, pose, sit, pop,
        blends: [0.5], us: [0.25], mods: [BRACE_VARIANTS[0]], wavePhases: [0],
      });
    }
  }

  // Realistic pop-up path from seated (scene cascade constants).
  const SIT_TAU = 0.09;
  const POPUP_RISE_CASCADE_TAU = 0.11;
  for (let step = 2; step <= 24; step++) {
    const t = step * 0.06;
    const sit = Math.exp(-t / SIT_TAU);
    const pop = 1 - Math.exp(-t / POPUP_RISE_CASCADE_TAU);
    const sitS = sitSmooth(sit);
    const popUpS = popSmooth(pop);
    const pose = blendBodyPose(prone, seated, standing, sitS, popUpS);
    checkArmBody(tracker, {
      label: `pop-path t=${t.toFixed(2)}`, pose, sit, pop,
      blends: [0, 0.5, 1], us: [0.25], mods: [BRACE_VARIANTS[0]], wavePhases: [0],
    });
  }
  console.log(`[body-full-clipping] transition arm/body worst ${tracker.worst.c.toFixed(4)} at ${JSON.stringify(tracker.worst.at)}`);
  assert.equal(tracker.violations, 0, tracker.report("transition arms vs full body"));
});

// ---------------------------------------------------------------------------
// Test 4: first-person eye safety (near sphere 0.05 m, gate 0.10/0.12 m).
// ---------------------------------------------------------------------------
test("no body vertex crowds the first-person eye and the eye stays above the deck across the lifecycle", () => {
  const prone = proneBodyPose(false, 0);
  const seated = seatedBodyPose(false, 0);
  const standing = standingBodyPose(false, 0);
  const bodyWorst = { d: Infinity, at: null };
  const armWorst = { d: Infinity, at: null };
  const deckWorst = { c: Infinity, at: null };
  let bodyViolations = 0;
  let armViolations = 0;
  let samples = 0;
  const params = new Array(10).fill(0);

  const checkPose = (label, pose, sit, pop) => {
    const eye = pose.eye;
    const deckClear = eye.y - deckSurfaceY(eye.z);
    if (deckClear < deckWorst.c) deckWorst.c = deckClear;
    if (deckClear < DECK_EYE_MIN) {
      assert.fail(`eye too close to deck in ${label}: ${deckClear.toFixed(4)} m at eye [${v3(eye).join(", ")}]`);
    }
    for (const v of humanVertices(pose)) {
      if (v.isHead) continue; // own head is hidden from inside in first person
      samples++;
      const d = Math.hypot(v.x - eye.x, v.y - eye.y, v.z - eye.z);
      if (d < EYE_MIN) bodyViolations++;
      if (d < bodyWorst.d) {
        bodyWorst.d = d;
        bodyWorst.at = { label, mesh: v.name, p: v3(v), eye: v3(eye), d };
      }
    }
    sampleArmCycle(0.25, 0.5, params);
    poseArms(params, sit, pop);
    for (const rig of armRigs) {
      for (const which of ["mesh", "outline"]) {
        const pts = skinners.get(`${rig.side}:${which}`)();
        for (let i = 0; i < pts.length; i += 3) {
          const d = Math.hypot(pts[i] - eye.x, pts[i + 1] - eye.y, pts[i + 2] - eye.z);
          samples++;
          if (d < armWorst.d) {
            armWorst.d = d;
            armWorst.at = {
              label, armSide: rig.side, which,
              p: [f4(pts[i]), f4(pts[i + 1]), f4(pts[i + 2])],
            };
          }
          if (d < ARM_EYE_MIN) armViolations++;
        }
      }
    }
  };

  checkPose("prone", prone, 0, 0);
  checkPose("seated", seated, 1, 0);
  checkPose("standing", standing, 0, 1);

  const N = 8;
  for (let i = 0; i <= N; i++) {
    for (let j = 0; j <= N; j++) {
      const sit = i / N;
      const pop = j / N;
      const pose = blendBodyPose(prone, seated, standing, sitSmooth(sit), popSmooth(pop));
      checkPose(`sit=${sit.toFixed(3)} pop=${pop.toFixed(3)}`, pose, sit, pop);
    }
  }

  console.log(
    `[body-full-clipping] eye safety: samples=${samples} closest non-head body ${bodyWorst.d.toFixed(4)} m ` +
      `(${JSON.stringify(bodyWorst.at)}) closest arm ${armWorst.d.toFixed(4)} m (${JSON.stringify(armWorst.at)}) ` +
      `min eye-deck ${deckWorst.c.toFixed(4)} m`,
  );
  assert.ok(samples > 50000, "eye blend scan must be dense");
  assert.equal(
    bodyViolations, 0,
    `non-head body vertices within ${EYE_MIN} m of the eye: ${bodyViolations} samples; ` +
      `worst ${bodyWorst.d.toFixed(4)} m ${JSON.stringify(bodyWorst.at)}`,
  );
  assert.equal(
    armViolations, 0,
    `arm/hand vertices within ${ARM_EYE_MIN} m of the eye: ${armViolations} samples; ` +
      `worst ${armWorst.d.toFixed(4)} m ${JSON.stringify(armWorst.at)}`,
  );
});
