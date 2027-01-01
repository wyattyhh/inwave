// Catch window: not a collision test, and never a visible score or meter.
// A wave can only be caught when the surfer is in the correct face zone,
// heading aligned with wave travel, carrying enough forward speed, and wave
// propulsion becomes established as sustained motion.
//
// Three phases:
//   approach     - gates pass, the board starts accelerating on the face
//   propulsion   - wave propulsion established, relative speed sustained
//   takeoff      - auto pop-up triggers; the window latches
//
// `catchGenerosity` is the hidden catchability tuning parameter. It widens
// the windows but is never rendered in the UI. Leaving the window simply
// closes it: no failure state, no penalty, no counter.

import type { Wave, WaveSample } from "./wave.ts";
import type { Params } from "./params.ts";
import { LIFECYCLE, sampleWave, waveSpeed } from "./wave.ts";

export type CatchPhase = "none" | "approach" | "propulsion" | "takeoff";

export const CATCH = {
  faceMin: 0.07,
  foamMax: 0.62,
  brokenMax: 0.56,
  headingAngle: (60 * Math.PI) / 180,
  maxHeadingAngle: (80 * Math.PI) / 180,
  speedRatio: 0.24,
  minSpeed: 0.25,
  approachMin: 0.08, // s
  propulsionTau: 0.24, // s
  propulsionEstablish: 0.34,
  sustainTime: 0.30, // s at generosity 1
  reachRatio: 0.85, // required speed never exceeds this share of paddleSpeed
  // Catch-only peel ease: the rendered wave keeps its true peel speed, while
  // the catch window samples the same analytic equation with the breaking
  // front advancing this much slower, so a fixed-lineup paddler is not closed
  // out by whitewater before the face reaches them.
  peelScale: 0.45,
  // Angled-takeoff line balance, relative to the wave's peel direction: the
  // open shoulder is the natural line, so a takeoff angled toward it earns
  // heading/face tolerance and earlier propulsion. The peak/closeout side
  // keeps the baseline window: harder, but still possible.
  lineHeadingBonus: 0.25,
  lineFaceEase: 0.35,
  linePeakFacePenalty: 0.5,
  lineTauEase: 0.5,
  lineSustainEase: 0.7,
  // Wave steepness from the same analytic wave equation: a flat, weak face
  // takes longer to establish wave propulsion than a steep face. Constant
  // over the window, so it never flickers the gates mid-catch.
  steepRef: 0.8,
  steepFloor: 0.5,
  steepCeil: 1.15,
  steepTauGain: 0.9,
  steepSustainGain: 0.9,
} as const;

export interface CatchGates {
  faceZone: boolean;
  heading: boolean;
  speed: boolean;
  /** Normalised margins for the hidden catchability tuning value (0..1). */
  faceMargin: number;
  headingMargin: number;
  speedMargin: number;
}

export interface CatchState {
  phase: CatchPhase;
  /** Seconds spent in the approach phase. */
  approachTime: number;
  /** Seconds propulsion has stayed established while gates hold. */
  sustainTime: number;
  /** 0..1 wave push strength ramping while gates hold. */
  propulsion: number;
  /** Player speed minus wave speed (m/s); stabilises in established propulsion. */
  relativeSpeed: number;
  /** Hidden 0..1 catchability value for tuning only; never rendered. */
  catchability: number;
  gates: CatchGates;
  waveId: string | null;
  waveSpeed: number;
  /** Time of the automatic takeoff trigger, or -1 before it fires. */
  takeoffTime: number;
}

export interface CatchPlayer {
  x: number;
  z: number;
  yaw: number;
  speed: number;
}

export interface CatchSampleLike {
  face: number;
  foam: number;
  broken: number;
}

export interface CatchStepInput {
  dt: number;
  t: number;
  player: CatchPlayer;
  wave: Wave | null;
  sample: CatchSampleLike | null;
  params: Params;
}

const NO_GATES: CatchGates = {
  faceZone: false,
  heading: false,
  speed: false,
  faceMargin: 0,
  headingMargin: 0,
  speedMargin: 0,
};

export function createCatchState(): CatchState {
  return {
    phase: "none",
    approachTime: 0,
    sustainTime: 0,
    propulsion: 0,
    relativeSpeed: 0,
    catchability: 0,
    gates: NO_GATES,
    waveId: null,
    waveSpeed: 0,
    takeoffTime: -1,
  };
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export function catchGenerosity(params: Params): number {
  return clamp(params.catchGenerosity, 0.5, 2);
}

/** Flat faces build propulsion slower; steep faces build it faster. */
export function waveSteepFactor(wave: Wave): number {
  return clamp(wave.steepness / CATCH.steepRef, CATCH.steepFloor, CATCH.steepCeil);
}

export function requiredCatchSpeed(wave: Wave, params: Params): number {
  const g = catchGenerosity(params);
  // Wave-speed-linked requirement: longer-period (faster) waves demand more
  // speed, but never more than the board can actually paddle at full drag,
  // so every wave in the set stays catchable at the stated capability.
  const waveDemand = Math.max(CATCH.minSpeed, waveSpeed(wave) * CATCH.speedRatio);
  const reachable = Math.max(CATCH.minSpeed, CATCH.reachRatio * params.paddleSpeed);
  // Cap AFTER generosity: tightening the hidden slider below 1 must make the
  // window harder without ever demanding more than full paddle throttle. For
  // g >= 1 the cap is inert (min(waveDemand, reachable) / g <= reachable), so
  // the g=1 catch anchors are bit-identical; for g < 1 the demand saturates
  // smoothly at reachable while the other window gates keep tightening.
  return Math.min(Math.min(waveDemand, reachable) / g, reachable);
}

export function headingAlignment(yaw: number): number {
  // Wave travel is +z; board forward is (sin yaw, -cos yaw), so the dot with
  // (0, 1) is -cos(yaw). Facing shore (yaw = PI) gives alignment 1.
  return -Math.cos(yaw);
}

/**
 * Signed takeoff line relative to the wave's peeling direction: +1 fully
 * toward the open shoulder (along the peel), 0 straight to shore, -1 fully
 * toward the peak/closeout. The shoulder lies on the peelDir side of the
 * lineup, so board forward.x * peelDir is positive toward the shoulder.
 */
export function takeoffLine(yaw: number, peelDir: number): number {
  return clamp(Math.sin(yaw) * (peelDir >= 0 ? 1 : -1), -1, 1);
}

export function evaluateCatchGates(
  player: CatchPlayer,
  wave: Wave,
  sample: CatchSampleLike,
  params: Params,
): CatchGates {
  const g = catchGenerosity(params);
  const line = takeoffLine(player.yaw, wave.peelDir);
  const shoulder = Math.max(0, line);
  const peak = Math.max(0, -line);
  const faceMin = (CATCH.faceMin / g) *
    (1 - CATCH.lineFaceEase * shoulder) * (1 + CATCH.linePeakFacePenalty * peak);
  const foamMax = Math.min(0.9, CATCH.foamMax * g);
  const brokenMax = Math.min(0.9, CATCH.brokenMax * g);
  const faceZone = sample.face >= faceMin && sample.foam <= foamMax && sample.broken <= brokenMax;
  const faceMargin = clamp((sample.face - faceMin) / Math.max(1e-6, 1 - faceMin), 0, 1);

  const tolBase = Math.min(CATCH.maxHeadingAngle, CATCH.headingAngle * g);
  const tol = Math.min(CATCH.maxHeadingAngle, tolBase * (1 + CATCH.lineHeadingBonus * shoulder));
  const align = headingAlignment(player.yaw);
  const heading = align >= Math.cos(tol);
  const headingMargin = clamp((align - Math.cos(tol)) / Math.max(1e-6, 1 - Math.cos(tol)), 0, 1);

  const minSpeed = requiredCatchSpeed(wave, params);
  const speed = player.speed >= minSpeed;
  const speedMargin = clamp((player.speed - minSpeed) / Math.max(1e-6, waveSpeed(wave) - minSpeed), 0, 1);

  return { faceZone, heading, speed, faceMargin, headingMargin, speedMargin };
}

export interface CatchStepResult {
  state: CatchState;
  /** True only on the step where propulsion is established and takeoff fires. */
  takeoff: boolean;
}

export function stepCatchWindow(prev: CatchState, input: CatchStepInput): CatchStepResult {
  const dt = Math.max(0, input.dt);
  const g = catchGenerosity(input.params);
  const wave = input.wave;
  if (!wave || !input.sample) {
    const decayed = prev.propulsion * Math.exp(-dt / (CATCH.propulsionTau * 1.4));
    if (prev.phase === "takeoff") {
      return {
        state: {
          ...prev,
          gates: NO_GATES,
          propulsion: decayed,
          relativeSpeed: 0,
          catchability: 0,
        },
        takeoff: false,
      };
    }
    return {
      state: {
        ...prev,
        phase: "none",
        approachTime: 0,
        sustainTime: 0,
        propulsion: decayed,
        relativeSpeed: 0,
        catchability: 0,
        gates: NO_GATES,
        waveId: null,
        waveSpeed: 0,
      },
      takeoff: false,
    };
  }

  const wSpeed = waveSpeed(wave);
  const gates = evaluateCatchGates(input.player, wave, input.sample, input.params);
  const shoulder = Math.max(0, takeoffLine(input.player.yaw, wave.peelDir));
  const allGates = gates.faceZone && gates.heading && gates.speed;
  let phase: CatchPhase = prev.phase;
  let approachTime = prev.approachTime;
  let sustainTime = prev.sustainTime;
  let propulsion = prev.propulsion;
  let takeoff = false;

  if (prev.phase === "takeoff") {
    // Takeoff latches once propulsion has established; the wave carries the
    // surfer through the automatic pop-up.
    phase = "takeoff";
    propulsion = 1;
    approachTime = prev.approachTime;
    sustainTime = prev.sustainTime;
  } else if (!allGates) {
    // Leaving the window closes it cleanly: no failure state, no penalty.
    phase = "none";
    approachTime = 0;
    sustainTime = 0;
    propulsion = prev.propulsion * Math.exp(-dt / (CATCH.propulsionTau * 1.4));
  } else {
    const steepFactor = waveSteepFactor(wave);
    const tau = (CATCH.propulsionTau / Math.sqrt(g)) *
      (1 - CATCH.lineTauEase * shoulder) *
      (1 + CATCH.steepTauGain * (1 - steepFactor));
    propulsion = prev.propulsion + (1 - prev.propulsion) * (1 - Math.exp(-dt / tau));
    if (prev.phase === "none") {
      phase = "approach";
      approachTime = dt;
      sustainTime = 0;
    } else if (prev.phase === "approach") {
      phase = "approach";
      approachTime = prev.approachTime + dt;
      sustainTime = 0;
    } else {
      phase = "propulsion";
      approachTime = prev.approachTime + dt;
      sustainTime = prev.sustainTime;
    }

    if (phase === "approach") {
      if (propulsion >= CATCH.propulsionEstablish && approachTime >= CATCH.approachMin) {
        phase = "propulsion";
        sustainTime = 0;
      }
    }
    if (phase === "propulsion") {
      if (prev.phase !== "propulsion") sustainTime = 0;
      sustainTime += dt;
      const sustainTarget = (CATCH.sustainTime / g) *
        (1 - CATCH.lineSustainEase * shoulder) *
        (1 + CATCH.steepSustainGain * (1 - steepFactor));
      if (sustainTime >= sustainTarget) {
        phase = "takeoff";
        takeoff = true;
      }
    }
  }

  const catchability = allGates
    ? clamp(Math.min(gates.faceMargin, gates.headingMargin, gates.speedMargin) * 0.5 + 0.5 * Math.min(1, propulsion), 0, 1)
    : 0;

  return {
    state: {
      phase,
      approachTime,
      sustainTime,
      propulsion,
      relativeSpeed: input.player.speed - wSpeed,
      catchability,
      gates,
      waveId: wave.id,
      waveSpeed: wSpeed,
      takeoffTime: takeoff ? input.t : prev.takeoffTime,
    },
    takeoff,
  };
}

/**
 * CPU face sample for the catch window. Uses the same analytic wave query as
 * the rendered field, but advances the peel front at `CATCH.peelScale` of the
 * wave's true peel speed so the catch window closes slightly later than the
 * visible whitewater. Crest timing, face shape and wave speed are unchanged.
 */
export function sampleCatch(wave: Wave, x: number, z: number, t: number): WaveSample {
  const peelSpeed = Math.max(0.05, wave.peelSpeed * CATCH.peelScale);
  if (peelSpeed >= wave.peelSpeed - 1e-9) return sampleWave(wave, x, z, t);
  const breakEnd = wave.breakStart + wave.shoulderLength / peelSpeed;
  const closeEnd = breakEnd + LIFECYCLE.closeDuration;
  const dissipateEnd = closeEnd + LIFECYCLE.dissipateDuration;
  const endTime = dissipateEnd;
  return sampleWave({ ...wave, peelSpeed, breakEnd, closeEnd, endTime }, x, z, t);
}

// --- Probabilistic catch (owner, 2026-12-31) --------------------------------
// The catch is not a perfect binary window. The deterministic machinery above
// decides when a catch is POSSIBLE (gates + sustained propulsion); this
// probability decides what actually happens when the window fires. Timing,
// position, angle and wave quality shift the chance smoothly - perfect timing
// on a good wave lands ~90%+, a marginal takeoff ~50%, a poor wave well timed
// ~20-30%, a closeout only a small chance. There is no hard zero except the
// absurdly early / late edges where the wave is not under the paddler at all.

export const CATCH_LUCK = {
  /** Well-timed, aligned, at-speed success base per wave quality class. */
  qualityBase: {
    closeout: 0,
    weak: 0.08,
    average: 0.325,
    good: 0.76,
    exceptional: 0.97,
  } as Readonly<Record<string, number>>,
  /** Probability curve on the 0..1 moment score (margins at the fire). */
  momentFloor: 0.25,
  momentGain: 1.15,
  momentExp: 0.85,
  /** Takeoff-line balance: the open shoulder carries more luck than the peak. */
  lineShoulderBonus: 0.3,
  linePeakPenalty: 0.25,
  /** Smooth curve clamps: never exactly zero, never certain. */
  pFloor: 0.02,
  pCeil: 0.98,
} as const;

/**
 * Continuous 0..1 success chance for the catch attempt that just reached the
 * fire point. `gates` may be omitted; the current player sample is used.
 */
export function catchProbability(
  wave: Wave,
  sample: CatchSampleLike,
  player: CatchPlayer,
  params: Params,
  gates?: CatchGates,
): number {
  const g = catchGenerosity(params);
  const base = CATCH_LUCK.qualityBase[wave.quality] ?? 0.4;
  // A quality base of 0 is the explicit "never catchable" anchor (closeout):
  // no floor applies, the probability is exactly 0.
  if (base <= 0) return 0;
  // Steeper faces hold the wall under the paddler a touch longer.
  const steep = 0.85 + 0.3 * clamp((wave.steepness - 0.3) / 0.7, 0, 1);
  const gts = gates ?? evaluateCatchGates(player, wave, sample, params);
  const moment = clamp(
    0.55 * gts.faceMargin + 0.3 * gts.speedMargin + 0.15 * gts.headingMargin,
    0,
    1,
  );
  const curve = CATCH_LUCK.momentFloor +
    CATCH_LUCK.momentGain * Math.pow(moment, CATCH_LUCK.momentExp);
  // The open shoulder is the natural line: angling along the peel carries
  // more luck, the peak/closeout side less. Smooth, never a step.
  const line = takeoffLine(player.yaw, wave.peelDir);
  const lineFactor = 1 +
    CATCH_LUCK.lineShoulderBonus * Math.max(0, line) -
    CATCH_LUCK.linePeakPenalty * Math.max(0, -line);
  const p = base * steep * curve * lineFactor;
  // Generosity lifts the whole curve smoothly (never a step).
  return clamp(p * (0.75 + 0.25 * g), CATCH_LUCK.pFloor, CATCH_LUCK.pCeil);
}
