import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import {
  BOARD_PROFILES,
  createSurfer,
  recommendedTakeoffAngle,
  stepSurfer,
  setOutcomeOverride,
} from "../src/surfer.ts";
import { wrapAngle } from "../src/state-machine.ts";
import { createWave, waveCrestZ, waveStartTime } from "../src/wave.ts";
import { evaluateCatchGates, headingAlignment } from "../src/catch-window.ts";
import { GLANCE } from "../src/glance.ts";

const VIEW = 320;
const DT = 1 / 60;
const down = (dx = 0) => buildDragFrame(true, dx, 200, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
const right = () => buildDragFrame(true, 160, 0, 180, VIEW);
const left = () => buildDragFrame(true, -160, 0, 180, VIEW);
const idle = () => idleFrame();
const P = { ...DEFAULT_PARAMS };
/** Pull-back hold frames that sit up and trigger the pivot. */
const HOLD_STEPS = Math.ceil(P.turnHold / DT) + 3;

function makeWave(arrival = 20) {
  return createWave({
    id: "w",
    seed: "test",
    arrival,
    height: 1.4,
    period: 9,
    peelAngle: 55,
    peelSpeed: 0.3,
    steepness: 0.8,
    shoulderLength: 50,
    consistency: 0.9,
    peakX: 10,
    peelDir: -1,
    quality: "good",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
  });
}

function makeField(wave) {
  // Mirror the real field's visible band: the wave drops out once its crest
  // has passed well shoreward of the lineup.
  return {
    activeWavesAt: (t) =>
      t >= waveStartTime(wave) && t <= wave.endTime && waveCrestZ(wave, t) <= 30 ? [wave] : [],
  };
}

/**
 * Scripted surfer run. `plan(t, state)` returns the drag frame for the step
 * at time t; the default plan performs the full hold sequence:
 * prone idle -> pull down and hold 0.8 s (sit up + pivot trigger in one
 * continuous motion) -> pivot completes into READY -> forward swipe manually
 * starts the catch paddle -> chase -> catch -> ride -> prone lineup.
 */
function run({ trigT = 11, until = 60, dt = () => DT, params = P, wave = makeWave(), plan } = {}) {
  const field = makeField(wave);
  let state = createSurfer();
  let t = 0;
  let i = 0;
  const events = [];
  const seen = new Set();
  const mark = (k) => {
    if (!seen.has(k)) {
      seen.add(k);
      events.push({ k, t });
    }
  };
  let phase = "wait";
  let pullAt = -1;
  let chaseAt = -1;
  let maxKick = 0;
  let maxGazeTurnErr = 0;
  let ridePop = 0;
  let maxPivot = 0;
  const trace = [];
  for (; i < 60 * until; i++) {
    const step = dt(i);
    let frame = idle();
    if (plan) {
      frame = plan(t, state);
    } else {
      if (phase === "wait" && t >= trigT && state.mode === "LINEUP") {
        phase = "pull";
        if (pullAt < 0) pullAt = t;
      }
      if (phase === "pull") {
        if (state.mode === "LINEUP" || state.mode === "TURNING") {
          frame = down(0);
        } else if (state.mode === "SITTING") {
          // Keep the pull held on the sit-up beat to trigger the pivot.
          frame = state.turnDisconnected ? idle() : down(0);
        } else {
          phase = "chase";
        }
      }
      if (phase === "chase") {
        if (state.mode === "READY") frame = up();
        else if (state.mode === "LIE_DOWN" || state.mode === "CHASE") {
          if (state.mode === "CHASE" && chaseAt < 0) chaseAt = t;
          if (chaseAt >= 0 && t - chaseAt > 0.3) frame = idle();
          else frame = up();
        }
      }
    }
    const res = stepSurfer(state, frame, step, t, field, params);
    state = res.state;
    if (state.mode === "SITTING") mark("SITTING");
    if (state.mode === "TURNING") mark("TURNING");
    if (state.mode === "READY") mark("READY");
    if (state.mode === "LIE_DOWN") mark("LIE_DOWN");
    if (state.mode === "CHASE") mark("CHASE");
    if (state.mode === "TAKEOFF") mark("TAKEOFF");
    if (state.mode === "RIDING") mark("RIDING");
    if (state.mode === "PUSH_OVER") mark("PUSH_OVER");
    if (state.mode === "TURTLE_ROLL") mark("TURTLE_ROLL");
    if (state.mode === "WIPEOUT") mark("WIPEOUT");
    if (state.mode === "LINEUP" && events.length > 0) mark("LINEUP");
    maxKick = Math.max(maxKick, state.pose.kick);
    maxPivot = Math.max(maxPivot, state.pose.pivot);
    if (state.mode === "RIDING") ridePop = Math.max(ridePop, state.pose.popUp);
    // Seated pivot: gaze should stay on the incoming wave while it is in range.
    if (state.mode === "TURNING" && t > trigT + 0.3) {
      // While the board still has a way to go the head keeps the wave in view;
      // in the last half radian it comes back around toward the direction of travel.
      const remaining = Math.PI - Math.abs(wrapAngle(state.locomotion.yaw));
      const w = field.activeWavesAt(t)[0];
      if (w && remaining > 0.6) {
        const crestZ = waveCrestZ(w, t);
        const gap = state.locomotion.z - crestZ;
        if (gap > 0 && gap < 90) {
          const bearing = Math.atan2(w.peakX - state.locomotion.x, -(crestZ - state.locomotion.z));
          maxGazeTurnErr = Math.max(maxGazeTurnErr, Math.abs(wrapAngle(state.pose.gazeYaw - bearing)));
        }
      }
    }
    trace.push({ t, mode: state.mode, yaw: state.locomotion.yaw, rate: state.locomotion.yawRate, state });
    t += step;
    if (until > 0 && t > until) break;
  }
  const at = (k) => events.find((e) => e.k === k)?.t ?? -1;
  return { state, events, at, pullAt, maxKick, maxGazeTurnErr, ridePop, maxPivot, trace };
}

test("prone start: idle LINEUP holds the prone zen pose facing the sea with no drift", () => {
  const r = run({ until: 3, plan: () => idle() });
  assert.equal(r.state.mode, "LINEUP");
  assert.ok(r.state.pose.sit < 0.02, `prone pose ${r.state.pose.sit}`);
  assert.equal(r.state.locomotion.yaw, 0);
  assert.equal(r.state.locomotion.speed, 0);
  assert.ok(Math.abs(r.state.pose.gazeYaw) < 0.01);
});

test("full sequence: PRONE -> SIT (hold beat) -> PIVOT -> READY -> manual chase -> RIDING -> prone where the ride ended", () => {
  const r = run({ trigT: 9 + DT - 1e-6, until: 150 });
  const order = ["SITTING", "TURNING", "READY", "LIE_DOWN", "CHASE", "TAKEOFF", "RIDING", "LINEUP"];
  let last = -1;
  for (const k of order) {
    const t = r.at(k);
    assert.ok(t >= 0, `missing ${k} in ${r.events.map((e) => e.k).join(",")}`);
    assert.ok(t > last, `${k} out of order`);
    last = t;
  }
  // Sit-up is immediate on the down swipe; keeping the pull held still
  // triggers the pivot on the 0.8 s anticipation beat out of the same motion.
  assert.ok(r.at("SITTING") - r.pullAt <= 1.5 * DT, "sit-up executes immediately on input");
  assert.ok(r.at("TURNING") - r.pullAt >= P.turnHold - 0.05, "pivot triggers on the anticipation beat");
  assert.ok(r.at("TURNING") - r.pullAt <= P.turnHold + 0.1, "no 2.5 s seated stop before the pivot");
  // The pivot completes into READY (no lie-down, no auto chase) and waits.
  assert.ok(r.at("READY") - r.at("TURNING") > 2 && r.at("READY") - r.at("TURNING") < 4.5, "pivot duration");
  assert.ok(r.at("LIE_DOWN") > r.at("READY"), "the chase waits for the player");
  assert.ok(r.at("CHASE") - r.at("LIE_DOWN") > 0.8 && r.at("CHASE") - r.at("LIE_DOWN") < 1.1, "lie-down duration");
  // Feet kick pulses during the lie-down; the pivot lifts the nose (pose blend).
  assert.ok(r.maxKick > 0.55, `kick pulse ${r.maxKick}`);
  assert.ok(r.maxPivot > 0.5, `pivot nose-lift blend ${r.maxPivot}`);
  // Ride ends gently: the surfer stays prone exactly where the ride ended.
  // No automatic paddle-back, no anchor snap (owner 2026-12-31).
  const end = r.state;
  assert.equal(end.mode, "LINEUP");
  assert.ok(end.pose.sit < 0.15, `settles prone ${end.pose.sit}`);
  assert.ok(end.pose.popUp < 0.05, "pop-up cleared");
  assert.equal(end.locomotion.speed, 0, "idle lineup never drifts");
});

test("pivot: board rotates beneath while the gaze stays on the incoming wave", () => {
  const r = run({ trigT: 11, until: 22 });
  // Gaze error to the wave bearing stays small during the seated rotation.
  assert.ok(r.maxGazeTurnErr < 0.45, `gaze tracks wave bearing, max err ${r.maxGazeTurnErr}`);
  // Mid-turn the board is still sitting (no lie-down until the turn completes).
  const mid = r.trace.find((s) => s.mode === "TURNING" && s.state.locomotion.yaw > 1.4);
  assert.ok(mid, "mid-turn sample");
  assert.ok(mid.state.pose.sit > 0.95, "seated during the turn");
  assert.ok(Math.abs(wrapAngle(mid.state.pose.gazeYaw - 0.5)) < 0.6, `gaze looks back at the wave ${mid.state.pose.gazeYaw}`);
});

test("auto chase continues hands-free after release and catch window fires on the angled heading", () => {
  // Trigger early enough that the chase has time to build speed before the
  // wave face arrives: release at lie-down, idle.
  const r = run({ trigT: 9 + DT - 1e-6, until: 24 });
  assert.ok(r.at("CHASE") > 0, "chase started");
  const ch = r.trace.filter((s) => s.mode === "CHASE");
  assert.ok(ch.length > 30, "chase lasts");
  // Even with no input the surfer accelerates toward shore.
  const early = ch[0];
  const late = ch[Math.min(ch.length - 1, 100)];
  assert.ok(late.state.locomotion.speed > early.state.locomotion.speed + 0.4, "speed ramps up hands-free");
  assert.ok(late.state.locomotion.z > early.state.locomotion.z + 0.5, "advances toward shore");
  // Auto chase applies the funboard reef profile takeoff angle toward the
  // right-hander's wave side (15 deg, capped at 30 deg), never turning away.
  const profileAngle = recommendedTakeoffAngle(P.peelDir, P);
  assert.ok(Math.abs(profileAngle - (15 * Math.PI) / 180) < 1e-9, `profile takeoff ${profileAngle}`);
  const yawOff = wrapAngle(late.state.locomotion.yaw - Math.PI);
  assert.ok(
    Math.abs(yawOff - profileAngle) < 0.03,
    `chase heading settles on the profile takeoff angle (${yawOff.toFixed(3)} vs ${profileAngle.toFixed(3)})`,
  );
  assert.ok(Math.abs(late.state.chaseAngle - profileAngle) < 1e-9, "state carries the auto profile angle");
  assert.ok(r.at("TAKEOFF") > 0 && r.at("RIDING") > 0, "caught the wave");
  assert.ok(r.ridePop > 0.9, `standing pop-up ${r.ridePop}`);
});

test("chase swipe left/right: head look-back only, board stays on the auto profile line", () => {
  const params = { ...P };
  const maxYaw = params.glanceMaxYaw;
  const profileAngle = recommendedTakeoffAngle(params.peelDir, params);
  const profileCap = (BOARD_PROFILES.funboard.reef.maxTakeoffAngleDeg * Math.PI) / 180;
  assert.ok(Math.abs(profileAngle - (BOARD_PROFILES.funboard.reef.recommendedTakeoffAngleDeg * Math.PI) / 180) < 1e-9);
  assert.ok(Math.abs(profileAngle) <= profileCap + 1e-9, "profile recommendation stays under the 30 deg cap");
  const field = makeField(makeWave());
  // Get into CHASE with the wave still far (trigger early, no catch yet).
  const startChase = () => {
    let state = createSurfer();
    let t = 0;
    let phase = "wait";
    let dragAt = -1;
    let out = null;
    for (let i = 0; i < 60 * 34 && !out; i++) {
      let frame = idle();
      if (phase === "wait" && t >= 7) phase = "pull";
      if (phase === "pull") {
        if (state.mode === "LINEUP" || state.mode === "TURNING") frame = down(0);
        else if (state.mode === "SITTING") frame = state.turnDisconnected ? idle() : down(0);
        else phase = "chase";
      }
      if (phase === "chase") {
        if (state.mode === "READY") frame = up();
        else if (state.mode === "CHASE") {
          if (dragAt < 0) dragAt = t;
          const u = t - dragAt;
          if (u >= 0.2 && u < 1.4) frame = right();
          else if (u >= 1.4) {
            out = { state, t };
            break;
          }
        } else frame = up();
      }
      state = stepSurfer(state, frame, DT, t, field, params).state;
      t += DT;
    }
    return { state: out.state, t: out.t };
  };
  const r = startChase();
  assert.equal(r.state.mode, "CHASE");
  // Right swipe: board line stays on the automatic profile angle (not manual).
  assert.ok(Math.abs(r.state.chaseAngle - profileAngle) < 1e-6, `chaseAngle ${r.state.chaseAngle}`);
  const boardAngle = wrapAngle(r.state.locomotion.yaw - Math.PI);
  const gazeAngle = wrapAngle(r.state.pose.gazeYaw - Math.PI);
  assert.ok(Math.abs(boardAngle - profileAngle) < 0.05, `board stays on profile line ${boardAngle}`);
  assert.ok(gazeAngle > boardAngle + 0.3, `gaze ${gazeAngle} leads the board ${boardAngle}`);
  // Head glance is relative to the board line and capped at glanceMaxYaw.
  const glanceRel = wrapAngle(r.state.pose.gazeYaw - r.state.locomotion.yaw);
  assert.ok(glanceRel > 0 && glanceRel <= maxYaw + 0.35, `gaze looks back over the shoulder ${glanceRel}`);
  // Board angle + capped glance looks almost straight back over the shoulder.
  assert.ok(gazeAngle > 2.2 && gazeAngle < Math.PI, `looks back over the right shoulder ${gazeAngle}`);
  // Release: board keeps the profile line, gaze eases back toward it.
  {
    let state = r.state;
    let t = r.t;
    const gazeStart = Math.abs(wrapAngle(state.pose.gazeYaw - state.locomotion.yaw));
    for (let i = 0; i < 36; i++) {
      state = stepSurfer(state, idle(), DT, t, field, params).state;
      t += DT;
    }
    const keptAngle = wrapAngle(state.locomotion.yaw - Math.PI);
    assert.equal(state.mode, "CHASE");
    assert.ok(Math.abs(state.chaseAngle - profileAngle) < 1e-6, "profile angle kept after release");
    assert.ok(Math.abs(keptAngle - profileAngle) < 0.05, `board keeps profile line ${keptAngle}`);
    const gazeGap = Math.abs(wrapAngle(state.pose.gazeYaw - state.locomotion.yaw));
    assert.ok(gazeGap < gazeStart - 0.3, `gaze eases back toward the board line ${gazeGap} < ${gazeStart}`);
    // Opposite (left) swipe only looks back over the left shoulder: the board
    // heading and profile angle are untouched (no reversal, no turn).
    const beforeYaw = state.locomotion.yaw;
    const beforeGlance = state.pose.glanceYaw;
    let t2 = t;
    let rev = state;
    for (let i = 0; i < 126; i++) {
      rev = stepSurfer(rev, left(), DT, t2, field, params).state;
      t2 += DT;
    }
    assert.equal(rev.mode, "CHASE");
    assert.ok(Math.abs(rev.chaseAngle - profileAngle) < 1e-6, `swipe left does not change angle ${rev.chaseAngle}`);
    assert.ok(
      Math.abs(wrapAngle(rev.locomotion.yaw - beforeYaw)) < 0.02,
      `board heading stays put on left look-back (${wrapAngle(rev.locomotion.yaw - beforeYaw).toFixed(4)} rad)`,
    );
    assert.ok(wrapAngle(rev.pose.gazeYaw - Math.PI) < wrapAngle(rev.locomotion.yaw - Math.PI) - 0.2,
      "gaze looks back over the left shoulder");
    assert.ok(rev.pose.glanceYaw < beforeGlance - 0.5, "head glance flips side with the swipe");
    // Body follows the board, never the glance.
    assert.ok(
      Math.abs(wrapAngle(rev.pose.bodyYaw - rev.locomotion.yaw)) < 0.05,
      "body stays aligned with the board line, not the glance",
    );
  }
});

test("chase left/right look-back: swipe catches on the automatic profile line for both directions", () => {
  const expected = recommendedTakeoffAngle(P.peelDir, P);
  for (const [name, drag] of [["right", right], ["left", left]]) {
    let state = createSurfer();
    let t = 0;
    let phase = "wait";
    let caught = false;
    let angleAtTakeoff = 0;
    let lastChaseAngle = 0;
    let pop = 0;
    const field = makeField(makeWave());
    for (let i = 0; i < 60 * 25; i++) {
      let frame = idle();
      if (phase === "wait" && t >= 13.7) phase = "turn";
      if (phase === "turn") {
        if (state.mode === "LINEUP" || state.mode === "TURNING") frame = down(0);
        else if (state.mode === "SITTING") frame = state.turnDisconnected ? idle() : down(0);
        else phase = "chase";
      }
      if (phase === "chase") {
        if (state.mode === "READY") frame = up();
        else if (state.mode === "LIE_DOWN" || state.mode === "CHASE") frame = drag();
      }
      if (state.mode === "LIE_DOWN" || state.mode === "CHASE") lastChaseAngle = state.chaseAngle;
      const res = stepSurfer(state, frame, DT, t, field, P);
      state = res.state;
      if (state.mode === "TAKEOFF" && !caught) {
        caught = true;
        // Takeoff clears the committed angle; read the line the surfer caught on.
        angleAtTakeoff = lastChaseAngle;
      }
      if (state.mode === "RIDING") pop = Math.max(pop, state.pose.popUp);
      t += DT;
      if (state.mode === "RIDING" && pop > 0.9) break;
    }
    assert.ok(caught, `${name}: caught the wave`);
    assert.ok(
      Math.abs(angleAtTakeoff - expected) < 1e-6,
      `${name}: board stayed on the auto profile line at takeoff ${angleAtTakeoff}`,
    );
    assert.ok(angleAtTakeoff > 0, `${name}: right-hander takeoff angles right`);
    assert.ok(pop > 0.9, `${name}: standing pop-up`);
  }
});

test("catch window evaluates the angled heading: gate opens within the cap and closes beyond it", () => {
  const wave = makeWave();
  const sample = { face: 0.8, foam: 0.05, broken: 0.1 };
  const player = (yaw) => ({ x: 0, z: 0, yaw, speed: 3 });
  const straight = evaluateCatchGates(player(Math.PI), wave, sample, P);
  const angled = evaluateCatchGates(player(Math.PI + P.chaseAngleMax), wave, sample, P);
  const tooAngled = evaluateCatchGates(player(Math.PI + 1.5), wave, sample, P);
  assert.ok(straight.heading && straight.faceZone && straight.speed, "straight gates pass");
  assert.ok(angled.heading, `angled heading inside the cap passes (${P.chaseAngleMax} rad)`);
  assert.ok(angled.headingMargin < straight.headingMargin, "angled heading has less margin");
  assert.ok(!tooAngled.heading, "beyond the heading tolerance the gate closes");
  assert.ok(headingAlignment(Math.PI) > 0.999);
  assert.ok(headingAlignment(Math.PI + P.chaseAngleMax) < headingAlignment(Math.PI));
});

test("abort: pulling down during the chase turns back seaward and returns to sitting", () => {
  let state = createSurfer();
  let t = 0;
  let phase = "wait";
  let chaseAt = -1;
  let abortAt = -1;
  let turnBackSeen = false;
  let turnBackYaw = 0;
  let maxSitAfter = 0;
  const field = makeField(makeWave());
  for (let i = 0; i < 60 * 45; i++) {
    let frame = idle();
    if (phase === "wait" && t >= 7) phase = "pull";
    if (phase === "pull") {
      if (state.mode === "LINEUP" || state.mode === "TURNING") frame = down(0);
      else if (state.mode === "SITTING") frame = state.turnDisconnected ? idle() : down(0);
      else phase = "chase";
    }
    if (phase === "chase") {
      if (state.mode === "READY") frame = up();
      else if (state.mode === "LIE_DOWN") frame = up();
      else if (state.mode === "CHASE") {
        if (chaseAt < 0) chaseAt = t;
        if (t - chaseAt > 0.8 && abortAt < 0) abortAt = t;
        frame = abortAt >= 0 ? down(0) : idle();
      }
    }
    // Keep the fresh pull-down held through the turn-back.
    if (turnBackSeen && (state.mode === "TURNING" || state.mode === "LIE_DOWN" || state.mode === "CHASE")) {
      frame = down(0);
    }
    state = stepSurfer(state, frame, DT, t, field, P).state;
    if (state.mode === "TURNING" && state.turnBack) {
      if (!turnBackSeen) turnBackYaw = state.locomotion.yaw;
      turnBackSeen = true;
    }
    if (turnBackSeen && state.mode === "SITTING") {
      maxSitAfter = Math.max(maxSitAfter, state.pose.sit);
      if (state.pose.sit > 0.97 && state.locomotion.speed < 0.05) break;
    }
    t += DT;
  }
  assert.ok(chaseAt > 0, "chase reached");
  assert.ok(abortAt > 0, "abort pulled");
  assert.ok(turnBackSeen, "abort turns back toward the sea");
  assert.ok(Math.abs(wrapAngle(turnBackYaw - Math.PI)) < 0.6, `turn-back starts from the shore line ${turnBackYaw}`);
  assert.equal(state.mode, "SITTING");
  assert.ok(maxSitAfter > 0.97, `sits back up ${maxSitAfter}`);
  assert.ok(Math.abs(wrapAngle(state.locomotion.yaw)) < 0.05, `facing the sea again ${state.locomotion.yaw}`);
});

test("too early: chase times out, eases off prone exactly where it stands", () => {
  const r = run({ trigT: 2, until: 45 });
  assert.ok(r.at("CHASE") > 0, "chase started early");
  assert.ok(r.at("TAKEOFF") < 0, "no catch when far too early");
  assert.ok(r.at("paddleBack") < 0, "no automatic paddle-back (owner 2026-12-31)");
  // The chase clock starts when the surfer commits to the lie-down/kick.
  assert.ok(
    r.at("LINEUP") - r.at("LIE_DOWN") >= P.chaseMaxTime - 0.05,
    "waited chaseMaxTime before easing off",
  );
  // Outcome stages: the attempt reads as too-early; the surfer stays prone
  // where the chase ended (no anchor snap) and idles without drift.
  assert.equal(r.state.outcome, "too-early");
  assert.equal(r.state.mode, "LINEUP");
  assert.ok(r.state.pose.sit < 0.15, `stays prone ${r.state.pose.sit}`);
  assert.equal(r.state.locomotion.speed, 0);
});

test("too late: gentle wipeout (no penalty), then prone where the water left them", () => {
  // Force the sampled outcome to a weak glide so the whitewater reliably
  // reaches the surfer mid-chase: a gentle wipeout, no penalty, no auto
  // return - exactly the too-late stage of the owner's outcome list.
  setOutcomeOverride(() => "weak");
  const r = run({ trigT: 12, until: 40 });
  setOutcomeOverride(null);
  assert.ok(r.at("WIPEOUT") >= 0, `wipeout expected, events ${r.events.map((e) => e.k).join(",")}`);
  assert.ok(r.at("paddleBack") < 0, "no automatic paddle-back (owner 2026-12-31)");
  assert.equal(r.state.outcome, "wipeout");
  assert.equal(r.state.mode, "LINEUP");
  assert.ok(r.state.pose.sit < 0.15, `recovers prone ${r.state.pose.sit}`);
  assert.equal(r.state.locomotion.speed, 0, "no drift after recovery");
});

test("turn swipe never presets a manual line; chase auto-applies the profile angle", () => {
  const field = makeField(makeWave());
  let state = createSurfer();
  let t = 0;
  let phase = "wait";
  let sawChase = false;
  let angleDuringTurn = 0;
  let yawAtLieDown = null;
  let chaseStartT = 0;
  const expected = recommendedTakeoffAngle(P.peelDir, P);
  for (let i = 0; i < 60 * 34; i++) {
    let frame = idle();
    if (phase === "wait" && t >= 4) phase = "pull";
    if (phase === "pull") {
      if (state.mode === "LINEUP" || state.mode === "TURNING") {
        frame = buildDragFrame(true, 80, 200, 180, VIEW); // pull down-right
      } else if (state.mode === "SITTING") {
        frame = state.turnDisconnected ? idle() : buildDragFrame(true, 80, 200, 180, VIEW);
      } else {
        phase = "chase";
      }
      if (state.mode === "TURNING" && state.locomotion.yaw > 1.5) angleDuringTurn = state.chaseAngle;
    }
    if (phase === "chase") {
      if (state.mode === "READY") frame = up();
      else if (state.mode === "LIE_DOWN" || state.mode === "CHASE") frame = buildDragFrame(true, 80, 0, 180, VIEW);
      if (state.mode === "CHASE" && !sawChase) {
        sawChase = true;
        chaseStartT = t;
      }
    }
    state = stepSurfer(state, frame, DT, t, field, P).state;
    if (state.mode === "LIE_DOWN" && yawAtLieDown === null) yawAtLieDown = state.locomotion.yaw;
    if (sawChase && t - chaseStartT > 2.0) break;
    t += DT;
  }
  assert.equal(angleDuringTurn, 0, "sideways drag during the seated turn does not set a manual angle");
  // The chase applies the profile takeoff angle automatically and the board
  // heading settles on that line, independent of the sideways drag offset.
  assert.ok(Math.abs(state.chaseAngle - expected) < 1e-9, `auto profile angle ${state.chaseAngle}`);
  assert.ok(Math.abs(wrapAngle(state.locomotion.yaw - Math.PI) - expected) < 0.05,
    `chase heading on auto profile angle ${wrapAngle(state.locomotion.yaw - Math.PI)}`);
  assert.ok(yawAtLieDown !== null, "lie-down reached");
  assert.ok(Math.abs(wrapAngle(yawAtLieDown - Math.PI)) < 0.1, "turn itself finishes straight at the shore line");
});

// Silence unused-import lint-style complaints in review tooling.
void GLANCE;
void HOLD_STEPS;
