// Naive first-time player simulation.
//
// Owner control scheme (2026-12-31): the naive player never repositions
// laterally and holds the pull-back when the wave is ~6.8 s out - the learned
// lead of the manual flow, since the 0.8 s hold anticipation -> pivot ->
// auto-lie READY -> forward-drag sequence takes ~5.4 s before the chase can
// meet the face. Their hold timing wobbles uniformly +/-1.2 s (later than
// ~5.5 s out the whitewater wins and the attempt is a wipeout - the readable
// too-late edge), they start the catch paddle with a forward drag once the
// turn completes (READY), and release once the chase runs hands-free. Lateral
// takeoff angle error uniform +/-0.35 rad around straight-to-shore. Waves
// come from the real deterministic wave field at default parameters.
//
// The catch is probabilistic (owner, 2026-12-31): the deterministic window
// decides when a catch is possible; a seeded sample of the smooth probability
// decides the outcome (ride / caught-but-weak / foot slip on marginal timing).
// Pinned targets: >=60% good, >=30% average, closeout mostly failing, with
// readable too-early / too-late edges and the quality classes ordered.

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

/** One naive attempt: held turn -> forward drag at READY -> hands-free chase. */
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
      if (state.mode === "LINEUP" || state.mode === "TURNING") {
        frame = down(dx);
      } else if (state.mode === "SITTING") {
        // Sit-up beat: keep the same pull held to trigger the pivot.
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
    // Outcome settled (weak glide / too-early ease-off / wipeout recovery):
    // the attempt is over wherever the surfer ended up, no auto return.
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

// Two-level sets cluster each set around one level-1 baseline, so a single
// 160-wave slice is only ~40 correlated sets and per-quality rates wobble by
// a few points. Pool four independent seeds (1200 waves, 3600 attempts) so
// the measured anchors are stable: exceptional ~96%, good ~75-78%, average
// ~30-31%, closeout 0%.
const SEEDS = ["naive-player", "alpha", "bravo", "charlie"];
const WAVES = SEEDS.flatMap((seed) => generateWaves(P, rngFromSeed(seed), 300, 20));

test("naive first-time player: per-quality catch rates hit the tuned targets", () => {
  const rng = rngFromSeed("naive-player:errors");
  const stats = {};
  for (const wave of WAVES) {
    const q = wave.quality;
    stats[q] ??= { caught: 0, total: 0 };
    for (let k = 0; k < 3; k++) {
      const timingErr = range(rng, -1.2, 1.2);
      const angleErr = range(rng, -0.35, 0.35);
      const ok = runNaiveAttempt({
        wave,
        trigger: wave.arrival - 6.8 + timingErr,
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
  // Naive lead: the wave is ~6.3 s out when the naive player holds the pull.
  // The early side of the window is wide and forgiving.
  const earlyForgiving = rateAtLead(-6.3);
  assert.ok(earlyForgiving >= 0.65, `good at arrival-6.3s: ${(earlyForgiving * 100).toFixed(0)}% (want >= 65%)`);
  // Clearly too early (20 s ahead of arrival) times out instead of catching.
  const tooEarly = rateAtLead(-20);
  assert.ok(tooEarly <= 0.05, `good at arrival-20s: ${(tooEarly * 100).toFixed(0)}% (want <= 5%)`);
  // Clearly too late (0.3 s ahead of arrival) is missed, not caught.
  const tooLate = rateAtLead(-0.3);
  assert.ok(tooLate <= 0.05, `good at arrival-0.3s: ${(tooLate * 100).toFixed(0)}% (want <= 5%)`);
});
