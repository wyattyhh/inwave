// GLSL mirror of the wave geometry core in src/wave.ts.
// Every constant and formula is generated from the same WAVE_SHAPE /
// LIFECYCLE / SEA_HEAVE_TERMS definitions the CPU samples, so the rendered
// surface and the CPU surface queries cannot drift apart.
// test/parity.test.mjs numerically evaluates this generated GLSL against
// sampleWave() / seaHeight() at sampled world points and times.
//
// The seaDisplayGlsl() export at the bottom is the ONE deliberate exception:
// display-only helpers consumed by the sea fragment shader. They never feed
// sampleWave() / seaHeight(), so gameplay queries and parity stay untouched;
// do not move mirrored formulas into them.

import {
  LIFECYCLE,
  MAX_ACTIVE_WAVES,
  SEA_HEAVE_TERMS,
  WAVE_SHAPE,
  WAVE_VISIBILITY,
  type Wave,
} from "../wave.ts";
import { WIND_CHOP } from "../forecast.ts";

export const MAX_WAVES = MAX_ACTIVE_WAVES;

function f(n: number): string {
  return Number.isInteger(n) ? n.toFixed(1) : String(n);
}

export interface PackedWaves {
  /** arrival, height, period, steepness */
  core: Float32Array;
  /** peakX, peelAngle, peelSpeed, shoulderLength */
  peel: Float32Array;
  /** consistency, breakStart, peelDir, coreWidth */
  misc: Float32Array;
  /** cap-cull fade weight per wave (1 = full contribution) */
  cap: Float32Array;
  count: number;
}

/** Pack active waves into the GPU uniform layout. Pure, shared by scene + tests. */
export function packWaves(waves: readonly Wave[]): PackedWaves {
  const core = new Float32Array(MAX_WAVES * 4);
  const peel = new Float32Array(MAX_WAVES * 4);
  const misc = new Float32Array(MAX_WAVES * 4);
  const cap = new Float32Array(MAX_WAVES).fill(1);
  const count = Math.min(waves.length, MAX_WAVES);
  for (let i = 0; i < count; i++) {
    const w = waves[i]!;
    const o = i * 4;
    core[o] = w.arrival;
    core[o + 1] = w.height;
    core[o + 2] = w.period;
    core[o + 3] = w.steepness;
    peel[o] = w.peakX;
    peel[o + 1] = w.peelAngle;
    peel[o + 2] = w.peelSpeed;
    peel[o + 3] = w.shoulderLength;
    misc[o] = w.consistency;
    misc[o + 1] = w.breakStart;
    misc[o + 2] = w.peelDir;
    // Rideable width core: the along-strip hold before the wall envelope
    // eases into the shoulder tail (mirrors coreTaperAt in wave.ts).
    misc[o + 3] = w.coreWidth;
    cap[i] = w.capFade ?? 1;
  }
  return { core, peel, misc, cap, count };
}

export function waveFieldGlsl(): string {
  const s = WAVE_SHAPE;
  const L = LIFECYCLE;
  return /* glsl */ `
uniform vec4 uWaveCore[${MAX_WAVES}]; // arrival, height, period, steepness
uniform vec4 uWavePeel[${MAX_WAVES}]; // peakX, peelAngle, peelSpeed, shoulderLength
uniform vec4 uWaveMisc[${MAX_WAVES}]; // consistency, breakStart, peelDir, coreWidth
uniform float uWaveCap[${MAX_WAVES}]; // cap-cull fade weight
uniform int uWaveCount;

float waveSpeedGlsl(float period) {
  return clamp(0.45 * period, 3.5, 6.5);
}

float smoothstepGlsl(float a, float b, float x) {
  float t = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

// Wave-continuity visibility (owner spec): mirrors waveVisibilityFade() in
// wave.ts. Every visible channel fades gradually to 0 at the active-band
// edges so a wave never pops out of existence when the field stops listing
// it. The closeout whitewater keeps travelling through this fade and decays
// gradually instead of vanishing.
float waveShoreFadeEndGlsl(vec4 core, vec4 peel, vec4 misc) {
  float breakEnd = misc.y + max(peel.w, 1.0) / max(peel.z, 0.05);
  float closeEndCrestZ = waveSpeedGlsl(core.z) * (breakEnd + ${f(L.closeDuration)} - core.x);
  float run = ${f(WAVE_VISIBILITY.closeoutRunBoards * WAVE_VISIBILITY.boardLength)};
  return max(${f(WAVE_VISIBILITY.shoreEdge)}, closeEndCrestZ + run + ${f(WAVE_VISIBILITY.fadeWidth)});
}

float waveVisibilityGlsl(vec4 core, vec4 peel, vec4 misc, float crestZ) {
  float shoreEnd = waveShoreFadeEndGlsl(core, peel, misc);
  return smoothstepGlsl(${f(WAVE_VISIBILITY.seawardEdge)}, ${f(WAVE_VISIBILITY.seawardEdge + WAVE_VISIBILITY.fadeWidth)}, crestZ) *
         (1.0 - smoothstepGlsl(shoreEnd - ${f(WAVE_VISIBILITY.fadeWidth)}, shoreEnd, crestZ));
}

// Smooth cross-crest truncation window; mirrors waveTruncationFade() in
// wave.ts. Eases to exactly 0 at truncRatio wavelengths instead of stepping
// off the old hard 0.55-lambda cutoff.
float waveTruncGlsl(float d, float wavelength) {
  float hi = wavelength * ${f(s.truncRatio)};
  float dAbs = abs(d);
  if (dAbs >= hi) return 0.0;
  return 1.0 - smoothstepGlsl(wavelength * ${f(s.truncFadeRatio)}, hi, dAbs);
}

float waveAlongGlsl(vec4 peel, vec4 misc, float x) {
  return misc.z * (x - peel.x);
}

float waveFrontAlongGlsl(vec4 peel, vec4 misc, float t) {
  return clamp(max(peel.z, 0.05) * (t - misc.y), 0.0, peel.w);
}

float waveEnvelopeGlsl(vec4 peel, vec4 misc, float x) {
  float along = waveAlongGlsl(peel, misc, x);
  float shoulderLen = max(peel.w, 1.0);
  // Broad-reef-wall envelope (see WAVE_SHAPE in wave.ts): long wall with a
  // readable head (gaussian rise at the peak) and tail (shoulder-end fade),
  // never a mound peaked at the peak. The full-height hold is the wave's
  // rideable width core (misc.w), mirroring coreTaperAt().
  float headBump = 1.0 + ${f(s.headRise)} * exp(-(along * along) / (${f(s.headWidth * s.headWidth)}));
  float tailHold = clamp(misc.w, 1.0, shoulderLen);
  float tailEase = 1.0 - (1.0 - ${f(s.wallTailLevel)}) * smoothstepGlsl(tailHold, shoulderLen, along);
  float envAhead = tailEase * (1.0 - smoothstepGlsl(shoulderLen, shoulderLen + ${f(s.shoulderEndFade)}, along));
  float backHold = ${f(s.shoulderBack)} * ${f(s.wallBackHold)};
  float backEase = 1.0 - (1.0 - ${f(s.wallBackLevel)}) * smoothstepGlsl(backHold, ${f(s.shoulderBack)}, -along);
  float envBehind = backEase * (1.0 - smoothstepGlsl(${f(s.shoulderBack)}, ${f(s.shoulderBack)} + ${f(s.shoulderBackFade)}, -along));
  return clamp((along >= 0.0 ? envAhead : envBehind) * headBump, 0.0, ${f(1 + s.headRise)});
}

float waveLumpGlsl(vec4 peel, vec4 misc, float x) {
  float along = waveAlongGlsl(peel, misc, x);
  return 1.0 - (1.0 - misc.x) * ${f(s.consistencyLump)} * (0.5 - 0.5 * cos(along * ${f(s.lumpFreq)}));
}

float waveBrokenGlsl(vec4 peel, vec4 misc, float x, float t) {
  float frontAlong = waveFrontAlongGlsl(peel, misc, t);
  float along = waveAlongGlsl(peel, misc, x);
  float behindFront = frontAlong - along;
  float breakAge = t - misc.y;
  float brokenGate = smoothstepGlsl(0.0, ${f(s.brokenRise)}, breakAge);
  float closeout = 1.0 - smoothstepGlsl(${f(s.closeoutPeelLo)}, ${f(s.closeoutPeelHi)}, peel.y);
  float edge = ${f(s.edgeBase)} + ${f(s.edgeCloseout)} * closeout;
  return smoothstepGlsl(-edge, edge, behindFront) * brokenGate;
}

float wavePassTimeGlsl(vec4 peel, vec4 misc, float x) {
  float along = waveAlongGlsl(peel, misc, x);
  float peelSpeed = max(peel.z, 0.05);
  return misc.y + max(along, 0.0) / peelSpeed;
}

float waveFoamAgeGlsl(vec4 peel, vec4 misc, float x, float t) {
  return max(0.0, t - wavePassTimeGlsl(peel, misc, x));
}

float waveCrestGlsl(vec4 core, vec4 peel, vec4 misc, float cap, vec2 p, float t) {
  float c = waveSpeedGlsl(core.z);
  float wavelength = c * core.z;
  float crestZ = c * (t - core.x);
  float d = p.y - crestZ;
  if (abs(d) >= wavelength * ${f(s.truncRatio)}) return 0.0;
  float visibility = waveVisibilityGlsl(core, peel, misc, crestZ) * waveTruncGlsl(d, wavelength) * cap;
  float formStart = misc.y - ${f(L.formLead)};
  float lifeStart = formStart - ${f(L.approachLead)};
  float breakEnd = misc.y + max(peel.w, 1.0) / max(peel.z, 0.05);
  float closeEnd = breakEnd + ${f(L.closeDuration)};
  float endTime = closeEnd + ${f(L.dissipateDuration)};
  if (t < lifeStart || t > endTime) return 0.0;
  float envelope = waveEnvelopeGlsl(peel, misc, p.x);
  float widthFace = max(wavelength * ${f(s.faceRatio)}, ${f(s.faceMin)}) / (${f(s.steepBase)} + ${f(s.steepGain)} * core.w);
  float peelSpeed = max(peel.z, 0.05);
  float along = misc.z * (p.x - peel.x);
  float frontAlong = clamp(peelSpeed * (t - misc.y), 0.0, peel.w);
  float behindFront = frontAlong - along;
  float broken = waveBrokenGlsl(peel, misc, p.x, t);
  float closingFade = 1.0 - smoothstepGlsl(breakEnd, closeEnd, t);
  float dissipate = 1.0 - smoothstepGlsl(closeEnd, endTime, t);
  float lifeHeight = ${f(s.approachHeight)} * smoothstepGlsl(lifeStart, formStart, t) + ${f(s.formingHeight)} * smoothstepGlsl(formStart, misc.y, t);
  float breakAge = t - misc.y;
  float breakIn = smoothstepGlsl(0.0, 1.5, breakAge);
  // Crest lip line: thin band on the crest, kept faintly alive over the fresh
  // whitewater just behind the front (breaking lace) and concentrated toward
  // the actively breaking front. Mirrors sampleWave() in wave.ts.
  float crestBase = exp(-(d * d) / (widthFace * widthFace * ${f(s.crestWidthFactor)})) * envelope;
  float crestBehind = 1.0 - ${f(s.crestBehindFade)} * broken;
  float frontBoost = 1.0 + ${f(s.crestFrontBoost)} * breakIn * (1.0 - smoothstepGlsl(0.0, ${f(s.crestFrontSpan)}, abs(behindFront)));
  float crestLip = crestBase * crestBehind * frontBoost * closingFade * smoothstepGlsl(0.0, ${f(s.crestRise)}, breakAge) * lifeHeight;
  // Seaward spray tail blown off the pitching lip: gated to the breaking
  // section (full within sprayNear of the front, starting sprayAhead out,
  // gone sprayBehind behind it).
  float spraySteep = ${f(0.45)} + ${f(0.55)} * core.w;
  float sprayGate = smoothstepGlsl(-${f(s.sprayAhead)}, -${f(s.sprayNear)}, behindFront) * (1.0 - smoothstepGlsl(${f(s.sprayBehind0)}, ${f(s.sprayBehind)}, behindFront));
  float sprayDz = d - ${f(s.sprayZ)};
  float crestSpray = ${f(s.sprayHeight)} * spraySteep * breakIn * closingFade * dissipate * envelope * waveLumpGlsl(peel, misc, p.x) * lifeHeight * sprayGate * exp(-(sprayDz * sprayDz) / (${f(s.sprayWidth * s.sprayWidth)}));
  return clamp((crestLip + crestSpray) * visibility, 0.0, 1.0);
}

// Returns vec4(height, steepness, foam, face) for one wave, matching sampleWave().
vec4 sampleWaveGlsl(vec4 core, vec4 peel, vec4 misc, float cap, vec2 p, float t) {
  float c = waveSpeedGlsl(core.z);
  float wavelength = c * core.z;
  float crestZ = c * (t - core.x);
  float d = p.y - crestZ;
  if (abs(d) >= wavelength * ${f(s.truncRatio)}) return vec4(0.0);
  float visibility = waveVisibilityGlsl(core, peel, misc, crestZ) * waveTruncGlsl(d, wavelength) * cap;
  float formStart = misc.y - ${f(L.formLead)};
  float lifeStart = formStart - ${f(L.approachLead)};
  float breakEnd = misc.y + max(peel.w, 1.0) / max(peel.z, 0.05);
  float closeEnd = breakEnd + ${f(L.closeDuration)};
  float endTime = closeEnd + ${f(L.dissipateDuration)};
  if (t < lifeStart || t > endTime) return vec4(0.0);
  float peelSpeed = max(peel.z, 0.05);
  float frontAlong = clamp(peelSpeed * (t - misc.y), 0.0, peel.w);
  float along = misc.z * (p.x - peel.x);
  float behindFront = frontAlong - along;
  float envelope = waveEnvelopeGlsl(peel, misc, p.x);
  float lump = waveLumpGlsl(peel, misc, p.x);
  float breakAge = t - misc.y;
  float brokenGate = smoothstepGlsl(0.0, ${f(s.brokenRise)}, breakAge);
  float closeout = 1.0 - smoothstepGlsl(${f(s.closeoutPeelLo)}, ${f(s.closeoutPeelHi)}, peel.y);
  float edge = ${f(s.edgeBase)} + ${f(s.edgeCloseout)} * closeout;
  float broken = smoothstepGlsl(-edge, edge, behindFront) * brokenGate;
  float unbroken = 1.0 - broken;
  float closingFade = 1.0 - smoothstepGlsl(breakEnd, closeEnd, t);
  float dissipate = 1.0 - smoothstepGlsl(closeEnd, endTime, t);
  float lifeHeight = ${f(s.approachHeight)} * smoothstepGlsl(lifeStart, formStart, t) + ${f(s.formingHeight)} * smoothstepGlsl(formStart, misc.y, t);
  float shoal = ${f(s.shoalBase)} + ${f(s.shoalGain)} * smoothstepGlsl(core.x - ${f(s.shoalStart)}, core.x - ${f(s.shoalEnd)}, t);
  float widthFace = max(wavelength * ${f(s.faceRatio)}, ${f(s.faceMin)}) / (${f(s.steepBase)} + ${f(s.steepGain)} * core.w);
  float widthBack = max(wavelength * ${f(s.backRatio)}, ${f(s.backMin)});
  // Curling wall: shoreward face is a power-law profile (steeper upper face
  // under the lip, easing into the trough); the seaward back stays a rounded
  // rolling swell. Mirrors sampleWave() in wave.ts.
  float profile = d > 0.0 ? exp(-pow(d / widthFace, ${f(s.faceCurlPow)})) : exp(-(d * d) / (widthBack * widthBack));
  float profileSwell = exp(-(d * d) / (widthBack * widthBack));
  float rowMod = ${f(s.swellRowFloor)} + (1.0 - ${f(s.swellRowFloor)}) * 0.5 * (1.0 + cos(${f(2 * Math.PI)} * along / wavelength));
  float swell = core.y * ${f(s.heightScale)} * ${f(s.swellShare)} * shoal * profileSwell * rowMod * lump * lifeHeight * dissipate;
  float faceBand = smoothstepGlsl(${f(s.faceStart)}, ${f(s.faceFull)}, d) * (1.0 - smoothstepGlsl(widthFace * ${f(s.faceBandStart)}, widthFace * ${f(s.faceBandEnd)}, d));
  float faceBack = 1.0 - ${f(s.faceBackDecay)} * smoothstepGlsl(0.0, ${f(s.shoulderBack)}, -along);
  float approachGate = ${f(s.faceApproachLo)} + ${f(s.faceApproachGain)} * smoothstepGlsl(${f(s.faceApproachStart)}, ${f(s.faceApproachEnd)}, -crestZ);
  float lifeRise = smoothstepGlsl(lifeStart, formStart, t);
  float face = clamp(faceBand * envelope * unbroken * faceBack * approachGate * closingFade * lifeRise, 0.0, 1.0);
  float steepBand = exp(-(d * d) / (widthFace * widthFace * ${f(s.steepBandWidth)}));
  float steepness = clamp(steepBand * envelope * unbroken * faceBack * (${f(s.steepFloor)} + ${f(s.steepRange)} * core.w) * (${f(s.steepLifeBase)} + ${f(s.steepLifeGain)} * smoothstepGlsl(formStart, misc.y, t)) * closingFade * lifeRise, 0.0, 1.0);
  float passTime = misc.y + max(along, 0.0) / peelSpeed;
  float foamAge = max(0.0, t - passTime);
  float foamHalfWidth = max(${f(s.foamWidthMin)}, wavelength * ${f(s.foamWidthRatio)});
  float foamDz = d - ${f(s.foamCenter)};
  float shoreWidth = foamHalfWidth * (d > ${f(s.foamCenter)} ? ${f(s.foamCascadeRatio)} : ${f(s.foamBackRatio)});
  float dzGate = exp(-(foamDz * foamDz) / (shoreWidth * shoreWidth));
  float foamFade = 1.0 - smoothstepGlsl(${f(s.foamVeilAge)}, ${f(s.foamVeilAge)} * ${f(s.foamFadeSpan)}, foamAge);
  float foam = clamp(broken * envelope * dzGate * foamFade * dissipate, 0.0, 1.0);
  float spent = smoothstepGlsl(0.0, 1.0, foamAge / ${f(s.foamVeilAge)});
  float heightFactor = unbroken * closingFade + broken * (1.0 - ${f(s.spentCollapseBase)} - ${f(s.spentCollapseGain)} * spent) * dissipate;
  float base = core.y * ${f(s.heightScale)} * shoal * profile * envelope * lump * lifeHeight * heightFactor;
  float billowWidth = foamHalfWidth * ${f(s.billowWidthRatio)};
  float billowDz = (d - ${f(s.foamCenter)}) / billowWidth;
  float billow = ${f(s.billowHeight)} * broken * envelope * exp(-foamAge / ${f(s.billowDecay)}) * exp(-(billowDz * billowDz)) * dissipate * lifeHeight;
  // Pitching-lip curl: bump just shoreward of the crest line, live only where
  // the wave is actively pitching at the breaking front. Mirrors sampleWave().
  float lipSteep = ${f(s.lipSteepFloor)} + ${f(s.lipSteepGain)} * core.w;
  float lipGate = smoothstepGlsl(-${f(s.lipGateAhead)}, -${f(s.lipGateNear)}, behindFront) * (1.0 - smoothstepGlsl(${f(s.lipGateBackEdge)}, ${f(s.lipGateBack)}, behindFront));
  float lipDz = d - ${f(s.lipCurlZ)};
  float curl = core.y * ${f(s.heightScale)} * ${f(s.lipCurlHeight)} * lipSteep * brokenGate * closingFade * dissipate * envelope * lump * lifeHeight * lipGate * exp(-(lipDz * lipDz) / (${f(s.lipCurlWidth * s.lipCurlWidth)}));
  float height = base + billow + swell + curl;
  return vec4(height * visibility, steepness * visibility, foam * visibility, face * visibility);
}

// Returns vec4(foamAge, behindFront, envelope, crest) for foam lifecycle gating.
vec4 waveInfoGlsl(vec4 core, vec4 peel, vec4 misc, float cap, vec2 p, float t) {
  float c = waveSpeedGlsl(core.z);
  float wavelength = c * core.z;
  float crestZ = c * (t - core.x);
  float d = p.y - crestZ;
  if (abs(d) >= wavelength * ${f(s.truncRatio)}) return vec4(0.0);
  float formStart = misc.y - ${f(L.formLead)};
  float lifeStart = formStart - ${f(L.approachLead)};
  float breakEnd = misc.y + max(peel.w, 1.0) / max(peel.z, 0.05);
  float closeEnd = breakEnd + ${f(L.closeDuration)};
  float endTime = closeEnd + ${f(L.dissipateDuration)};
  if (t < lifeStart || t > endTime) return vec4(0.0);
  float envelope = waveEnvelopeGlsl(peel, misc, p.x);
  float peelSpeed = max(peel.z, 0.05);
  float along = waveAlongGlsl(peel, misc, p.x);
  float frontAlong = clamp(peelSpeed * (t - misc.y), 0.0, peel.w);
  float behindFront = frontAlong - along;
  float passTime = misc.y + max(along, 0.0) / peelSpeed;
  float foamAge = max(0.0, t - passTime);
  float crest = waveCrestGlsl(core, peel, misc, cap, p, t);
  return vec4(foamAge, behindFront, envelope, crest);
}

vec4 sampleFieldGlsl(vec2 p, float t) {
  vec4 acc = vec4(0.0);
  for (int i = 0; i < ${MAX_WAVES}; i++) {
    if (i >= uWaveCount) break;
    vec4 sw = sampleWaveGlsl(uWaveCore[i], uWavePeel[i], uWaveMisc[i], uWaveCap[i], p, t);
    acc.x += sw.x;
    acc.y = max(acc.y, sw.y);
    acc.z = max(acc.z, sw.z);
    acc.w = max(acc.w, sw.w);
  }
  return acc;
}

// Returns vec4(foam, foamAge, behindFront, crestMax) matching WaveField.sample().
vec4 sampleFieldInfoGlsl(vec2 p, float t) {
  vec4 best = vec4(0.0);
  for (int i = 0; i < ${MAX_WAVES}; i++) {
    if (i >= uWaveCount) break;
    vec4 sw = sampleWaveGlsl(uWaveCore[i], uWavePeel[i], uWaveMisc[i], uWaveCap[i], p, t);
    vec4 inf = waveInfoGlsl(uWaveCore[i], uWavePeel[i], uWaveMisc[i], uWaveCap[i], p, t);
    if (sw.z > best.x) {
      best.x = sw.z;
      best.y = inf.x;
      best.z = inf.y;
    }
    best.w = max(best.w, inf.w);
  }
  return best;
}
`;
}

/**
 * Ride-feedback foam layer, injected into the sea fragment shader AFTER the
 * noise2() helper (it reuses the same broken-foam noise so the wake and
 * spray read as torn water, never painted stripes). Pure generator: no scene
 * state, safe to snapshot in tests.
 *
 * Uniforms (owned by scene.ts):
 * - uBoardSpeed: smoothed board speed in m/s.
 * - uBoardTurn:  smoothed signed turn rate, -1..1 (+ = turning right).
 * - uRideBurst:  x = one-shot catch-burst envelope 0..1 (decays ~1.1 s),
 *                y = seconds since the burst fired,
 *                z = standing gate 0..1 (kills everything when not up).
 *
 * The feedback lives in the board frame so it moves rigidly with the board
 * and never fights the wave's own whitewater: a low wake trail streaming
 * behind the tail, two thin rail-spray streaks (the inside rail of a turn
 * throws harder), and one ragged expanding ring in the moment the pop-up
 * lands. All amounts stay modest: the goal is "the catch clearly worked",
 * not an arcade jet wash.
 */
export function rideFeedbackGlsl(): string {
  return /* glsl */ `
uniform float uBoardSpeed;
uniform float uBoardTurn;
uniform vec4 uRideBurst;

// bLocal: x lateral (rails near |x| ~ 0.28), y along the heading
// (- = toward the nose, + = behind the tail). Returns foam 0..~0.8.
float boardRideFoam(vec2 bLocal, float t) {
  float burst = uRideBurst.x;
  float burstAge = uRideBurst.y;
  float gate = uRideBurst.z;
  if (gate < 0.004) return 0.0;
  float spd = clamp(uBoardSpeed / 6.0, 0.0, 1.0);
  if (spd < 0.02 && burst < 0.004) return 0.0;

  // Wake trail behind the tail: a slowly widening V of froth streaming
  // tailward with the board speed, torn apart by the sea noise.
  float wy = bLocal.y - 1.02;
  float wLen = 1.4 + 6.0 * spd;
  float wakeGate = smoothstepGlsl(-0.18, 0.30, wy) * (1.0 - smoothstepGlsl(wLen * 0.45, wLen, wy));
  float wakeHalfW = 0.12 + 0.10 * spd + max(wy, 0.0) * 0.06;
  float wakeLat = bLocal.x * (1.0 + max(wy, 0.0) * 0.05);
  float wakeCore = 1.0 - smoothstepGlsl(wakeHalfW * 0.45, wakeHalfW, abs(wakeLat));
  float flow = t * (0.6 + 2.1 * spd);
  float wakeN = noise2(vec2(wakeLat * 3.2, wy * 0.55 - flow)) * 0.58 +
    noise2(vec2(wakeLat * 6.6 + 4.1, wy * 1.35 - flow * 1.6)) * 0.42;
  float wake = wakeGate * wakeCore * smoothstepGlsl(0.30, 0.56, wakeN + 0.16 * wakeCore);
  wake *= (0.12 + 0.34 * spd) * (0.55 + 0.45 * gate) + 0.35 * burst * exp(-burstAge * 1.4);

  // Rail spray: thin torn streaks just outside each rail line, live along
  // the standing patch of the board. The inside rail of a turn throws
  // harder; the catch burst lights both rails for a moment.
  float railX = max(abs(bLocal.x) - 0.32, 0.0);
  float railBand = exp(-railX * railX * 60.0);
  float alongGate = smoothstepGlsl(-0.80, -0.25, bLocal.y) * (1.0 - smoothstepGlsl(0.45, 1.30, bLocal.y));
  float sideSign = bLocal.x >= 0.0 ? 1.0 : -1.0;
  float insideRail = 0.45 + 0.55 * clamp(sideSign * uBoardTurn, 0.0, 1.0);
  float sprayN = noise2(vec2(bLocal.x * 9.5 + t * 2.3, bLocal.y * 2.7 - t * 3.5)) * 0.55 +
    noise2(vec2(bLocal.x * 19.0 - t * 3.1, bLocal.y * 5.4 + t * 2.1)) * 0.45;
  float spray = railBand * alongGate * smoothstepGlsl(0.52, 0.72, sprayN + 0.10 * spd);
  spray *= (0.08 + 0.26 * spd) * insideRail + 0.45 * burst * exp(-burstAge * 2.2);

  // Catch burst: one ragged ring of foam thrown out around the whole board
  // in the ~1.5 s after the pop-up lands, expanding as it fades.
  float br = length(vec2(bLocal.x * 1.55, max(bLocal.y + 0.25, 0.0)));
  float ringR = 0.55 + burstAge * 2.1;
  float ringQ = (br - ringR) / (0.34 + burstAge * 0.6);
  float ringBand = exp(-ringQ * ringQ);
  float ringN = noise2(bLocal * 4.6 + vec2(t * 0.8, -t * 1.2)) * 0.6 +
    noise2(bLocal * 9.8 - vec2(t * 1.3, t * 0.9)) * 0.4;
  float ring = ringBand * smoothstepGlsl(0.38, 0.58, ringN) * burst * (1.0 - smoothstepGlsl(0.75, 1.8, burstAge)) * 0.4;

  return clamp((wake + spray + ring) * gate, 0.0, 0.62);
}
`;
}

/** GLSL mirror of seaHeight() generated from SEA_HEAVE_TERMS. */
export function seaHeightGlsl(): string {
  const lines = SEA_HEAVE_TERMS.map((term) => {
    const phase = term.phase === 0 ? "" : ` + ${f(term.phase)}`;
    return `  y += ${f(term.amp)} * sin(${f(term.kx)} * p.x + ${f(term.kz)} * p.y - ${f(term.omega)} * t${phase});`;
  });
  const advectedLines = SEA_HEAVE_TERMS.map((term) => {
    const phase = term.phase === 0 ? "" : ` + ${f(term.phase)}`;
    return `  y += ${f(term.amp)} * sin(${f(term.kx)} * q.x + ${f(term.kz)} * q.y - ${f(term.omega)} * t${phase});`;
  });
  const chopLines = WIND_CHOP.waves.map((wave) => {
    const ca = Math.cos(wave.angle);
    const sa = Math.sin(wave.angle);
    const k = (2 * Math.PI) / wave.wavelength;
    const speed = Math.sqrt(9.81 / k);
    return `    float ca = ${ca.toFixed(6)};
    float sa = ${sa.toFixed(6)};
    vec2 rd = vec2(dir.x * ca - dir.y * sa, dir.x * sa + dir.y * ca);
    y += amp * ${wave.share.toFixed(4)} * sin(${k.toFixed(5)} * (dot(rd, q) - ${speed.toFixed(5)} * t) + ${wave.phase.toFixed(4)});`;
  });
  return /* glsl */ `
uniform vec2 uSeaDrift;
uniform vec2 uWind;

float baseHeight(vec2 p, float t) {
  float y = 0.0;
${lines.join("\n")}
  return y;
}
float seaHeightGlsl(vec2 p, float t) {
  return baseHeight(p, t);
}
float windChopAmplitudeGlsl(vec2 wind) {
  float eff = max(0.0, length(wind) - ${WIND_CHOP.threshold.toFixed(2)});
  return min(${WIND_CHOP.max.toFixed(2)}, ${WIND_CHOP.coeff.toFixed(4)} * eff * sqrt(eff));
}
float seaSurfaceHeightGlsl(vec2 p, float t) {
  vec2 q = vec2(p.x - uSeaDrift.x, p.y - uSeaDrift.y);
  float y = 0.0;
${advectedLines.join("\n")}
  float amp = windChopAmplitudeGlsl(uWind);
  if (amp > 0.0) {
    float speed = length(uWind);
    float inv = speed > 0.00001 ? 1.0 / speed : 0.0;
    vec2 dir = vec2(uWind.x * inv, speed > 0.00001 ? uWind.y * inv : 1.0);
${chopLines.map((line) => `  {\n${line}\n  }`).join("\n")}
  }
  return y;
}
`;
}

/**
 * Display-only sea GLSL (parity-exempt, see the file header). Injected into
 * the sea fragment shader only; every input arrives as a function parameter
 * so this compiles standalone in test/glsl-eval.mjs and never references
 * scene uniforms.
 */
export function seaDisplayGlsl(): string {
  return /* glsl */ `
float iwHash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float iwNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(iwHash21(i), iwHash21(i + vec2(1.0, 0.0)), f.x),
             mix(iwHash21(i + vec2(0.0, 1.0)), iwHash21(i + vec2(1.0)), f.x), f.y);
}

// Foam patch texture (display-only): gentle large-scale tonal variation in
// the older whitewater interior. The previous gate carved full dark-water
// gaps that read as black holes / disconnected patchwork on the wave face;
// this version keeps the foam one connected graceful sheet: the patch field
// only modulates opacity softly (the floor stays above ~0.45) and the effect
// ramps in slowly with age and distance behind the front, while the fresh
// peel-front band stays untouched. Returns a 0..1 multiplier for the
// blanket term.
float iwFoamPatchGate(vec2 wc, float foamBehind, float ageT, float clump, float lodHi, float t) {
  vec2 pp = vec2((wc.x + 1.3) * 0.34, (wc.y - t * 0.10) * 0.26);
  // NB: named patchField, not "patch" - reserved word in GLSL ES 3.00.
  float patchField = iwNoise2(pp) * 0.55
    + iwNoise2(pp * vec2(2.7, 2.3) + vec2(4.1, 8.3)) * 0.30 * lodHi
    + iwNoise2(pp * vec2(0.42, 0.38) + vec2(9.7, 2.2)) * 0.15;
  // Wide soft ramp: no hard cell edges, just broad light/dark drifts.
  float gate = smoothstep(0.26, 0.62, patchField + (clump - 0.5) * 0.10);
  // Remap so the deepest patch trough keeps nearly half the foam: tonal
  // variation, never a black hole.
  gate = 0.45 + 0.55 * gate;
  // Fresh front (foamBehind near 0) keeps full coverage; the modulation
  // grows slowly with distance behind the peel front and with foam age,
  // capped well below the old carve-out strength.
  float interior = smoothstep(0.25, 1.9, foamBehind) * (0.35 + 0.65 * ageT);
  return mix(1.0, gate, interior * 0.62);
}
`;
}
