// Route 2 — wave-frame riding camera framing, portrait/landscape, damping.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS, RIDE_CAMERA } from "../src/params.ts";
import {
  aspectToOrientation,
  adaptedRideFov,
  computeRideCameraFrame,
  createRideCameraState,
  projectPoint,
  rideCameraConfig,
  stepRideCamera,
} from "../src/ride-camera.ts";
import { RIDE_CAMERA_FRAME } from "../src/ride-camera.ts";
import { createWave, waveCrestZ } from "../src/wave.ts";

const P = { ...DEFAULT_PARAMS };
const LANDSCAPE = 16 / 9;
const PORTRAIT = 9 / 16;

function makeWave(overrides = {}) {
  return createWave({
    id: "route2-camera-wave",
    seed: "route2",
    arrival: 100,
    height: 1.5,
    period: 10,
    peelAngle: 55,
    peelSpeed: 1.4,
    steepness: 0.8,
    shoulderLength: 60,
    consistency: 0.9,
    peakX: 10,
    peelDir: -1,
    quality: "good",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
    ...overrides,
  });
}

function cameraInput(wave, overrides = {}) {
  const t = wave.breakStart + 4;
  const front = Math.max(wave.peelSpeed, 0.05) * Math.max(0, t - wave.breakStart);
  const peelDir = wave.peelDir >= 0 ? 1 : -1;
  const offset = overrides.peelOffset ?? P.peelPocketOffset;
  const x = wave.peakX + peelDir * (front + offset);
  const z = waveCrestZ(wave, t) + 3.2;
  return {
    dt: 1 / 60,
    t,
    aspect: LANDSCAPE,
    rider: { x, y: 2.05, z, yaw: Math.PI },
    wave,
    params: P,
    gazeYaw: Math.PI,
    gazePitch: 0.135,
    glanceYaw: 0,
    lookPitchOffset: 0,
    zone: "pocket",
    peelOffset: offset,
    kickOut: false,
    ...overrides,
  };
}

function safeCheck(frame, aspect, label, margin = frame.config.safeMargin) {
  const safe = Math.min(Math.max(margin, 0.3), 0.96) * 0.97;
  const pose = {
    position: frame.eye,
    yaw: frame.lookYaw,
    pitch: frame.lookPitch,
    fov: frame.fov,
    aspect,
  };
  for (const key of ["rider", "pocket", "upcoming"]) {
    const ndc = projectPoint(frame.points[key], pose);
    assert.ok(ndc, `${label}: ${key} point is behind the camera`);
    assert.ok(
      Math.abs(ndc.x) <= safe + 0.02,
      `${label}: ${key} x=${ndc.x.toFixed(3)} outside safe ${safe.toFixed(3)}`,
    );
    assert.ok(
      Math.abs(ndc.y) <= safe + 0.02,
      `${label}: ${key} y=${ndc.y.toFixed(3)} outside safe ${safe.toFixed(3)}`,
    );
  }
}

test("route2 camera: portrait and landscape configs use distinct look-ahead, fov and damping", () => {
  const wave = makeWave();
  const landscape = computeRideCameraFrame(cameraInput(wave, { aspect: LANDSCAPE }), 1);
  const portrait = computeRideCameraFrame(cameraInput(wave, { aspect: PORTRAIT }), 0);
  assert.ok(Math.abs(landscape.config.lookAhead - P.camLookAheadLandscape) < 1e-9);
  assert.ok(Math.abs(portrait.config.lookAhead - P.camLookAheadPortrait) < 1e-9);
  assert.ok(landscape.config.lookAhead > portrait.config.lookAhead, "landscape looks further ahead");
  // The designed per-orientation vertical FOV is unchanged; the used FOV is
  // the designed one adapted to the viewport aspect (the phone framing fix),
  // so portrait widens vertically to keep a sensible horizontal FOV.
  assert.ok(Math.abs(landscape.config.baseFov - RIDE_CAMERA.fovLandscape) < 1e-9);
  assert.ok(Math.abs(portrait.config.baseFov - RIDE_CAMERA.fovPortrait) < 1e-9);
  assert.ok(Math.abs(landscape.config.fov - RIDE_CAMERA.fovLandscape) < 1e-9);
  assert.ok(Math.abs(portrait.config.fov - adaptedRideFov(RIDE_CAMERA.fovPortrait, PORTRAIT)) < 1e-9);
  assert.ok(portrait.config.fov >= RIDE_CAMERA.fovPortrait, "portrait never narrows the vertical framing");
  assert.ok(portrait.config.hfov >= RIDE_CAMERA_FRAME.minHFOV, "portrait keeps the horizontal fov floor");
  assert.ok(portrait.config.fov > landscape.config.fov, "portrait has a wider vertical framing");
  assert.ok(landscape.config.damping < portrait.config.damping, "landscape follows tighter");
  assert.ok(landscape.config.safeMargin > 0.5 && portrait.config.safeMargin > 0.5);
  // Zoom widens/narrows the fov monotonically.
  const zoomed = rideCameraConfig({ ...P, camZoomLandscape: 1.25 }, 1);
  assert.ok(zoomed.fov < landscape.config.fov);
  const widened = rideCameraConfig({ ...P, camZoomPortrait: 0.8 }, 0);
  assert.ok(widened.fov > portrait.config.fov);
  // Aspect mapping is continuous through square.
  assert.equal(aspectToOrientation(0.5), 0);
  assert.equal(aspectToOrientation(2), 1);
  assert.ok(aspectToOrientation(0.9) > 0 && aspectToOrientation(0.9) < 1);
  assert.ok(Math.abs(aspectToOrientation(1) - 0.5) < 0.01);
  let last = -1;
  for (let a = 0.4; a <= 2.2; a += 0.02) {
    const o = aspectToOrientation(a);
    assert.ok(o >= last - 1e-9, "orientation mapping must be monotonic");
    last = o;
  }
  // fov interpolates smoothly around square (at a square viewport the aspect
  // adaptation is inert, so the orientation blend alone drives the fov).
  const mid = rideCameraConfig(P, aspectToOrientation(1), 1);
  assert.ok(mid.fov > landscape.config.fov && mid.fov < portrait.config.baseFov);
});

test("route2 camera: landscape framing keeps rider, pocket and upcoming face inside the safe area", () => {
  const wave = makeWave();
  for (const offset of [1, 3, P.peelPocketOffset, 9, 16, 24, -2]) {
    const input = cameraInput(wave, { aspect: LANDSCAPE, peelOffset: offset });
    const frame = computeRideCameraFrame(input, 1);
    safeCheck(frame, LANDSCAPE, `landscape offset ${offset}`);
    assert.ok(frame.fov > 40 && frame.fov < 118);
    assert.ok(Number.isFinite(frame.lookYaw) && Number.isFinite(frame.lookPitch));
    // Look-ahead points along the peel direction and is actually in front of
    // the camera (positive depth, bigger than the rider point).
    const pose = { position: frame.eye, yaw: frame.lookYaw, pitch: frame.lookPitch, fov: frame.fov, aspect: LANDSCAPE };
    const upcoming = projectPoint(frame.points.upcoming, pose);
    const pocket = projectPoint(frame.points.pocket, pose);
    const rider = projectPoint(frame.points.rider, pose);
    assert.ok(upcoming.depth > rider.depth && pocket.depth > 0, "key points should be ahead of the eye");
    const dx = frame.points.upcoming.x - frame.eye.x;
    assert.ok(dx * frame.frame.peelDir > 0, "upcoming face must lie ahead along the peel direction");
    assert.ok(frame.frame.lookAheadAlong >= 4, "landscape should look ahead of the rider");
  }
});

test("route2 camera: portrait framing keeps all key points inside the safe area", () => {
  const wave = makeWave();
  for (const offset of [1, 3, P.peelPocketOffset, 9, 16, 24, -2]) {
    const input = cameraInput(wave, { aspect: PORTRAIT, peelOffset: offset });
    const frame = computeRideCameraFrame(input, 0);
    safeCheck(frame, PORTRAIT, `portrait offset ${offset}`);
    assert.ok(frame.fov > RIDE_CAMERA.fovLandscape, "portrait frame is wider vertically");
  }
  const portrait = computeRideCameraFrame(cameraInput(wave, { aspect: PORTRAIT }), 0);
  const landscape = computeRideCameraFrame(cameraInput(wave, { aspect: LANDSCAPE }), 1);
  // Portrait looks less far ahead (smaller world-space lead) but still ahead.
  assert.ok(portrait.frame.lookAheadAlong < landscape.frame.lookAheadAlong);
  assert.ok(portrait.frame.lookAheadAlong > 2.5);
});

test("route2 camera: gaze, glance, turning and kick-out are all framed safely", () => {
  const wave = makeWave();
  const cases = [
    { label: "turn", gazeYaw: Math.PI + 0.8 },
    { label: "turn other way", gazeYaw: Math.PI - 0.8 },
    { label: "glance", glanceYaw: 0.9 },
    { label: "glance other way", glanceYaw: -0.9 },
    { label: "look up", lookPitchOffset: -0.25 },
    { label: "look down", lookPitchOffset: 0.35 },
    { label: "kick-out", kickOut: true, gazeYaw: Math.PI + 0.6 },
    { label: "shoulder zone", zone: "shoulder", peelOffset: 11 },
    { label: "tail zone", zone: "tail", peelOffset: -1.5 },
  ];
  for (const aspect of [LANDSCAPE, PORTRAIT]) {
    for (const c of cases) {
      const input = cameraInput(wave, { aspect, ...c });
      const frame = computeRideCameraFrame(input);
      safeCheck(frame, aspect, `${c.label} @ ${aspect === LANDSCAPE ? "landscape" : "portrait"}`);
    }
  }
  // Glance shifts the aim in the glance direction but keeps the ride framed.
  const left = computeRideCameraFrame(cameraInput(wave, { aspect: LANDSCAPE, glanceYaw: 0.8 }), 1);
  const right = computeRideCameraFrame(cameraInput(wave, { aspect: LANDSCAPE, glanceYaw: -0.8 }), 1);
  const center = computeRideCameraFrame(cameraInput(wave, { aspect: LANDSCAPE, glanceYaw: 0 }), 1);
  assert.ok(left.lookYaw !== center.lookYaw && right.lookYaw !== center.lookYaw);
  // Kick-out falls back toward the rider's own gaze heading.
  const riding = computeRideCameraFrame(cameraInput(wave, { aspect: LANDSCAPE, gazeYaw: Math.PI + 0.7, kickOut: false }), 1);
  const kick = computeRideCameraFrame(cameraInput(wave, { aspect: LANDSCAPE, gazeYaw: Math.PI + 0.7, kickOut: true }), 1);
  const wrap = (a) => {
    let w = a % (Math.PI * 2);
    if (w > Math.PI) w -= Math.PI * 2;
    if (w < -Math.PI) w += Math.PI * 2;
    return w;
  };
  const target = Math.PI + 0.7;
  assert.ok(
    Math.abs(wrap(kick.lookYaw - target)) < Math.abs(wrap(riding.lookYaw - target)) - 0.01,
    "kick-out should move the camera toward the rider's gaze",
  );
});

test("route2 camera: stepRideCamera follows without overshoot and holds on dt=0", () => {
  const wave = makeWave();
  const input = cameraInput(wave, { aspect: LANDSCAPE });
  const target = computeRideCameraFrame(input, 1);
  const start = createRideCameraState({ ...input, aspect: PORTRAIT });
  assert.equal(start.lastT, input.t);
  // dt = 0 holds the state.
  const held = stepRideCamera(start, { ...input, dt: 0 });
  assert.equal(held.lookYaw, start.lookYaw);
  assert.equal(held.lookPitch, start.lookPitch);
  assert.equal(held.fov, start.fov);
  assert.equal(held.orientation, start.orientation);
  // First-order approach: yaw/pitch/fov move monotonically toward the new
  // target and never pass it.
  let state = start;
  let prevDist = Math.abs(state.lookYaw - target.lookYaw);
  for (let i = 0; i < 240; i++) {
    state = stepRideCamera(state, input);
    const dist = Math.abs(state.lookYaw - target.lookYaw);
    assert.ok(dist <= prevDist + 1e-9, `yaw overshot at frame ${i}`);
    prevDist = dist;
    assert.ok(state.lookPitch >= Math.min(start.lookPitch, target.lookPitch) - 1e-9);
    assert.ok(state.lookPitch <= Math.max(start.lookPitch, target.lookPitch) + 1e-9);
    assert.ok(state.fov >= Math.min(start.fov, target.fov) - 1e-6);
    assert.ok(state.fov <= Math.max(start.fov, target.fov) + 1e-6);
  }
  // Converges to the landscape framing.
  assert.ok(Math.abs(state.lookYaw - target.lookYaw) < 0.02);
  assert.ok(Math.abs(state.fov - target.fov) < 0.2);
  assert.ok(state.orientation > 0.95);
  assert.ok(Math.abs(state.lookAhead - P.camLookAheadLandscape) < 0.2);
  // A single frame after a portrait -> landscape rotation does not teleport:
  // the aim eases over several frames instead of snapping to the new target.
  const one = stepRideCamera(start, input);
  const totalYaw = Math.abs(target.lookYaw - start.lookYaw);
  if (totalYaw > 1e-3) {
    assert.ok(
      Math.abs(one.lookYaw - start.lookYaw) < totalYaw * 0.6,
      "orientation change jumped on one frame",
    );
  }
  const totalFov = Math.abs(target.fov - start.fov);
  assert.ok(totalFov > 1, "landscape/portrait fov should differ");
  assert.ok(Math.abs(one.fov - start.fov) < totalFov * 0.5, "fov jumped on the first orientation frame");
  assert.ok(one.orientation < 0.2, "orientation blend should be gradual");
  // Smaller dt advances less than a larger dt (dt-scaled damping).
  const small = stepRideCamera(start, { ...input, dt: 1 / 240 });
  const large = stepRideCamera(start, { ...input, dt: 1 / 30 });
  assert.ok(
    Math.abs(large.fov - start.fov) > Math.abs(small.fov - start.fov) + 1e-6,
    "damping should scale with dt",
  );
});

test("route2 camera: no-wave fallback and degenerate input stay finite", () => {
  const input = cameraInput(makeWave(), { wave: null, aspect: PORTRAIT });
  const frame = computeRideCameraFrame(input);
  assert.ok(Number.isFinite(frame.lookYaw) && Number.isFinite(frame.lookPitch));
  assert.ok(frame.fov > 0);
  for (const key of ["rider", "pocket", "upcoming"]) {
    const ndc = projectPoint(frame.points[key], {
      position: frame.eye,
      yaw: frame.lookYaw,
      pitch: frame.lookPitch,
      fov: frame.fov,
      aspect: PORTRAIT,
    });
    assert.ok(ndc, `${key} not projected in no-wave fallback`);
  }
  // Step at swapped orientations toggling aspect every frame never produces
  // NaN or a hard discontinuity in yaw.
  const wave = makeWave();
  let state = createRideCameraState(cameraInput(wave, { aspect: PORTRAIT }));
  let prevYaw = state.lookYaw;
  for (let i = 0; i < 300; i++) {
    const aspect = i % 2 === 0 ? LANDSCAPE : PORTRAIT;
    state = stepRideCamera(state, cameraInput(wave, { aspect, t: wave.breakStart + 4 + i / 60 }));
    assert.ok(Number.isFinite(state.lookYaw) && Number.isFinite(state.lookPitch) && Number.isFinite(state.fov));
    const dYaw = Math.abs(state.lookYaw - prevYaw);
    assert.ok(dYaw < 0.25, `yaw jumped ${dYaw} rad on toggled resize frame ${i}`);
    prevYaw = state.lookYaw;
  }
});
