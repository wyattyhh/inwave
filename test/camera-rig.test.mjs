// Riding camera rig assertions (pure modules src/camera-rig.ts):
//   - gimbal decoupling: standing horizon stays level under board roll/pitch
//     disturbance while the intended look heading passes through untouched,
//     the deliberate carve lean is kept, and the turn camera follows the body;
//   - non-null first frame / dt<=0 snap (regression: old gimbal.last! was null
//     on a zero-gap first frame);
//   - single FOV authority: resolveCameraFov / stepSceneFov / resizeSceneFov
//     never fight across resize, ride blend, pose framing and catch kick;
//   - exit hold: the wave-frame camera and FOV are held through rideBlend's
//     fade and released only at the end, so exiting never pops.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CAMERA_GIMBAL,
  RIDE_CAMERA_EXIT_EPS,
  blendRideLook,
  createRideCameraHold,
  resizeSceneFov,
  resolveCameraFov,
  ridingFov,
  stepCameraGimbal,
  stepRideCameraHold,
  stepSceneFov,
} from "../src/camera-rig.ts";
import { RIDE_CAMERA } from "../src/params.ts";

const DT = 1 / 60;

function wrapPi(a) {
  let w = a % (Math.PI * 2);
  if (w > Math.PI) w -= Math.PI * 2;
  if (w < -Math.PI) w += Math.PI * 2;
  return w;
}

test("gimbal: first frame always returns a non-null frame, snapping even when dt <= 0", () => {
  // Regression: the old gimbal returned prev (last === null) when dt <= 0 on
  // the very first frame, so callers reading gimbal.last! crashed / did null math.
  const input = {
    dt: 0,
    standing: 1,
    turning: false,
    intendedYaw: 0.42,
    intendedPitch: 0.18,
    bodyYaw: -1.5,
    disturbanceRoll: 0.3,
    leanRoll: 0.05,
    boardPitch: 0.2,
    boardHeave: 0.1,
  };
  const step = stepCameraGimbal(null, input);
  assert.ok(step.frame, "first frame has a frame");
  assert.ok(step.state.frame, "state carries a non-null frame");
  assert.equal(step.frame.yaw, 0.42, "snaps to intended yaw");
  assert.equal(step.frame.pitch, 0.18, "snaps to intended pitch");
  assert.ok(Math.abs(step.frame.standing - 1) < 1e-12, "snaps the standing blend");
  assert.ok(Math.abs(step.frame.roll - 0.05) < 1e-12, "standing cancels disturbance, keeps lean");
  assert.ok(step.frame.horizonRollError < 1e-12, "snapped standing horizon is level");

  // Turning first frame snaps to the blended body target (turning = 1).
  const turn = stepCameraGimbal(null, {
    ...input,
    turning: true,
    bodyYaw: 0.9,
  });
  assert.ok(turn.frame, "turning first frame has a frame");
  assert.ok(Math.abs(wrapPi(turn.frame.yaw - 0.9)) < 1e-12, "snaps to body yaw while turning");

  // A zero-dt follow-up step holds the frame (never null, no NaN).
  const hold = stepCameraGimbal(step.state, { ...input, dt: 0, intendedYaw: 2.0 });
  assert.ok(hold.frame, "dt=0 follow-up frame is non-null");
  assert.equal(hold.frame.yaw, step.frame.yaw, "dt=0 holds the last frame");
  assert.equal(hold.frame.roll, step.frame.roll, "dt=0 holds roll");
});

test("gimbal: standing horizon stays level under board roll/pitch/bob while heading follows look", () => {
  let state = stepCameraGimbal(null, {
    dt: DT,
    standing: 1,
    intendedYaw: 0.25,
    intendedPitch: 0.12,
    bodyYaw: -0.4,
    disturbanceRoll: 0,
  }).state;
  // Settle standing blend (already snapped to 1) and pitch.
  for (let i = 0; i < Math.round(1 / DT); i++) {
    state = stepCameraGimbal(state, {
      dt: DT,
      standing: 1,
      intendedYaw: 0.25,
      intendedPitch: 0.12,
      bodyYaw: -0.4,
      disturbanceRoll: 0,
    }).state;
  }
  let maxRollErr = 0;
  let maxPitchErr = 0;
  let maxYawErr = 0;
  let maxRawRoll = 0;
  const frames = Math.round(10 / DT);
  for (let i = 0; i < frames; i++) {
    const t = i * DT;
    const disturbance =
      0.25 * Math.sin(2 * Math.PI * 0.7 * t) + 0.1 * Math.sin(2 * Math.PI * 1.3 * t);
    const boardPitch = 0.2 * Math.sin(2 * Math.PI * 0.5 * t);
    const boardHeave = 0.12 * Math.sin(2 * Math.PI * 1.1 * t);
    const intendedYaw = 0.25 + 0.1 * Math.sin(2 * Math.PI * 0.2 * t);
    const intendedPitch = 0.12 + 0.03 * t / 10;
    const step = stepCameraGimbal(state, {
      dt: DT,
      standing: 1,
      intendedYaw,
      intendedPitch,
      bodyYaw: -1.2, // body far away: no leak outside turns
      disturbanceRoll: disturbance,
      leanRoll: 0.07, // deliberate carve lean must pass through
      boardPitch,
      boardHeave,
    });
    state = step.state;
    const f = step.frame;
    assert.ok(Math.abs(wrapPi(f.yaw - intendedYaw)) < 1e-12, "yaw IS the intended look outside a turn");
    maxRawRoll = Math.max(maxRawRoll, Math.abs(disturbance));
    if (t >= 0.5) {
      maxRollErr = Math.max(maxRollErr, f.horizonRollError);
      maxPitchErr = Math.max(maxPitchErr, f.pitchError);
      maxYawErr = Math.max(maxYawErr, Math.abs(wrapPi(f.yaw - intendedYaw)));
      // Deliberate lean is NOT cancelled while standing.
      assert.ok(Math.abs(f.roll - 0.07) <= 0.02, `standing roll keeps the carve lean (${f.roll})`);
    }
  }
  assert.ok(maxRawRoll > 0.15, `perturbation is well above tolerance (${maxRawRoll.toFixed(3)} rad)`);
  assert.ok(maxRollErr <= 0.02, `standing horizon roll error <= 0.02 rad (${maxRollErr.toFixed(6)})`);
  assert.ok(maxPitchErr <= 0.02, `standing pitch error <= 0.02 rad (${maxPitchErr.toFixed(6)})`);
  assert.ok(maxYawErr < 1e-9, "board tilt/bob never reaches the view heading");

  // Structural rejection: boardPitch/boardHeave do not affect the channels.
  const noTilt = stepCameraGimbal(state, {
    dt: DT,
    standing: 1,
    intendedYaw: 0.25,
    intendedPitch: 0.12,
    bodyYaw: -1.2,
    disturbanceRoll: 0.1,
  });
  const withTilt = stepCameraGimbal(state, {
    dt: DT,
    standing: 1,
    intendedYaw: 0.25,
    intendedPitch: 0.12,
    bodyYaw: -1.2,
    disturbanceRoll: 0.1,
    boardPitch: 0.4,
    boardHeave: 0.3,
  });
  assert.equal(withTilt.frame.yaw, noTilt.frame.yaw);
  assert.equal(withTilt.frame.pitch, noTilt.frame.pitch);
  assert.equal(withTilt.frame.roll, noTilt.frame.roll);

  // Without the standing gimbal the same disturbance tilts the horizon.
  let prone = stepCameraGimbal(null, {
    dt: DT,
    standing: 0,
    intendedYaw: 0,
    intendedPitch: 0,
    bodyYaw: 0,
    disturbanceRoll: 0.25,
  }).state;
  for (let i = 0; i < Math.round(1 / DT); i++) {
    prone = stepCameraGimbal(prone, {
      dt: DT,
      standing: 0,
      intendedYaw: 0,
      intendedPitch: 0,
      bodyYaw: 0,
      disturbanceRoll: 0.25,
    }).state;
  }
  assert.ok(Math.abs(prone.frame.roll - 0.25) < 1e-9, "prone keeps the classic roll sway");
});

test("gimbal: turn-around camera follows the body heading monotonically without overshoot", () => {
  const omega = 0.8;
  let state = stepCameraGimbal(null, {
    dt: DT,
    standing: 0,
    turning: true,
    intendedYaw: 0,
    intendedPitch: 0,
    bodyYaw: 0,
    disturbanceRoll: 0,
  }).state;
  let bodyYaw = 0;
  let prevYaw = state.frame.yaw;
  for (let i = 0; i < Math.round(4 / DT); i++) {
    bodyYaw += omega * DT;
    const step = stepCameraGimbal(state, {
      dt: DT,
      standing: 0,
      turning: true,
      intendedYaw: 0,
      intendedPitch: 0,
      bodyYaw,
      disturbanceRoll: 0,
    });
    state = step.state;
    const dyaw = wrapPi(step.frame.yaw - prevYaw);
    assert.ok(dyaw >= -1e-9, `camera yaw monotone through the turn (dyaw ${dyaw})`);
    if ((i + 1) * DT >= 1) {
      assert.ok(
        Math.abs(step.frame.yawVel - omega) <= 0.05,
        `camera yaw velocity ${step.frame.yawVel.toFixed(4)} follows body ${omega}`,
      );
    }
    prevYaw = step.frame.yaw;
  }
  const bodyEnd = bodyYaw;
  let maxOver = 0;
  for (let i = 0; i < Math.round(2 / DT); i++) {
    const step = stepCameraGimbal(state, {
      dt: DT,
      standing: 0,
      turning: true,
      intendedYaw: 0,
      intendedPitch: 0,
      bodyYaw: bodyEnd,
      disturbanceRoll: 0,
    });
    state = step.state;
    maxOver = Math.max(maxOver, wrapPi(step.frame.yaw - bodyEnd));
  }
  assert.ok(maxOver <= 0.01, `no overshoot past body heading (${maxOver.toFixed(5)})`);
  assert.ok(Math.abs(wrapPi(state.frame.yaw - bodyEnd)) <= 0.05, "settles on body heading");
  assert.ok(CAMERA_GIMBAL.yawTau > 0 && CAMERA_GIMBAL.standingTau > 0);
});

test("FOV authority: ridingFov stays monotonic/clamped and the resolver unifies every writer", () => {
  assert.equal(ridingFov(16 / 9, 0), 68);
  assert.equal(ridingFov(9 / 16, 0), 80);
  assert.equal(ridingFov(16 / 9, 1), RIDE_CAMERA.fovLandscape);
  assert.equal(ridingFov(9 / 16, 1), RIDE_CAMERA.fovPortrait);
  assert.equal(ridingFov(16 / 9, 5), ridingFov(16 / 9, 1));
  assert.equal(ridingFov(16 / 9, -2), ridingFov(16 / 9, 0));

  // Non-ride framing + kick when there is no wave-frame FOV.
  const baseInput = {
    aspect: 16 / 9,
    monkey: false,
    rideBlend: 0,
    nonRideFov: 71.5,
    rideFov: null,
    kick: 1.25,
  };
  assert.equal(resolveCameraFov(baseInput), 71.5 + 1.25);

  // Wave-frame FOV blends with smoothstep(rideBlend), kick on top.
  const mid = resolveCameraFov({ ...baseInput, rideBlend: 0.5, rideFov: 84 });
  assert.ok(Math.abs(mid - (71.5 + (84 - 71.5) * 0.5 + 1.25)) < 1e-12);
  assert.equal(resolveCameraFov({ ...baseInput, rideBlend: 1, rideFov: 84 }), 84 + 1.25);
  assert.equal(resolveCameraFov({ ...baseInput, rideBlend: 0, rideFov: 84 }), 71.5 + 1.25);

  // Monkey view keeps the plain ridingFov and no kick.
  assert.equal(
    resolveCameraFov({ ...baseInput, monkey: true, rideBlend: 0.5, kick: 3 }),
    ridingFov(16 / 9, 0.5),
  );

  // Resize mid-ride re-evaluates the same stored inputs at the new aspect:
  // one step, exactly equal to the authority, never fighting the ride blend.
  let state = stepSceneFov(null, {
    aspect: 16 / 9,
    monkey: false,
    rideBlend: 0.4,
    nonRideFov: 70,
    rideFov: 84,
    kick: 2,
  });
  const resized = resizeSceneFov(state, 9 / 16);
  assert.ok(resized.state, "resize keeps the FOV state");
  assert.ok(Math.abs(resized.fov - resolveCameraFov({ ...state.input, aspect: 9 / 16 })) < 1e-12);
  assert.equal(resized.state.input.aspect, 9 / 16);
  // Resize output is continuous with a normal frame at the same inputs/aspect.
  const nextFrame = stepSceneFov(state, {
    ...state.input,
    aspect: 9 / 16,
    rideBlend: 0.4,
    kick: 2,
  });
  assert.ok(Math.abs(nextFrame.fov - resized.fov) < 1e-12, "resize and update agree exactly");
  // First resize before any frame still uses the same ridingFov authority.
  assert.equal(resizeSceneFov(null, 16 / 9).fov, ridingFov(16 / 9, 0));

  // Ride transition continuity: no jump across rideBlend 0 -> 1 with kick.
  let prev = resolveCameraFov({ ...baseInput, rideBlend: 0, rideFov: 84 });
  let maxStep = 0;
  for (let i = 1; i <= 120; i++) {
    const b = i / 120;
    const fov = resolveCameraFov({
      ...baseInput,
      rideBlend: b,
      nonRideFov: 71.5 - 3.5 * b,
      rideFov: 84,
    });
    maxStep = Math.max(maxStep, Math.abs(fov - prev));
    prev = fov;
  }
  assert.ok(maxStep < 1.5, `FOV transition steps stay smooth (max ${maxStep.toFixed(3)} deg)`);
});

test("exit hold: wave-frame look and FOV are held through the fade and release without a pop", () => {
  const base = { yaw: 0.4, pitch: 0.15 };
  const live = { lookYaw: 1.1, lookPitch: 0.3, fov: 84 };
  let state = createRideCameraHold();
  let hold = stepRideCameraHold(state, { rideBlend: 1, live });
  state = hold.state;
  assert.ok(hold.frame, "hold captures the live wave-frame camera");
  assert.equal(hold.weight, 1);
  assert.ok(Math.abs(blendRideLook(base, hold.frame, hold.weight).yaw - 1.1) < 1e-12);

  // Exit: rideBlend decays with the blend time constant, the wave id is gone
  // (live = null). The old scene dropped the wave-frame camera at rideBlend
  // ~1 (a pop); the hold keeps the frame until the fade completes.
  let prevLook = blendRideLook(base, hold.frame, hold.weight);
  let prevFov = resolveCameraFov({
    aspect: 16 / 9,
    monkey: false,
    rideBlend: 1,
    nonRideFov: 71.5,
    rideFov: hold.frame.fov,
    kick: 0,
  });
  let maxYawStep = 0;
  let maxPitchStep = 0;
  let maxFovStep = 0;
  let releasedAt = -1;
  let rideBlend = 1;
  let sawHeldFrame = false;
  for (let i = 0; i < 600; i++) {
    rideBlend += (0 - rideBlend) * (1 - Math.exp(-DT / RIDE_CAMERA.blendTau));
    if (rideBlend < RIDE_CAMERA_EXIT_EPS) rideBlend = 0;
    const step = stepRideCameraHold(state, { rideBlend, live: null });
    state = step.state;
    const look = blendRideLook(base, step.frame, step.weight);
    const fov = resolveCameraFov({
      aspect: 16 / 9,
      monkey: false,
      rideBlend,
      nonRideFov: 71.5,
      rideFov: step.frame ? step.frame.fov : null,
      kick: 0,
    });
    if (step.frame) sawHeldFrame = true;
    maxYawStep = Math.max(maxYawStep, Math.abs(wrapPi(look.yaw - prevLook.yaw)));
    maxPitchStep = Math.max(maxPitchStep, Math.abs(look.pitch - prevLook.pitch));
    maxFovStep = Math.max(maxFovStep, Math.abs(fov - prevFov));
    prevLook = look;
    prevFov = fov;
    if (!step.frame && releasedAt < 0) releasedAt = rideBlend;
    if (releasedAt >= 0) {
      assert.equal(step.weight, 0, "released frame has zero weight");
      assert.equal(fov, 71.5, "released FOV is the normal framing");
      break;
    }
  }
  assert.ok(sawHeldFrame, "the wave-frame camera was held through the fade");
  assert.ok(releasedAt === 0, `released only after the fade completes (rideBlend ${releasedAt})`);
  assert.ok(maxYawStep < 0.08, `exit yaw is continuous (max step ${maxYawStep.toFixed(5)} rad)`);
  assert.ok(maxPitchStep < 0.02, `exit pitch is continuous (max step ${maxPitchStep.toFixed(5)} rad)`);
  // A no-hold exit would drop the full wave-frame FOV in one frame (~12.5 deg);
  // the smoothstep-held fade stays well under 1 deg/frame at 60 Hz.
  assert.ok(maxFovStep < 1.0, `exit FOV is continuous (max step ${maxFovStep.toFixed(5)} deg)`);
  // The last frame never pops: blended yaw is essentially the normal look.
  assert.ok(Math.abs(wrapPi(prevLook.yaw - base.yaw)) < 1e-3);
  assert.ok(Math.abs(prevLook.pitch - base.pitch) < 1e-3);

  // After the fade the hold is empty; a live frame with rideBlend=0 is ignored.
  const after = stepRideCameraHold(state, { rideBlend: 0, live });
  assert.equal(after.frame, null);
  assert.equal(after.weight, 0);

  // Yaw blend wraps the shortest arc across the +/-PI cut.
  const wrapped = blendRideLook({ yaw: Math.PI - 0.1, pitch: 0 }, { lookYaw: -Math.PI + 0.1, lookPitch: 0, fov: 80 }, 0.5);
  assert.ok(Math.abs(Math.abs(wrapped.yaw) - Math.PI) < 0.1, "yaw blend takes the short arc");
});
