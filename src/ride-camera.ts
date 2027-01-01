// Wave-frame riding camera (Route 2).
//
// The riding camera framing is computed in the wave's own frame (along the
// peel direction, across the face, world up) instead of pure world/screen
// axes: it looks at the wave the rider is actually on - the face above the
// rider, the unbroken arm/shoulder down the peel line and the whitewater
// behind the breaking front - and it holds the rider's own board and legs in
// the lower third of the frame.
//
// Because the wave always sits behind and beside the rider (the ride line
// runs shoreward while the wave peels along the crest), a camera on the
// rider's eye can never hold the wave and the board at the same time. The
// wave-frame camera therefore floats ahead of the rider on the open-water
// side and looks back into the wave.
//
// Portrait and landscape have separate look-ahead, zoom and damping/safe-
// margin defaults; an aspect / orientation change is damped continuously so
// resizing never jumps. Follow uses a first-order exact exponential (no
// overshoot oscillation).
//
// Pure TypeScript: no DOM / Three.js (projection math only).

import { RIDE_CAMERA, type Params } from "./params.ts";
import { SHORE_YAW } from "./state-machine.ts";
import { sampleWave, waveCrestZ, type Wave } from "./wave.ts";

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
  /**
   * Review-only absolute look override (rad). Used by the deterministic
   * capture harness to inspect a specific framing; normal play never sets it.
   */
  reviewYaw?: number | undefined;
  reviewPitch?: number | undefined;
}

export interface RideCameraConfig {
  orientation: number; // 0 portrait .. 1 landscape
  lookAhead: number;
  zoom: number;
  damping: number;
  safeMargin: number;
  baseFov: number;
  fov: number;
  /** Lead down the unbroken wall used as the wave-frame look target (m). */
  armLead: number;
  /** Wave-frame camera stand-off ahead of the rider (m). */
  standOff: number;
  /** Wave-frame camera stand-off above the rider's eye (m). */
  standUp: number;
  /** Wave-frame camera slide toward the wave side of the rider (m). */
  standSide: number;
  /** Head-turn swing of the wave-frame aim toward the arm/shoulder (rad). */
  gazeSwing: number;
}

export interface RideCameraKeyPoints {
  /** The rider's board tip: the lower-third anchor. */
  rider: Vec3;
  /** The wave face beside the rider (the pocket point on the open face). */
  pocket: Vec3;
  /** The wave's arm/shoulder down the peel line: the look target. */
  upcoming: Vec3;
  /** The wave wall at the rider's own x (the face the rider is on). */
  waveFace: Vec3;
  /** The whitewater just behind the breaking front. */
  foam: Vec3;
  /** The rider's feet on the deck: the second lower-third anchor. */
  feet: Vec3;
  /** The rider's wave-side shoulder (the side the wave is on). */
  shoulder: Vec3;
  /** The rider's wave-side arm (shoulder down to the wave-side rail). */
  riderArm: Vec3;
  focus: Vec3;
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
    /** +1 when the wave is on the rider's right (right-hander), -1 on the left. */
    waveSide: number;
    /**
     * World x sign of the wave's unbroken arm/shoulder: the shoulder lies
     * ahead of the breaking front along the peel direction, so it shares the
     * peel sign (peelDir -1 = the arm/shoulder on the rider's right, -x).
     */
    shoulderX: number;
    frontAlong: number;
    riderAlong: number;
    peelOffset: number;
    crestZ: number;
    lookAheadAlong: number;
    /** Along-strip position of the look target (the wave's arm/shoulder). */
    armAlong: number;
    /** Peel-axis offset applied by the player's head turn (m). */
    gazePeel: number;
    /** Normalised head turn toward the wave side (-1..1). */
    gazeShoulder: number;
    /** Rider distance off the crest line (m): how far in front of the face. */
    faceDepth: number;
  };
}

export interface RideCameraState {
  orientation: number;
  lookYaw: number;
  lookPitch: number;
  fov: number;
  /** Wave-frame eye position (the stand-off camera in world space). */
  eye: Vec3;
  lookAhead: number;
  zoom: number;
  damping: number;
  safeMargin: number;
  /** Last ideal target (for diagnostics/damping tests). */
  targetYaw: number;
  /** The ideal wave frame this state was last solved from (key points). */
  lastFrame: RideCameraFrame;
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

export function rideCameraConfig(params: Params, orientation: number): RideCameraConfig {
  const o = clamp(orientation, 0, 1);
  const lookAhead = lerp(params.camLookAheadPortrait, params.camLookAheadLandscape, o);
  const zoom = Math.max(0.5, lerp(params.camZoomPortrait, params.camZoomLandscape, o));
  const damping = Math.max(0.03, lerp(params.camDampingPortrait, params.camDampingLandscape, o));
  const safeMargin = clamp(lerp(params.camSafeMarginPortrait, params.camSafeMarginLandscape, o), 0.4, 0.98);
  const baseFov = lerp(RIDE_CAMERA.fovPortrait, RIDE_CAMERA.fovLandscape, o);
  return {
    orientation: o,
    lookAhead,
    zoom,
    damping,
    safeMargin,
    baseFov,
    fov: baseFov / zoom,
    armLead: lerp(RIDE_CAMERA.armLeadPortrait, RIDE_CAMERA.armLeadLandscape, o),
    standOff: RIDE_CAMERA.standOff,
    standUp: RIDE_CAMERA.standUp,
    standSide: RIDE_CAMERA.standSide,
    gazeSwing: lerp(RIDE_CAMERA.gazeSwingPortrait, RIDE_CAMERA.gazeSwingLandscape, o),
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

/** A framing target with the NDC band it has to stay inside. */
interface FrameTarget {
  point: Vec3;
  /** Allowed NDC y band (bottom .. top); NDC y is positive up. */
  bottom: number;
  top: number;
  /** Allowed |NDC x| bound. */
  side: number;
}

/**
 * Vertical frame geometry of a point relative to a camera pose.
 *
 * With t = the point's elevation slope over the camera (dy / horizontal
 * distance) and a = its azimuth offset from the camera yaw, the exact
 * vertical NDC of the point is
 *
 *   ndc_y = (sin(pitch)*cos(a) + cos(pitch)*t)
 *           / (cos(pitch)*cos(a) - sin(pitch)*t) / tanV
 *
 * (the projection in cameraBasis/projectPoint, written out). Solving that
 * for the pitch that puts the point on a given NDC row gives the closed
 * form used by the solver: every band is then an exact interval of pitches
 * instead of a correction loop.
 */
function verticalFrame(
  eye: Vec3,
  yaw: number,
  point: Vec3,
): { t: number; cosAlpha: number } {
  const dx = point.x - eye.x;
  const dy = point.y - eye.y;
  const dz = point.z - eye.z;
  const r = Math.hypot(dx, dz);
  const alpha = wrapAngle(Math.atan2(dx, -dz) - yaw);
  return { t: dy / Math.max(1e-6, r), cosAlpha: Math.cos(alpha) };
}

/** The camera pitch that puts a point exactly on the NDC row `n`. */
function pitchForNdc(n: number, tanV: number, t: number, cosAlpha: number): number {
  return Math.atan2(n * tanV * cosAlpha - t, n * tanV * t + cosAlpha);
}

/**
 * Fit the wave-frame framing: every target stays inside its band (the wave
 * points in the upper half of the frame, the board/leg anchors in the lower
 * third) and the horizon never drops out of the upper portion.
 *
 * The vertical bands are solved as an exact pitch interval: the vertical
 * projection is monotonic in the camera pitch, so each band maps onto a
 * closed interval of pitches and the camera takes the intersection. When
 * the bands cannot hold at the current focal length (a small wave under a
 * high camera, a rider deep down the line) the glass narrows a little
 * instead of clipping the rider or the wave.
 *
 * The yaw is deliberately NOT solved: the wave-frame centre plus the head
 * turn is the aim, and the solver may only pull it a little (yawAuthority).
 * That way a head turn always survives the framing, and the glass absorbs
 * the rest.
 */
function fitWaveFrame(
  eye: Vec3,
  yawIn: number,
  pitchIn: number,
  fovIn: number,
  aspect: number,
  targets: FrameTarget[],
  margin: number,
  horizonNdcMin: number,
  yawAuthority: number,
): { yaw: number; pitch: number; fov: number } {
  let yaw = yawIn;
  let pitch = pitchIn;
  let fov = fovIn;
  const safe = clamp(margin, 0.3, 0.96) * 0.97;
  // The solver may only pull the aim this far away from the wave-frame
  // centre: a head turn has to survive the framing.
  const yawLimit = Math.max(0, yawAuthority);
  for (let iter = 0; iter < 12; iter++) {
    const tanV = Math.tan((fov * Math.PI) / 360);
    const tanH = tanV * Math.max(0.2, aspect);
    const prevPitch = pitch;
    const prevYaw = yaw;
    let yawCorr = 0;
    let sideViolation = 0;
    let pitchLo = -Infinity;
    let pitchHi = Infinity;
    // The elevation of the point that set the tightest upper bound: it
    // decides which way the glass has to move when the bands conflict.
    let hiU = 0;
    for (const t of targets) {
      const proj = projectPoint(t.point, { position: eye, yaw, pitch, fov, aspect });
      if (!proj) {
        // Behind the camera: turn toward it strongly.
        const dir = directionYawPitch(eye, t.point);
        yawCorr += wrapAngle(dir.yaw - yaw) * 0.35;
        sideViolation = 1;
        continue;
      }
      const side = Math.min(t.side, safe);
      const ex = proj.x - clamp(proj.x, -side, side);
      if (Math.abs(ex) > 1e-4) {
        // The angular excess beyond the safe margin, corrected on the aim:
        // the point sits at atan(x * tanH) from the axis and may not leave
        // atan(side * tanH).
        const angle = Math.atan(proj.x * tanH);
        const allowed = Math.atan(side * tanH);
        const excess = angle - Math.sign(angle) * allowed;
        yawCorr += excess * 0.8;
        sideViolation = Math.max(sideViolation, Math.abs(ex));
      }
      // The pitch that would put this target exactly on a band edge. The
      // vertical projection is monotonic in the pitch, so a band is a
      // closed interval of pitches.
      const { t: slope, cosAlpha } = verticalFrame(eye, yaw, t.point);
      pitchLo = Math.max(pitchLo, pitchForNdc(t.bottom, tanV, slope, cosAlpha));
      const hi = pitchForNdc(t.top, tanV, slope, cosAlpha);
      if (hi < pitchHi) {
        pitchHi = hi;
        hiU = slope;
      }
    }
    // The horizon has to stay in the upper portion of the frame.
    pitchLo = Math.max(pitchLo, Math.atan(horizonNdcMin * tanV));
    if (!Number.isFinite(pitchLo)) pitchLo = pitch;
    if (!Number.isFinite(pitchHi)) pitchHi = pitch;
    if (pitchLo > pitchHi) {
      // The bands cannot all hold at this focal length. Which way the glass
      // has to move follows from the binding constraint: a point ABOVE the
      // camera (the wave wall) comes down when the glass widens, a point
      // BELOW it (the rider's board) comes down when the glass narrows.
      // Either way the move is bounded.
      if (hiU > 0 && fov < RIDE_CAMERA.fovMax - 0.5) {
        fov = Math.min(RIDE_CAMERA.fovMax, fov * 1.06);
        continue;
      }
      if (hiU <= 0 && fov > RIDE_CAMERA.fovMin + 0.5) {
        fov = Math.max(RIDE_CAMERA.fovMin, fov * 0.94);
        continue;
      }
      // The bands cannot all hold at this focal length: the glass is
      // narrowed/widened first (see above) and the pitch falls back to the
      // tightest lower bound. The clamp keeps the camera from looking
      // straight down at the water in a degenerate frame.
      pitch = clamp(pitchLo, -0.55, 0.85);
    } else {
      pitch = clamp(pitch, pitchLo, pitchHi);
    }
    // The yaw may only be pulled this far from the wave-frame centre.
    const yawTotal = clamp(
      wrapAngle(yaw + clamp(yawCorr, -yawLimit, yawLimit) - yawIn),
      -yawLimit,
      yawLimit,
    );
    yaw = wrapAngle(yawIn + yawTotal);
    // A point is still outside the safe area after the aim was pulled: the
    // glass is too narrow for this section, so widen it instead of letting
    // the rider or the wave hang over the edge. (Both ends pressing at
    // once means the section is simply wider than the glass; one end
    // pressing means the aim cannot reach it within its authority.)
    if (sideViolation > 0.01 && fov < RIDE_CAMERA.fovMax - 0.5) {
      fov = Math.min(RIDE_CAMERA.fovMax, fov * 1.06);
      continue;
    }
    // Settled: the aim and the glass did not move and nothing is outside
    // the safe area.
    const moved =
      Math.abs(pitch - prevPitch) > 1e-6 || Math.abs(yaw - prevYaw) > 1e-6;
    if (!moved && sideViolation <= 0.02 && pitchLo <= pitchHi) break;
  }
  return { yaw, pitch, fov };
}

/** Stateless ideal wave-frame camera frame for the given input/orientation. */
export function computeRideCameraFrame(
  input: RideCameraInput,
  orientation?: number,
): RideCameraFrame {
  const o = orientation === undefined ? aspectToOrientation(input.aspect) : clamp(orientation, 0, 1);
  const config = rideCameraConfig(input.params, o);
  const rider = input.rider;
  const eyeBase = { x: rider.x, y: rider.y, z: rider.z };
  const wave = input.wave;
  const neutralPitch = 0.16;
  if (!wave) {
    // No wave under the rider: keep the plain first-person framing.
    const yaw = input.gazeYaw ?? rider.yaw;
    const pitch = clamp(neutralPitch + (input.lookPitchOffset ?? 0), -0.5, 1.2);
    const ahead = 2;
    const riderPoint = {
      x: eyeBase.x + Math.sin(rider.yaw) * 1.25,
      y: eyeBase.y - 0.55,
      z: eyeBase.z - Math.cos(rider.yaw) * 1.25,
    };
    const fwd = { x: Math.sin(yaw), z: -Math.cos(yaw) };
    const pocket = { x: eyeBase.x + fwd.x * ahead, y: eyeBase.y - 0.4, z: eyeBase.z + fwd.z * ahead };
    const upcoming = { x: eyeBase.x + fwd.x * (ahead + 2), y: eyeBase.y - 0.35, z: eyeBase.z + fwd.z * (ahead + 2) };
    return {
      config,
      eye: eyeBase,
      lookYaw: yaw,
      lookPitch: pitch,
      fov: config.fov,
      points: {
        rider: riderPoint,
        pocket,
        upcoming,
        waveFace: upcoming,
        foam: pocket,
        feet: riderPoint,
        shoulder: riderPoint,
        riderArm: riderPoint,
        focus: upcoming,
      },
      frame: {
        peelDir: 1,
        waveSide: 1,
        shoulderX: 1,
        frontAlong: 0,
        riderAlong: 0,
        peelOffset: input.peelOffset ?? 0,
        crestZ: rider.z,
        lookAheadAlong: ahead,
        armAlong: 0,
        gazePeel: 0,
        gazeShoulder: 0,
        faceDepth: 0,
      },
    };
  }

  // --- The wave frame ----------------------------------------------------
  // Coordinates: x runs along the reef, z points shoreward, y is up. Facing
  // shore (+z) the rider's right is -x, so a right-hander (peelDir -1) peels
  // toward the rider's right and its unbroken arm/shoulder lies on that same
  // side (src/riding.ts classifyRideGaze: "the shoulder lies on -peelDir").
  // The breaking front advances along the peel direction; the wall ahead of
  // it is the unbroken arm/shoulder, the broken wall behind it the
  // whitewater.
  const peelDir = wave.peelDir >= 0 ? 1 : -1;
  const waveSide = peelDir >= 0 ? -1 : 1; // == -peelDir: the wave side of the rider.
  // The unbroken arm/shoulder lies AHEAD of the breaking front along the
  // peel direction, so its world x sign is the peel sign itself: a
  // right-hander (peelDir -1) carries its arm/shoulder on the rider's right
  // (-x when the rider faces shore).
  const shoulderX = peelDir;
  const L = Math.max(wave.shoulderLength, 1);
  const peelSpeed = Math.max(wave.peelSpeed, 0.05);
  const frontAlong = clamp(peelSpeed * Math.max(0, input.t - wave.breakStart), 0, L);
  const crestZ = waveCrestZ(wave, input.t);
  const riderAlong = peelDir * (rider.x - wave.peakX);
  const peelOffset = input.peelOffset ?? riderAlong - frontAlong;
  // The signed distance from the crest line to the rider: positive = the
  // rider is on the open face (shoreward of the crest), negative = the rider
  // is in front of the wave (the wave is still coming, e.g. after a
  // kick-out). The sign decides which side the camera has to stand on.
  const signedFaceDepth = rider.z - crestZ;
  const faceDepth = clamp(signedFaceDepth, 0.8, 24);

  // The rider's surface is the datum for every wave-space point: the wave
  // height is measured relative to the water the rider is standing on.
  const riderWaveH = sampleWave(wave, rider.x, rider.z, input.t).height;
  const baseSurf = rider.y - RIDE_CAMERA.standEyeY;
  const surfY = (x: number, z: number): number =>
    baseSurf + (sampleWave(wave, x, z, input.t).height - riderWaveH);

  // --- The wave-frame stand-off ------------------------------------------
  // The wave the rider is on is behind and to the side of the rider, so a
  // camera sitting on the rider's eye can never hold the wave and the
  // rider's own board at the same time. The wave-frame camera therefore
  // floats off the rider, slides toward the wave side and looks back into
  // the wave: the board and legs anchor the lower third while the face, the
  // arm/shoulder and the whitewater fill the frame behind the rider.
  //
  // The stand-off direction is decided by the WAVE, not by the board: the
  // camera stands on the far side of the rider from the wave section it is
  // framing, so the rider always sits between the camera and the wave. That
  // keeps the composition valid in every exit: on the face the wave is
  // seaward of the rider and the camera stands shoreward; after a kick-out
  // the rider is in front of the wave and the camera stands seaward, looking
  // back at the wave they just left with their own board in the foreground.
  const standOff = config.standOff;
  const standUp = config.standUp;
  // The camera keeps a framing distance from the wave's crest line: a rider
  // high on the face sits close to the crest, and the camera then pulls back
  // onto the open water so the face, the unbroken arm and the whitewater
  // still fit the frame. A rider in front of the wave (negative depth) keeps
  // the short stand-off: there is no wall behind them to frame.
  const framingDistance = RIDE_CAMERA.waveFramingDistance;
  const standOffNow =
    signedFaceDepth > 0.5
      ? Math.max(standOff, framingDistance - faceDepth)
      : standOff;
  // The head turn leans the camera toward the wave side: looking at the
  // wave brings the rider's wave-side shoulder and trailing arm clear of
  // the body silhouette, looking the other way eases back to neutral.
  const gazeOffset = input.gazeYaw !== undefined ? wrapAngle(input.gazeYaw - SHORE_YAW) : 0;
  // riding.ts classifyRideGaze: the shoulder lies on -peelDir, so a look to
  // the rider's right (gazeOffset > 0) points at the shoulder on a
  // right-hander (peelDir -1) and at the breaking front on a left-hander.
  const toShoulder = gazeOffset * -peelDir;
  const gazeFull = Math.max(0.2, input.params.gazeYawRange);
  const gazeShoulder = clamp(toShoulder / gazeFull, -1, 1);
  const sideWeight = clamp(1 + RIDE_CAMERA.gazeSideGain * gazeShoulder, 0.3, 2.2);
  const standSide = config.standSide * sideWeight;

  // --- The rider's board and feet (the lower-third anchors) --------------
  const boardFwd = { x: Math.sin(rider.yaw), z: -Math.cos(rider.yaw) };
  const boardPoint: Vec3 = {
    x: rider.x + boardFwd.x * 0.7,
    y: baseSurf + 0.1,
    z: rider.z + boardFwd.z * 0.7,
  };
  const feetPoint: Vec3 = {
    x: rider.x + boardFwd.x * 0.2,
    y: baseSurf + 0.05,
    z: rider.z + boardFwd.z * 0.2,
  };

  // --- The look target: the wave's arm/shoulder --------------------------
  // The target is a point on the unbroken wall, a lead down the peel line
  // from the rider and always ahead of the breaking front.
  const armLead = config.armLead;
  // The arm/shoulder point is a lead down the unbroken wall from the rider
  // (the rider is always ahead of the breaking front, so this point is
  // unbroken by construction). It is a fixed wave feature: the head turn
  // rotates the aim onto it, it never drags the wave with it.
  const armAlong = Math.min(L, riderAlong + armLead);
  const targetAlong = armAlong;
  const targetX = wave.peakX + peelDir * targetAlong;
  const targetZ = crestZ + RIDE_CAMERA.armFaceBias;

  const tanV = Math.tan((config.fov * Math.PI) / 360);

  // --- Key wave points ---------------------------------------------------
  const frontX = wave.peakX + peelDir * frontAlong;
  // The wave wall right above the rider's own x: the face being ridden.
  const faceZ = crestZ + RIDE_CAMERA.armFaceBias;
  const waveFace: Vec3 = {
    x: rider.x,
    y: surfY(rider.x, faceZ) + RIDE_CAMERA.armHeightBias,
    z: faceZ,
  };
  // The arm/shoulder: the unbroken lip a lead down the peel line.
  const armPoint: Vec3 = {
    x: targetX,
    y: surfY(targetX, targetZ) + RIDE_CAMERA.armHeightBias,
    z: targetZ,
  };
  // The whitewater just behind the breaking front.
  const foamX = frontX - peelDir * RIDE_CAMERA.foamLead;
  const foamZ = crestZ + 1.3;
  const foamPoint: Vec3 = {
    x: foamX,
    y: surfY(foamX, foamZ) + 0.2,
    z: foamZ,
  };
  // The face point beside the rider (the open pocket on the wave face).
  const pocketZ = crestZ + clamp(faceDepth * 0.55, 1.5, 6.0);
  const pocketPoint: Vec3 = {
    x: rider.x,
    y: surfY(rider.x, pocketZ) + 0.2,
    z: pocketZ,
  };
  // The rider's wave-side shoulder and arm: the shoulder sits just above the
  // eye line, the hand rides the wave-side rail, so the whole arm reads as a
  // diagonal on the wave side of the body.
  const shoulderPoint: Vec3 = {
    x: rider.x + shoulderX * 0.24,
    y: rider.y + 0.18,
    z: rider.z,
  };
  const railPoint: Vec3 = {
    x: rider.x + shoulderX * 0.36,
    y: baseSurf + 0.5,
    z: rider.z,
  };
  const riderArmPoint: Vec3 = {
    x: 0.5 * (shoulderPoint.x + railPoint.x),
    y: 0.5 * (shoulderPoint.y + railPoint.y),
    z: 0.5 * (shoulderPoint.z + railPoint.z),
  };
  const focus: Vec3 = {
    x: 0.22 * waveFace.x + 0.48 * armPoint.x + 0.30 * foamPoint.x,
    y: 0.22 * waveFace.y + 0.48 * armPoint.y + 0.30 * foamPoint.y,
    z: 0.22 * waveFace.z + 0.48 * armPoint.z + 0.30 * foamPoint.z,
  };

  // --- The wave-frame aim -------------------------------------------------
  // The aim is built in the wave frame, not in the board frame: it sits
  // between the two ends of the breaking section - the unbroken arm/shoulder
  // down the peel line and the whitewater behind the front - so the whole
  // wave reads in one shot. The head turn swings that aim down the line onto
  // the arm/shoulder (the swing follows the peel sign: the arm lies ahead
  // of the front along the peel direction).
  //
  // The camera's horizontal placement is solved first: the camera height
  // below depends on this aim, and the aim does not depend on the height.
  //
  // The stand-off holds the WAVE frame, not the board frame. The camera
  // stands on the far side of the rider from the wave wall, so the rider
  // always sits between the camera and the wave: on the open face the wall
  // is seaward of the rider and the camera stands shoreward of them; after
  // a kick-out the rider is in front of the wave and the camera stands
  // seaward, looking back at the wave they just left with their own board
  // in the foreground.
  //
  // The side is read from the wave's own geometry (the wall at the rider's
  // x) and not from the board heading, so it never flips when the rider
  // carves. The offset is a smooth sign: a rider exactly on the wall has no
  // side at all, and the camera settles beside them instead of spinning.
  const faceGap = rider.z - faceZ;
  const awayZ = clamp(faceGap / 2, -1, 1);
  // The camera never stands on top of the rider: a camera at the rider's
  // shoulder frames nothing but their own shoulder. The stand-off grows
  // until the camera keeps a minimum distance from them.
  const offsetX = shoulderX * standSide;
  const offsetZ = awayZ * standOffNow;
  const reach = Math.hypot(offsetX, offsetZ);
  const grow =
    reach < RIDE_CAMERA.minStandDistance
      ? RIDE_CAMERA.minStandDistance / Math.max(reach, 1e-3)
      : 1;
  const eyeX = rider.x + offsetX * grow;
  const eyeZ = rider.z + offsetZ * grow;
  const armYaw = directionYawPitch({ x: eyeX, y: 0, z: eyeZ }, armPoint).yaw;
  const foamYaw = directionYawPitch({ x: eyeX, y: 0, z: eyeZ }, foamPoint).yaw;
  // The aim sits between the two ends of the breaking section. The swing
  // toward the whitewater is bounded: a section that wraps around the
  // camera (the rider right on the wall) has no meaningful middle, and an
  // unbounded swing would spin the camera to the far side of the wave.
  const rawSpan = foamYaw - armYaw;
  const aimSwing = clamp(rawSpan, -RIDE_CAMERA.aimSwingMax, RIDE_CAMERA.aimSwingMax) * 0.5;
  const sectionYaw = armYaw + aimSwing;
  // The aim prefers the wave's face at the rider's own x when the middle of
  // the section is not the subject: the rider is in front of the wave (the
  // exit case - they left the wave and lie down prone, so the wall behind
  // them is what the frame has to hold) or the section wraps around the
  // camera (the rider right on the wall).
  const faceYaw = directionYawPitch({ x: eyeX, y: 0, z: eyeZ }, waveFace).yaw;
  const exitBlend = smoothstep(0, 4, -faceGap);
  const wrapBlend = smoothstep(Math.PI * 0.85, Math.PI * 1.15, Math.abs(rawSpan));
  const centreYaw = lerpAngle(sectionYaw, faceYaw, Math.max(exitBlend, wrapBlend));
  // The head turn swings that centre down the line onto the arm/shoulder:
  // the swing follows the peel sign, because the arm lies ahead of the front
  // along the peel direction (src/riding.ts classifyRideGaze: "the shoulder
  // lies on -peelDir").
  const gazeSwing = gazeShoulder * config.gazeSwing * peelDir;
  let yaw = centreYaw + gazeSwing;
  // The head turn measured along the peel axis (m): how far down the line
  // the aim moved toward the arm/shoulder (positive = toward the arm).
  const gazePeel = gazeShoulder * config.gazeSwing * armLead;

  // --- The camera height and the framing solve ---------------------------
  // The board's lower-third band and the horizon's upper band are only
  // compatible when the camera sits high enough above the board: the two
  // NDC rows need a minimum angular separation and the board's depression
  // angle provides it. Solve the exact requirement for both anchors - the
  // board and the feet, and the feet are the binding one because they sit
  // lower and further from the camera - and raise the stand-off until the
  // bands hold at this focal length, so the solver never has to crop the
  // rider or the sky.
  //
  // The height and the focal length are coupled (a wider glass needs a
  // taller camera to keep the two bands apart), so the pair is solved
  // together: the solver may ask for a different glass, and the height is
  // re-solved for it.
  const nBoard = RIDE_CAMERA.boardNdcMax - RIDE_CAMERA.boardNdcMargin;
  const hBand = RIDE_CAMERA.horizonNdcMin;
  const eyeForFov = (fov: number): Vec3 => {
    const tanV = Math.tan((fov * Math.PI) / 360);
    let eyeY = rider.y + standUp;
    for (const anchor of [boardPoint, feetPoint]) {
      const alpha = Math.abs(
        wrapAngle(Math.atan2(anchor.x - eyeX, -(anchor.z - eyeZ)) - yaw),
      );
      const cosA = Math.cos(alpha);
      // The steepest the anchor may drop away from the camera for the two
      // bands to hold at the horizon's minimum NDC.
      const tMax = (cosA * (nBoard - hBand) * tanV) / (1 + nBoard * hBand * tanV * tanV);
      const reach = Math.hypot(anchor.x - eyeX, anchor.z - eyeZ);
      eyeY = Math.max(eyeY, anchor.y - tMax * reach);
    }
    return { x: eyeX, y: eyeY, z: eyeZ };
  };

  const targets: FrameTarget[] = [
    { point: waveFace, bottom: -0.35, top: config.safeMargin, side: config.safeMargin },
    { point: armPoint, bottom: -0.35, top: config.safeMargin, side: config.safeMargin },
    { point: foamPoint, bottom: -0.45, top: config.safeMargin, side: config.safeMargin },
    { point: pocketPoint, bottom: -0.55, top: config.safeMargin, side: config.safeMargin },
    {
      point: boardPoint,
      bottom: RIDE_CAMERA.boardNdcMin,
      top: RIDE_CAMERA.boardNdcMax,
      side: config.safeMargin,
    },
    {
      point: feetPoint,
      bottom: RIDE_CAMERA.boardNdcMin,
      top: RIDE_CAMERA.boardNdcMax,
      side: config.safeMargin,
    },
    {
      // The rider's wave-side shoulder and arm stay in the frame: the head
      // turn toward the wave is what brings them clear of the body.
      point: shoulderPoint,
      bottom: RIDE_CAMERA.boardNdcMin,
      top: -0.02,
      side: config.safeMargin,
    },
    {
      point: riderArmPoint,
      bottom: RIDE_CAMERA.boardNdcMin,
      top: 0.08,
      side: config.safeMargin,
    },
  ];

  // A kick-out unbinds from the peel: fall back toward the rider's own gaze
  // heading while the camera blends back to its non-riding behaviour.
  if (input.kickOut && input.gazeYaw !== undefined) {
    yaw = lerpAngle(yaw, input.gazeYaw, 0.35);
  }

  let fov = config.fov;
  let eye: Vec3 = eyeForFov(fov);
  let solved = { yaw, pitch: 0, fov };
  for (let pass = 0; pass < 4; pass++) {
    eye = eyeForFov(fov);
    const tanV = Math.tan((fov * Math.PI) / 360);
    // The pitch frames the wave wall at a fixed height above the centre; the
    // solver below then keeps the horizon in the upper portion of the frame.
    const focusPitch = directionYawPitch(eye, focus).pitch;
    const pitch = focusPitch + Math.atan(RIDE_CAMERA.aimNdc * tanV);
    solved = fitWaveFrame(
      eye,
      yaw,
      pitch,
      fov,
      input.aspect,
      targets,
      config.safeMargin,
      RIDE_CAMERA.horizonNdcMin,
      RIDE_CAMERA.solverYawAuthority,
    );
    if (Math.abs(solved.fov - fov) < 0.5) break;
    fov = solved.fov;
  }
  // A review override replaces the solved aim wholesale (capture harness).
  if (input.reviewYaw !== undefined && Number.isFinite(input.reviewYaw)) {
    solved.yaw = input.reviewYaw;
  }
  if (input.reviewPitch !== undefined && Number.isFinite(input.reviewPitch)) {
    solved.pitch = input.reviewPitch;
  }
  // The player's own look (the deck view, looking up) is applied after the
  // solver: an explicit gesture wins over the wave framing.
  if (input.lookPitchOffset !== undefined) {
    solved.pitch = clamp(solved.pitch + input.lookPitchOffset * 0.85, -0.6, 1.25);
  }
  return {
    config,
    eye,
    lookYaw: solved.yaw,
    lookPitch: solved.pitch,
    fov: solved.fov,
    points: {
      rider: boardPoint,
      pocket: pocketPoint,
      upcoming: armPoint,
      waveFace,
      foam: foamPoint,
      feet: feetPoint,
      shoulder: shoulderPoint,
      riderArm: riderArmPoint,
      focus,
    },
    frame: {
      peelDir,
      waveSide,
      shoulderX,
      frontAlong,
      riderAlong,
      peelOffset,
      crestZ,
      lookAheadAlong: armLead,
      armAlong: targetAlong,
      gazePeel,
      gazeShoulder,
      faceDepth,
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
    eye: frame.eye,
    lookAhead: frame.config.lookAhead,
    zoom: frame.config.zoom,
    damping: frame.config.damping,
    safeMargin: frame.config.safeMargin,
    targetYaw: frame.lookYaw,
    targetPitch: frame.lookPitch,
    targetFov: frame.fov,
    lastFrame: frame,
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
    eye: frame.eye,
    lookAhead: prev.lookAhead + (frame.config.lookAhead - prev.lookAhead) * orientationAlpha,
    zoom: prev.zoom + (frame.config.zoom - prev.zoom) * orientationAlpha,
    damping: prev.damping + (frame.config.damping - prev.damping) * orientationAlpha,
    safeMargin:
      prev.safeMargin + (frame.config.safeMargin - prev.safeMargin) * orientationAlpha,
    targetYaw: frame.lookYaw,
    targetPitch: frame.lookPitch,
    targetFov: frame.fov,
    lastFrame: frame,
    lastT: input.t,
  };
}

// ---------------------------------------------------------------------------
// Exit hold: the wave-frame camera keeps the departed wave framed after the
// ride ends, so the prone transition still shows the wave the rider left.
// ---------------------------------------------------------------------------

export interface RideExitHold {
  /** Seconds of hold left. */
  timer: number;
  /** The wave id the camera is still holding. */
  waveId: string | null;
}

export function createRideExitHold(): RideExitHold {
  return { timer: 0, waveId: null };
}

/**
 * Advance the exit hold. While the rider is riding the hold is refreshed
 * with the wave they are on; once the ride ends the hold keeps the last
 * wave id alive for `holdTime` seconds so the camera does not snap away
 * from the wave at the prone transition.
 */
export function stepRideExitHold(
  hold: RideExitHold,
  riding: boolean,
  waveId: string | null,
  dt: number,
  holdTime: number,
): RideExitHold {
  if (riding) {
    hold.timer = holdTime;
    if (waveId) hold.waveId = waveId;
  } else if (dt > 0) {
    hold.timer = Math.max(0, hold.timer - dt);
  }
  return hold;
}
