// Riding layer (P03): live steering along the wave face with the
// movement-inertia lag chain (gaze leads, body delays, board follows by
// inertia). Owner supplement: a brief left/right look (<= steerLookOnly) is
// camera-only; a sustained hold carves ("look where you go"), and holding the
// nose past kickoutExitAngle (2.0 rad = 114.6 deg off the ride line) through
// the kickoutGrace window confirms a deliberate kick-out: the nose carries
// over the shoulder/back and the rider lies down on the calm water behind the
// crest, then paddles back manually. Below the exit angle a carve/cutback
// never lies the rider down. Looking toward the shoulder travels along the face toward the
// unbroken shoulder/arm, looking toward shore rides straight down the face to
// shore, and looking back against the wave (toward the breaking front) cuts
// back. Speed is analytic from face slope + shoulder position: the pocket and
// steep upper third are fastest, the flat shoulder drags/stalls and loses the
// wave, front-foot pressure (trim +1) accelerates down the face and back-foot
// pressure (trim -1) brakes. Riders too slow get caught gently by whitewater;
// riders too fast run out onto the flat shoulder (off-shoulder). All exits are
// gentle: there is no wipeout, score or failure state.

import type { Wave, WaveSample } from "./wave.ts";
import {
  WAVE_SHAPE,
  breakingFrontX,
  sampleWave,
  waveCrestZ,
  waveSpeed,
} from "./wave.ts";
import {
  DEFAULT_RIDE_DYNAMICS,
  type Params,
  type RideDynamicsParams,
} from "./params.ts";
import { SHORE_YAW, wrapAngle } from "./state-machine.ts";
import {
  stepRiderBinding,
  type RideZone,
  type ZoneBlend,
} from "./rider-binding.ts";

export type RideLine = "shoulder" | "shore" | "cutback";
export type RideExit =
  | "wave-done"
  | "off-shoulder"
  | "cutback-exit"
  | "lost-face"
  | "whitewater-end"
  | "kick-out"
  | null;

export const RIDE = {
  /** Pose pop-up level at which TAKEOFF settles into standing RIDING. */
  popupThreshold: 0.95,
  /** Heading fraction of the shoulder line vector (lateral peelDir, shoreward). */
  shoulderLateral: 0.52,
  shoulderShore: 0.854,
  /** Gaze lateral offset (fraction of gazeYawRange) needed to switch line. */
  lineThreshold: 0.25,
  /** Heading steering gain (rad/s per rad of heading error) and rate scale. */
  steerGain: 2.6,
  maxYawRateScale: 1.0,
  yawTau: 0.45,
  accelTau: 0.7,
  decelTau: 1.25,
  trimTau: 0.3,
  trimSpeedGain: 0.95,
  slopeGain: 2.4,
  slopeSpeedGain: 0.9,
  /** Seconds the board can spend off the face before the ride ends gently. */
  lostFaceGrace: 1.6,
  /** Face below this and foam below whitewaterSpentFoam means the catching whitewater is spent. */
  faceReadable: 0.035,
  /**
   * Foam level at the rider below which the whitewater that caught the board
   * has spent its energy. Wave-frame whitewater end (owner 2027-01-01): the
   * catch grace marks that the rider is in the broken section, but only the
   * decay of that whitewater ends the ride — never a live wall.
   */
  whitewaterSpentFoam: 0.12,
  /**
   * Metres either side of the advancing breaking front that still count as
   * the live seam. The unbroken mask and foam band overlap there, so both
   * can read dark for a moment while the wall is very much alive; treating
   * that as a lost face ended good-wave rides at the seam.
   */
  frontSeamAhead: 1.5,
  frontSeamBehind: 2.0,
  /** Behind-front distance that counts as a completed cutback exit. */
  cutbackExitBehind: 5.0,
  cutbackExitFoam: 0.86,
  cutbackMinTime: 1.8,
  shoulderExitMargin: 0.7,
  /** Default pop-up takeoff heading off straight-to-shore, toward the shoulder (rad). */
  takeoffAngle: 0.55,
  /** Seconds the default angled takeoff line is held after RIDING starts. */
  takeoffHold: 0.8,
  /** Seconds over which neutral gaze then eases from the takeoff line to shore. */
  takeoffRelease: 0.7,
  /**
   * Look-where-you-go steering arc: the board heading chases the gaze yaw,
   * clamped to this offset off straight-to-shore so a full look down the line
   * saturates at a powerful carving angle instead of spinning off the face.
   */
  maxCarveAngle: 0.62,
  gazeSteerGain: 1.0,
  /** Lean: heading error to roll target, and how quickly the rail rolls over. */
  leanGain: 1.35,
  leanTau: 0.26,
  /** Sustained rail lean while carving across the face at steady heading. */
  carveLean: 0.45,
  /** Rail engagement (edge bite): engages quickly, releases with inertia. */
  railTauUp: 0.22,
  railTauDown: 0.55,
  /** Momentum retention: builds while carving on rail, bleeds off off-line. */
  momentumTauUp: 0.55,
  momentumTauDown: 1.35,
  momentumBase: 0.42,
  momentumCarve: 0.36,
  momentumRail: 0.22,
  momentumMin: 0.3,
  momentumLoss: 0.72,
  /** Extra speed driven by an engaged rail carving along the face (m/s). */
  railDriveGain: 0.42,
  /** Speed scrubbed by heading error while turning without rail bite (m/s). */
  skidGain: 0.5,
  /** Target-speed bounds (m/s). The upper bound caps trim/pocket bonuses. */
  minSpeed: 0.25,
  maxSpeed: 9.5,
  // --- Owner supplement: over-turn = deliberate kick out -------------------
  /**
   * Continuous lateral look (s) past steerAngleMin that only sways the
   * camera/glance before the board starts carving. A brief look stays
   * camera-only; a sustained hold turns the board ("look where you go" comes
   * back into play). Owner spec: onset ~0.35 s past a ~35-40 deg look.
   */
  steerLookOnly: 0.35,
  /**
   * Minimum lateral look angle off the ride line (rad) for a held look to
   * count as a sustained turn. 36 deg = 0.628 rad: a softer look (e.g. a
   * casual glance below 35 deg) stays camera-only no matter how long it is
   * held, while the ~37 deg probe look engages after steerLookOnly.
   */
  steerAngleMin: (36 * Math.PI) / 180,
  /** Minimum |steerInput| that counts as holding a turn (noise floor). */
  steerHoldMin: 0.3,
  /** Commanded carve angle off the ride line after 1 s of hold (rad). */
  turnMax: 2.42,
  /**
   * Seconds the held-turn command takes to ramp from 0 to turnMax (s).
   * Onset moved earlier to 0.35 s; the ramp is lengthened so the full carve
   * still lands at ~1.55 s (0.35 + 1.2) as before (0.6 + 0.95), keeping the
   * carve gentle and the below-exit trajectory unchanged.
   */
  turnRamp: 1.2,
  /** Slew limit of the carve command so a release never snaps the target (rad/s). */
  steerSlew: 2.2,
  /** Extra board-side lag behind the body's carve target (s). */
  boardYawLag: 0.55,
  /** Body/gaze anticipation of the lagging board carve (fraction of the gap). */
  carveLead: 0.45,
  /**
   * Exit angle: the board nose this far off the ride line (rad) marks a
   * deliberate over-turn. 2.0 rad = 114.6 deg (owner band 110-130 deg).
   */
  kickoutExitAngle: 2.0,
  /** Re-centring hysteresis below the exit angle (rad). */
  kickoutHysteresis: 0.12,
  /** Grace held past the exit angle with readable cues before confirming (s). */
  kickoutGrace: 0.5,
  /** Heading held through the kick-out so the nose crosses over the shoulder/back (rad). */
  kickoutTurn: 2.46,
  /** Minimum board speed kept while kicking out up the face (m/s). */
  kickoutSpeed: 3.0,
  /** Distance behind the crest that counts as calm back water (m). */
  kickoutBehind: 1.4,
  /** Safety cap on the kick-out climb before lying down on the back (s). */
  kickoutMaxTime: 4.0,
  /** Cue blend time constant (s). */
  cueTau: 0.12,
  /**
   * Cancelled over-turn recovery (owner spec: re-centring inside the grace
   * cancels the exit and the ride continues). Once the nose has crossed the
   * exit angle and the player releases/re-centres before confirmation, the
   * board must be actively unwound back onto the auto line and the rider
   * pumped back onto the face instead of coasting over the back into
   * lost-face. The recovery is bounded; afterwards normal gentle exits resume.
   */
  recoverTime: 4.5,
  /** Faster carve-command unwind while recovering from a cancelled over-turn (rad/s). */
  recoverSlew: 5.5,
  /** Shorter board-follow lag while recovering so the nose returns promptly (s). */
  recoverBoardLag: 0.14,
  /** Front-foot pump speed bonus while recovering back onto the face (m/s). */
  recoverSpeedBonus: 3.5,
} as const;

export interface RideState {
  /** Current gaze-selected line on the wave. */
  line: RideLine;
  /** Smoothed weight shift -1..1 (- back foot/brake, + front foot/accelerate). */
  trim: number;
  /** Current downhill face slope from the shared analytic wave height. */
  faceSlope: number;
  /** Normalised cross-face position: 0 at the crest/upper face, 1 at the trough. */
  facePos: number;
  /** 0 at the breaking-front pocket .. 1 at the shoulder end. */
  shoulderPos: number;
  /** 0..1 pocket/steep upper-third speed factor. */
  upperThird: number;
  /** 0..1 flat-shoulder stall drag factor. */
  flatShoulder: number;
  /** Seconds spent on an unreadable/off-face point. */
  lostFaceTime: number;
  /** Seconds the current cutback has been held. */
  cutbackTime: number;
  /** Seconds whitewater has held a too-slow board. */
  caughtTime: number;
  /** True once the whitewater catch grace has been held in the broken section. */
  caughtHeld: boolean;
  /** Board heading requested by the current gaze/line (rad). */
  targetYaw: number;
  /** Speed requested by face slope, shoulder position, carve and trim (m/s). */
  targetSpeed: number;
  /** Ride speed after its own inertia (m/s); tracks targetSpeed with accel/decel. */
  speed: number;
  /** Signed roll lean into the carve, -1 (left) .. +1 (right). */
  lean: number;
  /** Rail edge engagement 0..1; engaged rail holds carving momentum. */
  rail: number;
  /** Normalized forward momentum carried through the carve 0..1. */
  momentum: number;
  /** Signed carve aim in world offset terms (+ right / shoulder, - left). */
  carve: number;
  /** Heading error (target minus current yaw, rad) the board leans into. */
  gazeLead: number;
  /** Non-null once the ride should end gently into prone paddle-back. */
  exit: RideExit;
  /** Seconds the current lateral look has been held on one side. */
  steerHold: number;
  /** Side of the current held lateral look (-1 left .. +1 right). */
  steerDir: number;
  /** Carve angle currently commanded off the auto ride line (rad). */
  turnOffset: number;
  /**
   * Board-side carve angle: turnOffset eased by one more lag so the body
   * turns into the carve first and the board follows by inertia (gaze leads
   * body leads board).
   */
  boardTurn: number;
  /** Board-nose angle off the ride line, absolute (rad). */
  overAngle: number;
  /** Seconds spent past the exit angle while the turn is still held. */
  overTime: number;
  /** 0..1 readable over-turn cue (lean/spray) building toward confirmation. */
  overturnCue: number;
  /** Active kick-out after the grace confirmed; null while simply riding. */
  kickOut: { dir: number; time: number } | null;
  /** Seconds since RIDING started. */
  elapsed: number;
  // --- Route 2: peel-relative binding + zone state -------------------------
  /** Rider offset ahead (+) / behind (-) of the tracked peel front (m). */
  peelOffset: number;
  /** peelOffset normalised by the wave shoulder length. */
  peelOffsetNorm: number;
  /** Tracked breaking-front position along the peel axis (m, -1 before init). */
  peelFrontAlong: number;
  /** Absolute wave time of the last tracked front update. */
  peelLastT: number;
  /** Peel speed used for the last front integration interval (m/s). */
  peelLastPeelSpeed: number;
  /** Peel progression along the shoulder 0..1. */
  peelProgress: number;
  /** Height on the face: metres shoreward of the crest line. */
  faceHeightM: number;
  /** Current ride zone relative to the peel (pocket/shoulder/tail). */
  zone: RideZone;
  /** Smoothly blended zone weights (sum to 1). */
  zoneBlend: ZoneBlend;
  /** Blended edge grip 0..1 from the current zone. */
  zoneGrip: number;
  /** Blended steering/control authority 0..1 from the current zone. */
  zoneControl: number;
  /** Blended feedback/score factor 0..1 (pocket best, tail worst). */
  zoneScore: number;
  /** Additive zone speed effect (m/s) applied this step. */
  zoneSpeed: number;
  /** 0..1 binding engagement this step (0 when cutback/kick-out). */
  bindingGate: number;
  /** True while the peel binding is actively holding the rider. */
  bindingActive: boolean;
  /** Seconds left in the post-cancel recovery window (0 when riding normally). */
  recoverTime: number;
  /** World-x displacement along the peel to apply this step (m). */
  bindingDelta: number;
}

export interface RideContext {
  dt: number;
  t: number;
  x: number;
  z: number;
  yaw: number;
  /** World look yaw produced by the pose gaze layer (leads the body). */
  gazeYaw: number;
  /**
   * Signed horizontal player steering input (-1..1). 0 when idle or trimming
   * vertically. When omitted (direct layer tests), steering presence is
   * inferred from the gaze offset.
   */
  steerInput?: number;
  /** Smoothed vertical look/drag input: +1 front foot/trim high, -1 back foot/trim low. */
  trimInput: number;
  /** Optional actual board speed (m/s) from locomotion, for continuity. */
  speed?: number;
  wave: Wave | null;
  sample: WaveSample | null;
  params: Params;
  /** Optional analytic override for experiments and ordering tests. */
  dynamics?: RideDynamicsParams;
}

export function createRideState(t = 0): RideState {
  return {
    line: "shore",
    trim: 0,
    faceSlope: 0,
    facePos: 0,
    shoulderPos: 0,
    upperThird: 0,
    flatShoulder: 0,
    lostFaceTime: 0,
    cutbackTime: 0,
    caughtTime: 0,
    caughtHeld: false,
    // A right-hander (default peelDir -1) pops up already angled toward the
    // open shoulder so the takeoff starts down the line rather than square
    // to shore. stepRide mirrors the angle for left-handers.
    targetYaw: wrapAngle(SHORE_YAW + RIDE.takeoffAngle),
    targetSpeed: 0,
    speed: 0,
    lean: 0,
    rail: 0,
    momentum: 0.78,
    carve: 0,
    gazeLead: 0,
    exit: null,
    steerHold: 0,
    steerDir: 0,
    turnOffset: 0,
    boardTurn: 0,
    overAngle: 0,
    overTime: 0,
    overturnCue: 0,
    kickOut: null,
    // Elapsed ride time starts at zero when RIDING begins; the caller's
    // absolute clock time `t` must never leak into the ride timer.
    elapsed: 0,
    peelOffset: 0,
    peelOffsetNorm: 0,
    peelFrontAlong: -1,
    peelLastT: Number.isFinite(t) ? t : 0,
    peelLastPeelSpeed: 0,
    peelProgress: 0,
    faceHeightM: 0,
    zone: "pocket",
    zoneBlend: { pocket: 1, shoulder: 0, tail: 0 },
    zoneGrip: 1,
    zoneControl: 1,
    zoneScore: 1,
    zoneSpeed: 0,
    bindingGate: 0,
    bindingActive: false,
    bindingDelta: 0,
    recoverTime: 0,
  };
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Heading (yaw) whose forward vector points along world (dx, dz). */
export function yawToward(dx: number, dz: number): number {
  return Math.atan2(dx, -dz);
}

/** Forward vector of the board at heading yaw. */
export function forwardOf(yaw: number): { x: number; z: number } {
  return { x: Math.sin(yaw), z: -Math.cos(yaw) };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export interface RidePositionFactors {
  /** 1 through the pocket/steep upper third, fading to 0 on the mid shoulder. */
  upperThird: number;
  /** 0 through the pocket/upper third, rising to 1 at the flat shoulder end. */
  flatShoulder: number;
  /** Analytic position contribution to target speed (m/s). */
  speed: number;
}

/**
 * Analytic shoulder-position profile: the pocket and steep upper third are
 * fastest, the mid shoulder fades, and the flat shoulder end drags/stalls so
 * a rider who outruns the pocket loses the wave.
 */
export function ridePositionFactors(
  shoulderPos: number,
  dynamics: RideDynamicsParams = DEFAULT_RIDE_DYNAMICS,
): RidePositionFactors {
  const pos = clamp(shoulderPos, 0, 1);
  const upperThird = 1 - smoothstep(
    dynamics.upperThirdEnd,
    dynamics.upperThirdEnd + dynamics.shoulderFadeWidth,
    pos,
  );
  const flatShoulder = smoothstep(dynamics.flatShoulderStart, 1, pos);
  const speed = dynamics.pocketSpeedGain * upperThird - dynamics.flatShoulderDrag * flatShoulder;
  return { upperThird, flatShoulder, speed };
}

/**
 * Normalised cross-face position from the shared analytic wave: 0 at the
 * crest/upper face, 1 at the trough/lower edge of the rideable face
 * (negative behind the crest). Riding shoreward increases it (down the face);
 * a cutback toward the breaking front decreases it (back up the face).
 */
export function rideFacePosition(wave: Wave, z: number, t: number): number {
  const wavelength = waveSpeed(wave) * wave.period;
  const faceWidth =
    Math.max(wavelength * WAVE_SHAPE.faceRatio, WAVE_SHAPE.faceMin) /
    (WAVE_SHAPE.steepBase + WAVE_SHAPE.steepGain * wave.steepness);
  const d = z - waveCrestZ(wave, t);
  return clamp(d / Math.max(faceWidth, 1e-3), 0, 2);
}

export interface RideSpeedInputs {
  /** Shoreward wave carry speed, waveSpeed(wave) in m/s. */
  waveCarry: number;
  /** Downhill face slope (0..1.5). */
  faceSlope: number;
  /** Face steepness factor (0..1). */
  steepness: number;
  /** 0 at the breaking-front pocket .. 1 at the shoulder end. */
  shoulderPos: number;
  /** Smoothed foot pressure: +1 front foot/accelerate, -1 back foot/brake. */
  trim: number;
  /** Current gaze-selected line (cutback bleeds a little speed). */
  line?: RideLine;
}

export interface RideSpeedTerms {
  waveCarry: number;
  slope: number;
  steepness: number;
  position: number;
  stance: number;
  raw: number;
  targetSpeed: number;
  upperThird: number;
  flatShoulder: number;
}

/**
 * Analytic ride speed model: wave carry + downhill slope + steepness +
 * pocket/upper-third position bonus - flat-shoulder stall drag + front-foot
 * acceleration / back-foot braking, clamped to the configured speed band.
 */
export function rideSpeedTerms(
  inputs: RideSpeedInputs,
  dynamics: RideDynamicsParams = DEFAULT_RIDE_DYNAMICS,
): RideSpeedTerms {
  const waveCarry = Math.max(0, inputs.waveCarry) * dynamics.waveCarry;
  const faceSlope = clamp(Number.isFinite(inputs.faceSlope) ? inputs.faceSlope : 0, 0, 1.5);
  const steepness = clamp(Number.isFinite(inputs.steepness) ? inputs.steepness : 0, 0, 1);
  const trim = clamp(Number.isFinite(inputs.trim) ? inputs.trim : 0, -1, 1);
  const slope = faceSlope * dynamics.slopeSpeedGain;
  const steep = steepness * dynamics.steepnessSpeedGain;
  const position = ridePositionFactors(inputs.shoulderPos, dynamics);
  const stance = trim >= 0 ? trim * dynamics.frontFootGain : trim * dynamics.backFootBrake;
  const raw = waveCarry + slope + steep + position.speed + stance;
  const scaled = inputs.line === "cutback" ? raw * dynamics.cutbackSpeedScale : raw;
  const targetSpeed = clamp(scaled, dynamics.minSpeed, dynamics.maxSpeed);
  return {
    waveCarry,
    slope,
    steepness: steep,
    position: position.speed,
    stance,
    raw,
    targetSpeed,
    upperThird: position.upperThird,
    flatShoulder: position.flatShoulder,
  };
}

/** Convenience wrapper returning only the analytic target speed (m/s). */
export function analyticRideSpeed(
  inputs: RideSpeedInputs,
  dynamics: RideDynamicsParams = DEFAULT_RIDE_DYNAMICS,
): number {
  return rideSpeedTerms(inputs, dynamics).targetSpeed;
}

/**
 * Classify the gaze direction against the wave: toward the shoulder side,
 * centered toward shore, or against the wave toward the breaking front.
 */
export function classifyRideGaze(gazeYaw: number, peelDir: number, params: Params): RideLine {
  const off = wrapAngle(gazeYaw - SHORE_YAW);
  // Looking right increases yaw beyond PI; the shoulder lies on -peelDir.
  const toShoulder = off * -peelDir;
  const threshold = Math.max(0.2, params.gazeYawRange) * RIDE.lineThreshold;
  if (toShoulder > threshold) return "shoulder";
  if (toShoulder < -threshold) return "cutback";
  return "shore";
}

export interface RideResult {
  state: RideState;
  exit: RideExit;
}

/**
 * Step the riding layer. Pure: no DOM/Three.js. Movement inertia and pose
 * lag are applied by the caller (stepLocomotion assist + stepPose).
 */
export function stepRide(prev: RideState, ctx: RideContext): RideResult {
  const dt = Math.max(0, ctx.dt);
  if (dt <= 0) return { state: { ...prev }, exit: prev.exit };
  const wave = ctx.wave;
  const sample = ctx.sample;
  const dynamics = ctx.dynamics ?? DEFAULT_RIDE_DYNAMICS;

  // Trim smooths with its own inertia; input never snaps the body.
  const trimTarget = clamp(Number.isFinite(ctx.trimInput) ? ctx.trimInput : 0, -1, 1);
  const kTrim = 1 - Math.exp(-dt / RIDE.trimTau);
  const trim = prev.trim + (trimTarget - prev.trim) * kTrim;
  const elapsed = prev.elapsed + dt;

  if (!wave || !sample) {
    return {
      state: {
        ...prev,
        trim,
        faceSlope: 0,
        facePos: 0,
        shoulderPos: 1,
        upperThird: 0,
        flatShoulder: 1,
        caughtTime: 0,
        caughtHeld: prev.caughtHeld === true,
        targetSpeed: 0,
        speed: 0,
        exit: "wave-done",
        steerHold: Number.isFinite(prev.steerHold) ? prev.steerHold : 0,
        steerDir: Number.isFinite(prev.steerDir) ? prev.steerDir : 0,
        turnOffset: Number.isFinite(prev.turnOffset) ? prev.turnOffset : 0,
        boardTurn: Number.isFinite(prev.boardTurn) ? prev.boardTurn : 0,
        overAngle: Number.isFinite(prev.overAngle) ? prev.overAngle : 0,
        overTime: 0,
        overturnCue: Number.isFinite(prev.overturnCue) ? prev.overturnCue : 0,
        kickOut: prev.kickOut ?? null,
        elapsed,
        peelOffset: 0,
        peelOffsetNorm: 0,
        peelFrontAlong: -1,
        peelLastT: ctx.t,
        peelLastPeelSpeed: 0,
        peelProgress: 0,
        faceHeightM: 0,
        zone: "tail",
        zoneBlend: { pocket: 0, shoulder: 0, tail: 1 },
        zoneGrip: 0,
        zoneControl: 0,
        zoneScore: 0,
        zoneSpeed: 0,
        bindingGate: 0,
        bindingActive: false,
        bindingDelta: 0,
        recoverTime: Number.isFinite(prev.recoverTime) ? prev.recoverTime : 0,
      },
      exit: "wave-done",
    };
  }

  const peelDir = wave.peelDir >= 0 ? 1 : -1;
  const shoulderLen = Math.max(wave.shoulderLength, 1);
  const peelSpeed = Math.max(wave.peelSpeed, 0.05);
  const prevBindingState = Number.isFinite(prev.peelFrontAlong) && prev.peelFrontAlong >= 0
    ? {
      frontAlong: prev.peelFrontAlong,
      lastT: Number.isFinite(prev.peelLastT) ? prev.peelLastT : ctx.t,
      lastPeelSpeed: Number.isFinite(prev.peelLastPeelSpeed) && prev.peelLastPeelSpeed > 0
        ? prev.peelLastPeelSpeed
        : peelSpeed,
      zone: (prev.zone ?? "pocket") as RideZone,
    }
    : null;
  const bindingBase = stepRiderBinding(prevBindingState, {
    dt,
    wave,
    x: ctx.x,
    z: ctx.z,
    yaw: ctx.yaw,
    t: ctx.t,
    params: ctx.params,
    rail: Number.isFinite(prev.rail) ? clamp(prev.rail, 0, 1) : 0,
    trim,
    cutback: false,
    unbind: false,
  });
  const frontAlong = bindingBase.frontAlong;
  const along = peelDir * (ctx.x - wave.peakX);
  // Position across the currently rideable wall: 0 at the breaking-front
  // pocket, 1 at the shoulder end. The wall shrinks as the front peels, so
  // normalise by the remaining distance rather than the original length.
  const remainingShoulder = Math.max(shoulderLen - frontAlong, 1e-3);
  const shoulderPos = clamp((along - frontAlong) / remainingShoulder, 0, 1);
  const zoneGripNow = bindingBase.grip;
  const zoneControlNow = bindingBase.control;
  const zoneScoreNow = bindingBase.score;
  const zoneSpeedNow = bindingBase.zoneSpeed;

  // Downhill slope of the shared analytic face in the shoreward direction.
  const eps = 0.8;
  const hShore = sampleWave(wave, ctx.x, ctx.z + eps, ctx.t).height;
  const hPeak = sampleWave(wave, ctx.x, ctx.z - eps, ctx.t).height;
  const dhdz = (hShore - hPeak) / (2 * eps);
  const faceSlope = clamp(-dhdz * RIDE.slopeGain, 0, 1.5);

  // Live player steering (owner supplement): a brief lateral look only sways
  // the head/camera (steerHold <= steerLookOnly). A sustained hold on one
  // side engages the carve ("look where you go"), and holding it past the
  // exit angle for the grace window turns it into a deliberate kick out.
  // Direct layer calls without steerInput keep using the supplied gazeYaw
  // (analytic mix used by the direct riding tests).
  const hasSteerInput = ctx.steerInput !== undefined;
  const steerValue = hasSteerInput && Number.isFinite(ctx.steerInput) ? clamp(ctx.steerInput as number, -1, 1) : 0;
  const gazeYaw = hasSteerInput
    ? wrapAngle(SHORE_YAW + clamp(steerValue, -1, 1) * Math.max(0.2, ctx.params.gazeYawRange))
    : (Number.isFinite(ctx.gazeYaw) ? ctx.gazeYaw : SHORE_YAW);

  // Cross-face position: riding down the face increases facePos, a cutback
  // back toward the crest decreases it.
  const facePos = rideFacePosition(wave, ctx.z, ctx.t);

  const c = waveSpeed(wave);
  const shoulderYaw = yawToward(peelDir * RIDE.shoulderLateral, RIDE.shoulderShore);
  const shoulderLineOffset = wrapAngle(shoulderYaw - SHORE_YAW);
  const gazeMax = Math.max(0.2, ctx.params.gazeYawRange);
  const lookOff = wrapAngle(gazeYaw - SHORE_YAW);
  const takeoffW = 1 - smoothstep(
    RIDE.takeoffHold,
    RIDE.takeoffHold + RIDE.takeoffRelease,
    elapsed,
  );

  const prevSteerHold = Number.isFinite(prev.steerHold) ? prev.steerHold : 0;
  const prevSteerDir = Number.isFinite(prev.steerDir) ? prev.steerDir : 0;
  const prevTurnOffset = Number.isFinite(prev.turnOffset) ? prev.turnOffset : 0;
  const prevOverTime = Number.isFinite(prev.overTime) ? prev.overTime : 0;
  const prevCue = Number.isFinite(prev.overturnCue) ? prev.overturnCue : 0;
  let kickOut = prev.kickOut && typeof prev.kickOut === "object"
    ? { dir: prev.kickOut.dir, time: Number.isFinite(prev.kickOut.time) ? prev.kickOut.time : 0 }
    : null;
  let steerHold = prevSteerHold;
  let steerDir = prevSteerDir;
  let turnOffset = prevTurnOffset;
  let boardTurn = Number.isFinite(prev.boardTurn) ? prev.boardTurn : prevTurnOffset;
  let overAngle = 0;
  let overTime = prevOverTime;
  let recoverTime = Number.isFinite(prev.recoverTime) && prev.recoverTime > 0 ? prev.recoverTime - dt : 0;
  let turning = false;
  let line: RideLine;
  let targetYaw: number;

  if (hasSteerInput) {
    // A hold only counts while the same side keeps a look past steerAngleMin
    // (36 deg off the ride line) and at least steerHoldMin. Softer looks stay
    // camera-only no matter how long they are held.
    const lookAngle = Math.abs(wrapAngle(gazeYaw - SHORE_YAW));
    const side =
      Math.abs(steerValue) >= RIDE.steerHoldMin && lookAngle >= RIDE.steerAngleMin
        ? Math.sign(steerValue)
        : 0;
    if (side !== 0 && side === steerDir) steerHold += dt;
    else if (side !== 0) {
      steerDir = side;
      steerHold = dt;
    } else {
      steerDir = 0;
      steerHold = 0;
    }
    turning = steerDir !== 0;

    // Auto ride line without steering: shore line plus the takeoff angle
    // held briefly after pop-up, relaxing to straight-to-shore.
    const defaultOffset = -peelDir * RIDE.takeoffAngle * takeoffW;
    const autoYaw = wrapAngle(SHORE_YAW + defaultOffset);

    if (kickOut) kickOut.time += dt;

    // Commanded carve off the ride line: 0 during the camera-only look, a
    // smooth ramp to turnMax once the hold engages, and the held kick-out
    // heading over the shoulder/back after confirmation.
    let turnCmd = 0;
    if (kickOut) {
      turnCmd = kickOut.dir * RIDE.kickoutTurn;
    } else if (steerDir !== 0 && steerHold > RIDE.steerLookOnly) {
      const u = clamp((steerHold - RIDE.steerLookOnly) / RIDE.turnRamp, 0, 1);
      const ramp = u * u * (3 - 2 * u);
      // Any sustained hold on one side eventually reaches the full carve;
      // holding it further is what carries the nose past the exit angle.
      turnCmd = steerDir * RIDE.turnMax * ramp;
    }
    const maxSlew = (recoverTime > 0 ? RIDE.recoverSlew : RIDE.steerSlew) * dt;
    turnOffset = prevTurnOffset + clamp(turnCmd - prevTurnOffset, -maxSlew, maxSlew);
    // The board follows the carve command with one more lag than the body,
    // so the rider's torso turns first and the board swings after it. During
    // a cancelled over-turn recovery the board follows faster so the nose
    // comes back onto the face instead of coasting over the back.
    const boardLag = recoverTime > 0 ? RIDE.recoverBoardLag : RIDE.boardYawLag;
    boardTurn = boardTurn + (turnOffset - boardTurn) * (1 - Math.exp(-dt / boardLag));

    // Board nose off the ride line: this is what actually crosses the exit
    // angle (the nose, not the target), so inertia is honoured.
    const noseOff = wrapAngle(ctx.yaw - autoYaw);
    overAngle = Math.abs(noseOff);

    // Grace: the nose must stay past the exit angle while the same-side
    // lateral look is still held. Re-centring, releasing, or easing the look
    // below steerAngleMin cancels the exit.
    const lookAngleNow = Math.abs(wrapAngle(gazeYaw - SHORE_YAW));
    const heldSide =
      steerDir !== 0 &&
      Math.abs(steerValue) >= RIDE.steerHoldMin &&
      lookAngleNow >= RIDE.steerAngleMin
        ? steerDir
        : 0;
    const pastExit = overAngle >= RIDE.kickoutExitAngle &&
      heldSide !== 0 &&
      Math.sign(noseOff) === heldSide;
    if (!kickOut) {
      if (pastExit) overTime = overTime + dt;
      else if (overAngle < RIDE.kickoutExitAngle - RIDE.kickoutHysteresis || heldSide === 0) {
        overTime = 0;
      }
      // Cancelled over-turn (owner spec): the nose had crossed the exit
      // angle in the grace window and the player released/re-centred/reversed
      // before confirmation. Start a bounded recovery so the board unwinds
      // and rejoins the face rather than coasting over the back into
      // lost-face.
      const cancelledSide =
        heldSide === 0 ||
        (Math.sign(noseOff) !== 0 && heldSide !== Math.sign(noseOff));
      if (
        !kickOut &&
        !prev.kickOut &&
        prevOverTime > 0 &&
        cancelledSide &&
        prev.overAngle >= RIDE.kickoutExitAngle - RIDE.kickoutHysteresis
      ) {
        recoverTime = RIDE.recoverTime;
      }
      if (overTime >= RIDE.kickoutGrace) {
        kickOut = { dir: heldSide !== 0 ? heldSide : (Math.sign(noseOff) || 1), time: 0 };
      }
    }

    // Line label for lean/rail cues: "shore" while camera-only, otherwise
    // the side the carve turns toward (shoulder vs breaking-front cutback).
    const engaged = kickOut !== null || Math.abs(turnOffset) > 0.12;
    if (!engaged) line = "shore";
    else line = wrapAngle(turnOffset !== 0 ? turnOffset : defaultOffset) * -peelDir > 0 ? "shoulder" : "cutback";
    targetYaw = wrapAngle(autoYaw + boardTurn);
  } else {
    // Legacy gaze-driven line (direct layer tests / experiments).
    line = classifyRideGaze(gazeYaw, peelDir, ctx.params);
    if (line === "shore" && prev.line !== "shore") {
      const off = wrapAngle(gazeYaw - SHORE_YAW);
      const toShoulder = off * -peelDir;
      const threshold = Math.max(0.2, ctx.params.gazeYawRange) * RIDE.lineThreshold * 0.78;
      if (prev.line === "shoulder" && toShoulder > threshold) line = "shoulder";
      if (prev.line === "cutback" && toShoulder < -threshold) line = "cutback";
    }
    if (line === "cutback") {
      const frontX = breakingFrontX(wave, ctx.t);
      const crestZ = waveCrestZ(wave, ctx.t);
      let dx = frontX - ctx.x;
      let dz = crestZ - ctx.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.4) {
        dx = -peelDir;
        dz = -0.15;
      }
      targetYaw = yawToward(dx, dz);
    } else {
      const steerMax = RIDE.maxCarveAngle;
      const lookCarve = clamp(lookOff * RIDE.gazeSteerGain, -steerMax, steerMax);
      const neutralW = clamp(1 - Math.abs(lookOff) / gazeMax, 0, 1);
      const defaultOffset = -peelDir * RIDE.takeoffAngle * takeoffW * neutralW;
      const headingOffset = clamp(lookCarve + defaultOffset, -steerMax, steerMax);
      targetYaw = wrapAngle(SHORE_YAW + headingOffset);
    }
  }

  // --- Carve physics: rail bite, lean anticipation, momentum, speed --------
  const targetOffset = wrapAngle(targetYaw - SHORE_YAW);
  // Heading error the board still has to turn through: gaze moves first, the
  // board rolls (lean) toward the lead and then yaws after it by locomotion.
  const gazeLead = wrapAngle(targetYaw - ctx.yaw);
  const idealFwd = forwardOf(shoulderYaw);
  const targetFwd = forwardOf(targetYaw);
  const aligned = Math.max(0, clamp(idealFwd.x * targetFwd.x + idealFwd.z * targetFwd.z, -1, 1));
  const shoulderArc = Math.max(0.05, Math.abs(shoulderLineOffset));
  const steerMag = clamp(Math.abs(targetOffset) / shoulderArc, 0, 1.25);

  // Rail: a carving edge across the face bites (engaged rail) and holds
  // momentum; pointing straight to shore leaves the rail flat (no grip).
  // Recovering from a cancelled over-turn never lets a tail-zone grip
  // collapse take away the steering authority needed to rejoin the face.
  const cancelRecovering = hasSteerInput && kickOut === null && recoverTime > 0;
  const recoveryGripFloor = clamp(ctx.params.zoneShoulderGrip, 0, 1);
  const effectiveZoneGrip = cancelRecovering
    ? Math.max(zoneGripNow, recoveryGripFloor)
    : zoneGripNow;
  const railTarget = (line === "cutback" ? 1 : clamp(steerMag, 0, 1)) * effectiveZoneGrip;
  const prevRail = Number.isFinite(prev.rail) ? prev.rail : 0;
  const railTau = railTarget > prevRail ? RIDE.railTauUp : RIDE.railTauDown;
  const rail = prevRail + (railTarget - prevRail) * (1 - Math.exp(-dt / railTau));

  // Lean rolls into the pending gaze lead before the heading catches up, and
  // holds a steady rail lean while the board keeps carving across the face.
  const carveDir = line === "cutback"
    ? Math.sign(gazeLead) || Math.sign(targetOffset) || 0
    : clamp(targetOffset / Math.max(0.05, RIDE.maxCarveAngle), -1, 1);
  const leanTarget = clamp(
    gazeLead * RIDE.leanGain + carveDir * RIDE.carveLean * rail,
    -1,
    1,
  );
  const prevLean = Number.isFinite(prev.lean) ? prev.lean : 0;
  const lean = prevLean + (leanTarget - prevLean) * (1 - Math.exp(-dt / RIDE.leanTau));

  // Momentum: carving on an engaged rail aligned down the line carries nearly
  // all speed; flat/off-line tracking or a hard cutback lets it bleed away.
  const momentumTarget = clamp(
    RIDE.momentumBase +
      RIDE.momentumCarve * aligned +
      RIDE.momentumRail * rail * aligned,
    RIDE.momentumMin,
    1,
  );
  const prevMomentum = Number.isFinite(prev.momentum) ? prev.momentum : RIDE.momentumBase;
  const momentumTau = momentumTarget > prevMomentum ? RIDE.momentumTauUp : RIDE.momentumTauDown;
  const momentum = prevMomentum + (momentumTarget - prevMomentum) * (1 - Math.exp(-dt / momentumTau));

  // Ride speed is analytic from slope + shoulder position + foot pressure,
  // plus rail drive and minus momentum/skid losses: pocket/steep upper third
  // fastest, flat shoulder drags/stalls, front foot accelerates and back
  // foot brakes, a carved rail carries speed.
  const speedTerms = rideSpeedTerms(
    {
      waveCarry: c,
      faceSlope,
      // Keep the local face steepness (it eases off toward the flat shoulder
      // and tail), but undo the whitewater blend right at the breaking front:
      // sample.steepness carries the unbroken mask, which halves it on the
      // seam and made the pocket slower than the upper third exactly where it
      // should be fastest. Capping the divisor at 0.5 restores the unbroken
      // face value at the seam while deep whitewater still fades to zero.
      steepness: clamp(
        sample.steepness /
          Math.max(0.5, 1 - (Number.isFinite(sample.broken) ? clamp(sample.broken, 0, 1) : 0)),
        0,
        1,
      ),
      shoulderPos,
      trim,
      line: "shore",
    },
    dynamics,
  );
  const railDrive = rail * aligned * RIDE.railDriveGain;
  const momentumLoss = (1 - momentum) * RIDE.momentumLoss;
  const skid = clamp(Math.abs(gazeLead) * RIDE.skidGain * (1 - 0.65 * rail), 0, 0.8);
  // A cancelled over-turn is not punished by binding zone speed drag (e.g.
  // the tail drag): during the bounded recovery window negative zone speed is
  // suppressed so the pump can actually return the rider onto the face.
  const effectiveZoneSpeed = cancelRecovering ? Math.max(0, zoneSpeedNow) : zoneSpeedNow;
  const rawWithCarve = speedTerms.raw + effectiveZoneSpeed + railDrive - momentumLoss - skid;
  // A deeply over-turned rail scrubs speed hard: the board bites and stalls
  // on the face while the rider reads the cue, so the kick-out climb only
  // starts once the turn is confirmed.
  const overScrub = hasSteerInput && !kickOut && recoverTime <= 0 && turning
    ? smoothstep(1.0, RIDE.kickoutExitAngle - 0.1, overAngle)
    : 0;
  const carvedSpeed = rawWithCarve * (1 - 0.8 * overScrub);
  const recoveredSpeed = carvedSpeed + (hasSteerInput && !kickOut && recoverTime > 0 ? RIDE.recoverSpeedBonus : 0);
  const scaledTarget = line === "cutback"
    ? recoveredSpeed * dynamics.cutbackSpeedScale
    : recoveredSpeed;
  const targetSpeed = clamp(scaledTarget, dynamics.minSpeed, dynamics.maxSpeed);

  // Gentle exit conditions. Live steering (owner supplement): an ordinary
  // carve/cutback never lies the rider down; the only turn-driven exit is the
  // confirmed over-turn kick-out, which holds until the nose has crossed the
  // shoulder/back and the board is on calm back water. While the nose is past
  // the exit angle in the grace window the face-loss / whitewater exits are
  // held off so the rider is never dropped mid-face. Other gentle endings
  // (wave over, outrunning the shoulder, losing the face) stay as before.
  const behindFront = Number.isFinite(sample.behindFront) ? sample.behindFront : 0;
  const foam = Number.isFinite(sample.foam) ? clamp(sample.foam, 0, 1) : 0;
  const face = Number.isFinite(sample.face) ? clamp(sample.face, 0, 1) : 0;
  const cutbackTime = line === "cutback" ? prev.cutbackTime + dt : 0;
  const overGuard = hasSteerInput &&
    (kickOut !== null ||
      recoverTime > 0 ||
      (turning && overAngle >= RIDE.kickoutExitAngle - RIDE.kickoutHysteresis));
  // Final binding step with this frame's actual rail bite / line / kick-out
  // state: a cutback releases the spring and a kick-out unbinds completely.
  const binding = stepRiderBinding(prevBindingState, {
    dt,
    wave,
    x: ctx.x,
    z: ctx.z,
    yaw: ctx.yaw,
    t: ctx.t,
    params: ctx.params,
    rail,
    trim,
    cutback: line === "cutback",
    unbind: kickOut !== null || overGuard,
  });
  const caught =
    !overGuard &&
    line !== "cutback" &&
    behindFront > dynamics.whitewaterCatchBehind &&
    foam >= dynamics.whitewaterCatchFoam;
  const prevCaught = Number.isFinite(prev.caughtTime) ? prev.caughtTime : 0;
  const caughtTime = caught ? prevCaught + dt : 0;
  // Wave-frame whitewater state (owner 2027-01-01: "Exits in wave frame:
  // kick-out, shoulder fade, whitewater gentle end"). The catch grace only
  // marks that the board is in the broken section; it used to end the ride
  // outright 3 s later, cutting a live, peeling wall short (short-ride bug).
  // The flag clears as soon as the rider is back ahead of the front.
  const caughtHeld = behindFront > dynamics.whitewaterCatchBehind &&
    (prev.caughtHeld === true || caughtTime > dynamics.whitewaterCatchGrace);
  let exit: RideExit = null;
  let lostFaceTime = 0;
  if (ctx.t >= wave.endTime || ctx.t >= wave.closeEnd) {
    // Wave continuity (owner spec 2027-01-01): ride does NOT end at peel
    // completion; wall closes into whitewater that keeps travelling, rider
    // rides the energy out. End = closeEnd, never a vanishing wall.
    exit = "wave-done";
  } else if (kickOut) {
    // Kick out: the nose carries over the shoulder/back and the rider lies
    // down only once the board is on the calm water behind the crest. Always
    // keep at least one confirmed-kick frame so the readable cue settles
    // before the lie-down.
    const behindCrest = waveCrestZ(wave, ctx.t) - ctx.z;
    if (kickOut.time > 0 && (behindCrest >= RIDE.kickoutBehind || kickOut.time >= RIDE.kickoutMaxTime)) {
      exit = "kick-out";
    }
  } else if (overGuard) {
    // Grace window: the readable cue is building, never drop mid-face.
  } else if (along >= shoulderLen - RIDE.shoulderExitMargin) {
    exit = "off-shoulder";
  } else if (
    !hasSteerInput &&
    line === "cutback" &&
    (behindFront > RIDE.cutbackExitBehind ||
      (cutbackTime >= RIDE.cutbackMinTime && behindFront > 1.2) ||
      (cutbackTime >= RIDE.cutbackMinTime && foam > RIDE.cutbackExitFoam))
  ) {
    // Legacy direct-gaze analytic mix only; live riding exits by over-turn.
    exit = "cutback-exit";
  } else if (caughtHeld && face <= RIDE.faceReadable && foam <= RIDE.whitewaterSpentFoam) {
    // Gentle whitewater end: the foam that held the board has dissipated,
    // so the wave's energy at the rider is spent. A live peeling wall keeps
    // the ride going even while the board is in readable whitewater.
    exit = "whitewater-end";
  } else {
    const readable = face > RIDE.faceReadable || foam > RIDE.whitewaterSpentFoam;
    // The live breaking seam is not a lost face: face and foam both dip at
    // the front while the wall ahead is still peeling. Only water genuinely
    // off the wave (or spent after the peel) ends the ride, and then as the
    // spec's gentle whitewater end, never as an early face loss.
    const liveSeam = ctx.t < wave.breakEnd &&
      behindFront >= -RIDE.frontSeamAhead &&
      behindFront <= RIDE.frontSeamBehind &&
      (Number.isFinite(sample.broken) ? clamp(sample.broken, 0, 1) : 0) > 0.2;
    lostFaceTime = readable || liveSeam ? 0 : prev.lostFaceTime + dt;
    if (lostFaceTime > RIDE.lostFaceGrace) {
      // Spent water behind the breaking front is the spec's whitewater
      // gentle end; only genuinely off-wave darkness is a lost face.
      const inWhitewater = behindFront > dynamics.whitewaterCatchBehind &&
        (Number.isFinite(sample.broken) ? clamp(sample.broken, 0, 1) : 0) > 0.2;
      exit = inWhitewater || ctx.t >= wave.breakEnd ? "whitewater-end" : "lost-face";
    }
  }

  // Readable over-turn cue (lean + rail spray build during the grace, pinned
  // at 1 through the kick-out) and the easing carve state.
  const approach = smoothstep(0.72 * RIDE.kickoutExitAngle, RIDE.kickoutExitAngle, overAngle);
  const graceCue = smoothstep(0, RIDE.kickoutGrace * 0.8, overTime);
  const cueTarget = kickOut
    ? 1
    : hasSteerInput && turning
      ? clamp(approach * 0.35 + graceCue * 0.65, 0, 1)
      : 0;
  const overturnCue = prevCue + (cueTarget - prevCue) * (1 - Math.exp(-dt / RIDE.cueTau));

  // Ride speed follows the requested speed with its own accel/decel inertia
  // (the caller's locomotion applies the same law to the actual board).
  const climbSpeed = kickOut
    ? Math.min(dynamics.maxSpeed, Math.max(targetSpeed, RIDE.kickoutSpeed))
    : targetSpeed;
  const finalTargetSpeed = exit ? 0 : climbSpeed;
  const seedSpeed = Number.isFinite(ctx.speed) ? Math.max(0, ctx.speed as number) : prev.speed;
  const speedTau = finalTargetSpeed > seedSpeed
    ? RIDE.accelTau
    : overScrub > 0.02
      ? Math.min(RIDE.decelTau, 0.45)
      : RIDE.decelTau;
  const speed = seedSpeed + (finalTargetSpeed - seedSpeed) * (1 - Math.exp(-dt / speedTau));

  return {
    state: {
      line,
      trim,
      faceSlope,
      facePos,
      shoulderPos,
      upperThird: speedTerms.upperThird,
      flatShoulder: speedTerms.flatShoulder,
      lostFaceTime,
      cutbackTime,
      caughtTime,
      caughtHeld,
      targetYaw,
      targetSpeed: finalTargetSpeed,
      speed,
      lean,
      rail,
      momentum,
      carve: targetOffset,
      gazeLead,
      exit,
      steerHold,
      steerDir,
      turnOffset,
      boardTurn,
      overAngle,
      overTime,
      overturnCue,
      kickOut,
      elapsed,
      peelOffset: binding.peelOffset,
      peelOffsetNorm: binding.peelOffsetNorm,
      peelFrontAlong: binding.frontAlong,
      peelLastT: ctx.t,
      peelLastPeelSpeed: peelSpeed,
      peelProgress: binding.peelProgress,
      faceHeightM: binding.faceHeightM,
      zone: binding.zone,
      zoneBlend: binding.zoneBlend,
      zoneGrip: binding.grip,
      zoneControl: binding.control,
      zoneScore: binding.score,
      zoneSpeed: binding.zoneSpeed,
      bindingGate: binding.gate,
      bindingActive: binding.active,
      bindingDelta: binding.deltaAlong,
      recoverTime,
    },
    exit,
  };
}
