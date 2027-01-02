import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS, DEFAULT_BOARD_PROFILE, waveConditionFromWave } from "../src/params.ts";
import { buildDragFrame, idleFrame, referenceDistance } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { RIDE, createRideState, stepRide } from "../src/riding.ts";
import { wrapAngle } from "../src/state-machine.ts";
import { createWave, sampleWave, waveCrestZ, waveSpeed } from "../src/wave.ts";
import { STEERING, alignmentRate } from "../src/steering.ts";

// Owner steering model (Wyatt, AGENTS.md 2027-01-01 16:12 — "Steering
// model", superseding the sustained-gaze turn):
//
//   A standing swipe is a LOOK, and only a look: swipe distance proportional
//   to angle, linear and smoothed, no fixed steps, no auto re-centre. The body
//   and the route align SLOWLY to that look at a rate derived from the board
//   + wave configuration. The kick-out is the only turn-driven exit and it
//   needs the ALIGNED HEADING over-turned past the exit angle AND held for
//   the grace window: a misaligned look, a brief tap and plain look movement
//   never qualify. Once confirmed the nose carries over the shoulder/back
//   and the rider lies down prone only on the calm water behind the crest,
//   then paddles back manually - no auto paddle-back, no mid-face lie-down,
//   no failure state. An ordinary carve or cutback below the exit angle never
//   lies the rider down.

const VIEW = 320;
const DT = 1 / 60;
const REF_PX = referenceDistance(VIEW);
/** A full-width swipe: one reference width of drag. */
const full = () => buildDragFrame(true, REF_PX, 0, 180, VIEW);
/** A swipe of `widths` reference widths (the look is proportional to it). */
const widths = (w) => buildDragFrame(true, w * REF_PX, 0, 180, VIEW);
const right = () => widths(1);
const left = () => widths(-1);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
const idle = () => idleFrame();

function makeWave() {
  return createWave({
    id: "kick-wave",
    seed: "kick",
    arrival: 100,
    height: 1.4,
    period: 9,
    peelAngle: 55,
    peelSpeed: 0.5,
    steepness: 0.8,
    shoulderLength: 80,
    consistency: 0.9,
    peakX: 10,
    peelDir: -1,
    quality: "good",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
  });
}

function startRide(wave) {
  const t = wave.breakStart + 1;
  const base = createSurfer();
  const state = {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: {
      ...base.locomotion,
      x: 0,
      z: waveCrestZ(wave, t) + 3.5,
      yaw: Math.PI,
      speed: waveSpeed(wave) * 1.1,
    },
    pose: { ...base.pose, gazeYaw: Math.PI, bodyYaw: Math.PI, boardYaw: Math.PI, popUp: 1, sit: 0 },
    riding: createRideState(t),
  };
  return { state, t, field: { activeWavesAt: () => [wave] } };
}

/**
 * Drive one ride. `drag` is held until a release/cancel condition fires:
 *   releaseAfter      - seconds from ride start
 *   releaseAfterHold  - seconds after the over-turn hold starts
 *   cancelAfterHold   - seconds after the over-turn hold starts, drag the
 *                       other way for `cancelFor` seconds (steering back
 *                       inside the exit angle cancels the over-turn)
 * After the ride ends the frame is idle when releaseOnExit is set.
 */
function simulate(opts = {}) {
  const {
    drag = "right",
    dragWidths = 1,
    dts = [DT],
    releaseAfter = Infinity,
    releaseAfterHold = Infinity,
    cancelAfterHold = Infinity,
    cancelFor = 0.15,
    releaseOnExit = true,
    maxT = 9,
  } = opts;
  const wave = opts.wave ?? makeWave();
  let { state, t, field } = startRide(wave);
  const initial = {
    gaze: state.pose.gazeYaw,
    body: state.pose.bodyYaw,
    yaw: state.locomotion.yaw,
  };
  const rows = [];
  const modes = new Set([state.mode]);
  let exit = null;
  let firstOverT = -1;
  let firstHoldT = -1;
  let maxOver = 0;
  let maxHold = 0;
  let maxRoute = 0;
  let graceCueMax = 0;
  let kickSeen = false;
  let elapsed = 0;
  let dtIndex = 0;
  const held = drag === "right" ? widths(dragWidths) : drag === "left" ? widths(-dragWidths) : idle();
  // Cancelling an over-turn means steering the look back inside the exit
  // angle - a mild drag back toward the press point, not a full swing to the
  // other side (that would over-turn the other way instead).
  const other = drag === "right" ? widths(-dragWidths * 0.3) : widths(dragWidths * 0.3);

  while (elapsed < maxT) {
    const dt = dts[dtIndex % dts.length];
    dtIndex++;
    const pre = state;
    let frame;
    if (pre.mode === "RIDING") {
      let useOther = false;
      if (firstHoldT >= 0 && cancelAfterHold !== Infinity) {
        const since = elapsed - firstHoldT;
        useOther = since >= cancelAfterHold && since < cancelAfterHold + cancelFor;
      }
      const released =
        elapsed >= releaseAfter ||
        (firstHoldT >= 0 && elapsed - firstHoldT >= releaseAfterHold) ||
        (firstHoldT >= 0 && cancelAfterHold !== Infinity &&
          elapsed - firstHoldT >= cancelAfterHold + cancelFor);
      frame = released ? idle() : useOther ? other : held;
    } else {
      frame = releaseOnExit ? idle() : held;
    }

    const next = stepSurfer(state, frame, dt, t, field, DEFAULT_PARAMS).state;
    const tNext = t + dt;

    if (pre.mode === "RIDING") {
      const r = pre.riding;
      if (r) {
        maxOver = Math.max(maxOver, r.overAngle);
        if (r.kickOut) kickSeen = true;
        if (r.overAngle >= RIDE.kickoutExitAngle && !r.kickOut) {
          graceCueMax = Math.max(graceCueMax, r.overturnCue);
        }
        const st = r.steering;
        if (st) {
          maxHold = Math.max(maxHold, st.overHold);
          maxRoute = Math.max(maxRoute, Math.abs(st.route));
          if (st.overHold > 0 && firstHoldT < 0) firstHoldT = elapsed + dt;
        }
      }
      if (next.mode !== "RIDING" && !exit) {
        // Re-run the ride layer on the same frame to read the exit reason.
        const sample = sampleWave(wave, pre.locomotion.x, pre.locomotion.z, t);
        const rr = stepRide(pre.riding, {
          dt,
          t,
          x: pre.locomotion.x,
          z: pre.locomotion.z,
          yaw: pre.locomotion.yaw,
          gazeYaw: Math.PI,
          steerInput: frame.active ? Math.max(-1, Math.min(1, frame.dirX * frame.distance)) : 0,
          trimInput: 0,
          wave,
          sample,
          params: DEFAULT_PARAMS,
        });
        exit = {
          t: elapsed + dt,
          cause: rr.exit,
          behind: waveCrestZ(wave, tNext) - pre.locomotion.z,
          overAngle: pre.riding.overAngle,
          overTime: pre.riding.overTime,
          kickOut: pre.riding.kickOut,
          yaw: pre.locomotion.yaw,
          z: pre.locomotion.z,
          x: pre.locomotion.x,
        };
      }
      if (next.riding && next.riding.overAngle >= RIDE.kickoutExitAngle && firstOverT < 0) {
        firstOverT = elapsed + dt;
      }
    }

    rows.push({
      t: elapsed + dt,
      dt,
      mode: next.mode,
      riding: next.riding,
      pose: next.pose,
      loco: next.locomotion,
    });
    modes.add(next.mode);
    state = next;
    t = tNext;
    elapsed += dt;
    if (exit && elapsed - exit.t > 4.6) break;
  }
  return {
    wave,
    state,
    field,
    rows,
    modes,
    exit,
    firstOverT,
    firstHoldT,
    maxOver,
    maxHold,
    maxRoute,
    graceCueMax,
    kickSeen,
    t,
    initial,
  };
}

test("exit angle is calibrated in the 110-130 degree band and a brief swipe only moves the look", () => {
  const deg = (RIDE.kickoutExitAngle * 180) / Math.PI;
  assert.ok(deg >= 110 && deg <= 130, `exit angle ${deg.toFixed(1)} deg inside 110-130`);
  assert.ok(RIDE.kickoutGrace >= 0.45 && RIDE.kickoutGrace <= 0.6, `grace ${RIDE.kickoutGrace}s ~0.5s`);
  // The owner steering model has no onset delay and no fixed step: the look
  // is proportional to the swipe from the first frame, and it can reach past
  // the exit angle (that is what makes a kick-out possible at all).
  assert.ok(STEERING.lookGain > 0, "the look is proportional to the swipe");
  assert.ok(
    STEERING.lookMax >= RIDE.kickoutExitAngle,
    `the look reaches past the exit angle (${STEERING.lookMax} >= ${RIDE.kickoutExitAngle})`,
  );

  // A brief swipe (0.3 s) moves the LOOK at once (owner 2027-01-02: look
  // response ≤ 1-2 frames at 60 Hz) and the body/route only follow at the
  // config-derived alignment rate, so nothing snaps. Measured after the
  // responsiveness change + two-stage body follower merge (60 Hz, 1-width
  // swipe): look 98.9% of target on frame 1; at 0.3 s route 0.531 rad (bound
  // 2.057*0.3 = 0.617), body 0.278 rad (lags the route, ~90% follower response
  // 0.33 s for a 0.3 rad route, 0.45 s for 0.6 rad), board 0.000/0.132 rad
  // (right stays on the automatic takeoff line; left fades it) — both gentle
  // and far behind the 2.4 rad look.
  const wave = makeWave();
  const bound = alignmentRate(DEFAULT_BOARD_PROFILE, waveConditionFromWave(wave));
  let boardOffMax = 0;
  let bodyOffMax = 0;
  for (const frame of [right(), left()]) {
    const a = startRide(wave);
    const b = startRide(wave);
    let s = a.state;
    let twin = b.state;
    let t = a.t;
    let tTwin = b.t;
    let firstLook = 0;
    for (let i = 0; i < 18; i++) {
      s = stepSurfer(s, frame, DT, t, a.field, DEFAULT_PARAMS).state;
      twin = stepSurfer(twin, idle(), DT, tTwin, b.field, DEFAULT_PARAMS).state;
      t += DT;
      tTwin += DT;
      if (i === 0) firstLook = s.riding.steering.look;
      assert.ok(
        Math.abs(s.riding.turnOffset) <= bound * 0.3 + 1e-6,
        `the route only follows at the alignment rate (${s.riding.turnOffset})`,
      );
      // The line label follows the ROUTE, never the look directly.
      const expectedLine =
        Math.abs(s.riding.turnOffset) <= 0.3
          ? "shore"
          : frame.dirX > 0
            ? "shoulder"
            : "cutback";
      assert.equal(s.riding.line, expectedLine, "the line label follows the route");
    }
    const st = s.riding.steering;
    assert.ok(
      Math.abs(firstLook) >= 0.9 * Math.abs(st.lookTarget) &&
        Math.abs(firstLook) > 0.2,
      `the look answered the swipe on the first frame (${firstLook.toFixed(3)} of ${st.lookTarget.toFixed(3)})`,
    );
    assert.ok(
      Math.abs(st.look - st.lookTarget) < 0.02,
      `the look settled on the swipe-proportional target (${st.look.toFixed(3)} vs ${st.lookTarget.toFixed(3)})`,
    );
    const boardOff = Math.abs(wrapAngle(s.locomotion.yaw - twin.locomotion.yaw));
    const bodyOff = Math.abs(wrapAngle(s.pose.bodyYaw - twin.pose.bodyYaw));
    boardOffMax = Math.max(boardOffMax, boardOff);
    bodyOffMax = Math.max(bodyOffMax, bodyOff);
    assert.ok(
      boardOff <= bound * 0.3 + 1e-6,
      `the board follows the route no faster than the alignment bound (${boardOff.toFixed(4)})`,
    );
    // The body is never rotated by the swipe itself: it only tracks the route
    // at the alignment rate and never outruns it.
    assert.ok(
      bodyOff <= bound * 0.3 + 1e-6,
      `a brief swipe leaves the body inside the alignment-rate bound (${bodyOff.toFixed(4)})`,
    );
    assert.ok(
      bodyOff <= Math.abs(s.riding.turnOffset) + 1e-6,
      `the body follows the route, never outrunning it (body ${bodyOff.toFixed(4)} <= route ${Math.abs(s.riding.turnOffset).toFixed(4)})`,
    );
    assert.ok(
      bodyOff < Math.abs(st.look),
      `the body follows the route at the alignment rate (${bodyOff.toFixed(3)} rad vs look ${st.look.toFixed(3)})`,
    );
    assert.equal(s.riding.kickOut, null, "a brief swipe never kicks out");
  }
  // Measured over the 0.3 s one-width swipe: board ≤ 0.132 rad (the cutback
  // side fades the takeoff line so the target moves, the board follows by
  // inertia at its bounded rate), body 0.278 rad. Both are small, bounded by
  // the alignment rate (body <= 2.057 * 0.3 = 0.617 and <= the route 0.531)
  // and far behind the 2.4 rad look.
  assert.ok(boardOffMax < 0.2, `board moves only gently over a brief swipe (${boardOffMax.toFixed(4)})`);
  assert.ok(
    bodyOffMax <= bound * 0.3 + 1e-6,
    `body stays inside the alignment-rate bound (${bodyOffMax.toFixed(4)} <= ${(bound * 0.3).toFixed(4)})`,
  );
  assert.ok(bodyOffMax > 0.05 && bodyOffMax < 0.3, `body leads the board gently (${bodyOffMax.toFixed(3)} rad)`);
});

test("below the exit angle a carve or cutback never starts a kick-out and never lies down", () => {
  // A look that stays inside the exit angle (half a reference width = 1.2 rad
  // = 68.8 deg off the shore line) can never start a kick-out, however long
  // it is held. With the faster alignment the board reaches that heading in
  // ~0.7 s and the wave eventually passes it under (baseline: the same gentle
  // lost-face at 6.68 s; now at ~4.5 s because the carve is reached sooner).
  // The safety property is that no turn-driven kick-out ever confirms: the
  // hold timer stays 0, no kick-out is ever seen, and any ending is the
  // ordinary gentle wave/face hand-over, never a kick-out lie-down.
  const rightCarve = simulate({ drag: "right", dragWidths: 0.5, maxT: 5 });
  assert.ok(rightCarve.maxRoute < RIDE.kickoutExitAngle, `max route ${rightCarve.maxRoute}`);
  assert.equal(rightCarve.maxHold, 0, "the over-turn hold never started");
  assert.equal(rightCarve.kickSeen, false, "no kick-out below the exit angle");
  if (rightCarve.exit) {
    assert.notEqual(rightCarve.exit.cause, "kick-out", "never a turn-driven exit below the exit angle");
    assert.ok(
      ["lost-face", "whitewater-end", "wave-done"].includes(rightCarve.exit.cause),
      `gentle wave ending only (${rightCarve.exit.cause})`,
    );
    assert.ok(rightCarve.exit.t > 3, `the carve developed before the wave ended (${rightCarve.exit.t.toFixed(2)} s)`);
  }
  for (const bad of ["SITTING", "TURNING", "READY", "LIE_DOWN", "CHASE"]) {
    assert.equal(rightCarve.modes.has(bad), false, `carve never enters ${bad}`);
  }

  // Left (toward the whitewater) is a cutback first, not an exit.
  const cutback = simulate({ drag: "left", dragWidths: 0.5, maxT: 5 });
  assert.ok(
    cutback.rows.some((r) => r.riding?.line === "cutback"),
    "left hold first carves as a cutback toward the breaking front",
  );
  assert.ok(cutback.maxRoute < RIDE.kickoutExitAngle, `max route ${cutback.maxRoute}`);
  assert.equal(cutback.maxHold, 0, "the over-turn hold never started");
  assert.equal(cutback.kickSeen, false, "a cutback below the exit angle never starts a kick-out");
  if (cutback.exit) {
    assert.notEqual(cutback.exit.cause, "kick-out", "a cutback below the exit angle is never a kick-out");
  }
  for (const bad of ["SITTING", "TURNING", "READY", "LIE_DOWN", "CHASE"]) {
    assert.equal(cutback.modes.has(bad), false, `cutback never enters ${bad}`);
  }
});

test("steering back inside the exit angle cancels the kick-out and the rider keeps riding", () => {
  // The over-turn starts when the ALIGNED heading passes the exit angle.
  // Steering the look back inside the exit angle before the grace window
  // elapses cancels it and the rider keeps riding.
  const cancelled = simulate({ drag: "right", cancelAfterHold: 0.0, cancelFor: 0.2, maxT: 9 });
  assert.ok(cancelled.firstHoldT > 0, "the over-turn hold started");
  assert.ok(
    cancelled.maxHold < RIDE.kickoutGrace,
    `the cancelled hold stayed inside the grace (${cancelled.maxHold.toFixed(3)} s)`,
  );
  assert.equal(cancelled.kickSeen, false, "steering back inside the grace never confirms a kick-out");
  assert.equal(cancelled.exit, null, "no exit at all - the ride continues");
  assert.equal(cancelled.state.mode, "RIDING", "still up and riding after the cancel");
  // Every frame after the cancel stays RIDING for at least a second, and the
  // ride is still alive and back on the face well beyond the lost-face grace.
  const cancelT = cancelled.firstHoldT;
  const after = cancelled.rows.filter((r) => r.t >= cancelT && r.t <= cancelT + 1.0);
  assert.ok(after.length > 20 && after.every((r) => r.mode === "RIDING"), "riding continues after the cancel");
  const extended = cancelled.rows.filter((r) => r.t >= cancelT + 2.0);
  assert.ok(extended.length > 60 && extended.every((r) => r.mode === "RIDING"), "still riding >2 s after cancelling");
  // The cancelled over-turn unwinds: the heading comes back inside the exit
  // angle and realigns with the look (the alignment rate is slow, so the
  // rider is never dropped either).
  const last = cancelled.rows[cancelled.rows.length - 1];
  assert.ok(
    Math.abs(last.riding.steering.route) < RIDE.kickoutExitAngle,
    `the heading came back inside the exit angle (${last.riding.steering.route.toFixed(3)})`,
  );
  assert.ok(
    last.riding.steering.alignError <= STEERING.alignTolerance + 1e-9,
    `the heading realigned with the look (${last.riding.steering.alignError.toFixed(3)} rad)`,
  );
  assert.ok(
    Math.abs(last.riding.steering.route) < Math.abs(cancelled.maxRoute) * 0.5,
    `the route unwound off the over-turn (${last.riding.steering.route.toFixed(3)} of ${cancelled.maxRoute.toFixed(3)})`,
  );
  for (const bad of ["SITTING", "TURNING", "READY", "LIE_DOWN", "CHASE", "PADDLE"]) {
    assert.equal(cancelled.modes.has(bad), false, `the cancelled over-turn never enters ${bad}`);
  }
});

test("a cancel inside the grace saves the ride for every cancel timing, and a late one does not", () => {
  for (const delay of [0, 0.1, 0.2, 0.3, 0.45]) {
    const sim = simulate({ drag: "right", cancelAfterHold: delay, cancelFor: 0.2, maxT: 9 });
    const cancelT = sim.firstHoldT + delay;
    const extended = sim.rows.filter((r) => r.t >= cancelT + 2.0);
    assert.ok(extended.length > 60, `delay ${delay}s: observation window >2 s`);
    assert.ok(extended.every((r) => r.mode === "RIDING"), `delay ${delay}s: still RIDING >2 s after the cancel`);
    assert.equal(sim.kickSeen, false, `delay ${delay}s: no kick-out confirmed`);
    assert.equal(sim.exit, null, `delay ${delay}s: no exit after the cancelled over-turn`);
    assert.equal(sim.state.mode, "RIDING", `delay ${delay}s: still riding`);
    const last = sim.rows[sim.rows.length - 1];
    assert.ok(
      Math.abs(last.riding.steering.route) < RIDE.kickoutExitAngle,
      `delay ${delay}s: the heading came back inside the exit angle (${last.riding.steering.route.toFixed(3)})`,
    );
    // The heading converges back to the look again (the alignment rate is
    // slow, so it is still closing the gap at the end of the window).
    const tail = sim.rows.filter((r) => r.riding && r.t >= last.t - 1.5);
    const errNow = tail[tail.length - 1].riding.steering.alignError;
    const errBefore = tail[0].riding.steering.alignError;
    assert.ok(
      errNow <= STEERING.alignTolerance + 1e-9 || errNow < errBefore,
      `delay ${delay}s: the heading converges back to the look (${errBefore.toFixed(3)} -> ${errNow.toFixed(3)})`,
    );
  }
  // A cancel that lands after the grace window is too late: the kick-out is
  // already confirmed, so the ride ends the same way a sustained over-turn
  // does.
  const late = simulate({ drag: "right", cancelAfterHold: 0.6, cancelFor: 0.2, maxT: 9 });
  assert.ok(late.kickSeen, "a cancel after the grace window no longer saves the ride");
  assert.ok(late.exit, "the over-turn ended the ride");
  assert.equal(late.exit.cause, "kick-out", "exit reason is the over-turn kick-out");
});

for (const drag of ["right", "left"]) {
  test(`sustained over-turn (${drag}): cues in the grace, nose over the back, lies down on calm water`, () => {
    const sim = simulate({ drag, maxT: 12 });
    assert.ok(sim.exit, "the sustained over-turn ends the ride");
    assert.equal(sim.exit.cause, "kick-out", "exit reason is the over-turn kick-out");
    assert.ok(sim.exit.overAngle >= RIDE.kickoutExitAngle, "the nose was past the exit angle");
    assert.ok(sim.exit.kickOut !== null, "confirmed by the grace timer (not a single-frame snap)");
    assert.ok(sim.exit.overTime >= RIDE.kickoutGrace - 1e-6, `grace elapsed ${sim.exit.overTime}`);
    assert.ok(
      sim.exit.behind >= RIDE.kickoutBehind * 0.9,
      `lies down on the back, not mid-face (${sim.exit.behind.toFixed(2)} m behind the crest)`,
    );
    assert.ok(
      sim.graceCueMax > 0.4,
      `the readable cue built before confirmation (${sim.graceCueMax.toFixed(2)})`,
    );
    assert.ok(sim.kickSeen, "the kick-out state was active");
    // No prone/sit/auto states mid-maneuver.
    for (const bad of ["SITTING", "TURNING", "READY", "LIE_DOWN", "CHASE"]) {
      assert.equal(sim.modes.has(bad), false, `kick-out never enters ${bad}: ${[...sim.modes]}`);
    }
    assert.ok(sim.modes.has("PADDLE"), "hands over to prone");
    // After the exit the rider lies down smoothly: pop-up falls monotonically
    // and sits at zero, never sitting back up.
    const after = sim.rows.filter((r) => r.t >= sim.exit.t);
    let prevPop = 1;
    let maxDrop = 0;
    for (const r of after) {
      assert.equal(r.pose.sit, 0, "prone on the back, never sitting up");
      assert.ok(r.pose.popUp <= prevPop + 1e-12, "pop-up falls smoothly to prone");
      maxDrop = Math.max(maxDrop, prevPop - r.pose.popUp);
      prevPop = r.pose.popUp;
    }
    assert.ok(maxDrop < 0.02, `no single-frame lie-down snap (max drop ${maxDrop})`);
    assert.ok(prevPop < 0.05, `settled prone (popUp ${prevPop})`);
    assert.equal(sim.state.paddleBack?.active ?? false, false, "no automatic paddle-back");
    assert.equal(sim.state.pose.pivot, 0);
  });
}

test("after the kick-out the prone rider stays put until the player paddles back manually", () => {
  const sim = simulate({ drag: "right", maxT: 12 });
  assert.ok(sim.exit && sim.exit.cause === "kick-out");
  let state = sim.state;
  let t = sim.t;
  // Let the prone board coast down by inertia (no automatic paddling).
  for (let i = 0; i < 60 * 30 && state.locomotion.speed > 0; i++) {
    state = stepSurfer(state, idle(), DT, t, sim.field, DEFAULT_PARAMS).state;
    t += DT;
  }
  assert.ok(state.pose.popUp < 0.05, `settled prone (popUp ${state.pose.popUp})`);
  assert.equal(state.locomotion.speed, 0, "coasted down to rest");
  assert.equal(state.paddleBack?.active ?? false, false, "no automatic paddle-back");
  assert.ok(["LINEUP", "PADDLE"].includes(state.mode), `prone rest (${state.mode})`);

  // Idle: no auto return, no drift, no mode change into turn/chase.
  const x0 = state.locomotion.x;
  const z0 = state.locomotion.z;
  const idleModes = new Set();
  for (let i = 0; i < 300; i++) {
    state = stepSurfer(state, idle(), DT, t, sim.field, DEFAULT_PARAMS).state;
    t += DT;
    idleModes.add(state.mode);
  }
  for (const bad of ["SITTING", "TURNING", "READY", "LIE_DOWN", "CHASE", "RIDING"]) {
    assert.equal(idleModes.has(bad), false, `idle after the kick-out never enters ${bad}`);
  }
  assert.ok(["LINEUP", "PADDLE"].includes(state.mode), `still prone (${state.mode})`);
  assert.ok(
    Math.hypot(state.locomotion.x - x0, state.locomotion.z - z0) < 0.05,
    "no automatic paddling - the rider rests where they kicked out",
  );
  assert.equal(state.paddleBack?.active ?? false, false, "no automatic paddle-back");

  // Manual paddle: a forward drag strokes the prone surfer away. The arm-first
  // chain (2027-01-02) puts a transport delay + low-pass integrator between the
  // stroke and the board, so allow 3 s for the same > 0.8 m displacement.
  const px = state.locomotion.x;
  const pz = state.locomotion.z;
  for (let i = 0; i < 180; i++) {
    state = stepSurfer(state, up(), DT, t, sim.field, DEFAULT_PARAMS).state;
    t += DT;
  }
  assert.ok(
    Math.hypot(state.locomotion.x - px, state.locomotion.z - pz) > 0.8,
    "an up drag paddles the prone surfer manually",
  );
  assert.ok(state.mode === "PADDLE" || state.mode === "LINEUP", `manual paddle stays prone (${state.mode})`);
});

test("kick-out timing is cadence-independent, smooth, and gaze leads body leads board", () => {
  const runs = {
    "30hz": simulate({ drag: "right", maxT: 6, dts: [1 / 30] }),
    "60hz": simulate({ drag: "right", maxT: 6, dts: [1 / 60] }),
    "120hz": simulate({ drag: "right", maxT: 6, dts: [1 / 120] }),
    variable: simulate({
      drag: "right",
      maxT: 6,
      dts: [1 / 144, 1 / 60, 1 / 30, 1 / 75, 1 / 50, 1 / 120],
    }),
  };
  const base = runs["60hz"];
  assert.ok(base.exit && base.exit.cause === "kick-out");
  // The alignment rate comes from the board + wave configuration, never from
  // a hard constant: the route may never move faster than that.
  const bound = alignmentRate(DEFAULT_BOARD_PROFILE, waveConditionFromWave(makeWave()));
  for (const [name, sim] of Object.entries(runs)) {
    assert.ok(sim.exit && sim.exit.cause === "kick-out", `${name}: kick-out exit`);
    assert.ok(
      Math.abs(sim.exit.t - base.exit.t) < 0.2,
      `${name}: exit time ${sim.exit.t.toFixed(3)} vs ${base.exit.t.toFixed(3)}`,
    );
    assert.ok(
      Math.abs(sim.firstHoldT - base.firstHoldT) < 0.15,
      `${name}: over-turn start ${sim.firstHoldT.toFixed(3)} vs ${base.firstHoldT.toFixed(3)}`,
    );
    let maxBoardRate = 0;
    let maxBodyRate = 0;
    let maxCueRate = 0;
    let prev = null;
    for (const r of sim.rows) {
      if (prev && prev.riding && r.riding) {
        // The route is the alignment command: it may only ever move at the
        // config-derived rate, so no swipe and no frame spike can snap it.
        const dTurn = Math.abs(r.riding.turnOffset - prev.riding.turnOffset);
        assert.ok(
          dTurn <= bound * r.dt + 1e-6,
          `${name}: the route aligns at the config rate (${dTurn} over ${r.dt})`,
        );
        maxBoardRate = Math.max(maxBoardRate, Math.abs(wrapAngle(r.loco.yaw - prev.loco.yaw)) / r.dt);
        maxBodyRate = Math.max(maxBodyRate, Math.abs(wrapAngle(r.pose.bodyYaw - prev.pose.bodyYaw)) / r.dt);
        maxCueRate = Math.max(maxCueRate, Math.abs(r.riding.overturnCue - prev.riding.overturnCue) / r.dt);
      }
      prev = r;
    }
    // The riding board's carve rate cap is turnRate * RIDE.maxYawRateScale
    // (owner 2027-01-02: 1.7 x turnRate = 2.38 rad/s pocket, zone-scaled), so
    // the faster body/route alignment can be matched without the board
    // falling behind. Measured peak 2.115 rad/s (30 Hz) inside that cap.
    assert.ok(
      maxBoardRate <= DEFAULT_PARAMS.turnRate * RIDE.maxYawRateScale + 0.06,
      `${name}: board yaw rate bounded (${maxBoardRate.toFixed(3)} rad/s <= ${(DEFAULT_PARAMS.turnRate * RIDE.maxYawRateScale).toFixed(2)})`,
    );
    assert.ok(
      maxBodyRate <= bound + 1e-6,
      `${name}: body yaw rate bounded by the alignment rate (${maxBodyRate.toFixed(3)})`,
    );
    assert.ok(maxCueRate <= 3.0, `${name}: cue rate bounded (${maxCueRate.toFixed(3)})`);
  }

  // Lag order during the alignment: the LOOK (the gaze) leads the body, the
  // body leads the board. Compare each channel's progress toward the
  // commanded alignment angle. (The faster alignment begins while the angled
  // pop-up line is still active, so the board's reference is the same faded
  // takeoff line riding.ts uses: autoOffset * max(0, 1 - |route|/takeoffAngle).)
  const sim = runs["60hz"];
  let checked = 0;
  for (const r of sim.rows) {
    if (!r.riding || r.t > sim.firstHoldT) continue;
    const turn = r.riding.turnOffset;
    if (turn < 0.5) continue;
    const elapsed = r.riding.elapsed;
    const takeoffW = 1 - (() => {
      const u = Math.max(0, Math.min(1, (elapsed - RIDE.takeoffHold) / RIDE.takeoffRelease));
      return u * u * (3 - 2 * u);
    })();
    // Right-hander (peelDir -1): takeoff offset is +angle; it fades out as
    // the route engages (never summed on top of the player's look).
    const takeoffFade = Math.max(0, 1 - Math.abs(turn) / RIDE.takeoffAngle);
    const autoYaw = wrapAngle(Math.PI + RIDE.takeoffAngle * takeoffW * takeoffFade);
    // Gaze leads the body (wrap-safe difference), body leads board (progress
    // toward the commanded alignment, board referenced to its own auto line).
    const gazeOverBody = wrapAngle(r.pose.gazeYaw - r.pose.bodyYaw);
    const bodyProgress = wrapAngle(r.pose.bodyYaw - Math.PI) / turn;
    const boardProgress = wrapAngle(r.loco.yaw - autoYaw) / turn;
    assert.ok(
      gazeOverBody >= -0.02,
      `gaze leads body at t=${r.t.toFixed(2)}: gaze-body ${gazeOverBody.toFixed(2)}`,
    );
    assert.ok(
      bodyProgress >= boardProgress - 0.02,
      `body leads board at t=${r.t.toFixed(2)}: body ${bodyProgress.toFixed(2)} board ${boardProgress.toFixed(2)}`,
    );
    checked++;
  }
  assert.ok(checked > 30, `lag order checked across the alignment (${checked} frames)`);
});
