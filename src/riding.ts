// Riding layer (P03): live steering along the wave face with the
// movement-inertia lag chain (gaze leads, body delays, board follows by
// inertia).
//
// Owner steering model (2027-01-01 16:12, AGENTS.md "Steering model",
// supersedes the sustained-gaze turn; responsiveness updated 2027-01-02):
// while standing, a swipe moves the LOOK only. The look offset is strictly
// proportional to the swipe distance (lookSensitivity) with a ~1-frame
// linear response; the body and the route align toward that look at a rate
// derived from the board + wave configuration (see src/steering.ts). The
// only turn-driven exit is the deliberate over-turn kick-out: it needs the
// route aligned with the look inside the alignment tolerance AND the
// over-turn held past the exit angle through the kickoutGrace window. A
// misaligned look, a brief tap or plain look movement never lies the rider
// down. Looking toward the shoulder travels along the face toward the
// unbroken shoulder/arm, looking toward shore rides straight down the face to
// shore, and looking back against the wave (toward the breaking front) cuts
// back. Speed is analytic from face slope + shoulder position: the pocket and
// steep upper third are fastest, the flat shoulder drags/stalls and loses the
// wave, front-foot pressure (trim +1) accelerates down the face and back-foot
// pressure (trim -1) brakes. All exits are gentle: there is no wipeout, score
// or failure state. A normal carve never exits; the only turn-driven exit is a
// sustained over-turn kick-out, and otherwise the ride ends only when the
// wave's energy decays into spent whitewater (never a geometric shoulder cut).

import type { Wave, WaveSample } from "./wave.ts";
import {
  WAVE_SHAPE,
  breakingFrontX,
  sampleWave,
  waveCrestZ,
  waveSpeed,
} from "./wave.ts";
import {
  DEFAULT_BOARD_PROFILE,
  DEFAULT_RIDE_DYNAMICS,
  waveConditionFromWave,
  type BoardProfile,
  type Params,
  type RideDynamicsParams,
} from "./params.ts";
import { SHORE_YAW, wrapAngle } from "./state-machine.ts";
import {
  stepRiderBinding,
  type RideZone,
  type ZoneBlend,
} from "./rider-binding.ts";
import {
  STEERING,
  createSteering,
  stepSteering,
  type SteeringState,
} from "./steering.ts";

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
  /**
   * Riding carve rate scale on params.turnRate (zone-scaled): the standing
   * board may carve up to 1.7 * turnRate (~2.38 rad/s in the pocket, 1.71 on
   * the shoulder) so the faster body/route alignment can be matched by the
   * nose without the board falling behind the rider's line. Still hard-capped
   * and acceleration-limited in movement.ts (4.5 * turnRate = 6.3 rad/s^2),
   * so the carve stays a smooth arc.
   */
  maxYawRateScale: 1.7,
  /**
   * Board heading rate-follow time constant (s): the board carves after the
   * body/route with its own inertia (assist steering is critically damped in
   * movement.ts). 0.10 s keeps the nose within a beat of the body on a typical
   * look without snapping to the command; the board's yaw rate is still
   * hard-capped (maxYawRateScale * params.turnRate, zone-scaled) and its rate
   * of change by the locomotion acceleration limit.
   */
  yawTau: 0.1,
  accelTau: 0.7,
  decelTau: 1.25,
  trimTau: 0.3,
  trimSpeedGain: 0.95,
  /**
   * Shoreward face-slope response gain: the sampled face dhdz is multiplied by
   * this before the 1.5 ride-model clamp. Recalibrated (wb-faceslope-decouple)
   * after wb-wave-strip steepened the shared analytic face cross-section: at
   * 2.4 the medium-steepness face already saturated at the 1.5 clamp and tied
   * with steep faces, adding ~0.5 m/s to the medium target speed. 1.3 restores
   * the calibrated soft < medium < steep separation and speed magnitudes.
   */
  slopeGain: 1.3,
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
  // --- Owner steering model: over-turn = deliberate kick out --------------
  /**
   * The only turn-driven way a ride ends. The look must over-turn past the
   * exit angle, the route must be ALIGNED with the look inside the
   * alignment tolerance (src/steering.ts) and the over-turn must be held
   * through the grace window: only then does the kick-out confirm and carry
   * the nose over the shoulder/back onto calm water, where the rider lies
   * down prone to paddle back manually. A misaligned look, a brief tap or
   * plain look movement never lies the rider down.
   */
  /**
   * Exit angle: the look this far off the ride line (rad) marks a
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
   * Cancelled over-turn recovery: the look came back inside the exit angle
   * while the route was still past it, so the board unwinds back toward the
   * look instead of coasting over the back into lost-face. At the 2027-01-02
   * alignment rate the unwind from a cancelled over-turn takes ~1.5 s (old
   * slow rate: ~3.5 s); this window still guards the hand-over from face-loss
   * exits, keeps the recovery pump bonus, and is bounded; afterwards normal
   * gentle exits resume. The route still moves at the config-derived
   * alignment rate — the recovery never snaps it.
   */
  recoverTime: 4.5,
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
  targetYaw: number;  /** Speed requested by face slope, shoulder position, carve and trim (m/s). */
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
  /**
   * Standing steering state (owner steering model): the smoothed look, the
   * route that follows it slowly, the config-derived alignment rate and the
   * over-turn hold.
   */
  steering: SteeringState;
  /**
   * Base camera heading (rad): the automatic shore line the camera rests on.
   * The standing look is a head/camera OFFSET on top of it (see lookOffset),
   * so the camera can pan quickly without dragging the body's line with it.
   */
  lookYaw: number;
  /**
   * Standing look offset from the shore line (rad) - the owner's swipe-driven
   * camera look. It is a head/camera offset only: it never reaches the body
   * or the route directly, they follow it slowly (src/steering.ts).
   */
  lookOffset: number;
  /** Body (torso) heading target: the shore line plus the route offset (rad). */
  bodyTargetYaw: number;
  /** Seconds the current over-turn has been held past the exit angle. */
  steerHold: number;
  /** Side of the current over-turn (-1 left .. +1 right). */
  steerDir: number;
  /** Route offset from the ride line (rad) — the commanded carve. */
  turnOffset: number;
  /**
   * Board-side offset: where the nose actually is off the ride line (rad).
   * The route leads it; the board follows by inertia.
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
  /**
   * Signed lateral swipe offset from the press point, in reference widths
   * (owner steering model). The look turns proportionally to this distance.
   * Falls back to steerInput when not provided.
   */
  steerWidth?: number;
  /** True while the pointer is held (a swipe is in progress). */
  steerActive?: boolean;
  /** Board configuration used for the alignment rate (defaults to the 7'8"). */
  boardProfile?: BoardProfile;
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
    steering: createSteering(),
    lookYaw: wrapAngle(SHORE_YAW),
    lookOffset: 0,
    bodyTargetYaw: wrapAngle(SHORE_YAW),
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
        // Wave energy is gone: hand back a clean steering state so no look,
        // route or swipe residue survives into the next ride.
        steering: createSteering(),
        lookYaw: Number.isFinite(prev.lookYaw) ? prev.lookYaw : SHORE_YAW,
        lookOffset: Number.isFinite(prev.lookOffset) ? prev.lookOffset : 0,
        bodyTargetYaw: Number.isFinite(prev.bodyTargetYaw) ? prev.bodyTargetYaw : SHORE_YAW,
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

  // Live player steering (owner steering model): the swipe moves the LOOK
  // only; the body and the route follow it slowly at the config-derived
  // alignment rate. Holding the look past the exit angle, with the route
  // aligned and the over-turn held through the grace window, turns it into a
  // deliberate kick out. Direct layer calls without steerInput keep using the
  // supplied gazeYaw (analytic mix used by the direct riding tests).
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

  const prevOverTime = Number.isFinite(prev.overTime) ? prev.overTime : 0;
  const prevCue = Number.isFinite(prev.overturnCue) ? prev.overturnCue : 0;
  let kickOut = prev.kickOut && typeof prev.kickOut === "object"
    ? { dir: prev.kickOut.dir, time: Number.isFinite(prev.kickOut.time) ? prev.kickOut.time : 0 }
    : null;
  let steerHold = Number.isFinite(prev.steerHold) ? prev.steerHold : 0;
  let steerDir = Number.isFinite(prev.steerDir) ? prev.steerDir : 0;
  let turnOffset = Number.isFinite(prev.turnOffset) ? prev.turnOffset : 0;
  let boardTurn = Number.isFinite(prev.boardTurn) ? prev.boardTurn : turnOffset;
  let overAngle = 0;
  let overTime = prevOverTime;
  let recoverTime = Number.isFinite(prev.recoverTime) && prev.recoverTime > 0 ? prev.recoverTime - dt : 0;
  let turning = false;
  let line: RideLine;
  let targetYaw: number;
  let lookYaw = wrapAngle(gazeYaw);
  let lookOffset = 0;
  let bodyTargetYaw = wrapAngle(gazeYaw);
  let steeringState = prev.steering ?? createSteering();

  if (hasSteerInput) {
    // --- Owner steering model (AGENTS.md 2027-01-01 16:12) -----------------
    // A standing swipe moves the LOOK only. The body and the route follow
    // that look slowly, at a rate derived from the board + wave configuration
    // (src/steering.ts). Nothing here turns the board directly.
    if (kickOut) kickOut.time += dt;

    // One step of the steering model: the smoothed look (proportional to the
    // swipe distance), the route that follows it at the config-derived
    // alignment rate, and the over-turn hold.
    const steeringPrev = prev.steering ?? createSteering();
    const steerActive = ctx.steerActive !== undefined ? ctx.steerActive : Math.abs(steerValue) > 0;
    // The swipe low-pass is transient pointer state, not ride state. Reset it
    // on every press/release boundary so a zero-distance press inherits no
    // residue from the previous swipe and the look stays proportional to the
    // current drag distance.
    const steeringBase = !steerActive || !steeringPrev.swiping
      ? { ...steeringPrev, swipe: 0 }
      : steeringPrev;
    const steering = stepSteering(steeringBase, {
      dt,
      swipeWidths: ctx.steerWidth !== undefined ? ctx.steerWidth : steerValue,
      swiping: steerActive,
      board: ctx.boardProfile ?? DEFAULT_BOARD_PROFILE,
      wave: waveConditionFromWave(wave),
      exitAngle: RIDE.kickoutExitAngle,
      lookSensitivity: ctx.params.lookSensitivity,
      // Once the kick-out is confirmed the route is held over the
      // shoulder/back; it still moves at the alignment rate, never in a snap.
      // A cancelled over-turn simply keeps following the player's look
      // (which is back inside the exit angle); the bounded recoverTime window
      // still holds off face-loss exits while the faster route unwinds.
      routeTarget: prev.kickOut
        ? prev.kickOut.dir * RIDE.kickoutTurn
        : undefined,
    });
    steeringState = steering;

    // Automatic angled takeoff line (neutral default heading). It is NOT
    // summed on top of the player's look: it fades out as the route engages,
    // so |route + auto * fade| <= max(takeoffAngle, |route|). A same-side
    // look holds the takeoff line until the look passes it, then follows the
    // look; an opposing look turns the board back through the line smoothly.
    // (With the faster alignment, adding the takeoff angle on top of a
    // shoulder look drove the board past the look and off the face.)
    const takeoffAuto = -peelDir * RIDE.takeoffAngle * takeoffW;
    const takeoffFade = Math.max(0, 1 - Math.abs(steering.route) / RIDE.takeoffAngle);
    const autoYaw = wrapAngle(SHORE_YAW + takeoffAuto * takeoffFade);

    // The route (and with it the body) follows the look.
    turnOffset = steering.route;
    boardTurn = wrapAngle(ctx.yaw - autoYaw);
    steerHold = steering.overHold;
    steerDir = Math.sign(steering.look) || 0;
    overTime = steering.overHold;
    // The rider is over-turning when the HEADING (the route the body is
    // aligned to) is past the exit angle — not when the look alone swings
    // there while the route is still catching up.
    turning = Math.abs(steering.route) >= RIDE.kickoutExitAngle;

    // Board nose off the ride line: this is what actually crosses the exit
    // angle (the nose, not the target), so inertia is honoured.
    const noseOff = wrapAngle(ctx.yaw - autoYaw);
    overAngle = Math.abs(noseOff);

    // Kick-out gate (owner steering model). The over-turn is confirmed only
    // when ALL of these hold:
    //   (a) the look is past the exit angle,
    //   (b) the route has caught up with the look (alignment tolerance),
    //   (c) the route itself is past the exit angle,
    //   (d) the over-turn has been HELD for the grace window.
    // A misaligned look, a brief tap and plain look movement never qualify.
    const lookPastExit = Math.abs(steering.look) >= RIDE.kickoutExitAngle;
    const routePastExit = Math.abs(steering.route) >= RIDE.kickoutExitAngle;
    if (!kickOut) {
      // Cancelled over-turn: the hold stopped while the heading was still
      // over-turned (the look came back inside the exit angle, or the route
      // lost the alignment). Start a bounded recovery so the board unwinds
      // and rejoins the face rather than coasting over the back into
      // lost-face.
      if (prevOverTime > 0 && steering.overHold === 0) {
        recoverTime = RIDE.recoverTime;
      }
      if (
        lookPastExit &&
        routePastExit &&
        steering.aligned &&
        steering.overHold >= RIDE.kickoutGrace
      ) {
        kickOut = { dir: Math.sign(steering.route) || 1, time: 0 };
      }
    }

    // Line label for lean/rail cues: "shore" while the route is still on the
    // automatic line, otherwise the side the route turns toward (shoulder vs
    // breaking-front cutback).
    const engaged = kickOut !== null || Math.abs(steering.route) > STEERING.lineThreshold;
    if (!engaged) line = "shore";
    else line = steering.route * -peelDir > 0 ? "shoulder" : "cutback";
    targetYaw = wrapAngle(autoYaw + steering.route);
    // The look and the body line are measured from the shore line (the
    // stable reference the ride relaxes to), so the pop-up's line change
    // never reaches them as a step; the board itself still turns onto the
    // angled takeoff line by inertia.
    // The camera rests on the shore line; the standing look is a head/camera
    // offset on top of it (the camera pans, the body does not).
    lookYaw = wrapAngle(SHORE_YAW);
    lookOffset = steering.look;
    bodyTargetYaw = wrapAngle(SHORE_YAW + steering.route);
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
  // (wave over, spent whitewater, genuinely off-face water) stay as before.
  // There is no geometric shoulder-end cutoff: a normal carve never exits
  // while a live face remains, and shoulder fade is the gradual whitewater
  // decay, never a sudden wall disappearance.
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
      steering: exit ? createSteering() : steeringState,
      lookYaw,
      lookOffset,
      bodyTargetYaw,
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
