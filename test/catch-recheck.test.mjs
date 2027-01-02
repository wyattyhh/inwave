// Catch-window recheck after the wave-shape slice (aa6bdda: faceRatio
// 0.17 -> 0.21, faceCurlPow 3.35 -> 2.4, lip ridge running the whole live
// strip). That slice changed only the height profile of the surface; the
// catch window reads the derived face/foam/broken channels plus the wave's
// static quality/steepness/peel geometry, never the height sample. This file
// locks the measured catch rates so a future shape change that does leak into
// the gates (for example by moving the face band edge across the takeoff
// line) fails here instead of silently moving the difficulty.
//
// Method (same harness as test/naive-catch.test.mjs): real deterministic
// wave field, DEFAULT_PARAMS, four independent seeds (1200 waves), fixed
// 1/60 s step. One attempt = one wave.
//   naive  - pulls at arrival-6.8s with uniform +/-1.2 s timing wobble and
//            +/-0.35 rad takeoff-angle error, 3 attempts per wave (3600).
//   expert - pulls at the measured best lead arrival-6.8s with zero wobble
//            and zero angle error, takes the auto board-profile shoulder line,
//            1 attempt per wave (1200).
// Measured before and after the shape slice: identical to the attempt.
//   naive  exceptional 97.2%, good 79.6%, average 30.8%, weak 7.0%,
//          closeout 0.0%, overall 42.4%
//   expert exceptional 98.6%, good 85.2%, average 31.3%, weak 6.8%,
//          closeout 0.0%, overall 44.2%
// Pre-change anchors from test/naive-catch.test.mjs: good >= 60%, average
// >= 30%, exceptional >= 60%, closeout <= 15% (comments: ~96 / 75-78 / 30-31
// / 0). Bands below are +/-4-6 points around the measured values.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { generateWaves, waveCrestZ, waveStartTime } from "../src/wave.ts";
import { rngFromSeed, range } from "../src/rng.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import {
  buildDragFrame,
  idleFrame,
  MIN_REFERENCE_PX,
  REFERENCE_FRACTION,
} from "../src/input.ts";
import { GLANCE } from "../src/glance.ts";
import { sampleCatch } from "../src/catch-window.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const REF = Math.max(MIN_REFERENCE_PX, VIEW * REFERENCE_FRACTION);
const idle = () => idleFrame();
const down = (dx = 0) => buildDragFrame(true, dx, 180, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);

function inverseSmoothstep(x) {
  const g = Math.min(1, Math.max(0, x));
  return 0.5 - Math.sin(Math.asin(1 - 2 * g) / 3);
}

function dragForAngle(angle, maxAngle) {
  const amount = Math.min(1, Math.abs(angle) / Math.max(1e-6, maxAngle));
  if (amount <= 0) return 0;
  const k = inverseSmoothstep(amount);
  const norm = GLANCE.deadZone + k * (GLANCE.fullOffset - GLANCE.deadZone);
  return Math.sign(angle) * norm * REF;
}

function makeField(wave) {
  return {
    activeWavesAt: (t) =>
      t >= waveStartTime(wave) && t <= wave.endTime && waveCrestZ(wave, t) <= 30 ? [wave] : [],
  };
}

/** One attempt: held turn -> forward drag at READY -> hands-free chase. */
function runAttempt({ wave, trigger, angle, params = P }) {
  const field = makeField(wave);
  let state = createSurfer();
  let t = trigger;
  let phase = "turn";
  let caught = false;
  let chaseStarted = false;
  const dx = dragForAngle(angle, params.chaseAngleMax);
  for (let i = 0; i < 60 * 50; i++) {
    let frame = idle();
    if (phase === "turn") {
      if (state.mode === "LINEUP" || state.mode === "TURNING") {
        frame = down(dx);
      } else if (state.mode === "SITTING") {
        frame = state.turnDisconnected ? idle() : down(dx);
      } else {
        phase = "chase";
      }
    } else if (phase === "chase") {
      if (state.mode === "READY" || state.mode === "LIE_DOWN") {
        frame = up();
      } else if (state.mode === "CHASE") {
        chaseStarted = true;
        frame = idle();
      }
    }
    const res = stepSurfer(state, frame, DT, t, field, params);
    state = res.state;
    if (state.mode === "TAKEOFF" || state.mode === "RIDING") {
      caught = true;
      break;
    }
    if (
      chaseStarted &&
      state.outcome !== null &&
      (state.mode === "PADDLE" || state.mode === "LINEUP")
    ) {
      break;
    }
    t += DT;
  }
  return caught;
}

const SEEDS = ["naive-player", "alpha", "bravo", "charlie"];
const WAVES = SEEDS.flatMap((seed) => generateWaves(P, rngFromSeed(seed), 300, 20));

const naive = {};
{
  const rng = rngFromSeed("naive-player:errors");
  for (const wave of WAVES) {
    naive[wave.quality] ??= { caught: 0, total: 0 };
    for (let k = 0; k < 3; k++) {
      const timingErr = range(rng, -1.2, 1.2);
      const angleErr = range(rng, -0.35, 0.35);
      const ok = runAttempt({
        wave,
        trigger: wave.arrival - 6.8 + timingErr,
        angle: angleErr,
      });
      naive[wave.quality].total++;
      if (ok) naive[wave.quality].caught++;
    }
  }
}
const naiveRate = (q) => naive[q].caught / Math.max(1, naive[q].total);

const expert = {};
for (const wave of WAVES) {
  expert[wave.quality] ??= { caught: 0, total: 0 };
  const ok = runAttempt({ wave, trigger: wave.arrival - 6.8, angle: 0 });
  expert[wave.quality].total++;
  if (ok) expert[wave.quality].caught++;
}
const expertRate = (q) => expert[q].caught / Math.max(1, expert[q].total);

const pct = (x) => `${(x * 100).toFixed(1)}%`;

test("naive catch rates hold the pre-shape-change band", () => {
  const good = naiveRate("good");
  const average = naiveRate("average");
  const exceptional = naiveRate("exceptional");
  const weak = naiveRate("weak");
  const closeout = naiveRate("closeout");
  assert.ok(exceptional >= 0.92 && exceptional <= 1, `exceptional ${pct(exceptional)} (band 92-100%)`);
  assert.ok(good >= 0.73 && good <= 0.87, `good ${pct(good)} (band 73-87%)`);
  assert.ok(average >= 0.25 && average <= 0.37, `average ${pct(average)} (band 25-37%)`);
  assert.ok(weak >= 0.03 && weak <= 0.12, `weak ${pct(weak)} (band 3-12%)`);
  assert.ok(closeout <= 0.02, `closeout ${pct(closeout)} (want <= 2%)`);
  // Selection still has to matter: quality classes stay ordered.
  assert.ok(good > average && average > weak && weak >= closeout, "quality classes ordered");
});

test("expert line and timing catch rates hold the pre-shape-change band", () => {
  const good = expertRate("good");
  const average = expertRate("average");
  const exceptional = expertRate("exceptional");
  const weak = expertRate("weak");
  const closeout = expertRate("closeout");
  assert.ok(exceptional >= 0.93 && exceptional <= 1, `exceptional ${pct(exceptional)} (band 93-100%)`);
  assert.ok(good >= 0.78 && good <= 0.91, `good ${pct(good)} (band 78-91%)`);
  assert.ok(average >= 0.24 && average <= 0.38, `average ${pct(average)} (band 24-38%)`);
  assert.ok(weak >= 0.03 && weak <= 0.12, `weak ${pct(weak)} (band 3-12%)`);
  assert.ok(closeout <= 0.02, `closeout ${pct(closeout)} (want <= 2%)`);
  assert.ok(good > average && average > weak && weak >= closeout, "quality classes ordered");
  // Precise timing and the shoulder line must not be worse than the naive
  // distribution, and on the catchable classes they should be clearly better.
  assert.ok(good >= naiveRate("good"), `expert good ${pct(good)} >= naive ${pct(naiveRate("good"))}`);
  const expertAll = Object.values(expert).reduce((a, s) => a + s.caught, 0) /
    Object.values(expert).reduce((a, s) => a + s.total, 0);
  const naiveAll = Object.values(naive).reduce((a, s) => a + s.caught, 0) /
    Object.values(naive).reduce((a, s) => a + s.total, 0);
  assert.ok(expertAll >= naiveAll, `expert overall ${pct(expertAll)} >= naive ${pct(naiveAll)}`);
});

test("catch gates read the saturated face/foam/broken channels, not the height profile", () => {
  // The wave-shape slice changed only the height profile (faceRatio, curl
  // power, lip ridge). At the takeoff line the face channel is saturated and
  // foam/broken are zero, so the gates see the same sample before and after
  // that slice; this invariant is why the rates above are unchanged.
  let fired = 0;
  let minFace = 1;
  let maxFoam = 0;
  let maxBroken = 0;
  let minFaceMargin = 1;
  let minLead = Infinity;
  let maxLead = -Infinity;
  for (const wave of WAVES) {
    const field = makeField(wave);
    let state = createSurfer();
    let t = wave.arrival - 6.8;
    let phase = "turn";
    let chaseStarted = false;
    for (let i = 0; i < 60 * 50; i++) {
      let frame = idle();
      if (phase === "turn") {
        if (state.mode === "LINEUP" || state.mode === "TURNING" || state.mode === "SITTING") {
          frame = down(0);
        } else {
          phase = "chase";
        }
      } else if (phase === "chase") {
        if (state.mode === "READY" || state.mode === "LIE_DOWN") frame = up();
        else if (state.mode === "CHASE") {
          chaseStarted = true;
          frame = idle();
        }
      }
      const prevMode = state.mode;
      const res = stepSurfer(state, frame, DT, t, field, P);
      state = res.state;
      if (state.mode === "TAKEOFF" && prevMode !== "TAKEOFF") {
        const s = sampleCatch(wave, state.locomotion.x, state.locomotion.z, t);
        fired++;
        minFace = Math.min(minFace, s.face);
        maxFoam = Math.max(maxFoam, s.foam);
        maxBroken = Math.max(maxBroken, s.broken);
        minFaceMargin = Math.min(minFaceMargin, state.catch.gates.faceMargin);
        minLead = Math.min(minLead, t - wave.arrival);
        maxLead = Math.max(maxLead, t - wave.arrival);
        break;
      }
      if (
        chaseStarted &&
        state.outcome !== null &&
        (state.mode === "PADDLE" || state.mode === "LINEUP")
      ) {
        break;
      }
      t += DT;
    }
  }
  // 530 of 1200 waves latch in the deterministic window (measured pre and
  // post shape change); band keeps a small margin for float drift.
  assert.ok(fired >= 505 && fired <= 555, `takeoffs ${fired} (band 505-555)`);
  assert.ok(minFace >= 0.65, `face at takeoff ${minFace.toFixed(3)} (want >= 0.65, saturated)`);
  assert.ok(maxFoam <= 0.02, `foam at takeoff ${maxFoam.toFixed(4)} (want <= 0.02)`);
  assert.ok(maxBroken <= 0.02, `broken at takeoff ${maxBroken.toFixed(4)} (want <= 0.02)`);
  assert.ok(minFaceMargin >= 0.6, `face margin at takeoff ${minFaceMargin.toFixed(3)} (want >= 0.6)`);
  assert.ok(minLead >= -1.7 && maxLead <= -1.0,
    `takeoff lead ${minLead.toFixed(3)}..${maxLead.toFixed(3)} s (band -1.7..-1.0)`);
});
