// Board deck identity: pure data, layout geometry, tone model and the prone
// player-view projection helpers. Zero DOM or Three.js imports so the deck
// texture authoring (src/scene.ts), the ?tune controls and the acceptance
// suite (test/board-identity.test.mjs) all read the same descriptor.
//
// The deck is a classic minimal fibreglass funboard:
//   - warm ivory base (#e9e4d4), deliberately distinct in hue/chroma from
//     the rider's skin tone (0xc98f6c) so the deck never reads as a beige slab
//   - deep-teal resin rail bands (#1f4650 family, ~12 cm each side) with a
//     cream pinstripe
//   - wide maple centre stringer (12 px ~ 13 mm) with darker edge lines
//   - deep-navy nose block, teal chevron and a subtle traction pad forward
//   - a cream logo panel carrying the owner's /logo.webp art unmodified
//
// Canvas mapping mirrors the welded deck UVs in src/scene.ts:
//   u = x / width + 0.5, v = -z / length + 0.5; CanvasTexture flipY means
//   canvas y = (z / length + 0.5) * height (y = 0 is the nose at z = -1.17).

import { BOARD_DIMS } from "./board-physics.ts";
import { boardFramePoint, deckSurfaceY } from "./body-pose.ts";

export type Rgb = readonly [number, number, number];

export interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}

export interface DeckRect {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  readonly radius: number;
}

/** Canvas resolution of the deck texture. */
export const DECK_CANVAS = { width: 512, height: 2048 } as const;

/** Physical deck dimensions (mirrors src/board-physics.ts BOARD_DIMS). */
export const DECK_BOARD = {
  widthM: BOARD_DIMS.width,
  lengthM: BOARD_DIMS.length,
} as const;

export function deckCanvasFromBoard(x: number, z: number): CanvasPoint {
  return {
    x: (x / DECK_BOARD.widthM + 0.5) * DECK_CANVAS.width,
    y: (z / DECK_BOARD.lengthM + 0.5) * DECK_CANVAS.height,
  };
}

export function deckBoardFromCanvas(cx: number, cy: number): { x: number; z: number } {
  return {
    x: (cx / DECK_CANVAS.width - 0.5) * DECK_BOARD.widthM,
    z: (cy / DECK_CANVAS.height - 0.5) * DECK_BOARD.lengthM,
  };
}

/** sRGB hex palette used by the deck texture and the tone tests. */
export const DECK_PALETTE = {
  base: "#e9e4d4",
  rail: "#1f4650",
  railPin: "#f0ebdb",
  noseBlock: "#163b48",
  chevron: "#1f4650",
  stringer: "#b58a55",
  stringerEdge: "#7f5f39",
  traction: "#5b7478",
  tractionRib: "#8a9c9c",
  panel: "#f2eddf",
  panelBorder: "#1f4650",
} as const;

export type DeckRegion =
  | "out"
  | "base"
  | "panel"
  | "rail"
  | "railPin"
  | "stringer"
  | "noseBlock"
  | "chevron"
  | "traction"
  | "wear";

/** Representative visible colour of each region (sRGB hex). */
export const DECK_REGION_COLOURS: Readonly<Record<Exclude<DeckRegion, "out">, string>> = {
  base: DECK_PALETTE.base,
  panel: DECK_PALETTE.panel,
  rail: DECK_PALETTE.rail,
  railPin: DECK_PALETTE.railPin,
  stringer: DECK_PALETTE.stringer,
  noseBlock: DECK_PALETTE.noseBlock,
  chevron: DECK_PALETTE.chevron,
  traction: DECK_PALETTE.traction,
  /** Worn wax: slightly brighter matte ivory vs the fresh waxed base. */
  wear: "#ddd6c2",
};

/**
 * Deck layout in canvas pixels (512 x 2048; ~931 px/m across, ~875 px/m along).
 * Kept here so the texture painter and the acceptance tests cannot drift.
 */
export const DECK_LAYOUT = {
  /** 120 px across ~ 12.9 cm teal resin rail band, following the outline. */
  railBandPx: 120,
  /** Cream pinstripe sits 96..104 px inside the outline (~1 cm, leaving teal rim). */
  railPinInsetPx: 96,
  railPinWidthPx: 8,
  /** 12 px wide maple stringer ~ 12.9 mm. */
  stringerX: 250,
  stringerWidthPx: 12,
  stringerEdgePx: 2,
  /** Deep-navy nose block over z -1.17..-1.00. */
  noseBlockY1: 150,
  /** Subtle traction pad over z -1.00..-0.85. */
  traction: { x0: 166, x1: 346, y0: 150, y1: 282, radius: 24, ribs: 5 },
  /** Teal chevron between traction pad and logo panel (z ~ -0.79..-0.71). */
  chevron: {
    apexX: 256,
    apexY: 332,
    leftX: 118,
    leftY: 402,
    rightX: 394,
    rightY: 402,
    strokePx: 26,
  },
  /** Cream logo panel over the visible near-camera deck (z ~ -0.64..-0.42). */
  panel: { x0: 22, x1: 490, y0: 462, y1: 660, radius: 18, borderPx: 5 },
  /** Owner logo /logo.webp (900x225, 4:1) drawn unmodified at 448x112. */
  logo: { x: 32, y: 486, w: 448, h: 112, aspect: 4 },
} as const;

/**
 * Deterministic wax grain, painted procedurally over the whole deck (and
 * re-painted over the logo once it loads, so the mark reads as printed
 * under the waxed surface). Seeded, so captures and tests are stable.
 */
export const DECK_GRAIN = {
  seed: 20270102,
  specks: 2600,
  blotches: 110,
  darkAlpha: 0.055,
  lightAlpha: 0.05,
} as const;

/**
 * Worn-wax zones: where the body presses the deck, the wax reads matte and
 * slightly brighter (worn smooth). front = prone chest + standing front
 * foot (the same board zone), back = standing back foot. Canvas pixels.
 */
export const DECK_WEAR = {
  front: { x0: 198, x1: 314, y0: 1163, y1: 1456, radius: 52 },
  back: { x0: 204, x1: 308, y0: 1512, y1: 1741, radius: 48 },
  /** Overall strength of the worn-wax read (texture painter + tests). */
  strength: 0.9,
  /** Soft falloff width in canvas px around each zone. */
  falloffPx: 34,
} as const;

/**
 * Worn-wax amount 0..1 at a deck canvas point: 1 inside a wear zone,
 * fading to 0 over DECK_WEAR.falloffPx outside it.
 */
export function deckWearAmountAt(cx: number, cy: number): number {
  let best = 0;
  for (const zone of [DECK_WEAR.front, DECK_WEAR.back] as const) {
    const r = zone.radius;
    const dx =
      cx < zone.x0 + r ? zone.x0 + r - cx : cx > zone.x1 - r ? cx - (zone.x1 - r) : 0;
    const dy =
      cy < zone.y0 + r ? zone.y0 + r - cy : cy > zone.y1 - r ? cy - (zone.y1 - r) : 0;
    const dist = Math.hypot(dx, dy) - r;
    best = Math.max(best, 1 - smoothstep(dist, 0, DECK_WEAR.falloffPx));
  }
  return best;
}

// ---------------------------------------------------------------------------
// Outline path (same template as the welded board shape, in canvas space)
// ---------------------------------------------------------------------------

export type DeckPathCommand =
  | { readonly kind: "move"; readonly x: number; readonly y: number }
  | {
      readonly kind: "bezier";
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly kind: "quadratic";
      readonly x1: number;
      readonly y1: number;
      readonly x: number;
      readonly y: number;
    };

function shapeToCanvas(sx: number, sy: number): CanvasPoint {
  // Shape +y is the nose (-z); canvas y = 0 is the nose.
  return {
    x: (sx / DECK_BOARD.widthM + 0.5) * DECK_CANVAS.width,
    y: (0.5 - sy / DECK_BOARD.lengthM) * DECK_CANVAS.height,
  };
}

function buildOutlineCommands(): readonly DeckPathCommand[] {
  const halfW = DECK_BOARD.widthM / 2;
  const halfL = DECK_BOARD.lengthM / 2;
  const p0 = shapeToCanvas(0, halfL);
  const c1 = shapeToCanvas(halfW * 0.82, halfL * 0.985);
  const c2 = shapeToCanvas(halfW, halfL * 0.72);
  const p1 = shapeToCanvas(halfW, halfL * 0.3);
  const c3 = shapeToCanvas(halfW, -halfL * 0.25);
  const c4 = shapeToCanvas(halfW * 0.88, -halfL * 0.78);
  const p2 = shapeToCanvas(halfW * 0.55, -halfL * 0.985);
  const q1 = shapeToCanvas(0, -halfL * 1.01);
  const p3 = shapeToCanvas(-halfW * 0.55, -halfL * 0.985);
  const c5 = shapeToCanvas(-halfW * 0.88, -halfL * 0.78);
  const c6 = shapeToCanvas(-halfW, -halfL * 0.25);
  const p4 = shapeToCanvas(-halfW, halfL * 0.3);
  const c7 = shapeToCanvas(-halfW, halfL * 0.72);
  const c8 = shapeToCanvas(-halfW * 0.82, halfL * 0.985);
  return Object.freeze([
    { kind: "move", x: p0.x, y: p0.y },
    { kind: "bezier", x1: c1.x, y1: c1.y, x2: c2.x, y2: c2.y, x: p1.x, y: p1.y },
    { kind: "bezier", x1: c3.x, y1: c3.y, x2: c4.x, y2: c4.y, x: p2.x, y: p2.y },
    { kind: "quadratic", x1: q1.x, y1: q1.y, x: p3.x, y: p3.y },
    { kind: "bezier", x1: c5.x, y1: c5.y, x2: c6.x, y2: c6.y, x: p4.x, y: p4.y },
    { kind: "bezier", x1: c7.x, y1: c7.y, x2: c8.x, y2: c8.y, x: p0.x, y: p0.y },
  ]);
}

export const DECK_OUTLINE_COMMANDS: readonly DeckPathCommand[] = buildOutlineCommands();

export interface DeckPathSink {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(
    cx1: number,
    cy1: number,
    cx2: number,
    cy2: number,
    x: number,
    y: number,
  ): void;
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void;
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void;
  closePath(): void;
}

/** Trace the exact deck outline onto any 2D path sink (CanvasRenderingContext2D). */
export function traceDeckOutline(
  ctx: DeckPathSink,
  commands: readonly DeckPathCommand[] = DECK_OUTLINE_COMMANDS,
): void {
  for (const cmd of commands) {
    if (cmd.kind === "move") {
      ctx.moveTo(cmd.x, cmd.y);
    } else if (cmd.kind === "bezier") {
      ctx.bezierCurveTo(cmd.x1, cmd.y1, cmd.x2, cmd.y2, cmd.x, cmd.y);
    } else {
      ctx.quadraticCurveTo(cmd.x1, cmd.y1, cmd.x, cmd.y);
    }
  }
}

/** Trace a circular-cornered rectangle (same geometry as the region test). */
export function traceRoundedRect(ctx: DeckPathSink, rect: DeckRect): void {
  const { x0, x1, y0, y1, radius: r } = rect;
  ctx.moveTo(x0 + r, y0);
  ctx.lineTo(x1 - r, y0);
  ctx.arcTo(x1, y0, x1, y0 + r, r);
  ctx.lineTo(x1, y1 - r);
  ctx.arcTo(x1, y1, x1 - r, y1, r);
  ctx.lineTo(x0 + r, y1);
  ctx.arcTo(x0, y1, x0, y1 - r, r);
  ctx.lineTo(x0, y0 + r);
  ctx.arcTo(x0, y0, x0 + r, y0, r);
  ctx.closePath();
}

function sampleCubic(p0: CanvasPoint, c1: CanvasPoint, c2: CanvasPoint, p1: CanvasPoint, t: number): CanvasPoint {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return { x: a * p0.x + b * c1.x + c * c2.x + d * p1.x, y: a * p0.y + b * c1.y + c * c2.y + d * p1.y };
}

function sampleQuadratic(p0: CanvasPoint, c: CanvasPoint, p1: CanvasPoint, t: number): CanvasPoint {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * c.x + t * t * p1.x,
    y: u * u * p0.y + 2 * u * t * c.y + t * t * p1.y,
  };
}

/** Flatten the outline to a closed polygon (canvas coordinates). */
export function flattenDeckOutline(segmentsPerCurve = 24): readonly CanvasPoint[] {
  const points: CanvasPoint[] = [];
  let cur: CanvasPoint = { x: 0, y: 0 };
  let start: CanvasPoint = { x: 0, y: 0 };
  for (const cmd of DECK_OUTLINE_COMMANDS) {
    if (cmd.kind === "move") {
      cur = { x: cmd.x, y: cmd.y };
      start = cur;
      points.push(cur);
    } else if (cmd.kind === "bezier") {
      const c1 = { x: cmd.x1, y: cmd.y1 };
      const c2 = { x: cmd.x2, y: cmd.y2 };
      const end = { x: cmd.x, y: cmd.y };
      for (let i = 1; i <= segmentsPerCurve; i++) {
        points.push(sampleCubic(cur, c1, c2, end, i / segmentsPerCurve));
      }
      cur = end;
    } else {
      const c = { x: cmd.x1, y: cmd.y1 };
      const end = { x: cmd.x, y: cmd.y };
      for (let i = 1; i <= segmentsPerCurve; i++) {
        points.push(sampleQuadratic(cur, c, end, i / segmentsPerCurve));
      }
      cur = end;
    }
  }
  if (points.length > 0 && start.x === cur.x && start.y === cur.y) points.pop();
  return Object.freeze(points);
}

export const DECK_OUTLINE_POINTS: readonly CanvasPoint[] = flattenDeckOutline(24);

const CENTER_X = DECK_CANVAS.width / 2;

function outlineHalfWidthPx(cy: number): number {
  const pts = DECK_OUTLINE_POINTS;
  let maxAbs = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    if ((a.y <= cy && b.y > cy) || (b.y <= cy && a.y > cy)) {
      const t = (cy - a.y) / (b.y - a.y);
      const x = a.x + (b.x - a.x) * t;
      maxAbs = Math.max(maxAbs, Math.abs(x - CENTER_X));
    }
  }
  return maxAbs;
}

function isInsideDeck(cx: number, cy: number): boolean {
  if (cy < 0 || cy > DECK_CANVAS.height) return false;
  return Math.abs(cx - CENTER_X) <= outlineHalfWidthPx(cy);
}

function distanceToOutlinePx(cx: number, cy: number): number {
  const pts = DECK_OUTLINE_POINTS;
  let best = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 <= 1e-9) continue;
    let t = ((cx - a.x) * dx + (cy - a.y) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(cx - (a.x + dx * t), cy - (a.y + dy * t));
    if (d < best) best = d;
  }
  return best;
}

function insideRoundedRect(cx: number, cy: number, rect: { x0: number; x1: number; y0: number; y1: number; radius: number }): boolean {
  if (cx < rect.x0 || cx > rect.x1 || cy < rect.y0 || cy > rect.y1) return false;
  const r = rect.radius;
  const dx = cx < rect.x0 + r ? rect.x0 + r - cx : cx > rect.x1 - r ? cx - (rect.x1 - r) : 0;
  const dy = cy < rect.y0 + r ? rect.y0 + r - cy : cy > rect.y1 - r ? cy - (rect.y1 - r) : 0;
  return dx * dx + dy * dy <= r * r;
}

function pointSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-9) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

/** Classify a canvas point into the top-most painted deck region. */
export function deckRegionAt(cx: number, cy: number): DeckRegion {
  if (!isInsideDeck(cx, cy)) return "out";
  const panel = DECK_LAYOUT.panel;
  if (insideRoundedRect(cx, cy, panel)) return "panel";
  const d = distanceToOutlinePx(cx, cy);
  if (d <= DECK_LAYOUT.railBandPx) {
    if (d >= DECK_LAYOUT.railPinInsetPx && d <= DECK_LAYOUT.railPinInsetPx + DECK_LAYOUT.railPinWidthPx) {
      return "railPin";
    }
    return "rail";
  }
  if (insideRoundedRect(cx, cy, DECK_LAYOUT.traction)) return "traction";
  if (
    cx >= DECK_LAYOUT.stringerX &&
    cx <= DECK_LAYOUT.stringerX + DECK_LAYOUT.stringerWidthPx
  ) {
    return "stringer";
  }
  // Worn-wax zones sit under the stringer line but above the plain base:
  // the body-pressed patches read as their own region in the tests.
  if (deckWearAmountAt(cx, cy) > 0.5) return "wear";
  if (cy < DECK_LAYOUT.noseBlockY1) return "noseBlock";
  const ch = DECK_LAYOUT.chevron;
  const halfStroke = ch.strokePx / 2;
  if (
    pointSegmentDistance(cx, cy, ch.leftX, ch.leftY, ch.apexX, ch.apexY) <= halfStroke ||
    pointSegmentDistance(cx, cy, ch.apexX, ch.apexY, ch.rightX, ch.rightY) <= halfStroke
  ) {
    return "chevron";
  }
  return "base";
}

// ---------------------------------------------------------------------------
// Colour + tone model (renderer stays NoToneMapping; display = linear -> sRGB)
// ---------------------------------------------------------------------------

export function srgbToLinear(c: number): number {
  const x = Math.max(0, Math.min(1, c));
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(c: number): number {
  const x = Math.max(0, Math.min(1, c));
  return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

export function hexToRgb(hex: string): Rgb {
  const value = hex.startsWith("#") ? hex.slice(1) : hex;
  const r = parseInt(value.slice(0, 2), 16) / 255;
  const g = parseInt(value.slice(2, 4), 16) / 255;
  const b = parseInt(value.slice(4, 6), 16) / 255;
  return [r, g, b];
}

export function srgbToHsv(rgb: Rgb): { h: number; s: number; v: number } {
  const [r, g, b] = rgb;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta > 1e-9) {
    if (max === r) h = 60 * (((g - b) / delta) % 6);
    else if (max === g) h = 60 * ((b - r) / delta + 2);
    else h = 60 * ((r - g) / delta + 4);
    if (h < 0) h += 360;
  }
  return { h, s: max > 1e-9 ? delta / max : 0, v: max };
}

export function smoothstep(x: number, edge0: number, edge1: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Night emissive floor and approximate lighting gains. The board material's
 * colour scalar is `(1 - nightDim * bodyNight) * dayExposure`; the scene's
 * hemisphere/sun/fill lights give roughly 0.88x at noon and 0.40x at night,
 * calibrated against the old flat deck's measured noon/night frames.
 */
export const BOARD_TONE = {
  emissiveNight: [0.012, 0.016, 0.022] as const,
  emissiveLowSun: [0.004, 0.003, 0.001] as const,
  dayLightGain: 0.88,
  nightLightGain: 0.4,
  /** Smoothstep anchors shared with scene.ts bodyNight/nightAmt. */
  nightEdge0: 0.25,
  nightEdge1: 0.85,
} as const;

export interface BoardToneState {
  dayExposure: number;
  nightDim: number;
  bodyNight: number;
  nightAmt: number;
  lowSunAmt: number;
}

export function boardToneStateAtHour(
  palette: { starAlpha: number; sunElevation: number },
  params: { boardDayExposure: number; boardNightDim: number },
): BoardToneState {
  const bodyNight = smoothstep(palette.starAlpha, BOARD_TONE.nightEdge0, BOARD_TONE.nightEdge1);
  const nightAmt = smoothstep(palette.starAlpha, BOARD_TONE.nightEdge0, BOARD_TONE.nightEdge1);
  const lowSunAmt = (1 - smoothstep(palette.sunElevation, 0.05, 0.42)) * (1 - nightAmt);
  return {
    dayExposure: params.boardDayExposure,
    nightDim: params.boardNightDim,
    bodyNight,
    nightAmt,
    lowSunAmt,
  };
}

/** Approximate linear output colour of a deck albedo under the board tone path. */
export function boardDisplayLinear(albedo: Rgb, state: BoardToneState): Rgb {
  const boardNight = 1 - state.nightDim * state.bodyNight;
  const colorScalar = boardNight * state.dayExposure;
  const gain =
    BOARD_TONE.dayLightGain * (1 - state.bodyNight) +
    BOARD_TONE.nightLightGain * state.bodyNight;
  const en = BOARD_TONE.emissiveNight;
  const el = BOARD_TONE.emissiveLowSun;
  return [
    srgbToLinear(albedo[0]) * colorScalar * gain + en[0] * state.nightAmt + el[0] * state.lowSunAmt,
    srgbToLinear(albedo[1]) * colorScalar * gain + en[1] * state.nightAmt + el[1] * state.lowSunAmt,
    srgbToLinear(albedo[2]) * colorScalar * gain + en[2] * state.nightAmt + el[2] * state.lowSunAmt,
  ];
}

export function relativeLuminance(linearRgb: Rgb): number {
  return 0.2126 * linearRgb[0] + 0.7152 * linearRgb[1] + 0.0722 * linearRgb[2];
}

export function contrastRatioLinear(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

// ---------------------------------------------------------------------------
// Prone player-view projection (mirrors src/scene.ts + src/body-pose.ts)
// ---------------------------------------------------------------------------

export type ProneOrientation = "landscape" | "portrait";

/**
 * Prone idle framing constants. Source-synced by test/board-identity.test.mjs
 * against scene.ts (proneY/proneZ/proneLift/proneWiden/fov bases), pose.ts
 * (BASE_GAZE_PITCH) and board-physics.ts (initial heave/pitch).
 */
export const PRONE_VIEW = {
  landscape: { width: 844, height: 390 },
  portrait: { width: 390, height: 844 },
  eyeY: 0.45,
  eyeZ: -0.04,
  portraitEyeZ: 0.04,
  boardHeave: 0.06,
  boardPitch: 0,
  baseGazePitch: 0.135,
  proneLift: 0.085,
  fovLandscapeBase: 68,
  fovPortraitBase: 84,
  proneWidenDeg: 3.5,
  portraitProneWidenDeg: 18,
} as const;

export interface ProneViewOptions {
  width?: number;
  height?: number;
  eyeY?: number;
  eyeZ?: number;
  boardHeave?: number;
  boardPitch?: number;
  camPitch?: number;
  fovDeg?: number;
}

export interface ProneViewport {
  readonly orientation: ProneOrientation;
  readonly width: number;
  readonly height: number;
  readonly fovDeg: number;
  readonly eyeX: number;
  readonly eyeY: number;
  readonly eyeZ: number;
  readonly boardHeave: number;
  readonly boardPitch: number;
  readonly camPitch: number;
}

export function createProneView(
  orientation: ProneOrientation,
  options: ProneViewOptions = {},
): ProneViewport {
  const dims = orientation === "portrait" ? PRONE_VIEW.portrait : PRONE_VIEW.landscape;
  const width = options.width ?? dims.width;
  const height = options.height ?? dims.height;
  const portrait = orientation === "portrait";
  const base = portrait ? PRONE_VIEW.fovPortraitBase : PRONE_VIEW.fovLandscapeBase;
  const widenDeg = portrait ? PRONE_VIEW.portraitProneWidenDeg : PRONE_VIEW.proneWidenDeg;
  const camPitch = options.camPitch ?? PRONE_VIEW.baseGazePitch - PRONE_VIEW.proneLift;
  return {
    orientation,
    width,
    height,
    fovDeg: options.fovDeg ?? base + widenDeg,
    eyeX: 0,
    eyeY: options.eyeY ?? PRONE_VIEW.eyeY,
    eyeZ: options.eyeZ ?? (portrait ? PRONE_VIEW.portraitEyeZ : PRONE_VIEW.eyeZ),
    boardHeave: options.boardHeave ?? PRONE_VIEW.boardHeave,
    boardPitch: options.boardPitch ?? PRONE_VIEW.boardPitch,
    camPitch,
  };
}

export interface ProjectedPoint {
  readonly sx: number;
  readonly sy: number;
  readonly depth: number;
}

/**
 * Project a boardGroup-local point through the prone first-person camera.
 * Camera position is boardGroup.position + camLocal (seatPitch = 0 while
 * prone); board points are rotated by board.pitch and translated by heave.
 */
export function projectBoardPoint(
  x: number,
  y: number,
  z: number,
  view: ProneViewport,
): ProjectedPoint {
  const p = boardFramePoint({ x, y, z }, 0, view.boardPitch);
  const wx = p.x;
  const wy = p.y + view.boardHeave;
  const wz = p.z;
  const vx = wx - view.eyeX;
  const vy = wy - (view.boardHeave + view.eyeY);
  const vz = wz - view.eyeZ;
  const fwd = { x: 0, y: -Math.sin(view.camPitch), z: -Math.cos(view.camPitch) };
  // right = normalize(cross(forward, worldUp)); worldUp = (0, 1, 0).
  const rightRaw = {
    x: fwd.y * 0 - fwd.z * 1,
    y: fwd.z * 0 - fwd.x * 0,
    z: fwd.x * 1 - fwd.y * 0,
  };
  const rLen = Math.hypot(rightRaw.x, rightRaw.y, rightRaw.z) || 1;
  const right = { x: rightRaw.x / rLen, y: rightRaw.y / rLen, z: rightRaw.z / rLen };
  const up = {
    x: right.y * fwd.z - right.z * fwd.y,
    y: right.z * fwd.x - right.x * fwd.z,
    z: right.x * fwd.y - right.y * fwd.x,
  };
  const xc = vx * right.x + vy * right.y + vz * right.z;
  const yc = vx * up.x + vy * up.y + vz * up.z;
  const depth = vx * fwd.x + vy * fwd.y + vz * fwd.z;
  const aspect = view.width / view.height;
  const tanHalf = Math.tan((view.fovDeg * Math.PI) / 360);
  const safeDepth = depth > 1e-4 ? depth : 1e-4;
  const ndcX = xc / safeDepth / (tanHalf * aspect);
  const ndcY = yc / safeDepth / tanHalf;
  return {
    sx: (ndcX * 0.5 + 0.5) * view.width,
    sy: (1 - (ndcY * 0.5 + 0.5)) * view.height,
    depth,
  };
}

/** Project a deck-surface point (x, z) in board local space. */
export function projectDeckPoint(x: number, z: number, view: ProneViewport): ProjectedPoint {
  return projectBoardPoint(x, deckSurfaceY(z), z, view);
}

/** Project a deck canvas coordinate through the same UV mapping the mesh uses. */
export function projectDeckCanvasPoint(cx: number, cy: number, view: ProneViewport): ProjectedPoint {
  const { x, z } = deckBoardFromCanvas(cx, cy);
  return projectDeckPoint(x, z, view);
}
