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
  REEF,
  DEFAULT_REEF_PARAMS,
  GRAVITY,
  REEF_CONTOUR_SLOPE,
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
  /** breakDepth, breakStart, peelDir, coreWidth */
  misc: Float32Array;
  /** cap-cull fade weight per wave (1 = full contribution) */
  cap: Float32Array;
  count: number;
}

/** Pack active waves into the GPU uniform layout. Pure, shared by scene + tests. */
export function packWaves(waves: readonly Wave[]): PackedWaves {
  return packWavesInto(waves, {
    core: new Float32Array(MAX_WAVES * 4),
    peel: new Float32Array(MAX_WAVES * 4),
    misc: new Float32Array(MAX_WAVES * 4),
    cap: new Float32Array(MAX_WAVES).fill(1),
    count: 0,
  });
}

/** Preallocated scratch for packWavesInto (scene keeps one, refilled per frame). */
export interface PackWavesScratch {
  core: Float32Array;
  peel: Float32Array;
  misc: Float32Array;
  cap: Float32Array;
  count: number;
}

export function packWavesScratch(): PackWavesScratch {
  return {
    core: new Float32Array(MAX_WAVES * 4),
    peel: new Float32Array(MAX_WAVES * 4),
    misc: new Float32Array(MAX_WAVES * 4),
    cap: new Float32Array(MAX_WAVES).fill(1),
    count: 0,
  };
}

/** Same packing as packWaves, written into a reusable scratch (no per-frame allocations). */
export function packWavesInto(waves: readonly Wave[], out: PackWavesScratch): PackWavesScratch {
  out.cap.fill(1);
  const count = Math.min(waves.length, MAX_WAVES);
  for (let i = 0; i < count; i++) {
    const w = waves[i]!;
    const o = i * 4;
    out.core[o] = w.arrival;
    out.core[o + 1] = w.height;
    out.core[o + 2] = w.period;
    out.core[o + 3] = w.steepness;
    out.peel[o] = w.peakX;
    out.peel[o + 1] = w.peelAngle;
    out.peel[o + 2] = w.peelSpeed;
    out.peel[o + 3] = w.shoulderLength;
    // The wave's ACTUAL break depth (the local reef depth where this wave
    // breaks). The GPU needs it for the same face-onset normalisation the
    // CPU uses (sampleWave in wave.ts): a wave that breaks over the shallow
    // reef crest breaks in less water than the McCowan depth of its own
    // offshore height, so the two normalisations differ. misc.x used to
    // carry `consistency`, which the new wave model no longer reads.
    out.misc[o] = w.breakDepth;
    out.misc[o + 1] = w.breakStart;
    out.misc[o + 2] = w.peelDir;
    // Rideable width core: the along-strip hold before the wall envelope
    // eases into the shoulder tail (mirrors coreTaperAt in wave.ts).
    out.misc[o + 3] = w.coreWidth;
    out.cap[i] = w.capFade ?? 1;
  }
  out.count = count;
  return out;
}

export function waveFieldGlsl(): string {
  const s = WAVE_SHAPE;
  const r = REEF;
  const L = LIFECYCLE;
  const d0 = Math.max(r.deepDepth, 1e-6);
  const faceRun = Math.max(r.faceRun, 1e-6);
  const toeZ = r.crestZ - faceRun;
  const lagoonRun = Math.max(r.lagoonRun, 1e-6);
  const n = DEFAULT_REEF_PARAMS.shoalingExponent;
  const gamma = DEFAULT_REEF_PARAMS.breakRatio;
  return /* glsl */ `
uniform vec4 uWaveCore[${MAX_WAVES}]; // arrival, height H0, period, steepness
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

float smootherstepGlsl(float a, float b, float x) {
  float t = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * t * (t * (6.0 * t - 15.0) + 10.0);
}

// C-infinity depth limit H -> gamma*d as q = H_s/(gamma*d) reaches 1.
float smoothPositiveGlsl(float x, float w) {
  return 0.5 * (x + sqrt(x * x + w * w));
}

float depthLimitedHeightGlsl(float hShoal, float hLimit) {
  float q = hShoal / max(hLimit, 0.000001);
  return hLimit * q / pow(1.0 + pow(q, ${f(s.depthLimitSharpness)}), ${f(1 / s.depthLimitSharpness)});
}

// Depth-limited crest height H_b at the wave's own breaking contour
// (mirrors breakingHeight() in wave.ts).
float waveBreakingHeightGlsl(vec4 core) {
  float db = pow(core.y * pow(${f(d0)}, ${f(n)}) / ${f(gamma)}, ${f(1 / (1 + n))});
  float ksBreak = pow(${f(d0)} / min(db, ${f(d0)}), ${f(n)});
  return depthLimitedHeightGlsl(core.y * ksBreak, ${f(gamma)} * db);
}

// Roller front thickness from the depth-limited crest height and wavelength.
float waveRollerWidthGlsl(vec4 core, vec4 state) {
  float depth = state.x;
  float ks = pow(${f(d0)} / min(depth, ${f(d0)}), ${f(n)});
  return clamp(${f(s.rollerWidthRatio)} * depthLimitedHeightGlsl(core.y * ks, waveBreakingHeightGlsl(core)) +
    ${f(s.rollerWavelengthRatio)} * waveSpeedGlsl(core.z) * core.z,
    ${f(s.rollerWidthMin)}, ${f(s.rollerWidthMax)});
}

// Fixed world reef bathymetry (metres), mirroring reefDepthAt() in wave.ts.
float localCrestDepthGlsl(float x) {
  float dx = (x - ${f(r.peakX)}) / ${f(Math.max(Math.abs(r.width), 1e-6))};
  return min(${f(d0)}, max(0.0, ${f(Math.max(0, r.crestDepth))}) + ${f(Math.max(0, r.flankRise))} * dx * dx);
}
float reefDepthGlsl(float x, float z) {
  float crest = localCrestDepthGlsl(x);
  if (z <= ${f(toeZ)}) return ${f(d0)};
  if (z <= ${f(r.crestZ)}) {
    float t = clamp((z - ${f(toeZ)}) / ${f(faceRun)}, 0.0, 1.0);
    return ${f(d0)} + (crest - ${f(d0)}) * (0.15 * t * t * (3.0 - 2.0 * t) + 0.85 * t);
  }
  float t = clamp((z - ${f(r.crestZ)}) / ${f(lagoonRun)}, 0.0, 1.0);
  return crest + (${f(r.lagoonDepth)} - crest) * t * t * (3.0 - 2.0 * t);
}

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
float waveTruncGlsl(float d, float wavelength) {
  float hi = wavelength * ${f(s.truncRatio)};
  float dAbs = abs(d);
  if (dAbs >= hi) return 0.0;
  return 1.0 - smoothstepGlsl(wavelength * ${f(s.truncFadeRatio)}, hi, dAbs);
}

// Physical state of one wave at (x,z,t): (depth, ratio, foamAge, behindFront).
// Mirrors the derived state at the top of sampleWave() in wave.ts.
vec4 waveStateGlsl(vec4 core, vec4 peel, vec4 misc, vec2 p, float t) {
  float c = waveSpeedGlsl(core.z);
  float crestZ = c * (t - core.x);
  float along = misc.z * (p.x - peel.x);
  float peelSpeed = max(peel.z, 0.05);
  float tanAlpha = tan(clamp(peel.y, 1.0, 89.0) * 0.017453292519943295);
  float depth = reefDepthGlsl(p.x, min(crestZ - along * (tanAlpha - ${f(REEF_CONTOUR_SLOPE)}), ${f(r.crestZ)}));
  float ks = pow(${f(d0)} / min(depth, ${f(d0)}), ${f(n)});
  float ratio = core.y * ks / max(${f(gamma)} * depth, 0.000001);
  float frontAlong = clamp(peelSpeed * (t - misc.y), 0.0, peel.w);
  float behindFront = frontAlong - along;
  float rollerWidth = waveRollerWidthGlsl(core, vec4(depth, ratio, 0.0, behindFront));
  float alongAhead = smoothPositiveGlsl(along, rollerWidth);
  float rawFoamAge = (t - misc.y) - alongAhead / peelSpeed;
  float foamAge = smoothPositiveGlsl(rawFoamAge, rollerWidth / (2.0 * peelSpeed));
  return vec4(depth, ratio, foamAge, behindFront);
}

// (crest elevation H, broken fraction): Green's law + depth limit + bore decay.
vec2 waveCrestStateGlsl(vec4 core, vec4 peel, vec4 misc, vec4 state, float t) {
  float depth = state.x;
  float ratio = state.y;
  float foamAge = state.z;
  float behindFront = state.w;
  float ks = pow(${f(d0)} / min(depth, ${f(d0)}), ${f(n)});
  float hShoal = core.y * ks;
  float db = pow(core.y * pow(${f(d0)}, ${f(n)}) / ${f(gamma)}, ${f(1 / (1 + n))});
  float boreTau = max(0.25, ${f(s.boreDissipationPeriods)} * core.z * depth / max(db, 0.000001));
  float rollerWidth = waveRollerWidthGlsl(core, state);
  float brokenGate = smoothstepGlsl(0.0, ${f(s.brokenRise)}, t - misc.y);
  float broken = smootherstepGlsl(-rollerWidth, rollerWidth, behindFront) * brokenGate;
  float boreDecay = 1.0 - broken * (1.0 - 1.0 / (1.0 + foamAge / boreTau));
  float H = ${f(s.heightScale)} * depthLimitedHeightGlsl(hShoal, waveBreakingHeightGlsl(core)) * boreDecay;
  return vec2(H, broken);
}

// Temporal lifecycle bounds derived once and shared by every sampler.
float waveLifeStartGlsl(vec4 misc) {
  return misc.y - ${f(L.formLead + L.approachLead)};
}
float waveEndTimeGlsl(vec4 peel, vec4 misc) {
  return misc.y + max(peel.w, 1.0) / max(peel.z, 0.05) + ${f(L.closeDuration + L.dissipateDuration)};
}

// (lifeHeight, closingFade, dissipate, lifeRise): temporal lifecycle ramps.
vec4 waveLifeGlsl(vec4 core, vec4 peel, vec4 misc, float t) {
  float formStart = misc.y - ${f(L.formLead)};
  float lifeStart = waveLifeStartGlsl(misc);
  float breakEnd = misc.y + max(peel.w, 1.0) / max(peel.z, 0.05);
  float closeEnd = breakEnd + ${f(L.closeDuration)};
  float endTime = waveEndTimeGlsl(peel, misc);
  float lifeHeight = ${f(s.approachHeight)} * smoothstepGlsl(lifeStart, formStart, t) +
    ${f(s.formingHeight)} * smoothstepGlsl(formStart, misc.y, t);
  return vec4(lifeHeight,
    1.0 - smoothstepGlsl(breakEnd, closeEnd, t),
    1.0 - smoothstepGlsl(closeEnd, endTime, t),
    smoothstepGlsl(lifeStart, formStart, t));
}

// Shared physical state of one wave, mirroring sampleWave() in wave.ts.
// Returns vec4(height, steepness, foam, face); crest/info come from the helpers.
vec4 sampleWaveGlsl(vec4 core, vec4 peel, vec4 misc, float cap, vec2 p, float t) {
  float c = waveSpeedGlsl(core.z);
  float wavelength = c * core.z;
  float crestZ = c * (t - core.x);
  float dz = p.y - crestZ;
  if (abs(dz) >= wavelength * ${f(s.truncRatio)}) return vec4(0.0);
  if (t < waveLifeStartGlsl(misc) || t > waveEndTimeGlsl(peel, misc)) return vec4(0.0);

  vec4 state = waveStateGlsl(core, peel, misc, p, t);
  vec2 crestState = waveCrestStateGlsl(core, peel, misc, state, t);
  vec4 life = waveLifeGlsl(core, peel, misc, t);
  float depth = state.x;
  float ratio = state.y;
  float foamAge = state.z;
  float behindFront = state.w;
  float H = crestState.x;
  float broken = crestState.y;
  float unbroken = 1.0 - broken;
  float lifeHeight = life.x;
  float closingFade = life.y;
  float dissipate = life.z;
  float lifeRise = life.w;
  float along = misc.z * (p.x - peel.x);
  float ks = pow(${f(d0)} / min(depth, ${f(d0)}), ${f(n)});
  float hShoal = core.y * ks;
  float heightFactor = closingFade * dissipate;

  float widthFace = max(wavelength * ${f(s.faceRatio)}, ${f(s.faceMin)}) /
    (${f(s.steepBase)} + ${f(s.steepGain)} * core.w);
  float widthBack = max(wavelength * ${f(s.backRatio)}, ${f(s.backMin)});
  float profile = dz > 0.0 ? exp(-pow(dz / widthFace, ${f(s.faceCurlPow)})) :
    exp(-(dz * dz) / (widthBack * widthBack));
  float profileSwell = exp(-(dz * dz) / (widthBack * widthBack));
  float foamHalfWidth = max(${f(s.foamWidthMin)}, wavelength * ${f(s.foamWidthRatio)});
  float foamDz = dz - ${f(s.foamCenter)};
  float shoreWidth = foamHalfWidth * (dz > ${f(s.foamCenter)} ? ${f(s.foamCascadeRatio)} : ${f(s.foamBackRatio)});
  float dzGate = exp(-(foamDz * foamDz) / (shoreWidth * shoreWidth));
  float foamFade = 1.0 - smoothstepGlsl(${f(s.foamVeilAge)}, ${f(s.foamVeilAge * s.foamFadeSpan)}, foamAge);

  float base = H * profile * lifeHeight * heightFactor;
  float billowWidth = foamHalfWidth * ${f(s.billowWidthRatio)};
  float billowDz = (dz - ${f(s.foamCenter)}) / billowWidth;
  float billow = ${f(s.billowRatio * s.heightScale)} * depthLimitedHeightGlsl(hShoal, waveBreakingHeightGlsl(core)) * broken *
    exp(-foamAge / ${f(s.billowDecay)}) * exp(-(billowDz * billowDz)) * dissipate * lifeHeight;
  float swell = ${f(s.heightScale)} * depthLimitedHeightGlsl(hShoal, waveBreakingHeightGlsl(core)) * ${f(s.swellShare)} *
    profileSwell * lifeHeight * dissipate;
  float lipSteep = ${f(s.lipSteepFloor)} + ${f(s.lipSteepGain)} * core.w;
  float lipDz = dz - ${f(s.lipCurlZ)};
  float curl = H * ${f(s.lipCurlHeight)} * lipSteep * closingFade * dissipate *
    lifeHeight *
    exp(-(lipDz * lipDz) / (${f(s.lipCurlWidth)} * ${f(s.lipCurlWidth)}));
  float height = base + billow + swell + curl;

  float faceBand = smoothstepGlsl(${f(s.faceStart)}, ${f(s.faceFull)}, dz) *
    (1.0 - smoothstepGlsl(widthFace * ${f(s.faceBandStart)}, widthFace * ${f(s.faceBandEnd)}, dz));
  float faceBack = 1.0 - ${f(s.faceBackDecay)} * smoothstepGlsl(0.0, ${f(r.width)}, -along);
  float approachGate = ${f(s.approachGateLo)} + ${f(s.approachGateGain)} *
    smoothstepGlsl(${f(s.approachGateStart)}, ${f(s.approachGateEnd)}, -crestZ);
  // Face onset is normalised by the wave's ACTUAL break depth (misc.x),
  // exactly like the CPU (sampleWave in wave.ts): the McCowan depth of the
  // wave's own offshore height is only the break depth when the wave breaks
  // on the reef face at that depth - a wave that breaks over the shallower
  // reef crest breaks in less water.
  float ksBreak = pow(${f(d0)} / min(misc.x, ${f(d0)}), ${f(n)});
  float shoalProgress = (ks - 1.0) / max(ksBreak - 1.0, 0.000001);
  float faceOnset = smootherstepGlsl(${f(s.faceOnsetStart)}, ${f(s.faceOnsetFull)}, shoalProgress);
  float face = clamp(faceBand * faceOnset * unbroken * faceBack *
    approachGate * closingFade * lifeRise, 0.0, 1.0);
  float steepBand = exp(-(dz * dz) / (widthFace * widthFace * ${f(s.steepBandWidth)}));
  float formStart = misc.y - ${f(L.formLead)};
  float steepness = clamp(steepBand * faceOnset * unbroken * faceBack *
    (${f(s.steepFloor)} + ${f(s.steepRange)} * core.w) *
    (${f(s.steepLifeBase)} + ${f(s.steepLifeGain)} * smoothstepGlsl(formStart, misc.y, t)) *
    closingFade * lifeRise, 0.0, 1.0);
  float foam = clamp(broken * dzGate * foamFade * dissipate, 0.0, 1.0);
  float visibility = waveVisibilityGlsl(core, peel, misc, crestZ) * waveTruncGlsl(dz, wavelength) * cap;
  return vec4(height * visibility, steepness * visibility, foam * visibility, face * visibility);
}

float waveCrestGlsl(vec4 core, vec4 peel, vec4 misc, float cap, vec2 p, float t) {
  float c = waveSpeedGlsl(core.z);
  float wavelength = c * core.z;
  float crestZ = c * (t - core.x);
  float dz = p.y - crestZ;
  if (abs(dz) >= wavelength * ${f(s.truncRatio)}) return 0.0;
  if (t < waveLifeStartGlsl(misc) || t > waveEndTimeGlsl(peel, misc)) return 0.0;
  vec4 state = waveStateGlsl(core, peel, misc, p, t);
  vec2 crestState = waveCrestStateGlsl(core, peel, misc, state, t);
  vec4 life = waveLifeGlsl(core, peel, misc, t);
  float behindFront = state.w;
  float breakAge = t - misc.y;
  float broken = crestState.y;
  float breakingProximity = clamp(state.y, 0.0, 1.0);
  float widthFace = max(wavelength * ${f(s.faceRatio)}, ${f(s.faceMin)}) /
    (${f(s.steepBase)} + ${f(s.steepGain)} * core.w);
  float crestBase = exp(-(dz * dz) / (widthFace * widthFace * ${f(s.crestWidthFactor)})) * breakingProximity;
  float crestBehind = 1.0 - ${f(s.crestBehindFade)} * broken;
  float frontBoost = 1.0 + ${f(s.crestFrontBoost)} * smoothstepGlsl(0.0, 1.5, breakAge) *
    (1.0 - smoothstepGlsl(0.0, ${f(s.crestFrontSpan)}, abs(behindFront)));
  float crestLip = crestBase * crestBehind * frontBoost * life.y *
    smoothstepGlsl(0.0, ${f(s.crestRise)}, breakAge) * life.x;
  float sprayGate = smoothstepGlsl(${f(-s.sprayAhead)}, ${f(-s.sprayNear)}, behindFront) *
    (1.0 - smoothstepGlsl(${f(s.sprayBehind0)}, ${f(s.sprayBehind)}, behindFront));
  float sprayDz = dz - ${f(s.sprayZ)};
  float crestSpray = ${f(s.sprayHeight)} * (0.45 + 0.55 * core.w) *
    smoothstepGlsl(0.0, 1.5, breakAge) * life.y * life.z * life.x *
    sprayGate * exp(-(sprayDz * sprayDz) / (${f(s.sprayWidth)} * ${f(s.sprayWidth)}));
  float crest = clamp(crestLip + crestSpray, 0.0, 1.0);
  return crest * waveVisibilityGlsl(core, peel, misc, crestZ) * waveTruncGlsl(dz, wavelength) * cap;
}

vec4 waveInfoGlsl(vec4 core, vec4 peel, vec4 misc, float cap, vec2 p, float t) {
  float c = waveSpeedGlsl(core.z);
  float crestZ = c * (t - core.x);
  float dz = p.y - crestZ;
  if (abs(dz) >= c * core.z * ${f(s.truncRatio)}) return vec4(0.0);
  if (t < waveLifeStartGlsl(misc) || t > waveEndTimeGlsl(peel, misc)) return vec4(0.0);
  vec4 state = waveStateGlsl(core, peel, misc, p, t);
  return vec4(state.z, state.w, state.y, waveCrestGlsl(core, peel, misc, cap, p, t));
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
  float ringN = noise2(vec2(bLocal.x * 4.6 + t * 0.8, bLocal.y * 4.6 - t * 1.2)) * 0.6 +
    noise2(vec2(bLocal.x * 9.8 - t * 1.3, bLocal.y * 9.8 - t * 0.9)) * 0.4;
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
// Component-wise scalar form parallel to hash21/noise2 in scene.ts so the
// display helpers evaluate directly in test/glsl-eval.mjs's JS subset. The
// per-component fract before the product differs from scene hash21, so the
// whitewater model uses iwSceneHash21/iwSceneNoise2 below for exact parity.
float iwHash21(vec2 p) {
  float qx = fract(p.x * 123.34);
  float qy = fract(p.y * 456.21);
  float d = qx * (qx + 45.32) + qy * (qy + 45.32);
  return fract(fract(qx + d) * fract(qy + d));
}

float iwNoise2(vec2 p) {
  float ux = floor(p.x);
  float uy = floor(p.y);
  float fx = fract(p.x);
  float fy = fract(p.y);
  fx = fx * fx * (3.0 - 2.0 * fx);
  fy = fy * fy * (3.0 - 2.0 * fy);
  vec2 i = vec2(ux, uy);
  return mix(mix(iwHash21(i), iwHash21(vec2(ux + 1.0, uy)), fx),
             mix(iwHash21(vec2(ux, uy + 1.0)), iwHash21(vec2(ux + 1.0, uy + 1.0)), fx), fy);
}

// Scalar mirror of the sea fragment's hash21/noise2 (src/scene.ts), used by
// the whitewater display model so the extracted GLSL reproduces the exact
// noise field the inline shader used. (iwHash21 above is the older
// component-wise variant used by the other display helpers; keep it as-is.)
float iwSceneHash21(vec2 p) {
  float qx = fract(p.x * 123.34);
  float qy = fract(p.y * 456.21);
  float d = qx * (qx + 45.32) + qy * (qy + 45.32);
  float px = qx + d;
  float py = qy + d;
  return fract(px * py);
}

float iwSceneNoise2(vec2 p) {
  float ux = floor(p.x);
  float uy = floor(p.y);
  float fx = fract(p.x);
  float fy = fract(p.y);
  fx = fx * fx * (3.0 - 2.0 * fx);
  fy = fy * fy * (3.0 - 2.0 * fy);
  return mix(mix(iwSceneHash21(vec2(ux, uy)), iwSceneHash21(vec2(ux + 1.0, uy)), fx),
             mix(iwSceneHash21(vec2(ux, uy + 1.0)), iwSceneHash21(vec2(ux + 1.0, uy + 1.0)), fx), fy);
}

// Whitewater display model (display-only, parity-exempt from wave physics):
// computes the whitewater alpha and shading inputs from the gameplay foam
// state (foamField, foamAge, foamBehind) and the foam texture frame. Shared by
// the sea fragment shader in src/scene.ts and the deterministic density probe
// (scripts/whitewater-density-probe.mjs, test/whitewater-density.test.mjs), so
// measured alpha / hole coverage is the exact rendered formula.
// Returns vec4(foamAlpha, openHole, litRaw, fleckMix).
vec4 iwWhitewaterAlpha(vec2 foamTex, float foamField, float foamAge, float foamBehind,
                        float pixelWorld, float time, float lowSunAmt, float proneAmt) {
  float lodHi = 1.0 - smoothstep(0.22, 0.55, pixelWorld * 3.4);
  float lodFle = 1.0 - smoothstep(0.22, 0.55, pixelWorld * 7.6);
  float fAlong = foamTex.x;
  float fD = foamTex.y;
  float ageT = smoothstep(0.35, 5.5, foamAge);
  float mpX = fAlong;
  float mpY = fD - time * 0.12;
  float nLow = iwSceneNoise2(vec2(mpX * 0.45 + 2.1, mpY * 0.34 + 0.7));
  float nMid = iwSceneNoise2(vec2(mpX * 1.35 - 1.3, mpY * 1.02 + 3.4));
  float nHi = iwSceneNoise2(vec2(mpX * 3.4 + 4.7, mpY * 2.7 - 2.2));
  float clump = nLow * 0.55 + nMid * 0.45;

  // Ragged, torn advancing front - coherent tongues instead of separate
  // shards. The broader ramp and low-frequency rag let the whitewater edge
  // fade in gradually; the old high-frequency 5.4 octave + 2.6 m noise
  // amplitude flipped whole pixels at the front and read as dirty slush.
  float frontRag = iwSceneNoise2(vec2(mpX * 0.42 + 3.1, mpY * 0.31 + 0.4)) * 0.58 +
    iwSceneNoise2(vec2(mpX * 1.15 + 1.4, mpY * 0.90 + 2.6)) * 0.32 +
    iwSceneNoise2(vec2(mpX * 2.70 - 2.1, mpY * 2.15)) * 0.10 * lodHi;
  float edgeGate = smoothstep(-0.55, 0.55, foamBehind + (frontRag - 0.5) * 1.5);
  // Fine lace/grain detail is attenuated toward the thin margin so the edge
  // stays a clean soft veil instead of granular grey-blue debris.
  float edgeCalm = smoothstep(0.03, 0.24, foamField);

  // Two-scale domain warp breaks blobby contours into organic torn flow.
  float wcX = fAlong + (nLow - 0.5) * 2.3 + (nMid - 0.5) * 0.95;
  float wcY = fD + (nLow - 0.5) * 1.35 + (nMid - 0.5) * 0.85;

  // Shoreward cascade tongues, stretched along the wave's travel direction.
  // The threshold is soft and the tongues keep a floor, so the whitewater
  // stays one connected body instead of breaking into camouflage patches.
  float tA = iwSceneNoise2(vec2(wcX * 0.44 + 1.7, wcY * 0.16 + time * 0.08));
  float tB = iwSceneNoise2(vec2(wcX * 1.05 - 2.3, wcY * 0.38 + time * 0.12));
  float tongue = 0.32 + 0.68 * smoothstep(0.16, 0.70,
    tA * 0.64 + tB * 0.36 + (clump - 0.5) * 0.14 + 0.06 * ageT);

  // Coarse breathing holes: warped Voronoi F1 with a jagged rim.
  float hpX = wcX * 0.36;
  float hpY = wcY * 0.28 - time * 0.05;
  float hcX = floor(hpX);
  float hcY = floor(hpY);
  float hlX = fract(hpX) - 0.5;
  float hlY = fract(hpY) - 0.5;
  float f1 = 8.0;
  for (int gy = -1; gy <= 1; gy++) {
    for (int gx = -1; gx <= 1; gx++) {
      float gfx = float(gx);
      float gfy = float(gy);
      float ox = iwSceneHash21(vec2(hcX + gfx, hcY + gfy));
      float oy = iwSceneHash21(vec2(hcX + gfx + 17.0, hcY + gfy + 31.0));
      float rx = gfx + ox - hlX;
      float ry = gfy + oy - hlY;
      f1 = min(f1, rx * rx + ry * ry);
    }
  }
  f1 = sqrt(f1);
  // Smaller open-water holes: dense whitewater body stays connected while
  // the lace still tears open (openHole > 0.5 kept <= 20% of samples).
  float holeR = mix(0.18, 0.33, ageT) * (0.75 + 0.45 * clump);
  float openHole = 1.0 - smoothstep(holeR * 0.62, holeR * 1.08,
    f1 + (nMid - 0.5) * 0.14 * edgeCalm + (nHi - 0.5) * 0.16 * lodHi * edgeCalm);

  // Fine lace web: warped F2-F1 filaments (~1 m cells) hold the foam
  // around the holes; slow scale modulation prevents a repeating net.
  float lpX0 = wcX * 1.15;
  float lpY0 = wcY * 0.92 - time * 0.16;
  float lpMod = 0.76 + 0.58 * iwSceneNoise2(vec2(lpX0 * 0.18 + 11.0, lpY0 * 0.18 + 5.0));
  float lpX = lpX0 * lpMod;
  float lpY = lpY0 * lpMod;
  float lcX = floor(lpX);
  float lcY = floor(lpY);
  float lfrX = fract(lpX) - 0.5;
  float lfrY = fract(lpY) - 0.5;
  float lf1 = 8.0;
  float lf2 = 8.0;
  for (int ly = -1; ly <= 1; ly++) {
    for (int lx = -1; lx <= 1; lx++) {
      float gfx = float(lx);
      float gfy = float(ly);
      float ox = iwSceneHash21(vec2(lcX + gfx, lcY + gfy));
      float oy = iwSceneHash21(vec2(lcX + gfx + 23.0, lcY + gfy + 41.0));
      float rx = gfx + ox - lfrX;
      float ry = gfy + oy - lfrY;
      float dd = rx * rx + ry * ry;
      if (dd < lf1) {
        lf2 = lf1;
        lf1 = dd;
      } else if (dd < lf2) {
        lf2 = dd;
      }
    }
  }
  lf1 = sqrt(lf1);
  lf2 = sqrt(lf2);
  float web = 1.0 - smoothstep(0.03, 0.24, lf2 - lf1 + (nHi - 0.5) * 0.20 * lodHi * (0.35 + 0.65 * edgeCalm) + (nMid - 0.5) * 0.08);
  web *= 0.62 + 0.38 * smoothstep(0.25, 0.62, nMid);

  // Mid-scale torn openings and froth clumps at three octaves.
  float midField = iwSceneNoise2(vec2(wcX * 1.15 + 4.3, wcY * 0.88 + 2.1)) * 0.58 +
    iwSceneNoise2(vec2(wcX * 2.5 - 3.3, wcY * 1.95 - 1.2)) * 0.42;
  float midOpen = smoothstep(0.56, 0.68, midField + (clump - 0.5) * 0.20);
  float frothCell = iwSceneNoise2(vec2(wcX * 2.1 + 3.7, wcY * 1.7 - 2.2)) * 0.54 +
    iwSceneNoise2(vec2(wcX * 4.6 - 1.7, wcY * 3.8 + 4.1)) * 0.30 +
    iwSceneNoise2(vec2(wcX * 9.2 + 2.4, wcY * 7.6 - 3.3)) * 0.16 * lodHi;
  // Multiplicative edge ramp: noise only scales the analytic foamField, so
  // alpha reaches zero continuously at the boundary instead of letting noise
  // alone cross an additive threshold into isolated bright slush islands.
  float edgeField = foamField * (0.78 + 0.44 * clump + (nMid - 0.5) * 0.10);
  float surface = smoothstep(0.0, 0.34, edgeField);
  // Lace front edge (wb-foam-lace): in the first ~1.5 m behind the advancing
  // front the foam is only the filament web (thin lace), filling into the
  // connected body further back.
  float edgeFill = smoothstep(0.30, 1.5, foamBehind);
  float body = edgeGate * tongue * surface * mix(0.62 + 0.38 * web, 1.0, edgeFill);
  float fresh = 1.0 - smoothstep(0.10, 2.6, foamAge);

  // Multiplicative lace coverage: fresh churn torn by coarse holes, ageing
  // veil carried by the F2-F1 filament web with a soft floor so the long
  // whitewater zone keeps a visible body as it decays.
  float foamHoleCut = openHole * mix(0.62, 0.52, ageT);
  float churn = mix(0.50, 0.88, fresh) * body;
  float veil = body * (0.70 + 0.30 * web) * mix(1.0, 0.86, ageT);
  float cover = max(churn * (1.0 - foamHoleCut), veil * (1.0 - 0.55 * foamHoleCut));
  cover *= 1.0 - 0.30 * midOpen * (0.25 + 0.75 * ageT);
  cover *= 0.82 + 0.36 * frothCell;
  cover = clamp(cover, 0.0, 1.0);

  // Sparse lace flecks torn off the advancing lip/front (never confetti).
  float fleckField = iwSceneNoise2(vec2(wcX * 2.6 + 6.7, wcY * 2.1 - 4.2)) * 0.42 +
    iwSceneNoise2(vec2(wcX * 5.2 - 1.9, wcY * 4.4 + 2.8)) * 0.32 +
    iwSceneNoise2(vec2(wcX * 10.4 + 3.3, wcY * 8.8 - 1.1)) * 0.16 * lodFle +
    iwSceneNoise2(vec2(wcX * 19.0 - 4.4, wcY * 16.0 + 3.6)) * 0.10 * lodFle;
  float fz = (foamBehind + 0.6) / 2.2;
  float frontZone = exp(-fz * fz) * smoothstep(0.04, 0.18, foamField);
  float fleck = smoothstep(0.62, 0.68, fleckField + 0.10 * frontZone + 0.12 * web) * surface;
  // Fine spray: sparse tiny droplets torn off the fresh front, advected
  // shoreward, fading fast with age and LOD-limited - dots, never a sheet.
  float sprayField = iwSceneNoise2(vec2(wcX * 9.5 + time * 0.8, wcY * 8.4 - time * 1.5)) * 0.55 +
    iwSceneNoise2(vec2(wcX * 18.5 - time * 1.2, wcY * 16.8 + time * 1.0)) * 0.45 * lodFle;
  float spray = smoothstep(0.68, 0.76, sprayField + 0.14 * frontZone + 0.10 * web) *
    surface * (0.30 + 0.70 * fresh) * lodHi;
  spray *= 1.0 - 0.60 * openHole;
  fleck = max(fleck, spray * 0.9);
  fleck *= 1.0 - 0.65 * openHole;
  fleck *= smoothstep(0.05, 0.22, foamField);

  // Sculpted froth shading inputs: bright filament ridges and fresh churn,
  // cool recessed troughs and older veil.
  float litBase = iwSceneNoise2(vec2(wcX * 2.2, wcY * 1.7));
  float gx = iwSceneNoise2(vec2(wcX * 2.2 + 0.18, wcY * 1.7)) - litBase;
  float gz = iwSceneNoise2(vec2(wcX * 2.2, wcY * 1.7 + 0.16)) - litBase;
  float litRaw = clamp(0.52 + 0.26 * (web - 0.4) + 0.22 * (frothCell - 0.5)
    - gx * 1.9 + gz * 1.4 + 0.16 * fresh - (0.16 + 0.10 * proneAmt) * openHole * (0.45 + 0.55 * edgeCalm), 0.0, 1.0);
  // Fine froth grain: the inline shader mixed this into the tone pass; fold
  // it into the lit input so the extracted helper keeps the same fine
  // light/dark surface grain (litRaw stays 0..1, lod-limited).
  float frothGrain = iwSceneNoise2(vec2(wcX * 17.0 + 2.7, wcY * 14.0 - 4.1)) * 0.62 +
    iwSceneNoise2(vec2(wcX * 35.0 - 6.3, wcY * 29.0 + 1.8)) * 0.38 * lodFle;
  litRaw = clamp(litRaw + (frothGrain - 0.5) * 0.30 * lodHi * edgeCalm, 0.0, 1.0);
  float foamCap = mix(0.90, 0.80, lowSunAmt);
  // Translucent coverage: the ramp starts higher so thin lace and the ageing
  // veil read as see-through aerated water (alpha well below the cap); only
  // dense fresh churn approaches the opaque cap. The decay stays gradual -
  // the veil keeps a soft floor while alpha sinks with age.
  float foamAlphaRaw = smoothstep(0.16, 0.60, cover) * mix(0.80, 0.95, fresh);
  float foamAlpha = clamp(max(foamAlphaRaw, fleck * 0.82), 0.0, foamCap);
  float fleckMix = clamp(fleck - foamAlphaRaw * 0.5, 0.0, 0.55);
  return vec4(foamAlpha, openHole, litRaw, fleckMix);
}

// Crest spray mist (wb-crest-spray, display-only, parity-exempt): the fine
// wind-torn mist band plus a sparse droplet grain thrown off the peeling
// crest front - the puff a pitching lip throws that the flat crest ridge
// alone never showed. Strength rises with the wave's face steepness and its
// peel speed (fast, critical sections throw hardest); the whole layer
// auto-dims under moonlight. Every input arrives as a parameter so it
// evaluates standalone in shader-parameter tests.
//
// Defaults are shipped constants (this slice does not add ?tune params):
// the band hugs the front (roughly 3.2 m ahead .. 1.6 m behind), the mist
// patch gate stays high enough that the band reads as torn haze rather than
// a painted stripe, and the droplet grain is always masked by the mist band
// (never free speckle on open water), so the layer cannot turn into snow.
// Returns vec2(mistAlpha, dropletAlpha), both capped (<= 0.34 / 0.16) so
// the peel front stays legible through the spray.
vec2 iwCrestSpray(float behindFront, float along, float steep, float peelSpd,
                  float alive, vec2 worldXZ, float t,
                  float pixelWorld, float viewDist,
                  float nightAmt, float lowSunAmt) {
  if (alive < 0.004) return vec2(0.0);
  // Energy: steepness drives most of it; a fast peel throws the lip harder
  // than a slow mushy one (0.6 m/s barely lifts, ~3 m/s is full spray).
  float spdN = smoothstep(0.6, 3.0, peelSpd);
  float energy = (0.30 + 0.70 * clamp(steep, 0.0, 1.0)) * (0.35 + 0.65 * spdN);
  if (energy < 0.02) return vec2(0.0);
  // Band around the peel front: strongest in the half metre right ahead of
  // the lip, torn open along the shoulder, gone behind the whitewater body.
  float band = smoothstep(-3.2, -0.5, behindFront) * (1.0 - smoothstep(0.0, 1.6, behindFront));
  // Torn mist patches, stretched along the crest and advected shoreward
  // relative to the front (the -t terms): drifting haze, not a painted band.
  float mistN = iwSceneNoise2(vec2(along * 0.30 + 3.7, behindFront * 0.55 - t * 0.5)) * 0.60 +
    iwSceneNoise2(vec2(along * 0.95 - 1.3, behindFront * 1.25 + t * 0.22)) * 0.40;
  float mist = band * energy * smoothstep(0.34, 0.66, mistN + 0.18 * band);
  // Slow world-space drift so the haze breathes instead of scrolling rigidly.
  float drift = iwSceneNoise2(vec2(worldXZ.x * 0.21 - t * 0.33, worldXZ.y * 0.27 + t * 0.26));
  mist *= 0.62 + 0.48 * drift;
  // Sparse droplet grain torn off the freshest mist: high-frequency, always
  // masked by the mist band, LOD-faded like the whitewater flecks so it can
  // never alias into a snow field at distance.
  float lodHi = 1.0 - smoothstep(0.22, 0.55, pixelWorld * 3.4);
  float lodFle = 1.0 - smoothstep(0.22, 0.55, pixelWorld * 7.6);
  float dN = iwSceneNoise2(vec2(along * 2.6 + t * 1.3, behindFront * 2.4 - t * 2.1)) * 0.55 +
    iwSceneNoise2(vec2(along * 5.6 - t * 1.7, behindFront * 5.0 + t * 1.1)) * 0.45 * lodFle;
  float drop = smoothstep(0.64, 0.72, dN + 0.12 * mist + 0.06 * energy) * mist * lodHi;
  // Far mist dissolves into the sea haze instead of striping the horizon;
  // night auto-dims the whole layer to a faint moonlit veil.
  float farFade = mix(1.0, 0.30, smoothstep(70.0, 180.0, viewDist));
  float nightDim = mix(1.0, 0.50, clamp(nightAmt, 0.0, 1.0));
  float k = farFade * nightDim;
  return vec2(clamp(mist, 0.0, 0.34) * k, clamp(drop, 0.0, 0.16) * k);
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

// Single smooth sky-reflection weight (display-only, parity-exempt).
// Distance-only: never multiplied by the fresnel(normal) or faceBlend. A
// grazing fresnel term gated by wave-face normals split the reflection into
// two parallel rails running to the horizon after pop-up; this cannot.
float iwSkyReflectionWeight(float farBias) {
  return 0.018 + 0.048 * farBias;
}

// Single subtle natural glitter field (display-only, parity-exempt).
// One isotropic world-space sparkle field with no surface normal, sun-path,
// faceBlend or geoSlope input, so it cannot split into twin rails. All inputs
// arrive as parameters so it evaluates standalone in shader-parameter tests.
float iwNaturalGlitter(vec2 gp, float t, float viewDist, float strength) {
  float nearFade = smoothstep(1.6, 3.6, viewDist);
  float farFade = 1.0 - smoothstep(70.0, 210.0, viewDist);
  float warpA = iwNoise2(vec2(gp.x * 0.23 + t * 0.15, gp.y * 0.41 - t * 0.12)) - 0.5;
  float warpB = iwNoise2(vec2(gp.x * 0.61 - t * 0.11, gp.y * 0.37 + t * 0.17)) - 0.5;
  float gx = gp.x + warpA * 2.8;
  float gy = gp.y + warpB * 2.8;
  float glintScale = 0.58 + 0.84 * iwNoise2(vec2(gp.x * 0.07 + 3.1, gp.y * 0.10 - 1.7));
  float nA = iwNoise2(vec2(gx * 27.0 * glintScale + t * 0.9, gy * 33.0 * glintScale - t * 0.7));
  float nB = iwNoise2(vec2(gx * 61.0 * glintScale - t * 1.3, gy * 53.0 * glintScale + 7.3));
  float nC = iwNoise2(vec2(gx * 113.0 * glintScale + 11.2, gy * 127.0 * glintScale - t * 1.7));
  float peak = smoothstep(0.34, 0.54, nA * 0.42 + nB * 0.34 + nC * 0.24);
  // Broad loose clusters with dark gaps, never an aligned light path.
  float cluster = smoothstep(0.32, 0.58, iwNoise2(vec2(gp.x * 0.11 + t * 0.05, gp.y * 0.17 - t * 0.03)));
  float twinkle = 0.55 + 0.45 * sin(t * 3.6 + nB * 31.0 + nC * 17.0);
  return clamp(peak * (0.45 + 0.55 * twinkle) * cluster * 0.22 * farFade * nearFade * strength, 0.0, 0.22);
}

// Waterline foam energy gate: 0 on calm flat water (no board speed, no wave
// energy, no catch burst), ramping to 1 with speed / breaking wave energy.
// The pop-up burst inherits the wake/spray energy of the catch.
float iwWaterlineEnergy(float boardSpeed, float waveEnergy, float burst) {
  float spd = clamp(boardSpeed / 4.0, 0.0, 1.0);
  float energy = clamp(waveEnergy, 0.0, 1.0);
  float lift = max(spd, max(energy, clamp(burst, 0.0, 1.0)));
  return smoothstep(0.12, 0.45, lift);
}

// Waterline foam around the board hull. Calm water keeps only the faint
// contact line (<= 0.05); the white lace collar exists only when
// iwWaterlineEnergy > 0. All inputs are parameters for shader tests.
float iwWaterlineFoam(vec2 boardLocal, float boardSdf, vec2 worldXZ, float t,
                      float energy, float foamAlpha, float nightAmt) {
  float ringBand = smoothstep(-0.020, 0.012, boardSdf) * (1.0 - smoothstep(0.045, 0.255, boardSdf));
  float ringNoise = iwNoise2(vec2(worldXZ.x * 22.0 + t * 0.6, worldXZ.y * 22.0 - t * 0.8)) * 0.55 +
    iwNoise2(vec2(worldXZ.x * 46.0 - t * 0.9, worldXZ.y * 46.0 - t * 0.5)) * 0.30 +
    iwNoise2(vec2(worldXZ.x * 96.0 + t * 1.4, worldXZ.y * 96.0 + t * 1.1)) * 0.15;
  float ringPatches = smoothstep(0.40, 0.54, ringNoise);
  float railEdge = 1.0 - smoothstep(0.0, 0.17, abs(abs(boardLocal.x) - 0.28));
  float railAlong = 1.0 - smoothstep(0.55, 1.10, abs(boardLocal.y));
  float railFoam = railEdge * railAlong;
  float ringFoam = clamp(
    ringBand * (0.58 + 0.42 * ringPatches) + ringBand * railFoam * 0.60,
    0.0, 1.0);
  float contactLine = smoothstep(-0.006, 0.008, boardSdf) * (1.0 - smoothstep(0.008, 0.026, boardSdf)) * 0.05;
  return clamp((contactLine + ringFoam * energy * mix(0.88, 0.94, nightAmt)) * (1.0 - foamAlpha), 0.0, 1.0);
}

// Single coherent moon reflection path (display-only, parity-exempt).
// The path is the mirror column on the sea plane between the camera and the
// moon azimuth: built purely from world position, camera xz position and the
// moon's horizontal direction. It takes NO surface normal, faceBlend, wave
// face slope or geoSlope input, so it cannot split into twin rails the way
// the removed normal-driven specular paths did. Wavelets break it into
// drifting, horizontally stretched glints through anisotropic world-space
// noise (high frequency along the sightline, low across it), with a faint
// soft column underneath so it still reads as one continuous path.
float iwMoonPathWeight(float px, float pz, float camX, float camZ,
                       float moonX, float moonZ, float t, float viewDist,
                       float nightAmt, float strength) {
  float ml = sqrt(moonX * moonX + moonZ * moonZ);
  if (ml < 0.0001) return 0.0;
  float mx = moonX / ml;
  float mz = moonZ / ml;
  float fx = px - camX;
  float fz = pz - camZ;
  float dist = max(sqrt(fx * fx + fz * fz), 0.001);
  float dx = fx / dist;
  float dz = fz / dist;
  float facing = dx * mx + dz * mz;
  float azSide = dx * mz - dz * mx;
  // Angular half-width: a hair wider far out with perspective, soft edges so
  // there is never a hard painted stripe border.
  float halfW = 0.050 + 0.032 * smoothstep(18.0, 110.0, viewDist);
  float lateral = abs(azSide);
  float gate = (1.0 - smoothstep(halfW * 0.55, halfW * 1.85, lateral)) *
               smoothstep(0.15, 0.55, facing);
  if (gate < 0.001) return 0.0;
  // World-space anisotropic coordinates across the path (lat, metres) and
  // along the sightline (dist, metres). The ~3.3:1 frequency ratio stretches
  // each fragment horizontally across the path, like moon glitter on small
  // wavelets, while the slow drift advects them toward the camera.
  float lat = azSide * dist;
  float nearFade = smoothstep(2.2, 7.5, viewDist);
  float farFade = 1.0 - smoothstep(120.0, 280.0, viewDist);
  float lod = 1.0 - smoothstep(35.0, 150.0, viewDist);
  float p1 = iwNoise2(vec2(lat * 0.55 + t * 0.22, dist * 1.70 - t * 1.25));
  float p2 = mix(0.5, iwNoise2(vec2(lat * 1.15 - t * 0.35, dist * 3.80 - t * 1.90)), lod);
  float p3 = mix(0.5, iwNoise2(vec2(lat * 2.35 + t * 0.55, dist * 7.60 - t * 2.70)), lod);
  // Expand each octave to full contrast before combining: raw value noise
  // skews low and narrow so the plain sum would be a smooth beam with no
  // dark gaps or bright glints.
  float q1 = smoothstep(0.06, 0.48, p1);
  float q2 = smoothstep(0.06, 0.48, p2);
  float q3 = smoothstep(0.06, 0.48, p3);
  float frag = q1 * 0.48 + q2 * 0.34 + q3 * 0.18;
  // Sparse broken glints with dark gaps plus a few brighter cores; the faint
  // soft column under them keeps the path continuous without a flat wash.
  float glint = smoothstep(0.24, 0.58, frag);
  float core = smoothstep(0.55, 0.80, frag);
  float soft = 0.09 * (0.35 + 0.65 * q1);
  float w = (soft + glint * 0.62 + core * 0.28) * gate * nearFade * farFade;
  return clamp(w * clamp(nightAmt, 0.0, 1.0) * clamp(strength, 0.0, 2.0), 0.0, 0.85);
}

// Single coherent sun reflection path (display-only, parity-exempt).
// Same geometric construction as the moon path: the mirror column on the sea
// plane toward the sun azimuth, built purely from world/camera xz and the
// light's horizontal direction. It takes no surface normal, wave-face mask or
// slope input, so it cannot split into twin rails. Anisotropic
// world-space noise stretches the glints across the column, and a low-sun
// boost widens it slightly so the warm sunset path reads as one graceful
// ribbon of light rather than a hard stripe.
float iwSunColumnWeight(float px, float pz, float camX, float camZ,
                        float sunX, float sunZ, float t, float viewDist,
                        float sunAmt, float lowSunAmt, float strength) {
  float sl = sqrt(sunX * sunX + sunZ * sunZ);
  if (sl < 0.0001) return 0.0;
  float sx = sunX / sl;
  float sz = sunZ / sl;
  float fx = px - camX;
  float fz = pz - camZ;
  float dist = max(sqrt(fx * fx + fz * fz), 0.001);
  float dx = fx / dist;
  float dz = fz / dist;
  float facing = dx * sx + dz * sz;
  float azSide = dx * sz - dz * sx;
  float halfW = 0.052 + 0.026 * smoothstep(18.0, 120.0, viewDist) + 0.014 * clamp(lowSunAmt, 0.0, 1.0);
  float lateral = abs(azSide);
  float gate = (1.0 - smoothstep(halfW * 0.55, halfW * 1.85, lateral)) *
               smoothstep(0.15, 0.55, facing);
  if (gate < 0.001) return 0.0;
  float lat = azSide * dist;
  float nearFade = smoothstep(2.0, 8.5, viewDist);
  float farFade = 1.0 - smoothstep(110.0, 260.0, viewDist);
  float lod = 1.0 - smoothstep(35.0, 150.0, viewDist);
  float p1 = iwNoise2(vec2(lat * 0.42 + t * 0.28, dist * 1.35 - t * 1.18));
  float p2 = mix(0.5, iwNoise2(vec2(lat * 0.98 - t * 0.30, dist * 3.25 - t * 1.82)), lod);
  float p3 = mix(0.5, iwNoise2(vec2(lat * 2.15 + t * 0.52, dist * 6.60 - t * 2.55)), lod);
  float q1 = smoothstep(0.06, 0.48, p1);
  float q2 = smoothstep(0.06, 0.48, p2);
  float q3 = smoothstep(0.06, 0.48, p3);
  float frag = q1 * 0.44 + q2 * 0.36 + q3 * 0.20;
  float glint = smoothstep(0.22, 0.56, frag);
  float core = smoothstep(0.52, 0.78, frag);
  float soft = 0.11 * (0.35 + 0.65 * q1);
  float w = (soft + glint * 0.58 + core * 0.24) * gate * nearFade * farFade;
  return clamp(w * clamp(sunAmt, 0.0, 1.0) * clamp(strength, 0.0, 2.0), 0.0, 0.80);
}

// Wave-face lit/shade separation (display-only, parity-exempt). facing is
// the face's horizontal normal dotted with the sun azimuth (-1 lee flank ..
// +1 sun-facing flank). Returns a flat tonal multiplier: sun-facing water
// lifts, the shaded backside falls, with the contrast easing at night so
// moonlight keeps a gentle but readable split.
float iwFaceReliefWeight(float facing, float sunHigh, float lowSunAmt, float nightAmt) {
  float split = clamp(facing, -1.0, 1.0);
  float strength = max(sunHigh, max(lowSunAmt * 0.90, nightAmt * 0.45));
  return clamp(1.0 + split * 0.36 * strength, 0.62, 1.38);
}

// Distant sea atmospheric haze weight (display-only, parity-exempt). Layered
// so mid-distance water starts softening first and far water dissolves toward
// the horizon instead of holding a hard band; night haze is thinner so the
// moonlit horizon keeps its depth.
float iwSeaHazeWeight(float viewDist, float lowSunAmt, float nightAmt) {
  float mid = smoothstep(35.0, 150.0, viewDist);
  float far = smoothstep(90.0, 310.0, viewDist);
  float w = mid * 0.14 + far * 0.58;
  w *= mix(1.0, 0.78, clamp(nightAmt, 0.0, 1.0));
  w *= mix(1.0, 1.14, clamp(lowSunAmt, 0.0, 1.0));
  return clamp(w, 0.0, 0.82);
}
`;
}