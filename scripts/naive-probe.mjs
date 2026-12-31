// Naive-player probe: rates per quality across trigger leads (manual chase flow).
import { DEFAULT_PARAMS } from "/workspace/attached/src/params.ts";
import { generateWaves, waveCrestZ, waveStartTime } from "/workspace/attached/src/wave.ts";
import { rngFromSeed, range } from "/workspace/attached/src/rng.ts";
import { createSurfer, stepSurfer } from "/workspace/attached/src/surfer.ts";
import { buildDragFrame, idleFrame } from "/workspace/attached/src/input.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const idle = () => idleFrame();
const down = (dx = 0) => buildDragFrame(true, dx, 180, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);

function makeField(wave) {
  return {
    activeWavesAt: (t) =>
      t >= waveStartTime(wave) && t <= wave.endTime && waveCrestZ(wave, t) <= 30 ? [wave] : [],
  };
}

function runNaiveAttempt({ wave, trigger, angle, params = P }) {
  const field = makeField(wave);
  let state = createSurfer();
  let t = trigger;
  let phase = "turn";
  let caught = false;
  let chaseStarted = false;
  const dx = angle ? Math.sign(angle) * 120 : 0;
  for (let i = 0; i < 60 * 50; i++) {
    let frame = idle();
    if (phase === "turn") {
      if (state.mode === "LINEUP" || state.mode === "SITTING" || state.mode === "TURNING") frame = down(dx);
      else phase = "chase";
    } else if (phase === "chase") {
      if (state.mode === "READY" || state.mode === "LIE_DOWN") frame = up();
      else if (state.mode === "CHASE") {
        chaseStarted = true;
        frame = angle ? buildDragFrame(true, dx, 0, 180, VIEW) : idle();
      }
    }
    const res = stepSurfer(state, frame, DT, t, field, params);
    state = res.state;
    if (state.mode === "TAKEOFF" || state.mode === "RIDING") { caught = true; break; }
    if (chaseStarted && state.outcome !== null && (state.mode === "PADDLE" || state.mode === "LINEUP")) break;
    t += DT;
  }
  return caught;
}

const WAVES = generateWaves(P, rngFromSeed("naive-player"), 160, 20);

function ratesAtLead(lead, draws = 6) {
  const rng = rngFromSeed(`probe:${lead}`);
  const stats = {};
  for (const wave of WAVES) {
    stats[wave.quality] ??= { caught: 0, total: 0 };
    for (let k = 0; k < draws; k++) {
      const angleErr = range(rng, -0.35, 0.35);
      const ok = runNaiveAttempt({ wave, trigger: wave.arrival + lead, angle: angleErr });
      stats[wave.quality].total++;
      if (ok) stats[wave.quality].caught++;
    }
  }
  const out = {};
  for (const q of Object.keys(stats)) out[q] = stats[q].caught / Math.max(1, stats[q].total);
  return out;
}

for (const lead of [-8, -10, -11.5, -13, -15]) {
  const r = ratesAtLead(lead);
  console.log(
    `lead ${lead}: ` +
      Object.entries(r).map(([q, v]) => `${q} ${(v * 100).toFixed(0)}%`).join(" "),
  );
}
