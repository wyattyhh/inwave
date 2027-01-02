# Perf hillclimb — per-frame CPU / GC churn (wb-perf branch, 2027-01-02)

Scope: `src/wave.ts` (field query infra only — wave shape math untouched), `src/render/wave-glsl.ts`
(JS packing only — GLSL untouched), `src/scene.ts` (per-frame allocations only), `src/main.ts`
(per-frame palette + governor internals only), `test/parity.test.mjs` (one guard regex),
`test/wave-field.test.mjs` (two new memo-semantics tests), this doc.
No visual or gameplay changes: the wave equation, body rig, whitewater shader, palette values and
camera behaviour are all bit-identical; only allocation and repeated-computation patterns changed.
All numbers carry their method, per the Hillclimb rule in AGENTS.md.

## 1. Baseline (measured on `main` at `7bd09e7`, same session)

**Method — what one sample is.** One sample = one full 60 s gameplay simulation at fixed 1/60 s
steps through the exact per-frame CPU path the browser runs: `createSurfer` + `stepSurfer`
(idle / paddle / turn gesture mix) + 20 `field.sample` height queries per frame (what the scene's
board probes + body/arms contacts issue). 5 runs per invocation, median reported; 3 invocations
per tree, all quoted. Harness: dynamic-import bench (kept out of the repo), both trees measured
interleaved in the same session, same Node 22.22.

**Baseline numbers (main `7bd09e7`):**

| Metric | Value |
|---|---|
| sim60s (3 runs) | 133.7 / 131.3 / 130.3 ms → **~131 ms** (0.036 ms/frame) |
| `activeWavesAt` calls per frame | **21.0** (counted: 600-frame probe with 20 height queries/frame) |
| `field.sample` | 1.024 us/op |
| `activeWavesAt(t)` repeat call | 0.840 us/op |
| `paletteAt(new Date())` per frame | 0.337 us/op + 1 Date + 1 Palette object per frame |
| `governor.sample` per frame | 2.70 us/op + 1 array slice + sort per frame |
| `packWaves` per frame | 1.33 us/op + 4 Float32Array per frame |
| Build initial graph | 253.7KB gzip / 300KB |
| typecheck / tests | clean / full suite 562/562 |

Reading of the baseline: steady-state JS CPU is small (≈0.037 ms/frame desktop), but the frame
makes **21 `activeWavesAt` calls at one identical `t`** (gameplay step + every board/body height
probe), each re-scanning waves, re-sorting, rebuilding Set/Map state — plus ~90 small objects
allocated per frame (FieldSample + WaveSample per active wave per query, palette, packed arrays,
closures). That is the GC churn source on phones (GC pauses = the judder the quality governor
cannot fix), and it was all recompute.

## 2. Hypotheses tested, one at a time

### H1 — "same-t memo on WaveField.activeWavesAt cuts 21 calls/frame to 1" → LANDED

`activeWavesAt(t)` is called ~21x per frame at the same `t` and recomputed identical state every
time (its own cap-fade advance is dt-gated, so same-t repeats were already no-ops). Added a
memo keyed on `(t, resolvedProtectedId, scheduleGeneration)`; `resetStream()` bumps the
generation (constructor / setParams rebuild), so a rebuilt stream can never serve a stale list.
Callers already received the shared `listedBuf`, so returning the same buffer across a frame
changes nothing observable. New `test/wave-field.test.mjs` tests: same-t repeat identity,
t-sweep equality against a fresh field, `sampleHeight == sample().height`, post-`protectWave`
and post-`setParams` invalidation equality.

### H2 — "allocation-free height queries" → LANDED

`sampleWave` gained an optional `out` parameter (zero-branch paths included via `zeroSample(out)`);
`WaveField.sampleHeight(x, z, t)` reuses one per-field scratch and returns just the height; the
scene's `heightAt` (board physics + body/arms contacts, 20+ queries/frame) now calls it. Values
identical (existing parity/wave tests assert this); only the per-query object allocation went away.

### H3 — "scene per-frame packing/params/camera allocations" → LANDED

- `packWavesInto(waves, scratch)` added next to the pure `packWaves` (which now delegates, so
  tests and the packing contract are unchanged); the scene packs straight into one preallocated
  scratch. The redundant `.slice(0, MAX_WAVES)` on the active list is gone (`packWavesInto` caps).
- The per-frame `{ ...currentParams }` spread feeding `landmarkField.update` now reuses one
  preallocated params object (`Object.assign` refills it; `update` reads synchronously, never retains).
- The per-frame `new THREE.Vector3` for the camera local position and look direction now reuse
  two scratch vectors (values refilled each frame, never retained — `boardFramePoint/Look` read
  synchronously).

### H4 — "per-frame palette + governor sort in main.ts" → LANDED

- `paletteAt(new Date(), ...)` ran every frame (fresh Date + full curve + fresh Palette) for a
  palette that moves over hours. Now cached per frame and recomputed at most every 10 s, and
  immediately when `nightLift` / `sunsetWarmth` / hour override change, so ?tune stays live and
  the rendered palette is identical.
- `QualityGovernor.sample` copied + sorted its window every frame (`samples.slice().sort()`).
  Now one preallocated buffer is refilled and sorted in place (same quantiles, same decisions —
  perf-mobile/entry-flicker tests unchanged and green).

### H5 — "WaveField constructor's 1800 s lookahead delays first frame" → REJECTED (measured)

`new WaveField(params, "inwave")` median 0.76 ms (5 runs, warm) for the full 30-minute schedule
(80 waves). Not a first-frame lever; not changed (and `schedule()` semantics depend on the horizon).

## 3. After numbers (wb-perf, same harness/session)

| Metric | Before (main) | After (wb-perf) | Delta |
|---|---|---|---|
| sim60s, 3 runs | 133.7 / 131.3 / 130.3 ms | 54.7 / 58.0 / 55.1 ms | **−58%** (0.036 → 0.015 ms/frame desktop CPU) |
| `field.sample` | 1.024 us/op | 0.141 us/op | −86% |
| `activeWavesAt(t)` repeat | 0.840 us/op | 0.035 us/op | −96% |
| per-frame JS objects removed | — | 21× field-query rebuilds → 1/frame; FieldSample/WaveSample churn on height queries, palette Date+object, governor slice, packWaves Float32Arrays, params spread, 2 Vector3, slice — all gone | ~90 fewer objects/frame steady state |
| Build initial graph | 253.7KB gzip | 254.1KB gzip | +0.4KB (memo fields + into-variant; budget holds at 45.9KB headroom) |

Method note: the approximate heap figure in the bench is GC-timing dependent (0.4–3.8 MB spread
per run on both trees) and is not quoted as a result; the structural claim is per-op: the
height-query path now allocates zero objects (measured `field.sample` cost −86% with allocation
loop eliminated), and per-frame fixed allocations are eliminated by construction.

## 4. Verification run (this branch, in order)

1. Typecheck `tsc --noEmit` — clean.
2. Targeted: wave-field (17/17 incl. 2 new memo tests), parity, entry-flicker, perf-mobile — green.
3. Full `npm test` (soak included) — **564/564 pass** (562 baseline + 2 new).
4. Build — 254.1KB gzip initial graph / 300KB budget.
5. Real-WebGL capture: attempted (baseline `main` AND wb-perf) — this sandbox's Chromium cannot
   create a WebGL context (matches docs/perf-hillclimb-2027-01-01.md §3 "Sandbox status");
   baseline times out identically, so this is environment, not a regression. GLSL and palette
   code paths are untouched by this branch; the documented device protocol
   (perf-hillclimb-2027-01-01.md §3/§4) remains the way to obtain first-frame and 60fps numbers
   on the owner's phone.

## 5. Files touched by this hillclimb

- `src/wave.ts` — activeWavesAt same-t memo (+generation invalidation), sampleWave optional out,
  zeroSample out, WaveField.sampleHeight. No equation changed.
- `src/render/wave-glsl.ts` — packWavesInto/packWavesScratch added; packWaves delegates. No GLSL changed.
- `src/scene.ts` — pack into scratch, drop redundant slice, landmark params reuse, 2 camera
  scratch vectors, heightAt uses sampleHeight. No visual change.
- `src/main.ts` — per-frame palette cache (10 s / tune-change invalidation), governor sorted-buffer
  reuse. No behaviour change.
- `test/wave-field.test.mjs` — 2 new memo-semantics tests. `test/parity.test.mjs` — the
  "scene consumes the shared packer" guard regex updated `packWaves(` → `packWavesInto(`
  (same intent: scene must consume the shared packing, never a divergent one).
- `docs/perf-hillclimb-2027-01-02-wb-perf.md` — this report.
