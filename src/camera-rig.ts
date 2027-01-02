// Pure camera rig: standing chicken-head gimbal, unified FOV authority and
// wave-frame ride-exit hold (AGENTS.md "Camera/arm decoupling + gimbal",
// "Camera/arm decoupling + gimbal (2027-01-01 18:24-18:27)").
//
// The contract in one line: while standing/riding the view keeps its world
// attitude like a chicken head — horizon level against board roll/pitch/bob,
// heading following the player's look (and the body through a turn-around) —
// while every FOV writer (resize, ride blend, pose framing, catch kick) goes
// through one resolver and the wave-frame riding camera is held through the
// exit fade so leaving a ride never pops.
//
//   1. Yaw: outside a turn the camera yaw is the intended heading exactly
//      (pass-through; the pose layer's gaze cascade already smooths it), so
//      the steering look gain / swipe-proportional angle is untouched. While
//      turning (the seated turn-around) the yaw TRACKS THE BODY HEADING
//      through a single-pole exponential follow: critically damped, monotone
//      (never overshoots), so the camera rotates with the body.
//   2. Pitch: follows the intended look pitch only. Board pitch and board
//      bobbing are NOT inputs to the pitch channel — structurally, board
//      tilt can never reach the camera pitch. Prone/sitting keeps the raw
//      intended pitch; the gimbal engages with the standing blend.
//   3. Roll — horizon stabilization: disturbance roll (board roll / postural
//      lean / turtle sway) is cancelled as the standing blend engages. The
//      deliberate carve lean (leanRoll) is NOT cancelled: the horizon tilts
//      into turns by design. Prone/sitting keeps the classic sway.
//   4. Non-null frame contract: stepCameraGimbal ALWAYS returns a valid frame,
//      snapping to the blended target on the first frame even when dt <= 0
//      (the old gimbal returned `last === null` for a zero-gap first frame).
//   5. Single FOV authority: resolveCameraFov is the only formula that mixes
//      the non-ride framing (base + prone/sit widen), the wave-frame ride FOV,
//      the ride blend and the catch kick. resizeSceneFov reuses the stored
//      inputs, so a resize mid-ride never fights the ride blend.
//   6. Ride-exit hold: stepRideCameraHold keeps the last wave-frame camera
//      frame while rideBlend fades out, even after the ridden wave id is gone,
//      and releases only when the blend has fully faded (no pop at exit).
//
// Pure TypeScript: no DOM / Three.js, unit-testable in node --test.

import { RIDE_CAMERA } from "./params.ts";

/** Standing camera gimbal gains. */
export const CAMERA_GIMBAL = {
  /** Camera yaw follow time constant while tracking the body in a turn (s). */
  yawTau: 0.14,
  /** Intended-pitch follow time constant (s). */
  pitchTau: 0.1,
  /** Standing engage/disengage blend time constant (s). */
  standingTau: 0.22,
  /** Turn-tracking engage/disengage blend time constant (s). */
  turningTau: 0.12,
  /** Disturbance-roll cancellation strength at full standing. */
  rollCancel: 1,
} as const;

/**
 * rideBlend below which the exit fade is over and the held wave-frame camera
 * is released. smoothstep(1e-4) = 3e-8, so the release step is far below any
 * visible or testable pop (< 1e-6 rad / deg).
 */
export const RIDE_CAMERA_EXIT_EPS = 1e-4;

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function clamp01(x: number): number {
  return clamp(x, 0, 1);
}

function finite(x: number, fallback: number): number {
  return Number.isFinite(x) ? x : fallback;
}

function smoothstep01(x: number): number {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
}

function wrapAngle(a: number): number {
  let w = a % (Math.PI * 2);
  if (w > Math.PI) w -= Math.PI * 2;
  if (w < -Math.PI) w += Math.PI * 2;
  return w;
}

function lerpAngle(a: number, b: number, t: number): number {
  return a + wrapAngle(b - a) * t;
}

export interface CameraGimbalInput {
  dt: number;
  /** 0 prone/sitting/this blend .. 1 standing/riding. Gimbal engages with this. */
  standing: number;
  /** True while the body is turning (seated turn-around): yaw tracks body. */
  turning?: boolean | undefined;
  /** Intended heading (world rad) — the player's look / ride heading. */
  intendedYaw: number;
  /** Intended look pitch (rad, + down). Board pitch never reaches it. */
  intendedPitch: number;
  /** Body heading (world rad); while turning the camera yaw tracks this. */
  bodyYaw: number;
  /** Unwanted board roll disturbance (rad): board roll / posture / turtle sway. */
  disturbanceRoll: number;
  /** Deliberate carve lean (rad), retained while standing. */
  leanRoll?: number | undefined;
  /** Disturbance cancellation strength at full standing (default 1). */
  rollCancel?: number | undefined;
  /** Board pitch diagnostics/tests only — the pitch channel never reads it. */
  boardPitch?: number | undefined;
  /** Board heave diagnostics/tests only — orientation never reads it. */
  boardHeave?: number | undefined;
}

export interface CameraGimbalFrame {
  /** Camera world yaw (rad). Outside a turn this is intendedYaw exactly. */
  yaw: number;
  /** Camera yaw angular velocity (rad/s) of the last step. */
  yawVel: number;
  /** Camera pitch (rad, + down): intended pitch, stabilized while standing. */
  pitch: number;
  /**
   * World roll (rad) to apply (negated by the caller): stabilized disturbance
   * plus the deliberate carve lean. At standing = 1 the disturbance part is 0.
   */
  roll: number;
  /** Residual unwanted horizon roll (rad) — |disturbance part of roll|. */
  horizonRollError: number;
  /** Residual pitch error vs the intended pitch (rad). */
  pitchError: number;
  /** Smoothed standing / turning blends of this frame. */
  standing: number;
  turning: number;
}

export interface CameraGimbalState {
  yaw: number;
  yawVel: number;
  /** Single-pole smoothed intended pitch (before standing blend output). */
  pitch: number;
  standing: number;
  turning: number;
  /** Last applied frame; always non-null for a stepped state. */
  frame: CameraGimbalFrame;
}

export interface CameraGimbalStep {
  state: CameraGimbalState;
  frame: CameraGimbalFrame;
}

function gimbalRollParts(input: CameraGimbalInput, standing: number): {
  disturbance: number;
  lean: number;
} {
  const rawDisturbance = finite(input.disturbanceRoll, 0);
  const cancel = clamp01(finite(input.rollCancel ?? CAMERA_GIMBAL.rollCancel, 1));
  const engage = smoothstep01(clamp01(standing));
  const disturbance = rawDisturbance * (1 - engage * cancel);
  const lean = finite(input.leanRoll ?? 0, 0);
  return { disturbance, lean };
}

/**
 * One dt-correct step of the standing camera gimbal. Pure and total: the
 * result always carries a non-null frame. A null/absent previous state snaps
 * directly to the blended target on the first frame, even when dt <= 0.
 */
export function stepCameraGimbal(
  prev: CameraGimbalState | null,
  input: CameraGimbalInput,
): CameraGimbalStep {
  const dt = Math.max(0, finite(input.dt, 0));
  const standingT = clamp01(finite(input.standing, 0));
  const turningT = input.turning ? 1 : 0;
  const intendedYaw = finite(input.intendedYaw, prev ? prev.yaw : 0);
  const bodyYaw = finite(input.bodyYaw, intendedYaw);
  const intendedPitch = finite(input.intendedPitch, prev ? prev.pitch : 0);

  if (!prev || !prev.frame) {
    // First frame snap (also for dt <= 0 / zero-gap frames): blend target,
    // never a null frame.
    const yaw = lerpAngle(intendedYaw, bodyYaw, turningT);
    const { disturbance, lean } = gimbalRollParts(input, standingT);
    const roll = disturbance + lean;
    const frame: CameraGimbalFrame = {
      yaw,
      yawVel: 0,
      pitch: intendedPitch,
      roll,
      horizonRollError: Math.abs(wrapAngle(disturbance)),
      pitchError: 0,
      standing: standingT,
      turning: turningT,
    };
    return {
      state: {
        yaw,
        yawVel: 0,
        pitch: intendedPitch,
        standing: standingT,
        turning: turningT,
        frame,
      },
      frame,
    };
  }

  if (dt <= 0) {
    // Frozen frame (review still / dt=0): hold the last valid frame.
    return { state: prev, frame: prev.frame };
  }

  const stepDt = Math.min(dt, 0.5);
  const standing =
    prev.standing + (standingT - prev.standing) * (1 - Math.exp(-stepDt / CAMERA_GIMBAL.standingTau));
  const turning =
    prev.turning + (turningT - prev.turning) * (1 - Math.exp(-stepDt / CAMERA_GIMBAL.turningTau));

  // Yaw: pass-through intended heading outside turns; single-pole body track
  // during a turn, blended by the smoothed turning gate.
  const kYaw = 1 - Math.exp(-stepDt / CAMERA_GIMBAL.yawTau);
  const tracked = prev.yaw + wrapAngle(bodyYaw - prev.yaw) * kYaw;
  const yaw = lerpAngle(intendedYaw, tracked, clamp01(turning));
  const yawVel = wrapAngle(yaw - prev.yaw) / stepDt;

  // Pitch: follows intended pitch only; board pitch/heave are not consumed.
  const kPitch = 1 - Math.exp(-stepDt / CAMERA_GIMBAL.pitchTau);
  const pitchTracked = prev.pitch + (intendedPitch - prev.pitch) * kPitch;
  const pitch = intendedPitch + (pitchTracked - intendedPitch) * smoothstep01(standing);

  const { disturbance, lean } = gimbalRollParts(input, standing);
  const roll = disturbance + lean;
  const frame: CameraGimbalFrame = {
    yaw,
    yawVel,
    pitch,
    roll,
    horizonRollError: Math.abs(wrapAngle(disturbance)),
    pitchError: Math.abs(wrapAngle(pitch - intendedPitch)),
    standing,
    turning,
  };
  return {
    state: {
      yaw,
      yawVel,
      pitch: pitchTracked,
      standing,
      turning,
      frame,
    },
    frame,
  };
}

/**
 * Vertical FOV blended from the base first-person camera (68 landscape / 80
 * portrait) to the wider standing ride framing (84 / 94) as the rider pops up
 * into RIDING. Wider glass keeps both the wave shoulder and whitewater in view.
 */
export function ridingFov(aspect: number, rideBlend: number): number {
  const b = clamp01(finite(rideBlend, 0));
  const portrait = aspect < 1;
  const base = portrait ? 80 : 68;
  const riding = portrait ? RIDE_CAMERA.fovPortrait : RIDE_CAMERA.fovLandscape;
  return base + (riding - base) * b;
}

/** Held wave-frame camera frame (world look + adapted ride FOV). */
export interface RideFrame {
  lookYaw: number;
  lookPitch: number;
  fov: number;
}

export interface RideCameraHoldState {
  frame: RideFrame | null;
}

export interface RideCameraHoldInput {
  rideBlend: number;
  /** Live wave-frame camera this frame; null once the wave id is released. */
  live: RideFrame | null;
}

export interface RideCameraHoldStep {
  state: RideCameraHoldState;
  frame: RideFrame | null;
  /** Blend weight of the held frame over the normal look (0..1). */
  weight: number;
}

export function createRideCameraHold(): RideCameraHoldState {
  return { frame: null };
}

function validRideFrame(frame: RideFrame | null): RideFrame | null {
  if (!frame) return null;
  if (
    !Number.isFinite(frame.lookYaw) ||
    !Number.isFinite(frame.lookPitch) ||
    !Number.isFinite(frame.fov)
  ) {
    return null;
  }
  return { lookYaw: frame.lookYaw, lookPitch: frame.lookPitch, fov: frame.fov };
}

/**
 * Ride-exit hold. While rideBlend is fading out, the last valid wave-frame
 * camera is retained even when the live wave/watch input is already gone, so
 * the camera keeps blending smoothly until the fade completes. The frame is
 * released only when rideBlend has dropped to the exit epsilon (weight ~0).
 */
export function stepRideCameraHold(
  prev: RideCameraHoldState,
  input: RideCameraHoldInput,
): RideCameraHoldStep {
  const b = clamp01(finite(input.rideBlend, 0));
  if (b <= RIDE_CAMERA_EXIT_EPS) {
    return { state: { frame: null }, frame: null, weight: 0 };
  }
  const frame = validRideFrame(input.live) ?? prev.frame;
  if (!frame) return { state: prev, frame: null, weight: 0 };
  return { state: { frame }, frame, weight: smoothstep01(b) };
}

export interface CameraLook {
  yaw: number;
  pitch: number;
}

/** Blend the normal look toward a held wave-frame look (shortest-arc yaw). */
export function blendRideLook(
  base: CameraLook,
  frame: RideFrame | null,
  weight: number,
): CameraLook {
  if (!frame) return { yaw: base.yaw, pitch: base.pitch };
  const w = clamp01(finite(weight, 0));
  return {
    yaw: base.yaw + wrapAngle(frame.lookYaw - base.yaw) * w,
    pitch: base.pitch + (frame.lookPitch - base.pitch) * w,
  };
}

export interface SceneFovInput {
  aspect: number;
  /** Third-person monkey view keeps the plain ridingFov and no catch kick. */
  monkey: boolean;
  rideBlend: number;
  /** Non-ride framing including prone/sit widen (scene owns the pose terms). */
  nonRideFov: number;
  /** Wave-frame ride FOV held through the exit fade; null when released. */
  rideFov: number | null;
  /** One-shot catch FOV kick (deg) added on top. */
  kick: number;
}

export interface SceneFovState {
  input: SceneFovInput;
  fov: number;
}

/**
 * Single FOV authority: mixes non-ride framing, wave-frame ride FOV, ride
 * blend and catch kick into the final vertical FOV (deg). Blend weight is the
 * same smoothstep(rideBlend) used for the wave-frame look.
 */
export function resolveCameraFov(input: SceneFovInput): number {
  const kick = finite(input.kick, 0);
  if (input.monkey) return ridingFov(input.aspect, input.rideBlend);
  const base = finite(input.nonRideFov, ridingFov(input.aspect, input.rideBlend));
  if (input.rideFov === null || !Number.isFinite(input.rideFov)) return base + kick;
  const w = smoothstep01(finite(input.rideBlend, 0));
  return base + (input.rideFov - base) * w + kick;
}

/** Advance the stored FOV state for one frame through the single authority. */
export function stepSceneFov(prev: SceneFovState | null, input: SceneFovInput): SceneFovState {
  return { input: { ...input }, fov: resolveCameraFov(input) };
}

/**
 * Resize path through the same authority: re-evaluates the stored inputs at
 * the new aspect so resize + ride blend + kick can never fight each other.
 */
export function resizeSceneFov(
  prev: SceneFovState | null,
  aspect: number,
): { state: SceneFovState | null; fov: number } {
  if (!prev) return { state: null, fov: ridingFov(aspect, 0) };
  const next = stepSceneFov(prev, { ...prev.input, aspect });
  return { state: next, fov: next.fov };
}
