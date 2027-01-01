// Catch-anchor probe: high-sample naive-player catch rates per wave quality.
//
// Same naive-player model as test/naive-catch.test.mjs (the repo's canonical
// simulation), with a configurable draw count and seed so hillclimb steps are
// statistically stable:
//   - waves: the real deterministic field, generateWaves(DEFAULT_PARAMS,
//     rngFromSeed("naive-player"), 160 s window, start 20 s)
//   - naive player: never repositions laterally; holds the pull-back at
//     trigger = arrival - 6.8 s + U(-1.2, +1.2) s wobble; forward-drag chase
//     at READY with takeoff angle error U(-0.35, +0.35) rad; hands-free once
//     the chase runs
//   - caught = surfer reaches TAKEOFF or RIDING before the outcome settles
//   - outcome = the production seeded probabilistic sample (no override)
//
// Usage: node scripts/catch-anchor-probe.mjs [drawsPerWave] [label]
//   drawsPerWave default 40 (8x the test's sample; CI speed stays with the test)
import { DEFAULT_PARAMS } from "../src/params.ts";
import { generateWaves, waveCrestZ, waveStartTime } from "../src/wave.ts";
import { rngFromSeed, range } from "../src/rng.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import {
  buildDragFrame,
  idleFrame,
  MIN_REFERENCE_PX,
  REFERENCE_FRACTION,
} from "../src/input.ts";
import { GLANCE } from "../src/glance.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const DRAWS = Number(process.argv[2] ?? 40);
const LABEL = process.argv[3] ?? "run";
const REF = Math.max(MIN_REFERENCE_PX, VIEW * REFERENCE_FRACTION);
const idle = () => idleFrame();
const down = (dx = 0) => buildDragFrame(true, dx, 180, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);

function inverseSmoothstep(x) {
  const g = Math.min(1, Math.max(0, x));
  return 0.5 - Math.sin(Math.asin(1 - 2 * g) / 3);
}

function dragForAngle(angle, maxAngle) {
  const amount = Math.min(1, Math.abs(angle) / Math.max(1e-6, maxAngle));
  if (amount <= 0) return 0;
  const k = inverseSmoothstep(amount);
  const norm = GLANCE.deadZone + k * (GLANCE.fullOffset - GLANCE.deadZone);
  return Math.sign(angle) * norm * REF;
}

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
  const dx = dragForAngle(angle, params.chaseAngleMax);
  for (let i = 0; i < 60 * 50; i++) {
    let frame = idle();
    if (phase === "turn") {
      if (state.mode === "LINEUP" || state.mode === "TURNING") frame = down(dx);
      else if (state.mode === "SITTING") frame = state.turnDisconnected ? idle() : down(dx);
      else phase = "chase";
    } else if (phase === "chase") {
      if (state.mode === "READY" || state.mode === "LIE_DOWN") frame = up();
      else if (state.mode === "CHASE") {
        chaseStarted = true;
        frame = idle();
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
const rng = rngFromSeed("naive-player:errors");
const stats = {};
const counts = {};
for (const wave of WAVES) {
  const q = wave.quality;
  counts[q] = (counts[q] ?? 0) + 1;
  stats[q] ??= { caught: 0, total: 0 };
  for (let k = 0; k < DRAWS; k++) {
    const timingErr = range(rng, -1.2, 1.2);
    const angleErr = range(rng, -0.35, 0.35);
    const ok = runNaiveAttempt({
      wave,
      trigger: wave.arrival - 6.8 + timingErr,
      angle: angleErr,
    });
    stats[q].total++;
    if (ok) stats[q].caught++;
  }
}
const order = ["exceptional", "good", "average", "weak", "closeout"];
const line = order
  .filter((q) => stats[q])
  .map((q) => `${q} ${((stats[q].caught / stats[q].total) * 100).toFixed(1)}% (${stats[q].caught}/${stats[q].total})`)
  .join("  ");
console.log(`[${LABEL}] draws/wave=${DRAWS} waves=${WAVES.length} (${Object.entries(counts).map(([q, n]) => `${q}:${n}`).join(" ")})`);
console.log(`[${LABEL}] ${line}`);
