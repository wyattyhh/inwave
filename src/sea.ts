// Gerstner sea layer: swell heave, glitter normals, board bobbing.
// Constants are shared between CPU (bobbing) and GPU (vertex shader)
// from this one definition so they cannot drift apart.

export interface GerstnerWave {
  dirX: number;
  dirZ: number;
  wavelength: number; // metres
  amplitude: number; // metres
  steepness: number; // 0..1
}

export const GERSTNER_WAVES: readonly GerstnerWave[] = [
  { dirX: 0.08, dirZ: 1, wavelength: 62, amplitude: 0.16, steepness: 0.32 },
  { dirX: -0.22, dirZ: 1, wavelength: 37, amplitude: 0.1, steepness: 0.28 },
  { dirX: 0.45, dirZ: 1, wavelength: 21, amplitude: 0.055, steepness: 0.22 },
  { dirX: -0.7, dirZ: 1, wavelength: 11, amplitude: 0.028, steepness: 0.16 },
];

const G = 9.81;

/** CPU sea height at (x, z, t), matching the vertex shader's Gerstner sum. */
export function seaHeight(x: number, z: number, t: number, heaveScale = 1): number {
  let y = 0;
  for (const w of GERSTNER_WAVES) {
    const len = Math.hypot(w.dirX, w.dirZ);
    const dx = w.dirX / len;
    const dz = w.dirZ / len;
    const k = (2 * Math.PI) / w.wavelength;
    const speed = Math.sqrt(G / k);
    const phase = k * (dx * x + dz * z - speed * t);
    y += w.amplitude * heaveScale * Math.sin(phase);
  }
  return y;
}

/** GLSL snippet: same Gerstner sum for the vertex shader. */
export function gerstnerGlsl(): string {
  const lines = GERSTNER_WAVES.map((w) => {
    const len = Math.hypot(w.dirX, w.dirZ);
    const dx = (w.dirX / len).toFixed(5);
    const dz = (w.dirZ / len).toFixed(5);
    return `  y += gerstner(vec2(${dx}, ${dz}), ${w.wavelength.toFixed(2)}, ${w.amplitude.toFixed(4)}, p, t);`;
  });
  return /* glsl */ `
float gerstner(vec2 dir, float wavelength, float amplitude, vec2 p, float t) {
  float k = 6.2831853 / wavelength;
  float speed = sqrt(9.81 / k);
  return amplitude * sin(k * (dot(dir, p) - speed * t));
}
float seaHeightGlsl(vec2 p, float t) {
  float y = 0.0;
${lines.join("\n")}
  return y;
}
`;
}
