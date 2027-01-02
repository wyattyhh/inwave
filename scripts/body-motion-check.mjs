#!/usr/bin/env node
// Body/camera motion check: drives the REAL in-app full-loop script (the ?tune
// panel's "Run script" button, #tune-script-run / #tune-script-rows) in a single
// headless Chrome CDP session and saves real-WebGL PNGs at each key body/camera
// phase plus a motion-report.json with the script's own pass/fail report.
//
// Usage:
//   node scripts/body-motion-check.mjs [--out-dir <dir>] [--preset portrait|landscape]
//     [--width 390 --height 844 --dpr 2] [--hour 12] [--tick-ms 45] [--build]
//     [--names paddle,ride_forward,...] [--timeout-ms 300000] [--poll-ms 80]
//     [--angle auto|swiftshader|d3d11|default]
//
//   --preset portrait  = 390x844 @ dpr 2 (default)
//   --preset landscape = 844x390 @ dpr 2
//   Explicit --width/--height/--dpr override the preset. There is no --views
//   flag: run the script twice (e.g. --preset portrait then --preset landscape)
//   with different --out-dir values.
//
// Targets: prone_rest, paddle, sit, turn, lookback, popup, ride_forward,
// ride_lookup, ride_lookdown, ride_lookright, ride_lookleft.
// - paddle is captured LATE in the 1.0 s "Paddle out" step (board speed under
//   paddle and the right arm inside its underwater pull phase, reviewState
//   strokePhase 0.03..0.34) so the hands/arms are in a real stroke, not still
//   resting on the deck.
// - ride_forward is captured during the "Ride the shoulder" row while standing
//   in RIDING (popUp >= 0.9), before the script's swipe-down camera step.
// - ride_lookdown is the script's own "Swipe down — camera look only" step.
// - ride_lookup / ride_lookright / ride_lookleft: the full-loop script has NO
//   look-up/look-right/look-left steps (those exist only in the pure-logic
//   ?script=perfect-wave scenario), and during a script run the runner's input
//   replaces real pointer input (src/main.ts: activeRunner ? activeRunner.input()
//   : realInput). So after the completed full-loop run (whose report is kept as
//   `scriptReport`), this script starts a second run and clicks the tune
//   panel's own Stop button (#tune-script-stop) once state.mode === "RIDING";
//   stopping aborts the second runner and hands input back to PointerDrag
//   (src/input.ts). It then dispatches real PointerEvents (pointerType touch:
//   pointerdown -> held drag right / left / up -> pointerup) on #scene, waits
//   until window.__inwave shows the look changed (gazeYaw offset >= 0.55 rad
//   for right/left, gazePitch lifted >= 0.32 rad and gazeYaw back near forward
//   for up), and freezes the clock to save each PNG. No product hooks or src
//   changes are involved; the second (aborted) run is recorded under `lookRun`
//   in motion-report.json and never replaces the completed scriptReport.
//
// Notes:
// - Serves local dist/ over 127.0.0.1 (fails clearly if dist is missing; --build
//   runs `node scripts/build.mjs` once first). Honors INWAVE_CHROME.
// - Opens /?time=<hour>&tune&review&steps=12 in headless Chrome, same launch
//   pattern as scripts/capture-player-view.mjs (SwiftShader software WebGL
//   flags). `--angle` default auto: on Windows it first tries ANGLE D3D11
//   (host GPU, ~15 ms/frame vs ~1 s/frame SwiftShader at 780x1688) and falls
//   back to SwiftShader if that fails; both are real WebGL and the renderer
//   string is recorded in the report. Pass `--angle swiftshader` to force the
//   software path.
// - Synthetic rAF clock: ?review&steps=12 starts with 12 physics substeps per
//   rendered frame and the main loop feeds the synthetic frame gap as each
//   substep dt. The per-rAF gap (window.inwaveCaptureTickMs) is held constant at
//   the game's natural 60 Hz step (16.667 ms); only substepsPerFrame (1..12,
//   via the review hook window.__inwaveSetSteps) varies per phase. Effective
//   sim ms per rendered frame = substepsPerFrame x 16.667 ms. A constant substep
//   keeps the quality governor at full resolution (it degrades when the median
//   per-rAF gap exceeds 1.18 x the p20 gap) and physics matches normal play.
// - Adaptive pacing (see computeSchedule): long non-target phases (wait for the
//   wave, ride, ride-end) run fast (200 ms/frame = 12 substeps on SwiftShader;
//   ~33 ms/frame = 2 substeps on a fast GPU so one 100 ms tune-panel DOM repaint
//   spans < ~0.2 s of sim), while the target steps and the step right before
//   each target run slower. `--tick-ms` (default 45) is the base capture tick;
//   the schedule is derived from the measured wall ms per rendered frame and
//   recorded in motion-report.json (`pacing`).
// - An in-page raw-rAF monitor reads #tune-script-rows > div every frame,
//   applies the pacing, and when a pending target's LIVE row and phase
//   condition hold it freezes window.inwaveCaptureTickMs = 0 on that exact
//   frame. Node polls for the request (~poll-ms), waits 2 raw frames (frozen
//   frame drawn + tune DOM repaint), saves the PNG, then resumes the monitor.
// - Look targets that cannot be reached (look run never reaches RIDING, the
//   ride ends before the settle condition, or a pointer drag condition times
//   out) are reported as missed with the concrete reason and the run continues.
// - Stale <out-dir>/<name>.png files for the requested targets are removed at
//   start so a missed target can never reuse an older image.
//
// Exit codes: 0 when the run produced at least one capture (missed targets and
// flagged script steps are warnings); 1 on fatal start failure or zero captures.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const DIST = join(ROOT, "dist");
const REVIEW_STEPS = 12;
const DEFAULT_OUT_DIR =
  process.platform === "win32"
    ? "C:\\Users\\Wyatt\\AppData\\Local\\Temp\\opencode\\adeck-verify\\motion"
    : join(tmpdir(), "opencode", "adeck-verify", "motion");
const START_TIMEOUT_MS = 10000;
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
  const out = {};
  const flags = new Set(["build"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    if (flags.has(key)) {
      out[key] = true;
      continue;
    }
    const val = argv[++i];
    if (val === undefined) {
      console.error(`[error] missing value for --${key}`);
      process.exit(2);
    }
    out[key] = val;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const PRESETS = {
  portrait: { width: 390, height: 844, dpr: 2 },
  landscape: { width: 844, height: 390, dpr: 2 },
};
const presetName = args.preset === undefined ? "portrait" : String(args.preset).toLowerCase();
if (!Object.prototype.hasOwnProperty.call(PRESETS, presetName)) {
  console.error(`[error] --preset must be portrait or landscape (got ${args.preset})`);
  process.exit(2);
}
const preset = PRESETS[presetName];
const width = Number(args.width ?? preset.width);
const height = Number(args.height ?? preset.height);
const dpr = Number(args.dpr ?? preset.dpr);
const hour = Number(args.hour ?? 12);
const tickMs = Number(args["tick-ms"] ?? 45);
const timeoutMs = Number(args["timeout-ms"] ?? 300000);
const pollMs = Math.max(20, Number(args["poll-ms"] ?? 80));
const angleMode = String(args.angle ?? process.env.INWAVE_MOTION_ANGLE ?? "auto").toLowerCase();
if (!["auto", "swiftshader", "d3d11", "default"].includes(angleMode)) {
  console.error(`[error] --angle must be auto, swiftshader, d3d11 or default (got ${angleMode})`);
  process.exit(2);
}
const outDir = resolve(args["out-dir"] ?? DEFAULT_OUT_DIR);
for (const [name, value] of [["width", width], ["height", height], ["dpr", dpr], ["tick-ms", tickMs]]) {
  if (!Number.isFinite(value) || value <= 0) {
    console.error(`[error] --${name} must be a positive number (got ${value})`);
    process.exit(2);
  }
}
if (!Number.isFinite(hour) || hour < 0 || hour > 24) {
  console.error(`[error] --hour must be between 0 and 24 (got ${hour})`);
  process.exit(2);
}
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
  console.error(`[error] --timeout-ms must be a positive number (got ${timeoutMs})`);
  process.exit(2);
}
if (tickMs < 10 || tickMs > 100) {
  console.error(`[error] --tick-ms must be between 10 and 100 (default 45); got ${tickMs}`);
  process.exit(2);
}
// Adaptive pacing (effective simulation ms per rendered frame).
//
// The physics substep (and therefore the per-rAF synthetic gap) is held at ONE
// constant value, the game's natural 60 Hz step (16.67 ms), for the whole run.
// Only the number of substeps per rendered frame (1..12, via the review hook
// window.__inwaveSetSteps) varies per phase. That matters because the quality
// governor estimates the display refresh from the p20 of recent per-rAF gaps:
// mixing micro-steps with larger ones drops p20 and makes the median gap look
// "slow", which degrades render resolution mid-run. A constant 16.67 ms gap is
// healthy (degrade threshold = 1.18 x 16.7 = 19.7 ms), so quality scale stays
// at 1.0 (full resolution), and physics matches the game's normal 60 fps step.
//
// Effective tick per rendered frame = substeps x 16.67 ms, quantized:
//  - fast  : long non-target phases (wait for the wave, ride, 11 s ride-end).
//            SwiftShader (~1 s/frame at 780x1688): 12 substeps = 200 ms/frame.
//            Real GPU (~15 ms/frame): 2 substeps = 33 ms/frame so one 100 ms
//            tune-panel DOM repaint spans < ~0.2 s of sim.
//  - pre   : the non-target step right before a target, bounded so its final
//            frame cannot spill far into a short target step.
//  - target: the step being captured; sized from the measured wall ms/frame so
//            short steps (sit 0.4 s, lookdown 0.5 s) last long enough in wall
//            time to be observed through the panel's 100 ms DOM repaint.
const SUBSTEP_MS = Number((1000 / 60).toFixed(6));
const MAX_FAST_TICK = 200;
const MIN_TARGET_REAL_MS = 700;
const clampNum = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const substepsFor = (eff) => Math.min(12, Math.max(1, Math.round(eff / SUBSTEP_MS)));
const quantizeTick = (effDesired) => Number((substepsFor(effDesired) * SUBSTEP_MS).toFixed(3));

function computeSchedule(frameMs) {
  const fm = Number.isFinite(frameMs) && frameMs > 0 ? frameMs : 900;
  const fastDesired = clampNum(2.0 * fm, 25, MAX_FAST_TICK);
  const fast = quantizeTick(fastDesired);
  // Base target desired ("sit up", 0.4 s step): at least MIN_TARGET_REAL_MS of
  // wall time, capped at --tick-ms. Quantization clamps it to >= 1 substep.
  const ts = clampNum((400 * fm) / MIN_TARGET_REAL_MS, 4, tickMs);
  const target = {
    paddle: quantizeTick(ts * 2),
    sit: quantizeTick(ts),
    turn: quantizeTick(ts * 2),
    lookback: quantizeTick(ts * 1.25),
    popup: quantizeTick(ts * 2),
    ridefwd: quantizeTick(ts * 1.6),
    lookdown: quantizeTick(ts * 1.3),
    lookup: quantizeTick(ts * 1.25),
    lookright: quantizeTick(ts * 1.25),
    lookleft: quantizeTick(ts * 1.25),
  };
  // Rate for the non-target step immediately before a target step: bounds the
  // spill of its final frame into the target so a short target step (e.g.
  // "Sit up" 0.4 s, "Swipe down" 0.5 s) cannot be swallowed by a coarse frame
  // (even if the panel's 100 ms DOM repaint lags the runner by one frame).
  const pre = {
    paddle: quantizeTick(Math.min(150, fastDesired)),
    sit: quantizeTick(Math.min(120, fastDesired)),
    turn: quantizeTick(Math.min(90, fastDesired)),
    lookback: quantizeTick(Math.min(150, fastDesired)),
    popup: quantizeTick(Math.min(150, fastDesired)),
    ridefwd: quantizeTick(Math.min(150, fastDesired)),
    lookdown: quantizeTick(Math.min(140, fastDesired)),
    lookup: quantizeTick(Math.min(150, fastDesired)),
    lookright: quantizeTick(Math.min(150, fastDesired)),
    lookleft: quantizeTick(Math.min(150, fastDesired)),
  };
  return { frameMs: Number(fm.toFixed(2)), substepMs: SUBSTEP_MS, fast, baseTargetTick: target.sit, target, pre };
}

let schedule = computeSchedule(900);

// --- Targets ----------------------------------------------------------------
// `kind` is the phase kind used by the in-page monitor (buildMonitorExpr) to
// match LIVE rows and decide the capture condition; `label` is the human name
// shown in reports when the step is missing.
const LOOK_TARGET_NAMES = ["ride_lookup", "ride_lookright", "ride_lookleft"];

const TARGETS = [
  { name: "prone_rest", label: "Rest in lineup before Run script (pre-run)", kind: null },
  { name: "paddle", label: "Paddle out (late step, right arm in underwater pull)", kind: "paddle" },
  { name: "sit", label: "Sit up", kind: "sit" },
  { name: "turn", label: "Seated pivot (state TURNING)", kind: "turn" },
  { name: "lookback", label: "Look back over the shoulder", kind: "lookback" },
  { name: "popup", label: "Pop up (state TAKEOFF)", kind: "popup" },
  { name: "ride_forward", label: "Ride the shoulder (standing RIDING, forward view)", kind: "ridefwd" },
  { name: "ride_lookup", label: "Look up (synthetic swipe in RIDING, camera only)", kind: "lookup" },
  { name: "ride_lookdown", label: "Swipe down / look down (camera only)", kind: "lookdown" },
  { name: "ride_lookright", label: "Look right (synthetic swipe in RIDING, camera only)", kind: "lookright" },
  { name: "ride_lookleft", label: "Look left (synthetic swipe in RIDING, camera only)", kind: "lookleft" },
];

// Target kind implied by a step row label (pending rows carry the same labels
// in #tune-script-rows, so the row list is the script's own step order).
function labelKind(name) {
  const n = String(name || "");
  if (/paddle out/i.test(n)) return "paddle";
  if (/\bsit\b/i.test(n) && !/seated|pivot|turn/i.test(n)) return "sit";
  if (/seated pivot|turn \(seated pivot\)|turn to shore/i.test(n)) return "turn";
  if (/look back/i.test(n)) return "lookback";
  if (/pop-?up/i.test(n)) return "popup";
  if (/ride the shoulder/i.test(n)) return "ridefwd";
  if (/look down|swipe down/i.test(n)) return "lookdown";
  if (/look up|swipe up/i.test(n)) return "lookup";
  if (/look right/i.test(n)) return "lookright";
  if (/look left/i.test(n)) return "lookleft";
  return null;
}

function hasPendingKind(pendingTargets, kind) {
  return pendingTargets.some((t) => t.kind === kind);
}

// Choose the simulation ms per rendered frame for the current script state.
function chooseDesiredTick(snap, pendingTargets) {
  const rows = snap?.rows || [];
  const liveIndex = rows.findIndex((r) => r.status === "LIVE");
  if (liveIndex < 0) return schedule.fast;
  const mode = snap?.state?.mode || "";
  // State-based phases that can start under a differently labelled LIVE row:
  // pop-up starts during the catch step if the catch step is still in its
  // minDuration; TURNING is the pivot executing under the "Turn to shore" row.
  if (mode === "TAKEOFF" && hasPendingKind(pendingTargets, "popup")) return schedule.target.popup;
  if (mode === "TURNING" && hasPendingKind(pendingTargets, "turn")) return schedule.target.turn;
  const liveKind = labelKind(rows[liveIndex].name);
  if (liveKind && hasPendingKind(pendingTargets, liveKind)) return schedule.target[liveKind];
  // Not a pending target step: if the next row is a pending target step, run
  // the predecessor at its bounded-spill pre rate so the transition frame
  // cannot swallow a short target step.
  const next = rows[liveIndex + 1];
  const nextKind = next ? labelKind(next.name) : null;
  if (nextKind && hasPendingKind(pendingTargets, nextKind)) return schedule.pre[nextKind];
  return schedule.fast;
}

const ALL_NAMES = TARGETS.map((t) => t.name);
const requestedNames = args.names
  ? String(args.names)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  : null;
if (requestedNames) {
  const unknown = requestedNames.filter((n) => !ALL_NAMES.includes(n));
  if (unknown.length > 0) {
    console.error(`[error] unknown --names value(s): ${unknown.join(", ")} (valid: ${ALL_NAMES.join(", ")})`);
    process.exit(2);
  }
}
const requested = new Set(requestedNames ?? ALL_NAMES);
const targetsToRun = TARGETS.filter((t) => requested.has(t.name));

// --- Helpers ----------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stateOf(meta) {
  return String(meta || "").split("·")[0].trim();
}

function matchNum(text, re) {
  const m = re.exec(String(text || ""));
  return m ? Number(m[1]) : null;
}

async function waitFor(fn, { timeout = 60000, every = 100, label = "condition" } = {}) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${label}`);
    await sleep(every);
  }
}

function findChrome() {
  const candidates = [
    process.env.INWAVE_CHROME,
    ...(process.platform === "win32"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Google\\Chrome\\Application\\chrome.exe"),
          join(process.env.LOCALAPPDATA ?? "", "Google\\Chrome\\Application\\chrome.exe"),
          join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
          join(process.env.ProgramFiles ?? "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
          join(process.env.LOCALAPPDATA ?? "", "Microsoft\\Edge\\Application\\msedge.exe"),
        ]
      : [
          "/opt/meta-chromium/chrome",
          "/usr/bin/chromium",
          "/usr/bin/chromium-browser",
          "/usr/bin/google-chrome",
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        ]),
  ].filter((c) => typeof c === "string" && c.length > 0);
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error("No Chromium/Chrome/Edge binary found; set INWAVE_CHROME to the browser executable");
}

function startServer() {
  if (!existsSync(join(DIST, "index.html"))) {
    throw new Error(`dist/index.html missing in ${DIST}; run npm run build or pass --build`);
  }
  return new Promise((resolveServer, rejectServer) => {
    const server = createStaticServer();
    server.once("error", rejectServer);
    server.listen(0, "127.0.0.1", () => resolveServer(server));
  });
}

function createStaticServer() {
  return createServer((req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      let rel = decodeURIComponent(url.pathname);
      if (rel.endsWith("/")) rel += "index.html";
      const full = normalize(join(DIST, rel));
      if (!full.startsWith(DIST) || !existsSync(full) || statSync(full).isDirectory()) {
        res.writeHead(404).end("not found");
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
}

// Minimal PNG reader for evidence metadata (size, sampled unique colours, mean
// luma). Chrome screenshots are 8-bit RGB/RGBA non-interlaced PNGs. Returns
// null / null fields rather than throwing on an unexpected encoding.
function pngStats(buf) {
  try {
    if (buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null;
    let off = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    const idat = [];
    while (off + 8 <= buf.length) {
      const len = buf.readUInt32BE(off);
      const type = buf.toString("latin1", off + 4, off + 8);
      const dataStart = off + 8;
      if (type === "IHDR") {
        width = buf.readUInt32BE(dataStart);
        height = buf.readUInt32BE(dataStart + 4);
        bitDepth = buf[dataStart + 8];
        colorType = buf[dataStart + 9];
        interlace = buf[dataStart + 12];
      } else if (type === "IDAT") {
        idat.push(buf.subarray(dataStart, dataStart + len));
      } else if (type === "IEND") {
        break;
      }
      off = dataStart + len + 4;
    }
    if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
      return { width, height, uniqueColors: null, meanLuma: null, sampledPixels: 0 };
    }
    const channels = colorType === 6 ? 4 : 3;
    const raw = inflateSync(Buffer.concat(idat));
    const stride = width * channels;
    const pixels = new Uint8Array(height * stride);
    let pos = 0;
    for (let y = 0; y < height; y++) {
      const filter = raw[pos++];
      const rowOff = y * stride;
      const prevOff = rowOff - stride;
      for (let x = 0; x < stride; x++) {
        const rawByte = raw[pos++];
        let val = rawByte;
        if (filter === 1) {
          val += x >= channels ? pixels[rowOff + x - channels] : 0;
        } else if (filter === 2) {
          val += y > 0 ? pixels[prevOff + x] : 0;
        } else if (filter === 3) {
          const a = x >= channels ? pixels[rowOff + x - channels] : 0;
          const b = y > 0 ? pixels[prevOff + x] : 0;
          val += (a + b) >> 1;
        } else if (filter === 4) {
          const a = x >= channels ? pixels[rowOff + x - channels] : 0;
          const b = y > 0 ? pixels[prevOff + x] : 0;
          const c = x >= channels && y > 0 ? pixels[prevOff + x - channels] : 0;
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          val += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        pixels[rowOff + x] = val & 255;
      }
    }
    const colors = new Set();
    let lumaSum = 0;
    let count = 0;
    const stepY = Math.max(1, Math.floor(height / 128));
    const stepX = Math.max(1, Math.floor(width / 128));
    for (let y = 0; y < height; y += stepY) {
      const rowOff = y * stride;
      for (let x = 0; x < width; x += stepX) {
        const i = rowOff + x * channels;
        const r = pixels[i];
        const g = pixels[i + 1];
        const b = pixels[i + 2];
        colors.add((r << 16) | (g << 8) | b);
        lumaSum += (r + g + b) / 3;
        count++;
      }
    }
    return {
      width,
      height,
      uniqueColors: colors.size,
      meanLuma: Math.round((lumaSum / Math.max(1, count)) * 10) / 10,
      sampledPixels: count,
    };
  } catch {
    return null;
  }
}

function gitHead() {
  try {
    const r = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" });
    if (r.status === 0 && r.stdout) return r.stdout.trim();
  } catch {
    // ignore
  }
  return "unknown";
}

// --- In-page expressions ----------------------------------------------------
const POLL_EXPR = `(() => {
  const rowsEl = document.querySelector('#tune-script-rows');
  const rows = [];
  if (rowsEl) {
    for (const row of rowsEl.children) {
      const top = row.children && row.children[0];
      const nameEl = top && top.children && top.children[0];
      const statusEl = top && top.children && top.children[1];
      const metaEl = row.children && row.children[1];
      rows.push({
        name: nameEl ? String(nameEl.textContent || '').trim() : '',
        status: statusEl ? String(statusEl.textContent || '').trim() : '',
        meta: metaEl ? String(metaEl.textContent || '').trim() : '',
      });
    }
  }
  const st = window.__inwave || null;
  const state = st ? {
    mode: st.mode ?? '', simT: st.simT ?? null, t: st.t ?? null,
    yaw: st.yaw ?? null, gazeYaw: st.gazeYaw ?? null, gazePitch: st.gazePitch ?? null,
    popUp: st.popUp ?? null, sit: st.sit ?? null, pivot: st.pivot ?? null,
    roll: st.roll ?? null, lean: st.lean ?? null, weightShift: st.weightShift ?? null,
    speed: st.speed ?? null, x: st.x ?? null, z: st.z ?? null,
    outcome: st.outcome ?? null, holdTime: st.holdTime ?? null,
    line: st.line ?? null, trim: st.trim ?? null, zone: st.zone ?? null,
    quality: st.quality ?? null, hint: st.hint ?? null,
    strokePhase: st.strokePhase ?? null,
  } : null;
  const rep = window.__inwaveScriptReport || null;
  let report = null;
  if (rep && rep.run) {
    report = {
      run: {
        status: rep.run.status ?? '',
        durationSec: rep.run.durationSec ?? rep.run.elapsed ?? null,
        stepsOk: rep.run.stepsOk ?? 0,
        stepsTotal: rep.run.stepsTotal ?? 0,
        stepsOff: rep.run.stepsOff ?? 0,
        offSteps: rep.run.offSteps ?? [],
        lastOutcome: rep.run.lastOutcome ?? null,
        waveConfig: rep.run.waveConfig ?? null,
        startedAt: rep.run.startedAt ?? null,
        finishedAt: rep.run.finishedAt ?? null,
      },
      steps: Array.isArray(rep.steps) ? rep.steps.map((s) => ({
        index: s.index, id: s.id, label: s.label, status: s.status, duration: s.duration, flags: s.flags ?? [],
      })) : [],
    };
  }
  const runBtn = document.querySelector('#tune-script-run');
  const scriptState = document.querySelector('#tune-script > div > span:nth-child(2)');
  const summary = document.querySelector('#tune-script-summary');
  const mon = window.__inwaveMotion || null;
  const motion = mon ? {
    frozen: Boolean(mon.frozen),
    stopped: Boolean(mon.stopped),
    pending: Array.isArray(mon.pending) ? mon.pending.slice() : [],
    seenLive: Array.isArray(mon.seenLive) ? mon.seenLive.slice() : [],
    lastDesiredTick: mon.lastDesiredTick ?? null,
    request: mon.request ? {
      target: mon.request.target, kind: mon.request.kind,
      rowName: mon.request.rowName, meta: mon.request.meta,
      state: mon.request.state ?? null, frames: mon.request.frames ?? null,
      tickMs: mon.request.tickMs ?? null, simT: mon.request.simT ?? null,
      candidateElapsed: mon.request.candidateElapsed ?? null,
      specialElapsed: mon.request.specialElapsed ?? null,
    } : null,
  } : null;
  return {
    now: Date.now(),
    frames: Number(window.inwaveCaptureFrames) || 0,
    tickMs: window.inwaveCaptureTickMs ?? null,
    rows,
    state,
    report,
    motion,
    runDisabled: runBtn ? Boolean(runBtn.disabled) : null,
    scriptState: scriptState ? String(scriptState.textContent || '') : null,
    summary: summary ? String(summary.textContent || '') : null,
  };
})()`;

const WAIT_TWO_RAF_EXPR = `new Promise((resolve) => {
  const raf = window.inwaveCaptureRawRaf || window.requestAnimationFrame.bind(window);
  raf(() => raf(() => resolve(true)));
})`;

const TARGET_KIND_BY_NAME = {
  paddle: "paddle",
  sit: "sit",
  turn: "turn",
  lookback: "lookback",
  popup: "popup",
  ride_forward: "ridefwd",
  ride_lookup: "lookup",
  ride_lookdown: "lookdown",
  ride_lookright: "lookright",
  ride_lookleft: "lookleft",
};

// In-page motion monitor. Runs once per rendered frame via the raw (unwrapped)
// rAF so it sees the freshly updated reviewState right after each game frame:
// - paces the synthetic clock per phase (fast / pre / target rates),
// - triggers a capture when a pending target's LIVE row and phase condition
//   hold, freezing window.inwaveCaptureTickMs = 0 on that exact frame and
//   publishing a request on window.__inwaveMotion for Node to screenshot.
// Node only polls for requests, so the panel's 100 ms DOM repaint / CDP latency
// can never cause a missed step on either slow software WebGL or a fast GPU.
function buildMonitorExpr(pendingNames, scheduleObj) {
  const init = JSON.stringify({
    pending: pendingNames,
    kinds: TARGET_KIND_BY_NAME,
    schedule: { fast: scheduleObj.fast, target: scheduleObj.target, pre: scheduleObj.pre, substepMs: scheduleObj.substepMs },
  });
  return `(() => {
    if (window.__inwaveMotion && typeof window.__inwaveMotion.stop === 'function') {
      try { window.__inwaveMotion.stop(); } catch (e) {}
    }
    const init = ${init};
    const rawRaf = window.inwaveCaptureRawRaf || window.requestAnimationFrame.bind(window);
    const readRows = () => {
      const rowsEl = document.querySelector('#tune-script-rows');
      const rows = [];
      if (!rowsEl) return rows;
      for (const row of rowsEl.children) {
        const top = row.children && row.children[0];
        const nameEl = top && top.children && top.children[0];
        const statusEl = top && top.children && top.children[1];
        const metaEl = row.children && row.children[1];
        rows.push({
          name: nameEl ? String(nameEl.textContent || '').trim() : '',
          status: statusEl ? String(statusEl.textContent || '').trim() : '',
          meta: metaEl ? String(metaEl.textContent || '').trim() : '',
        });
      }
      return rows;
    };
    const stateOf = (row) => String(row.meta || '').split('·')[0].trim();
    const labelKind = (name) => {
      if (/paddle out/i.test(name)) return 'paddle';
      if (/\\bsit\\b/i.test(name) && !/seated|pivot|turn/i.test(name)) return 'sit';
      if (/seated pivot|turn \\(seated pivot\\)|turn to shore/i.test(name)) return 'turn';
      if (/look back/i.test(name)) return 'lookback';
      if (/pop-?up/i.test(name)) return 'popup';
      if (/ride the shoulder/i.test(name)) return 'ridefwd';
      if (/look down|swipe down/i.test(name)) return 'lookdown';
      if (/look up|swipe up/i.test(name)) return 'lookup';
      if (/look right/i.test(name)) return 'lookright';
      if (/look left/i.test(name)) return 'lookleft';
      return null;
    };
    const nodeCandidate = (kind, row, st, liveState) => {
      const name = row.name || '';
      const mode = String(st.mode || '');
      const s = liveState || mode;
      switch (kind) {
        case 'paddle': return /paddle out/i.test(name) && (s === 'PADDLE' || mode === 'PADDLE');
        case 'sit': return /\\bsit\\b/i.test(name) && !/seated|pivot|turn/i.test(name) && (s === 'SITTING' || mode === 'SITTING');
        case 'turn':
          return /seated pivot|turn \\(seated pivot\\)|turn to shore/i.test(name) || s === 'TURNING' || mode === 'TURNING';
        case 'lookback': return /look back/i.test(name) && (s === 'CHASE' || mode === 'CHASE');
        case 'popup': return /pop-?up/i.test(name) || s === 'TAKEOFF' || mode === 'TAKEOFF';
        case 'ridefwd': return /ride the shoulder/i.test(name) && (s === 'RIDING' || mode === 'RIDING');
        case 'lookdown': return /look down|swipe down/i.test(name) && (s === 'RIDING' || mode === 'RIDING');
        case 'lookup': return /look up|swipe up/i.test(name) && (s === 'RIDING' || mode === 'RIDING');
        case 'lookright': return /look right/i.test(name) && (s === 'RIDING' || mode === 'RIDING');
        case 'lookleft': return /look left/i.test(name) && (s === 'RIDING' || mode === 'RIDING');
        default: return false;
      }
    };
    const matchRow = (kind, row, st, ms) => {
      const name = row.name || '';
      const mode = String(st.mode || '');
      switch (kind) {
        case 'paddle': return /paddle out/i.test(name);
        case 'sit': return /\\bsit\\b/i.test(name) && !/seated|pivot|turn/i.test(name);
        case 'turn':
          return /seated pivot|turn \\(seated pivot\\)|turn to shore/i.test(name) || ms === 'TURNING' || mode === 'TURNING';
        case 'lookback': return /look back/i.test(name);
        case 'popup': return /pop-?up/i.test(name) || ms === 'TAKEOFF' || mode === 'TAKEOFF';
        case 'ridefwd': return /ride the shoulder/i.test(name);
        case 'lookdown': return /look down|swipe down/i.test(name);
        case 'lookup': return /look up|swipe up/i.test(name);
        case 'lookright': return /look right/i.test(name);
        case 'lookleft': return /look left/i.test(name);
        default: return false;
      }
    };
    // elapsed / special are simulation seconds measured from simT (surfer
    // elapsed), so the thresholds hold for any pacing tick.
    const isReady = (kind, st, ms, elapsed, special) => {
      const mode = String(st.mode || '');
      const stateNow = mode || ms;
      const popUp = Number(st.popUp);
      const speed = Number(st.speed);
      const strokePhase = Number(st.strokePhase);
      const gazePitch = Number(st.gazePitch);
      const gazeOverBoard = Math.abs(Math.atan2(
        Math.sin(Number(st.gazeYaw || 0) - Number(st.yaw || 0)),
        Math.cos(Number(st.gazeYaw || 0) - Number(st.yaw || 0)),
      ));
      switch (kind) {
        // Late in the 1.0 s "Paddle out" step: the board has picked up paddle
        // speed AND the right arm (scene.getStrokePhase) is inside its
        // underwater pull window (phase 0.04..0.30, src/arms.ts stroke knots),
        // so the arms/hands are genuinely stroking, not resting on the deck.
        case 'paddle': {
          if (stateNow !== 'PADDLE') return false;
          const phaseOk = Number.isFinite(strokePhase) ? strokePhase >= 0.03 && strokePhase <= 0.34 : elapsed >= 0.8;
          const speedOk = Number.isFinite(speed) ? speed >= 0.5 : elapsed >= 0.8;
          return phaseOk && speedOk;
        }
        case 'sit': return stateNow === 'SITTING' && (gazePitch >= 0.24 || elapsed >= 0.13);
        case 'turn': return stateNow === 'TURNING' && special >= 0.5;
        case 'lookback': return stateNow === 'CHASE' && (gazeOverBoard >= 1.2 || elapsed >= 0.4);
        case 'popup': return stateNow === 'TAKEOFF' && (popUp >= 0.5 || elapsed >= 1.3);
        case 'ridefwd': return stateNow === 'RIDING' && popUp >= 0.9 && elapsed >= 0.35;
        case 'lookdown': return stateNow === 'RIDING' && (gazePitch >= 0.55 || elapsed >= 0.25);
        case 'lookup': return stateNow === 'RIDING' && (gazePitch <= -0.03 || elapsed >= 0.2);
        case 'lookright': return stateNow === 'RIDING' && elapsed >= 0.2;
        case 'lookleft': return stateNow === 'RIDING' && elapsed >= 0.2;
        default: return false;
      }
    };
    const snapshotState = (st) => ({
      mode: st.mode ?? '', simT: st.simT ?? null, t: st.t ?? null,
      yaw: st.yaw ?? null, gazeYaw: st.gazeYaw ?? null, gazePitch: st.gazePitch ?? null,
      popUp: st.popUp ?? null, sit: st.sit ?? null, pivot: st.pivot ?? null,
      roll: st.roll ?? null, lean: st.lean ?? null, weightShift: st.weightShift ?? null,
      speed: st.speed ?? null, x: st.x ?? null, z: st.z ?? null,
      outcome: st.outcome ?? null, holdTime: st.holdTime ?? null,
      line: st.line ?? null, trim: st.trim ?? null, zone: st.zone ?? null,
      quality: st.quality ?? null, hint: st.hint ?? null,
      strokePhase: st.strokePhase ?? null,
    });
    const motion = {
      pending: init.pending.slice(),
      kinds: init.kinds,
      schedule: init.schedule,
      request: null,
      frozen: false,
      candidate: null,
      seenLive: [],
      lastDesiredTick: null,
      stopped: false,
      stop() { motion.stopped = true; },
    };
    window.__inwaveMotion = motion;
    const setTick = (eff) => {
      if (!(eff > 0)) return;
      const n = Math.min(12, Math.max(1, Math.round(eff / motion.schedule.substepMs)));
      if (typeof window.__inwaveSetSteps === 'function') window.__inwaveSetSteps(n);
      window.inwaveCaptureTickMs = motion.schedule.substepMs;
      motion.lastDesiredTick = eff;
    };
    const pendingKinds = () => {
      const out = [];
      for (const name of motion.pending) {
        const k = motion.kinds[name];
        if (k) out.push(k);
      }
      return out;
    };
    const check = () => {
      if (motion.stopped) return;
      rawRaf(check);
      if (motion.frozen) return;
      const rows = readRows();
      const st = window.__inwave || {};
      const mode = String(st.mode || '');
      const liveIndex = rows.findIndex((r) => r.status === 'LIVE');
      // --- pacing ---
      let desired = motion.schedule.fast;
      if (liveIndex >= 0) {
        const live = rows[liveIndex];
        const pk = pendingKinds();
        if (mode === 'TAKEOFF' && pk.indexOf('popup') >= 0) desired = motion.schedule.target.popup;
        else if (mode === 'TURNING' && pk.indexOf('turn') >= 0) desired = motion.schedule.target.turn;
        else {
          const liveKind = labelKind(live.name);
          if (liveKind && pk.indexOf(liveKind) >= 0) desired = motion.schedule.target[liveKind];
          else {
            const next = rows[liveIndex + 1];
            const nextKind = next ? labelKind(next.name) : null;
            if (nextKind && pk.indexOf(nextKind) >= 0) desired = motion.schedule.pre[nextKind];
          }
        }
      }
      if (window.inwaveCaptureTickMs <= 0 || motion.lastDesiredTick !== desired) setTick(desired);
      // --- capture trigger ---
      if (liveIndex < 0 || motion.pending.length === 0) { motion.candidate = null; return; }
      const live = rows[liveIndex];
      const ms = stateOf(live);
      const liveState = ms || mode;
      let targetName = null;
      let kind = null;
      for (const name of motion.pending) {
        const k = motion.kinds[name];
        if (!k) continue;
        if (nodeCandidate(k, live, st, liveState)) { targetName = name; kind = k; break; }
      }
      if (!targetName) { motion.candidate = null; return; }
      if (motion.seenLive.indexOf(targetName) < 0) motion.seenLive.push(targetName);
      if (!matchRow(kind, live, st, ms)) { motion.candidate = null; return; }
      const simT = Number(st.simT);
      if (!Number.isFinite(simT)) { motion.candidate = null; return; }
      if (!motion.candidate || motion.candidate.target !== targetName) {
        motion.candidate = { target: targetName, kind, firstSimT: simT, prevSimT: simT - 0.05, special: 0 };
      }
      const cand = motion.candidate;
      const dtSim = Math.max(0, simT - cand.prevSimT);
      cand.prevSimT = simT;
      const elapsed = Math.max(0, simT - cand.firstSimT);
      const stateNow = String(st.mode || '') || ms;
      if (kind === 'turn' && stateNow === 'TURNING') cand.special += dtSim;
      if (kind === 'popup' && stateNow === 'TAKEOFF') cand.special += dtSim;
      if (isReady(kind, st, ms, elapsed, cand.special)) {
        motion.frozen = true;
        motion.request = {
          target: targetName,
          kind,
          rowName: live.name,
          meta: live.meta,
          state: snapshotState(st),
          frames: Number(window.inwaveCaptureFrames) || 0,
          tickMs: motion.lastDesiredTick,
          simT,
          candidateElapsed: Math.round(elapsed * 1000) / 1000,
          specialElapsed: Math.round(cand.special * 1000) / 1000,
        };
        window.inwaveCaptureTickMs = 0;
      }
    };
    rawRaf(check);
    return true;
  })()`;
}

function buildClockSource(initialTick) {
  return `(() => {
    const initial = ${initialTick};
    const rawRaf = window.requestAnimationFrame.bind(window);
    let synthetic = performance.now() + initial;
    window.inwaveCaptureRawRaf = rawRaf;
    window.inwaveCaptureTickMs = initial;
    window.inwaveCaptureFrames = 0;
    window.requestAnimationFrame = (cb) => rawRaf(() => {
      const dt = window.inwaveCaptureTickMs === undefined ? initial : Number(window.inwaveCaptureTickMs);
      synthetic += dt;
      if (dt > 0) window.inwaveCaptureFrames++;
      cb(synthetic);
    });
  })();`;
}

// --- Main -------------------------------------------------------------------
let proc = null;
let server = null;
let profile = "";
let ws = null;
let send = null;
let cleanedUp = false;

async function stopBrowser() {
  const hadBrowser = Boolean(send || ws || proc || profile);
  if (!hadBrowser) return;
  if (send) {
    try {
      await Promise.race([send("Browser.close", {}, 1500), sleep(1600)]);
    } catch {
      // ignore
    }
  }
  try {
    ws?.close();
  } catch {
    // ignore
  }
  if (proc && proc.exitCode === null) {
    if (process.platform === "win32") {
      try {
        spawnSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
      } catch {
        // ignore
      }
    }
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }
  if (profile) {
    for (let i = 0; i < 12; i++) {
      try {
        rmSync(profile, { recursive: true, force: true });
        if (!existsSync(profile)) break;
      } catch {
        // retry
      }
      await sleep(150);
    }
  }
  send = null;
  ws = null;
  proc = null;
  profile = "";
}

async function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  await stopBrowser();
  try {
    server?.close();
  } catch {
    // ignore
  }
}

process.on("SIGINT", () => {
  cleanup().finally(() => process.exit(130));
});
process.on("SIGTERM", () => {
  cleanup().finally(() => process.exit(143));
});

async function main() {
  // Optional one-shot build.
  if (args.build) {
    console.error("[build] node scripts/build.mjs");
    const r = spawnSync(process.execPath, [join(ROOT, "scripts", "build.mjs")], { cwd: ROOT, stdio: "inherit" });
    if (r.status !== 0) throw new Error(`build failed (exit ${r.status})`);
  }

  // Prepare output directory; remove stale PNGs for the requested targets.
  mkdirSync(outDir, { recursive: true });
  for (const t of targetsToRun) {
    try {
      rmSync(join(outDir, `${t.name}.png`), { force: true });
    } catch {
      // ignore
    }
  }

  const chrome = findChrome();
  server = await startServer();
  const port = server.address().port;
  const query = `?time=${encodeURIComponent(String(hour))}&tune&review&steps=${REVIEW_STEPS}`;
  const url = `http://127.0.0.1:${port}/${query}`;
  const runWithBrowser = async (browserAngle) => {
  console.error(
    `[motion] ${width}x${height}@${dpr} hour=${hour} angle=${browserAngle} capture-tick=${tickMs}ms/frame url=${url}`,
  );

  profile = mkdtempSync(join(tmpdir(), "inwave-motion-chrome-"));
  const flags = [
    "--headless=new",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu-sandbox",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--hide-scrollbars",
    "--no-proxy-server",
    "--mute-audio",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=LocalNetworkAccessChecks,LocalNetworkAccessForNavigations,LocalNetworkAccessForSubframeNavigations,LocalNetworkAccessForWorkers,LocalNetworkAccessForFencedFrameNavigations,BlockInsecurePrivateNetworkRequests",
    ...(browserAngle === "swiftshader"
      ? ["--enable-unsafe-swiftshader", "--use-gl=angle", "--use-angle=swiftshader"]
      : browserAngle === "d3d11"
        ? ["--use-gl=angle", "--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"]
        : ["--ignore-gpu-blocklist"]),
    `--window-size=${Math.round(width)},${Math.round(height)}`,
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    url,
  ];
  proc = spawn(chrome, flags, { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  proc.stderr.on("data", (d) => {
    stderr += d.toString();
    if (stderr.length > 20000) stderr = stderr.slice(-10000);
  });

  // --- Connect over CDP -----------------------------------------------------
  const activePortFile = join(profile, "DevToolsActivePort");
  const target = await waitFor(
    async () => {
      if (proc.exitCode !== null) {
        throw new Error(`Chrome exited early (code ${proc.exitCode}); stderr: ${stderr.slice(-1500)}`);
      }
      if (!existsSync(activePortFile)) return null;
      const lines = readFileSync(activePortFile, "utf8").trim().split(/\r?\n/);
      const devPort = Number(lines[0]);
      if (!Number.isFinite(devPort) || devPort <= 0) return null;
      try {
        const list = await (await fetch(`http://127.0.0.1:${devPort}/json/list`)).json();
        const pages = list.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
        const page = pages.find((t) => typeof t.url === "string" && t.url.startsWith(`http://127.0.0.1:${port}`)) || pages[0];
        return page ? { wsUrl: page.webSocketDebuggerUrl } : null;
      } catch {
        return null;
      }
    },
    { timeout: 20000, every: 150, label: "Chromium CDP" },
  );

  ws = new WebSocket(target.wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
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
      const { res, rej, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    }
  };
  ws.onclose = () => {
    for (const { rej, timer } of pending.values()) {
      clearTimeout(timer);
      rej(new Error("CDP socket closed"));
    }
    pending.clear();
  };
  send = (method, params = {}, sendTimeoutMs = 30000) =>
    new Promise((res, rej) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`CDP ${method} timed out after ${sendTimeoutMs} ms`));
      }, sendTimeoutMs);
      pending.set(id, { res, rej, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evalJs = async (expression, { timeoutMs: evalTimeoutMs = 30000 } = {}) => {
    const r = await send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      evalTimeoutMs,
    );
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "evaluate failed");
    }
    return r.result?.value;
  };
  const poll = async () => {
    try {
      return await evalJs(POLL_EXPR, { timeoutMs: 10000 });
    } catch {
      return null;
    }
  };

  await send("Page.enable");
  await send("Runtime.enable");

  // Inject the synthetic rAF clock on the next document, then reload so the
  // real app boots under it. It boots at the healthy fast rate; after measuring
  // the real frame time the capture loop switches rates per script phase.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: buildClockSource(SUBSTEP_MS) });
  await send("Emulation.setDeviceMetricsOverride", {
    width: Math.round(width),
    height: Math.round(height),
    deviceScaleFactor: dpr,
    mobile: false,
  });
  await send("Page.reload", { ignoreCache: true });
  await sleep(250);

  await waitFor(
    async () => {
      try {
        return await evalJs("document.readyState === 'complete' && !!document.querySelector('#scene')");
      } catch {
        return false;
      }
    },
    { timeout: 30000, every: 100, label: "page load" },
  );
  await waitFor(
    async () => {
      try {
        return await evalJs("performance.getEntriesByName('inwave:first-frame').length > 0");
      } catch {
        return false;
      }
    },
    { timeout: 90000, every: 100, label: "first WebGL frame" },
  );
  await waitFor(
    async () => {
      try {
        return await evalJs(
          "!!document.querySelector('#tune-script-run') && !!document.querySelector('#tune-script-outcome') && !!document.querySelector('#tune-script-rows')",
        );
      } catch {
        return false;
      }
    },
    { timeout: 30000, every: 100, label: "tune script panel" },
  );

  // Hide tune UI + hint once; rows stay in the DOM for status polling.
  await evalJs(`(() => {
    const s = document.createElement('style');
    s.id = 'inwave-capture-hide';
    s.textContent = '#tune-panel,#hint{display:none!important}';
    document.head.appendChild(s);
    return true;
  })()`);
  await waitFor(
    async () => {
      try {
        return await evalJs(`(() => {
          const c = document.querySelector('#scene');
          return !c || Number(getComputedStyle(c).opacity) >= 0.999;
        })()`);
      } catch {
        return false;
      }
    },
    { timeout: 10000, every: 50, label: "canvas reveal opacity" },
  );

  const glInfo = await evalJs(`(() => {
    const c = document.querySelector('#scene');
    const gl = c && c.getContext('webgl2');
    if (!gl) return 'no-webgl2';
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  })()`);
  console.error(`[motion] renderer=${glInfo}`);
  if (glInfo === "no-webgl2") {
    throw new Error(`WebGL2 unavailable with angle=${browserAngle}`);
  }

  const startedWall = Date.now();
  const captures = [];
  const missed = [];
  const liveStepsSeen = [];
  let currentEffectiveTick = MAX_FAST_TICK;

  // One rendered frame advances `eff` simulated ms as `substepsFor(eff)` physics
  // substeps of the constant SUBSTEP_MS (16.67 ms) each, via the review hook
  // window.__inwaveSetSteps(1..12). Constant substep keeps the quality governor
  // at full resolution and physics at the game's natural 60 Hz step.
  const applyTick = async (effectiveMs) => {
    const eff = Math.max(0, Number(effectiveMs));
    if (currentEffectiveTick === eff) return;
    const n = substepsFor(eff);
    await evalJs(
      `(() => { if (typeof window.__inwaveSetSteps === 'function') window.__inwaveSetSteps(${n}); window.inwaveCaptureTickMs = ${SUBSTEP_MS}; return true; })()`,
    );
    currentEffectiveTick = eff;
  };

  const makeCaptureEntry = (name, targetLabel, snap, metaText, buf, pngPath, wallBase, frozenMs) => {
    const st = snap?.state || {};
    const metaState = stateOf(metaText);
    const review = st || null;
    return {
      name,
      file: `${name}.png`,
      png: pngPath,
      bytes: buf.length,
      pngInfo: pngStats(buf),
      stepLabel: targetLabel,
      rowStatus: "LIVE",
      meta: metaText,
      state: metaState || st.mode || "",
      headingDeg: matchNum(metaText, /heading\s+(-?\d+(?:\.\d+)?)°/),
      gazeDeg: matchNum(metaText, /gaze\s+(-?\d+(?:\.\d+)?)°/),
      headingRad: review?.yaw ?? null,
      gazeYawRad: review?.gazeYaw ?? null,
      gazePitchRad: review?.gazePitch ?? null,
      reviewState: review,
      frames: snap?.frames ?? null,
      screenshotMs: frozenMs,
      wallMs: Date.now() - wallBase,
      capturedAt: new Date().toISOString(),
    };
  };

  // --- 1. prone_rest (before Run script) -----------------------------------
  if (requested.has("prone_rest")) {
    await evalJs("window.inwaveCaptureTickMs = 0; true");
    currentEffectiveTick = 0;
    await evalJs(WAIT_TWO_RAF_EXPR, { timeoutMs: 10000 });
    const snap = await evalJs(POLL_EXPR);
    const freezeStart = Date.now();
    const shot = await send("Page.captureScreenshot", { format: "png", fromSurface: true }, 30000);
    const buf = Buffer.from(shot.data, "base64");
    const pngPath = join(outDir, "prone_rest.png");
    writeFileSync(pngPath, buf);
    const frozenMs = Date.now() - freezeStart;
    const entry = makeCaptureEntry("prone_rest", "(before Run script)", snap, "", buf, pngPath, startedWall, frozenMs);
    entry.rowStatus = "";
    entry.stepLabel = "(before Run script)";
    entry.state = snap?.state?.mode || "LINEUP";
    entry.tickMsAtCapture = MAX_FAST_TICK;
    entry.substepsAtCapture = substepsFor(MAX_FAST_TICK);
    entry.substepMsAtCapture = SUBSTEP_MS;
    captures.push(entry);
    await applyTick(MAX_FAST_TICK);
    console.error(`[capture] prone_rest written (${buf.length} B)`);
  }

  // --- Measure wall ms per rendered frame and build the pacing schedule -----
  const measureFrameMs = async () => {
    const first = await poll();
    if (!first) return 900;
    const f0 = first.frames;
    const t0 = Date.now();
    for (;;) {
      await sleep(100);
      const snap = await poll();
      const elapsed = Date.now() - t0;
      const advanced = snap ? snap.frames - f0 : 0;
      if (advanced > 0 && ((advanced >= 3 && elapsed >= 300) || elapsed >= 2500)) {
        return elapsed / advanced;
      }
      if (elapsed >= 4500) return 900;
    }
  };
  const measuredFrameMs = await measureFrameMs();
  schedule = computeSchedule(measuredFrameMs);
  await applyTick(schedule.fast);
  console.error(
    `[motion] measured ${schedule.frameMs} ms/frame -> fast=${schedule.fast} baseTarget=${schedule.baseTargetTick} target=${JSON.stringify(schedule.target)} pre=${JSON.stringify(schedule.pre)}`,
  );

  // --- Select outcome=ride, click Run script -------------------------------
  const outcomeValue = await evalJs(`(() => {
    const sel = document.querySelector('#tune-script-outcome');
    if (!sel) return null;
    sel.value = 'ride';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return sel.value;
  })()`);
  if (outcomeValue !== "ride") {
    throw new Error(`could not select outcome 'ride' on #tune-script-outcome (got ${outcomeValue})`);
  }
  const runClickedAt = Date.now();
  await evalJs("document.querySelector('#tune-script-run').click(); true");
  const started = await waitFor(
    async () => {
      const snap = await poll();
      if (!snap) return null;
      if (/failed to start/i.test(snap.summary || "")) return { failed: true, snap };
      if (snap.rows.length > 0 && (snap.runDisabled || snap.rows.some((r) => r.status === "LIVE") || snap.report)) {
        return { failed: false, snap };
      }
      return null;
    },
    { timeout: START_TIMEOUT_MS, every: 100, label: "script start" },
  );
  if (started.failed) {
    throw new Error(`tune script failed to start: ${started.snap.summary}`);
  }
  console.error(`[motion] script started (${started.snap.rows.length} rows, first LIVE=${started.snap.rows.find((r) => r.status === "LIVE")?.name ?? "none"})`);

  // --- 2..N. In-page monitor freezes on each phase; Node shoots the PNGs -----
  const pendingTargets = targetsToRun.filter((t) => t.name !== "prone_rest");
  let scriptReport = null;
  let timedOut = false;
  let pollErrors = 0;
  let monitorSeenLive = [];
  let requestsServed = 0;

  await evalJs(buildMonitorExpr(pendingTargets.map((t) => t.name), schedule));
  console.error(`[motion] monitor armed for ${pendingTargets.length} target(s)`);

  const resumeMonitor = async (frozenSnap) => {
    await evalJs(`(() => {
      const m = window.__inwaveMotion;
      if (!m) return false;
      m.pending = ${JSON.stringify(pendingTargets.map((t) => t.name))};
      m.request = null;
      m.candidate = null;
      m.frozen = false;
      m.lastDesiredTick = null;
      return true;
    })()`);
    currentEffectiveTick = 0;
    await applyTick(chooseDesiredTick(frozenSnap, pendingTargets));
  };

  while (!scriptReport) {
    if (Date.now() - runClickedAt > timeoutMs) {
      timedOut = true;
      break;
    }
    const snap = await poll();
    if (!snap) {
      pollErrors++;
      if (pollErrors > 80) throw new Error("lost contact with the page while polling the in-page motion monitor");
      await sleep(120);
      continue;
    }
    pollErrors = 0;
    if (snap.motion && Array.isArray(snap.motion.seenLive)) monitorSeenLive = snap.motion.seenLive;
    const liveNow = snap.rows.find((r) => r.status === "LIVE") || null;
    if (liveNow && !liveStepsSeen.includes(liveNow.name)) liveStepsSeen.push(liveNow.name);
    const req = snap.motion?.request || null;
    if (req) {
      requestsServed++;
      const target = pendingTargets.find((t) => t.name === req.target) || null;
      const tickAtFreeze = Number(req.tickMs || 0) || (target ? schedule.target[target.kind] : schedule.fast);
      // The monitor froze window.inwaveCaptureTickMs = 0 on the frame the phase
      // condition held. Let two raw frames draw the frozen state, then give the
      // tune panel's 100 ms DOM poll time to repaint the LIVE row/meta from the
      // frozen runner so the report records what the PNG actually shows.
      await evalJs(WAIT_TWO_RAF_EXPR, { timeoutMs: 20000 });
      await sleep(120);
      let frozenSnap = await evalJs(POLL_EXPR);
      let liveRow = frozenSnap.rows.find((r) => r.status === "LIVE") || null;
      const expectedMode = frozenSnap.state?.mode || "";
      for (let attempt = 0; attempt < 4 && liveRow && expectedMode && stateOf(liveRow.meta) !== expectedMode; attempt++) {
        await sleep(120);
        frozenSnap = await evalJs(POLL_EXPR);
        liveRow = frozenSnap.rows.find((r) => r.status === "LIVE") || null;
      }
      if (target) {
        const metaText = liveRow?.meta || req.meta || "";
        const stepLabel = liveRow?.name || req.rowName || target.label;
        const freezeStart = Date.now();
        const shot = await send("Page.captureScreenshot", { format: "png", fromSurface: true }, 30000);
        const buf = Buffer.from(shot.data, "base64");
        const pngPath = join(outDir, `${target.name}.png`);
        writeFileSync(pngPath, buf);
        const frozenMs = Date.now() - freezeStart;
        const entry = makeCaptureEntry(target.name, stepLabel, frozenSnap, metaText, buf, pngPath, runClickedAt, frozenMs);
        const nAtFreeze = substepsFor(tickAtFreeze);
        entry.tickMsAtCapture = tickAtFreeze;
        entry.substepsAtCapture = nAtFreeze;
        entry.substepMsAtCapture = SUBSTEP_MS;
        entry.monitorPhaseElapsedSec = req.candidateElapsed ?? null;
        entry.monitorSpecialElapsedSec = req.specialElapsed ?? null;
        if (frozenSnap.state) {
          entry.reviewState = frozenSnap.state;
          entry.headingRad = frozenSnap.state.yaw ?? entry.headingRad;
          entry.gazeYawRad = frozenSnap.state.gazeYaw ?? entry.gazeYawRad;
          entry.gazePitchRad = frozenSnap.state.gazePitch ?? entry.gazePitchRad;
        }
        captures.push(entry);
        const idx = pendingTargets.indexOf(target);
        if (idx >= 0) pendingTargets.splice(idx, 1);
        await resumeMonitor(frozenSnap);
        console.error(
          `[capture] ${target.name} <- "${stepLabel}" (${entry.state || "?"}, ${buf.length} B, frame ${frozenSnap.frames}, tick ${entry.tickMsAtCapture}ms x${entry.substepsAtCapture}, phase +${entry.monitorPhaseElapsedSec ?? "?"}s, png ${Date.now() - freezeStart}ms)`,
        );
      } else {
        await resumeMonitor(snap);
      }
      continue;
    }
    if (snap.report) {
      scriptReport = snap.report;
      break;
    }
    await sleep(pollMs);
  }
  try {
    await evalJs("(() => { const m = window.__inwaveMotion; if (m) { m.stopped = true; m.frozen = false; } return true; })()");
  } catch {
    // ignore
  }

  // --- Look run: ride_lookup / ride_lookright / ride_lookleft ----------------
  // The full-loop script has no look up/right/left steps, and while a script
  // runner is active the runner's input replaces real pointer input. So after
  // the completed run above (its report stays in `scriptReport`), start a
  // second run and click the tune panel's own Stop button (#tune-script-stop)
  // as soon as state.mode === "RIDING": that aborts the second runner and
  // gives input back to PointerDrag (src/input.ts). Then drive real
  // PointerEvents (pointerType touch) on #scene: one held drag right, left,
  // up; after the review state proves the look moved, freeze the clock, save
  // the PNG, resume. The second run's aborted report is recorded under
  // `lookRun` and never replaces the completed `scriptReport`.
  const wrapPi = (a) => {
    let w = Number(a) % (Math.PI * 2);
    if (w > Math.PI) w -= Math.PI * 2;
    if (w < -Math.PI) w += Math.PI * 2;
    return w;
  };
  const num3 = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Number(n.toFixed(3)) : null;
  };
  const lookTargets = pendingTargets.filter((t) => LOOK_TARGET_NAMES.includes(t.name));
  const lookMissDetails = new Map();
  const lookRun = {
    performed: false,
    reason: null,
    error: null,
    note: "Full-loop script has no look up/right/left steps. A second full-loop run was started, stopped through the product Stop button (#tune-script-stop) when state.mode === RIDING (runner aborted, real pointer input active), then real PointerEvents (pointerType touch) were dispatched on #scene through PointerDrag (src/input.ts): one held drag right (+dx), left (-dx), up (-dy). Each make capture froze window.inwaveCaptureTickMs = 0 only after window.__inwave showed the gaze change. This aborted second run never replaces the completed scriptReport.",
    stopRow: null,
    stopState: null,
    abortedRun: null,
    baseline: null,
    drag: null,
    stages: [],
  };
  if (lookTargets.length > 0) {
    if (timedOut) {
      lookRun.reason = `overall --timeout-ms (${timeoutMs} ms) reached before the full-loop script completed; look run skipped`;
    } else if (!scriptReport) {
      lookRun.reason = "full-loop script produced no report; look run skipped";
    } else {
      const LOOK_TIMEOUT_MS = 15000;
      let pointerDown = false;
      let lastPointer = null;
      const pointerExpr = (type, x, y, buttons) => `(() => {
        const c = document.querySelector('#scene');
        if (!c) return 'no-canvas';
        const ev = new PointerEvent(${JSON.stringify(type)}, {
          pointerId: 47, pointerType: 'touch', isPrimary: true,
          bubbles: true, cancelable: true, composed: true,
          clientX: ${Number(x).toFixed(2)}, clientY: ${Number(y).toFixed(2)},
          button: 0, buttons: ${buttons},
        });
        c.dispatchEvent(ev);
        return true;
      })()`;
      const waitLookState = async (predicate, label) => {
        const start = Date.now();
        let last = null;
        while (Date.now() - start < LOOK_TIMEOUT_MS) {
          const snap = await poll();
          if (snap) {
            last = snap;
            const st = snap.state || {};
            if (st.mode !== "RIDING") {
              return { ok: false, rideEnded: true, reason: `left RIDING (mode ${st.mode ?? "?"}) before '${label}' settled`, last };
            }
            if (predicate(st)) return { ok: true, snap, st };
          }
          await sleep(40);
        }
        const st = last?.state || {};
        return {
          ok: false,
          rideEnded: false,
          reason: `'${label}' condition not reached within ${LOOK_TIMEOUT_MS} ms wall (last mode=${st.mode ?? "?"}, gazeYaw=${num3(st.gazeYaw)}, gazePitch=${num3(st.gazePitch)})`,
          last,
        };
      };
      try {
        lookRun.performed = true;
        await evalJs(`(() => {
          const m = window.__inwaveMotion;
          if (m && typeof m.stop === 'function') m.stop();
          return true;
        })()`);
        currentEffectiveTick = 0;
        await applyTick(MAX_FAST_TICK);
        // Make sure the second run also forces outcome=ride (select still holds it).
        await evalJs(`(() => {
          const sel = document.querySelector('#tune-script-outcome');
          if (!sel) return false;
          sel.value = 'ride';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`);
        const run2ClickedAt = Date.now();
        const clicked2 = await evalJs(`(() => {
          const b = document.querySelector('#tune-script-run');
          if (!b || b.disabled) return false;
          b.click();
          return true;
        })()`);
        if (!clicked2) throw new Error("could not click #tune-script-run for the look run (button missing or disabled)");
        // Fast-forward the second run (max 12 substeps/frame) until RIDING.
        const atRide = await waitFor(
          async () => {
            const snap = await poll();
            return snap && snap.state?.mode === "RIDING" ? snap : null;
          },
          { timeout: 30000, every: 35, label: "look run reaching RIDING" },
        );
        const stopRow = atRide.rows.find((r) => r.status === "LIVE") || null;
        lookRun.stopRow = stopRow ? { name: stopRow.name, meta: stopRow.meta } : null;
        const stopState = atRide.state || {};
        lookRun.stopState = {
          mode: stopState.mode ?? null,
          simT: num3(stopState.simT),
          gazeYaw: num3(stopState.gazeYaw),
          gazePitch: num3(stopState.gazePitch),
          yaw: num3(stopState.yaw),
          popUp: num3(stopState.popUp),
          speed: num3(stopState.speed),
        };
        const stopClicked = await evalJs(`(() => {
          const b = document.querySelector('#tune-script-stop');
          if (!b || b.disabled) return false;
          b.click();
          return true;
        })()`);
        if (!stopClicked) throw new Error("could not click #tune-script-stop for the look run (button missing or disabled)");
        await sleep(30);
        const afterStop = await poll();
        lookRun.abortedRun = afterStop?.report?.run
          ? {
              status: afterStop.report.run.status ?? "",
              stepsOk: afterStop.report.run.stepsOk ?? 0,
              stepsTotal: afterStop.report.run.stepsTotal ?? 0,
              stepsOff: afterStop.report.run.stepsOff ?? 0,
            }
          : null;
        if (!afterStop || afterStop.state?.mode !== "RIDING") {
          throw new Error(`after clicking Stop the state left RIDING (mode ${afterStop?.state?.mode ?? "?"}); look run aborted`);
        }
        // Back to the capture-grade pace; let the forward pose/gaze settle.
        currentEffectiveTick = 0;
        await applyTick(schedule.fast);
        const forwardReady = await waitLookState(
          (st) =>
            (st.gazePitch ?? 0) >= 0.285 &&
            Math.abs(wrapPi((st.gazeYaw ?? Math.PI) - Math.PI)) <= 0.12 &&
            (st.simT ?? 0) >= (stopState.simT ?? 0) + 0.15,
          "forward RIDING baseline",
        );
        if (!forwardReady.ok) throw new Error(`baseline: ${forwardReady.reason}`);
        const baselineSnap = forwardReady.snap;
        const baseline = baselineSnap.state || {};
        lookRun.baseline = {
          mode: baseline.mode ?? null,
          simT: num3(baseline.simT),
          yaw: num3(baseline.yaw),
          gazeYaw: num3(baseline.gazeYaw),
          gazePitch: num3(baseline.gazePitch),
          popUp: num3(baseline.popUp),
          speed: num3(baseline.speed),
        };
        const geom = await evalJs(`(() => {
          const c = document.querySelector('#scene');
          if (!c) return null;
          const r = c.getBoundingClientRect();
          const w = c.clientWidth || window.innerWidth || 360;
          const h = c.clientHeight || window.innerHeight || 640;
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, min: Math.min(w, h) };
        })()`);
        if (!geom) throw new Error("canvas #scene not found for synthetic pointer drags");
        // Same reference distance as PointerDrag.viewportMin/referenceDistance:
        // max(120, min(clientW, clientH) * 0.38). Swipe right/left by 0.32 ref
        // widths -> steering look target ~0.32 * 2.4 = 0.77 rad; drag up by
        // 0.62 ref -> lookY distance 0.593 -> gazePitch target clamps to -0.12.
        const refPx = Math.max(120, geom.min * 0.38);
        const dxPx = Math.round(0.32 * refPx);
        const dyPx = -Math.round(0.62 * refPx);
        const cx = geom.x;
        const cy = geom.y;
        lookRun.drag = {
          refPx: num3(refPx),
          dxPx,
          dyPx,
          pointerType: "touch",
          pointerId: 47,
          canvas: { x: num3(cx), y: num3(cy), w: num3(geom.w), h: num3(geom.h), minSide: num3(geom.min) },
          note: "right/left = +dx/-dx from press point; up = dy -0.62 ref; same held pointer across all three stages",
        };
        const baseYaw = Number(baseline.gazeYaw ?? 0);
        const basePitch = Number(baseline.gazePitch ?? 0);
        const stages = [
          {
            name: "ride_lookright",
            phase: "right",
            label: "Hold-drag right (camera look right)",
            x: cx + dxPx,
            y: cy,
            describe: "state RIDING and wrapPi(gazeYaw - baseline.gazeYaw) >= +0.55 rad",
            test: (st) => wrapPi((st.gazeYaw ?? 0) - baseYaw) >= 0.55,
          },
          {
            name: "ride_lookleft",
            phase: "left",
            label: "Hold-drag left (camera look left)",
            x: cx - dxPx,
            y: cy,
            describe: "state RIDING and wrapPi(gazeYaw - baseline.gazeYaw) <= -0.55 rad",
            test: (st) => wrapPi((st.gazeYaw ?? 0) - baseYaw) <= -0.55,
          },
          {
            name: "ride_lookup",
            phase: "up",
            label: "Hold-drag up (camera look up)",
            x: cx,
            y: cy + dyPx,
            describe: "state RIDING, gazePitch lift >= 0.32 rad below baseline and gazeYaw within 0.22 rad of forward",
            test: (st) =>
              (st.gazePitch ?? 0) - basePitch <= -0.32 &&
              Math.abs(wrapPi((st.gazeYaw ?? 0) - baseYaw)) <= 0.22,
          },
        ];
        const captureLookNow = async (target, label, phase, wallBase) => {
          await evalJs("window.inwaveCaptureTickMs = 0; true");
          currentEffectiveTick = 0;
          await evalJs(WAIT_TWO_RAF_EXPR, { timeoutMs: 20000 });
          await sleep(40);
          const frozenSnap = await evalJs(POLL_EXPR);
          const st = frozenSnap?.state || {};
          if (!frozenSnap || st.mode !== "RIDING") {
            return { ok: false, reason: `state left RIDING at freeze (mode ${st.mode ?? "?"})`, frozenSnap };
          }
          const freezeStart = Date.now();
          const shot = await send("Page.captureScreenshot", { format: "png", fromSurface: true }, 30000);
          const buf = Buffer.from(shot.data, "base64");
          const pngPath = join(outDir, `${target.name}.png`);
          writeFileSync(pngPath, buf);
          const frozenMs = Date.now() - freezeStart;
          const stepLabel = `${label} [synthetic pointer drag, script stopped]`;
          const entry = makeCaptureEntry(target.name, stepLabel, frozenSnap, "", buf, pngPath, wallBase, frozenMs);
          entry.rowStatus = "STOPPED";
          entry.stepLabel = stepLabel;
          entry.state = st.mode || entry.state;
          entry.meta = `synthetic ${phase} look drag · second script run stopped in RIDING`;
          entry.headingDeg = Math.round(((st.yaw ?? 0) * 180) / Math.PI);
          entry.gazeDeg = Math.round(((st.gazeYaw ?? 0) * 180) / Math.PI);
          entry.gazePitchDeg = Math.round(((st.gazePitch ?? 0) * 180) / Math.PI);
          entry.reviewState = st;
          entry.headingRad = st.yaw ?? null;
          entry.gazeYawRad = st.gazeYaw ?? null;
          entry.gazePitchRad = st.gazePitch ?? null;
          entry.tickMsAtCapture = schedule.fast;
          entry.substepsAtCapture = substepsFor(schedule.fast);
          entry.substepMsAtCapture = SUBSTEP_MS;
          entry.monitorPhaseElapsedSec = null;
          entry.monitorSpecialElapsedSec = null;
          entry.runPhase = "look";
          entry.lookPhase = phase;
          entry.deltaGazeYawRad = num3(wrapPi((st.gazeYaw ?? 0) - baseYaw));
          entry.deltaGazePitchRad = num3((st.gazePitch ?? 0) - basePitch);
          entry.deltaHeadingRad = num3(wrapPi((st.yaw ?? 0) - (baseline.yaw ?? 0)));
          captures.push(entry);
          return { ok: true, entry, frozenSnap, frozenMs };
        };
        try {
          const downRes = await evalJs(pointerExpr("pointerdown", cx, cy, 1));
          if (downRes !== true) throw new Error(`pointerdown dispatch failed (${downRes})`);
          pointerDown = true;
          lastPointer = { x: cx, y: cy };
          let rideGone = false;
          for (const stage of stages) {
            const target = lookTargets.find((t) => t.name === stage.name) || null;
            const record = {
              name: stage.name,
              phase: stage.phase,
              label: stage.label,
              requested: Boolean(target),
              captured: false,
              condition: stage.describe,
              pointer: { x: num3(stage.x), y: num3(stage.y) },
              detail: null,
            };
            lookRun.stages.push(record);
            if (rideGone) {
              record.detail = `skipped: ${lookRun.reason ?? "ride already ended"}`;
              if (target) lookMissDetails.set(stage.name, `look run: ${record.detail}`);
              continue;
            }
            const moveRes = await evalJs(pointerExpr("pointermove", stage.x, stage.y, 1));
            lastPointer = { x: stage.x, y: stage.y };
            if (moveRes !== true) {
              record.detail = `pointermove dispatch failed (${moveRes})`;
              if (target) lookMissDetails.set(stage.name, `look run: ${record.detail}`);
              continue;
            }
            if (!target) continue; // not requested: pointer just moves on
            const ready = await waitLookState(stage.test, stage.label);
            if (!ready.ok) {
              record.detail = ready.reason;
              lookMissDetails.set(stage.name, `look run: ${ready.reason}`);
              console.error(`[warn] ${stage.name}: look run: ${ready.reason}`);
              if (ready.rideEnded) {
                rideGone = true;
                lookRun.reason = ready.reason;
              }
              continue;
            }
            const frozen = await captureLookNow(target, stage.label, stage.phase, run2ClickedAt);
            if (!frozen.ok) {
              record.detail = frozen.reason;
              lookMissDetails.set(stage.name, `look run: ${frozen.reason}`);
              console.error(`[warn] ${stage.name}: look run: ${frozen.reason}`);
              currentEffectiveTick = 0;
              await applyTick(schedule.fast);
              continue;
            }
            const st = frozen.entry.reviewState || {};
            record.captured = true;
            record.gazeYawRad = num3(st.gazeYaw);
            record.gazePitchRad = num3(st.gazePitch);
            record.yawRad = num3(st.yaw);
            record.deltaGazeYawRad = frozen.entry.deltaGazeYawRad;
            record.deltaGazePitchRad = frozen.entry.deltaGazePitchRad;
            record.deltaHeadingRad = frozen.entry.deltaHeadingRad;
            record.mode = st.mode ?? null;
            record.simT = num3(st.simT);
            record.frames = frozen.frozenSnap.frames ?? null;
            record.pngBytes = frozen.entry.bytes;
            const idx = pendingTargets.indexOf(target);
            if (idx >= 0) pendingTargets.splice(idx, 1);
            currentEffectiveTick = 0;
            await applyTick(schedule.fast);
            console.error(
              `[capture] ${target.name} <- ${stage.label} (${st.mode || "?"}, gazeYaw ${num3(st.gazeYaw)} (${frozen.entry.deltaGazeYawRad >= 0 ? "+" : ""}${frozen.entry.deltaGazeYawRad} vs forward), gazePitch ${num3(st.gazePitch)} (${frozen.entry.deltaGazePitchRad} vs forward), ${frozen.entry.bytes} B, frame ${frozen.frozenSnap.frames}, png ${frozen.frozenMs}ms)`,
            );
            // Brief settle so the ride camera damping follows the new look
            // before the next stage moves the pointer again.
            const settle = await waitLookState((s) => (s.simT ?? 0) >= (st.simT ?? 0) + 0.18, `${stage.label} settle`);
            if (!settle.ok) {
              if (settle.rideEnded) {
                rideGone = true;
                lookRun.reason = settle.reason;
              }
            }
          }
        } finally {
          if (pointerDown && lastPointer) {
            try {
              await evalJs(pointerExpr("pointerup", lastPointer.x, lastPointer.y, 0));
            } catch {
              // ignore
            }
          }
        }
      } catch (err) {
        lookRun.error = String(err?.message ?? err);
        console.error(`[warn] look run failed: ${lookRun.error}`);
      }
      for (const t of lookTargets) {
        if (!captures.some((c) => c.name === t.name) && !lookMissDetails.has(t.name)) {
          lookMissDetails.set(
            t.name,
            `look run: ${lookRun.error || lookRun.reason || "target was not captured by the synthetic pointer drag sequence"}`,
          );
        }
      }
    }
    if (lookRun.reason && !lookRun.error && lookRun.stages.length === 0) {
      for (const t of lookTargets) {
        if (!captures.some((c) => c.name === t.name) && !lookMissDetails.has(t.name)) {
          lookMissDetails.set(t.name, `look run: ${lookRun.reason}`);
        }
      }
    }
  }

  // Remaining pending targets never captured.
  const seenLiveSet = new Set(monitorSeenLive || []);
  for (const t of pendingTargets) {
    const wasSeen = seenLiveSet.has(t.name);
    const lookDetail = lookMissDetails.get(t.name) || null;
    const detail = timedOut
      ? `overall --timeout-ms (${timeoutMs} ms) reached before '${t.label}' was captured`
      : lookDetail
        ? lookDetail
        : wasSeen
          ? `step for '${t.label}' went LIVE but its capture condition was not reached before the script finished`
          : `no LIVE row matched '${t.label}' during the whole run (not a step in this build's full-loop script?)`;
    console.error(`[warn] ${t.name}: ${detail}`);
    missed.push({
      name: t.name,
      reason: timedOut ? "timeout" : wasSeen ? "condition-not-met" : lookDetail ? "look-condition-not-met" : "step-never-live",
      detail,
      stepLabel: t.label,
    });
  }
  const skippedNames = TARGETS.filter((t) => !requested.has(t.name)).map((t) => t.name);

  // Order captures by script target order.
  const orderOf = (name) => TARGETS.findIndex((t) => t.name === name);
  captures.sort((a, b) => orderOf(a.name) - orderOf(b.name));

  const now = new Date();
  const durationMs = Date.now() - startedWall;
  const motionReport = {
    kind: "inwave-body-motion-check",
    version: 1,
    timestamp: now.toISOString(),
    gitHead: gitHead(),
    url,
    viewport: { width: Math.round(width), height: Math.round(height), dpr },
    hour,
    outcome: "ride",
    angle: browserAngle,
    urlReviewSteps: REVIEW_STEPS,
    tickMs,
    substepMs: SUBSTEP_MS,
    pacing: {
      note: "Constant physics substep = per-rAF synthetic gap = window.inwaveCaptureTickMs (SUBSTEP_MS = 16.667 ms, natural 60 Hz step, keeps the quality governor at full resolution). substepsPerFrame = round(effectiveTickMs / SUBSTEP_MS), 1..12, set via window.__inwaveSetSteps. Effective sim ms per rendered frame = substepsPerFrame x SUBSTEP_MS. fast = non-target phases, pre = step before a target, target = step being captured; derived from the measured wall ms per rendered frame (measuredFrameMs).",
      measuredFrameMs: schedule.frameMs,
      substepMs: SUBSTEP_MS,
      fastTickMs: schedule.fast,
      captureTickMs: tickMs,
      baseTargetTickMs: schedule.baseTargetTick,
      targetTickMs: schedule.target,
      preTickMs: schedule.pre,
    },
    renderer: glInfo,
    durationMs,
    timedOut,
    requested: targetsToRun.map((t) => t.name),
    skipped: skippedNames,
    captures,
    missed,
    liveStepsSeen,
    seenLiveTargets: monitorSeenLive,
    scriptReport,
    lookRun,
    pageErrors,
  };
  const reportPath = join(outDir, "motion-report.json");
  writeFileSync(reportPath, JSON.stringify(motionReport, null, 2) + "\n");

  // --- Summary --------------------------------------------------------------
  console.error("");
  console.error(
    `[motion] wall ${(durationMs / 1000).toFixed(1)}s · captured ${captures.length} · missed ${missed.length} · skipped ${skippedNames.length}${timedOut ? " · TIMED OUT" : ""}`,
  );
  if (scriptReport) {
    const run = scriptReport.run;
    console.error(
      `[script] ${run.status} · ${run.stepsOk}/${run.stepsTotal} ok · ${run.stepsOff} flagged · ${Number(run.durationSec).toFixed(1)}s sim · outcome ${run.lastOutcome ?? "none"}`,
    );
    if (run.stepsOff > 0) {
      console.error(`[warn] full-loop script flagged ${run.stepsOff} step(s):`);
      for (const off of run.offSteps) {
        const flags = Array.isArray(off.flags) && off.flags.length > 0 ? ` — ${off.flags.join("; ")}` : "";
        console.error(`[warn]   [${off.index}] ${off.label}${flags}`);
      }
    }
  } else {
    console.error(`[warn] no __inwaveScriptReport captured${timedOut ? " (overall timeout)" : ""}`);
  }
  if (targetsToRun.some((t) => LOOK_TARGET_NAMES.includes(t.name))) {
    const okLooks = captures.filter((c) => LOOK_TARGET_NAMES.includes(c.name)).length;
    const lookReq = targetsToRun.filter((t) => LOOK_TARGET_NAMES.includes(t.name)).length;
    console.error(
      `[look] synthetic pointer look run: performed=${lookRun.performed} captured ${okLooks}/${lookReq}${lookRun.error ? ` · error: ${lookRun.error}` : ""}${lookRun.reason && lookRun.stages.length === 0 ? ` · ${lookRun.reason}` : ""}`,
    );
  }
  const pad = (s, n) => {
    const str = String(s ?? "");
    return str.length >= n ? str.slice(0, n - 1) + "…" : str + " ".repeat(n - str.length);
  };
  console.error(
    `${pad("name", 16)} ${pad("status", 9)} ${pad("state", 9)} ${pad("step label", 34)} png`,
  );
  const missedByName = new Map(missed.map((m) => [m.name, m]));
  for (const t of TARGETS) {
    if (!requested.has(t.name)) {
      console.error(`${pad(t.name, 16)} ${pad("skipped", 9)} ${pad("-", 9)} ${pad(t.label, 34)} (not in --names)`);
      continue;
    }
    const cap = captures.find((c) => c.name === t.name);
    if (cap) {
      const info = cap.pngInfo;
      const extra = info
        ? `${info.width}x${info.height}, ${cap.bytes} B, ${info.uniqueColors ?? "?"} colours, luma ${info.meanLuma ?? "?"}`
        : `${cap.bytes} B`;
      console.error(`${pad(t.name, 16)} ${pad("captured", 9)} ${pad(cap.state, 9)} ${pad(cap.stepLabel, 34)} ${cap.file} (${extra})`);
    } else {
      const m = missedByName.get(t.name);
      console.error(`${pad(t.name, 16)} ${pad("MISSED", 9)} ${pad("-", 9)} ${pad(t.label, 34)} ${m ? m.detail : "not captured"}`);
    }
  }
  if (pageErrors.length > 0) {
    console.error(`[warn] page reported ${pageErrors.length} error(s): ${pageErrors.slice(0, 3).join(" | ")}`);
  }
  console.error(`[motion] wrote ${reportPath}`);

  if (captures.length === 0) {
    throw new Error("zero captures were produced");
  }
  return 0;
  }; // end runWithBrowser

  // --angle auto: try the host GPU on Windows (fast); fall back to SwiftShader.
  const angleCandidates =
    angleMode === "auto" ? (process.platform === "win32" ? ["d3d11", "swiftshader"] : ["swiftshader"]) : [angleMode];
  let lastErr = null;
  for (const candidate of angleCandidates) {
    try {
      return await runWithBrowser(candidate);
    } catch (err) {
      lastErr = err;
      if (candidate !== angleCandidates[angleCandidates.length - 1]) {
        console.error(`[warn] browser boot with angle=${candidate} failed (${err?.message ?? err}); retrying with next angle`);
        await stopBrowser();
      } else {
        throw err;
      }
    }
  }
  throw lastErr ?? new Error("no browser angle candidate");
}

let exitCode = 0;
try {
  exitCode = await main();
} catch (err) {
  console.error(`[error] ${err?.message ?? String(err)}`);
  exitCode = 1;
} finally {
  await cleanup();
}
process.exit(exitCode);
