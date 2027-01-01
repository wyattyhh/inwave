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

function buildGeometry(side: number): THREE.BufferGeometry {
  const asset = getAsset();
  const geo = new THREE.BufferGeometry();
  if (side > 0) {
    geo.setAttribute("position", new THREE.BufferAttribute(asset.positions.slice(), 3));
    geo.setIndex(new THREE.BufferAttribute(asset.indices.slice(), 1));
  } else {
    // Mirror canonical right arm to board -x with reversed winding (proper outward faces).
    const mirrored = new Float32Array(asset.positions.length);
    for (let i = 0; i < asset.positions.length; i += 3) {
      mirrored[i] = -asset.positions[i]!;
      mirrored[i + 1] = asset.positions[i + 1]!;
      mirrored[i + 2] = asset.positions[i + 2]!;
    }
    const indices = new Uint16Array(asset.indices.length);
    for (let i = 0; i < asset.indices.length; i += 3) {
      indices[i] = asset.indices[i]!;
      indices[i + 1] = asset.indices[i + 2]!;
      indices[i + 2] = asset.indices[i + 1]!;
    }
    geo.setAttribute("position", new THREE.BufferAttribute(mirrored, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
  }
  // Each geometry owns its typed-array views so left/right never alias mutably.
  const si = asset.skinIndices.slice();
  const sw = asset.skinWeights.slice();
  geo.setAttribute("skinIndex", new THREE.BufferAttribute(si, 4));
  const swAttr = new THREE.BufferAttribute(sw, 4);
  swAttr.normalized = true;
  geo.setAttribute("skinWeight", swAttr);
  geo.computeVertexNormals();
  const pos = geo.attributes.position!.array as Float32Array;

  // Split triangles into a long-sleeve rashguard group (whole forearm incl.
  // the wrist crease) and a bare hand group (hand only). The cuff therefore
  // covers the wrist completely and the hand emerges from a clean sleeve
  // line - the old cut 10% above the wrist left a bare skin band with a
  // diagonal cut edge that read as a severed stump in the first-person view.
  // The 2% overlap tucks the cuff a few mm over the hand root like a fitted
  // glove, so no sliver of wrist skin can show.
  const index = geo.getIndex()!;
  const idx = index.array as Uint16Array;
  const triCount = idx.length / 3;
  const sleeveTris: number[] = [];
  const skinTris: number[] = [];
  const elbowRest = REST_HEADS[1]!;
  const foreDir = REST_HEADS[2]!.clone().sub(elbowRest);
  const foreLen = foreDir.length();
  foreDir.normalize();
  const elbowRef = elbowRest.clone();
  if (side < 0) {
    foreDir.x *= -1; // mirrored left geometry
    elbowRef.x *= -1;
  }
  const wristCut = foreLen * 1.02;
  const proj = new THREE.Vector3();
  for (let t = 0; t < triCount; t++) {
    const a = idx[t * 3]!;
    const b = idx[t * 3 + 1]!;
    const c = idx[t * 3 + 2]!;
    // Whole-triangle centroid test: a triangle belongs to the sleeve or the
    // skin as one piece, never splits. The old max-vertex test pushed any
    // triangle with a single vertex past the cut into the skin group, so
    // skin shards speared up into the sleeve and clipped through the cuff
    // in the prone rest pose; the centroid keeps both sides watertight.
    proj.set(
      (pos[a * 3]! + pos[b * 3]! + pos[c * 3]!) / 3 - elbowRef.x,
      (pos[a * 3 + 1]! + pos[b * 3 + 1]! + pos[c * 3 + 1]!) / 3 - elbowRef.y,
      (pos[a * 3 + 2]! + pos[b * 3 + 2]! + pos[c * 3 + 2]!) / 3 - elbowRef.z,
    );
    if (proj.dot(foreDir) < wristCut) {
      sleeveTris.push(a, b, c);
    } else {
      skinTris.push(a, b, c);
    }
  }
  const ordered = new Uint16Array(idx.length);
  ordered.set(sleeveTris, 0);
  ordered.set(skinTris, sleeveTris.length);
  geo.setIndex(new THREE.BufferAttribute(ordered, 1));
  geo.clearGroups();
  if (sleeveTris.length > 0) geo.addGroup(0, sleeveTris.length, 0);
  if (skinTris.length > 0) geo.addGroup(sleeveTris.length, skinTris.length, 1);
  return geo;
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
// Rotation around local dorsal Z (+angle moves fingertip toward -X local = index/thumb side).
// Wider fan than before: adjacent fingers used to visually merge into a
// mitten silhouette at first-person distances; this spread keeps every
// finger silhouette readable.
const FINGER_SPLAY = [0, 0.11, 0.03, -0.075, -0.16] as const;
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
// wristFlex is palmar wrist flexion relative to the forearm axis (keeps hand flat as a paddle).
// u = 0 catch (fingertips pierce), 0.04..0.30 underwater pull, ~0.375 release, 0.45..0.85 aerial recovery.
// The recovery arc (keys 4-6) sweeps a high elbow with a trailing relaxed wrist so
// the swing reads as a graceful reach instead of a mechanical windmill.
const ARM_KEYS: readonly (readonly number[])[] = [
  [0.42, -0.52, 0.095, 48.0, -14.0, 0.90, 0.16, -0.02, 0.03, 0.07], // 0 catch: fingers spear down ahead of the rail
  [0.435, -0.50, 0.084, 52.0, -20.0, 0.92, 0.14, 0.0, 0.05, 0.08], // 1 early pull: open hand buried to the knuckles
  [0.44, -0.45, 0.088, 56.0, -20.0, 0.88, 0.12, 0.02, 0.05, 0.08], // 2 mid pull: hand drives back underwater
  [0.44, -0.40, 0.105, 60.0, -8.0, 0.62, 0.08, 0.01, 0.07, 0.13], // 3 release: wrist trails, fingertips exit last
  [0.43, -0.42, 0.30, 64.0, 26.0, 0.10, -0.10, -0.12, 0.05, 0.09], // 4 recovery lift: high elbow, open hand clear of water
  [0.41, -0.45, 0.33, 55.0, 23.0, 0.08, -0.14, -0.15, 0.04, 0.08], // 5 aerial swing forward, relaxed trailing hand
  [0.40, -0.50, 0.27, 52.0, 13.0, 0.12, -0.07, -0.08, 0.05, 0.09], // 6 reach forward relaxed above surface
  [0.41, -0.52, 0.17, 50.0, -2.0, 0.38, -0.02, -0.03, 0.06, 0.1], // 7 approach catch above surface
];

// Prone rest: hands rest just proud of the surface and OUTSIDE the rail
// (x 0.295 clears the 0.275 m half-width plus bevel, so neither palm nor
// fingertips can intersect the deck or rail in any pose), slightly ahead of
// the shoulders so the forearms enter from the bottom corners of the
// first-person frame. The wrist sits low enough that the relaxed open
// fingers and heel of the palm graze the meniscus (contact foam, no visible
// gap) while the sleeve cuff stays clear of the water, yet high enough that
// the whole hand stays inside the prone frame — a graceful open paddle
// resting on the sea, never curled claws hovering in mid-air and never
// wrists cropped by the frame edge.
const REST_VALUES = [0.295, -0.60, 0.118, 42.0, -2.0, -0.02, 0.10, 0.0, 0.015, 0.03];

// Seated hands resting on the rails just ahead of the knees: wrists lifted
// to sit ON TOP of the rail (rail top ~0.10 above deck) so the palm drapes
// over it instead of sinking through the deck surface; elbows drop below
// the frame so the forearms enter from the bottom corners, wrists never
// cropped.
const SIT_ARM_VALUES = [0.27, -0.50, 0.125, -55.0, -75.0, 0.30, 0.16, 0.0, 0.12, 0.18];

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
  const mesh = new THREE.SkinnedMesh(buildGeometry(side), [sleeveMaterial, material]);
  mesh.frustumCulled = false;
  group.add(mesh);

  const trail: TrailPoint[] = Array.from({ length: 5 }, () => ({ x: 0, z: 0, age: 99, strength: 0 }));
  const rig: ArmRig = {
    side,
    group,
    mesh,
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

  // Prone: shoulders at the top of the deck arc, slightly ahead of the head
  // camera so the stroke hands and the rest hands both stay visible ahead of
  // the first-person view. Sitting: shoulders at the chest top under the head
  // camera so the upper arms and forearms enter the frame from the bottom
  // corners (never cropped at the wrist).
  const turnSpread = THREE.MathUtils.clamp(turnRate * 0.035, -0.045, 0.045);
  const sitS = THREE.MathUtils.clamp(sit, 0, 1);
  // Seated hands drape over the rails with their own explicit grip shaping
  // (SIT_ARM_VALUES), so the idle relaxation must not soften them a second time.
  const relax = THREE.MathUtils.clamp(relaxIn, 0, 1) * (1 - sitS);
  vS.set(
    (0.20 * (1 - sitS) + 0.19 * sitS) * widthScale + turnSpread * 0.3,
    0.17 * (1 - sitS) + 0.40 * sitS,
    -0.14 * (1 - sitS) - 0.02 * sitS,
  );

  vW.set(
    wx * widthScale + turnSpread * 0.5 - popUp * 0.05,
    waterRefLocalY + wa + popUp * 0.12,
    wz + popUp * 0.07,
  );
  vPole.set(
    vS.x + Math.sin(paz) * Math.cos(pel) * 0.55,
    vS.y + Math.sin(pel) * 0.55,
    vS.z - Math.cos(paz) * Math.cos(pel) * 0.55,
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
  // Gentle per-finger rest cascade (index least, pinky most), kept very soft
  // so a relaxed hand reads as an open, graceful paddle resting on the water
  // instead of rigid fingers or a curled claw. Summed curl stays under ~9°
  // even on the pinky, which from the first-person view reads as a straight,
  // relaxed hand with the faintest natural relax.
  const restCurl = [
    [0.012, 0.02, 0.01],
    [0.02, 0.03, 0.015],
    [0.028, 0.04, 0.02],
    [0.036, 0.05, 0.025],
    [0.045, 0.06, 0.03],
  ];
  const splayFactor = (0.7 + mcp * 1.4) * (1 - 0.25 * relax);
  for (let f = 0; f < 5; f++) qSplayArr[f]!.setFromAxisAngle(AXIS_Z_LOCAL, FINGER_SPLAY[f]! * splayFactor);
  for (let f = 0; f < 5; f++) {
    const bi0 = 3 + f * 3;
    vPHead.copy(REST_HEADS[bi0]!).sub(W0_REST).applyQuaternion(qHand).add(vW);
    if (f >= 1) canonBases[f - 1]!.copy(vPHead);
    qCum.identity();
    const angles = f === 0
      ? [
          (mcp * 0.85 + 0.18) * (1 - 0.45 * relax) + 0.05 * relax,
          (pip * 0.8 + 0.16) * (1 - 0.45 * relax) + 0.04 * relax,
          (pip * 0.5 + 0.1) * (1 - 0.45 * relax) + 0.03 * relax,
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
        // open alongside the fingers as on a floating open paddle hand, never
        // a C-pincer; during the power pull the full tuck wraps the thumb
        // against the paddle hand.
        qThumbTilt.setFromAxisAngle(AXIS_X_LOCAL, 0.22 - 0.1 * relax);
        qThumbAdd.setFromAxisAngle(AXIS_Z_LOCAL, -0.38 - mcp * 0.2 + 0.36 * relax);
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
): void {
  const sitS = THREE.MathUtils.clamp(sit, 0, 1);
  let armParams: readonly number[] = paramsArr;
  if (sitS > 0.001) {
    const blended = sitBlendScratch;
    for (let k = 0; k < 10; k++) {
      blended[k] = paramsArr[k]! + (SIT_ARM_VALUES[k]! - paramsArr[k]!) * sitS;
    }
    armParams = blended;
  }
  const relax = typeof paramsArr[10] === "number" ? THREE.MathUtils.clamp(paramsArr[10]!, 0, 1) : inferRelax(paramsArr);
  computeCanonicalBoneMatrices(armParams, turnRate * rig.side, widthScale, popUp, waterRefLocalY, sitS, relax);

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
  const submersion = THREE.MathUtils.clamp(Math.max((-palmAboveWorld + 0.025) / 0.06, churn), 0, 1);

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
