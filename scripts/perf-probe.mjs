#!/usr/bin/env node
// Real page-load performance probe for inwave: headless Chrome + CDP, Node built-ins only.
//
// Method (docs/perf-hillclimb-2027-01-01.md sections 3-4):
//   What one sample is: one fresh full page load (fresh navigation, cache disabled via CDP
//   Network.setCacheDisabled) of the game URL, then one steady-state rAF cadence window of
//   --seconds seconds with no player input (idle calm sea). Page-load metrics are read from
//   the page's own Performance timeline:
//     - firstFrame = performance.getEntriesByName("inwave:first-frame")[0].startTime
//       (canonical first rendered game frame mark in src/main.ts; ms since timeOrigin)
//     - boot       = performance.getEntriesByName("inwave:boot")[0].startTime
//     - responseEnd / domContentLoaded / load from navigation timing
//     - FCP        = first-contentful-paint paint entry
//   Steady-state cadence: an injected rAF loop records frame timestamps for the window and
//   reports frame count, mean fps, p50/p95/p99/max frame ms, p95 fps (= 1000 / p95 frame ms).
//   Adaptive quality scale: read from window.__inwave.quality when the URL provides ?review,
//   otherwise derived from the canvas backing-store ratio (canvas.width / clientWidth / dpr),
//   which equals qualityScale at the default dprCap=2 and viewport dpr <= 2.
//
//   Reported numbers are medians/min/max over --samples samples, never a single cherry-pick.
//   Headless desktop numbers do NOT prove mid-range phone 60fps; they are a local baseline.
//   The 3-minute mixed-play device protocol in docs/perf-hillclimb-2027-01-01.md section 4
//   remains the phone gate.
//
// Usage:
//   node scripts/perf-probe.mjs [--out <json>] [--samples 5] [--seconds 8]
//                               [--url http://...] [--file]
//                               [--width 1280] [--height 720] [--dpr 1]
//   --file          load the local built dist/ via file:// (copied to a temp dir so /logo.webp
//                   resolves relative, same trick as scripts/capture-player-view.mjs)
//   default         serve local dist/ over a 127.0.0.1 static HTTP server
//   --url           probe an explicit URL (e.g. the live preview) instead of local dist/
// Env:
//   INWAVE_CHROME   path to Chrome/Chromium binary (default: standard Windows/Linux paths)
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const DIST = join(ROOT, "dist");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

// --- CLI ---------------------------------------------------------------------
function parseArgs(argv) {
  const out = { samples: 5, seconds: 8, width: 1280, height: 720, dpr: 1, file: false };
  const numeric = new Set(["samples", "seconds", "width", "height", "dpr"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument: ${a}`);
    const key = a.slice(2);
    if (key === "file" || key === "help") {
      out[key] = true;
      continue;
    }
    const val = argv[++i];
    if (val === undefined || val.startsWith("--")) throw new Error(`missing value for --${key}`);
    if (numeric.has(key)) out[key] = Number(val);
    else out[key] = val;
  }
  return out;
}

const USAGE =
  "usage: node scripts/perf-probe.mjs [--out <json>] [--samples 5] [--seconds 8] [--url http://...] [--file] [--width 1280] [--height 720] [--dpr 1]";

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (err) {
  console.error(`perf-probe: ${err.message}\n${USAGE}`);
  process.exit(2);
}
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
if (!Number.isInteger(args.samples) || args.samples < 1) {
  console.error(`perf-probe: --samples must be a positive integer (got ${args.samples})`);
  process.exit(2);
}
if (!Number.isFinite(args.seconds) || args.seconds <= 0) {
  console.error(`perf-probe: --seconds must be a positive number (got ${args.seconds})`);
  process.exit(2);
}
if (![args.width, args.height, args.dpr].every((n) => Number.isFinite(n) && n > 0)) {
  console.error("perf-probe: --width/--height/--dpr must be positive numbers");
  process.exit(2);
}
if (typeof args.url === "string" && args.file) {
  console.error("perf-probe: --url and --file are mutually exclusive");
  process.exit(2);
}

// --- Helpers -----------------------------------------------------------------
function findChrome() {
  const candidates = [
    process.env.INWAVE_CHROME,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe") : null,
    "/opt/meta-chromium/chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error(`No Chrome/Chromium binary found (tried INWAVE_CHROME and standard paths). Set INWAVE_CHROME`);
}

function startServer() {
  if (!existsSync(join(DIST, "index.html"))) {
    throw new Error(`dist/index.html missing in ${DIST}; run "npm run build" first (or pass --url <http://...>)`);
  }
  return new Promise((resolveServer, reject) => {
    const server = createServer((req, res) => {
      try {
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        let rel = decodeURIComponent(url.pathname);
        if (rel.endsWith("/")) rel += "index.html";
        const full = normalize(join(DIST, rel));
        if (!full.startsWith(DIST) || !existsSync(full) || statSync(full).isDirectory()) {
          res.writeHead(404, { "Content-Type": "text/plain" }).end("not found");
          return;
        }
        res.writeHead(200, {
          "Content-Type": MIME[extname(full)] ?? "application/octet-stream",
          "Cache-Control": "no-store",
        });
        res.end(readFileSync(full));
      } catch (err) {
        res.writeHead(500).end(String(err));
      }
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolveServer(server));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, { timeout = 30000, every = 100, label = "condition" } = {}) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`Timed out after ${timeout}ms waiting for ${label}`);
    await sleep(every);
  }
}

function round(n, digits = 2) {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function median(values) {
  const v = values.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

function statTriple(values, digits = 2) {
  const v = values.filter((x) => typeof x === "number" && Number.isFinite(x));
  if (v.length === 0) return { median: null, min: null, max: null };
  return {
    median: round(median(v), digits),
    min: round(Math.min(...v), digits),
    max: round(Math.max(...v), digits),
  };
}

function classifyGpu(renderer, vendor) {
  const text = `${renderer ?? ""} ${vendor ?? ""}`;
  if (/swiftshader|llvmpipe|softpipe|software|basic render|mesa offscreen|swangle/i.test(text)) return "software";
  if (/nvidia|amd|radeon|intel|apple|adreno|mali|powervr|angle \(/i.test(text)) return "hardware";
  return "unknown";
}

function killTree(proc) {
  if (!proc || proc.exitCode !== null) return;
  if (process.platform === "win32" && proc.pid) {
    // Kill the whole Chrome process tree so no child holds the temp profile open.
    spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  } else {
    try {
      proc.kill("SIGKILL");
    } catch {}
  }
}

function rmRetry(dir) {
  if (!dir) return;
  for (let i = 0; i < 12; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      // Windows can keep a lock for a moment after Chrome exits; retry briefly.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
    }
  }
}

// --- Browser launch + CDP ----------------------------------------------------
const CHROME = findChrome();
const DBG_FEATURES =
  "LocalNetworkAccessChecks,LocalNetworkAccessForNavigations,LocalNetworkAccessForSubnetworkNavigations,LocalNetworkAccessForWorkers,LocalNetworkAccessForFencedFrameNavigations,BlockInsecurePrivateNetworkRequests";

async function launchBrowser({ softwareGl = false, fileMode = false, external = false } = {}) {
  const profile = mkdtempSync(join(tmpdir(), "inwave-perf-chrome-"));
  const flags = [
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-dev-shm-usage",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-features=" + DBG_FEATURES,
    "--enable-unsafe-swiftshader",
    "--hide-scrollbars",
    ...(external ? [] : ["--no-proxy-server"]),
    ...(fileMode ? ["--allow-file-access-from-files"] : []),
    ...(softwareGl ? ["--use-gl=angle", "--use-angle=swiftshader"] : []),
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "about:blank",
  ];
  const proc = spawn(CHROME, flags, { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  proc.stderr.on("data", (d) => {
    stderr += d.toString();
    if (stderr.length > 20000) stderr = stderr.slice(-10000);
  });
  const state = { proc, profile, ws: null, stderr: () => stderr };
  try {
    const port = await waitFor(
      () => {
        try {
          const file = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split(/\r?\n/);
          const p = Number(file[0]);
          return Number.isFinite(p) && p > 0 ? p : null;
        } catch {
          return null;
        }
      },
      { timeout: 20000, every: 100, label: "Chrome DevToolsActivePort" },
    );
    const version = await waitFor(
      async () => {
        try {
          const r = await fetch(`http://127.0.0.1:${port}/json/version`);
          return r.ok ? r.json() : null;
        } catch {
          return null;
        }
      },
      { timeout: 15000, every: 150, label: "Chrome CDP /json/version" },
    );
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find((t) => t.type === "page");
    if (!page) throw new Error("Chrome exposed no page target");
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = () => rej(new Error("Chrome CDP WebSocket failed to open"));
    });
    state.ws = ws;

    let seq = 0;
    const pending = new Map();
    const waiters = [];
    const pageErrors = [];
    const consoleErrors = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params.exceptionDetails;
        pageErrors.push(d?.exception?.description ?? d?.text ?? "uncaught exception");
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        const text = msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ");
        consoleErrors.push(text.slice(0, 2000));
      } else if (msg.method) {
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i].method === msg.method) {
            const w = waiters[i];
            waiters.splice(i, 1);
            clearTimeout(w.timer);
            w.res(msg.params);
          }
        }
      }
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(`CDP ${msg.error.message ?? JSON.stringify(msg.error)}`)) : res(msg.result);
      }
    };
    ws.onclose = () => {
      for (const { rej, timer } of pending.values()) {
        clearTimeout(timer);
        rej(new Error("Chrome CDP socket closed"));
      }
      pending.clear();
    };

    const send = (method, params = {}, timeoutMs = 60000) =>
      new Promise((res, rej) => {
        const id = ++seq;
        const timer = setTimeout(() => {
          pending.delete(id);
          rej(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        pending.set(id, { res, rej, timer });
        ws.send(JSON.stringify({ id, method, params }));
      });
    const waitEvent = (method, timeoutMs = 30000) =>
      new Promise((res, rej) => {
        const w = { method, res, rej, timer: null };
        w.timer = setTimeout(() => {
          const i = waiters.indexOf(w);
          if (i >= 0) waiters.splice(i, 1);
          rej(new Error(`Timed out after ${timeoutMs}ms waiting for CDP event ${method}`));
        }, timeoutMs);
        waiters.push(w);
      });
    const evalJs = async (expression, timeoutMs = 60000) => {
      const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "page evaluation threw");
      }
      return r.result?.value;
    };

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Network.enable");
    // Cache disabled for every sample (method: fresh navigation, cache disabled).
    await send("Network.setCacheDisabled", { cacheDisabled: true });
    await send("Emulation.setDeviceMetricsOverride", {
      width: Math.round(args.width),
      height: Math.round(args.height),
      deviceScaleFactor: args.dpr,
      mobile: false,
    });

    Object.assign(state, { send, waitEvent, evalJs, pageErrors, consoleErrors, version, profile });
    return state;
  } catch (err) {
    try {
      state.ws?.close();
    } catch {}
    killTree(proc);
    rmRetry(profile);
    throw new Error(`${err.message}${stderr ? `\nChrome stderr tail:\n${stderr.slice(-1500)}` : ""}`);
  }
}

async function probeWebGl(browser) {
  return browser.evalJs(`(() => {
    const info = { ok: false };
    try {
      const c = document.createElement("canvas");
      c.width = 8; c.height = 8;
      const gl = c.getContext("webgl2");
      if (!gl) return info;
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      info.ok = true;
      info.version = gl.getParameter(gl.VERSION);
      info.vendor = gl.getParameter(dbg ? dbg.UNMASKED_VENDOR_WEBGL : gl.VENDOR);
      info.renderer = gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
      return info;
    } catch (err) {
      info.error = String(err);
      return info;
    }
  })()`);
}

// --- Page probes -------------------------------------------------------------
const READ_METRICS = `(() => {
  const nav = performance.getEntriesByType("navigation")[0] || {};
  const paints = performance.getEntriesByType("paint");
  const fcp = paints.find((p) => p.name === "first-contentful-paint");
  const picks = (name) => performance.getEntriesByName(name).map((e) => e.startTime);
  return {
    timeOrigin: performance.timeOrigin ?? null,
    firstFrameMarks: picks("inwave:first-frame"),
    bootMarks: picks("inwave:boot"),
    fcpMs: fcp ? fcp.startTime : null,
    responseStartMs: typeof nav.responseStart === "number" ? nav.responseStart : null,
    responseEndMs: typeof nav.responseEnd === "number" ? nav.responseEnd : null,
    domContentLoadedMs: typeof nav.domContentLoadedEventEnd === "number" ? nav.domContentLoadedEventEnd : null,
    loadEventMs: typeof nav.loadEventEnd === "number" ? nav.loadEventEnd : null,
    href: location.href,
    title: document.title,
  };
})()`;

const READ_QUALITY = `(() => {
  const c = document.querySelector("#scene");
  const cssW = c ? c.clientWidth : 0;
  const cssH = c ? c.clientHeight : 0;
  const backingW = c ? c.width : 0;
  const backingH = c ? c.height : 0;
  const ratio = cssW > 0 ? backingW / cssW : null;
  const dpr = window.devicePixelRatio || 1;
  const gov = window.__inwave && typeof window.__inwave.quality === "number" ? window.__inwave.quality : null;
  // src/scene.ts resize(): pixelRatio = max(0.5, min(dpr, max(0.75, dprCap=2)) * qualityScale).
  // At qualityScale >= 0.55 (governor minScale) the 0.5 clamp never applies, so dividing by
  // min(dpr, 2) recovers qualityScale exactly when dprCap has its default value 2.
  const derived = ratio !== null ? ratio / Math.min(dpr, 2) : null;
  return {
    governorScale: gov,
    derivedScale: derived,
    qualityScale: gov !== null ? gov : derived,
    qualitySource: gov !== null ? "governor __inwave.quality (?review hook)" : "canvas backing ratio / min(dpr, 2) (derived; assumes default dprCap=2)",
    canvas: { backingWidth: backingW, backingHeight: backingH, cssWidth: cssW, cssHeight: cssH, pixelRatio: ratio, devicePixelRatio: dpr },
  };
})()`;

function readCadenceExpression(seconds) {
  return `new Promise((resolve) => {
    const seconds = ${Number(seconds)};
    const deltas = [];
    let startTs = null;
    let lastTs = null;
    const finish = () => {
      const elapsedMs = lastTs - startTs;
      const sorted = deltas.slice().sort((a, b) => a - b);
      const at = (p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((sorted.length - 1) * p)))] : null;
      const sum = deltas.reduce((a, b) => a + b, 0);
      const meanMs = deltas.length ? sum / deltas.length : null;
      const p95Ms = at(0.95);
      const p99Ms = at(0.99);
      resolve({
        windowSeconds: elapsedMs / 1000,
        frames: deltas.length,
        meanFrameMs: meanMs,
        meanFps: elapsedMs > 0 ? (deltas.length * 1000) / elapsedMs : null,
        p50FrameMs: at(0.5),
        p95FrameMs: p95Ms,
        p99FrameMs: p99Ms,
        maxFrameMs: sorted.length ? sorted[sorted.length - 1] : null,
        p95Fps: p95Ms ? 1000 / p95Ms : null,
        stallsOver400ms: deltas.filter((d) => d > 400).length,
        slowFramesOver25ms: deltas.filter((d) => d > 25).length,
      });
    };
    function tick(ts) {
      if (startTs === null) {
        startTs = ts;
        lastTs = ts;
        requestAnimationFrame(tick);
        return;
      }
      deltas.push(ts - lastTs);
      lastTs = ts;
      if (ts - startTs >= seconds * 1000) finish();
      else requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  })`;
}

const WEBGL_DETACHED_PROBE = `(() => {
  const c = document.createElement("canvas");
  return Boolean(c.getContext("webgl2"));
})()`;

// --- Main --------------------------------------------------------------------
let server = null;
let fileDist = null;
let browser = null;
const report = {
  tool: "scripts/perf-probe.mjs",
  generatedAt: new Date().toISOString(),
  method: null,
  summary: null,
  samples: [],
};

try {
  const external = typeof args.url === "string";
  let url;
  if (external) {
    url = args.url;
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error(`--url must be http(s), got ${url}`);
  } else if (!existsSync(join(DIST, "index.html"))) {
    throw new Error(`dist/index.html missing in ${DIST}; run "npm run build" first (or pass --url <http://...>)`);
  } else if (args.file) {
    // file:// has no server root: /logo.webp resolves to the filesystem root.
    // Work on a throwaway copy of dist with that one URL made relative.
    fileDist = mkdtempSync(join(tmpdir(), "inwave-perf-dist-"));
    cpSync(DIST, fileDist, { recursive: true });
    for (const name of ["index.html", "main.js"]) {
      const p = join(fileDist, name);
      if (existsSync(p)) writeFileSync(p, readFileSync(p, "utf8").replaceAll('"/logo.webp"', '"./logo.webp"'));
    }
    url = pathToFileURL(join(fileDist, "index.html")).href;
  } else {
    server = await startServer();
    url = `http://127.0.0.1:${server.address().port}/`;
  }

  // Launch Chrome; if the default flags cannot create a WebGL2 context, retry once with
  // explicit ANGLE/SwiftShader software GL and label it honestly in the metadata.
  let activeFlags = "default (hardware if available, --enable-unsafe-swiftshader fallback enabled)";
  browser = await launchBrowser({ fileMode: args.file, external });
  let gl = await probeWebGl(browser);
  if (!gl.ok) {
    try {
      browser.ws?.close();
    } catch {}
    killTree(browser.proc);
    rmRetry(browser.profile);
    browser = null;
    activeFlags = "software fallback (--enable-unsafe-swiftshader --use-gl=angle --use-angle=swiftshader)";
    browser = await launchBrowser({ softwareGl: true, fileMode: args.file, external });
    gl = await probeWebGl(browser);
  }
  if (!gl.ok) {
    throw new Error(
      `WebGL2 context creation failed in headless Chrome (${CHROME}); no numbers were produced. ` +
        `Tried default flags and ANGLE/SwiftShader software flags. WebGL probe: ${JSON.stringify(gl)}`,
    );
  }
  const gpuClass = classifyGpu(gl.renderer, gl.vendor);
  const userAgent = await browser.evalJs("navigator.userAgent");

  const chromeVersion = browser.version?.Browser ?? "unknown";
  report.method = {
    whatOneSampleIs:
      "one fresh full page load (fresh CDP navigation from about:blank, cache disabled via Network.setCacheDisabled) " +
      "followed by one steady-state requestAnimationFrame cadence window with no player input (idle calm sea)",
    samples: args.samples,
    secondsPerSample: args.seconds,
    url,
    mode: external ? "external-url" : args.file ? "local-dist-file" : "local-dist-http (127.0.0.1 static server, uncompressed)",
    viewport: { width: Math.round(args.width), height: Math.round(args.height), deviceScaleFactor: args.dpr, mobile: false },
    headless: true,
    chrome: { path: CHROME, version: chromeVersion, flags: activeFlags },
    userAgent,
    gpu: { vendor: gl.vendor, renderer: gl.renderer, webglVersion: gl.version, classification: gpuClass },
    firstFrameDefinition:
      'performance.getEntriesByName("inwave:first-frame")[0].startTime: first completed scene.update() in the rAF loop ' +
      "(canonical mark in src/main.ts), ms since navigation timeOrigin. The pixel reaches the screen ~1 vsync later.",
    cadenceDefinition:
      "injected requestAnimationFrame loop timestamps for --seconds after the first-frame mark; meanFps = intervals / elapsed, " +
      "p95Fps = 1000 / p95 frame ms, frame count = rAF intervals in the window. Timestamps are display-refresh quantised.",
    qualityDefinition:
      "adaptive qualityScale from window.__inwave.quality when the URL carries ?review, else derived from canvas backing ratio / min(dpr, 2) (default dprCap=2)",
    firstSampleNote:
      "sample 1 runs in a freshly launched Chrome process and includes cold GPU/shader-pipeline warm-up; later samples reuse the " +
      "browser and navigate fresh with cache disabled. Read the distribution (median/min/max), not one sample.",
    caveat:
      "Headless desktop numbers do NOT prove mid-range phone 60fps; they are a local baseline. Steady-state here is idle calm sea " +
      "with no input; the 3-minute mixed-play protocol on a real phone (docs/perf-hillclimb-2027-01-01.md section 4) remains the gate.",
  };

  console.error(
    `[perf-probe] url=${url} samples=${args.samples} seconds=${args.seconds} viewport=${Math.round(args.width)}x${Math.round(args.height)}@${args.dpr} ` +
      `gpu=${gpuClass}: ${gl.renderer}`,
  );

  for (let i = 0; i < args.samples; i++) {
    browser.pageErrors.length = 0;
    browser.consoleErrors.length = 0;
    const loadP = browser.waitEvent("Page.loadEventFired", 30000);
    const nav = await browser.send("Page.navigate", { url }, 30000);
    if (nav.errorText) throw new Error(`Navigation to ${url} failed: ${nav.errorText}`);
    await loadP;
    try {
      await waitFor(
        () => browser.evalJs("performance.getEntriesByName('inwave:first-frame').length > 0"),
        { timeout: 60000, every: 50, label: `inwave:first-frame mark (sample ${i + 1})` },
      );
    } catch (err) {
      const errors = [...browser.pageErrors, ...browser.consoleErrors].slice(0, 3);
      const webgl = await browser.evalJs(WEBGL_DETACHED_PROBE).catch(() => null);
      throw new Error(
        `${err.message}. Detached WebGL2 probe=${webgl}; page errors: ${errors.length ? errors.join(" | ") : "(none reported)"}`,
      );
    }
    const m = await browser.evalJs(READ_METRICS);
    const qualityStart = await browser.evalJs(READ_QUALITY);
    const cadence = await browser.evalJs(readCadenceExpression(args.seconds), Math.max(60000, args.seconds * 1000 + 30000));
    const qualityEnd = await browser.evalJs(READ_QUALITY);
    const errors = [...browser.pageErrors, ...browser.consoleErrors];

    report.samples.push({
      index: i + 1,
      firstFrameMs: round(m.firstFrameMarks[0], 2),
      bootMs: round(m.bootMarks[0], 2),
      fcpMs: round(m.fcpMs, 2),
      responseStartMs: round(m.responseStartMs, 2),
      responseEndMs: round(m.responseEndMs, 2),
      domContentLoadedMs: round(m.domContentLoadedMs, 2),
      loadEventMs: round(m.loadEventMs, 2),
      cadence: {
        windowSeconds: round(cadence.windowSeconds, 3),
        frames: cadence.frames,
        meanFps: round(cadence.meanFps, 2),
        p95Fps: round(cadence.p95Fps, 2),
        meanFrameMs: round(cadence.meanFrameMs, 3),
        p50FrameMs: round(cadence.p50FrameMs, 3),
        p95FrameMs: round(cadence.p95FrameMs, 3),
        p99FrameMs: round(cadence.p99FrameMs, 3),
        maxFrameMs: round(cadence.maxFrameMs, 3),
        stallsOver400ms: cadence.stallsOver400ms,
        slowFramesOver25ms: cadence.slowFramesOver25ms,
      },
      qualityStart: {
        qualityScale: round(qualityStart.qualityScale, 4),
        source: qualityStart.qualitySource,
        governorScale: qualityStart.governorScale,
        canvas: qualityStart.canvas,
      },
      quality: {
        qualityScale: round(qualityEnd.qualityScale, 4),
        source: qualityEnd.qualitySource,
        governorScale: qualityEnd.governorScale,
        canvas: qualityEnd.canvas,
      },
      pageErrors: errors,
    });
    const s = report.samples[report.samples.length - 1];
    console.error(
      `[perf-probe] sample ${i + 1}/${args.samples}: firstFrame=${s.firstFrameMs}ms boot=${s.bootMs}ms responseEnd=${s.responseEndMs}ms ` +
        `fcp=${s.fcpMs}ms frames=${s.cadence.frames} meanFps=${s.cadence.meanFps} p95Fps=${s.cadence.p95Fps} ` +
        `p95Frame=${s.cadence.p95FrameMs}ms quality=${s.quality.qualityScale}`,
    );
  }

  const S = report.samples;
  const pick = (fn) => S.map(fn);
  const firstFrameMs = statTriple(pick((s) => s.firstFrameMs));
  report.summary = {
    firstFrameMs,
    bootMs: statTriple(pick((s) => s.bootMs)),
    fcpMs: statTriple(pick((s) => s.fcpMs)),
    responseStartMs: statTriple(pick((s) => s.responseStartMs)),
    responseEndMs: statTriple(pick((s) => s.responseEndMs)),
    domContentLoadedMs: statTriple(pick((s) => s.domContentLoadedMs)),
    loadEventMs: statTriple(pick((s) => s.loadEventMs)),
    fps: {
      meanFps: statTriple(pick((s) => s.cadence.meanFps)),
      p95Fps: statTriple(pick((s) => s.cadence.p95Fps)),
      p95FrameMs: statTriple(pick((s) => s.cadence.p95FrameMs), 3),
      frames: statTriple(pick((s) => s.cadence.frames), 0),
    },
    qualityScale: statTriple(pick((s) => s.quality.qualityScale), 4),
    budget: {
      firstFrameBudgetMs: 2000,
      firstFrameMedianPass: (firstFrameMs.median ?? Infinity) <= 2000,
      note: "budget gate is <= 2s measured on the target mid-range phone, not headless desktop",
    },
  };

  // --- Human table -----------------------------------------------------------
  const f = (n, w = 9) => (n === null || n === undefined ? "n/a" : String(n)).padStart(w);
  const lines = [];
  lines.push("");
  lines.push("inwave perf-probe - headless desktop local baseline (NOT a mid-range phone 60fps proof)");
  lines.push(`URL: ${url}`);
  lines.push(`Viewport: ${Math.round(args.width)}x${Math.round(args.height)} @${args.dpr}x | Browser ${chromeVersion} | GPU: ${gpuClass}`);
  lines.push(`GPU renderer: ${gl.renderer}`);
  lines.push(`Sample = 1 fresh load (cache disabled) + ${args.seconds}s idle rAF cadence window | samples: ${args.samples}`);
  lines.push("");
  lines.push(
    `#  firstFrame  boot  responseEnd   FCP   frames  meanFps  p95Fps  p95Frame  maxFrame  quality`,
  );
  lines.push(
    `-  ----------  ----  -----------  -----  ------  -------  ------  --------  --------  -------`,
  );
  for (const s of S) {
    lines.push(
      `${String(s.index).padStart(2)} ${f(s.firstFrameMs)} ${f(s.bootMs, 5)} ${f(s.responseEndMs, 12)} ${f(s.fcpMs, 5)} ` +
        `${f(s.cadence.frames, 7)} ${f(s.cadence.meanFps, 8)} ${f(s.cadence.p95Fps, 7)} ${f(s.cadence.p95FrameMs, 9)} ` +
        `${f(s.cadence.maxFrameMs, 9)} ${f(s.quality.qualityScale, 8)}`,
    );
  }
  const sum = report.summary;
  lines.push("");
  lines.push(
    `firstFrame median ${sum.firstFrameMs.median}ms (min ${sum.firstFrameMs.min} / max ${sum.firstFrameMs.max}) | ` +
      `boot median ${sum.bootMs.median}ms | responseEnd median ${sum.responseEndMs.median}ms | FCP median ${sum.fcpMs.median}ms`,
  );
  lines.push(
    `fps (per-sample mean) median ${sum.fps.meanFps.median} (min ${sum.fps.meanFps.min} / max ${sum.fps.meanFps.max}) | ` +
      `p95 fps median ${sum.fps.p95Fps.median} | p95 frame median ${sum.fps.p95FrameMs.median}ms | ` +
      `qualityScale median ${sum.qualityScale.median} (min ${sum.qualityScale.min} / max ${sum.qualityScale.max})`,
  );
  lines.push(
    `Note: sample 1 includes cold browser/GPU-process warm-up. Caveat: headless desktop numbers do NOT prove mid-range phone 60fps; local baseline only. Idle calm sea, no input.`,
  );
  console.log(lines.join("\n"));

  const json = JSON.stringify(report, null, 2);
  if (args.out) {
    const outPath = resolve(args.out);
    writeFileSync(outPath, json + "\n");
    console.error(`[perf-probe] wrote ${outPath}`);
  }
  console.log(json);
  process.exitCode = 0;
} catch (err) {
  console.error(`perf-probe: ${err?.message ?? err}`);
  process.exitCode = 1;
} finally {
  try {
    browser?.ws?.close();
  } catch {}
  if (browser) {
    killTree(browser.proc);
    rmRetry(browser.profile);
  }
  try {
    server?.close();
  } catch {}
  rmRetry(fileDist);
}
