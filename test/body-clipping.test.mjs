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
  CALM_WATERLINE_Y,
  DECK_TOP_Y,
  boardHullHalfWidth,
  deckSurfaceY,
  seatedBodyPose,
  standingBodyPose,
  proneBodyPose,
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
          // Arms stay on their own side of the board centreline in the stable
          // poses. During pop-up (label pop-transition, pop 0.25..0.75) the
          // correct side-on skeleton shoulders straddle the centreline in z
          // (x +-0.0455 m at standing), so the planted/releasing hands pass up
          // to ~1.3 cm across x=0 while supporting under the chest; that is
          // natural, and arm-vs-body zero clipping there is enforced by
          // body-full-clipping.test.mjs.
          if (label === "pop-transition") continue;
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
  const seated = seatedBodyPose(false, 0);
  const standing = standingBodyPose(false, 0);
  const prone = proneBodyPose(false, 0);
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
