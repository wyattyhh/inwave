// Real-time atmosphere: sky/sea palette from the browser's local clock.
// Always sunny, no sun disc, no clouds. Night is moonlight with a
// brightness floor so waves stay readable. Pure function, unit-tested.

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

function hex(h: string): Rgb {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

interface Anchor extends Palette {
  hour: number;
}

// Palette stays on the current homepage teal axis (#062a3a -> #0e7a8a),
// moving along it with the hour; dusk warms toward gold, night cools
// toward moonlit blue with a floor under sea brightness.
const ANCHORS: Anchor[] = [
  {
    hour: 0, // deep night, moonlight
    skyTop: hex("#04121f"), skyHorizon: hex("#0d2c3d"),
    seaDeep: hex("#07222f"), seaShallow: hex("#11404f"),
    faceDark: hex("#0a2e3d"), foam: hex("#cfe3e8"), glitter: hex("#d9e8f2"),
    sunElevation: -1, starAlpha: 1,
  },
  {
    hour: 6, // sunrise
    skyTop: hex("#2c5a74"), skyHorizon: hex("#e8b48a"),
    seaDeep: hex("#0a3d52"), seaShallow: hex("#1a6a7d"),
    faceDark: hex("#0d4a5e"), foam: hex("#f4ece2"), glitter: hex("#ffd9a8"),
    sunElevation: 0, starAlpha: 0.15,
  },
  {
    hour: 12, // noon, glittering
    skyTop: hex("#3d8fb5"), skyHorizon: hex("#bfe3ec"),
    seaDeep: hex("#0a4a63"), seaShallow: hex("#1590a3"),
    faceDark: hex("#0b5a70"), foam: hex("#f2f8f8"), glitter: hex("#ffffff"),
    sunElevation: 1, starAlpha: 0,
  },
  {
    hour: 18, // sunset, golden sea
    skyTop: hex("#33566e"), skyHorizon: hex("#f0a868"),
    seaDeep: hex("#0b3a4a"), seaShallow: hex("#7d7a52"),
    faceDark: hex("#11424f"), foam: hex("#f7ead8"), glitter: hex("#ffcf8f"),
    sunElevation: 0, starAlpha: 0.1,
  },
  {
    hour: 24, // back to deep night
    skyTop: hex("#04121f"), skyHorizon: hex("#0d2c3d"),
    seaDeep: hex("#07222f"), seaShallow: hex("#11404f"),
    faceDark: hex("#0a2e3d"), foam: hex("#cfe3e8"), glitter: hex("#d9e8f2"),
    sunElevation: -1, starAlpha: 1,
  },
];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}
function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Palette for a local hour in [0, 24). */
export function paletteAtHour(hour: number): Palette {
  const h = ((hour % 24) + 24) % 24;
  let i = 0;
  while (i < ANCHORS.length - 2 && h >= (ANCHORS[i + 1]?.hour ?? 24)) i++;
  const a = ANCHORS[i]!;
  const b = ANCHORS[i + 1]!;
  const t = smooth((h - a.hour) / (b.hour - a.hour));
  return {
    skyTop: lerpRgb(a.skyTop, b.skyTop, t),
    skyHorizon: lerpRgb(a.skyHorizon, b.skyHorizon, t),
    seaDeep: lerpRgb(a.seaDeep, b.seaDeep, t),
    seaShallow: lerpRgb(a.seaShallow, b.seaShallow, t),
    faceDark: lerpRgb(a.faceDark, b.faceDark, t),
    foam: lerpRgb(a.foam, b.foam, t),
    glitter: lerpRgb(a.glitter, b.glitter, t),
    sunElevation: lerp(a.sunElevation, b.sunElevation, t),
    starAlpha: lerp(a.starAlpha, b.starAlpha, t),
  };
}

/** Palette for a Date, using local time. `hourOverride` is the ?time= review hook. */
export function paletteAt(date: Date, hourOverride?: number): Palette {
  const hour = hourOverride ?? date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
  return paletteAtHour(hour);
}
