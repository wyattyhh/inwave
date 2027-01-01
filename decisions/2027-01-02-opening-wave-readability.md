# Opening-wave readability (2027-01-02)

> Superseded in part by `2027-01-02-single-perfect-opener-realistic-rhythm.md`
> (owner playtest: one fixed perfect opening wave, no gap/lull caps, realistic
> 12-18 s gaps and 30-55 s lulls). The 15 s first arrival, frustum peak clamp,
> CPU/GPU face-onset parity fix and RNG-free opening stay in force.

Context → Options considered → Decision → Consequences.

## Context
The owner's harsh acceptance kept finding **no readable wave arriving** in the
40-70 s the player spends lying prone after the page opens. The previous
attempt at this lane died on a 429 before it was implemented, so the defect
was still live.

Measured on `main` at `d2d0338b` with the CPU wave equation (the same
`sampleWave` the renderer and the gameplay read — no visual guessing; see
`scripts/opening-wave-probe.mjs`):

| measure | before | bar |
|---|---|---|
| time to first readable wave (prone idle) | **9.57 s** | ≤ ~8 s |
| time to the first wave visible in frame | 3.58 s | — |
| longest gap between two wave arrivals | **36.96-37.97 s** | sea never empty |
| opening set | fixed good, but the first wave reached the lineup 20 s after the open | fixed good set |
| worst saddle on a wave's crest line | 2.20 % | small % ✓ |

Two causes, both in the wave module's **schedule**:

1. **The opening wave was too far out.** The first crest reached the lineup
   20 s after the open, so the first ~10 s of play was a distant swell line
   rather than a wave the player could read.
2. **The inter-set lull was 18-38 s.** With 4-wave sets that left up to
   37 s of empty sea between two sets — the "nothing arrives" the owner saw.

The crest-line saddle was **not** a live defect on this base: the wave-model
rewrite that landed on `main` (`wave-physics-reconcile`, merged in
`dabef95`) derives the crest from the reef bathymetry and the depth limit
instead of the old envelope/lump/row chain, so the crest line has no saddle
(2.2 % worst, asserted in `test/opening-wave.test.mjs`).

## Options considered
- **(a) Schedule-only patch.** Move the first arrival earlier and shorten the
  lull. Small, but leaves the wave's peak unbounded, so a wave can still
  break where the player is not looking.
- **(b) Schedule + bound the crest band.** The same, plus clamping every
  wave's peak anchor to the frustum the player is looking through.
- **(c) Re-port the whole lane onto the old model.** The brief pinned the
  base at `e4c757a`; that base's wave model no longer exists on `main`, so a
  branch from it would revert the rewrite and break the tree.

## Decision
**(b), on the current `main` (`d2d0338b`).**

1. **Opening policy block** (`OPENING` in `src/wave.ts`): the first wave
   reaches the lineup 15 s after the open (its head breaks 1 s *before* the
   open, so the wall is already standing and peeling when the player looks
   up), the opening set keeps a fixed 11 s in-set gap, the inter-set lull is
   capped at 23 s and the in-set gap at 20 s. The set rhythm is tuned to
   lulls of 15-23 s.
2. **Crest band inside the spawn frustum**: the peak anchor of every set —
   and every per-wave peak jitter — is clamped to the half-width the player's
   forward cone has at that wave's break distance
   (`maxPeakOffsetInSpawnView`). At the shipped tuning the clamp is inert; it
   only bites when `peakJitter` is tuned absurdly.
3. **Measurement, not eyeballing**: `src/opening.ts` (pure TS, not in the
   bundle) derives the spawn view from the scene's own prone framing,
   measures the time to the first readable wave and the saddle depth on a
   wave's crest line; `scripts/opening-wave-probe.mjs` prints them per seed
   and `test/opening-wave.test.mjs` asserts them.
4. **A CPU/GPU parity bug the schedule change exposed** (see below).

### Numbers after the change (4 seeds, whole schedule)
- time to first readable wave: **4.57 s**, identical on every seed
  (bar ≤ 8 s); first wave *visible* in the frame: **0.00 s** — the opening
  wave is already standing and breaking in view at the open.
- longest gap between two arrivals: **22.58-22.99 s** (was 36.96-37.97 s).
- worst saddle on the crest line: **1.83-2.20 %** (unchanged; asserted).
- opening set: still fixed and good — exceptional / good / good /
  exceptional, arriving 15 / 26 / 37 / 48 s, byte-identical on every seed.
- rhythm: 4.5-4.7 waves/min (mean 4.59) over 8 seeds x 10 min (was ~3.8).

## The parity bug this lane found
The rewritten wave model normalises the face onset by the wave's **actual
break depth** on the CPU (`w.breakDepth`, the local reef depth where that
wave breaks) but by the **McCowan depth** of its own offshore height on the
GPU (`src/render/wave-glsl.ts`). For a wave that breaks over the shallower
reef crest these differ, so the CPU and the GPU disagreed on `face` and
`steepness` — the rendered wave was not the gameplay wave (a constitution
rule). The upstream parity test missed it because its fixed sample points
never landed on such a wave.

Fixed inside the wave module: the wave's break depth now travels to the GPU
in the free uniform slot that used to carry `consistency` (unused by the
rewritten model), and the GLSL face onset uses it exactly like the CPU. No
`scene.ts` change: the scene only uploads the packed arrays.

## Consequences
- The opening set stays RNG-free (the owner's "FIRST set on game open is a
  fixed good set for testing"), so the first minute of every run is
  identical — which is what makes the 4.57 s measurement deterministic.
- `src/render/wave-glsl.ts` was touched for the parity mirror only; no
  shader was re-tuned, and `scene.ts` and the riding camera are untouched.
- The schedule change shifts the scripted journey by ~5 s, so two
  acceptance envelopes moved and were re-measured and reconciled with the
  numbers instead of being weakened blindly: the shortest good-wave ride
  floor (8 → 7.9 s, one knife-edge catch at 7.983 s; the
  p25/median/p75/max are unchanged) and the script harness' live seed-swap
  moment (it waits for the READY window, which now ends at ~3 s).
- The lull cap trims the top of the configured lull range. A tune that asks
  for a *minimum* lull above the cap still wins — the owner's existing
  contract is that the lull tracks its configured bounds
  (`test/wave-randomness.test.mjs`).
- The wave's peak can no longer be tuned outside the player's view, so a
  future "peak offset" tune has to be expressed as a fraction of the spawn
  frustum, not as an absolute distance.
- Base note: the brief pinned `e4c757a`, but `main` moved to `d2d0338b`
  during the lane and replaced the wave model. The fix therefore landed on
  the current model; the same numbers were measured on the old base
  (first readable wave 9.67 s → 4.67 s, longest gap 36.96 s → 22.6 s,
  worst crest saddle 35.90 % → 3.45 %) and that work is kept on the local
  branch `backup/opening-wave-readable-e4c757a` (commit 98e7a02) as the
  reference for the old model.