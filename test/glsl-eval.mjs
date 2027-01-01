// Minimal evaluator for the disciplined GLSL subset emitted by
// src/render/wave-glsl.ts. Used only by tests to numerically compare the
// generated GPU surface functions against the CPU wave core.

export function glslToJs(glsl) {
  let src = glsl.replace(/\/\/[^\n]*/g, "");
  src = src.replace(/^\s*uniform\s+[^;]+;\s*$/gm, "");
  src = src.replace(/^\s*(precision|varying)\s+[^;]+;\s*$/gm, "");
  src = src.replace(
    /^(\s*)(float|vec2|vec4|int|void)\s+(\w+)\s*\(([^)]*)\)\s*\{/gm,
    (_m, ind, _ret, name, params) => {
      const cleaned = params
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => p.replace(/^(float|vec2|vec4|int|out)\s+/, ""))
        .join(", ");
      return `${ind}function ${name}(${cleaned}) {`;
    },
  );
  src = src.replace(/for\s*\(\s*int\s+(\w+)\s*=/g, "for (let $1 =");
  src = src.replace(/^(\s*)(float|vec2|vec4|int)\s+(\w+)\s*=/gm, "$1let $3 =");
  src = src.replace(/\bvec2\(/g, "V2(").replace(/\bvec4\(/g, "V4(");
  return src;
}

const V2 = (x, y) => ({ x, y });
const V4 = (x, y, z, w) =>
  y === undefined ? { x, y: x, z: x, w: x } : { x, y, z, w };
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const mix = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Build a JS object exposing the generated GLSL functions. */
export function compileGlsl(glsl, uniforms) {
  const js = glslToJs(glsl);
  const names = [
    "V2",
    "V4",
    "clamp",
    "mix",
    "smoothstep",
    "max",
    "min",
    "exp",
    "abs",
    "sqrt",
    "floor",
    "fract",
    "sin",
    "cos",
    "tan",
    "pow",
    "step",
    "length",
    "dot",
    "uWaveCore",
    "uWavePeel",
    "uWaveMisc",
    "uWaveCap",
    "uWaveCount",
  ];
  const values = [
    V2,
    V4,
    clamp,
    mix,
    smoothstep,
    Math.max,
    Math.min,
    Math.exp,
    Math.abs,
    Math.sqrt,
    Math.floor,
    (x) => x - Math.floor(x),
    Math.sin,
    Math.cos,
    Math.tan,
    Math.pow,
    (edge, x) => (x < edge ? 0 : 1),
    (v) => Math.hypot(v.x, v.y, v.z ?? 0),
    (a, b) => a.x * b.x + a.y * b.y + (a.z ?? 0) * (b.z ?? 0),
    uniforms.core,
    uniforms.peel,
    uniforms.misc,
    uniforms.cap ?? Array(64).fill(1),
    uniforms.count,
  ];
  const code =
    js +
    "\nreturn { sampleFieldGlsl, sampleFieldInfoGlsl, waveInfoGlsl, waveCrestGlsl, baseHeight };";
  const factory = new Function(...names, code);
  return factory(...values);
}
