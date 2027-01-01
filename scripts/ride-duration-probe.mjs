// Ride-duration / exit-reason measurement probe.
//
// Drives the same scripted production journey as test/p08-wave-continuity-ride.test.mjs
// (real seeded WaveField, real stepSurfer pipeline, deterministic catch pinned to
// "ride") across a representative set of seeds and wave qualities. Records ride
// start/end timestamps, the exit reason reported by stepRide (lastRideExit), and
// a small diagnostic snapshot of the last riding frame for root-cause work.
//
// Usage:
//   node scripts/ride-duration-probe.mjs [--json <path>] [--seeds n] [--max-rides n]
//
// This is measurement only: it never changes gameplay.

import { DEFAULT_PARAMS } from "../src/params.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, setOutcomeOverride, stepSurfer } from "../src/surfer.ts";
import {
  WaveField,
  sampleWave,
  waveCrestZ,
  isGoodWave,
} from "../src/wave.ts";

const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const idle = () => idleFrame();
const down = (dx = 0) => buildDragFrame(true, dx, 180, 180, VIEW);
const up = () => buildDragFrame(true, 0, -200, 180, VIEW);

/** Deterministic seeds used for the BEFORE/AFTER comparison. */
export const PROBE_SEEDS = [
  "naive-player",
  "ride-duration-1",
  "ride-duration-2",
  "ride-duration-3",
  "ride-duration-4",
  "ride-duration-5",
  "ride-duration-6",
  "ride-duration-7",
];

/** Wave qualities sampled: good/exceptional are the "good, rideable wave" set. */
export const PROBE_QUALITIES = ["closeout", "weak", "average", "good", "exceptional"];

/**
 * One scripted journey on one wave. Returns null if the catch never fired
 * (the wave was not reachable with this deterministic input script).
 */
export function journey(seed, wave, options = {}) {
  const field = new WaveField(P, seed);
  const params = options.params ?? P;
  setOutcomeOverride(() => "ride");
  let state = createSurfer();
  let t = wave.arrival - 6.8;
  let phase = "turn";
  let riding = false;
  const rec = {
    seed,
    waveId: wave.id,
    quality: wave.quality,
    peelAngle: wave.peelAngle,
    peelSpeed: wave.peelSpeed,
    shoulderLength: wave.shoulderLength,
    height: wave.height,
    period: wave.period,
    arrival: wave.arrival,
    breakStart: wave.breakStart,
    breakEnd: wave.breakEnd,
    closeEnd: wave.closeEnd,
    endTime: wave.endTime,
    startT: null,
    endT: null,
    duration: null,
    exit: null,
    ridingFrames: 0,
    last: null,
  };
  const maxFrames = 60 * 120;
  for (let i = 0; i < maxFrames; i++) {
    let frame = idle();
    if (!riding) {
      if (phase === "turn") {
        if (state.mode === "LINEUP" || state.mode === "TURNING") frame = down(0);
        else if (state.mode === "SITTING") frame = state.turnDisconnected ? idle() : down(0);
        else phase = "chase";
      } else if (phase === "chase") {
        if (state.mode === "READY" || state.mode === "LIE_DOWN") frame = up();
      }
    }
    const prev = state;
    state = stepSurfer(state, frame, DT, t, field, params).state;
    t += DT;
    const inRide = state.mode === "RIDING" || state.mode === "TAKEOFF";
    if (!riding && inRide) {
      riding = true;
      rec.startT = t;
    }
    if (riding) {
      if (inRide) {
        if (state.mode === "RIDING") rec.ridingFrames++;
        const r = state.riding;
        const s = sampleWave(state.rideWave, state.locomotion.x, state.locomotion.z, t);
        rec.last = {
          t,
          x: state.locomotion.x,
          z: state.locomotion.z,
          speed: state.locomotion.speed,
          yaw: state.locomotion.yaw,
          face: s.face,
          foam: s.foam,
          broken: s.broken,
          behindFront: s.behindFront,
          steepness: s.steepness,
          shoulderPos: r?.shoulderPos ?? null,
          lostFaceTime: r?.lostFaceTime ?? null,
          caughtTime: r?.caughtTime ?? null,
          peelOffset: r?.peelOffset ?? null,
          peelFrontAlong: r?.peelFrontAlong ?? null,
          peelProgress: r?.peelProgress ?? null,
          zone: r?.zone ?? null,
          zoneGrip: r?.zoneGrip ?? null,
          zoneSpeed: r?.zoneSpeed ?? null,
          targetSpeed: r?.targetSpeed ?? null,
          rideSpeed: r?.speed ?? null,
          elapsed: r?.elapsed ?? null,
        };
      } else {
        rec.endT = t;
        rec.duration = rec.endT - rec.startT;
        // stepRide's exit reason, surfaced by stepRiding as telemetry.
        rec.exit = state.lastRideExit ?? null;
        rec.prevMode = prev.mode;
        break;
      }
    }
    // Nothing caught and the wave is long gone: no ride sample.
    if (!riding && t > wave.closeEnd + 6) break;
  }
  setOutcomeOverride(null);
  return rec.startT !== null && rec.endT !== null ? rec : null;
}

/** All measured rides for the standard probe configuration. */
export function runJourneys(options = {}) {
  const seeds = options.seeds ?? PROBE_SEEDS;
  const qualities = options.qualities ?? PROBE_QUALITIES;
  const maxRides = options.maxRides ?? Infinity;
  // Realistic rhythm (2027-01-01): 12-18 s in-set gaps and 30-55 s lulls cut
  // the arrival rate roughly in half vs the old capped-lull schedule, so scan
  // an 8-minute schedule window per seed to keep a representative good-wave
  // sample (~50 rides across the 8 probe seeds).
  const horizonSeconds = options.horizonSeconds ?? 480;
  const rides = [];
  const missed = [];
  for (const seed of seeds) {
    const field = new WaveField(P, seed);
    for (const wave of field.schedule()) {
      if (wave.arrival > horizonSeconds) break;
      if (rides.length >= maxRides) break;
      if (!qualities.includes(wave.quality)) continue;
      const rec = journey(seed, wave, options);
      if (rec) rides.push(rec);
      else missed.push({ seed, waveId: wave.id, quality: wave.quality });
    }
  }
  return { rides, missed };
}

export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function distribution(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    n: sorted.length,
    min: sorted.length ? sorted[0] : null,
    p25: quantile(sorted, 0.25),
    median: quantile(sorted, 0.5),
    p75: quantile(sorted, 0.75),
    max: sorted.length ? sorted[sorted.length - 1] : null,
    mean: sorted.length ? sorted.reduce((a, b) => a + b, 0) / sorted.length : null,
  };
}

/** Every reason stepRide can report (RideExit minus null), spec-distinguished. */
export const EXIT_REASONS = [
  "wave-done",
  "off-shoulder",
  "lost-face",
  "whitewater-end",
  "kick-out",
  "cutback-exit",
];

export function summarize(rides, label = "all") {
  const durations = rides.map((r) => r.duration);
  const counts = {};
  for (const reason of EXIT_REASONS) counts[reason] = 0;
  let unknown = 0;
  for (const r of rides) {
    if (r.exit in counts) counts[r.exit]++;
    else unknown++;
  }
  return { label, ...distribution(durations), exits: counts, unknown };
}

const f = (v, d = 3) => (v === null || v === undefined ? "-" : Number(v).toFixed(d));

function printSummary(s) {
  console.log(
    `${s.label.padEnd(14)} n=${String(s.n).padStart(3)} min=${f(s.min)} p25=${f(s.p25)} ` +
      `median=${f(s.median)} p75=${f(s.p75)} max=${f(s.max)} mean=${f(s.mean)} ` +
      `| ` + EXIT_REASONS.map((r) => `${r}=${s.exits[r]}`).join(" ") +
      (s.unknown ? ` unknown=${s.unknown}` : ""),
  );
}

async function main() {
  const args = process.argv.slice(2);
  const jsonPath = args.includes("--json") ? args[args.indexOf("--json") + 1] : null;
  const maxRides = args.includes("--max-rides")
    ? Number(args[args.indexOf("--max-rides") + 1])
    : Infinity;
  const seeds = args.includes("--seeds")
    ? PROBE_SEEDS.slice(0, Number(args[args.indexOf("--seeds") + 1]))
    : PROBE_SEEDS;
  const { rides, missed } = runJourneys({ seeds, maxRides });
  console.log(`# ride-duration probe | dt=${DT} seeds=${seeds.join(",")}`);
  console.log(`# rides=${rides.length} no-catch=${missed.length}`);
  console.log("");
  printSummary(summarize(rides, "all"));
  printSummary(summarize(rides.filter((r) => isGoodWave(r)), "good-wave"));
  for (const q of PROBE_QUALITIES) {
    printSummary(summarize(rides.filter((r) => r.quality === q), q));
  }
  console.log("");
  console.log("# early (< 8s) good-wave exits");
  for (const r of rides.filter((r) => isGoodWave(r) && r.duration < 8)) {
    console.log(
      `  ${r.seed} ${r.waveId} q=${r.quality} dur=${f(r.duration)} exit=${r.exit} ` +
        `startT=${f(r.startT)} endT=${f(r.endT)} closeEnd=${f(r.closeEnd)} ` +
        `along=${f(r.last?.peelProgress)} shoulderPos=${f(r.last?.shoulderPos)} ` +
        `face=${f(r.last?.face)} foam=${f(r.last?.foam)} ` +
        `lostFaceTime=${f(r.last?.lostFaceTime)} caughtTime=${f(r.last?.caughtTime)} ` +
        `speed=${f(r.last?.speed)} zone=${r.last?.zone}`,
    );
  }
  if (jsonPath) {
    const fs = await import("node:fs");
    fs.writeFileSync(jsonPath, JSON.stringify({ seeds, rides, missed }, null, 2));
    console.log(`\n# JSON written to ${jsonPath}`);
  }
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
