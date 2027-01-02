// Phone framing for the riding camera (branch ride-camera-phone-b).
//
// A phone held in portrait is ~0.46 aspect. The riding camera is rectilinear,
// so the horizontal field of view follows from the vertical one and the
// aspect: at the ride's 94 deg vertical FOV a 390x844 phone only gets ~53 deg
// horizontally (against ~116 deg on a 16:9 desktop), which pushed the wave the
// rider is on (the arm / shoulder just ahead down the line) onto the very edge
// of the frame - effectively invisible.
//
// This file covers the fix:
//   1. the HFOV arithmetic for portrait / phone-landscape / desktop aspects,
//   2. the aspect-driven vertical FOV adaptation and its clamps,
//   3. the composition yaw offset toward the wave-arm side (scaling,
//      monotonicity, tapering to ~0 in wide landscape),
//   4. the wave arm and the exit wave projecting inside the frustum with a
//      margin in BOTH phone orientations, on real scripted ride frames,
//   5. smooth resize / orientation changes (no jumps, no jitter).

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  RIDE_CAMERA_FRAME,
  adaptedRideFov,
  armYawOffset,
  aspectToOrientation,
  computeRideCameraFrame,
  createRideCameraState,
  fovForHfov,
  hfovForFov,
  projectPoint,
  rideCameraConfig,
  stepRideCamera,
  wrapAngle,
  RIDER_EYE_ABOVE_SURF,
} from "../src/ride-camera.ts";
import { standingBodyPose, CALM_WATERLINE_Y } from "../src/body-pose.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, setOutcomeOverride, stepSurfer } from "../src/surfer.ts";
import { WaveField, sampleWave } from "../src/wave.ts";

const P = { ...DEFAULT_PARAMS };
const PHONE_PORTRAIT = 390 / 844; // 0.4621
const PHONE_LANDSCAPE = 844 / 390; // 2.1641
const DESKTOP = 16 / 9; // 1.7778
const VIEW = 320;
const DT = 1 / 60;
const idle = () => idleFrame();
const down = (dx = 0) => buildDragFrame(true, dx, 180, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);

/** NDC margin the wave anchors must keep inside the frame edge. */
const FRAME_MARGIN = 0.9;

// ---------------------------------------------------------------------------
// A real scripted ride on the real seeded WaveField.
// ---------------------------------------------------------------------------

/**
 * Scripted production journey on the real field: turn, wait, lie down, chase,
 * catch and ride. Returns up to `maxFrames` consecutive RIDING frames with
 * the wave geometry the rider is actually on.
 */
function rideFrames(maxFrames = 6) {
  const field = new WaveField(P, "naive-player");
  setOutcomeOverride(() => "ride");
  const out = [];
  outer: for (const wave of field.wavesAt(40)) {
    if (wave.quality !== "good" && wave.quality !== "exceptional") continue;
    let state = createSurfer();
    let t = wave.arrival - 6.8;
    let phase = "turn";
    for (let i = 0; i < 60 * 90 && out.length < maxFrames; i++) {
      let frame = idle();
      if (state.mode !== "RIDING" && state.mode !== "TAKEOFF") {
        if (phase === "turn") {
          if (state.mode === "LINEUP" || state.mode === "TURNING") frame = down(0);
          else if (state.mode === "SITTING") frame = state.turnDisconnected ? idle() : down(0);
          else phase = "chase";
        } else if (phase === "chase") {
          if (state.mode === "READY" || state.mode === "LIE_DOWN") frame = up();
        }
      }
      state = stepSurfer(state, frame, DT, t, field, P).state;
      t += DT;
      if (state.mode !== "RIDING") continue;
      const rideWave = state.rideWave;
      if (!rideWave) continue;
      // Eye height follows the wave surface under the board, exactly like the
      // scene's standing eye: the standing skeleton eye anchor above the
      // board, measured from the local sea surface (derived, not hardcoded).
      const surf =
        sampleWave(rideWave, state.locomotion.x, state.locomotion.z, t).height +
        RIDER_EYE_ABOVE_SURF;
      out.push({
        t,
        wave: rideWave,
        rider: {
          x: state.locomotion.x,
          y: surf,
          z: state.locomotion.z,
          yaw: state.locomotion.yaw,
        },
        gazeYaw: state.pose.gazeYaw,
        gazePitch: state.pose.gazePitch,
        zone: state.riding?.zone,
        peelOffset: state.riding?.peelOffset,
        kickOut: state.riding?.kickOut !== null && state.riding?.kickOut !== undefined,
      });
    }
    if (out.length >= maxFrames) break outer;
  }
  return out;
}

function cameraInput(ride, aspect) {
  return {
    dt: DT,
    t: ride.t,
    aspect,
    rider: ride.rider,
    wave: ride.wave,
    params: P,
    gazeYaw: ride.gazeYaw,
    gazePitch: ride.gazePitch,
    glanceYaw: 0,
    lookPitchOffset: 0,
    zone: ride.zone,
    peelOffset: ride.peelOffset,
    kickOut: ride.kickOut,
  };
}

function ndcOf(frame, aspect, point) {
  return projectPoint(point, {
    position: frame.eye,
    yaw: frame.lookYaw,
    pitch: frame.lookPitch,
    fov: frame.fov,
    aspect,
  });
}

// ---------------------------------------------------------------------------
// 1. HFOV arithmetic
// ---------------------------------------------------------------------------

test("phone camera: HFOV follows the vertical FOV and the viewport aspect", () => {
  // Documented "before" numbers: the designed vertical FOV only.
  assert.ok(Math.abs(hfovForFov(94, PHONE_PORTRAIT) - 52.72) < 0.02, "portrait HFOV before ~52.7 deg");
  assert.ok(Math.abs(hfovForFov(84, DESKTOP) - 116.01) < 0.02, "desktop HFOV ~116 deg");
  assert.ok(Math.abs(hfovForFov(84, PHONE_LANDSCAPE) - 125.67) < 0.02, "phone landscape HFOV ~125.7 deg");
  // HFOV is strictly increasing in the aspect for a fixed vertical FOV.
  let last = -1;
  for (let a = 0.3; a <= 3; a += 0.02) {
    const h = hfovForFov(84, a);
    assert.ok(h > last, "HFOV must grow with the aspect");
    last = h;
  }
  // ... and the inverse relation holds: a fixed HFOV needs a wider vertical
  // FOV as the aspect narrows.
  assert.ok(fovForHfov(90, PHONE_PORTRAIT) > fovForHfov(90, PHONE_LANDSCAPE));
  assert.ok(Math.abs(hfovForFov(fovForHfov(90, 1.5), 1.5) - 90) < 1e-6, "fov/hfov round trip");
  // A wider vertical FOV never narrows the horizontal one.
  assert.ok(hfovForFov(112, PHONE_PORTRAIT) > hfovForFov(94, PHONE_PORTRAIT));
});

test("phone camera: the vertical FOV is adapted to the aspect and clamped", () => {
  // Wide aspects keep the designed vertical FOV (the landscape composition is
  // untouched: same vFOV, same HFOV).
  assert.equal(adaptedRideFov(84, PHONE_LANDSCAPE), 84);
  assert.equal(adaptedRideFov(84, DESKTOP), 84);
  // Narrow aspects widen it until the horizontal floor is reached...
  const portrait = adaptedRideFov(94, PHONE_PORTRAIT);
  assert.ok(portrait > 94, "portrait widens the vertical framing");
  assert.ok(hfovForFov(portrait, PHONE_PORTRAIT) >= RIDE_CAMERA_FRAME.minHFOV - 1e-9);
  // ... but never past the rectilinear ceiling (no fisheye).
  assert.ok(portrait <= RIDE_CAMERA_FRAME.maxVFOV + 1e-9);
  assert.ok(adaptedRideFov(94, 0.1) <= RIDE_CAMERA_FRAME.maxVFOV + 1e-9);
  // The adaptation is monotonic in the aspect and never narrows.
  let last = Infinity;
  for (let a = 0.2; a <= 2.5; a += 0.01) {
    const f = adaptedRideFov(94, a);
    assert.ok(f <= last + 1e-9, "the adapted fov must not grow with the aspect");
    assert.ok(f >= 94, "the adapted fov never narrows below the designed fov");
    last = f;
  }
  // The config exposes both the designed and the adapted values.
  const portraitCfg = rideCameraConfig(P, 0, PHONE_PORTRAIT);
  const landscapeCfg = rideCameraConfig(P, 1, PHONE_LANDSCAPE);
  assert.equal(portraitCfg.baseFov, 94);
  assert.equal(landscapeCfg.baseFov, 84);
  assert.equal(landscapeCfg.fov, 84);
  assert.ok(portraitCfg.hfov >= RIDE_CAMERA_FRAME.minHFOV);
  assert.ok(Math.abs(landscapeCfg.hfov - hfovForFov(84, PHONE_LANDSCAPE)) < 1e-9);
});

// ---------------------------------------------------------------------------
// 2. Composition yaw offset
// ---------------------------------------------------------------------------

test("phone camera: the arm-side composition offset scales with the aspect and tapers out", () => {
  // Full strength in portrait, ~0 in wide landscape / desktop.
  assert.ok(Math.abs(armYawOffset(PHONE_PORTRAIT) - RIDE_CAMERA_FRAME.maxArmOffset) < 1e-9);
  assert.equal(armYawOffset(PHONE_LANDSCAPE), 0);
  assert.equal(armYawOffset(DESKTOP), 0);
  assert.equal(armYawOffset(3), 0);
  // Monotonically non-increasing as the frame gets wider.
  let last = Infinity;
  for (let a = 0.2; a <= 3; a += 0.01) {
    const o = armYawOffset(a);
    assert.ok(o <= last + 1e-12, "the offset must not grow with the aspect");
    assert.ok(o >= 0, "the offset never turns the other way");
    last = o;
  }
  // Continuous: no step at the taper edges.
  for (const edge of [RIDE_CAMERA_FRAME.narrowAspect, RIDE_CAMERA_FRAME.wideAspect]) {
    const before = armYawOffset(edge - 1e-4);
    const after = armYawOffset(edge + 1e-4);
    assert.ok(Math.abs(before - after) < 1e-3, "the offset taper must be continuous");
  }
  // The offset is what turns the aim toward the wave-arm side: on a real ride
  // the arm anchor moves toward the frame centre in portrait and stays put in
  // the wide aspects.
  const rides = rideFrames(3);
  assert.ok(rides.length >= 2, "the scripted journey must produce riding frames");
  for (const ride of rides) {
    const portrait = computeRideCameraFrame(cameraInput(ride, PHONE_PORTRAIT));
    const landscape = computeRideCameraFrame(cameraInput(ride, PHONE_LANDSCAPE));
    assert.ok(portrait.config.armOffset > 0.05, "portrait applies the arm-side offset");
    assert.equal(landscape.config.armOffset, 0, "wide aspects apply no offset");
    const pArm = ndcOf(portrait, PHONE_PORTRAIT, portrait.points.arm);
    const lArm = ndcOf(landscape, PHONE_LANDSCAPE, landscape.points.arm);
    assert.ok(pArm && lArm);
    // Compare the ANGULAR offset from the aim (the NDC depends on the aspect,
    // and the portrait frame is deliberately much narrower).
    const angle = (ndc, frame, aspect) =>
      Math.atan(ndc.x * Math.tan((frame.fov * Math.PI) / 360) * aspect);
    assert.ok(
      Math.abs(angle(pArm, portrait, PHONE_PORTRAIT)) <
        Math.abs(angle(lArm, landscape, PHONE_LANDSCAPE)) + 1e-6,
      "the portrait offset must turn the aim toward the wave arm",
    );
    // The offset turns toward the arm, so the arm keeps its (positive) side.
    assert.ok(pArm.x > 0, "the wave arm stays on the peel side of the frame");
  }
});

// ---------------------------------------------------------------------------
// 3. Visibility guarantee on real ride frames
// ---------------------------------------------------------------------------

test("phone camera: the synthetic ride eye uses the standing skeleton eye height", () => {
  const poseEye = standingBodyPose(false, 0).eye.y;
  assert.ok(
    Math.abs(RIDER_EYE_ABOVE_SURF - (poseEye - CALM_WATERLINE_Y)) < 1e-9,
    `RIDER_EYE_ABOVE_SURF ${RIDER_EYE_ABOVE_SURF} must derive from the standing skeleton eye ${poseEye}`,
  );
});

test("phone camera: the wave arm and the exit wave stay inside the frame in both phone orientations", () => {
  const rides = rideFrames(6);
  assert.ok(rides.length >= 3, "the scripted journey must produce riding frames");
  for (const ride of rides) {
    for (const [label, aspect] of [["portrait", PHONE_PORTRAIT], ["landscape", PHONE_LANDSCAPE]]) {
      const frame = computeRideCameraFrame(cameraInput(ride, aspect));
      for (const key of ["arm", "exit"]) {
        const ndc = ndcOf(frame, aspect, frame.points[key]);
        assert.ok(ndc, `${label}: ${key} anchor is behind the camera`);
        assert.ok(
          Math.abs(ndc.x) <= FRAME_MARGIN,
          `${label}: ${key} x=${ndc.x.toFixed(3)} outside the ${FRAME_MARGIN} margin`,
        );
        assert.ok(
          Math.abs(ndc.y) <= FRAME_MARGIN,
          `${label}: ${key} y=${ndc.y.toFixed(3)} outside the ${FRAME_MARGIN} margin`,
        );
      }
      // The rider / pocket / upcoming face stay framed as well.
      for (const key of ["rider", "pocket", "upcoming"]) {
        const ndc = ndcOf(frame, aspect, frame.points[key]);
        assert.ok(ndc, `${label}: ${key} is behind the camera`);
        assert.ok(Math.abs(ndc.x) <= FRAME_MARGIN, `${label}: ${key} x=${ndc.x.toFixed(3)}`);
        assert.ok(Math.abs(ndc.y) <= FRAME_MARGIN, `${label}: ${key} y=${ndc.y.toFixed(3)}`);
      }
    }
  }
});

test("phone camera: portrait keeps the wave arm clear of the frame edge (the 'before' regression)", () => {
  const rides = rideFrames(3);
  assert.ok(rides.length >= 2);
  for (const ride of rides) {
    const frame = computeRideCameraFrame(cameraInput(ride, PHONE_PORTRAIT));
    const arm = ndcOf(frame, PHONE_PORTRAIT, frame.points.arm);
    assert.ok(arm);
    // Before the fix the arm sat at NDC x ~0.88 (the very edge of a 52.7 deg
    // horizontal FOV) and read as invisible; it must now sit well inside.
    assert.ok(Math.abs(arm.x) <= 0.55, `wave arm still hugs the edge (x=${arm.x.toFixed(3)})`);
    // The "before" pose: the designed vertical FOV and no composition offset.
    const before = {
      eye: frame.eye,
      lookYaw: wrapAngle(frame.lookYaw + frame.config.armOffset * frame.frame.peelDir),
      lookPitch: frame.lookPitch,
      fov: frame.config.baseFov,
    };
    const beforeArm = ndcOf(before, PHONE_PORTRAIT, frame.points.arm);
    assert.ok(beforeArm);
    assert.ok(
      Math.abs(beforeArm.x) > Math.abs(arm.x),
      "the fix must measurably pull the wave arm toward the frame centre",
    );
  }
});

// ---------------------------------------------------------------------------
// 4. Smooth resize / orientation changes
// ---------------------------------------------------------------------------

test("phone camera: a portrait/landscape rotation eases the fov and the aim without jumps", () => {
  const rides = rideFrames(1);
  assert.ok(rides.length >= 1);
  const ride = rides[0];
  const portraitInput = cameraInput(ride, PHONE_PORTRAIT);
  const landscapeInput = cameraInput(ride, PHONE_LANDSCAPE);

  // Start settled in portrait, then rotate the phone to landscape.
  let state = createRideCameraState(portraitInput);
  const portraitTarget = computeRideCameraFrame(portraitInput);
  assert.ok(Math.abs(state.fov - portraitTarget.fov) < 1e-9, "the first frame is already settled");

  let prevYaw = state.lookYaw;
  let prevFov = state.fov;
  let maxYawStep = 0;
  let maxFovStep = 0;
  for (let i = 0; i < 240; i++) {
    state = stepRideCamera(state, landscapeInput);
    const dYaw = Math.abs(wrapAngle(state.lookYaw - prevYaw));
    const dFov = Math.abs(state.fov - prevFov);
    assert.ok(dYaw < 0.06, `yaw jumped ${dYaw.toFixed(4)} rad on rotation frame ${i}`);
    assert.ok(dFov < 3.0, `fov jumped ${dFov.toFixed(3)} deg on rotation frame ${i}`);
    maxYawStep = Math.max(maxYawStep, dYaw);
    maxFovStep = Math.max(maxFovStep, dFov);
    prevYaw = state.lookYaw;
    prevFov = state.fov;
  }
  const landscapeTarget = computeRideCameraFrame(landscapeInput);
  assert.ok(Math.abs(state.fov - landscapeTarget.fov) < 0.2, "the fov converges to the landscape value");
  assert.ok(Math.abs(wrapAngle(state.lookYaw - landscapeTarget.lookYaw)) < 0.05);
  assert.ok(maxFovStep > 0.1, "the rotation must actually change the fov");
  assert.ok(maxYawStep > 0.001, "the rotation must actually change the aim");

  // A resize that flickers between the two aspects never produces a jump.
  let flick = createRideCameraState(portraitInput);
  let flickPrev = flick.lookYaw;
  for (let i = 0; i < 300; i++) {
    const aspect = i % 2 === 0 ? PHONE_PORTRAIT : PHONE_LANDSCAPE;
    flick = stepRideCamera(flick, cameraInput(ride, aspect));
    const d = Math.abs(wrapAngle(flick.lookYaw - flickPrev));
    assert.ok(d < 0.25, `yaw jumped ${d.toFixed(3)} rad on flickered resize frame ${i}`);
    assert.ok(Number.isFinite(flick.fov) && flick.fov > 0);
    flickPrev = flick.lookYaw;
  }
});

test("phone camera: the aspect adaptation is continuous around square", () => {
  // No discontinuity in the fov or the offset when the aspect crosses 1.
  let prevFov = adaptedRideFov(94, 0.98);
  let prevOffset = armYawOffset(0.98);
  for (let a = 0.98; a <= 1.5; a += 0.002) {
    const f = adaptedRideFov(94, a);
    const o = armYawOffset(a);
    assert.ok(Math.abs(f - prevFov) < 1.0, `fov stepped ${(f - prevFov).toFixed(3)} deg at aspect ${a}`);
    assert.ok(Math.abs(o - prevOffset) < 0.02, `offset stepped at aspect ${a}`);
    prevFov = f;
    prevOffset = o;
  }
  // The orientation blend still maps the phone aspects to the two ends.
  assert.equal(aspectToOrientation(PHONE_PORTRAIT), 0);
  assert.equal(aspectToOrientation(PHONE_LANDSCAPE), 1);
});
