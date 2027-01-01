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
import { seatedBodyPose, standingBodyPose } from "./body-pose.ts";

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
  for (let i = 0; i < pq.length; i += 3) {
    pos[i] = ox + pq[i]! * 0.0001;
    pos[i + 1] = oy + pq[i + 1]! * 0.0001;
    pos[i + 2] = oz + pq[i + 2]! * 0.0001;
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
// read as a line rather than a black band, wide enough to separate two
// fingers that are touching.
const OUTLINE_WIDTH = 0.0034;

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
  // with no drawn edge to separate the fingers. The hull is the same skinned
  // surface pushed out along its own rest normals, so it deforms with the
  // arm exactly and draws a thin dark contour around the sleeve, the wrist
  // cuff and every finger. Only back faces are rendered, so the front faces
  // of the solid arm still win the depth test.
  const outlinePos = positions.slice();
  const nrm = geo.getAttribute("normal") as THREE.BufferAttribute;
  // Sleeve vertices are expanded radially away from the arm's spine instead
  // of along their own normals. A normal offset crosses itself wherever the
  // surface folds back on itself - the crook of the elbow - and the crossed
  // hull punches a black needle straight out through the sleeve, right in
  // the middle of the first-person frame. A radial expansion from the spine
  // (shoulder -> elbow -> wrist) can never cross itself, so the sleeve keeps
  // a clean drawn contour with no needle.
  const spinePts = [REST_HEADS[0]!, REST_HEADS[1]!, REST_HEADS[2]!];
  const spineDir = new THREE.Vector3();
  const spineOff = new THREE.Vector3();
  const spineClosest = new THREE.Vector3();
  const sleeveVerts = new Set<number>();
  for (let i = 0; i < sleeve.length; i++) sleeveVerts.add(sleeve[i]!);
  const closestOnSpine = (p: THREE.Vector3, out: THREE.Vector3): void => {
    let best = Infinity;
    for (let s = 0; s < spinePts.length - 1; s++) {
      const a = spinePts[s]!;
      const b = spinePts[s + 1]!;
      spineDir.copy(b).sub(a);
      const len2 = spineDir.lengthSq();
      let t = len2 > 1e-12 ? spineOff.copy(p).sub(a).dot(spineDir) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      spineClosest.copy(a).addScaledVector(spineDir, t);
      const d = spineClosest.distanceToSquared(p);
      if (d < best) {
        best = d;
        out.copy(spineClosest);
      }
    }
  };
  const radial = new THREE.Vector3();
  for (let v = 0; v < nrm.count; v++) {
    const o = v * 3;
    let dx = nrm.getX(v);
    let dy = nrm.getY(v);
    let dz = nrm.getZ(v);
    let w = OUTLINE_WIDTH;
    if (sleeveVerts.has(v)) {
      spineClosest.set(positions[o]!, positions[o + 1]!, positions[o + 2]!);
      closestOnSpine(spineClosest, spineOff);
      radial.copy(spineClosest).sub(spineOff);
      if (radial.lengthSq() > 1e-8) {
        radial.normalize();
        dx = radial.x;
        dy = radial.y;
        dz = radial.z;
      }
      // The sleeve carries most of the screen area, so a fat contour there
      // costs a lot of ink - and any residual hull crossing shows up as a
      // needle on the biggest object in frame. The hand keeps the full
      // width, because that is where the linework actually has to separate
      // one finger from the next.
      w *= 0.85;
    }
    outlinePos[o] = outlinePos[o]! + dx * w;
    outlinePos[o + 1] = outlinePos[o + 1]! + dy * w;
    outlinePos[o + 2] = outlinePos[o + 2]! + dz * w;
  }
  const outline = new THREE.BufferGeometry();
  outline.setAttribute("position", new THREE.Float32BufferAttribute(outlinePos, 3));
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
// toward the pinky side. The MakeHuman rest mesh already fans the fingers
// ~30 deg apart (idx tip -> pinky tip), so the rig table CONVERGES them:
// the index eases a touch toward the pinky side, the pinky folds a touch
// toward the index side, and the middle stays put. What is left is the
// small natural divergence of a hand at rest (index and pinky a couple of
// degrees off the middle finger) instead of the splayed starfish that the
// previous outward fan produced.
const FINGER_SPLAY = [0, -0.34, -0.04, 0.26, 0.44] as const;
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

// Closed stroke cycle knots for one arm (canonical right side, board-local):
// [wx, wz, wAbove, poleAzDeg, poleElDeg, wristFlex, yawOutRad, roll, mcpCurl, pipCurl]
// wristFlex is palmar wrist flexion relative to the forearm axis.
// u = 0 catch (fingertips pierce), 0.04..0.30 underwater pull, ~0.375 release, 0.45..0.85 aerial recovery.
// The recovery arc (keys 4-6) sweeps a high elbow with a trailing relaxed wrist so
// the swing reads as a graceful reach instead of a mechanical windmill.
const ARM_KEYS: readonly (readonly number[])[] = [
  [0.310, -0.740, 0.068, 46.0, -16.0, 0.80, 0.50, -0.16, 0.06, 0.10], // 0 catch: fingertips spear down ahead of the rail
  [0.315, -0.705, 0.062, 50.0, -20.0, 0.82, 0.48, -0.10, 0.07, 0.12], // 1 early pull: open hand buried to the knuckles
  [0.315, -0.655, 0.064, 54.0, -19.0, 0.78, 0.46, -0.06, 0.07, 0.12], // 2 mid pull: hand drives back underwater
  [0.310, -0.610, 0.080, 58.0, -6.0, 0.58, 0.42, -0.04, 0.08, 0.15], // 3 release: wrist trails, fingertips exit last
  [0.300, -0.635, 0.230, 62.0, 26.0, 0.02, 0.24, -0.30, 0.05, 0.09], // 4 recovery lift: high elbow, open hand clear of water
  [0.292, -0.670, 0.265, 54.0, 23.0, -0.04, 0.18, -0.34, 0.04, 0.08], // 5 aerial swing forward, relaxed trailing hand
  [0.296, -0.705, 0.215, 50.0, 12.0, 0.06, 0.26, -0.30, 0.05, 0.09], // 6 reach forward relaxed above surface
  [0.302, -0.725, 0.120, 47.0, -4.0, 0.46, 0.34, -0.24, 0.06, 0.10], // 7 approach catch above surface
];

// Prone rest: the hands lie relaxed on the sea just outboard of the rails,
// the heel of the palm grazing the meniscus so a contact foam ring forms at
// the waterline (no visible gap), and the fingers reach forward along the
// rail in a soft cup. The wrist sits well ahead of the shoulders so the
// forearms enter the first-person frame from the bottom corners instead of
// being sliced off by the board edge, and the wrist pitch tips the fingers
// down-and-forward (not up, which splayed them like a starfish) so the back
// of the hand reads as a modelled shape to the camera.
// yawOut turns the fingers ~14 deg off the view axis. Pointing them further
// outboard looks tidier in a still, but the forearm then sweeps across the
// hand and hides it behind the sleeve; keeping the fingers near the rail
// points them forward, which reads broadside AND clears the forearm, so
// all four digits separate on screen instead of merging into one mitten.
const REST_VALUES = [0.400, -0.740, 0.012, 42.0, -2.0, -0.05, 0.25, 0.02, 0.02, 0.05];

// Seated hands gripping the rails beside the deck feet: wrists sit ~0.03 m
// above the deck top (0.099) with fingers draping DOWN over the rail
// (wristFlex +0.32 tips the palm forward-down instead of splaying it up at
// the camera), and a relaxed grip curl (mcp 0.18 / pip 0.30) closes the
// fingers around the rail. The shoulder drops forward to meet the low seated
// torso so the elbow bends naturally and the forearm enters from the lower
// outer corner instead of over-extending or hiding behind the deck.
// Waist/height reference is the board deck, not the water surface, so a
// steep wave can never drag the seated hands through the board.
// Pole azimuth is measured from -z (forward) toward +x (outboard): small
// positive azimuth + elevation puts the elbow outboard, forward and up from
// the shoulder, while staying inside the narrow portrait frustum (a large
// outboard azimuth sent the elbows off the right edge of the phone frame).
const SIT_ARM_VALUES = [0.275, -0.24, 0.130, 12.0, 22.0, 0.32, 0.10, -0.25, 0.18, 0.30];

// Standing balance pose: hands relaxed beside the hips, elbows out and
// slightly bent, fingers softly curled (used once the pop-up reaches the
// standing stance instead of fading the arms away).
const STAND_ARM_VALUES = [0.34, -0.14, 0.36, 55.0, 15.0, -0.04, 0.20, 0.02, 0.04, 0.06];

// The wave arm: while the surfer pivots around, the arm OPPOSITE the turn
// lifts off the rail and waves - the outside arm balances the rotation, so
// the turn reads as a real body action instead of a board rotation. Canonical
// right-side values (the left arm mirrors them): the wrist rises above the
// rail, the elbow lifts out and up, and the palm opens.
const WAVE_ARM_VALUES = [0.215, -0.40, 0.50, 30.0, 28.0, -0.06, 0.26, -0.12, 0.03, 0.05];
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

function computeCanonicalBoneMatrices(
  paramsArr: readonly number[],
  turnRate: number,
  widthScale: number,
  popUp: number,
  waterRefLocalY: number,
  sit: number,
  relaxIn: number,
): void {
  const wx = paramsArr[0]!;
  const wz = paramsArr[1]!;
  const wa = paramsArr[2]!;
  const paz = (paramsArr[3]! * Math.PI) / 180;
  const pel = (paramsArr[4]! * Math.PI) / 180;
  const wristFlex = paramsArr[5]!;
  const yawOut = paramsArr[6]!;
  const roll = paramsArr[7]!;
  const mcp = paramsArr[8]!;
  const pip = paramsArr[9]!;

  // Prone: shoulders at the top of the deck arc, set BACK behind the head
  // camera so the whole arm can reach forward to the rails: with the
  // shoulder at the head plane the 0.55 m arm could only stretch the hands
  // to z = -0.66 and the elbow stayed under the board, so the forearm never
  // entered the first-person frame. Sitting: shoulders at the chest top
  // under the head camera so the upper arms and forearms enter the frame
  // from the bottom corners (never cropped at the wrist).
  const turnSpread = THREE.MathUtils.clamp(turnRate * 0.035, -0.045, 0.045);
  const sitS = THREE.MathUtils.clamp(sit, 0, 1);
  const standS = THREE.MathUtils.smoothstep(popUp, 0.12, 0.62);
  // Seated hands drape over the rails with their own explicit grip shaping
  // (SIT_ARM_VALUES), so the idle relaxation must not soften them a second time.
  const relax = THREE.MathUtils.clamp(relaxIn, 0, 1) * (1 - sitS) * (1 - standS);
  const sitPose = seatedBodyPose(false, 0);
  const standPose = standingBodyPose(false, 0);
  const narrow = THREE.MathUtils.clamp((widthScale - 0.55) / 0.45, 0, 1);
  // Narrow portrait prone pulls the shoulder sockets inboard with the rest
  // pose so the upper arms enter from the bottom edge instead of grazing the
  // right frame edge; landscape keeps the full shoulder width.
  const proneSx = 0.19 * widthScale * (0.68 + 0.32 * narrow);
  const pronSy = 0.105;
  const proneSz = -0.30;
  const sxProneSit = proneSx * (1 - sitS) + sitPose.shoulderX * sitS;
  const syProneSit = pronSy * (1 - sitS) + sitPose.shoulderY * sitS;
  const szProneSit = proneSz * (1 - sitS) + sitPose.shoulderZ * sitS;
  vS.set(
    sxProneSit * (1 - standS) + standPose.shoulders.right.x * standS + turnSpread * 0.3,
    syProneSit * (1 - standS) + standPose.shoulders.right.y * standS,
    szProneSit * (1 - standS) + standPose.shoulders.right.z * standS,
  );

  vW.set(
    wx * widthScale + turnSpread * 0.5 - popUp * 0.05,
    waterRefLocalY + wa + popUp * 0.12,
    wz + popUp * 0.07,
  );
  // Narrow portrait prone: pull the pole azimuth inboard so the elbow stays
  // inside the right frame edge and the forearm enters from the bottom corner
  // instead of being sliced off at the side of the screen.
  const uprightPole = Math.max(sitS, standS);
  const poleLateral = THREE.MathUtils.lerp(0.25 + 0.75 * narrow, 1, uprightPole);
  const basePoleAz = Math.atan2(Math.sin(paz) * poleLateral, Math.cos(paz));
  vPole.set(
    vS.x + Math.sin(basePoleAz) * Math.cos(pel) * 0.55,
    vS.y + Math.sin(pel) * 0.55,
    vS.z - Math.cos(basePoleAz) * Math.cos(pel) * 0.55,
  );

  const maxReach = L_UPPER + L_FORE - 0.012;
  const sw = vTmp.copy(vW).sub(vS);
  const swLen = sw.length();
  if (swLen > maxReach) vW.copy(vS).addScaledVector(sw, maxReach / swLen);

  solveElbow(vS, vW, vPole, L_UPPER, L_FORE, vE);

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

  // Bone 2: hand pitch kept mostly independent of forearm slope so an open paddle
  // hand stays readable from the steep first-person view (no foreshortened dive).
  const forePitch = Math.asin(THREE.MathUtils.clamp(-vForeDir.y, -1, 1));
  const pitch = THREE.MathUtils.clamp(wristFlex + forePitch * 0.2, -0.25, 1.1);
  vFwd.set(Math.sin(yawOut) * Math.cos(pitch), -Math.sin(pitch), -Math.cos(yawOut) * Math.cos(pitch)).normalize();
  vDorsal.copy(UP).addScaledVector(vFwd, -UP.dot(vFwd)).normalize().applyAxisAngle(vFwd, roll);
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
  // (about 13-16 deg of accumulated closure from knuckle to tip) - enough to
  // break the straight-peg silhouette, not so much that the hand closes into
  // a fist when it is seen from behind. The thumb tucks across the palm edge.
  const restCurl = [
    [0.080, 0.100, 0.050],
    [0.070, 0.120, 0.060],
    [0.075, 0.125, 0.065],
    [0.080, 0.130, 0.065],
    [0.085, 0.135, 0.070],
  ];
  // Seated rail grip: the open-water fan reads as a splayed claw from the
  // steep first-person view, so sitting pulls every finger gap in by ~45%
  // before the curl factor applies — fingers lie close together over the
  // rail like a relaxed grip, never a starfish.
  const splayFactor = (0.75 + mcp * 1.1) * (1 - 0.08 * relax) * (1 - 0.45 * sitS);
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
const sitBlendScratch = new Array<number>(10).fill(0);
const standBlendScratch = new Array<number>(10).fill(0);
const waveBlendScratch = new Array<number>(10).fill(0);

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
): void {
  const sitS = THREE.MathUtils.clamp(sit, 0, 1);
  const standS = THREE.MathUtils.smoothstep(popUp, 0.12, 0.62);
  let armParams: readonly number[] = paramsArr;
  if (sitS > 0.001) {
    const blended = sitBlendScratch;
    for (let k = 0; k < 10; k++) {
      blended[k] = paramsArr[k]! + (SIT_ARM_VALUES[k]! - paramsArr[k]!) * sitS;
    }
    armParams = blended;
  }
  if (standS > 0.001) {
    const blended = standBlendScratch;
    for (let k = 0; k < 10; k++) {
      blended[k] = armParams[k]! + (STAND_ARM_VALUES[k]! - armParams[k]!) * standS;
    }
    armParams = blended;
  }
  // The opposite-arm wave: the arm lifts off the rail and waves while the
  // automatic turn runs. The blend is continuous, so the hand never snaps
  // from the rail to the wave pose.
  const waveS = THREE.MathUtils.clamp(wave, 0, 1);
  if (waveS > 0.001) {
    const blended = waveBlendScratch;
    for (let k = 0; k < 10; k++) {
      blended[k] = armParams[k]! + (WAVE_ARM_VALUES[k]! - armParams[k]!) * waveS;
    }
    // The wave itself: a small, continuous ellipse traced by the hand.
    const a = wavePhase * Math.PI * 2;
    blended[0] = blended[0]! + WAVE_SWING_X * Math.sin(a) * waveS;
    blended[2] = blended[2]! + WAVE_SWING_Y * Math.sin(a + Math.PI * 0.5) * waveS;
    armParams = blended;
  }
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
  computeCanonicalBoneMatrices(armParams, turnRate * rig.side, widthScale, popUp, handRefY, sitS, relax);

  if (rig.side > 0) {
    for (let i = 0; i < ARM_BONE_COUNT; i++) rig.bones[i]!.matrix.copy(canonMats[i]!);
  } else {
    // Conjugation S * M * S is a proper rigid transform mapping mirrored rest verts to mirrored pose.
    for (let i = 0; i < ARM_BONE_COUNT; i++) {
      mMirrorTmp.multiplyMatrices(MIRROR_X, canonMats[i]!).multiply(MIRROR_X);
      rig.bones[i]!.matrix.copy(mMirrorTmp);
    }
  }
  for (const bone of rig.bones) bone.matrixWorldNeedsUpdate = true;

  const side = rig.side;
  for (let k = 0; k < 4; k++) {
    const base = canonBases[k]!;
    const tip = canonTips[k]!;
    rig.fingerBaseLocal[k]!.set(base.x * side, base.y, base.z);
    rig.fingerTipLocal[k]!.set(tip.x * side, tip.y, tip.z);
    rig.fingerBaseWorld[k]!.copy(rig.fingerBaseLocal[k]!).applyMatrix4(boardGroup.matrixWorld);
    rig.fingerTipWorld[k]!.copy(rig.fingerTipLocal[k]!).applyMatrix4(boardGroup.matrixWorld);
  }
  vTmp.set(canonPalm.x * side, canonPalm.y, canonPalm.z).applyMatrix4(boardGroup.matrixWorld);
  rig.palmCenterWorld.copy(vTmp);
  rig.wristWorld.set(vW.x * side, vW.y, vW.z).applyMatrix4(boardGroup.matrixWorld);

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
