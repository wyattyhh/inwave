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

## Wave-frame riding camera (branch `ride-camera-frame`, 2027-01-01)
- Player: rides a right-hander; the frame must read as surfing a right-hander:
  the wave face, the rider's wave-side arm/shoulder and the whitewater are in
  shot, the board and legs anchor the lower third, the horizon stays in the
  upper portion. A head turn toward the wave reveals the arm/shoulder; the
  exit reads in order (wave passing under the feet, then prone with the
  departed wave still in frame).
- Drive: `?capture=ride|gaze|exit|kickout` (src/capture.ts, deterministic
  fixed-step journey with a pinned catch) + `scripts/capture-shots.mjs`
  (Playwright, 432x768 portrait / 768x432 landscape) +
  `test/route2-riding-camera.test.mjs` (10 projection/geometry assertions).
- Proof: the capture status carries a `framing` report (eye, yaw, pitch, fov
  and the projected NDC of the wave face / arm / whitewater / board / feet /
  shoulder / rider arm). Measured on the captured frames (2027-01-01):
  - ride portrait: face (-0.05, 0.56), arm (-0.39, 0.52), whitewater
    (+0.39, 0.50), board (+0.32, -0.50), feet (+0.27, -0.44), shoulder
    (+0.15, -0.16), arm (+0.13, -0.24), horizon +0.100.
  - ride landscape: face (+0.07, 0.64), arm (-0.25, 0.50), whitewater
    (+0.25, 0.59), board (+0.21, -0.65), feet (+0.19, -0.57), horizon +0.100.
  - gaze (head turn to the wave): the arm/shoulder swings toward the centre
    (portrait -0.37, landscape -0.21) while the rider stays in the lower
    third - the head turn reveals the arm, it does not lose the rider.
  - exit (prone after the ride): the departed wave is still framed - face
    (+0.55, 0.10) portrait / (+0.46, 0.16) landscape, whitewater (-0.18,
    0.32) / (+0.09, 0.45) - with the prone board in the lower third
    (+0.73, -0.44) / (+0.57, -0.71).
  - kick-out (over-turn exit, the harshest case): the rider stays BETWEEN
    the camera and the departed wave - board (+0.04, -0.47) portrait,
    face (+0.31, 0.27), whitewater (-0.43, 0.39).
  - right-hander convention (verified in code and by a mirrored test):
    x runs along the reef, z points shoreward, facing shore (+z) the rider's
    right is -x, so `peelDir = -1` is the right-hander; the unbroken
    arm/shoulder lies AHEAD of the breaking front along the peel direction
    (world x sign = peelDir = -x = the rider's right) and the whitewater
    lies behind the front (the other side). In the camera frame (looking
    back into the wave) the arm reads on the LEFT and the whitewater on the
    RIGHT for a right-hander; a left-hander mirrors it exactly.
- Gotchas: the true horizon is geometrically hidden behind the wave wall, so
  the horizon's NDC is a proxy (the sky occupies the upper portion); a rider
  exactly on the crest line is a degenerate frame (the section wraps around
  the camera - the rider and the wall at their own x stay in frame, but the
  section's two ends do not); a very long breaking section (peel offset >= 16 m
  from the front) can push the arm past the narrow portrait glass.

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
- Player: browser clock sets scene; night is moonlight + stars, brightness floor.
- Drive: `?time=` overrides (noon / sunset / night) + player view.
- Proof: night readable and beautiful, landmarks not vanished, hint legible,
  transitions smooth, no drawn sun/clouds per concept.
- Gotchas: badge ghosting / corner wordmark legibility known open FAILs.

## Performance / mobile
- Player: opens on mid-range phone, portrait, touch drag only.
- Drive: build size check + perf harness; real-device check when available.
- Proof: gzip <= 300KB, first frame <= 2s, 60fps target, quality governor does
  not oscillate, no page scroll / accidental gestures, backgrounding does not
  jump time.
- Gotchas: real-device 60fps not yet verified (gap queue); numbers need method — the repeatable
  method + pass criteria now live in docs/perf-hillclimb-2027-01-01.md §3/§4 (first-frame marks,
  4-run device matrix, what one sample is).
