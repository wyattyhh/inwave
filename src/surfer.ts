// Surfer orchestrator: wires the separated physical layers required by
// docs/movement-inertia.md:
//   intent (continuous drag guidance)
//   -> state machine (LINEUP / POSITIONING / TURNING / PADDLE / TAKEOFF / RIDING)
//   -> locomotion (board speed/heading with inertia)
//   -> pose (gaze/body/posture lag, automatic pop-up)
// WaveInteraction (catch window) runs alongside and triggers TAKEOFF when
// propulsion is established. Riding adds gaze steering, trim and a gentle
// exit into automatic prone paddle-back. Pure TypeScript: no DOM, no Three.js.

import type { DragFrame } from "./input.ts";
import { createIntent, stepIntent, type IntentState } from "./intent.ts";
import {
  isAtShore,
  resolveState,
  shoreTargetYaw,
  wrapAngle,
  type SurferState as SurferMode,
} from "./state-machine.ts";
import {
  createLocomotion,
  stepLocomotion,
  type AssistDrive,
  type LocomotionState,
  type WaveDrive,
} from "./movement.ts";
import {
  createCatchState,
  stepCatchWindow,
  type CatchState,
} from "./catch-window.ts";
import { BASE_GAZE_PITCH, createPose, stepPose, type PoseState } from "./pose.ts";
import {
  RIDE,
  createRideState,
  stepRide,
  yawToward,
  type RideState,
} from "./riding.ts";
import type { Params } from "./params.ts";
import { sampleWave, waveCrestZ, waveSpeed, type Wave } from "./wave.ts";

export interface WaveFieldLike {
  activeWavesAt(t: number): readonly Wave[];
}

/** Automatic two-stroke return to the lineup anchor after a ride ends. */
export interface PaddleBackState {
  active: boolean;
  strokesDone: number;
  /** 0..1 phase inside the current stroke. */
  strokePhase: number;
  anchorX: number;
  anchorZ: number;
  /** True once both automatic strokes are finished and the board coasts in. */
  coasting: boolean;
}

export interface SurferState {
  mode: SurferMode;
  intent: IntentState;
  locomotion: LocomotionState;
  pose: PoseState;
  catch: CatchState;
  turnDisconnected: boolean;
  activeWaveId: string | null;
  rideWave: Wave | null;
  elapsed: number;
  /** Lineup anchor the automatic paddle-back returns to. */
  lineupX: number;
  lineupZ: number;
  riding: RideState | null;
  paddleBack: PaddleBackState | null;
  /** Oncoming-wave handling (M4): push over small, turtle-roll big. */
  encounter: WaveEncounter | null;
  /** Last wave already handled so it cannot trigger twice. */
  lastHandledWaveId: string | null;
}

export type WaveEncounterKind = "push-over" | "turtle-roll";

export interface WaveEncounter {
  waveId: string;
  kind: WaveEncounterKind;
  elapsed: number;
  duration: number;
  startX: number;
  startZ: number;
  endX: number;
  endZ: number;
  foamAtHit: number;
}

export interface SurferStepResult {
  state: SurferState;
  /** True on the single step where established propulsion fires takeoff. */
  takeoff: boolean;
}

export const AUTO_STROKES = 2;
export const AUTO_STROKE_DURATION = 0.85; // seconds per automatic stroke

export function createSurfer(): SurferState {
  return {
    mode: "LINEUP",
    intent: createIntent(),
    locomotion: createLocomotion(),
    pose: createPose(),
    catch: createCatchState(),
    turnDisconnected: false,
    activeWaveId: null,
    rideWave: null,
    elapsed: 0,
    lineupX: 0,
    lineupZ: 0,
    riding: null,
    paddleBack: null,
    encounter: null,
    lastHandledWaveId: null,
  };
}

interface Candidate {
  wave: Wave;
  sample: ReturnType<typeof sampleWave>;
}

function selectCatchCandidate(
  field: WaveFieldLike | null,
  t: number,
  x: number,
  z: number,
  keepId: string | null,
): Candidate | null {
  if (!field) return null;
  const waves = field.activeWavesAt(t);
  let best: Candidate | null = null;
  let bestScore = 1e-4;
  for (const wave of waves) {
    const sample = sampleWave(wave, x, z, t);
    if (keepId !== null && wave.id === keepId && (sample.face > 0.005 || sample.foam > 0.005)) {
      return { wave, sample };
    }
    const score = sample.face * (1 - Math.min(1, sample.foam)) + 0.02 * sample.steepness;
    if (score > bestScore) {
      bestScore = score;
      best = { wave, sample };
    }
  }
  return best;
}

function stepPaddleBack(
  prev: SurferState,
  input: DragFrame,
  step: number,
  t: number,
  params: Params,
  intent: IntentState,
  turnDisconnected: boolean,
  pb: PaddleBackState,
): SurferStepResult {
  const dx = pb.anchorX - prev.locomotion.x;
  const dz = pb.anchorZ - prev.locomotion.z;
  const dist = Math.hypot(dx, dz);

  // Two automatic strokes: push during each stroke, then coast toward the
  // lineup anchor. No more strokes are added after the second one.
  let strokesDone = pb.strokesDone;
  let strokePhase = pb.strokePhase;
  let coasting = pb.coasting;
  if (!coasting) {
    strokePhase += step / AUTO_STROKE_DURATION;
    while (strokePhase >= 1 && strokesDone < AUTO_STROKES) {
      strokesDone++;
      strokePhase -= 1;
    }
    if (strokesDone >= AUTO_STROKES) {
      coasting = true;
      strokePhase = 0;
    }
  }
  const stroking = !coasting && strokesDone < AUTO_STROKES;
  const pull = stroking ? Math.max(0, Math.sin(strokePhase * Math.PI)) : 0;

  const remainingStrokes = Math.max(
    0.15,
    (AUTO_STROKES - strokesDone - (stroking ? strokePhase : 0)) * AUTO_STROKE_DURATION,
  );
  let targetSpeed = 0;
  if (stroking) {
    const base = clamp(dist / Math.max(0.45, remainingStrokes), 0.25, 5.5);
    targetSpeed = base * (0.55 + 0.75 * pull);
  } else if (dist > 0.32) {
    // Ease off into the anchor instead of shooting past it.
    targetSpeed = clamp(dist * 1.1, 0.2, 3.2);
  }
  if (dist <= 0.32) targetSpeed = 0;

  const desiredYaw = dist > 0.06 ? yawToward(dx, dz) : prev.locomotion.yaw;
  const headingDot = Math.cos(wrapAngle(desiredYaw - prev.locomotion.yaw));
  targetSpeed *= clamp(headingDot, 0.12, 1);
  const assist: AssistDrive = {
    targetSpeed,
    desiredYaw,
    maxYawRate: params.turnRate * 1.6,
    effort: stroking ? 0.35 + 0.7 * pull : 0.04,
    speedTauUp: 0.55,
    speedTauDown: 0.55,
    yawTau: 0.35,
  };
  let locomotion = stepLocomotion(prev.locomotion, {
    intent,
    mode: "PADDLE",
    dt: step,
    params,
    waveDrive: null,
    assist,
  });

  let mode: SurferMode = "PADDLE";
  let nextPaddleBack: PaddleBackState | null = {
    active: true,
    strokesDone,
    strokePhase,
    anchorX: pb.anchorX,
    anchorZ: pb.anchorZ,
    coasting,
  };
  if (!stroking && dist <= 0.32 && locomotion.speed <= 0.75) {
    // Settled back at the lineup anchor: hold position exactly (idle anchor).
    locomotion = {
      ...locomotion,
      x: pb.anchorX,
      z: pb.anchorZ,
      yaw: 0,
      speed: 0,
      acceleration: 0,
      yawRate: 0,
      effort: 0,
      turnCompleted: false,
    };
    mode = "LINEUP";
    nextPaddleBack = null;
  }

  const pose = stepPose(prev.pose, {
    dt: step,
    mode,
    catchPhase: "none",
    boardYaw: locomotion.yaw,
    desiredYaw: locomotion.yaw,
    yawRate: locomotion.yawRate,
    speed: locomotion.speed,
    acceleration: locomotion.acceleration,
    effort: locomotion.effort,
    maxTurnRate: params.turnRate,
    gazePitchTarget: BASE_GAZE_PITCH,
    trimTarget: 0,
  });

  return {
    state: {
      mode,
      intent,
      locomotion,
      pose,
      catch: createCatchState(),
      turnDisconnected,
      activeWaveId: null,
      rideWave: null,
      elapsed: prev.elapsed + step,
      lineupX: pb.anchorX,
      lineupZ: pb.anchorZ,
      riding: null,
      paddleBack: nextPaddleBack,
      encounter: null,
      lastHandledWaveId: prev.lastHandledWaveId,
    },
    takeoff: false,
  };
}

function stepRidingSurfer(
  prev: SurferState,
  input: DragFrame,
  step: number,
  t: number,
  field: WaveFieldLike | null,
  params: Params,
  intent: IntentState,
  turnDisconnected: boolean,
): SurferStepResult {
  const wave = prev.rideWave ?? selectCatchCandidate(
    field,
    t,
    prev.locomotion.x,
    prev.locomotion.z,
    prev.activeWaveId,
  )?.wave ?? null;
  const sample = wave ? sampleWave(wave, prev.locomotion.x, prev.locomotion.z, t) : null;

  // Continuous look offset: horizontal drag turns the gaze (left/right of
  // shore), vertical drag looks down/up and shifts weight (trim).
  const active = input.active;
  const lookX = active ? input.dirX * input.distance : 0;
  const lookY = active ? input.dirY * input.distance : 0;
  const gazeTargetYaw = wrapAngle(Math.PI + lookX * params.gazeYawRange);
  // Standing eye line sits a little below the horizon so the board nose
  // leads the frame; pulling down looks all the way onto the deck and feet.
  const gazeTargetPitch = clamp(
    BASE_GAZE_PITCH + 0.16 + lookY * params.gazePitchRange * 1.35,
    -0.12,
    1.2,
  );
  const trimInput = clamp(-lookY, -1, 1);

  const ridePrev = prev.riding ?? createRideState(t);
  const rideResult = stepRide(ridePrev, {
    dt: step,
    t,
    x: prev.locomotion.x,
    z: prev.locomotion.z,
    yaw: prev.locomotion.yaw,
    gazeYaw: prev.pose.gazeYaw,
    trimInput,
    wave,
    sample,
    params,
  });
  const ride = rideResult.state;

  if (rideResult.exit || !wave) {
    // Gentle end of ride: prone automatic two-stroke paddle back to lineup.
    const pb: PaddleBackState = {
      active: true,
      strokesDone: 0,
      strokePhase: 0,
      anchorX: prev.lineupX,
      anchorZ: prev.lineupZ,
      coasting: false,
    };
    const base: SurferState = {
      ...prev,
      mode: "PADDLE",
      rideWave: null,
      catch: createCatchState(),
      riding: null,
      paddleBack: pb,
      activeWaveId: null,
    };
    return stepPaddleBack(base, input, step, t, params, intent, turnDisconnected, pb);
  }

  const assist: AssistDrive = {
    targetSpeed: ride.targetSpeed,
    desiredYaw: ride.targetYaw,
    maxYawRate: params.turnRate * RIDE.maxYawRateScale,
    effort: 0.06,
    speedTauUp: RIDE.accelTau,
    speedTauDown: RIDE.decelTau,
    yawTau: RIDE.yawTau,
  };
  const locomotion = stepLocomotion(prev.locomotion, {
    intent,
    mode: "RIDING",
    dt: step,
    params,
    waveDrive: null,
    assist,
  });

  const pose = stepPose(prev.pose, {
    dt: step,
    mode: "RIDING",
    catchPhase: "none",
    boardYaw: locomotion.yaw,
    desiredYaw: gazeTargetYaw,
    yawRate: locomotion.yawRate,
    speed: locomotion.speed,
    acceleration: locomotion.acceleration,
    effort: locomotion.effort,
    maxTurnRate: params.turnRate,
    gazePitchTarget: gazeTargetPitch,
    trimTarget: ride.trim,
  });

  return {
    state: {
      mode: "RIDING",
      intent,
      locomotion,
      pose,
      catch: createCatchState(),
      turnDisconnected,
      activeWaveId: wave.id,
      rideWave: wave,
      elapsed: prev.elapsed + step,
      lineupX: prev.lineupX,
      lineupZ: prev.lineupZ,
      riding: ride,
      paddleBack: null,
      encounter: null,
      lastHandledWaveId: prev.lastHandledWaveId,
    },
    takeoff: false,
  };
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

const ENCOUNTER = {
  pushOverDuration: 1.15,
  turtleDuration: 2.4,
  triggerAhead: 5.5,
  triggerPast: 0.9,
} as const;

interface OncomingHit {
  wave: Wave;
  sample: ReturnType<typeof sampleWave>;
  kind: WaveEncounterKind;
}

/** Find an unhandled oncoming wave crest about to reach a paddling-out surfer. */
function findOncomingWave(
  field: WaveFieldLike,
  prev: SurferState,
  t: number,
  params: Params,
): OncomingHit | null {
  const waves = field.activeWavesAt(t);
  const x = prev.locomotion.x;
  const z = prev.locomotion.z;
  let best: OncomingHit | null = null;
  let bestDist = Infinity;
  for (const wave of waves) {
    if (wave.id === prev.lastHandledWaveId) continue;
    if (t > wave.endTime) continue;
    const gap = waveCrestZ(wave, t) - z;
    if (gap < -ENCOUNTER.triggerAhead || gap > ENCOUNTER.triggerPast) continue;
    const sample = sampleWave(wave, x, z, t);
    if (sample.height < 0.1 && Math.abs(gap) > 0.6) continue;
    const dist = Math.abs(gap + 1.4);
    if (dist >= bestDist) continue;
    bestDist = dist;
    best = {
      wave,
      sample,
      kind: wave.height > params.pushOverHeight ? "turtle-roll" : "push-over",
    };
  }
  return best;
}

function stepEncounter(
  prev: SurferState,
  input: DragFrame,
  step: number,
  t: number,
  params: Params,
  intent: IntentState,
  turnDisconnected: boolean,
  enc: WaveEncounter,
): SurferStepResult {
  const elapsed = enc.elapsed + step;
  const duration = Math.max(0.1, enc.duration);
  const k = clamp(elapsed / duration, 0, 1);
  const ease = k * k * (3 - 2 * k);
  const x = enc.startX + (enc.endX - enc.startX) * ease;
  const z = enc.startZ + (enc.endZ - enc.startZ) * ease;
  const yaw = prev.locomotion.yaw;
  const turtle = enc.kind === "turtle-roll";
  const locomotion: LocomotionState = {
    ...prev.locomotion,
    x,
    z,
    yaw,
    yawRate: 0,
    speed: 0,
    acceleration: 0,
    effort: turtle ? 0.12 : 0.34,
    turnCompleted: false,
  };
  const poseRaw = stepPose(prev.pose, {
    dt: step,
    mode: prev.mode,
    catchPhase: "none",
    boardYaw: yaw,
    desiredYaw: yaw,
    yawRate: 0,
    speed: 0,
    acceleration: 0,
    effort: turtle ? 0.12 : 0.34,
    maxTurnRate: params.turnRate,
    gazePitchTarget: BASE_GAZE_PITCH,
    trimTarget: 0,
  });
  // Turtle-roll sweeps one clean 360-degree roll under the wave; push-over
  // stays upright and just bobs over the crest.
  const roll = turtle ? ease * Math.PI * 2 : 0;
  const pose = { ...poseRaw, roll, popUp: 0 };

  if (k < 1) {
    return {
      state: {
        mode: prev.mode,
        intent,
        locomotion,
        pose,
        catch: createCatchState(),
        turnDisconnected,
        activeWaveId: null,
        rideWave: null,
        elapsed: prev.elapsed + step,
        lineupX: prev.lineupX,
        lineupZ: prev.lineupZ,
        riding: null,
        paddleBack: null,
        encounter: { ...enc, elapsed },
        lastHandledWaveId: enc.waveId,
      },
      takeoff: false,
    };
  }

  // Encounter finished: prone again. If the wave shoved us off the anchor,
  // automatic two-stroke repositioning paddles back out to the lineup.
  const displaced = Math.hypot(x - prev.lineupX, z - prev.lineupZ);
  const nextPose = { ...pose, roll: 0, popUp: 0 };
  if (displaced > 0.12) {
    const pb: PaddleBackState = {
      active: true,
      strokesDone: 0,
      strokePhase: 0,
      anchorX: prev.lineupX,
      anchorZ: prev.lineupZ,
      coasting: false,
    };
    const recovered: SurferState = {
      mode: "PADDLE",
      intent,
      locomotion: { ...locomotion, speed: 0.1, effort: 0.1 },
      pose: nextPose,
      catch: createCatchState(),
      turnDisconnected,
      activeWaveId: null,
      rideWave: null,
      elapsed: prev.elapsed + step,
      lineupX: prev.lineupX,
      lineupZ: prev.lineupZ,
      riding: null,
      paddleBack: pb,
      encounter: null,
      lastHandledWaveId: enc.waveId,
    };
    return { state: recovered, takeoff: false };
  }
  return {
    state: {
      mode: "LINEUP",
      intent,
      locomotion: {
        ...locomotion,
        x: prev.lineupX,
        z: prev.lineupZ,
        yaw,
        speed: 0,
        acceleration: 0,
        yawRate: 0,
        effort: 0,
      },
      pose: nextPose,
      catch: createCatchState(),
      turnDisconnected,
      activeWaveId: null,
      rideWave: null,
      elapsed: prev.elapsed + step,
      lineupX: prev.lineupX,
      lineupZ: prev.lineupZ,
      riding: null,
      paddleBack: null,
      encounter: null,
      lastHandledWaveId: enc.waveId,
    },
    takeoff: false,
  };
}

function beginEncounter(
  prev: SurferState,
  input: DragFrame,
  step: number,
  t: number,
  params: Params,
  intent: IntentState,
  turnDisconnected: boolean,
  hit: OncomingHit,
): SurferStepResult {
  const turtle = hit.kind === "turtle-roll";
  const x = prev.locomotion.x;
  const z = prev.locomotion.z;
  const foamBoost = 1 + 0.35 * clamp(hit.sample.foam, 0, 1);
  const push = (turtle
    ? clamp(hit.wave.height * 1.35, 0.9, 2.8)
    : clamp(hit.wave.height * 0.55, 0.15, 0.95)) * foamBoost;
  const encounter: WaveEncounter = {
    waveId: hit.wave.id,
    kind: hit.kind,
    elapsed: 0,
    duration: turtle ? ENCOUNTER.turtleDuration : ENCOUNTER.pushOverDuration,
    startX: x,
    startZ: z,
    endX: x,
    endZ: z + push, // wave travel is +z (shoreward): pushes the paddler back
    foamAtHit: clamp(hit.sample.foam, 0, 1),
  };
  const base: SurferState = {
    ...prev,
    mode: turtle ? "TURTLE_ROLL" : "PUSH_OVER",
    catch: createCatchState(),
    activeWaveId: null,
    rideWave: null,
    riding: null,
    paddleBack: null,
    encounter,
    lastHandledWaveId: hit.wave.id,
  };
  return stepEncounter(base, input, step, t, params, intent, turnDisconnected, encounter);
}

export function stepSurfer(
  prev: SurferState,
  input: DragFrame,
  dt: number,
  t: number,
  field: WaveFieldLike | null,
  params: Params,
): SurferStepResult {
  const step = Math.max(0, dt);
  if (step <= 0) return { state: prev, takeoff: false };

  const intent = stepIntent(prev.intent, input, step);

  // Turn disconnect edge: a completed down-drag consumes the gesture until
  // the pointer leaves the down sector (release or fresh up/diagonal drag).
  let turnDisconnected = input.action === "turn" ? prev.turnDisconnected : false;

  // Automatic oncoming-wave handling owns the board until it finishes.
  if (
    (prev.mode === "PUSH_OVER" || prev.mode === "TURTLE_ROLL") &&
    prev.encounter
  ) {
    return stepEncounter(prev, input, step, t, params, intent, turnDisconnected, prev.encounter);
  }

  if (prev.mode === "RIDING") {
    return stepRidingSurfer(prev, input, step, t, field, params, intent, turnDisconnected);
  }

  // Oncoming waves are handled mid-length style while paddling back out
  // (board pointing seaward, or the automatic return in progress). Waiting
  // idle in LINEUP never triggers this, so idling stays drift-free.
  const paddlingOut = Boolean(prev.paddleBack?.active) ||
    ((prev.mode === "PADDLE" || prev.mode === "POSITIONING") &&
      input.active &&
      Math.cos(prev.locomotion.yaw) > 0.25);
  if (paddlingOut && field) {
    const hit = findOncomingWave(field, prev, t, params);
    if (hit) {
      return beginEncounter(prev, input, step, t, params, intent, turnDisconnected, hit);
    }
  }

  // Automatic paddle-back runs on idle input; any fresh drag lets the player
  // take over again immediately (no lock-out, seamless loop).
  if (prev.mode === "PADDLE" && prev.paddleBack?.active) {
    if (!input.active) {
      return stepPaddleBack(
        prev,
        input,
        step,
        t,
        params,
        intent,
        turnDisconnected,
        prev.paddleBack,
      );
    }
    prev = { ...prev, paddleBack: null };
  }

  // Ride release after the caught wave dissipates: no failure, just float.
  let baseMode: SurferMode = prev.mode;
  let baseCatch = prev.catch;
  let baseRideWave = prev.rideWave;
  if (prev.mode === "TAKEOFF" && (!prev.rideWave || t > prev.rideWave.endTime)) {
    baseMode = "LINEUP";
    baseCatch = createCatchState();
    baseRideWave = null;
  }

  // WaveInteraction: pick the wave whose face the surfer is on (keep the
  // current wave stable while the window is open).
  let candidate: Candidate | null = null;
  if (baseMode === "TAKEOFF" && baseRideWave) {
    candidate = {
      wave: baseRideWave,
      sample: sampleWave(baseRideWave, prev.locomotion.x, prev.locomotion.z, t),
    };
  } else {
    const keepId = baseCatch.phase !== "none" ? baseCatch.waveId : null;
    candidate = selectCatchCandidate(
      field,
      t,
      prev.locomotion.x,
      prev.locomotion.z,
      keepId,
    );
  }

  const catchResult = stepCatchWindow(baseCatch, {
    dt: step,
    t,
    player: {
      x: prev.locomotion.x,
      z: prev.locomotion.z,
      yaw: prev.locomotion.yaw,
      speed: prev.locomotion.speed,
    },
    wave: candidate ? candidate.wave : null,
    sample: candidate ? candidate.sample : null,
    params,
  });
  let nextCatch = catchResult.state;
  const takeoffNow = catchResult.takeoff;

  // State machine.
  const modePre = resolveState(baseMode, {
    action: input.action,
    turnDisconnected,
    turnAtShore: isAtShore(prev.locomotion.yaw),
    takeoff: takeoffNow,
  });

  // Wave propulsion from the catch window drives the board with inertia.
  let waveDrive: WaveDrive | null = null;
  if (candidate && nextCatch.phase !== "none") {
    const wSpeed = nextCatch.waveSpeed || waveSpeed(candidate.wave);
    if (nextCatch.phase === "takeoff") {
      waveDrive = { strength: 1, driveSpeed: wSpeed * 1.18 };
    } else {
      waveDrive = {
        strength: nextCatch.propulsion,
        driveSpeed: wSpeed * (0.55 + 0.25 * nextCatch.propulsion),
      };
    }
  }

  const locomotion = stepLocomotion(prev.locomotion, {
    intent,
    mode: modePre,
    dt: step,
    params,
    waveDrive,
  });

  let mode: SurferMode = modePre;
  if (locomotion.turnCompleted) {
    turnDisconnected = true;
    mode = resolveState(modePre, {
      action: input.action,
      turnDisconnected: true,
      turnAtShore: true,
      takeoff: takeoffNow,
    });
  }
  if (takeoffNow) {
    mode = "TAKEOFF";
    turnDisconnected = input.action === "turn" ? true : false;
  }

  let rideWave = baseRideWave;
  if (takeoffNow && candidate) rideWave = candidate.wave;
  if (mode !== "TAKEOFF" && mode !== "RIDING") rideWave = null;

  // Pose layer: gaze leads, body delays, board follows by inertia.
  let desiredYaw = locomotion.yaw;
  if (mode === "TURNING") {
    // Gaze leads the board by a readable, bounded angle so the board visibly
    // sweeps its heading through frame instead of the camera snapping away.
    const target = shoreTargetYaw(locomotion.yaw);
    const diff = wrapAngle(target - locomotion.yaw);
    desiredYaw = wrapAngle(locomotion.yaw + Math.sign(diff) * Math.min(Math.abs(diff), 0.62));
  } else if (mode === "POSITIONING") {
    desiredYaw = locomotion.yaw + intent.lateral * 0.55;
  }
  const pose = stepPose(prev.pose, {
    dt: step,
    mode,
    catchPhase: nextCatch.phase,
    boardYaw: locomotion.yaw,
    desiredYaw,
    yawRate: locomotion.yawRate,
    speed: locomotion.speed,
    acceleration: locomotion.acceleration,
    effort: locomotion.effort,
    maxTurnRate: params.turnRate,
    gazePitchTarget: BASE_GAZE_PITCH,
    trimTarget: 0,
  });

  // Automatic pop-up settles from TAKEOFF into standing RIDING once the
  // viewpoint has risen to standing height.
  let nextRiding = prev.riding;
  if (mode === "TAKEOFF" && pose.popUp >= RIDE.popupThreshold && rideWave) {
    mode = "RIDING";
    nextRiding = createRideState(t);
    nextCatch = createCatchState();
  }

  let lineupX = prev.lineupX;
  let lineupZ = prev.lineupZ;
  if (mode === "LINEUP" && locomotion.speed === 0) {
    lineupX = locomotion.x;
    lineupZ = locomotion.z;
  }

  return {
    state: {
      mode,
      intent,
      locomotion,
      pose,
      catch: nextCatch,
      turnDisconnected,
      activeWaveId: candidate ? candidate.wave.id : null,
      rideWave,
      elapsed: prev.elapsed + step,
      lineupX,
      lineupZ,
      riding: mode === "RIDING" ? nextRiding : null,
      paddleBack: null,
      encounter: null,
      lastHandledWaveId: prev.lastHandledWaveId,
    },
    takeoff: takeoffNow,
  };
}
