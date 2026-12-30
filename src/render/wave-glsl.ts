// GLSL mirror of src/wave-field.ts sampleWave().
// Constants are injected from the TypeScript module so picture and
// gameplay read the same equations (constitution, principle 4).
// A parity test checks the injected constants against the TS source.

import { BREAK_LEAD } from "../wave-field.ts";

export const MAX_WAVES = 8;

export function waveFieldGlsl(): string {
  return /* glsl */ `
uniform vec4 uWaves[${MAX_WAVES}]; // arrival, height, period, peelAngle
uniform vec2 uWavePeak[${MAX_WAVES}]; // peakX, unused
uniform int uWaveCount;
uniform float uPeelDir;
uniform float uWaveFade;

float waveSpeedGlsl(float period) {
  return clamp(0.45 * period, 3.5, 6.5);
}
float smoothstepGlsl(float a, float b, float x) {
  float t = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

// Returns vec4(height, steepness, foam, face) for one wave.
vec4 sampleWaveGlsl(vec4 w, float peakX, vec2 p, float t) {
  float arrival = w.x; float height = w.y; float period = w.z; float peelAngle = w.w;
  float c = waveSpeedGlsl(period);
  float wavelength = c * period;
  float crestZ = c * (t - arrival);
  float dz = p.y - crestZ;
  float widthBack = wavelength / 5.0;
  float widthFace = wavelength / 11.0;
  float width = dz > 0.0 ? widthFace : widthBack;
  float ridge = exp(-(dz * dz) / (width * width));
  if (ridge < 0.001) return vec4(0.0);

  float along = uPeelDir * (p.x - peakX);
  float shoulderLen = 25.0 + peelAngle * 1.6;
  float envelope = along >= 0.0
    ? 1.0 - 0.75 * smoothstepGlsl(shoulderLen * 0.55, shoulderLen, along)
    : 1.0 - 0.9 * smoothstepGlsl(0.0, 22.0, -along);
  if (envelope <= 0.01) return vec4(0.0);

  float breakStart = arrival - ${BREAK_LEAD.toFixed(1)};
  float peelSpd = c / sin(radians(max(peelAngle, 2.0)));
  float front = t <= breakStart ? peakX - uPeelDir * 1e6
                                : peakX + uPeelDir * peelSpd * (t - breakStart);
  float behindFront = uPeelDir * (front - p.x);
  float broken = smoothstepGlsl(2.0, 10.0, behindFront);
  float heightFactor = 1.0 - 0.72 * broken;

  float h = height * ridge * envelope * heightFactor;
  float faceBand = exp(-pow(dz - widthFace * 0.7, 2.0) / (widthFace * widthFace));
  float steepness = (height / max(widthFace, 1.0)) * 6.0 * faceBand * ridge * envelope * (1.0 - broken);
  float foam = broken * ridge * envelope * smoothstepGlsl(-widthFace, widthFace * 1.5, dz);
  float face = faceBand * ridge * envelope * (1.0 - broken);
  return vec4(h, steepness, foam, face);
}

vec4 sampleFieldGlsl(vec2 p, float t) {
  vec4 acc = vec4(0.0);
  for (int i = 0; i < ${MAX_WAVES}; i++) {
    if (i >= uWaveCount) break;
    vec4 s = sampleWaveGlsl(uWaves[i], uWavePeak[i].x, p, t);
    acc.x += s.x;
    acc.y = max(acc.y, s.y);
    acc.z = max(acc.z, s.z);
    acc.w = max(acc.w, s.w);
  }
  acc.x *= uWaveFade;
  acc.z = min(acc.z, 1.0);
  acc.w = min(acc.w, 1.0);
  return acc;
}
`;
}
