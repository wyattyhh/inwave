// Surfer orchestrator: wires the four separated physical layers required by
// docs/movement-inertia.md:
//   intent (continuous drag guidance)
//   -> state machine (LINEUP / POSITIONING / TURNING / PADDLE / TAKEOFF)
//   -> locomotion (board speed/heading with inertia)
//   -> pose (gaze/body/posture lag, automatic pop-up)
// WaveInteraction (catch window) runs alongside and triggers TAKEOFF when
// propulsion is established. Pure TypeScript: no DOM, no Three.js.

import type { DragFrame } from "./input.ts";
import { createIntent, stepIntent, type IntentState } from "./intent.ts";
import {
  isAtShore,
  resolveState,
  shoreTargetYaw,
  type SurferState as SurferMode,
} from "./state-machine.ts";
import {
  createLocomotion,
  stepLocomotion,
  type LocomotionState,
  type WaveDrive,
} from "./movement.ts";
import {
  createCatchState,
  stepCatchWindow,
  type CatchState,
} from "./catch-window.ts";
import { createPose, stepPose, type PoseState } from "./pose.ts";
import type { Params } from "./params.ts";
import { sampleWave, waveSpeed, type Wave } from "./wave.ts";

export interface WaveFieldLike {
  activeWavesAt(t: number): readonly Wave[];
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
}

export interface SurferStepResult {
  state: SurferState;
  /** True on the single step where established propulsion fires takeoff. */
  takeoff: boolean;
}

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
  const nextCatch = catchResult.state;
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
      waveDrive = { strength: 1, driveSpeed: wSpeed * 0.82 };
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
  if (mode !== "TAKEOFF") rideWave = null;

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
  });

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
    },
    takeoff: takeoffNow,
  };
}
