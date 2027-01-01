// Scripted movement test harness (?script=perfect-wave).
//
// Deterministic perfect wave + scripted DragFrame inputs run through the real
// stepSurfer pipeline (input -> intent -> state machine -> locomotion -> pose).
// Every scripted step asserts state, heading and gaze, plus movement-specific
// signals, and the run reports a flat pass/fail list.
//
// Pure TS: no DOM, no Three.js, no wall clock, no unseeded randomness. The
// catch outcome is pinned for the perfect ride / forced weak glide so the
// harness stays deterministic across runs; the probabilistic sampler itself
// is covered by the regular test suite.

import { buildDragFrame, idleFrame, referenceDistance, type DragFrame } from "./input.ts";
import { DEFAULT_PARAMS, type Params } from "./params.ts";
import { CAMERA_LOOK, RIDING_LOOK, stepCameraLook, type CameraLookResult } from "./camera-look.ts";
import { BASE_GAZE_PITCH } from "./pose.ts";
import { RIDE, createRideState } from "./riding.ts";
import { STEERING } from "./steering.ts";
import { SHORE_YAW, SURFER_STATES, wrapAngle } from "./state-machine.ts";
import {
  createSurfer,
  recommendedTakeoffAngle,
  setOutcomeOverride,
  stepSurfer,
  type CatchOutcome,
  type SurferState,
  type WaveFieldLike,
} from "./surfer.ts";
import {
  createWave,
  waveCrestZ,
  waveSpeed,
  waveStartTime,
  type Wave,
  type WaveSpec,
} from "./wave.ts";

export const PERFECT_SCRIPT_NAME = "perfect-wave";
export const PERFECT_SCRIPT_SEED = "perfect-wave";
export const SCRIPT_DT = 1 / 60;
export const SCRIPT_VIEW = 320;

/** Deterministic "perfect wave": long clean shoulder, slow peel, steep face. */
export const PERFECT_WAVE_SPEC: WaveSpec = {
  id: "perfect-0",
  seed: PERFECT_SCRIPT_SEED,
  arrival: 22,
  height: 1.7,
  period: 11,
  peelAngle: 55,
  peelSpeed: 0.6,
  steepness: 0.85,
  shoulderLength: 70,
  consistency: 0.95,
  peakX: 8,
  peelDir: -1,
  quality: "exceptional",
  setIndex: 0,
  indexInSet: 0,
  setSize: 1,
};

export function createPerfectWave(): Wave {
  return createWave({ ...PERFECT_WAVE_SPEC });
}

/** One-wave deterministic field, matching the real field's visible band. */
export function createPerfectWaveField(wave: Wave = createPerfectWave()): WaveFieldLike {
  return {
    activeWavesAt: (t: number): readonly Wave[] =>
      t >= waveStartTime(wave) && t <= wave.endTime && waveCrestZ(wave, t) <= 50 ? [wave] : [],
  };
}

// --- Scripted drag frames (fixed viewport, fixed pointer speed) -------------

/** The viewport the scripted drag frames are built for. */
export const SCRIPT_VIEWPORT = 320;

const frame = (dx: number, dy: number): DragFrame =>
  buildDragFrame(true, dx, dy, 180, SCRIPT_VIEW);

const inputIdle = (): DragFrame => idleFrame();
const inputUp = (): DragFrame => frame(0, -200);
const inputDown = (): DragFrame => frame(0, 200);
const inputDownRight = (): DragFrame => frame(80, 200);
const inputRight = (): DragFrame => frame(200, 0);
const inputLeft = (): DragFrame => frame(-200, 0);
const inputUpRight = (): DragFrame => frame(180, -180);
const inputUpLeft = (): DragFrame => frame(-180, -180);

/**
 * Owner steering model: the look is proportional to the swipe and it STAYS
 * where the player left it - there is no auto re-centre. A scripted look
 * therefore has to be steered back explicitly: release the press, then
 * counter-swipe exactly as far as the look travelled.
 */
const SCRIPT_REF_PX = referenceDistance(SCRIPT_VIEWPORT);
const lookBackInput = (sign: number) => (phaseT: number, state: SurferState): DragFrame => {
  if (phaseT < 0.3) return frame(sign * 60, 0);
  if (phaseT < 0.35) return idleFrame(); // release the press before re-aiming
  const steering = state.riding?.steering;
  // The counter-swipe is sized ONCE, from the look held when the press
  // started: a swipe is measured from the press point, so its size must not
  // change while the press is held.
  const base = phaseT < 0.4 ? (steering?.look ?? 0) : (steering?.pressLook ?? 0);
  const px = (-base / STEERING.lookGain) * SCRIPT_REF_PX;
  return frame(Math.max(-260, Math.min(260, px)), 0);
};

// --- Report model -----------------------------------------------------------

export type ScriptAspect = "state" | "heading" | "gaze" | "signal" | "invariant";

export interface ScriptCheck {
  scenario: string;
  stepId: string;
  stepLabel: string;
  aspect: ScriptAspect;
  name: string;
  pass: boolean;
  detail: string;
}

export interface ScriptStepReport {
  scenario: string;
  id: string;
  label: string;
  startT: number;
  endT: number;
  duration: number;
  ticks: number;
  passed: boolean;
  checks: ScriptCheck[];
}

export interface ScriptReport {
  script: typeof PERFECT_SCRIPT_NAME;
  seed: string;
  ok: boolean;
  checks: ScriptCheck[];
  steps: ScriptStepReport[];
  passed: number;
  failed: number;
  simSeconds: number;
  summary: string;
}

export interface ScriptRunOptions {
  params?: Params;
  dt?: number;
}

interface CheckResult {
  pass: boolean;
  detail: string;
}

function ok(pass: boolean, detail: string): CheckResult {
  return { pass, detail };
}

function fmt(n: number, digits = 3): string {
  return Number.isFinite(n) ? n.toFixed(digits) : String(n);
}

/** Distance from the shore-facing heading (+/-PI). */
/**
 * How far the board heading may travel while a look is chasing the route:
 * the board+wave derived alignment rate over the step, plus the board's own
 * inertia margin (the board follows the route, it does not jump to it).
 */
function lookSteerBound(c: ExpectContext): number {
  const rate = c.end.riding?.steering?.alignRate ?? 0;
  return rate * c.duration + 0.25;
}

function shoreErr(yaw: number): number {
  return Math.abs(Math.abs(wrapAngle(yaw)) - Math.PI);
}

/** Signed heading offset from straight-to-shore (+ toward the right-hander shoulder). */
function shoreOffset(yaw: number): number {
  return wrapAngle(yaw - Math.PI);
}

// --- Per-step metrics and invariants ---------------------------------------

interface PhaseMetrics {
  minYaw: number;
  maxYaw: number;
  minGaze: number;
  maxGaze: number;
  minGazePitch: number;
  maxGazePitch: number;
  maxGlance: number;
  minSpeed: number;
  maxSpeed: number;
  maxPop: number;
  maxSit: number;
  maxKick: number;
  maxPivot: number;
  maxRoll: number;
  maxTrim: number;
  minTrim: number;
  maxWeightShift: number;
  minWeightShift: number;
  maxAbsYawRate: number;
  maxChaseAngle: number;
  minChaseAngle: number;
  /** Max wrapped per-frame gaze yaw step (rad). */
  maxGazeStep: number;
  /** Max per-frame stabilised camera yaw step (rad). */
  maxCameraStep: number;
  /** Max per-frame stabilised camera FOV step (deg). */
  maxCameraFovStep: number;
  /** Max camera yaw step in the 1.5 s after the ride ends (rad). */
  maxExitCameraStep: number;
  /** Max camera FOV step in the 1.5 s after the ride ends (deg). */
  maxExitCameraFovStep: number;
  /** Max per-frame steering look step (rad). */
  maxSteeringLookStep: number;
  /** |look| (rad) when the sustained-look onset angle was first crossed. */
  onsetAngleSeen: number | null;
  /** Step-relative time when the onset angle was first crossed (s). */
  onsetCrossT: number | null;
  /** Seconds from crossing the onset angle to the route starting to move. */
  steeringOnsetT: number | null;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  modes: Set<string>;
  lines: Set<string>;
  outcomes: Set<string>;
  catchPhases: Set<string>;
  violations: string[];
}

function newMetrics(state: SurferState): PhaseMetrics {
  const m: PhaseMetrics = {
    minYaw: state.locomotion.yaw,
    maxYaw: state.locomotion.yaw,
    minGaze: state.pose.gazeYaw,
    maxGaze: state.pose.gazeYaw,
    minGazePitch: state.pose.gazePitch,
    maxGazePitch: state.pose.gazePitch,
    maxGlance: Math.abs(state.pose.glanceYaw),
    minSpeed: state.locomotion.speed,
    maxSpeed: state.locomotion.speed,
    maxPop: state.pose.popUp,
    maxSit: state.pose.sit,
    maxKick: state.pose.kick,
    maxPivot: state.pose.pivot,
    maxRoll: state.pose.roll,
    maxTrim: state.riding?.trim ?? 0,
    minTrim: state.riding?.trim ?? 0,
    maxWeightShift: state.pose.weightShift,
    minWeightShift: state.pose.weightShift,
    maxAbsYawRate: Math.abs(state.locomotion.yawRate),
    maxChaseAngle: state.chaseAngle,
    minChaseAngle: state.chaseAngle,
    maxGazeStep: 0,
    maxCameraStep: 0,
    maxCameraFovStep: 0,
    maxExitCameraStep: 0,
    maxExitCameraFovStep: 0,
    maxSteeringLookStep: 0,
    onsetAngleSeen: null,
    onsetCrossT: null,
    steeringOnsetT: null,
    minX: state.locomotion.x,
    maxX: state.locomotion.x,
    minZ: state.locomotion.z,
    maxZ: state.locomotion.z,
    modes: new Set([state.mode]),
    lines: new Set(state.riding ? [state.riding.line] : []),
    outcomes: new Set(state.outcome ? [state.outcome] : []),
    catchPhases: new Set([state.catch.phase]),
    violations: [],
  };
  return m;
}

function noteViolation(m: PhaseMetrics, message: string): void {
  if (m.violations.length < 5 && !m.violations.includes(message)) m.violations.push(message);
}

function recordMetrics(m: PhaseMetrics, s: SurferState, t: number, params: Params): void {
  const loco = s.locomotion;
  const pose = s.pose;
  if (!(SURFER_STATES as readonly string[]).includes(s.mode)) {
    noteViolation(m, `t=${fmt(t, 2)} unknown mode ${String(s.mode)}`);
  }
  const finite: Array<[string, number]> = [
    ["x", loco.x],
    ["z", loco.z],
    ["yaw", loco.yaw],
    ["yawRate", loco.yawRate],
    ["speed", loco.speed],
    ["gazeYaw", pose.gazeYaw],
    ["gazePitch", pose.gazePitch],
    ["popUp", pose.popUp],
    ["sit", pose.sit],
    ["roll", pose.roll],
  ];
  for (const [name, value] of finite) {
    if (!Number.isFinite(value)) noteViolation(m, `t=${fmt(t, 2)} non-finite ${name}=${String(value)}`);
  }
  if (Math.abs(loco.yawRate) > params.turnRate + 1e-6) {
    noteViolation(m, `t=${fmt(t, 2)} yawRate ${fmt(loco.yawRate)} exceeds turnRate ${fmt(params.turnRate)}`);
  }
  if (loco.speed < -1e-9) {
    noteViolation(m, `t=${fmt(t, 2)} negative speed ${fmt(loco.speed)}`);
  }
  if (Math.abs(wrapAngle(pose.boardYaw - loco.yaw)) > 1e-6) {
    noteViolation(m, `t=${fmt(t, 2)} pose.boardYaw ${fmt(pose.boardYaw)} != locomotion.yaw ${fmt(loco.yaw)}`);
  }
  if (pose.popUp < -1e-6 || pose.popUp > 1 + 1e-6) {
    noteViolation(m, `t=${fmt(t, 2)} popUp out of 0..1: ${fmt(pose.popUp)}`);
  }

  m.minYaw = Math.min(m.minYaw, loco.yaw);
  m.maxYaw = Math.max(m.maxYaw, loco.yaw);
  m.minGaze = Math.min(m.minGaze, pose.gazeYaw);
  m.maxGaze = Math.max(m.maxGaze, pose.gazeYaw);
  m.minGazePitch = Math.min(m.minGazePitch, pose.gazePitch);
  m.maxGazePitch = Math.max(m.maxGazePitch, pose.gazePitch);
  m.maxGlance = Math.max(m.maxGlance, Math.abs(pose.glanceYaw));
  m.minSpeed = Math.min(m.minSpeed, loco.speed);
  m.maxSpeed = Math.max(m.maxSpeed, loco.speed);
  m.maxPop = Math.max(m.maxPop, pose.popUp);
  m.maxSit = Math.max(m.maxSit, pose.sit);
  m.maxKick = Math.max(m.maxKick, pose.kick);
  m.maxPivot = Math.max(m.maxPivot, pose.pivot);
  m.maxRoll = Math.max(m.maxRoll, pose.roll);
  m.maxWeightShift = Math.max(m.maxWeightShift, pose.weightShift);
  m.minWeightShift = Math.min(m.minWeightShift, pose.weightShift);
  m.maxAbsYawRate = Math.max(m.maxAbsYawRate, Math.abs(loco.yawRate));
  m.maxChaseAngle = Math.max(m.maxChaseAngle, s.chaseAngle);
  m.minChaseAngle = Math.min(m.minChaseAngle, s.chaseAngle);
  m.minX = Math.min(m.minX, loco.x);
  m.maxX = Math.max(m.maxX, loco.x);
  m.minZ = Math.min(m.minZ, loco.z);
  m.maxZ = Math.max(m.maxZ, loco.z);
  if (s.riding) {
    m.maxTrim = Math.max(m.maxTrim, s.riding.trim);
    m.minTrim = Math.min(m.minTrim, s.riding.trim);
    m.lines.add(s.riding.line);
  }
  m.modes.add(s.mode);
  if (s.outcome) m.outcomes.add(s.outcome);
  m.catchPhases.add(s.catch.phase);
}

/**
 * Drive the exact camera-look filter the live scene renders, and record the
 * per-frame angular steps during look and at the ride exit. This is what the
 * ?tune script harness uses to prove the camera never whips or snaps.
 */
function recordCameraMetrics(
  m: PhaseMetrics,
  prev: SurferState,
  cur: SurferState,
  dt: number,
  phaseT: number,
  camState: CameraLookResult | null,
  rideBlend: number,
  exitT: number | null,
): CameraLookResult {
  const cam = stepCameraLook(camState, {
    dt,
    gazeYaw: cur.pose.gazeYaw,
    lookBaseYaw: cur.pose.gazeYaw - cur.pose.glanceYaw,
    gazePitch: cur.pose.gazePitch,
    rideBlend,
    baseFov: 84,
  });
  m.maxGazeStep = Math.max(m.maxGazeStep, Math.abs(wrapAngle(cur.pose.gazeYaw - prev.pose.gazeYaw)));
  m.maxCameraStep = Math.max(m.maxCameraStep, Math.abs(cam.yawStep));
  m.maxCameraFovStep = Math.max(m.maxCameraFovStep, Math.abs(cam.fovStep));
  if (exitT !== null && phaseT - exitT <= 1.5) {
    m.maxExitCameraStep = Math.max(m.maxExitCameraStep, Math.abs(cam.yawStep));
    m.maxExitCameraFovStep = Math.max(m.maxExitCameraFovStep, Math.abs(cam.fovStep));
  }
  const prevSteer = prev.riding?.steering;
  const steer = cur.riding?.steering;
  if (steer) {
    if (prevSteer) {
      m.maxSteeringLookStep = Math.max(m.maxSteeringLookStep, Math.abs(steer.look - prevSteer.look));
    }
    if (m.onsetCrossT === null && Math.abs(steer.look) >= STEERING.onsetAngle) {
      m.onsetAngleSeen = Math.abs(steer.look);
      m.onsetCrossT = phaseT;
    } else if (
      m.steeringOnsetT === null &&
      m.onsetCrossT !== null &&
      Math.abs(steer.route) > 1e-4
    ) {
      // Latency from first crossing the onset angle to the route beginning to move.
      m.steeringOnsetT = phaseT - m.onsetCrossT;
    }
  }
  return cam;
}

// --- Step and scenario runner ----------------------------------------------

interface ExpectContext {
  start: SurferState;
  end: SurferState;
  metrics: PhaseMetrics;
  duration: number;
  ticks: number;
  params: Params;
  shared: Record<string, number>;
}

interface StepExpectation {
  state: (ctx: ExpectContext) => CheckResult;
  heading: (ctx: ExpectContext) => CheckResult;
  gaze: (ctx: ExpectContext) => CheckResult;
  extras?: (ctx: ExpectContext) => Array<{ name: string; pass: boolean; detail: string }>;
}

interface StepSpec {
  id: string;
  label: string;
  input: (phaseT: number, state: SurferState) => DragFrame;
  until?: (state: SurferState, phaseT: number) => boolean;
  maxDuration: number;
  expect: StepExpectation;
}

interface ScenarioSpec {
  name: string;
  field: WaveFieldLike;
  outcome: ((p: number) => CatchOutcome) | null;
  steps: StepSpec[];
  /** Optional standing-ride starting state for camera/steering scenarios. */
  initialState?: SurferState | undefined;
  /** Simulation clock at the start of the scenario (s). */
  startT?: number | undefined;
}

class Sim {
  state: SurferState = createSurfer();
  t = 0;
  readonly dt: number;
  readonly field: WaveFieldLike;
  readonly params: Params;
  readonly shared: Record<string, number> = {};
  /** Stabilised camera look filter, driven exactly as the scene drives it. */
  camera: CameraLookResult | null = null;
  rideBlend = 0;
  /** Absolute sim time of the most recent RIDING -> prone exit. */
  exitT: number | null = null;

  constructor(
    field: WaveFieldLike,
    params: Params,
    dt: number,
    initial?: SurferState | undefined,
    startT = 0,
  ) {
    this.field = field;
    this.params = params;
    this.dt = dt;
    if (initial) this.state = initial;
    this.t = startT;
    this.camera = stepCameraLook(null, { dt: 0, gazeYaw: this.state.pose.gazeYaw, gazePitch: this.state.pose.gazePitch, rideBlend: 0, baseFov: 84 });
  }
}

function runScenario(spec: ScenarioSpec, params: Params, dt: number): ScriptStepReport[] {
  const sim = new Sim(spec.field, params, dt, spec.initialState, spec.startT);
  const reports: ScriptStepReport[] = [];
  setOutcomeOverride(spec.outcome);
  try {
    for (const step of spec.steps) {
      const startT = sim.t;
      const start = sim.state;
      const metrics = newMetrics(start);
      const maxTicks = Math.max(1, Math.ceil(step.maxDuration / dt));
      let ticks = 0;
      // Steps without a stop condition run for their full scripted duration.
      let ended = step.until === undefined;
      for (; ticks < maxTicks; ticks++) {
        const phaseT = sim.t - startT;
        const frame = step.input(phaseT, sim.state);
        const prev = sim.state;
        const next = stepSurfer(prev, frame, dt, sim.t, sim.field, params).state;
        sim.state = next;
        sim.t += dt;
        if (prev.mode === "RIDING" && next.mode !== "RIDING") sim.exitT = sim.t;
        sim.rideBlend +=
          ((next.mode === "RIDING" ? 1 : 0) - sim.rideBlend) *
          (1 - Math.exp(-dt / CAMERA_LOOK.exitTau));
        sim.camera = recordCameraMetrics(
          metrics,
          prev,
          next,
          dt,
          sim.t - startT,
          sim.camera,
          sim.rideBlend,
          sim.exitT,
        );
        recordMetrics(metrics, sim.state, sim.t, params);
        if (step.until?.(sim.state, sim.t - startT)) {
          ended = true;
          break;
        }
      }
      const ctx: ExpectContext = {
        start,
        end: sim.state,
        metrics,
        duration: sim.t - startT,
        ticks,
        params,
        shared: sim.shared,
      };
      const expectation = step.expect;
      const checks: ScriptCheck[] = [];
      const add = (aspect: ScriptAspect, name: string, result: CheckResult): void => {
        checks.push({
          scenario: spec.name,
          stepId: step.id,
          stepLabel: step.label,
          aspect,
          name: `${step.label}: ${name}`,
          pass: result.pass,
          detail: result.detail,
        });
      };
      add("state", "state", expectation.state(ctx));
      add("heading", "heading", expectation.heading(ctx));
      add("gaze", "gaze", expectation.gaze(ctx));
      for (const extra of expectation.extras?.(ctx) ?? []) {
        add("signal", extra.name, { pass: extra.pass, detail: extra.detail });
      }
      const invariantPass = ended && metrics.violations.length === 0;
      const invariantDetail = !ended
        ? `step did not reach its stop condition within ${fmt(step.maxDuration, 2)}s`
        : metrics.violations.length === 0
          ? "finite state, bounded yaw rate, pose.boardYaw synced, popUp in 0..1"
          : metrics.violations.join("; ");
      add("invariant", "invariants", { pass: invariantPass, detail: invariantDetail });

      reports.push({
        scenario: spec.name,
        id: step.id,
        label: step.label,
        startT,
        endT: sim.t,
        duration: sim.t - startT,
        ticks,
        passed: checks.every((c) => c.pass),
        checks,
      });
    }
  } finally {
    setOutcomeOverride(null);
  }
  return reports;
}

// --- Script steps -----------------------------------------------------------

const CORE_IDLE = {
  state: (c: ExpectContext) =>
    ok(c.end.mode === "LINEUP", `expected LINEUP, got ${c.end.mode}`),
  heading: (c: ExpectContext) =>
    ok(Math.abs(c.end.locomotion.yaw) <= 0.02, `expected |yaw| <= 0.02 (seaward), got ${fmt(c.end.locomotion.yaw)}`),
  gaze: (c: ExpectContext) =>
    ok(Math.abs(wrapAngle(c.end.pose.gazeYaw)) <= 0.05, `expected |gazeYaw| <= 0.05, got ${fmt(c.end.pose.gazeYaw)}`),
};

function perfectWaveScenario(): ScenarioSpec {
  const field = createPerfectWaveField();
  const params = DEFAULT_PARAMS;
  // The board profile sets the automatic takeoff line (funboard reef: 15 deg
  // off straight-to-shore for a right-hander); swipes only drive the glance.
  const takeoffOffset = recommendedTakeoffAngle(params.peelDir, params);
  return {
    name: PERFECT_SCRIPT_NAME,
    field,
    // Perfect wave + perfect timing: pin the sampled outcome to a ride so the
    // harness is deterministic (the probability curve is tested elsewhere).
    outcome: () => "ride",
    steps: [
      {
        id: "lineup",
        label: "01 lineup (prone idle)",
        input: inputIdle,
        maxDuration: 1.0,
        expect: {
          ...CORE_IDLE,
          extras: (c) => [
            { name: "idle drift", pass: c.end.locomotion.x === 0 && c.end.locomotion.z === 0, detail: `expected (0,0), got (${fmt(c.end.locomotion.x)}, ${fmt(c.end.locomotion.z)})` },
            { name: "prone posture", pass: c.end.pose.sit <= 0.02 && c.end.pose.popUp <= 0.02, detail: `sit=${fmt(c.end.pose.sit)} popUp=${fmt(c.end.pose.popUp)}` },
            { name: "zero speed", pass: c.end.locomotion.speed === 0, detail: `speed=${fmt(c.end.locomotion.speed)}` },
          ],
        },
      },
      {
        id: "paddle-out",
        label: "02 paddle out",
        input: inputUp,
        maxDuration: 2.5,
        expect: {
          state: (c) => ok(c.end.mode === "PADDLE", `expected PADDLE, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(c.end.locomotion.yaw) <= 0.05, `expected heading seaward |yaw| <= 0.05, got ${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw)) <= 0.1, `expected gaze forward (|gazeYaw| <= 0.1), got ${fmt(c.end.pose.gazeYaw)}`),
          extras: (c) => [
            { name: "paddle speed", pass: c.end.locomotion.speed >= 1.0, detail: `expected speed >= 1.0, got ${fmt(c.end.locomotion.speed)}` },
            { name: "paddles seaward", pass: c.end.locomotion.z <= -1.5, detail: `expected z <= -1.5 (offset by ${fmt(c.start.locomotion.z - c.end.locomotion.z)} m), got ${fmt(c.end.locomotion.z)}` },
            { name: "stays prone", pass: c.metrics.maxSit <= 0.05 && c.metrics.maxPop <= 0.05, detail: `maxSit=${fmt(c.metrics.maxSit)} maxPop=${fmt(c.metrics.maxPop)}` },
          ],
        },
      },
      {
        id: "steer-right",
        label: "03 steer right",
        input: inputUpRight,
        maxDuration: 1.5,
        expect: {
          state: (c) => ok(c.end.mode === "POSITIONING", `expected POSITIONING, got ${c.end.mode}`),
          heading: (c) => ok(c.end.locomotion.yaw > 0.25 && c.metrics.maxYaw > 0.3, `expected right yaw > 0.25 (max > 0.3), got yaw=${fmt(c.end.locomotion.yaw)} max=${fmt(c.metrics.maxYaw)}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw)) > 0.3 && wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw) > 0.1, `expected gaze right leading board, got gaze=${fmt(c.end.pose.gazeYaw)} yaw=${fmt(c.end.locomotion.yaw)}`),
          extras: (c) => [
            { name: "steers +x", pass: c.end.locomotion.x > c.start.locomotion.x + 0.1, detail: `expected x increase, got ${fmt(c.start.locomotion.x)} -> ${fmt(c.end.locomotion.x)}` },
            { name: "keeps paddling", pass: c.end.locomotion.speed >= 1.0, detail: `expected speed >= 1.0, got ${fmt(c.end.locomotion.speed)}` },
          ],
        },
      },
      {
        id: "steer-left",
        label: "04 steer left",
        input: inputUpLeft,
        until: (s, phaseT) => phaseT > 1.0 && s.locomotion.yaw < -0.35,
        maxDuration: 3.5,
        expect: {
          state: (c) => ok(c.end.mode === "POSITIONING", `expected POSITIONING, got ${c.end.mode}`),
          heading: (c) => ok(c.end.locomotion.yaw < -0.25 && c.metrics.minYaw < -0.35, `expected left yaw < -0.25 (min < -0.35), got yaw=${fmt(c.end.locomotion.yaw)} min=${fmt(c.metrics.minYaw)}`),
          gaze: (c) => ok(c.metrics.minGaze < -0.5 && wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw) < -0.1, `expected gaze left leading board, got gaze=${fmt(c.end.pose.gazeYaw)} min=${fmt(c.metrics.minGaze)} yaw=${fmt(c.end.locomotion.yaw)}`),
          extras: (c) => [
            { name: "now moving -x", pass: Math.sin(c.end.locomotion.yaw) < -0.2, detail: `expected forward.x < -0.2, got ${fmt(Math.sin(c.end.locomotion.yaw))}` },
            { name: "steer reverses via inertia", pass: c.metrics.maxYaw > c.start.locomotion.yaw && c.metrics.minYaw < -0.35, detail: `max=${fmt(c.metrics.maxYaw)} min=${fmt(c.metrics.minYaw)}` },
          ],
        },
      },
      {
        id: "sit",
        label: "05 sit",
        input: inputDown,
        until: (_s, phaseT) => phaseT >= 0.4,
        maxDuration: 0.45,
        expect: {
          state: (c) => ok(c.end.mode === "SITTING", `expected SITTING, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw)) <= 0.4 && Math.abs(c.end.locomotion.yaw) < 1.0, `expected heading settles (drift <= 0.4, still seaward), got ${fmt(c.start.locomotion.yaw)} -> ${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw)) <= 0.2, `expected gaze near board heading, got gaze=${fmt(c.end.pose.gazeYaw)} yaw=${fmt(c.end.locomotion.yaw)}`),
          extras: (c) => [
            { name: "sits up", pass: c.metrics.maxSit > 0.35 && c.end.pose.sit > 0.2, detail: `maxSit=${fmt(c.metrics.maxSit)} endSit=${fmt(c.end.pose.sit)}` },
            { name: "weight shifts back", pass: c.metrics.maxPivot > 0.05, detail: `maxPivot=${fmt(c.metrics.maxPivot)}` },
            { name: "coasts down", pass: c.end.locomotion.speed < c.start.locomotion.speed, detail: `speed ${fmt(c.start.locomotion.speed)} -> ${fmt(c.end.locomotion.speed)}` },
            { name: "stays prone pop-up", pass: c.metrics.maxPop <= 0.03, detail: `maxPop=${fmt(c.metrics.maxPop)}` },
          ],
        },
      },
      {
        id: "turn",
        label: "06 turn (seated pivot)",
        input: inputDownRight,
        until: (s) => s.mode === "READY",
        maxDuration: 7.0,
        expect: {
          state: (c) => ok(c.end.mode === "READY", `expected READY after pivot, got ${c.end.mode}`),
          heading: (c) => ok(shoreErr(c.end.locomotion.yaw) <= 0.05 && Math.abs(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw)) > 2.2, `expected shore-facing after >2.2 rad sweep, got yaw=${fmt(c.end.locomotion.yaw)} (shore err ${fmt(shoreErr(c.end.locomotion.yaw))})`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw)) <= 0.35, `expected gaze back along board at READY, got gaze=${fmt(c.end.pose.gazeYaw)} yaw=${fmt(c.end.locomotion.yaw)}`),
          extras: (c) => [
            { name: "pivot state seen", pass: c.metrics.modes.has("TURNING"), detail: `modes=${[...c.metrics.modes].join(",")}` },
            { name: "looks back at wave", pass: c.metrics.maxGlance > 0.8, detail: `max |glance|=${fmt(c.metrics.maxGlance)}` },
            { name: "seated through turn", pass: c.metrics.maxSit > 0.95, detail: `maxSit=${fmt(c.metrics.maxSit)}` },
            { name: "nose lifts in pivot", pass: c.metrics.maxPivot > 0.85, detail: `maxPivot=${fmt(c.metrics.maxPivot)}` },
            { name: "clears manual chase angle at READY", pass: Math.abs(c.end.chaseAngle) <= 1e-6, detail: `chaseAngle=${fmt(c.end.chaseAngle)} (auto profile line applies in READY)` },
          ],
        },
      },
      {
        id: "ready",
        label: "07 ready",
        input: inputIdle,
        until: (_s, phaseT) => phaseT >= 0.8,
        maxDuration: 0.9,
        expect: {
          state: (c) => ok(c.end.mode === "READY", `expected READY, got ${c.end.mode}`),
          heading: (c) => ok(shoreErr(c.end.locomotion.yaw) <= 0.03, `expected shore-facing (err <= 0.03), got yaw=${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw)) <= 0.3, `expected gaze watching incoming wave near heading, got gaze=${fmt(c.end.pose.gazeYaw)} yaw=${fmt(c.end.locomotion.yaw)}`),
          extras: (c) => [
            { name: "waits for player", pass: c.end.mode === "READY" && c.metrics.modes.size === 1, detail: `modes=${[...c.metrics.modes].join(",")}` },
            { name: "keeping profile line", pass: Math.abs(c.end.chaseAngle - takeoffOffset) <= 0.01, detail: `chaseAngle=${fmt(c.end.chaseAngle)} (profile ${fmt(takeoffOffset)})` },
            { name: "ready flat and calm", pass: c.end.pose.sit <= 0.1 && c.end.pose.popUp <= 0.05 && c.end.locomotion.speed < 0.3, detail: `sit=${fmt(c.end.pose.sit)} popUp=${fmt(c.end.pose.popUp)} speed=${fmt(c.end.locomotion.speed)}` },
          ],
        },
      },
      {
        id: "lie-down",
        label: "08 lie down / kick",
        input: inputUp,
        until: (s) => s.mode === "CHASE",
        maxDuration: 2.0,
        expect: {
          state: (c) => ok(c.end.mode === "CHASE", `expected CHASE after lie-down, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(shoreOffset(c.end.locomotion.yaw)) <= 0.35, `expected shoreward chase heading, got offset ${fmt(shoreOffset(c.end.locomotion.yaw))}`),
          gaze: (c) => ok(Math.abs(shoreOffset(c.end.pose.gazeYaw)) <= 0.4, `expected gaze along chase line, got offset ${fmt(shoreOffset(c.end.pose.gazeYaw))}`),
          extras: (c) => [
            { name: "feet kick", pass: c.metrics.maxKick > 0.5, detail: `maxKick=${fmt(c.metrics.maxKick)}` },
            { name: "lie-down duration", pass: c.duration >= 0.9 && c.duration <= 1.05, detail: `duration=${fmt(c.duration)}s (expected ~0.95s)` },
            { name: "drops prone", pass: c.end.pose.sit <= 0.2 && c.metrics.maxPop <= 0.05, detail: `sit=${fmt(c.end.pose.sit)} maxPop=${fmt(c.metrics.maxPop)}` },
          ],
        },
      },
      {
        id: "chase",
        label: "09 chase",
        input: inputIdle,
        until: (_s, phaseT) => phaseT >= 0.6,
        maxDuration: 0.65,
        expect: {
          state: (c) => ok(c.end.mode === "CHASE" && c.metrics.modes.size === 1, `expected CHASE throughout, got ${c.end.mode} (${[...c.metrics.modes].join(",")})`),
          heading: (c) => ok(shoreOffset(c.end.locomotion.yaw) > 0.05 && shoreOffset(c.end.locomotion.yaw) < 0.35, `expected slight shoulder-ward chase heading, got offset ${fmt(shoreOffset(c.end.locomotion.yaw))}`),
          gaze: (c) => ok(Math.abs(shoreOffset(c.end.pose.gazeYaw)) <= 0.45, `expected gaze near chase line, got offset ${fmt(shoreOffset(c.end.pose.gazeYaw))}`),
          extras: (c) => [
            { name: "hands-free acceleration", pass: c.end.locomotion.speed > c.start.locomotion.speed + 0.1, detail: `speed ${fmt(c.start.locomotion.speed)} -> ${fmt(c.end.locomotion.speed)}` },
            { name: "moves to shore", pass: c.end.locomotion.z > c.start.locomotion.z + 0.1, detail: `z ${fmt(c.start.locomotion.z)} -> ${fmt(c.end.locomotion.z)}` },
          ],
        },
      },
      {
        id: "look-back",
        label: "10 look back",
        input: inputRight,
        until: (_s, phaseT) => phaseT >= 1.2,
        maxDuration: 1.25,
        expect: {
          state: (c) => ok(c.end.mode === "CHASE", `expected CHASE, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(shoreOffset(c.end.locomotion.yaw) - takeoffOffset) <= 0.05, `expected board on automatic profile line ${fmt(takeoffOffset)}, got offset ${fmt(shoreOffset(c.end.locomotion.yaw))}`),
          gaze: (c) => ok(shoreOffset(c.end.pose.gazeYaw) > 2.2 && shoreOffset(c.end.pose.gazeYaw) <= Math.PI + 0.05, `expected look back over right shoulder (>2.2 rad), got ${fmt(shoreOffset(c.end.pose.gazeYaw))}`),
          extras: (c) => [
            { name: "auto angled takeoff line", pass: Math.abs(c.end.chaseAngle - takeoffOffset) <= 0.01, detail: `chaseAngle=${fmt(c.end.chaseAngle)} (profile ${fmt(takeoffOffset)})` },
            { name: "glance capped", pass: c.metrics.maxGlance > 1.6 && c.metrics.maxGlance <= c.params.glanceMaxYaw + 0.02, detail: `max |glance|=${fmt(c.metrics.maxGlance)} (cap ${fmt(c.params.glanceMaxYaw)})` },
            { name: "gaze leads board", pass: wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw) > 0.8, detail: `gaze-board=${fmt(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw))}` },
            { name: "look-back lifts eyes", pass: c.end.pose.gazePitch < BASE_GAZE_PITCH - 0.1, detail: `gazePitch=${fmt(c.end.pose.gazePitch)} (base ${fmt(BASE_GAZE_PITCH)})` },
          ],
        },
      },
      {
        id: "catch",
        label: "11 catch (angled takeoff)",
        input: inputIdle,
        until: (s) => s.mode === "TAKEOFF",
        maxDuration: 15.0,
        expect: {
          state: (c) => ok(c.end.mode === "TAKEOFF", `expected TAKEOFF, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(shoreOffset(c.end.locomotion.yaw) - takeoffOffset) <= 0.12, `expected takeoff on the auto angled line ${fmt(takeoffOffset)}, got offset ${fmt(shoreOffset(c.end.locomotion.yaw))}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw)) <= 0.5, `expected gaze forward along board, got diff ${fmt(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw))}`),
          extras: (c) => [
            { name: "angled takeoff preserved", pass: Math.abs(shoreOffset(c.end.locomotion.yaw) - takeoffOffset) <= 0.12, detail: `takeoff offset ${fmt(shoreOffset(c.end.locomotion.yaw))} vs profile ${fmt(takeoffOffset)}` },
            { name: "catch fired", pass: c.end.catch.phase === "takeoff" && c.end.outcome === "ride", detail: `catch.phase=${c.end.catch.phase} outcome=${String(c.end.outcome)}` },
            { name: "chase angle consumed", pass: Math.abs(c.end.chaseAngle) <= 1e-6, detail: `chaseAngle=${fmt(c.end.chaseAngle)}` },
            { name: "catching while moving", pass: c.end.locomotion.speed > 1.8, detail: `speed=${fmt(c.end.locomotion.speed)}` },
          ],
        },
      },
      {
        id: "pop-up",
        label: "12 pop-up",
        input: inputIdle,
        until: (s) => s.mode === "RIDING",
        maxDuration: 5.0,
        expect: {
          state: (c) => ok(c.end.mode === "RIDING", `expected RIDING after pop-up, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(shoreOffset(c.end.locomotion.yaw) - takeoffOffset) <= 0.15, `expected heading held through pop-up, got offset ${fmt(shoreOffset(c.end.locomotion.yaw))}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw)) <= 0.25, `expected gaze forward along board, got diff ${fmt(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw))}`),
          extras: (c) => [
            { name: "pop-up rises", pass: c.metrics.maxPop > c.start.pose.popUp && c.end.pose.popUp >= RIDE.popupThreshold - 1e-6, detail: `popUp ${fmt(c.start.pose.popUp)} -> ${fmt(c.end.pose.popUp)} (threshold ${RIDE.popupThreshold})` },
            { name: "stands up", pass: c.end.pose.sit <= 0.05, detail: `sit=${fmt(c.end.pose.sit)}` },
            { name: "carried by wave", pass: c.end.locomotion.speed > 4.0, detail: `speed=${fmt(c.end.locomotion.speed)}` },
            { name: "ride state ready", pass: c.end.riding !== null, detail: `riding=${c.end.riding ? "present" : "null"}` },
          ],
        },
      },
      {
        id: "look-up",
        label: "13 look up (camera only)",
        input: inputUp,
        until: (s, phaseT) => phaseT >= 0.8 || s.mode !== "RIDING",
        maxDuration: 0.9,
        expect: {
          state: (c) => ok(c.end.mode === "RIDING", `expected RIDING, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(shoreOffset(c.end.locomotion.yaw) - RIDE.takeoffAngle) <= 0.3, `expected automatic pop-up line ${fmt(RIDE.takeoffAngle)}, got yaw=${fmt(c.end.locomotion.yaw)} (offset ${fmt(shoreOffset(c.end.locomotion.yaw))})`),
          gaze: (c) => ok(shoreErr(c.end.pose.gazeYaw) <= 0.15, `expected gaze forward to shore, got offset ${fmt(shoreOffset(c.end.pose.gazeYaw))}`),
          extras: (c) => [
            { name: "camera look-up only", pass: c.end.pose.gazePitch < c.start.pose.gazePitch - 0.05, detail: `pitch ${fmt(c.start.pose.gazePitch)} -> ${fmt(c.end.pose.gazePitch)}` },
            { name: "trim stays neutral", pass: Math.abs(c.metrics.maxTrim) <= 1e-6 && Math.abs(c.metrics.minTrim) <= 1e-6, detail: `trim ${fmt(c.metrics.minTrim)}..${fmt(c.metrics.maxTrim)}` },
            { name: "no weight shift", pass: Math.abs(c.metrics.maxWeightShift) <= 1e-6 && Math.abs(c.metrics.minWeightShift) <= 1e-6, detail: `weight ${fmt(c.metrics.minWeightShift)}..${fmt(c.metrics.maxWeightShift)}` },
            { name: "still standing", pass: c.metrics.maxPop >= RIDE.popupThreshold - 1e-6 && c.end.pose.sit === 0, detail: `popUp=${fmt(c.end.pose.popUp)} sit=${fmt(c.end.pose.sit)}` },
          ],
        },
      },
      {
        id: "look-down",
        label: "14 look down (camera only)",
        input: inputDown,
        until: (s, phaseT) => phaseT >= 0.8 || s.mode !== "RIDING",
        maxDuration: 0.9,
        expect: {
          state: (c) => ok(c.end.mode === "RIDING", `expected RIDING, got ${c.end.mode}`),
          heading: (c) => ok(shoreErr(c.end.locomotion.yaw) <= 0.35, `expected heading on the automatic shore line, got yaw=${fmt(c.end.locomotion.yaw)} (err ${fmt(shoreErr(c.end.locomotion.yaw))})`),
          gaze: (c) => ok(shoreErr(c.end.pose.gazeYaw) <= 0.1, `expected gaze forward to shore, got offset ${fmt(shoreOffset(c.end.pose.gazeYaw))}`),
          extras: (c) => [
            { name: "camera look-down only", pass: c.end.pose.gazePitch > c.start.pose.gazePitch + 0.2, detail: `pitch ${fmt(c.start.pose.gazePitch)} -> ${fmt(c.end.pose.gazePitch)}` },
            { name: "down swipe keeps standing", pass: c.metrics.maxPop >= RIDE.popupThreshold - 1e-6 && c.metrics.maxSit <= 0.02 && c.end.pose.sit <= 0.02 && c.end.pose.pivot <= 0.01, detail: `popUp=${fmt(c.end.pose.popUp)} maxSit=${fmt(c.metrics.maxSit)} sit=${fmt(c.end.pose.sit)} pivot=${fmt(c.end.pose.pivot, 4)}` },
            { name: "down swipe never enters prone states", pass: !c.metrics.modes.has("SITTING") && !c.metrics.modes.has("TURNING") && !c.metrics.modes.has("LIE_DOWN") && !c.metrics.modes.has("READY"), detail: `modes=${[...c.metrics.modes].join(",")}` },
            { name: "no trim or braking", pass: Math.abs(c.metrics.maxTrim) <= 1e-6 && Math.abs(c.metrics.minTrim) <= 1e-6 && Math.abs(c.metrics.maxWeightShift) <= 1e-6 && Math.abs(c.metrics.minWeightShift) <= 1e-6, detail: `trim ${fmt(c.metrics.minTrim)}..${fmt(c.metrics.maxTrim)} weight ${fmt(c.metrics.minWeightShift)}..${fmt(c.metrics.maxWeightShift)}` },
          ],
        },
      },
      {
        id: "look-right",
        label: "15 look right (camera look, brief 0.3 s, steered back)",
        // Owner steering model: the swipe moves the look; the look stays put
        // (no auto re-centre), so the script steers it back explicitly.
        input: lookBackInput(1),
        until: (s, phaseT) => phaseT >= 0.7 || s.mode !== "RIDING",
        maxDuration: 0.8,
        expect: {
          state: (c) => ok(c.end.mode === "RIDING", `expected RIDING, got ${c.end.mode}`),
          heading: (c) => ok(
            Math.abs(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw)) <= lookSteerBound(c),
            `expected the heading to creep only at the alignment rate, got ${fmt(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw))}`,
          ),
          gaze: (c) => ok(
            c.metrics.maxGlance > 0.3,
            `expected the camera to look right, got max |glance|=${fmt(c.metrics.maxGlance)}`,
          ),
          extras: (c) => [
            { name: "head-only look right", pass: c.metrics.maxGlance > 0.3, detail: `max |glance|=${fmt(c.metrics.maxGlance)}` },
            { name: "look only steers at the alignment rate", pass: Math.abs(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw)) <= lookSteerBound(c), detail: `heading moved ${fmt(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw))} (bound ${fmt(lookSteerBound(c))})` },
            { name: "look steered back explicitly (no auto re-centre)", pass: Math.abs(c.end.riding?.steering?.lookTarget ?? 1) <= 0.15, detail: `look target ${fmt(c.end.riding?.steering?.lookTarget ?? NaN)}` },
            { name: "no trim from look drag", pass: Math.abs(c.metrics.maxTrim) <= 1e-6 && Math.abs(c.metrics.minTrim) <= 1e-6, detail: `trim ${fmt(c.metrics.minTrim)}..${fmt(c.metrics.maxTrim)}` },
            { name: "standing through look", pass: c.metrics.maxPop >= RIDE.popupThreshold - 1e-6 && c.end.pose.sit === 0, detail: `popUp=${fmt(c.end.pose.popUp)} sit=${fmt(c.end.pose.sit)}` },
            { name: "max camera angular step during look", pass: c.metrics.maxCameraStep <= CAMERA_LOOK.maxYawRate * SCRIPT_DT + 1e-6, detail: `${fmt(c.metrics.maxCameraStep, 4)} rad/frame (cap ${fmt(CAMERA_LOOK.maxYawRate * SCRIPT_DT, 4)})` },
          ],
        },
      },
      {
        id: "look-left",
        label: "16 look left (camera look, brief 0.3 s, steered back)",
        input: lookBackInput(-1),
        until: (s, phaseT) => phaseT >= 0.7 || s.mode !== "RIDING",
        maxDuration: 0.8,
        expect: {
          state: (c) => ok(c.end.mode === "RIDING", `expected RIDING, got ${c.end.mode}`),
          heading: (c) => ok(
            Math.abs(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw)) <= lookSteerBound(c),
            `expected the heading to creep only at the alignment rate, got ${fmt(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw))}`,
          ),
          gaze: (c) => ok(
            c.metrics.maxGlance > 0.3,
            `expected the camera to look left, got max |glance|=${fmt(c.metrics.maxGlance)}`,
          ),
          extras: (c) => [
            { name: "head-only look left", pass: c.metrics.maxGlance > 0.3, detail: `max |glance|=${fmt(c.metrics.maxGlance)}` },
            { name: "look only steers at the alignment rate", pass: Math.abs(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw)) <= lookSteerBound(c), detail: `heading moved ${fmt(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw))} (bound ${fmt(lookSteerBound(c))})` },
            { name: "look steered back explicitly (no auto re-centre)", pass: Math.abs(c.end.riding?.steering?.lookTarget ?? 1) <= 0.15, detail: `look target ${fmt(c.end.riding?.steering?.lookTarget ?? NaN)}` },
            { name: "no trim from look drag", pass: Math.abs(c.metrics.maxTrim) <= 1e-6 && Math.abs(c.metrics.minTrim) <= 1e-6, detail: `trim ${fmt(c.metrics.minTrim)}..${fmt(c.metrics.maxTrim)}` },
            { name: "standing through look", pass: c.metrics.maxPop >= RIDE.popupThreshold - 1e-6 && c.end.pose.sit === 0, detail: `popUp=${fmt(c.end.pose.popUp)} sit=${fmt(c.end.pose.sit)}` },
            { name: "max camera angular step during look", pass: c.metrics.maxCameraStep <= CAMERA_LOOK.maxYawRate * SCRIPT_DT + 1e-6, detail: `${fmt(c.metrics.maxCameraStep, 4)} rad/frame (cap ${fmt(CAMERA_LOOK.maxYawRate * SCRIPT_DT, 4)})` },
          ],
        },
      },
      {
        id: "ride-exit",
        label: "17 ride exit",
        input: inputIdle,
        until: (s) => s.mode !== "RIDING",
        maxDuration: 15.0,
        expect: {
          state: (c) => ok(c.end.mode === "PADDLE" || c.end.mode === "LINEUP", `expected gentle exit to prone (PADDLE/LINEUP), got ${c.end.mode}`),
          heading: (c) => ok(shoreErr(c.end.locomotion.yaw) <= 0.08, `expected heading settled shoreward at exit, got yaw=${fmt(c.end.locomotion.yaw)} (err ${fmt(shoreErr(c.end.locomotion.yaw))})`),
          gaze: (c) => ok(shoreErr(c.end.pose.gazeYaw) <= 0.2 && Math.abs(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw)) <= 0.35, `expected gaze settled along the shoreward board, got diff ${fmt(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw))}`),
          extras: (c) => [
            { name: "no auto paddle-back", pass: c.end.mode !== "TURNING" && c.end.mode !== "CHASE" && c.end.mode !== "LIE_DOWN", detail: `mode=${c.end.mode} (player controls return)` },
            { name: "no failure outcome", pass: c.end.outcome === null, detail: `expected cleared outcome on gentle exit, got ${String(c.end.outcome)}` },
            { name: "ride state cleared", pass: c.end.riding === null && c.end.rideWave === null, detail: `riding=${String(c.end.riding)} rideWave=${c.end.rideWave ? "set" : "null"}` },
            { name: "max camera angular step at ride exit", pass: c.metrics.maxExitCameraStep <= CAMERA_LOOK.maxYawRate * SCRIPT_DT + 1e-6, detail: `${fmt(c.metrics.maxExitCameraStep, 4)} rad/frame (no snap, cap ${fmt(CAMERA_LOOK.maxYawRate * SCRIPT_DT, 4)})` },
            { name: "max camera FOV step at ride exit", pass: c.metrics.maxExitCameraFovStep <= CAMERA_LOOK.maxFovRate * SCRIPT_DT + 1e-6, detail: `${fmt(c.metrics.maxExitCameraFovStep, 3)} deg/frame` },
          ],
        },
      },
      {
        id: "recover",
        label: "18 recover (coast prone)",
        input: inputIdle,
        until: (s) => s.mode === "LINEUP" && s.locomotion.speed === 0 && s.pose.popUp <= 0.02,
        maxDuration: 20.0,
        expect: {
          state: (c) => ok(c.end.mode === "LINEUP", `expected LINEUP prone after recovery, got ${c.end.mode}`),
          heading: (c) => ok(shoreErr(c.end.locomotion.yaw) <= 0.05 && Math.abs(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw)) <= 0.1, `expected heading settled shoreward, got ${fmt(c.start.locomotion.yaw)} -> ${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw)) <= 0.3, `expected gaze settled along board, got diff ${fmt(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw))}`),
          extras: (c) => [
            { name: "prone rest", pass: c.end.pose.sit <= 0.1 && c.end.pose.popUp <= 0.02 && c.end.locomotion.speed === 0, detail: `sit=${fmt(c.end.pose.sit)} popUp=${fmt(c.end.pose.popUp)} speed=${fmt(c.end.locomotion.speed)}` },
            { name: "no auto recover motion", pass: !c.metrics.modes.has("TURNING") && !c.metrics.modes.has("CHASE") && !c.metrics.modes.has("LIE_DOWN"), detail: `modes=${[...c.metrics.modes].join(",")}` },
          ],
        },
      },
      {
        id: "recover-hold",
        label: "19 recover hold (idle no drift)",
        input: inputIdle,
        until: (_s, phaseT) => phaseT >= 0.5,
        maxDuration: 0.55,
        expect: {
          state: (c) => ok(c.end.mode === "LINEUP", `expected LINEUP, got ${c.end.mode}`),
          heading: (c) => ok(c.end.locomotion.yaw === c.start.locomotion.yaw, `expected heading frozen, got ${fmt(c.start.locomotion.yaw)} -> ${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.start.pose.gazeYaw)) <= 0.15, `expected gaze settled, got ${fmt(c.start.pose.gazeYaw)} -> ${fmt(c.end.pose.gazeYaw)}`),
          extras: (c) => [
            { name: "no drift", pass: c.end.locomotion.x === c.start.locomotion.x && c.end.locomotion.z === c.start.locomotion.z, detail: `expected exact hold, moved (${fmt(c.end.locomotion.x - c.start.locomotion.x, 4)}, ${fmt(c.end.locomotion.z - c.start.locomotion.z, 4)})` },
            { name: "no residual speed", pass: c.end.locomotion.speed === 0, detail: `speed=${fmt(c.end.locomotion.speed)}` },
          ],
        },
      },
      {
        id: "recover-paddle",
        label: "20 recover paddle (manual resume)",
        input: inputUp,
        until: (_s, phaseT) => phaseT >= 0.8,
        maxDuration: 0.85,
        expect: {
          state: (c) => ok(c.end.mode === "PADDLE", `expected PADDLE on forward drag, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw)) <= 0.05, `expected heading held, got ${fmt(c.start.locomotion.yaw)} -> ${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.start.pose.gazeYaw)) <= 0.3, `expected gaze forward, got ${fmt(c.end.pose.gazeYaw)}`),
          extras: (c) => [
            { name: "manual paddle works", pass: c.end.locomotion.speed > 0.4, detail: `speed=${fmt(c.end.locomotion.speed)}` },
            { name: "board moves again", pass: Math.hypot(c.end.locomotion.x - c.start.locomotion.x, c.end.locomotion.z - c.start.locomotion.z) > 0.05, detail: `moved ${fmt(Math.hypot(c.end.locomotion.x - c.start.locomotion.x, c.end.locomotion.z - c.start.locomotion.z))} m` },
          ],
        },
      },
    ],
  };
}

function missScenario(): ScenarioSpec {
  return {
    name: "miss",
    field: createPerfectWaveField(),
    // No catch occurs (chase starts far too early), so the seeded sampler is
    // never consulted; leave the outcome override clean.
    outcome: null,
    steps: [
      {
        id: "miss-turn",
        label: "21 miss: turn out",
        input: inputDown,
        until: (s) => s.mode === "READY",
        maxDuration: 8.0,
        expect: {
          state: (c) => ok(c.end.mode === "READY", `expected READY, got ${c.end.mode}`),
          heading: (c) => ok(shoreErr(c.end.locomotion.yaw) <= 0.05, `expected shore-facing, got yaw=${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw)) <= 0.35, `expected gaze near heading, got diff ${fmt(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw))}`),
          extras: (c) => [
            { name: "pivot completes", pass: c.metrics.modes.has("TURNING") && c.metrics.maxSit > 0.95, detail: `modes=${[...c.metrics.modes].join(",")} maxSit=${fmt(c.metrics.maxSit)}` },
          ],
        },
      },
      {
        id: "miss-start",
        label: "22 miss: chase far too early",
        input: inputUp,
        until: (s) => s.mode === "CHASE",
        maxDuration: 2.0,
        expect: {
          state: (c) => ok(c.end.mode === "CHASE", `expected CHASE, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(shoreOffset(c.end.locomotion.yaw)) <= 0.35, `expected shoreward chase heading, got offset ${fmt(shoreOffset(c.end.locomotion.yaw))}`),
          gaze: (c) => ok(Math.abs(shoreOffset(c.end.pose.gazeYaw)) <= 0.45, `expected gaze along chase line, got offset ${fmt(shoreOffset(c.end.pose.gazeYaw))}`),
          extras: (c) => [
            { name: "kick start", pass: c.metrics.maxKick > 0.5 && c.metrics.modes.has("LIE_DOWN"), detail: `maxKick=${fmt(c.metrics.maxKick)}` },
          ],
        },
      },
      {
        id: "miss",
        label: "23 miss: wave passes under",
        input: inputIdle,
        until: (s) => s.outcome === "too-early",
        maxDuration: 13.0,
        expect: {
          state: (c) => ok(c.end.mode === "PADDLE" || c.end.mode === "LINEUP", `expected chase to ease off prone, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(shoreOffset(c.end.locomotion.yaw)) <= 0.35, `expected heading holds through miss, got offset ${fmt(shoreOffset(c.end.locomotion.yaw))}`),
          gaze: (c) => ok(Math.abs(shoreOffset(c.end.pose.gazeYaw)) <= 0.5, `expected gaze settles forward, got offset ${fmt(shoreOffset(c.end.pose.gazeYaw))}`),
          extras: (c) => [
            { name: "too-early recorded", pass: c.end.outcome === "too-early", detail: `outcome=${String(c.end.outcome)}` },
            { name: "no pop-up", pass: c.metrics.maxPop <= 0.05, detail: `maxPop=${fmt(c.metrics.maxPop)}` },
            { name: "chase timed out, not caught", pass: c.duration >= 8.5, detail: `chase ran ${fmt(c.duration)}s before easing off` },
          ],
        },
      },
      {
        id: "miss-recover",
        label: "24 miss: recover prone",
        input: inputIdle,
        until: (s) => s.mode === "LINEUP" && s.locomotion.speed === 0 && s.pose.popUp <= 0.02,
        maxDuration: 15.0,
        expect: {
          state: (c) => ok(c.end.mode === "LINEUP", `expected LINEUP, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw)) <= 0.1, `expected heading settled, got ${fmt(c.start.locomotion.yaw)} -> ${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw)) <= 0.3, `expected gaze settled, got diff ${fmt(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw))}`),
          extras: (c) => [
            { name: "prone rest", pass: c.end.pose.sit <= 0.1 && c.end.pose.popUp <= 0.02 && c.end.locomotion.speed === 0, detail: `sit=${fmt(c.end.pose.sit)} popUp=${fmt(c.end.pose.popUp)} speed=${fmt(c.end.locomotion.speed)}` },
            { name: "outcome stays too-early", pass: c.end.outcome === "too-early", detail: `outcome=${String(c.end.outcome)}` },
          ],
        },
      },
      {
        id: "miss-recover-paddle",
        label: "25 miss: paddle again",
        input: inputUp,
        until: (_s, phaseT) => phaseT >= 0.8,
        maxDuration: 0.85,
        expect: {
          state: (c) => ok(c.end.mode === "PADDLE", `expected PADDLE, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw)) <= 0.05, `expected heading held, got ${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw)) <= 0.4, `expected gaze forward, got diff ${fmt(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw))}`),
          extras: (c) => [
            { name: "manual paddle works", pass: c.end.locomotion.speed > 0.4, detail: `speed=${fmt(c.end.locomotion.speed)}` },
          ],
        },
      },
    ],
  };
}

function wipeoutScenario(): ScenarioSpec {
  const field = createPerfectWaveField();
  const params = DEFAULT_PARAMS;
  return {
    name: "wipeout",
    field,
    // Chase too late: pin the sampled outcome to weak so the whitewater
    // arrives first and the gentle wipeout encounter runs deterministically.
    outcome: () => "weak",
    steps: [
      {
        id: "wipeout-wait",
        label: "26 wipeout: wait for late set",
        input: inputIdle,
        until: (_s, phaseT) => phaseT >= 12.0,
        maxDuration: 12.05,
        expect: {
          ...CORE_IDLE,
          extras: (c) => [
            { name: "idle holds lineup", pass: c.metrics.modes.size === 1 && c.end.locomotion.x === 0 && c.end.locomotion.z === 0, detail: `modes=${[...c.metrics.modes].join(",")} pos=(${fmt(c.end.locomotion.x)}, ${fmt(c.end.locomotion.z)})` },
          ],
        },
      },
      {
        id: "wipeout-turn",
        label: "27 wipeout: turn out late",
        input: inputDown,
        until: (s) => s.mode === "READY",
        maxDuration: 8.0,
        expect: {
          state: (c) => ok(c.end.mode === "READY", `expected READY, got ${c.end.mode}`),
          heading: (c) => ok(shoreErr(c.end.locomotion.yaw) <= 0.05, `expected shore-facing, got yaw=${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw)) <= 0.4, `expected gaze near heading, got diff ${fmt(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw))}`),
          extras: (c) => [
            { name: "pivot completes", pass: c.metrics.modes.has("TURNING") && c.metrics.maxSit > 0.95, detail: `modes=${[...c.metrics.modes].join(",")} maxSit=${fmt(c.metrics.maxSit)}` },
          ],
        },
      },
      {
        id: "wipeout-start",
        label: "28 wipeout: chase into whitewater",
        input: inputUp,
        until: (s) => s.mode === "CHASE",
        maxDuration: 2.0,
        expect: {
          state: (c) => ok(c.end.mode === "CHASE", `expected CHASE, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(shoreOffset(c.end.locomotion.yaw)) <= 0.35, `expected shoreward chase heading, got offset ${fmt(shoreOffset(c.end.locomotion.yaw))}`),
          gaze: (c) => ok(Math.abs(shoreOffset(c.end.pose.gazeYaw)) <= 0.45, `expected gaze along chase line, got offset ${fmt(shoreOffset(c.end.pose.gazeYaw))}`),
          extras: (c) => [
            { name: "chasing at speed", pass: c.end.locomotion.speed > 0.3, detail: `speed=${fmt(c.end.locomotion.speed)}` },
          ],
        },
      },
      {
        id: "wipeout",
        label: "29 wipeout (too-late whitewater)",
        input: inputIdle,
        until: (s) => s.mode === "LINEUP" && s.outcome === "wipeout",
        maxDuration: 12.0,
        expect: {
          state: (c) => ok(c.end.mode === "LINEUP", `expected recovery to LINEUP, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw)) <= 0.25, `expected heading unchanged by wipeout, got ${fmt(c.start.locomotion.yaw)} -> ${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw)) <= 0.4, `expected gaze settled near heading, got diff ${fmt(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw))}`),
          extras: (c) => [
            { name: "wipeout state seen", pass: c.metrics.modes.has("WIPEOUT"), detail: `modes=${[...c.metrics.modes].join(",")}` },
            { name: "full roll under wave", pass: c.metrics.maxRoll > Math.PI * 1.8 && c.end.pose.roll === 0, detail: `maxRoll=${fmt(c.metrics.maxRoll)} endRoll=${fmt(c.end.pose.roll)}` },
            { name: "wipeout outcome", pass: c.end.outcome === "wipeout", detail: `outcome=${String(c.end.outcome)}` },
            { name: "pushed shoreward", pass: c.end.locomotion.z > c.start.locomotion.z + 0.2, detail: `z ${fmt(c.start.locomotion.z)} -> ${fmt(c.end.locomotion.z)}` },
            { name: "no pop-up during wipeout", pass: c.metrics.maxPop <= 0.05, detail: `maxPop=${fmt(c.metrics.maxPop)}` },
          ],
        },
      },
      {
        id: "wipeout-recover",
        label: "30 wipeout: recover prone in place",
        input: inputIdle,
        until: (_s, phaseT) => phaseT >= 1.0,
        maxDuration: 1.05,
        expect: {
          state: (c) => ok(c.end.mode === "LINEUP", `expected LINEUP, got ${c.end.mode}`),
          heading: (c) => ok(c.end.locomotion.yaw === c.start.locomotion.yaw, `expected heading held, got ${fmt(c.start.locomotion.yaw)} -> ${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw)) <= 0.3, `expected gaze settled, got diff ${fmt(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw))}`),
          extras: (c) => [
            { name: "prone rest", pass: c.end.pose.sit <= 0.1 && c.end.pose.popUp <= 0.02 && c.end.pose.roll === 0 && c.end.locomotion.speed === 0, detail: `sit=${fmt(c.end.pose.sit)} popUp=${fmt(c.end.pose.popUp)} roll=${fmt(c.end.pose.roll)} speed=${fmt(c.end.locomotion.speed)}` },
            { name: "no auto paddle-back", pass: c.end.locomotion.x === c.start.locomotion.x && c.end.locomotion.z === c.start.locomotion.z, detail: `stays where water left them: moved (${fmt(c.end.locomotion.x - c.start.locomotion.x, 4)}, ${fmt(c.end.locomotion.z - c.start.locomotion.z, 4)})` },
          ],
        },
      },
      {
        id: "wipeout-recover-paddle",
        label: "31 wipeout: paddle again",
        input: inputUp,
        until: (_s, phaseT) => phaseT >= 0.8,
        maxDuration: 0.85,
        expect: {
          state: (c) => ok(c.end.mode === "PADDLE", `expected PADDLE, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw)) <= 0.05, `expected heading held, got ${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Math.abs(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw)) <= 0.4, `expected gaze forward, got diff ${fmt(wrapAngle(c.end.pose.gazeYaw - c.end.locomotion.yaw))}`),
          extras: (c) => [
            { name: "manual paddle works", pass: c.end.locomotion.speed > 0.4, detail: `speed=${fmt(c.end.locomotion.speed)}` },
            { name: "moves off the mark", pass: Math.hypot(c.end.locomotion.x - c.start.locomotion.x, c.end.locomotion.z - c.start.locomotion.z) > 0.05, detail: `moved ${fmt(Math.hypot(c.end.locomotion.x - c.start.locomotion.x, c.end.locomotion.z - c.start.locomotion.z))} m` },
          ],
        },
      },
    ],
  };
}

// --- Camera stabilisation / steering-onset scenario -------------------------

/** Deterministic long clean wave so the camera scenario never runs out of face. */
export function createCameraWave(): Wave {
  return createWave({
    ...PERFECT_WAVE_SPEC,
    id: "camera-0",
    arrival: 100,
    height: 1.6,
    peelSpeed: 0.3,
    steepness: 0.8,
    shoulderLength: 70,
  });
}

/** A surfer already standing on the camera wave at `t`. */
export function createStandingState(wave: Wave, t: number): SurferState {
  const base = createSurfer();
  return {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: {
      ...base.locomotion,
      x: wave.peakX + wave.peelDir * 8,
      z: waveCrestZ(wave, t) + 3.5,
      yaw: SHORE_YAW,
      speed: waveSpeed(wave),
    },
    pose: {
      ...base.pose,
      gazeYaw: SHORE_YAW,
      bodyYaw: SHORE_YAW,
      boardYaw: SHORE_YAW,
      popUp: 1,
      sit: 0,
    },
    riding: createRideState(t),
  };
}

function cameraScenario(): ScenarioSpec {
  const wave = createCameraWave();
  const t0 = wave.breakStart + 1;
  return {
    name: "camera",
    field: { activeWavesAt: () => [wave] },
    outcome: () => "ride",
    initialState: createStandingState(wave, t0),
    startT: t0,
    steps: [
      {
        id: "brief-look",
        label: "32 brief look (camera only, eases back on release)",
        // 34 px @ 320 viewport = 0.28 reference widths = 0.57 rad target (< 0.63 onset).
        input: (phaseT) => (phaseT < 0.25 ? frame(34, 0) : idleFrame()),
        until: (_s, phaseT) => phaseT >= 1.2,
        maxDuration: 1.3,
        expect: {
          state: (c) => ok(c.end.mode === "RIDING", `expected RIDING, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw)) <= lookSteerBound(c), `expected no steering from a brief look, got ${fmt(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw))}`),
          gaze: (c) => ok(c.metrics.maxGlance > 0.15, `expected the camera to look, got max |glance|=${fmt(c.metrics.maxGlance)}`),
          extras: (c) => [
            { name: "brief look = look only (route untouched)", pass: Math.abs(c.end.riding?.steering?.route ?? 1) <= 0.005, detail: `route=${fmt(c.end.riding?.steering?.route ?? NaN, 4)}` },
            { name: "release eases back", pass: Math.abs(c.end.riding?.steering?.look ?? 1) < 0.08, detail: `look=${fmt(c.end.riding?.steering?.look ?? NaN)}` },
            { name: "max gaze angular step during brief look", pass: c.metrics.maxGazeStep <= RIDING_LOOK.maxRate * SCRIPT_DT + 1e-6, detail: `${fmt(c.metrics.maxGazeStep, 4)} rad/frame (cap ${fmt(RIDING_LOOK.maxRate * SCRIPT_DT, 4)})` },
            { name: "max camera angular step during brief look", pass: c.metrics.maxCameraStep <= CAMERA_LOOK.maxYawRate * SCRIPT_DT + 1e-6, detail: `${fmt(c.metrics.maxCameraStep, 4)} rad/frame (cap ${fmt(CAMERA_LOOK.maxYawRate * SCRIPT_DT, 4)})` },
            { name: "max camera FOV step", pass: c.metrics.maxCameraFovStep <= CAMERA_LOOK.maxFovRate * SCRIPT_DT + 1e-6, detail: `${fmt(c.metrics.maxCameraFovStep, 3)} deg/frame` },
          ],
        },
      },
      {
        id: "sustained-look",
        label: "33 sustained look (36 deg / 0.35 s onset, below kick-out)",
        // 90 px @ 320 viewport = 0.74 widths = 1.52 rad target (< 2.0 exit angle).
        input: (phaseT) => (phaseT < 0.9 ? frame(90, 0) : idleFrame()),
        until: (_s, phaseT) => phaseT >= 1.3,
        maxDuration: 1.4,
        expect: {
          state: (c) => ok(c.end.mode === "RIDING", `expected RIDING, got ${c.end.mode}`),
          heading: (c) => ok(Math.abs(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw)) <= lookSteerBound(c), `expected bounded carve, got ${fmt(wrapAngle(c.end.locomotion.yaw - c.start.locomotion.yaw))}`),
          gaze: (c) => ok(c.metrics.maxGlance > 0.2, `expected the camera to look, got max |glance|=${fmt(c.metrics.maxGlance)}`),
          extras: (c) => [
            { name: "sustained-look onset angle ~35-40 deg", pass: c.metrics.onsetAngleSeen !== null && c.metrics.onsetAngleSeen >= 0.60 && c.metrics.onsetAngleSeen <= 0.78, detail: `${c.metrics.onsetAngleSeen === null ? "never" : fmt((c.metrics.onsetAngleSeen * 180) / Math.PI, 1) + " deg"}` },
            { name: "sustained-look onset timing ~0.35 s", pass: c.metrics.steeringOnsetT !== null && c.metrics.steeringOnsetT >= 0.30 && c.metrics.steeringOnsetT <= 0.48, detail: `${c.metrics.steeringOnsetT === null ? "never" : fmt(c.metrics.steeringOnsetT, 3) + " s"}` },
            { name: "route engaged after onset", pass: Math.abs(c.end.riding?.steering?.route ?? 0) > 0.01, detail: `route=${fmt(c.end.riding?.steering?.route ?? NaN, 4)}` },
            { name: "stays below kick-out exit angle", pass: Math.abs(c.end.riding?.steering?.look ?? 1) < RIDE.kickoutExitAngle, detail: `look=${fmt(c.end.riding?.steering?.look ?? NaN)} (exit ${fmt(RIDE.kickoutExitAngle)})` },
            { name: "max gaze angular step during sustained look", pass: c.metrics.maxGazeStep <= RIDING_LOOK.maxRate * SCRIPT_DT + 1e-6, detail: `${fmt(c.metrics.maxGazeStep, 4)} rad/frame (cap ${fmt(RIDING_LOOK.maxRate * SCRIPT_DT, 4)})` },
            { name: "max camera angular step during sustained look", pass: c.metrics.maxCameraStep <= CAMERA_LOOK.maxYawRate * SCRIPT_DT + 1e-6, detail: `${fmt(c.metrics.maxCameraStep, 4)} rad/frame` },
          ],
        },
      },
      {
        id: "exit-continuity",
        label: "34 ride exit (continuous camera, no snap)",
        input: inputIdle,
        until: (s) => s.mode !== "RIDING",
        maxDuration: 60.0,
        expect: {
          state: (c) => ok(c.end.mode === "PADDLE" || c.end.mode === "LINEUP", `expected gentle prone exit, got ${c.end.mode}`),
          heading: (c) => ok(Number.isFinite(c.end.locomotion.yaw), `finite exit heading ${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Number.isFinite(c.end.pose.gazeYaw), `finite exit gaze ${fmt(c.end.pose.gazeYaw)}`),
          extras: (c) => [
            { name: "max camera angular step at ride exit", pass: c.metrics.maxExitCameraStep <= CAMERA_LOOK.maxYawRate * SCRIPT_DT + 1e-6, detail: `${fmt(c.metrics.maxExitCameraStep, 4)} rad/frame (cap ${fmt(CAMERA_LOOK.maxYawRate * SCRIPT_DT, 4)})` },
            { name: "max camera FOV step at ride exit", pass: c.metrics.maxExitCameraFovStep <= CAMERA_LOOK.maxFovRate * SCRIPT_DT + 1e-6, detail: `${fmt(c.metrics.maxExitCameraFovStep, 3)} deg/frame` },
          ],
        },
      },
      {
        id: "exit-settle",
        label: "35 post-exit settle (1.5 s continuous)",
        input: inputIdle,
        until: (_s, phaseT) => phaseT >= 1.5,
        maxDuration: 1.6,
        expect: {
          state: (c) => ok(c.end.mode === "PADDLE" || c.end.mode === "LINEUP", `expected prone after exit, got ${c.end.mode}`),
          heading: (c) => ok(Number.isFinite(c.end.locomotion.yaw), `finite heading ${fmt(c.end.locomotion.yaw)}`),
          gaze: (c) => ok(Number.isFinite(c.end.pose.gazeYaw), `finite gaze ${fmt(c.end.pose.gazeYaw)}`),
          extras: (c) => [
            { name: "max camera angular step across exit blend", pass: c.metrics.maxExitCameraStep <= CAMERA_LOOK.maxYawRate * SCRIPT_DT + 1e-6, detail: `${fmt(c.metrics.maxExitCameraStep, 4)} rad/frame` },
            { name: "max camera FOV step across exit blend", pass: c.metrics.maxExitCameraFovStep <= CAMERA_LOOK.maxFovRate * SCRIPT_DT + 1e-6, detail: `${fmt(c.metrics.maxExitCameraFovStep, 3)} deg/frame` },
          ],
        },
      },
    ],
  };
}

// --- Public API -------------------------------------------------------------

/** Run the full deterministic perfect-wave script and return all checks. */
export function runPerfectWaveScript(options: ScriptRunOptions = {}): ScriptReport {
  const params = options.params ?? { ...DEFAULT_PARAMS };
  const dt = options.dt !== undefined && options.dt > 0 ? options.dt : SCRIPT_DT;
  const scenarios = [perfectWaveScenario(), missScenario(), wipeoutScenario(), cameraScenario()];
  const steps: ScriptStepReport[] = [];
  for (const scenario of scenarios) {
    steps.push(...runScenario(scenario, params, dt));
  }
  const checks = steps.flatMap((s) => s.checks);
  const passed = checks.filter((c) => c.pass).length;
  const failed = checks.length - passed;
  const simSeconds = steps.reduce((sum, s) => sum + s.duration, 0);
  const summary =
    `${failed === 0 ? "PASS" : "FAIL"} ${passed}/${checks.length} checks ` +
    `across ${steps.length} steps (${fmt(simSeconds, 1)}s simulated)`;
  return {
    script: PERFECT_SCRIPT_NAME,
    seed: PERFECT_SCRIPT_SEED,
    ok: failed === 0,
    checks,
    steps,
    passed,
    failed,
    simSeconds,
    summary,
  };
}

/** Human-readable pass/fail list: one line per check plus a summary header. */
export function formatScriptReport(report: ScriptReport): string[] {
  const lines: string[] = [`[script=${report.script}] ${report.summary}`];
  for (const step of report.steps) {
    for (const check of step.checks) {
      lines.push(`${check.pass ? "PASS" : "FAIL"} [${check.scenario}/${check.stepId}] ${check.name} — ${check.detail}`);
    }
  }
  return lines;
}

// ===========================================================================
// In-app full-loop script runner (?tune -> Script test)
// ===========================================================================
//
// Unlike the deterministic perfect-wave harness above, this runner drives the
// live game: it reads the current Params and WaveField every frame, resets
// nothing except by the caller, and reports per-step observations plus a
// copyable Markdown/JSON feedback packet.


export interface ScriptGesture {
  dx: number;
  dy: number;
  speed?: number;
}

export const SCRIPT_INPUTS: Readonly<Record<string, ScriptGesture>> = {
  idle: { dx: 0, dy: 0 },
  paddle: { dx: 0, dy: -140 },
  hold: { dx: 0, dy: 140 },
  lookBackRight: { dx: 96, dy: 0 },
  lookBackLeft: { dx: -96, dy: 0 },
  rideShoulder: { dx: 96, dy: -24 },
  rideCutback: { dx: -96, dy: -24 },
};

/** Build a DragFrame from a named gesture; idle stays an inactive frame. */
export function scriptDragFrame(gesture: ScriptGesture | string): DragFrame {
  const g = typeof gesture === "string" ? (SCRIPT_INPUTS[gesture] ?? SCRIPT_INPUTS.idle!) : gesture;
  if (!g || (Math.abs(g.dx) < 10 && Math.abs(g.dy) < 10)) return idleFrame();
  return buildDragFrame(true, g.dx, g.dy, g.speed ?? 180, SCRIPT_VIEWPORT);
}

export interface SurferSample {
  t: number;
  state: string;
  heading: number;
  gaze: number;
  gazePitch: number;
  x: number;
  z: number;
  speed: number;
  popUp: number;
  sit: number;
  outcome: CatchOutcome | null;
}

/** Snapshot of the player state used by reports and expectations. */
export function sampleSurfer(state: SurferState, t: number): SurferSample {
  return {
    t,
    state: state.mode,
    heading: wrapAngle(state.locomotion.yaw),
    gaze: wrapAngle(state.pose.gazeYaw),
    gazePitch: state.pose.gazePitch,
    x: state.locomotion.x,
    z: state.locomotion.z,
    speed: state.locomotion.speed,
    popUp: state.pose.popUp,
    sit: state.pose.sit,
    outcome: state.outcome,
  };
}

export const SCRIPT_CATCH = {
  /** Minimum (breakEnd - arrival) for a wave to count as having a rideable wall. */
  wallMin: -2.5,
} as const;

/** World z of the crest is waveSpeed * (t - arrival); time when it reaches z. */
export function waveCrestTimeAt(wave: Wave, z: number): number {
  return wave.arrival + z / waveSpeed(wave);
}

/** Earliest not-yet-passed wave with a rideable wall. */
export function nextRideableWave(waves: readonly Wave[], t: number): Wave | null {
  let best: Wave | null = null;
  for (const w of waves) {
    if (w.breakEnd - w.arrival < SCRIPT_CATCH.wallMin) continue;
    if (w.arrival < t - 2) continue;
    if (w.endTime < t) continue;
    if (!best || w.arrival < best.arrival) best = w;
  }
  return best;
}

export interface ScriptExpectation {
  state?: string;
  heading?: number;
  headingTol?: number;
  gaze?: number;
  gazeTol?: number;
  checks?: Array<{
    label: string;
    test: (sample: SurferSample, ctx: ScriptObserveContext) => boolean;
  }>;
}

export interface ScriptStep {
  id: string;
  label: string;
  input: string | ScriptGesture | ((ctx: ScriptObserveContext) => string | ScriptGesture);
  timeout: number;
  /** Minimum time the step stays live before an `until` condition may end it. */
  minDuration?: number;
  until?: (ctx: ScriptObserveContext) => boolean;
  when?: (ctx: ScriptObserveContext) => boolean;
  expect?: ScriptExpectation;
}

export interface ScriptDefinition {
  id: string;
  name: string;
  description: string;
  steps: ScriptStep[];
}

export interface ScriptObserveContext {
  state: SurferState;
  t: number;
  params: Params;
  waves: readonly Wave[];
  field?: WaveFieldLike | null;
  outcome?: CatchOutcome | null;
}

export interface ScriptStepObserved {
  state: string;
  statesSeen: string[];
  catchPhasesSeen: string[];
  headingRange: [number, number];
  gazeRange: [number, number];
  maxPopUp: number;
  maxSit: number;
  maxAbsGlance: number;
  maxChaseAngle: number;
  maxCameraStep: number;
  maxExitCameraStep: number;
  steeringOnsetT: number | null;
  outcomeSeen: CatchOutcome | null;
  headingDeg: number;
  gazeDeg: number;
}

export interface ScriptStepResult {
  index: number;
  id: string;
  label: string;
  status: "ok" | "off";
  endedBy: "timeout" | "until" | "stopped";
  flags: string[];
  expectations: string[];
  duration: number;
  startT: number;
  endT: number;
  final: SurferSample;
  observed: ScriptStepObserved;
}

export interface ScriptRow {
  id: string;
  label: string;
  status: "pending" | "running" | "ok" | "off";
  result?: ScriptStepResult;
  live?: SurferSample;
}

export interface ScriptResult {
  scriptId: string;
  scriptName: string;
  status: "completed" | "aborted";
  finished: boolean;
  elapsed: number;
  steps: ScriptStepResult[];
  paramsStart: Params;
  paramsEnd: Params;
  lastOutcome: CatchOutcome | null;
}

export interface ScriptRunner {
  readonly running: boolean;
  readonly finished: boolean;
  input(): DragFrame;
  observe(
    state: SurferState,
    dt: number,
    t: number,
    params: Params,
    field?: WaveFieldLike | null,
  ): void;
  rows(): ScriptRow[];
  result(): ScriptResult;
  abort(): void;
}

function toDeg(rad: number): number {
  const d = (rad * 180) / Math.PI;
  const r = Math.round(d);
  return r === 0 ? 0 : r;
}

interface ObservedBuilder {
  state: string;
  statesSeen: Set<string>;
  catchPhases: Set<string>;
  minHeading: number;
  maxHeading: number;
  minGaze: number;
  maxGaze: number;
  maxPopUp: number;
  maxSit: number;
  maxAbsGlance: number;
  maxChaseAngle: number;
  maxCameraStep: number;
  maxExitCameraStep: number;
  steeringOnsetT: number | null;
  outcomeSeen: CatchOutcome | null;
  last?: SurferSample;
}

function buildObserved(
  state: SurferState,
  t: number,
): { obs: ObservedBuilder; sample: SurferSample } {
  const sample = sampleSurfer(state, t);
  const obs: ObservedBuilder = {
    state: sample.state,
    statesSeen: new Set([sample.state]),
    catchPhases: new Set([state.catch.phase]),
    minHeading: sample.heading,
    maxHeading: sample.heading,
    minGaze: sample.gaze,
    maxGaze: sample.gaze,
    maxPopUp: state.pose.popUp,
    maxSit: state.pose.sit,
    maxAbsGlance: Math.abs(state.pose.glanceYaw),
    maxChaseAngle: Math.max(Math.abs(state.chaseAngle), Math.abs(state.pose.glanceYaw)),
    maxCameraStep: 0,
    maxExitCameraStep: 0,
    steeringOnsetT: null,
    outcomeSeen: state.outcome,
    last: sample,
  };
  return { obs, sample };
}

function recordObserved(obs: ObservedBuilder, state: SurferState, t: number): void {
  const sample = sampleSurfer(state, t);
  obs.state = sample.state;
  obs.statesSeen.add(sample.state);
  obs.catchPhases.add(state.catch.phase);
  obs.minHeading = Math.min(obs.minHeading, sample.heading);
  obs.maxHeading = Math.max(obs.maxHeading, sample.heading);
  obs.minGaze = Math.min(obs.minGaze, sample.gaze);
  obs.maxGaze = Math.max(obs.maxGaze, sample.gaze);
  obs.maxPopUp = Math.max(obs.maxPopUp, state.pose.popUp);
  obs.maxSit = Math.max(obs.maxSit, state.pose.sit);
  obs.maxAbsGlance = Math.max(obs.maxAbsGlance, Math.abs(state.pose.glanceYaw));
  obs.maxChaseAngle = Math.max(
    obs.maxChaseAngle,
    Math.abs(state.chaseAngle),
    Math.abs(state.pose.glanceYaw),
  );
  if (state.outcome !== null) obs.outcomeSeen = state.outcome;
  obs.last = sample;
}

function finishObserved(obs: ObservedBuilder, sample: SurferSample): ScriptStepObserved {
  return {
    state: sample.state,
    statesSeen: [...obs.statesSeen],
    catchPhasesSeen: [...obs.catchPhases],
    headingRange: [obs.minHeading, obs.maxHeading],
    gazeRange: [obs.minGaze, obs.maxGaze],
    maxPopUp: obs.maxPopUp,
    maxSit: obs.maxSit,
    maxAbsGlance: obs.maxAbsGlance,
    maxChaseAngle: obs.maxChaseAngle,
    maxCameraStep: obs.maxCameraStep,
    maxExitCameraStep: obs.maxExitCameraStep,
    steeringOnsetT: obs.steeringOnsetT,
    outcomeSeen: obs.outcomeSeen,
    headingDeg: toDeg(sample.heading),
    gazeDeg: toDeg(sample.gaze),
  };
}

function stepExpectations(expect: ScriptExpectation | undefined): string[] {
  if (!expect) return [];
  const out: string[] = [];
  if (expect.state !== undefined) out.push(`state must be ${expect.state}`);
  if (expect.heading !== undefined) out.push(`heading must be ${toDeg(expect.heading)}° (+/- ${toDeg(expect.headingTol ?? 0.05)}°)`);
  if (expect.gaze !== undefined) out.push(`gaze must be ${toDeg(expect.gaze)}° (+/- ${toDeg(expect.gazeTol ?? 0.05)}°)`);
  for (const c of expect.checks ?? []) out.push(`check: ${c.label}`);
  return out;
}

function evaluateStep(
  expect: ScriptExpectation | undefined,
  sample: SurferSample,
  ctx: ScriptObserveContext,
): { flags: string[]; expectations: string[] } {
  const flags: string[] = [];
  const expectations = stepExpectations(expect);
  if (!expect) return { flags, expectations };
  if (expect.state !== undefined && sample.state !== expect.state) {
    flags.push(`state expected ${expect.state}, got ${sample.state}`);
  }
  if (expect.heading !== undefined) {
    const tol = expect.headingTol ?? 0.05;
    if (Math.abs(wrapAngle(sample.heading - expect.heading)) > tol + 1e-9) {
      flags.push(`heading expected ${toDeg(expect.heading)}°, got ${toDeg(sample.heading)}°`);
    }
  }
  if (expect.gaze !== undefined) {
    const tol = expect.gazeTol ?? 0.05;
    if (Math.abs(wrapAngle(sample.gaze - expect.gaze)) > tol + 1e-9) {
      flags.push(`gaze expected ${toDeg(expect.gaze)}°, got ${toDeg(sample.gaze)}°`);
    }
  }
  for (const check of expect.checks ?? []) {
    let pass = false;
    try {
      pass = check.test(sample, ctx) === true;
    } catch {
      pass = false;
    }
    if (!pass) flags.push(`check failed: ${check.label}`);
  }
  return { flags, expectations };
}

interface StepRuntime {
  step: ScriptStep;
  index: number;
  startT: number;
  elapsed: number;
  obs: ObservedBuilder;
  lastCtx: ScriptObserveContext;
}

class Runner implements ScriptRunner {
  private readonly def: ScriptDefinition;
  private index = 0;
  private active: StepRuntime | null = null;
  private completed: ScriptStepResult[] = [];
  private done = false;
  private abortedFlag = false;
  private elapsed = 0;
  private t = 0;
  private lastState: SurferState;
  private paramsStart: Params;
  private paramsEnd: Params;
  private lastOutcome: CatchOutcome | null = null;
  private lastCtx: ScriptObserveContext;
  private camera: CameraLookResult | null;
  private rideBlend = 0;
  private exitT: number | null = null;

  constructor(def: ScriptDefinition, initial: SurferState, params: Params) {
    this.def = def;
    this.lastState = initial;
    this.paramsStart = { ...params };
    this.paramsEnd = { ...params };
    this.lastCtx = { state: initial, t: 0, params, waves: [], field: null, outcome: null };
    this.camera = stepCameraLook(null, { dt: 0, gazeYaw: initial.pose.gazeYaw, gazePitch: initial.pose.gazePitch, rideBlend: 0, baseFov: 84 });
    this.startStep();
  }

  get running(): boolean {
    return !this.done;
  }

  get finished(): boolean {
    return this.done;
  }

  private ctxFor(state: SurferState, t: number, params: Params, field: WaveFieldLike | null | undefined, waves: readonly Wave[]): ScriptObserveContext {
    return {
      state,
      t,
      params,
      waves,
      field: field ?? null,
      outcome: this.lastOutcome,
    };
  }

  private visible(step: ScriptStep, ctx: ScriptObserveContext): boolean {
    if (!step.when) return true;
    try {
      return step.when(ctx) === true;
    } catch {
      return false;
    }
  }

  private startStep(): void {
    this.active = null;
    while (this.index < this.def.steps.length) {
      const step = this.def.steps[this.index]!;
      if (!this.visible(step, this.lastCtx)) {
        this.index++;
        continue;
      }
      const { obs } = buildObserved(this.lastState, this.t);
      this.active = {
        step,
        index: this.completed.length,
        startT: this.t,
        elapsed: 0,
        obs,
        lastCtx: this.lastCtx,
      };
      return;
    }
    this.done = true;
  }

  input(): DragFrame {
    if (!this.active || this.done) return idleFrame();
    const inp = this.active.step.input;
    const resolved = typeof inp === "function" ? inp(this.lastCtx) : inp;
    return scriptDragFrame(resolved);
  }

  observe(
    state: SurferState,
    dt: number,
    t: number,
    params: Params,
    field?: WaveFieldLike | null,
  ): void {
    if (this.done || !this.active) return;
    const step = this.active.step;
    let waves: readonly Wave[] = [];
    if (field) {
      try {
        waves = field.activeWavesAt(t);
      } catch {
        waves = [];
      }
    }
    this.t = t;
    this.lastState = state;
    this.paramsEnd = { ...params };
    this.elapsed += dt;
    if (state.outcome !== null) this.lastOutcome = state.outcome;
    if (this.lastState.mode === "RIDING" && state.mode !== "RIDING") this.exitT = t;
    this.rideBlend +=
      ((state.mode === "RIDING" ? 1 : 0) - this.rideBlend) *
      (1 - Math.exp(-dt / CAMERA_LOOK.exitTau));
    this.camera = stepCameraLook(this.camera, {
      dt,
      gazeYaw: state.pose.gazeYaw,
      lookBaseYaw: state.pose.gazeYaw - state.pose.glanceYaw,
      gazePitch: state.pose.gazePitch,
      rideBlend: this.rideBlend,
      baseFov: 84,
    });
    this.active.obs.maxCameraStep = Math.max(
      this.active.obs.maxCameraStep,
      Math.abs(this.camera.yawStep),
    );
    if (this.exitT !== null && t - this.exitT <= 1.5) {
      this.active.obs.maxExitCameraStep = Math.max(
        this.active.obs.maxExitCameraStep,
        Math.abs(this.camera.yawStep),
      );
    }
    const ctx = this.ctxFor(state, t, params, field, waves);
    this.lastCtx = ctx;
    this.active.lastCtx = ctx;
    this.active.elapsed += dt;
    recordObserved(this.active.obs, state, t);

    let endedBy: "until" | "timeout" | null = null;
    let timedOutWithUntil = false;
    if (step.until) {
      let met = false;
      try {
        met = step.until(ctx) === true;
      } catch {
        met = false;
      }
      const held = this.active.elapsed + 1e-9 >= (step.minDuration ?? 0);
      if (met && held) endedBy = "until";
    }
    if (!endedBy && this.active.elapsed >= step.timeout - 1e-9) {
      endedBy = "timeout";
      timedOutWithUntil = Boolean(step.until);
    }
    if (!endedBy) return;

    const sample = sampleSurfer(state, t);
    const { flags, expectations } = evaluateStep(step.expect, sample, ctx);
    if (timedOutWithUntil) {
      flags.unshift(`timed out after ${step.timeout}s before the step end condition was met`);
    }
    const status: "ok" | "off" = flags.length === 0 ? "ok" : "off";
    const result: ScriptStepResult = {
      index: this.completed.length,
      id: step.id,
      label: step.label,
      status,
      endedBy,
      flags,
      expectations,
      duration: this.active.elapsed,
      startT: this.active.startT,
      endT: t,
      final: sample,
      observed: finishObserved(this.active.obs, sample),
    };
    this.completed.push(result);
    this.index++;
    this.active = null;
    this.startStep();
  }

  rows(): ScriptRow[] {
    const out: ScriptRow[] = [];
    for (const r of this.completed) {
      out.push({ id: r.id, label: r.label, status: r.status, result: r });
    }
    if (this.active) {
      const step = this.active.step;
      out.push({
        id: step.id,
        label: step.label,
        status: "running",
        live: this.active.obs.last
          ? this.active.obs.last
          : sampleSurfer(this.lastState, this.t),
      });
    }
    if (!this.done) {
      let started = false;
      for (let i = this.index; i < this.def.steps.length; i++) {
        const step = this.def.steps[i]!;
        if (step === this.active?.step) {
          started = true;
          continue;
        }
        if (!this.active && !started) {
          if (!this.visible(step, this.lastCtx)) continue;
          out.push({ id: step.id, label: step.label, status: "pending" });
          started = true;
          continue;
        }
        if (this.visible(step, this.lastCtx)) {
          out.push({ id: step.id, label: step.label, status: "pending" });
        }
      }
    }
    return out;
  }

  result(): ScriptResult {
    return {
      scriptId: this.def.id,
      scriptName: this.def.name,
      status: this.abortedFlag ? "aborted" : "completed",
      finished: this.done,
      elapsed: this.elapsed,
      steps: [...this.completed],
      paramsStart: { ...this.paramsStart },
      paramsEnd: { ...this.paramsEnd },
      lastOutcome: this.lastOutcome,
    };
  }

  abort(): void {
    if (this.done) return;
    if (this.active) {
      const step = this.active.step;
      const sample = this.active.obs.last ?? sampleSurfer(this.lastState, this.t);
      const flags = ["stopped before the step completed"];
      const expectations = stepExpectations(step.expect);
      this.completed.push({
        index: this.completed.length,
        id: step.id,
        label: step.label,
        status: "off",
        endedBy: "stopped",
        flags,
        expectations,
        duration: this.active.elapsed,
        startT: this.active.startT,
        endT: this.t,
        final: sample,
        observed: finishObserved(this.active.obs, sample),
      });
    }
    this.active = null;
    this.abortedFlag = true;
    this.done = true;
  }
}

export function createScriptRunner(script: ScriptDefinition = FULL_LOOP_SCRIPT): ScriptRunner {
  return new Runner(script, createSurfer(), { ...DEFAULT_PARAMS });
}

// --- Full-loop script -------------------------------------------------------

/**
 * Crest distance (metres seaward of the lineup) that starts the lie-down/chase.
 * The wave front reaches the catch window when the crest is ~11 m out; starting
 * 26 m out leaves ~4 s of visible, real-time chase after the 0.95 s lie-down
 * and the 0.7 s look-back + 0.3 s gaze release, so the approach, propulsion,
 * takeoff and 1.6 s pop-up all play at their true pace in the live panel.
 */
export const SCRIPT_CHASE_LEAD_M = 26;

/** Wait until the next rideable wave is at the scripted chase lead distance. */
function waveReadyToChase(ctx: ScriptObserveContext): boolean {
  const target = nextRideableWave(ctx.waves, ctx.t);
  if (!target) return false;
  return ctx.t >= waveCrestTimeAt(target, -SCRIPT_CHASE_LEAD_M);
}

const G = {
  /** Tight angular tolerance (rad) for the settled seaward poses. */
  seawardTol: 0.03,
  /** Tight relative gaze tolerance (rad) when the head should track the board. */
  trackTol: 0.25,
  /** Minimum look-back offset over the shoulder (rad). */
  lookBackMin: 1.5,
  /** Minimum look-back pitch lift below the flat gaze (rad). */
  lookBackLift: 0.15,
  /** Shoreward heading tolerance (rad) for READY. */
  readyShoreTol: 0.05,
  /** Gaze offset from straight-to-shore still allowed at READY / wait. */
  readyGazeTol: 0.35,
} as const;

/** Signed gaze offset from the board heading (rad, + over the right shoulder). */
function gazeOverBoard(sample: SurferSample): number {
  return wrapAngle(sample.gaze - sample.heading);
}

/** Signed heading offset from straight-to-shore (rad, + toward right shoulder). */
function headingOffShore(sample: SurferSample): number {
  return wrapAngle(sample.heading - Math.PI);
}

export const FULL_LOOP_SCRIPT: ScriptDefinition = {
  id: "full-loop",
  name: "Full loop",
  description: "Prone rest, paddle, sit/pivot, wait for the next wave, chase, look back, catch, ride and settle.",
  steps: [
    {
      id: "rest",
      label: "Rest in lineup",
      input: "idle",
      timeout: 1.0,
      expect: {
        state: "LINEUP",
        heading: 0,
        headingTol: 0.02,
        gaze: 0,
        gazeTol: 0.02,
      },
    },
    {
      id: "paddle",
      label: "Paddle out",
      input: SCRIPT_INPUTS.paddle!,
      timeout: 1.0,
      expect: {
        state: "PADDLE",
        heading: 0,
        headingTol: G.seawardTol,
        gaze: 0,
        gazeTol: G.seawardTol,
      },
    },
    {
      id: "release",
      label: "Release and coast",
      input: "idle",
      timeout: 1.0,
      expect: {
        state: "LINEUP",
        heading: 0,
        headingTol: G.seawardTol,
        gaze: 0,
        gazeTol: G.seawardTol,
      },
    },
    {
      id: "sit",
      label: "Sit up",
      input: SCRIPT_INPUTS.hold!,
      timeout: 0.4,
      expect: {
        state: "SITTING",
        heading: 0,
        headingTol: G.seawardTol,
        gaze: 0,
        gazeTol: G.seawardTol,
        checks: [
          {
            label: "gaze lifts to sitting eye line",
            test: (s) => s.gazePitch >= 0.3,
          },
        ],
      },
    },
    {
      id: "pivot",
      label: "Seated pivot",
      input: SCRIPT_INPUTS.hold!,
      timeout: 1.0,
      until: (ctx) => ctx.state.mode === "TURNING",
      expect: {
        state: "TURNING",
        checks: [
          {
            label: "gaze leads the seated pivot seaward",
            test: (s) => {
              const off = gazeOverBoard(s);
              return off >= 0.005 && off <= 0.3 && Math.abs(s.heading) <= 0.25;
            },
          },
        ],
      },
    },
    {
      id: "pivot-wait",
      label: "Turn to shore",
      input: "idle",
      timeout: 5.0,
      until: (ctx) => ctx.state.mode === "READY",
      expect: {
        state: "READY",
        checks: [
          {
            label: "heading settles shoreward at READY",
            test: (s) => Math.abs(Math.abs(wrapAngle(s.heading)) - Math.PI) <= G.readyShoreTol,
          },
          {
            label: "gaze finishes the wave watch toward shore",
            test: (s) =>
              Math.abs(wrapAngle(s.gaze)) >= 2.5 &&
              Math.abs(gazeOverBoard(s)) <= G.readyGazeTol,
          },
        ],
      },
    },
    {
      id: "wait-wave",
      label: "Wait for the wave",
      input: "idle",
      timeout: 45.0,
      until: waveReadyToChase,
      expect: {
        state: "READY",
        checks: [
          {
            label: "heading holds shoreward while waiting",
            test: (s) => Math.abs(Math.abs(wrapAngle(s.heading)) - Math.PI) <= G.readyShoreTol,
          },
          {
            label: "gaze watches the incoming wave near the shore line",
            test: (s) =>
              Math.abs(wrapAngle(s.gaze)) >= 2.6 &&
              Math.abs(gazeOverBoard(s)) <= 0.2,
          },
        ],
      },
    },
    {
      id: "lie",
      label: "Lie down and kick",
      input: SCRIPT_INPUTS.paddle!,
      timeout: 2.0,
      minDuration: 0.9,
      until: (ctx) => ctx.state.mode === "CHASE",
      expect: {
        state: "CHASE",
        checks: [
          {
            label: "heading settles on the automatic takeoff line",
            test: (s) => Math.abs(headingOffShore(s)) <= 0.35,
          },
          {
            label: "gaze follows the chase line as the kick ends",
            test: (s) => Math.abs(gazeOverBoard(s)) <= G.trackTol,
          },
          {
            label: "kick and lie-down start the chase",
            test: (_s, ctx) => ctx.state.mode === "CHASE",
          },
        ],
      },
    },
    {
      id: "lookback",
      label: "Look back over the shoulder",
      input: SCRIPT_INPUTS.lookBackRight!,
      timeout: 0.7,
      expect: {
        state: "CHASE",
        checks: [
          {
            label: "gaze looks back over the right shoulder",
            test: (s, ctx) => {
              const off = gazeOverBoard(s);
              return off >= G.lookBackMin && off <= ctx.params.glanceMaxYaw + 0.02;
            },
          },
          {
            label: "gaze lifts to the incoming wave face",
            test: (s) => s.gazePitch <= BASE_GAZE_PITCH - G.lookBackLift,
          },
          {
            label: "look-back leaves the board on its takeoff line",
            test: (s) => Math.abs(headingOffShore(s)) <= 0.35,
          },
        ],
      },
    },
    {
      id: "release-look",
      label: "Ease gaze forward",
      input: "idle",
      timeout: 0.3,
      expect: {
        state: "CHASE",
        checks: [
          {
            label: "gaze eases forward off the shoulder",
            test: (s) => {
              const off = gazeOverBoard(s);
              return off >= 0.2 && off <= 1.25;
            },
          },
          {
            label: "gaze pitch rises off the wave face",
            test: (s) => s.gazePitch >= -0.06,
          },
        ],
      },
    },
    {
      id: "catch",
      label: "Catch the wave",
      input: "idle",
      timeout: 12.0,
      minDuration: 1.0,
      until: (ctx) => ctx.state.outcome !== null,
      expect: {
        checks: [
          {
            label: "catch outcome sampled",
            test: (_s, ctx) => ctx.state.outcome !== null,
          },
          {
            label: "gaze settles forward along the takeoff line as the catch fires",
            test: (s) =>
              Math.abs(gazeOverBoard(s)) <= 0.35 &&
              Math.abs(headingOffShore(s)) <= 0.35,
          },
        ],
      },
    },
    {
      id: "ride-pop",
      label: "Pop up",
      input: "idle",
      timeout: 5.0,
      minDuration: 1.0,
      until: (ctx) => ctx.state.mode === "RIDING",
      when: (ctx) => ctx.outcome === "ride",
      expect: {
        state: "RIDING",
        checks: [
          {
            label: "gaze stays forward along the board through the pop-up",
            test: (s) => Math.abs(gazeOverBoard(s)) <= G.trackTol,
          },
          {
            label: "heading holds the takeoff line through the pop-up",
            test: (s) => Math.abs(headingOffShore(s)) <= 0.35,
          },
          {
            label: "pop-up rises to the standing threshold",
            test: (s) => s.popUp >= RIDE.popupThreshold - 1e-6,
          },
        ],
      },
    },
    {
      id: "ride",
      label: "Ride the shoulder",
      input: "idle",
      timeout: 1.2,
      when: (ctx) => ctx.outcome === "ride",
      expect: {
        state: "RIDING",
        checks: [
          {
            label: "gaze stays near the straight-to-shore shoulder line",
            test: (s) => Math.abs(wrapAngle(s.gaze - Math.PI)) <= 0.2,
          },
          {
            label: "heading carves toward the shoulder",
            test: (s) => {
              const off = headingOffShore(s);
              return off >= 0.2 && off <= 0.85;
            },
          },
          {
            label: "gaze and board stay within the shoulder sector",
            test: (s) => Math.abs(gazeOverBoard(s)) <= 0.75,
          },
        ],
      },
    },
    {
      id: "ride-down",
      label: "Swipe down — camera look only",
      input: SCRIPT_INPUTS.hold!,
      timeout: 0.5,
      when: (ctx) => ctx.outcome === "ride",
      expect: {
        state: "RIDING",
        checks: [
          {
            label: "down swipe never lies the rider down or sits them up",
            test: (s, ctx) =>
              s.state === "RIDING" &&
              s.popUp >= RIDE.popupThreshold - 1e-6 &&
              s.sit <= 0.02 &&
              ctx.state.pose.pivot <= 0.02,
          },
          {
            label: "down swipe only tilts the camera and gaze down onto the deck",
            test: (s) => s.gazePitch >= 0.65,
          },
          {
            label: "down swipe leaves the automatic ride line and trim untouched",
            test: (_s, ctx) => {
              const riding = ctx.state.riding;
              return (
                riding !== null &&
                riding.line === "shore" &&
                Math.abs(riding.trim) <= 0.01 &&
                Math.abs(wrapAngle(riding.targetYaw - Math.PI)) <= 0.02
              );
            },
          },
        ],
      },
    },
    {
      id: "ride-end",
      label: "Ride ends prone",
      input: "idle",
      timeout: 30.0,
      until: (ctx) => ctx.state.mode === "LINEUP",
      when: (ctx) => ctx.outcome === "ride",
      expect: {
        state: "LINEUP",
        checks: [
          {
            label: "gaze settles along the board as the ride ends",
            test: (s) => Math.abs(gazeOverBoard(s)) <= 0.15,
          },
          {
            label: "gaze faces shoreward after the ride",
            test: (s) => Math.abs(wrapAngle(s.gaze)) >= 2.8,
          },
        ],
      },
    },
    {
      id: "weak-glide",
      label: "Weak glide ends prone",
      input: "idle",
      timeout: 12.0,
      until: (ctx) => ctx.state.mode === "LINEUP",
      when: (ctx) => ctx.outcome === "weak" || ctx.outcome === "wipeout",
      expect: {
        state: "LINEUP",
        checks: [
          {
            label: "no pop-up during weak glide",
            test: (_s, ctx) => ctx.state.pose.popUp <= 0.35,
          },
          {
            label: "gaze settles along the board after the weak glide",
            test: (s) =>
              Math.abs(gazeOverBoard(s)) <= 0.35 &&
              Math.abs(wrapAngle(s.gaze)) >= 2.7,
          },
        ],
      },
    },
    {
      id: "slip-recover",
      label: "Foot slip recovers prone",
      input: "idle",
      timeout: 6.0,
      until: (ctx) => ctx.state.mode === "LINEUP",
      when: (ctx) => ctx.outcome === "slip",
      expect: {
        state: "LINEUP",
        checks: [
          {
            label: "pop-up stays low after recovering prone",
            test: (_s, ctx) => ctx.state.pose.popUp <= 0.15,
          },
          {
            label: "gaze settles along the board after the slip",
            test: (s) =>
              Math.abs(gazeOverBoard(s)) <= 0.3 &&
              Math.abs(wrapAngle(s.gaze)) >= 2.7,
          },
        ],
      },
    },
    {
      id: "settle",
      label: "Settle — idle holds still",
      input: "idle",
      timeout: 0.5,
      expect: {
        state: "LINEUP",
        checks: [
          {
            label: "gaze rests along the board at shoreward idle",
            test: (s) =>
              Math.abs(gazeOverBoard(s)) <= 0.15 &&
              Math.abs(wrapAngle(s.gaze)) >= 2.75,
          },
        ],
      },
    },
  ],
};

export const SCRIPTS: readonly ScriptDefinition[] = [FULL_LOOP_SCRIPT];

export interface ScriptWaveConfig {
  seed: string;
  hour: number;
  outcome: "natural" | "ride" | "weak" | "slip";
}

export interface ScriptReportMeta {
  startedAt: string;
  finishedAt: string;
  waveConfigStart: ScriptWaveConfig;
  waveConfigEnd: ScriptWaveConfig;
}

export function diffParams(
  start: Params | null | undefined,
  end: Params | null | undefined,
): Partial<Record<keyof Params, { from: number; to: number }>> {
  if (!start || !end) return {};
  const out: Partial<Record<keyof Params, { from: number; to: number }>> = {};
  for (const key of Object.keys(start) as (keyof Params)[]) {
    if (start[key] !== end[key]) out[key] = { from: start[key], to: end[key] };
  }
  return out;
}

function fmtNum(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(3)));
}

export interface ScriptStepReportRow {
  index: number;
  id: string;
  label: string;
  status: "ok" | "off";
  endedBy: string;
  duration: number;
  flags: string[];
  expectations: string[];
  final: SurferSample;
  observed: ScriptStepObserved;
}

export interface ScriptReportMetaOut {
  start: ScriptWaveConfig;
  end: ScriptWaveConfig;
  changed: string[];
}

export interface FullScriptReport {
  kind: "inwave-script-report";
  version: 1;
  script: { id: string; name: string };
  run: {
    status: string;
    startedAt: string;
    finishedAt: string;
    durationSec: number;
    elapsed: number;
    stepsTotal: number;
    stepsOk: number;
    stepsOff: number;
    offSteps: Array<{ index: number; id: string; label: string; flags: string[] }>;
    lastOutcome: CatchOutcome | null;
    waveConfig: ScriptReportMetaOut;
  };
  params: {
    start: Params;
    end: Params;
    changed: Partial<Record<keyof Params, { from: number; to: number }>>;
  };
  steps: ScriptStepReportRow[];
}

export function buildScriptReport(result: ScriptResult, meta: ScriptReportMeta): FullScriptReport {
  const steps: ScriptStepReportRow[] = result.steps.map((s, index) => ({
    index,
    id: s.id,
    label: s.label,
    status: s.status,
    endedBy: s.endedBy,
    duration: s.duration,
    flags: [...s.flags],
    expectations: [...s.expectations],
    final: s.final,
    observed: { ...s.observed },
  }));
  const offSteps = steps
    .filter((s) => s.status !== "ok")
    .map((s) => ({ index: s.index, id: s.id, label: s.label, flags: [...s.flags] }));
  const start = meta.waveConfigStart;
  const end = meta.waveConfigEnd;
  const changed: string[] = [];
  for (const key of Object.keys(start) as (keyof ScriptWaveConfig)[]) {
    if (start[key] !== end[key]) changed.push(key);
  }
  return {
    kind: "inwave-script-report",
    version: 1,
    script: { id: result.scriptId, name: result.scriptName },
    run: {
      status: result.status,
      startedAt: meta.startedAt,
      finishedAt: meta.finishedAt,
      durationSec: result.elapsed,
      elapsed: result.elapsed,
      stepsTotal: steps.length,
      stepsOk: steps.filter((s) => s.status === "ok").length,
      stepsOff: offSteps.length,
      offSteps,
      lastOutcome: result.lastOutcome,
      waveConfig: { start: { ...start }, end: { ...end }, changed },
    },
    params: {
      start: { ...result.paramsStart },
      end: { ...result.paramsEnd },
      changed: diffParams(result.paramsStart, result.paramsEnd),
    },
    steps,
  };
}

export function formatScriptFeedback(report: FullScriptReport): string {
  const run = report.run;
  const params = report.params;
  const steps = report.steps;
  const label =
    run.status === "aborted"
      ? "ABORTED"
      : run.stepsOff === 0
        ? "PASS"
        : "FLAGGED";
  const duration = run.durationSec ?? run.elapsed ?? 0;
  const wc = run.waveConfig;
  const changedParams = Object.keys(params.changed).sort();
  const paramLine =
    changedParams.length === 0
      ? "Tune settings changed live during run: none"
      : "Tune settings changed live during run: " +
        changedParams
          .map((k) => {
            const c = params.changed[k as keyof Params]!;
            return `${k}: ${fmtNum(c.from)} → ${fmtNum(c.to)}`;
          })
          .join(", ");
  const lines: string[] = [
    `# inwave script feedback — ${report.script.name} — ${label}`,
    "",
    `${run.stepsOk}/${run.stepsTotal} steps ok · ${run.stepsOff} flagged off · run ${duration.toFixed(1)}s`,
    `Wave config: seed "${wc.start.seed}" → "${wc.end.seed}", hour ${fmtNum(wc.start.hour)} → ${fmtNum(wc.end.hour)}, outcome ${wc.start.outcome} → ${wc.end.outcome}`,
    `changed live: ${wc.changed.length > 0 ? wc.changed.join(", ") : "none"}`,
    paramLine,
    `Catch outcome: ${run.lastOutcome ?? "none"}`,
    "",
    "## Flagged off steps",
  ];
  if (run.offSteps.length === 0) {
    lines.push("None — every step matched its expectations.");
  } else {
    for (const off of run.offSteps) {
      const why = off.flags && off.flags.length > 0 ? ` — ${off.flags.join("; ")}` : "";
      lines.push(`- [${off.index}] ${off.label}${why}`);
    }
  }
  lines.push("");
  lines.push("| # | Step | Result | State | Heading | Gaze | Notes |");
  lines.push("|---|------|--------|-------|---------|------|-------|");
  for (const s of steps) {
    const result = s.status === "ok" ? "OK" : "OFF";
    const note = s.flags.length > 0 ? s.flags.join("; ") : "";
    lines.push(
      `| ${s.index} | ${s.label} | ${result} | ${s.observed.state} | ${s.observed.headingDeg}° | ${s.observed.gazeDeg}° | ${note} |`,
    );
  }
  return lines.join("\n");
}
