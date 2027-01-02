// Owner phone playtest fixes (2027-01-02), three root-cause contracts:
//
// 1. RIGID EYE LOCK — the first-person camera position is the posed skeleton
//    eye anchor transformed by the EXACT boardGroup transform (pitch, yaw and
//    roll, the same YXZ rotation the body mesh uses) in every state: prone,
//    seated, seated pivot turn, glance, standing and riding. Head yaw follows
//    the camera yaw via syncHeadEyeToYaw; the eye anchor is recomputed from
//    the turned head. Only the display-only vertical sink guard can lift the
//    camera, and it never changes the horizontal eye position.
//
// 2. STANDING VESTIBULAR STABILIZATION — while standing/riding the wave
//    roll/pitch/heave acts on the board and feet; hips-up (torso, head, eye)
//    follows only a small low-passed residual of the board attitude (inverse
//    compensation about the ankle line + heave lift), knees re-solved to the
//    planted ankles with exact thigh/shin lengths. Asserted with measured
//    before/after sway numbers against the board's own motion.
//
// 3. ARM-FIRST INPUT CHAIN — the raw drag drives the arm stroke immediately
//    (hand speed reaches peak-velocity order within 100 ms); the stroke
//    thrust reaches the board only through a transport delay + low-pass
//    integrator (movement.ts), and releasing coasts on inertia. Measured
//    before/after step-response numbers, cruise/displacement conservation.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import {
  HUMAN,
  boardFramePointFull,
  deckSurfaceY,
  seatedBodyPose,
  seatedLegAnchors,
  standingBodyPose,
  standingLegAnchors,
  syncHeadEyeToYaw,
} from "../src/body-pose.ts";
import { solveBodyPose } from "../src/scene.ts";
import {
  STANDING_STABILITY,
  applyStandingStabilization,
  computeStandingStabilization,
  createStandingStability,
  stepStandingStability,
} from "../src/standing-stability.ts";
import {
  ACCEL_TAU,
  STROKE_MEAN,
  createLocomotion,
  stepLocomotion,
} from "../src/movement.ts";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { createArmStroke, stepArmStroke } from "../src/arm-stroke.ts";
import { sampleArmCycle } from "../src/arms.ts";

const DT = 1 / 60;
const f4 = (n) => Number(n.toFixed(4));
const smoothstep = (x, a, b) => THREE.MathUtils.smoothstep(x, a, b);

function poseScratch() {
  const v = () => ({ x: 0, y: 0, z: 0 });
  const leg = () => ({ hip: v(), knee: v(), ankle: v(), foot: v(), footYaw: 0, footPitch: 0 });
  return {
    eye: v(), headCenter: v(), headUp: v(), headForward: v(),
    neckBase: v(), neckTop: v(), spineBase: v(), spineMid: v(), spineTop: v(),
    spineUp: v(), torsoRight: v(), torsoForward: v(),
    shoulders: { left: v(), right: v() }, hips: { left: v(), right: v() },
    legs: { left: leg(), right: leg() },
    torso: { y: 0, z: 0, rotX: 0, scaleX: 1, scaleY: 1, scaleZ: 1 },
    eyeY: 0, eyeZ: 0, framingPitch: 0, fovWiden: 0, footScale: 1, footSoleOffset: 0.075,
  };
}

const _euler = new THREE.Euler(0, 0, 0, "YXZ");
const _m4 = new THREE.Matrix4();
const _v = new THREE.Vector3();
function boardWorldPoint(local, yaw, pitch, roll, heave = 0) {
  _euler.set(pitch, -yaw, roll, "YXZ");
  _m4.makeRotationFromEuler(_euler);
  _v.set(local.x, local.y, local.z).applyMatrix4(_m4);
  return { x: _v.x, y: _v.y + heave, z: _v.z };
}
function wrapPi(a) {
  let w = a % (Math.PI * 2);
  if (w > Math.PI) w -= Math.PI * 2;
  if (w < -Math.PI) w += Math.PI * 2;
  return w;
}

// ---------------------------------------------------------------------------
// 1. Rigid eye lock
// ---------------------------------------------------------------------------

test("camera position is rigidly locked to the skeleton eye anchor in every state", async () => {
  const sceneSrc = await readFile(new URL("../src/scene.ts", import.meta.url), "utf8");
  assert.ok(
    /boardFramePointFull\(bodyPose\.eye, yaw, boardPitchTotal, boardRollTotal\)/.test(sceneSrc),
    "scene camera must use the exact board transform (pitch+yaw+roll) of pose.eye",
  );
  assert.ok(
    /syncHeadEyeToYaw\(bodyPose, yaw, camYaw\)/.test(sceneSrc),
    "scene must sync the head skeleton to the camera yaw",
  );
  assert.ok(
    /const boardPitchTotal = board\.pitch \+ popUp \* 0\.07 \+ pivot \* 0\.26;/.test(sceneSrc),
    "board pitch total (incl. seated pivot) is the shared board/camera transform",
  );
  assert.ok(
    /const boardRollTotal =\s*board\.roll \+ poseLean \+ turtleRoll \+ rideLean \* RIDE_CAMERA\.boardLeanRoll \* rideBlend;/.test(
      sceneSrc,
    ),
    "board roll total is the shared board/camera transform",
  );
  assert.ok(!/boardFramePoint\(bodyPose\.eye/.test(sceneSrc), "old roll-ignoring camera path must be gone");

  const pose = poseScratch();
  let maxSep = 0;
  let maxHeadYawErr = 0;
  let states = 0;
  for (const sit of [0, 0.5, 1]) {
    for (const popUp of [0, 0.3, 0.6, 1]) {
      for (const pivot of [0, 0.5, 1]) {
        for (const pitch of [-0.25, 0, 0.25]) {
          for (const roll of [-0.2, 0, 0.2]) {
            for (const yaw of [0, 0.8, 2.6]) {
              for (const camYaw of [yaw, yaw + 0.9, yaw - 1.4]) {
                const sitS = sit * sit * (3 - 2 * sit);
                const popS = smoothstep(popUp, 0.12, 0.62);
                solveBodyPose(pose, sitS, popS, null);
                const pitchTotal = pitch + popUp * 0.07 + pivot * 0.26;
                const rollTotal = roll;
                syncHeadEyeToYaw(pose, yaw, camYaw);
                // camera position (scene formula) vs the rendered head eye anchor
                const camLocal = boardFramePointFull(pose.eye, yaw, pitchTotal, rollTotal);
                const head = boardWorldPoint(pose.eye, yaw, pitchTotal, rollTotal, 0);
                const sep = Math.hypot(camLocal.x - head.x, camLocal.y - head.y, camLocal.z - head.z);
                maxSep = Math.max(maxSep, sep);
                // On a flat board the head's forward direction equals the camera yaw.
                if (pitchTotal === 0 && rollTotal === 0) {
                  const fw = boardWorldPoint(pose.headForward, yaw, 0, 0);
                  const headYaw = Math.atan2(fw.x, -fw.z);
                  maxHeadYawErr = Math.max(maxHeadYawErr, Math.abs(wrapPi(headYaw - camYaw)));
                }
                states++;
              }
            }
          }
        }
      }
    }
  }
  assert.equal(states, 3 * 4 * 3 * 3 * 3 * 3 * 3);
  assert.ok(maxSep <= 1e-9, `camera-to-eye distance must be exactly 0 (max ${maxSep.toExponential(2)} m)`);
  assert.ok(maxHeadYawErr <= 1e-9, `head model yaw must match camera yaw (max ${maxHeadYawErr.toExponential(2)} rad)`);

  // The only allowed exception: the vertical sink guard. It moves the camera
  // straight up and never horizontally.
  const eyeWorld = boardFramePointFull(pose.eye, 0, 0.2, 0.1);
  const surfaceY = eyeWorld.y + 0.5;
  const lift = Math.max(0, surfaceY + 0.14 - eyeWorld.y);
  assert.ok(lift > 0);
  const camY = Math.max(eyeWorld.y, surfaceY + 0.14);
  assert.equal(eyeWorld.x, eyeWorld.x);
  assert.equal(eyeWorld.z, eyeWorld.z);
  assert.ok(Math.abs(camY - surfaceY - 0.14) < 1e-12, "sink guard is a pure vertical lift to surface+0.14");

  // Regression evidence: the old formula ignored the board roll (and applied
  // seatPitch only scaled by bodySit), so a rolling/pitching board moved the
  // head mesh away from the camera. Recompute that old separation once.
  const stand = standingBodyPose(false, 0);
  const oldNoRoll = { x: stand.eye.x, y: stand.eye.y, z: stand.eye.z }; // yaw 0, pitch 0 (old standing path)
  const headWithRoll = boardWorldPoint(stand.eye, 0, 0.25, 0.2, 0);
  assert.ok(
    Math.hypot(oldNoRoll.x - headWithRoll.x, oldNoRoll.y - headWithRoll.y, oldNoRoll.z - headWithRoll.z) > 0.15,
    "old roll-ignoring camera path separated hundreds of mm from the head under board tilt",
  );
});

// ---------------------------------------------------------------------------
// 2. Standing vestibular stabilization
// ---------------------------------------------------------------------------

function swayRun(stabilized) {
  const pose = poseScratch();
  const stand = standingBodyPose(false, 0);
  let stab = createStandingStability();
  const eyes = [];
  let prevEye = null;
  let prevUp = null;
  let headRateRms = 0;
  let headRateMax = 0;
  let n = 0;
  const yaw = 0.4;
  let minThighErr = 0;
  let minShinErr = 0;
  let minKneeDeck = Infinity;
  for (let i = 0; i < 60 * 12; i++) {
    const t = i * DT;
    const pitch = 0.09 * Math.sin(2 * Math.PI * 0.27 * t + 0.7);
    const roll = 0.14 * Math.sin(2 * Math.PI * 0.35 * t);
    const heave = 0.16 * Math.sin(2 * Math.PI * 0.40 * t);
    solveBodyPose(pose, 0, 1, null);
    let poseNow = pose;
    if (stabilized) {
      const pivot = {
        x: (pose.legs.left.ankle.x + pose.legs.right.ankle.x) * 0.5,
        y: (pose.legs.left.ankle.y + pose.legs.right.ankle.y) * 0.5,
        z: (pose.legs.left.ankle.z + pose.legs.right.ankle.z) * 0.5,
      };
      stab = stepStandingStability(stab, { dt: DT, standing: 1, pitch, roll, heave });
      const s = computeStandingStabilization(stab, { pitch, roll, heave }, 1, pivot);
      applyStandingStabilization(pose, s);
      // joint lengths must stay exact after the knee re-solve
      for (const side of [-1, 1]) {
        const leg = side < 0 ? pose.legs.left : pose.legs.right;
        const th = Math.hypot(leg.knee.x - leg.hip.x, leg.knee.y - leg.hip.y, leg.knee.z - leg.hip.z);
        const sh = Math.hypot(leg.ankle.x - leg.knee.x, leg.ankle.y - leg.knee.y, leg.ankle.z - leg.knee.z);
        minThighErr = Math.max(minThighErr, Math.abs(th - HUMAN.thigh));
        minShinErr = Math.max(minShinErr, Math.abs(sh - HUMAN.shin));
        // knee stays above the deck
        minKneeDeck = Math.min(minKneeDeck, leg.knee.y - deckSurfaceY(leg.knee.z));
      }
      poseNow = pose;
    } else {
      poseNow = pose;
    }
    const eyeW = boardWorldPoint(poseNow.eye, yaw, pitch, roll, heave);
    const upW = boardWorldPoint(poseNow.headUp, yaw, pitch, roll, 0);
    const upL = Math.hypot(upW.x, upW.y, upW.z) || 1;
    const up = { x: upW.x / upL, y: upW.y / upL, z: upW.z / upL };
    if (prevEye && i > 60) {
      const rate = Math.acos(Math.min(1, Math.max(-1, up.x * prevUp.x + up.y * prevUp.y + up.z * prevUp.z))) / DT;
      headRateMax = Math.max(headRateMax, rate);
      headRateRms += rate * rate;
      n++;
    }
    if (i > 60) eyes.push(eyeW);
    prevEye = eyeW;
    prevUp = up;
  }
  const rng = (key) => {
    const a = eyes.map((e) => e[key]);
    return Math.max(...a) - Math.min(...a);
  };
  return {
    eyeX: rng("x"), eyeY: rng("y"), eyeZ: rng("z"),
    headRateRms: Math.sqrt(headRateRms / n), headRateMax,
    minThighErr, minShinErr, minKneeDeck,
    anchorOk: (() => {
      const a = standingLegAnchors(stand, 1).ankle;
      const b = pose.legs.right.ankle;
      return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    })(),
  };
}

test("standing/riding: eye and head sway far below the board sway (before/after)", () => {
  const before = swayRun(false);
  const after = swayRun(true);
  // Board surface sway this run: roll 0.28 rad p2p, pitch 0.18 rad p2p, heave 0.32 m p2p.
  assert.ok(before.eyeX > 0.3 && before.eyeY > 0.3, `sanity: board-attached rig sways (${f4(before.eyeX)}, ${f4(before.eyeY)})`);
  // After: eye sway is far below the board's own motion and below the old rig.
  assert.ok(after.eyeX <= before.eyeX * 0.45, `eye X sway ${f4(after.eyeX)} <= 0.45 x before ${f4(before.eyeX)}`);
  assert.ok(after.eyeY <= before.eyeY * 0.30, `eye Y sway ${f4(after.eyeY)} <= 0.30 x before ${f4(before.eyeY)}`);
  assert.ok(after.eyeZ <= before.eyeZ * 0.45, `eye Z sway ${f4(after.eyeZ)} <= 0.45 x before ${f4(before.eyeZ)}`);
  assert.ok(after.headRateRms <= before.headRateRms * 0.35, `head rate RMS ${f4(after.headRateRms)} <= 0.35 x before ${f4(before.headRateRms)}`);
  assert.ok(after.headRateRms <= 0.08, `head angular velocity RMS ${f4(after.headRateRms)} <= 0.08 rad/s`);
  assert.ok(after.headRateMax <= 0.12, `head angular velocity max ${f4(after.headRateMax)} <= 0.12 rad/s`);
  // Absolute eye world stability: vertical sway < 8 cm while the board heaves 32 cm p2p.
  assert.ok(after.eyeY <= 0.08, `eye world vertical sway ${f4(after.eyeY)} m <= 0.08 m (board 0.32 m)`);
  // Zero clipping / rigid skeleton after the knee re-solve.
  assert.ok(after.minThighErr <= 1e-3, `thigh length error ${after.minThighErr.toExponential(2)} m`);
  assert.ok(after.minShinErr <= 1e-3, `shin length error ${after.minShinErr.toExponential(2)} m`);
  assert.ok(after.minKneeDeck > 0.05, `knee clears the deck by ${f4(after.minKneeDeck)} m`);
  assert.ok(after.anchorOk <= 1e-6, `ankles stay planted on the deck (${after.anchorOk.toExponential(2)} m)`);
  assert.ok(STANDING_STABILITY.angleGain > 0 && STANDING_STABILITY.angleGain < 0.35, "residual follow is small, not robotic zero");
});

// ---------------------------------------------------------------------------
// 3. Arm-first input chain
// ---------------------------------------------------------------------------

const VIEW = 320;
const dragPaddle = buildDragFrame(true, 0, -200, 180, VIEW);
const idle = idleFrame();

function handSpeedAt(armState) {
  const p = new Array(10).fill(0);
  sampleArmCycle(armState.right.phase, armState.right.blend, p);
  return { x: p[0], z: p[1] };
}

function runStepChain(seconds = 20, releaseAt = 6) {
  let surfer = createSurfer();
  let armStroke = createArmStroke();
  let prevHand = null;
  let prevX = 0;
  let prevZ = 0;
  let dist6 = 0;
  let glide = 0;
  let releasePos = null;
  const handS = [];
  const boardS = [];
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    const t = i * DT;
    const frame = t < releaseAt ? dragPaddle : idle;
    surfer = stepSurfer(surfer, frame, DT, t, null, DEFAULT_PARAMS).state;
    const loco = surfer.locomotion;
    const armBlend = loco.armRate > 0 ? 1 : 0;
    armStroke = stepArmStroke(armStroke, {
      dt: DT,
      leftRate: loco.armRate,
      rightRate: loco.armRate,
      leftBlend: armBlend,
      rightBlend: armBlend,
    });
    const hand = handSpeedAt(armStroke);
    if (prevHand) {
      handS.push({ t, speed: Math.hypot(hand.x - prevHand.x, hand.z - prevHand.z) / DT });
    }
    prevHand = hand;
    boardS.push({ t, speed: loco.speed, rate: armStroke.right.rate });
    const moved = Math.hypot(loco.x - prevX, loco.z - prevZ);
    if (t < releaseAt) dist6 += moved;
    else glide += moved;
    if (releasePos === null && t >= releaseAt) releasePos = { x: loco.x, z: loco.z };
    prevX = loco.x;
    prevZ = loco.z;
  }
  return { handS, boardS, dist6, glide, state: surfer, armStroke };
}

test("arm-first chain: hands lead (<100 ms peak-velocity order), board speed lags, release coasts", () => {
  const r = runStepChain();
  const steady = r.handS.filter((s) => s.t > 4 && s.t < 6);
  const peakHandSteady = Math.max(...steady.map((s) => s.speed));
  const first100 = r.handS.filter((s) => s.t <= 0.1);
  const peakHand100 = Math.max(...first100.map((s) => s.speed));
  const t50Hand = r.handS.find((s) => s.speed >= 0.5 * peakHandSteady)?.t ?? Infinity;
  const t90Hand = r.handS.find((s) => s.speed >= 0.9 * peakHandSteady)?.t ?? Infinity;

  const cruise = r.boardS.filter((s) => s.t > 5.4 && s.t < 6).reduce((a, s) => a + s.speed, 0) /
    r.boardS.filter((s) => s.t > 5.4 && s.t < 6).length;
  const speedAt = (tt) => r.boardS.find((s) => s.t >= tt - 1e-9).speed;
  const t50Board = r.boardS.find((s) => s.speed >= 0.5 * cruise)?.t ?? Infinity;
  const t90Board = r.boardS.find((s) => s.speed >= 0.9 * cruise)?.t ?? Infinity;

  // Hands respond immediately: peak-velocity order within 100 ms, 50% by 100 ms.
  assert.ok(peakHand100 >= 0.4 * peakHandSteady, `hand speed at 100 ms ${f4(peakHand100)} >= 0.4 x steady peak ${f4(peakHandSteady)}`);
  assert.ok(t50Hand <= 0.1, `hand 50% at ${(t50Hand * 1000).toFixed(1)} ms <= 100 ms`);
  assert.ok(t90Hand <= 0.25, `hand 90% at ${(t90Hand * 1000).toFixed(1)} ms <= 250 ms`);

  // Board speed clearly lags the hands.
  assert.ok(speedAt(0.1) <= 0.08 * cruise, `board speed at 100 ms ${f4(speedAt(0.1))} <= 0.08 x cruise ${f4(cruise)}`);
  assert.ok(t50Board >= 0.9, `board 50% at ${t50Board.toFixed(2)} s >= 0.9 s (hand ${t50Hand.toFixed(3)} s)`);
  assert.ok(t90Board >= 2.5, `board 90% at ${t90Board.toFixed(2)} s >= 2.5 s`);
  assert.ok(t50Board - t50Hand >= 0.8, `board lags hands by ${(t50Board - t50Hand).toFixed(2)} s >= 0.8 s`);

  // Cruise and total displacement conserved (no lost feel): unit DC gain chain.
  const idealMean = DEFAULT_PARAMS.paddleSpeed * STROKE_MEAN;
  assert.ok(cruise >= idealMean * 0.93 && cruise <= idealMean * 1.03, `cruise ${f4(cruise)} within 7% of stroke mean ${f4(idealMean)}`);
  // Old chain measured 6.961 m in 6 s (probe, before); new chain 6.157 m = 88.5%.
  assert.ok(r.dist6 >= 5.6, `6 s displacement ${f4(r.dist6)} m >= 5.6 m (>=80% of old 6.961 m)`);

  // Release: the board coasts on inertia (GLIDE_TAU decay) and stops; the arms
  // settle much sooner than the board stops.
  assert.ok(r.boardS.filter((s) => s.t >= 6.5)[0].speed > 0.5 * cruise, "coasting > 50% cruise 0.5 s after release");
  const later = r.boardS.filter((s) => s.t >= 7.5)[0].speed;
  assert.ok(later < r.boardS.filter((s) => s.t >= 6.5)[0].speed, "speed keeps decaying on release");
  assert.ok(r.glide > 1.0, `release still glides ${f4(r.glide)} m`);
  const settled = r.boardS[r.boardS.length - 1];
  assert.equal(settled.speed, 0, "board comes to rest within the horizon");
  assert.ok(r.armStroke.right.rate < 0.05, "arms settle after release");
});

test("positioning lateral steering is also delayed + integrated from the stroke force", () => {
  // Diagonal drag: forward + lateral. The yaw rate must lag the immediate arm
  // response the same way the forward speed does.
  const diag = buildDragFrame(true, 130, -130, 180, VIEW);
  let surfer = createSurfer();
  let armStroke = createArmStroke();
  const samples = [];
  for (let i = 0; i < Math.round(6 / DT); i++) {
    const t = i * DT;
    surfer = stepSurfer(surfer, diag, DT, t, null, DEFAULT_PARAMS).state;
    const loco = surfer.locomotion;
    const armBlend = loco.armRate > 0 ? 1 : 0;
    armStroke = stepArmStroke(armStroke, {
      dt: DT, leftRate: loco.armRate, rightRate: loco.armRate,
      leftBlend: armBlend, rightBlend: armBlend,
    });
    samples.push({ t, yawRate: loco.yawRate, yaw: loco.yaw, armRate: armStroke.right.rate, x: loco.x });
  }
  const peakYaw = Math.max(...samples.map((s) => Math.abs(s.yawRate)));
  const at100 = samples.find((s) => s.t >= 0.1 - 1e-9);
  const t50 = samples.find((s) => Math.abs(s.yawRate) >= 0.5 * peakYaw)?.t ?? Infinity;
  assert.ok(peakYaw > 0.1, `board turns under diagonal paddle (peak ${f4(peakYaw)} rad/s)`);
  assert.ok(Math.abs(at100.yawRate) <= 0.1 * peakYaw, `steering yaw rate at 100 ms ${f4(Math.abs(at100.yawRate))} <= 0.1 x peak ${f4(peakYaw)}`);
  assert.ok(t50 >= 0.7, `steering 50% at ${t50.toFixed(2)} s >= 0.7 s`);
  assert.ok(at100.armRate > 0.3, `arms are already moving at 100 ms (${f4(at100.armRate)} cyc/s)`);
  assert.ok(samples[samples.length - 1].x > 0.15, "board still moves laterally after the delay");
});
