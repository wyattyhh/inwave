import * as THREE from "three";
import {
  ARM_BONE_COUNT,
  ARM_HAND_X,
  ARM_HAND_Y,
  ARM_HAND_Z,
  ARM_HEADS,
  ARM_IDX_B64,
  ARM_INDEX_COUNT,
  ARM_ORIGIN,
  ARM_POS_B64,
  ARM_SI_B64,
  ARM_SW_B64,
  ARM_TAILS,
  ARM_VERTEX_COUNT,
} from "./arm-mesh-data.ts";
import {
  HUMAN,
  PRONE_BODY,
  boardHullHalfWidth,
  deckSurfaceY,
  proneBodyPose,
  seatedBodyPose,
  standingBodyPose,
} from "./body-pose.ts";

// Real MakeHuman CC0 arm + hand mesh on a 18-bone articulated rig. All limb and
// hand surfaces come from the skinned MakeHuman geometry; code only computes bone
// transforms and water contact state. No procedural capsules, spheres, or palms.

interface TrailPoint {
  x: number;
  z: number;
  age: number;
  strength: number;
}

export interface ArmRig {
  side: number; // -1 left, +1 right
  group: THREE.Group;
  mesh: THREE.SkinnedMesh;
  /** Inverted-hull contour drawn around the arm (house linework style). */
  outlineMesh: THREE.SkinnedMesh;
  outlineMaterial: THREE.MeshBasicMaterial;
  bones: THREE.Bone[];
  fingerBaseLocal: THREE.Vector3[]; // 4 non-thumb fingers, board-local
  fingerTipLocal: THREE.Vector3[];
  fingerBaseWorld: THREE.Vector3[];
  fingerTipWorld: THREE.Vector3[];
  palmCenterWorld: THREE.Vector3;
  wristWorld: THREE.Vector3;
  trail: TrailPoint[];
  trailClock: number;
  entrySplash: number;
  prevTipAbove: number;
  palmFoam: { x: number; z: number; strength: number };
  /** Pop-up push-off splash 0..1: blooms while popUp rises fast (takeoff). */
  pushSplash: number;
  prevPopUp: number;
}

function decodeBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function vecFromFlat(flat: readonly number[], index: number): THREE.Vector3 {
  const o = index * 3;
  return new THREE.Vector3(flat[o]!, flat[o + 1]!, flat[o + 2]!);
}

interface DecodedAsset {
  positions: Float32Array; // canonical right-arm rest positions, board-local meters
  indices: Uint16Array;
  skinIndices: Uint8Array;
  skinWeights: Uint8Array;
}

let cachedAsset: DecodedAsset | null = null;

function getAsset(): DecodedAsset {
  if (cachedAsset) return cachedAsset;
  const pq = new Int16Array(decodeBytes(ARM_POS_B64).slice().buffer);
  const pos = new Float32Array(pq.length);
  const ox = ARM_ORIGIN[0]!, oy = ARM_ORIGIN[1]!, oz = ARM_ORIGIN[2]!;
  // Scale every rest vertex by the authoritative HUMAN.armScale about the
  // rest shoulder head (same pivot as ARM_HEADS/ARM_TAILS in arm-mesh-data),
  // so the mesh and the scaled rest skeleton stay exactly aligned.
  const armScale = HUMAN.armScale;
  const pivX = ARM_HEADS[0]!, pivY = ARM_HEADS[1]!, pivZ = ARM_HEADS[2]!;
  for (let i = 0; i < pq.length; i += 3) {
    const rx = ox + pq[i]! * 0.0001;
    const ry = oy + pq[i + 1]! * 0.0001;
    const rz = oz + pq[i + 2]! * 0.0001;
    pos[i] = pivX + (rx - pivX) * armScale;
    pos[i + 1] = pivY + (ry - pivY) * armScale;
    pos[i + 2] = pivZ + (rz - pivZ) * armScale;
  }
  const indices = new Uint16Array(decodeBytes(ARM_IDX_B64).slice().buffer);
  const skinIndices = decodeBytes(ARM_SI_B64);
  const skinWeights = decodeBytes(ARM_SW_B64);
  if (pos.length !== ARM_VERTEX_COUNT * 3 || indices.length !== ARM_INDEX_COUNT) {
    throw new Error("Corrupt embedded MakeHuman arm asset");
  }
  cachedAsset = { positions: pos, indices, skinIndices, skinWeights };
  return cachedAsset;
}

// Width of the drawn contour around the arm / hand (metres). Thin enough to
// read as a line rather than a black band and to leave a visible skin gap
// between adjacent fingers at the first-person camera distance.
export const OUTLINE_WIDTH = 0.0022;

function buildGeometry(side: number): { geo: THREE.BufferGeometry; outline: THREE.BufferGeometry } {
  const asset = getAsset();
  const n = ARM_VERTEX_COUNT;
  const positions: number[] = new Array(n * 3);
  const skinIdx: number[] = new Array(n * 4);
  const skinWt: number[] = new Array(n * 4);
  const srcPos = asset.positions;
  for (let v = 0; v < n; v++) {
    const o = v * 3;
    // Mirror canonical right arm to board -x (winding reversed below).
    positions[o] = side > 0 ? srcPos[o]! : -srcPos[o]!;
    positions[o + 1] = srcPos[o + 1]!;
    positions[o + 2] = srcPos[o + 2]!;
    for (let k = 0; k < 4; k++) {
      skinIdx[v * 4 + k] = asset.skinIndices[v * 4 + k]!;
      skinWt[v * 4 + k] = asset.skinWeights[v * 4 + k]!;
    }
  }

  // Sculpt a subtle anatomical palmar arch + thenar mound on the hand rest
  // mesh. The decimated MakeHuman hand reads as a flat tan slab from the
  // steep first-person camera; a 5-7 mm dorsal arch across the metacarpals
  // (fading to zero before the knuckles and wrist so bone binding stays
  // exact) gives the toon bands real curvature to shade.
  const handX = HAND_X;
  const handY = HAND_Y;
  const handZ = HAND_Z;
  const wristRest = W0_REST;
  for (let v = 0; v < n; v++) {
    const o = v * 3;
    const dx = positions[o]! - wristRest.x;
    const dy = positions[o + 1]! - wristRest.y;
    const dz = positions[o + 2]! - wristRest.z;
    const lx = dx * handX.x + dy * handX.y + dz * handX.z;
    const ly = dx * handY.x + dy * handY.y + dz * handY.z;
    const lz = dx * handZ.x + dy * handZ.y + dz * handZ.z;
    if (ly < -0.005 || ly > 0.115) continue;
    // Smooth envelope: 0 at wrist and knuckle line, 1 across the palm body.
    const env = Math.sin(Math.PI * THREE.MathUtils.clamp((ly + 0.005) / 0.12, 0, 1));
    const across = THREE.MathUtils.clamp(lx / 0.058, -1, 1);
    const arch = (0.0065 * (1 - across * across) + 0.004 * Math.exp(-Math.pow((lx + 0.032) / 0.022, 2) - Math.pow((ly - 0.035) / 0.032, 2))) * env;
    // Push dorsal side out, concave palmar side in => thicker, curved palm.
    const lift = lz >= 0 ? arch : -arch * 0.35;
    positions[o] = positions[o]! + lift * handZ.x;
    positions[o + 1] = positions[o + 1]! + lift * handZ.y;
    positions[o + 2] = positions[o + 2]! + lift * handZ.z;
  }

  // Exact planar cuff split at the wrist. The old whole-triangle centroid
  // test classified coarse decimated triangles one by one, so the dark
  // sleeve / tan skin boundary zigzagged 6.2 cm along the forearm and read
  // as a jagged black sawtooth (torn geometry) in the first-person view.
  // Clipping every crossing triangle against the plane at 1.02 * forearm
  // length yields one clean elliptical cuff ring; shared intersection
  // vertices keep sleeve and skin watertight with continuous normals.
  const elbowRef = REST_HEADS[1]!.clone();
  const foreDir = REST_HEADS[2]!.clone().sub(elbowRef);
  const foreLen = foreDir.length();
  foreDir.normalize();
  if (side < 0) {
    foreDir.x *= -1;
    elbowRef.x *= -1;
  }
  const wristCut = foreLen * 1.02;
  const d = new Float32Array(n);
  for (let v = 0; v < n; v++) {
    const o = v * 3;
    d[v] = (positions[o]! - elbowRef.x) * foreDir.x
      + (positions[o + 1]! - elbowRef.y) * foreDir.y
      + (positions[o + 2]! - elbowRef.z) * foreDir.z - wristCut;
  }
  const edgeVertex = new Map<number, number>();
  const addCutVertex = (a: number, b: number): number => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = lo * n + hi;
    const existing = edgeVertex.get(key);
    if (existing !== undefined) return existing;
    const t = THREE.MathUtils.clamp(d[a]! / (d[a]! - d[b]!), 0, 1);
    const idx = positions.length / 3;
    const ao = a * 3;
    const bo = b * 3;
    positions.push(
      positions[ao]! + (positions[bo]! - positions[ao]!) * t,
      positions[ao + 1]! + (positions[bo + 1]! - positions[ao + 1]!) * t,
      positions[ao + 2]! + (positions[bo + 2]! - positions[ao + 2]!) * t,
    );
    // Merge both endpoints' bone weights into at most four dominant bones so
    // the skinned cuff ring deforms identically to the original surface.
    const merged = new Map<number, number>();
    for (let k = 0; k < 4; k++) {
      const bi = skinIdx[a * 4 + k]!;
      merged.set(bi, (merged.get(bi) ?? 0) + skinWt[a * 4 + k]! * (1 - t));
      const bj = skinIdx[b * 4 + k]!;
      merged.set(bj, (merged.get(bj) ?? 0) + skinWt[b * 4 + k]! * t);
    }
    const top = [...merged.entries()].sort((p, q) => q[1] - p[1]).slice(0, 4);
    let sum = 0;
    for (const [, w] of top) sum += w;
    for (let k = 0; k < 4; k++) {
      skinIdx.push(top[k]?.[0] ?? 0);
      skinWt.push(sum > 0 ? Math.round(((top[k]?.[1] ?? 0) / sum) * 255) : (k === 0 ? 255 : 0));
    }
    edgeVertex.set(key, idx);
    return idx;
  };
  // Sutherland-Hodgman half-plane clip; keep = d <= 0 (sleeve) or d >= 0 (skin).
  const clipPoly = (tri: readonly number[], keepNegative: boolean): number[] => {
    const s = keepNegative ? 1 : -1;
    const out: number[] = [];
    for (let i = 0; i < 3; i++) {
      const p = tri[i]!;
      const q = tri[(i + 1) % 3]!;
      const dp = d[p]! * s;
      const dq = d[q]! * s;
      if (dp <= 0) out.push(p);
      if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) out.push(addCutVertex(p, q));
    }
    return out;
  };
  const sleeveTris: number[] = [];
  const skinTris: number[] = [];
  const idx = asset.indices;
  for (let t = 0; t < idx.length; t += 3) {
    const tri = [idx[t]!, idx[t + 1]!, idx[t + 2]!] as const;
    const d0 = d[tri[0]]!;
    const d1 = d[tri[1]]!;
    const d2 = d[tri[2]]!;
    if (d0 <= 0 && d1 <= 0 && d2 <= 0) {
      sleeveTris.push(tri[0], tri[1], tri[2]);
    } else if (d0 >= 0 && d1 >= 0 && d2 >= 0) {
      skinTris.push(tri[0], tri[1], tri[2]);
    } else {
      const sleevePoly = clipPoly(tri, true);
      const skinPoly = clipPoly(tri, false);
      for (let j = 1; j + 1 < sleevePoly.length; j++) sleeveTris.push(sleevePoly[0]!, sleevePoly[j]!, sleevePoly[j + 1]!);
      for (let j = 1; j + 1 < skinPoly.length; j++) skinTris.push(skinPoly[0]!, skinPoly[j]!, skinPoly[j + 1]!);
    }
  }
  // Left mirror needs reversed winding on every emitted triangle.
  const emit = (tris: number[]): number[] => {
    if (side > 0) return tris;
    const out = new Array<number>(tris.length);
    for (let i = 0; i < tris.length; i += 3) {
      out[i] = tris[i]!;
      out[i + 1] = tris[i + 2]!;
      out[i + 2] = tris[i + 1]!;
    }
    return out;
  };
  const sleeve = emit(sleeveTris);
  const skin = emit(skinTris);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("skinIndex", new THREE.Uint8BufferAttribute(skinIdx, 4));
  const swAttr = new THREE.Uint8BufferAttribute(skinWt, 4);
  swAttr.normalized = true;
  geo.setAttribute("skinWeight", swAttr);
  const ordered = new Uint16Array(sleeve.length + skin.length);
  ordered.set(sleeve, 0);
  ordered.set(skin, sleeve.length);
  geo.setIndex(new THREE.BufferAttribute(ordered, 1));
  geo.clearGroups();
  if (sleeve.length > 0) geo.addGroup(0, sleeve.length, 0);
  if (skin.length > 0) geo.addGroup(sleeve.length, skin.length, 1);
  geo.computeVertexNormals();

  // Inverted-hull outline (house linework style, like the board and the
  // landmarks). The arms were the only first-person body part without one,
  // so the sleeve read as a flat dark wedge and the hand as a flat tan blob
  // with no drawn edge to separate the fingers. The hull stores the SOLID
  // mesh's rest positions; the outline material pushes every vertex out
  // along its skinned normal in the vertex shader, AFTER linear-blend
  // skinning. Pre-expanding in rest space (the old approach) lost the
  // offset wherever the elbow bends: upper-arm and forearm bone rotations
  // cancel the rest-space outward vector on the inner bend, so the hull
  // dipped back inside the sleeve and its back faces punched dark sawtooth
  // spikes through the bright sleeve at the seated 120 deg elbow. Offsetting
  // in posed space keeps the contour outside the surface at every bend.
  const outline = new THREE.BufferGeometry();
  outline.setAttribute("position", new THREE.Float32BufferAttribute(positions.slice(), 3));
  outline.setAttribute("normal", geo.getAttribute("normal").clone());
  outline.setAttribute("skinIndex", new THREE.Uint8BufferAttribute(skinIdx.slice(), 4));
  const outlineSw = new THREE.Uint8BufferAttribute(skinWt.slice(), 4);
  outlineSw.normalized = true;
  outline.setAttribute("skinWeight", outlineSw);
  const allTris = new Uint16Array(ordered.length);
  allTris.set(ordered, 0);
  outline.setIndex(new THREE.BufferAttribute(allTris, 1));
  outline.clearGroups();
  return { geo, outline };
}

const REST_HEADS = Array.from({ length: ARM_BONE_COUNT }, (_, i) => vecFromFlat(ARM_HEADS, i));
const REST_TAILS = Array.from({ length: ARM_BONE_COUNT }, (_, i) => vecFromFlat(ARM_TAILS, i));
const REST_UPPER_DIR = REST_HEADS[1]!.clone().sub(REST_HEADS[0]!).normalize();
const REST_FORE_DIR = REST_HEADS[2]!.clone().sub(REST_HEADS[1]!).normalize();
const L_UPPER = REST_HEADS[0]!.distanceTo(REST_HEADS[1]!);
const L_FORE = REST_HEADS[1]!.distanceTo(REST_HEADS[2]!);
const W0_REST = REST_HEADS[2]!;
// Palm centre rest point in canonical board space (62% from wrist toward knuckle midpoint).
const PALM_CENTER_REST = (() => {
  const knuckles = [6, 9, 12, 15].map((i) => REST_HEADS[i]!);
  const avg = new THREE.Vector3();
  for (const k of knuckles) avg.add(k);
  avg.multiplyScalar(0.25);
  return avg.sub(W0_REST).multiplyScalar(0.62).add(W0_REST);
})();

function mLocalBasisInv(x: THREE.Vector3, y: THREE.Vector3, z: THREE.Vector3): THREE.Matrix4 {
  return new THREE.Matrix4().makeBasis(x, y, z).invert();
}

const HAND_X = new THREE.Vector3(ARM_HAND_X[0]!, ARM_HAND_X[1]!, ARM_HAND_X[2]!).normalize();
const HAND_Y = new THREE.Vector3(ARM_HAND_Y[0]!, ARM_HAND_Y[1]!, ARM_HAND_Y[2]!).normalize();
const HAND_Z = new THREE.Vector3(ARM_HAND_Z[0]!, ARM_HAND_Z[1]!, ARM_HAND_Z[2]!).normalize();
const Q_HREST = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(HAND_X, HAND_Y, HAND_Z));
const Q_HREST_INV = Q_HREST.clone().invert();
const M_HAND_REST_INV = new THREE.Matrix4().makeBasis(HAND_X, HAND_Y, HAND_Z).invert();

// Knuckle hinge axes in board-rest space: perpendicular to each proximal phalanx and
// parallel to the palm plane so positive angles curl straight toward the palm (-Z local).
const PALM_BASIS = new THREE.Matrix4().makeBasis(HAND_X, HAND_Y, HAND_Z);
const FINGER_AXES = Array.from({ length: 5 }, (_, f) => {
  const bi = 3 + f * 3;
  const dirBoard = REST_TAILS[bi]!.clone().sub(REST_HEADS[bi]!).normalize();
  const dirLocal = dirBoard.clone().applyMatrix4(mLocalBasisInv(HAND_X, HAND_Y, HAND_Z)).normalize();
  const axisLocal = new THREE.Vector3().crossVectors(dirLocal, new THREE.Vector3(0, 0, -1)).normalize();
  return axisLocal.applyMatrix4(PALM_BASIS).normalize();
});
// Lateral fan of the four fingers about the dorsal axis of the hand.
// Positive angles move a fingertip toward the index/thumb side, negative
// toward the pinky side. The MakeHuman rest mesh fans the fingers ~30 deg
// apart; the old table converged them back together, which closed every
// finger gap into a mitten once the outline hull was drawn. A gentle outward
// fan opens the gaps just enough to read four digits without a starfish.
const FINGER_SPLAY = [0, -0.02, 0, -0.05, -0.16] as const;
const qThumbAdd = new THREE.Quaternion();
const qThumbTilt = new THREE.Quaternion();
const AXIS_X_LOCAL = new THREE.Vector3(1, 0, 0);
const AXIS_Z_LOCAL = new THREE.Vector3(0, 0, 1);
const qSplayArr = Array.from({ length: 5 }, () => new THREE.Quaternion());
const qLocalTotal = new THREE.Quaternion();

const UP = new THREE.Vector3(0, 1, 0);
const ONE_SCALE = new THREE.Vector3(1, 1, 1);
const MIRROR_X = new THREE.Matrix4().makeScale(-1, 1, 1);

// Reusable scratch (all pose functions are synchronous and non-reentrant).
const mPoseBasis = new THREE.Matrix4();
const mHandRot = new THREE.Matrix4();
const mBoneLocal = new THREE.Matrix4();
const mMirrorTmp = new THREE.Matrix4();
const canonMats = Array.from({ length: ARM_BONE_COUNT }, () => new THREE.Matrix4());
const qU = new THREE.Quaternion();
const qDelta = new THREE.Quaternion();
const qF = new THREE.Quaternion();
const qHand = new THREE.Quaternion();
const qCum = new THREE.Quaternion();
const qSeg = new THREE.Quaternion();
const qBw = new THREE.Quaternion();
const qTmp = new THREE.Quaternion();
const vS = new THREE.Vector3();
const vW = new THREE.Vector3();
const vE = new THREE.Vector3();
const vPole = new THREE.Vector3();
const vForeRotated = new THREE.Vector3();
const vForeDir = new THREE.Vector3();
const vFwd = new THREE.Vector3();
const vDorsal = new THREE.Vector3();
const vX = new THREE.Vector3();
const vBonePos = new THREE.Vector3();
const vPHead = new THREE.Vector3();
const vPTail = new THREE.Vector3();
const vTmp = new THREE.Vector3();
// Scratch for the water-surface sample under the wrist.
const vWaterRef = new THREE.Vector3();
const canonTips = Array.from({ length: 4 }, () => new THREE.Vector3());
const canonBases = Array.from({ length: 4 }, () => new THREE.Vector3());
const canonPalm = new THREE.Vector3();

function catmull(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

// Closed stroke cycle knots for one arm (canonical right side, board-local),
// authored for the 1.78 m skeleton (prone shoulder at x 0.18, y 0.276,
// z -0.337; 0.5898 m straight arm; waterline at CALM_WATERLINE_Y):
// [wx, wz, wAbove, poleAzDeg, poleElDeg, wristFlex, yawOutRad, roll, mcpCurl, pipCurl]
// wristFlex is palmar wrist flexion relative to the forearm axis.
// u = 0 catch (fingertips pierce ahead of the head at z ~ -0.75), 0.05..0.34
// underwater pull back along the rail, ~0.375 release at the hip, 0.45..0.875
// aerial recovery: elbow lifts, the relaxed hand sweeps forward beside the
// rail (outboard of the hull so it can never dip into the deck) and extends
// into a long reach before the catch. The z values sit ~0.3-0.4 m ahead of
// the 1.78 m prone shoulder; never copied from a hard-coded shoulder — the
// solver anchors the shoulder from PRONE_BODY in body-pose.ts.
const ARM_KEYS: readonly (readonly number[])[] = [
  [0.330, -0.720, 0.082, 52.0, 22.0, 0.86, 0.08, 0.00, 0.08, 0.12],
  [0.345, -0.580, 0.078, 54.0, 20.0, 0.84, 0.07, -0.05, 0.09, 0.13],
  [0.358, -0.420, 0.074, 50.0, 18.0, 0.76, 0.06, -0.10, 0.09, 0.13],
  [0.364, -0.180, 0.105, 42.0, 26.0, 0.52, 0.12, -0.22, 0.08, 0.12],
  [0.425, -0.480, 0.235, 24.0, 34.0, 0.02, 0.20, -0.34, 0.05, 0.09],
  [0.440, -0.660, 0.245, 18.0, 34.0, -0.06, 0.16, -0.32, 0.04, 0.08],
  [0.400, -0.740, 0.200, 22.0, 30.0, 0.10, 0.10, -0.24, 0.05, 0.09],
  [0.350, -0.740, 0.115, 44.0, 24.0, 0.58, 0.08, -0.10, 0.07, 0.11],
];

// Prone rest (A-deck): hands rest palm-down on the deck beside the rails,
// fingers pointing forward along the rockered deck with a gentle relaxed
// curl. `aboveDeck` is the wrist height over the local deck surface; in the
// relaxed state the hand orientation follows the deck tangent (see
// deckForwardSlope) so the fingers never sink into the rising nose rocker.
// Anchors live in `PRONE_BODY` in src/body-pose.ts.
// Channels: [wx, wz, wa, poleAzDeg, poleElDeg, wristFlex, yawOut, roll, mcpCurl, pipCurl]
const REST_VALUES = [
  PRONE_BODY.handRest.x,
  PRONE_BODY.handRest.z,
  PRONE_BODY.handRest.aboveDeck,
  PRONE_BODY.poleAzDeg,
  PRONE_BODY.poleElDeg,
  PRONE_BODY.rest.wristFlex,
  PRONE_BODY.rest.yawOut,
  PRONE_BODY.rest.roll,
  PRONE_BODY.rest.mcpCurl,
  PRONE_BODY.rest.pipCurl,
];

// ---- 1.78 m posture targets (seated / pop-up push / standing / wave) ------
// Each posture is a target wrist point, elbow-pole direction, hand frame and
// finger curl. Every board-local anchor is derived from the authoritative
// skeleton in src/body-pose.ts (shoulder anchors, seated/standing poses,
// deck surface, rail width) — no skeleton constants are duplicated here.

interface ArmPosture {
  wrist: THREE.Vector3;
  poleDir: THREE.Vector3;
  fwd: THREE.Vector3;
  dorsal: THREE.Vector3;
  mcp: number;
  pip: number;
  splay: number;
}

/** Deck forward tangent slope (height gained per metre toward the nose). */
function deckForwardSlope(z: number): number {
  const d = 0.06;
  return (deckSurfaceY(z - d) - deckSurfaceY(z + d)) / (2 * d);
}

const PRONE_POSE = proneBodyPose(false, 0);
const SIT_POSE = seatedBodyPose(false, 0);
const STAND_POSE = standingBodyPose(false, 0);
const STAND_POP_LO = 0.12;
const STAND_POP_HI = 0.62;

function makePosture(
  wrist: THREE.Vector3,
  poleDir: THREE.Vector3,
  fwd: THREE.Vector3,
  dorsal: THREE.Vector3,
  mcp: number,
  pip: number,
  splay = 1,
): ArmPosture {
  const f = fwd.clone().normalize();
  const d = dorsal.clone().addScaledVector(f, -dorsal.dot(f));
  if (d.lengthSq() < 1e-8) d.set(0, 1, 0).addScaledVector(f, -f.y);
  d.normalize();
  return { wrist, poleDir: poleDir.clone().normalize(), fwd: f, dorsal: d, mcp, pip, splay };
}

// Seated: hands rest palm-down just above the drawn-up knees beside the rails
// (wrist ~0.25 m above the deck, elbow softly bent outboard/up/back). With
// the knees drawn up on the deck the old rail-level hand rest sat directly on
// the crossing shins; resting over the knees keeps the hands clear of legs and
// hull and readable inside the portrait + landscape first-person frames.
const SIT_ARM_POSTURE = (() => {
  const z = -0.29;
  const deck = deckSurfaceY(z);
  return makePosture(
    new THREE.Vector3(0.15, deck + 0.255, z),
    new THREE.Vector3(0.10, -0.95, 0.30),
    new THREE.Vector3(0.10, -0.08, -0.99),
    new THREE.Vector3(-0.04, 0.99, 0.10),
    0.18,
    0.28,
    1,
  );
})();

// Pop-up palm support: palms flat on the deck beside the lower ribs (palms
// down, fingers forward, elbows tucked in/up/back) while the chest pushes up
// and the legs tuck under; the hands then release into the standing balance
// arm as the feet plant. Positions are derived from the deck/rib geometry.
const POP_SUPPORT_POSTURE = (() => {
  const z = -0.30;
  const deck = deckSurfaceY(z);
  return makePosture(
    new THREE.Vector3(0.215, deck + 0.060, z),
    new THREE.Vector3(0.0, 0.55, 0.835),
    new THREE.Vector3(0.03, -0.03, -1.0),
    new THREE.Vector3(0, 1, 0.03),
    0.04,
    0.07,
    1,
  );
})();


// Standing balance: relaxed open arms, elbows softly bent (~118 deg) out from
// the torso, hands beside/slightly behind the hips with open relaxed fingers
// — the loose longboard/Steph Gilmore posture, not shortboard tuck.
const STAND_ARM_POSTURE = (() => {
  const sh = STAND_POSE.shoulders.right;
  const hipY = STAND_POSE.hips.right.y;
  return makePosture(
    new THREE.Vector3(sh.x + 0.235, hipY + 0.02, sh.z + 0.10),
    new THREE.Vector3(0.78, 0.22, 0.58),
    new THREE.Vector3(0.10, -0.90, -0.42),
    new THREE.Vector3(0.72, 0.30, -0.58),
    0.05,
    0.09,
    1,
  );
})();

// The wave arm (auto-turn balance): the arm OPPOSITE the turn lifts off the
// rail, elbow out/up, open hand raised beside the head. Canonical right-side.
const WAVE_ARM_POSTURE = (() => {
  const sh = SIT_POSE.shoulders.right;
  return makePosture(
    new THREE.Vector3(0.30, sh.y + 0.17, -0.14),
    new THREE.Vector3(0.80, 0.30, 0.20),
    new THREE.Vector3(0.55, 0.55, -0.63),
    new THREE.Vector3(-0.25, 0.55, 0.80),
    0.03,
    0.06,
    1,
  );
})();
// The waving hand traces a small ellipse (metres): sideways sweep and lift.
const WAVE_SWING_X = 0.055;
const WAVE_SWING_Y = 0.045;

export function sampleArmCycle(u: number, paddleBlend: number, out: number[]): void {
  const n = ARM_KEYS.length;
  const f = (((u % 1) + 1) % 1) * n;
  const i1 = Math.floor(f) % n;
  const t = f - Math.floor(f);
  const k0 = ARM_KEYS[(i1 - 1 + n) % n]!;
  const k1 = ARM_KEYS[i1]!;
  const k2 = ARM_KEYS[(i1 + 1) % n]!;
  const k3 = ARM_KEYS[(i1 + 2) % n]!;
  for (let k = 0; k < 10; k++) {
    const v = catmull(k0[k]!, k1[k]!, k2[k]!, k3[k]!, t);
    out[k] = REST_VALUES[k]! + (v - REST_VALUES[k]!) * paddleBlend;
  }
  // Channel 10 carries the relaxation factor (1 = idle rest, 0 = active stroke)
  // so the hand solver can soften thumb and finger shaping without re-deriving it.
  out[10] = 1 - THREE.MathUtils.clamp(paddleBlend, 0, 1);
}

// Fallback rest inference for callers that pass a bare 10-slot pose array:
// idle hands sit at REST_VALUES, so deviation from rest proxies stroke activity.
function inferRelax(paramsArr: readonly number[]): number {
  const wfDev = Math.abs(paramsArr[5]! - REST_VALUES[5]!);
  const waDev = Math.abs(paramsArr[2]! - REST_VALUES[2]!);
  return THREE.MathUtils.clamp(1 - Math.max(wfDev / 0.35, waDev / 0.18), 0, 1);
}

function solveElbow(S: THREE.Vector3, W: THREE.Vector3, pole: THREE.Vector3, l1: number, l2: number, out: THREE.Vector3): THREE.Vector3 {
  const dir = vTmp.copy(W).sub(S);
  const rawLen = dir.length();
  const d = THREE.MathUtils.clamp(rawLen, Math.abs(l1 - l2) + 0.01, l1 + l2 - 0.004);
  dir.multiplyScalar(1 / Math.max(rawLen, 1e-6));
  const cosA = THREE.MathUtils.clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  vPole.copy(pole).sub(S);
  vPole.addScaledVector(dir, -vPole.dot(dir));
  if (vPole.lengthSq() < 1e-8) vPole.set(0, 1, 0).addScaledVector(dir, -dir.y);
  vPole.normalize();
  return out.copy(S).addScaledVector(dir, l1 * cosA).addScaledVector(vPole, l1 * sinA);
}

export function createArm(
  side: number,
  material: THREE.Material,
  sleeveMaterial: THREE.Material = material,
): ArmRig {
  const group = new THREE.Group();
  const bones: THREE.Bone[] = [];
  for (let i = 0; i < ARM_BONE_COUNT; i++) {
    const bone = new THREE.Bone();
    bone.matrixAutoUpdate = false;
    bone.matrix.identity();
    group.add(bone);
    bones.push(bone);
  }
  const { geo, outline } = buildGeometry(side);
  const mesh = new THREE.SkinnedMesh(geo, [sleeveMaterial, material]);
  mesh.frustumCulled = false;
  group.add(mesh);
  // Drawn contour (inverted hull) sharing the same skeleton, so it follows
  // every bone the arm poses through.
  const outlineMaterial = new THREE.MeshBasicMaterial({
    color: 0x08222c,
    side: THREE.BackSide,
    transparent: true,
    opacity: 0.92,
    depthWrite: true,
  });
  // Expand after skinning: transformed/objectNormal are already posed, so a
  // bent elbow can never cancel the outward offset and fold the hull inside
  // the solid arm the way a rest-space expansion did.
  outlineMaterial.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      "#include <skinning_vertex>",
      `#include <skinning_vertex>
      vec3 outlineN = objectNormal;
      float outlineNLen = length(outlineN);
      if (outlineNLen > 1e-5) transformed += (outlineN / outlineNLen) * ${OUTLINE_WIDTH.toFixed(4)};`,
    );
  };
  const outlineMesh = new THREE.SkinnedMesh(outline, outlineMaterial);
  outlineMesh.frustumCulled = false;
  group.add(outlineMesh);

  const trail: TrailPoint[] = Array.from({ length: 5 }, () => ({ x: 0, z: 0, age: 99, strength: 0 }));
  const rig: ArmRig = {
    side,
    group,
    mesh,
    outlineMesh,
    outlineMaterial,
    bones,
    fingerBaseLocal: Array.from({ length: 4 }, () => new THREE.Vector3()),
    fingerTipLocal: Array.from({ length: 4 }, () => new THREE.Vector3()),
    fingerBaseWorld: Array.from({ length: 4 }, () => new THREE.Vector3()),
    fingerTipWorld: Array.from({ length: 4 }, () => new THREE.Vector3()),
    palmCenterWorld: new THREE.Vector3(),
    wristWorld: new THREE.Vector3(),
    trail,
    trailClock: 0,
    entrySplash: 0,
    prevTipAbove: 0.1,
    palmFoam: { x: 0, z: 0, strength: 0 },
    pushSplash: 0,
    prevPopUp: 0,
  };
  return rig;
}

// Bind with bones and mesh at rest identity inside boardGroup (identity local transforms
// yield identity boneInverses; canonical bone matrices map rest -> posed board-local space).
export function bindArm(rig: ArmRig, boardGroup: THREE.Object3D): void {
  boardGroup.updateMatrixWorld(true);
  rig.group.updateMatrixWorld(true);
  for (const bone of rig.bones) {
    bone.matrix.identity();
    bone.matrixWorld.identity();
  }
  const skeleton = new THREE.Skeleton(rig.bones);
  rig.mesh.bind(skeleton);
  // The contour shares the skeleton and the bind matrix of the solid arm.
  rig.outlineMesh.bind(skeleton, rig.mesh.bindMatrix);
}

// Module scratch for posture blending (synchronous, non-reentrant).
const vPolePoint = new THREE.Vector3();
const vPostW = new THREE.Vector3();
const vPostF = new THREE.Vector3();
const vPostD = new THREE.Vector3();
const vSwDir = new THREE.Vector3();
const vPerpA = new THREE.Vector3();
const vPerpB = new THREE.Vector3();
const vPerpC = new THREE.Vector3();

/** Unit component of `src` perpendicular to unit `dir` (fallback -z). */
function perpUnit(src: THREE.Vector3, dir: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  out.copy(src).addScaledVector(dir, -src.dot(dir));
  if (out.lengthSq() < 1e-8) out.set(0, 0, -1).addScaledVector(dir, dir.z);
  if (out.lengthSq() < 1e-8) out.set(0, 1, 0).addScaledVector(dir, -dir.y);
  return out.normalize();
}

/** Spherical interpolation of two unit vectors (constant angular speed). */
function slerpUnit(a: THREE.Vector3, b: THREE.Vector3, t: number, out: THREE.Vector3): THREE.Vector3 {
  if (t <= 0) return out.copy(a);
  if (t >= 1) return out.copy(b);
  const d = THREE.MathUtils.clamp(a.dot(b), -1, 1);
  if (d > 0.9995) return out.copy(a).lerp(b, t).normalize();
  const th = Math.acos(d);
  const s = Math.sin(th);
  const sa = Math.sin((1 - t) * th) / s;
  const sb = Math.sin(t * th) / s;
  return out.copy(a).multiplyScalar(sa).addScaledVector(b, sb).normalize();
}
// Scratch vector for weighted pole blending.
const vPerpAll = new THREE.Vector3();

function smooth01(x: number): number {
  const t = THREE.MathUtils.clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Shoulder anchor of a pose expressed in canonical (+x) arm space: the right
 * arm reads the right shoulder directly, the left arm mirrors its own left
 * shoulder. In side-on standing the shoulder line runs mostly along the board
 * axis, so mirroring the right shoulder is metres off the real left shoulder;
 * every side must read its own skeleton joint.
 */
function canonicalShoulder(pose: { shoulders: { left: { x: number; y: number; z: number }; right: { x: number; y: number; z: number } } }, side: number): { x: number; y: number; z: number } {
  const sh = side > 0 ? pose.shoulders.right : pose.shoulders.left;
  return { x: side > 0 ? sh.x : -sh.x, y: sh.y, z: sh.z };
}

function computeCanonicalBoneMatrices(
  paramsArr: readonly number[],
  turnRate: number,
  widthScale: number,
  popUp: number,
  waterRefLocalY: number,
  sit: number,
  relaxIn: number,
  wave: number,
  wavePhase: number,
  side: number,
): void {
  const wx = paramsArr[0]!;
  const wz = paramsArr[1]!;
  const wa = paramsArr[2]!;
  const paz = (paramsArr[3]! * Math.PI) / 180;
  const pel = (paramsArr[4]! * Math.PI) / 180;
  const wristFlex = paramsArr[5]!;
  const yawOut = paramsArr[6]!;
  const roll = paramsArr[7]!;
  let mcp = paramsArr[8]!;
  let pip = paramsArr[9]!;

  const turnSpread = THREE.MathUtils.clamp(turnRate * 0.035, -0.045, 0.045);
  const sitS = THREE.MathUtils.clamp(sit, 0, 1);
  // Eased posture weights: C1 at every blend boundary (no velocity pop when
  // the arms enter/leave the seated or standing pose).
  const sitSmooth = smooth01(sitS);
  const standS = THREE.MathUtils.smoothstep(popUp, STAND_POP_LO, STAND_POP_HI);
  const waveS = THREE.MathUtils.clamp(wave, 0, 1);
  // Pop-up phase weights: source (prone stroke/rest or seated) eases into the
  // planted palm-support posture early, stays planted while the chest pushes
  // up with the hips low, then releases into the standing arm as the feet
  // plant (matching the scene popUp smoothstep at 0.12..0.62).
  const approach = smooth01(popUp / 0.16) * (1 - sitSmooth);
  const release = smooth01((popUp - 0.46) / 0.16);
  const wStand = approach * release;
  const wSupport = approach * (1 - release);
  const wSource = 1 - approach;
  const relax = THREE.MathUtils.clamp(relaxIn, 0, 1) * (1 - sitSmooth) * wSource;
  // WidthScale is kept only for signature compatibility and deliberately ignored.
  void widthScale;

  // Shoulder root from the authoritative 1.78 m skeleton: prone -> seated ->
  // standing, all anchors read from src/body-pose.ts (never duplicated).
  // Each side reads its own skeleton shoulder in canonical (+x) arm space.
  const pr = canonicalShoulder(PRONE_POSE, side);
  const si = canonicalShoulder(SIT_POSE, side);
  const st = canonicalShoulder(STAND_POSE, side);
  const standRight = STAND_POSE.shoulders.right;
  // Side-specific offset of the standing hand target: the standing posture
  // is authored relative to the right shoulder; the other side hangs beside
  // its own shoulder with the mirrored relative offset.
  const standTargetDx = st.x - standRight.x;
  const standTargetDy = st.y - standRight.y;
  const standTargetDz = st.z - standRight.z;
  let sx = pr.x + (si.x - pr.x) * sitSmooth;
  let sy = pr.y + (si.y - pr.y) * sitSmooth;
  let sz = pr.z + (si.z - pr.z) * sitSmooth;
  sx += (st.x - sx) * standS;
  sy += (st.y - sy) * standS;
  sz += (st.z - sz) * standS;
  vS.set(sx + turnSpread * 0.3, sy, sz);

  // A-deck rest / stroke wrist target from the 10 channel values. While the
  // idle relaxation blend is active the wrist height is referenced to the
  // deck surface under it; active strokes (relax -> 0) paddle in the water.
  // The parabolic rail arc lifts the hand over the rail between the deck rest
  // and the water stroke while staying exactly 0 at both ends.
  const restRefY = THREE.MathUtils.lerp(waterRefLocalY, deckSurfaceY(wz), relax);
  const railArc = 0.10 * 4 * relax * (1 - relax);
  vW.set(wx + railArc + turnSpread * 0.5, restRefY + wa + railArc, wz);

  // Posture weights: source (stroke/rest + seated by sitSmooth) -> pop-up
  // palm support -> standing. All weights are C1 eased and sum to one, and
  // the support posture is exactly zero at both popUp endpoints.
  // Stroke/rest wrist target is kept in vPostW before blending. As the
  // pop-up starts, the paddle-stroke component fades out quickly into the
  // seated/hand-on-knee frame (never pulls a stroke hand forward through the
  // tucking legs while the body is already rising).
  const strokePop = 1 - smooth01(popUp / 0.12);
  const strokeSrc = (1 - sitSmooth) * strokePop;
  const sitSrc = 1 - strokeSrc;
  vPostW.copy(vW);
  vW.set(0, 0, 0);
  if (wSource > 0) {
    vW.addScaledVector(vPostW, wSource * strokeSrc);
    vW.addScaledVector(SIT_ARM_POSTURE.wrist, wSource * sitSrc);
    // As the body rises out of a seated source the knees lift; let the
    // source hands ride up with them so the forearms stay clear of thighs.
    vW.y += 0.78 * popUp * wSource * sitSrc;
  }
  if (wSupport > 0) vW.addScaledVector(POP_SUPPORT_POSTURE.wrist, wSupport);
  if (wStand > 0) {
    vW.x += (STAND_ARM_POSTURE.wrist.x + standTargetDx) * wStand;
    vW.y += (STAND_ARM_POSTURE.wrist.y + standTargetDy) * wStand;
    vW.z += (STAND_ARM_POSTURE.wrist.z + standTargetDz) * wStand;
  }
  // Release clearance arc: as the hands leave the deck and the feet swing
  // under the body, the arms sweep slightly outboard/up/forward (balance
  // open) so they never cut through the lifting thighs, then settle into the
  // standing balance arms at popUp 0.62.
  const clearArc = smooth01((popUp - 0.44) / 0.08) * (1 - smooth01((popUp - 0.54) / 0.12));
  if (clearArc > 0) {
    vW.x += 0.04 * clearArc;
    vW.y += 0.38 * clearArc;
    vW.z -= 0.22 * clearArc;
  }
  // Mid-blend hand lift over the rail when sitting up / lying down (parabolic,
  // zero at both seated and prone endpoints): with an active stroke the hand
  // can otherwise skim the rail at deck height halfway through the sit blend.
  const transitArc = 4 * sitSmooth * (1 - sitSmooth) * wSource;
  vW.y += 0.12 * transitArc;
  vW.x += 0.07 * transitArc;

  // Wave arm wrist (opposite the turn): raised hand traces a small ellipse.
  if (waveS > 0) {
    vPostW.copy(WAVE_ARM_POSTURE.wrist);
    const a = wavePhase * Math.PI * 2;
    vPostW.x += WAVE_SWING_X * Math.sin(a);
    vPostW.y += WAVE_SWING_Y * Math.sin(a + Math.PI * 0.5);
    vW.lerp(vPostW, waveS);
  }

  // Clamp the wrist into the reachable annulus of the scaled 1.78 m arm.
  const maxReach = L_UPPER + L_FORE - 0.012;
  const sw = vTmp.copy(vW).sub(vS);
  const swLen = sw.length();
  if (swLen > maxReach) vW.copy(vS).addScaledVector(sw, maxReach / swLen);

  // Elbow pole: each posture contributes a pole direction perpendicular to
  // the current shoulder->wrist axis; the directions are blended with the
  // same eased posture weights so the elbow follows one smooth arc.
  vSwDir.copy(vW).sub(vS);
  const swRawLen = vSwDir.length();
  if (swRawLen > 1e-6) vSwDir.multiplyScalar(1 / swRawLen);
  // stroke / rest pole
  vPostD.set(Math.sin(paz) * Math.cos(pel), Math.sin(pel), -Math.cos(paz) * Math.cos(pel));
  perpUnit(vPostD, vSwDir, vPerpA);
  // source pole: stroke/rest -> seated
  if (sitSmooth > 0) {
    perpUnit(SIT_ARM_POSTURE.poleDir, vSwDir, vPerpB);
    slerpUnit(vPerpA, vPerpB, sitSmooth, vPerpA);
  }
  vPerpAll.set(0, 0, 0);
  if (wSource > 0) vPerpAll.addScaledVector(vPerpA, wSource);
  if (wSupport > 0) {
    perpUnit(POP_SUPPORT_POSTURE.poleDir, vSwDir, vPerpB);
    vPerpAll.addScaledVector(vPerpB, wSupport);
  }
  if (wStand > 0) {
    perpUnit(STAND_ARM_POSTURE.poleDir, vSwDir, vPerpB);
    vPerpAll.addScaledVector(vPerpB, wStand);
  }
  if (vPerpAll.lengthSq() < 1e-8) vPerpAll.copy(vPerpA);
  vPerpA.copy(vPerpAll).normalize();
  // wave arm raised elbow
  if (waveS > 0) {
    perpUnit(WAVE_ARM_POSTURE.poleDir, vSwDir, vPerpB);
    slerpUnit(vPerpA, vPerpB, waveS, vPerpA);
  }
  vPolePoint.copy(vS).addScaledVector(vPerpA, 0.55);

  const srcMcp = paramsArr[8]! * (1 - sitSmooth) + SIT_ARM_POSTURE.mcp * sitSmooth;
  const srcPip = paramsArr[9]! * (1 - sitSmooth) + SIT_ARM_POSTURE.pip * sitSmooth;
  let mcpOut = srcMcp * wSource + POP_SUPPORT_POSTURE.mcp * wSupport + STAND_ARM_POSTURE.mcp * wStand;
  let pipOut = srcPip * wSource + POP_SUPPORT_POSTURE.pip * wSupport + STAND_ARM_POSTURE.pip * wStand;
  if (waveS > 0) {
    mcpOut += (WAVE_ARM_POSTURE.mcp - mcpOut) * waveS;
    pipOut += (WAVE_ARM_POSTURE.pip - pipOut) * waveS;
  }
  mcp = mcpOut;
  pip = pipOut;

  // Solve the final elbow from the real upper/forearm lengths.
  solveElbow(vS, vW, vPolePoint, L_UPPER, L_FORE, vE);

  // Bone 0: upper arm from rest shoulder head to posed shoulder/elbow segment.
  vTmp.copy(vE).sub(vS).normalize();
  qU.setFromUnitVectors(REST_UPPER_DIR, vTmp);
  vBonePos.copy(REST_HEADS[0]!).applyQuaternion(qU).multiplyScalar(-1).add(vS);
  canonMats[0]!.compose(vBonePos, qU, ONE_SCALE);

  // Bone 1: forearm orientation relative to upper arm (zero twist drift at neutral bend).
  vForeDir.copy(vW).sub(vE).normalize();
  vForeRotated.copy(REST_FORE_DIR).applyQuaternion(qU);
  qDelta.setFromUnitVectors(vForeRotated, vForeDir);
  qF.multiplyQuaternions(qDelta, qU);
  vBonePos.copy(REST_HEADS[1]!).applyQuaternion(qF).multiplyScalar(-1).add(vE);
  canonMats[1]!.compose(vBonePos, qF, ONE_SCALE);

  // Stroke hand frame: hand pitch kept mostly independent of forearm slope so
  // an open paddle hand stays readable from the steep first-person view.
  // While resting on the deck (relax) the hand frame follows the rockered
  // deck tangent so fingers never sink into the rising nose rocker.
  const forePitch = Math.asin(THREE.MathUtils.clamp(-vForeDir.y, -1, 1));
  const pitch = THREE.MathUtils.clamp(wristFlex + forePitch * 0.2, -0.25, 1.1);
  vFwd.set(Math.sin(yawOut) * Math.cos(pitch), -Math.sin(pitch), -Math.cos(yawOut) * Math.cos(pitch)).normalize();
  vDorsal.copy(UP).addScaledVector(vFwd, -UP.dot(vFwd)).normalize().applyAxisAngle(vFwd, roll);
  if (relax > 0) {
    // Sample the deck slope under the palm (wrist + ~0.09 m forward) so the
    // whole hand sits tangent to the rockered deck, not just the wrist.
    const slope = deckForwardSlope(wz - 0.09);
    vPostF.set(Math.sin(yawOut), slope, -Math.cos(yawOut)).normalize();
    vPostD.set(0, 1, slope).normalize();
    vFwd.lerp(vPostF, relax).normalize();
    vDorsal.lerp(vPostD, relax);
  }
  // Blend the hand frame by the same C1 posture weights: source
  // (stroke/rest -> seated) -> flat palm-down support frame -> hanging
  // standing hand. The support frame keeps the fingers pointing forward along
  // the deck and the palm down while the chest pushes up.
  vFwd.lerp(SIT_ARM_POSTURE.fwd, sitSmooth);
  vDorsal.lerp(SIT_ARM_POSTURE.dorsal, sitSmooth);
  vPostF.copy(vFwd).multiplyScalar(wSource)
    .addScaledVector(POP_SUPPORT_POSTURE.fwd, wSupport)
    .addScaledVector(STAND_ARM_POSTURE.fwd, wStand);
  vPostD.copy(vDorsal).multiplyScalar(wSource)
    .addScaledVector(POP_SUPPORT_POSTURE.dorsal, wSupport)
    .addScaledVector(STAND_ARM_POSTURE.dorsal, wStand);
  if (vPostF.lengthSq() > 1e-8) vFwd.copy(vPostF).normalize();
  if (vPostD.lengthSq() > 1e-8) vDorsal.copy(vPostD).normalize();
  if (waveS > 0) {
    vFwd.lerp(WAVE_ARM_POSTURE.fwd, waveS);
    vDorsal.lerp(WAVE_ARM_POSTURE.dorsal, waveS);
  }
  vFwd.normalize();
  vDorsal.addScaledVector(vFwd, -vDorsal.dot(vFwd));
  if (vDorsal.lengthSq() < 1e-8) vDorsal.set(0, 1, 0).addScaledVector(vFwd, -vFwd.y);
  vDorsal.normalize();
  vX.crossVectors(vFwd, vDorsal).normalize();
  vDorsal.crossVectors(vX, vFwd).normalize();
  mPoseBasis.makeBasis(vX, vFwd, vDorsal);
  mHandRot.multiplyMatrices(mPoseBasis, M_HAND_REST_INV);
  qHand.setFromRotationMatrix(mHandRot).normalize();
  vBonePos.copy(W0_REST).applyQuaternion(qHand).multiplyScalar(-1).add(vW);
  canonMats[2]!.compose(vBonePos, qHand, ONE_SCALE);

  // Palm centre sits mid-metacarpal (rest board offset rotated by hand pose quaternion).
  canonPalm.copy(PALM_CENTER_REST).sub(W0_REST).applyQuaternion(qHand).add(vW);

  // Finger chains in hand-local coordinates, cumulative flexion around each finger axis.
  const mcpScale = [0.85, 1.0, 1.06, 1.16, 1.12];
  const pipScale = [0.75, 1.0, 1.05, 1.15, 1.1];
  // Per-finger DIP follow-through tapers naturally (pinky and ring coil the most).
  const dipScale = [0.48, 0.55, 0.6, 0.64, 0.58];
  // Gentle per-finger rest cascade (index least, pinky most): a soft natural
  // curve so the fingers read as relaxed human digits rather than rigid
  // straight pegs or a curled claw. The four fingers sit in a shallow cup
  // (about 10-12 deg of accumulated closure from knuckle to tip) - enough to
  // break the straight-peg silhouette, not so much that the hand closes into
  // a fist when it is seen from behind. The thumb tucks across the palm edge.
  const restCurl = [
    [0.055, 0.075, 0.040],
    [0.050, 0.085, 0.045],
    [0.052, 0.088, 0.048],
    [0.055, 0.092, 0.050],
    [0.058, 0.095, 0.052],
  ];
  // Seated hands sit near the edge of the landscape frame and are viewed
  // steeply from above, so they need a wider fan than the prone rest to keep
  // four separate digits on screen instead of a closed mitten. The boost is
  // gated off through the pop-up so the fingers never spread into the rising
  // legs while the shins swing past.
  const seatedSplay = sitSmooth * wSource;
  const splayFactor = (0.78 + mcp * 0.8) * (1 + 5.5 * seatedSplay);
  for (let f = 0; f < 5; f++) qSplayArr[f]!.setFromAxisAngle(AXIS_Z_LOCAL, FINGER_SPLAY[f]! * splayFactor);
  for (let f = 0; f < 5; f++) {
    const bi0 = 3 + f * 3;
    vPHead.copy(REST_HEADS[bi0]!).sub(W0_REST).applyQuaternion(qHand).add(vW);
    if (f >= 1) canonBases[f - 1]!.copy(vPHead);
    qCum.identity();
    const angles = f === 0
      ? [
          (mcp * 0.85 + 0.18) * (1 - 0.45 * relax) + 0.14 * relax,
          (pip * 0.8 + 0.16) * (1 - 0.45 * relax) + 0.13 * relax,
          (pip * 0.5 + 0.1) * (1 - 0.45 * relax) + 0.08 * relax,
        ]
      : [
          mcp * mcpScale[f]! * (1 - relax) + restCurl[f]![0]! * relax,
          pip * pipScale[f]! * (1 - relax) + restCurl[f]![1]! * relax,
          pip * dipScale[f]! * (1 - relax) + restCurl[f]![2]! * relax,
        ];
    for (let j = 0; j < 3; j++) {
      const bi = bi0 + j;
      qSeg.setFromAxisAngle(FINGER_AXES[f]!, angles[j]!);
      qCum.multiply(qSeg);
      if (f === 0) {
        // Thumb rest: at idle the tilt/adduction ease off so the thumb lies
        // tucked along the index-finger edge of the palm (a relaxed paddle
        // hand), never a C-pincer and never a jutting spike; during the
        // power pull the full tuck wraps the thumb against the paddle hand.
        // The idle adduction is deep (-0.60 rad) so the thumb silhouette
        // reads as part of the hand mass instead of a separate digit
        // sticking out into the frame.
        qThumbTilt.setFromAxisAngle(AXIS_X_LOCAL, 0.20 + 0.14 * relax);
        qThumbAdd.setFromAxisAngle(AXIS_Z_LOCAL, -0.80 - mcp * 0.2 + 0.20 * relax);
        qThumbTilt.multiply(qThumbAdd);
        qLocalTotal.multiplyQuaternions(qThumbTilt, qCum);
      } else {
        qLocalTotal.multiplyQuaternions(qSplayArr[f]!, qCum);
      }
      qBw.multiplyQuaternions(qHand, Q_HREST).multiply(qLocalTotal).multiply(Q_HREST_INV).normalize();
      vBonePos.copy(REST_HEADS[bi]!).applyQuaternion(qBw).multiplyScalar(-1).add(vPHead);
      canonMats[bi]!.compose(vBonePos, qBw, ONE_SCALE);
      vPTail.copy(REST_TAILS[bi]!).sub(REST_HEADS[bi]!).applyQuaternion(qBw).add(vPHead);
      vPHead.copy(vPTail);
    }
    if (f >= 1) canonTips[f - 1]!.copy(vPTail);
  }
}

function crossingWorld(a: THREE.Vector3, b: THREE.Vector3, waterY: (x: number, z: number) => number, out: THREE.Vector3): boolean {
  const ay = a.y - waterY(a.x, a.z);
  const by = b.y - waterY(b.x, b.z);
  if (ay > 0 && by > 0) return false;
  if (ay <= 0 && by <= 0) {
    out.copy(a).lerp(b, 0.7);
    out.y = waterY(out.x, out.z);
    return true;
  }
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 8; k++) {
    const m = (lo + hi) * 0.5;
    const mx = a.x + (b.x - a.x) * m;
    const mz = a.z + (b.z - a.z) * m;
    const my = a.y + (b.y - a.y) * m - waterY(mx, mz);
    if (my > 0) lo = m;
    else hi = m;
  }
  const s = (lo + hi) * 0.5;
  out.set(a.x + (b.x - a.x) * s, 0, a.z + (b.z - a.z) * s);
  out.y = waterY(out.x, out.z);
  return true;
}

const crossTmp = new THREE.Vector3();

export function poseArmAndHand(
  rig: ArmRig,
  paramsArr: readonly number[],
  turnRate: number,
  widthScale: number,
  popUp: number,
  waterRefLocalY: number,
  waterY: (x: number, z: number) => number,
  dt: number,
  boardGroup: THREE.Object3D,
  sit = 0,
  wave = 0,
  wavePhase = 0,
  stabilizer: THREE.Matrix4 | null = null,
): void {
  const sitS = THREE.MathUtils.clamp(sit, 0, 1);
  const standS = THREE.MathUtils.smoothstep(popUp, STAND_POP_LO, STAND_POP_HI);
  const relax = typeof paramsArr[10] === "number" ? THREE.MathUtils.clamp(paramsArr[10]!, 0, 1) : inferRelax(paramsArr);
  // The hand has to touch the water it is paddling in. The board's origin
  // floats about 5 cm above the sea surface, so a wrist height measured
  // from the board's own origin left the palm hovering a hand's width above
  // the meniscus: no contact, no foam, and a hand that visibly floated.
  // Sample the surface directly under the wrist instead, so the palm always
  // grazes the water it is paddling. The sample uses the previous frame's
  // wrist position - the wrist moves only millimetres per frame, and this
  // avoids the chicken-and-egg of solving for a wrist whose height is what
  // we are solving for. As the surfer sits up the hands leave the sea and
  // grip the rails: blend CONTINUOUSLY (no sit<=0.5 switch) toward the
  // board-fixed origin so the wrist height rides the deck, never sinking
  // through it when a steep wave moves the water surface below the board.
  let handRefY = waterRefLocalY;
  if (rig.wristWorld.lengthSq() > 1e-8) {
    vWaterRef.copy(rig.wristWorld);
    vWaterRef.y = waterY(vWaterRef.x, vWaterRef.z);
    handRefY = boardGroup.worldToLocal(vWaterRef).y;
  }
  const sitBlend = sitS * sitS * (3 - 2 * sitS);
  handRefY = THREE.MathUtils.lerp(handRefY, 0, Math.max(sitBlend, standS));
  computeCanonicalBoneMatrices(paramsArr, turnRate * rig.side, widthScale, popUp, handRefY, sitS, relax, wave, wavePhase, rig.side);

  if (rig.side > 0) {
    for (let i = 0; i < ARM_BONE_COUNT; i++) rig.bones[i]!.matrix.copy(canonMats[i]!);
  } else {
    // Conjugation S * M * S is a proper rigid transform mapping mirrored rest verts to mirrored pose.
    for (let i = 0; i < ARM_BONE_COUNT; i++) {
      mMirrorTmp.multiplyMatrices(MIRROR_X, canonMats[i]!).multiply(MIRROR_X);
      rig.bones[i]!.matrix.copy(mMirrorTmp);
    }
  }
  // Standing vestibular stabilization (src/standing-stability.ts): the arm
  // rigs share the standing skeleton's shoulders, so they receive the same
  // rigid board-local transform the stabilized torso does.
  if (stabilizer) {
    for (const bone of rig.bones) bone.matrix.premultiply(stabilizer);
  }
  for (const bone of rig.bones) bone.matrixWorldNeedsUpdate = true;

  const side = rig.side;
  for (let k = 0; k < 4; k++) {
    const base = canonBases[k]!;
    const tip = canonTips[k]!;
    rig.fingerBaseLocal[k]!.set(base.x * side, base.y, base.z);
    rig.fingerTipLocal[k]!.set(tip.x * side, tip.y, tip.z);
    if (stabilizer) {
      rig.fingerBaseLocal[k]!.applyMatrix4(stabilizer);
      rig.fingerTipLocal[k]!.applyMatrix4(stabilizer);
    }
    rig.fingerBaseWorld[k]!.copy(rig.fingerBaseLocal[k]!).applyMatrix4(boardGroup.matrixWorld);
    rig.fingerTipWorld[k]!.copy(rig.fingerTipLocal[k]!).applyMatrix4(boardGroup.matrixWorld);
  }
  vTmp.set(canonPalm.x * side, canonPalm.y, canonPalm.z);
  if (stabilizer) vTmp.applyMatrix4(stabilizer);
  vTmp.applyMatrix4(boardGroup.matrixWorld);
  rig.palmCenterWorld.copy(vTmp);
  rig.wristWorld.set(vW.x * side, vW.y, vW.z);
  if (stabilizer) rig.wristWorld.applyMatrix4(stabilizer);
  rig.wristWorld.applyMatrix4(boardGroup.matrixWorld);

  for (const tr of rig.trail) tr.age += dt;
  const palmAboveWorld = rig.palmCenterWorld.y - waterY(rig.palmCenterWorld.x, rig.palmCenterWorld.z);
  let tipDepthSum = 0;
  let minTipAbove = Infinity;
  for (const tip of rig.fingerTipWorld) {
    const depth = waterY(tip.x, tip.z) - tip.y;
    tipDepthSum += Math.max(0, depth);
    minTipAbove = Math.min(minTipAbove, -depth);
  }
  const churn = THREE.MathUtils.clamp(tipDepthSum / 0.2, 0, 1);
  // A palm hovering a couple of centimetres over the meniscus already
  // disturbs it, so the contact window is generous: the hand must not look
  // like a sticker floating above a mirror-flat sea.
  const submersion = THREE.MathUtils.clamp(Math.max((-palmAboveWorld + 0.075) / 0.075, churn), 0, 1);

  if (dt > 0 && rig.prevTipAbove > 0 && minTipAbove <= 0) {
    rig.entrySplash = Math.min(1, rig.entrySplash + 0.95);
  }
  rig.entrySplash *= Math.exp(-dt * 4.5);
  rig.prevTipAbove = minTipAbove;

  // Pop-up push-off feedback: while the surfer drives up into the takeoff
  // (popUp rising quickly) the palms shove down at the rails, so the hand
  // foam blooms and the wake trail keeps spawning even when the palm itself
  // sits just above the meniscus. Rises only during a real push, decays fast.
  if (dt > 0) {
    const popRise = (popUp - rig.prevPopUp) / dt;
    rig.prevPopUp = popUp;
    rig.pushSplash = Math.min(
      1,
      rig.pushSplash * Math.exp(-dt * 3.0) + THREE.MathUtils.clamp(popRise * 0.5, 0, 0.9) * dt,
    );
  }

  rig.trailClock += dt;
  if ((submersion > 0.25 || rig.pushSplash > 0.18) && rig.trailClock > 0.085) {
    rig.trailClock = 0;
    let oldest = rig.trail[0]!;
    for (const tr of rig.trail) if (tr.age > oldest.age) oldest = tr;
    // Spawn wake at the index/middle finger waterline crossing.
    const hasCross = crossingWorld(rig.fingerBaseWorld[1]!, rig.fingerTipWorld[1]!, waterY, crossTmp);
    oldest.x = hasCross ? crossTmp.x : rig.palmCenterWorld.x;
    oldest.z = hasCross ? crossTmp.z : rig.palmCenterWorld.z;
    oldest.age = 0;
    oldest.strength = Math.max(submersion, rig.pushSplash * 0.8);
  }

  rig.palmFoam.x = rig.palmCenterWorld.x;
  rig.palmFoam.z = rig.palmCenterWorld.z;
  rig.palmFoam.strength = THREE.MathUtils.clamp(
    submersion * 0.9 + rig.entrySplash * 0.85 + rig.pushSplash * 0.9,
    0,
    1,
  );
}

export { crossingWorld as fingerCrossingWorld };
