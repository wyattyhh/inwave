import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { RIDE, createRideState, stepRide } from "../src/riding.ts";
import { wrapAngle } from "../src/state-machine.ts";
import { createWave, sampleWave, waveCrestZ, waveSpeed } from "../src/wave.ts";

// Owner supplement (Wyatt): over-turning is the only way to deliberately
// leave a ride. Hold left/right past RIDE.steerAngleMin (36 deg) (camera-only
// for the first RIDE.steerLookOnly 0.35 s), let the board nose pass RIDE.kickoutExitAngle off the ride line
// (2.0 rad = 114.6 deg, inside the 110-130 deg band) and keep holding through
// the RIDE.kickoutGrace window while the readable cue (lean + rail spray)
// builds: only then is the kick-out confirmed. Inside the grace, releasing
// or re-centring cancels and the rider keeps riding. Once confirmed the nose
// carries over the shoulder/back and the rider lies down prone only on the
// calm water behind the crest, then paddles back manually - no auto
// paddle-back, no mid-face lie-down, no failure state. An ordinary carve or
// cutback below the exit angle never lies the rider down.

const VIEW = 320;
const DT = 1 / 60;
const right = () => buildDragFrame(true, 200, 0, 180, VIEW);
const left = () => buildDragFrame(true, -200, 0, 180, VIEW);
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
 * Drive one ride. `drag` is held until a release condition fires:
 *   releaseAfter       - seconds from ride start
 *   releaseAfterCross  - seconds after the nose first passes the exit angle
 *   oppositeAfterCross - within the grace, drag the other way instead
 * After the ride ends the frame is idle when releaseOnExit is set.
 */
function simulate(opts = {}) {
  const {
    drag = "right",
    dts = [DT],
    releaseAfter = Infinity,
    releaseAfterCross = Infinity,
    oppositeAfterCross = Infinity,
    oppositeFor = 0,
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
  let maxOver = 0;
  let graceCueMax = 0;
  let kickSeen = false;
  let elapsed = 0;
  let dtIndex = 0;
  const held = drag === "right" ? right() : drag === "left" ? left() : idle();
  const other = drag === "right" ? left() : right();

  while (elapsed < maxT) {
    const dt = dts[dtIndex % dts.length];
    dtIndex++;
    const pre = state;
    let frame;
    if (pre.mode === "RIDING") {
      let useOther = false;
      if (firstOverT >= 0 && oppositeAfterCross !== Infinity) {
        const since = elapsed - firstOverT;
        useOther = since >= oppositeAfterCross && since < oppositeAfterCross + oppositeFor;
      }
      const released =
        elapsed >= releaseAfter ||
        (firstOverT >= 0 && elapsed - firstOverT >= releaseAfterCross) ||
        (firstOverT >= 0 && oppositeAfterCross + oppositeFor !== Infinity &&
          elapsed - firstOverT >= oppositeAfterCross + oppositeFor);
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
  return { wave, state, field, rows, modes, exit, firstOverT, maxOver, graceCueMax, kickSeen, t, initial };
}

test("exit angle is calibrated in the 110-130 degree band and brief looks never carve", () => {
  const deg = (RIDE.kickoutExitAngle * 180) / Math.PI;
  assert.ok(deg >= 110 && deg <= 130, `exit angle ${deg.toFixed(1)} deg inside 110-130`);
  assert.ok(RIDE.kickoutGrace >= 0.45 && RIDE.kickoutGrace <= 0.6, `grace ${RIDE.kickoutGrace}s ~0.5s`);
  assert.ok(
    RIDE.steerLookOnly >= 0.3 && RIDE.steerLookOnly <= 0.4,
    `sustained-look onset ${RIDE.steerLookOnly}s ~0.35s`,
  );
  const angleDeg = (RIDE.steerAngleMin * 180) / Math.PI;
  assert.ok(angleDeg >= 35 && angleDeg <= 40, `threshold look angle ${angleDeg.toFixed(1)} deg outside 35-40`);

  // A brief look (0.3 s < steerLookOnly 0.35 s) only moves the head glance:
  // board, line and carve untouched.
  const wave = makeWave();
  for (const frame of [right(), left()]) {
    const a = startRide(wave);
    const b = startRide(wave);
    let s = a.state;
    let twin = b.state;
    let t = a.t;
    let tTwin = b.t;
    for (let i = 0; i < 18; i++) {
      s = stepSurfer(s, frame, DT, t, a.field, DEFAULT_PARAMS).state;
      twin = stepSurfer(twin, idle(), DT, tTwin, b.field, DEFAULT_PARAMS).state;
      t += DT;
      tTwin += DT;
      assert.equal(s.riding.turnOffset, 0, "a brief look never commands a carve");
      assert.equal(s.riding.line, "shore");
    }
    assert.equal(s.locomotion.yaw, twin.locomotion.yaw, "brief look leaves the board on the auto line");
    assert.equal(s.riding.targetYaw, twin.riding.targetYaw);
    assert.equal(s.pose.bodyYaw, twin.pose.bodyYaw);
  }
});

test("below the exit angle a carve or cutback never starts a kick-out and never lies down", () => {
  // Right (shoulder side) hold shorter than the time to reach the exit angle.
  const rightCarve = simulate({ drag: "right", releaseAfter: 1.5, maxT: 5 });
  assert.equal(rightCarve.firstOverT, -1, "right carve never reaches the exit angle");
  assert.ok(rightCarve.maxOver < RIDE.kickoutExitAngle, `max over angle ${rightCarve.maxOver}`);
  assert.equal(rightCarve.kickSeen, false, "no kick-out state below the exit angle");
  assert.equal(rightCarve.exit, null, "still riding after the carve eases back");
  assert.equal(rightCarve.state.mode, "RIDING");

  // Left (toward the whitewater) is a cutback first, not an exit.
  const cutback = simulate({ drag: "left", releaseAfter: 1.25, maxT: 4 });
  assert.ok(
    cutback.rows.some((r) => r.riding?.line === "cutback"),
    "left hold first carves as a cutback toward the breaking front",
  );
  assert.equal(cutback.firstOverT, -1, "cutback never reaches the exit angle");
  assert.equal(cutback.kickSeen, false, "a cutback below the exit angle never starts a kick-out");
  assert.equal(cutback.exit, null, "still riding after the cutback");
  for (const bad of ["SITTING", "TURNING", "READY", "LIE_DOWN", "CHASE", "PADDLE"]) {
    assert.equal(cutback.modes.has(bad), false, `cutback never enters ${bad}`);
  }
});

test("re-centring inside the grace cancels the kick-out and the rider keeps riding", () => {
  // Release just after the nose passes the exit angle (inside the 0.5 s grace).
  // Observe for several seconds: a real save must also recover the face, not
  // merely delay lost-face until after the old 4.6 s cut-off.
  const cancelled = simulate({ drag: "right", releaseAfterCross: 0.2, maxT: 9 });
  assert.ok(cancelled.firstOverT > 0, "the nose did pass the exit angle");
  assert.ok(cancelled.graceCueMax > 0.15, `the readable cue had started (${cancelled.graceCueMax})`);
  assert.equal(cancelled.kickSeen, false, "releasing inside the grace never confirms a kick-out");
  assert.equal(cancelled.exit, null, "no exit at all - the ride continues");
  assert.equal(cancelled.state.mode, "RIDING", "still up and riding after the cancel");
  // Every frame after the release stays RIDING for at least a second, and the
  // ride is still alive and back on the face well beyond the lost-face grace.
  const releaseT = cancelled.firstOverT + 0.2;
  const after = cancelled.rows.filter((r) => r.t >= releaseT && r.t <= releaseT + 1.0);
  assert.ok(after.length > 20 && after.every((r) => r.mode === "RIDING"), "riding continues after re-centring");
  const extended = cancelled.rows.filter((r) => r.t >= releaseT + 2.0);
  assert.ok(extended.length > 60 && extended.every((r) => r.mode === "RIDING"), "still riding >2 s after releasing");
  const last = cancelled.rows[cancelled.rows.length - 1];
  assert.ok(last.riding.facePos > 0.15, `recovered onto the wave face (facePos ${last.riding.facePos.toFixed(2)})`);

  // Dragging the other way inside the grace cancels too.
  const reversed = simulate({ drag: "right", oppositeAfterCross: 0.1, oppositeFor: 0.15, maxT: 9 });
  assert.equal(reversed.kickSeen, false, "reversing the look inside the grace cancels");
  assert.equal(reversed.exit, null, "no kick-out after the reversal");
  assert.equal(reversed.state.mode, "RIDING");
  const tRev = reversed.firstOverT + 0.3;
  const revRows = reversed.rows.filter((r) => r.t >= tRev && r.t <= tRev + 0.8);
  assert.ok(revRows.every((r) => r.mode === "RIDING"), "riding continues after reversing");
  assert.ok(reversed.rows[reversed.rows.length - 1].riding.facePos > 0.15, "reversal recovered onto the face");
});

test("grace cancel saves the ride for every release timing in the 0-0.45 s window", () => {
  for (const delay of [0, 0.1, 0.2, 0.3, 0.45]) {
    const sim = simulate({ drag: "right", releaseAfterCross: delay, maxT: 9 });
    const releaseT = sim.firstOverT + delay;
    const extended = sim.rows.filter((r) => r.t >= releaseT + 2.0);
    assert.ok(extended.length > 60, `delay ${delay}s: observation window >2 s`);
    assert.ok(extended.every((r) => r.mode === "RIDING"), `delay ${delay}s: still RIDING >2 s after release`);
    assert.equal(sim.kickSeen, false, `delay ${delay}s: no kick-out confirmed`);
    assert.equal(sim.exit, null, `delay ${delay}s: no exit after the cancelled over-turn`);
    assert.equal(sim.state.mode, "RIDING", `delay ${delay}s: still riding`);
    const last = sim.rows[sim.rows.length - 1];
    assert.ok(last.riding.facePos > 0.15, `delay ${delay}s: back on the wave face (${last.riding.facePos.toFixed(2)})`);
  }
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

  // Manual paddle: a forward drag strokes the prone surfer away.
  const px = state.locomotion.x;
  const pz = state.locomotion.z;
  for (let i = 0; i < 120; i++) {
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
  for (const [name, sim] of Object.entries(runs)) {
    assert.ok(sim.exit && sim.exit.cause === "kick-out", `${name}: kick-out exit`);
    assert.ok(
      Math.abs(sim.exit.t - base.exit.t) < 0.2,
      `${name}: exit time ${sim.exit.t.toFixed(3)} vs ${base.exit.t.toFixed(3)}`,
    );
    assert.ok(
      Math.abs(sim.firstOverT - base.firstOverT) < 0.12,
      `${name}: threshold crossing ${sim.firstOverT.toFixed(3)} vs ${base.firstOverT.toFixed(3)}`,
    );
    let maxBoardRate = 0;
    let maxBodyRate = 0;
    let maxCueRate = 0;
    let prev = null;
    for (const r of sim.rows) {
      if (prev && prev.riding && r.riding) {
        const dTurn = Math.abs(r.riding.turnOffset - prev.riding.turnOffset);
        assert.ok(
          dTurn <= RIDE.steerSlew * r.dt + 1e-6,
          `${name}: carve command slews smoothly (${dTurn} over ${r.dt})`,
        );
        maxBoardRate = Math.max(maxBoardRate, Math.abs(wrapAngle(r.loco.yaw - prev.loco.yaw)) / r.dt);
        maxBodyRate = Math.max(maxBodyRate, Math.abs(wrapAngle(r.pose.bodyYaw - prev.pose.bodyYaw)) / r.dt);
        maxCueRate = Math.max(maxCueRate, Math.abs(r.riding.overturnCue - prev.riding.overturnCue) / r.dt);
      }
      prev = r;
    }
    assert.ok(
      maxBoardRate <= DEFAULT_PARAMS.turnRate + 0.06,
      `${name}: board yaw rate bounded (${maxBoardRate.toFixed(3)} rad/s)`,
    );
    assert.ok(maxBodyRate <= 3.0, `${name}: body yaw rate bounded (${maxBodyRate.toFixed(3)})`);
    assert.ok(maxCueRate <= 3.0, `${name}: cue rate bounded (${maxCueRate.toFixed(3)})`);
  }

  // Lag order during the carve: gaze (glance included) leads the body, the
  // body leads the board by the extra board-side lag. Compare each channel's
  // progress toward the commanded carve angle.
  const sim = runs["60hz"];
  let checked = 0;
  for (const r of sim.rows) {
    if (!r.riding || r.t < 1.15 || r.t > sim.firstOverT) continue;
    const turn = r.riding.turnOffset;
    if (turn < 0.5) continue;
    const elapsed = r.riding.elapsed;
    const takeoffW = 1 - (() => {
      const u = Math.max(0, Math.min(1, (elapsed - RIDE.takeoffHold) / RIDE.takeoffRelease));
      return u * u * (3 - 2 * u);
    })();
    // Right-hander (peelDir -1): takeoff offset is +angle.
    const autoYaw = wrapAngle(Math.PI + RIDE.takeoffAngle * takeoffW);
    // Gaze leads the body (wrap-safe difference), body leads board (progress
    // toward the commanded carve, board referenced to its own auto line).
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
  assert.ok(checked > 30, `lag order checked across the carve (${checked} frames)`);
});
