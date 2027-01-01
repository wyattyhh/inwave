// Wave-continuity probe (owner spec update: the ridden wave never vanishes).
//
// Metrics, one run = one scripted ride on the REAL WaveField plus a 25 s
// whitewater follow, plus a global no-pop audit:
//   1. RIDE FACE: per-frame face/foam/height at the rider while RIDING,
//      max frame-to-frame jump, rideWave always in activeWavesAt(t).
//   2. CLOSEOUT: after the wall closes (closeEnd) the whitewater keeps
//      travelling shoreward with the crest; measure foam-carry distance
//      (board lengths, BOARD_DIMS.length 2.34 m), decay continuity.
//   3. NO-POP AUDIT: every wave's activeWavesAt membership must be one
//      contiguous interval over a 900 s window (no cap/band flip-flop).
//
// Usage: node scripts/wave-continuity-probe.mjs [label]
import { DEFAULT_PARAMS } from "../src/params.ts";
import { BOARD_DIMS } from "../src/board-physics.ts";
import {
  LIFECYCLE,
  WaveField,
  waveCrestZ,
  waveStartTime,
} from "../src/wave.ts";
import { rngFromSeed, range } from "../src/rng.ts";
import { createSurfer, stepSurfer, setOutcomeOverride } from "../src/surfer.ts";
import {
  buildDragFrame,
  idleFrame,
  MIN_REFERENCE_PX,
  REFERENCE_FRACTION,
} from "../src/input.ts";
import { GLANCE } from "../src/glance.ts";

const LABEL = process.argv[2] ?? "run";
const VIEW = 320;
const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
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

// --- 1+2: scripted rides on the real field ---------------------------------
const field = new WaveField(P, "naive-player");
const rng = rngFromSeed("naive-player:errors");
const rides = [];
let attempts = 0;
setOutcomeOverride(() => "ride");
for (const wave of field.wavesAt(40)) {
  if (attempts >= 12) break;
  if (wave.quality !== "good" && wave.quality !== "exceptional") continue;
  attempts++;
  const timingErr = range(rng, -1.2, 1.2);
  const angleErr = range(rng, -0.35, 0.35);
  const dx = dragForAngle(angleErr, P.chaseAngleMax);
  let state = createSurfer();
  let t = wave.arrival - 6.8 + timingErr;
  let phase = "turn";
  let riding = false;
  let ride = null; // per-ride record
  for (let i = 0; i < 60 * 60; i++) {
    let frame = idle();
    if (!riding) {
      if (phase === "turn") {
        if (state.mode === "LINEUP" || state.mode === "TURNING") frame = down(dx);
        else if (state.mode === "SITTING") frame = state.turnDisconnected ? idle() : down(dx);
        else phase = "chase";
      } else if (phase === "chase") {
        if (state.mode === "READY" || state.mode === "LIE_DOWN") frame = up();
        else if (state.mode === "CHASE") frame = idle();
      }
    }
    const res = stepSurfer(state, frame, DT, t, field, P);
    const prev = state;
    state = res.state;
    if (!riding && (state.mode === "RIDING" || state.mode === "TAKEOFF")) {
      riding = true;
      ride = {
        wave: state.rideWave,
        startT: t,
        breakEnd: state.rideWave.breakEnd,
        closeEnd: state.rideWave.closeEnd,
        endTime: state.rideWave.endTime,
        maxJumpH: 0, maxJumpFace: 0, maxJumpFoam: 0,
        minFacePlusFoam: 1,
        membershipGaps: 0,
        prevH: null, prevFace: null, prevFoam: null,
        memberPrev: null,
        exitT: null, exitReason: null,
      };
    }
    if (riding && state.mode !== "RIDING" && state.mode !== "TAKEOFF") {
      ride.exitT = t;
      ride.exitReason = prev.outcome ?? prev.riding?.exit ?? "unknown";
      riding = false;
      // --- whitewater follow: from closeEnd (or exit) for 30 s ----------
      // Fresh whitewater sits just behind the breaking front; after the
      // closeout the front rests at the wall end, so follow that point
      // shoreward with the crest.
      const w = ride.wave;
      const fx = w.peakX + w.peelDir * Math.max(2, w.shoulderLength - 1);
      const crestAt = (tt) => waveCrestZ(w, tt);
      let wt = Math.max(t, w.closeEnd);
      let foamPrev = null;
      ride.ww = { maxJump: 0, foamZeroT: null, foamZeroDist: null, startCrestZ: crestAt(wt), samples: [] };
      while (wt < ride.endTime + 1) {
        const cz = crestAt(wt);
        const s = field.sample(fx, cz + 2, wt);
        if (foamPrev !== null) ride.ww.maxJump = Math.max(ride.ww.maxJump, Math.abs(s.foam - foamPrev));
        foamPrev = s.foam;
        if (s.foam < 0.02 && ride.ww.foamZeroT === null && wt > w.breakEnd) {
          ride.ww.foamZeroT = wt;
          ride.ww.foamZeroDist = cz - ride.ww.startCrestZ;
        }
        ride.ww.samples.push(s.foam);
        wt += DT;
      }
      if (ride.ww.foamZeroT === null) {
        ride.ww.foamZeroT = wt;
        ride.ww.foamZeroDist = crestAt(wt) - ride.ww.startCrestZ;
      }
      rides.push(ride);
      break;
    }
    if (riding) {
      const w = state.rideWave;
      const member = field.activeWavesAt(t).some((aw) => aw.id === w.id);
      if (ride.memberPrev === true && !member) ride.membershipGaps++;
      ride.memberPrev = member;
      const s = field.sample(state.locomotion.x, state.locomotion.z, t);
      if (ride.prevH !== null) {
        ride.maxJumpH = Math.max(ride.maxJumpH, Math.abs(s.height - ride.prevH));
        ride.maxJumpFace = Math.max(ride.maxJumpFace, Math.abs(s.face - ride.prevFace));
        ride.maxJumpFoam = Math.max(ride.maxJumpFoam, Math.abs(s.foam - ride.prevFoam));
      }
      ride.prevH = s.height; ride.prevFace = s.face; ride.prevFoam = s.foam;
      ride.minFacePlusFoam = Math.min(ride.minFacePlusFoam, s.face + s.foam);
    }
    t += DT;
  }
}
setOutcomeOverride(null);

const BL = BOARD_DIMS.length;
console.log(`[${LABEL}] LIFECYCLE close=${LIFECYCLE.closeDuration}s dissipate=${LIFECYCLE.dissipateDuration}s board=${BL}m`);
for (const r of rides) {
  console.log(
    `[${LABEL}] ride q=${r.wave.quality} exit=${r.exitReason}@${r.exitT?.toFixed(1)}` +
    ` breakEnd=${r.breakEnd.toFixed(1)} closeEnd=${r.closeEnd.toFixed(1)} endTime=${r.endTime.toFixed(1)}` +
    ` | ride-face: min(face+foam)=${r.minFacePlusFoam.toFixed(3)}` +
    ` maxJump h=${r.maxJumpH.toFixed(3)} face=${r.maxJumpFace.toFixed(3)} foam=${r.maxJumpFoam.toFixed(3)}` +
    ` memberGaps=${r.membershipGaps}` +
    ` | whitewater: foamZero@+${(r.ww.foamZeroT - r.exitT).toFixed(1)}s dist=${r.ww.foamZeroDist.toFixed(1)}m` +
    ` (${(r.ww.foamZeroDist / BL).toFixed(1)} boards) maxJump=${r.ww.maxJump.toFixed(3)}`,
  );
}

// --- 3: global no-pop audit (membership contiguity) -------------------------
const auditField = new WaveField(P, "inwave");
const intervals = new Map(); // id -> [firstT, lastT, gaps]
let maxConcurrent = 0;
for (let t = 30; t < 930; t += DT) {
  const active = auditField.activeWavesAt(t);
  maxConcurrent = Math.max(maxConcurrent, active.length);
  const ids = new Set(active.map((w) => w.id));
  for (const [id, iv] of intervals) {
    if (iv.open && !ids.has(id)) { iv.open = false; iv.last = t - DT; }
  }
  for (const w of active) {
    if (!intervals.has(w.id)) intervals.set(w.id, { open: true, first: t, last: t });
    else {
      const iv = intervals.get(w.id);
      if (!iv.open) { iv.gapAt = t; iv.open = true; }
      iv.last = t;
    }
  }
}
let reopened = 0;
for (const [, iv] of intervals) if (iv.gapAt !== undefined) reopened++;
console.log(`[${LABEL}] no-pop audit: waves=${intervals.size} reopened-after-gap=${reopened} maxConcurrent=${maxConcurrent}/8`);
