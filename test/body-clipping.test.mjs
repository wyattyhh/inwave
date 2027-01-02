// Strict no-clipping acceptance across the whole first-person arm lifecycle.
//
// A-deck moved the prone rest hands onto the deck, so the arms now traverse
// the board rail on every rest <-> paddle-stroke transition, sit-up, turn and
// pop-up. A linear deck<->water blend used to pass ~4 cm through the solid
// hull (x ~0.26, y ~0.08), and the recovery stroke keys dipped into the deck
// at the physical waterline. This test pins the owner's strict acceptance
// rule ("no clipping") over every realistic state blend:
//   - prone rest and full paddle stroke (every stroke phase, every blend)
//   - seated rail hands, seated wave arm, turning
//   - sit transitions (0.25/0.5/0.75)
//   - standing / riding brace extremes (armFollow offsets)
//   - pop-up transitions (sit -> standing)
// Both the solid skinned arm mesh AND the inverted-hull outline are checked:
// every vertex keeps a positive clearance from the solid board hull, and the
// arms keep their own side of the centreline (x = 0).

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
  proneBodyPose,
  seatedBodyPose,
  standingBodyPose,
} from "../src/body-pose.ts";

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

// CPU skinning of a rig's mesh (same linear-blend formula the GPU uses).
// `expand` mirrors the outline material's vertex-shader offset: the outline
// hull keeps the solid rest positions and pushes each posed vertex out along
// its skinned normal by OUTLINE_WIDTH (see src/arms.ts onBeforeCompile).
function skinnedPoints(rig, mesh, expand = 0) {
  const pos = mesh.geometry.getAttribute("position");
  const si = mesh.geometry.getAttribute("skinIndex");
  const sw = mesh.geometry.getAttribute("skinWeight");
  const nrm = expand > 0 ? mesh.geometry.getAttribute("normal") : null;
  const boneM3 = rig.bones.map((b) => new THREE.Matrix3().setFromMatrix4(b.matrix));
  const v = new THREE.Vector3();
  const acc = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const nAcc = new THREE.Vector3();
  const out = [];
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    acc.set(0, 0, 0);
    nAcc.set(0, 0, 0);
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k);
      if (w === 0) continue;
      const bi = si.getComponent(i, k);
      tmp.copy(v).applyMatrix4(rig.bones[bi].matrix).multiplyScalar(w);
      acc.add(tmp);
      if (nrm) {
        tmp.fromBufferAttribute(nrm, i).applyMatrix3(boneM3[bi]).multiplyScalar(w);
        nAcc.add(tmp);
      }
    }
    if (nrm && nAcc.lengthSq() > 1e-10) acc.addScaledVector(nAcc.normalize(), expand);
    out.push(acc.clone());
  }
  return out;
}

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

const { boardGroup, rigs } = makeRigs();
const water = () => CALM_WATERLINE_Y;
const CLEAR_MIN = 0.002;

const BRACE_VARIANTS = [
  { tag: "neutral", wristX: 0, wristZ: 0, yawOut: 0, roll: 0 },
  { tag: "braceIn", wristX: 0.06, wristZ: -0.16, yawOut: -0.12, roll: 0.1 },
  { tag: "braceOut", wristX: -0.03, wristZ: 0.07, yawOut: 0.45, roll: 0.3 },
];

function verifyPose({ sit, pop, blend, u, wave, mod, label, worst }) {
  const params = new Array(10).fill(0);
  sampleArmCycle(u, blend, params);
  if (mod) {
    params[0] += mod.wristX;
    params[1] += mod.wristZ;
    params[6] += mod.yawOut;
    params[7] += mod.roll;
  }
  for (const rig of rigs) {
    for (const waveSide of wave ? [-1, 1] : [0]) {
      const armWave = wave && rig.side === waveSide ? wave : 0;
      poseArmAndHand(rig, params, 0.3, 1, pop, CALM_WATERLINE_Y, water, 1 / 60, boardGroup, sit, armWave, 0.25);
      for (const [which, mesh, expand] of [["mesh", rig.mesh, 0], ["outline", rig.outlineMesh, OUTLINE_WIDTH]]) {
        for (const p of skinnedPoints(rig, mesh, expand)) {
          const c = hullClearance(p);
          if (c < worst.c) {
            worst.c = c;
            worst.at = { label, sit, pop, blend, u, wave, mod: mod?.tag ?? "none", side: rig.side, which, p: p.toArray().map((n) => Number(n.toFixed(4))) };
          }
          assert.ok(
            c >= CLEAR_MIN,
            `CLIPPING ${which} ${rig.side > 0 ? "R" : "L"} at ${label} sit=${sit} pop=${pop} blend=${blend} u=${u} wave=${wave} mod=${mod?.tag ?? "none"}: vertex ${p.toArray().map((n) => n.toFixed(4))} has hull clearance ${c.toFixed(4)} (min ${CLEAR_MIN})`,
          );
          // Arms stay on their own side of the board centreline.
          if (rig.side > 0) {
            assert.ok(p.x > 0.01, `centreline crossing ${which} R at ${label} sit=${sit} pop=${pop} blend=${blend} u=${u} (x=${p.x.toFixed(4)})`);
          } else {
            assert.ok(p.x < -0.01, `centreline crossing ${which} L at ${label} sit=${sit} pop=${pop} blend=${blend} u=${u} (x=${p.x.toFixed(4)})`);
          }
        }
      }
    }
  }
}

test("strict no-clipping across prone rest, paddle stroke, sit/turn/wave, pop-up and standing brace", () => {
  const worst = { c: Infinity, at: null };
  const usDense = Array.from({ length: 16 }, (_, i) => i / 16);
  const usCoarse = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875];
  const blends = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];

  // 1. Prone rest + full paddle stroke (every blend level, dense phases).
  for (const blend of blends) {
    for (const u of usDense) {
      verifyPose({ sit: 0, pop: 0, blend, u, wave: 0, mod: null, label: "prone", worst });
    }
  }

  // 2. Seated rail hands + the opposite-arm wave.
  for (const blend of [0, 0.5, 1]) {
    for (const u of usCoarse) {
      verifyPose({ sit: 1, pop: 0, blend, u, wave: 0, mod: null, label: "seated", worst });
      verifyPose({ sit: 1, pop: 0, blend, u, wave: 1, mod: null, label: "seated-wave", worst });
    }
  }

  // 3. Sit transitions (rest deck hands -> seated rail hands).
  for (const sit of [0.25, 0.5, 0.75]) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of usCoarse) {
        verifyPose({ sit, pop: 0, blend, u, wave: 0, mod: null, label: "sit-transition", worst });
        verifyPose({ sit, pop: 0, blend, u, wave: 1, mod: null, label: "sit-transition-wave", worst });
      }
    }
  }

  // 4. Standing / riding with the full brace modulation range.
  for (const mod of BRACE_VARIANTS) {
    for (const blend of [0, 0.5, 1]) {
      for (const u of usCoarse) {
        verifyPose({ sit: 0, pop: 1, blend, u, wave: 0, mod, label: "standing", worst });
      }
    }
  }

  // 5. Pop-up transitions (prone/sit -> standing) with a growing brace.
  for (const sit of [0, 0.25, 0.5]) {
    for (const pop of [0.25, 0.5, 0.75]) {
      for (const blend of [0, 0.5, 1]) {
        for (const u of usCoarse) {
          verifyPose({ sit, pop, blend, u, wave: 0, mod: BRACE_VARIANTS[1], label: "pop-transition", worst });
        }
      }
    }
  }

  // Report the tightest clearance measured so thresholds can be revisited
  // with evidence rather than silently loosened.
  assert.ok(worst.c >= CLEAR_MIN, `tightest hull clearance ${worst.c.toFixed(4)} at ${JSON.stringify(worst.at)}`);
});

test("no arm/hand vertex crowds the prone, seated or standing eye (near-plane safety)", () => {
  const prone = proneBodyPose(false, 0);
  const seated = seatedBodyPose(false, 0);
  const standing = standingBodyPose(false, 0);
  // GoPro contract: the eye is the skeleton's posed eye anchor (prone eye is
  // now 0, 0.4430, -0.4758 - near the nose, not the old (0.45, 0.04)).
  const eyes = [
    { name: "prone", eye: new THREE.Vector3(prone.eye.x, prone.eye.y, prone.eye.z) },
    { name: "seated", eye: new THREE.Vector3(seated.eye.x, seated.eye.y, seated.eye.z) },
    { name: "standing", eye: new THREE.Vector3(standing.eye.x, standing.eye.y, standing.eye.z) },
  ];
  const params = new Array(10).fill(0);
  const MIN_EYE = 0.15;
  const worst = { d: Infinity, at: null };
  for (const { name, eye } of eyes) {
    const sit = name === "seated" ? 1 : 0;
    const pop = name === "standing" ? 1 : 0;
    for (const blend of [0, 0.5, 1]) {
      for (const u of [0, 0.25, 0.5, 0.75]) {
        sampleArmCycle(u, blend, params);
        for (const rig of rigs) {
          poseArmAndHand(rig, params, 0, 1, pop, CALM_WATERLINE_Y, water, 1 / 60, boardGroup, sit, 0, 0);
          for (const p of [
            ...skinnedPoints(rig, rig.mesh),
            ...skinnedPoints(rig, rig.outlineMesh, OUTLINE_WIDTH),
          ]) {
            const d = p.distanceTo(eye);
            if (d < worst.d) {
              worst.d = d;
              worst.at = { name, blend, u, side: rig.side, p: p.toArray().map((n) => Number(n.toFixed(3))) };
            }
            assert.ok(
              d >= MIN_EYE,
              `arm vertex near ${name} eye: ${p.toArray().map((n) => n.toFixed(3))} distance ${d.toFixed(3)} (< ${MIN_EYE})`,
            );
          }
        }
      }
    }
  }
  assert.ok(worst.d >= MIN_EYE, `tightest eye distance ${worst.d.toFixed(3)} at ${JSON.stringify(worst.at)}`);
});

// ---------------------------------------------------------------------------
// Arm vs full-body volumes (torso, shorts shell, shoulder caps, thighs, knees,
// shins, neck, head) -- the 1.78 m human-body.ts contract:
//   torso loft rings (rx/rz) pelvis .168/.098 -> waist .145/.095 ->
//     chest .19/.116 -> shoulder line .188/.095 (max .208/.108 at s .495);
//   shorts shell rx up to .181, rz .11 (y -0.085..0.125 around spineBase);
//   shoulder caps ellipsoid radius .056 (x1.06 conservative -> .0594);
//   thigh loft .09 -> .066 radius from hip-0.03*dir to knee+0.015*dir;
//   knee sphere r .05 (x1.03); shin loft .05 -> .034 from knee-0.02*dir to
//     ankle; neck r .058 -> .052; head rings rx .0775, rz .0975, y +-0.115.
// A posed arm vertex is checked against every volume with an exact loft
// ellipse approximation (radial distance scaled by the local ring radius).
// ---------------------------------------------------------------------------

const TORSO_RINGS = [
  { y: 0.0, rx: 0.168, rz: 0.098 }, { y: 0.07, rx: 0.158, rz: 0.096 }, { y: 0.14, rx: 0.148, rz: 0.094 },
  { y: 0.22, rx: 0.145, rz: 0.095 }, { y: 0.3, rx: 0.152, rz: 0.102 }, { y: 0.38, rx: 0.166, rz: 0.112 },
  { y: 0.45, rx: 0.19, rz: 0.116 }, { y: 0.495, rx: 0.208, rz: 0.108 }, { y: 0.51, rx: 0.188, rz: 0.095 },
];
const SHORTS_RINGS = [
  { y: -0.085, rx: 0.15, rz: 0.092 }, { y: -0.055, rx: 0.172, rz: 0.104 }, { y: -0.015, rx: 0.181, rz: 0.11 },
  { y: 0.035, rx: 0.18, rz: 0.11 }, { y: 0.085, rx: 0.172, rz: 0.104 }, { y: 0.125, rx: 0.16, rz: 0.098 },
];
const THIGH_RINGS = [
  { y: 0, rx: 0.09, rz: 0.09 }, { y: 0.15, rx: 0.088, rz: 0.088 }, { y: 0.45, rx: 0.08, rz: 0.08 },
  { y: 0.8, rx: 0.071, rz: 0.071 }, { y: 1.0, rx: 0.066, rz: 0.066 },
];
const SHIN_RINGS = [
  { y: 0, rx: 0.05, rz: 0.05 }, { y: 0.12, rx: 0.052, rz: 0.052 }, { y: 0.45, rx: 0.048, rz: 0.048 },
  { y: 0.8, rx: 0.039, rz: 0.039 }, { y: 1.0, rx: 0.034, rz: 0.034 },
];
const HEAD_RINGS = [
  { y: -0.115, rx: 0.04, rz: 0.058 }, { y: -0.098, rx: 0.058, rz: 0.08 }, { y: -0.06, rx: 0.071, rz: 0.093 },
  { y: -0.015, rx: 0.0775, rz: 0.0975 }, { y: 0.035, rx: 0.0775, rz: 0.096 }, { y: 0.075, rx: 0.07, rz: 0.086 },
  { y: 0.102, rx: 0.05, rz: 0.062 }, { y: 0.115, rx: 0.018, rz: 0.024 },
];
const CAP_RADIUS = 0.056;
const KNEE_RADIUS = 0.05;
const BODY_CLEAR_MIN = 0.002;

function v3(o) {
  return new THREE.Vector3(o.x, o.y, o.z);
}
function unit(v) {
  return v.clone().normalize();
}
function lerpV(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
}
function lerpUnit(a, b, t) {
  const v = lerpV(a, b, t);
  const l = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / l, y: v.y / l, z: v.z / l };
}
function perpFrame(axis) {
  const a = unit(axis);
  const ref = Math.abs(a.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const u = unit(new THREE.Vector3().crossVectors(a, ref));
  const w = unit(new THREE.Vector3().crossVectors(a, u));
  return [u, a, w];
}
function ringAt(rings, y) {
  if (y < rings[0].y) return { rx: rings[0].rx, rz: rings[0].rz, inside: false, d: rings[0].y - y };
  for (let i = 0; i < rings.length - 1; i++) {
    const a = rings[i];
    const b = rings[i + 1];
    if (y <= b.y) {
      const t = (y - a.y) / (b.y - a.y);
      return { rx: a.rx + (b.rx - a.rx) * t, rz: a.rz + (b.rz - a.rz) * t, inside: true, d: 0 };
    }
  }
  const r = rings[rings.length - 1];
  return { rx: r.rx, rz: r.rz, inside: false, d: y - r.y };
}
function loftClearance(p, origin, axX, axY, axZ, rings) {
  const d = p.clone().sub(origin);
  const x = d.dot(axX);
  const y = d.dot(axY);
  const z = d.dot(axZ);
  const r = ringAt(rings, y);
  const radial = (Math.sqrt((x / r.rx) ** 2 + (z / r.rz) ** 2) - 1) * Math.min(r.rx, r.rz);
  if (r.inside) return radial;
  return Math.hypot(r.d, Math.max(0, radial));
}
function bodyVolumes(sit, pop) {
  const P0 = proneBodyPose(false, 0);
  const P1 = seatedBodyPose(false, 0);
  const P2 = standingBodyPose(false, 0);
  const ss = THREE.MathUtils.smoothstep(sit, 0, 1);
  const standS = THREE.MathUtils.smoothstep(pop, 0.12, 0.62);
  const mix3 = (key) => lerpV(lerpV(P0[key], P1[key], ss), P2[key], standS);
  const mix3n = (key) => lerpUnit(lerpUnit(P0[key], P1[key], ss), P2[key], standS);
  const spineBase = v3(mix3("spineBase"));
  const spineUp = v3(mix3n("spineUp"));
  const torsoRight = v3(mix3n("torsoRight"));
  const torsoForward = v3(mix3n("torsoForward"));
  const headCenter = v3(mix3("headCenter"));
  const headUp = v3(mix3n("headUp"));
  const headForward = v3(mix3n("headForward"));
  const neckBase = v3(mix3("neckBase"));
  const neckTop = v3(mix3("neckTop"));
  const shR = v3(lerpV(lerpV(P0.shoulders.right, P1.shoulders.right, ss), P2.shoulders.right, standS));
  const shL = v3(lerpV(lerpV(P0.shoulders.left, P1.shoulders.left, ss), P2.shoulders.left, standS));
  const parts = [
    { name: "torso", f: (p) => loftClearance(p, spineBase, torsoRight, spineUp, torsoForward, TORSO_RINGS) },
    { name: "shorts", f: (p) => loftClearance(p, spineBase, torsoRight, spineUp, torsoForward, SHORTS_RINGS) },
    { name: "head", f: (p) => loftClearance(p, headCenter, torsoRight, headUp, headForward, HEAD_RINGS) },
    { name: "shoulderCapR", f: (p) => p.distanceTo(shR) - CAP_RADIUS * 1.06 },
    { name: "shoulderCapL", f: (p) => p.distanceTo(shL) - CAP_RADIUS * 1.06 },
  ];
  {
    const nb = v3(neckBase);
    const nt = v3(neckTop);
    parts.push({
      name: "neck",
      f: (p) => {
        const ab = nt.clone().sub(nb);
        const t = THREE.MathUtils.clamp(p.clone().sub(nb).dot(ab) / ab.lengthSq(), 0, 1);
        return p.distanceTo(nb.clone().addScaledVector(ab, t)) - (0.058 - 0.006 * t);
      },
    });
  }
  for (const [tag, side] of [["R", 1], ["L", -1]]) {
    const leg = blendedLegAnchors(P1, P2, side, ss, standS);
    const hip = v3(leg.hip);
    const knee = v3(leg.knee);
    const ankle = v3(leg.ankle);
    const td = unit(knee.clone().sub(hip));
    const tStart = hip.clone().addScaledVector(td, -0.03);
    const tLen = HUMAN.thigh + 0.03 + 0.015;
    const [tX, tY, tZ] = perpFrame(td);
    parts.push({
      name: `thigh${tag}`,
      f: (p) => loftClearance(p, tStart, tX, tY, tZ, THIGH_RINGS.map((r) => ({ y: r.y * tLen, rx: r.rx, rz: r.rz }))),
    });
    parts.push({ name: `knee${tag}`, f: (p) => p.distanceTo(knee) - KNEE_RADIUS * 1.03 });
    const sd = unit(ankle.clone().sub(knee));
    const sStart = knee.clone().addScaledVector(sd, -0.02);
    const sLen = BODY_LIMBS.shin + 0.02;
    const [sX, sY, sZ] = perpFrame(sd);
    parts.push({
      name: `shin${tag}`,
      f: (p) => loftClearance(p, sStart, sX, sY, sZ, SHIN_RINGS.map((r) => ({ y: r.y * sLen, rx: r.rx, rz: r.rz }))),
    });
  }
  return parts;
}
function bodyClearance(parts, points) {
  let worst = { c: Infinity, part: null, p: null };
  for (const p of points) {
    for (const part of parts) {
      const c = part.f(p);
      if (c < worst.c) worst = { c, part: part.name, p: p.clone() };
    }
  }
  return worst;
}

test("arms stay clear of the full body volumes (torso, caps, legs, head) in steady poses and real sit/pop transitions", () => {
  const worst = { c: Infinity, at: null };
  const us = [0, 0.25, 0.5, 0.75];
  const check = (label, params, opts, sit, pop) => {
    const parts = bodyVolumes(sit, pop);
    for (const rig of rigs) {
      poseArmAndHand(rig, params, 0.3, 1, opts.pop, CALM_WATERLINE_Y, water, 1 / 60, boardGroup, opts.sit, opts.wave ?? 0, opts.wavePhase ?? 0);
      const pts = [
        ...skinnedPoints(rig, rig.mesh),
        ...skinnedPoints(rig, rig.outlineMesh, OUTLINE_WIDTH),
      ];
      const w = bodyClearance(parts, pts);
      if (w.c < worst.c) {
        worst.c = w.c;
        worst.at = {
          label, sit: opts.sit, pop: opts.pop, wave: opts.wave ?? 0, mod: opts.mod?.tag ?? "none",
          side: rig.side, part: w.part, p: w.p.toArray().map((n) => Number(n.toFixed(4))),
        };
      }
      assert.ok(
        w.c >= BODY_CLEAR_MIN,
        `BODY CLIPPING ${rig.side > 0 ? "R" : "L"} ${w.part} at ${label} sit=${opts.sit} pop=${opts.pop} wave=${opts.wave ?? 0} mod=${opts.mod?.tag ?? "none"}: vertex ${w.p.toArray().map((n) => n.toFixed(4))} has clearance ${w.c.toFixed(4)} (min ${BODY_CLEAR_MIN})`,
      );
    }
  };
  const mkParams = (u, blend, mod) => {
    const p = new Array(10).fill(0);
    sampleArmCycle(u, blend, p);
    if (mod) {
      p[0] += mod.wristX;
      p[1] += mod.wristZ;
      p[6] += mod.yawOut;
      p[7] += mod.roll;
    }
    return p;
  };

  // 1. Prone rest + paddle stroke.
  for (const blend of [0, 0.5, 1]) for (const u of us) {
    check("prone", mkParams(u, blend), { sit: 0, pop: 0 }, 0, 0);
  }
  // 2. Seated rail hands + wave arm over a full wave phase.
  for (const wave of [0, 1]) for (const phase of [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]) {
    check("seated", mkParams(0, 0), { sit: 1, pop: 0, wave, wavePhase: phase }, 1, 0);
  }
  // 3. Standing rest + brace modulation (brace applies while pop < 1).
  for (const mod of BRACE_VARIANTS) {
    check("standing", mkParams(0, 0, mod), { sit: 0, pop: 1, mod }, 0, 1);
    for (const pop of [0.4, 0.55, 0.7, 0.85]) {
      check("standing-brace", mkParams(0, 0, mod), { sit: 0, pop, mod }, 0, pop);
    }
  }
  // 4. Real sit-up transition (pop = 0): legs use smoothstep(sit), torso rises.
  for (const sit of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
    for (const blend of [0, 0.5, 1]) for (const u of us) {
      check("sit-transition", mkParams(u, blend), { sit, pop: 0 }, sit, 0);
    }
  }
  // 5. Real pop-up from the chase (sit = 0): sit and pop are never both
  //    active in gameplay (the surfer lies down before popping up), so the
  //    pop-up sweep holds sit = 0 while the legs swing up to the crouch.
  for (const pop of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
    for (const mod of BRACE_VARIANTS) {
      for (const blend of [0, 0.5, 1]) for (const u of us) {
        check("pop-up", mkParams(u, blend, mod), { sit: 0, pop, mod }, 0, pop);
      }
    }
  }
  assert.ok(worst.c >= BODY_CLEAR_MIN, `tightest body clearance ${worst.c.toFixed(4)} at ${JSON.stringify(worst.at)}`);
});
