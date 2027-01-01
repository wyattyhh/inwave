// Camera look stabilisation (pure TS: no DOM / Three.js).
//
// The player's standing look is the head/camera aim on top of the automatic
// ride line. Two dizzy defects came from this channel:
//
//   1. a swipe could swing the view at several hundred degrees per second,
//      because the look reached the camera almost unfiltered;
//   2. when a ride ended, the wave-frame camera state was dropped on the very
//      first non-riding frame (yaw offset + FOV snap), producing one visible
//      twitch right after the exit.
//
// This module owns the final camera look filter:
//   - a lower look sensitivity on the standing steering look,
//   - first-order damping plus a hard angular-velocity / acceleration cap on
//     yaw, pitch and FOV (exact exponential, monotone, no overshoot),
//   - a continuous hold-and-fade of the last wave-frame aim and FOV through
//     the ride-exit blend, so the exit never snaps.
//
// Pure and deterministic, so the ?tune script harness and tests drive the
// exact same camera filter the live scene renders.

export const CAMERA_LOOK = {
  /** Camera yaw gained per radian of the standing steering look (0.66 = -34%). */
  lookSensitivity: 0.66,
  /** First-order damping on the camera yaw and pitch (s). */
  yawTau: 0.26,
  pitchTau: 0.22,
  fovTau: 0.16,
  /** Hard angular-velocity caps on the final camera aim (rad/s, deg/s FOV). */
  maxYawRate: 1.15, // 65.9 deg/s
  maxPitchRate: 1.25, // 71.6 deg/s
  maxFovRate: 45, // deg/s
  /** Time for the camera rate to ease into / out of its cap (s). */
  rateTau: 0.18,
  /** Longest dt folded into one camera step (s); frame spikes never snap. */
  maxStepDt: 0.25,
  /** Continuity of the wave-frame aim / FOV fade after the ride ends (s). */
  exitTau: 0.42,
} as const;

/** Riding-specific head-glance tracker bounds (mode "RIDING" only). */
export const RIDING_LOOK = {
  /** Response time constant of the head look while standing (s). */
  trackTau: 0.18,
  /** Cap on the head-look angular velocity (rad/s). */
  maxRate: 3.4,
  /** Acceleration limit (rad/s^2). */
  maxAccel: 50,
  /** Jerk limit (rad/s^3). */
  maxJerk: 1200,
  /** Velocity-tracker time constant (s). */
  velTau: 0.045,
} as const;

export interface CameraLookState {
  yaw: number;
  pitch: number;
  fov: number;
  /** Smoothed angular velocity of the final camera aim (rad/s). */
  yawRate: number;
  pitchRate: number;
  fovRate: number;
  /** Last wave-frame aim, held through the exit blend so it fades continuously. */
  waveYaw: number | null;
  wavePitch: number | null;
  waveFov: number | null;
}

export interface CameraLookInput {
  dt: number;
  /** Underlying gaze yaw (world yaw) and pitch (down positive) from the pose. */
  gazeYaw: number;
  /**
   * Neutral gaze yaw (gazeYaw minus the head-only glance) when riding. The
   * lowered look sensitivity is applied to the standing look offset from this
   * base, so the pose gaze still leads the body while the rendered camera
   * pans more calmly. Omit to use `gazeYaw` unchanged.
   */
  lookBaseYaw?: number | undefined;
  gazePitch: number;
  /** 0..1 riding-framing blend; decays exponentially to 0 after the ride ends. */
  rideBlend: number;
  /** Ideal wave-frame camera aim while a ride is active; undefined after exit. */
  waveFrame?: { yaw: number; pitch: number; fov: number } | undefined;
  /** Non-riding vertical FOV (deg) used once the ride blend has faded out. */
  baseFov: number;
}

export interface CameraLookResult extends CameraLookState {
  /** Actual yaw step applied this frame (rad, wrapped) — assertion target. */
  yawStep: number;
  /** Actual pitch step applied this frame (rad) — assertion target. */
  pitchStep: number;
  /** Actual FOV step applied this frame (deg). */
  fovStep: number;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export function wrapCameraAngle(a: number): number {
  let w = a % (Math.PI * 2);
  if (w > Math.PI) w -= Math.PI * 2;
  if (w < -Math.PI) w += Math.PI * 2;
  return w;
}

function smoothstep01(x: number): number {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
}

/** Start the camera look filter settled on the current gaze (no first-frame swing). */
export function createCameraLookState(yaw: number, pitch: number, fov: number): CameraLookState {
  return {
    yaw: wrapCameraAngle(yaw),
    pitch,
    fov,
    yawRate: 0,
    pitchRate: 0,
    fovRate: 0,
    waveYaw: null,
    wavePitch: null,
    waveFov: null,
  };
}

/**
 * Rate-, acceleration- and dt-limited scalar follower. Continuous in position
 * and velocity, monotone (never overshoots the target), and bounded by
 * `maxRate * dt` every frame.
 */
function followRate(
  prev: number,
  rate: number,
  target: number,
  tau: number,
  maxRate: number,
  stepDt: number,
  wrap: boolean,
): { value: number; rate: number; step: number } {
  if (stepDt <= 0) return { value: prev, rate, step: 0 };
  const err = wrap ? wrapCameraAngle(target - prev) : target - prev;
  const maxAccel = maxRate / CAMERA_LOOK.rateTau;
  const vDes = clamp(err / tau, -maxRate, maxRate);
  const aDes = clamp((vDes - rate) / CAMERA_LOOK.rateTau, -maxAccel, maxAccel);
  const nextRate = clamp(rate + aDes * stepDt, -maxRate, maxRate);
  const step = clamp(nextRate * stepDt, Math.min(0, err), Math.max(0, err));
  return {
    value: wrap ? wrapCameraAngle(prev + step) : prev + step,
    rate: stepDt > 0 ? step / stepDt : 0,
    step,
  };
}

/**
 * Advance the stabilised camera aim. While riding, the wave-frame aim blends in
 * with `rideBlend`; on exit its last value is held and faded out by the same
 * blend instead of being discarded, so neither yaw nor FOV can snap.
 */
export function stepCameraLook(
  prev: CameraLookState | null,
  input: CameraLookInput,
): CameraLookResult {
  // Lower the camera's sensitivity to the standing look ONLY (not to the
  // pose gaze the steering model uses), fading smoothly with rideBlend so
  // entering and leaving the ride never change the camera aim discontinuously.
  const blend = smoothstep01(input.rideBlend);
  const gain = 1 - (1 - CAMERA_LOOK.lookSensitivity) * blend;
  const yaw0 = wrapCameraAngle(
    input.lookBaseYaw !== undefined
      ? input.lookBaseYaw + wrapCameraAngle(input.gazeYaw - input.lookBaseYaw) * gain
      : input.gazeYaw,
  );
  const pitch0 = input.gazePitch;
  const base = prev ?? createCameraLookState(yaw0, pitch0, input.baseFov);
  const dt = Math.max(0, input.dt);
  const stepDt = Math.min(dt, CAMERA_LOOK.maxStepDt);

  const waveYaw = input.waveFrame !== undefined ? wrapCameraAngle(input.waveFrame.yaw) : base.waveYaw;
  const wavePitch = input.waveFrame !== undefined ? input.waveFrame.pitch : base.wavePitch;
  const waveFov = input.waveFrame !== undefined ? input.waveFrame.fov : base.waveFov;
  // Once the riding blend has fully faded, release the held wave-frame aim.
  const holding = input.rideBlend > 0.001;
  const heldYaw = holding ? waveYaw : null;
  const heldPitch = holding ? wavePitch : null;
  const heldFov = holding ? waveFov : null;

  const w = holding ? blend : 0;
  const targetYaw = w > 0 && heldYaw !== null ? yaw0 + wrapCameraAngle(heldYaw - yaw0) * w : yaw0;
  const targetPitch = w > 0 && heldPitch !== null ? pitch0 + (heldPitch - pitch0) * w : pitch0;
  const targetFov = w > 0 && heldFov !== null ? input.baseFov + (heldFov - input.baseFov) * w : input.baseFov;

  const y = followRate(base.yaw, base.yawRate, targetYaw, CAMERA_LOOK.yawTau, CAMERA_LOOK.maxYawRate, stepDt, true);
  const p = followRate(base.pitch, base.pitchRate, targetPitch, CAMERA_LOOK.pitchTau, CAMERA_LOOK.maxPitchRate, stepDt, false);
  const f = followRate(base.fov, base.fovRate, targetFov, CAMERA_LOOK.fovTau, CAMERA_LOOK.maxFovRate, stepDt, false);

  return {
    yaw: y.value,
    pitch: p.value,
    fov: f.value,
    yawRate: y.rate,
    pitchRate: p.rate,
    fovRate: f.rate,
    waveYaw: heldYaw,
    wavePitch: heldPitch,
    waveFov: heldFov,
    yawStep: y.step,
    pitchStep: p.step,
    fovStep: f.step,
  };
}
