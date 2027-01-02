// Per-arm stroke decoupling assertions (src/arm-stroke.ts, movement.ts,
// pose.ts, surfer.ts):
//   - arm cadence is the INPUT cadence exactly, independent of board speed /
//     acceleration / inertia; RIDING arm rate is 0 (gliding/brace);
//   - left and right arms are independent (one-sided input moves one arm);
//   - amplitude blend never affects the stroke phase rate;
//   - pose stroke phase follows the supplied input cadence (fallback still
//     ignores board speed).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ARM_STROKE, createArmStroke, stepArmStroke } from "../src/arm-stroke.ts";
import {
  createLocomotion,
  stepLocomotion,
  strokeCadence,
} from "../src/movement.ts";
import { createIntent } from "../src/intent.ts";
import { createPose, stepPose } from "../src/pose.ts";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { createSurfer, setOutcomeOverride, stepSurfer } from "../src/surfer.ts";
import { buildDragFrame } from "../src/input.ts";
import { createRideState } from "../src/riding.ts";
import { createWave, waveCrestZ, waveSpeed } from "../src/wave.ts";
import { SHORE_YAW } from "../src/state-machine.ts";

const DT = 1 / 60;

function measureRate(phases, dt) {
  let cycles = 0;
  for (let i = 1; i < phases.length; i++) {
    let d = phases[i] - phases[i - 1];
    if (d < -0.5) d += 1;
    if (d > 0.5) d -= 1;
    cycles += d;
  }
  return cycles / (dt * (phases.length - 1));
}

test("arm stroke rate equals the input cadence regardless of board state", () => {
  const inputRate = 1.1;
  // Board profiles are computed and discarded: stepArmStroke has no board
  // inputs, so the trajectories must be bit-identical across board inertia.
  const boardProfiles = [
    { name: "rest", speed: () => 0, accel: () => 0 },
    { name: "accelerating", speed: (t) => 2 + 3 * t, accel: () => 3 },
    { name: "coasting", speed: (t) => 4 * Math.exp(-t / 2), accel: (t) => -2 * Math.exp(-t / 2) },
  ];
  const trajectories = boardProfiles.map((bp) => {
    let s = createArmStroke();
    const left = [s.left.phase];
    const right = [s.right.phase];
    for (let i = 0; i < Math.round(10 / DT); i++) {
      const t = i * DT;
      void bp.speed(t);
      void bp.accel(t);
      s = stepArmStroke(s, { dt: DT, leftRate: inputRate, rightRate: inputRate });
      left.push(s.left.phase);
      right.push(s.right.phase);
    }
    return { name: bp.name, left, right, state: s };
  });
  const base = trajectories[0];
  for (const tr of trajectories) {
    for (let i = 0; i < base.left.length; i++) {
      assert.equal(tr.left[i], base.left[i], `${tr.name}: left trajectory bit-identical`);
      assert.equal(tr.right[i], base.right[i], `${tr.name}: right trajectory bit-identical`);
    }
    assert.ok(Math.abs(measureRate(tr.right, DT) - inputRate) <= 0.02, `${tr.name}: right rate = input`);
    assert.ok(Math.abs(measureRate(tr.left, DT) - inputRate) <= 0.02, `${tr.name}: left rate = input`);
    const diff = Math.abs(tr.state.left.phase - tr.state.right.phase);
    assert.ok(
      Math.abs(diff - ARM_STROKE.alternateOffset) <= 1e-9 ||
        Math.abs(diff - ARM_STROKE.alternateOffset - 1) <= 1e-9,
      `${tr.name}: alternating half-cycle offset preserved (${diff.toFixed(6)})`,
    );
  }
});

test("left and right arms are independent; a resting arm freezes mid-cycle", () => {
  const run = (leftRate, rightRate) => {
    let s = createArmStroke();
    const left = [s.left.phase];
    const right = [s.right.phase];
    for (let i = 0; i < Math.round(8 / DT); i++) {
      s = stepArmStroke(s, { dt: DT, leftRate, rightRate });
      left.push(s.left.phase);
      right.push(s.right.phase);
    }
    return { left, right, state: s };
  };
  const a = run(1.0, 0.5);
  const b = run(2.0, 0.5);
  for (let i = 0; i < a.right.length; i++) {
    assert.equal(b.right[i], a.right[i], "changing left input never moves the right arm");
  }
  assert.equal(b.state.right.rate, a.state.right.rate);
  assert.ok(Math.abs(measureRate(a.left, DT) - 1.0) <= 0.02);
  assert.ok(Math.abs(measureRate(b.left, DT) - 2.0) <= 0.02);
  assert.ok(Math.abs(measureRate(a.right, DT) - 0.5) <= 0.02);

  const single = run(1.2, 0);
  for (let i = 0; i < single.right.length; i++) {
    assert.equal(single.right[i], single.right[0], "one-sided input never moves the resting arm");
  }
  assert.ok(Math.abs(measureRate(single.left, DT) - 1.2) <= 0.02);

  // Amplitude blend never changes the rate/phase.
  let s1 = createArmStroke();
  let s2 = createArmStroke();
  for (let i = 0; i < Math.round(5 / DT); i++) {
    s1 = stepArmStroke(s1, { dt: DT, leftRate: 1, rightRate: 1, leftBlend: 1, rightBlend: 1 });
    s2 = stepArmStroke(s2, { dt: DT, leftRate: 1, rightRate: 1, leftBlend: 0.2, rightBlend: 0.2 });
    assert.equal(s2.right.phase, s1.right.phase, "blend never affects stroke phase");
    assert.equal(s2.left.phase, s1.left.phase);
  }

  // dt <= 0 holds phases, records rates, never produces NaN.
  const held = stepArmStroke(createArmStroke(), { dt: 0, leftRate: 1, rightRate: 0 });
  assert.equal(held.left.phase, ARM_STROKE.alternateOffset);
  assert.equal(held.right.phase, 0);
  assert.equal(held.left.rate, 1);
  assert.equal(held.right.rate, 0);
});

test("locomotion armRate command is the input cadence, never board speed; RIDING assist is 0", () => {
  const P = DEFAULT_PARAMS;
  const expected = strokeCadence(1);
  const scenarios = [
    { name: "cold start", speed: 0, wave: null },
    { name: "fast start", speed: 5, wave: null },
    { name: "wave pushed", speed: 1, wave: { strength: 0.8, driveSpeed: 6 } },
    { name: "slow glide", speed: 0.3, wave: null },
  ];
  for (const sc of scenarios) {
    let loco = { ...createLocomotion(), speed: sc.speed };
    for (let i = 0; i < Math.round(3 / DT); i++) {
      loco = stepLocomotion(loco, {
        intent: { ...createIntent(), forward: 1 },
        mode: "PADDLE",
        dt: DT,
        params: P,
        waveDrive: sc.wave,
      });
      assert.equal(loco.armRate, loco.strokeRate, `${sc.name}: arm cadence command IS the input cadence`);
      assert.ok(Math.abs(loco.strokeRate - expected) <= 1e-9);
    }
  }

  // Light throttle follows its own input cadence.
  let light = createLocomotion();
  light = stepLocomotion(light, {
    intent: { ...createIntent(), forward: 0.3 },
    mode: "PADDLE",
    dt: DT,
    params: P,
    waveDrive: null,
  });
  assert.equal(light.armRate, strokeCadence(0.3));
  assert.ok(light.armRate < expected - 0.1);

  // Riding assist: arm rate 0 even at speed / with wave drive.
  let riding = { ...createLocomotion(), speed: 5 };
  for (let i = 0; i < Math.round(2 / DT); i++) {
    riding = stepLocomotion(riding, {
      intent: { ...createIntent(), forward: 1 },
      mode: "RIDING",
      dt: DT,
      params: P,
      waveDrive: null,
      assist: { targetSpeed: 5, desiredYaw: 0, maxYawRate: 2, effort: 0.06, armRate: 0 },
    });
    assert.equal(riding.armRate, 0, "RIDING arms rest (gliding) regardless of board speed");
  }

  // Auto-chase assist carries its prescribed cadence command.
  let chase = createLocomotion();
  for (let i = 0; i < 10; i++) {
    chase = stepLocomotion(chase, {
      intent: createIntent(),
      mode: "CHASE",
      dt: DT,
      params: P,
      waveDrive: null,
      assist: { targetSpeed: 4, desiredYaw: 0, maxYawRate: 2, effort: 1, armRate: strokeCadence(1) },
    });
    assert.equal(chase.armRate, strokeCadence(1), "auto-chase prescribes the full input cadence");
  }

  // No assist, not paddling: arms rest.
  const turning = stepLocomotion(createLocomotion(), {
    intent: { ...createIntent(), turn: 1 },
    mode: "TURNING",
    dt: DT,
    params: P,
    waveDrive: null,
  });
  assert.equal(turning.armRate, 0);
});

test("pose stroke phase follows the supplied input cadence and ignores board speed", () => {
  const base = createPose();
  const input = {
    dt: DT,
    mode: "PADDLE",
    catchPhase: "none",
    boardYaw: 0,
    desiredYaw: 0,
    yawRate: 0,
    acceleration: 0,
    effort: 0.8,
    maxTurnRate: 1.5,
    strokeRate: 1.1,
  };
  let slow = base;
  let fast = base;
  for (let i = 0; i < 60; i++) {
    slow = stepPose(slow, { ...input, speed: 0.2 });
    fast = stepPose(fast, { ...input, speed: 9.0 });
  }
  assert.equal(fast.strokePhase, slow.strokePhase, "board speed never reaches the pose stroke phase");
  const expected = (base.strokePhase + 60 * DT * 1.1) % 1;
  assert.ok(Math.abs(slow.strokePhase - expected) < 1e-9, "phase advances at the input cadence exactly");

  // RIDING / no cadence command: phase holds.
  let rest = base;
  for (let i = 0; i < 60; i++) {
    rest = stepPose(rest, { ...input, mode: "RIDING", speed: 6, strokeRate: 0 });
  }
  assert.equal(rest.strokePhase, base.strokePhase, "zero cadence holds the phase");

  // Fallback without strokeRate is still independent of board speed.
  let f1 = base;
  let f2 = base;
  const noRate = { ...input, strokeRate: undefined };
  for (let i = 0; i < 60; i++) {
    f1 = stepPose(f1, { ...noRate, speed: 0 });
    f2 = stepPose(f2, { ...noRate, speed: 9 });
  }
  assert.equal(f1.strokePhase, f2.strokePhase, "fallback cadence has no board-speed term");
});

test("end-to-end: RIDING pipeline reports armRate 0 and freezes the pose stroke phase", () => {
  const wave = createWave({
    id: "arm-stroke-wave",
    seed: "arm-stroke",
    arrival: 100,
    height: 1.6,
    period: 9,
    peelAngle: 55,
    peelSpeed: 0.5,
    steepness: 0.8,
    shoulderLength: 60,
    consistency: 0.95,
    peakX: 10,
    peelDir: -1,
    quality: "exceptional",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
  });
  const t0 = wave.breakStart + 1;
  const base = createSurfer();
  let state = {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: {
      ...base.locomotion,
      x: wave.peakX + wave.peelDir * 8,
      z: waveCrestZ(wave, t0) + 3.5,
      yaw: SHORE_YAW,
      speed: waveSpeed(wave),
      strokePhase: 0.35,
    },
    pose: {
      ...base.pose,
      gazeYaw: SHORE_YAW,
      bodyYaw: SHORE_YAW,
      boardYaw: SHORE_YAW,
      popUp: 1,
      sit: 0,
      strokePhase: 0.35,
    },
    riding: createRideState(t0),
  };
  const field = { activeWavesAt: () => [wave] };
  let t = t0;
  for (let i = 0; i < Math.round(1.5 / DT); i++) {
    state = stepSurfer(state, buildDragFrame(true, 0, 0, 180, 320), DT, t, field, DEFAULT_PARAMS).state;
    t += DT;
    assert.equal(state.mode, "RIDING");
    assert.equal(state.locomotion.armRate, 0, "riding arm rate command is zero");
    assert.equal(state.pose.strokePhase, 0.35, "riding pose stroke phase stays frozen");
  }
  setOutcomeOverride(null);
});

test("scene wiring uses per-arm stroke state and one FOV authority", async () => {
  const scene = await readFile(new URL("../src/scene.ts", import.meta.url), "utf8");
  assert.match(scene, /stepArmStroke\(/);
  assert.match(scene, /const sideStroke = rig\.side > 0 \? armStroke\.right : armStroke\.left/);
  assert.doesNotMatch(scene, /mov\.strokePhase|mov\.armOffset/, "legacy shared stroke/offset removed");
  assert.match(scene, /stepSceneFov\(/, "scene resolves FOV through the single authority");
  assert.match(scene, /resizeSceneFov\(/, "resize resolves FOV through the same authority");
  assert.doesNotMatch(scene, /camera\.fov\s*=\s*ridingFov\(/, "no stray ridingFov writer in scene");
  assert.doesNotMatch(scene, /const baseFov = camera\.fov/, "no stray fovKick writer in scene");
});
