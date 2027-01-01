# One fixed perfect opening wave, then realistic rhythm (2027-01-02)

Context → Options considered → Decision → Consequences.

Supersedes in part `2027-01-02-opening-wave-readability.md`: the lull/gap
caps and the four-wave opening set are removed. Everything else from that
decision (15 s first arrival, frustum peak clamp, CPU/GPU face-onset parity
fix, opening wave RNG-free) stands.

## Context
The owner played the opening-wave readability preview and made two calls in
one playtest:

1. "I only need one perfect wave at the open (like test code); after that go
   realistic."
2. The old wave spacing read fake: in-set gaps of 8-14 s are shorter than
   the swell period. He wants `12-18 s` in-set gaps and `30-55 s` lulls
   between sets, with no hidden caps trimming the configured bounds.

Those two directions conflicted on the previous main: the readability lane
had capped the lull at 23 s and the gap at 20 s so a wave was always within
~23 s, and shipped a four-wave fixed opening set.

## Options considered
- **(a) Keep the opening 4-wave set, only widen the rhythm.** Fails the
  owner's explicit "just one perfect wave, like test code".
- **(b) Keep the 23 s lull cap and treat 30-55 s as a tune value.** Fails
  the owner's realistic-rhythm request: the sea would go empty for 23 s max,
  not the real 30-55 s; the `?tune` bounds would keep being silently trimmed.
- **(c) Single perfect opening wave fixture + realistic configured rhythm
  with no caps.** Matches both calls. The first readable wave and the whole
  opening moment stay deterministic (the fixture consumes no randomness);
  every later set draws its gap/lull straight inside the configured bounds.

## Decision
**(c).**

1. **Opening fixture**: `DEFAULT_PARAMS.firstSetSize = 1`,
   `firstSetEnergy = 0.85`. The opening wave is `FIRST_SET_QUALITY[0] =
   "exceptional"` with the fixed `FIRST_SET_FRACTIONS`, arriving at
   `OPENING.firstArrival = 15 s` with no lull in front of it. Because
   `setHump(0, 1) = 1` it is a single full-peak wave (taller and cleaner
   than the old four-wave first set). If `?tune` raises `firstSetSize`, the
   extra waves stay deterministic with a fixed mid-gap and cycle the old
   quality pattern.
2. **Realistic rhythm defaults**: `waveGapMin/Max = 12/18`,
   `lullMin/Max = 30/55`. `OPENING.lullCap`, `OPENING.gapCap`,
   `OPENING.firstGap` and `clampedRange` are deleted; gaps and lulls are
   drawn with `range(rng, min, max)` directly, so tuned bounds are always
   honoured.
3. **No physics/geometry change**: the wave entity, its height/shape model,
   whitewater, riding exits and the renderer are untouched. Only the
   schedule rhythm and the opening fixture changed.

### Numbers after the change (CPU wave equation, `opening-wave-probe --seeds 4`)
- first readable wave: **4.52 s** on every seed (was 4.57 s; bar <= 8 s);
  first wave visible in frame **0.00 s**.
- opening set: **1 wave, exceptional, arrival 15 s**, identical on every
  seed; head break angle 21.86 deg inside the 35.75 deg spawn half-angle.
- longest arrival gap: **53.70-54.96 s** over the whole 30-minute schedule
  (realistic 30-55 s lull; was 22.58-22.99 s under the 23 s cap).
- in-set gaps 12.00-18.00 s, lulls 30.07-54.95 s measured over 8 seeds x
  20 min; rhythm **2.55-2.80 waves/min per seed, mean 2.66** (was 4.5-4.7;
  theoretical 2.74 = 60*4/(3*15+42.5)).
- worst crest saddle 1.83-2.20 % (unchanged, asserted).
- ride duration probe (8 seeds x 480 s, n=60 good/exceptional rides):
  p25 9.954 / median 10.758 / p75 11.679 / max 17.733 / mean 10.933 s;
  exits are only `wave-done` (17) and `whitewater-end` (43), zero
  lost-face/off-shoulder/cutback-exit. Five rides are under 8 s: three
  `whitewater-end` at 7.57-7.60 s on 0.17-0.19 m waves with spent foam, and
  two `wave-done` at 5.92/6.32 s on 0.54/0.58 m waves whose remaining life
  after the catch was only 5.89/6.29 s (ended at `closeEnd`).

## Consequences
- The probe/test sample changed shape as well as timing: the old
  `wavesAt(40)` window was dominated by the four-wave fixed opening set;
  tests now scan the buffered schedule / a 480 s probe horizon so the
  realistic rhythm still yields a representative sample (~60 good rides over
  8 seeds). The ride-duration floor is enforced per exit mechanism
  (`wave-done` must use the wave's remaining life; other exits >= 7.5 s and
  sub-8 s exits require spent-foam evidence on a < 0.6 m wave) instead of a
  single blanket threshold that tiny Rayleigh waves cannot satisfy.
- Stats tests exclude the fixed `setIndex 0` fixture; the pooled quality
  audit window moved from 10 to 20 minutes so ~426 waves remain at the same
  statistical strength.
- The longest empty-sea spell is now ~55 s by design; the first wave still
  reads at 4.5 s because the opening fixture is unchanged in timing.
- Anti-regression: `test/opening-wave.test.mjs` pins the shipped rhythm
  constants and both bounds on every seed, and checks a wide tuned lull
  (30-90 s) is honoured; `test/wave-randomness.test.mjs` keeps the lull/gap
  bounds contract; `test/wave-field.test.mjs` asserts the measured cadence.
