// Calibration probe: deterministic windows (forced success) + probabilistic rates.
import { DEFAULT_PARAMS } from "/workspace/attached/src/params.ts";
import { buildDragFrame, idleFrame, MIN_REFERENCE_PX, REFERENCE_FRACTION } from "/workspace/attached/src/input.ts";
import { createSurfer, stepSurfer, setOutcomeOverride } from "/workspace/attached/src/surfer.ts";
import { createWave, waveCrestZ, waveStartTime } from "/workspace/attached/src/wave.ts";
import { GLANCE } from "/workspace/attached/src/glance.ts";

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
function makeField(wave) {
  return {
    activeWavesAt: (t) =>
      t >= waveStartTime(wave) && t <= wave.endTime && waveCrestZ(wave, t) <= 30 ? [wave] : [],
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
  for (let i = 0; i < 60 * until; i++) {
    let frame = idle();
    if (phase === "wait" && t >= 14 + offset && state.mode === "LINEUP") phase = "pull";
    if (phase === "pull") {
      if (state.mode === "LINEUP" || state.mode === "SITTING" || state.mode === "TURNING") frame = down(dx);
      else phase = "chase";
    }
    if (phase === "chase") {
      if (state.mode === "READY") frame = up();
      else if (state.mode === "LIE_DOWN" || state.mode === "CHASE") {
        if (state.mode === "CHASE") chaseStarted = true;
        frame = angle !== 0 ? hold(dx) : idle();
      }
    }
    const res = stepSurfer(state, frame, DT, t, field, params);
    state = res.state;
    if (state.mode === "TAKEOFF" && !caught) { caught = true; }
    if (state.mode === "RIDING") break;
    if (chaseStarted && state.mode === "LINEUP") break;
    t += DT;
  }
  return { caught };
}

const AUDIT_OFFSETS = [];
for (let o = -10; o <= 2.0001; o += 1 / 60) AUDIT_OFFSETS.push(Number(o.toFixed(4)));

function measureWindow(wave, angle) {
  setOutcomeOverride(() => "ride");
  let lo = null, hi = null, count = 0;
  for (const offset of AUDIT_OFFSETS) {
    if (runCatch({ angle, offset, wave }).caught) {
      if (lo === null) lo = offset;
      hi = offset;
      count++;
    }
  }
  setOutcomeOverride(null);
  return { lo, hi, count, ms: count === 0 ? 0 : Math.round((hi - lo) * 1000 + 1000 / 60) };
}

const QUALITY_SHAPE = {
  closeout: { peelAngle: 8.1, steepness: 0.86, consistency: 0.625 },
  weak: { peelAngle: 24.5, steepness: 0.44, consistency: 0.53 },
  average: { peelAngle: 35.0, steepness: 0.60, consistency: 0.65 },
  good: { peelAngle: 49.9, steepness: 0.68, consistency: 0.775 },
  exceptional: { peelAngle: 58.5, steepness: 0.72, consistency: 0.90 },
};

console.log("== deterministic windows (forced success), good wave ==");
{
  const w = makeWave();
  for (const angle of [-0.7, 0, 0.7]) {
    const win = measureWindow(w, angle);
    console.log(`good angle ${angle}: lo=${win.lo?.toFixed(2)} hi=${win.hi?.toFixed(2)} ms=${win.ms}`);
  }
}
console.log("== deterministic windows per quality class ==");
const PINS = {
  closeout: { "-0.7": 5383, 0: 7650, "0.7": 8583 },
  weak: { "-0.7": 6350, 0: 8600, "0.7": 9733 },
  average: { "-0.7": 6167, 0: 8283, "0.7": 9267 },
  good: { "-0.7": 6050, 0: 8100, "0.7": 9083 },
  exceptional: { "-0.7": 5950, 0: 8017, "0.7": 9000 },
};
for (const [quality, shape] of Object.entries(QUALITY_SHAPE)) {
  const wave = makeWave({ id: `quality-${quality}`, quality, ...shape });
  const row = [];
  for (const angle of [-0.7, 0, 0.7]) {
    const win = measureWindow(wave, angle);
    const pin = PINS[quality][String(angle)];
    row.push(`${angle}: ${win.ms} (pin ${pin}, diff ${win.ms - pin})`);
  }
  console.log(`${quality}: ${row.join(" | ")}`);
}

console.log("== probabilistic rates, good wave, OFFSETS -7.5..-2.0 ==");
{
  const OFFSETS = [];
  for (let o = -7.5; o <= -2.0001; o += 0.25) OFFSETS.push(Number(o.toFixed(2)));
  const wave = makeWave();
  setOutcomeOverride(null);
  for (const angle of [-0.7, -0.35, 0, 0.35, 0.5, 0.7]) {
    let caught = 0;
    for (const offset of OFFSETS) if (runCatch({ angle, offset, wave }).caught) caught++;
    console.log(`angle ${angle}: rate ${(caught / OFFSETS.length).toFixed(2)}`);
  }
}
