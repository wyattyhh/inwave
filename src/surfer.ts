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
import { sampleWave, waveSpeed, type Wave } from "./wave.ts";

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
  } else if (dist > 0.12) {
    targetSpeed = clamp(dist / 1.4, 0.2, 3.2);
  }
  if (dist <= 0.25) targetSpeed = 0;

  const desiredYaw = dist > 0.06 ? yawToward(dx, dz) : prev.locomotion.yaw;
  const headingDot = Math.cos(wrapAngle(desiredYaw - prev.locomotion.yaw));
  targetSpeed *= clamp(headingDot, 0.12, 1);
  const assist: AssistDrive = {
    targetSpeed,
    desiredYaw,
    maxYawRate: params.turnRate * 1.6,
    effort: stroking ? 0.35 + 0.7 * pull : 0.04,
    speedTauUp: 0.55,
    speedTauDown: 1.2,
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
  if (!stroking && dist <= 0.22 && locomotion.speed <= 0.65) {
    // Settled back at the lineup anchor: hold position exactly (idle anchor).
    locomotion = {
      ...locomotion,
      x: pb.anchorX,
      z: pb.anchorZ,
      speed: 0,
      acceleration: 0,
      yawRate: 0,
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
    },
    takeoff: false,
  };
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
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

  if (prev.mode === "RIDING") {
    return stepRidingSurfer(prev, input, step, t, field, params, intent, turnDisconnected);
  }

  // Automatic paddle-back runs on idle input; any fresh drag lets the player
  // take over again immediately.
  if (prev.mode === "PADDLE" && prev.paddleBack?.active) {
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
    desiredYaw = shoreTargetYaw(locomotion.yaw);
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
    },
    takeoff: takeoffNow,
  };
}
