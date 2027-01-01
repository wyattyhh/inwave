// Body follow-through chain tests (src/body-follow.ts).
//
// Covers the required animation invariants:
//  - head leads chest leads hips leads legs during turn onset (lag ordering)
//  - segments settle to alignment going straight
//  - relative-yaw joint clamps are respected
//  - angle wrapping takes the shortest arc across +/-180 deg
//  - frame-rate independence (20/60/120 Hz trace the same curve)
//  - no NaN/jitter at zero turn rate or rapid reversal
//  - arm modulation: prone paddle asymmetry signs/gains, riding brace scale,
//    neutral when straight, clamped channel shifts
//  - resolveBodyFollowParams: clamping out-of-range ?tune values, ignoring
//    non-finite values, defaults passthrough
//  - paramsFromSearch: ?tune URL override, invalid values ignored

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyArmPose,
  armFollow,
  createBodyFollow,
  resolveBodyFollowParams,
  stepBodyFollow,
} from "../src/body-follow.ts";
import { DEFAULT_PARAMS, paramsFromSearch } from "../src/params.ts";

const P = DEFAULT_PARAMS;

const zeroFrame = () => ({
  headYaw: 0, chestYaw: 0, hipsYaw: 0, legsYaw: 0,
  chestRoll: 0, hipsRoll: 0, hipShift: 0, kneeCompress: 0,
  turnIntensity: 0, turnNorm: 0, paddleAsym: 0, brace: 0, chestV: 0,
});

function frame(dt, overrides = {}) {
  return {
    dt,
    boardYaw: 0,
    gazeYaw: 0,
    bodyYaw: 0,
    turnRate: 0,
    popUp: 0,
    params: P,
    ...overrides,
  };
}

/** Integrate the chain under a sustained right turn, sampling each frame. */
function runTurn({ dt = 1 / 60, frames = 120, turnRate = 1.1, gazeLead = 0.35, ...rest }) {
  let state = createBodyFollow();
  const trace = [];
  for (let i = 0; i < frames; i++) {
    // The gaze leads the turn onset (gaze cascade is faster than locomotion).
    const lead = Math.min(1, (i + 1) * dt / 0.3) * gazeLead * turnRate;
    state = stepBodyFollow(state, frame(dt, {
      gazeYaw: lead,
      bodyYaw: Math.min(turnRate * 0.5, lead * 0.6),
      turnRate,
      ...rest,
    }));
    trace.push(state.last);
  }
  return trace;
}

test("lag ordering: head leads chest leads hips leads legs during turn onset", () => {
  const trace = runTurn({});
  // Before full convergence (mid-onset) the segment magnitudes must order.
  for (const i of [5, 10, 20, 35]) {
    const f = trace[i];
    assert.ok(
      Math.abs(f.headYaw) > Math.abs(f.chestYaw),
      `frame ${i}: head ${f.headYaw} must lead chest ${f.chestYaw}`,
    );
    assert.ok(
      Math.abs(f.chestYaw) > Math.abs(f.hipsYaw) + 1e-4,
      `frame ${i}: chest ${f.chestYaw} must lead hips ${f.hipsYaw}`,
    );
    assert.ok(
      Math.abs(f.hipsYaw) > Math.abs(f.legsYaw) + 1e-4,
      `frame ${i}: hips ${f.hipsYaw} must lead legs ${f.legsYaw}`,
    );
  }
});

test("lag sign: all segments turn the same direction, trailing behind the head", () => {
  const trace = runTurn({ turnRate: 0.9 });
  const mid = trace[25];
  assert.ok(mid.headYaw > 0 && mid.chestYaw > 0 && mid.hipsYaw > 0 && mid.legsYaw > 0,
    "a right turn moves every segment positively (same shortest-arc direction)");
  const left = runTurn({ turnRate: -0.9 });
  const midL = left[25];
  assert.ok(midL.headYaw < 0 && midL.chestYaw < 0 && midL.hipsYaw < 0 && midL.legsYaw < 0,
    "a left turn moves every segment negatively");
});

test("segments settle to alignment going straight (no residual twist)", () => {
  // Turn hard for 4 s, then release to straight for 6 s.
  let state = createBodyFollow();
  for (let i = 0; i < 240; i++) {
    state = stepBodyFollow(state, frame(1 / 60, {
      gazeYaw: 0.4,
      bodyYaw: 0.25,
      turnRate: 1.1,
    }));
  }
  for (let i = 0; i < 360; i++) {
    state = stepBodyFollow(state, frame(1 / 60, {
      gazeYaw: 0,
      bodyYaw: 0,
      turnRate: 0,
    }));
  }
  const end = state.last;
  for (const key of ["chestYaw", "hipsYaw", "legsYaw", "chestRoll", "hipShift"]) {
    assert.ok(Math.abs(end[key]) < 0.02, `${key} settles to ~0, got ${end[key]}`);
  }
  assert.ok(end.paddleAsym < 0.02 && end.brace < 0.02, "arm modulators ease out straight");
});

test("relative-yaw joint clamps are respected under extreme turns", () => {
  const trace = runTurn({ turnRate: 3, gazeLead: 1.2, frames: 200 });
  const cfg = resolveBodyFollowParams(P);
  let worst = { chest: 0, hips: 0, legs: 0 };
  for (const f of trace) {
    worst.chest = Math.max(worst.chest, Math.abs(f.chestYaw));
    worst.hips = Math.max(worst.hips, Math.abs(f.hipsYaw - f.chestYaw));
    worst.legs = Math.max(worst.legs, Math.abs(f.legsYaw - f.hipsYaw));
  }
  assert.ok(worst.chest <= cfg.chestYawClamp + 1e-6, `chest clamp: ${worst.chest}`);
  assert.ok(worst.hips <= cfg.hipsYawClamp + 1e-6, `hips clamp: ${worst.hips}`);
  assert.ok(worst.legs <= cfg.legsYawClamp + 1e-6, `legs clamp: ${worst.legs}`);
});

test("angle wrap: crossing +/-180 deg takes the shortest arc, no long-way spin", () => {
  let state = createBodyFollow();
  // Head/body just past the branch cut while the board crosses 180 deg.
  let boardYaw = Math.PI - 0.02;
  let chestSeen = 0;
  for (let i = 0; i < 60; i++) {
    boardYaw += 0.03; // crosses PI
    const wrapped = boardYaw - Math.floor((boardYaw + Math.PI) / (Math.PI * 2)) * Math.PI * 2;
    state = stepBodyFollow(state, frame(1 / 60, {
      boardYaw: wrapped,
      gazeYaw: wrapped + 0.5,
      bodyYaw: wrapped + 0.25,
      turnRate: 1.0,
    }));
    chestSeen = state.last.chestYaw;
  }
  assert.ok(Math.abs(chestSeen) <= P.bodyChestYawClamp + 1e-6,
    `chest stays a small board-local offset across the cut, got ${chestSeen}`);
  // No segment ever jumps more than a frame's plausible distance:
  let state2 = createBodyFollow();
  let prevYaw = Math.PI - 0.01;
  let maxJump = 0;
  for (let i = 0; i < 30; i++) {
    prevYaw += 0.2; // fast board yaw sweeping through the branch cut
    const wrapped = prevYaw - Math.floor((prevYaw + Math.PI) / (Math.PI * 2)) * Math.PI * 2;
    state2 = stepBodyFollow(state2, frame(1 / 60, {
      boardYaw: wrapped,
      gazeYaw: wrapped,
      bodyYaw: wrapped,
      turnRate: 0,
    }));
    maxJump = Math.max(maxJump, Math.abs(state2.last.chestYaw));
  }
  assert.ok(maxJump < 0.05, `chest never spins the long way at the cut, max ${maxJump}`);
});

test("frame-rate independence: 20/60/120 Hz trace the same continuous curve", () => {
  const run = (dt) => runTurn({ dt, frames: Math.round(2.0 / dt), turnRate: 1.1 });
  const ref = run(1 / 60);
  const slow = run(1 / 20);
  const fast = run(1 / 120);
  const at = (trace, tSec, dt) => trace[Math.min(trace.length - 1, Math.round(tSec / dt) - 1)];
  for (const tSec of [0.4, 0.8, 1.2, 1.6]) {
    const r = at(ref, tSec, 1 / 60);
    const s = at(slow, tSec, 1 / 20);
    const f = at(fast, tSec, 1 / 120);
    assert.ok(Math.abs(r.chestYaw - s.chestYaw) < 0.08, `chest 60vs20Hz @${tSec}s: ${r.chestYaw} vs ${s.chestYaw}`);
    assert.ok(Math.abs(r.chestYaw - f.chestYaw) < 0.04, `chest 60vs120Hz @${tSec}s: ${r.chestYaw} vs ${f.chestYaw}`);
    assert.ok(Math.abs(r.legsYaw - s.legsYaw) < 0.08, `legs 60vs20Hz @${tSec}s: ${r.legsYaw} vs ${s.legsYaw}`);
  }
});

test("no NaN or jitter at zero turn rate and rapid reversal", () => {
  let state = createBodyFollow();
  // Long straight idle with noisy board bob.
  for (let i = 0; i < 300; i++) {
    state = stepBodyFollow(state, frame(1 / 60, {
      gazeYaw: Math.sin(i * 0.05) * 0.05,
      bodyYaw: Math.sin(i * 0.03) * 0.03,
      turnRate: 0,
    }));
    const f = state.last;
    for (const key of ["headYaw", "chestYaw", "hipsYaw", "legsYaw", "chestRoll", "brace", "paddleAsym"]) {
      assert.ok(Number.isFinite(f[key]), `${key} stays finite (frame ${i})`);
    }
    assert.ok(Math.abs(f.chestV) < 0.5, `chest spring velocity stays bounded (frame ${i})`);
  }
  // Rapid left/right reversal every 15 frames.
  let peakV = 0;
  for (let i = 0; i < 600; i++) {
    const dir = Math.floor(i / 15) % 2 === 0 ? 1 : -1;
    state = stepBodyFollow(state, frame(1 / 60, {
      gazeYaw: dir * 0.6,
      bodyYaw: dir * 0.3,
      turnRate: dir * 1.4,
    }));
    peakV = Math.max(peakV, Math.abs(state.chestV));
    for (const key of ["chestYaw", "hipsYaw", "legsYaw", "chestV"]) {
      assert.ok(Number.isFinite(state[key] ?? state.last[key]), `${key} finite under reversal`);
    }
  }
  assert.ok(peakV < 6, `spring velocity bounded under reversal, max ${peakV}`);
});

test("variable dt spikes (lag frames) stay stable and bounded", () => {
  let state = createBodyFollow();
  const dts = [0.5, 1 / 60, 0.25, 1 / 60, 0.1, 1 / 60, 0.4];
  for (let i = 0; i < 120; i++) {
    state = stepBodyFollow(state, frame(dts[i % dts.length], {
      gazeYaw: 0.5,
      bodyYaw: 0.3,
      turnRate: 1.1,
    }));
    for (const key of ["chestYaw", "hipsYaw", "legsYaw"]) {
      assert.ok(Number.isFinite(state.last[key]), `${key} finite with dt spikes`);
    }
  }
  assert.ok(Math.abs(state.last.chestYaw) <= P.bodyChestYawClamp + 1e-6);
});

test("prone paddle asymmetry: inside arm delays and gains, outside advances, neutral straight", () => {
  // Sustained prone right turn.
  let state = createBodyFollow();
  for (let i = 0; i < 90; i++) {
    state = stepBodyFollow(state, frame(1 / 60, { gazeYaw: 0.3, bodyYaw: 0.2, turnRate: 1.0, popUp: 0 }));
  }
  const right = armFollow(state.last, 1);
  const left = armFollow(state.last, -1);
  assert.ok(state.last.paddleAsym > 0.3, "prone asym intensity engages on a sustained turn");
  assert.ok(right.phaseShift > 0, `inside (right) arm phase delays, got ${right.phaseShift}`);
  assert.ok(left.phaseShift < 0, `outside (left) arm phase advances, got ${left.phaseShift}`);
  assert.ok(right.strokeGain > left.strokeGain, "inside arm strokes stronger than outside");
  assert.ok(right.strokeGain > 1 && left.strokeGain < 1);
  // Left turn mirrors the roles.
  let stateL = createBodyFollow();
  for (let i = 0; i < 90; i++) {
    stateL = stepBodyFollow(stateL, frame(1 / 60, { gazeYaw: -0.3, bodyYaw: -0.2, turnRate: -1.0, popUp: 0 }));
  }
  const rightL = armFollow(stateL.last, 1);
  const leftL = armFollow(stateL.last, -1);
  assert.ok(leftL.phaseShift > 0 && rightL.phaseShift < 0, "left turn: inside (left) arm delays");
  // Straight: fully neutral.
  let stateS = createBodyFollow();
  for (let i = 0; i < 180; i++) {
    stateS = stepBodyFollow(stateS, frame(1 / 60, { popUp: 0 }));
  }
  const neutral = armFollow(stateS.last, 1);
  assert.equal(neutral.phaseShift, 0);
  assert.equal(neutral.strokeGain, 1);
  assert.equal(neutral.active, 0);
});

test("riding brace scales with turn intensity and fades in standing only", () => {
  let state = createBodyFollow();
  for (let i = 0; i < 90; i++) {
    state = stepBodyFollow(state, frame(1 / 60, { gazeYaw: 0.3, bodyYaw: 0.2, turnRate: 1.0, popUp: 1 }));
  }
  const lead = armFollow(state.last, 1); // right turn -> right arm inside/lead
  const trail = armFollow(state.last, -1);
  assert.ok(state.last.brace > 0.3, "brace engages riding");
  assert.ok(lead.wristZ < 0, "lead arm reaches forward (down the line)");
  assert.ok(trail.wristZ > 0, "trailing arm swings back");
  assert.ok(trail.yawOut !== 0, "trailing arm counter-rotates");
  assert.ok(lead.wristX > 0, "lead arm presses toward the carved (right) rail");
  // Harder turn -> stronger brace (monotone).
  let stateHard = createBodyFollow();
  for (let i = 0; i < 90; i++) {
    stateHard = stepBodyFollow(stateHard, frame(1 / 60, { gazeYaw: 0.5, bodyYaw: 0.35, turnRate: 2.2, popUp: 1 }));
  }
  assert.ok(stateHard.last.brace > state.last.brace, "brace grows with turn rate");
  // Kick-out boosts the brace.
  let stateKick = createBodyFollow();
  for (let i = 0; i < 90; i++) {
    stateKick = stepBodyFollow(stateKick, frame(1 / 60, { gazeYaw: 0.3, bodyYaw: 0.2, turnRate: 1.0, popUp: 1, kickOut: true }));
  }
  assert.ok(stateKick.last.brace > state.last.brace, "kick-out boosts the brace");
  // Prone: no brace.
  let stateProne = createBodyFollow();
  for (let i = 0; i < 90; i++) {
    stateProne = stepBodyFollow(stateProne, frame(1 / 60, { gazeYaw: 0.3, bodyYaw: 0.2, turnRate: 1.0, popUp: 0 }));
  }
  assert.ok(stateProne.last.brace < 0.02, "no brace prone");
  const proneArm = armFollow(stateProne.last, 1);
  assert.equal(proneArm.wristZ, 0, "no brace offsets prone");
});

test("applyArmPose only shifts the brace channels and stays clamped", () => {
  const base = [0.295, -0.6, 0.065, 42, -2, -0.25, 0.06, -0.42, 0.015, 0.03];
  const neutral = [...base];
  applyArmPose(neutral, armFollow(zeroFrame(), 1));
  assert.deepEqual(neutral, base, "zero-intensity modulation is a no-op");
  const mod = { phaseShift: 0, strokeGain: 1, wristX: 0.06, wristZ: -0.16, yawOut: -0.12, roll: 0.1, active: 1 };
  const posed = [...base];
  applyArmPose(posed, mod);
  assert.ok(Math.abs(posed[0] - (base[0] + 0.06)) < 1e-9, "wristX shifted");
  assert.ok(Math.abs(posed[1] - (base[1] - 0.16)) < 1e-9, "wristZ shifted");
  assert.ok(Math.abs(posed[6] - (base[6] - 0.12)) < 1e-9, "yawOut shifted");
  assert.ok(Math.abs(posed[7] - (base[7] + 0.1)) < 1e-9, "roll shifted");
  for (const k of [2, 3, 4, 5, 8, 9]) assert.equal(posed[k], base[k], `channel ${k} untouched`);
  // Extreme modulation clamps to plausible joint ranges.
  const extreme = [...base];
  applyArmPose(extreme, { phaseShift: 0, strokeGain: 1, wristX: 5, wristZ: -5, yawOut: 9, roll: 9, active: 1 });
  assert.ok(Math.abs(extreme[0]) <= 0.55 && Math.abs(extreme[1]) <= 1.0 && Math.abs(extreme[6]) <= 1.2 && Math.abs(extreme[7]) <= 0.8,
    "applied channels stay clamped");
});

test("resolveBodyFollowParams clamps out-of-range and ignores non-finite values", () => {
  const cfg = resolveBodyFollowParams({
    ...P,
    bodyHeadLead: 5,
    bodyChestTau: -1,
    bodyLegsTau: 99,
    bodyHipsYawClamp: NaN,
    bodyTurnRef: Infinity,
  });
  assert.equal(cfg.headLead, 1, "headLead clamped high");
  assert.equal(cfg.chestTau, 0.03, "chestTau clamped low");
  assert.equal(cfg.legsTau, 1.2, "legsTau clamped high");
  assert.ok(Number.isFinite(cfg.hipsYawClamp), "NaN falls back to a finite default");
  assert.equal(cfg.turnRef, (0.4 + 3) / 2, "Infinity is invalid -> range midpoint");
  const passthrough = resolveBodyFollowParams(P);
  assert.equal(passthrough.headLead, P.bodyHeadLead);
  assert.equal(passthrough.armBrace, P.bodyArmBrace);
});

test("?tune URL parsing: body params override, invalid values ignored", () => {
  const tuned = paramsFromSearch("?bodyHeadLead=0.8&bodyArmBrace=0.9");
  assert.equal(tuned.bodyHeadLead, 0.8);
  assert.equal(tuned.bodyArmBrace, 0.9);
  const invalid = paramsFromSearch("?bodyHipsTau=abc&bodyRollGain=oops");
  assert.equal(invalid.bodyHipsTau, P.bodyHipsTau, "non-numeric ?tune value ignored");
  assert.equal(invalid.bodyRollGain, P.bodyRollGain, "non-numeric ?tune value ignored");
  // A clamped override still animates sanely end to end.
  let state = createBodyFollow();
  for (let i = 0; i < 120; i++) {
    state = stepBodyFollow(state, frame(1 / 60, {
      gazeYaw: 0.4, bodyYaw: 0.25, turnRate: 1.1,
      params: paramsFromSearch("?bodyLegsTau=99&bodyChestTau=0.001"),
    }));
  }
  assert.ok(Number.isFinite(state.last.legsYaw));
  assert.ok(Math.abs(state.last.chestYaw) <= resolveBodyFollowParams(paramsFromSearch("?bodyChestYawClamp=99")).chestYawClamp + 1e-6);
});

test("sitting turn carries the chest follow-through without popping", () => {
  // Seated pivot: chest rises smoothly from 0 and settles under the clamp;
  // consecutive-frame deltas stay small (no single-frame snap).
  let state = createBodyFollow();
  let maxDelta = 0;
  let prevChest = 0;
  for (let i = 0; i < 150; i++) {
    state = stepBodyFollow(state, frame(1 / 60, {
      gazeYaw: Math.min(0.9, i * 0.02),
      bodyYaw: Math.min(0.6, i * 0.012),
      turnRate: 1.2,
    }));
    maxDelta = Math.max(maxDelta, Math.abs(state.last.chestYaw - prevChest));
    prevChest = state.last.chestYaw;
  }
  assert.ok(maxDelta < 0.08, `no single-frame chest pop, max delta ${maxDelta}`);
  assert.ok(state.last.chestYaw > 0.3, "chest carries real follow-through at the end of the pivot");
});
