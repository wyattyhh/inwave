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

## Sit / wait / read waves
- Player: opens page, sits on board facing sea, watches sets arrive.
- Drive: script idle phase + player view noon/night.
- Proof: sitting body/legs visible, no clipping/vanishing; distant wave readable
  by glitter/shape before it arrives; landmarks present day and night.
- Gotchas: sitting body disappearing is a known open FAIL (gap queue).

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

## Opening wave: first readable wave (Wyatt 2027-01-02)
- Player: opens the page and lies prone in the lineup. A standing, breaking
  wave must already be in the forward view, and a wave the rider can read
  must arrive within seconds - not after a minute of empty water.
- Drive: `?t=6&still&time=12` freezes the wave clock for a deterministic
  player-view still; `node scripts/opening-wave-probe.mjs --seeds 4` prints
  the numbers per seed; `test/opening-wave.test.mjs` asserts them against
  the CPU wave equation (the same equation the renderer reads).
- Proof (measured on branch `fix/opening-wave-readable`, base `d2d0338b`,
  4 seeds):
  - time to first **readable** wave (standing crest >= 0.8 m + breaking
    structure >= 0.05 foam + inside the spawn frustum + shape resolves
    within 45 m): **4.57 s**, identical on every seed (bar: <= 8 s; it was
    9.57 s before the fix).
  - time to the first wave **visible** in the frame (standing + breaking
    within 120 m, well inside the 150 m horizon fog): **0.00 s** - the
    opening wave is already breaking in view when the page opens.
  - opening set is fixed and good: exceptional / good / good / exceptional,
    arriving 15 / 26 / 37 / 48 s, byte-identical on every seed.
  - longest gap between two arrivals 22.58-22.99 s (lull cap 23 s; it was
    36.96-37.97 s before the fix); the in-set gap never exceeds 20 s.
  - every wave's head breaks inside the player's forward cone (peak anchor
    clamped to the frustum half-width at the wave's break distance).
  - worst saddle on a wave's crest line 1.83-2.20 % over the whole schedule
    (4 seeds x 60 waves x 5 phases) - asserted, not assumed.
- Gotchas: the spawn-view constants in `src/opening.ts` mirror the prone
  framing in `src/scene.ts`; the test re-derives them from the scene source
  so the two cannot drift. "Readable" and "visible" are two different
  measures - do not swap them when quoting the number.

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

## Camera/arm decoupling + gimbal (AGENTS.md 2027-01-01 18:24)
- Player: standing swipe sets the look angle (no spring-back) and the body
  aligns to it; the turn-around rotates the camera with the body; paddling
  arms stroke at the input cadence (alternating, one-sided input strokes one
  arm); standing/riding view is a chicken-head gimbal (horizon level under
  board roll/pitch/bob).
- Drive: `test/gimbal-decouple.test.mjs` (9 cases: angular velocity,
  horizon stability, arm-input rate).
- Proof (stated tolerances): velocity toward the old angle after release
  <= 0.01 rad/s and look holds the set angle within 0.02 rad; route/body
  converges to the set angle within 0.02 rad with |routeVel| <= 0.01 rad/s;
  camera yaw velocity within 0.05 rad/s of the body's in a turn (monotone,
  overshoot <= 0.01 rad at turn end); standing horizon roll error <= 0.02 rad
  and pitch error <= 0.02 rad under board roll/pitch perturbation; arm stroke
  rate within 0.02 strokes/s of the input cadence regardless of board
  velocity/inertia (bit-identical phase trajectories across board-speed
  scenarios), one side's input leaves the other side's trajectory
  bit-identical.
- Gotchas: the discrete sqrt-brake law chattered around the alignment target
  (±0.02 rad/s limit cycle) until the trapezoidal settle fix — assert
  |routeVel| at rest, not just position.

## Time of day / night
- Player: browser clock sets scene; night is moonlight + stars, brightness floor.
- Drive: `?time=` overrides (noon / sunset / night) + player view.
- Proof: night readable and beautiful, landmarks not vanished, hint legible,
  transitions smooth, no drawn sun/clouds per concept.
- Gotchas: badge ghosting / corner wordmark legibility known open FAILs.

## Sea reflection & waterline foam (no twin streaks, calm = contact line only)
- Player: opens to calm flat water (no white foam ring around board); after
  pop-up, no parallel reflection streaks run to the horizon; speed spray / foam
  wake still streams behind the tail and a catch burst expands on pop-up.
- Drive: `test/sea-reflection-foam.test.mjs` (shader-parameter evaluation of the
  actual display GLSL helpers in `src/render/wave-glsl.ts` + source assertions
  on `src/scene.ts`), plus `?time=` player view (noon / sunset / night).
- Proof: every normal/path-splitting streak term (`sunPath`, `tightSpec`,
  `sheenN`, `sunsetPath`, `sunsetBroad`, `moonSpec`, `fresnel`, `geoSlope`) is
  absent from `seaFragment`; the single `iwNaturalGlitter` field takes no
  normal/faceBlend/sun-path input (max 0.187, ~3.3% sparse lit samples);
  `iwSkyReflectionWeight` depends only on distance (0.018..0.066).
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