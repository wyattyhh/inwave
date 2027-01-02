#!/usr/bin/env node
// Real-WebGL player-view capture for the inwave preview/build.
//
// Launches Chromium with software WebGL (ANGLE + SwiftShader in headless mode),
// emulates a phone or desktop viewport over CDP, and writes a PNG of what a
// visitor actually sees. Works against `file://` (default) or the live preview
// (`--url`).
//
// Usage:
//   node scripts/capture-player-view.mjs --file --out /tmp/night.png \
//     --path "/?time=23&still&t=6" --width 844 --height 390 --dpr 1.5
//   node scripts/capture-player-view.mjs --file --synthetic --out /tmp/seated.png \
//     --path "/?time=12&tune&review&steps=12" --width 390 --height 844 --dpr 1 \
//     --pose seated --capture-width 780 --capture-height 1688
//   node scripts/capture-player-view.mjs --file --synthetic --out /tmp/standing.png \
//     --path "/?time=12&tune&review&steps=12" --width 390 --height 844 --dpr 1 \
//     --pose standing --capture-width 780 --capture-height 1688
//
// --pose seated/standing drives the real in-app full-loop script through the
// ?tune panel (same stepSurfer path as a player) and waits for READY / RIDING.
// The tune panel and hint are hidden before capture.
//
// Software WebGL takes ~1-4 s per real frame, which would trip the game's
// 0.4 s stall gate and freeze simulation. --synthetic feeds the page a
// 60 Hz requestAnimationFrame timestamp (the real render still happens), so
// ?review&steps=12 advances simulation 0.2 s per rendered frame while the
// quality governor sees a healthy frame time. After the target state is
// reached the simulation is frozen (__inwaveSetSteps(0)) and the viewport is
// resized to --capture-width/height before the PNG is taken.
//
// Environment overrides:
//   INWAVE_CHROME=/path/to/chrome
//   INWAVE_CHROME_POLICY=/path/to/webgl-allowed-domains.txt (auto-detected)
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function parseArgs(argv) {
  const out = { width: 844, height: 390, dpr: 2, path: "/" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    if (key === "mobile" || key === "file" || key === "synthetic" || key === "dump-state") { out[key] = true; continue; }
    const val = argv[++i];
    out[key] = val;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const DIST = args.dist ? resolve(args.dist) : join(ROOT, "dist");
if (!args.out) {
  console.error("usage: node scripts/capture-player-view.mjs --out <file.png> [--file] [--path /?time=23&still&t=6] [--width 844 --height 390 --dpr 2] [--pose prone|seated|standing] [--synthetic]");
  process.exit(2);
}

function findChrome() {
  const candidates = [
    process.env.INWAVE_CHROME,
    "/opt/meta-chromium/chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ...(process.platform === "win32"
      ? [
          join(process.env.ProgramFiles ?? "C:\\Program Files", "Google\\Chrome\\Application\\chrome.exe"),
          join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Google\\Chrome\\Application\\chrome.exe"),
          join(process.env.LOCALAPPDATA ?? "", "Google\\Chrome\\Application\\chrome.exe"),
          join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
          join(process.env.ProgramFiles ?? "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
          join(process.env.LOCALAPPDATA ?? "", "Microsoft\\Edge\\Application\\msedge.exe"),
        ]
      : []),
  ].filter((c) => typeof c === "string" && c.length > 0);
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error("No Chromium/Chrome/Edge binary found; set INWAVE_CHROME to the browser executable");
}

function findPolicy() {
  const path = process.env.INWAVE_CHROME_POLICY ??
    (process.platform === "linux"
      ? "/var/lib/hatch-browser/rootfs-base/usr/share/hatch/chromium/webgl-allowed-domains.txt"
      : "");
  if (!path || !existsSync(path)) return null;
  return { path, sha: createHash("sha256").update(readFileSync(path)).digest("hex") };
}

function startServer() {
  if (!existsSync(join(DIST, "index.html"))) throw new Error(`dist/index.html missing in ${DIST}; run npm run build first`);
  return new Promise((resolveServer) => {
    const server = createServer((req, res) => {
      try {
        const url = new URL(req.url, "http://127.0.0.1");
        let rel = decodeURIComponent(url.pathname);
        if (rel.endsWith("/")) rel += "index.html";
        const full = normalize(join(DIST, rel));
        if (!full.startsWith(DIST) || !existsSync(full) || statSync(full).isDirectory()) {
          res.writeHead(404).end("not found");
          return;
        }
        res.writeHead(200, { "Content-Type": MIME[extname(full)] ?? "application/octet-stream" });
        res.end(readFileSync(full));
      } catch (err) {
        res.writeHead(500).end(String(err));
      }
    });
    server.listen(0, "127.0.0.1", () => resolveServer(server));
  });
}

async function waitFor(fn, { timeout = 60000, every = 100, label = "condition" } = {}) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, every));
  }
}

const external = typeof args.url === "string";
const localHttp = !args.file && !external;
const server = localHttp ? await startServer() : null;
const port = server ? server.address().port : 0;
let fileDist = DIST;
if (args.file) {
  // file:// has no server root: /logo.webp resolves to the filesystem root.
  // Work on a throwaway copy of dist with that one URL made relative.
  fileDist = mkdtempSync(join(tmpdir(), "inwave-dist-"));
  cpSync(DIST, fileDist, { recursive: true });
  for (const name of ["index.html", "main.js"]) {
    const p = join(fileDist, name);
    if (existsSync(p)) writeFileSync(p, readFileSync(p, "utf8").replaceAll('"/logo.webp"', '"./logo.webp"'));
  }
}
const profile = mkdtempSync(join(tmpdir(), "inwave-chrome-"));
const chrome = findChrome();
const policy = findPolicy();
const dbgPort = 9300 + Math.floor(Math.random() * 500);
const flags = [
  ...(process.env.INWAVE_HEADED ? [] : ["--headless=new"]),
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--disable-gpu-sandbox",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--hide-scrollbars",
  ...(external ? [] : ["--no-proxy-server"]),
  "--allow-file-access-from-files",
  "--disable-web-security",
  "--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessForNavigations,LocalNetworkAccessForSubframeNavigations,LocalNetworkAccessForWorkers,LocalNetworkAccessForFencedFrameNavigations,BlockInsecurePrivateNetworkRequests",
  "--enable-unsafe-swiftshader",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  `--user-data-dir=${profile}`,
  `--remote-debugging-port=${dbgPort}`,
];
if (policy) {
  flags.push(`--hatch-webgl-allowed-domains-file=${policy.path}`);
  flags.push(`--hatch-webgl-allowed-domains-sha256=${policy.sha}`);
}
let fileQuery = args.path === "/" ? "" : args.path;
if (args.file) {
  if (fileQuery.startsWith("/?")) fileQuery = fileQuery.slice(1);
  else if (fileQuery.startsWith("/")) fileQuery = `?${fileQuery.slice(1)}`;
}
const url = external
  ? args.url
  : args.file
    ? `${pathToFileURL(join(fileDist, "index.html")).href}${fileQuery}`
    : `http://127.0.0.1:${port}${args.path}`;
// Launch straight at the target URL: a CDP navigation from about:blank is
// treated as a public-page -> local-network request by Chromium 158's LNA
// checks and blocked (ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS).
flags.push(url);

const proc = spawn(chrome, flags, { stdio: ["ignore", "ignore", "pipe"] });
let stderr = "";
proc.stderr.on("data", (d) => { stderr += d.toString(); if (stderr.length > 20000) stderr = stderr.slice(-10000); });

let ws;
try {
  const version = await waitFor(async () => {
    try {
      const r = await fetch(`http://127.0.0.1:${dbgPort}/json/version`);
      return r.ok ? r.json() : null;
    } catch { return null; }
  }, { timeout: 20000, every: 150, label: "Chromium CDP" });
  const targets = await (await fetch(`http://127.0.0.1:${dbgPort}/json/list`)).json();
  const page = targets.find((t) => t.type === "page");
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === "Runtime.exceptionThrown") {
      pageErrors.push(msg.params.exceptionDetails?.text ?? "uncaught exception");
    }
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
      const text = msg.params.args.map((a) => a.value ?? a.description ?? "").join(" ");
      if (/Shader Error|FRAGMENT|VERTEX/i.test(text)) pageErrors.push(text.slice(0, 2000));
    }
    if (msg.id && pending.has(msg.id)) {
      const { res, rej } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text ?? JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  };
  const readWaveFade = async () => evalJs(`(() => {
    const s = window.__inwave;
    if (s && typeof s.waveFade === 'number') return s.waveFade;
    return typeof window.__inwaveWaveFade === 'number' ? window.__inwaveWaveFade : null;
  })()`);

  await send("Page.enable");
  await send("Runtime.enable");

  if (args.synthetic) {
    const tickMs = Number(args["tick-ms"] || 16.7);
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        const tickMs = ${tickMs};
        const raf = window.requestAnimationFrame.bind(window);
        let synthetic = performance.now() + tickMs;
        window.inwaveCaptureTickMs = tickMs;
        window.requestAnimationFrame = (cb) => raf(() => {
          const dt = window.inwaveCaptureTickMs === undefined ? tickMs : Number(window.inwaveCaptureTickMs);
          synthetic += dt;
          cb(synthetic);
        });
      })();`,
    });
    await send("Page.reload");
    await new Promise((r) => setTimeout(r, 300));
  }

  await send("Emulation.setDeviceMetricsOverride", {
    width: Number(args.width),
    height: Number(args.height),
    deviceScaleFactor: Number(args.dpr),
    mobile: args.mobile ?? false,
  });

  await waitFor(() => evalJs("document.readyState === 'complete' && !!document.querySelector('#scene')"), { timeout: 30000, label: "page load" });
  await waitFor(() => evalJs("performance.getEntriesByName('inwave:first-frame').length > 0"), { timeout: 90000, label: "first WebGL frame" });

  if (args.pose === "seated" || args.pose === "standing" || args.pose === "custom") {
    await waitFor(() => evalJs("!!document.querySelector('#tune-script-run')"), { timeout: 20000, label: "tune script panel" });
    if (args.pose === "standing" || args.pose === "custom") {
      await evalJs(`(() => {
        const sel = document.querySelector('#tune-script-outcome');
        if (sel) { sel.value = 'ride'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
      })()`);
    }
    await evalJs("document.querySelector('#tune-script-run').click()");
    if (args["until-js"]) {
      await waitFor(() => evalJs(`Boolean(${args["until-js"]})`), { timeout: 300000, every: 80, label: "until-js" });
    } else {
      const token = args.token ?? (args.pose === "seated" ? "SITTING ·" : "RIDING ·");
      await waitFor(
        () => evalJs(`document.querySelector('#tune-script-rows')?.textContent.includes(${JSON.stringify(token)}) ?? false`),
        { timeout: 240000, every: 120, label: `${token} state` },
      );
    }
    const after = Number(args["after-token-frames"] || args["after-until-frames"] || 0);
    if (after > 0) {
      await evalJs(`new Promise((resolve) => {
        let left = ${after};
        const step = () => { if (left-- <= 0) resolve(true); else requestAnimationFrame(step); };
        requestAnimationFrame(step);
      })`);
    }
    // Freeze simulation + pose clock, hide the tune UI and first-visit hint.
    await evalJs(`(() => {
      window.inwaveCaptureTickMs = 0;
      const s = document.createElement('style');
      s.textContent = '#tune-panel,#hint{display:none!important}';
      document.head.appendChild(s);
    })()`);
    if (args["capture-width"] || args["capture-height"] || args["capture-dpr"]) {
      await send("Emulation.setDeviceMetricsOverride", {
        width: Number(args["capture-width"] || args.width),
        height: Number(args["capture-height"] || args.height),
        deviceScaleFactor: Number(args["capture-dpr"] || args.dpr),
        mobile: args.mobile ?? false,
      });
      // Let one game frame redraw the resized canvas at the frozen pose.
      await evalJs("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))");
    }
    if (args["dump-state"]) {
      const state = await evalJs("JSON.stringify({review: window.__inwave ?? null, seated: window.__inwaveSeated ?? null})");
      console.error("[state]", state);
    }
  } else {
    // Wait for the wave field to reach full strength instead of an arbitrary
    // wall-clock sleep. ?still and ?review are deterministic (waveFade = 1 from
    // the first frame); normal play fades in over the first ~0.8 s of active
    // wave time. Software WebGL can trip the stall gate and freeze wave time,
    // so fail loudly with the remedy rather than capture a flat sea.
    await waitFor(async () => {
      const fade = await readWaveFade();
      return typeof fade === "number" && fade >= 0.99;
    }, {
      timeout: Number(args["fade-timeout"] ?? 60000),
      every: 100,
      label: "waveFade >= 0.99 (use ?still&t=..., ?review&steps=N, or --synthetic on slow software WebGL)",
    });
    // Wait for the canvas entry dissolve (index.html: 400 ms opacity) to finish.
    await waitFor(
      () => evalJs(`(() => {
        const c = document.querySelector('#scene');
        return !c || Number(getComputedStyle(c).opacity) >= 0.999;
      })()`),
      { timeout: 10000, every: 50, label: "canvas reveal opacity" },
    );
    if (args.wait !== undefined) await new Promise((r) => setTimeout(r, Number(args.wait)));
  }

  // Hard guard: never write a PNG that silently froze at waveFade < 1. Applies
  // to every path; ?still&t=... keeps waveFade = 1 even when no wave has
  // reached the lineup yet. Override only when deliberately inspecting the
  // fade-in itself with --allow-faded.
  const fadeAtCapture = await readWaveFade();
  if (typeof fadeAtCapture === "number" && fadeAtCapture < 0.99 && !args["allow-faded"]) {
    throw new Error(
      `refusing capture: waveFade=${fadeAtCapture.toFixed(3)} < 0.99; use ?still&t=..., ?review, or --synthetic (or pass --allow-faded)`,
    );
  }

  if (pageErrors.length > 0) {
    throw new Error(`refusing capture: page reported ${pageErrors.length} error(s), first: ${pageErrors[0]}`);
  }

  const glInfo = await evalJs(`(() => {
    const c = document.querySelector('#scene');
    const gl = c && c.getContext('webgl2');
    if (!gl) return 'no-webgl2';
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  })()`);
  console.error(
    `[capture] ${args.width}x${args.height}@${args.dpr} ${url} renderer=${glInfo} waveFade=${typeof fadeAtCapture === "number" ? fadeAtCapture.toFixed(3) : "n/a"}`,
  );
  const shot = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
  writeFileSync(args.out, Buffer.from(shot.data, "base64"));
  console.error(`[capture] wrote ${args.out}`);
} finally {
  try { ws?.close(); } catch {}
  proc.kill("SIGKILL");
  server?.close();
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  if (args.file) try { rmSync(fileDist, { recursive: true, force: true }); } catch {}
}
