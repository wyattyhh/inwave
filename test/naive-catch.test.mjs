// Naive first-time player simulation.
//
// Fixed lineup (never repositions laterally), turn timing error uniform
// +/-2 s around the old learned lead (crest arrival - 6 s), lateral takeoff
// angle error uniform +/-0.35 rad around straight-to-shore, input released
// once the seated turn commits. Waves come from the real deterministic wave
// field at default parameters.
//
// Baseline before the catch-window tuning (same simulator, 160 waves x 8
// draws): closeout 0.0%, weak 0.0%, average 0.0%, good 0.3%, exceptional
// 10.7%. After tuning the pinned targets below are >=60% good, >=30% average
// and closeout still mostly failing, with readable too-early/too-late edges.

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

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const REF = Math.max(MIN_REFERENCE_PX, VIEW * REFERENCE_FRACTION);
const idle = () => idleFrame();
const down = (dx = 0) => buildDragFrame(true, dx, 180, 180, VIEW);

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

/** One naive attempt for one wave; fixed lineup, drag released after commit. */
function runNaiveAttempt({ wave, trigger, angle, params = P }) {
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
      if (state.mode === "TURNING" || state.mode === "LINEUP") frame = down(dx);
      else phase = "chase";
    } else if (phase === "chase" && state.mode === "CHASE") {
      chaseStarted = true;
    }
    const res = stepSurfer(state, frame, DT, t, field, params);
    state = res.state;
    if (state.mode === "TAKEOFF" || state.mode === "RIDING") {
      caught = true;
      break;
    }
    if (
      chaseStarted &&
      (state.mode === "LINEUP" ||
        state.mode === "PUSH_OVER" ||
        state.mode === "TURTLE_ROLL" ||
        (state.mode === "PADDLE" && state.paddleBack?.active))
    ) {
      break;
    }
    t += DT;
  }
  return caught;
}

const WAVES = generateWaves(P, rngFromSeed("naive-player"), 160, 20);

test("naive first-time player: per-quality catch rates hit the tuned targets", () => {
  const rng = rngFromSeed("naive-player:errors");
  const stats = {};
  for (const wave of WAVES) {
    const q = wave.quality;
    stats[q] ??= { caught: 0, total: 0 };
    for (let k = 0; k < 8; k++) {
      const timingErr = range(rng, -2, 2);
      const angleErr = range(rng, -0.35, 0.35);
      const ok = runNaiveAttempt({
        wave,
        trigger: wave.arrival - 6 + timingErr,
        angle: angleErr,
      });
      stats[q].total++;
      if (ok) stats[q].caught++;
    }
  }
  const rate = (q) => stats[q].caught / Math.max(1, stats[q].total);
  // Targets: good >= 60%, average >= 30%, closeout still mostly fails; the
  // quality classes stay ordered so wave selection remains meaningful.
  assert.ok(rate("good") >= 0.6, `good catch rate ${(rate("good") * 100).toFixed(1)}% (want >= 60%)`);
  assert.ok(
    rate("exceptional") >= 0.6,
    `exceptional catch rate ${(rate("exceptional") * 100).toFixed(1)}% (want >= 60%)`,
  );
  assert.ok(
    rate("average") >= 0.3,
    `average catch rate ${(rate("average") * 100).toFixed(1)}% (want >= 30%)`,
  );
  assert.ok(
    rate("closeout") <= 0.15,
    `closeout catch rate ${(rate("closeout") * 100).toFixed(1)}% (want <= 15%, mostly fails)`,
  );
  assert.ok(rate("good") > rate("average"), "good is easier than average");
  assert.ok(rate("average") > rate("weak"), "average is easier than weak");
  assert.ok(rate("weak") >= rate("closeout"), "weak is no harder than closeout");
});

test("naive player: window is forgiving but too-early and too-late stay readable", () => {
  const good = WAVES.filter((w) => w.quality === "good").slice(0, 24);
  const rng = rngFromSeed("naive-player:edges");
  const rateAtLead = (lead) => {
    let ok = 0;
    let total = 0;
    for (const wave of good) {
      for (let k = 0; k < 3; k++) {
        const angleErr = range(rng, -0.35, 0.35);
        if (runNaiveAttempt({ wave, trigger: wave.arrival + lead, angle: angleErr })) ok++;
        total++;
      }
    }
    return ok / total;
  };
  // Early side of the window is wide and forgiving.
  const earlyForgiving = rateAtLead(-8);
  assert.ok(earlyForgiving >= 0.75, `good at arrival-8s: ${(earlyForgiving * 100).toFixed(0)}% (want >= 75%)`);
  // Clearly too early (16 s ahead of arrival) times out instead of catching.
  const tooEarly = rateAtLead(-16);
  assert.ok(tooEarly <= 0.05, `good at arrival-16s: ${(tooEarly * 100).toFixed(0)}% (want <= 5%)`);
  // Clearly too late (at/after arrival) is pushed by whitewater, not caught.
  const tooLate = rateAtLead(0);
  assert.ok(tooLate <= 0.05, `good at arrival: ${(tooLate * 100).toFixed(0)}% (want <= 5%)`);
});
