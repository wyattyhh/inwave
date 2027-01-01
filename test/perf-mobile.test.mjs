// Brief 6 — performance / mobile / first frame regression suite.
// Covers: honest initial-bundle gzip accounting + lazy chunks, modulepreload
// injection, iPhone portrait viewport/touch CSS contracts, pause-aware frame
// clock (visibility resume without time jumps) and the adaptive quality
// governor (60Hz recovery, hitch immunity, bounded recovery without
// oscillation).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { FrameClock, QualityGovernor } from "../src/main.ts";

// --- Bundle / build tooling -------------------------------------------------

const buildRun = spawnSync(process.execPath, ["scripts/build.mjs"], {
  cwd: process.cwd(),
  encoding: "utf8",
});

test("build succeeds and reports the real initial static graph within 300KB gzip", () => {
  assert.equal(buildRun.status, 0, buildRun.stderr);
  const out = buildRun.stdout;
  const m = out.match(/JS initial graph: ([\d.]+)KB gzip \(([\d.]+)KB min\) \/ budget 300KB/);
  assert.ok(m, `missing initial graph line in:\n${out}`);
  const initialKb = Number(m[1]);
  assert.ok(initialKb <= 300, `initial gzip ${initialKb}KB exceeds 300KB`);
  assert.ok(initialKb > 150, "sanity: initial graph should include the three.js chunk");
});

test("tune/audio/script-test/monkey stay lazy; modulepreload covers only static chunks", async () => {
  assert.equal(buildRun.status, 0, buildRun.stderr);
  const out = buildRun.stdout;
  const rows = [...out.matchAll(/^dist\/(\S+\.js): ([\d.]+)KB min, ([\d.]+)KB gzip \((.*)\)$/gm)].map((r) => ({
    file: r[1],
    gzipKb: Number(r[3]),
    tag: r[4],
  }));
  assert.ok(rows.length >= 5, "expected entry + shared + lazy chunks");
  const initialFiles = rows.filter((r) => r.tag === "initial").map((r) => r.file);
  const lazyEntryFiles = rows
    .filter((r) => /^lazy (tune|audio|script-test|monkey)\.ts$/.test(r.tag))
    .map((r) => r.file);
  assert.equal(lazyEntryFiles.length, 4, "all four lazy entry chunks must exist");
  for (const f of lazyEntryFiles) assert.ok(!initialFiles.includes(f), `${f} must not be initial`);
  // Every lazy chunk must be a real dynamic import target of main.js.
  const mainSrc = await readFile("dist/main.js", "utf8");
  for (const f of lazyEntryFiles) {
    assert.match(mainSrc, new RegExp(`import\\("\\./${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\)`));
  }

  const html = await readFile("dist/index.html", "utf8");
  assert.ok(!html.includes("<!--inwave:modulepreload-->"), "preload marker must be replaced in dist");
  const preloads = [...html.matchAll(/<link rel="modulepreload" href="\.\/([^"]+\.js)">/g)].map((m) => m[1]);
  const staticImports = [...new Set([...mainSrc.matchAll(/from"\.\/([^"]+\.js)"/g)].map((m) => m[1]))];
  assert.ok(staticImports.length >= 1, "main.js should statically import at least the three.js chunk");
  assert.deepEqual([...preloads].sort(), [...staticImports].sort(), "modulepreload must equal main.js static imports");
  for (const f of preloads) {
    assert.ok(initialFiles.includes(f), `${f} preloaded but not part of initial graph`);
    assert.ok(!lazyEntryFiles.includes(f), `${f} is lazy and must not be preloaded`);
  }
});

// --- index.html / mobile contracts -----------------------------------------

test("index.html locks the viewport for iPhone portrait (no scroll, no zoom, safe areas)", async () => {
  const html = await readFile("index.html", "utf8");
  const viewport = html.match(/<meta name="viewport" content="([^"]+)"/);
  assert.ok(viewport, "viewport meta missing");
  for (const token of ["width=device-width", "initial-scale=1", "maximum-scale=1", "user-scalable=no", "viewport-fit=cover"]) {
    assert.ok(viewport[1].includes(token), `viewport meta missing ${token}`);
  }
  assert.match(html, /body\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;/s);
  assert.match(html, /overflow:\s*hidden;\s*overflow:\s*clip;/);
  assert.match(html, /overscroll-behavior:\s*none/);
  assert.match(html, /touch-action:\s*none/);
  assert.match(html, /env\(safe-area-inset-left/);
  assert.match(html, /env\(safe-area-inset-bottom/);
  assert.match(html, /env\(safe-area-inset-right/);
  assert.match(html, /<!--inwave:modulepreload-->/);
});

test("main.ts wires resize/orientation, visibility pause/resume and touch guards", async () => {
  const src = await readFile("src/main.ts", "utf8");
  for (const needle of [
    'addEventListener("visibilitychange"',
    'addEventListener("orientationchange"',
    'addEventListener("resize"',
    'visualViewport?.addEventListener("resize"',
    '"gesturestart"',
    '"touchmove"',
    'addEventListener("dblclick"',
    "governor.sample(",
    "governor.resetWindow()",
    "scene.setQualityScale(",
    'mark("inwave:first-frame")',
  ]) {
    assert.ok(src.includes(needle), `main.ts missing ${needle}`);
  }
});

// --- Pause-aware frame clock -----------------------------------------------

test("FrameClock: no wave/gameplay time jump across hidden tab or freeze", () => {
  const c = new FrameClock(1000);
  let now = 1000;
  let tick = c.tick((now += 16.7));
  assert.equal(tick.stalled, false);
  assert.ok(Math.abs(tick.dtReal - 0.0167) < 1e-6);
  assert.ok(Math.abs(tick.waveTime - 0.0167) < 1e-6);
  for (let i = 1; i < 600; i++) tick = c.tick((now += 16.7));
  const beforeHide = c.waveTime;
  assert.ok(Math.abs(beforeHide - 10.02) < 0.01, `waveTime after 10s: ${beforeHide}`);

  // Hidden for 45s, then visibilitychange -> visible calls resume(now).
  const resumeAt = now + 45000;
  c.resume(resumeAt);
  now = resumeAt;
  tick = c.tick((now += 16.7));
  assert.equal(tick.stalled, false);
  assert.ok(Math.abs(tick.dtReal - 0.0167) < 1e-6);
  assert.ok(Math.abs(tick.waveTime - (beforeHide + 0.0167)) < 1e-4, "hidden gap must not advance waveTime");

  // OS freeze without a visibility event: a 30s gap is a stall, not 30s of wave.
  const frozen = c.waveTime;
  now += 30000;
  tick = c.tick(now);
  assert.equal(tick.stalled, true);
  assert.equal(tick.dtReal, 0);
  assert.equal(tick.rawMs, 0);
  assert.equal(tick.waveTime, frozen);
  // The next frame resumes normally from the same moment.
  tick = c.tick((now += 16.7));
  assert.equal(tick.stalled, false);
  assert.ok(Math.abs(tick.dtReal - 0.0167) < 1e-6);
  assert.ok(Math.abs(tick.waveTime - (frozen + 0.0167)) < 1e-4);

  // A 200ms jank frame is not a pause: gameplay clamps at 50ms, waves advance 200ms.
  const jankBefore = c.waveTime;
  tick = c.tick((now += 200));
  assert.equal(tick.stalled, false);
  assert.equal(tick.dtReal, 0.05);
  assert.ok(Math.abs(tick.waveTime - (jankBefore + 0.2)) < 1e-6);
});

// --- Adaptive quality governor ---------------------------------------------

function simulate(gov, profile, seconds, { hz = 60, jitter = 0, seed = 1 } = {}) {
  let s = seed >>> 0;
  const rnd = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 4294967296) * 2 - 1;
  };
  let t = 0;
  let prev = gov.scale;
  let samples = 0;
  const events = [];
  const trace = [];
  while (t < seconds) {
    const base = 1000 / hz;
    const ms = Math.max(1, profile(gov.scale, t, base) + jitter * rnd());
    const from = prev;
    t += ms / 1000;
    samples++;
    const next = gov.sample(ms);
    trace.push({ t, scale: gov.scale });
    if (next !== null) {
      events.push({ t: Number(t.toFixed(3)), from, to: next });
      prev = next;
    }
  }
  return { events, state: gov.state(), samples, trace };
}

test("governor: steady 60Hz and 120Hz run at full quality with zero changes", () => {
  const g60 = new QualityGovernor();
  const r60 = simulate(g60, (_s, _t, b) => b, 20, { hz: 60, jitter: 0.5 });
  assert.equal(r60.events.length, 0);
  assert.equal(r60.state.scale, 1);
  assert.ok(Math.abs(r60.state.refreshMs - 16.67) < 0.2, `refresh=${r60.state.refreshMs}`);

  const g120 = new QualityGovernor();
  const r120 = simulate(g120, (_s, _t, b) => b, 20, { hz: 120, jitter: 0.3 });
  assert.equal(r120.events.length, 0);
  assert.equal(r120.state.scale, 1);
  assert.ok(Math.abs(r120.state.refreshMs - 8.33) < 0.2, `refresh=${r120.state.refreshMs}`);
});

test("governor: ignores single hitches and suspend gaps (no false degrade)", () => {
  const g = new QualityGovernor();
  let changes = 0;
  for (let i = 0; i < 600; i++) {
    // One 500ms GC/suspend hitch in the middle of clean 60Hz frames.
    const ms = i === 300 ? 500 : 16.7 + (i % 3) * 0.1;
    if (g.sample(ms) !== null) changes++;
  }
  assert.equal(changes, 0);
  assert.equal(g.scale, 1);
  assert.equal(g.state().degradeCount, 0);

  const before = g.state();
  assert.equal(g.sample(5000), null, "a 5s hidden-tab gap must be ignored");
  const after = g.state();
  assert.equal(after.scale, before.scale);
  assert.equal(after.degradeCount, before.degradeCount);
});

test("governor: degrades promptly on sustained over-budget frames", () => {
  const g = new QualityGovernor();
  // 24ms frames on a 60Hz display (~42fps): over the 19.7ms threshold.
  const r = simulate(g, (_s, _t, b) => b * 1.44, 5, { hz: 60, jitter: 0.2 });
  assert.ok(r.events.length >= 1);
  assert.equal(r.events[0].from, 1);
  assert.equal(r.events[0].to, 0.85);
  assert.ok(r.events[0].t > 0.4 && r.events[0].t < 1.5, `first degrade at ${r.events[0].t}s`);
  for (let i = 1; i < r.events.length; i++) {
    assert.ok(r.events[i].to < r.events[i].from, "must only step down while frames stay slow");
    assert.ok(r.events[i].t - r.events[i - 1].t >= 0.5, "steps must be separated, not flapping");
  }
  assert.ok(r.state.scale >= 0.55);
});

test("governor: recovers on 60Hz (old 14.5ms threshold bug) and reaches full quality", () => {
  const g = new QualityGovernor();
  // 6s of heavy frames, then a steady 60Hz display forever.
  const r = simulate(g, (_s, t, b) => (t < 6 ? 30 : b), 60, { hz: 60, jitter: 0.25 });
  const floor = Math.min(...r.events.map((e) => e.to));
  assert.ok(floor <= 0.55 + 1e-6, `expected to hit min scale, got ${floor}`);
  assert.ok(r.state.degradeCount >= 3);
  assert.equal(r.state.scale, 1, "must recover all the way back to 1 on a steady 60Hz screen");
  const fullAt = r.trace.find((p) => p.t > 6.2 && p.scale === 1)?.t;
  assert.ok(fullAt !== undefined && fullAt < 55, `full recovery at ${fullAt}s`);
  // After the heavy phase there must be no downward moves.
  const downsAfter = r.events.filter((e) => e.t > 6.2 && e.to < e.from);
  assert.equal(downsAfter.length, 0, "no degrade during the fast phase");
  const upsAfter = r.events.filter((e) => e.t > 6.2 && e.to > e.from);
  assert.ok(upsAfter.length >= 10, `expected gradual 6% steps, got ${upsAfter.length}`);
  for (let i = 1; i < upsAfter.length; i++) {
    assert.ok(upsAfter[i].t - upsAfter[i - 1].t >= 2.5, "recovery steps should be paced, not snapped");
  }
  console.log(
    `[perf] 60Hz recovery: floor ${floor} -> 1.0 at ${fullAt}s, ${upsAfter.length} steps, degrade=${r.state.degradeCount}, recover=${r.state.recoverCount}`,
  );
});

test("governor: sustained slow device settles without oscillation (bounded probes)", () => {
  const g = new QualityGovernor();
  // Device whose pixel cost is fine at <= 0.72 and 55% over budget above it.
  const r = simulate(g, (scale, _t, b) => (scale > 0.72 ? b * 1.55 : b), 180, { hz: 60, jitter: 0.4 });
  const afterWarmup = r.events.filter((e) => e.t > 10);
  let probeTime = 0;
  for (let i = 1; i < afterWarmup.length; i++) {
    const raise = afterWarmup[i - 1];
    const revert = afterWarmup[i];
    if (revert.to < revert.from && raise.to === revert.from) probeTime += revert.t - raise.t;
  }
  assert.equal(r.state.scale, 0.687);
  assert.ok(r.state.scale >= 0.68 && r.state.scale <= 0.75, `settled scale ${r.state.scale}`);
  // After warm-up the scale never falls below the settled value.
  const stableTrace = r.trace.filter((p) => p.t > 10);
  assert.ok(Math.min(...stableTrace.map((p) => p.scale)) >= 0.687);
  // Probe failures happen at exponentially longer intervals (20s, 40s, 80s).
  const failTimes = afterWarmup.filter((e) => e.to < e.from).map((e) => e.t);
  assert.ok(failTimes.length >= 2 && failTimes.length <= 4, `probe failures after warmup: ${failTimes.join(",")}`);
  const waits = [];
  for (let i = 1; i < failTimes.length; i++) waits.push(failTimes[i] - failTimes[i - 1]);
  for (let i = 1; i < waits.length; i++) {
    assert.ok(waits[i] > waits[i - 1] * 1.6, `backoff must grow: ${waits.join(",")}`);
  }
  for (const e of afterWarmup) {
    assert.ok(e.to >= 0.68 && e.to <= 0.73, `unexpected scale step ${e.from}->${e.to}`);
  }
  const probeShare = probeTime / 170;
  assert.ok(probeShare < 0.05, `time spent probing ${(probeShare * 100).toFixed(1)}%`);
  console.log(
    `[perf] slow-device 180s: settled ${r.state.scale}, changes after 10s=${afterWarmup.length}, failed probes at ${failTimes.map((t) => t.toFixed(1) + "s").join(", ")}, probe time ${probeShare * 100 < 0.01 ? "<0.01" : (probeShare * 100).toFixed(1)}%`,
  );
});

test("governor: failed trial reverts to the proven scale and backs off", () => {
  const g = new QualityGovernor();
  // Works up to 0.8; anything above 0.8 is 55% over budget.
  const r = simulate(g, (scale, _t, b) => (scale > 0.8 ? b * 1.55 : b), 120, { hz: 60, jitter: 0.3 });
  assert.ok(r.state.scale >= 0.76 && r.state.scale <= 0.81, `settled at ${r.state.scale}`);
  const downs = r.events.filter((e) => e.to < e.from);
  assert.ok(downs.length >= 2, "expected at least one failed trial revert");
  // Revert events (down immediately after an up to the same scale) must land
  // back on the proven scale, never undershoot below it.
  const probeFails = [];
  for (let i = 1; i < r.events.length; i++) {
    const prev = r.events[i - 1];
    const e = r.events[i];
    if (e.to < e.from && prev.to > prev.from && prev.to === e.from) probeFails.push({ raise: prev, revert: e });
  }
  assert.ok(probeFails.length >= 1 && probeFails.length <= 4, `failed trials: ${probeFails.length}`);
  for (const f of probeFails) {
    assert.equal(f.revert.to, f.raise.from, "failed trial must revert to the proven pre-trial scale");
    assert.ok(f.revert.to >= 0.76, `revert scale ${f.revert.to}`);
  }
  assert.ok(r.state.scaleChanges <= 12, `scale changes ${r.state.scaleChanges} (oscillation guard)`);
  console.log(
    `[perf] capped device 120s: settled ${r.state.scale}, changes=${r.state.scaleChanges}, probe failures=${r.state.probeFailures}, probe intervals=${probeFails.map((f, i) => (i === 0 ? f.raise.t.toFixed(1) : (f.raise.t - probeFails[i - 1].revert.t).toFixed(1)) + "s").join(", ")}`,
  );
});

test("governor: dead-band frames neither degrade nor recover (hysteresis)", () => {
  const g = new QualityGovernor();
  // ~18.6ms at 60Hz: between recover (17.7ms) and degrade (19.7ms).
  const r = simulate(g, (_s, _t, b) => b * 1.115, 30, { hz: 60, jitter: 0.2 });
  assert.equal(r.events.length, 0);
  assert.equal(r.state.scale, 1);
});
