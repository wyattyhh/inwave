// p05 — owner steering model (AGENTS.md 2027-01-01 16:12), driven through the
// full stepSurfer pipeline.
//
// This file used to audit the superseded "sustained-look turn": a brief look
// was camera-only, a look held past ~0.35 s started a carve, and releasing
// re-centred the command. The owner steering model replaces all of that:
//
//   - a swipe moves the LOOK, and only the look. The body and the route
//     follow it SLOWLY, at the board+wave derived alignment rate.
//   - there is no hold threshold and no carve onset delay: the route starts
//     following the look at once, at the alignment rate.
//   - there is NO auto re-centre: the look stays where the player left it,
//     so the route keeps walking toward it after the finger is released.
//
// The audits below keep the intent of the old file (the look never snaps the
// board, the board follows the look, the ride stays gentle) and re-point them
// at the new model.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_BOARD_PROFILE,
  DEFAULT_PARAMS,
  waveConditionFromWave,
} from "../src/params.ts";
import { buildDragFrame, idleFrame, referenceDistance } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { wrapAngle, SHORE_YAW } from "../src/state-machine.ts";
import { RIDE, createRideState } from "../src/riding.ts";
import { STEERING, alignmentRate } from "../src/steering.ts";
import { createWave, waveCrestZ, waveSpeed } from "../src/wave.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const REF_PX = referenceDistance(VIEW);
/** A horizontal swipe of an exact pixel distance (the swipe length). */
const look = (dx = 90) => buildDragFrame(true, dx, 0, 180, VIEW);
const idle = () => idleFrame();

/** Long clean right-hander: breakEnd = breakStart + 120 s, so steering tests
 * never run out of wave. */
function makeWave() {
  return createWave({
    id: "p05-wave", seed: "p05", arrival: 100, height: 1.6, period: 9,
    peelAngle: 55, peelSpeed: 0.5, steepness: 0.8, shoulderLength: 60,
    consistency: 0.95, peakX: 10, peelDir: -1, quality: "exceptional",
    setIndex: 0, indexInSet: 1, setSize: 4,
  });
}

/** Stand a surfer up on the wave and drive it through the real pipeline. */
function startRiding(wave) {
  const t = wave.breakStart + 1;
  const x = wave.peakX + wave.peelDir * 8;
  const z = waveCrestZ(wave, t) + 3.5;
  const base = createSurfer();
  const state = {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: { ...base.locomotion, x, z, yaw: SHORE_YAW, speed: waveSpeed(wave) },
    pose: { ...base.pose, gazeYaw: Math.PI, bodyYaw: SHORE_YAW, boardYaw: SHORE_YAW, popUp: 1, sit: 0 },
    riding: createRideState(t),
  };
  return { state, t, field: { activeWavesAt: () => [wave] } };
}

/** Drive two identical rides, one with the drag, one idle, and return both
 * traces so the drag effect is isolated from the auto ride line. */
function paired(seconds, dragFrame, holdSeconds) {
  const wave = makeWave();
  const traces = [];
  for (const useDrag of [false, true]) {
    let { state, t, field } = startRiding(wave);
    const headings = [];
    const looks = [];
    const routes = [];
    const bodies = [];
    let maxRate = 0;
    let maxRouteRate = 0;
    let prevYaw = state.locomotion.yaw;
    let prevRoute = state.riding.steering.route;
    let exited = false;
    const frames = Math.round(seconds / DT);
    for (let i = 0; i < frames; i++) {
      const holdT = i * DT;
      const f = useDrag && holdT < holdSeconds ? dragFrame() : idle();
      state = stepSurfer(state, f, DT, t, field, P).state;
      t += DT;
      if (state.mode !== "RIDING" && state.mode !== "TAKEOFF") { exited = true; break; }
      headings.push(wrapAngle(state.locomotion.yaw));
      looks.push(state.riding.steering.look);
      routes.push(state.riding.steering.route);
      bodies.push(wrapAngle(state.pose.bodyYaw));
      maxRate = Math.max(maxRate, Math.abs(wrapAngle(state.locomotion.yaw - prevYaw)) / DT);
      maxRouteRate = Math.max(
        maxRouteRate,
        Math.abs(state.riding.steering.route - prevRoute) / DT,
      );
      prevYaw = state.locomotion.yaw;
      prevRoute = state.riding.steering.route;
    }
    traces.push({ headings, looks, routes, bodies, maxRate, maxRouteRate, exited, state });
  }
  return traces;
}

test("p05: a brief look moves the look; the route only creeps at the alignment rate", () => {
  const wave = makeWave();
  const bound = alignmentRate(DEFAULT_BOARD_PROFILE, waveConditionFromWave(wave));
  const [control, dragged] = paired(1.4, () => look(90), 0.3);
  assert.equal(dragged.exited, false, "brief look never ends the ride");
  // The look answers the swipe right away - the swipe is a camera look.
  const lookPeak = Math.max(...dragged.looks.map(Math.abs));
  assert.ok(lookPeak > 0.5, `the look barely moved (${lookPeak.toFixed(3)} rad)`);
  // The route follows it, but only at the board+wave derived alignment rate.
  assert.ok(
    dragged.maxRouteRate <= bound + 1e-9,
    `the route moved at ${dragged.maxRouteRate.toFixed(3)} rad/s (bound ${bound.toFixed(3)})`,
  );
  assert.ok(
    Math.max(...dragged.routes.map(Math.abs)) < lookPeak,
    "the route lags the look",
  );
  // And the board heading never snaps: it stays inside the ride turn cap.
  const rateCap = P.turnRate * RIDE.maxYawRateScale;
  assert.ok(
    dragged.maxRate <= rateCap + 1e-9,
    `heading rate ${dragged.maxRate.toFixed(2)} rad/s exceeded the ride cap ${rateCap}`,
  );
  // The heading may drift off the idle line, but only by what the alignment
  // rate allows over the ride.
  let maxDev = 0;
  for (let i = 0; i < dragged.headings.length; i++) {
    maxDev = Math.max(maxDev, Math.abs(wrapAngle(dragged.headings[i] - control.headings[i])));
  }
  assert.ok(maxDev <= bound * dragged.headings.length * DT + 1e-6,
    `heading deviated ${maxDev.toFixed(3)} rad from the idle control`);
  assert.ok(dragged.state.riding !== null && dragged.state.pose.popUp >= RIDE.popupThreshold - 1e-6);
});

test("p05: the look is proportional to the swipe distance (double swipe, double look)", () => {
  const wave = makeWave();
  const samples = [];
  for (const px of [30, 60]) {
    const [control, dragged] = paired(3.0, () => look(px), 3.0);
    assert.equal(dragged.exited, false, "the ride kept going");
    samples.push(dragged.looks[dragged.looks.length - 1]);
  }
  const ratio = samples[1] / samples[0];
  assert.ok(
    Math.abs(ratio - 2) < 0.05,
    `look ratio ${ratio.toFixed(3)} is not the swipe ratio 2 (${samples.map((s) => s.toFixed(3)).join(", ")})`,
  );
  // The documented linear mapping: the swipe distance in reference widths
  // times the look gain.
  const expected = (60 / REF_PX) * STEERING.lookGain;
  assert.ok(
    Math.abs(samples[1] - expected) < 0.05,
    `look ${samples[1].toFixed(3)} vs the linear target ${expected.toFixed(3)}`,
  );
});

test("p05: a sustained look walks the route onto the look at the alignment rate", () => {
  const HOLD = 2.5;
  const [control, dragged] = paired(3.0, () => look(90), HOLD);
  assert.equal(dragged.exited, false, "a look below the exit angle keeps riding");
  // The route starts following immediately (no hold threshold, no onset
  // delay) and keeps closing on the look.
  const first = dragged.routes[0];
  assert.ok(Math.abs(first) > 0, "the route moved on the very first frames");
  const later = dragged.routes[dragged.routes.length - 1];
  assert.ok(later > first, "the route keeps closing on the look");
  // And it never closes faster than the alignment rate.
  const wave = makeWave();
  const bound = alignmentRate(DEFAULT_BOARD_PROFILE, waveConditionFromWave(wave));
  assert.ok(
    dragged.maxRouteRate <= bound + 1e-9,
    `the route moved at ${dragged.maxRouteRate.toFixed(3)} rad/s (bound ${bound.toFixed(3)})`,
  );
  // The board actually carved: measurably off the idle control line.
  let maxDev = 0;
  for (let i = 0; i < Math.min(dragged.headings.length, control.headings.length); i++) {
    maxDev = Math.max(maxDev, Math.abs(wrapAngle(dragged.headings[i] - control.headings[i])));
  }
  assert.ok(maxDev >= 0.15, `sustained look carved only ${maxDev.toFixed(3)} rad off the control line`);
});

test("p05: releasing the swipe does not re-centre the look - the route keeps following", () => {
  // AGENTS.md: "no auto re-center added". The look stays where the player
  // left it, so releasing the finger does NOT stop the turn: the route
  // keeps walking toward the look at the alignment rate.
  const wave = makeWave();
  let { state, t, field } = startRiding(wave);
  // Hold briefly (0.3 s): with the faster alignment the route reaches
  // 0.531 rad by then (measured) while the look is already 1.776 rad. The
  // route is still well short of the look at release.
  for (let i = 0; i < Math.round(0.3 / DT); i++) {
    state = stepSurfer(state, look(90), DT, t, field, P).state;
    t += DT;
  }
  const lookAtRelease = state.riding.steering.look;
  const routeAtRelease = state.riding.steering.route;
  assert.ok(lookAtRelease > 0.5, `the swipe moved the look (${lookAtRelease.toFixed(3)})`);
  assert.equal(state.mode, "RIDING");
  assert.ok(
    routeAtRelease < lookAtRelease - 0.5,
    `the route lags the look at release (${routeAtRelease.toFixed(3)} vs ${lookAtRelease.toFixed(3)})`,
  );
  // Release: no input at all from here on.
  for (let i = 0; i < Math.round(1.5 / DT); i++) {
    state = stepSurfer(state, idle(), DT, t, field, P).state;
    t += DT;
    assert.equal(state.mode, "RIDING", "releasing the swipe must never end the ride");
  }
  assert.ok(
    Math.abs(state.riding.steering.look - lookAtRelease) < 0.05,
    `the look sprang back to ${state.riding.steering.look.toFixed(3)}`,
  );
  assert.ok(
    state.riding.steering.route > routeAtRelease + 0.5,
    `the route stopped following the look (${routeAtRelease.toFixed(3)} -> ${state.riding.steering.route.toFixed(3)})`,
  );
  assert.ok(
    Math.abs(state.riding.steering.route - lookAtRelease) < 0.05,
    `the route caught up with the held look (${state.riding.steering.route.toFixed(3)} vs ${lookAtRelease.toFixed(3)})`,
  );
  assert.equal(state.riding.kickOut, null, "a look below the exit angle never kicks out");
  assert.equal(state.riding.exit, null, "no exit after a released look");
});
