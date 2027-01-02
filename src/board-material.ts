// Procedural board material response: the wet water film on the deck, the
// matte wax grain, the underside sun/moon reflection and the rail edge
// highlight line. Pure scalar maths plus the matching GLSL helpers, so the
// tests evaluate the exact numbers the shaders run (same approach as the
// sea's generated GLSL). Flat-art rules: every effect is a soft tone,
// roughness or emissive shift computed in the shader — never a photoreal
// texture, never a new image file. The only map stays the deck identity
// texture painted procedurally in src/scene.ts.

// ---------------------------------------------------------------------------
// Wet water film: deck reflection differs wet vs dry
// ---------------------------------------------------------------------------

export const BOARD_WET = {
  /** Soft fade (m, board-local z) on the nose side of the crossing. */
  fadeNose: 0.06,
  /** Soft fade (m) into the submerged zone. */
  fadeTail: 0.3,
  /** Spray wetness ceiling while riding fast (never soaked at rest). */
  sprayMax: 0.42,
  /** Extra one-shot spray from the pop-up catch burst. */
  sprayBurst: 0.22,
  /** Wet look: darker albedo, glossy roughness, clearcoat lift. */
  albedoWet: 0.9,
  roughWet: 0.3,
  clearcoatWet: 0.45,
  clearcoatRoughWet: 0.16,
  /** Hard cap for the spray contribution (chop spray, not a dunking). */
  sprayCap: 0.85,
} as const;

/**
 * Deck wet film 0..1 at board-local z. wetTail is the board-local z where
 * the sea crosses the deck on the tail side (wet for z > wetTail); wetNose
 * the nose-side crossing (wet for z < wetNose, e.g. a pearl). Values beyond
 * +-halfL - 0.25 mean "no crossing on that side" (deck dry there). sprayAmt
 * lifts the whole deck from chop spray / the ride burst.
 */
export function boardWetMask(
  boardZ: number,
  wetTail: number,
  wetNose: number,
  sprayAmt: number,
): number {
  const tail = sstep(
    wetTail - BOARD_WET.fadeNose,
    wetTail + BOARD_WET.fadeTail,
    boardZ,
  );
  const nose =
    1 -
    sstep(
      wetNose - BOARD_WET.fadeTail,
      wetNose + BOARD_WET.fadeNose,
      boardZ,
    );
  return clamp01(Math.max(tail, nose, sprayAmt));
}

// ---------------------------------------------------------------------------
// Matte wax grain: high-frequency roughness modulation
// ---------------------------------------------------------------------------

export const BOARD_WAX = {
  roughAmp: 0.09,
  freqU: 168.0,
  freqV: 391.0,
  hashScale: 43758.5453,
} as const;

/** 0..roughAmp grain added to dry-deck roughness (fades out under the film). */
export function waxGrainRough(u: number, v: number): number {
  const s = Math.sin(u * BOARD_WAX.freqU + v * BOARD_WAX.freqV) * BOARD_WAX.hashScale;
  return BOARD_WAX.roughAmp * (s - Math.floor(s));
}

// ---------------------------------------------------------------------------
// Underside sun/moon reflection, rising with board tilt
// ---------------------------------------------------------------------------

export const BOARD_BOTTOM = {
  /** Tight glint: the reflection reads only when the hull faces the light. */
  glowPow: 5.0,
  dayGain: 0.85,
  nightGain: 0.5,
} as const;

/**
 * Scalar glow 0..1 for the hull bottom given dot(normalWorld, lightDir) and
 * the night amount. A flat board's bottom faces away from the sky light
 * (dotNL < 0 -> 0); pitch/roll rotates the underside toward the sun or moon
 * and the glint rises steeply.
 */
export function bottomGlow(dotNL: number, nightAmt: number): number {
  return (
    Math.pow(clamp01(dotNL), BOARD_BOTTOM.glowPow) *
    mix(BOARD_BOTTOM.dayGain, BOARD_BOTTOM.nightGain, clamp01(nightAmt))
  );
}

// ---------------------------------------------------------------------------
// Rail edge highlight line
// ---------------------------------------------------------------------------

export const BOARD_RAIL_RIM = {
  fresnelPow: 3.2,
  dayGain: 0.42,
  nightGain: 0.3,
  /** Minimum share of the glow kept on the shadow side of the rail. */
  lightBias: 0.35,
  dayColour: [0.98, 0.93, 0.8] as const,
  nightColour: [0.62, 0.74, 0.92] as const,
} as const;

/**
 * Scalar rim amount for the rail wall given dot(normal, viewDir), a 0..1
 * "which side sees the light" term (horizontal dot against the light) and
 * the night amount. Grazing angles glow; a rail facing the camera stays
 * matte, so the line traces the board edge.
 */
export function railRim(dotNV: number, lightSide: number, nightAmt: number): number {
  const fres = Math.pow(1 - clamp01(Math.abs(dotNV)), BOARD_RAIL_RIM.fresnelPow);
  const lit =
    BOARD_RAIL_RIM.lightBias +
    (1 - BOARD_RAIL_RIM.lightBias) * clamp01(lightSide);
  return fres * lit * mix(BOARD_RAIL_RIM.dayGain, BOARD_RAIL_RIM.nightGain, clamp01(nightAmt));
}

// ---------------------------------------------------------------------------
// GLSL mirror: same constants interpolated from the TS values, so the shader
// and the tests can never drift.
// ---------------------------------------------------------------------------

const num = (n: number): string => n.toFixed(6);

export function boardMaterialGlsl(): string {
  return /* glsl */ `
// inwave board material response (generated from src/board-material.ts)
float iwBoardWet(float boardZ, float wetTail, float wetNose, float sprayAmt) {
  float tail = smoothstep(wetTail - ${num(BOARD_WET.fadeNose)}, wetTail + ${num(BOARD_WET.fadeTail)}, boardZ);
  float nose = 1.0 - smoothstep(wetNose - ${num(BOARD_WET.fadeTail)}, wetNose + ${num(BOARD_WET.fadeNose)}, boardZ);
  return clamp(max(tail, max(nose, sprayAmt)), 0.0, 1.0);
}
float iwWaxGrainRough(vec2 uv) {
  float s = sin(uv.x * ${num(BOARD_WAX.freqU)} + uv.y * ${num(BOARD_WAX.freqV)}) * ${num(BOARD_WAX.hashScale)};
  return ${num(BOARD_WAX.roughAmp)} * (s - floor(s));
}
float iwBottomGlow(float dotNL, float nightAmt) {
  return pow(clamp(dotNL, 0.0, 1.0), ${num(BOARD_BOTTOM.glowPow)}) * mix(${num(BOARD_BOTTOM.dayGain)}, ${num(BOARD_BOTTOM.nightGain)}, clamp(nightAmt, 0.0, 1.0));
}
float iwRailRim(float dotNV, float lightSide, float nightAmt) {
  float fres = pow(1.0 - clamp(abs(dotNV), 0.0, 1.0), ${num(BOARD_RAIL_RIM.fresnelPow)});
  float lit = ${num(BOARD_RAIL_RIM.lightBias)} + ${num(1 - BOARD_RAIL_RIM.lightBias)} * clamp(lightSide, 0.0, 1.0);
  return fres * lit * mix(${num(BOARD_RAIL_RIM.dayGain)}, ${num(BOARD_RAIL_RIM.nightGain)}, clamp(nightAmt, 0.0, 1.0));
}
`;
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function sstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
