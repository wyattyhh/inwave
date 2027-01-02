// Full-body interpenetration acceptance beyond the arms-vs-board checks in
// body-clipping.test.mjs. Strict owner rule: "no clipping" = a hard fail.
//
// 1. Legs / feet / boardshorts vs the solid board hull across a dense
//    sitS x popUpS grid (prone -> seated -> standing). Limb surface cloud
//    mirrors scene.ts geometry (thigh loft profile * thighSlim, knee sphere,
//    tapered shin cylinder, foot bbox corners). Every sample must stay
//    strictly outside the solid hull (signed clearance >= 0.002 m).
//    Endpoint contracts: standing soles rest 4 mm above the deck (never sink),
//    seated submerged calves/feet stay outboard of the hull rail.
// 2. Arms / hands vs legs (thighs, knees, shins, feet) in the canonical seated
//    (sit=1, pop=0) and standing (sit=0, pop=1) poses across stroke blends,
//    u phases, brace modulations and the opposite-arm wave. Leg collision
//    volumes mirror the rendered scene geometry:
//      - thigh: capsule hip->knee, radius = thighRadiusAt(t) * thighSlim
//        (scene.ts makeLimbGeometry profile, thighSlim = lerp(1, 0.78, sitS))
//      - knee: sphere at the knee anchor, r = 0.044 * max(1, kneeStretch)
//        (same conservative bound as seated-body-frustum.test.mjs)
//      - shin: capsule (knee.x, knee.y - 0.01, knee.z)->ankle, radius
//        BODY_LIMBS.shinRadiusKnee -> shinRadiusAnkle (scene.ts shinGeometry)
//      - foot: axis-aligned foot bbox (FOOT_BBOX) in the foot mesh frame
//    Every skinned arm/hand vertex (skin mesh and inverted-hull outline) must
//    keep >= 0.002 m clearance to every leg part.
// 3. Camera near-plane safety: no arm/hand/foot/leg sample closer than 0.12 m
//    to the eye across scene-faithful sit/pop blends (near plane is 0.05 m).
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
  blendedLegAnchors,
  boardClearance,
  boardHullHalfWidth,
  deckSurfaceY,
  seatedBodyPose,
  seatedLegAnchors,
  standingBodyPose,
  standingLegAnchors,
} from "../src/body-pose.ts";
import { POPUP_RISE_CASCADE_TAU, SIT_TAU } from "../src/pose.ts";

const CLEAR_MIN = 0.002;
const ARM_LEG_MIN = 0.002;
const EYE_MIN = 0.12;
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
// Leg surface cloud (mirrors seated-body-frustum.test.mjs + scene.ts).
// ---------------------------------------------------------------------------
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

// Foot mesh bbox in its own local space (same footGeo as scene.ts, before
// footScale).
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
        out.push({
          x: leg.foot.x + s * x1,
          y: leg.foot.y + s * y2,
          z: leg.foot.z + s * z2,
        });
      }
    }
  }
  return out;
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
    const phi = (i / rings) * Math.PI;
    const rr = Math.sin(phi) * radius;
    const y = center.y - Math.cos(phi) * radius;
    for (let j = 0; j < radial; j++) {
      const ang = (j / radial) * Math.PI * 2;
      out.push(new THREE.Vector3(center.x + Math.cos(ang) * rr, y, center.z + Math.sin(ang) * rr));
    }
  }
  return out;
}

function shinTopOf(leg) {
  // Mirrors scene.ts placeSegment(leg.shin, kneeX, kneeY - 0.01, kneeZ, ...).
  return { x: leg.knee.x, y: leg.knee.y - 0.01, z: leg.knee.z };
}

function legCloud(base, sitS, popUpS) {
  const thighSlim = 1 + (0.78 - 1) * sitS;
  const thigh = ringCloud(base.hip, base.knee, (t) => thighRadiusAt(t) * thighSlim);
  const kneeStretch = 1.06 + (1.1 - 1.06) * popUpS;
  const knee = sphereCloud(base.knee, 0.044 * Math.max(1, kneeStretch));
  const shin = ringCloud(
    shinTopOf(base),
    base.ankle,
    (t) => BODY_LIMBS.shinRadiusKnee + (BODY_LIMBS.shinRadiusAnkle - BODY_LIMBS.shinRadiusKnee) * t,
  );
  const foot = footCorners(base).map((c) => new THREE.Vector3(c.x, c.y, c.z));
  return { thigh, knee, shin, foot, all: [...thigh, ...knee, ...shin, ...foot] };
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
// Leg collision volumes for arms-vs-legs (mirror scene.ts rendered geometry).
// ---------------------------------------------------------------------------
/** Signed clearance from a point to a tapered capsule axis (negative = inside). */
function taperClearance(p, a, b, rFn) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const len2 = abx * abx + aby * aby + abz * abz;
  let t = len2 > 0 ? ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = a.x + abx * t;
  const cy = a.y + aby * t;
  const cz = a.z + abz * t;
  const d = Math.hypot(p.x - cx, p.y - cy, p.z - cz);
  return d - rFn(t);
}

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

function legVolumes(leg, sitS, popUpS) {
  const thighSlim = 1 + (0.78 - 1) * sitS;
  const kneeStretch = 1.06 + (1.1 - 1.06) * popUpS;
  const kneeRadius = 0.044 * Math.max(1, kneeStretch);
  return [
    {
      part: "thigh",
      clearance: (p) => taperClearance(p, leg.hip, leg.knee, (t) => thighRadiusAt(t) * thighSlim),
    },
    {
      part: "knee",
      clearance: (p) => Math.hypot(p.x - leg.knee.x, p.y - leg.knee.y, p.z - leg.knee.z) - kneeRadius,
    },
    {
      part: "shin",
      clearance: (p) => taperClearance(
        p,
        shinTopOf(leg),
        leg.ankle,
        (t) => BODY_LIMBS.shinRadiusKnee + (BODY_LIMBS.shinRadiusAnkle - BODY_LIMBS.shinRadiusKnee) * t,
      ),
    },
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
    [-1]: legVolumes(legAnchors[-1], legSitS, legPopS),
    [1]: legVolumes(legAnchors[1], legSitS, legPopS),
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
// Test 1: legs / feet / boardshorts vs the solid board hull across the grid.
// ---------------------------------------------------------------------------
test("legs, feet and boardshorts clear the solid board hull across the sit/pop grid", () => {
  const seated = seatedBodyPose(false, 0);
  const standing = standingBodyPose(false, 0);
  const N = 16;
  let worst = { c: Infinity, at: null };
  let samples = 0;
  let inside = 0;

  for (let i = 0; i <= N; i++) {
    const sitS = i / N;
    for (let j = 0; j <= N; j++) {
      const popUpS = j / N;
      for (const side of SIDES) {
        const base = blendedLegAnchors(seated, standing, side, sitS, popUpS);
        const cloud = legCloud(base, sitS, popUpS);
        for (const p of cloud.all) {
          samples++;
          if (insideHull(p)) inside++;
          const c = hullClearance(p);
          if (c < worst.c) {
            worst = {
              c,
              at: { sitS: f4(sitS), popUpS: f4(popUpS), side, p: v3(p) },
            };
          }
          if (c < CLEAR_MIN) {
            assert.fail(
              `leg hull clipping at sitS=${sitS.toFixed(3)} popUpS=${popUpS.toFixed(3)} side=${side}: ` +
                `point [${v3(p).join(", ")}] clearance ${c.toFixed(4)} < ${CLEAR_MIN}`,
            );
          }
        }
      }
    }
  }
  assert.equal(inside, 0, `${inside} leg samples inside the solid hull`);
  assert.ok(
    worst.c >= CLEAR_MIN,
    `tightest leg hull clearance ${worst.c.toFixed(4)} at ${JSON.stringify(worst.at)}`,
  );
  assert.ok(samples > 100000, "grid must be dense");

  // Standing endpoint: feet rest 4 mm above the deck, flat, never sinking.
  for (const side of SIDES) {
    const leg = standingLegAnchors(standing, side);
    assert.equal(leg.footPitch, 0, `standing side=${side}: foot must stay flat (footPitch 0)`);
    const soleY = leg.foot.y + BODY_LIMBS.footSoleOffset;
    const deck = deckSurfaceY(leg.foot.z);
    const soleAboveDeck = soleY - deck;
    assert.ok(
      Math.abs(soleAboveDeck - 0.004) < 0.002,
      `standing side=${side}: sole must rest 4 mm above the deck (got ${soleAboveDeck.toFixed(4)} m)`,
    );
    assert.ok(
      soleAboveDeck >= CLEAR_MIN,
      `standing side=${side}: sole sinks into the deck (${soleAboveDeck.toFixed(4)} m)`,
    );
    const solePoint = { x: leg.foot.x, y: soleY, z: leg.foot.z };
    assert.ok(
      boardClearance(solePoint) >= CLEAR_MIN,
      `standing side=${side}: sole point boardClearance ${boardClearance(solePoint).toFixed(4)}`,
    );
  }

  // Seated endpoint: submerged calf/foot samples stay outboard of the hull.
  let minOutboard = { m: Infinity, at: null };
  for (const side of SIDES) {
    const leg = seatedLegAnchors(seated, side);
    const cloud = legCloud(leg, 1, 0);
    for (const p of [...cloud.shin, ...cloud.foot]) {
      if (p.y >= deckSurfaceY(p.z)) continue;
      const outboard = Math.abs(p.x) - boardHullHalfWidth(p.z);
      if (outboard < minOutboard.m) {
        minOutboard = { m: outboard, at: { side, p: v3(p) } };
      }
      assert.ok(
        outboard >= CLEAR_MIN,
        `seated submerged calf/foot point [${v3(p).join(", ")}] side=${side} is not outboard of the hull ` +
          `(outboard margin ${outboard.toFixed(4)} < ${CLEAR_MIN})`,
      );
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

  assert.equal(tracker.violations, 0, tracker.message("standing arms vs legs"));
});

// ---------------------------------------------------------------------------
// Test 3: camera near-plane safety for ALL body parts across sit/pop blends.
// ---------------------------------------------------------------------------
test("no arm, hand, foot or leg sample comes within 0.12 m of the eye across sit/pop blends", () => {
  const seated = seatedBodyPose(false, 0);
  const standing = standingBodyPose(false, 0);
  const rawSmooth = (t) => t * t * (3 - 2 * t);
  let worst = { d: Infinity, at: null };
  let samples = 0;

  for (const portrait of [false, true]) {
    const proneY = 0.45;
    const proneZ = portrait ? 0.04 : -0.04;
    for (const sit of [0, 0.25, 0.5, 0.75, 1]) {
      for (const pop of [0, 0.25, 0.5, 0.75, 1]) {
        const sitS = rawSmooth(sit);
        const popUpS = THREE.MathUtils.smoothstep(pop, 0.12, 0.62);
        const bodySit = sitS * (1 - popUpS);
        // scene.ts camera eye: lerp(lerp(prone, seated, bodySit), standing, popUpS)
        const eyeY = (proneY + (seated.eyeY - proneY) * bodySit) * (1 - popUpS) + standing.eyeY * popUpS;
        const eyeZ = (proneZ + (seated.eyeZ - proneZ) * bodySit) * (1 - popUpS) + standing.eyeZ * popUpS;
        const eye = { x: 0, y: eyeY, z: eyeZ };

        const testPoint = (part, side, p, extra) => {
          samples++;
          const d = Math.hypot(p.x - eye.x, p.y - eye.y, p.z - eye.z);
          if (d < worst.d) {
            worst = {
              d,
              at: { part, side, portrait, sit, pop, ...extra, p: v3(p) },
            };
          }
          if (d < EYE_MIN) {
            assert.fail(
              `${part} sample [${v3(p).join(", ")}] crowds eye at portrait=${portrait} sit=${sit} pop=${pop} ` +
                `eye [${f4(eye.x)}, ${f4(eye.y)}, ${f4(eye.z)}]: distance ${d.toFixed(4)} < ${EYE_MIN}` +
                `${extra ? ` (${JSON.stringify(extra)})` : ""}`,
            );
          }
        };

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
              for (let i = 0; i < pts.length; i += 3) {
                testPoint("arm", rig.side, { x: pts[i], y: pts[i + 1], z: pts[i + 2] }, { blend, u });
              }
            }
          }
        }

        for (const side of SIDES) {
          const base = blendedLegAnchors(seated, standing, side, sitS, popUpS);
          const cloud = legCloud(base, sitS, popUpS);
          for (const p of cloud.all) {
            testPoint("leg", side, p, { limb: true });
          }
        }
      }
    }
  }

  assert.ok(worst.d >= EYE_MIN, `tightest eye distance ${worst.d.toFixed(4)} at ${JSON.stringify(worst.at)}`);
  assert.ok(samples > 10000, "eye blend scan must be dense");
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

  assert.equal(tracker.violations, 0, tracker.message("pop-up path from seated"));
});
