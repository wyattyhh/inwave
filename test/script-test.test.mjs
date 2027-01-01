import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { WaveField, waveSpeed } from "../src/wave.ts";
import { createSurfer, setOutcomeOverride, stepSurfer } from "../src/surfer.ts";
import { referenceDistance } from "../src/input.ts";
import { wrapAngle } from "../src/state-machine.ts";
import {
  FULL_LOOP_SCRIPT,
  SCRIPTS,
  SCRIPT_CATCH,
  SCRIPT_INPUTS,
  SCRIPT_VIEWPORT,
  buildScriptReport,
  createScriptRunner,
  diffParams,
  formatScriptFeedback,
  nextRideableWave,
  sampleSurfer,
  scriptDragFrame,
  waveCrestTimeAt,
} from "../src/script-test.ts";

const DT = 1 / 60;

/** Run a script headlessly through the exact stepSurfer() path the game uses. */
function simulate(script = FULL_LOOP_SCRIPT, opts = {}) {
  const seed = opts.seed ?? "inwave";
  const outcome = opts.outcome ?? "natural";
  const params = { ...DEFAULT_PARAMS, ...(opts.params ?? {}) };
  let field = new WaveField(params, seed);
  setOutcomeOverride(outcome === "natural" ? null : () => outcome);
  const runner = createScriptRunner(script);
  let state = createSurfer();
  let t = 0;
  const maxT = opts.maxT ?? 180;
  try {
    while (runner.running && t < maxT) {
      if (opts.onFrame) {
        opts.onFrame({
          t,
          state,
          params,
          field,
          runner,
          setField(next) {
            field = next;
          },
        });
      }
      const input = runner.input();
      state = stepSurfer(state, input, DT, t, field, params).state;
      t += DT;
      opts.mutateState?.(state, runner, t, field, params);
      runner.observe(state, DT, t, params, field);
    }
  } finally {
    setOutcomeOverride(null);
  }
  return { result: runner.result(), state, params, field, runner, t };
}

const META = {
  startedAt: "2026-12-31T00:00:00.000Z",
  finishedAt: "2026-12-31T00:00:36.000Z",
  waveConfigStart: { seed: "inwave", hour: 12, outcome: "natural" },
  waveConfigEnd: { seed: "inwave", hour: 12, outcome: "natural" },
};

// --- Pure helpers -----------------------------------------------------------

test("scriptDragFrame maps named gestures onto the pointer drag frame", () => {
  const idle = scriptDragFrame(SCRIPT_INPUTS.idle);
  assert.equal(idle.active, false);
  assert.equal(idle.action, "idle");
  assert.equal(idle.distance, 0);

  const paddle = scriptDragFrame(SCRIPT_INPUTS.paddle);
  assert.equal(paddle.active, true);
  assert.equal(paddle.action, "paddle", "up drag paddles forward");
  assert.ok(paddle.distance > 0.5, `paddle intensity ${paddle.distance}`);
  assert.equal(paddle.refPx, referenceDistance(SCRIPT_VIEWPORT));

  const hold = scriptDragFrame(SCRIPT_INPUTS.hold);
  assert.equal(hold.action, "turn", "down drag is the pull-back hold / pivot");

  const look = scriptDragFrame(SCRIPT_INPUTS.lookBackRight);
  assert.equal(look.action, "positioning");
  assert.ok(look.dirX > 0.5, "look-back drags right");

  const ride = scriptDragFrame(SCRIPT_INPUTS.rideShoulder);
  assert.equal(ride.action, "positioning");
  assert.ok(ride.distance > 0.5);

  for (const name of Object.keys(SCRIPT_INPUTS)) {
    const frame = scriptDragFrame(SCRIPT_INPUTS[name]);
    assert.ok(frame.distance >= 0 && frame.distance <= 1, `${name} distance in 0..1`);
    assert.ok(Number.isFinite(frame.speed) || frame.speed === 0);
  }
});

test("sampleSurfer reports wrapped heading / gaze and the pose used by the report", () => {
  let state = createSurfer();
  state = stepSurfer(state, scriptDragFrame({ dx: 0, dy: -120 }), DT, 0, null, DEFAULT_PARAMS).state;
  const sample = sampleSurfer(state, 1.5);
  assert.equal(sample.t, 1.5);
  assert.equal(sample.state, state.mode);
  assert.equal(sample.heading, wrapAngle(state.locomotion.yaw));
  assert.equal(sample.gaze, wrapAngle(state.pose.gazeYaw));
  assert.equal(sample.x, state.locomotion.x);
  assert.equal(sample.z, state.locomotion.z);
  assert.equal(sample.popUp, state.pose.popUp);
  assert.equal(sample.sit, state.pose.sit);
  assert.equal(sample.outcome, state.outcome);

  // Angles wrap: 2π is reported as 0, π as π.
  state.locomotion.yaw = Math.PI * 2;
  state.pose.gazeYaw = Math.PI;
  const wrapped = sampleSurfer(state, 2);
  assert.ok(Math.abs(wrapped.heading) < 1e-9);
  assert.ok(Math.abs(wrapped.gaze - Math.PI) < 1e-9);
});

test("waveCrestTimeAt and nextRideableWave pick the earliest wave with a rideable wall", () => {
  const field = new WaveField({ ...DEFAULT_PARAMS }, "inwave");
  const waves = field.wavesAt(0);
  const target = nextRideableWave(waves, 0);
  assert.ok(target, "a rideable wave exists");
  // The fixed opening set is guaranteed rideable: its first wave is offered.
  assert.equal(target.id, "inwave-0", "the fixed opening wave is rideable");
  assert.ok(target.breakEnd - target.arrival >= SCRIPT_CATCH.wallMin);
  assert.ok(Math.abs(waveCrestTimeAt(target, -2.5) - (target.arrival - 2.5 / waveSpeed(target))) < 1e-9);

  // Ended waves and closeouts are skipped; a later seed wave is offered later.
  const later = nextRideableWave(waves, 40);
  assert.ok(later, "a later rideable wave exists");
  assert.ok(later.id !== target.id);
  assert.ok(later.arrival >= 40 - 2);
  assert.equal(nextRideableWave(waves, 500), null, "no wave once the field is empty");

  // Short waves still exist in the schedule, but two-level sets cluster each
  // set around one baseline, so sample windows across a longer horizon than
  // the opening few sets to see a short (weak/closeout/average) set.
  const schedule = [0, 100, 200, 300, 400, 500].flatMap((t) => field.wavesAt(t));
  const closeouts = schedule.filter((w) => w.breakEnd - w.arrival < SCRIPT_CATCH.wallMin);
  assert.ok(closeouts.length > 0, "the default schedule contains short waves to skip");
  assert.equal(nextRideableWave(closeouts, 0), null);
});

// --- Runner -----------------------------------------------------------------

test("runner walks steps, exposes progress rows, and flags off steps", () => {
  const mini = {
    id: "mini",
    name: "Mini",
    description: "Synthetic runner test",
    steps: [
      {
        id: "a",
        label: "A",
        input: "idle",
        timeout: 0.3,
        expect: { state: "LINEUP", heading: 0, headingTol: 0.01, gaze: 0, gazeTol: 0.01 },
      },
      {
        id: "b",
        label: "B",
        input: SCRIPT_INPUTS.paddle,
        timeout: 0.2,
        expect: {
          state: "PADDLE",
          checks: [{ label: "deliberately false", test: () => false }],
        },
      },
      {
        id: "c",
        label: "C",
        input: "idle",
        timeout: 0.2,
        when: () => false,
        expect: { state: "SITTING" },
      },
      {
        id: "d",
        label: "D",
        input: "idle",
        timeout: 0.3,
        until: () => false,
        expect: { state: "LINEUP" },
      },
    ],
  };
  const params = { ...DEFAULT_PARAMS };
  const runner = createScriptRunner(mini);
  let state = createSurfer();
  state.locomotion.yaw = Math.PI * 2; // wraps to heading 0
  state.pose.gazeYaw = -Math.PI * 2;

  // First frame: step A is live and has no sample until it is observed.
  const before = runner.rows();
  assert.deepEqual(
    before.map((r) => [r.id, r.status]),
    [
      ["a", "running"],
      ["b", "pending"],
      ["d", "pending"],
    ],
    "conditional steps are hidden while pending",
  );
  assert.equal(runner.input().action, "idle");

  let t = 0;
  const feed = (frames, mutate) => {
    for (let i = 0; i < frames; i++) {
      mutate?.();
      const input = runner.input();
      const action = input.action;
      if (runner.running) assert.equal(typeof action, "string");
      state = stepSurfer(state, input, DT, t, null, params).state;
      t += DT;
      runner.observe(state, DT, t, params, null);
    }
  };

  feed(18); // 0.3s -> step A times out (its timeout is a plain duration)
  let rows = runner.rows();
  assert.equal(rows[0].status, "ok", "step A matched state/heading/gaze");
  assert.equal(rows[0].result.final.heading, wrapAngle(Math.PI * 2));
  assert.equal(rows[1].status, "running");
  assert.equal(rows[1].id, "b");
  assert.equal(rows[2].id, "d", "step C was skipped by when()");

  // Step B: the paddle drag puts the surfer in PADDLE (matching the state
  // expectation) while the deliberately false check still flags the step.
  feed(13); // finish B
  rows = runner.rows();
  assert.equal(rows[1].status, "off");
  assert.deepEqual(rows[1].result.flags, ["check failed: deliberately false"]);
  assert.ok(rows[2].status === "running" || rows[2].status === "pending");

  feed(40); // finish D (timeout with an unmet until adds its own flag)
  const result = runner.result();
  assert.equal(result.status, "completed");
  assert.equal(result.finished, true);
  assert.deepEqual(result.steps.map((s) => s.id), ["a", "b", "d"]);
  const d = result.steps[2];
  assert.equal(d.endedBy, "timeout");
  assert.deepEqual(d.flags, ["timed out after 0.3s before the step end condition was met"]);
  assert.equal(d.status, "off");
  assert.ok(d.expectations.includes("state must be LINEUP"));
  assert.equal(result.elapsed > 0.7 && result.elapsed < 1.2, true, `elapsed ${result.elapsed}`);
});

test("runner holds an until step live for its minimum duration (no insta-skip)", () => {
  const params = { ...DEFAULT_PARAMS };
  const mini = {
    id: "hold",
    name: "Hold",
    description: "Minimum duration guard",
    steps: [
      {
        id: "held",
        label: "Held step",
        input: "idle",
        timeout: 2,
        minDuration: 0.3,
        until: () => true,
        expect: { state: "LINEUP" },
      },
    ],
  };
  const runner = createScriptRunner(mini);
  let state = createSurfer();
  let t = 0;
  const run = (frames) => {
    for (let i = 0; i < frames; i++) {
      state = stepSurfer(state, runner.input(), DT, t, null, params).state;
      t += DT;
      runner.observe(state, DT, t, params, null);
    }
  };
  run(10); // 0.167s: condition already true, but the step stays live
  assert.equal(runner.running, true, "step stays live before minDuration");
  run(10); // 0.333s: minDuration reached, until ends the step
  const result = runner.result();
  assert.equal(result.finished, true);
  assert.equal(result.steps[0].endedBy, "until");
  assert.ok(result.steps[0].duration >= 0.3 - 1e-9, `duration ${result.steps[0].duration}`);
});

test("aborting a run marks the live step stopped and the result aborted", () => {
  const params = { ...DEFAULT_PARAMS };
  const runner = createScriptRunner();
  let state = createSurfer();
  let t = 0;
  for (let i = 0; i < 40; i++) {
    state = stepSurfer(state, runner.input(), DT, t, null, params).state;
    t += DT;
    runner.observe(state, DT, t, params, null);
  }
  assert.equal(runner.running, true);
  runner.abort();
  assert.equal(runner.running, false);
  assert.equal(runner.finished, true);
  assert.equal(runner.input().action, "idle", "aborted runner feeds idle input");
  const result = runner.result();
  assert.equal(result.status, "aborted");
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0].id, "rest");
  assert.equal(result.steps[0].endedBy, "stopped");
  assert.ok(result.steps[0].flags.some((f) => f.includes("stopped before the step completed")));
  assert.ok(result.steps[0].expectations.length > 0);
  // Aborting twice is a no-op.
  runner.abort();
  assert.equal(runner.result().steps.length, 1);
});

test("runner reads live params and the live wave field every frame", () => {
  const params = { ...DEFAULT_PARAMS };
  const wave = { id: "fake-0" };
  let liveWaves = [wave];
  const fakeField = {
    activeWavesAt: () => liveWaves,
  };
  const mini = {
    id: "live",
    name: "Live",
    description: "Reads live state",
    steps: [
      {
        id: "wait-param",
        label: "Wait for a live tune change",
        input: "idle",
        timeout: 5,
        until: (ctx) => ctx.params.nightLift > 1.2,
        expect: {
          checks: [
            {
              label: "sees the live wave field and updated params",
              test: (_tr, ctx) =>
                ctx.params.nightLift > 1.2 && ctx.waves.length === 1 && ctx.waves[0].id === "fake-0",
            },
          ],
        },
      },
    ],
  };
  const runner = createScriptRunner(mini);
  let state = createSurfer();
  let t = 0;
  const framesBefore = 10;
  for (let i = 0; i < framesBefore; i++) {
    state = stepSurfer(state, runner.input(), DT, t, null, params).state;
    t += DT;
    runner.observe(state, DT, t, params, fakeField);
  }
  assert.equal(runner.running, true, "still waiting before the tune change");
  assert.equal(runner.result().paramsStart.nightLift, DEFAULT_PARAMS.nightLift);

  // Live edits while the script runs: the param object changes in place, and
  // the field swaps to a different seed.
  params.nightLift = 1.4;
  liveWaves = [{ id: "fake-0" }, { id: "fake-1" }];
  const nextField = { activeWavesAt: () => [{ id: "fake-0" }] };
  state = stepSurfer(state, runner.input(), DT, t, null, params).state;
  t += DT;
  runner.observe(state, DT, t, params, nextField);

  const result = runner.result();
  assert.equal(result.finished, true, "step ended on the live param change");
  assert.equal(result.steps[0].endedBy, "until");
  assert.equal(result.steps[0].status, "ok");
  assert.equal(result.paramsStart.nightLift, DEFAULT_PARAMS.nightLift);
  assert.equal(result.paramsEnd.nightLift, 1.4);
});

// --- Full loop --------------------------------------------------------------

test("full loop: natural run completes every step and catches the seeded wave", () => {
  assert.equal(SCRIPTS[0], FULL_LOOP_SCRIPT);
  const { result, state } = simulate(FULL_LOOP_SCRIPT, { outcome: "natural" });
  assert.equal(result.status, "completed");
  assert.equal(result.lastOutcome, "ride");
  assert.equal(result.steps.length, 16);
  assert.deepEqual(
    result.steps.filter((s) => s.status !== "ok").map((s) => [s.id, s.flags]),
    [],
    "natural default-seed run has no flagged steps",
  );
  assert.deepEqual(
    result.steps.map((s) => s.id),
    [
      "rest",
      "paddle",
      "release",
      "sit",
      "pivot",
      "pivot-wait",
      "wait-wave",
      "lie",
      "lookback",
      "release-look",
      "catch",
      "ride-pop",
      "ride",
      "ride-down",
      "ride-end",
      "settle",
    ],
  );
  const byId = Object.fromEntries(result.steps.map((s) => [s.id, s]));
  assert.equal(byId.pivot.final.state, "TURNING");
  assert.equal(byId["pivot-wait"].final.state, "READY");
  assert.equal(byId.lie.observed.statesSeen.includes("LIE_DOWN"), true);
  assert.equal(byId.lookback.observed.maxAbsGlance >= 1.2, true);
  assert.equal(byId.lookback.observed.maxChaseAngle >= 0.45, true);
  assert.equal(byId.catch.observed.outcomeSeen, "ride");
  assert.equal(byId["ride-pop"].final.state, "RIDING");
  assert.equal(byId.ride.final.state, "RIDING");
  assert.equal(byId["ride-down"].final.state, "RIDING");
  assert.equal(byId["ride-down"].observed.maxSit, 0);
  assert.ok(byId["ride-down"].observed.maxPopUp >= 0.95, "standing through the down swipe");
  assert.ok(byId["ride-down"].final.gazePitch >= 0.65, "down swipe looks the camera down");
  assert.equal(byId["ride-end"].final.state, "LINEUP");
  assert.equal(byId.settle.final.state, "LINEUP");
  assert.equal(state.mode, "LINEUP");
  for (const step of result.steps) {
    assert.ok(Number.isFinite(step.observed.headingRange[0]));
    assert.ok(Number.isFinite(step.observed.gazeRange[1]));
    assert.ok(Number.isFinite(step.final.heading) && Number.isFinite(step.final.gaze));
    assert.ok(step.expectations.length > 0, `${step.id} lists its expectations`);
    assert.ok(step.duration > 0);
  }
  // The single fixed opening wave arrives at ~14 s of chase lead, so the
  // opening run is quick (19.97 s measured after the single-wave opening
  // fixture); the threshold still proves every step ran in real time (no
  // frame skipping).
  assert.ok(result.elapsed > 15 && result.elapsed < 45, `natural run ${result.elapsed.toFixed(1)}s`);
  assert.ok(result.paramsStart && result.paramsEnd);

  // Pacing: steps 8-13 (lie-down -> ride) must each stay on screen in real
  // time. Step 7 (wait-wave) hands over to lie, look-back, gaze release,
  // catch and pop-up without a single-frame skip.
  const tail = result.steps.slice(7, 13);
  assert.deepEqual(
    tail.map((s) => s.id),
    ["lie", "lookback", "release-look", "catch", "ride-pop", "ride"],
    "chase/catch/pop-up steps run consecutively",
  );
  for (const step of tail) {
    assert.ok(step.duration >= 0.29, `${step.id} stays visible (${step.duration.toFixed(2)}s)`);
  }
  assert.ok(byId.lie.duration >= 0.9, "lie-down holds its ~0.95s kick");
  assert.ok(byId.lie.observed.statesSeen.includes("LIE_DOWN"));
  assert.equal(byId.lookback.endedBy, "timeout");
  assert.ok(byId.lookback.duration >= 0.69, "look-back holds 0.7s in CHASE");
  assert.equal(byId.lookback.final.state, "CHASE");
  assert.equal(byId["release-look"].endedBy, "timeout");
  assert.ok(byId["release-look"].duration >= 0.29, "gaze release holds 0.3s in CHASE");
  assert.equal(byId["release-look"].final.state, "CHASE");
  assert.equal(byId.catch.endedBy, "until");
  assert.ok(byId.catch.duration >= 1.5, `catch step shows the chase and window (${byId.catch.duration.toFixed(2)}s)`);
  for (const phase of ["approach", "propulsion", "takeoff"]) {
    assert.ok(byId.catch.observed.catchPhasesSeen.includes(phase), `catch shows ${phase}`);
  }
  assert.equal(byId["ride-pop"].endedBy, "until");
  assert.ok(byId["ride-pop"].duration >= 1.0, `pop-up plays out (${byId["ride-pop"].duration.toFixed(2)}s)`);

  // Strict gaze assertions: every full-loop step checks the gaze, and the
  // look-back really looks over the shoulder before easing forward.
  for (const step of FULL_LOOP_SCRIPT.steps) {
    const hasGaze =
      step.expect?.gaze !== undefined ||
      (step.expect?.checks ?? []).some((c) => /gaze/i.test(c.label));
    assert.ok(hasGaze, `${step.id} asserts gaze`);
  }
  const off = (s) => wrapAngle(s.gaze - s.heading);
  assert.ok(off(byId.lookback.final) >= 1.5, `look-back gaze over shoulder ${off(byId.lookback.final)}`);
  assert.ok(off(byId["release-look"].final) < off(byId.lookback.final), "gaze eases forward after look-back");
  assert.ok(Math.abs(off(byId.catch.final)) <= 0.35, `catch gaze forward ${off(byId.catch.final)}`);
  assert.ok(Math.abs(off(byId["ride-pop"].final)) <= 0.25, "pop-up gaze along the board");
});

test("full-loop gaze assertions flag an off-line look-back", () => {
  const { result } = simulate(FULL_LOOP_SCRIPT, {
    outcome: "ride",
    mutateState(state, runner) {
      const live = runner.rows().find((row) => row.status === "running");
      if (live?.id !== "lookback") return;
      // Break the look-back: stare straight ahead instead of over the shoulder.
      state.pose.gazeYaw = state.locomotion.yaw;
      state.pose.glanceYaw = 0;
      state.pose.gazePitch = 0.135;
    },
  });
  const lookback = result.steps.find((s) => s.id === "lookback");
  assert.ok(lookback);
  assert.equal(lookback.status, "off", "broken look-back is flagged");
  assert.ok(
    lookback.flags.some((f) => /gaze/i.test(f)),
    `flag names the gaze failure: ${lookback.flags.join("; ")}`,
  );
});

test("full loop: forced ride outcome follows the ride branch", () => {
  const { result } = simulate(FULL_LOOP_SCRIPT, { outcome: "ride" });
  assert.equal(result.status, "completed");
  assert.equal(result.lastOutcome, "ride");
  assert.equal(result.steps.length, 16);
  assert.deepEqual(result.steps.filter((s) => s.status !== "ok").map((s) => s.id), []);
});

test("full loop: forced weak glide follows the weak branch and ends prone without a pop-up", () => {
  const { result, state } = simulate(FULL_LOOP_SCRIPT, { outcome: "weak" });
  assert.equal(result.status, "completed");
  assert.equal(result.steps.length, 13);
  assert.deepEqual(result.steps.filter((s) => s.status !== "ok").map((s) => s.id), []);
  const weak = result.steps.find((s) => s.id === "weak-glide");
  assert.ok(weak, "weak branch ran");
  assert.equal(weak.final.state, "LINEUP");
  assert.ok(weak.observed.statesSeen.includes("CHASE"));
  assert.ok(weak.observed.maxPopUp <= 0.35, `no pop-up: ${weak.observed.maxPopUp}`);
  assert.ok(
    weak.observed.outcomeSeen === "weak" || weak.observed.outcomeSeen === "wipeout",
    `weak glide resolves to weak or the gentle too-late wipeout (saw ${weak.observed.outcomeSeen})`,
  );
  assert.equal(result.lastOutcome === "weak" || result.lastOutcome === "wipeout", true);
  assert.equal(state.mode, "LINEUP");
  assert.ok(!result.steps.some((s) => s.id === "ride" || s.id === "slip-recover"));
});

test("full loop: forced foot slip follows the slip branch", () => {
  const { result, state } = simulate(FULL_LOOP_SCRIPT, { outcome: "slip" });
  assert.equal(result.status, "completed");
  assert.equal(result.lastOutcome, "slip");
  assert.equal(result.steps.length, 13);
  const slip = result.steps.find((s) => s.id === "slip-recover");
  assert.ok(slip, "slip branch ran");
  assert.equal(slip.final.state, "LINEUP");
  assert.equal(slip.observed.outcomeSeen, "slip");
  assert.ok(slip.observed.statesSeen.includes("TAKEOFF"));
  assert.ok(slip.observed.maxPopUp >= 0.4, "the slip pop-up rises part of the way");
  // Every other step must be clean. The slip-recover step is allowed to flag
  // the recovered pop-up check: today the game leaves catchPhase at "takeoff"
  // after a slip, so the viewpoint keeps rising while prone in LINEUP - the
  // harness flags exactly that, and the flag disappears once the game resets
  // the catch latch on recovery.
  const otherOff = result.steps.filter((s) => s.id !== "slip-recover" && s.status !== "ok");
  assert.deepEqual(otherOff.map((s) => [s.id, s.flags]), []);
  for (const flag of slip.flags) {
    assert.match(flag, /pop-up stays low after recovering prone/);
  }
  assert.equal(state.mode, "LINEUP");
});

test("live seed swap while waiting in READY steers the script onto the new schedule", () => {
  let swapped = false;
  let caughtFromNewField = null;
  const { result, t } = simulate(FULL_LOOP_SCRIPT, {
    outcome: "natural",
    onFrame({ t: now, state: live, setField }) {
      // Reconcile 2027-01-02 (opening-wave readability): the opening wave
      // now reaches the lineup 15 s after the open (its head breaks 1 s
      // BEFORE the open), so the whole opening sequence moved ~5 s earlier
      // and the READY window is over by 3 s. Swap while the script still
      // waits, so the swap lands mid-READY as the test intends.
      if (!swapped && now > 3.0 && live.mode === "READY") {
        swapped = true;
        setField(new WaveField({ ...DEFAULT_PARAMS }, "alpha"));
      }
      if (!caughtFromNewField && live.catch && live.catch.waveId) {
        caughtFromNewField = live.catch.waveId;
      }
    },
  });
  assert.equal(swapped, true, "the field was swapped mid-run");
  assert.equal(result.status, "completed");
  // The script re-targets from the live field every frame, so after the swap
  // it chases and catches the swapped schedule's wave (seed-prefixed id),
  // not the pre-swap "inwave" wave.
  assert.ok(caughtFromNewField && caughtFromNewField.startsWith("alpha-"),
    `caught a wave from the new seed (${caughtFromNewField})`);
  assert.ok(t < 60, `finished on the new schedule at ${t.toFixed(1)}s`);
});

// --- Report / feedback ------------------------------------------------------

test("report and feedback capture run config, live diffs, flags and step table", () => {
  let changed = false;
  const { result } = simulate(FULL_LOOP_SCRIPT, {
    outcome: "ride",
    onFrame({ t, params }) {
      if (!changed && t > 4) {
        changed = true;
        params.sunsetWarmth = 1.35;
        params.nightLift = 1.2;
        params.paddleSpeed = 1.65;
      }
    },
  });
  assert.equal(result.status, "completed");

  const meta = {
    startedAt: "2026-12-31T10:00:00.000Z",
    finishedAt: "2026-12-31T10:00:36.000Z",
    waveConfigStart: { seed: "inwave", hour: 8, outcome: "natural" },
    waveConfigEnd: { seed: "inwave", hour: 15.5, outcome: "ride" },
  };
  const report = buildScriptReport(result, meta);
  assert.equal(report.kind, "inwave-script-report");
  assert.equal(report.version, 1);
  assert.equal(report.script.id, "full-loop");
  assert.equal(report.run.status, "completed");
  assert.equal(report.run.stepsTotal, 16);
  assert.equal(report.run.stepsOk, 16);
  assert.equal(report.run.stepsOff, 0);
  assert.deepEqual(report.run.offSteps, []);
  assert.equal(report.run.lastOutcome, "ride");
  assert.equal(report.run.waveConfig.start.seed, "inwave");
  assert.equal(report.run.waveConfig.end.hour, 15.5);
  assert.deepEqual(report.run.waveConfig.changed, ["hour", "outcome"]);
  assert.deepEqual(Object.keys(report.params.changed).sort(), ["nightLift", "paddleSpeed", "sunsetWarmth"]);
  assert.deepEqual(report.params.changed.sunsetWarmth, { from: 1, to: 1.35 });
  assert.equal(report.params.end.paddleSpeed, 1.65);
  assert.equal(report.params.start.paddleSpeed, DEFAULT_PARAMS.paddleSpeed);
  for (const step of report.steps) {
    assert.equal(typeof step.observed.headingDeg, "number");
    assert.equal(typeof step.observed.gazeDeg, "number");
    assert.ok(step.observed.state);
    assert.ok(Array.isArray(step.observed.statesSeen));
    assert.ok(Array.isArray(step.observed.headingRange));
    assert.ok(Array.isArray(step.observed.gazeRange));
  }
  const lie = report.steps.find((s) => s.id === "lie");
  assert.equal(lie.observed.state, "CHASE");
  assert.ok(lie.observed.headingDeg > -180 && lie.observed.headingDeg <= 180);

  // JSON round-trips (what Copy JSON / Download produce).
  const json = JSON.stringify(report);
  const parsed = JSON.parse(json);
  assert.equal(parsed.kind, "inwave-script-report");
  assert.equal(parsed.steps.length, 16);

  const text = formatScriptFeedback(report);
  assert.match(text, /^# inwave script feedback — Full loop — PASS/);
  assert.match(text, /16\/16 steps ok · 0 flagged off · run \d+\.\ds/);
  assert.match(text, /seed "inwave" → "inwave", hour 8 → 15\.5, outcome natural → ride/);
  assert.match(text, /changed live: hour, outcome/);
  assert.match(text, /Tune settings changed live during run: .*sunsetWarmth: 1 → 1\.35/);
  assert.match(text, /Catch outcome: ride/);
  assert.match(text, /## Flagged off steps\nNone — every step matched its expectations\./);
  assert.match(text, /\| # \| Step \| Result \| State \| Heading \| Gaze \| Notes \|/);
  assert.match(text, /\| 0 \| Rest in lineup \| OK \| LINEUP \| 0° \| 0° \|/);
  assert.match(text, /\| 13 \| Swipe down — camera look only \| OK \| RIDING \|/);
  assert.match(text, /\| 15 \| Settle — idle holds still \| OK \| LINEUP \|/);
});

test("feedback lists flagged off steps with their state, heading and gaze", () => {
  const params = { ...DEFAULT_PARAMS };
  const runner = createScriptRunner();
  let state = createSurfer();
  let t = 0;
  // Play the rest step with a heading that violates it (paddle backward a bit
  // so the surfer is no longer sitting at 0 rad... actually just turn the yaw).
  for (let i = 0; i < 120 && runner.running; i++) {
    state = stepSurfer(state, runner.input(), DT, t, null, params).state;
    state.locomotion.yaw = 0.5;
    // stepSurfer resets yaw each frame; overwrite after the step for the sample.
    t += DT;
    runner.observe(state, DT, t, params, null);
    if (runner.running) runner.abort();
    break;
  }
  runner.abort();
  const result = runner.result();
  assert.equal(result.status, "aborted");
  const report = buildScriptReport(result, META);
  assert.equal(report.run.status, "aborted");
  assert.equal(report.run.offSteps.length, 1);
  const text = formatScriptFeedback(report);
  assert.match(text, /^# inwave script feedback — Full loop — ABORTED/);
  assert.match(text, /1 flagged off/);
  assert.match(text, /\| 0 \| Rest in lineup \| OFF \|/);
  assert.match(text, /## Flagged off steps\n- \[0\] Rest in lineup/);
});

test("diffParams only lists changed keys", () => {
  const start = { ...DEFAULT_PARAMS };
  const end = { ...DEFAULT_PARAMS, turnHold: 1.4, goodWaveShare: 0.5 };
  assert.deepEqual(diffParams(start, end), {
    turnHold: { from: DEFAULT_PARAMS.turnHold, to: 1.4 },
    goodWaveShare: { from: DEFAULT_PARAMS.goodWaveShare, to: 0.5 },
  });
  assert.deepEqual(diffParams(start, { ...DEFAULT_PARAMS }), {});
  assert.deepEqual(diffParams(null, end), {});
  assert.deepEqual(diffParams(start, null), {});
});

// --- Wiring (lazy, stays out of the main bundle) ----------------------------

test("script harness is lazily loaded and wired to the tune panel + live game state", async () => {
  const main = await readFile("src/main.ts", "utf8");
  const tune = await readFile("src/tune.ts", "utf8");
  assert.match(main, /import\("\.\/script-test\.ts"\)/, "script harness is dynamically imported");
  assert.doesNotMatch(
    main,
    /import\s+(?!type\b)[^\n]*from "\.\/script-test\.ts"/,
    "script harness is not value-imported into the main bundle",
  );
  assert.match(main, /setOutcomeOverride/, "wave outcome override drives forced branches");
  assert.match(main, /scriptRunner\.running/, "the frame loop checks the live runner");
  assert.match(main, /activeRunner\.observe\(surfer,/, "the runner observes the real stepSurfer state");
  assert.match(main, /activeRunner\.input\(\)/, "the runner feeds the real input path");
  assert.match(main, /new WaveField\(params, fieldSeed\)/, "seed changes rebuild the field");
  assert.match(tune, /id = "tune-script-run"/);
  assert.match(tune, /id = "tune-script-stop"/);
  assert.match(tune, /id = "tune-script-export"/);
  assert.match(tune, /buildScriptReport/);
  assert.match(tune, /formatScriptFeedback/);
  // The tune panel folds to a compact progress card during a run and
  // restores its parameter controls when the run finishes or stops.
  assert.match(tune, /id = "tune-controls"/);
  assert.match(tune, /dataset\.collapsed = collapsed \? "true" : "false"/);
  assert.match(tune, /setCollapsedForRun\(true\)/);
  assert.match(tune, /setCollapsedForRun\(false\)/);
});