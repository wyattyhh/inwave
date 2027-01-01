# Perf hillclimb — initial gzip / first-frame / 60fps (2027-01-01)

Scope: scripts/build.mjs, scripts/bundle-report.mjs, index.html, src/main.ts (boot/perf only), docs/.
No visual or gameplay changes. All numbers carry their method, per the Hillclimb rule in AGENTS.md.

## 1. Baseline (verified, not assumed)

**Method — what one sample is.** One sample = one full `npm run build` (esbuild 0.28, `minify: true,
splitting: true, target: es2022`), with every output gzipped at level 9 (`gzipSync`, matches the
budget check in scripts/build.mjs). "Initial graph" = the entry chunk (`dist/main.js`) plus every
chunk reachable through static `import-statement` edges (computed by scripts/bundle-report.mjs
`initialOutputs`); dynamic-import chunks (?tune, audio, script-test, monkey) are excluded and
reported separately. A build is deterministic, so one build is one sample; re-running reproduces
byte-identical output.

**Baseline numbers** (same session, exact):

| Metric | Value |
|---|---|
| JS initial graph | **230.0KB gzip** (790.1KB min) / 300KB budget → 70KB headroom |
| dist/main.js (entry) | **53.2KB gzip** (126.5KB min) |
| three.js shared chunk | 145.6KB gzip (575.4KB min) |
| app shared chunks | 19.7 + 10.4 + 1.3 = 31.4KB gzip |
| JS lazy chunks (excluded) | 24.0KB gzip |
| index.html | 12.7KB raw / 4.8KB gzip + 4 modulepreload links |

**Initial graph at source granularity** (esbuild metafile `bytesInOutput`, minified bytes):

| Source | min bytes | share |
|---|---|---|
| three (three.module.js + three.core.js) | 576.0KB | 73% |
| src/scene.ts | 62.5KB | 8% |
| src/arm-mesh-data.ts (embedded arm mesh) | 26.3KB | 3.3% |
| src/render/wave-glsl.ts | 20.3KB | 2.6% |
| src/surfer.ts | 14.4KB | 1.8% |
| src/main.ts | 10.4KB | 1.3% |
| src/wave.ts | 11.4KB | 1.4% |
| all other src (~25 files) | ~66KB | ~8.4% |

## 2. Hypotheses tested, one at a time

### H1 — "namespace imports block tree-shaking; named imports shrink three.js" → REJECTED (dead)

Predicted gain: three ships 2087KB raw (≈410KB gzip whole-library), bundle keeps 575.4KB min.
Test: scratch copy of the tree; mechanically rewrote `import * as THREE from "three"` in
scene.ts / arms.ts / landmark-mesh.ts / monkey.ts to named imports (38/12/7/13 names), verified
`tsc --noEmit` clean, rebuilt.
**After: byte-identical output (same chunk hash, 230.0KB gzip, delta 0.0KB).** esbuild already
tree-shakes the namespace import via dot-access analysis; the retained 575.4KB min is the real
WebGLRenderer dependency closure. No change landed; scratch discarded.

### H2 — "esbuild legalComments:'none' + charset:'utf8' shave bytes" → REJECTED (dead)

Test: four builds in scratch (baseline / +legalComments:none / +charset:utf8 / both), same harness,
summed gzip of all JS outputs.
**After: 189.0 → 188.9KB (−0.1KB at best).** Not landed: gain is noise and stripping the three.js
MIT license header from distributed bundles is a licence decision, not a perf one. Owner may choose
it explicitly; not worth it for 100 bytes.

### H3 — "quantize arm-mesh-data vertex floats" → PROPOSAL ONLY (outside ownership)

src/arm-mesh-data.ts carries 752 vertices × (pos 3f + weights 18×... ) as decimal text = 26.3KB min
≈ 15.6KB gzip in the initial graph. Int16/quantized-Float32 + at-runtime decode would save an
estimated 8–12KB gzip. Requires editing src/arm-mesh-data.ts + src/arms.ts (both outside this
task's whitelist) and a no-visual-diff check. Recorded here for the owner; **not landed**.

### Conclusion for (a)

Within this task's ownership there is **no safe reduction with measurable gain; 230.0KB stands as
both before and after**. The graph is already structurally tight: lazy chunks correctly excluded
(guard in build.mjs), tree-shaking verified active, modulepreload injected, budget headroom 70KB.
Note for honest accounting: Cloudflare Pages serves brotli; gzip-9 numbers are the conservative
floor. The only remaining structural levers live in files outside this whitelist (H3 above, and any
further cuts are three.js/renderer-usage decisions in scene.ts).

## 3. First-frame time — the method (b)

**Definition.** "First frame" = the first rendered game frame (calm sea + prone surfer), i.e. the
first completed `scene.update()` inside the rAF loop. Budget gate: ≤ 2s (AGENTS.md).

**Instrumentation already in the code** (src/main.ts, kept unchanged): `performance.mark("inwave:boot")`
at boot() entry, `performance.mark("inwave:first-frame")` at the end of the first frame's update.
All times are ms since navigation start (`timeOrigin`), so they compose with browser-native timings.

**What one sample is.** One full cold page load: fresh tab, cache disabled, URL opened once, then
read `performance.getEntriesByName("inwave:first-frame")[0].startTime`. The pixel actually reaches
the screen one vsync after the mark; on a 60Hz phone add ~17ms or accept the mark as the canonical,
comparable number (it isolates app work from compositor latency).

**How to read it (device, no build needed):**
1. Chrome Android: enable USB debugging, `chrome://inspect` → open DevTools → Console:
   `performance.getEntriesByName("inwave:first-frame")[0].startTime`
2. Same session, also read `performance.getEntriesByType("navigation")[0].responseEnd` (main.js
   fetch done) and `performance.getEntriesByType("paint")` FCP, so a slow first frame can be
   attributed to network vs boot+render.
3. Take **5 samples, report median** (first load may include cold JIT/disk).
4. Pass: median ≤ 2000ms on the target mid phone.

**Sandbox status (recorded honestly):** this VM's Chromium 156 headless cannot create any WebGL
context — SwiftShader software fallback is removed in current builds, and Mesa/llvmpipe paths
(`--use-gl=angle --use-angle=gl|vulkan|egl`, `--enable-unsafe-swiftshader`) all returned null
contexts. The measurement script (CDP over Node's built-in WebSocket, static server, per-sample
fresh navigation) is proven to run and read marks, but produces no numbers here; per the task,
first-frame numbers must come from the owner's device using §3/§4 below.

## 4. Real-device 60fps verification protocol (c)

The adaptive pixel-ratio governor was only ever verified against software GL (STATE.md "Next #4").
This protocol gives the owner a repeatable reading. **What one sample is: one 3-minute continuous
mixed-play session** in a fixed condition; the sample result is the set of ?tune fps-header readings
at 30s intervals (6 readings) + the quality-scale reading + a note of any visible hitch.

**Device class (mid phone, one Android + one iPhone if available):** Snapdragon 6/7-series or
Dimensity 7000-class, or iPhone SE/A13-class; OS browser default (Chrome Android / Safari iOS);
battery ≥ 50%, not in low-power mode, screen forced 60Hz if the phone offers 120Hz.

**Conditions matrix (4 runs, each one sample):**

| Run | Orientation | Time of day | URL |
|---|---|---|---|
| A | portrait | noon (default) | `<preview>/?tune` |
| B | landscape | noon | `<preview>/?tune` |
| C | portrait | night | `<preview>/?tune&time=23` |
| D | landscape | night | `<preview>/?tune&time=23` |

**Steps per run:**
1. Rotate/orient first, then load the URL fresh (kill the tab between runs — the first-frame mark
   then doubles as a device first-frame sample for §3).
2. Read `inwave:boot` / `inwave:first-frame` marks (USB debugging, per §3) and note them.
3. Idle 60s (screensaver calm sea). Note the ?tune fps header value.
4. Play continuously for 3 minutes: drag-up paddle out, hold-back seated turn, chase, catch, ride
   the shoulder with gaze steering, paddle back out — at least 3 full loops.
5. Every 30s note the fps + frame-ms from the ?tune header (6 readings).
6. End: note the governor state — with `?tune` still open, quality scale is visible via
   `?tune&review` (`reviewState.quality`), or simply note whether the picture visibly dropped
   resolution at any point and did not come back.

**Pass criteria (all must hold per run):**
- fps header ≥ 55 at every 30s reading (the header is a 0.5s window; sustained ≥ 55 over 3 minutes
  is the 60fps target's practical gate);
- no sustained quality drop: resolution scale stays 1.0, or any degrade recovers within one loop;
- motion passes the AGENTS quality bar by eye: no visible hitch, judder, or twitch during turns,
  takeoff and the ride;
- first-frame median (across the 4 runs) ≤ 2000ms.

**Report back:** one line per run, e.g.
`A portrait noon: ff 1410ms, fps 60/60/59/60/60/60, quality 1.0, no hitches — PASS`.
If any run fails, the ?tune frame-ms numbers + the run where it failed are enough to reproduce the
governor degrade locally in software GL.

## 5. Verification run (this session, in order)

1. **Script harness FIRST** — headless runner through the exact `stepSurfer()` path (fixed 1/60s
   steps, seed "inwave", mirrors test/script-test.test.mjs `simulate()`), every catch-outcome
   branch: natural 16/16, ride 16/16, weak 13/13, slip 13/13, too-early 13/13, too-late 13/13 —
   all steps ok, **0 flagged** (step counts differ because branch-conditional steps are skipped by
   `when`; 23 is the full script definition). Green.
2. Typecheck `tsc --noEmit` — clean.
3. Targeted tests — `perf-mobile`, `script-test`, `script-perfect-wave`, `m45-finish`: **41/41 pass**.
4. Build — 230.0KB gzip initial graph / 300KB, main.js 53.2KB (unchanged from baseline, as
   expected: no code path changed).
5. No screenshot taken (no visual change; AGENTS allows at most one).

## 6. Files touched by this hillclimb

- `docs/perf-hillclimb-2027-01-01.md` (this report — baseline/method/after numbers, device protocol)
- `docs/verification-feature-map.md` — Performance/mobile Gotcha updated to point at the protocol.
- No source, build, or HTML changes: all measured hypotheses were dead ends (§2); the honest
  after-number equals the baseline and the budget holds at 70KB headroom.
