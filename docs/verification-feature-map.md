# Verification feature map — inwave

Maintained proof map (adapted from pstack create-verification-skill, MIT).
Each feature: how a player reaches it, how the harness drives it, what observable
end state proves it works. Never weaken a journey to make it pass; record blockers
in Gotchas. New feature = new entry in the same slice.

Launch: `npm run dev` (or preview https://preview.inwave-d3e.pages.dev).
Doctor: page loads to calm sea + prone/sitting surfer, no console errors, first
frame <= 2s. Drive: `?tune` script test first (real-time, visible, panel
collapses), then player-view manual pass (landscape + portrait, noon + night).
Evidence: script assertions with numbers, player-view screenshots by Lucy only
(agents: max 1 final screenshot). Cleanup: none (static page); evidence kept
with the merge report.

## Review hooks + player-view capture tooling
- `?review` exposes `__inwave`, `__inwaveSetSteps` and `__inwaveSeated` on
  `globalThis`/`window`. Production builds reserve all `__inwave*` property
  names during minification (`scripts/build.mjs`, `reserveProps`), so the same
  hooks work against `dist/` as in dev (internal single-underscore `_` props
  stay mangled).
- One-shot real WebGL capture: build first, then run
  `node scripts/capture-player-view.mjs --file --synthetic --out /tmp/view.png --path "/?time=12&tune&review&steps=12" --width 390 --height 844 --dpr 1 --pose seated --capture-width 780 --capture-height 1688`.
  `--pose seated|standing` drives the real full-loop script via `?tune`;
  `--dump-state` prints the frozen `__inwave` / `__inwaveSeated` JSON. Use
  `--url` for a preview URL, or omit `--file` to serve local `dist/`.
- Wave clock/fade truth (`test/wave-fade-clock.test.mjs`): `?review`, `?tune`
  script runs and `?still` advance wave time from the simulation clock, so
  `waveFade` is 1 from the first frame (`__inwave.waveFade` and
  `window.__inwaveWaveFade` report it). Normal play keeps the calm first frame
  and fades the wave field in over ~0.8 s. The capture script waits for
  `waveFade >= 0.99` on the default/prone path and refuses a frozen capture
  below 0.99 unless `--allow-faded` is passed; on slow software WebGL use
  `?still&t=...`, `?review`, or `--synthetic`.

## Sit / wait / read waves
- Player: opens page, sits on board facing sea, watches sets arrive.
- Drive: script idle phase + player view noon/night.
- Proof: sitting body/legs visible, no clipping/vanishing; distant wave readable
  by glitter/shape before it arrives; landmarks present day and night.
- Gotchas: sitting body disappearing was the known open FAIL; fixed on
  branch `fix/mobile-body-rig` (see the body-rig entry below), pending
  Wyatt's phone playtest.

## First-person body rig (seated / standing / prone arms)
- Player: pulls down to sit (hands on the real rails, knees up, feet on deck
  below the knees); catches and pops up to stand (torso, shoulders, arms,
  thighs, shins and deck feet all present and continuous); lies prone
  (forearms enter from the bottom, elbows inside the frame).
- Drive: `node --test test/seated-body-frustum.test.mjs`
  (13/13 with `test/arms.test.mjs`); geometry is read from the pure module
  `src/body-pose.ts` and projected through the same board pitch frame the
  scene uses (`seatCameraPitch` / `boardFramePoint` / `boardFrameLook`).
- Proof (measured, 2026-01-02, branch `fix/mobile-body-rig`):
  - Seated camera shares the board pitch frame; feet project below the knees
    with >= 0.015 NDC gap at all board pitches [-0.25, 0, 0.058, 0.25, 0.518]
    in both viewports (landscape foot -0.36 vs knee -0.28; portrait -0.27 vs
    -0.21 at pitch 0).
  - Seated widen is a normal 10 deg (94 portrait / 78 landscape, down from
    the old 96 portrait special case); torso top 0.610, shoulders
    (+/-0.142, 0.502, 0.045) on the torso capsule surface; wrist x = 0.275
    (real rail) above deck 0.031 in both orientations; wrist NDC outside the
    knee by 0.113 (portrait) / 0.032 (landscape); all 790 skinned arm
    vertices in frame, 0 vertices crossing the centreline.
  - Standing skeleton complete: hip y 0.579, torso 0.489..0.951, shoulders
    (+/-0.154, 0.829, 0.003), eye (1.02, 0.16), knees y 0.512 / 0.289 below
    the hip, ankles 0.184, feet z -0.42 / -0.02 with sole-deck 4 mm, exact
    thigh/shin 0.34 m shared with the seated rig; standing arm roots bound to
    the torso surface, wrist 0.29/0.48/-0.07 (0.381 above deck), 0 centreline
    crossings; `torsoOpacity = max(bodySit, popUpS)` and `armsOpacity = 1`
    so nothing vanishes at pop-up completion; one shared foot mesh family
    replaces the old crossfading deck/water feet.
  - Prone portrait: narrow-screen elbow pole + shoulder inset keeps the elbow
    at NDC x 0.33, wrist 0.68, mesh x 0.16..0.83 (y -1.08..-0.40): elbow,
    forearm and hand inside the frame, upper arm root entering from the
    bottom edge.
- Gotchas: whole-body mesh projection probe only (headless Chromium here has
  no WebGL context, see STATE.md), so final visual judgment is Wyatt's phone
  playtest on the preview. The standing torso reads in the lower frame from
  the existing 1.02 m ride eye; hands at hip level sit below the bottom edge
  in landscape at the neutral ride pitch (visible when looking down / in
  portrait).

## Board identity (7'8" funboard deck, owner report "beige slab")
- Player: opens prone facing the sea; the board filling the lower frame is a
  recognisable minimal fibreglass funboard - warm ivory deck, deep-teal resin
  rail bands (~12 cm/side) with a cream pinstripe, wide maple centre stringer
  (~13 mm), deep-navy nose block, teal chevron, subtle traction pad and cream
  logo panel with the owner's `/logo.webp` mark unmodified in the near visible
  zone (z -0.62..-0.51). Reads day and night in landscape + portrait.
- Drive: `node --test test/board-identity.test.mjs` (launch `npm run dev`,
  `?tune` -> "Sea & view" -> "Deck daylight exposure" /
  "Deck night dimming"). Pure module `src/board-deck.ts` owns palette, layout,
  outline path, region classifier, tone model and prone projection; `scene.ts`
  paints the texture from the same descriptor and reads the live Params keys.
- Proof (measured, 2027-01-02, branch `visual/board-identity`; prone idle view
  eye 0.45 m, FOV 68+3.5 / 84+3.5*1.15, board heave 0.06, pitch 0, 2 px
  screen-grid rasterisation through the deck UVs):
  - Visible deck coverage: landscape 8.70% (bar >= 8%), portrait 33.69%
    (bar >= 30%); at a 0.035 rad nose-up pitch 9.68% / 35.54% still clear.
  - Large colour regions (>= 20% of visible deck): landscape rail 35.5%,
    panel 36.8% (base 17.6%); portrait rail 22.6%, panel 24.9%, base 43.3%.
    Day rail vs panel contrast 7.25:1 (bar >= 2.5:1); night 2.16:1
    (bar >= 1.8:1). Other cues: rail pinstripe 1.9-2.1%, stringer 0.9-2.0%,
    chevron 1.7-2.5%, traction pad 3.0-4.6%, nose block 0.3%.
  - Logo projected bbox: landscape 227.8 x 35.8 px at x 308..536, y 342..378
    (bar >= 220 x 32; old flat deck 148.8 x 21.2 at y 286..307);
    portrait 367.3 x 57.7 px at x 11..379, y 659..716 (bar >= 280 x 42; old
    240.0 x 34.1 at y 568..602). Native 4:1 art drawn at 380 x 95 px on a
    404 x 128 px cream panel with teal border.
  - Tone: noon peak linear 0.594 for the deck region colours, 0.669 even for
    a white logo highlight (< 0.85 bar, no channel clip); old `#eee0c2` slab
    removed. Deck base `#e9e4d4` HSV hue 45.7 deg / sat 0.090 vs rider skin
    `#c98f6c` hue 22.6 deg / sat 0.463 (hue delta >= 10 deg, sat delta >= 0.15).
  - Night: defaults `boardNightDim` 0.80 -> 0.66, `boardDayExposure` 0.76,
    `BOARD_TONE.emissiveNight` 0.002/0.003/0.005 -> 0.012/0.016/0.022.
    Panel night output ~sRGB (91,91,88), linear luminance 0.103; rail ~(31,41,49),
    luminance 0.021; contrast 2.16:1 (>= 1.8 bar).
  - Before (flat deck): single beige region (no >= 20% contrasting pair at
    all), 6 px stringer (< 10 mm), no rail bands/chevron/pad in view, small
    far logo; `test/board-identity.test.mjs` fails on that deck (missing
    descriptor / source-sync assertions on old `#eee0c2`, drawImage rect,
    region contrast and logo size) and passes after (7/7).
- Gotchas: pure projection/raster proof, no headless WebGL screenshot loop
  (see STATE.md); final visual judgment stays with Lucy's single preview check
  / Wyatt's phone playtest. Geometry, rocker, rail shape, body/arms/camera rig,
  wave/riding shaders and `src/time-color.ts` are untouched.

## Turn + chase
- Player: drag down to turn toward shore, paddle chase, look back at wave.
- Drive: script chase phase (real-time visible, no step skipping).
- Proof: turn graceful (inertia, no snap), look-back does not break chase,
  board heading/catch angle within caps.
- Gotchas: swipe-down semantics change by state; assert per state.

## Chase gestures (intuitive controls, AGENTS.md `cf9abd6`)
- Player: pull down to sit up; keep pulling (0.8 s) for the automatic
  turn-around; the opposite arm waves during the turn and the surfer lies
  back down prone at the end; swipe up from prone (facing shore) to sprint
  the chase; left/right while locked in looks back with the head only; pull
  down while locked in abandons the wave and turns back to the sea.
- Drive: `test/chase-controls.test.mjs` drives the pure gesture machine
  (`src/gesture-machine.ts`) and the whole `stepSurfer` pipeline; the wave
  arm is checked in `test/arms.test.mjs`.
- Proof (measured): the pull-down sits the surfer up on the input frame
  (pose.sit = 1 on frame 1, board yaw unchanged); the turn commits exactly
  at the 0.8 s threshold (48 seated frames at 60 fps, hold reaches 0.800 s
  before the commit) and runs as one continuous rotation (the heading only
  ever increases, every frame step is inside `turnRate * dt`, the rate stays
  under the 1.4 rad/s cap, the whole turn takes 2-6 s); the wave runs on the
  arm OPPOSITE the turn (shore turn = right turn -> LEFT arm, turn back to
  the sea = left turn -> RIGHT arm) and settles when the surfer auto-lies
  prone; releasing the pull before the threshold cancels the turn (the
  surfer stays sitting facing the sea); a locked-in left/right swipe leaves
  the board yaw bit-identical (max diff < 1e-9 rad over 120 frames) and the
  body on the board line while the head glances back over the shoulder.
- Gotchas: the consumed gesture never re-triggers (the pointer must leave the
  down sector first); the pop-up owns a down drag (it is camera-only there);
  the +/-PI branch cut decides the turn direction, so the wave arm is derived
  from the same signed rotation and always matches the physical motion.


## Catch + pop-up
- Player: paddles, wave lifts board, pop-up to half-squat.
- Drive: script catch/pop-up phase; catch-balance simulation for rates.
- Proof: pop-up continuous, no teleport; naive-player catch anchors approx
  good 78% / exceptional 96% / average 31% / closeout 0% (simulation, method
  stated); probabilistic, never guaranteed, never impossible on a good wave.
  Standing body complete (torso/arms/legs/feet) through the pop-up - see the
  body-rig entry above.
- Gotchas: rendered wave and gameplay wave are the same equation; no faking.

## Ride: free camera + sustained-look turn + kick-out (Wyatt 2027-01-01)
- Player: half-squat ride; lower ~1/3 of screen = board + legs/feet, wave arm
  on the right (right-hander), horizon upper, whitewater behind/left edge.
  Drag any direction to look around and hold the offset; hold left/right to turn;
  over-turn to leave the wave.
- Drive: script ride phase with input assertions; p05-p07 tests
  (test/p05-sustained-look-turn.test.mjs, test/p06-overturn-kickout.test.mjs,
  test/p07-swipe-down-ride.test.mjs) drive the full stepSurfer pipeline on a
  deterministic long wave.
- Proof: brief look does not turn; sustained look past threshold starts gentle
  carve; centre stops turn and auto trim resumes; below exit angle never lies
  down; crossing + centre/release inside the grace cancels exit; sustained
  over-turn completes kick-out; swipe-down while riding never lies down or
  sits up. Measured numbers (p05/p06, reported 2027-01-01):
  - camera-only hold: a ~37 deg lateral look (dx 90 px @ 320 px viewport,
    steer 0.72) held 0.3 s moves the carve command exactly 0 rad; onset is
    steerLookOnly 0.6 s (probe: 0.58 s).
  - gentle carve: command slews at steerSlew 2.2 rad/s (0.037 rad/frame max
    measured), heading rate peaks ~1.1-1.26 rad/s (cap turnRate 1.4), board
    follows body (boardYawLag 0.55 s); re-centring slews the command back to
    < 0.05 rad within 1.1 s and the heading settles to < 0.2 rad/s.
  - kick-out band: exit angle 2.0 rad = 114.6 deg (owner band 110-130);
    nose at confirmation ~2.26 rad = 129.5 deg; grace kickoutGrace 0.5 s;
    saturated hold crosses at ~3.0 s and confirms ~0.5 s later; re-centring
    0.25 s past the exit angle cancels (overTime resets, ride continues);
    ends prone behind the crest (kickoutBehind 1.4 m) for manual paddling.
- Gotchas: framing must hold in portrait too; whitewater must not fill screen.
  On real fast field waves (peelSpeed ~2 m/s) a saturated over-turn takes
  ~3 s to cross the exit angle and a rider stalling on the over-turned rail
  can be caught gently by whitewater (designed end, whitewater catch) just
  before the nose crosses — the kick-out still works, but the interplay is
  wave-timing dependent (observed in the p09 probe; layer test uses a clean
  deterministic wave).

## Swipe-down during ride (camera-only + exit consumption)
- Player: while standing on the wave, swipe down to look at the deck/feet.
- Drive: test/p07-swipe-down-ride.test.mjs (fresh swipes x4, 1.5 s hold,
  held through wave-done exit, held through kick-out exit).
- Proof: RIDING persists; popUp >= 0.95, sit/pivot = 0; ride line stays
  shore with trim 0 and targetYaw on the auto line; gaze pitch >= 0.65 rad
  (deck view) and eases back on release; a swipe held at any gentle exit is
  consumed (turnDisconnected) so the prone rider never sits up after.
- Gotchas: pop-up decays over ~2.2 s after the hand-over — prone assertions
  need a settle window.

## Wave continuity along the ridden trajectory (Wyatt 2027-01-01)
- Player: rides a wave to its end; the wall never vanishes under them and
  the closeout whitewater keeps rolling past.
- Drive: test/p08-wave-continuity-ride.test.mjs (real seeded WaveField,
  scripted production journey on good + exceptional waves) plus the field
  level tests in test/wave-continuity.test.mjs.
- Proof: same rideWave id for every riding frame (no swap), field membership
  contiguous (no cull), face+foam at the rider > 0.02 every frame, foam jump
  <= 0.02; height continuity under the rider: per-frame step <= 3% of local
  height, second difference <= 0.01 m/frame^2 and mid-frame deviation
  <= 0.005 m (measured 0.0612 m/frame smooth face gradient on the 1.301 m
  opening exceptional wave: curvature 0.0010, mid deviation 0.0001; the old
  0.05 m absolute bound was a slope proxy calibrated on the 0.364 m wave of
  the pre-Route1 schedule); after the
  gentle end the closeout whitewater behind the travelling break front keeps
  running shoreward >= 5 board lengths (2.34 m/board) with gradual decay
  (late-half foam <= early-half + 0.02) and no single-frame foam jump > 0.02.
- Gotchas: the foam AT the rider's exit x may already be spent (decay began
  when the front passed that point earlier) — continuity is measured behind
  the moving front, not at a stale point.

## Opening wave: one perfect fixture wave, then realistic rhythm (Wyatt 2027-01-01/02)
- Player: opens the page and lies prone in the lineup. A standing, breaking
  wave is already in the forward view, and a wave the rider can read arrives
  within seconds - not after a minute of empty water. After that one fixed
  perfect wave, waves arrive at the realistic rhythm (12-18 s in-set gaps,
  30-55 s lulls between sets).
- Drive: `?t=6&still&time=12` freezes the wave clock for a deterministic
  player-view still; `node scripts/opening-wave-probe.mjs --seeds 4` prints
  the numbers per seed; `test/opening-wave.test.mjs` asserts presence/rhythm
  against the CPU wave equation (the same equation the renderer reads);
  `test/wave-field.test.mjs` audits the 20-minute cadence; `scripts/ride-duration-probe.mjs`
  measures ride duration on the realistic schedule.
- Proof (measured on branch `fix/opening-perfect-then-realistic`, base
  `8bacc8e`, 4 seeds):
  - time to first **readable** wave (standing crest >= 0.8 m + breaking
    structure >= 0.05 foam + inside the spawn frustum + shape resolves
    within 45 m): **4.52 s**, identical on every seed (bar: <= 8 s; was
    9.57 s before the readability fix).
  - time to the first wave **visible** in the frame (standing + breaking
    within 120 m, well inside the 150 m horizon fog): **0.00 s** - the
    opening wave is already breaking in view when the page opens.
  - opening fixture: **one** exceptional wave, arrival **15 s**, identical on
    every seed (no lull in front of it; `firstSetSize = 1`, no RNG draws).
    If `?tune` raises `firstSetSize`, the extra waves are still fixed and
    deterministic.
  - inter-set lull 30-55 s (measured 30.07-54.95 s over 8 seeds x 20 min),
    in-set gap 12-18 s (measured 12.00-18.00 s), **no caps**: a tuned wide
    lull (30-90 s) is honoured (`test/opening-wave.test.mjs`). Longest
    arrival gap over the whole 30-minute schedule: 53.70-54.96 s.
  - rhythm: **2.55-2.80 waves/min per seed, mean 2.66** over 8 seeds x
    20 min (was 4.5-4.7; theoretical 2.74 = 60*4/(3*15+42.5)); pooled
    good-wave share stays within the configured 35 % (0.07 tolerance at
    ~426 random waves).
  - every wave's head breaks inside the player's forward cone (peak anchor
    clamped to the frustum half-width at the wave's break distance; opening
    head break angle 21.86 deg vs 35.75 deg half-angle).
  - worst saddle on a wave's crest line 1.83-2.20 % over the whole schedule
    - asserted, not assumed.
- Gotchas: the spawn-view constants in `src/opening.ts` mirror the prone
  framing in `src/scene.ts`; the test re-derives them from the scene source
  so the two cannot drift. "Readable" and "visible" are two different
  measures - do not swap them when quoting the number. The opening fixture
  is `setIndex 0` and must be excluded from randomized set statistics;
  `wavesAt(40)` no longer covers a whole set under the 30-55 s lull, so
  tests that need a good wave scan `field.schedule()` instead.

## Paddle back (manual only)
- Player: after ride/kick-out, prone paddling back out manually.
- Drive: script paddle-back phase; test/p09-manual-paddle-back.test.mjs
  (kick-out, wave-done, weak-glide ends + fresh idle LINEUP).
- Proof: no automatic paddle-back anywhere; the ride momentum glides out and
  decays exponentially to a stop (probe: 4.07 -> 0.42 m/s over 4.5 s), the
  heading never turns back (<= 0.2 rad over a 10-14 s idle), once stopped
  (speed < 0.1 m/s) the position freezes (drift <= 0.3 m), rider prone; idle
  LINEUP holds x/z/yaw exactly (0 drift over 20 s); player paddle strokes
  are the only way to move (>= 1.0 m per 3 s of strokes).
- Gotchas: any auto-return is a FAIL, however convenient.

## Time of day / night
- Player: browser clock sets scene; night is deep indigo/navy water under
  moonlight + stars, brightness floor kept.
- Drive: `?time=` overrides (noon / sunset / night) + player view;
  `test/time-color-curve.test.mjs` samples the 24h curve; `?tune` nightLift
  live check in `test/m45-finish.test.mjs`.
- Proof (2027-01-02 night sea/moonlight slice, branch
  `visual/night-sea-moonlight`): night (h=1) palette is blue-dominant and
  saturated, not cyan-grey: seaDeep linear (0.017,0.050,0.146) L=0.050,
  seaShallow (0.037,0.123,0.339) L=0.120, faceDark (0.010,0.034,0.100)
  L=0.034, foam (0.320,0.420,0.530) L=0.407 max channel 0.53, skyHorizon
  (0.030,0.075,0.170); asserted B >= 1.8 G, G > R, saturation >= 0.70 for
  seaDeep/seaShallow/faceDark/skyHorizon. Shader night tones from the
  existing palette multipliers: deep water ~sRGB (4,24,65), shallow/lit
  crest ~(14,52,118) before the moon path; the old flat
  (0.030,0.048,0.070) additive wash is replaced by a subtle blue-biased
  lift (0.003,0.008,0.024). Readability floors (seaDeep >= 0.05,
  seaShallow >= 0.12, faceDark >= 0.03, foam >= 0.30), foam ceiling and
  nightLift liveness all pass; 24h 6-minute sampling max component step
  0.066 (limit 0.10), max luminance step 0.042 (limit 0.05), dusk-to-night
  horizon decay unchanged (red <= 0.06, lum <= 0.04 per 6 min). Noon and
  dusk anchor values are untouched; splash CSS night skyTop expectation
  updated to #162b4a (`test/entry-flicker.test.mjs`).
- Gotchas: badge ghosting / corner wordmark legibility known open FAILs;
  `test/seated-body-frustum.test.mjs` 2 failures are pre-existing on base
  `e603a63` (body lane owned by another session, not this slice).

## Sea reflection & waterline foam (no twin streaks, calm = contact line only)
- Player: opens to calm flat water (no white foam ring around board); after
  pop-up, no parallel reflection streaks run to the horizon; at night a
  single moon reflection column extends from the moon azimuth and breaks
  into drifting glints; speed spray / foam wake still streams behind the tail
  and a catch burst expands on pop-up.
- Drive: `test/sea-reflection-foam.test.mjs` (shader-parameter evaluation of the
  actual display GLSL helpers in `src/render/wave-glsl.ts` + source assertions
  on `src/scene.ts`), plus `?time=` player view (noon / sunset / night).
- Proof: every normal/path-splitting streak term (`sunPath`, `tightSpec`,
  `sheenN`, `sunsetPath`, `sunsetBroad`, `moonSpec`, `fresnel`, `geoSlope`) is
  absent from `seaFragment`; the single `iwNaturalGlitter` field takes no
  normal/faceBlend/sun-path input (max 0.187, ~3.3% sparse lit samples;
  dimmed to 55% at full night so it does not dilute the moon path);
  `iwSkyReflectionWeight` depends only on distance (0.018..0.066).
  Moon path (`iwMoonPathWeight`, 2027-01-02): one column from world xz +
  camera xz + `uSunDir.xz` (moon horizontal direction) only - signature/body
  contain no `faceBlend`, `nGeo`, `geoSlope`, `fresnel`, `sheen`, `sunPath`
  or `reflect(` and no `faceBlend` line mentions moon/reflection/glint.
  Measured: out-of-column max weight 0; on-column max 0.850 (capped), mean
  0.365, 53.8% bright (>0.25), 33.2% dark (<0.08) gaps; cross-sections show
  one contiguous envelope (angular half-width < 0.16 rad) with zero weight
  1.5 m outside either edge (no second rail); path centroid tracks a rotated
  moon azimuth within 0.02; fixed-point twinkle swing > 0.15; day
  (`nightAmt=0`), zero strength, near-camera board zone (<2.2 m) and far
  horizon (>240 m) all return exactly 0.
  `iwWaterlineEnergy(0,0,0)=0` -> calm waterline foam <= 0.05 (mean < 0.02),
  riding waterline foam > 0.4 (mean > 0.6); `boardRideFoam` = 0 when calm and
  > 0.05 with speed/burst.
- Gotchas: hand waterline contact foam is a separate effect and stays visible
  when arms rest on the rails; it is not the board foam ring.

## Performance / mobile
- Player: opens on mid-range phone, portrait, touch drag only.
- Drive: build size check + perf harness; real-device check when available.
- Proof: gzip <= 300KB, first frame <= 2s, 60fps target, quality governor does
  not oscillate, no page scroll / accidental gestures, backgrounding does not
  jump time.
- Gotchas: real-device 60fps not yet verified (gap queue); numbers need method — the repeatable
  method + pass criteria now live in docs/perf-hillclimb-2027-01-01.md §3/§4 (first-frame marks,
  4-run device matrix, what one sample is).