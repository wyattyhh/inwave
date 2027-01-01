// The surfboard deck texture, painted in Canvas2D.
//
// Kept out of scene.ts (and free of any Three.js dependency) so the deck
// can be painted — and looked at — on its own: the badge blending below is
// a stack of compositing passes whose order is the whole point, and it has
// to be verifiable without booting the renderer.
//
// Canvas top is the nose, +x is the right rail, so the mark is upright.

export const DECK_TEXTURE_WIDTH = 512;
export const DECK_TEXTURE_HEIGHT = 2048;

// --- Deck badge -------------------------------------------------------------
// The chrome mark printed on the forward deck, in the upper-LEFT quadrant
// (fully left of the stringer, forward of a quarter length from the nose),
// reading across the board width with the letter tops toward the nose.
//
// The old slab logo was one flat solid-blue vector fill, which read as a
// sticker laid on the deck. The mark is now painted the way a real print
// sits under a resin gloss:
//   1. the raster is warmed toward the deck's cream, so it takes the
//      board's tone instead of its own photo's backdrop;
//   2. a directional sheen follows the board's light (upper-left), so the
//      chrome catches the same highlight the fibreglass does;
//   3. a grain mask breaks the ink field up, so the print carries the wax
//      tooth and never reads as an even digital fill;
//   4. it is laid down BEFORE the wax speckle and the rail buff, so the
//      board's own texture and lighting fall across it;
//   5. a soft contact shadow seats it on the deck, and a multiply pass
//      sinks the ink into the board's tone before the ink's own colour is
//      laid back over the top.
export const DECK_BADGE = { x: 56, y: 275, width: 170, height: 49 } as const;

export function paintDeckBadge(ctx: CanvasRenderingContext2D, logo: HTMLImageElement): void {
  const { x, y, width, height } = DECK_BADGE;
  // Supersample the print at 2x, then downsample once onto the deck canvas:
  // crisp antialiasing, no offset colour layers, no ghost outline under
  // deck magnification/anisotropy.
  const print = document.createElement("canvas");
  print.width = width * 2;
  print.height = height * 2;
  const pctx = print.getContext("2d");
  if (!pctx) return;
  pctx.imageSmoothingEnabled = true;
  pctx.imageSmoothingQuality = "high";
  pctx.drawImage(logo, 0, 0, print.width, print.height);

  // (1) Knock the chrome specular down. The source mark is a lit 3D render:
  // its white highlights are far hotter than anything a screen print on a
  // waxed board can hold, and left alone they read as a glossy object
  // dropped on the deck. Multiplying the whole mark toward the resin tone
  // flattens the highlights into the mid-tones, so the mark keeps its
  // shape and its blue but stops looking like a separate solid. The alpha
  // mask is restored afterwards, because a plain multiply fill would also
  // paint the transparent gaps between the letters.
  const mask = document.createElement("canvas");
  mask.width = print.width;
  mask.height = print.height;
  mask.getContext("2d")?.drawImage(print, 0, 0);
  pctx.globalCompositeOperation = "multiply";
  pctx.globalAlpha = 0.45;
  pctx.fillStyle = "#cdc2ac";
  pctx.fillRect(0, 0, print.width, print.height);
  pctx.globalCompositeOperation = "destination-in";
  pctx.globalAlpha = 1;
  pctx.drawImage(mask, 0, 0);

  // (2) Warm the mark into the resin: the chrome's own cream backdrop is
  // gone, so the ink borrows the deck's colour instead.
  pctx.globalCompositeOperation = "source-atop";
  pctx.globalAlpha = 0.32;
  pctx.fillStyle = "#d8c49b";
  pctx.fillRect(0, 0, print.width, print.height);

  // (3) Directional sheen: light comes from the upper left on the deck, so
  // the mark lifts there and falls into shadow at the lower right.
  const sheen = pctx.createLinearGradient(0, 0, print.width * 0.9, print.height);
  sheen.addColorStop(0, "rgba(255,255,255,0.24)");
  sheen.addColorStop(0.42, "rgba(255,255,255,0)");
  sheen.addColorStop(1, "rgba(38,24,8,0.32)");
  pctx.globalAlpha = 0.55;
  pctx.fillStyle = sheen;
  pctx.fillRect(0, 0, print.width, print.height);

  // (4) Grain mask: the print sits on waxed fibreglass, so its ink field is
  // never perfectly even. A translucent noise tile multiplies the print's
  // own alpha down a little, in patches. The tile is nearly opaque and the
  // composite runs at full alpha, so the mask bites by a few percent — a
  // tooth in the ink, not a hole through it.
  const grain = document.createElement("canvas");
  grain.width = 64;
  grain.height = 64;
  const gctx = grain.getContext("2d");
  if (gctx) {
    const pixels = gctx.createImageData(64, 64);
    for (let i = 0; i < pixels.data.length; i += 4) {
      pixels.data[i] = 0;
      pixels.data[i + 1] = 0;
      pixels.data[i + 2] = 0;
      pixels.data[i + 3] = 232 + Math.floor(Math.random() * 24);
    }
    gctx.putImageData(pixels, 0, 0);
    const pattern = pctx.createPattern(grain, "repeat");
    if (pattern) {
      pctx.globalCompositeOperation = "destination-in";
      pctx.globalAlpha = 1;
      pctx.fillStyle = pattern;
      pctx.fillRect(0, 0, print.width, print.height);
    }
  }
  pctx.globalCompositeOperation = "source-over";
  pctx.globalAlpha = 1;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  // (5) Multiply first: the ink sinks into the deck's own tone, so the cream
  // still shows through the print and the two are one surface.
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  ctx.globalAlpha = 0.6;
  ctx.drawImage(print, x, y, width, height);
  ctx.restore();

  // (5) The print's own colour laid back over the sunk ink, with the soft
  // contact shadow that seats it on the deck (the shadow follows the mark's
  // own silhouette, so it reads as a print lying on the board). The body is
  // near-opaque — as the old solid badge was — so the rail pinline passes
  // under the ink and is only seen in the gaps between the letters, the way
  // a decal sits over a fibreglass line.
  ctx.save();
  ctx.globalAlpha = 0.93;
  ctx.shadowColor = "rgba(72,52,26,0.75)";
  ctx.shadowBlur = 6;
  ctx.shadowOffsetX = 1.5;
  ctx.shadowOffsetY = 3;
  ctx.drawImage(print, x, y, width, height);
  ctx.restore();
}

/**
 * Paint the deck, in layer order, onto a 512x2048 canvas.
 *
 * The mark is a print UNDER the board's finish, so it goes down after the
 * base, the stringer and the pinline but BEFORE the wax speckle and the
 * rail buff — the board's own texture and lighting then fall across it.
 * Re-painting from scratch (rather than compositing over the old image)
 * keeps the layer order exact when the logo lands late.
 */
export function paintDeck(ctx: CanvasRenderingContext2D, logo: HTMLImageElement | null): void {
  // Warm ivory base instead of near-white (#f7f5ef): under the noon sun +
  // cyan hemisphere the old albedo left <0.4 linear headroom for the resin
  // specular lobe, so the deck clipped to a blown-out white slab. The warm
  // cream keeps its hue under cyan ambient light and reads as waxed fibreglass
  // rather than grey at every hour.
  ctx.fillStyle = "#eee0c2";
  ctx.fillRect(0, 0, DECK_TEXTURE_WIDTH, DECK_TEXTURE_HEIGHT);
  // Thin centre stringer (deepened so the wood line stays legible on cream).
  ctx.fillStyle = "#aa8452";
  ctx.fillRect(252, 24, 6, 2000);
  // Pinline following the outline, inset from the rail.
  ctx.strokeStyle = "rgba(40,44,48,0.58)";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(256, 36);
  ctx.bezierCurveTo(410, 80, 464, 380, 460, 860);
  ctx.bezierCurveTo(456, 1400, 410, 1840, 336, 2004);
  ctx.quadraticCurveTo(256, 2028, 176, 2004);
  ctx.bezierCurveTo(102, 1840, 56, 1400, 52, 860);
  ctx.bezierCurveTo(48, 380, 102, 80, 256, 36);
  ctx.stroke();
  // The mark is printed under the board's finish.
  if (logo) paintDeckBadge(ctx, logo);
  // Faint warm wax speckle (slightly stronger than on near-white so it reads).
  ctx.fillStyle = "rgba(96,88,74,0.10)";
  for (let i = 0; i < 3000; i++) {
    ctx.fillRect(Math.random() * DECK_TEXTURE_WIDTH, Math.random() * DECK_TEXTURE_HEIGHT, 2, 2);
  }
  // Gentle warm buff toward both rails: a soft lateral gradient that cues
  // the deck's curvature under the first-person light without breaking the
  // flat-colour style.
  const railBuff = ctx.createLinearGradient(0, 0, DECK_TEXTURE_WIDTH, 0);
  railBuff.addColorStop(0, "rgba(178,148,104,0.40)");
  railBuff.addColorStop(0.14, "rgba(178,148,104,0)");
  railBuff.addColorStop(0.86, "rgba(178,148,104,0)");
  railBuff.addColorStop(1, "rgba(178,148,104,0.40)");
  ctx.fillStyle = railBuff;
  ctx.fillRect(0, 0, DECK_TEXTURE_WIDTH, DECK_TEXTURE_HEIGHT);
}

/** A fresh deck canvas with the whole finish painted on it. */
export function makeDeckCanvas(logo: HTMLImageElement | null): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = DECK_TEXTURE_WIDTH;
  canvas.height = DECK_TEXTURE_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (ctx) paintDeck(ctx, logo);
  return canvas;
}
