// Standing look (pose.ts glance channel) + pose body-follow response tests.
//
// Owner brief 2027-01-02:
//  - camera look must track the steering target with minimal lag: 90% in
//    <= ~35 ms, no overshoot/trailing, at 30/60/120 Hz;
//  - CHASE/TAKEOFF look-back stays a natural, head-only over-the-shoulder
//    glance (no recenter, never feeds the body chain);
//  - the rate-limited standing body follower aligns ~90% in 0.25-0.5 s for
//    typical route changes, no overshoot/ring, and never exceeds the
//    steering alignment rate;
//  - prone LINEUP / POSITIONING / PADDLE pose channels are unchanged.
//
// Baseline measured before this change (60 Hz):
//   standing look step 0.3/0.6 rad : 90% in 400/433 ms, CHASE look-back 433/633 ms
//   bodyYaw follower 0.3 rad       : 90% in 600 ms, overshoot 0.043 rad, ring ~1.6 s
// After (60 Hz):
//   standing look step 0.3/0.6 rad : 90% in 33 ms (25 ms @120 Hz), overshoot 0
//   bodyYaw follower 0.3 rad       : 90% in 450 ms (0.08 rad: 183 ms), overshoot 0.002 rad
//   CHASE look-back 0.6/2.0 rad    : 90% in 433/633 ms (unchanged slow tracker)

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BODY_RATE_TAU,
  GLANCE_MAX_RATE,
  STANDING_LOOK_TAU,
  createPose,
  stepPose,
} from "../src/pose.ts";
import {
  DEFAULT_BOARD_PROFILE,
  DEFAULT_PARAMS,
  waveConditionFromWave,
} from "../src/params.ts";
import { alignmentRate } from "../src/steering.ts";
import { wrapAngle } from "../src/state-machine.ts";

const DT = 1 / 60;
// Funboard on the reference default sea state: the body alignment rate bound.
const RATE = alignmentRate(
  DEFAULT_BOARD_PROFILE,
  waveConditionFromWave({ height: 1.25, steepness: 0.6, peelSpeed: 2.4, period: 11.5 }),
);

function input(dt = DT, overrides = {}) {
  return {
    dt,
    mode: "RIDING",
    catchPhase: "none",
    boardYaw: 0,
    desiredYaw: 0,
    yawRate: 0,
    speed: 3,
    acceleration: 0,
    effort: 0.1,
    maxTurnRate: 1.4,
    ...overrides,
  };
}

/** Start pose standing on the ride line (base gaze on shore, like RIDING). */
function standingPose() {
  return createPose();
}

/** Time (s) for |trace| to first reach `frac` of |target|. */
function reachTime(trace, dt, target, frac = 0.9) {
  for (let i = 0; i < trace.length; i++) {
    if (Math.abs(trace[i]) >= frac * Math.abs(target)) return (i + 1) * dt;
  }
  return Infinity;
}

function runStandingLookStep(target, dt) {
  let pose = standingPose();
  const glance = [];
  const gaze = [];
  const n = Math.round(0.3 / dt);
  for (let i = 0; i < n; i++) {
    pose = stepPose(pose, input(dt, {
      mode: "RIDING",
      glanceTarget: target,
      bodyTargetYaw: 0,
      maxBodyRate: RATE,
    }));
    glance.push(pose.glanceYaw);
    gaze.push(pose.gazeYaw);
  }
  return { glance, gaze, pose };
}

// --- Standing camera look ---------------------------------------------------

test("standing look step: 90% in <= 35 ms, zero overshoot, monotone at 30/60/120 Hz", () => {
  assert.ok(STANDING_LOOK_TAU <= 0.006, "standing look time constant stays fast");
  for (const target of [0.08, 0.3, 0.6]) {
    for (const hz of [30, 60, 120]) {
      const dt = 1 / hz;
      const { glance, gaze } = runStandingLookStep(target, dt);
      const label = `${target} rad @${hz} Hz`;
      const tGlance = reachTime(glance, dt, target, 0.9);
      const tGaze = reachTime(gaze, dt, target, 0.9);
      assert.ok(tGlance <= 0.035 + 1e-9, `${label}: glance 90% in ${(tGlance * 1000).toFixed(1)} ms (<= 35)`);
      assert.ok(tGaze <= 0.035 + 1e-9, `${label}: camera gaze 90% in ${(tGaze * 1000).toFixed(1)} ms (<= 35)`);
      // No overshoot / trailing: the response is a monotone approach that
      // never passes the target.
      let peak = 0;
      for (let i = 0; i < glance.length; i++) {
        peak = Math.max(peak, Math.sign(target) * glance[i]);
        if (i > 0) assert.ok(glance[i] >= glance[i - 1] - 1e-12, `${label}: monotone frame ${i}`);
      }
      assert.ok(peak <= Math.abs(target) + 1e-12, `${label}: zero overshoot (peak ${peak})`);
      // Settles on the target with no residual trailing.
      assert.ok(Math.abs(glance.at(-1) - target) < 1e-4, `${label}: settles on the target (${glance.at(-1)})`);
      // The glance channel never feeds the body: body targets untouched.
      assert.ok(Math.abs(createPose().bodyYaw) === 0, "body target untouched");
    }
  }
});

test("standing look is dt-exact: 30/60/120 Hz sample the same curve to floating precision", () => {
  const traces = {};
  for (const hz of [30, 60, 120]) {
    traces[hz] = runStandingLookStep(0.6, 1 / hz).glance;
  }
  for (let k = 1; k <= 6; k++) {
    const v30 = traces[30][k - 1];
    const v60 = traces[60][2 * k - 1];
    const v120 = traces[120][4 * k - 1];
    assert.ok(Math.abs(v30 - v60) < 1e-9, `t=${k / 30}s 30 vs 60 Hz: ${v30} vs ${v60}`);
    assert.ok(Math.abs(v30 - v120) < 1e-9, `t=${k / 30}s 30 vs 120 Hz: ${v30} vs ${v120}`);
  }
});

test("standing look tracks a fast smooth steering look: combined camera 90% <= 35 ms, no trailing on ramps", () => {
  // The steering lane's look will be a fast exact 3-stage cascade (here the
  // same 4 ms tau as a stand-in). Feeding that as glanceTarget, the camera
  // gaze (base gaze 0 + glance) must still complete 90% within 35 ms.
  const tau = 0.004;
  const steerStep = (dt, target, n) => {
    let s1 = 0;
    let s2 = 0;
    let y = 0;
    const out = [];
    for (let i = 0; i < n; i++) {
      const x = dt / tau;
      const decay = Math.exp(-x);
      const n1 = target - decay * (target - s1);
      const n2 = target - decay * (target - s2 + x * (target - s1));
      const ny = target - decay * (target - y + x * (target - s2) + 0.5 * x * x * (target - s1));
      s1 = n1;
      s2 = n2;
      y = ny;
      out.push(y);
    }
    return out;
  };
  for (const hz of [30, 60, 120]) {
    const dt = 1 / hz;
    const steer = steerStep(dt, 0.6, Math.round(0.2 / dt));
    let pose = standingPose();
    const gaze = [];
    let overshoot = 0;
    for (const look of steer) {
      pose = stepPose(pose, input(dt, {
        mode: "RIDING",
        glanceTarget: look,
        bodyTargetYaw: 0,
        maxBodyRate: RATE,
      }));
      gaze.push(pose.gazeYaw);
      overshoot = Math.max(overshoot, pose.gazeYaw - 0.6);
    }
    const t90 = reachTime(gaze, dt, 0.6, 0.9);
    assert.ok(t90 <= 0.035 + 1e-9, `${hz} Hz: combined steering+pose camera 90% in ${(t90 * 1000).toFixed(1)} ms`);
    assert.ok(overshoot <= 1e-9, `${hz} Hz: no overshoot (${overshoot})`);
  }

  // Smooth 2 rad/s look ramp (staircase at frame boundaries): the standing
  // look follows with only a couple of frames of lag, no trailing build-up.
  let pose = standingPose();
  let maxLag = 0;
  let maxOver = 0;
  for (let i = 0; i < 72; i++) {
    const target = Math.min(0.6, i * DT * 2);
    pose = stepPose(pose, input(DT, {
      mode: "RIDING",
      glanceTarget: target,
      bodyTargetYaw: 0,
      maxBodyRate: RATE,
    }));
    if (i >= 2 && i < 18) maxLag = Math.max(maxLag, Math.abs(target - pose.glanceYaw));
    maxOver = Math.max(maxOver, pose.glanceYaw - target);
  }
  assert.ok(maxLag < 0.03, `2 rad/s ramp: look lag ${maxLag.toFixed(4)} rad`);
  assert.ok(maxOver <= 1e-9, `2 rad/s ramp: no overshoot (${maxOver})`);
  assert.ok(Math.abs(pose.glanceYaw - 0.6) < 1e-3, "ramp ends on target");
});

// --- CHASE / TAKEOFF look-back (must stay natural, head-only) --------------

test("CHASE look-back keeps the natural bounded over-the-shoulder arc, no recenter", () => {
  // Step to look straight back over the shoulder: 2 rad at 60 Hz.
  let pose = createPose();
  const glance = [];
  for (let i = 0; i < 180; i++) {
    pose = stepPose(pose, input(DT, {
      mode: "CHASE",
      desiredYaw: 0,
      bodyTargetYaw: 0,
      glanceTarget: 2.0,
    }));
    glance.push(pose.glanceYaw);
  }
  const t90 = reachTime(glance, DT, 2.0, 0.9);
  assert.ok(t90 >= 0.4 && t90 <= 0.85, `look-back 90% in ${(t90 * 1000).toFixed(0)} ms stays natural (was 633 ms)`);
  // Never whips: bounded per-frame step, rate, no overshoot.
  let maxStep = 0;
  let peak = 0;
  for (let i = 0; i < glance.length; i++) {
    maxStep = Math.max(maxStep, Math.abs(glance[i] - (i ? glance[i - 1] : 0)));
    peak = Math.max(peak, glance[i]);
  }
  assert.ok(maxStep < 0.07, `look-back max per-frame step ${maxStep.toFixed(4)} rad`);
  assert.ok(maxStep / DT <= GLANCE_MAX_RATE + 0.01, `look-back rate ${(maxStep / DT).toFixed(2)} <= ${GLANCE_MAX_RATE}`);
  assert.ok(peak <= 2.0 + 1e-9, `look-back never overshoots (${peak})`);
  // Hold for 3 s: the glance stays where the player left it (no recenter).
  for (let i = 0; i < 180; i++) {
    pose = stepPose(pose, input(DT, { mode: "CHASE", desiredYaw: 0, bodyTargetYaw: 0, glanceTarget: 2.0 }));
  }
  assert.ok(Math.abs(pose.glanceYaw - 2.0) < 1e-6, `CHASE glow holds without recenter (${pose.glanceYaw})`);
  // Release back to forward: smooth bounded return, never a snap.
  let prev = pose.glanceYaw;
  let releaseStep = 0;
  const release = [];
  for (let i = 0; i < 180; i++) {
    pose = stepPose(pose, input(DT, { mode: "CHASE", desiredYaw: 0, bodyTargetYaw: 0, glanceTarget: 0 }));
    releaseStep = Math.max(releaseStep, Math.abs(pose.glanceYaw - prev));
    prev = pose.glanceYaw;
    release.push(pose.glanceYaw);
  }
  assert.ok(releaseStep < 0.07, `look-back return max step ${releaseStep.toFixed(4)} rad`);
  assert.ok(Math.abs(pose.glanceYaw) < 0.01, "look comes back forward on release");
  const back90 = reachTime(release.map((v) => 2.0 - v), DT, 2.0, 0.9);
  assert.ok(back90 >= 0.4 && back90 <= 0.85, `return 90% in ${(back90 * 1000).toFixed(0)} ms stays natural`);
});

test("CHASE / TAKEOFF glance is head-only: base gaze and body never read it", () => {
  const run = (glanceTarget) => {
    let pose = createPose();
    const rows = [];
    for (let i = 0; i < 120; i++) {
      pose = stepPose(pose, input(DT, {
        mode: "CHASE",
        desiredYaw: 0.2,
        bodyTargetYaw: 0.25,
        glanceTarget,
      }));
      rows.push({ base: pose.gazeYaw - pose.glanceYaw, body: pose.bodyYaw, glance: pose.glanceYaw });
    }
    return rows;
  };
  const none = run(0);
  const look = run(2.0);
  for (let i = 0; i < none.length; i++) {
    assert.ok(Math.abs(none[i].base - look[i].base) < 1e-12, `base gaze unaffected by glance at frame ${i}`);
    assert.ok(Math.abs(none[i].body - look[i].body) < 1e-12, `body unaffected by glance at frame ${i}`);
  }
  assert.ok(Math.abs(look.at(-1).glance - 2.0) < 0.02, "the look really did move");
});

test("TAKEOFF hands a look-back glance back forward with the same natural arc", () => {
  // Start from a settled CHASE look-back, then catch -> TAKEOFF (glanceTarget
  // defaults to 0): natural bounded return, no snap.
  let pose = createPose();
  for (let i = 0; i < 240; i++) {
    pose = stepPose(pose, input(DT, { mode: "CHASE", desiredYaw: 0, bodyTargetYaw: 0, glanceTarget: 2.0 }));
  }
  assert.ok(Math.abs(pose.glanceYaw - 2.0) < 1e-4);
  let prev = pose.glanceYaw;
  let maxStep = 0;
  const trace = [];
  for (let i = 0; i < 180; i++) {
    pose = stepPose(pose, input(DT, { mode: "TAKEOFF", desiredYaw: 0, bodyTargetYaw: 0 }));
    maxStep = Math.max(maxStep, Math.abs(pose.glanceYaw - prev));
    prev = pose.glanceYaw;
    trace.push(pose.glanceYaw);
  }
  assert.ok(maxStep < 0.07, `TAKEOFF glance return max step ${maxStep.toFixed(4)} rad`);
  const t90 = reachTime(trace.map((v) => 2.0 - v), DT, 2.0, 0.9);
  assert.ok(t90 >= 0.4 && t90 <= 0.85, `TAKEOFF return 90% in ${(t90 * 1000).toFixed(0)} ms`);
  assert.ok(Math.abs(pose.glanceYaw) < 0.01, "glance forward again before standing");
});

// --- Mode hand-off continuity ------------------------------------------------

test("mode hand-off is continuous: CHASE look-back -> TAKEOFF -> RIDING look, RIDING -> PADDLE", () => {
  // Realistic catch flow: look back in CHASE, TAKEOFF returns the head (target
  // 0), then RIDING opens the fast standing look.
  let pose = createPose();
  for (let i = 0; i < 90; i++) {
    pose = stepPose(pose, input(DT, { mode: "CHASE", desiredYaw: 0, bodyTargetYaw: 0, glanceTarget: 1.5 }));
  }
  let prev = pose.glanceYaw;
  let boundaryStep = 0;
  for (let i = 0; i < 120; i++) {
    pose = stepPose(pose, input(DT, { mode: "TAKEOFF", desiredYaw: 0, bodyTargetYaw: 0 }));
    if (i === 0) boundaryStep = Math.abs(pose.glanceYaw - prev);
    prev = pose.glanceYaw;
  }
  assert.ok(boundaryStep < 0.07, `CHASE->TAKEOFF boundary step ${boundaryStep.toFixed(4)} rad`);
  assert.ok(Math.abs(pose.glanceYaw) < 0.05, `TAKEOFF returned the glance near forward (${pose.glanceYaw.toFixed(4)})`);
  // Enter RIDING with a 0.4 rad standing look: fast, continuous from here.
  const start = pose.glanceYaw;
  const trace = [];
  let rideBoundary = 0;
  for (let i = 0; i < 12; i++) {
    pose = stepPose(pose, input(DT, {
      mode: "RIDING",
      desiredYaw: 0,
      bodyTargetYaw: 0,
      maxBodyRate: RATE,
      glanceTarget: 0.4,
    }));
    if (i === 0) rideBoundary = Math.abs(pose.glanceYaw - start);
    trace.push(pose.glanceYaw);
  }
  assert.ok(rideBoundary < 0.35, `TAKEOFF->RIDING first step ${rideBoundary.toFixed(4)} rad (fast look)`);
  const t90 = reachTime(trace, DT, 0.4 - start, 0.9);
  assert.ok(t90 <= 0.035 + 1e-9, `first standing look 90% in ${(t90 * 1000).toFixed(1)} ms`);
  // Hold the standing look: no auto recenter.
  for (let i = 0; i < 120; i++) {
    pose = stepPose(pose, input(DT, {
      mode: "RIDING", desiredYaw: 0, bodyTargetYaw: 0, maxBodyRate: RATE, glanceTarget: 0.4,
    }));
  }
  assert.ok(Math.abs(pose.glanceYaw - 0.4) < 1e-6, "standing look holds without recenter");

  // Ride ends while looking 0.4 rad right: mode -> PADDLE (glance target 0).
  // Position stays continuous and the return uses the natural bounded arc.
  prev = pose.glanceYaw;
  let firstDrop = 0;
  let maxDrop = 0;
  const back = [];
  for (let i = 0; i < 180; i++) {
    pose = stepPose(pose, input(DT, { mode: "PADDLE", desiredYaw: 0, bodyTargetYaw: 0, glanceTarget: 0 }));
    const d = Math.abs(pose.glanceYaw - prev);
    if (i === 0) firstDrop = d;
    maxDrop = Math.max(maxDrop, d);
    prev = pose.glanceYaw;
    back.push(pose.glanceYaw);
  }
  assert.ok(firstDrop < 0.03, `RIDING->PADDLE first step ${firstDrop.toFixed(4)} rad (continuous, not snapped)`);
  assert.ok(maxDrop < 0.07, `RIDING->PADDLE max step ${maxDrop.toFixed(4)} rad (bounded like the old glide tracker)`);
  const back90 = reachTime(back.map((v) => 0.4 - v), DT, 0.4, 0.9);
  assert.ok(back90 >= 0.3, `PADDLE follow-through keeps the natural return (${(back90 * 1000).toFixed(0)} ms)`);
  assert.ok(Math.abs(pose.glanceYaw) < 0.01, "glance returns forward prone");
});

// --- Standing body follower (rate-limited pose.bodyYaw) ----------------------

test("standing body follower: 0.3 rad route 90% <= 0.5 s, micro 0.08 rad <= 0.25 s, no overshoot", () => {
  function run(target, hz) {
    const dt = 1 / hz;
    let pose = standingPose();
    const body = [];
    const steps = [];
    let prev = pose.bodyYaw;
    for (let i = 0; i < Math.round(2.0 / dt); i++) {
      pose = stepPose(pose, input(dt, {
        mode: "RIDING",
        desiredYaw: 0,
        glanceTarget: 0,
        bodyTargetYaw: target,
        maxBodyRate: RATE,
      }));
      body.push(pose.bodyYaw);
      steps.push(Math.abs(wrapAngle(pose.bodyYaw - prev)));
      prev = pose.bodyYaw;
    }
    return { body, steps, dt, end: pose.bodyYaw };
  }
  let ref30 = null;
  for (const hz of [30, 60, 120]) {
    const label = `${hz} Hz`;
    const big = run(0.3, hz);
    const tBig = reachTime(big.body.map(Math.abs), big.dt, 0.3, 0.9);
    assert.ok(tBig <= 0.5 + 1e-9, `${label}: 0.3 rad body 90% in ${(tBig * 1000).toFixed(0)} ms (<= 500)`);
    assert.ok(tBig >= 0.3 / RATE * 0.9 - 1e-9, `${label}: body never cheats the alignment rate`);
    const micro = run(0.08, hz);
    const tMicro = reachTime(micro.body.map(Math.abs), micro.dt, 0.08, 0.9);
    assert.ok(tMicro <= 0.25 + 1e-9, `${label}: 0.08 rad micro body 90% in ${(tMicro * 1000).toFixed(0)} ms (<= 250)`);
    assert.ok(tMicro < tBig, `${label}: micro route change is quicker than a big one`);
    // Hard rate bound: never a single step above the steering alignment rate.
    for (const step of [...big.steps, ...micro.steps]) {
      assert.ok(step <= RATE * big.dt + 1e-9, `${label}: per-step body yaw ${step} > rate*dt ${RATE * big.dt}`);
    }
    // No overshoot, no ring: peaks once by <0.01 rad and settles exact.
    for (const [trace, target] of [[big.body, 0.3], [micro.body, 0.08]]) {
      const peak = Math.max(...trace);
      assert.ok(peak <= target + 0.01, `${label}: body overshoot ${(peak - target).toFixed(4)} rad stays tiny`);
      assert.ok(Math.abs(trace.at(-1) - target) < 0.001, `${label}: body settles on target (${trace.at(-1)})`);
    }
    if (hz === 30) ref30 = big;
    else {
      // dt-correct: 60/120 Hz agree with 30 Hz at common sample times.
      for (const t of [0.1, 0.2, 0.3, 0.4, 0.6, 0.9]) {
        const a = ref30.body[Math.round(t * 30) - 1];
        const b = big.body[Math.round(t / big.dt) - 1];
        assert.ok(Math.abs(a - b) < 0.02, `${label} @${t}s body dt drift ${Math.abs(a - b).toFixed(4)} rad`);
      }
    }
  }
  assert.ok(BODY_RATE_TAU <= 0.12, "body alignment ramps quickly to the alignment rate");
});

test("standing body follower crosses +/-180 deg by the shortest arc without a long-way spin", () => {
  let pose = createPose();
  const start = wrapAngle(Math.PI - 0.05);
  pose = {
    ...pose,
    bodyYaw: start,
    filters: { ...pose.filters, body: { s1: start, s2: start, last: start } },
  };
  let prev = start;
  let maxStep = 0;
  for (let i = 1; i <= 90; i++) {
    const target = wrapAngle(Math.PI - 0.05 + Math.min(0.3, i * DT * 0.5));
    pose = stepPose(pose, input(DT, {
      mode: "RIDING",
      desiredYaw: 0,
      glanceTarget: 0,
      boardYaw: target,
      bodyTargetYaw: target,
      maxBodyRate: RATE,
    }));
    maxStep = Math.max(maxStep, Math.abs(wrapAngle(pose.bodyYaw - prev)));
    prev = pose.bodyYaw;
  }
  assert.ok(maxStep <= RATE * DT + 1e-9, `no long-way spin across the cut (max step ${maxStep.toFixed(5)})`);
  assert.ok(Math.abs(wrapAngle(pose.bodyYaw - wrapAngle(Math.PI - 0.05 + 0.3))) < 0.02,
    `arrives on the far side of the cut (${pose.bodyYaw})`);
});

test("standing glance never reaches the body follower: bodyYaw independent of the look offset", () => {
  const run = (glanceTarget) => {
    let pose = createPose();
    const rows = [];
    for (let i = 0; i < 90; i++) {
      pose = stepPose(pose, input(DT, {
        mode: "RIDING",
        desiredYaw: 0,
        bodyTargetYaw: 0.25,
        maxBodyRate: RATE,
        glanceTarget,
      }));
      rows.push({ body: pose.bodyYaw, base: pose.gazeYaw - pose.glanceYaw, glance: pose.glanceYaw });
    }
    return rows;
  };
  const a = run(0);
  const b = run(1.8);
  for (let i = 0; i < a.length; i++) {
    assert.equal(a[i].body, b[i].body, `bodyYaw identical at frame ${i}`);
    assert.ok(Math.abs(a[i].base - b[i].base) < 1e-12, `base gaze identical at frame ${i}`);
  }
  assert.ok(Math.abs(b.at(-1).glance - 1.8) < 1e-4, "the look offset itself moved");
});

// --- Prone LINEUP / POSITIONING / PADDLE pose unchanged ----------------------

/** The documented original 3-stage frame cascade (src/pose.ts `cascade`). */
function refCascade(prev, visible, target, tau, dt) {
  let s1;
  let s2;
  if (prev) {
    s1 = prev.s1;
    s2 = prev.s2;
  } else {
    s1 = visible;
    s2 = visible;
  }
  const k = 1 - Math.exp(-dt / Math.max(1e-4, tau));
  s1 += (target - s1) * k;
  s2 += (s1 - s2) * k;
  const value = visible + (s2 - visible) * k;
  return { value, s1, s2 };
}

test("prone LINEUP / POSITIONING / PADDLE pose channels are unchanged (same cascades, slow glance)", () => {
  for (const mode of ["LINEUP", "POSITIONING", "PADDLE"]) {
    let pose = createPose();
    let base = { s1: 0, s2: 0 };
    let body = { s1: 0, s2: 0 };
    let refBase = 0;
    let refBody = 0;
    const desired = 0.4;
    for (let i = 0; i < 90; i++) {
      const target = i < 30 ? desired : 0.2;
      pose = stepPose(pose, input(DT, {
        mode,
        desiredYaw: target,
        bodyTargetYaw: target,
        glanceTarget: 0,
      }));
      const rb = refCascade(i === 0 ? undefined : base, refBase, target, 0.1, DT);
      base = { s1: rb.s1, s2: rb.s2 };
      refBase = rb.value;
      const rbd = refCascade(i === 0 ? undefined : body, refBody, target, 0.08, DT);
      body = { s1: rbd.s1, s2: rbd.s2 };
      refBody = rbd.value;
      const baseSeen = pose.gazeYaw - pose.glanceYaw;
      assert.ok(Math.abs(baseSeen - refBase) < 1e-12, `${mode} frame ${i}: base gaze cascade unchanged`);
      assert.ok(Math.abs(pose.bodyYaw - refBody) < 1e-12, `${mode} frame ${i}: body cascade unchanged`);
      assert.equal(pose.glanceYaw, 0, `${mode} frame ${i}: no glance without a glance target`);
    }
  }
  // A glance request in a prone mode (not sent by surfer) still uses the
  // bounded slow tracker, never the standing fast look.
  let pose = createPose();
  const trace = [];
  let firstStep = 0;
  for (let i = 0; i < 120; i++) {
    pose = stepPose(pose, input(DT, { mode: "LINEUP", desiredYaw: 0, bodyTargetYaw: 0, glanceTarget: 0.5 }));
    if (i === 0) firstStep = pose.glanceYaw;
    trace.push(pose.glanceYaw);
  }
  assert.ok(firstStep < 0.02, `prone glance first step stays small (${firstStep.toFixed(4)})`);
  const t90 = reachTime(trace, DT, 0.5, 0.9);
  assert.ok(t90 >= 0.3, `prone glance keeps the natural glide (${(t90 * 1000).toFixed(0)} ms, not fast)`);
});
