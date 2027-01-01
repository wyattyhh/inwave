// Logo integration — the shipped mark is consistent everywhere it appears.
//
// Covers the whole chain: the source cutout pipeline (transparent, tightly
// cropped, no plate/halo), the shipped assets (raster + SVG wrapper), every
// place the site shows a logo (corner badge, favicons, apple-touch, OG card),
// the deck badge (printed under the board's finish), and the gzip budget the
// logo must not push past.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { copyPublicAssets } from "../scripts/public-assets.mjs";

const sizeOf = async (p) => (await stat(p)).size;

// The binary assets travel in git as base64 sidecars (public/<name>.b64)
// because the repository is pushed through a text-only GitHub transport.
// This reads an asset in whichever form the repo holds it.
const readAsset = async (name) => {
  const plain = `public/${name}`;
  try {
    return await readFile(plain);
  } catch {
    return Buffer.from((await readFile(`${plain}.b64`, "utf8")).trim(), "base64");
  }
};

// --- The shipped assets -----------------------------------------------------

test("the logo ships as a transparent raster plus an SVG wrapper around it", async () => {
  // The raster: a WebP for the runtime path and a lossless PNG that the SVG
  // wrapper embeds.
  const webp = await readAsset("logo.webp");
  assert.ok(webp.length > 0, "public/logo.webp must exist");
  // RIFF....WEBP
  assert.equal(webp.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(webp.subarray(8, 12).toString("ascii"), "WEBP");

  const png = await readAsset("logo.png");
  assert.ok(png.length > 0, "public/logo.png must exist");
  // PNG signature
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

  // The wrapper is an SVG that embeds the raster as a data URI, so it works
  // anywhere an image does (including as a favicon).
  const svg = await readFile("public/logo.svg", "utf8");
  assert.match(svg, /<svg[^>]+xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /<image[^>]+href="data:image\/png;base64,/);
  assert.match(svg, /<title>inwave<\/title>/);
});

test("the logo rasters stay small enough to be a free static asset", async () => {
  // The runtime raster is preloaded on every page view; it must not be heavy.
  assert.ok((await readAsset("logo.webp")).length < 80 * 1024, "logo.webp under 80KB");
  assert.ok((await readAsset("logo.png")).length < 200 * 1024, "logo.png under 200KB");
});

test("the logo cutout pipeline strips the plate, the shadow and the halo", async () => {
  const script = await readFile("scripts/generate-logo.py", "utf8");
  // Alpha from the blueness residual against an estimated plate, then an
  // un-premultiply against the LOCAL plate: that is what removes the cream
  // fringe instead of leaving a halo around the mark.
  assert.match(script, /un-premultiply/i);
  assert.match(script, /INPAINT/i);
  // A tight crop to the mark's content, not the source plate.
  assert.match(script, /crop\(box\)|Tight crop/i);
  // No white or coloured box: the output is RGBA with an alpha channel.
  assert.match(script, /"RGBA"/);
});

// --- Every logo position in the site ----------------------------------------

test("the corner badge is the logo alone — no GitHub, no Wyatt, no text box", async () => {
  const html = await readFile("index.html", "utf8");
  const start = html.indexOf('<footer id="corner">');
  assert.ok(start > 0, "the corner badge must exist");
  const corner = html.slice(start, html.indexOf("</footer>"));
  assert.match(corner, /<img class="logo"[^>]*src="\.\/logo\.webp"/);
  assert.match(corner, /alt="inwave"/);
  assert.ok(!corner.includes("GitHub"), "no GitHub text in the corner badge");
  assert.ok(!corner.includes("Wyatt"), "no Wyatt text in the corner badge");
  assert.ok(!/<span/.test(corner), "no surrounding text box");
});

test("the corner badge pops like a bubble on a spring and honours reduced motion", async () => {
  const html = await readFile("index.html", "utf8");
  // A spring: it overshoots its resting size and settles back onto it.
  const keyframes = html.match(/@keyframes logo-bubble \{[\s\S]*?\n  \}/)?.[0] ?? "";
  assert.ok(keyframes.length > 0, "the bubble pop must be a keyframe animation");
  const scales = [...keyframes.matchAll(/scale\(([\d.]+)\)/g)].map((m) => Number(m[1]));
  assert.ok(scales.length >= 10, "the spring must be sampled, not a single step");
  assert.ok(Math.max(...scales) > 1.12, "the mark must overshoot its resting size");
  assert.ok(Math.abs(scales.at(-1) - 1.12) < 0.02, "the mark must settle back onto its size");
  // Scale only: a transform cannot reflow the page, so the pop never shifts
  // the layout around it.
  assert.ok(!/translate|top:|left:|width:|height:/.test(keyframes), "the pop animates scale only");
  assert.match(html, /#corner \.logo \{[^}]*transform-origin: 50% 50%/s);
  // Reduced motion switches the pop off entirely.
  assert.match(html, /prefers-reduced-motion: reduce[\s\S]*?#corner:hover \.logo \{[^}]*animation: none/s);
});

test("every icon and card carries the new mark", async () => {
  const html = await readFile("index.html", "utf8");
  for (const href of ["./favicon.svg", "./favicon-16.png", "./favicon-32.png", "./apple-touch-icon.png"]) {
    assert.ok(html.includes(href), `index.html must reference ${href}`);
    assert.ok((await readAsset(href.replace("./", ""))).length > 0,
      `public/${href.replace("./", "")} must exist`);
  }
  assert.match(html, /og:image" content="https:\/\/inwave\.cc\/og-image\.png"/);
  assert.ok((await readAsset("og-image.png")).length > 0, "the OG card must exist");
  // The icon set is generated from the shipped mark, not from the old
  // slab logo data, so the two can never drift apart.
  const icons = await readFile("scripts/generate-icons.py", "utf8");
  assert.match(icons, /logo\.png/);
  assert.ok(!icons.includes("wordmark.json"), "the icon set must not read the old logo data");
  assert.ok(!/WM\s*=/.test(icons), "the icon set must not read the old logo outlines");
});

test("the binary assets travel as base64 sidecars and decode back to exact bytes", async () => {
  // The repository is pushed through a text-only GitHub transport, so every
  // binary asset is committed as public/<name>.b64. The build decodes them
  // into the real assets, and the decoded bytes must be identical to the
  // ones the generators produced - no re-encoding, no drift.
  const names = ["logo.webp", "logo.png", "favicon-16.png", "favicon-32.png",
    "apple-touch-icon.png", "og-image.png"];
  for (const name of names) {
    const sidecar = await readFile(`public/${name}.b64`, "utf8");
    assert.match(sidecar, /^[A-Za-z0-9+/=\s]+$/, `${name}.b64 must be plain base64 text`);
  }

  const tmp = await mkdtemp(path.join(tmpdir(), "inwave-public-"));
  try {
    await copyPublicAssets("public", tmp);
    for (const name of names) {
      const decoded = await readAsset(name);
      const built = await readFile(path.join(tmp, name));
      assert.ok(built.equals(decoded), `${name} must decode to the exact generated bytes`);
      // The sidecar itself is not shipped to the browser.
      await assert.rejects(() => stat(path.join(tmp, `${name}.b64`)));
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("the deck badge prints the mark under the board's finish", async () => {
  // The deck paint lives in its own module (no Three.js), so the badge
  // blending can be read and tested without booting the renderer.
  const deck = await readFile("src/deck-texture.ts", "utf8");
  // The mark is painted between the base and the wax speckle / rail buff, so
  // the board's own texture and lighting fall across it. (Scoped to the
  // paintDeck body so the file's header prose cannot satisfy the check.)
  const paint = deck.slice(deck.indexOf("export function paintDeck("));
  const badgeAt = paint.indexOf("paintDeckBadge(ctx, logo)");
  const speckleAt = paint.indexOf("wax speckle");
  const buffAt = paint.indexOf("railBuff");
  assert.ok(badgeAt > 0 && speckleAt > badgeAt && buffAt > speckleAt,
    "the badge must go down before the wax speckle and the rail buff");
  // Realistic blending: warm tint into the resin, directional sheen, grain
  // mask, contact shadow, and a multiply pass that sinks the ink into the deck.
  const badge = deck.slice(deck.indexOf("export function paintDeckBadge("), deck.indexOf("export function paintDeck("));
  assert.match(badge, /source-atop/, "the mark is tinted into the deck's resin tone");
  assert.match(badge, /createLinearGradient/, "the mark carries a directional sheen");
  assert.match(badge, /destination-in/, "the ink field is grain-masked");
  assert.match(badge, /shadowBlur/, "the mark casts a contact shadow");
  assert.match(badge, /multiply/, "the ink is multiplied into the deck");
  assert.match(badge, /globalAlpha/, "the print is not a solid opaque sticker");
  // The badge sits forward of the nose, left of the stringer, so it never
  // crosses the board's centre line.
  const placement = deck.match(/DECK_BADGE = \{([^}]*)\}/)?.[1] ?? "";
  assert.match(placement, /x: 56/, "the badge sits in the left deck quadrant");
  assert.match(placement, /y: 275/, "the badge sits forward of the nose");
  assert.match(placement, /width: 170/, "the badge keeps the old footprint");
  // It is the new raster, not the old vector logo.
  const scene = await readFile("src/scene.ts", "utf8");
  assert.ok(!scene.includes("WORDMARK"), "the old slab logo must be gone from the scene");
  assert.ok(!deck.includes("WORDMARK"), "the old slab logo must be gone from the deck paint");
});

test("the deck badge reads the shipped raster instead of embedding it in the bundle", async () => {
  const asset = await readFile("src/logo-asset.ts", "utf8");
  assert.match(asset, /"\.\/logo\.webp"/, "the deck raster is a static file, not a base64 blob");
  // A base64 blob in the bundle would eat the gzip budget.
  const scene = await readFile("src/scene.ts", "utf8");
  assert.ok(!/base64/i.test(scene), "the scene must not embed the raster as base64");
});

test("the logo does not push the bundle past the owner-approved gzip budget", async () => {
  const run = spawnSync(process.execPath, ["scripts/build.mjs"], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  assert.equal(run.status, 0, `the build must succeed:\n${run.stdout}\n${run.stderr}`);
  const total = run.stdout.match(/JS total: ([\d.]+)KB gzip \/ budget (\d+)KB/);
  assert.ok(total, `the build must report the gzip total:\n${run.stdout}`);
  assert.ok(Number(total[1]) <= Number(total[2]),
    `the initial bundle is ${total[1]}KB gzip, over the ${total[2]}KB budget`);
});
