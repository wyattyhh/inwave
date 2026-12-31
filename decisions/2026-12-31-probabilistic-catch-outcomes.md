# Probabilistic catch outcomes with readable result phases

Wyatt, 2026-12-31 (owner, refines the prone-hold control scheme catch).

## Decision
The catch is probabilistic, not a perfect binary window. The deterministic
window machinery (face / heading / speed gates, approach -> propulsion ->
takeoff phases) decides when a catch is *possible*; a smooth probability
curve samples the actual outcome at the trigger moment.

- `catchProbability()` in `src/catch-window.ts` blends wave quality base
  (closeout 0.12 .. exceptional 0.97), steepness, a smooth "moment" curve
  over the gate margins (face / speed / heading), and the takeoff line
  (shoulder bonus 0.3, peak penalty 0.25), clamped to [0.02, 0.97]. Perfect
  timing on a good wave ~90%+, marginal ~50%, a well-timed poor wave
  ~20-30%, a closeout a small chance. No hard zeros except the extreme
  early/late geometric cases.
- The outcome is sampled from that probability with a seeded RNG
  (`outcome:<waveId>:<ms>` via mulberry32), so replays are deterministic.
- Result phases are all visually readable and penalty-free:
  - **ride**: the successful pop-up (existing TAKEOFF -> RIDING).
  - **weak** (caught but gutless): a short pushy glide, no pop-up, decaying
    speed, then prone in place (`weakGlide`).
  - **slip** (10% `footSlipChance`, only at marginal timing, never at
    perfect timing): the pop-up rises part way and the feet slide back down
    (`slipTime` envelope).
  - **too-early**: the wave passes under; the chase eases off in place.
  - **too-late / wipeout**: a gentle pearl flip encounter, then prone
    recovery, no penalty.
- Tests can force outcomes with `setOutcomeOverride(fn | null)` so
  window-pin measurements stay deterministic regardless of the RNG.

## Consequences
- Naive-player targets keep holding (owner anchor: good waves >= 60% for a
  player who turns and drags forward): measured good 78%, exceptional 96%,
  average 31%, closeout 0% at the naive timing distribution.
- Forced-success window pins stay measurable because the deterministic
  gates define the "possible" envelope independently of the luck roll.
- State gains `outcome / outcomeTime / weakGlide / slipTime /
  outcomeWaveId`; the outcome overrides any pending catch latch until the
  wave is handled.
