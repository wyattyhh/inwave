// Real-WebGL shader compile regression guard.
//
// Commit 8561b04 fixed iwWhitewaterAlpha returning vec4 while its GLSL
// declaration was still float: the sea fragment shader failed to compile in
// real WebGL, yet `npm test` stayed green because test/glsl-eval.mjs ignores
// GLSL types. Only scripts/capture-player-view.mjs caught it, and that script
// was not part of the suite.
//
// This test builds the current tree, loads the real page in headless
// Chromium/Chrome/Edge over CDP (Node built-ins only) with software WebGL, and
// fails on any shader compile/link error, uncaught exception, or page error.
// Missing browser fails loudly (set INWAVE_CHROME); it never silently passes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

// Any of these in a console error means the real GPU/ANGLE compiler rejected
// a program (three.js formats shader failures as "WebGLProgram: Shader Error").
const SHADER_ERROR_RE =
  /WebGLProgram|Shader Error|VALIDATE_STATUS|Program Info Log|ERROR:\s*\d+:\d+|FRAGMENT|VERTEX|compileShader|linkProgram/i;

function findChrome() {
  const env = process.env.INWAVE_CHROME;
  const candidates = [
    env,
    "/opt/meta-chromium/chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ];
  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles ?? "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    const local = process.env.LOCALAPPDATA;
    candidates.push(
      join(pf, "Google\\Chrome\\Application\\chrome.exe"),
      join(pf86, "Google\\Chrome\\Application\\chrome.exe"),
      join(pf86, "Microsoft\\Edge\\Application\\msedge.exe"),
      join(pf, "Microsoft\\Edge\\Application\\msedge.exe"),
    );
    if (local) {
      candidates.push(
        join(local, "Google\\Chrome\\Application\\chrome.exe"),
        join(local, "Microsoft\\Edge\\Application\\msedge.exe"),
      );
    }
  }
  for (const c of candidates) {
    if (typeof c === "string" && c && existsSync(c)) return c;
  }
  throw new Error(
    "Real-WebGL shader guard needs Chrome/Chromium/Edge, but none was found. " +
      "Install Chrome/Chromium or set INWAVE_CHROME to the browser executable " +
      `(checked INWAVE_CHROME=${JSON.stringify(env ?? null)}, Linux defaults, macOS Chrome, Windows Chrome/Edge paths).`,
  );
}

function findPolicy() {
  // Linux CI container policy file; harmless no-op elsewhere.
  const path =
    process.env.INWAVE_CHROME_POLICY ??
    (process.platform === "linux"
      ? "/var/lib/hatch-browser/rootfs-base/usr/share/hatch/chromium/webgl-allowed-domains.txt"
      : "");
  if (!path || !existsSync(path)) return null;
  return { path, sha: createHash("sha256").update(readFileSync(path)).digest("hex") };
}

function startServer(distDir) {
  return new Promise((resolveServer, reject) => {
    const server = createServer((req, res) => {
      try {
        const url = new URL(req.url, "http://127.0.0.1");
        let rel = decodeURIComponent(url.pathname);
        if (rel.endsWith("/")) rel += "index.html";
        const full = normalize(join(distDir, rel));
        if (!full.startsWith(distDir) || !existsSync(full) || statSync(full).isDirectory()) {
          res.writeHead(404).end("not found");
          return;
        }
        res.writeHead(200, { "Content-Type": MIME[extname(full)] ?? "application/octet-stream" });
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

async function waitFor(fn, { timeout, every = 100, label, onTick } = {}) {
  const start = Date.now();
  for (;;) {
    onTick?.();
    let value;
    try {
      value = await fn();
    } catch {
      value = null;
    }
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`Timed out after ${timeout}ms waiting for ${label}`);
    await sleep(every);
  }
}

function killTree(proc) {
  if (!proc || proc.exitCode !== null) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore", timeout: 5000, windowsHide: true });
    } catch {}
  }
  try { proc.kill("SIGKILL"); } catch {}
}

async function removeDir(dir) {
  for (let i = 0; i < 20; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      if (!existsSync(dir)) return;
    } catch {}
    await sleep(100);
  }
}

// Copy the project inputs into an isolated temp dir and link node_modules so
// scripts/build.mjs runs there without touching the shared repo-root dist/
// (test/perf-mobile.test.mjs rebuilds that concurrently under --test-concurrency).
function prepareBuildProject(dest) {
  for (const dir of ["src", "public", "scripts"]) {
    const src = join(ROOT, dir);
    if (existsSync(src)) {
      cpSync(src, join(dest, dir), {
        recursive: true,
        filter: (p) => !/[\\/]node_modules([\\/]|$)/.test(p),
      });
    }
  }
  for (const file of ["index.html", "package.json"]) {
    const src = join(ROOT, file);
    if (existsSync(src)) copyFileSync(src, join(dest, file));
  }
  symlinkSync(join(ROOT, "node_modules"), join(dest, "node_modules"), process.platform === "win32" ? "junction" : "dir");
}

// Remove the project copy without ever recursing through the node_modules link.
function removeBuildProject(dir) {
  const link = join(dir, "node_modules");
  try {
    if (lstatSync(link).isSymbolicLink()) {
      if (process.platform === "win32") rmdirSync(link);
      else unlinkSync(link);
    }
  } catch {}
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
}

test("real WebGL compiles the built page's shaders with no shader or page errors", { timeout: 30000 }, async () => {
  const chrome = findChrome();

  const buildRoot = mkdtempSync(join(tmpdir(), "inwave-webgl-build-"));
  const DIST = join(buildRoot, "dist");
  const profile = mkdtempSync(join(tmpdir(), "inwave-webgl-guard-"));
  let server = null;
  let proc = null;
  let ws = null;
  let stderr = "";
  try {
    // Build fresh dist from a copy of the current tree so a shader source edit
    // can never be masked by a stale bundle, without racing the shared dist/.
    prepareBuildProject(buildRoot);
    const build = spawnSync(process.execPath, [join(buildRoot, "scripts/build.mjs")], {
      cwd: buildRoot,
      encoding: "utf8",
      timeout: 20000,
      windowsHide: true,
    });
    assert.equal(
      build.status,
      0,
      `build failed (status ${build.status}):\n${(build.stderr || "") + (build.stdout || "")}`.slice(0, 4000),
    );
    assert.ok(existsSync(join(DIST, "index.html")), "dist/index.html missing after build");

    server = await startServer(DIST);
    const port = server.address().port;
    const pageUrl = `http://127.0.0.1:${port}/?time=12&still&t=6`;
    const policy = findPolicy();

    const flags = [
      "--headless=new",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu-sandbox",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--mute-audio",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--hide-scrollbars",
      "--no-proxy-server",
      "--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessForNavigations,LocalNetworkAccessForSubframeNavigations,LocalNetworkAccessForWorkers,LocalNetworkAccessForFencedFrameNavigations,BlockInsecurePrivateNetworkRequests",
      "--enable-unsafe-swiftshader",
      "--use-gl=angle",
      "--use-angle=swiftshader",
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
    ];
    if (policy) {
      flags.push(`--hatch-webgl-allowed-domains-file=${policy.path}`);
      flags.push(`--hatch-webgl-allowed-domains-sha256=${policy.sha}`);
    }
    flags.push("about:blank");

    proc = spawn(chrome, flags, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    proc.stderr.on("data", (d) => {
      stderr += d.toString();
      if (stderr.length > 12000) stderr = stderr.slice(-6000);
    });
    let exitInfo = null;
    proc.once("exit", (code, signal) => { exitInfo = { code, signal }; });

    const devToolsPort = await waitFor(
      () => {
        const f = join(profile, "DevToolsActivePort");
        if (!existsSync(f)) return null;
        const lines = readFileSync(f, "utf8").trim().split(/\r?\n/);
        return lines[0] ? Number(lines[0]) : null;
      },
      { timeout: 10000, every: 100, label: "Chromium DevToolsActivePort" },
    );

    const targets = await waitFor(
      async () => {
        try {
          const r = await fetch(`http://127.0.0.1:${devToolsPort}/json/list`, { signal: AbortSignal.timeout(2000) });
          if (!r.ok) return null;
          const list = await r.json();
          return list.find((t) => t.type === "page") ?? null;
        } catch {
          return null;
        }
      },
      { timeout: 10000, every: 150, label: "Chromium page target" },
    );

    ws = new WebSocket(targets.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error("CDP WebSocket open timed out")), 5000);
      ws.onopen = () => { clearTimeout(timer); res(); };
      ws.onerror = () => { clearTimeout(timer); rej(new Error("CDP WebSocket failed to open")); };
    });

    let seq = 0;
    const pending = new Map();
    const shaderErrors = [];
    const pageErrors = [];
    const consoleErrors = [];
    const classifyConsole = (text) => {
      if (SHADER_ERROR_RE.test(text)) shaderErrors.push(text);
      else consoleErrors.push(text);
    };
    const formatArg = (a) => {
      if (a.value !== undefined) return typeof a.value === "string" ? a.value : JSON.stringify(a.value);
      return a.description ?? a.unserializableValue ?? "";
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        classifyConsole(msg.params.args.map(formatArg).join(" ").slice(0, 4000));
      }
      if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params.exceptionDetails ?? {};
        const desc = d.exception?.description ?? d.exception?.value ?? "";
        pageErrors.push(`${d.text ?? "uncaught exception"}${desc ? `: ${desc}` : ""}`.slice(0, 4000));
      }
      if (msg.method === "Log.entryAdded" && msg.params.entry?.level === "error") {
        // Runtime.consoleAPICalled already reports console.* errors.
        if (msg.params.entry.source !== "console-api") {
          pageErrors.push(`[log ${msg.params.entry.source}] ${msg.params.entry.text}`.slice(0, 4000));
        }
      }
      if (msg.id && pending.has(msg.id)) {
        const { res, rej, timer } = pending.get(msg.id);
        clearTimeout(timer);
        pending.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      }
    };
    ws.onclose = () => {
      for (const { rej, timer } of pending.values()) {
        clearTimeout(timer);
        rej(new Error("CDP WebSocket closed"));
      }
      pending.clear();
    };
    const send = (method, params = {}, timeoutMs = 5000) =>
      new Promise((res, rej) => {
        if (!ws || ws.readyState !== WebSocket.OPEN) {
          rej(new Error(`CDP not open for ${method}`));
          return;
        }
        const id = ++seq;
        const timer = setTimeout(() => {
          pending.delete(id);
          rej(new Error(`CDP ${method} timed out`));
        }, timeoutMs);
        pending.set(id, { res, rej, timer });
        ws.send(JSON.stringify({ id, method, params }));
      });
    const evalJs = async (expression, timeoutMs = 5000) => {
      const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text ?? JSON.stringify(r.exceptionDetails));
      return r.result?.value;
    };
    const throwIfErrors = () => {
      if (shaderErrors.length > 0) {
        throw new Error(
          `real WebGL reported ${shaderErrors.length} shader compile/link error(s); ` +
            `first:\n${shaderErrors[0]}`,
        );
      }
      if (pageErrors.length > 0) {
        throw new Error(`page reported ${pageErrors.length} error(s); first:\n${pageErrors[0]}`);
      }
      if (consoleErrors.length > 0) {
        throw new Error(`page logged ${consoleErrors.length} console error(s); first:\n${consoleErrors[0]}`);
      }
    };

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Log.enable");
    await send("Page.navigate", { url: pageUrl });

    await waitFor(
      () => evalJs("document.readyState === 'complete' && !!document.querySelector('#scene')"),
      { timeout: 12000, every: 100, label: "page load", onTick: throwIfErrors },
    );
    await waitFor(
      () => evalJs("performance.getEntriesByName('inwave:first-frame').length > 0 && document.querySelector('#scene').classList.contains('is-ready')"),
      { timeout: 15000, every: 100, label: "first rendered WebGL frame", onTick: throwIfErrors },
    );
    // Give any late console/exception events a moment to arrive before judging.
    await sleep(250);
    throwIfErrors();

    const info = await evalJs(`(() => {
      const c = document.querySelector('#scene');
      const gl = c && c.getContext('webgl2');
      if (!gl) return { gl: false };
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        gl: true,
        version: gl.getParameter(gl.VERSION),
        renderer: gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
        renderedFrames: window.__inwave?.renderedFrames ?? null,
      };
    })()`);
    assert.ok(info?.gl, "page did not create a real WebGL2 context");
    assert.ok(typeof info.renderer === "string" && info.renderer.length > 0, "WebGL renderer string missing");

    // Final check after the render probe in case the probe surfaced an error.
    await sleep(150);
    throwIfErrors();

    assert.deepEqual(shaderErrors, [], `shader compile/link errors:\n${shaderErrors.join("\n---\n")}`);
    assert.deepEqual(pageErrors, [], `page errors:\n${pageErrors.join("\n---\n")}`);
    assert.deepEqual(consoleErrors, [], `console errors:\n${consoleErrors.join("\n---\n")}`);
  } finally {
    try { ws?.close(); } catch {}
    if (proc) {
      const exited = new Promise((r) => {
        if (proc.exitCode !== null) r();
        else {
          proc.once("exit", r);
          setTimeout(r, 2000);
        }
      });
      killTree(proc);
      await exited;
    }
    if (server) {
      await new Promise((r) => server.close(() => r()));
      server = null;
    }
    removeBuildProject(buildRoot);
    await removeDir(profile);
  }
});
