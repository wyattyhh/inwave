// Camera/arm decoupling + gimbal assertions (AGENTS.md "Camera/arm decoupling
// + gimbal", owner 2027-01-01 18:24-18:27).
//
// Three required assertion groups, each with STATED tolerances:
//
//   (a) ANGULAR VELOCITY — a swipe-set angle has no pullback: after release
//       the angular velocity toward the old angle is ~0 (<= 0.01 rad/s), the
//       look holds the set angle (<= 0.02 rad), and the body/route alignment
//       converges to the set angle (<= 0.02 rad) with its angular velocity
//       settling to zero there (<= 0.01 rad/s). During a turn the camera's
//       yaw angular velocity follows the body's yaw angular velocity within
//       0.05 rad/s, monotonically (no pullback, no overshoot at turn end).
//
//   (b) HORIZON STABILITY — while standing, board roll/pitch perturbation
//       keeps the camera horizon roll error within 0.02 rad (~1.1 deg) and
//       the pitch error within 0.02 rad; yaw stays put too (board bob/tilt
//       never reaches the view direction).
//
//   (c) ARM-INPUT RATE — the arm stroke rate matches the input cadence
//       within 0.02 strokes/s regardless of board inertia/velocity (the
//       phase trajectory is bit-identical across board-speed scenarios),
//       and the arms are decoupled from each other: changing one side's
//       input leaves the other side's rate (<= 0.02 strokes/s) and phase
//       trajectory (bit-identical) untouched.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_BOARD_PROFILE, DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { createRideState } from "../src/riding.ts";
import { SHORE_YAW } from "../src/state-machine.ts";
import { createWave, waveCrestZ, waveSpeed } from "../src/wave.ts";
import {
  STEERING,
  createSteering,
  lookTargetFor,
  stepSteering,
} from "../src/steering.ts";
import { createGimbal, stepGimbal } from "../src/camera-gimbal.ts";
import {
  ARM_STROKE,
  createArmStroke,
  stepArmStroke,
} from "../src/arm-stroke.ts";
import {
  createLocomotion,
  stepLocomotion,
  strokeCadence,
} from "../src/movement.ts";
import { createIntent } from "../src/intent.ts";

const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const BOARD = DEFAULT_BOARD_PROFILE;
const WAVE_COND = { height: 1.6, steepness: 0.8, peelSpeed: 0.5, period: 9 };
const EXIT_ANGLE = 2.0;

/** Shortest-arc wrap to (-PI, PI]. */
function wrapPi(a) {
  let w = a % (Math.PI * 2);
  if (w > Math.PI) w -= Math.PI * 2;
  if (w < -Math.PI) w += Math.PI * 2;
  return w;
}

/** Step one held swipe into a steering state and return it. */
function holdSwipe(swipeWidths, seconds) {
  let s = createSteering();
  const frames = Math.round(seconds / DT);
  for (let i = 0; i < frames; i++) {
    s = stepSteering(s, {
      dt: DT,
      swipeWidths,
      swiping: true,
      board: BOARD,
      wave: WAVE_COND,
      exitAngle: EXIT_ANGLE,
    });
  }
  return s;
}

/** Release the swipe (pointer lifts) and step `seconds` of idle. */
function releaseAndStep(s, seconds, onStep) {
  const frames = Math.round(seconds / DT);
  for (let i = 0; i < frames; i++) {
    s = stepSteering(s, {
      dt: DT,
      swipeWidths: 0,
      swiping: false,
      board: BOARD,
      wave: WAVE_COND,
      exitAngle: EXIT_ANGLE,
    });
    if (onStep) onStep(s, i);
  }
  return s;
}

// ---------------------------------------------------------------------------
// (a1) Angular velocity: a swipe-set angle has NO pullback after release
// ---------------------------------------------------------------------------

test("angular velocity: after release the look holds the set angle with no velocity toward the old angle", () => {
  const swipeWidths = 0.6;
  const setAngle = lookTargetFor(0, swipeWidths); // press 0 + 0.6 widths * lookGain
  assert.ok(Math.abs(setAngle - swipeWidths * STEERING.lookGain) < 1e-12,
    "the set angle is the swipe distance at the documented gain");

  // 1.5 s held swipe (>> swipeTau): the low-pass converges, the target is set.
  let s = holdSwipe(swipeWidths, 1.5);
  assert.ok(Math.abs(s.lookTarget - setAngle) < 1e-6,
    `swipe sets the target angle exactly (${s.lookTarget.toFixed(4)} vs ${setAngle.toFixed(4)})`);

  // Release: the pointer lifts (swiping = false, raw offset back to 0). The
  // SET angle must stay — no elastic return toward the old angle (0).
  let prevLook = s.look;
  const releaseLookTarget = s.lookTarget;
  let maxTowardOldVel = 0;
  let minLook = Infinity;
  s = releaseAndStep(s, 10, (cur, i) => {
    const vel = (cur.look - prevLook) / DT; // rad/s, + = toward the set angle
    // Angular velocity TOWARD THE OLD angle is the negative part (the set
    // angle is positive here). After a tiny numerical settle it must be ~0.
    if (i > 10) maxTowardOldVel = Math.max(maxTowardOldVel, -vel);
    minLook = Math.min(minLook, cur.look);
    prevLook = cur.look;
  });
  assert.ok(Math.abs(s.lookTarget - releaseLookTarget) < 1e-12,
    "the set angle stays where the swipe left it (no recenter target)");
  assert.ok(maxTowardOldVel <= 0.01,
    `velocity toward the old angle after release <= 0.01 rad/s (got ${maxTowardOldVel.toFixed(5)})`);
  assert.ok(minLook >= releaseLookTarget - 0.01,
    `the look never moves back toward the old angle (min ${minLook.toFixed(4)} >= set ${releaseLookTarget.toFixed(4)} - 0.01)`);
  assert.ok(Math.abs(s.look - releaseLookTarget) <= 0.02,
    `the look settles on the set angle within 0.02 rad (err ${Math.abs(s.look - releaseLookTarget).toFixed(5)})`);
});

// ---------------------------------------------------------------------------
// (a2) Body/route alignment converges to the set angle, angular velocity -> 0
// ---------------------------------------------------------------------------

test("angular velocity: body alignment converges to the set angle with its angular velocity settling to zero there", () => {
  const swipeWidths = -0.45;
  const setAngle = lookTargetFor(0, swipeWidths);
  let s = holdSwipe(swipeWidths, 1.5);
  // Release and let the body/route align slowly (the owner steering model:
  // body and route follow the look at the board+wave derived alignment rate).
  let maxAlignRate = 0;
  s = releaseAndStep(s, 30, (cur) => {
    maxAlignRate = Math.max(maxAlignRate, Math.abs(cur.routeVel));
  });
  assert.ok(Math.abs(s.routeVel) <= 0.01,
    `alignment angular velocity settles to zero (|routeVel| ${Math.abs(s.routeVel).toFixed(5)} <= 0.01 rad/s)`);
  assert.ok(Math.abs(s.route - setAngle) <= 0.02,
    `the body/route converges to the set angle within 0.02 rad (err ${Math.abs(s.route - setAngle).toFixed(5)})`);
  assert.ok(s.aligned, "the route reports aligned with the look");
  // The alignment never turns faster than the config-derived rate (no snap).
  assert.ok(maxAlignRate <= s.alignRate + 0.02,
    `alignment stays within the config-derived rate (${maxAlignRate.toFixed(3)} <= ${(s.alignRate + 0.02).toFixed(3)} rad/s)`);
});

// ---------------------------------------------------------------------------
// (a2b) End-to-end: the full stepSurfer riding pipeline holds the set angle
// ---------------------------------------------------------------------------

test("angular velocity: stepSurfer riding pipeline holds the swipe-set angle after release (no pullback)", () => {
  const VIEW = 320;
  const wave = createWave({
    id: "gimbal-decouple-wave",
    seed: "gimbal-decouple",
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
    },
    pose: {
      ...base.pose,
      gazeYaw: SHORE_YAW,
      bodyYaw: SHORE_YAW,
      boardYaw: SHORE_YAW,
      popUp: 1,
      sit: 0,
    },
    riding: createRideState(t0),
  };
  const field = { activeWavesAt: () => [wave] };
  let t = t0;
  // Toward the pocket side (peelDir -1): a modest look that keeps the rider
  // on the face long enough for the release watch (the wave rides out ~6 s).
  const swipe = buildDragFrame(true, -60, 0, 180, VIEW);
  // 1.5 s held swipe.
  for (let i = 0; i < Math.round(1.5 / DT); i++) {
    state = stepSurfer(state, swipe, DT, t, field, P).state;
    t += DT;
  }
  assert.equal(state.mode, "RIDING", "still riding after the swipe");
  const setLook = state.riding.steering.look;
  const releaseTarget = state.riding.steering.lookTarget;
  assert.ok(Math.abs(setLook) > 0.5, `the swipe moved the look (${setLook.toFixed(3)} rad)`);
  // Release and watch: the look target never springs back and the look never
  // returns toward the old (pre-swipe) angle.
  const idle = idleFrame();
  let prevLook = setLook;
  let maxTowardOldVel = 0;
  for (let i = 0; i < Math.round(4 / DT); i++) {
    state = stepSurfer(state, idle, DT, t, field, P).state;
    t += DT;
    assert.equal(state.mode, "RIDING", "still riding after release");
    const look = state.riding.steering.look;
    const vel = (look - prevLook) / DT * Math.sign(setLook); // + = away from old angle
    maxTowardOldVel = Math.max(maxTowardOldVel, -vel);
    prevLook = look;
  }
  assert.ok(Math.abs(state.riding.steering.lookTarget - releaseTarget) < 1e-9,
    "pipeline: the set angle holds after release (no recenter)");
  assert.ok(maxTowardOldVel <= 0.01,
    `pipeline: velocity toward the old angle after release <= 0.01 rad/s (got ${maxTowardOldVel.toFixed(5)})`);
});

// ---------------------------------------------------------------------------
// (a3) Camera yaw angular velocity follows the body during a turn
// ---------------------------------------------------------------------------

test("angular velocity: camera yaw follows body yaw velocity in a turn, monotonically, with no pullback", () => {
  const omega = 0.8; // rad/s body turn rate
  let g = createGimbal({ yaw: 0, pitch: 0, standing: 1 });
  let bodyYaw = 0;
  let prevCamYaw = 0;
  const samples = [];
  const turnFrames = Math.round(4 / DT);
  for (let i = 0; i < turnFrames; i++) {
    bodyYaw += omega * DT;
    g = stepGimbal(g, {
      dt: DT,
      standing: 1,
      turning: true,
      intendedYaw: 0,
      intendedPitch: 0,
      bodyYaw,
      boardRoll: 0,
      boardPitch: 0,
    });
    samples.push({ t: (i + 1) * DT, yawVel: g.yawVel, dyaw: g.yaw - prevCamYaw });
    prevCamYaw = g.yaw;
  }
  // After the engage transient (first 1 s), the camera's angular velocity
  // follows the body's within 0.05 rad/s and the motion is monotone (no
  // lag-into-pullback).
  for (const r of samples) {
    if (r.t >= 1) {
      assert.ok(Math.abs(r.yawVel - omega) <= 0.05,
        `camera yaw velocity ${r.yawVel.toFixed(4)} follows body ${omega} within 0.05 rad/s at t=${r.t.toFixed(2)}`);
    }
    assert.ok(r.dyaw >= -1e-9,
      `camera yaw is monotone through the turn (no pullback), dyaw=${r.dyaw.toExponential(2)}`);
  }
  // Turn end: the body stops; the camera settles onto the body heading
  // without overshooting past it (critically damped — no spring-back).
  const bodyEnd = bodyYaw;
  let maxYawOver = 0;
  for (let i = 0; i < Math.round(2 / DT); i++) {
    g = stepGimbal(g, {
      dt: DT,
      standing: 1,
      turning: true,
      intendedYaw: 0,
      intendedPitch: 0,
      bodyYaw: bodyEnd,
      boardRoll: 0,
      boardPitch: 0,
    });
    maxYawOver = Math.max(maxYawOver, wrapPi(g.yaw - bodyEnd));
  }
  assert.ok(maxYawOver <= 0.01,
    `camera never overshoots the body heading at turn end (over ${maxYawOver.toFixed(5)} <= 0.01 rad)`);
  assert.ok(Math.abs(wrapPi(g.yaw - bodyEnd)) <= 0.05,
    `camera settles on the body heading within 0.05 rad (err ${Math.abs(wrapPi(g.yaw - bodyEnd)).toFixed(5)})`);
});

// ---------------------------------------------------------------------------
// (b) Horizon stability under board roll/pitch perturbation while standing
// ---------------------------------------------------------------------------

test("horizon stability: standing camera keeps the horizon level under board roll/pitch perturbation", () => {
  let g = createGimbal({ yaw: 0, pitch: 0, standing: 1 });
  // Settle the standing blend fully first (perturbation starts engaged).
  for (let i = 0; i < Math.round(1 / DT); i++) {
    g = stepGimbal(g, {
      dt: DT,
      standing: 1,
      turning: false,
      intendedYaw: 0,
      intendedPitch: 0,
      bodyYaw: 0,
      boardRoll: 0,
      boardPitch: 0,
    });
  }
  // Board perturbation while standing: roll +/-0.35 rad and pitch +/-0.2 rad
  // at bobbing frequencies, plus a slow intended-pitch drift (a look-down).
  let maxRollErr = 0;
  let maxPitchErr = 0;
  let maxYawVel = 0;
  let maxRawRoll = 0;
  const frames = Math.round(10 / DT);
  for (let i = 0; i < frames; i++) {
    const t = i * DT;
    const boardRoll = 0.25 * Math.sin(2 * Math.PI * 0.7 * t) + 0.1 * Math.sin(2 * Math.PI * 1.3 * t);
    const boardPitch = 0.2 * Math.sin(2 * Math.PI * 0.5 * t);
    const boardHeave = 0.12 * Math.sin(2 * Math.PI * 1.1 * t);
    const intendedPitch = 0.03 * t / 10; // slow look-down drift, 0.03 rad/s
    g = stepGimbal(g, {
      dt: DT,
      standing: 1,
      turning: false,
      intendedYaw: 0,
      intendedPitch,
      bodyYaw: 0,
      boardRoll,
      boardPitch,
      boardHeave,
    });
    const f = g.last;
    maxRawRoll = Math.max(maxRawRoll, Math.abs(boardRoll));
    if (t >= 1) {
      maxRollErr = Math.max(maxRollErr, f.horizonRollError);
      maxPitchErr = Math.max(maxPitchErr, f.pitchError);
      maxYawVel = Math.max(maxYawVel, Math.abs(f.yawVel));
    }
  }
  assert.ok(maxRollErr <= 0.02,
    `horizon roll error <= 0.02 rad while standing (got ${maxRollErr.toFixed(5)})`);
  assert.ok(maxPitchErr <= 0.02,
    `pitch error <= 0.02 rad while standing (got ${maxPitchErr.toFixed(5)})`);
  assert.ok(maxYawVel <= 0.01,
    `yaw stays put against board bob/tilt (|yawVel| ${maxYawVel.toFixed(5)} <= 0.01 rad/s)`);
  // Discriminating check: the perturbation itself is well above the
  // tolerance, and un-stabilised (standing = 0) it tilts the horizon.
  assert.ok(maxRawRoll > 0.1,
    `the perturbation itself is well above the tolerance (peak raw roll ${maxRawRoll.toFixed(3)} rad)`);
  let gProne = createGimbal({ yaw: 0, pitch: 0, standing: 0 });
  for (let i = 0; i < Math.round(1 / DT); i++) {
    gProne = stepGimbal(gProne, {
      dt: DT,
      standing: 0,
      turning: false,
      intendedYaw: 0,
      intendedPitch: 0,
      bodyYaw: 0,
      boardRoll: 0.25,
      boardPitch: 0,
    });
  }
  assert.ok(gProne.last.horizonRollError > 0.1,
    "without the standing gimbal the same roll disturbance tilts the horizon (> 0.1 rad)");
});

// ---------------------------------------------------------------------------
// (c) Arm-input rate: matches the input cadence regardless of board inertia
// ---------------------------------------------------------------------------

/** Measure the stroke frequency (strokes/s) of one side over a run. */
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

test("arm-input rate: stroke rate matches the input cadence regardless of board speed/inertia", () => {
  const inputRate = 1.1;
  // Board-inertia scenarios the arm state must NOT see: the module has no
  // board inputs at all — the trajectories below are run under three board
  // velocity profiles and must be bit-identical.
  const boardProfiles = [
    { name: "board at rest", speed: () => 0, accel: () => 0 },
    { name: "board accelerating", speed: (t) => 2 + 3 * t, accel: () => 3 },
    { name: "board coasting down", speed: (t) => 4 * Math.exp(-t / 2), accel: (t) => -2 * Math.exp(-t / 2) },
  ];
  const trajectories = boardProfiles.map((bp) => {
    let s = createArmStroke();
    const left = [s.left.phase];
    const right = [s.right.phase];
    const frames = Math.round(10 / DT);
    for (let i = 0; i < frames; i++) {
      const t = i * DT;
      // Board state is computed and then deliberately discarded: it is not
      // an input to stepArmStroke (structural decoupling).
      void bp.speed(t);
      void bp.accel(t);
      s = stepArmStroke(s, {
        dt: DT,
        leftRate: inputRate,
        rightRate: inputRate,
      });
      left.push(s.left.phase);
      right.push(s.right.phase);
    }
    return { name: bp.name, left, right, state: s };
  });
  const base = trajectories[0];
  for (const tr of trajectories) {
    for (let i = 0; i < base.left.length; i++) {
      assert.equal(tr.left[i], base.left[i],
        `${tr.name}: left phase trajectory is bit-identical to the calm board (board inertia never reaches the arms)`);
      assert.equal(tr.right[i], base.right[i],
        `${tr.name}: right phase trajectory is bit-identical to the calm board`);
    }
    const r = measureRate(tr.right, DT);
    assert.ok(Math.abs(r - inputRate) <= 0.02,
      `${tr.name}: measured stroke rate ${r.toFixed(4)} matches input ${inputRate} within 0.02 strokes/s`);
    const l = measureRate(tr.left, DT);
    assert.ok(Math.abs(l - inputRate) <= 0.02,
      `${tr.name}: left stroke rate ${l.toFixed(4)} matches input ${inputRate} within 0.02 strokes/s`);
    // Alternating default: the half-cycle offset is preserved exactly.
    const diff = Math.abs(tr.state.left.phase - tr.state.right.phase);
    assert.ok(Math.abs(diff - ARM_STROKE.alternateOffset) <= 1e-9 || Math.abs(diff - ARM_STROKE.alternateOffset - 1) <= 1e-9,
      `${tr.name}: alternating arms keep their half-cycle offset (diff ${diff.toFixed(6)})`);
  }
});

test("arm-input rate: locomotion stroke cadence is the input cadence under any board state", () => {
  // The input cadence command (movement layer) must equal strokeCadence of
  // the throttle whatever the board's speed/inertia/wave push does.
  const scenarios = [
    { name: "cold start", speed: 0, wave: null },
    { name: "fast start", speed: 5, wave: null },
    { name: "wave-pushed", speed: 1, wave: { strength: 0.8, driveSpeed: 6 } },
    { name: "slow glide", speed: 0.3, wave: null },
  ];
  const expected = strokeCadence(1);
  for (const sc of scenarios) {
    const base = createLocomotion();
    let loco = { ...base, speed: sc.speed };
    const rates = [];
    for (let i = 0; i < Math.round(3 / DT); i++) {
      loco = stepLocomotion(loco, {
        intent: { ...createIntent(), forward: 1 }, // full throttle held
        mode: "PADDLE",
        dt: DT,
        params: P,
        waveDrive: sc.wave,
      });
      rates.push(loco.strokeRate);
      assert.equal(loco.armRate, loco.strokeRate,
        `${sc.name}: the arm cadence command IS the input cadence`);
    }
    for (const r of rates.slice(30)) {
      assert.ok(Math.abs(r - expected) <= 0.01,
        `${sc.name}: stroke cadence ${r.toFixed(4)} matches strokeCadence(1) ${expected} within 0.01 regardless of board state`);
    }
    // And the arms follow that command exactly.
    let arms = createArmStroke();
    const phases = [arms.right.phase];
    for (let i = 0; i < Math.round(8 / DT); i++) {
      arms = stepArmStroke(arms, {
        dt: DT,
        leftRate: rates[rates.length - 1],
        rightRate: rates[rates.length - 1],
      });
      phases.push(arms.right.phase);
    }
    const measured = measureRate(phases, DT);
    assert.ok(Math.abs(measured - expected) <= 0.02,
      `${sc.name}: arm stroke rate ${measured.toFixed(4)} matches the input cadence ${expected} within 0.02 strokes/s`);
  }
});

// ---------------------------------------------------------------------------
// (c2) Left/right arms are decoupled from each other
// ---------------------------------------------------------------------------

test("arm-input rate: left and right arms respond independently", () => {
  const run = (leftRate, rightRate) => {
    let s = createArmStroke();
    const left = [s.left.phase];
    const right = [s.right.phase];
    const frames = Math.round(8 / DT);
    for (let i = 0; i < frames; i++) {
      s = stepArmStroke(s, { dt: DT, leftRate, rightRate });
      left.push(s.left.phase);
      right.push(s.right.phase);
    }
    return { left, right, state: s };
  };

  // Changing the LEFT input must not change the RIGHT arm's rate or phase.
  const a = run(1.0, 0.5);
  const b = run(2.0, 0.5);
  for (let i = 0; i < a.right.length; i++) {
    assert.equal(b.right[i], a.right[i],
      "right phase trajectory is bit-identical across different left inputs");
  }
  assert.equal(b.state.right.rate, a.state.right.rate,
    "right rate is unchanged when the left input changes");
  const rightRateA = measureRate(a.right, DT);
  const rightRateB = measureRate(b.right, DT);
  assert.ok(Math.abs(rightRateA - 0.5) <= 0.02 && Math.abs(rightRateB - 0.5) <= 0.02,
    `right arm measures 0.5 strokes/s in both runs (got ${rightRateA.toFixed(4)} / ${rightRateB.toFixed(4)})`);
  const leftRateA = measureRate(a.left, DT);
  const leftRateB = measureRate(b.left, DT);
  assert.ok(Math.abs(leftRateA - 1.0) <= 0.02 && Math.abs(leftRateB - 2.0) <= 0.02,
    `left arm measures its own input rate (got ${leftRateA.toFixed(4)} / ${leftRateB.toFixed(4)})`);

  // Single-side input strokes ONLY that arm; the other freezes mid-cycle.
  const single = run(1.2, 0);
  for (let i = 0; i < single.right.length; i++) {
    assert.equal(single.right[i], single.right[0],
      "one-sided input never moves the other arm's phase");
  }
  assert.equal(single.state.right.phase, single.right[0],
    "the resting arm's phase holds exactly");
  const singleLeft = measureRate(single.left, DT);
  assert.ok(Math.abs(singleLeft - 1.2) <= 0.02,
    `the stroking arm measures its input rate (got ${singleLeft.toFixed(4)})`);

  // Stroke AMPLITUDE never changes the rate (rate and amplitude decoupled).
  let s1 = createArmStroke();
  let s2 = createArmStroke();
  const p1 = [];
  const p2 = [];
  for (let i = 0; i < Math.round(5 / DT); i++) {
    s1 = stepArmStroke(s1, { dt: DT, leftRate: 1.0, rightRate: 1.0, leftBlend: 1, rightBlend: 1 });
    s2 = stepArmStroke(s2, { dt: DT, leftRate: 1.0, rightRate: 1.0, leftBlend: 0.2, rightBlend: 0.2 });
    p1.push(s1.right.phase);
    p2.push(s2.right.phase);
  }
  for (let i = 0; i < p1.length; i++) {
    assert.equal(p2[i], p1[i], "stroke amplitude never affects the stroke rate/phase");
  }
});

// ---------------------------------------------------------------------------
// Gimbal pass-through: not turning, the camera IS the intended look
// ---------------------------------------------------------------------------

test("gimbal: without a turn the camera yaw is exactly the intended heading and pitch settles on the intended pitch", () => {
  let g = createGimbal({ yaw: 0.3, pitch: 0.4, standing: 1 });
  g = stepGimbal(g, {
    dt: DT,
    standing: 1,
    turning: false,
    intendedYaw: 1.234,
    intendedPitch: 0.4,
    bodyYaw: -2.0, // body far away: must NOT leak into the yaw
    boardRoll: 0.2,
    boardPitch: 0.2,
  });
  assert.ok(Math.abs(g.yaw - 1.234) < 1e-9,
    `camera yaw is the intended heading exactly (got ${g.yaw})`);
  // Steady: pitch settles on the intended pitch, horizon stays level.
  for (let i = 0; i < Math.round(1 / DT); i++) {
    g = stepGimbal(g, {
      dt: DT,
      standing: 1,
      turning: false,
      intendedYaw: 1.234,
      intendedPitch: 0.55,
      bodyYaw: -2.0,
      boardRoll: 0.2,
      boardPitch: 0.2,
    });
  }
  assert.ok(Math.abs(g.pitch - 0.55) <= 0.02,
    `pitch settles on the intended pitch within 0.02 rad (err ${Math.abs(g.pitch - 0.55).toFixed(5)})`);
  assert.ok(Math.abs(g.yaw - 1.234) < 1e-9, "yaw stays on the intended heading");
  assert.ok(g.last.horizonRollError <= 0.02,
    `standing horizon stays level (roll err ${g.last.horizonRollError.toFixed(5)})`);
});
