// Owner steering model (AGENTS.md, 2027-01-01 16:12 — "Steering model",
// supersedes the sustained-gaze turn).
//
//   "Standing: swipe any direction = camera look only, mature linear/smoothed
//    look control, swipe distance proportional to angle (划多少转多少), no
//    fixed steps, no auto-recenter added. Body and route align slowly to
//    camera heading; alignment speed derives from board + wave configuration
//    (7'8" funboard slow; wave steepness/speed modulate), not a hard constant.
//    Kick-out only when aligned heading over-turns past exit angle and held."
//
// The four rules are asserted here, each in a named test:
//   1. swipe = look only (the swipe never rotates the body, the route or the
//      velocity directly),
//   2. the look is proportional to the swipe distance and linearly smoothed,
//   3. the body/route alignment is bounded by the board+wave derived rate,
//   4. the kick-out needs ALIGNMENT + a HELD over-turn (and nothing else).

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_BOARD_PROFILE,
  DEFAULT_PARAMS,
  BOARD_PROFILES,
  waveConditionFromWave,
} from "../src/params.ts";
import { buildDragFrame, idleFrame, referenceDistance } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { createRideState } from "../src/riding.ts";
import { wrapAngle, SHORE_YAW } from "../src/state-machine.ts";
import { createWave, waveCrestZ, waveSpeed } from "../src/wave.ts";
import {
  STEERING,
  alignmentRate,
  createSteering,
  lookTargetFor,
  stepSteering,
} from "../src/steering.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const REF_PX = referenceDistance(VIEW); // the input layer's reference width
const EXIT = 2.0; // RIDE.kickoutExitAngle

function makeWave(overrides = {}) {
  return createWave({
    id: "steer-model-wave",
    seed: "steer-model",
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
    ...overrides,
  });
}

/** Stand the surfer up on the wave and hand back the live pipeline. */
function startRiding(wave) {
  const t = wave.breakStart + 1;
  const base = createSurfer();
  const state = {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: {
      ...base.locomotion,
      x: wave.peakX + wave.peelDir * 8,
      z: waveCrestZ(wave, t) + 3.5,
      yaw: SHORE_YAW,
      speed: waveSpeed(wave),
    },
    // The rider is already standing and square to the shore: the body and the
    // board start on the ride line, so any later motion is the model's own.
    pose: {
      ...base.pose,
      gazeYaw: SHORE_YAW,
      bodyYaw: SHORE_YAW,
      boardYaw: SHORE_YAW,
      popUp: 1,
      sit: 0,
    },
    riding: createRideState(t),
  };
  return { state, t, field: { activeWavesAt: () => [wave] } };
}

/** Drive a ride with one held swipe, sampling every frame. */
function drive(wave, frame, seconds, dt = DT) {
  let { state, t, field } = startRiding(wave);
  const rows = [];
  const frames = Math.round(seconds / dt);
  for (let i = 0; i < frames; i++) {
    const prev = state;
    state = stepSurfer(state, frame, dt, t, field, P).state;
    t += dt;
    rows.push({ t, dt, prev, cur: state });
    if (state.mode !== "RIDING") break;
  }
  return { rows, state, t };
}

const swipe = (px) => buildDragFrame(true, px, 0, 180, VIEW);
const idle = () => idleFrame();

// ---------------------------------------------------------------------------
// Rule 2 (proportional, linear, smoothed look)
// ---------------------------------------------------------------------------

test("steering: the look is proportional to the swipe distance (double swipe, double look)", () => {
  // Two swipe distances in a known ratio must produce look changes in the
  // same ratio, before the documented clamp.
  const near = 0.25 * REF_PX; // a quarter of a reference width
  const far = 2 * near; // exactly double
  assert.ok(far < REF_PX, "both swipes stay inside one reference width (no clamp)");

  const samples = [];
  for (const px of [near, far]) {
    const wave = makeWave();
    const { rows } = drive(wave, swipe(px), 3.0);
    const look = rows[rows.length - 1].cur.riding.steering.look;
    samples.push(look);
  }
  const ratio = samples[1] / samples[0];
  assert.ok(
    Math.abs(ratio - 2) < 0.02,
    `look ratio ${ratio.toFixed(4)} is not the swipe ratio 2 (${samples.map((s) => s.toFixed(4)).join(", ")})`,
  );
  // And the mapping is the documented linear one.
  const expected = lookTargetFor(0, far / REF_PX);
  assert.ok(
    Math.abs(samples[1] - expected) < 0.02,
    `look ${samples[1].toFixed(4)} vs the linear target ${expected.toFixed(4)}`,
  );
  assert.ok(samples[0] > 0.2 && samples[1] > 0.5, "the look actually moved");
});

test("steering: the look response is linear and dt-corrected (same look at any frame rate)", () => {
  // The smoothing is linear: sampling the same swipe at 30/60/120 Hz traces
  // the same curve, and the response never overshoots the target.
  const wave = makeWave();
  const traces = {};
  for (const hz of [30, 60, 120]) {
    const dt = 1 / hz;
    const { rows } = drive(wave, swipe(0.6 * REF_PX), 3.0, dt);
    traces[hz] = rows.map((r) => r.cur.riding.steering.look);
  }
  const target = lookTargetFor(0, 0.6);
  for (const [hz, trace] of Object.entries(traces)) {
    const peak = Math.max(...trace);
    assert.ok(
      peak <= target + 1e-9,
      `${hz} Hz look overshot the target (${peak.toFixed(4)} > ${target.toFixed(4)})`,
    );
    const last = trace[trace.length - 1];
    assert.ok(
      Math.abs(last - traces[120][traces[120].length - 1]) < 0.08,
      `${hz} Hz look ${last.toFixed(3)} differs from the 120 Hz trace ${traces[120][traces[120].length - 1].toFixed(3)}`,
    );
  }
  // Monotone approach, no jitter: the look never steps backwards.
  const trace = traces[60];
  for (let i = 1; i < trace.length; i++) {
    assert.ok(trace[i] >= trace[i - 1] - 1e-9, `look went backwards at frame ${i}`);
  }
});

test("steering: the look holds where the player left it (no auto re-centre)", () => {
  const wave = makeWave();
  let { state, t, field } = startRiding(wave);
  // Swipe and let the look settle on the target. 0.25 reference widths =
  // 0.6 rad (~34 deg) is a typical look; it stays inside the rideable face
  // for the whole observation window (a 1.2 rad look at the faster alignment
  // now reaches the off-face heading and ends gently at ~4.4 s; baseline
  // reached the same lost-face at 6.68 s).
  for (let i = 0; i < 180; i++) {
    state = stepSurfer(state, swipe(0.25 * REF_PX), DT, t, field, P).state;
    t += DT;
  }
  const before = state.riding.steering.look;
  assert.ok(before > 0.5, `the swipe moved the look (${before.toFixed(3)} rad)`);
  // Releasing must not spring the look back to the centre.
  for (let i = 0; i < 180; i++) {
    state = stepSurfer(state, idle(), DT, t, field, P).state;
    t += DT;
  }
  assert.ok(
    Math.abs(state.riding.steering.look - before) < 0.02,
    `the look sprang back from ${before.toFixed(3)} to ${state.riding.steering.look.toFixed(3)}`,
  );
});

// ---------------------------------------------------------------------------
// Rule 1 (swipe = look only)
// ---------------------------------------------------------------------------

test("steering: a swipe moves the look only - the body, the route and the velocity are untouched", () => {
  const wave = makeWave();
  const bound = alignmentRate(DEFAULT_BOARD_PROFILE, waveConditionFromWave(wave));
  const stepBound = bound * STEERING.maxStepDt;
  const { rows } = drive(wave, swipe(REF_PX), 0.5);
  const first = rows[0];
  const last = rows[rows.length - 1];

  // The look answered the swipe on the very first frame (owner 2027-01-02:
  // 90% step response within 1-2 frames at 60 Hz; measured 98.9% on frame 1)
  // and settled on the swipe-proportional target, clamped to lookMax (2.6).
  const firstLook = first.cur.riding.steering.look;
  const lookTarget = first.cur.riding.steering.lookTarget;
  assert.ok(
    Math.abs(firstLook) >= 0.9 * Math.abs(lookTarget) && Math.abs(firstLook) > 0.3,
    `the look barely moved on frame 1 (${firstLook.toFixed(3)} of ${lookTarget.toFixed(3)} rad)`,
  );
  assert.ok(
    Math.abs(last.cur.riding.steering.look - lookTarget) < 0.01,
    `the look did not settle on its target (${last.cur.riding.steering.look.toFixed(3)} vs ${lookTarget.toFixed(3)})`,
  );

  // The route only ever moved at the config-derived alignment rate: the
  // swipe did not rotate it.
  for (let i = 1; i < rows.length; i++) {
    const routeStep = Math.abs(
      rows[i].cur.riding.steering.route - rows[i - 1].cur.riding.steering.route,
    );
    assert.ok(
      routeStep <= bound * rows[i].dt + 1e-9,
      `route moved ${routeStep.toFixed(4)} rad in one step (bound ${(bound * rows[i].dt).toFixed(4)})`,
    );
  }
  // The board heading never snapped either.
  for (let i = 1; i < rows.length; i++) {
    const yawStep = Math.abs(wrapAngle(rows[i].cur.locomotion.yaw - rows[i - 1].cur.locomotion.yaw));
    assert.ok(
      yawStep <= stepBound + 1e-6,
      `board heading snapped ${yawStep.toFixed(4)} rad (bound ${stepBound.toFixed(4)})`,
    );
  }
  // The steering model itself has no velocity channel at all: a swipe only
  // ever produces a look and a (rate-limited) route.
  let steering = createSteering();
  const before = steering;
  steering = stepSteering(before, {
    dt: DT,
    swipeWidths: 1,
    swiping: true,
    board: DEFAULT_BOARD_PROFILE,
    wave: waveConditionFromWave(wave),
    exitAngle: EXIT,
  });
  assert.deepEqual(
    Object.keys(steering).sort(),
    Object.keys(before).sort(),
    "the steering state has no velocity/heading channel",
  );
  assert.ok(
    Math.abs(steering.route) <= bound * DT + 1e-9,
    `one swipe moved the route ${steering.route.toFixed(4)} rad (bound ${(bound * DT).toFixed(4)})`,
  );
  // And the board speed is not driven by the swipe: the only difference
  // against an idle ride is the tiny speed change caused by the board's own
  // slow alignment (a heading change of a fraction of a degree).
  const idleRun = drive(makeWave(), idle(), 0.5);
  const idleSpeed = idleRun.rows[idleRun.rows.length - 1].cur.locomotion.speed;
  const swipeSpeed = last.cur.locomotion.speed;
  assert.ok(
    Math.abs(swipeSpeed - idleSpeed) / idleSpeed < 0.02,
    `the swipe changed the board speed (${swipeSpeed.toFixed(4)} vs ${idleSpeed.toFixed(4)})`,
  );
  assert.equal(last.cur.riding.trim, 0, "the swipe trimmed the board");
});

// ---------------------------------------------------------------------------
// Rule 3 (the alignment rate comes from board + wave configuration)
// ---------------------------------------------------------------------------

test("steering: the alignment rate is derived from the board and wave configuration", () => {
  const wave = makeWave();
  const condition = waveConditionFromWave(wave);
  const funboard = alignmentRate(BOARD_PROFILES.funboard_7_8, condition);
  const shortboard = alignmentRate(BOARD_PROFILES.shortboard_6_0, condition);
  const longboard = alignmentRate(BOARD_PROFILES.longboard_9_2, condition);
  // A 7'8 funboard is slow, a shortboard is quicker, a longboard slower still.
  // Owner 2027-01-02 responsiveness: the baseline rate was raised so 90%
  // alignment lands in 0.25-0.5 s for a typical look (measured 0.35 s body for
  // 0.3 rad and 0.50 s for 0.6 rad on this wave). This test wave (steepness
  // 0.8, peel 0.5, waveFactor 1.1) gives funboard 2.057 rad/s, shortboard
  // 2.420, longboard 1.500; the default forecast sea state gives funboard
  // 2.104 / shortboard 2.475.
  assert.ok(funboard < shortboard, `funboard ${funboard} vs shortboard ${shortboard}`);
  assert.ok(longboard < funboard, `longboard ${longboard} vs funboard ${funboard}`);
  assert.ok(
    funboard > 1.5 && funboard < 2.5,
    `funboard alignment rate ${funboard} rad/s (expected 1.5-2.5 on this wave)`,
  );
  assert.ok(
    Math.abs(funboard / shortboard - 0.85) < 1e-9,
    "the funboard/shortboard ordering comes from the board profile chaseTurnScale (0.85 vs 1.0)",
  );

  // The wave modulates it: a steeper / faster wave aligns faster.
  const steep = alignmentRate(DEFAULT_BOARD_PROFILE, {
    ...condition,
    steepness: 1,
    peelSpeed: 3.6,
  });
  const mellow = alignmentRate(DEFAULT_BOARD_PROFILE, {
    ...condition,
    steepness: 0.2,
    peelSpeed: 1.2,
  });
  assert.ok(steep > mellow, `steep wave ${steep} vs mellow wave ${mellow}`);
});

test("steering: the body/route never aligns faster than the board+wave bound", () => {
  const wave = makeWave();
  const bound = alignmentRate(DEFAULT_BOARD_PROFILE, waveConditionFromWave(wave));
  const { rows } = drive(wave, swipe(REF_PX), 6.0);
  // Only the frames that are actually riding carry the steering state.
  const ride = rows.filter((r) => r.cur.riding);
  let maxPerSecond = 0;
  for (let i = 1; i < ride.length; i++) {
    const dt = ride[i].dt;
    const routeStep = Math.abs(
      ride[i].cur.riding.steering.route - ride[i - 1].cur.riding.steering.route,
    );
    assert.ok(
      routeStep <= bound * dt + 1e-9,
      `route moved ${routeStep.toFixed(4)} rad in ${dt.toFixed(4)} s (bound ${(bound * dt).toFixed(4)})`,
    );
    maxPerSecond = Math.max(maxPerSecond, routeStep / dt);
    const bodyStep = Math.abs(
      wrapAngle(ride[i].cur.pose.bodyYaw - ride[i - 1].cur.pose.bodyYaw),
    );
    assert.ok(
      bodyStep <= bound * dt + 1e-6,
      `body moved ${bodyStep.toFixed(4)} rad in ${dt.toFixed(4)} s (bound ${(bound * dt).toFixed(4)})`,
    );
  }
  assert.ok(maxPerSecond <= bound + 1e-9, `per-second alignment ${maxPerSecond} exceeded the bound ${bound}`);
  // The route really did follow the look (the model is not a no-op).
  const last = ride.at(-1).cur;
  assert.ok(
    Math.abs(last.riding.steering.route) > 1.0,
    `the route never caught up (${last.riding.steering.route.toFixed(3)} rad)`,
  );
});

test("steering: a different board/wave configuration changes the alignment bound", () => {
  const wave = makeWave();
  const funboard = DEFAULT_BOARD_PROFILE;
  const shortboard = BOARD_PROFILES.shortboard_6_0;
  const condition = waveConditionFromWave(wave);
  const funBound = alignmentRate(funboard, condition);
  const shortBound = alignmentRate(shortboard, condition);
  assert.ok(shortBound > funBound, "the shortboard's bound is higher");

  // The steering module itself honours the board it is given.
  const step = (state, board) =>
    stepSteering(state, {
      dt: DT,
      swipeWidths: 1,
      swiping: true,
      board,
      wave: condition,
      exitAngle: EXIT,
    });
  let s1 = createSteering();
  let s2 = createSteering();
  for (let i = 0; i < 60; i++) {
    s1 = step(s1, funboard);
    s2 = step(s2, shortboard);
  }
  assert.ok(
    Math.abs(s2.route - s1.route) > 0.05,
    `the boards aligned identically (${s1.route.toFixed(3)} vs ${s2.route.toFixed(3)})`,
  );
  assert.ok(s2.route > s1.route, "the quicker board leads the route");
});

// ---------------------------------------------------------------------------
// Rule 4 (kick-out) + the no-snap rule
// ---------------------------------------------------------------------------

test("steering: one step never snaps the heading, even for a huge swipe and a long frame", () => {
  const wave = makeWave();
  const bound = alignmentRate(DEFAULT_BOARD_PROFILE, waveConditionFromWave(wave));
  const stepBound = bound * STEERING.maxStepDt;
  for (const dt of [DT, 0.1, 0.25, 1.0]) {
    const { rows } = drive(wave, swipe(REF_PX), 1.0, dt);
    assert.ok(rows.length > 0, "the ride ran");
    for (let i = 1; i < rows.length; i++) {
      const yawStep = Math.abs(
        wrapAngle(rows[i].cur.locomotion.yaw - rows[i - 1].cur.locomotion.yaw),
      );
      assert.ok(
        yawStep <= stepBound + 1e-6,
        `dt ${dt}: the heading moved ${yawStep.toFixed(4)} rad (bound ${stepBound.toFixed(4)})`,
      );
      const routeStep = Math.abs(
        rows[i].cur.riding.steering.route - rows[i - 1].cur.riding.steering.route,
      );
      assert.ok(
        routeStep <= bound * STEERING.maxStepDt + 1e-9,
        `dt ${dt}: the route moved ${routeStep.toFixed(4)} rad (bound ${(bound * STEERING.maxStepDt).toFixed(4)})`,
      );
    }
  }
});

test("steering: the kick-out fires only when the route is ALIGNED and the over-turn is HELD", () => {
  const wave = makeWave();
  const { rows, state } = drive(wave, swipe(REF_PX), 12.0);
  const confirmed = rows.find((r) => r.cur.riding?.kickOut);
  assert.ok(confirmed, "a held over-turn aligned with the look kicks out");
  const r = confirmed.cur.riding;
  // (a) the route was aligned with the look inside the tolerance ...
  assert.ok(
    r.steering.alignError <= STEERING.alignTolerance + 1e-9,
    `the route was ${r.steering.alignError.toFixed(3)} rad from the look`,
  );
  // (b) ... and the over-turn had been held past the grace window.
  assert.ok(
    r.steering.overHold >= 0.5,
    `the over-turn was only held ${r.steering.overHold.toFixed(2)} s`,
  );
  // The aligned heading was past the exit angle.
  assert.ok(
    Math.abs(r.steering.route) >= EXIT,
    `the route was only ${Math.abs(r.steering.route).toFixed(3)} rad off the line`,
  );
  assert.notEqual(state.mode, "RIDING", "the kick-out ended the ride");
});

test("steering: a MISALIGNED over-turn never kicks out", () => {
  const wave = makeWave();
  // The look is driven far past the exit angle, but the route is still
  // catching up: the alignment gate must hold the kick-out back. Window 0.9 s:
  // with the 2027-01-02 alignment rate (2.057 rad/s on this wave) the route
  // crosses the 2.0 rad exit angle at 1.02 s and only becomes aligned with
  // the 2.4 rad look at 1.12 s (measured), so 0.9 s is still the catch-up
  // phase (route ~1.7 rad, misaligned) where no hold may start.
  const { rows } = drive(wave, swipe(REF_PX), 0.9);
  let sawOverTurn = false;
  for (const row of rows) {
    const r = row.cur.riding;
    if (!r) continue;
    if (Math.abs(r.steering.look) > EXIT) sawOverTurn = true;
    assert.equal(r.kickOut, null, "a misaligned over-turn must never kick out");
    assert.equal(r.exit, null, "no exit while the route is still catching up");
    assert.equal(r.steering.overHold, 0, "a misaligned over-turn never starts the hold");
  }
  assert.ok(sawOverTurn, "the look really did over-turn (the test would be vacuous otherwise)");
  const last = rows[rows.length - 1].cur.riding;
  assert.ok(!last.aligned, "the route was still misaligned at the end of the window");
});

test("steering: an ALIGNED but brief over-turn never kicks out", () => {
  const wave = makeWave();
  // Aim just past the exit angle, wait until the route is aligned and the
  // over-turn starts to hold, then swipe back before the grace window ends.
  const aim = (EXIT + 0.04) / STEERING.lookGain; // in reference widths
  let { state, t, field } = startRiding(wave);
  let held = false;
  let maxHold = 0;
  for (let i = 0; i < 60 * 12; i++) {
    const r = state.riding;
    if (r?.steering) {
      maxHold = Math.max(maxHold, r.steering.overHold);
      if (!held && r.steering.overHold > 0) held = true;
    }
    // As soon as the hold starts, the player swipes back: the heading falls
    // inside the exit angle again and the hold is cancelled.
    const frame = held ? swipe(-0.2 * REF_PX) : swipe(aim * REF_PX);
    state = stepSurfer(state, frame, DT, t, field, P).state;
    t += DT;
    if (state.mode !== "RIDING") {
      assert.fail(
        `a brief over-turn must never end the ride (hold reached ${maxHold.toFixed(2)} s)`,
      );
    }
    if (held && state.riding.steering.overHold === 0) break;
  }
  assert.ok(held, "the over-turn never started (the test would be vacuous)");
  assert.ok(
    maxHold > 0 && maxHold < 0.5,
    `the over-turn hold should have been brief (${maxHold.toFixed(2)} s)`,
  );
});

test("steering: a look that never passes the exit angle never kicks out", () => {
  const wave = makeWave();
  // A soft look (a third of a reference width) is far inside the exit angle.
  const { rows } = drive(wave, swipe(0.33 * REF_PX), 8.0);
  for (const row of rows) {
    const r = row.cur.riding;
    if (!r) continue;
    assert.ok(Math.abs(r.steering.look) < EXIT, "the look stayed inside the exit angle");
    assert.equal(r.kickOut, null, "a look inside the exit angle must never kick out");
    assert.equal(r.exit, null, "no turn-driven exit below the exit angle");
  }
  assert.ok(rows[rows.length - 1].cur.mode === "RIDING", "the ride continued");
});

test("steering: the alignment rate is bounded per step even when the frame time spikes", () => {
  // The steering module clamps the dt it folds into one alignment step, so a
  // frame spike cannot be integrated at once.
  const condition = waveConditionFromWave(makeWave());
  const bound = alignmentRate(DEFAULT_BOARD_PROFILE, condition);
  let state = createSteering();
  const dt = 2.0;
  state = stepSteering(state, {
    dt,
    swipeWidths: 1,
    swiping: true,
    board: DEFAULT_BOARD_PROFILE,
    wave: condition,
    exitAngle: EXIT,
  });
  assert.ok(
    state.route <= bound * STEERING.maxStepDt + 1e-9,
    `a ${dt}s frame moved the route ${state.route.toFixed(4)} rad (bound ${(bound * STEERING.maxStepDt).toFixed(4)})`,
  );
});
