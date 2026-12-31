// Riding layer (P03): gaze steers the board along the wave face with the
// movement-inertia lag chain (gaze leads, body delays, board follows by
// inertia). Looking toward the shoulder travels along the face toward the
// unbroken shoulder, looking toward shore rides straight to shore, and
// looking back against the wave (toward the breaking front) cuts back.
// Trim (weight shift) modulates ride speed. All exits are gentle: there is
// no wipeout, score or failure state.

import type { Wave, WaveSample } from "./wave.ts";
import {
  breakingFrontX,
  sampleWave,
  waveCrestZ,
  waveSpeed,
} from "./wave.ts";
import type { Params } from "./params.ts";
import { SHORE_YAW, wrapAngle } from "./state-machine.ts";

export type RideLine = "shoulder" | "shore" | "cutback";
export type RideExit = "wave-done" | "off-shoulder" | "cutback-exit" | "lost-face" | null;

export const RIDE = {
  /** Pose pop-up level at which TAKEOFF settles into standing RIDING. */
  popupThreshold: 0.95,
  /** Heading fraction of the shoulder line vector (lateral peelDir, shoreward). */
  shoulderLateral: 0.52,
  shoulderShore: 0.854,
  /** Gaze lateral offset (fraction of gazeYawRange) needed to switch line. */
  lineThreshold: 0.25,
  /** Heading steering gain (rad/s per rad of heading error) and rate scale. */
  steerGain: 2.6,
  maxYawRateScale: 1.0,
  yawTau: 0.45,
  accelTau: 0.7,
  decelTau: 1.25,
  trimTau: 0.3,
  trimSpeedGain: 0.95,
  slopeGain: 2.4,
  slopeSpeedGain: 0.9,
  /** Seconds the board can spend off the face before the ride ends gently. */
  lostFaceGrace: 1.6,
  /** Behind-front distance that counts as a completed cutback exit. */
  cutbackExitBehind: 5.0,
  cutbackExitFoam: 0.86,
  cutbackMinTime: 1.8,
  shoulderExitMargin: 0.7,
  /** Target-speed bounds (m/s). The upper bound caps trim/pocket bonuses. */
  minSpeed: 0.25,
  maxSpeed: 9.5,
} as const;

export interface RideState {
  /** Current gaze-selected line on the wave. */
  line: RideLine;
  /** Smoothed trim weight shift -1..1 (+ high/forward, - low/back). */
  trim: number;
  /** Current downhill face slope from the shared analytic wave height. */
  faceSlope: number;
  /** 0 at the breaking-front pocket .. 1 at the shoulder end. */
  shoulderPos: number;
  /** Seconds spent on an unreadable/off-face point. */
  lostFaceTime: number;
  /** Seconds the current cutback has been held. */
  cutbackTime: number;
  /** Board heading requested by the current line (rad). */
  targetYaw: number;
  /** Speed requested by face slope, shoulder position and trim (m/s). */
  targetSpeed: number;
  /** Non-null once the ride should end gently into prone paddle-back. */
  exit: RideExit;
  /** Seconds since RIDING started. */
  elapsed: number;
}

export interface RideContext {
  dt: number;
  t: number;
  x: number;
  z: number;
  yaw: number;
  /** World look yaw produced by the pose gaze layer (leads the body). */
  gazeYaw: number;
  /** Smoothed vertical look/drag input: +1 up (trim high), -1 down (trim low). */
  trimInput: number;
  wave: Wave | null;
  sample: WaveSample | null;
  params: Params;
}

export function createRideState(t = 0): RideState {
  return {
    line: "shore",
    trim: 0,
    faceSlope: 0,
    shoulderPos: 0,
    lostFaceTime: 0,
    cutbackTime: 0,
    targetYaw: SHORE_YAW,
    targetSpeed: 0,
    exit: null,
    // Elapsed ride time starts at zero when RIDING begins; the caller's
    // absolute clock time `t` must never leak into the ride timer.
    elapsed: 0,
  };
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Heading (yaw) whose forward vector points along world (dx, dz). */
export function yawToward(dx: number, dz: number): number {
  return Math.atan2(dx, -dz);
}

/** Forward vector of the board at heading yaw. */
export function forwardOf(yaw: number): { x: number; z: number } {
  return { x: Math.sin(yaw), z: -Math.cos(yaw) };
}

/**
 * Classify the gaze direction against the wave: toward the shoulder side,
 * centered toward shore, or against the wave toward the breaking front.
 */
export function classifyRideGaze(gazeYaw: number, peelDir: number, params: Params): RideLine {
  const off = wrapAngle(gazeYaw - SHORE_YAW);
  // Looking right increases yaw beyond PI; the shoulder lies on -peelDir.
  const toShoulder = off * -peelDir;
  const threshold = Math.max(0.2, params.gazeYawRange) * RIDE.lineThreshold;
  if (toShoulder > threshold) return "shoulder";
  if (toShoulder < -threshold) return "cutback";
  return "shore";
}

export interface RideResult {
  state: RideState;
  exit: RideExit;
}

/**
 * Step the riding layer. Pure: no DOM/Three.js. Movement inertia and pose
 * lag are applied by the caller (stepLocomotion assist + stepPose).
 */
export function stepRide(prev: RideState, ctx: RideContext): RideResult {
  const dt = Math.max(0, ctx.dt);
  if (dt <= 0) return { state: { ...prev }, exit: prev.exit };
  const wave = ctx.wave;
  const sample = ctx.sample;

  // Trim smooths with its own inertia; input never snaps the body.
  const trimTarget = clamp(Number.isFinite(ctx.trimInput) ? ctx.trimInput : 0, -1, 1);
  const kTrim = 1 - Math.exp(-dt / RIDE.trimTau);
  const trim = prev.trim + (trimTarget - prev.trim) * kTrim;
  const elapsed = prev.elapsed + dt;

  if (!wave || !sample) {
    return {
      state: {
        ...prev,
        trim,
        faceSlope: 0,
        shoulderPos: 1,
        targetSpeed: 0,
        exit: "wave-done",
        elapsed,
      },
      exit: "wave-done",
    };
  }

  const peelDir = wave.peelDir >= 0 ? 1 : -1;
  const frontAlong = clamp(
    Math.max(wave.peelSpeed, 0.05) * (ctx.t - wave.breakStart),
    0,
    wave.shoulderLength,
  );
  const along = peelDir * (ctx.x - wave.peakX);
  const shoulderLen = Math.max(wave.shoulderLength, 1);
  // Position across the currently rideable wall: 0 at the breaking-front
  // pocket, 1 at the shoulder end. The wall shrinks as the front peels, so
  // normalise by the remaining distance rather than the original length.
  const remainingShoulder = Math.max(shoulderLen - frontAlong, 1e-3);
  const shoulderPos = clamp((along - frontAlong) / remainingShoulder, 0, 1);

  // Downhill slope of the shared analytic face in the shoreward direction.
  const eps = 0.8;
  const hShore = sampleWave(wave, ctx.x, ctx.z + eps, ctx.t).height;
  const hPeak = sampleWave(wave, ctx.x, ctx.z - eps, ctx.t).height;
  const dhdz = (hShore - hPeak) / (2 * eps);
  const faceSlope = clamp(-dhdz * RIDE.slopeGain, 0, 1.5);

  // Gaze picks the line; a small hysteresis band avoids flicker at the edges.
  let line = classifyRideGaze(ctx.gazeYaw, peelDir, ctx.params);
  if (line === "shore" && prev.line !== "shore") {
    const off = wrapAngle(ctx.gazeYaw - SHORE_YAW);
    const toShoulder = off * -peelDir;
    const threshold = Math.max(0.2, ctx.params.gazeYawRange) * RIDE.lineThreshold * 0.78;
    if (prev.line === "shoulder" && toShoulder > threshold) line = "shoulder";
    if (prev.line === "cutback" && toShoulder < -threshold) line = "cutback";
  }

  const c = waveSpeed(wave);
  const shorewardComponent = RIDE.shoulderShore;
  let targetYaw: number;
  if (line === "shoulder") {
    targetYaw = yawToward(peelDir * RIDE.shoulderLateral, shorewardComponent);
  } else if (line === "cutback") {
    const frontX = breakingFrontX(wave, ctx.t);
    const crestZ = waveCrestZ(wave, ctx.t);
    let dx = frontX - ctx.x;
    let dz = crestZ - ctx.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.4) {
      dx = -peelDir;
      dz = -0.15;
    }
    targetYaw = yawToward(dx, dz);
  } else {
    targetYaw = SHORE_YAW;
  }

  // Ride speed: wave carry + downhill face slope + pocket shoulder position,
  // modulated by trim weight shift. High trim / steep face / pocket is faster.
  const steepness = Number.isFinite(sample.steepness) ? clamp(sample.steepness, 0, 1) : 0;
  const pocketBonus = (1 - shoulderPos) * 0.35;
  const shoulderDrag = shoulderPos * 0.4;
  let targetSpeed =
    c * 1.12 +
    faceSlope * RIDE.slopeSpeedGain +
    steepness * 0.35 +
    pocketBonus -
    shoulderDrag +
    trim * RIDE.trimSpeedGain;
  if (line === "cutback") targetSpeed *= 0.92;
  targetSpeed = targetSpeed >= RIDE.minSpeed
    ? clamp(targetSpeed, RIDE.minSpeed, RIDE.maxSpeed)
    : RIDE.minSpeed;

  // Gentle exit conditions: wave dies, shoulder runs out, face is lost, or
  // the cutback carries cleanly behind the breaking front.
  const behindFront = Number.isFinite(sample.behindFront) ? sample.behindFront : 0;
  const foam = Number.isFinite(sample.foam) ? clamp(sample.foam, 0, 1) : 0;
  const face = Number.isFinite(sample.face) ? clamp(sample.face, 0, 1) : 0;
  const cutbackTime = line === "cutback" ? prev.cutbackTime + dt : 0;
  let exit: RideExit = null;
  let lostFaceTime = 0;
  if (ctx.t >= wave.endTime || ctx.t >= wave.breakEnd) {
    exit = "wave-done";
  } else if (along >= shoulderLen - RIDE.shoulderExitMargin) {
    exit = "off-shoulder";
  } else if (
    line === "cutback" &&
    (behindFront > RIDE.cutbackExitBehind ||
      (cutbackTime >= RIDE.cutbackMinTime && behindFront > 1.2) ||
      (cutbackTime >= RIDE.cutbackMinTime && foam > RIDE.cutbackExitFoam))
  ) {
    exit = "cutback-exit";
  } else {
    const readable = face > 0.035 || foam > 0.12;
    lostFaceTime = readable ? 0 : prev.lostFaceTime + dt;
    if (lostFaceTime > RIDE.lostFaceGrace) exit = "lost-face";
  }

  return {
    state: {
      line,
      trim,
      faceSlope,
      shoulderPos,
      lostFaceTime,
      cutbackTime,
      targetYaw,
      targetSpeed: exit ? 0 : targetSpeed,
      exit,
      elapsed,
    },
    exit,
  };
}
