// Deterministic ride capture harness (?capture=ride|gaze|exit).
//
// A reproducible capture state for review screenshots and camera-framing
// checks: the surfer is driven through a real lineup -> turn -> chase ->
// catch -> pop-up -> ride sequence with fixed-step input, a fixed wave seed
// and a pinned catch outcome, then frozen at the requested phase so the
// frame can be inspected (or screenshotted) exactly.
//
// Normal play never touches this module: it is only imported when the
// ?capture= parameter is present.
//
// Pure TypeScript: no DOM / Three.js.

import { idleFrame, type DragFrame } from "./input.ts";
import type { Params } from "./params.ts";
import {
  SCRIPT_CHASE_LEAD_M,
  SCRIPT_INPUTS,
  createScriptRunner,
  nextRideableWave,
  waveCrestTimeAt,
  type ScriptDefinition,
  type ScriptRunner,
  type ScriptStep,
} from "./script-test.ts";
import type { SurferState, WaveFieldLike } from "./surfer.ts";

export type CapturePhase = "ride" | "gaze" | "exit" | "kickout";

export const CAPTURE_PHASES: readonly CapturePhase[] = ["ride", "gaze", "exit", "kickout"];

/** Fixed simulation step for a capture run (s). */
export const CAPTURE_DT = 1 / 60;

/**
 * Steps per rendered frame while a capture is still running. The capture has
 * to reach a standing ride (about 25 s of simulation) inside the headless
 * render budget, so each rendered frame advances the simulation in fixed
 * 1/60 s steps: 360 steps = 6 s of ride per frame.
 */
export const CAPTURE_STEPS_PER_FRAME = 360;

export function isCapturePhase(value: string | null): value is CapturePhase {
  return value !== null && (CAPTURE_PHASES as readonly string[]).includes(value);
}

/** A wave is ready to chase once its crest is this close to the lineup (m). */
function waveReadyToChase(ctx: {
  waves: readonly { arrival: number; breakEnd: number; endTime: number }[];
  t: number;
}): boolean {
  const target = nextRideableWave(
    ctx.waves as Parameters<typeof nextRideableWave>[0],
    ctx.t,
  );
  if (!target) return false;
  return ctx.t >= waveCrestTimeAt(target, -SCRIPT_CHASE_LEAD_M);
}

const IDLE = "idle";

/**
 * The capture script: the shortest reliable journey from the lineup to a
 * standing ride on a right-hander, followed by the phase-specific hold.
 */
export function createCaptureScript(phase: CapturePhase): ScriptDefinition {
  const steps: ScriptStep[] = [
    {
      id: "lineup",
      label: "Capture: lineup",
      input: IDLE,
      timeout: 0.4,
    },
    {
      id: "paddle",
      label: "Capture: paddle out",
      input: SCRIPT_INPUTS.paddle!,
      timeout: 2.0,
      until: (ctx) => ctx.state.mode === "PADDLE",
    },
    {
      id: "sit",
      label: "Capture: sit up",
      input: SCRIPT_INPUTS.hold!,
      timeout: 1.0,
      until: (ctx) => ctx.state.mode === "SITTING",
    },
    {
      id: "pivot",
      label: "Capture: seated pivot",
      input: SCRIPT_INPUTS.hold!,
      timeout: 2.0,
      until: (ctx) => ctx.state.mode === "TURNING",
    },
    {
      id: "ready",
      label: "Capture: ready (shoreward)",
      input: IDLE,
      timeout: 8.0,
      until: (ctx) => ctx.state.mode === "READY",
    },
    {
      id: "wait-wave",
      label: "Capture: wait for the wave",
      input: IDLE,
      timeout: 90.0,
      until: (ctx) => waveReadyToChase(ctx),
    },
    {
      id: "chase",
      label: "Capture: chase",
      input: SCRIPT_INPUTS.paddle!,
      timeout: 3.0,
      until: (ctx) => ctx.state.mode === "CHASE",
    },
    {
      id: "catch",
      label: "Capture: catch",
      input: IDLE,
      timeout: 25.0,
      until: (ctx) => ctx.state.outcome !== null,
    },
    {
      id: "pop-up",
      label: "Capture: pop up",
      input: IDLE,
      timeout: 6.0,
      until: (ctx) => ctx.state.mode === "RIDING",
    },
  ];

  if (phase === "ride") {
    steps.push({
      id: "ride-hold",
      label: "Capture: ride (mid-ride)",
      input: IDLE,
      timeout: 2.0,
    });
  } else if (phase === "gaze") {
    steps.push(
      {
        id: "ride-hold",
        label: "Capture: settle on the wave",
        input: IDLE,
        timeout: 1.0,
      },
      {
        // Sustained look toward the wave side: for a right-hander that is a
        // look to the rider's right (toward the unbroken shoulder / wave).
        id: "gaze-wave",
        label: "Capture: gaze turn to the wave",
        input: SCRIPT_INPUTS.lookBackRight!,
        timeout: 1.2,
      },
    );
  } else if (phase === "kickout") {
    steps.push(
      {
        id: "ride-hold",
        label: "Capture: ride before the kick-out",
        input: IDLE,
        timeout: 1.5,
      },
      {
        // A deliberate over-turn kick-out: the nose carries over the back of
        // the wave and the rider ends up on the calm water behind the crest.
        // This is the harshest exit for the framing: the rider leaves the
        // wave entirely, so the camera has to keep the departed wave in
        // frame while the rider lies down prone behind it.
        id: "kickout",
        label: "Capture: kick-out (over-turn)",
        input: { dx: 160, dy: 0 },
        timeout: 20.0,
        until: (ctx) => ctx.state.mode !== "RIDING",
      },
      {
        id: "prone",
        label: "Capture: prone with the departed wave",
        input: IDLE,
        timeout: 20.0,
        until: (ctx) => ctx.state.pose.popUp <= 0.35,
      },
      {
        id: "exit-hold",
        label: "Capture: prone hold",
        input: IDLE,
        timeout: 0.6,
      },
    );
  } else {
    steps.push(
      {
        id: "ride-hold",
        label: "Capture: ride before the exit",
        input: IDLE,
        timeout: 1.5,
      },
      {
        id: "exit",
        label: "Capture: exit to prone",
        input: IDLE,
        timeout: 30.0,
        until: (ctx) =>
          ctx.state.mode !== "RIDING" && ctx.state.pose.popUp <= 0.35,
      },
      {
        id: "exit-hold",
        label: "Capture: prone with the departed wave",
        input: IDLE,
        timeout: 0.6,
      },
    );
  }
  return {
    id: `capture-${phase}`,
    name: `Capture (${phase})`,
    description: "Deterministic ride capture for camera-framing review.",
    steps,
  };
}

export interface CaptureStatus {
  phase: CapturePhase;
  /** True once the capture reached its frozen frame. */
  ready: boolean;
  /** Simulated seconds since the capture started. */
  t: number;
  /** Steps executed so far. */
  steps: number;
  /** Current rider mode at the frozen frame. */
  mode: string;
  /** Ride line at the frozen frame. */
  line: string;
  /** Reason the capture stopped ("" while running). */
  stopped: string;
  /** Per-step report of the capture script. */
  rows: ReturnType<ScriptRunner["rows"]>;
}

/**
 * Drives the capture script and reports when the requested frame is frozen.
 * The caller advances it with a fixed dt so the run is frame-rate
 * independent and reproducible.
 */
export class CaptureRun {
  readonly phase: CapturePhase;
  private readonly runner: ScriptRunner;
  private t = 0;
  private steps = 0;
  private ready = false;
  private stopped = "";
  private mode = "";
  private line = "";

  constructor(phase: CapturePhase) {
    this.phase = phase;
    this.runner = createScriptRunner(createCaptureScript(phase));
  }

  get isReady(): boolean {
    return this.ready;
  }

  get elapsed(): number {
    return this.t;
  }

  get stepCount(): number {
    return this.steps;
  }

  /** The drag frame the capture feeds into the normal surfer pipeline. */
  input(): DragFrame {
    return this.runner.running ? this.runner.input() : idleFrame();
  }

  /** Advance one fixed step. */
  step(
    state: SurferState,
    dt: number,
    params: Params,
    field: WaveFieldLike | null,
  ): void {
    if (this.ready) return;
    this.t += dt;
    this.steps += 1;
    this.mode = state.mode;
    this.line = state.riding?.line ?? "";
    this.runner.observe(state, dt, this.t, params, field);
    if (!this.runner.running) {
      this.ready = true;
      this.stopped = "script finished";
    }
  }

  status(): CaptureStatus {
    return {
      phase: this.phase,
      ready: this.ready,
      t: this.t,
      steps: this.steps,
      mode: this.mode,
      line: this.line,
      stopped: this.stopped,
      rows: this.runner.rows(),
    };
  }
}
