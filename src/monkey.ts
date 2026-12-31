// Third-person monkey surfer (?monkey=1 prototype). A stylised flat-colour
// low-poly monkey rides the same board, physics, input and state machine as
// the first-person surfer; first-person remains the untouched default.
//
// This module owns appearance + procedural animation only. Every joint is
// driven through critically-damped exponential smoothing toward pose targets
// derived from the same movement/pose state the first-person body consumes
// (docs/movement-inertia.md: input -> target state -> movement -> animation),
// so motion inertia and easing are first-class and sit<->prone<->stand
// transitions always blend from wherever the body currently is — interruptible,
// never snapping, never a frozen mechanical clip.
//
// Refined design (Wyatt): cute first. Default idle is the screensaver pose —
// prone, flat on the board, chin near the deck, zen zoned-out (佛系放空趴平):
// arms draped over the rails, legs trailing, tail lazily swaying, gentle
// breathing. Moving/positioning is prone paddling; the seated pull-around sits
// the monkey up to grab the rails and look back at the wave; the chase lies
// back down for a hard paddle with feet kicking; the pop-up lands a goofy
// (right foot forward) half-squat athletic stance with arms out and the tail
// counter-swinging the lean; steering leans the whole body into the turn with
// head/shoulders leading. Secondary motion everywhere: ears lag, tail overlaps,
// breathing never stops.

import * as THREE from "three";

/** Movement modes surfaced by the surfer state machine (see surfer.ts). */
export type MonkeyMode =
  | "LINEUP"
  | "POSITIONING"
  | "TURNING"
  | "PADDLE"
  | "LIE_DOWN"
  | "CHASE"
  | "TAKEOFF"
  | "RIDING"
  | "PUSH_OVER"
  | "TURTLE_ROLL"
  | "WIPEOUT"
  | "SITTING"
  | "READY";

/** High-level body stance; the pose targets per stance follow the refined design. */
export type MonkeyStance = "zen" | "paddle" | "sit" | "stand";

export function monkeyStanceFor(mode: MonkeyMode): MonkeyStance {
  switch (mode) {
    case "SITTING":
    case "READY":
      return "sit";
    case "LINEUP":
      return "zen"; // default idle: 佛系放空趴平 screensaver pose
    case "TURNING":
      return "sit"; // sits up to pull the board around, looks back at the wave
    case "TAKEOFF":
    case "RIDING":
      return "stand"; // goofy half-squat ride
    default:
      // POSITIONING / PADDLE / LIE_DOWN / CHASE / PUSH_OVER / TURTLE_ROLL
      return "paddle"; // prone paddling (hard + feet kick for LIE_DOWN/CHASE)
  }
}

export interface MonkeyPoseContext {
  /** Wave/simulation clock for ambient loops (breathing, sway, blink). */
  t: number;
  /** 0..1 automatic pop-up; blends prone -> stand from the current pose. */
  popUp: number;
  /** Smoothed lean into turns, -1..1. */
  lean: number;
  /** Fore/aft weight shift, -1..1. */
  weightShift: number;
  /** Head-look yaw relative to the board heading (rad, wrapped). */
  gazeRel: number;
  /** Smoothed yaw rate (rad/s) for shoulder/head lead. */
  turnRate: number;
  /** Actual forward speed (m/s). */
  speed: number;
  /** Smoothed movement effort 0..1.5. */
  effort: number;
  /** 0..1 kick-start activity (lie-down feet splash). */
  kick: number;
  /** Continuous stroke phase from the movement layer (never a fixed clip). */
  strokePhase: number;
}

/** Every damped animation channel of the rig, all finite and bounded. */
export interface PoseChannels {
  pelvisY: number;
  pelvisZ: number;
  pelvisYaw: number;
  pelvisRoll: number;
  torsoPitch: number;
  torsoYaw: number;
  torsoRoll: number;
  neckPitch: number;
  neckYaw: number;
  neckRoll: number;
  shLx: number;
  shLz: number;
  elL: number;
  shRx: number;
  shRz: number;
  elR: number;
  legLx: number;
  legLz: number;
  legRx: number;
  legRz: number;
  hipLx: number;
  hipLz: number;
  knL: number;
  anL: number;
  hipRx: number;
  hipRz: number;
  knR: number;
  anR: number;
  eyeOpen: number;
  tailCurl: number;
  tailLift: number;
  tailSway: number;
}

const clamp = (x: number, lo: number, hi: number): number =>
  x < lo ? lo : x > hi ? hi : x;
const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
const smooth = (k: number): number => k * k * (3 - 2 * k);

function wrapAngle(a: number): number {
  const w = a % (Math.PI * 2);
  return w > Math.PI ? w - Math.PI * 2 : w < -Math.PI ? w + Math.PI * 2 : w;
}

// Board-local rig space: forward is -z, +x is right, y up from the deck.
const PRONE_PELVIS_Y = 0.05;
const PRONE_PELVIS_Z = 0.3;
const PRONE_TORSO_PITCH = -1.4;
const STAND_PELVIS_Y = 0.36;
const STAND_PELVIS_Z = 0.08;
const STAND_TORSO_PITCH = -0.06;

/**
 * Pose targets per the refined monkey design. Pure + deterministic so tests
 * can assert the mapping directly. Ambient secondary motion (breathing, lazy
 * tail sway, occasional blink) is folded in here; joint smoothing happens in
 * the rig, so targets may wobble but joints never snap.
 */
export function monkeyPoseTargets(
  mode: MonkeyMode,
  ctx: MonkeyPoseContext,
): PoseChannels {
  const t = ctx.t;
  const breathe = Math.sin(t * 0.9);
  const gazeRel = clamp(wrapAngle(ctx.gazeRel), -1.3, 1.3);
  // Occasional blink only while awake (zen keeps drowsy closed eyes).
  const blink = t % 4.3 < 0.13 ? 0.06 : 1;

  if (monkeyStanceFor(mode) === "sit") {
    // Seated pull-around: sits upright on the tail, gripping the rails,
    // torso and head leaning into the pull, eyes locked on the wave.
    const pull = clamp(Math.abs(ctx.turnRate) / 1.2, 0, 1);
    return {
      pelvisY: 0.06 + breathe * 0.004,
      pelvisZ: 0.44,
      pelvisYaw: clamp(ctx.turnRate * 0.25, -0.35, 0.35),
      pelvisRoll: ctx.lean * 0.2,
      torsoPitch: -0.1 - pull * 0.14 + breathe * 0.015,
      torsoYaw: clamp(ctx.turnRate * 0.4, -0.5, 0.5),
      torsoRoll: ctx.lean * 0.25,
      neckPitch: 0.12,
      neckYaw: gazeRel,
      neckRoll: -0.08,
      shLx: -0.85 - pull * 0.25,
      shLz: -0.5,
      elL: 0.55,
      shRx: -0.85 - pull * 0.25,
      shRz: 0.5,
      elR: 0.55,
      legLx: -0.12,
      legLz: 0.04,
      legRx: 0.12,
      legRz: 0.04,
      hipLx: -0.32,
      hipLz: -0.85,
      knL: 0.75 + Math.sin(t * 0.6) * 0.04,
      anL: 0.25,
      hipRx: -0.32,
      hipRz: 0.85,
      knR: 0.75 + Math.sin(t * 0.6 + 1.1) * 0.04,
      anR: 0.25,
      eyeOpen: 1 * blink,
      tailCurl: 0.4,
      tailLift: 0.35,
      tailSway: 0.15,
    };
  }

  if (monkeyStanceFor(mode) === "stand") {
    // Pop-up -> goofy (right foot forward) half-squat ride. The prone->stand
    // blend uses popUp itself, so the takeoff rises from wherever the body is;
    // the whole body leans into steering, head/shoulders lead, tail counters.
    const popB = smooth(clamp(ctx.popUp, 0, 1));
    const steer = clamp(ctx.turnRate * 0.35, -0.5, 0.5);
    const kickKick = Math.sin(t * 0.8);
    return {
      pelvisY: lerp(PRONE_PELVIS_Y, STAND_PELVIS_Y, popB) + ctx.weightShift * 0.02,
      pelvisZ: lerp(PRONE_PELVIS_Z, STAND_PELVIS_Z, popB) - ctx.weightShift * 0.05,
      pelvisYaw: 0.32 * popB,
      pelvisRoll: ctx.lean * 0.18 * popB,
      torsoPitch: lerp(PRONE_TORSO_PITCH, STAND_TORSO_PITCH, popB) + breathe * 0.012,
      torsoYaw: (0.1 + clamp(ctx.turnRate * 0.3, -0.4, 0.4)) * popB,
      torsoRoll: ctx.lean * 0.3 * popB,
      neckPitch: lerp(1.3, 0.1, popB) + Math.sin(t * 0.6) * 0.08 * popB,
      neckYaw: gazeRel * lerp(0.2, 0.85, popB),
      neckRoll: -ctx.lean * 0.1 * popB,
      shLx: lerp(-0.28, -0.15 + steer, popB),
      shLz: lerp(-0.66, -1.02 - ctx.lean * 0.28, popB),
      elL: lerp(0.38, 0.32, popB),
      shRx: lerp(-0.28, -0.15 - steer, popB),
      shRz: lerp(0.66, 1.02 - ctx.lean * 0.28, popB),
      elR: lerp(0.38, 0.32, popB),
      legLx: lerp(-0.095, -0.11, popB),
      legLz: lerp(0.13, 0.16, popB),
      legRx: lerp(0.095, 0.11, popB),
      legRz: lerp(0.13, -0.24, popB), // right foot forward = goofy
      hipLx: lerp(-1.42, 0.42, popB) + kickKick * 0.03 * popB,
      hipLz: lerp(-0.14, -0.1, popB),
      knL: lerp(0.3, -0.85, popB) + Math.sin(t * 0.8 + 1.0) * 0.04 * popB,
      anL: lerp(0.18, 0.45, popB),
      hipRx: lerp(-1.42, 0.45, popB) + Math.sin(t * 0.8 + 0.9) * 0.03 * popB,
      hipRz: lerp(0.14, 0.08, popB),
      knR: lerp(0.3, -0.9, popB) + Math.sin(t * 0.8 + 2.0) * 0.04 * popB,
      anR: lerp(0.18, 0.48, popB),
      eyeOpen: 1 * blink,
      tailCurl: lerp(0.35, -0.4, popB) - ctx.lean * 0.3,
      tailLift: lerp(0.2, 0.75, popB),
      tailSway: 0.2,
    };
  }

  if (monkeyStanceFor(mode) === "zen") {
    // Default idle: prone flat, chin near the deck, 佛系放空 — screensaver.
    // Arms drape relaxed over the rails, legs trail, tail sways lazily,
    // breathing bobs everything gently. Nothing freezes; it just idles slow.
    return {
      pelvisY: PRONE_PELVIS_Y + breathe * 0.006,
      pelvisZ: PRONE_PELVIS_Z,
      pelvisYaw: 0,
      pelvisRoll: 0,
      torsoPitch: PRONE_TORSO_PITCH + breathe * 0.022,
      torsoYaw: Math.sin(t * 0.17) * 0.06,
      torsoRoll: 0.04,
      neckPitch: 1.12 + breathe * 0.03,
      neckYaw: Math.sin(t * 0.21 + 1.2) * 0.22,
      neckRoll: 0.16,
      shLx: -0.28 + Math.sin(t * 0.5) * 0.06,
      shLz: -0.66,
      elL: 0.38,
      shRx: -0.28 + Math.sin(t * 0.5 + 2.1) * 0.06,
      shRz: 0.66,
      elR: 0.38,
      legLx: -0.095,
      legLz: 0.13,
      legRx: 0.095,
      legRz: 0.13,
      hipLx: -1.42 + Math.sin(t * 0.43 + 1.0) * 0.07,
      hipLz: -0.14,
      knL: 0.3 + Math.sin(t * 0.47 + 0.5) * 0.12,
      anL: 0.18,
      hipRx: -1.42 + Math.sin(t * 0.43 + 2.4) * 0.07,
      hipRz: 0.14,
      knR: 0.3 + Math.sin(t * 0.47 + 2.0) * 0.12,
      anR: 0.18,
      eyeOpen: 0.08,
      tailCurl: 0.35,
      tailLift: 0.15,
      tailSway: 0.3,
    };
  }

  // Prone paddling — moving/positioning, chase, paddle-back, wave encounters.
  const amp = clamp(ctx.effort / 0.9, 0.22, 1.12);
  const u = ctx.strokePhase * Math.PI * 2;
  const sL = Math.sin(u);
  const sR = Math.sin(u + Math.PI);
  const c: PoseChannels = {
    pelvisY: PRONE_PELVIS_Y + breathe * 0.004,
    pelvisZ: PRONE_PELVIS_Z,
    pelvisYaw: 0,
    pelvisRoll: ctx.lean * 0.15,
    torsoPitch: -1.32 - amp * 0.04 + breathe * 0.015,
    torsoYaw: gazeRel * 0.2,
    torsoRoll: ctx.lean * 0.15,
    neckPitch: 1.48,
    neckYaw: gazeRel * 0.85,
    neckRoll: 0,
    shLx: 0.15 + 0.85 * sL * amp,
    shLz: -0.22,
    elL: 0.4 + 0.28 * (0.5 + 0.5 * Math.cos(u)) * amp,
    shRx: 0.15 + 0.85 * sR * amp,
    shRz: 0.22,
    elR: 0.4 + 0.28 * (0.5 - 0.5 * Math.cos(u)) * amp,
    legLx: -0.095,
    legLz: 0.13,
    legRx: 0.095,
    legRz: 0.13,
    hipLx: -1.47 + 0.1 * sL * amp,
    hipLz: -0.12,
    knL: 0.25 + 0.18 * Math.sin(u + 0.8) * amp,
    anL: 0.15,
    hipRx: -1.47 + 0.1 * sR * amp,
    hipRz: 0.12,
    knR: 0.25 + 0.18 * Math.sin(u + 0.8 + Math.PI) * amp,
    anR: 0.15,
    eyeOpen: 1 * blink,
    tailCurl: 0.3,
    tailLift: 0.2,
    tailSway: 0.12,
  };

  if (mode === "LIE_DOWN" || mode === "CHASE") {
    // Chasing: lies back down, chest on the deck, hard paddle + feet kick.
    // LIE_DOWN keeps the eyes down on the deck for the feet splash; CHASE
    // lifts the head and looks back over the shoulder at the incoming wave.
    const k = Math.max(ctx.kick, clamp(ctx.effort * 0.45, 0, 0.9));
    const w = t * 13.0;
    c.torsoPitch = -1.38 + breathe * 0.01;
    c.knL = 0.18 + 0.62 * k * Math.sin(w);
    c.knR = 0.18 + 0.62 * k * Math.sin(w + Math.PI);
    c.hipLx = -1.47 + 0.08 * Math.sin(w);
    c.hipRx = -1.47 - 0.08 * Math.sin(w);
    c.anL = 0.15 + 0.25 * k * Math.sin(w + 0.4);
    c.anR = 0.15 + 0.25 * k * Math.sin(w + Math.PI + 0.4);
    c.neckRoll = 0.1 * Math.sin(w);
    if (mode === "CHASE") {
      c.neckPitch = 1.5;
      c.neckYaw = gazeRel;
      c.torsoYaw = gazeRel * 0.3;
    } else {
      c.neckPitch = 1.25;
      c.neckYaw = 0;
    }
    c.tailSway = 0.22;
  }
  return c;
}

// Per-channel smoothing time constants: quick limbs, slightly slower torso,
// slowest pelvis translations — secondary motion trails the primary pose.
const CHANNEL_TAU: Record<keyof PoseChannels, number> = {
  pelvisY: 0.3,
  pelvisZ: 0.3,
  pelvisYaw: 0.26,
  pelvisRoll: 0.24,
  torsoPitch: 0.22,
  torsoYaw: 0.18,
  torsoRoll: 0.2,
  neckPitch: 0.13,
  neckYaw: 0.12,
  neckRoll: 0.14,
  shLx: 0.14,
  shLz: 0.16,
  elL: 0.14,
  shRx: 0.14,
  shRz: 0.16,
  elR: 0.14,
  legLx: 0.3,
  legLz: 0.3,
  legRx: 0.3,
  legRz: 0.3,
  hipLx: 0.15,
  hipLz: 0.16,
  knL: 0.12,
  anL: 0.14,
  hipRx: 0.15,
  hipRz: 0.16,
  knR: 0.12,
  anR: 0.14,
  eyeOpen: 0.12,
  tailCurl: 0.25,
  tailLift: 0.25,
  tailSway: 0.22,
};

const POSE_KEYS = Object.keys(CHANNEL_TAU) as (keyof PoseChannels)[];

const FUR_COLOR = 0x96633f;
const CREAM_COLOR = 0xf3ddc0;
const OUTLINE_COLOR = 0x14262e;
const EYE_COLOR = 0x1d262e;

export interface MonkeyStepInput {
  mode: MonkeyMode;
  t: number;
  /** Sim dt for damping; 0 freezes the pose (review stills). */
  dt: number;
  yaw: number;
  gazeYaw: number;
  lean: number;
  weightShift: number;
  turnRate: number;
  speed: number;
  effort: number;
  kick: number;
  popUp: number;
  strokePhase: number;
}

export interface MonkeyRig {
  root: THREE.Group;
  /** Head joint (for tests / focus points). */
  head: THREE.Group;
  /** World-space foot positions, refreshed each step (kick splash slots). */
  footWorld: [THREE.Vector3, THREE.Vector3];
  step(input: MonkeyStepInput): void;
}

export function createMonkeyRig(): MonkeyRig {
  // Same 3-band flat cel ramp the scene uses: flat colour house style.
  const toonRamp = new THREE.DataTexture(
    new Uint8Array([115, 190, 255]),
    3,
    1,
    THREE.RedFormat,
  );
  toonRamp.minFilter = THREE.NearestFilter;
  toonRamp.magFilter = THREE.NearestFilter;
  toonRamp.generateMipmaps = false;
  toonRamp.needsUpdate = true;
  const furMat = new THREE.MeshToonMaterial({ color: FUR_COLOR, gradientMap: toonRamp });
  const creamMat = new THREE.MeshToonMaterial({ color: CREAM_COLOR, gradientMap: toonRamp });
  const eyeMat = new THREE.MeshBasicMaterial({ color: EYE_COLOR });
  const glintMat = new THREE.MeshBasicMaterial({ color: 0xf6f3ea });
  const outlineMat = new THREE.MeshBasicMaterial({ color: OUTLINE_COLOR, side: THREE.BackSide });

  const outlineOf = (geo: THREE.BufferGeometry, scale: number): THREE.Mesh => {
    const o = new THREE.Mesh(geo, outlineMat);
    o.scale.setScalar(scale);
    return o;
  };
  const part = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    outlineScale: number,
  ): THREE.Mesh => {
    const m = new THREE.Mesh(geo, mat);
    if (outlineScale > 0) m.add(outlineOf(geo, outlineScale));
    m.frustumCulled = false;
    return m;
  };

  const root = new THREE.Group();
  root.position.y = 0.105; // deck level

  const pelvis = new THREE.Group();
  root.add(pelvis);

  const torso = new THREE.Group();
  torso.position.set(0, 0.05, 0.02);
  pelvis.add(torso);
  const chest = part(new THREE.CapsuleGeometry(0.13, 0.2, 6, 14), furMat, 1.09);
  chest.position.set(0, 0.14, 0);
  chest.scale.set(1.12, 1, 0.8);
  torso.add(chest);
  const belly = part(new THREE.SphereGeometry(0.085, 12, 10), creamMat, 0);
  belly.position.set(0, 0.12, -0.09);
  belly.scale.set(1.05, 1.25, 0.5);
  torso.add(belly);

  const neck = new THREE.Group();
  neck.position.set(0, 0.34, 0);
  torso.add(neck);
  const head = new THREE.Group();
  head.position.set(0, 0.085, 0);
  neck.add(head);
  const skull = part(new THREE.SphereGeometry(0.155, 16, 14), furMat, 1.08);
  head.add(skull);
  const face = part(new THREE.SphereGeometry(0.115, 14, 12), creamMat, 0);
  face.position.set(0, -0.005, -0.08);
  face.scale.set(1.02, 0.88, 0.72);
  head.add(face);
  const muzzle = part(new THREE.SphereGeometry(0.07, 12, 10), creamMat, 1.1);
  muzzle.position.set(0, -0.055, -0.125);
  muzzle.scale.set(1.0, 0.78, 0.8);
  head.add(muzzle);
  // Round ears: fur disc + cream inner, lagging flick added in step().
  const earGeo = new THREE.SphereGeometry(0.062, 12, 10);
  const innerEarGeo = new THREE.SphereGeometry(0.036, 10, 8);
  const ears: THREE.Group[] = [];
  for (const side of [-1, 1] as const) {
    const ear = new THREE.Group();
    ear.position.set(side * 0.148, 0.055, 0.01);
    const outer = part(earGeo, furMat, 1.12);
    outer.scale.set(1, 1, 0.55);
    const inner = part(innerEarGeo, creamMat, 0);
    inner.position.set(0, 0, -0.028);
    inner.scale.set(0.62, 0.62, 0.3);
    ear.add(outer, inner);
    head.add(ear);
    ears.push(ear);
  }
  const eyeGeo = new THREE.SphereGeometry(0.021, 10, 8);
  const glintGeo = new THREE.SphereGeometry(0.007, 6, 6);
  const eyes: THREE.Mesh[] = [];
  for (const side of [-1, 1] as const) {
    const eye = part(eyeGeo, eyeMat, 0);
    eye.position.set(side * 0.058, 0.028, -0.138);
    const glint = part(glintGeo, glintMat, 0);
    glint.position.set(0.006, 0.008, -0.016);
    eye.add(glint);
    head.add(eye);
    eyes.push(eye);
  }

  const buildArm = (side: -1 | 1): { shoulder: THREE.Group; elbow: THREE.Group } => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.155, 0.27, 0);
    torso.add(shoulder);
    const upper = part(new THREE.CapsuleGeometry(0.043, 0.17, 5, 10), furMat, 1.1);
    upper.position.y = -0.115;
    shoulder.add(upper);
    const elbow = new THREE.Group();
    elbow.position.set(0, -0.23, 0);
    shoulder.add(elbow);
    const fore = part(new THREE.CapsuleGeometry(0.038, 0.15, 5, 10), furMat, 1.1);
    fore.position.y = -0.1;
    elbow.add(fore);
    const hand = part(new THREE.SphereGeometry(0.05, 10, 8), creamMat, 1.12);
    hand.position.y = -0.225;
    hand.scale.set(0.9, 1.05, 1.15);
    elbow.add(hand);
    return { shoulder, elbow };
  };
  const armL = buildArm(-1);
  const armR = buildArm(1);

  const buildLeg = (side: -1 | 1): { hip: THREE.Group; knee: THREE.Group; ankle: THREE.Group } => {
    const hip = new THREE.Group();
    pelvis.add(hip);
    const thigh = part(new THREE.CapsuleGeometry(0.052, 0.15, 5, 10), furMat, 1.1);
    thigh.position.y = -0.105;
    hip.add(thigh);
    const knee = new THREE.Group();
    knee.position.set(0, -0.22, 0);
    hip.add(knee);
    const shin = part(new THREE.CapsuleGeometry(0.044, 0.13, 5, 10), furMat, 1.1);
    shin.position.y = -0.09;
    knee.add(shin);
    const ankle = new THREE.Group();
    ankle.position.set(0, -0.19, 0);
    knee.add(ankle);
    const foot = part(new THREE.SphereGeometry(0.05, 10, 8), creamMat, 1.12);
    foot.position.set(0, -0.015, -0.045);
    foot.scale.set(0.85, 0.55, 1.35);
    ankle.add(foot);
    void side;
    return { hip, knee, ankle };
  };
  const legL = buildLeg(-1);
  const legR = buildLeg(1);

  // Long tail: 7 tapered segments chaining backward from the pelvis; each
  // joint carries lift, curl and a phase-delayed sway for overlap.
  const tailBase = new THREE.Group();
  tailBase.position.set(0, 0.03, 0.09);
  pelvis.add(tailBase);
  const tailJoints: THREE.Group[] = [];
  let tailParent: THREE.Group = tailBase;
  for (let i = 0; i < 7; i++) {
    const j = new THREE.Group();
    j.position.z = i === 0 ? 0 : 0.075;
    tailParent.add(j);
    const r = 0.034 - i * 0.0036;
    const seg = part(new THREE.SphereGeometry(r, 8, 8), furMat, 1.14);
    seg.scale.set(1, 1, 1.6);
    seg.position.z = 0.038;
    j.add(seg);
    tailJoints.push(j);
    tailParent = j;
  }

  // Start from the zen-prone targets so the very first frame is already
  // settled (no initial lurch when the prototype loads).
  const cur: PoseChannels = monkeyPoseTargets("LINEUP", {
    t: 0,
    popUp: 0,
    lean: 0,
    weightShift: 0,
    gazeRel: 0,
    turnRate: 0,
    speed: 0,
    effort: 0,
    kick: 0,
    strokePhase: 0.12,
  });

  const footWorld: [THREE.Vector3, THREE.Vector3] = [
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];

  const damp = (curV: number, target: number, tau: number, dt: number): number =>
    dt <= 0 ? curV : curV + (target - curV) * (1 - Math.exp(-dt / tau));

  function step(input: MonkeyStepInput): void {
    const targets = monkeyPoseTargets(input.mode, {
      t: input.t,
      popUp: input.popUp,
      lean: input.lean,
      weightShift: input.weightShift,
      gazeRel: input.gazeYaw - input.yaw,
      turnRate: input.turnRate,
      speed: input.speed,
      effort: input.effort,
      kick: input.kick,
      strokePhase: input.strokePhase,
    });
    const dt = Math.max(0, input.dt);
    for (const key of POSE_KEYS) {
      cur[key] = damp(cur[key], targets[key], CHANNEL_TAU[key], dt);
    }

    pelvis.position.set(0, cur.pelvisY, cur.pelvisZ);
    pelvis.rotation.set(0, cur.pelvisYaw, cur.pelvisRoll);
    torso.rotation.set(cur.torsoPitch, cur.torsoYaw, cur.torsoRoll);
    neck.rotation.set(cur.neckPitch, cur.neckYaw, cur.neckRoll);

    armL.shoulder.rotation.set(cur.shLx, 0, cur.shLz);
    armL.elbow.rotation.x = cur.elL;
    armR.shoulder.rotation.set(cur.shRx, 0, cur.shRz);
    armR.elbow.rotation.x = cur.elR;

    legL.hip.position.set(cur.legLx, 0.02, cur.legLz);
    legL.hip.rotation.set(cur.hipLx, 0, cur.hipLz);
    legL.knee.rotation.x = cur.knL;
    legL.ankle.rotation.x = cur.anL;
    legR.hip.position.set(cur.legRx, 0.02, cur.legRz);
    legR.hip.rotation.set(cur.hipRx, 0, cur.hipRz);
    legR.knee.rotation.x = cur.knR;
    legR.ankle.rotation.x = cur.anR;

    // Eyes: drowsy slits in zen, open with blinks elsewhere; glint rides along.
    const eyeScale = 0.14 + 0.86 * clamp(cur.eyeOpen, 0, 1);
    eyes[0]!.scale.y = eyeScale;
    eyes[1]!.scale.y = eyeScale;

    // Ears: tiny lagged flick driven by head yaw rate — secondary motion.
    const earLag = clamp(cur.neckYaw * 0.35, -0.2, 0.2);
    ears[0]!.rotation.z = earLag + Math.sin(input.t * 0.9) * 0.03;
    ears[1]!.rotation.z = earLag - Math.sin(input.t * 0.9 + 0.7) * 0.03;

    // Tail: phase-delayed sway per segment (overlap), lift and lean counter.
    for (let i = 0; i < tailJoints.length; i++) {
      const j = tailJoints[i]!;
      j.rotation.x = -cur.tailLift * (1 - i * 0.09);
      j.rotation.y =
        cur.tailCurl * 0.3 +
        Math.sin(input.t * 1.15 - i * 0.65) * cur.tailSway * (0.5 + 0.5 * (i / 6));
    }

    root.updateMatrixWorld(true);
    legL.ankle.getWorldPosition(footWorld[0]!);
    legR.ankle.getWorldPosition(footWorld[1]!);
  }

  return { root, head, footWorld, step };
}
