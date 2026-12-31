import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOARD_DIMS,
  NOSE_CLEARANCE,
  NOSE_DECK_OFFSET,
  NOSE_PROBE,
  allowsNoseSubmerge,
  initialBoardState,
  stepBoard,
} from "../src/board-physics.ts";

const DT = 1 / 60;
const FLAT = () => 0;

function noseDeckY(state) {
  const cosPitch = Math.max(0.1, Math.cos(state.pitch));
  return state.heave + Math.sin(state.pitch) * NOSE_PROBE + cosPitch * NOSE_DECK_OFFSET;
}

function probeHeight(heightAt, dims = BOARD_DIMS) {
  return Math.max(
    heightAt(0, -NOSE_PROBE),
    heightAt(0, -0.96),
    heightAt(0, -dims.length * 0.42),
  );
}

function assertFinite(state, label) {
  for (const key of ["heave", "heaveVel", "pitch", "pitchVel", "roll", "rollVel"]) {
    assert.ok(Number.isFinite(state[key]), `${label}: ${key} is not finite`);
  }
}

// Buoyancy grace audit: critically-damped settle (no ringing, overshoot or
// snap), continuous velocity under steep chop, and dt-stable substepping.
test("buoyancy grace audit: displaced board settles monotonically with no overshoot", () => {
  const cases = [
    { axis: "heave", start: 0.3, target: 0.055 },
    { axis: "heave", start: 0.0, target: 0.055 },
    { axis: "pitch", start: 0.5, target: 0.035 },
    { axis: "pitch", start: -0.4, target: 0.035 },
    { axis: "roll", start: 0.4, target: 0 },
    { axis: "roll", start: -0.4, target: 0 },
  ];
  for (const { axis, start, target } of cases) {
    let state = { ...initialBoardState(), [axis]: start };
    const direction = Math.sign(start - target);
    let crossed = false;
    let peakSpeed = 0;
    let prevVelocity = state[`${axis}Vel`];
    for (let i = 0; i < 300; i++) {
      state = stepBoard(state, FLAT, DT);
      const relative = (state[axis] - target) * direction;
      if (relative < -1e-6) crossed = true;
      const velocity = state[`${axis}Vel`];
      peakSpeed = Math.max(peakSpeed, Math.abs(velocity));
      // Velocity change per frame stays bounded by the critically damped law.
      assert.ok(
        Math.abs(velocity - prevVelocity) <= 0.25,
        `${axis}: velocity jump ${Math.abs(velocity - prevVelocity)} at step ${i}`,
      );
      prevVelocity = velocity;
    }
    assert.equal(crossed, false, `${axis} overshot/ringed around target ${target}`);
    assert.ok(Math.abs(state[axis] - target) < 1e-5, `${axis} settled at ${state[axis]}`);
    assert.ok(peakSpeed > 0, `${axis} should actually move while settling`);
    assertFinite(state, `settle ${axis}`);
  }
});

test("buoyancy grace audit: projection enforces the nose floor smoothly without velocity kicks", () => {
  const chop = (x, z, t) =>
    0.4 * Math.sin(t * 1.7 - z * 0.9) + 0.15 * Math.sin(t * 2.9 + x * 2);
  let state = initialBoardState();
  let maxVelocityStepHeave = 0;
  let maxVelocityStepPitch = 0;
  let guardCount = 0;
  let maxOvershoot = 0;
  let maxUndershoot = 0;
  let maxVelocityKick = 0;

  for (let i = 0; i < 1800; i++) {
    const t = i * DT;
    const heightAt = (x, z) => chop(x, z, t);
    const free = stepBoard(state, heightAt, DT, BOARD_DIMS, "PEARL");
    const guarded = stepBoard(state, heightAt, DT);
    const floor = probeHeight(heightAt) + NOSE_CLEARANCE;
    const freeNose = noseDeckY(free);
    const guardedNose = noseDeckY(guarded);

    // Spring velocities must be identical to the unconstrained step: the guard
    // corrects position only and never injects an impulse.
    assert.ok(
      Math.abs(guarded.heaveVel - free.heaveVel) <= 1e-12 &&
        Math.abs(guarded.pitchVel - free.pitchVel) <= 1e-12,
      `guard injected a velocity kick at t=${t.toFixed(2)}`,
    );
    if (freeNose < floor - 1e-9) {
      guardCount++;
      maxOvershoot = Math.max(maxOvershoot, guardedNose - floor);
      maxUndershoot = Math.max(maxUndershoot, floor - guardedNose);
    }

    maxVelocityStepHeave = Math.max(
      maxVelocityStepHeave,
      Math.abs(guarded.heaveVel - state.heaveVel),
    );
    maxVelocityStepPitch = Math.max(
      maxVelocityStepPitch,
      Math.abs(guarded.pitchVel - state.pitchVel),
    );
    maxVelocityKick = Math.max(
      maxVelocityKick,
      Math.abs(guarded.heaveVel - free.heaveVel),
      Math.abs(guarded.pitchVel - free.pitchVel),
    );
    state = guarded;
    assertFinite(state, `chop t=${t.toFixed(2)}`);
  }

  assert.ok(guardCount > 0, "steep chop should exercise the nose guard");
  assert.ok(maxOvershoot <= 5e-4, `guard overshot the floor by ${maxOvershoot}`);
  assert.ok(maxUndershoot <= 1e-5, `guard left the nose below the floor by ${maxUndershoot}`);
  assert.equal(maxVelocityKick, 0, "guard must not kick spring velocity");
  // Per-frame velocity changes stay small in steep chop (smooth, not twitchy).
  assert.ok(maxVelocityStepHeave <= 0.06, `heave velocity step ${maxVelocityStepHeave}`);
  assert.ok(maxVelocityStepPitch <= 0.12, `pitch velocity step ${maxVelocityStepPitch}`);
});

test("buoyancy grace audit: internal substepping is dt-stable and consistent", () => {
  const slope = (x, z) => -z * 0.1 - x * 0.2;
  let coarse = initialBoardState();
  let fine = initialBoardState();
  coarse = stepBoard(coarse, slope, 1 / 30);
  fine = stepBoard(stepBoard(fine, slope, 1 / 60), slope, 1 / 60);
  for (const key of ["heave", "heaveVel", "pitch", "pitchVel", "roll", "rollVel"]) {
    assert.ok(Math.abs(coarse[key] - fine[key]) < 1e-12, `${key} differs across dt split`);
  }

  // Variable dt on a steep wave remains finite and bounded.
  const wave = (x, z, t) => 0.5 * Math.sin(t * 2.1 - z * 1.1) + 0.2 * Math.sin(t * 3.3 + x * 1.7);
  const dts = [1 / 144, 1 / 60, 1 / 30, 1 / 75, 1 / 120, 1 / 30];
  let state = initialBoardState();
  let t = 0;
  for (let i = 0; i < 900; i++) {
    const dt = dts[i % dts.length];
    const heightAt = (x, z) => wave(x, z, t);
    state = stepBoard(state, heightAt, dt);
    assertFinite(state, `variable dt step ${i}`);
    assert.ok(Math.abs(state.heave) < 3 && Math.abs(state.pitch) < 2, `state blew up at step ${i}`);
    t += dt;
  }
  // Zero / negative dt is a no-op, not a NaN source.
  const frozen = stepBoard(state, () => 0, 0);
  assert.deepEqual(frozen, state);
});

// Nose-on-water: the nose deck stays on/above the sampled surface in every
// non-deliberate state, including steep waves and arbitrary initial states.
test("nose-on-water: nose deck never penetrates the surface outside pearl/turtle", () => {
  const cases = [
    {
      name: "steep chop",
      heightAt: (t) => (x, z) =>
        0.4 * Math.sin(t * 1.7 - z * 0.9) + 0.15 * Math.sin(t * 2.9 + x * 2),
    },
    {
      name: "fast wave",
      heightAt: (t) => (x, z) => 1.2 * Math.sin(t * 4 - z * 2.5),
    },
    {
      name: "rising face from calm",
      heightAt: (t) => () => 0.8 * Math.sin(2 * t) ** 2,
    },
  ];
  for (const { name, heightAt } of cases) {
    let state = initialBoardState();
    let worst = Infinity;
    for (let i = 0; i < 1800; i++) {
      const t = i * DT;
      const h = heightAt(t);
      state = stepBoard(state, h, DT);
      const clearance = noseDeckY(state) - (probeHeight(h) + NOSE_CLEARANCE);
      worst = Math.min(worst, clearance);
      assert.ok(
        clearance >= -1e-5,
        `${name}: nose below floor by ${(-clearance).toFixed(5)} at t=${t.toFixed(2)}`,
      );
      assertFinite(state, `${name} t=${t.toFixed(2)}`);
    }
    assert.ok(worst >= -1e-5, `${name}: worst clearance ${worst}`);
  }

  // Custom board dimensions keep the same nose-on-water guarantee.
  const dims = { length: 3.1, width: 0.62 };
  let state = initialBoardState();
  const h = (x, z) => 0.6 * Math.sin(2.4 - z * 1.4);
  for (let i = 0; i < 600; i++) {
    state = stepBoard(state, h, DT, dims);
    const clearance = noseDeckY(state) - (probeHeight(h, dims) + NOSE_CLEARANCE);
    assert.ok(clearance >= -1e-5, `custom dims nose below floor by ${-clearance}`);
  }
});

// Pearl / turtle only submerge: deliberate states may let the bow go under;
// every other state keeps the nose-on-water constraint active.
test("pearl/turtle only submerge: deliberate modes submerge, all other modes stay guarded", () => {
  assert.equal(allowsNoseSubmerge("PEARL"), true);
  assert.equal(allowsNoseSubmerge("pearl"), true);
  assert.equal(allowsNoseSubmerge("TURTLE_ROLL"), true);
  assert.equal(allowsNoseSubmerge("turtle"), true);
  for (const mode of ["LINEUP", "POSITIONING", "TURNING", "PADDLE", "LIE_DOWN", "CHASE", "TAKEOFF", "RIDING", "PUSH_OVER", "", undefined]) {
    assert.equal(allowsNoseSubmerge(mode), false, `${mode} must not allow submersion`);
  }

  const rising = (t) => () => 0.8 * Math.sin(2 * t) ** 2;

  function run(mode, optionStyle) {
    let state = initialBoardState();
    let minClearance = Infinity;
    let maxStepHeaveVel = 0;
    let maxStepPitchVel = 0;
    for (let i = 0; i < 600; i++) {
      const t = i * DT;
      const h = rising(t);
      const prev = state;
      if (optionStyle === "options") state = stepBoard(state, h, DT, { mode });
      else if (optionStyle === "fourth-string") state = stepBoard(state, h, DT, mode);
      else if (optionStyle === "undefined-mode") state = stepBoard(state, h, DT, undefined, mode);
      else state = stepBoard(state, h, DT, BOARD_DIMS, mode);
      const clearance = noseDeckY(state) - probeHeight(h);
      minClearance = Math.min(minClearance, clearance);
      maxStepHeaveVel = Math.max(maxStepHeaveVel, Math.abs(state.heaveVel - prev.heaveVel));
      maxStepPitchVel = Math.max(maxStepPitchVel, Math.abs(state.pitchVel - prev.pitchVel));
      assertFinite(state, `${mode} t=${t.toFixed(2)}`);
    }
    return { minClearance, maxStepHeaveVel, maxStepPitchVel };
  }

  for (const mode of ["TURTLE_ROLL", "PEARL", "turtle-roll", "pearl"]) {
    const result = run(mode, "fifth");
    assert.ok(
      result.minClearance < -0.1,
      `${mode} should be allowed to submerge, min clearance ${result.minClearance}`,
    );
    // Even submerged, the spring stays smooth and bounded.
    assert.ok(result.maxStepHeaveVel <= 0.08, `${mode} heave velocity step ${result.maxStepHeaveVel}`);
    assert.ok(result.maxStepPitchVel <= 0.08, `${mode} pitch velocity step ${result.maxStepPitchVel}`);
  }
  // Calling conventions all honour the mode gate.
  assert.ok(run("PEARL", "options").minClearance < -0.1);
  assert.ok(run("TURTLE_ROLL", "fourth-string").minClearance < -0.1);
  assert.ok(run("PEARL", "undefined-mode").minClearance < -0.1);

  for (const mode of ["LINEUP", "POSITIONING", "TURNING", "PADDLE", "LIE_DOWN", "CHASE", "TAKEOFF", "RIDING", "PUSH_OVER", "UNKNOWN", undefined]) {
    const result = run(mode, "fifth");
    assert.ok(
      result.minClearance >= NOSE_CLEARANCE - 1e-4,
      `${mode} must keep the nose on water, min clearance ${result.minClearance}`,
    );
  }
});
