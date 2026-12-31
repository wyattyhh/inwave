// GLSL mirror of the wave geometry core in src/wave.ts.
// Every constant and formula is generated from the same WAVE_SHAPE /
// LIFECYCLE / SEA_HEAVE_TERMS definitions the CPU samples, so the rendered
// surface and the CPU surface queries cannot drift apart.
// test/parity.test.mjs numerically evaluates this generated GLSL against
// sampleWave() / seaHeight() at sampled world points and times.

import {
  LIFECYCLE,
  MAX_ACTIVE_WAVES,
  SEA_HEAVE_TERMS,
  WAVE_SHAPE,
  type Wave,
} from "../wave.ts";

export const MAX_WAVES = MAX_ACTIVE_WAVES;

function f(n: number): string {
  return Number.isInteger(n) ? n.toFixed(1) : String(n);
}

export interface PackedWaves {
  /** arrival, height, period, steepness */
  core: Float32Array;
  /** peakX, peelAngle, peelSpeed, shoulderLength */
  peel: Float32Array;
  /** consistency, breakStart, peelDir, unused */
  misc: Float32Array;
  count: number;
}

/** Pack active waves into the GPU uniform layout. Pure, shared by scene + tests. */
export function packWaves(waves: readonly Wave[]): PackedWaves {
  const core = new Float32Array(MAX_WAVES * 4);
  const peel = new Float32Array(MAX_WAVES * 4);
  const misc = new Float32Array(MAX_WAVES * 4);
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
    misc[o + 3] = 0;
  }
  return { core, peel, misc, count };
}

export function waveFieldGlsl(): string {
  const s = WAVE_SHAPE;
  const L = LIFECYCLE;
  return /* glsl */ `
uniform vec4 uWaveCore[${MAX_WAVES}]; // arrival, height, period, steepness
uniform vec4 uWavePeel[${MAX_WAVES}]; // peakX, peelAngle, peelSpeed, shoulderLength
uniform vec4 uWaveMisc[${MAX_WAVES}]; // consistency, breakStart, peelDir, unused
uniform int uWaveCount;

float waveSpeedGlsl(float period) {
  return clamp(0.45 * period, 3.5, 6.5);
}

float smoothstepGlsl(float a, float b, float x) {
  float t = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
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
  float envAhead = (1.0 - ${f(s.shoulderTaperDrop)} * smoothstepGlsl(shoulderLen * ${f(s.shoulderTaperStart)}, shoulderLen, along)) * (1.0 - smoothstepGlsl(shoulderLen, shoulderLen + ${f(s.shoulderEndFade)}, along));
  float envBehind = (1.0 - 0.9 * smoothstepGlsl(0.0, ${f(s.shoulderBack)}, -along)) * (1.0 - smoothstepGlsl(${f(s.shoulderBack)}, ${f(s.shoulderBack)} + ${f(s.shoulderBackFade)}, -along));
  return along >= 0.0 ? envAhead : envBehind;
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

float waveCrestGlsl(vec4 core, vec4 peel, vec4 misc, vec2 p, float t) {
  float c = waveSpeedGlsl(core.z);
  float wavelength = c * core.z;
  float crestZ = c * (t - core.x);
  float d = p.y - crestZ;
  if (abs(d) > wavelength * 0.55) return 0.0;
  float formStart = misc.y - ${f(L.formLead)};
  float lifeStart = formStart - ${f(L.approachLead)};
  float breakEnd = misc.y + max(peel.w, 1.0) / max(peel.z, 0.05);
  float closeEnd = breakEnd + ${f(L.closeDuration)};
  float endTime = closeEnd + ${f(L.dissipateDuration)};
  if (t < lifeStart || t > endTime) return 0.0;
  float envelope = waveEnvelopeGlsl(peel, misc, p.x);
  if (envelope <= 0.005) return 0.0;
  float widthFace = max(wavelength * ${f(s.faceRatio)}, ${f(s.faceMin)}) / (${f(s.steepBase)} + ${f(s.steepGain)} * core.w);
  float broken = waveBrokenGlsl(peel, misc, p.x, t);
  float unbroken = 1.0 - broken;
  float closingFade = 1.0 - smoothstepGlsl(breakEnd, closeEnd, t);
  float lifeHeight = ${f(s.approachHeight)} * smoothstepGlsl(lifeStart, formStart, t) + ${f(s.formingHeight)} * smoothstepGlsl(formStart, misc.y, t);
  float breakAge = t - misc.y;
  float crest = exp(-(d * d) / (widthFace * widthFace * ${f(s.crestWidthFactor)})) * envelope * unbroken * closingFade * smoothstepGlsl(0.0, ${f(s.crestRise)}, breakAge) * lifeHeight;
  return clamp(crest, 0.0, 1.0);
}

// Returns vec4(height, steepness, foam, face) for one wave, matching sampleWave().
vec4 sampleWaveGlsl(vec4 core, vec4 peel, vec4 misc, vec2 p, float t) {
  float c = waveSpeedGlsl(core.z);
  float wavelength = c * core.z;
  float crestZ = c * (t - core.x);
  float d = p.y - crestZ;
  if (abs(d) > wavelength * 0.55) return vec4(0.0);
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
  float width = d > 0.0 ? widthFace : widthBack;
  float profile = exp(-(d * d) / (width * width));
  float profileSwell = exp(-(d * d) / (widthBack * widthBack));
  float rowMod = ${f(s.swellRowFloor)} + (1.0 - ${f(s.swellRowFloor)}) * 0.5 * (1.0 + cos(${f(2 * Math.PI)} * along / wavelength));
  float swell = core.y * ${f(s.heightScale)} * ${f(s.swellShare)} * shoal * profileSwell * rowMod * lump * lifeHeight * dissipate;
  if (envelope <= 0.005) return vec4(swell, 0.0, 0.0, 0.0);
  float faceBand = smoothstepGlsl(${f(s.faceStart)}, ${f(s.faceFull)}, d) * (1.0 - smoothstepGlsl(widthFace * ${f(s.faceBandStart)}, widthFace * ${f(s.faceBandEnd)}, d));
  float approachGate = ${f(s.faceApproachLo)} + ${f(s.faceApproachGain)} * smoothstepGlsl(${f(s.faceApproachStart)}, ${f(s.faceApproachEnd)}, -crestZ);
  float face = clamp(faceBand * envelope * unbroken * approachGate * closingFade, 0.0, 1.0);
  float steepBand = exp(-(d * d) / (widthFace * widthFace * ${f(s.steepBandWidth)}));
  float steepness = clamp(steepBand * envelope * unbroken * (${f(s.steepFloor)} + ${f(s.steepRange)} * core.w) * (${f(s.steepLifeBase)} + ${f(s.steepLifeGain)} * smoothstepGlsl(formStart, misc.y, t)) * closingFade, 0.0, 1.0);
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
  float height = base + billow + swell;
  return vec4(height, steepness, foam, face);
}

// Returns vec4(foamAge, behindFront, envelope, crest) for foam lifecycle gating.
vec4 waveInfoGlsl(vec4 core, vec4 peel, vec4 misc, vec2 p, float t) {
  float c = waveSpeedGlsl(core.z);
  float wavelength = c * core.z;
  float crestZ = c * (t - core.x);
  float d = p.y - crestZ;
  if (abs(d) > wavelength * 0.55) return vec4(0.0);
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
  if (envelope <= 0.005) return vec4(foamAge, behindFront, 0.0, 0.0);
  float crest = waveCrestGlsl(core, peel, misc, p, t);
  return vec4(foamAge, behindFront, envelope, crest);
}

vec4 sampleFieldGlsl(vec2 p, float t) {
  vec4 acc = vec4(0.0);
  for (int i = 0; i < ${MAX_WAVES}; i++) {
    if (i >= uWaveCount) break;
    vec4 sw = sampleWaveGlsl(uWaveCore[i], uWavePeel[i], uWaveMisc[i], p, t);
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
    vec4 sw = sampleWaveGlsl(uWaveCore[i], uWavePeel[i], uWaveMisc[i], p, t);
    vec4 inf = waveInfoGlsl(uWaveCore[i], uWavePeel[i], uWaveMisc[i], p, t);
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

/** GLSL mirror of seaHeight() generated from SEA_HEAVE_TERMS. */
export function seaHeightGlsl(): string {
  const lines = SEA_HEAVE_TERMS.map((term) => {
    const phase = term.phase === 0 ? "" : ` + ${f(term.phase)}`;
    return `  y += ${f(term.amp)} * sin(${f(term.kx)} * p.x + ${f(term.kz)} * p.y - ${f(term.omega)} * t${phase});`;
  });
  return /* glsl */ `
float baseHeight(vec2 p, float t) {
  float y = 0.0;
${lines.join("\n")}
  return y;
}
`;
}
