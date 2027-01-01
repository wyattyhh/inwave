// Route 2 — wave-frame riding camera framing, portrait/landscape, damping.
//
// The riding camera is built in the wave's own frame: it looks into the wave
// the rider is on (the face above the rider, the unbroken arm/shoulder down
// the peel line, the whitewater behind the breaking front) and holds the
// rider's own board and legs in the lower third of the frame.
//
// Coordinate convention (src/wave.ts, src/params.ts, src/surfer.ts):
//   x runs along the reef, z points shoreward, y is up.
//   Facing shore (+z) the rider's right is -x, so a right-hander has
//   peelDir -1 and peels toward the rider's right; its unbroken arm and
//   shoulder lie ahead of the breaking front along the peel direction, i.e.
//   at world x sign = peelDir (so -x, the rider's right, for a right-hander).
//   The whitewater is the broken wall behind the front, on the other side.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS, RIDE_CAMERA } from "../src/params.ts";
import {
  aspectToOrientation,
  computeRideCameraFrame,
  createRideCameraState,
  createRideExitHold,
  projectPoint,
  rideCameraConfig,
  stepRideCamera,
  stepRideExitHold,
  wrapAngle,
} from "../src/ride-camera.ts";
import { createWave, waveCrestZ } from "../src/wave.ts";

const P = { ...DEFAULT_PARAMS };
const LANDSCAPE = 16 / 9;
const PORTRAIT = 9 / 16;
const SHORE_YAW = Math.PI;
/**
 * Distance from the crest line the rider rides at (m). The live ride sits
 * 11-16 m in front of the crest, so that is the reference framing; the
 * "high on the face" case is covered separately as a stress case.
 */
const RIDE_FACE_DEPTH = 12;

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
  const z = waveCrestZ(wave, t) + (overrides.faceDepth ?? RIDE_FACE_DEPTH);
  return {
    dt: 1 / 60,
    t,
    aspect: LANDSCAPE,
    rider: { x, y: 2.05, z, yaw: SHORE_YAW },
    wave,
    params: P,
    gazeYaw: SHORE_YAW,
    gazePitch: 0.135,
    glanceYaw: 0,
    lookPitchOffset: 0,
    zone: "pocket",
    peelOffset: offset,
    kickOut: false,
    ...overrides,
  };
}

function poseOf(frame, aspect) {
  return {
    position: frame.eye,
    yaw: frame.lookYaw,
    pitch: frame.lookPitch,
    fov: frame.fov,
    aspect,
  };
}

/** NDC of the horizon along the current aim direction. */
function horizonNdc(frame, aspect) {
  const pose = poseOf(frame, aspect);
  const far = {
    x: frame.eye.x + Math.sin(frame.lookYaw) * 1000,
    y: frame.eye.y,
    z: frame.eye.z - Math.cos(frame.lookYaw) * 1000,
  };
  return projectPoint(far, pose);
}

/** Azimuth of a point around the camera (the wave frame's along-axis). */
function azimuthOf(frame, point) {
  return Math.atan2(point.x - frame.eye.x, -(point.z - frame.eye.z));
}

test("route2 camera: portrait and landscape configs use distinct look-ahead, fov and damping", () => {
  const wave = makeWave();
  const landscape = computeRideCameraFrame(cameraInput(wave, { aspect: LANDSCAPE }), 1);
  const portrait = computeRideCameraFrame(cameraInput(wave, { aspect: PORTRAIT }), 0);
  assert.ok(Math.abs(landscape.config.lookAhead - P.camLookAheadLandscape) < 1e-9);
  assert.ok(Math.abs(portrait.config.lookAhead - P.camLookAheadPortrait) < 1e-9);
  assert.ok(landscape.config.lookAhead > portrait.config.lookAhead, "landscape looks further ahead");
  assert.ok(Math.abs(landscape.config.fov - RIDE_CAMERA.fovLandscape) < 1e-9);
  assert.ok(Math.abs(portrait.config.fov - RIDE_CAMERA.fovPortrait) < 1e-9);
  assert.ok(portrait.config.fov > landscape.config.fov, "portrait has a wider vertical framing");
  assert.ok(landscape.config.damping < portrait.config.damping, "landscape follows tighter");
  assert.ok(landscape.config.safeMargin > 0.5 && portrait.config.safeMargin > 0.5);
  // The wave-frame arm lead is orientation specific: portrait has a narrow
  // horizontal glass and has to take a shorter lead down the wall.
  assert.ok(landscape.config.armLead > portrait.config.armLead);
  assert.ok(Math.abs(landscape.config.armLead - RIDE_CAMERA.armLeadLandscape) < 1e-9);
  assert.ok(Math.abs(portrait.config.armLead - RIDE_CAMERA.armLeadPortrait) < 1e-9);
  // The wave-frame stand-off is the same in both orientations.
  assert.ok(landscape.config.standOff > 0 && portrait.config.standOff > 0);
  assert.equal(landscape.config.standOff, portrait.config.standOff);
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
  // fov interpolates smoothly around square.
  const mid = rideCameraConfig(P, aspectToOrientation(1));
  assert.ok(mid.fov > landscape.config.fov && mid.fov < portrait.config.fov);
});

test("route2 camera: the aim is built in the wave frame, not in the board frame", () => {
  const wave = makeWave();
  const t = wave.breakStart + 4;
  const crestZ = waveCrestZ(wave, t);
  for (const aspect of [LANDSCAPE, PORTRAIT]) {
    const frame = computeRideCameraFrame(cameraInput(wave, { aspect }), aspect === LANDSCAPE ? 1 : 0);
    const target = frame.points.upcoming;
    // The look target is the wave's arm/shoulder: a point on the crest line
    // down the peel line, never a point out on the flat water ahead.
    assert.ok(
      Math.abs(target.z - crestZ) < 2.0,
      `look target must sit on the crest line (z ${target.z.toFixed(2)} vs ${crestZ.toFixed(2)})`,
    );
    assert.ok(
      (target.x - frame.eye.x) * frame.frame.peelDir > 0,
      "the arm/shoulder lies down the peel line from the rider",
    );
    assert.ok(
      frame.frame.armAlong > frame.frame.frontAlong,
      "the arm/shoulder point is ahead of the breaking front",
    );
    // The camera is aimed into the wave, not along the board heading: the
    // shore-facing heading would look at flat water.
    assert.ok(
      Math.abs(wrapAngle(frame.lookYaw - SHORE_YAW)) > 0.15,
      "the wave-frame aim must differ from the shore-facing board heading",
    );
    // Right-hander (peelDir -1): the wave and its arm are on the rider's
    // right, so the wave sits on the -x side of the reef. A left-hander
    // mirrors it. waveSide is the rider-side flag (+1 = the wave is on the
    // rider's right), shoulderX is the world x sign of the arm/shoulder.
    assert.equal(frame.frame.waveSide, frame.frame.peelDir >= 0 ? -1 : 1);
    assert.equal(frame.frame.shoulderX, frame.frame.peelDir);
    assert.ok(
      frame.frame.shoulderX < 0,
      "a right-hander (peelDir -1) carries its arm/shoulder on -x",
    );
    // The aim looks back into the wave: it sits between the wave's unbroken
    // arm and its whitewater, so both ends of the breaking section read.
    const armYaw = azimuthOf(frame, frame.points.upcoming);
    const foamYaw = azimuthOf(frame, frame.points.foam);
    const span = Math.abs(wrapAngle(foamYaw - armYaw));
    const offset = Math.abs(wrapAngle(frame.lookYaw - armYaw));
    assert.ok(span > 0.3, `the wave must span the frame (${span.toFixed(2)} rad)`);
    assert.ok(
      offset <= span + 0.05,
      "the aim must look into the wave, between the arm and the whitewater",
    );
    // The wave is behind the rider, so the aim points back into it instead
    // of at the flat water ahead.
    assert.ok(
      Math.abs(wrapAngle(frame.lookYaw - SHORE_YAW)) > Math.PI / 2,
      "the wave-frame aim must look back into the wave, not ahead at flat water",
    );
    // The stand-off puts the camera on the open-water side of the rider, so
    // the board and the wave can share the frame.
    assert.ok(frame.eye.z > frame.points.rider.z, "the camera sits ahead of the rider");
    // ... and on the wave side, so the rider's wave-side shoulder and arm
    // separate from the body silhouette.
    assert.ok(
      (frame.eye.x - frame.points.shoulder.x) * frame.frame.shoulderX > 0,
      "the camera slides toward the wave side of the rider",
    );
  }
});

test("route2 camera: the right-hander convention mirrors the whole frame", () => {
  // Right-hander (peelDir -1): the wave's unbroken arm/shoulder is on the
  // rider's right (-x), so it reads on the left of a frame that looks back
  // into the wave, and the whitewater behind the front reads on the right.
  // A left-hander (peelDir +1) mirrors the frame exactly.
  for (const peelDir of [-1, 1]) {
    const wave = makeWave({ peelDir });
    for (const [label, aspect, orientation] of [
      ["landscape", LANDSCAPE, 1],
      ["portrait", PORTRAIT, 0],
    ]) {
      const frame = computeRideCameraFrame(cameraInput(wave, { aspect }), orientation);
      const pose = poseOf(frame, aspect);
      const arm = projectPoint(frame.points.upcoming, pose);
      const foam = projectPoint(frame.points.foam, pose);
      const shoulder = projectPoint(frame.points.shoulder, pose);
      assert.ok(arm && foam && shoulder);
      // The peel direction decides the sign: the arm lies at world x sign
      // = peelDir, the whitewater on the other side of the frame.
      assert.equal(Math.sign(arm.x), Math.sign(peelDir), `${label}: arm side`);
      assert.equal(Math.sign(foam.x), -Math.sign(peelDir), `${label}: whitewater side`);
      // The camera stands on the wave side of the rider and looks back past
      // them, so the rider's wave-side shoulder reads on the other side of
      // the frame axis than the wave's arm, which lies further down the
      // line on the same side of the reef.
      assert.equal(Math.sign(shoulder.x), -Math.sign(peelDir), `${label}: shoulder side`);
      assert.equal(frame.frame.shoulderX, peelDir);
      assert.equal(frame.frame.waveSide, peelDir >= 0 ? -1 : 1);
    }
  }
});

test("route2 camera: the projected frame holds the wave, the whitewater and the rider's board", () => {
  const wave = makeWave();
  for (const offset of [-2, 1, 3, P.peelPocketOffset, 9]) {
    for (const [label, aspect, orientation] of [
      ["landscape", LANDSCAPE, 1],
      ["portrait", PORTRAIT, 0],
    ]) {
      const frame = computeRideCameraFrame(
        cameraInput(wave, { aspect, peelOffset: offset }),
        orientation,
      );
      const pose = poseOf(frame, aspect);
      const safe = frame.config.safeMargin * 0.97;
      // The wave the rider is on: face, arm/shoulder and whitewater all in
      // frame, above the board anchors.
      for (const key of ["waveFace", "upcoming", "foam"]) {
        const ndc = projectPoint(frame.points[key], pose);
        assert.ok(ndc, `${label} offset ${offset}: ${key} is behind the camera`);
        assert.ok(
          Math.abs(ndc.x) <= safe + 0.02,
          `${label} offset ${offset}: ${key} x=${ndc.x.toFixed(3)} outside the safe margin`,
        );
        assert.ok(
          ndc.y <= safe + 0.02,
          `${label} offset ${offset}: ${key} y=${ndc.y.toFixed(3)} above the safe margin`,
        );
        assert.ok(
          ndc.y > -0.75,
          `${label} offset ${offset}: ${key} y=${ndc.y.toFixed(3)} below the wave band`,
        );
      }
      // The rider's own board and feet anchor the lower third.
      for (const key of ["rider", "feet"]) {
        const ndc = projectPoint(frame.points[key], pose);
        assert.ok(ndc, `${label} offset ${offset}: ${key} is behind the camera`);
        assert.ok(
          ndc.y <= RIDE_CAMERA.boardNdcMax + 0.02,
          `${label} offset ${offset}: ${key} y=${ndc.y.toFixed(3)} is not in the lower third`,
        );
        assert.ok(
          ndc.y >= -1.02,
          `${label} offset ${offset}: ${key} y=${ndc.y.toFixed(3)} left the frame`,
        );
      }
      // The rider's wave-side shoulder and arm stay readable in frame.
      for (const key of ["shoulder", "riderArm"]) {
        const ndc = projectPoint(frame.points[key], pose);
        assert.ok(ndc, `${label} offset ${offset}: ${key} is behind the camera`);
        assert.ok(
          Math.abs(ndc.x) <= safe + 0.02,
          `${label} offset ${offset}: ${key} x=${ndc.x.toFixed(3)} outside the safe margin`,
        );
        assert.ok(
          ndc.y < 0.2 && ndc.y > -0.95,
          `${label} offset ${offset}: ${key} y=${ndc.y.toFixed(3)} is not on the rider`,
        );
      }
      // The horizon stays in the upper portion of the frame.
      const hz = horizonNdc(frame, aspect);
      assert.ok(hz, `${label} offset ${offset}: the horizon is behind the camera`);
      assert.ok(
        hz.y >= RIDE_CAMERA.horizonNdcMin - 0.02,
        `${label} offset ${offset}: horizon y=${hz.y.toFixed(3)} is not in the upper portion`,
      );
      assert.ok(frame.fov > 40 && frame.fov < 118);
      assert.ok(Number.isFinite(frame.lookYaw) && Number.isFinite(frame.lookPitch));
    }
  }
});

test("route2 camera: a rider high on the face keeps the same vertical framing", () => {
  // Stress case: the rider sits close to the crest line, so the wave-frame
  // camera has to pull back onto the open water and climb to keep the
  // board in the lower third and the horizon in the upper portion.
  const wave = makeWave();
  for (const faceDepth of [3.2, 6]) {
    for (const [label, aspect, orientation] of [
      ["landscape", LANDSCAPE, 1],
      ["portrait", PORTRAIT, 0],
    ]) {
      const frame = computeRideCameraFrame(
        cameraInput(wave, { aspect, faceDepth }),
        orientation,
      );
      const pose = poseOf(frame, aspect);
      const safe = frame.config.safeMargin * 0.97;
      for (const key of ["waveFace", "upcoming", "foam"]) {
        const ndc = projectPoint(frame.points[key], pose);
        assert.ok(ndc, `${label} faceDepth ${faceDepth}: ${key} is behind the camera`);
        assert.ok(
          Math.abs(ndc.x) <= safe + 0.02,
          `${label} faceDepth ${faceDepth}: ${key} x=${ndc.x.toFixed(3)} outside the safe margin`,
        );
      }
      for (const key of ["rider", "feet"]) {
        const ndc = projectPoint(frame.points[key], pose);
        assert.ok(ndc, `${label} faceDepth ${faceDepth}: ${key} is behind the camera`);
        assert.ok(
          ndc.y <= RIDE_CAMERA.boardNdcMax + 0.02,
          `${label} faceDepth ${faceDepth}: ${key} y=${ndc.y.toFixed(3)} is not in the lower third`,
        );
        assert.ok(
          ndc.y >= -1.02,
          `${label} faceDepth ${faceDepth}: ${key} y=${ndc.y.toFixed(3)} left the frame`,
        );
      }
      const hz = horizonNdc(frame, aspect);
      assert.ok(hz && hz.y >= RIDE_CAMERA.horizonNdcMin - 0.02);
      // The camera climbs to make the bands fit instead of cropping.
      assert.ok(
        frame.eye.y > frame.points.rider.y,
        `${label} faceDepth ${faceDepth}: the camera must be above the rider`,
      );
    }
  }
});

test("route2 camera: a head turn toward the wave swings the aim onto the arm/shoulder", () => {
  const wave = makeWave();
  for (const [label, aspect, orientation] of [
    ["landscape", LANDSCAPE, 1],
    ["portrait", PORTRAIT, 0],
  ]) {
    const neutral = computeRideCameraFrame(cameraInput(wave, { aspect }), orientation);
    // Right-hander: the shoulder/arm is on the rider's right (gaze past PI).
    const toWave = computeRideCameraFrame(
      cameraInput(wave, { aspect, gazeYaw: SHORE_YAW + 0.8 }),
      orientation,
    );
    // ... and the whitewater is on the other side.
    const toWater = computeRideCameraFrame(
      cameraInput(wave, { aspect, gazeYaw: SHORE_YAW - 0.8 }),
      orientation,
    );
    assert.ok(
      toWave.frame.gazePeel > 0.5 && toWater.frame.gazePeel < -0.5,
      `the head turn must map onto the peel axis (${toWave.frame.gazePeel.toFixed(2)} / ${toWater.frame.gazePeel.toFixed(2)})`,
    );
    assert.ok(toWave.frame.gazeShoulder > 0.5 && toWater.frame.gazeShoulder < -0.5);
    // The aim swings down the line toward the arm and back over the front
    // toward the whitewater: the angular distance to the wave's arm shrinks
    // when the rider looks at the wave.
    const armYaw = azimuthOf(neutral, neutral.points.upcoming);
    const distTo = (frame) =>
      Math.abs(wrapAngle(frame.lookYaw - azimuthOf(frame, frame.points.upcoming)));
    assert.ok(
      distTo(toWave) < distTo(neutral) - 0.05,
      `${label}: looking at the wave must swing the aim onto the arm`,
    );
    assert.ok(
      distTo(toWater) > distTo(neutral) + 0.05,
      `${label}: looking at the whitewater must swing the aim the other way`,
    );
    // The arm/shoulder moves toward the centre of the frame: a head turn
    // that leaves the arm out of frame is a failure.
    const armX = (frame) => {
      const pose = poseOf(frame, aspect);
      const p = projectPoint(frame.points.upcoming, pose);
      assert.ok(p, `${label}: the arm/shoulder left the frame`);
      return Math.abs(p.x);
    };
    assert.ok(
      armX(toWave) < armX(neutral) - 0.05,
      `${label}: the head turn must bring the arm/shoulder toward the centre`,
    );
    assert.ok(
      armX(toWater) > armX(neutral) + 0.05,
      `${label}: looking away must let the arm/shoulder drift off centre`,
    );
    // The arm/shoulder stays in frame through the turn: looking away from
    // the wave lets it drift toward the edge, but it must not leave.
    for (const frame of [neutral, toWave, toWater]) {
      const pose = poseOf(frame, aspect);
      const arm = projectPoint(frame.points.upcoming, pose);
      assert.ok(arm, `${label}: the arm/shoulder left the frame`);
      assert.ok(
        Math.abs(arm.x) <= 1.0,
        `${label}: the arm/shoulder left the viewport (x=${arm.x.toFixed(3)})`,
      );
    }
    // ... and it stays inside the safe area while the rider looks at the wave.
    for (const frame of [neutral, toWave]) {
      const pose = poseOf(frame, aspect);
      const arm = projectPoint(frame.points.upcoming, pose);
      assert.ok(
        Math.abs(arm.x) <= frame.config.safeMargin + 0.02,
        `${label}: the arm/shoulder is outside the safe area (x=${arm.x.toFixed(3)})`,
      );
    }
  }
});

test("route2 camera: after the exit the rider stays between the camera and the departed wave", () => {
  // The exit case: the rider has left the wave (a kick-out puts them in
  // front of it, on the flat) and lies down prone. The camera has to stand
  // on the far side of the rider from the wave, so the prone rider reads in
  // the foreground while the wave they just left still fills the frame.
  const wave = makeWave();
  for (const faceDepth of [-6, -12, -18]) {
    for (const [label, aspect, orientation] of [
      ["landscape", LANDSCAPE, 1],
      ["portrait", PORTRAIT, 0],
    ]) {
      const frame = computeRideCameraFrame(
        cameraInput(wave, { aspect, faceDepth }),
        orientation,
      );
      const pose = poseOf(frame, aspect);
      const crestZ = waveCrestZ(wave, wave.breakStart + 4);
      // The wave is shoreward of the rider here, so the camera has to be
      // seaward of them: the rider then sits between the camera and the
      // wall, and the camera looks back into the wave.
      assert.ok(
        frame.eye.z < frame.points.rider.z,
        `${label} faceDepth ${faceDepth}: the camera must stand on the far side of the rider from the wave`,
      );
      assert.ok(
        frame.eye.z < crestZ,
        `${label} faceDepth ${faceDepth}: the camera must stay in front of the wave`,
      );
      // The rider reads in the lower third, the departed wave in the upper
      // part of the frame: both are in shot.
      const board = projectPoint(frame.points.rider, pose);
      const feet = projectPoint(frame.points.feet, pose);
      assert.ok(board && feet, `${label} faceDepth ${faceDepth}: the rider left the frame`);
      for (const [name, ndc] of [["board", board], ["feet", feet]]) {
        assert.ok(
          Math.abs(ndc.x) <= 1,
          `${label} faceDepth ${faceDepth}: ${name} x=${ndc.x.toFixed(3)} left the viewport`,
        );
        assert.ok(
          ndc.y <= RIDE_CAMERA.boardNdcMax + 0.02,
          `${label} faceDepth ${faceDepth}: ${name} y=${ndc.y.toFixed(3)} is not in the lower third`,
        );
      }
      for (const key of ["waveFace", "upcoming", "foam"]) {
        const ndc = projectPoint(frame.points[key], pose);
        assert.ok(ndc, `${label} faceDepth ${faceDepth}: ${key} is behind the camera`);
        assert.ok(
          Math.abs(ndc.x) <= 1,
          `${label} faceDepth ${faceDepth}: ${key} x=${ndc.x.toFixed(3)} left the viewport`,
        );
        assert.ok(
          ndc.y > -0.2,
          `${label} faceDepth ${faceDepth}: ${key} y=${ndc.y.toFixed(3)} is not in the upper part`,
        );
      }
      // The aim holds the wall the rider just left, and the rider sits close
      // to the aim: they are the foreground of the same shot.
      const aimTo = (point) =>
        Math.abs(wrapAngle(frame.lookYaw - azimuthOf(frame, point)));
      assert.ok(
        aimTo(frame.points.waveFace) < 0.6,
        `${label} faceDepth ${faceDepth}: the aim must hold the departed wave`,
      );
      assert.ok(
        aimTo(frame.points.rider) < 0.6,
        `${label} faceDepth ${faceDepth}: the rider must stay near the aim`,
      );
    }
  }
});

test("route2 camera: the exit hold keeps the departed wave framed", () => {
  const hold = createRideExitHold();
  assert.equal(hold.timer, 0);
  assert.equal(hold.waveId, null);
  // Riding: the hold tracks the wave the rider is on.
  stepRideExitHold(hold, true, "wave-7", 1 / 60, RIDE_CAMERA.exitHold);
  assert.equal(hold.waveId, "wave-7");
  assert.ok(hold.timer > 0);
  // The ride ends: the hold keeps the wave alive for the prone transition.
  stepRideExitHold(hold, false, null, 1 / 60, RIDE_CAMERA.exitHold);
  assert.equal(hold.waveId, "wave-7");
  assert.ok(hold.timer > RIDE_CAMERA.exitHold - 0.5);
  // ... and then lets go.
  stepRideExitHold(hold, false, null, RIDE_CAMERA.exitHold + 0.1, RIDE_CAMERA.exitHold);
  assert.equal(hold.timer, 0);
  // The camera still frames that wave while the hold is alive.
  const wave = makeWave();
  const frame = computeRideCameraFrame(cameraInput(wave, { aspect: LANDSCAPE }), 1);
  const pose = poseOf(frame, LANDSCAPE);
  const arm = projectPoint(frame.points.upcoming, pose);
  assert.ok(arm && Math.abs(arm.x) <= frame.config.safeMargin + 0.02);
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
  // First-order approach: with a fixed target the yaw/pitch/fov move
  // monotonically toward it and never pass it.
  const settled = createRideCameraState(input);
  const moved = cameraInput(wave, { aspect: LANDSCAPE, peelOffset: 9, t: input.t + 0.5 });
  const movedTarget = computeRideCameraFrame(moved, 1);
  let state = settled;
  let prevDist = Math.abs(wrapAngle(state.lookYaw - movedTarget.lookYaw));
  for (let i = 0; i < 240; i++) {
    state = stepRideCamera(state, moved);
    const dist = Math.abs(wrapAngle(state.lookYaw - movedTarget.lookYaw));
    assert.ok(dist <= prevDist + 1e-9, `yaw overshot at frame ${i}`);
    prevDist = dist;
    assert.ok(state.lookPitch >= Math.min(settled.lookPitch, movedTarget.lookPitch) - 1e-9);
    assert.ok(state.lookPitch <= Math.max(settled.lookPitch, movedTarget.lookPitch) + 1e-9);
    assert.ok(state.fov >= Math.min(settled.fov, movedTarget.fov) - 1e-6);
    assert.ok(state.fov <= Math.max(settled.fov, movedTarget.fov) + 1e-6);
  }
  // Converges to the landscape framing.
  assert.ok(Math.abs(wrapAngle(state.lookYaw - movedTarget.lookYaw)) < 0.02);
  assert.ok(Math.abs(state.fov - movedTarget.fov) < 0.2);
  // ... and a settled landscape state stays on the target.
  const rest = createRideCameraState(input);
  let heldState = rest;
  for (let i = 0; i < 120; i++) heldState = stepRideCamera(heldState, input);
  assert.ok(Math.abs(wrapAngle(heldState.lookYaw - target.lookYaw)) < 0.01);
  assert.ok(Math.abs(heldState.lookPitch - target.lookPitch) < 0.01);
  assert.ok(heldState.orientation > 0.95);
  assert.ok(Math.abs(heldState.lookAhead - P.camLookAheadLandscape) < 0.2);
  // A single frame after a portrait -> landscape rotation does not teleport:
  // the aim eases over several frames instead of snapping to the new target.
  const one = stepRideCamera(start, input);
  const totalYaw = Math.abs(wrapAngle(target.lookYaw - start.lookYaw));
  if (totalYaw > 1e-3) {
    assert.ok(
      Math.abs(wrapAngle(one.lookYaw - start.lookYaw)) < totalYaw * 0.6,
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
    const dYaw = Math.abs(wrapAngle(state.lookYaw - prevYaw));
    assert.ok(dYaw < 0.25, `yaw jumped ${dYaw} rad on toggled resize frame ${i}`);
    prevYaw = state.lookYaw;
  }
});
