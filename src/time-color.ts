// Real-time atmosphere: sky/sea palette from the browser's local clock.
// Always sunny, no clouds, no sun disc. Noon is bright teal, dusk warms the
// low sun on the same teal axis, night is moonlit blue with a brightness
// floor so the wave face, board and whitewater stay readable. Pure function.
//
// Palette RGB values are linear scene colours (Three.js working space), not
// display hex. The readability floors and ceilings are asserted in tests.

export type Rgb = readonly [number, number, number];

export interface Palette {
  skyTop: Rgb;
  skyHorizon: Rgb;
  seaDeep: Rgb;
  seaShallow: Rgb;
  faceDark: Rgb;
  foam: Rgb;
  glitter: Rgb;
  sunElevation: number; // -1 (midnight) .. 1 (noon), coarse curve
  starAlpha: number; // 0 day .. 1 deep night
}

/** Live tune modifiers from Params (defaults are neutral 1). */
export interface PaletteTuning {
  nightLift?: number;
  sunsetWarmth?: number;
}

interface Anchor {
  hour: number;
  palette: Palette;
}

const NIGHT: Palette = {
  skyTop: [0.010, 0.032, 0.064],
  skyHorizon: [0.032, 0.100, 0.148],
  // Moonlit brightness floor: deep but never black; shallow water carries
  // the shoulder silhouette, foam is bright enough to read without glare.
  seaDeep: [0.024, 0.086, 0.116],
  seaShallow: [0.048, 0.182, 0.222],
  faceDark: [0.016, 0.056, 0.078],
  foam: [0.34, 0.44, 0.50],
  glitter: [0.62, 0.76, 0.86],
  sunElevation: -1,
  starAlpha: 1,
};

const DAWN: Palette = {
  skyTop: [0.09, 0.21, 0.31],
  skyHorizon: [0.74, 0.48, 0.31],
  seaDeep: [0.02, 0.10, 0.14],
  seaShallow: [0.10, 0.20, 0.20],
  faceDark: [0.03, 0.055, 0.065],
  foam: [0.78, 0.75, 0.68],
  glitter: [1.0, 0.68, 0.36],
  sunElevation: 0.03,
  starAlpha: 0.12,
};

const MORNING: Palette = {
  // Visual audit 2026-12-31 (review strip h=09): the old skyTop [0.11,0.40,0.60]
  // sat so close to skyHorizon that the in-frame sky rendered as one flat pale
  // wash (screen sRGB top ~ (170,210,224) vs horizon ~ (176,214,227)). The sky
  // dome samples skyTop with only ~50% weight at the top of the camera frame,
  // so the anchor gap must be large to read as a gradient. Deepened top toward
  // azure, horizon trimmed so the horizon is light but not a white sheet.
  skyTop: [0.03, 0.17, 0.46],
  skyHorizon: [0.48, 0.73, 0.80],
  seaDeep: [0.012, 0.125, 0.22],
  seaShallow: [0.028, 0.275, 0.385],
  faceDark: [0.01, 0.09, 0.16],
  foam: [0.91, 0.93, 0.89],
  glitter: [1.0, 0.94, 0.78],
  sunElevation: 0.42,
  starAlpha: 0,
};

const NOON: Palette = {
  // Visual audit 2026-12-31 (review strip h=12/15): "bright teal noon" was
  // rendering as a near-uniform pale sheet (screen sRGB ~ (173,214,230) top,
  // (178,216,230) horizon — almost no gradient). Same cause as MORNING: the
  // dome profile samples skyTop weakly in-frame, so the top anchor needs a
  // deep saturated teal-blue and a slightly dimmer horizon to keep the noon
  // identity and vertical depth. Sea/foam/glitter anchors unchanged (passed).
  skyTop: [0.022, 0.18, 0.51],
  skyHorizon: [0.50, 0.76, 0.83],
  seaDeep: [0.01, 0.135, 0.255],
  seaShallow: [0.024, 0.32, 0.45],
  faceDark: [0.008, 0.095, 0.18],
  foam: [0.93, 0.95, 0.91],
  glitter: [1.0, 0.98, 0.88],
  sunElevation: 1,
  starAlpha: 0,
};

const DUSK: Palette = {
  skyTop: [0.095, 0.16, 0.25],
  skyHorizon: [0.95, 0.49, 0.18],
  // Warm low sun: deep teal stays, shallow water carries bronze/gold, wave
  // shoulder is a warm dark silhouette with a readable lip, foam is warm
  // cream (capped below blown white) instead of a glare sheet.
  seaDeep: [0.032, 0.072, 0.088],
  seaShallow: [0.25, 0.175, 0.085],
  faceDark: [0.036, 0.029, 0.032],
  foam: [0.78, 0.66, 0.50],
  glitter: [1.0, 0.62, 0.26],
  sunElevation: 0.025,
  starAlpha: 0.05,
};

const ANCHORS: readonly Anchor[] = [
  { hour: 0, palette: NIGHT },
  { hour: 4.8, palette: NIGHT },
  { hour: 6.4, palette: DAWN },
  { hour: 8, palette: MORNING },
  { hour: 12, palette: NOON },
  { hour: 16.2, palette: NOON },
  { hour: 18.2, palette: DUSK },
  { hour: 19.7, palette: NIGHT },
  { hour: 24, palette: NIGHT },
];

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
}
function mixPalette(a: Palette, b: Palette, t: number): Palette {
  return {
    skyTop: mixRgb(a.skyTop, b.skyTop, t),
    skyHorizon: mixRgb(a.skyHorizon, b.skyHorizon, t),
    seaDeep: mixRgb(a.seaDeep, b.seaDeep, t),
    seaShallow: mixRgb(a.seaShallow, b.seaShallow, t),
    faceDark: mixRgb(a.faceDark, b.faceDark, t),
    foam: mixRgb(a.foam, b.foam, t),
    glitter: mixRgb(a.glitter, b.glitter, t),
    sunElevation: mix(a.sunElevation, b.sunElevation, t),
    starAlpha: mix(a.starAlpha, b.starAlpha, t),
  };
}
function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}
function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
function scaleRgb(rgb: Rgb, s: number, max = 1): Rgb {
  return [Math.min(max, rgb[0] * s), Math.min(max, rgb[1] * s), Math.min(max, rgb[2] * s)];
}
function warmRgb(rgb: Rgb, amount: number, max = 1): Rgb {
  // amount 1 is neutral; >1 pushes red/yellow, <1 cools toward blue.
  const r = rgb[0] * (1 + (amount - 1) * 0.22);
  const g = rgb[1] * (1 + (amount - 1) * 0.08);
  const b = rgb[2] * (1 - (amount - 1) * 0.18);
  return [Math.min(max, Math.max(0, r)), Math.min(max, Math.max(0, g)), Math.min(max, Math.max(0, b))];
}

function applyTuning(base: Palette, hour: number, tuning?: PaletteTuning): Palette {
  const nightLift = tuning?.nightLift ?? 1;
  const sunsetWarmth = tuning?.sunsetWarmth ?? 1;
  let out = base;
  if (Math.abs(nightLift - 1) > 1e-6) {
    const nightFactor = clamp01(out.starAlpha);
    const lift = 1 + (nightLift - 1) * nightFactor;
    out = {
      ...out,
      seaDeep: scaleRgb(out.seaDeep, lift),
      seaShallow: scaleRgb(out.seaShallow, lift),
      faceDark: scaleRgb(out.faceDark, lift),
      // Keep foam below glare even if nightLift is pushed high.
      foam: scaleRgb(out.foam, lift, 0.78),
    };
  }
  if (Math.abs(sunsetWarmth - 1) > 1e-6) {
    // Dusk bell around 18:12, zero in full day or deep night.
    const dist = Math.min(Math.abs(hour - 18.2), 24 - Math.abs(hour - 18.2));
    const dusk = clamp01(1 - dist / 2.4);
    const w = 1 + (sunsetWarmth - 1) * dusk;
    out = {
      ...out,
      skyHorizon: warmRgb(out.skyHorizon, w),
      seaShallow: warmRgb(out.seaShallow, w),
      faceDark: warmRgb(out.faceDark, w),
      foam: warmRgb(out.foam, 1 + (sunsetWarmth - 1) * dusk * 0.7, 0.84),
      glitter: warmRgb(out.glitter, w),
    };
  }
  return out;
}

export function luminance(rgb: Rgb): number {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

/** Palette for a local hour in [0, 24). */
export function paletteAtHour(hour: number, tuning?: PaletteTuning): Palette {
  const h = ((hour % 24) + 24) % 24;
  let i = 0;
  while (i < ANCHORS.length - 2 && h >= (ANCHORS[i + 1]?.hour ?? 24)) i++;
  const a = ANCHORS[i]!;
  const b = ANCHORS[i + 1]!;
  const t = smooth(clamp01((h - a.hour) / (b.hour - a.hour)));
  const base = mixPalette(a.palette, b.palette, t);
  return applyTuning(base, h, tuning);
}

/** Palette for a Date, using local time. `hourOverride` is the ?time= review hook. */
export function paletteAt(date: Date, hourOverride?: number, tuning?: PaletteTuning): Palette {
  const hour = hourOverride ?? date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
  return paletteAtHour(hour, tuning);
}
