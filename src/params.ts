// Every tunable feel parameter in one place (spec 001).
// Defaults are proposed values awaiting Wyatt's tuning; the ?tune panel
// edits a live copy, and frozen defaults are committed here.

export interface Params {
  // Set rhythm
  wavesPerSetMin: number;
  wavesPerSetMax: number;
  waveGapMin: number; // seconds between waves inside a set
  waveGapMax: number;
  lullMin: number; // seconds between sets
  lullMax: number;
  // Wave generation
  goodWaveShare: number; // 0..1, waves in the good + exceptional classes
  // Independent wave geometry parameters (never collapsed into one score).
  peelAngleMin: number; // degrees, 0 closeout .. 66+ long wall
  peelAngleMax: number;
  peelSpeedMin: number; // m/s the breaking front advances along the wave
  peelSpeedMax: number;
  heightMin: number; // metres
  heightMax: number;
  steepnessMin: number; // 0..1 face steepness
  steepnessMax: number;
  shoulderLengthMin: number; // metres of unbroken rideable wall
  shoulderLengthMax: number;
  consistencyMin: number; // 0..1 along-crest regularity
  consistencyMax: number;
  periodMin: number; // seconds
  periodMax: number;
  peakJitter: number; // metres either side of the reef peak band centre
  peelDir: number; // +1 right-hander, -1 left-hander (hook for later)
  // Scene
  dprCap: number;
  glitterStrength: number;
  seaHeave: number; // Gerstner amplitude scale
  // Feel (used from M2, defined now so tuning is one panel)
  paddleSpeed: number; // m/s at full drag
  turnRate: number; // radians per second while turning
  catchGenerosity: number; // multiplier on catch windows
  gazeYawRange: number; // radians
  gazePitchRange: number; // radians
  pushOverHeight: number; // metres; larger oncoming waves trigger turtle-roll
  // Sound
  soundVolume: number; // procedural ocean sound level 0..1
  // Atmosphere readability (live-tunable; defaults neutral 1)
  nightLift: number; // night sea/face/foam brightness multiplier
  sunsetWarmth: number; // dusk warmth multiplier
  // Sitting shuffle (manual positioning while seated facing the sea)
  sitShuffleScale: number; // fraction of paddleSpeed used for calm seated shuffles
  // Auto catch-paddle + angled takeoff + look-back glance
  glanceMaxYaw: number; // radians; cap on the look-back glance (~115 deg)
  glanceBias: number; // radians; automatic head bias toward the nearest wave peak
  chaseAngleMax: number; // radians; cap on angled takeoff offset from straight-to-shore
  chaseEffort: number; // multiplier on paddleSpeed for the automatic catch paddle
  chaseMaxTime: number; // seconds before a chase with nothing there eases off prone in place
  // Distant world-fixed landmarks (orientation references)
  // Hold-gesture thresholds (owner control scheme, 2026-12-31)
  sitUpHold: number; // seconds of held pull-back before the prone surfer sits up
  turnHoldProne: number; // total held seconds from prone that commit the seated pivot turn
  turnHoldSitting: number; // held seconds from sitting that commit the seated pivot turn
  // Probabilistic catch outcomes (owner, 2026-12-31)
  footSlipChance: number; // 0..1 chance the pop-up slips on marginal timing only
  // Distant world-fixed landmarks (orientation references)
  shoreDistance: number; // metres shoreward (+z) to the shoreline
  shoreSize: number; // scale of the shore silhouette (hotels, palms, land band)
  headlandDistance: number; // metres to the left headland
  headlandSize: number; // scale of the headland silhouette
  islandDistance: number; // metres to the right island
  islandSize: number; // scale of the island silhouette
  landmarkHaze: number; // 0..1 haze blend toward the horizon colour
  landmarkLights: number; // 0..1 night window / lighthouse light strength
}

export const DEFAULT_PARAMS: Params = {
  wavesPerSetMin: 3,
  wavesPerSetMax: 5,
  waveGapMin: 8,
  waveGapMax: 14,
  lullMin: 20,
  lullMax: 45,
  goodWaveShare: 0.35,
  peelAngleMin: 2,
  peelAngleMax: 70,
  peelSpeedMin: 1.2,
  peelSpeedMax: 3.6,
  heightMin: 1.2,
  heightMax: 2.8,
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
  // Scaled with the taller default sets so paddling out stays mostly
  // push-overs (catch stays easy); only the biggest set waves flip you.
  pushOverHeight: 2.4,
  soundVolume: 0.35,
  nightLift: 1,
  sunsetWarmth: 1,
  sitShuffleScale: 0.55,
  glanceMaxYaw: 2.0,
  glanceBias: 0.22,
  chaseAngleMax: 0.7,
  chaseEffort: 1.1,
  chaseMaxTime: 10,
  sitUpHold: 0.8,
  turnHoldProne: 2.5,
  turnHoldSitting: 0.9,
  footSlipChance: 0.1,
  shoreDistance: 225,
  shoreSize: 0.9,
  headlandDistance: 540,
  headlandSize: 0.9,
  islandDistance: 470,
  islandSize: 0.9,
  landmarkHaze: 0.72,
  landmarkLights: 0.85,
};

export function cloneParams(p: Params = DEFAULT_PARAMS): Params {
  return { ...p };
}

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
