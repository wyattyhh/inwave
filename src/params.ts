// Every tunable feel parameter in one place (spec 001).
// Defaults are proposed values awaiting Wyatt's tuning; the ?tune panel
// edits a live copy, and frozen defaults are committed here.

export interface Params {
  // Set rhythm (drives the two-level set generator: level 1 draws the set,
  // level 2 draws each wave inside it)
  wavesPerSetMin: number;
  wavesPerSetMax: number;
  waveGapMin: number; // seconds between waves inside a set
  waveGapMax: number;
  lullMin: number; // seconds of calm between sets
  lullMax: number;
  // Two-level set randomness
  setEnergyMin: number; // 0..1, weakest level-1 set-energy draw
  setEnergyMax: number; // 0..1, strongest level-1 set-energy draw
  perWaveVariance: number; // 0..1, how far each wave may deviate around its set values
  // Rideable width core (distinct from the total/shoulder width)
  coreWidthMin: number; // metres the full-quality rideable core holds past the peak
  coreWidthMax: number;
  // First set after start/reset: fixed, deterministic, guaranteed good
  firstSetSize: number; // waves in the fixed opening set
  firstSetEnergy: number; // 0..1 energy of the fixed opening set
  // Wave generation
  goodWaveShare: number; // 0..1, waves in the good + exceptional classes
  swellHeightM: number; // metres, forecast significant wave height (Hs)
  periodS: number; // seconds, forecast peak swell period
  // Independent wave geometry parameters (never collapsed into one score).
  peelAngleMin: number; // degrees, 0 closeout .. 66+ long wall
  peelAngleMax: number;
  peelSpeedMin: number; // m/s the breaking front advances along the wave
  peelSpeedMax: number;
  heightMin: number; // metres, surf-report wave height (face height) — smallest waves
  heightMax: number;
  steepnessMin: number; // 0..1 face steepness (abstract: 0 gentle roll .. 1 barreling)
  steepnessMax: number;
  shoulderLengthMin: number; // metres of unbroken rideable wall
  shoulderLengthMax: number;
  consistencyMin: number; // 0..1 along-crest regularity (1 = perfectly even wall)
  consistencyMax: number;
  periodMin: number; // seconds
  periodMax: number;
  peakJitter: number; // metres either side of the reef peak band centre
  peelDir: number; // +1 right-hander, -1 left-hander (hook for later)
  // Scene
  dprCap: number; // devicePixelRatio cap (dimensionless)
  glitterStrength: number; // dimensionless multiplier on sun glitter (1 = default)
  seaHeave: number; // dimensionless multiplier on base-sea heave amplitude (1 = default)
  // Feel (used from M2, defined now so tuning is one panel)
  paddleSpeed: number; // m/s at full drag
  turnRate: number; // radians per second while turning
  catchGenerosity: number; // dimensionless multiplier on catch windows (hidden tuning)
  gazeYawRange: number; // radians
  gazePitchRange: number; // radians
  pushOverHeight: number; // metres; larger oncoming waves trigger turtle-roll
  // Sound
  soundVolume: number; // procedural ocean sound level 0..1
  // Atmosphere readability (live-tunable; defaults neutral 1)
  nightLift: number; // night sea/face/foam brightness multiplier
  sunsetWarmth: number; // dusk warmth multiplier
  // Auto catch-paddle + angled takeoff + look-back glance
  glanceMaxYaw: number; // radians; cap on the look-back glance (~115 deg)
  glanceBias: number; // radians; automatic head bias toward the nearest wave peak
  // Radians; tunable reference cap on angled takeoff offset from
  // straight-to-shore (default 30 deg). The analytic board/wave matcher scales
  // this reference cap per board + forecast sea state (see BOARD_PROFILES).
  chaseAngleMax: number;
  chaseEffort: number; // multiplier on paddleSpeed for the automatic catch paddle
  chaseMaxTime: number; // seconds before a chase with nothing there eases off prone in place
  // Distant world-fixed landmarks (orientation references)
  // Turn gesture threshold (owner control scheme, 2026-12-31)
  turnHold: number; // seconds a pull-back hold takes to sit up / trigger the pivot turn
  // Probabilistic catch outcomes (owner, 2026-12-31)
  footSlipChance: number; // 0..1 chance the pop-up slips on marginal timing only
  // Too-late gentle wipeout encounter (no penalty)
  wipeoutDuration: number; // seconds the pearl-flip roll under whitewater lasts
  wipeoutPush: number; // shoreward push per metre of wave height (fraction)
  // Distant world-fixed landmarks (orientation references)
  shoreDistance: number; // metres shoreward (+z) to the shoreline
  shoreSize: number; // scale of the shore silhouette (hotels, palms, land band)
  headlandDistance: number; // metres to the left headland
  headlandSize: number; // scale of the headland silhouette
  islandDistance: number; // metres to the right island
  islandSize: number; // scale of the island silhouette
  landmarkHaze: number; // 0..1 haze blend toward the horizon colour
  landmarkLights: number; // 0..1 night window / lighthouse light strength
  // --- Route 2: peel-relative rider binding + zone effects ---------------
  peelBindStiffness: number; // 1/s, spring rate pulling the rider toward the pocket offset
  peelBindMaxSpeed: number; // m/s cap on the binding correction so it never snaps
  peelBindIdleGrip: number; // 0..1 passive grip floor; idle riders still fall into the tail
  peelPocketOffset: number; // metres ahead of the peel front the binding targets
  zonePocketEnd: number; // metres ahead of peel where pocket fades into shoulder
  zoneTailBehind: number; // metres behind peel where tail/broken water begins
  zoneBlendWidth: number; // metres of smooth blending across each zone boundary
  zonePocketSpeedGain: number; // m/s bonus in the pocket
  zoneShoulderSpeedDrag: number; // m/s drag on the flatter shoulder
  zoneTailSpeedDrag: number; // m/s drag in the whitewater tail
  zoneShoulderGrip: number; // 0..1 edge grip on the shoulder
  zoneTailGrip: number; // 0..1 edge grip in the tail
  // --- Route 2: wave-frame riding camera (portrait / landscape) --------
  camLookAheadLandscape: number; // metres ahead along the peel in landscape
  camLookAheadPortrait: number; // metres ahead along the peel in portrait
  camZoomLandscape: number; // zoom multiplier (>1 narrower FOV), landscape
  camZoomPortrait: number; // zoom multiplier (>1 narrower FOV), portrait
  camDampingLandscape: number; // follow damping time constant (s), landscape
  camDampingPortrait: number; // follow damping time constant (s), portrait
  camSafeMarginLandscape: number; // NDC safe margin fraction, landscape (0..1)
  camSafeMarginPortrait: number; // NDC safe margin fraction, portrait (0..1)
  // --- Body follow-through (turning animation) --------------------------
  // Decouples chest/hips/legs/feet from board heading so a turn ripples
  // head -> chest -> hips -> legs with progressive lag instead of the whole
  // body yawing as one rigid piece. Defaults are the shipped look; ?tune
  // values are clamped to safe ranges at consumption (src/body-follow.ts).
  bodyHeadLead: number; // 0..1 chest target blend toward the (base) gaze: head leads
  bodyChestTau: number; // s, chest follow time constant
  bodyChestOvershoot: number; // 0..0.3 fraction-of-step chest overshoot/settle
  bodyHipsTau: number; // s, hips lag behind the chest
  bodyLegsTau: number; // s, legs/feet lag behind the hips
  bodyChestYawClamp: number; // rad, max chest yaw off the board heading
  bodyHipsYawClamp: number; // rad, max hips yaw relative to the chest (joint limit)
  bodyLegsYawClamp: number; // rad, max legs/feet yaw relative to the hips (joint limit)
  bodyRollGain: number; // rad at full turn, chest/hips roll into the turn
  bodyHipShift: number; // m at full turn, lateral hip shift toward the inside rail
  bodyKneeCompress: number; // m at full carve, riding knee compression
  bodyArmPaddleAsym: number; // 0..1 prone inside/outside paddle stroke asymmetry
  bodyArmBrace: number; // 0..1 riding arm brace/counter-balance amplitude
  bodyTurnRef: number; // rad/s of turn rate that counts as a "full" turn
}

export const DEFAULT_PARAMS: Params = {
  wavesPerSetMin: 3,
  wavesPerSetMax: 5,
  waveGapMin: 8,
  waveGapMax: 14,
  lullMin: 18,
  lullMax: 38,
  // Level 1 draws each set's energy inside this band; level 2 jitters every
  // wave around the set values. Defaults keep the long-run Rayleigh height
  // statistics and good-wave share at their configured targets.
  setEnergyMin: 0.05,
  setEnergyMax: 0.95,
  perWaveVariance: 0.5,
  // Rideable core: defaults average ~0.74 x the shoulder-length band, matching
  // the legacy wall-hold taper (WAVE_SHAPE.wallHoldAhead) so the rendered wall
  // reads the same as before the core became explicit state.
  coreWidthMin: 10,
  coreWidthMax: 38,
  // The opening experience is reliable: a fixed 4-wave good set arrives with
  // no lull and no randomness.
  firstSetSize: 4,
  firstSetEnergy: 0.85,
  goodWaveShare: 0.35,
  swellHeightM: 1.2,
  periodS: 9,
  peelAngleMin: 2,
  peelAngleMax: 70,
  peelSpeedMin: 1.2,
  peelSpeedMax: 3.6,
  // Normal reef day (owner, 2026-12-31): wave height 1-1.5 m. The set
  // envelope still shapes ±15% around these, so middle-of-set waves read
  // slightly bigger than the biggest first/last waves of a set.
  heightMin: 1.0,
  heightMax: 1.5,
  steepnessMin: 0.2,
  steepnessMax: 1,
  shoulderLengthMin: 14,
  shoulderLengthMax: 52,
  consistencyMin: 0.35,
  consistencyMax: 1,
  periodMin: 9,
  periodMax: 14,
  peakJitter: 18,
  peelDir: -1, // right-hander in this coordinate system (see wave-field.ts)
  dprCap: 2,
  glitterStrength: 1,
  seaHeave: 1,
  paddleSpeed: 1.6,
  turnRate: 1.4,
  catchGenerosity: 1,
  gazeYawRange: 0.9,
  gazePitchRange: 0.55,
  // ~1.3 x the typical 1.25 m swell face height: paddling out stays mostly
  // push-overs; only the biggest set waves (~1.7 m) flip you.
  pushOverHeight: 1.7,
  soundVolume: 0.35,
  nightLift: 1,
  sunsetWarmth: 1,
  glanceMaxYaw: 2.0,
  glanceBias: 0.22,
  chaseAngleMax: Math.PI / 6, // 30 deg reference cap for the 7'8 funboard
  chaseEffort: 1.1,
  chaseMaxTime: 10,
  turnHold: 0.8,
  footSlipChance: 0.1,
  wipeoutDuration: 1.7,
  wipeoutPush: 0.45,
  shoreDistance: 225,
  shoreSize: 0.9,
  headlandDistance: 540,
  headlandSize: 0.9,
  islandDistance: 470,
  islandSize: 0.9,
  landmarkHaze: 0.72,
  landmarkLights: 0.85,
  peelBindStiffness: 1.2,
  peelBindMaxSpeed: 2.4,
  peelBindIdleGrip: 0.12,
  peelPocketOffset: 4.8,
  zonePocketEnd: 7.0,
  zoneTailBehind: 1.0,
  zoneBlendWidth: 2.0,
  zonePocketSpeedGain: 0.15,
  zoneShoulderSpeedDrag: 0.05,
  zoneTailSpeedDrag: 2.8,
  zoneShoulderGrip: 0.72,
  zoneTailGrip: 0.2,
  camLookAheadLandscape: 11.0,
  camLookAheadPortrait: 6.5,
  camZoomLandscape: 1.0,
  camZoomPortrait: 1.0,
  camDampingLandscape: 0.16,
  camDampingPortrait: 0.20,
  camSafeMarginLandscape: 0.80,
  camSafeMarginPortrait: 0.78,
  // Body follow-through (turning animation). Defaults are the shipped look.
  bodyHeadLead: 0.5,
  bodyChestTau: 0.14,
  bodyChestOvershoot: 0.12,
  bodyHipsTau: 0.26,
  bodyLegsTau: 0.44,
  bodyChestYawClamp: 0.55,
  bodyHipsYawClamp: 0.4,
  bodyLegsYawClamp: 0.3,
  bodyRollGain: 0.22,
  bodyHipShift: 0.05,
  bodyKneeCompress: 0.05,
  bodyArmPaddleAsym: 0.55,
  bodyArmBrace: 0.6,
  bodyTurnRef: 1.1,
};


// ---------------------------------------------------------------------------
// Analytic angled-takeoff parameter system
// ---------------------------------------------------------------------------
//
// Why this exists (owner research, 2026-12-31):
//   Typical angled takeoff is 10-20 deg; steep/fast waves 15-30 deg; long
//   board walls up to 45 deg. Our reference quiver is a 7'8 funboard on a
//   1-1.5 m reef: 30 deg hard cap, ~15 deg recommended/typical swipe.
//
// EXTENSIBLE SCHEMA (future board = research its numbers and add ONE entry to
// BOARD_PROFILES; no algorithm code changes):
//   BoardProfile fields
//     id/label/type  : identity + board class. `type` selects a baseline delta
//                      from BOARD_TYPE_ANGLE_OFFSET_DEG below.
//     lengthIn       : overall length in inches (7'8 = 92). Longer boards carry
//                      a wider line: +LENGTH_ANGLE_PER_IN deg per inch away
//                      from the 7'8 reference (92 in).
//     rocker         : 0 flat .. 1 heavy nose kick (0.45 medium). Rocker adds
//                      (rocker - 0.45) * ROCKER_ANGLE_GAIN deg.
//     baseAngleDeg   : researched neutral-wave recommended takeoff angle at
//                      the reference sea state (default forecast midpoints
//                      from DEFAULT_PARAMS: 1.25 m, 0.6 steepness, 2.4 m/s
//                      peel, 11.5 s period; kept in sync via
//                      forecastWaveCondition). Default 7'8 funboard = 15 deg.
//     capDeg         : researched hard cap at the reference sea state.
//                      Default 7'8 funboard = 30 deg.
//     angleWaveGainDeg / capWaveSensitivity : how strongly this shape reacts to
//                      wave energy (deg per severity unit / fractional cap).
//     chase* / shoulderAssistRad : analytic board-handling coefficients mapped
//                      onto the movement assist layer (speed, effort, turn
//                      response, yaw follow tau, subtle shoulder bias).
//
// WAVE SEVERITY (all inputs come from the forecast Params or the live Wave):
//   hN   = clamp((height - 1.0) / (2.5 - 1.0), 0, 1)          weight 0.25
//   stN  = clamp((steepness - 0.2) / (1.0 - 0.2), 0, 1)       weight 0.30
//   peN  = clamp((peelSpeed - 1.2) / (3.6 - 1.2), 0, 1)       weight 0.30
//   perN = clamp((period - 9) / (14 - 9), 0, 1)               weight 0.15
//   severity = 0.25*hN + 0.30*stN + 0.30*peN + 0.15*perN  (0..1)
//
// FORMULA (degrees, then converted to radians):
//   boardBase   = baseAngleDeg
//               + BOARD_TYPE_ANGLE_OFFSET_DEG[type]
//               + (lengthIn - 92) * 0.12
//               + (rocker - 0.45) * 6
//   recommended = clamp(boardBase + angleWaveGainDeg * (severity - SEV_REF),
//                       5, cap * 0.95)
//   rawCap      = capDeg * (1 + capWaveSensitivity * (severity - SEV_REF))
//   cap         = clamp(rawCap * tuneScale, 0, 75),
//                 tuneScale = params.chaseAngleMax / (30 deg)
//   where SEV_REF is the severity of the reference forecast midpoint wave
//   (exactly 0.4167 for the default Params). At the reference sea state the
//   7'8 funboard therefore resolves to recommended 15 deg / cap 30 deg, and
//   ?tune chaseAngleMax scales the cap (30 deg default) live.
//
// SWIPE MAPPING: the horizontal drag offset is clamped to 0..1 reference
// widths in intent.ts and scaled through the eased response curve into the
// matched cap, so a moderate/typical swipe lands near the recommended ~15 deg
// and a full swipe reaches (never exceeds) the matched cap. The gaze channel
// still looks back over the same shoulder; this matcher only owns the board
// takeoff line.

export type BoardType = "funboard" | "shortboard" | "longboard" | "midlength" | "gun" | "fish";

export interface BoardProfile {
  id: string;
  label: string;
  type: BoardType;
  /** Overall length in inches (7'8 = 92). */
  lengthIn: number;
  /** Rocker 0 (flat/glide) .. 1 (heavy nose kick); 0.45 = medium. */
  rocker: number;
  /** Recommended neutral-wave takeoff angle at the reference sea state (deg). */
  baseAngleDeg: number;
  /** Hard takeoff-angle cap at the reference sea state (deg). */
  capDeg: number;
  /** Wave-severity gain on the recommended angle (deg per severity unit). */
  angleWaveGainDeg: number;
  /** Fractional cap change per severity unit around the reference wave. */
  capWaveSensitivity: number;
  /** Analytical board handling coefficients consumed by the chase assist. */
  chaseSpeedScale: number;
  chasePaddleEffort: number;
  chaseTurnScale: number;
  chaseYawTau: number;
  chaseSpeedTauUp: number;
  chaseSpeedTauDown: number;
  /** Subtle automatic shoulder-ward bias while chasing (rad). */
  shoulderAssistRad: number;
}

export interface WaveCondition {
  height: number; // m
  steepness: number; // 0..1
  peelSpeed: number; // m/s
  period: number; // s
}

export interface TakeoffMatch {
  boardId: string;
  /** Recommended takeoff angle offset from straight-to-shore (rad, unsigned). */
  recommendedAngle: number;
  /** Hard cap on the takeoff angle offset from straight-to-shore (rad). */
  cap: number;
  recommendedAngleDeg: number;
  capDeg: number;
  /** Wave severity 0..1 (diagnostic for tuning/tests). */
  waveSeverity: number;
  /** Board-only base before the wave term (deg). */
  boardBaseDeg: number;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Reference sea state = default forecast Params midpoint. Derived from
 * DEFAULT_PARAMS so the mapping baseline always tracks the forecast defaults
 * (currently 1.25 m / 0.6 / 2.4 m/s / 11.5 s -> 15 deg recommended, 30 deg cap).
 */
export const TAKEOFF_REFERENCE_WAVE: Readonly<WaveCondition> = forecastWaveCondition(DEFAULT_PARAMS);

export const WAVE_TAKEOFF_RANGES = {
  height: [1.0, 2.5],
  steepness: [0.2, 1.0],
  peelSpeed: [1.2, 3.6],
  period: [9, 14],
} as const;

export const WAVE_TAKEOFF_WEIGHTS = {
  height: 0.25,
  steepness: 0.3,
  peelSpeed: 0.3,
  period: 0.15,
} as const;

export const BOARD_LENGTH_ANGLE_PER_IN = 0.12;
export const BOARD_REFERENCE_LENGTH_IN = 92; // 7'8
export const BOARD_REFERENCE_ROCKER = 0.45;
export const BOARD_ROCKER_ANGLE_GAIN_DEG = 6;

export const BOARD_TYPE_ANGLE_OFFSET_DEG: Readonly<Record<BoardType, number>> = {
  fish: 0,
  funboard: 0,
  shortboard: 1,
  midlength: 2,
  gun: 2.5,
  longboard: 4,
};

export const BOARD_PROFILES: Readonly<Record<string, BoardProfile>> = {
  "funboard_7_8": {
    id: "funboard_7_8",
    label: "7'8 funboard",
    type: "funboard",
    lengthIn: 92,
    rocker: 0.45,
    baseAngleDeg: 15,
    capDeg: 30,
    angleWaveGainDeg: 16,
    capWaveSensitivity: 0.12,
    chaseSpeedScale: 1,
    chasePaddleEffort: 1.15,
    chaseTurnScale: 0.85,
    chaseYawTau: 0.5,
    chaseSpeedTauUp: 0.42,
    chaseSpeedTauDown: 0.6,
    shoulderAssistRad: 0.18,
  },
  "shortboard_6_0": {
    id: "shortboard_6_0",
    label: "6'0 shortboard",
    type: "shortboard",
    lengthIn: 72,
    rocker: 0.55,
    baseAngleDeg: 16,
    capDeg: 34,
    angleWaveGainDeg: 18,
    capWaveSensitivity: 0.15,
    chaseSpeedScale: 1.05,
    chasePaddleEffort: 1.2,
    chaseTurnScale: 1,
    chaseYawTau: 0.42,
    chaseSpeedTauUp: 0.38,
    chaseSpeedTauDown: 0.55,
    shoulderAssistRad: 0.15,
  },
  "midlength_8_6": {
    id: "midlength_8_6",
    label: "8'6 midlength",
    type: "midlength",
    lengthIn: 102,
    rocker: 0.4,
    baseAngleDeg: 18,
    capDeg: 38,
    angleWaveGainDeg: 14,
    capWaveSensitivity: 0.1,
    chaseSpeedScale: 0.96,
    chasePaddleEffort: 1.1,
    chaseTurnScale: 0.72,
    chaseYawTau: 0.58,
    chaseSpeedTauUp: 0.46,
    chaseSpeedTauDown: 0.66,
    shoulderAssistRad: 0.2,
  },
  "longboard_9_2": {
    id: "longboard_9_2",
    label: "9'2 longboard",
    type: "longboard",
    lengthIn: 110,
    rocker: 0.3,
    baseAngleDeg: 21,
    capDeg: 45,
    angleWaveGainDeg: 12,
    capWaveSensitivity: 0.08,
    chaseSpeedScale: 0.9,
    chasePaddleEffort: 1.05,
    chaseTurnScale: 0.62,
    chaseYawTau: 0.62,
    chaseSpeedTauUp: 0.5,
    chaseSpeedTauDown: 0.72,
    shoulderAssistRad: 0.24,
  },
  "gun_8_0": {
    id: "gun_8_0",
    label: "8'0 gun",
    type: "gun",
    lengthIn: 96,
    rocker: 0.6,
    baseAngleDeg: 20,
    capDeg: 34,
    angleWaveGainDeg: 16,
    capWaveSensitivity: 0.14,
    chaseSpeedScale: 1.08,
    chasePaddleEffort: 1.25,
    chaseTurnScale: 0.76,
    chaseYawTau: 0.52,
    chaseSpeedTauUp: 0.44,
    chaseSpeedTauDown: 0.58,
    shoulderAssistRad: 0.16,
  },
  "fish_5_8": {
    id: "fish_5_8",
    label: "5'8 fish",
    type: "fish",
    lengthIn: 68,
    rocker: 0.35,
    baseAngleDeg: 14,
    capDeg: 26,
    angleWaveGainDeg: 18,
    capWaveSensitivity: 0.16,
    chaseSpeedScale: 1,
    chasePaddleEffort: 1.12,
    chaseTurnScale: 0.95,
    chaseYawTau: 0.4,
    chaseSpeedTauUp: 0.4,
    chaseSpeedTauDown: 0.56,
    shoulderAssistRad: 0.14,
  },
};

export const DEFAULT_BOARD_PROFILE_ID = "funboard_7_8";

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** Normalised 0..1 wave severity from height/steepness/peel speed/period. */
export function waveTakeoffSeverity(wave: WaveCondition): number {
  const h = clamp01((wave.height - WAVE_TAKEOFF_RANGES.height[0]) /
    (WAVE_TAKEOFF_RANGES.height[1] - WAVE_TAKEOFF_RANGES.height[0]));
  const st = clamp01((wave.steepness - WAVE_TAKEOFF_RANGES.steepness[0]) /
    (WAVE_TAKEOFF_RANGES.steepness[1] - WAVE_TAKEOFF_RANGES.steepness[0]));
  const pe = clamp01((wave.peelSpeed - WAVE_TAKEOFF_RANGES.peelSpeed[0]) /
    (WAVE_TAKEOFF_RANGES.peelSpeed[1] - WAVE_TAKEOFF_RANGES.peelSpeed[0]));
  const per = clamp01((wave.period - WAVE_TAKEOFF_RANGES.period[0]) /
    (WAVE_TAKEOFF_RANGES.period[1] - WAVE_TAKEOFF_RANGES.period[0]));
  return (
    h * WAVE_TAKEOFF_WEIGHTS.height +
    st * WAVE_TAKEOFF_WEIGHTS.steepness +
    pe * WAVE_TAKEOFF_WEIGHTS.peelSpeed +
    per * WAVE_TAKEOFF_WEIGHTS.period
  );
}

const TAKEOFF_REFERENCE_SEVERITY = waveTakeoffSeverity(TAKEOFF_REFERENCE_WAVE);

/** Midpoint forecast sea state derived from the live Params wave ranges. */
export function forecastWaveCondition(params: Params = DEFAULT_PARAMS): WaveCondition {
  return {
    height: (params.heightMin + params.heightMax) / 2,
    steepness: (params.steepnessMin + params.steepnessMax) / 2,
    peelSpeed: (params.peelSpeedMin + params.peelSpeedMax) / 2,
    period: (params.periodMin + params.periodMax) / 2,
  };
}

export function getBoardProfile(boardId: string): BoardProfile {
  return BOARD_PROFILES[boardId] ?? BOARD_PROFILES[DEFAULT_BOARD_PROFILE_ID]!;
}

export const DEFAULT_BOARD_PROFILE: BoardProfile = getBoardProfile(DEFAULT_BOARD_PROFILE_ID);

/**
 * Match a board profile + wave condition to the recommended takeoff angle and
 * hard cap. Pure, deterministic, uses the documented formula above.
 */
export function matchTakeoffAngle(
  board: BoardProfile | string,
  wave: WaveCondition,
  params: Params = DEFAULT_PARAMS,
): TakeoffMatch {
  const profile = typeof board === "string" ? getBoardProfile(board) : board;
  const severity = waveTakeoffSeverity(wave);
  const boardBaseDeg =
    profile.baseAngleDeg +
    (BOARD_TYPE_ANGLE_OFFSET_DEG[profile.type] ?? 0) +
    (profile.lengthIn - BOARD_REFERENCE_LENGTH_IN) * BOARD_LENGTH_ANGLE_PER_IN +
    (profile.rocker - BOARD_REFERENCE_ROCKER) * BOARD_ROCKER_ANGLE_GAIN_DEG;

  // ?tune chaseAngleMax is a live reference cap: default 30 deg matches the
  // 7'8 funboard reference, other values scale the matched cap proportionally.
  const tuneRef = 30 * DEG_TO_RAD;
  const rawTune = params.chaseAngleMax / tuneRef;
  const tuneScale = Number.isFinite(rawTune) ? Math.max(0, rawTune) : 0;
  const rawCapDeg = profile.capDeg * (1 + profile.capWaveSensitivity * (severity - TAKEOFF_REFERENCE_SEVERITY));
  const capDeg = Math.max(0, Math.min(75, rawCapDeg)) * tuneScale;
  const waveTerm = profile.angleWaveGainDeg * (severity - TAKEOFF_REFERENCE_SEVERITY);
  const recommendedDeg = Math.max(
    0,
    Math.min(capDeg * 0.95, Math.max(5, boardBaseDeg + waveTerm)),
  );

  return {
    boardId: profile.id,
    recommendedAngle: recommendedDeg * DEG_TO_RAD,
    cap: capDeg * DEG_TO_RAD,
    recommendedAngleDeg: recommendedDeg,
    capDeg,
    waveSeverity: severity,
    boardBaseDeg,
  };
}

/** Convenience: live wave -> wave condition input for matchTakeoffAngle. */
export function waveConditionFromWave(w: {
  height: number;
  steepness: number;
  peelSpeed: number;
  period: number;
}): WaveCondition {
  return { height: w.height, steepness: w.steepness, peelSpeed: w.peelSpeed, period: w.period };
}

// Riding dynamics (P03 research model). Kept separate from Params so the
// existing ?tune panel contract (one control per Params key) is untouched;
// riding.ts accepts these as an optional per-step override for experiments.
export interface RideDynamicsParams {
  /** Multiplier on the wave's shoreward carry speed (m/s). */
  waveCarry: number;
  /** Added speed per unit of downhill face slope (0..1.5). */
  slopeSpeedGain: number;
  /** Added speed per unit of face steepness (0..1). */
  steepnessSpeedGain: number;
  /** Speed bonus in the pocket and steep upper third of the shoulder. */
  pocketSpeedGain: number;
  /** Shoulder position (0 pocket .. 1 end) where the fast upper third ends. */
  upperThirdEnd: number;
  /** Fade width from the fast upper third into the mid shoulder. */
  shoulderFadeWidth: number;
  /** Shoulder position where the flat-shoulder stall drag starts. */
  flatShoulderStart: number;
  /** Drag at the flat shoulder end; slows/stalls the board and loses the wave. */
  flatShoulderDrag: number;
  /** Front-foot pressure (trim +1) speed gain; drives down the face/accelerates. */
  frontFootGain: number;
  /** Back-foot pressure (trim -1) speed loss; brakes/stalls. */
  backFootBrake: number;
  /** Cutback line speed scale (turning back against the peel bleeds speed). */
  cutbackSpeedScale: number;
  minSpeed: number;
  maxSpeed: number;
  /** Whitewater catch: metres behind the breaking front with foam present. */
  whitewaterCatchBehind: number;
  whitewaterCatchFoam: number;
  /** Seconds the whitewater must hold the board before the wave is lost gently. */
  whitewaterCatchGrace: number;
}

export const DEFAULT_RIDE_DYNAMICS: RideDynamicsParams = {
  waveCarry: 1.12,
  slopeSpeedGain: 0.9,
  steepnessSpeedGain: 0.35,
  pocketSpeedGain: 0.55,
  upperThirdEnd: 0.34,
  shoulderFadeWidth: 0.3,
  flatShoulderStart: 0.64,
  flatShoulderDrag: 4.8,
  frontFootGain: 1.0,
  backFootBrake: 0.95,
  cutbackSpeedScale: 0.92,
  minSpeed: 0.25,
  maxSpeed: 9.5,
  whitewaterCatchBehind: 1.0,
  whitewaterCatchFoam: 0.35,
  whitewaterCatchGrace: 3.0,
};

export function cloneRideDynamics(d: RideDynamicsParams = DEFAULT_RIDE_DYNAMICS): RideDynamicsParams {
  return { ...d };
}

export function cloneParams(p: Params = DEFAULT_PARAMS): Params {
  return { ...p };
}

/**
 * Standing ride camera framing (riding camera+carving slice). Not part of the
 * ?tune panel parameter set: these are the committed defaults for the wider,
 * lower standing view that keeps the wave shoulder and whitewater in frame,
 * plus the visual roll/lean response that follows the gaze/carve physics.
 */
export const RIDE_CAMERA = {
  /** Vertical FOV while standing on the ride (landscape / portrait). */
  fovLandscape: 84,
  fovPortrait: 94,
  /** Half-squat riding eye height above the deck: board + bent legs/feet fill the lower ~1/3. */
  standEyeY: 1.02,
  /** Eye back over the tail so the nose leads the lower frame and the right wave arm stays open. */
  standEyeZ: 0.16,
  /** Raise the riding eye line toward the shoulder/whitewater (rad off the downward gaze). */
  gazePitchLift: 0.12,
  /** Additional downward framing pitch while riding (rad): horizon upper, board+legs lower ~1/3. */
  rideLookDown: 0.30,
  /** Blend time into/out of the riding camera framing (s). */
  blendTau: 0.42,
  /**
   * How long the wave-frame camera keeps the departed wave framed after the
   * ride ends (s), so the prone transition still shows the wave the rider
   * just left.
   */
  exitHold: 2.6,
  /** Extra board roll into the carve (rad at full lean). */
  boardLeanRoll: 0.16,
  /** Camera roll follows the gaze/carve lean (fraction of full lean). */
  cameraLeanRoll: 0.3,
  /** Lateral head shift toward the inside rail while carving (m). */
  lateralShift: 0.06,
  /** Gaze lead and yaw-rate contribution to the visual carve lean. */
  gazeLeanGain: 1.1,
  yawRateLeanGain: 0.18,
  leanTau: 0.27,
  // --- Wave-frame riding camera (the wave the rider is on) -----------------
  /**
   * How far the wave-frame camera floats ahead of the rider (m, along the
   * board heading). The wave the rider is on is always behind and to the
   * side, so the camera sits on the open-water side of the rider and looks
   * back into the wave: the rider's board and legs anchor the lower third
   * while the wave face, arm/shoulder and whitewater fill the frame behind.
   */
  standOff: 3.8,
  /** How far the wave-frame camera floats above the rider's eye (m). */
  standUp: 1.25,
  /**
   * How far the wave-frame camera keeps itself from the wave's crest line
   * (m). When the rider rides high on the face (close to the crest) the
   * camera pulls back onto the open water so the whole breaking section -
   * the face, the unbroken arm/shoulder and the whitewater - still fits the
   * frame; when the rider is out on the flat the short stand-off applies.
   */
  waveFramingDistance: 10.5,
  /**
   * How far the wave-frame camera slides toward the wave side of the rider
   * (m, along the reef). The camera looks back into the wave from the
   * open-water side, so the rider's wave-side shoulder and trailing arm
   * separate from the body silhouette and read in frame.
   */
  standSide: 0.9,
  /**
   * Minimum distance between the wave-frame camera and the rider (m). The
   * camera stands off on the far side of the rider from the wave; when the
   * rider is right on the wall the stand-off grows along the line so the
   * camera never ends up on top of them (a camera at the rider's shoulder
   * frames nothing but their own shoulder).
   */
  minStandDistance: 2.4,
  /**
   * How much the head turn leans the camera toward the wave side (fraction
   * of standSide per full look). A small lean only: the big reveal comes
   * from the aim swinging onto the arm, not from moving the camera.
   */
  gazeSideGain: 0.25,
  /**
   * Lead down the unbroken wall (m) used as the look target: the wave's
   * arm/shoulder, always ahead of the breaking front. Landscape takes a
   * longer lead (wide glass), portrait a shorter one (narrow horizontal
   * glass has to keep the arm, the whitewater and the face in frame).
   */
  armLeadLandscape: 9.0,
  armLeadPortrait: 3.5,
  /**
   * How far the head turn swings the wave-frame aim toward the wave's
   * arm/shoulder (rad). The aim is built in the wave frame (it sits between
   * the unbroken arm and the whitewater), so the head turn is the only thing
   * that rotates it onto the arm.
   */
  gazeSwingLandscape: 0.28,
  gazeSwingPortrait: 0.18,
  /**
   * How much the solver may pull the aim away from the wave-frame centre
   * (rad). Bounded so a head turn can never be cancelled by the framing
   * solver: when the glass cannot hold the wave any more it widens instead.
   */
  solverYawAuthority: 0.05,
  /**
   * How far the wave-frame aim may swing from the wave's arm toward the
   * whitewater (rad). The aim sits between the two ends of the breaking
   * section; the swing is bounded because a section that wraps around the
   * camera (a rider right on the wall) has no meaningful middle. The swing
   * is measured on the unwrapped arc, so the aim stays continuous when the
   * section crosses the +-pi wrap instead of spinning to the far side.
   */
  aimSwingMax: 1.4,
  /** How far the look target sits shoreward of the crest line (m): on the face. */
  armFaceBias: 0.5,
  /** Height bias of the look target above the local wave surface (m). */
  armHeightBias: 0.35,
  /** NDC height the look target is framed at (positive = above the centre). */
  aimNdc: 0.16,
  /** Distance behind the breaking front used as the whitewater key point (m). */
  foamLead: 0.8,
  /** Highest NDC the board/leg anchors may sit at (lower third anchor). */
  boardNdcMax: -0.34,
  /**
   * Extra slack (NDC) kept below the board band when the camera height is
   * solved, so the solver has room to place the wave inside the frame.
   */
  boardNdcMargin: 0.06,
  /** Lowest NDC the board/leg anchors may sit at. */
  boardNdcMin: -0.99,
  /** The horizon must stay in the upper portion of the frame (NDC y). */
  horizonNdcMin: 0.10,
  /**
   * Narrowest vertical FOV the framing solver may fall back to (deg). A
   * longer lens separates the horizon and the rider more in NDC, so the
   * vertical bands stay compatible when the camera cannot be raised.
   */
  fovMin: 58,
  /**
   * Widest vertical FOV the framing solver may fall back to (deg). A wider
   * lens pulls a wave wall that would sit too high back into the frame.
   */
  fovMax: 118,
} as const;

/** Apply numeric overrides from URL search params (tune panel / review hooks). */
export function paramsFromSearch(search: string, base: Params = DEFAULT_PARAMS): Params {
  const out = cloneParams(base);
  const q = new URLSearchParams(search);
  for (const key of Object.keys(out) as (keyof Params)[]) {
    const raw = q.get(key);
    if (raw === null) continue;
    const value = Number(raw);
    if (Number.isFinite(value)) out[key] = value;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Reef bathymetry, shoaling and breaking (fixed world geometry)
// ---------------------------------------------------------------------------
//
// Deliberately separate from Params: the ?tune panel edits player-feel
// parameters, while the reef depth profile is fixed world geometry (see
// decisions/2026-12-30-fixed-breaking-point.md). The break point is derived
// from this profile rather than authored: a wave shoaling over the reef breaks
// where its height reaches breakRatio * depth (~0.78 * depth).

export interface ReefParams {
  breakRatio: number; // H/d breaking limit (McCowan depth limit ~0.78)
  shoalingExponent: number; // Green's law exponent n in Ks = (deepDepth / d)^n
  deepDepth: number; // metres, offshore depth at the seaward toe of the reef
  reefCrestDepth: number; // metres, shallowest depth at the reef peak
  reefFlankRise: number; // metres the crest deepens at |x - peakX| = reefWidth
  reefWidth: number; // metres along-reef scale of the reef peak
  reefPeakX: number; // metres world x of the shallowest reef point
  reefCrestZ: number; // metres world z of the reef crest line
  reefFaceRun: number; // metres horizontal run of the seaward reef face
  lagoonDepth: number; // metres depth behind the reef crest (shoreward)
  lagoonRun: number; // metres run from the crest to the lagoon depth
}

export const DEFAULT_REEF_PARAMS: ReefParams = {
  breakRatio: 0.78,
  shoalingExponent: 0.25,
  deepDepth: 30,
  reefCrestDepth: 1.3,
  reefFlankRise: 5,
  reefWidth: 70,
  reefPeakX: 22,
  reefCrestZ: -80,
  reefFaceRun: 110,
  lagoonDepth: 7,
  lagoonRun: 60,
};

export function cloneReefParams(p: ReefParams = DEFAULT_REEF_PARAMS): ReefParams {
  return { ...p };
}

/** Apply numeric overrides from URL search params (review hooks). */
export function reefParamsFromSearch(
  search: string,
  base: ReefParams = DEFAULT_REEF_PARAMS,
): ReefParams {
  const out = cloneReefParams(base);
  const q = new URLSearchParams(search);
  for (const key of Object.keys(out) as (keyof ReefParams)[]) {
    const raw = q.get(key);
    if (raw === null) continue;
    const value = Number(raw);
    if (Number.isFinite(value)) out[key] = value;
  }
  return out;
}
