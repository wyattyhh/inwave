// Full-body interpenetration acceptance beyond the arms-vs-board checks in
// body-clipping.test.mjs. Strict owner rule: "no clipping" = a hard fail.
//
// Complete-human architecture (decisions/2027-01-02-complete-human-model-eye-camera):
// the first-person body is ONE flat-cartoon human mesh (src/human-body.ts)
// driven by the blended skeleton pose (solveBodyPose), and the eye camera
// reads the SAME pose.eye anchor.
//
// 1. The REAL rendered human-body meshes (torso, shorts/hips, shoulder caps,
//    neck, thighs, knees, shins, feet; own head hidden in first person) vs the
//    solid board hull across a dense sitS x popUpS grid (prone -> seated ->
//    standing). Every rendered vertex must stay strictly outside the solid
//    hull (signed clearance >= 0.002 m). Endpoint contracts: standing foot
//    mesh soles rest 4 mm above the deck (never sink), seated submerged
//    calves/feet stay outboard of the hull rail.
// 2. Arms / hands vs legs (thighs, knees, shins, feet) in the canonical seated
//    (sit=1, pop=0) and standing (sit=0, pop=1) poses across stroke blends,
//    u phases, brace modulations and the opposite-arm wave. Leg collision
//    volumes mirror the rendered human-body geometry (src/human-body.ts):
//      - thigh: tapered capsule along the hip->knee loft (top overlap 0.03,
//        hem overlap 0.015 over 0.45 m), ring radii 0.09/0.088/0.08/0.071/0.066
//      - knee: ellipsoid r 0.05 x/z, 0.0515 y -> conservative sphere r 0.0515
//      - shin: tapered capsule along the knee->ankle loft (knee overlap 0.02
//        over 0.43 m), ring radii 0.05/0.052/0.048/0.039/0.034
//      - foot: axis-aligned foot-mesh bbox in the canonical foot frame
//        (origin = ankle; x +-0.0475, y -0.075..0, z -0.185..0.080)
//    Every skinned arm/hand vertex (skin mesh and inverted-hull outline) must
//    keep >= 0.002 m clearance to every leg part.
// 3. Camera near-sphere safety at the skeleton eye anchor: no arm vertex
//    closer than 0.12 m and no visible human-body vertex closer than 0.10 m to
//    pose.eye across scene-faithful sit/pop blends (near plane is 0.05 m).
// 4. Scene-faithful pop-up path from seated (pose.ts cascades: sit decays with
//    SIT_TAU, popUp rises with POPUP_RISE_CASCADE_TAU) checked for arm/leg
//    clearance, so transient hybrid sit/pop poses are covered too.
//
// Pure Node + three, deterministic, no DOM.

import { test } from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { createArm, bindArm, OUTLINE_WIDTH, poseArmAndHand, sampleArmCycle } from "../src/arms.ts";
import {
  BOARD_OUTLINE,
  BODY_LIMBS,
  CALM_WATERLINE_Y,
  DECK_TOP_Y,
  HUMAN,
  blendedLegAnchors,
  boardHullHalfWidth,
  deckSurfaceY,
  seatedBodyPose,
  seatedLegAnchors,
  standingBodyPose,
  standingLegAnchors,
} from "../src/body-pose.ts";
import { createHumanBody } from "../src/human-body.ts";
import { solveBodyPose } from "../src/scene.ts";
import { POPUP_RISE_CASCADE_TAU, SIT_TAU } from "../src/pose.ts";
import { ARM_HEADS } from "../src/arm-mesh-data.ts";

const CLEAR_MIN = 0.002;
const ARM_LEG_MIN = 0.002;
const EYE_MIN = 0.12;
const EYE_MIN_BODY = 0.10;
const f4 = (n) => Number(n.toFixed(4));
const v3 = (p) => [f4(p.x), f4(p.y), f4(p.z)];

// ---------------------------------------------------------------------------
// Solid board hull (same definition as body-clipping / seated-body-frustum).
// ---------------------------------------------------------------------------
function boardHullBottomAt(z) {
  return BOARD_OUTLINE.hullBottomY + (deckSurfaceY(z) - DECK_TOP_Y);
}

function insideHull(p) {
  const hw = boardHullHalfWidth(p.z);
  if (hw <= 0) return false;
  const top = deckSurfaceY(p.z);
  const bot = boardHullBottomAt(p.z);
  return Math.abs(p.x) < hw && p.y < top && p.y > bot;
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
// Real rendered human body mesh (same factory createScene mounts on boardGroup)
// ---------------------------------------------------------------------------
function createBodyPoseScratch() {
  const v = () => ({ x: 0, y: 0, z: 0 });
  const leg = () => ({ hip: v(), knee: v(), ankle: v(), foot: v(), footYaw: 0, footPitch: 0 });
  return {
    eye: v(),
    headCenter: v(),
    headUp: v(),
    headForward: v(),
    neckBase: v(),
    neckTop: v(),
    spineBase: v(),
    spineMid: v(),
    spineTop: v(),
    spineUp: v(),
    torsoRight: v(),
    torsoForward: v(),
    shoulders: { left: v(), right: v() },
    hips: { left: v(), right: v() },
    legs: { left: leg(), right: leg() },
    torso: { y: 0, z: 0, rotX: 0, scaleX: 1, scaleY: 1, scaleZ: 1 },
    eyeY: 0,
    eyeZ: 0,
    framingPitch: 0,
    fovWiden: 0,
    footScale: 1,
    footSoleOffset: 0.075,
  };
}

const humanMat = new THREE.MeshBasicMaterial();
const humanBody = createHumanBody({
  materials: { rash: humanMat, shorts: humanMat, skin: humanMat, hair: humanMat },
});
// First person hides the rider's own head (GoPro inside the head).
humanBody.setShowHead(false);
const humanGroup = new THREE.Group();
humanGroup.add(humanBody.group);
const bodyPoseScratch = createBodyPoseScratch();

function bodyMeshList() {
  const meshes = [];
  humanBody.group.traverse((o) => {
    if (!o.isMesh) return;
    let inHead = false;
    for (let p = o; p; p = p.parent) if (p === humanBody.head) inHead = true;
    if (inHead) return; // own head is hidden from inside in first person
    meshes.push(o);
  });
  return meshes;
}

const _bodyV = new THREE.Vector3();
/** Visible first-person body vertices in board-local space (group at origin). */
function forEachBodyVertex(cb) {
  for (const mesh of bodyMeshList()) {
    const pos = mesh.geometry.getAttribute("position");
    const label = `${mesh.parent?.parent?.name ?? mesh.parent?.name ?? ""}:${mesh.name}`;
    for (let i = 0; i < pos.count; i++) {
      _bodyV.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      cb(_bodyV, label, mesh);
    }
  }
}

// ---------------------------------------------------------------------------
// Rendered leg geometry contract (mirrors src/human-body.ts lofts / foot mesh)
// ---------------------------------------------------------------------------
// thighGeometry rings: y fraction -> rx = rz radius; loft scaled to
// HIP->KNEE + top overlap 0.03 + hem overlap 0.015.
const THIGH_RINGS = [
  [0, 0.09],
  [0.15, 0.088],
  [0.45, 0.08],
  [0.8, 0.071],
  [1, 0.066],
];
// shinGeometry rings: y fraction -> rx = rz radius; loft scaled to
// KNEE->ANKLE + knee overlap 0.02.
const SHIN_RINGS = [
  [0, 0.05],
  [0.12, 0.052],
  [0.45, 0.048],
  [0.8, 0.039],
  [1, 0.034],
];
const THIGH_TOP_OVERLAP = 0.03;
const THIGH_HEM_OVERLAP = 0.015;
const SHIN_KNEE_OVERLAP = 0.02;
const KNEE_RADIUS = 0.05 * 1.03; // ellipsoid y semi-axis is the largest radius
// Canonical human-body foot mesh bounds in the foot frame (origin = ankle,
// +Y up, -Z toes): toe z -0.185, heel z +0.080, width 0.095, sole y -0.075,
// top y <= 0. Conservative AABB superset of the foot wedge.
const FOOT_BBOX = {
  x: [-0.0475, 0.0475],
  y: [-0.075, 0],
  z: [-0.185, 0.08],
};

function profileRadiusAt(rings, yFrac) {
  let i = 0;
  while (i < rings.length - 2 && yFrac > rings[i + 1][0]) i++;
  const a = rings[i];
  const b = rings[i + 1];
  const u = Math.max(0, Math.min(1, (yFrac - a[0]) / Math.max(1e-5, b[0] - a[0])));
  return a[1] + (b[1] - a[1]) * u;
}

/**
 * Signed clearance from a point to a tapered capsule whose radius follows the
 * loft ring profile along start->end (strip length = scaleLen). Negative =
 * inside the rendered limb loft.
 */
function taperLoftClearance(p, start, end, rings, scaleLen) {
  const abx = end.x - start.x;
  const aby = end.y - start.y;
  const abz = end.z - start.z;
  const len2 = abx * abx + aby * aby + abz * abz;
  let t = len2 > 0 ? ((p.x - start.x) * abx + (p.y - start.y) * aby + (p.z - start.z) * abz) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = start.x + abx * t;
  const cy = start.y + aby * t;
  const cz = start.z + abz * t;
  const d = Math.hypot(p.x - cx, p.y - cy, p.z - cz);
  const yFrac = (t * Math.sqrt(len2)) / scaleLen;
  return d - profileRadiusAt(rings, yFrac);
}

function thighClearance(p, leg) {
  const dir = {
    x: (leg.knee.x - leg.hip.x) / HUMAN.thigh,
    y: (leg.knee.y - leg.hip.y) / HUMAN.thigh,
    z: (leg.knee.z - leg.hip.z) / HUMAN.thigh,
  };
  const start = {
    x: leg.hip.x - dir.x * THIGH_TOP_OVERLAP,
    y: leg.hip.y - dir.y * THIGH_TOP_OVERLAP,
    z: leg.hip.z - dir.z * THIGH_TOP_OVERLAP,
  };
  const end = {
    x: leg.knee.x + dir.x * THIGH_HEM_OVERLAP,
    y: leg.knee.y + dir.y * THIGH_HEM_OVERLAP,
    z: leg.knee.z + dir.z * THIGH_HEM_OVERLAP,
  };
  return taperLoftClearance(
    p,
    start,
    end,
    THIGH_RINGS,
    HUMAN.thigh + THIGH_TOP_OVERLAP + THIGH_HEM_OVERLAP,
  );
}

function shinClearance(p, leg) {
  const dir = {
    x: (leg.ankle.x - leg.knee.x) / HUMAN.shin,
    y: (leg.ankle.y - leg.knee.y) / HUMAN.shin,
    z: (leg.ankle.z - leg.knee.z) / HUMAN.shin,
  };
  const start = {
    x: leg.knee.x - dir.x * SHIN_KNEE_OVERLAP,
    y: leg.knee.y - dir.y * SHIN_KNEE_OVERLAP,
    z: leg.knee.z - dir.z * SHIN_KNEE_OVERLAP,
  };
  const end = { x: leg.ankle.x, y: leg.ankle.y, z: leg.ankle.z };
  return taperLoftClearance(
    p,
    start,
    end,
    SHIN_RINGS,
    HUMAN.shin + SHIN_KNEE_OVERLAP,
  );
}

// ---------------------------------------------------------------------------
// Arm rig + CPU skinning (same linear blend skinning the GPU uses).
// ---------------------------------------------------------------------------
function makeRigs() {
  const boardGroup = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial();
  const left = createArm(-1, mat);
  const right = createArm(1, mat);
  boardGroup.add(left.group, right.group);
  boardGroup.updateMatrixWorld(true);
  bindArm(left, boardGroup);
  bindArm(right, boardGroup);
  return { boardGroup, rigs: [left, right] };
}

/** Preallocated fast skinning: returns Float64Array(n * 3) board-local points.
 * `expand` matches the outline material's vertex-shader offset: posed vertex
 * pushed out along its skinned normal by OUTLINE_WIDTH (src/arms.ts). */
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
        const len = Math.hypot(onx, ony, onz);
        if (len > 1e-6) {
          x += (onx / len) * expand;
          y += (ony / len) * expand;
          z += (onz / len) * expand;
        }
      }
      out[i * 3] = x;
      out[i * 3 + 1] = y;
      out[i * 3 + 2] = z;
    }
    return out;
  };
}

const { boardGroup, rigs } = makeRigs();
const skinners = new Map();
for (const rig of rigs) {
  skinners.set(`${rig.side}:mesh`, makeSkinner(rig, rig.mesh, 0));
  skinners.set(`${rig.side}:outline`, makeSkinner(rig, rig.outlineMesh, OUTLINE_WIDTH));
}

// ---------------------------------------------------------------------------
// Leg collision volumes for arms-vs-legs (mirror human-body.ts rendered geometry).
// ---------------------------------------------------------------------------
/**
 * Signed clearance from a point to the foot mesh bounding box in the foot
 * frame (scene placement: foot.rotation = Rx(pitch) * Ry(yaw), uniform scale).
 */
function footClearance(p, leg) {
  const s = BODY_LIMBS.footScale;
  const dx = (p.x - leg.foot.x) / s;
  const dy = (p.y - leg.foot.y) / s;
  const dz = (p.z - leg.foot.z) / s;
  const cp = Math.cos(leg.footPitch);
  const sp = Math.sin(leg.footPitch);
  const cy = Math.cos(leg.footYaw);
  const sy = Math.sin(leg.footYaw);
  // Inverse of Rx(pitch) * Ry(yaw): undo Rx first, then Ry.
  const y1 = dy * cp + dz * sp;
  const z1 = -dy * sp + dz * cp;
  const lx = dx * cy - z1 * sy;
  const ly = y1;
  const lz = dx * sy + z1 * cy;
  const bx = FOOT_BBOX.x;
  const by = FOOT_BBOX.y;
  const bz = FOOT_BBOX.z;
  const ox = Math.max(bx[0] - lx, 0, lx - bx[1]);
  const oy = Math.max(by[0] - ly, 0, ly - by[1]);
  const oz = Math.max(bz[0] - lz, 0, lz - bz[1]);
  if (ox > 0 || oy > 0 || oz > 0) return Math.hypot(ox, oy, oz) * s;
  const inside = Math.min(lx - bx[0], bx[1] - lx, ly - by[0], by[1] - ly, lz - bz[0], bz[1] - lz);
  return -inside * s;
}

function legVolumes(leg) {
  return [
    { part: "thigh", clearance: (p) => thighClearance(p, leg) },
    {
      part: "knee",
      clearance: (p) => Math.hypot(p.x - leg.knee.x, p.y - leg.knee.y, p.z - leg.knee.z) - KNEE_RADIUS,
    },
    { part: "shin", clearance: (p) => shinClearance(p, leg) },
    { part: "foot", clearance: (p) => footClearance(p, leg) },
  ];
}

function makeViolationTracker() {
  return {
    worst: { c: Infinity, at: null },
    inner: { c: Infinity, at: null },
    violations: 0,
    message(label) {
      const w = this.inner.at ?? this.worst.at;
      return (
        `${label}: ${this.violations} arm/leg vertex violations under ${ARM_LEG_MIN} m; ` +
        `worst clearance ${this.inner.c.toFixed(4)} m ` +
        `(part=${w.part} legSide=${w.legSide} armSide=${w.armSide} which=${w.which} ` +
        `sit=${w.sit} pop=${w.pop} blend=${w.blend} u=${w.u} wave=${w.wave} phase=${w.phase} ` +
        `mod=${w.mod} vertex=${w.vertex} at [${w.p.join(", ")}])`
      );
    },
  };
}

/**
 * Check every skinned vertex of both arms against the same-side leg for one
 * pose. Cross-side legs cannot be reached: arms are asserted own-side
 * (x > 0.01 / x < -0.01 in body-clipping.test.mjs) and every leg part stays
 * on its own side of the centreline with its outermost surface at |x| >= 0.009
 * (prone hip x 0.08/0.09 minus max thigh radius 0.071), so an arm vertex on
 * the opposite side would already have crossed the centreline.
 */
function checkArmLegPose(tracker, {
  label, sit, pop, legSitS, legPopS, legAnchors, blend, u, wave, wavePhase, mod,
}) {
  const params = new Array(10).fill(0);
  sampleArmCycle(u, blend, params);
  if (mod) {
    params[0] += mod.wristX;
    params[1] += mod.wristZ;
    params[6] += mod.yawOut;
    params[7] += mod.roll;
  }
  const volumes = {
    [-1]: legVolumes(legAnchors[-1]),
    [1]: legVolumes(legAnchors[1]),
  };
  for (const rig of rigs) {
    // `wave` carries the waving arm's side (-1 / 1); the active rig waves at 1.
    const armWave = wave && rig.side === wave ? 1 : 0;
    poseArmAndHand(
      rig, params, 0.3, 1, pop, CALM_WATERLINE_Y, () => CALM_WATERLINE_Y,
      1 / 60, boardGroup, sit, armWave, wavePhase,
    );
    const legSide = rig.side;
    const vols = volumes[legSide];
    for (const which of ["mesh", "outline"]) {
      const pts = skinners.get(`${rig.side}:${which}`)();
      for (let i = 0; i < pts.length; i += 3) {
        const x = pts[i];
        const y = pts[i + 1];
        const z = pts[i + 2];
        for (const vol of vols) {
          const c = vol.clearance({ x, y, z });
          if (c >= ARM_LEG_MIN && c >= tracker.worst.c) continue;
          if (c < tracker.worst.c) {
            tracker.worst = {
              c,
              at: {
                label, part: vol.part, legSide, armSide: rig.side, which,
                sit, pop, blend, u, wave: armWave, phase: wavePhase, mod: mod?.tag ?? "none",
                vertex: i / 3, p: [f4(x), f4(y), f4(z)],
              },
            };
          }
          if (c < ARM_LEG_MIN) {
            tracker.violations++;
            if (c < tracker.inner.c) {
              tracker.inner = {
                c,
                at: {
                  label, part: vol.part, legSide, armSide: rig.side, which,
                  sit, pop, blend, u, wave: armWave, phase: wavePhase, mod: mod?.tag ?? "none",
                  vertex: i / 3, p: [f4(x), f4(y), f4(z)],
                },
              };
            }
          }
        }
      }
    }
  }
}

const SIDES = [-1, 1];
const US_8 = Array.from({ length: 8 }, (_, i) => i / 8);
const BLENDS = [0, 0.5, 1];
const BRACE_VARIANTS = [
  { tag: "neutral", wristX: 0, wristZ: 0, yawOut: 0, roll: 0 },
  { tag: "braceIn", wristX: 0.06, wristZ: -0.16, yawOut: -0.12, roll: 0.1 },
  { tag: "braceOut", wristX: -0.03, wristZ: 0.07, yawOut: 0.45, roll: 0.3 },
];

// ---------------------------------------------------------------------------
// Test 1: rendered complete human body vs the solid board hull across the grid.
// ---------------------------------------------------------------------------
test("complete human body (torso, shorts, legs, feet) clears the solid board hull across the sit/pop grid", () => {
  const N = 16;
  let worst = { c: Infinity, at: null };
  let samples = 0;
  let inside = 0;
  const perPart = new Map();

  for (let i = 0; i <= N; i++) {
    const sitS = i / N;
    for (let j = 0; j <= N; j++) {
      const popUpS = j / N;
      solveBodyPose(bodyPoseScratch, sitS, popUpS, null);
      humanBody.setPose(bodyPoseScratch);
      humanGroup.updateMatrixWorld(true);
      forEachBodyVertex((p, part) => {
        samples++;
        if (insideHull(p)) inside++;
        const c = hullClearance(p);
        if (c < worst.c) {
          worst = {
            c,
            at: { part, sitS: f4(sitS), popUpS: f4(popUpS), p: v3(p) },
          };
        }
        const prev = perPart.get(part);
        if (prev === undefined || c < prev) perPart.set(part, c);
        if (c < CLEAR_MIN) {
          assert.fail(
            `human-body hull clipping at sitS=${sitS.toFixed(3)} popUpS=${popUpS.toFixed(3)} on ${part}: ` +
              `vertex [${v3(p).join(", ")}] clearance ${c.toFixed(4)} < ${CLEAR_MIN}`,
          );
        }
      });
    }
  }
  assert.equal(inside, 0, `${inside} rendered body vertices inside the solid hull`);
  assert.ok(
    worst.c >= CLEAR_MIN,
    `tightest human-body hull clearance ${worst.c.toFixed(4)} at ${JSON.stringify(worst.at)}`,
  );
  assert.ok(samples > 100000, "grid must be dense");
  console.log(
    `[body-full-clipping] worst rendered human-body hull clearance ${worst.c.toFixed(4)} m at ${JSON.stringify(worst.at)}; ` +
      `per-part min: ${[...perPart.entries()].map(([k, v]) => `${k}=${v.toFixed(4)}`).join(" ")}`,
  );

  // Standing endpoint: the rendered foot mesh sole plane rests 4 mm above the
  // local deck, flat, never sinking.
  solveBodyPose(bodyPoseScratch, 0, 1, null);
  humanBody.setPose(bodyPoseScratch);
  humanGroup.updateMatrixWorld(true);
  for (const side of SIDES) {
    const leg = side < 0 ? humanBody.legs.left : humanBody.legs.right;
    const foot = leg.getObjectByName("foot");
    const pos = foot.geometry.getAttribute("position");
    const tmp = new THREE.Vector3();
    let minAbove = Infinity;
    for (let k = 0; k < pos.count; k++) {
      tmp.fromBufferAttribute(pos, k).applyMatrix4(foot.matrixWorld);
      minAbove = Math.min(minAbove, tmp.y - deckSurfaceY(tmp.z));
    }
    assert.equal(
      bodyPoseScratch.legs[side < 0 ? "left" : "right"].footPitch,
      0,
      `standing side=${side}: foot must stay flat (footPitch 0)`,
    );
    assert.ok(
      Math.abs(minAbove - 0.004) < 0.002,
      `standing side=${side}: rendered foot sole must rest 4 mm above the deck (got ${minAbove.toFixed(4)} m)`,
    );
    assert.ok(
      minAbove >= CLEAR_MIN,
      `standing side=${side}: rendered sole sinks into the deck (${minAbove.toFixed(4)} m)`,
    );
  }

  // Seated endpoint: rendered submerged calf/foot vertices stay outboard of
  // the hull rail.
  solveBodyPose(bodyPoseScratch, 1, 0, null);
  humanBody.setPose(bodyPoseScratch);
  humanGroup.updateMatrixWorld(true);
  let minOutboard = { m: Infinity, at: null };
  for (const side of SIDES) {
    const lg = side < 0 ? humanBody.legs.left : humanBody.legs.right;
    for (const name of ["shin", "foot"]) {
      const mesh = lg.getObjectByName(name);
      const pos = mesh.geometry.getAttribute("position");
      const tmp = new THREE.Vector3();
      let below = 0;
      for (let k = 0; k < pos.count; k++) {
        tmp.fromBufferAttribute(pos, k).applyMatrix4(mesh.matrixWorld);
        if (tmp.y >= deckSurfaceY(tmp.z)) continue;
        below++;
        const outboard = Math.abs(tmp.x) - boardHullHalfWidth(tmp.z);
        if (outboard < minOutboard.m) {
          minOutboard = { m: outboard, at: { side, part: name, p: v3(tmp) } };
        }
        assert.ok(
          outboard >= CLEAR_MIN,
          `seated submerged ${name} vertex [${v3(tmp).join(", ")}] side=${side} is not outboard of the hull ` +
            `(outboard margin ${outboard.toFixed(4)} < ${CLEAR_MIN})`,
        );
      }
      assert.ok(below > 0, `seated ${name} side=${side} must hang below the deck`);
    }
  }
});

// ---------------------------------------------------------------------------
// Test 2a: arms vs legs in the canonical seated pose.
// ---------------------------------------------------------------------------
test("seated arms and hands do not penetrate thighs, knees, shins or feet", () => {
  const seated = seatedBodyPose(false, 0);
  const legAnchors = {
    [-1]: seatedLegAnchors(seated, -1),
    [1]: seatedLegAnchors(seated, 1),
  };
  const tracker = makeViolationTracker();

  // At sit=1 poseArmAndHand snaps armParams exactly to SIT_ARM_VALUES
  // (blend = params + (SIT - params) * sitS with sitS = 1) and relax is
  // multiplied by (1 - sitS) = 0, so stroke blend/u/brace cannot change the
  // seated pose. Only the opposite-arm wave (side + phase) varies the arms.
  checkArmLegPose(tracker, {
    label: "seated-rest", sit: 1, pop: 0, legSitS: 1, legPopS: 0, legAnchors,
    blend: 0, u: 0, wave: 0, wavePhase: 0, mod: null,
  });
  for (const waveSide of SIDES) {
    for (const phase of [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]) {
      checkArmLegPose(tracker, {
        label: "seated-wave", sit: 1, pop: 0, legSitS: 1, legPopS: 0, legAnchors,
        blend: 0, u: 0, wave: waveSide, wavePhase: phase, mod: null,
      });
    }
  }

  console.log(
    `[body-full-clipping] seated arms vs legs min clearance ${tracker.worst.c.toFixed(4)} m ` +
      `(part=${tracker.worst.at.part} which=${tracker.worst.at.which} at [${tracker.worst.at.p.join(", ")}])`,
  );
  assert.equal(tracker.violations, 0, tracker.message("seated arms vs legs"));
});

// ---------------------------------------------------------------------------
// Test 2b: arms vs legs in the canonical standing pose.
// ---------------------------------------------------------------------------
test("standing arms and hands do not penetrate thighs, knees, shins or feet", () => {
  const standing = standingBodyPose(false, 0);
  const legAnchors = {
    [-1]: standingLegAnchors(standing, -1),
    [1]: standingLegAnchors(standing, 1),
  };
  const tracker = makeViolationTracker();

  for (const mod of BRACE_VARIANTS) {
    for (const blend of BLENDS) {
      for (const u of US_8) {
        checkArmLegPose(tracker, {
          label: "standing", sit: 0, pop: 1, legSitS: 0, legPopS: 1, legAnchors,
          blend, u, wave: 0, wavePhase: 0, mod,
        });
      }
    }
  }

  console.log(
    `[body-full-clipping] standing arms vs legs min clearance ${tracker.worst.c.toFixed(4)} m ` +
      `(part=${tracker.worst.at.part} which=${tracker.worst.at.which} at [${tracker.worst.at.p.join(", ")}])`,
  );
  assert.equal(tracker.violations, 0, tracker.message("standing arms vs legs"));
});

// ---------------------------------------------------------------------------
// Test 3: skeleton-eye near-sphere safety for ALL body parts across sit/pop.
// ---------------------------------------------------------------------------
test("no arm within 0.12 m and no visible body vertex within 0.10 m of the skeleton eye across sit/pop blends", () => {
  const rawSmooth = (t) => t * t * (3 - 2 * t);
  let worstArm = { d: Infinity, at: null };
  let worstBody = { d: Infinity, at: null };
  let samples = 0;

  for (const sit of [0, 0.25, 0.5, 0.75, 1]) {
    for (const pop of [0, 0.25, 0.5, 0.75, 1]) {
      const sitS = rawSmooth(sit);
      const popUpS = THREE.MathUtils.smoothstep(pop, 0.12, 0.62);
      // Scene camera eye: the blended skeleton's own eye anchor (same pose
      // the rendered body mesh reads), no independent eye-height literals.
      solveBodyPose(bodyPoseScratch, sitS, popUpS, null);
      const eye = { ...bodyPoseScratch.eye };
      humanBody.setPose(bodyPoseScratch);
      humanGroup.updateMatrixWorld(true);

      let armSamples = 0;
      const params = new Array(10).fill(0);
      for (const blend of BLENDS) {
        for (const u of [0, 0.25, 0.5, 0.75]) {
          sampleArmCycle(u, blend, params);
          for (const rig of rigs) {
            poseArmAndHand(
              rig, params, 0, 1, pop, CALM_WATERLINE_Y, () => CALM_WATERLINE_Y,
              1 / 60, boardGroup, sit, 0, 0,
            );
            const pts = skinners.get(`${rig.side}:mesh`)();
            // outline expands outward; it can only move vertices further from
            // an interior eye, but check it too for completeness.
            for (let i = 0; i < pts.length; i += 3) {
              samples++;
              armSamples++;
              const p = { x: pts[i], y: pts[i + 1], z: pts[i + 2] };
              const d = Math.hypot(p.x - eye.x, p.y - eye.y, p.z - eye.z);
              if (d < worstArm.d) {
                worstArm = { d, at: { side: rig.side, sit, pop, blend, u, p: v3(p), eye: v3(eye) } };
              }
              if (d < EYE_MIN) {
                assert.fail(
                  `arm sample [${v3(p).join(", ")}] crowds eye at sit=${sit} pop=${pop} blend=${blend} u=${u} ` +
                    `eye [${v3(eye).join(", ")}]: distance ${d.toFixed(4)} < ${EYE_MIN}`,
                );
              }
            }
          }
        }
      }
      assert.ok(armSamples > 0, "arm blend scan must sample the arm mesh");

      forEachBodyVertex((p, part) => {
        samples++;
        const d = Math.hypot(p.x - eye.x, p.y - eye.y, p.z - eye.z);
        if (d < worstBody.d) {
          worstBody = { d, at: { part, sit, pop, p: v3(p), eye: v3(eye) } };
        }
        if (d < EYE_MIN_BODY) {
          assert.fail(
            `${part} vertex [${v3(p).join(", ")}] crowds eye at sit=${sit} pop=${pop} ` +
              `eye [${v3(eye).join(", ")}]: distance ${d.toFixed(4)} < ${EYE_MIN_BODY}`,
          );
        }
      });
    }
  }

  assert.ok(
    worstArm.d >= EYE_MIN,
    `tightest arm vertex eye distance ${worstArm.d.toFixed(4)} at ${JSON.stringify(worstArm.at)}`,
  );
  assert.ok(
    worstBody.d >= EYE_MIN_BODY,
    `tightest visible body vertex eye distance ${worstBody.d.toFixed(4)} at ${JSON.stringify(worstBody.at)}`,
  );
  assert.ok(samples > 10000, "eye blend scan must be dense");
  console.log(
    `[body-full-clipping] tightest eye distance: arm ${worstArm.d.toFixed(4)} m, visible body ${worstBody.d.toFixed(4)} m ` +
      `(${worstBody.at.part} at sit=${worstBody.at.sit} pop=${worstBody.at.pop})`,
  );
});

// ---------------------------------------------------------------------------
// Test 4: realistic pop-up path from seated (pose.ts cascade dynamics).
// ---------------------------------------------------------------------------
test("arms and legs stay clear along the scene pop-up path from seated", () => {
  const seated = seatedBodyPose(false, 0);
  const standing = standingBodyPose(false, 0);
  const rawSmooth = (t) => t * t * (3 - 2 * t);
  const tracker = makeViolationTracker();

  // pop-up from seated: sitTarget=0 -> sit decays with SIT_TAU, while
  // popUp rises with POPUP_RISE_CASCADE_TAU. Sample from t=0.1 s (the seated
  // rest endpoint itself is covered by test 2a) through settled standing.
  for (let step = 2; step <= 32; step++) {
    const t = step * 0.05;
    const sit = Math.exp(-t / SIT_TAU);
    const pop = 1 - Math.exp(-t / POPUP_RISE_CASCADE_TAU);
    const legSitS = rawSmooth(sit);
    const legPopS = THREE.MathUtils.smoothstep(pop, 0.12, 0.62);
    const legAnchors = {
      [-1]: blendedLegAnchors(seated, standing, -1, legSitS, legPopS),
      [1]: blendedLegAnchors(seated, standing, 1, legSitS, legPopS),
    };
    for (const mod of BRACE_VARIANTS) {
      for (const blend of BLENDS) {
        for (const u of [0, 0.25, 0.5, 0.75]) {
          checkArmLegPose(tracker, {
            label: `pop-path t=${t.toFixed(2)}`,
            sit, pop, legSitS, legPopS, legAnchors,
            blend, u, wave: 0, wavePhase: 0, mod,
          });
        }
      }
    }
  }

  console.log(
    `[body-full-clipping] pop-up path from seated arms vs legs min clearance ${tracker.worst.c.toFixed(4)} m ` +
      `(part=${tracker.worst.at.part} which=${tracker.worst.at.which} at [${tracker.worst.at.p.join(", ")}])`,
  );
  assert.equal(tracker.violations, 0, tracker.message("pop-up path from seated"));
});

// ---------------------------------------------------------------------------
// Test 4b: realistic wave-takeoff pop-up path from PRONE (the shipped route:
// READY auto-lies prone, TAKEOFF raises popUp from the prone body).
// ---------------------------------------------------------------------------
test("arms and legs stay clear along the scene pop-up path from prone", () => {
  const seated = seatedBodyPose(false, 0);
  const standing = standingBodyPose(false, 0);
  const tracker = makeViolationTracker();
  for (let step = 2; step <= 32; step++) {
    const t = step * 0.05;
    const sit = 0;
    const pop = 1 - Math.exp(-t / POPUP_RISE_CASCADE_TAU);
    const legSitS = 0;
    const legPopS = THREE.MathUtils.smoothstep(pop, 0.12, 0.62);
    const legAnchors = {
      [-1]: blendedLegAnchors(seated, standing, -1, legSitS, legPopS),
      [1]: blendedLegAnchors(seated, standing, 1, legSitS, legPopS),
    };
    for (const mod of BRACE_VARIANTS) {
      for (const blend of BLENDS) {
        for (const u of [0, 0.25, 0.5, 0.75]) {
          checkArmLegPose(tracker, {
            label: `prone-pop t=${t.toFixed(2)}`,
            sit, pop, legSitS, legPopS, legAnchors,
            blend, u, wave: 0, wavePhase: 0, mod,
          });
        }
      }
    }
  }
  console.log(
    `[body-full-clipping] pop-up path from prone arms vs legs min clearance ${tracker.worst.c.toFixed(4)} m ` +
      `(part=${tracker.worst.at.part} which=${tracker.worst.at.which} at [${tracker.worst.at.p.join(", ")}])`,
  );
  assert.equal(tracker.violations, 0, tracker.message("pop-up path from prone"));
});

// ---------------------------------------------------------------------------
// Test 5: pop-up palm-support phase (owner acceptance): palms flat on the
// deck beside the lower ribs (palm down, fingers forward, elbows tucked)
// while the chest pushes up, then release into standing; the front foot lands
// between the two support-hand positions.
// ---------------------------------------------------------------------------
test("pop-up plants flat palms beside the ribs before releasing, front foot lands between the hands", () => {
  const standing = standingBodyPose(false, 0);
  const params = new Array(10).fill(0);
  sampleArmCycle(0.25, 0.5, params);
  const H = (rig, i, bi) => new THREE.Vector3(ARM_HEADS[i * 3] * rig.side, ARM_HEADS[i * 3 + 1], ARM_HEADS[i * 3 + 2]).applyMatrix4(rig.bones[bi].matrix);
  const poseSupport = (pop) => {
    for (const rig of rigs) poseArmAndHand(rig, params, 0, 1, pop, CALM_WATERLINE_Y, () => CALM_WATERLINE_Y, 1 / 60, boardGroup, 0, 0, 0);
  };
  // Stable planted window (pop 0.20..0.40): palm flat, down, fingers forward.
  const palmX = [];
  let prevWrist = null;
  let maxPlantDrift = 0;
  let palmClearMin = Infinity, palmClearMax = -Infinity, maxElbowDx = 0;
  for (const pop of [0.18, 0.24, 0.30, 0.34]) {
    poseSupport(pop);
    for (const rig of rigs) {
      const w = rig.wristWorld;
      const palm = rig.palmCenterWorld;
      palmClearMin = Math.min(palmClearMin, palm.y - deckSurfaceY(palm.z));
      palmClearMax = Math.max(palmClearMax, palm.y - deckSurfaceY(palm.z));
      assert.ok(palm.y - deckSurfaceY(palm.z) > 0.015 && palm.y - deckSurfaceY(palm.z) < 0.07,
        `pop=${pop}: support palm must rest just above the deck (got ${(palm.y - deckSurfaceY(palm.z)).toFixed(3)} m)`);
      assert.ok(Math.abs(w.z + 0.30) < 0.05, `pop=${pop}: support wrist must sit beside the lower ribs (z ${w.z.toFixed(3)})`);
      assert.ok(Math.abs(Math.abs(w.x) - 0.215) < 0.05, `pop=${pop}: support wrist x ${w.x.toFixed(3)}`);
      if (rig.side > 0) {
        // Canonical right-arm hand frame (left is the exact mirror).
        const q = new THREE.Quaternion();
        rig.bones[2].matrix.decompose(new THREE.Vector3(), q, new THREE.Vector3());
        const dorsal = new THREE.Vector3(0.81916, 0.56397, -0.10444).applyQuaternion(q).normalize();
        assert.ok(dorsal.y > 0.85, `pop=${pop}: palm must face down (dorsal y ${dorsal.y.toFixed(2)})`);
      }
      const kdir = rig.fingerTipWorld[1].clone().sub(rig.fingerBaseWorld[1]).normalize();
      assert.ok(kdir.z < -0.75, `pop=${pop}: fingers must point forward toward the nose (dir z ${kdir.z.toFixed(2)})`);
      // Elbows tucked: elbow close to the shoulder/rib line, not flared wide.
      const sh = H(rig, 0, 0);
      const el = H(rig, 1, 1);
      maxElbowDx = Math.max(maxElbowDx, Math.abs(el.x - sh.x));
      assert.ok(Math.abs(el.x - sh.x) < 0.18, `pop=${pop}: support elbow must stay tucked (dx ${(el.x - sh.x).toFixed(3)})`);
      if (rig.side > 0) palmX.push(Math.abs(palm.x));
      if (prevWrist) {
        const prev = prevWrist.get(rig.side);
        maxPlantDrift = Math.max(maxPlantDrift, prev.distanceTo(rig.wristWorld));
      }
    }
    prevWrist = new Map(rigs.map((r) => [r.side, r.wristWorld.clone()]));
  }
  assert.ok(maxPlantDrift < 0.02, `support hands must stay planted while the chest rises (drift ${maxPlantDrift.toFixed(3)})`);
  // Front foot (left, toward the nose) lands between the two support hands.
  const supportHandX = palmX.reduce((a, b) => a + b, 0) / palmX.length;
  const frontFoot = standing.legs.left.foot;
  assert.ok(Math.abs(frontFoot.x) < supportHandX - 0.04,
    `front foot (x ${frontFoot.x.toFixed(3)}) must land between the support hands (+-${supportHandX.toFixed(3)})`);

  // Smooth trajectory: (a) refining the pop parameter halves the max wrist
  // step (no jump discontinuity), (b) the real 60fps 3-stage pop cascade
  // moves the wrist at a bounded per-frame speed.
  const stepOver = (rig, N) => {
    let prev = null;
    let max = 0;
    for (let i = 0; i <= N; i++) {
      poseArmAndHand(rig, params, 0, 1, i / N, CALM_WATERLINE_Y, () => CALM_WATERLINE_Y, 1 / 60, boardGroup, 0, 0, 0);
      const w = rig.wristWorld.clone();
      if (prev) max = Math.max(max, prev.distanceTo(w));
      prev = w;
    }
    return max;
  };
  const ratios = [];
  for (const rig of rigs) {
    const coarse = stepOver(rig, 120);
    const fine = stepOver(rig, 240);
    const ratio = fine > 1e-9 ? coarse / fine : 1;
    ratios.push(ratio);
    assert.ok(ratio > 1.7 && ratio < 2.3,
      `pop-up arm path has a jump discontinuity: ${coarse.toFixed(4)} vs ${fine.toFixed(4)} (ratio ${ratio.toFixed(2)})`);
  }
  // 3-stage pop cascade (pose.ts POPUP_RISE_CASCADE_TAU) at 60 fps.
  const k = 1 - Math.exp(-(1 / 60) / POPUP_RISE_CASCADE_TAU);
  let s1 = 0, s2 = 0, vis = 0, prev = null, maxFpsStep = 0;
  for (let f = 0; f <= 60; f++) {
    poseArmAndHand(rigs[1], params, 0, 1, vis, CALM_WATERLINE_Y, () => CALM_WATERLINE_Y, 1 / 60, boardGroup, 0, 0, 0);
    const w = rigs[1].wristWorld.clone();
    if (prev) maxFpsStep = Math.max(maxFpsStep, prev.distanceTo(w));
    prev = w;
    s1 += (1 - s1) * k; s2 += (s1 - s2) * k; vis += (s2 - vis) * k;
  }
  assert.ok(maxFpsStep <= 0.08, `pop-up arm 60fps cascade max wrist step ${maxFpsStep.toFixed(4)} m/frame <= 0.08`);
  console.log(
    `[body-full-clipping] pop-up palm support: palm above deck ${palmClearMin.toFixed(3)}..${palmClearMax.toFixed(3)} m, ` +
      `max hold drift ${maxPlantDrift.toFixed(4)} m, max elbow |dx| ${maxElbowDx.toFixed(3)} m, ` +
      `support hand |x| ${supportHandX.toFixed(3)} vs front foot |x| ${Math.abs(frontFoot.x).toFixed(3)} m, ` +
      `coarse/fine ratios ${ratios.map((r) => r.toFixed(2)).join("/")}, 60fps wrist max step ${maxFpsStep.toFixed(4)} m/frame`,
  );
  // Support posture is absent at the endpoints: pop 0 hand is still prone/
  // stroke forward, pop 1 is the high standing balance hand.
  poseSupport(0);
  const w0 = rigs[1].wristWorld.clone();
  assert.ok(w0.y < 0.30 && w0.z < -0.70, `pop 0 wrist must be prone/stroke forward (${w0.toArray().map((v) => v.toFixed(2))})`);
  poseSupport(1);
  const w1 = rigs[1].wristWorld.clone();
  assert.ok(w1.y > 0.60 && Math.abs(w1.x) > 0.20, `pop 1 wrist must be at the standing arm (${w1.toArray().map((v) => v.toFixed(2))})`);
});
