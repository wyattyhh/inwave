// Real-time atmosphere: sky/sea palette from the browser's local clock.
// Always sunny, no clouds, no sun disc. Noon is bright teal, dusk warms the
// low sun on the same teal axis, night is moonlit blue with a brightness
// floor so the wave face, board and whitewater stay readable. Pure function.
//
// Palette RGB values are linear scene colours (Three.js working space), not
// display hex. The readability floors and ceilings are asserted in tests.
//
// Curve design notes (dusk-fix round):
// - The horizon red no longer falls off a cliff after the DUSK anchor. A
//   LATE_DUSK ember anchor at 19.0 carries the warm remnant so the red decays
//   in two eased stages (18.2 -> 19.0 -> 20.0) instead of one plunge.
// - sunElevation is no longer anchor-mixed with the colours. It follows a
//   dedicated solar arc: a half-cosine dome across the day (horizon -> noon ->
//   horizon, zero slope at all three points) and a quarter-sine descent to
//   midnight on each side. C1 everywhere; exactly 1 at noon, -1 at midnight.
// - A readability floor runs on every returned palette: seaDeep, seaShallow,
//   faceDark and foam are lifted (hue-preserving scale-up) if their luminance
//   drops below the night minimums, so the invariant holds at any hour and
//   under any tuning, not only at the anchor values.

export type Rgb = readonly [number, number, number];

export interface Palette {
  skyTop: Rgb;
  skyHorizon: Rgb;
  seaDeep: Rgb;
  seaShallow: Rgb;
  faceDark: Rgb;
  foam: Rgb;
  glitter: Rgb;
  sunElevation: number; // -1 (midnight) .. 1 (noon), smooth solar arc
  starAlpha: number; // 0 day .. 1 deep night
}

/** Live tune modifiers from Params (defaults are neutral 1). */
export interface PaletteTuning {
  nightLift?: number;
  sunsetWarmth?: number;
}

/** Anchor palettes carry the colours and star alpha; the sun comes from solarElevation. */
type PaletteColors = Omit<Palette, "sunElevation">;

interface Anchor {
  hour: number;
  palette: PaletteColors;
}

const NIGHT: PaletteColors = {
  // Deep indigo/navy night sea (Wyatt 2027-01-02): the old cyan-grey
  // anchors read as flat grey-blue under the moon. Blue now dominates the
  // green channel and the water stays saturated, while the readability
  // floor still lifts every anchor to its minimum luminance (so the wave
  // shoulder, face and foam stay readable without a flat grey wash).
  skyTop: [0.008, 0.024, 0.068],
  skyHorizon: [0.030, 0.075, 0.170],
  seaDeep: [0.016, 0.048, 0.140],
  seaShallow: [0.034, 0.112, 0.310],
  faceDark: [0.010, 0.034, 0.100],
  // Moonlit foam: cool silver-blue, capped below glare.
  foam: [0.32, 0.42, 0.53],
  glitter: [0.66, 0.79, 0.98],
  starAlpha: 1,
};

const DAWN: PaletteColors = {
  skyTop: [0.09, 0.21, 0.31],
  skyHorizon: [0.74, 0.48, 0.31],
  seaDeep: [0.02, 0.10, 0.14],
  seaShallow: [0.10, 0.20, 0.20],
  faceDark: [0.03, 0.055, 0.065],
  foam: [0.78, 0.75, 0.68],
  glitter: [1.0, 0.68, 0.36],
  starAlpha: 0.12,
};

const MORNING: PaletteColors = {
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
  starAlpha: 0,
};

const NOON: PaletteColors = {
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
  starAlpha: 0,
};

const DUSK: PaletteColors = {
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
  starAlpha: 0.05,
};

const LATE_DUSK: PaletteColors = {
  // Ember anchor between DUSK and NIGHT. Without it the horizon red fell
  // 0.95 -> 0.03 inside one segment: a sudden colour pop right after sunset.
  // Carrying the warm remnant here splits the decay so the red loses at most
  // ~0.05 per 6 minutes (was ~0.09) while green/blue cool toward moonlight.
  skyTop: [0.05, 0.09, 0.15],
  skyHorizon: [0.65, 0.28, 0.16],
  seaDeep: [0.028, 0.080, 0.104],
  seaShallow: [0.13, 0.18, 0.16],
  faceDark: [0.024, 0.044, 0.056],
  foam: [0.54, 0.55, 0.50],
  glitter: [0.80, 0.70, 0.58],
  starAlpha: 0.35,
};

const ANCHORS: readonly Anchor[] = [
  { hour: 0, palette: NIGHT },
  { hour: 4.8, palette: NIGHT },
  { hour: 6.4, palette: DAWN },
  { hour: 8, palette: MORNING },
  { hour: 12, palette: NOON },
  { hour: 16.2, palette: NOON },
  { hour: 18.2, palette: DUSK },
  { hour: 19.1, palette: LATE_DUSK },
  { hour: 21.0, palette: NIGHT },
  { hour: 24, palette: NIGHT },
];

// Solar arc hours. Sunrise/sunset sit just outside the DAWN (6.4) and DUSK
// (18.2) anchors so the sun is a hair above the horizon at those palettes,
// matching the previously anchor-mixed values (0.03 / 0.025).
const SUNRISE = 6.3;
const SUNSET = 18.3;
const NOON_HOUR = 12;

/**
 * Smooth solar elevation: half-cosine dome over the day, quarter-sine descent
 * to -1 at midnight on each side. Zero slope at horizon crossings, noon and
 * midnight; exactly 1 at noon and -1 at midnight.
 */
function solarElevation(h: number): number {
  if (h >= SUNRISE && h <= SUNSET) {
    const t =
      h <= NOON_HOUR ? (NOON_HOUR - h) / (NOON_HOUR - SUNRISE) : (h - NOON_HOUR) / (SUNSET - NOON_HOUR);
    return Math.cos((Math.PI / 2) * t);
  }
  // Night: hours since sunset, wrapping past midnight toward sunrise.
  const hn = h > SUNSET ? h - SUNSET : h + 24 - SUNSET;
  const duskLen = 24 - SUNSET;
  if (hn <= duskLen) return -Math.sin((Math.PI / 2) * (hn / duskLen));
  return -Math.cos((Math.PI / 2) * ((hn - duskLen) / SUNRISE));
}

// Night readability floors (linear luminance). Asserted for every hour in
// tests; applyReadabilityFloor lifts any palette that dips below them.
const FLOOR_SEA_DEEP = 0.05;
const FLOOR_SEA_SHALLOW = 0.12;
const FLOOR_FACE_DARK = 0.03;
const FLOOR_FOAM = 0.3;

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
}
function mixPalette(a: PaletteColors, b: PaletteColors, t: number): PaletteColors {
  return {
    skyTop: mixRgb(a.skyTop, b.skyTop, t),
    skyHorizon: mixRgb(a.skyHorizon, b.skyHorizon, t),
    seaDeep: mixRgb(a.seaDeep, b.seaDeep, t),
    seaShallow: mixRgb(a.seaShallow, b.seaShallow, t),
    faceDark: mixRgb(a.faceDark, b.faceDark, t),
    foam: mixRgb(a.foam, b.foam, t),
    glitter: mixRgb(a.glitter, b.glitter, t),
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

export function luminance(rgb: Rgb): number {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

/** Hue-preserving lift: scale channels together until luminance reaches min. */
function liftToFloor(rgb: Rgb, minLum: number): Rgb {
  const l = luminance(rgb);
  if (l >= minLum || l <= 0) return rgb;
  return scaleRgb(rgb, minLum / l);
}

function applyReadabilityFloor(p: Palette): Palette {
  return {
    ...p,
    seaDeep: liftToFloor(p.seaDeep, FLOOR_SEA_DEEP),
    seaShallow: liftToFloor(p.seaShallow, FLOOR_SEA_SHALLOW),
    faceDark: liftToFloor(p.faceDark, FLOOR_FACE_DARK),
    foam: liftToFloor(p.foam, FLOOR_FOAM),
  };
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

/** Palette for a local hour in [0, 24). */
export function paletteAtHour(hour: number, tuning?: PaletteTuning): Palette {
  const h = ((hour % 24) + 24) % 24;
  let i = 0;
  while (i < ANCHORS.length - 2 && h >= (ANCHORS[i + 1]?.hour ?? 24)) i++;
  const a = ANCHORS[i]!;
  const b = ANCHORS[i + 1]!;
  const t = smooth(clamp01((h - a.hour) / (b.hour - a.hour)));
  const base: Palette = { ...mixPalette(a.palette, b.palette, t), sunElevation: solarElevation(h) };
  return applyReadabilityFloor(applyTuning(base, h, tuning));
}

/** Palette for a Date, using local time. `hourOverride` is the ?time= review hook. */
export function paletteAt(date: Date, hourOverride?: number, tuning?: PaletteTuning): Palette {
  const hour = hourOverride ?? date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
  return paletteAtHour(hour, tuning);
}
