// Angle balance probe: fire rate per angle + p at fire (manual chase flow).
import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame, MIN_REFERENCE_PX, REFERENCE_FRACTION } from "../src/input.ts";
import { createSurfer, stepSurfer, setOutcomeOverride } from "../src/surfer.ts";
import { createWave, waveCrestZ, waveStartTime } from "../src/wave.ts";
import { GLANCE } from "../src/glance.ts";
import { catchProbability, sampleCatch } from "../src/catch-window.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const REF = Math.max(MIN_REFERENCE_PX, VIEW * REFERENCE_FRACTION);
const idle = () => idleFrame();
const down = (dx = 0) => buildDragFrame(true, dx, 200, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
const hold = (dx) => buildDragFrame(true, dx, 0, 180, VIEW);

function inverseSmoothstep(x) {
  const g = Math.min(1, Math.max(0, x));
  return 0.5 - Math.sin(Math.asin(1 - 2 * g) / 3);
}
function dragForAngle(angle, maxAngle = P.chaseAngleMax) {
  const amount = Math.min(1, Math.abs(angle) / Math.max(1e-6, maxAngle));
  if (amount <= 0) return 0;
  const k = inverseSmoothstep(amount);
  const norm = GLANCE.deadZone + k * (GLANCE.fullOffset - GLANCE.deadZone);
  return Math.sign(angle) * norm * REF;
}
function makeWave(overrides = {}) {
  return createWave({
    id: "fixed-right", seed: "test", arrival: 20, height: 1.4, period: 9,
    peelAngle: 55, peelSpeed: 0.5, steepness: 0.8, shoulderLength: 50,
    consistency: 0.9, peakX: 10, peelDir: -1, quality: "good",
    setIndex: 0, indexInSet: 1, setSize: 4, ...overrides,
  });
}
function makeField(w) {
  return {
    activeWavesAt: (t) =>
      t >= waveStartTime(w) && t <= w.endTime && waveCrestZ(w, t) <= 30 ? [w] : [],
  };
}
function runCatch({ angle, offset = 0, wave = makeWave(), params = P, until = 46 }) {
  const field = makeField(wave);
  const dx = dragForAngle(angle, params.chaseAngleMax);
  let state = createSurfer();
  let t = 0;
  let phase = "wait";
  let caught = false;
  let chaseStarted = false;
  let fireT = -1;
  let endState = null;
  for (let i = 0; i < 60 * until; i++) {
    let frame = idle();
    if (phase === "wait" && t >= 12.5 + offset && state.mode === "LINEUP") phase = "pull";
    if (phase === "pull") {
      if (state.mode === "LINEUP" || state.mode === "SITTING" || state.mode === "TURNING") frame = down(dx);
      else phase = "chase";
    }
    if (phase === "chase") {
      if (state.mode === "READY") frame = up();
      else if (state.mode === "LIE_DOWN" || state.mode === "CHASE") frame = angle !== 0 ? hold(dx) : idle();
    }
    const res = stepSurfer(state, frame, DT, t, field, params);
    state = res.state;
    if (res.takeoff && fireT < 0) fireT = t;
    if (state.mode === "TAKEOFF") caught = true;
    if (state.mode === "RIDING") break;
    if (chaseStarted && state.mode === "LINEUP") break;
    endState = state;
    t += DT;
  }
  let pAtFire = -1;
  if (fireT >= 0) {
    const sc = sampleCatch(wave, endState.locomotion.x, endState.locomotion.z, fireT);
    pAtFire = catchProbability(wave, sc, {
      x: endState.locomotion.x, z: endState.locomotion.z,
      yaw: endState.locomotion.yaw, speed: endState.locomotion.speed,
    }, params);
  }
  return { caught, pAtFire };
}

const OFFSETS = [];
for (let o = -9; o <= 0.2501; o += 0.25) OFFSETS.push(Number(o.toFixed(2)));
const wave = makeWave();
setOutcomeOverride(null);
for (const angle of [-0.7, -0.5, -0.35, 0, 0.35, 0.5, 0.7]) {
  let caught = 0, pS = 0, pN = 0;
  for (const offset of OFFSETS) {
    const r = runCatch({ angle, offset, wave });
    if (r.caught) {
      caught++;
      if (r.pAtFire >= 0) { pS += r.pAtFire; pN++; }
    }
  }
  console.log("angle", angle, "successRate", (caught / OFFSETS.length).toFixed(2),
    "pAtFire", pN ? (pS / pN).toFixed(2) : "-");
}
