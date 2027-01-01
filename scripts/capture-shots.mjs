// Deterministic capture screenshots for the riding camera (Playwright).
//
// Usage: xvfb-run -a node scripts/capture-shots.mjs [outDir]
// Serves the built bundle, opens ?capture=ride|gaze|exit in portrait and
// landscape and writes a PNG per frame plus a JSON status dump.
//
// The page needs a WebGL2 context; headless Chromium in this sandbox only
// gets one when it runs headful on an X server with ANGLE/SwiftShader, so
// the script launches headless:false and expects DISPLAY to be set.
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const DIST = join(ROOT, "dist");
const OUT = resolve(process.argv[2] ?? join(ROOT, "shots"));
const PORT = 8137;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const rel = url.pathname === "/" ? "/index.html" : url.pathname;
  try {
    const body = await readFile(join(DIST, rel));
    res.writeHead(200, { "content-type": MIME[extname(rel)] ?? "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end("not found");
  }
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));

const browser = await chromium.launch({
  headless: false,
  args: [
    "--no-sandbox",
    "--disable-gpu-sandbox",
    "--enable-unsafe-swiftshader",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--hide-scrollbars",
    "--mute-audio",
  ],
});

const SHOTS = [
  { phase: "ride", orientation: "portrait", width: 432, height: 768 },
  { phase: "ride", orientation: "landscape", width: 768, height: 432 },
  { phase: "gaze", orientation: "portrait", width: 432, height: 768 },
  { phase: "gaze", orientation: "landscape", width: 768, height: 432 },
  { phase: "exit", orientation: "portrait", width: 432, height: 768 },
  { phase: "exit", orientation: "landscape", width: 768, height: 432 },
  { phase: "kickout", orientation: "portrait", width: 432, height: 768 },
  { phase: "kickout", orientation: "landscape", width: 768, height: 432 },
];

const results = [];
const only = process.argv[3];
for (const shot of SHOTS) {
  if (only && shot.phase !== only) continue;
  const context = await browser.newContext({
    viewport: { width: shot.width, height: shot.height },
    deviceScaleFactor: 1,
    timezoneId: "UTC",
    locale: "en-US",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  const url = `http://127.0.0.1:${PORT}/?capture=${shot.phase}&seed=inwave&time=12`;
  await page.goto(url, { waitUntil: "load" });
  let status = null;
  try {
    await page.waitForFunction(
      () => {
        const c = window.inwaveCapture;
        return Boolean(c && c.ready);
      },
      null,
      { timeout: 150000 },
    );
  } catch (err) {
    const partial = await page.evaluate(() => window.inwaveCapture ?? null);
    errors.push(`timeout waiting for capture: ${String(err)}`);
    console.error("  partial capture state:", JSON.stringify(partial));
  }
  // Let the renderer settle a few frames so the damped camera converges.
  await page.waitForTimeout(1200);
  status = await page.evaluate(() => window.inwaveCapture ?? null);
  const file = join(OUT, `${shot.phase}-${shot.orientation}.png`);
  await page.screenshot({ path: file });
  results.push({ ...shot, file, status, errors });
  console.log(
    `${shot.phase}/${shot.orientation}: mode=${status?.mode ?? "?"} line=${status?.line ?? "?"} ` +
      `t=${status?.t?.toFixed?.(2) ?? "?"} steps=${status?.steps ?? "?"} -> ${file}` +
      (errors.length ? `  ERRORS: ${errors.join(" | ")}` : ""),
  );
  await context.close();
}

await browser.close();
server.close();
console.log(JSON.stringify(results, null, 2));
