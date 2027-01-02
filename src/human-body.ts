// Flat-cartoon full-body human mesh factory (torso, boardshorts, neck, head,
// hair, legs, feet). Arms/hands stay with the existing MakeHuman arm rig,
// which attaches at the same shoulder anchors that carry the deltoid caps
// built here. Pure procedural geometry, no textures, no external assets, and
// no skinning: each segment is a rigid/lofted solid driven by FullBodyPose.
//
// Conventions (board-local metres): x right, y up, z tail-positive (forward is
// -z). Frame bases are right-handed with local +Y = up, local -Z = forward,
// so an upright figure facing -z has identity rotation.

import * as THREE from "three";

export interface HumanVec3 {
  x: number;
  y: number;
  z: number;
}

export interface HumanLegAnchors {
  hip: HumanVec3;
  knee: HumanVec3;
  ankle: HumanVec3;
  /** Foot mesh origin (see FOOT_SOLE_OFFSET for where the sole sits below it). */
  foot: HumanVec3;
  footYaw: number;
  /** Foot rotation.x: 0 = flat deck stance, negative = toes down. */
  footPitch: number;
}

/** Legacy torso pose carried on FullBodyPose; not needed for mesh placement. */
export interface HumanTorsoPoseLike {
  y?: number;
  z?: number;
  rotX?: number;
  scaleX?: number;
  scaleY?: number;
  scaleZ?: number;
}

export interface FullBodyPose {
  eye: HumanVec3;
  headCenter: HumanVec3;
  headUp: HumanVec3;
  headForward: HumanVec3;
  neckBase: HumanVec3;
  neckTop: HumanVec3;
  spineBase: HumanVec3;
  spineMid: HumanVec3;
  spineTop: HumanVec3;
  spineUp: HumanVec3;
  torsoRight: HumanVec3;
  torsoForward: HumanVec3;
  shoulders: { left: HumanVec3; right: HumanVec3 };
  legs: { left: HumanLegAnchors; right: HumanLegAnchors };
  torso: HumanTorsoPoseLike;
  eyeY: number;
  eyeZ: number;
  framingPitch: number;
  fovWiden: number;
  footScale: number;
  footSoleOffset: number;
}

export interface HumanBodyMaterials {
  rash: THREE.Material;
  shorts: THREE.Material;
  skin: THREE.Material;
  hair?: THREE.Material;
}

export interface HumanBodyOptions {
  materials: HumanBodyMaterials;
  showHead?: boolean;
}

export interface HumanBody {
  group: THREE.Group;
  /** Own head mesh group (skin head + hair cap); hide from inside in first person. */
  head: THREE.Group;
  /** Torso loft, boardshorts hip shell, deltoid caps and neck. */
  torso: THREE.Group;
  legs: { left: THREE.Group; right: THREE.Group };
  setPose(pose: FullBodyPose): void;
  setShowHead(show: boolean): void;
  /** Fades the materials owned by this body (does not touch materials it does not use). */
  setOpacity(alpha: number): void;
  stats: { triangles: number; vertices: number };
}

/** Real human dimensions (metres, upright 1.78 m). */
export const HUMAN = {
  height: 1.78,
  ankleHeight: 0.075,
  shin: 0.43,
  thigh: 0.45,
  torsoLength: 0.51,
  // Keep in sync with src/body-pose.ts HUMAN (neck .07 + head center .13 +
  // headTop .115 = .315 above the shoulder line; eye height 1.66).
  neckLength: 0.07,
  headCenterFromBottom: 0.13,
  headHeight: 0.23,
  shoulderJointWidth: 0.36,
  shoulderOuterWidth: 0.42,
  chestWidth: 0.34,
  chestDepth: 0.23,
  waistWidth: 0.29,
  waistDepth: 0.19,
  hipJointSpan: 0.18,
  hipOuterWidth: 0.35,
  headWidth: 0.155,
  headDepth: 0.195,
  footLength: 0.265,
  footWidth: 0.095,
  footHeight: 0.06,
} as const;

/**
 * Foot mesh contract: origin = pose `foot` anchor. Local +Y up, -Z toes.
 * Canonical (scale 1, pitch 0) geometry has the sole plane at y = -0.075,
 * heel back at z = +0.080, toe tip at z = -0.185 (length 0.265), width 0.095,
 * with the ankle joint at local (0, 0, 0). The sole sits at foot anchor +
 * Rx(footPitch) * Ry(footYaw) * (0, -FOOT_SOLE_OFFSET, 0).
 */
export const FOOT_SOLE_OFFSET = 0.075;

const TORSO_LEN = HUMAN.torsoLength;
const THIGH_TOP_OVERLAP = 0.03; // thigh starts this far above the hip joint (inside shorts)
const THIGH_HEM_OVERLAP = 0.015; // shorts hem wraps past the knee anchor
const SHIN_KNEE_OVERLAP = 0.02; // shin starts above the knee anchor (inside knee cap)
const NECK_BASE_OVERLAP = 0.035; // neck roots into the chest
const NECK_TOP_OVERLAP = 0.025; // neck head end reaches into the skull
const KNEE_RADIUS = 0.05;
const CAP_RADIUS = 0.056;

function finite(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

interface Ring {
  y: number;
  rx: number;
  rz: number;
  cz?: number;
}

/** Closed lofted solid along local +Y through elliptical rings, smooth normals. */
function loftGeometry(rings: Ring[], radial: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  const n = rings.length;
  for (const r of rings) {
    const cz = r.cz ?? 0;
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      pos.push(r.rx * Math.sin(a), r.y, cz + r.rz * Math.cos(a));
    }
  }
  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const j2 = (j + 1) % radial;
      const a = i * radial + j;
      const b = i * radial + j2;
      const c = (i + 1) * radial + j2;
      const d = (i + 1) * radial + j;
      idx.push(a, b, d, b, c, d);
    }
  }
  const first = rings[0]!;
  const last = rings[n - 1]!;
  const startCenter = pos.length / 3;
  pos.push(0, first.y, first.cz ?? 0);
  const endCenter = pos.length / 3;
  pos.push(0, last.y, last.cz ?? 0);
  for (let j = 0; j < radial; j++) {
    const j2 = (j + 1) % radial;
    idx.push(startCenter, j2, j); // faces -Y
    const o = (n - 1) * radial;
    idx.push(endCenter, o + j, o + j2); // faces +Y
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function ellipsoidGeometry(rx: number, ry: number, rz: number, wSeg: number, hSeg: number, cx = 0, cy = 0, cz = 0): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, wSeg, hSeg);
  g.scale(rx, ry, rz);
  g.translate(cx, cy, cz);
  return g;
}

interface FootStation {
  z: number;
  hw: number;
  top: number;
}

/** Stylised foot wedge: flat sole at -FOOT_SOLE_OFFSET, rounded heel rising to the ankle. */
function footGeometry(): THREE.BufferGeometry {
  const sole = -FOOT_SOLE_OFFSET;
  // 12 segments so a vertex row sits exactly on the sole plane (theta = 270 deg).
  const radial = 12;
  // Toe (-z) -> heel (+z); length 0.185 + 0.080 = 0.265, max width 0.095.
  const stations: FootStation[] = [
    { z: -0.185, hw: 0.034, top: -0.06 },
    { z: -0.17, hw: 0.045, top: -0.055 },
    { z: -0.13, hw: 0.0475, top: -0.047 },
    { z: -0.06, hw: 0.0475, top: -0.034 },
    { z: 0.0, hw: 0.0475, top: -0.014 },
    { z: 0.04, hw: 0.045, top: 0.0 },
    { z: 0.07, hw: 0.041, top: -0.002 },
    { z: 0.08, hw: 0.03, top: -0.016 },
  ];
  const pos: number[] = [];
  const idx: number[] = [];
  const shape = (u: number): number => Math.sign(u) * Math.pow(Math.abs(u), 0.72);
  for (const s of stations) {
    const cy = (s.top + sole) / 2;
    const hh = (s.top - sole) / 2;
    for (let j = 0; j < radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      pos.push(s.hw * shape(Math.cos(a)), cy + hh * shape(Math.sin(a)), s.z);
    }
  }
  const n = stations.length;
  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const j2 = (j + 1) % radial;
      const a = i * radial + j;
      const b = i * radial + j2;
      const c = (i + 1) * radial + j2;
      const d = (i + 1) * radial + j;
      idx.push(a, b, d, b, c, d);
    }
  }
  const toe = stations[0]!;
  const heel = stations[n - 1]!;
  const toeC = pos.length / 3;
  pos.push(0, (toe.top + sole) / 2, toe.z);
  const heelC = pos.length / 3;
  pos.push(0, (heel.top + sole) / 2, heel.z);
  for (let j = 0; j < radial; j++) {
    const j2 = (j + 1) % radial;
    idx.push(toeC, j2, j); // faces -Z
    const o = (n - 1) * radial;
    idx.push(heelC, o + j, o + j2); // faces +Z
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function torsoGeometry(): THREE.BufferGeometry {
  // Pelvis top (y=0 at spineBase) -> waist (.22) -> chest -> shoulder line (.51).
  const rings: Ring[] = [
    { y: 0.0, rx: 0.168, rz: 0.098 },
    { y: 0.07, rx: 0.158, rz: 0.096 },
    { y: 0.14, rx: 0.148, rz: 0.094 },
    { y: 0.22, rx: 0.145, rz: 0.095 },
    { y: 0.3, rx: 0.152, rz: 0.102 },
    { y: 0.38, rx: 0.166, rz: 0.112 },
    { y: 0.45, rx: 0.19, rz: 0.116 },
    { y: 0.495, rx: 0.208, rz: 0.108 },
    { y: 0.51, rx: 0.188, rz: 0.095 },
  ];
  return loftGeometry(rings, 16);
}

function shortsGeometry(): THREE.BufferGeometry {
  // Shell around pelvis + upper thighs, overlapping the torso bottom and thigh tops.
  const rings: Ring[] = [
    { y: -0.085, rx: 0.15, rz: 0.092, cz: 0.004 },
    { y: -0.055, rx: 0.172, rz: 0.104, cz: 0.002 },
    { y: -0.015, rx: 0.181, rz: 0.11 },
    { y: 0.035, rx: 0.18, rz: 0.11 },
    { y: 0.085, rx: 0.172, rz: 0.104 },
    { y: 0.125, rx: 0.16, rz: 0.098 },
  ];
  return loftGeometry(rings, 14);
}

function thighGeometry(): THREE.BufferGeometry {
  // Unit length along +Y (scaled to hip->knee + overlaps in setPose).
  const rings: Ring[] = [
    { y: 0.0, rx: 0.09, rz: 0.09 },
    { y: 0.15, rx: 0.088, rz: 0.088 },
    { y: 0.45, rx: 0.08, rz: 0.08 },
    { y: 0.8, rx: 0.071, rz: 0.071 },
    { y: 1.0, rx: 0.066, rz: 0.066 },
  ];
  return loftGeometry(rings, 12);
}

function shinGeometry(): THREE.BufferGeometry {
  const rings: Ring[] = [
    { y: 0.0, rx: 0.05, rz: 0.05 },
    { y: 0.12, rx: 0.052, rz: 0.052 },
    { y: 0.45, rx: 0.048, rz: 0.048 },
    { y: 0.8, rx: 0.039, rz: 0.039 },
    { y: 1.0, rx: 0.034, rz: 0.034 },
  ];
  return loftGeometry(rings, 10);
}

function neckGeometry(): THREE.BufferGeometry {
  const rings: Ring[] = [
    { y: 0.0, rx: 0.058, rz: 0.058 },
    { y: 0.35, rx: 0.053, rz: 0.055 },
    { y: 0.7, rx: 0.05, rz: 0.052 },
    { y: 1.0, rx: 0.049, rz: 0.052 },
  ];
  return loftGeometry(rings, 10);
}

function headGeometry(): THREE.BufferGeometry {
  // Origin headCenter; height 0.23 (chin -0.115 .. crown +0.115), width 0.155, depth 0.195.
  const rings: Ring[] = [
    { y: -0.115, rx: 0.04, rz: 0.058, cz: -0.01 },
    { y: -0.098, rx: 0.058, rz: 0.08, cz: -0.008 },
    { y: -0.06, rx: 0.071, rz: 0.093, cz: -0.004 },
    { y: -0.015, rx: 0.0775, rz: 0.0975 },
    { y: 0.035, rx: 0.0775, rz: 0.096 },
    { y: 0.075, rx: 0.07, rz: 0.086 },
    { y: 0.102, rx: 0.05, rz: 0.062 },
    { y: 0.115, rx: 0.018, rz: 0.024 },
  ];
  return loftGeometry(rings, 14);
}

function hairGeometry(): THREE.BufferGeometry {
  // Short dark cap sitting over the crown/back; face protrudes at the front.
  return ellipsoidGeometry(0.0805, 0.082, 0.086, 14, 9, 0, 0.04, 0.014);
}

// ---- transform helpers (scratch vectors are module-level, calls are synchronous) ----
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _e = new THREE.Euler();

function setV(v: HumanVec3, out: THREE.Vector3): THREE.Vector3 {
  return out.set(finite(v.x, 0), finite(v.y, 0), finite(v.z, 0));
}

/** Quaternion mapping local +Y to `up`, local -Z to `forward`; `out` is right = forward x up. */
function frameQuat(up: HumanVec3, forward: HumanVec3, out: THREE.Quaternion): void {
  _y.set(finite(up.x, 0), finite(up.y, 1), finite(up.z, 0));
  if (_y.lengthSq() < 1e-10) _y.set(0, 1, 0);
  _y.normalize();
  _z.set(finite(forward.x, 0), finite(forward.y, 0), finite(forward.z, -1));
  _z.addScaledVector(_y, -_z.dot(_y));
  if (_z.lengthSq() < 1e-10) {
    _z.set(0, 0, -1).addScaledVector(_y, _y.z);
    if (_z.lengthSq() < 1e-10) _z.set(0, -1, 0).addScaledVector(_y, _y.y);
  }
  _z.normalize();
  _x.crossVectors(_z, _y); // forward x up = right
  _z.negate(); // back
  _m.makeBasis(_x, _y, _z);
  out.setFromRotationMatrix(_m);
}

/** Quaternion mapping local +Y to `dir` (limb axis), any stable roll. */
function limbQuat(dir: THREE.Vector3, out: THREE.Quaternion): void {
  _y.copy(dir);
  if (_y.lengthSq() < 1e-12) _y.set(0, -1, 0);
  _y.normalize();
  if (Math.abs(_y.x) > 0.9) _x.set(0, 0, 1);
  else _x.set(1, 0, 0);
  _x.addScaledVector(_y, -_x.dot(_y)).normalize();
  _z.crossVectors(_x, _y);
  _m.makeBasis(_x, _y, _z);
  out.setFromRotationMatrix(_m);
}

function makeMesh(name: string, geo: THREE.BufferGeometry, mat: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  return mesh;
}

interface LegRefs {
  group: THREE.Group;
  thigh: THREE.Mesh;
  knee: THREE.Mesh;
  shin: THREE.Mesh;
  foot: THREE.Mesh;
}

const _hip = new THREE.Vector3();
const _knee = new THREE.Vector3();
const _ankle = new THREE.Vector3();
const _foot = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _start = new THREE.Vector3();
const _q = new THREE.Quaternion();

function poseLeg(leg: LegRefs, anchors: HumanLegAnchors, footScale: number, footSoleOffset: number): void {
  setV(anchors.hip, _hip);
  setV(anchors.knee, _knee);
  setV(anchors.ankle, _ankle);
  setV(anchors.foot, _foot);

  // Thigh: boardshort loft from above the hip joint to just past the knee.
  _dir.subVectors(_knee, _hip);
  let len = _dir.length();
  if (len < 1e-4) {
    _dir.set(0, -1, 0);
    len = HUMAN.thigh;
  } else {
    _dir.divideScalar(len);
  }
  _start.copy(_hip).addScaledVector(_dir, -THIGH_TOP_OVERLAP);
  leg.thigh.position.copy(_start);
  limbQuat(_dir, _q);
  leg.thigh.quaternion.copy(_q);
  leg.thigh.scale.set(1, len + THIGH_TOP_OVERLAP + THIGH_HEM_OVERLAP, 1);

  // Knee cap sphere centred on the knee anchor.
  leg.knee.position.copy(_knee);

  // Shin: skin loft from just above the knee down to the ankle.
  _dir.subVectors(_ankle, _knee);
  len = _dir.length();
  if (len < 1e-4) {
    _dir.set(0, -1, 0);
    len = HUMAN.shin;
  } else {
    _dir.divideScalar(len);
  }
  _start.copy(_knee).addScaledVector(_dir, -SHIN_KNEE_OVERLAP);
  leg.shin.position.copy(_start);
  limbQuat(_dir, _q);
  leg.shin.quaternion.copy(_q);
  leg.shin.scale.set(1, len + SHIN_KNEE_OVERLAP, 1);

  // Foot: origin at the foot anchor; Euler XYZ (Rx pitch * Ry yaw), matching
  // the scene's existing foot placement convention.
  const s = clamp(finite(footScale, 1), 0.25, 2.5);
  const sole = finite(footSoleOffset, FOOT_SOLE_OFFSET * s);
  const sy = sole > 0.01 ? clamp(sole / FOOT_SOLE_OFFSET, 0.25, 2.5) : s;
  leg.foot.position.copy(_foot);
  _e.set(finite(anchors.footPitch, 0), finite(anchors.footYaw, 0), 0, "XYZ");
  leg.foot.quaternion.setFromEuler(_e);
  leg.foot.scale.set(s, sy, s);
}

export function createHumanBody(opts: HumanBodyOptions): HumanBody {
  const materials = opts.materials;
  const hairMat = materials.hair ?? new THREE.MeshBasicMaterial({ color: 0x13272e });

  const group = new THREE.Group();
  group.name = "human-body";

  const torso = new THREE.Group();
  torso.name = "torso-group";
  const head = new THREE.Group();
  head.name = "head-group";
  const leftGroup = new THREE.Group();
  leftGroup.name = "leg-left";
  const rightGroup = new THREE.Group();
  rightGroup.name = "leg-right";
  group.add(torso, head, leftGroup, rightGroup);

  const torsoMesh = makeMesh("torso", torsoGeometry(), materials.rash);
  const shortsMesh = makeMesh("shorts-hips", shortsGeometry(), materials.shorts);
  const capGeo = ellipsoidGeometry(CAP_RADIUS, CAP_RADIUS * 1.06, CAP_RADIUS * 1.02, 12, 8);
  const capLeft = makeMesh("shoulder-cap-left", capGeo, materials.rash);
  const capRight = makeMesh("shoulder-cap-right", capGeo, materials.rash);
  const neckMesh = makeMesh("neck", neckGeometry(), materials.skin);
  torso.add(torsoMesh, shortsMesh, capLeft, capRight, neckMesh);

  const headMesh = makeMesh("head", headGeometry(), materials.skin);
  const hairMesh = makeMesh("hair", hairGeometry(), hairMat);
  head.add(headMesh, hairMesh);

  const thighGeo = thighGeometry();
  const kneeGeo = ellipsoidGeometry(KNEE_RADIUS, KNEE_RADIUS * 1.03, KNEE_RADIUS, 10, 7);
  const shinGeo = shinGeometry();
  const footGeo = footGeometry();
  const makeLeg = (g: THREE.Group): LegRefs => {
    const thigh = makeMesh("thigh", thighGeo, materials.shorts);
    const knee = makeMesh("knee", kneeGeo, materials.skin);
    const shin = makeMesh("shin", shinGeo, materials.skin);
    const foot = makeMesh("foot", footGeo, materials.skin);
    g.add(thigh, knee, shin, foot);
    return { group: g, thigh, knee, shin, foot };
  };
  const legs = { left: makeLeg(leftGroup), right: makeLeg(rightGroup) };

  const stats = { triangles: 0, vertices: 0 };
  group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const pos = mesh.geometry.getAttribute("position");
    if (pos) stats.vertices += pos.count;
    const index = mesh.geometry.getIndex();
    stats.triangles += index ? index.count / 3 : pos ? pos.count / 3 : 0;
  });

  const owned = new Set<THREE.Material>([materials.rash, materials.shorts, materials.skin, hairMat]);

  const _base = new THREE.Vector3();
  const _top = new THREE.Vector3();
  const neckBase = new THREE.Vector3();
  const neckTop = new THREE.Vector3();

  const body: HumanBody = {
    group,
    head,
    torso,
    legs: { left: leftGroup, right: rightGroup },
    stats,
    setPose(pose: FullBodyPose): void {
      // Torso: origin spineBase, frame (spineUp, torsoForward), Y scaled to spine length.
      setV(pose.spineBase, _base);
      setV(pose.spineTop, _top);
      frameQuat(pose.spineUp, pose.torsoForward, _q);
      const spineLen = _base.distanceTo(_top);
      const spineScale = clamp(spineLen > 1e-3 ? spineLen / TORSO_LEN : 1, 0.6, 1.4);
      torsoMesh.position.copy(_base);
      torsoMesh.quaternion.copy(_q);
      torsoMesh.scale.set(1, spineScale, 1);
      shortsMesh.position.copy(_base);
      shortsMesh.quaternion.copy(_q);
      shortsMesh.scale.set(1, 1, 1);

      setV(pose.shoulders.left, capLeft.position);
      setV(pose.shoulders.right, capRight.position);

      // Neck: tapered loft from inside the chest to inside the skull.
      setV(pose.neckBase, neckBase);
      setV(pose.neckTop, neckTop);
      _dir.subVectors(neckTop, neckBase);
      let nlen = _dir.length();
      if (nlen < 1e-4) {
        _dir.set(0, 1, 0);
        nlen = HUMAN.neckLength;
      } else {
        _dir.divideScalar(nlen);
      }
      _start.copy(neckBase).addScaledVector(_dir, -NECK_BASE_OVERLAP);
      neckMesh.position.copy(_start);
      limbQuat(_dir, _q);
      neckMesh.quaternion.copy(_q);
      neckMesh.scale.set(1, nlen + NECK_BASE_OVERLAP + NECK_TOP_OVERLAP, 1);

      // Head group at headCenter, oriented by (headUp, headForward).
      setV(pose.headCenter, head.position);
      frameQuat(pose.headUp, pose.headForward, _q);
      head.quaternion.copy(_q);

      poseLeg(legs.left, pose.legs.left, pose.footScale, pose.footSoleOffset);
      poseLeg(legs.right, pose.legs.right, pose.footScale, pose.footSoleOffset);
    },
    setShowHead(show: boolean): void {
      head.visible = !!show;
    },
    setOpacity(alpha: number): void {
      const a = clamp(finite(alpha, 1), 0, 1);
      for (const mat of owned) {
        mat.opacity = a;
        if (a < 1) mat.transparent = true;
      }
    },
  };

  body.setShowHead(opts.showHead ?? true);
  return body;
}
