import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { wrapAngle } from "../src/state-machine.ts";
import { createWave, waveCrestZ, waveStartTime } from "../src/wave.ts";
import { evaluateCatchGates, headingAlignment } from "../src/catch-window.ts";
import { GLANCE } from "../src/glance.ts";

const VIEW = 320;
const DT = 1 / 60;
const down = (dx = 0) => buildDragFrame(true, dx, 200, 180, VIEW);
const right = () => buildDragFrame(true, 160, 0, 180, VIEW);
const left = () => buildDragFrame(true, -160, 0, 180, VIEW);
const idle = () => idleFrame();
const P = { ...DEFAULT_PARAMS };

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
 * Scripted surfer run. `plan(t, state)` returns { frame, release } for the step
 * at time t; the default plan performs the full sitting sequence:
 * sit idle -> pull down (seated turn) -> release at lie-down -> hands-free
 * auto chase -> catch -> ride -> paddle back -> sit up.
 */
function run({ trigT = 14, until = 45, dt = () => DT, params = P, wave = makeWave(), plan } = {}) {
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
  let chaseAt = -1;
  let maxKick = 0;
  let maxGazeTurnErr = 0;
  let ridePop = 0;
  const trace = [];
  for (; i < 60 * until; i++) {
    const step = dt(i);
    let frame = idle();
    if (plan) {
      frame = plan(t, state);
    } else {
      if (phase === "wait" && t >= trigT && state.mode === "LINEUP") phase = "turn";
      if (phase === "turn") {
        if (state.mode === "TURNING" || state.mode === "LINEUP") frame = down(0);
        else phase = "chase";
      }
      if (phase === "chase" && state.mode === "CHASE" && chaseAt < 0) chaseAt = t;
      if (phase === "chase" && state.mode === "CHASE" && t - chaseAt > 0.3) frame = idle();
    }
    const res = stepSurfer(state, frame, step, t, field, params);
    state = res.state;
    if (state.mode === "TURNING") mark("TURNING");
    if (state.mode === "LIE_DOWN") mark("LIE_DOWN");
    if (state.mode === "CHASE") mark("CHASE");
    if (state.mode === "TAKEOFF") mark("TAKEOFF");
    if (state.mode === "RIDING") mark("RIDING");
    if (state.mode === "PUSH_OVER") mark("PUSH_OVER");
    if (state.mode === "TURTLE_ROLL") mark("TURTLE_ROLL");
    if (state.mode === "PADDLE" && state.paddleBack?.active) mark("paddleBack");
    if (state.mode === "LINEUP" && events.length > 0) mark("LINEUP");
    maxKick = Math.max(maxKick, state.pose.kick);
    if (state.mode === "RIDING") ridePop = Math.max(ridePop, state.pose.popUp);
    // Seated turn: gaze should stay on the incoming wave while it is in range.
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
  return { state, events, at, maxKick, maxGazeTurnErr, ridePop, trace };
}

test("sitting start: idle LINEUP holds the sitting pose facing the sea with no drift", () => {
  const r = run({ until: 3, plan: () => idle() });
  assert.equal(r.state.mode, "LINEUP");
  assert.ok(r.state.pose.sit > 0.99, `sitting pose ${r.state.pose.sit}`);
  assert.equal(r.state.locomotion.yaw, 0);
  assert.equal(r.state.locomotion.speed, 0);
  assert.ok(Math.abs(r.state.pose.gazeYaw) < 0.01);
});

test("full sequence: SIT -> SEATED_TURN -> LIE_DOWN/KICK -> AUTO_CHASE -> RIDING -> paddle back -> SIT", () => {
  const r = run({ trigT: 14, until: 60 });
  const order = ["TURNING", "LIE_DOWN", "CHASE", "TAKEOFF", "RIDING", "paddleBack", "LINEUP"];
  let last = -1;
  for (const k of order) {
    const t = r.at(k);
    assert.ok(t >= 0, `missing ${k} in ${r.events.map((e) => e.k).join(",")}`);
    assert.ok(t > last, `${k} out of order`);
    last = t;
  }
  // Turn completes into the lie-down, then the automatic chase starts with no input.
  assert.ok(r.at("LIE_DOWN") - r.at("TURNING") > 3 && r.at("LIE_DOWN") - r.at("TURNING") < 4.5);
  assert.ok(r.at("CHASE") - r.at("LIE_DOWN") > 0.8 && r.at("CHASE") - r.at("LIE_DOWN") < 1.1, "lie-down duration");
  // Feet kick pulses during the lie-down.
  assert.ok(r.maxKick > 0.55, `kick pulse ${r.maxKick}`);
  // Ride ends gently, paddle-back returns to the lineup and the surfer sits back up.
  const end = r.state;
  assert.equal(end.mode, "LINEUP");
  assert.ok(end.pose.sit > 0.95, `sit back up ${end.pose.sit}`);
  assert.ok(Math.abs(wrapAngle(end.locomotion.yaw)) < 0.05, `facing sea at lineup ${end.locomotion.yaw}`);
  assert.ok(end.pose.popUp < 0.05, "prone/pop-up cleared at lineup");
});

test("seated turn: board rotates beneath while the gaze stays on the incoming wave", () => {
  const r = run({ trigT: 14, until: 18 });
  // Gaze error to the wave bearing stays small during the seated rotation.
  assert.ok(r.maxGazeTurnErr < 0.45, `gaze tracks wave bearing, max err ${r.maxGazeTurnErr}`);
  // Mid-turn the board is still sitting (no lie-down until the turn completes).
  const mid = r.trace.find((s) => s.mode === "TURNING" && s.state.locomotion.yaw > 1.4);
  assert.ok(mid, "mid-turn sample");
  assert.ok(mid.state.pose.sit > 0.95, "seated during the turn");
  assert.ok(Math.abs(wrapAngle(mid.state.pose.gazeYaw - 0.5)) < 0.6, `gaze looks back at the wave ${mid.state.pose.gazeYaw}`);
});

test("auto chase continues hands-free after release and catch window fires on the angled heading", () => {
  // Trigger so the turn completes before the wave: release at lie-down, idle.
  const r = run({ trigT: 14, until: 22 });
  assert.ok(r.at("CHASE") > 0, "chase started");
  const ch = r.trace.filter((s) => s.mode === "CHASE");
  assert.ok(ch.length > 30, "chase lasts");
  // Even with no input the surfer accelerates toward shore.
  const early = ch[0];
  const late = ch[Math.min(ch.length - 1, 100)];
  assert.ok(late.state.locomotion.speed > early.state.locomotion.speed + 0.4, "speed ramps up hands-free");
  assert.ok(late.state.locomotion.z > early.state.locomotion.z + 0.5, "advances toward shore");
  assert.ok(Math.abs(wrapAngle(late.state.locomotion.yaw - Math.PI)) < 0.05, "straight to shore");
  assert.ok(r.at("TAKEOFF") > 0 && r.at("RIDING") > 0, "caught the wave");
  assert.ok(r.ridePop > 0.9, `standing pop-up ${r.ridePop}`);
});

test("angled takeoff left/right: signed angle cap, gaze further over the same shoulder, release keeps the line", () => {
  const params = { ...P };
  const maxAngle = params.chaseAngleMax;
  const maxYaw = params.glanceMaxYaw;
  const field = makeField(makeWave());
  // Get into CHASE with the wave still far (trigger early, no catch yet).
  const startChase = () => {
    let state = createSurfer();
    let t = 0;
    let phase = "wait";
    let dragAt = -1;
    let out = null;
    for (let i = 0; i < 60 * 30 && !out; i++) {
      let frame = idle();
      if (phase === "wait" && t >= 10) phase = "turn";
      if (phase === "turn") {
        if (state.mode === "TURNING" || state.mode === "LINEUP") frame = down(0);
        else phase = "chase";
      }
      if (phase === "chase" && state.mode === "CHASE") {
        if (dragAt < 0) dragAt = t;
        const u = t - dragAt;
        if (u >= 0.2 && u < 1.4) frame = right();
        else if (u >= 1.4) {
          out = { state, t };
          break;
        }
      }
      state = stepSurfer(state, frame, DT, t, field, params).state;
      t += DT;
    }
    return { state: out.state, t: out.t };
  };
  const r = startChase();
  assert.equal(r.state.mode, "CHASE");
  // Right drag: positive angle capped, gaze further over the right shoulder.
  assert.ok(Math.abs(r.state.chaseAngle - maxAngle) < 1e-6, `chaseAngle ${r.state.chaseAngle}`);
  const boardAngle = wrapAngle(r.state.locomotion.yaw - Math.PI);
  const gazeAngle = wrapAngle(r.state.pose.gazeYaw - Math.PI);
  const glanceTarget = wrapAngle(r.state.pose.gazeYaw - (Math.PI + r.state.chaseAngle));
  const glanceRel = wrapAngle(r.state.pose.gazeYaw - r.state.locomotion.yaw);
  assert.ok(boardAngle > 0.2, `board angled right ${boardAngle}`);
  assert.ok(gazeAngle > boardAngle + 0.3, `gaze ${gazeAngle} leads the board ${boardAngle}`);
  assert.ok(Math.abs(glanceTarget) <= maxYaw + 1e-6, `head glance capped ${glanceTarget}`);
  assert.ok(glanceRel > 0 && glanceRel <= maxYaw + 0.35, `gaze leads the slower board ${glanceRel}`);
  // Board angle + capped glance looks almost straight back over the shoulder.
  assert.ok(gazeAngle > 2.2 && gazeAngle < Math.PI, `looks back over the right shoulder ${gazeAngle}`);
  // Release: board keeps its committed angle, gaze eases forward toward the board line.
  {
    let state = r.state;
    let t = r.t;
    let gazeStart = Math.abs(wrapAngle(state.pose.gazeYaw - state.locomotion.yaw));
    for (let i = 0; i < 36; i++) {
      state = stepSurfer(state, idle(), DT, t, field, params).state;
      t += DT;
    }
    const keptAngle = wrapAngle(state.locomotion.yaw - Math.PI);
    assert.equal(state.mode, "CHASE");
    assert.ok(Math.abs(state.chaseAngle - maxAngle) < 1e-6, "angle kept after release");
    assert.ok(keptAngle > 0.45, `board keeps angled line ${keptAngle}`);
    const gazeGap = Math.abs(wrapAngle(state.pose.gazeYaw - state.locomotion.yaw));
    assert.ok(gazeGap < gazeStart - 0.3, `gaze eases back toward the board line ${gazeGap} < ${gazeStart}`);
    // Opposite drag reverses the angle and the gaze side.
    let t2 = t;
    let rev = state;
    for (let i = 0; i < 126; i++) {
      rev = stepSurfer(rev, left(), DT, t2, field, params).state;
      t2 += DT;
    }
    assert.equal(rev.mode, "CHASE");
    assert.ok(rev.chaseAngle < -maxAngle + 1e-6, `reversed angle ${rev.chaseAngle}`);
    assert.ok(wrapAngle(rev.locomotion.yaw - Math.PI) < -0.2, `board yaw reverses ${wrapAngle(rev.locomotion.yaw - Math.PI)}`);
    assert.ok(
      wrapAngle(rev.pose.gazeYaw - Math.PI) < wrapAngle(rev.locomotion.yaw - Math.PI) - 0.2,
      "gaze over the left shoulder",
    );
  }
});

test("angled takeoff: left/right swipe catches the wave on the angled line", () => {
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
      if (phase === "wait" && t >= 14) phase = "turn";
      if (phase === "turn") {
        if (state.mode === "TURNING" || state.mode === "LINEUP") frame = down(0);
        else phase = "chase";
      }
      if (phase === "chase" && (state.mode === "LIE_DOWN" || state.mode === "CHASE")) frame = drag();
      if (state.mode === "CHASE") lastChaseAngle = state.chaseAngle;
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
    assert.equal(Math.sign(angleAtTakeoff), name === "right" ? 1 : -1, `${name}: signed angle at takeoff`);
    assert.ok(Math.abs(angleAtTakeoff) > 0.6, `${name}: angled heading at takeoff ${angleAtTakeoff}`);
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

test("abort: pulling down during the chase turns back seaward and returns to the sitting lineup", () => {
  let state = createSurfer();
  let t = 0;
  let phase = "wait";
  let chaseAt = -1;
  let abortAt = -1;
  let turnBackSeen = false;
  let turnBackYaw = 0;
  let maxSitAfter = 0;
  const field = makeField(makeWave());
  for (let i = 0; i < 60 * 40; i++) {
    let frame = idle();
    if (phase === "wait" && t >= 8) phase = "turn";
    if (phase === "turn") {
      if (state.mode === "TURNING" || state.mode === "LINEUP") frame = down(0);
      else phase = "chase";
    }
    if (phase === "chase" && !turnBackSeen && state.mode === "CHASE") {
      if (chaseAt < 0) chaseAt = t;
      if (t - chaseAt > 0.8 && abortAt < 0) abortAt = t;
      if (abortAt >= 0) frame = down(0);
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
    if (turnBackSeen && state.mode === "LINEUP") {
      maxSitAfter = Math.max(maxSitAfter, state.pose.sit);
      if (state.pose.sit > 0.97 && state.locomotion.speed < 0.05) break;
    }
    t += DT;
  }
  assert.ok(chaseAt > 0, "chase reached");
  assert.ok(abortAt > 0, "abort pulled");
  assert.ok(turnBackSeen, "abort turns back toward the sea");
  assert.ok(Math.abs(wrapAngle(turnBackYaw - Math.PI)) < 0.6, `turn-back starts from the shore line ${turnBackYaw}`);
  assert.equal(state.mode, "LINEUP");
  assert.ok(maxSitAfter > 0.97, `sits back up ${maxSitAfter}`);
  assert.ok(Math.abs(wrapAngle(state.locomotion.yaw)) < 0.05, `facing the sea again ${state.locomotion.yaw}`);
});

test("too early: chase times out, eases off and paddles back to the lineup sitting up", () => {
  const r = run({ trigT: 2, until: 45 });
  assert.ok(r.at("CHASE") > 0, "chase started early");
  assert.ok(r.at("TAKEOFF") < 0, "no catch when far too early");
  assert.ok(r.at("paddleBack") > 0, "auto paddle-back after chaseMaxTime");
  // The chase clock starts when the surfer commits to the lie-down/kick.
  assert.ok(
    r.at("paddleBack") - r.at("LIE_DOWN") >= P.chaseMaxTime - 0.05,
    "waited chaseMaxTime before easing off",
  );
  assert.equal(r.state.mode, "LINEUP");
  assert.ok(r.state.pose.sit > 0.95, `sits back up ${r.state.pose.sit}`);
  assert.ok(Math.abs(wrapAngle(r.state.locomotion.yaw)) < 0.05);
});

test("too late: whitewater push (no penalty), then paddle back to the sitting lineup", () => {
  const r = run({ trigT: 15.2, until: 36 });
  const pushed = r.at("TURTLE_ROLL") >= 0 || r.at("PUSH_OVER") >= 0;
  assert.ok(pushed, `whitewater push expected, events ${r.events.map((e) => e.k).join(",")}`);
  assert.ok(r.at("paddleBack") > 0, "paddle-back after the push");
  assert.equal(r.state.mode, "LINEUP");
  assert.ok(r.state.pose.sit > 0.95, `sits back up ${r.state.pose.sit}`);
  assert.ok(Math.abs(wrapAngle(r.state.locomotion.yaw)) < 0.05);
});

test("preset angle: left/right drag during the seated turn pre-sets the takeoff side", () => {
  const field = makeField(makeWave());
  let state = createSurfer();
  let t = 0;
  let phase = "wait";
  let sawChase = false;
  let angleDuringTurn = 0;
  let yawAtLieDown = null;
  let chaseStartT = 0;
  for (let i = 0; i < 60 * 30; i++) {
    let frame = idle();
    if (phase === "wait" && t >= 4) phase = "turn";
    if (phase === "turn") {
      if (state.mode === "TURNING" || state.mode === "LINEUP") {
        frame = buildDragFrame(true, 80, 180, 180, VIEW); // pull down-right
        if (state.mode === "TURNING" && state.locomotion.yaw > 1.5) angleDuringTurn = state.chaseAngle;
      } else phase = "chase";
    }
    state = stepSurfer(state, frame, DT, t, field, P).state;
    if (state.mode === "LIE_DOWN" && yawAtLieDown === null) yawAtLieDown = state.locomotion.yaw;
    if (state.mode === "CHASE" && !sawChase) {
      sawChase = true;
      chaseStartT = t;
    }
    if (sawChase && t - chaseStartT > 2.0) break;
    t += DT;
  }
  assert.ok(angleDuringTurn > 0.5, `angle pre-set during the turn ${angleDuringTurn}`);
  assert.ok(Math.abs(angleDuringTurn - P.chaseAngleMax) < 1e-6);
  // The board heading after the turn commits to the pre-set side (not straight to shore).
  assert.ok(wrapAngle(state.locomotion.yaw - Math.PI) > 0.45, `chase heading keeps the pre-set side ${state.locomotion.yaw}`);
  assert.ok(yawAtLieDown !== null, "lie-down reached");
  assert.ok(Math.abs(wrapAngle(yawAtLieDown - Math.PI)) < 0.1, "turn itself finishes straight at the shore line");
});
