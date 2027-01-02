// Bottom-left inwave wordmark badge: readability across time-of-day and
// background, and restraint so the corner stays a signature, not a UI callout.
//
// The wordmark is Wyatt's translucent blue glass PNG (assets/logo-cutout.png):
// opaque pixels are ~71% deep/mid blue (median #1f5e84, mid-tone #5d86a5)
// with ~6% foam-white highlights. Without a ground those blues merge into
// noon sea (#1b4b66) and vanish over whitewater (#f2f8f5). These assertions
// evaluate the actual CSS tokens in index.html against the WCAG contrast
// formula over all five scene backgrounds, plus the visual-restraint rules.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile("index.html", "utf8");
const root = html.match(/:root\s*\{([\s\S]*?)\n  \}/)?.[1] ?? "";
const corner = html.match(/#corner \{([^}]*)\}/)?.[1] ?? "";
const cornerImg = html.match(/#corner img \{([^}]*)\}/)?.[1] ?? "";
const cornerStyle = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));

function token(name) {
  const m = root.match(new RegExp(`--${name}:\\s*([^;]+);`));
  assert.ok(m, `missing token --${name}`);
  return m[1].trim();
}

function rgba(css) {
  const m = css.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/);
  assert.ok(m, `not an rgb/rgba colour: ${css}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function over(fg, bg) {
  const [r, g, b, a] = fg;
  return [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
}

function luminance([r, g, b]) {
  const lin = (v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// Scene grounds sampled from src/time-color.ts anchors and the player-view
// captures (noon sky/sea/whitewater, dusk ember, night sea).
const GROUNDS = {
  noonWhitewater: [242, 248, 245],
  noonSky: [188, 226, 235],
  noonSea: [27, 75, 102],
  duskEmber: [249, 186, 118],
  nightSea: [22, 41, 78],
};
// Representative opaque logo pixels from assets/logo-cutout.png.
const LOGO_HIGHLIGHT = [242, 248, 245];
const LOGO_MID_BLUE = [93, 134, 165];

const bgToken = rgba(token("iw-corner-bg"));
const edgeToken = rgba(token("iw-corner-edge"));

test("corner pill has a single quiet Night-mist ground and hairline rim", () => {
  assert.match(corner, /background:\s*var\(--iw-corner-bg\)/);
  assert.match(corner, /border:\s*1px solid var\(--iw-corner-edge\)/);
  assert.match(corner, /border-radius:\s*\d+px/);
  assert.match(corner, /padding:\s*[\d.]+px\s+[\d.]+px/);
  assert.match(corner, /pointer-events:\s*none/, "corner chrome never steals the drag");
  assert.match(corner, /transition:\s*background-color\s+\d+ms ease,\s*border-color\s+\d+ms ease/);
  assert.ok(bgToken[3] >= 0.76 && bgToken[3] <= 0.84, `pill alpha ${bgToken[3]} out of restraint band`);
  assert.ok(edgeToken[3] >= 0.2 && edgeToken[3] <= 0.28, `hairline alpha ${edgeToken[3]} out of restraint band`);
  assert.doesNotMatch(corner, /backdrop-filter|box-shadow|filter:/);
  assert.doesNotMatch(cornerStyle, /transform:\s*scale/);
});

test("wordmark highlights clear AA over every time-of-day background", () => {
  for (const [name, ground] of Object.entries(GROUNDS)) {
    const pill = over(bgToken, ground);
    const hi = contrast(LOGO_HIGHLIGHT, pill);
    assert.ok(hi >= 4.5, `${name}: logo highlight contrast ${hi.toFixed(2)} < 4.5`);
    const mid = contrast(LOGO_MID_BLUE, pill);
    const floor = name === "noonSea" || name === "nightSea" ? 4.0 : 2.4;
    assert.ok(mid >= floor, `${name}: mid-blue contrast ${mid.toFixed(2)} < ${floor}`);
  }
});

test("hairline separates the pill from night sea without glowing", () => {
  const night = GROUNDS.nightSea;
  const pill = over(bgToken, night);
  const rim = over(edgeToken, pill);
  const rimOnPill = contrast(rim, pill);
  const rimOnSea = contrast(rim, night);
  assert.ok(rimOnPill >= 1.8, `night rim too faint against pill: ${rimOnPill.toFixed(2)}`);
  assert.ok(rimOnSea <= 2.0, `night rim too loud against sea: ${rimOnSea.toFixed(2)}`);
});

test("wordmark stays one crisp layer, compact on phones, and accessible", () => {
  assert.match(html, /aria-label="inwave on GitHub"[\s\S]*?logo\.webp/);
  assert.match(cornerImg, /width:\s*clamp\(([\d.]+)px,\s*[\d.]+vw,\s*([\d.]+)px\)/);
  const [, min, max] = cornerImg.match(/width:\s*clamp\(([\d.]+)px,\s*[\d.]+vw,\s*([\d.]+)px\)/);
  assert.ok(Number(min) >= 80 && Number(max) <= 140, `badge width ${min}..${max}px is too large`);
  assert.doesNotMatch(cornerImg, /filter|drop-shadow/, "no ghosted shadow copy on the logo");
  assert.match(cornerStyle, /#corner:hover,\s*#corner:focus-within/);
  assert.match(cornerStyle, /#corner a:focus-visible \{ outline:/);
  assert.match(cornerStyle, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?#corner \{ transition: none;/);
  const mobile = cornerStyle.match(/@media \(max-width: 520px\) \{([\s\S]*?)\n  \}/)?.[1] ?? "";
  const landscape = cornerStyle.match(/@media \(max-height: 460px\) and \(orientation: landscape\) \{([\s\S]*?)\n  \}/)?.[1] ?? "";
  assert.match(mobile, /#corner img \{ width: clamp\(/);
  assert.match(landscape, /#corner img \{ width: clamp\(/);
  assert.doesNotMatch(cornerStyle, /\.wordmark svg/, "dead Zilla Slab SVG rules removed");
});
