// Wave-frame riding camera (Route 2).
//
// The riding camera framing is computed in the wave's own frame (along the
// peel direction, across the face, world up) instead of pure world/screen
// axes: it looks ahead of the rider toward where the peel is going, keeps the
// rider, pocket and upcoming face inside an orientation-specific safe margin,
// and blends the player's look around that frame. Portrait and landscape have
// separate look-ahead, zoom and damping/safe-margin defaults; an aspect /
// orientation change is damped continuously so resizing never jumps. Follow
// uses a first-order exact exponential (no overshoot oscillation).
//
// Pure TypeScript: no DOM / Three.js (projection math only).

import { RIDE_CAMERA, type Params } from "./params.ts";
import { sampleWave, waveCrestZ, type Wave } from "./wave.ts";
import { CALM_WATERLINE_Y, standingBodyPose } from "./body-pose.ts";

/**
 * Rider eye height above the local sea surface, derived from the standing
 * skeleton eye anchor plus the floating board's calm waterline offset
 * (CALM_WATERLINE_Y). No independent eye constant: the wave-frame key points
 * below (pocket / upcoming / arm / exit) sit on the real water surface
 * relative to the eye the camera actually has.
 */
export const RIDER_EYE_ABOVE_SURF = standingBodyPose(false, 0).eye.y - CALM_WATERLINE_Y;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type RideCameraOrientation = "landscape" | "portrait";

export interface RideCameraInput {
  /** Frame delta (s); 0 freezes damping. */
  dt: number;
  /** Wave simulation time. */
  t: number;
  /** Viewport aspect ratio (width / height). */
  aspect: number;
  /** Rider eye position in world space and board heading. */
  rider: { x: number; y: number; z: number; yaw: number };
  wave: Wave | null;
  params: Params;
  /** Current player look yaw/pitch (down positive) for blending. */
  gazeYaw?: number | undefined;
  gazePitch?: number | undefined;
  /** Head-only glance yaw offset; added on top of the wave-frame aim. */
  glanceYaw?: number | undefined;
  /** Vertical look offset from the neutral riding frame (rad, + down). */
  lookPitchOffset?: number | undefined;
  /** Optional current ride zone / peel state for framing bias. */
  zone?: "pocket" | "shoulder" | "tail" | undefined;
  peelOffset?: number | undefined;
  kickOut?: boolean | undefined;
}

export interface RideCameraConfig {
  orientation: number; // 0 portrait .. 1 landscape
  lookAhead: number;
  zoom: number;
  damping: number;
  safeMargin: number;
  /** Designed vertical FOV for this orientation (before the aspect adaptation). */
  baseFov: number;
  /** Vertical FOV actually used (designed FOV adapted to the viewport aspect). */
  fov: number;
  /** Horizontal FOV that results from `fov` at the viewport aspect (deg). */
  hfov: number;
  /** Arm-side composition yaw offset applied to the aim (rad). */
  armOffset: number;
}

// ---------------------------------------------------------------------------
// Phone / narrow-aspect framing adaptation.
//
// A phone held in portrait is ~0.46 aspect. The riding camera is a rectilinear
// perspective camera, so the horizontal field of view follows from the vertical
// one and the aspect: at the ride's 94 deg vertical FOV a 390x844 phone only
// gets ~53 deg horizontally, against ~116 deg on a 16:9 desktop. The wave the
// rider is on (the wall / shoulder just ahead down the line) therefore sits at
// the very edge of the portrait frame and reads as invisible, and the wave's
// exit runs off the side.
//
// Two coupled, aspect-driven adaptations fix that without touching the wide
// aspect framing:
//
//   1. the vertical FOV is DERIVED from the aspect so the horizontal FOV
//      reaches a sensible floor. The vertical FOV is clamped, so the
//      projection stays rectilinear instead of fisheyed;
//   2. a composition yaw offset turns the aim toward the wave-arm side. It
//      is scaled smoothly by the aspect (largest in portrait, ~0 in wide
//      landscape / desktop), so the wide-aspect composition is preserved.
//
// Both are continuous functions of the aspect, so an orientation change eases
// through the same damped follow the camera already uses for yaw/pitch/fov.
// ---------------------------------------------------------------------------

export const RIDE_CAMERA_FRAME = {
  /** Floor for the horizontal FOV (deg) the riding frame keeps in narrow aspects. */
  minHFOV: 68,
  /** Ceiling for the vertical FOV (deg): the projection stays rectilinear. */
  maxVFOV: 112,
  /** Aspect (w/h) where the arm-side composition offset is at full strength. */
  narrowAspect: 0.55,
  /** Aspect (w/h) where the arm-side composition offset has tapered out. */
  wideAspect: 1.45,
  /** Full-strength arm-side composition offset (rad, ~12 deg). */
  maxArmOffset: 0.21,
  /** Lead (m) down the wave line to the wave-arm anchor (the wall ahead). */
  armLead: 6,
  /** Lead (m) down the wave line to the wave-exit anchor (the wave's run-out). */
  exitLead: 22,
} as const;

/** Horizontal field of view (deg) of a rectilinear camera with this vertical FOV. */
export function hfovForFov(fovDeg: number, aspect: number): number {
  const tanV = Math.tan((fovDeg * Math.PI) / 360);
  return (2 * Math.atan(tanV * Math.max(0.2, aspect)) * 180) / Math.PI;
}

/** Vertical field of view (deg) needed for a given horizontal field of view. */
export function fovForHfov(hfovDeg: number, aspect: number): number {
  const tanH = Math.tan((hfovDeg * Math.PI) / 360);
  return (2 * Math.atan(tanH / Math.max(0.2, aspect)) * 180) / Math.PI;
}

/**
 * Vertical FOV for the ride at this aspect: the designed FOV, widened (never
 * narrowed) until the horizontal FOV reaches the floor, clamped so the
 * projection never turns into a fisheye.
 */
export function adaptedRideFov(baseFov: number, aspect: number): number {
  const needed = fovForHfov(RIDE_CAMERA_FRAME.minHFOV, Math.max(0.2, aspect));
  const widened = Math.min(needed, RIDE_CAMERA_FRAME.maxVFOV);
  return clamp(Math.max(baseFov, widened), baseFov, RIDE_CAMERA_FRAME.maxVFOV);
}

/**
 * Composition yaw offset toward the wave-arm side (rad). Full strength in
 * portrait, tapering smoothly to 0 across the wide aspects so the wide-aspect
 * composition is left alone.
 */
export function armYawOffset(aspect: number): number {
  const t = smoothstep(
    RIDE_CAMERA_FRAME.narrowAspect,
    RIDE_CAMERA_FRAME.wideAspect,
    Math.max(0.05, aspect),
  );
  return RIDE_CAMERA_FRAME.maxArmOffset * (1 - t);
}

export interface RideCameraKeyPoints {
  rider: Vec3;
  pocket: Vec3;
  upcoming: Vec3;
  focus: Vec3;
  /**
   * Wave arm: the unbroken wall / shoulder just ahead of the rider down the
   * line (the wave the rider is on). Must stay inside the frame.
   */
  arm: Vec3;
  /**
   * Exit wave: the wave's exit section further along the same line, where the
   * ride runs out. Must stay inside the frame.
   */
  exit: Vec3;
}

export interface RideCameraFrame {
  config: RideCameraConfig;
  eye: Vec3;
  lookYaw: number;
  lookPitch: number;
  fov: number;
  points: RideCameraKeyPoints;
  /** Wave-frame basis / coordinates used for framing (diagnostics/tests). */
  frame: {
    peelDir: number;
    frontAlong: number;
    riderAlong: number;
    peelOffset: number;
    crestZ: number;
    lookAheadAlong: number;
  };
}

export interface RideCameraState {
  orientation: number;
  lookYaw: number;
  lookPitch: number;
  fov: number;
  lookAhead: number;
  zoom: number;
  damping: number;
  safeMargin: number;
  /** Last ideal target (for diagnostics/damping tests). */
  targetYaw: number;
  targetPitch: number;
  targetFov: number;
  lastT: number;
}

export interface CameraProjectionPose {
  position: Vec3;
  yaw: number;
  /** Down-positive pitch (same convention as the scene look direction). */
  pitch: number;
  fov: number;
  aspect: number;
}

export interface NdcPoint {
  x: number;
  y: number;
  depth: number;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function wrapAngle(a: number): number {
  let w = a % (Math.PI * 2);
  if (w > Math.PI) w -= Math.PI * 2;
  if (w < -Math.PI) w += Math.PI * 2;
  return w;
}

function lerpAngle(a: number, b: number, t: number): number {
  return a + wrapAngle(b - a) * t;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < 1e-9) return { x: 0, y: 0, z: 1 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

/** Camera forward/right/up basis; pitch positive looks down. */
export function cameraBasis(yaw: number, pitch: number): { forward: Vec3; right: Vec3; up: Vec3 } {
  const cp = Math.cos(pitch);
  const forward = { x: Math.sin(yaw) * cp, y: -Math.sin(pitch), z: -Math.cos(yaw) * cp };
  const right = normalize(cross(forward, { x: 0, y: 1, z: 0 }));
  const up = normalize(cross(right, forward));
  return { forward, right, up };
}

/** Project a world point to NDC (-1..1) for a camera pose. */
export function projectPoint(point: Vec3, pose: CameraProjectionPose): NdcPoint | null {
  const { forward, right, up } = cameraBasis(pose.yaw, pose.pitch);
  const dx = point.x - pose.position.x;
  const dy = point.y - pose.position.y;
  const dz = point.z - pose.position.z;
  const zc = dx * forward.x + dy * forward.y + dz * forward.z;
  if (zc <= 0.05) return null;
  const xc = dx * right.x + dy * right.y + dz * right.z;
  const yc = dx * up.x + dy * up.y + dz * up.z;
  const tanV = Math.tan((pose.fov * Math.PI) / 360);
  const tanH = tanV * Math.max(0.2, pose.aspect);
  return { x: xc / zc / tanH, y: yc / zc / tanV, depth: zc };
}

/** Orientation blend: 0 portrait, 1 landscape, continuous around square. */
export function aspectToOrientation(aspect: number): number {
  return smoothstep(0.82, 1.18, Math.max(0.05, aspect));
}

export function rideCameraConfig(
  params: Params,
  orientation: number,
  aspect = 1,
): RideCameraConfig {
  const o = clamp(orientation, 0, 1);
  const lookAhead = lerp(params.camLookAheadPortrait, params.camLookAheadLandscape, o);
  const zoom = Math.max(0.5, lerp(params.camZoomPortrait, params.camZoomLandscape, o));
  const damping = Math.max(0.03, lerp(params.camDampingPortrait, params.camDampingLandscape, o));
  const safeMargin = clamp(lerp(params.camSafeMarginPortrait, params.camSafeMarginLandscape, o), 0.4, 0.98);
  const baseFov = lerp(RIDE_CAMERA.fovPortrait, RIDE_CAMERA.fovLandscape, o);
  const fov = clamp(adaptedRideFov(baseFov / zoom, aspect), 30, RIDE_CAMERA_FRAME.maxVFOV);
  return {
    orientation: o,
    lookAhead,
    zoom,
    damping,
    safeMargin,
    baseFov,
    fov,
    hfov: hfovForFov(fov, aspect),
    armOffset: armYawOffset(aspect),
  };
}

function directionYawPitch(from: Vec3, to: Vec3): { yaw: number; pitch: number } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const yaw = Math.atan2(dx, -dz);
  const pitch = Math.atan2(-dy, Math.hypot(dx, dz));
  return { yaw, pitch };
}

function enforceSafeFrame(
  eye: Vec3,
  yawIn: number,
  pitchIn: number,
  fovIn: number,
  aspect: number,
  points: Vec3[],
  margin: number,
): { yaw: number; pitch: number; fov: number } {
  let yaw = yawIn;
  let pitch = pitchIn;
  let fov = fovIn;
  const safe = clamp(margin, 0.3, 0.96) * 0.97;
  for (let iter = 0; iter < 5; iter++) {
    let yawCorr = 0;
    let pitchCorr = 0;
    let maxViolation = 0;
    let n = 0;
    for (const p of points) {
      const proj = projectPoint(p, { position: eye, yaw, pitch, fov, aspect });
      if (!proj) {
        // Behind the camera: turn toward it strongly.
        const dir = directionYawPitch(eye, p);
        yawCorr += wrapAngle(dir.yaw - yaw) * 0.35;
        pitchCorr += (dir.pitch - pitch) * 0.35;
        maxViolation = Math.max(maxViolation, 1);
        n++;
        continue;
      }
      const ex = proj.x - clamp(proj.x, -safe, safe);
      const ey = proj.y - clamp(proj.y, -safe, safe);
      if (Math.abs(ex) > 1e-4 || Math.abs(ey) > 1e-4) {
        const fovH = 2 * Math.atan(Math.tan((fov * Math.PI) / 360) * Math.max(0.2, aspect));
        const fovV = (fov * Math.PI) / 180;
        yawCorr += ex * (fovH * 0.32);
        // NDC y positive is up; excess positive means point above safe box,
        // so look up (decrease down-positive pitch).
        pitchCorr -= ey * (fovV * 0.32);
        maxViolation = Math.max(maxViolation, Math.abs(ex), Math.abs(ey));
        n++;
      }
    }
    if (n === 0) break;
    yaw = wrapAngle(yaw + clamp(yawCorr, -0.35, 0.35));
    pitch = clamp(pitch + clamp(pitchCorr, -0.3, 0.3), -0.55, RIDE_CAMERA.ridePitchMax);
    if (iter >= 1 && maxViolation > 0.08) {
      // If opposing points cannot both fit, widen the glass a little rather
      // than clipping the rider or the wave (still bounded by zoom intent).
      fov = clamp(fov * 1.04, 40, 118);
    }
  }
  return { yaw, pitch, fov };
}

/** Stateless ideal wave-frame camera frame for the given input/orientation. */
export function computeRideCameraFrame(
  input: RideCameraInput,
  orientation?: number,
): RideCameraFrame {
  const o = orientation === undefined ? aspectToOrientation(input.aspect) : clamp(orientation, 0, 1);
  const config = rideCameraConfig(input.params, o, input.aspect);
  const eye = { x: input.rider.x, y: input.rider.y, z: input.rider.z };
  const wave = input.wave;
  const neutralPitch = RIDE_CAMERA.ridePitchNeutral;
  const lookPitchGain = RIDE_CAMERA.rideLookPitchGain;
  if (!wave) {
    const yaw = input.gazeYaw ?? input.rider.yaw;
    const pitch = clamp(neutralPitch + (input.lookPitchOffset ?? 0) * lookPitchGain, -0.5, RIDE_CAMERA.ridePitchMax);
    const ahead = 2;
    const riderPoint = {
      x: eye.x + Math.sin(input.rider.yaw) * 1.25,
      y: eye.y - 0.55,
      z: eye.z - Math.cos(input.rider.yaw) * 1.25,
    };
    const fwd = { x: Math.sin(yaw), z: -Math.cos(yaw) };
    const pocket = { x: eye.x + fwd.x * ahead, y: eye.y - 0.4, z: eye.z + fwd.z * ahead };
    const upcoming = { x: eye.x + fwd.x * (ahead + 2), y: eye.y - 0.35, z: eye.z + fwd.z * (ahead + 2) };
    return {
      config,
      eye,
      lookYaw: yaw,
      lookPitch: pitch,
      fov: config.fov,
      points: {
        rider: riderPoint,
        pocket,
        upcoming,
        focus: upcoming,
        arm: upcoming,
        exit: upcoming,
      },
      frame: {
        peelDir: 1,
        frontAlong: 0,
        riderAlong: 0,
        peelOffset: input.peelOffset ?? 0,
        crestZ: input.rider.z,
        lookAheadAlong: ahead,
      },
    };
  }

  const peelDir = wave.peelDir >= 0 ? 1 : -1;
  const L = Math.max(wave.shoulderLength, 1);
  const peelSpeed = Math.max(wave.peelSpeed, 0.05);
  const frontAlong = clamp(peelSpeed * Math.max(0, input.t - wave.breakStart), 0, L);
  const crestZ = waveCrestZ(wave, input.t);
  const riderAlong = peelDir * (input.rider.x - wave.peakX);
  const peelOffset = input.peelOffset ?? riderAlong - frontAlong;
  const faceDepth = clamp(input.rider.z - crestZ, 0.8, 5.0);
  const faceZ = crestZ + clamp(faceDepth, 1.4, 4.4);
  const lookAhead = config.lookAhead;

  // Wave-frame look direction: ahead along the peeling shoulder line (peel
  // direction combined with the face/shoreward run) rather than a pure world
  // screen axis. This points where the peel is going while keeping the
  // rider's board and the upcoming face naturally in frame.
  const shoulderLateral = 0.49;
  const shoulderShore = 0.87;
  const waveYaw = Math.atan2(peelDir * shoulderLateral, -shoulderShore);

  // Key wave-frame points: rider/board presence, the pocket just ahead of
  // the peel, and the upcoming unbroken face down the peel line.
  const riderWaveH = sampleWave(wave, input.rider.x, input.rider.z, input.t).height;
  const baseSurf = input.rider.y - RIDER_EYE_ABOVE_SURF;
  const surfY = (x: number, z: number): number =>
    baseSurf + (sampleWave(wave, x, z, input.t).height - riderWaveH);
  // Pocket anchor: on the face just ahead of the peel, kept in front of the
  // eye even when the rider is already sitting in the pocket.
  const pocketDist = Math.max(1.8, lookAhead * 0.38);
  const pocketDirX = peelDir * 0.68;
  const pocketDirZ = 0.63;
  const pocketX = input.rider.x + pocketDirX * pocketDist;
  const pocketZ = input.rider.z + pocketDirZ * pocketDist;
  // Upcoming face: further ahead along the peeling wall, angled down the
  // shoulder line so it stays in the wave frame rather than a screen axis.
  const upcomingX = input.rider.x + peelDir * 0.78 * lookAhead;
  const upcomingZ = input.rider.z + 0.63 * lookAhead;
  const riderPoint: Vec3 = {
    x: input.rider.x + Math.sin(waveYaw) * 1.25,
    y: input.rider.y - 0.55,
    z: input.rider.z - Math.cos(waveYaw) * 1.25,
  };
  const pocketPoint: Vec3 = {
    x: pocketX,
    y: surfY(pocketX, pocketZ) + 0.22 + wave.height * 0.08,
    z: pocketZ,
  };
  const upcomingPoint: Vec3 = {
    x: upcomingX,
    y: surfY(upcomingX, upcomingZ) + 0.28 + wave.height * 0.10,
    z: upcomingZ,
  };
  // --- Wave anchors -------------------------------------------------------
  // Wave arm: the unbroken wall / shoulder the rider is on, just ahead down
  // the line. On a phone in portrait this used to land on the very edge of the
  // frame (NDC x ~0.88) and read as invisible.
  const armX = input.rider.x + peelDir * 0.78 * RIDE_CAMERA_FRAME.armLead;
  const armZ = input.rider.z + 0.63 * RIDE_CAMERA_FRAME.armLead;
  const armPoint: Vec3 = {
    x: armX,
    y: surfY(armX, armZ) + 0.28 + wave.height * 0.10,
    z: armZ,
  };
  // Exit wave: the same wave further along the line, where the ride runs out
  // (the off-shoulder exit). It must stay in frame so the rider can read how
  // far the wave carries.
  const exitX = input.rider.x + peelDir * 0.52 * RIDE_CAMERA_FRAME.exitLead;
  const exitZ = input.rider.z + 0.854 * RIDE_CAMERA_FRAME.exitLead;
  const exitPoint: Vec3 = {
    x: exitX,
    y: surfY(exitX, exitZ) + 0.20 + wave.height * 0.06,
    z: exitZ,
  };
  const focus: Vec3 = {
    x: 0.20 * riderPoint.x + 0.30 * pocketPoint.x + 0.50 * upcomingPoint.x,
    y: 0.22 * riderPoint.y + 0.28 * pocketPoint.y + 0.50 * upcomingPoint.y,
    z: 0.20 * riderPoint.z + 0.30 * pocketPoint.z + 0.50 * upcomingPoint.z,
  };

  let yaw = waveYaw;
  let pitch: number = neutralPitch;
  // Blend in the player's non-glance gaze direction (body line / turn), then
  // add the head-only glance at near-full weight so looking around still
  // works while the wave frame keeps the ride centred.
  const glance = input.glanceYaw ?? 0;
  if (input.gazeYaw !== undefined) {
    const baseGaze = input.gazeYaw - glance;
    yaw = lerpAngle(yaw, baseGaze, 0.2);
  }
  yaw = wrapAngle(yaw + glance * 0.9);
  if (input.lookPitchOffset !== undefined) {
    pitch = clamp(pitch + input.lookPitchOffset * lookPitchGain, -0.45, RIDE_CAMERA.ridePitchMax);
  } else if (input.gazePitch !== undefined) {
    pitch = clamp(pitch + (input.gazePitch - 0.475) * lookPitchGain, -0.45, RIDE_CAMERA.ridePitchMax);
  }
  // A kick-out is unbinding from the peel: fall back toward the rider's own
  // gaze heading while the camera blends back to its non-riding behaviour.
  if (input.kickOut && input.gazeYaw !== undefined) {
    yaw = lerpAngle(yaw, input.gazeYaw, 0.45);
  }
  // Composition yaw offset toward the wave-arm side. The wave wall lives on
  // the peel side of the ride line, so the offset turns the aim that way; its
  // strength is a smooth function of the aspect (full in portrait, ~0 in wide
  // landscape / desktop), which leaves the wide-aspect composition alone.
  const armSign = -peelDir;
  yaw = wrapAngle(yaw + config.armOffset * armSign);

  const solved = enforceSafeFrame(
    eye,
    yaw,
    pitch,
    config.fov,
    input.aspect,
    [riderPoint, pocketPoint, upcomingPoint, armPoint, exitPoint],
    config.safeMargin,
  );
  return {
    config,
    eye,
    lookYaw: solved.yaw,
    lookPitch: solved.pitch,
    fov: solved.fov,
    points: {
      rider: riderPoint,
      pocket: pocketPoint,
      upcoming: upcomingPoint,
      focus,
      arm: armPoint,
      exit: exitPoint,
    },
    frame: {
      peelDir,
      frontAlong,
      riderAlong,
      peelOffset,
      crestZ,
      lookAheadAlong: lookAhead,
    },
  };
}

/** Create a camera state already settled on the ideal frame (no first-frame swing). */
export function createRideCameraState(input: RideCameraInput): RideCameraState {
  const orientation = aspectToOrientation(input.aspect);
  const frame = computeRideCameraFrame(input, orientation);
  return {
    orientation,
    lookYaw: frame.lookYaw,
    lookPitch: frame.lookPitch,
    fov: frame.fov,
    lookAhead: frame.config.lookAhead,
    zoom: frame.config.zoom,
    damping: frame.config.damping,
    safeMargin: frame.config.safeMargin,
    targetYaw: frame.lookYaw,
    targetPitch: frame.lookPitch,
    targetFov: frame.fov,
    lastT: input.t,
  };
}

/**
 * Advance the damped wave-frame camera state. First-order exact exponential
 * tracking (no overshoot) with orientation/aspect damped separately so a
 * rotation or resize eases to the new portrait/landscape framing.
 */
export function stepRideCamera(
  prev: RideCameraState | null,
  input: RideCameraInput,
): RideCameraState {
  if (!prev) return createRideCameraState(input);
  const dt = Math.max(0, input.dt);
  const orientationTarget = aspectToOrientation(input.aspect);
  const orientation =
    dt > 0
      ? prev.orientation + (orientationTarget - prev.orientation) * (1 - Math.exp(-dt / 0.3))
      : prev.orientation;
  const frame = computeRideCameraFrame(input, orientation);
  const damping = frame.config.damping;
  const alpha = dt > 0 ? 1 - Math.exp(-dt / damping) : 0;
  const orientationAlpha = dt > 0 ? 1 - Math.exp(-dt / Math.max(0.12, damping * 0.9)) : 0;
  return {
    orientation,
    lookYaw: wrapAngle(prev.lookYaw + wrapAngle(frame.lookYaw - prev.lookYaw) * alpha),
    lookPitch: prev.lookPitch + (frame.lookPitch - prev.lookPitch) * alpha,
    fov: prev.fov + (frame.fov - prev.fov) * alpha,
    lookAhead: prev.lookAhead + (frame.config.lookAhead - prev.lookAhead) * orientationAlpha,
    zoom: prev.zoom + (frame.config.zoom - prev.zoom) * orientationAlpha,
    damping: prev.damping + (frame.config.damping - prev.damping) * orientationAlpha,
    safeMargin:
      prev.safeMargin + (frame.config.safeMargin - prev.safeMargin) * orientationAlpha,
    targetYaw: frame.lookYaw,
    targetPitch: frame.lookPitch,
    targetFov: frame.fov,
    lastT: input.t,
  };
}
