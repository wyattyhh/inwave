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
- Proof: sitting legs/hands visible with no rendered torso (owner-approved
  torso-free rig in `fix/body-rig-v2`), low hips/knees on the deck, shins and
  feet hanging outboard underwater, no clipping/vanishing; distant wave
  readable by glitter/shape before it arrives; landmarks present day and night.
- Gotchas: sitting body disappearing was the known open FAIL; fixed on
  branch `fix/mobile-body-rig`; seated anatomy then rebuilt torso-free on
  `fix/body-rig-v2` (see the body-rig entry below), pending Wyatt's phone
  playtest.

## First-person body rig (seated / standing / prone arms)
- Player: pulls down to sit (no torso mesh is drawn; hips sit low on the deck,
  low knees near the rails, shins/calves/feet hang outboard past the rails
  underwater, hands rest on the real rails beside the hips/knees); catches and
  pops up to stand (invisible torso anchors + shoulders, arms, thighs, shins
  and deck feet all present and continuous); lies prone (forearms enter from
  the bottom, elbows inside the frame, hands rest on water outboard of rails).
- Drive: `node --test test/seated-body-frustum.test.mjs test/arms.test.mjs
  test/motion-continuity.test.mjs` (8 + 8 + 5 = 21/21 on branch
  `fix/body-rig-v2`); geometry is read from the pure module `src/body-pose.ts`
  and projected through the same board pitch frame the scene uses
  (`seatCameraPitch` / `boardFramePoint` / `boardFrameLook`).
- Proof (measured, 2027-01-01, branch `fix/body-rig-v2`, base `30255d5`):
  - Torso removed everywhere: `src/scene.ts` has no torso mesh/material/
    `TORSO_CAPSULE`/`torsoBob`/`torsoOpacity` reference, `occluders =
    [boardMesh]`; `src/body-pose.ts` keeps torso numbers (`TORSO_CAPSULE`,
    `TorsoPose`, `torsoShoulder`) only as invisible shoulder-root anchors
    ("never rendered"). Seated shoulder anchor (+/-0.142, 0.502, 0.045);
    standing shoulder anchors +/-0.154/0.829/0.003 stay below the eye.
  - Board hull single source of truth: `traceBoardOutline()` builds the
    `ExtrudeGeometry` in `scene.ts`, and `boardHullHalfWidth()`/
    `boardRailHalfWidth()` derive the planform + 0.014 bevel from the same
    curves (matches the rendered mesh within ~1 mm).
  - Seated skeleton shared by both orientations: hip (0.08, 0.1737, 0.05) =
    deck + 0.075 m; knee (0.2755, 0.2196, -0.2244) = 0.0456 m above the hip,
    0.1206 m above the deck, ~0.013 m inboard of the rail; ankle (0.45, -0.07,
    -0.26) = 0.015 m below the mean calm waterline (-0.055 m) and still
    0.0059 m below at the worst calm pitch (+0.035); relaxed toes-down foot
     (`footPitch = -0.65`) origin (0.4751, -0.2822, -0.2717), foot bbox x
    0.386..0.563, y -0.312..-0.0901 (top >= 0.042 m below the calm waterline
    across the pitch band), z -0.472..-0.199; exact thigh = shin = 0.34 m via
    `solveKnee`; seated limb-surface cloud + foot bbox 0 vertices inside the
    hull, worst hull clearance +0.0238 m (shin near the rail). Note: knee x
    0.22-0.24 requested in the brief is geometrically infeasible with a
    straight 0.34 m shin clearing the rail, so the non-penetrating optimum
    x = 0.2755 is used.
  - Seated hands on the rails: `SIT_ARM_VALUES` gives wrist (0.33, 0.15,
    -0.22) = 0.051 m above the deck, 0.0545 m outboard of the knee, 0.0415 m
    outboard of the hull half-width; palm (0.3414, 0.1144, -0.2782) = 0.0154 m
    above the deck; 0 arm vertices inside the hull, min arm hull clearance
    +0.0053 m, 0 centreline crossings; wrist NDC outside the knee by 0.09
    portrait / 0.03 landscape at pitch 0.
  - Seated camera rides the board pitch frame: eye (0, 0.90, 0.48),
    framingPitch 0.22, fovWiden 10 -> FOV 78 landscape / 94 portrait; horizon
    visible (NDC y 0.81 landscape / 0.61 portrait); thigh-mid/knee/ankle/foot
    bbox corners + arm vertices all inside |NDC| <= 0.95 at board pitches
    [-0.25, 0, 0.058, 0.25, 0.518] in both viewports (foot bbox max 0.91
    portrait / 0.53 landscape; seated arm max 0.75 portrait / 0.34 landscape).
  - Underwater-leg cue: clipped transparent overlay copies (`shinWet`,
    `footWet`, per-leg horizontal world clipping plane at `heightAt`) keep
    the submerged calves/feet readable below the surface plus a subtle surface
    `legTint` while seated; no permanent foam ring (calm waterline foam test
    untouched) and `uBodySplash` slots 4/5 stay reserved for kick/monkey.
  - Prone arms fixed and collision-checked: rest wrist/hand outboard on the
    water; REST min hull clearance +0.0011 m; 400 stroke phases x both arms
    have 0 skinned vertices inside the hull, worst clearance +0.0009 m at
    u = 0.435, 0 centreline crossings. Portrait prone camera eye z 0.04,
    FOV 102 (84 + 18), pitch 0.05: REST forearm/hand NDC x 0.597..0.879,
    y -0.412..-0.275; recovery u 0.45..0.85 worst |NDC| 0.900 at u = 0.45;
    `widthScale` is ignored (0.55 == 1 bit-identical); pull-phase hands may
    leave the bottom corner in portrait per owner approval.
  - Transitions: prone -> seated and seated -> standing sampled at 20 steps
    per transition, both sides, both orientations, all five board pitches:
    0 limb-surface vertices inside the hull, worst conservative clearance
    +0.0032 m (seated -> standing step 19), smooth (max foot/ankle/knee step
    < 0.25 m). Prone and standing keep `footPitch = 0`; standing keeps the
    complete skeleton (0.34 m limbs, 4 mm sole-deck, arms attached to the
    invisible shoulder anchors).
- Gotchas: whole-body mesh projection probe only (headless Chromium here has
  no WebGL context, see STATE.md), so final visual judgment is Wyatt's phone
  playtest on the preview. Knees sit at x = 0.2755 rather than the brief's
  x 0.22-0.24 because a straight 0.34 m shin with real radius cannot clear
  the rail from that inboard position. The standing torso no longer exists
  as a mesh, so the old "torso reads in the lower frame" note is obsolete;
  arms root at the invisible shoulder anchors.

## Board identity (7'8" funboard deck, owner report "beige slab")
- Player: opens prone facing the sea; the board filling the lower frame is a
  recognisable minimal fibreglass funboard - warm ivory deck, deep-teal resin
  rail bands (~13 cm/side) with a cream pinstripe, wide maple centre stringer
  (~13 mm), deep-navy nose block, teal chevron, subtle traction pad and cream
  logo panel with the owner's `/logo.webp` mark unmodified in the near visible
  zone (z -0.64..-0.42). Reads day and night in landscape + portrait.
- Drive: `node --test test/board-identity.test.mjs` (launch `npm run dev`,
  `?tune` -> "Sea & view" -> "Deck daylight exposure" /
  "Deck night dimming"). Pure module `src/board-deck.ts` owns palette, layout,
  outline path, region classifier, tone model and prone projection; `scene.ts`
  paints the texture from the same descriptor and reads the live Params keys.
- Proof (measured, 2027-01-02, merged into main after body-rig v2; prone idle
  view eye 0.45 m, landscape eye z -0.04 / FOV 68+3.5, portrait eye z 0.04 /
  FOV 84+18, board heave 0.06, pitch 0, 2 px screen-grid rasterisation through
  the deck UVs; re-anchored panel/logo/rail band for the wider portrait camera):
  - Visible deck coverage: landscape 8.70% (bar >= 8%), portrait 35.04%
    (bar >= 30%); at a 0.035 rad nose-up pitch 9.68% / 36.33% still clear.
  - Large colour regions (>= 20% of visible deck): landscape rail 29.0%,
    panel 48.9% (base 12.8%); portrait rail 23.4%, panel 22.1%, base 47.5%.
    At pitch 0.035 portrait rail 22.8%, panel 21.4% (bar >= 20% both).
    Day rail vs panel contrast 7.25:1 (bar >= 2.5:1); night 2.16:1
    (bar >= 1.8:1). Other cues: rail pinstripe 1.7-2.7%, stringer 0.7-2.3%,
    chevron 0.7-2.3%, traction pad 1.4-4.3%, nose block 0.1-0.3%.
  - Logo projected bbox: landscape 281.1 x 44.4 px at y 342..387 (bar >= 220
    x 32; old flat deck 148.8 x 21.2 at y 286..307); portrait 302.5 x 42.1 px
    at y 584..626 (bar >= 280 x 42; old 240.0 x 34.1 at y 568..602). At
    pitch 0.035 landscape 283.9 x 45.0, portrait 305.1 x 42.9. Native 4:1 art
    drawn at 448 x 112 px on a 468 x 198 px cream panel (x 22..490, y 462..660)
    with teal border. Source-sync test mirrors the new portrait camera values
    (eye z 0.04, FOV 84+18) from scene.ts.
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
  / Wyatt's phone playtest. Geometry, rocker, rail shape, body/arms camera rig
  (other than syncing the deck PRONE_VIEW camera values), wave/riding shaders
  and `src/time-color.ts` are untouched. Re-anchored layout after body-rig v2
  merged its wider portrait prone camera (102 deg, eye z 0.04).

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
  Standing body complete (invisible torso shoulder-root anchors + arms/legs/
  feet, no rendered torso) through the pop-up - see the body-rig entry above.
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
  the numbers per seed including forward-view composition; `test/opening-wave.test.mjs`
  asserts presence/rhythm and forward-view composition against the CPU wave
  equation (the same equation the renderer reads); `test/wave-field.test.mjs`
  audits the 20-minute cadence; `scripts/ride-duration-probe.mjs` measures
  ride duration on the realistic schedule.
- Proof (current branch `fix/opening-view-composition`, base `dd8580f`;
  forward-view opener refit, 4 seeds; follows the earlier readability branch
  `fix/opening-perfect-then-realistic`):
  - time to first **readable** wave (standing crest >= 0.8 m + breaking
    structure >= 0.05 foam + inside the spawn frustum + shape resolves
    within 45 m): **5.07 s**, identical on every seed (bar: <= 8 s; was
    9.57 s before the readability fix and 4.52 s before the forward-view
    refit).
  - time to the first wave **visible** in the frame (standing + breaking
    within 120 m, well inside the 150 m horizon fog): **0.00 s** - the
    opening wave is already breaking in view when the page opens.
  - opening fixture: **one** exceptional wave, arrival **16 s** (shifted
    1 s from 15 s to admit the refit; fixture gaps/lulls remain within
    configured bounds), identical on every seed (no lull in front of it;
    `firstSetSize = 1`, no RNG draws). If `?tune` raises `firstSetSize`,
    the extra waves are still fixed and deterministic. Fixture shape:
    peakX 21 m, peel 48 deg (1.98 m/s), steepness 0.50, height 1.49 m
    (unchanged), period 9 s, breakStart -0.97 s, breakEnd 24.53 s,
    shoulder 50.40 m; follow-on set schedule and quality are untouched.
  - **prone forward-view composition** (real CPU `sampleField`/`sampleWave`
    active-wave aggregation projected through the prone camera: 1 m sea
    lattice x -60..60 m, z -100..0 m, y = max(0, height); eye 0.45 m,
    pitch 0.05 rad down = `BASE_GAZE_PITCH` 0.135 minus the 0.085 rad scene
    lift; vertical FOV 71.5 deg landscape 844x390, 102 deg portrait
    390x844; masks foam >= 0.05, face >= 0.20, crest >= 0.30; percentages
    of in-frame grid points, ~9812 landscape / ~4502 portrait samples):
    - landscape 844x390: t=0 foam **9.05 %**, face **6.51 %**, crest
      1.74 %; t=6 foam **9.42 %**, face **7.65 %**, crest 2.83 %
      (bar: foam >= 5 %, face >= 5 % at both times).
    - portrait 390x844: t=4 foam **4.88 %**, face **9.11 %**, crest
      3.34 %; t=5 foam **4.81 %**, face **8.06 %**, crest 3.35 %; t=6
      foam **4.66 %**, face **7.28 %**, crest 3.42 % (bar: foam >= 4 %,
      face >= 7 % at all three times).
    - persistence t=0..10 s, at least one channel >= 3 % in both
      orientations: dense test (dt 0.1 s) worst landscape **6.31 %**
      (foam @9.9 s), worst portrait **4.20 %** (foam @9.7 s); probe
      (dt 0.5 s) reports landscape 6.34 % (foam @10.0 s), portrait
      4.33 % (foam @10.0 s).
    - readable window before the crest passes the camera at z=0: first
      readable **5.07 s** -> crest reaches camera **16.00 s** = window
      **10.93 s** (bar >= 8 s).
    - baseline `dd8580f` (old portrait FOV 88.025 deg) fails these bars
      (landscape t=0 face 3.52 %, t=6 face 3.97 %; portrait t=4/5/6 foam
      0.87/0.91/0.69 %); the refit changes only opener fixture
      placement/shape constants (steepness 0.50, peak 21 m, peel 48 deg
      retuned after the portrait prone camera widened to 102 deg in
      body-rig v2; steepness 0.40 met the grid bars but made the natural
      `?script` full-loop run wipe out, so 0.50 + peel 48 holds both), not
      the wave equations, height or follow-on rhythm.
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
    head break angle 17.96 deg vs 35.75 deg half-angle).
  - worst saddle on a wave's crest line 1.83-2.20 % over the whole schedule
    - asserted, not assumed.
- Gotchas: the spawn-view constants in `src/opening.ts` mirror the prone
  framing in `src/scene.ts`, and `FORWARD_VIEWS`/`PRONE_FORWARD_PITCH_DOWN`
  also mirror scene/pose source; the test re-derives them from those files
  so they cannot drift. Forward coverage denominator is the in-frame grid
  points only and surface height is clamped at mean sea (max(0, height));
  do not change masks or grid without re-measuring both orientations.
  "Readable" and "visible" are two different measures - do not swap them
  when quoting the number. The opening fixture is `setIndex 0` and must be
  excluded from randomized set statistics; `wavesAt(40)` no longer covers a
  whole set under the 30-55 s lull, so tests that need a good wave scan
  `field.schedule()` instead.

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
  `test/seated-body-frustum.test.mjs`'s 2 failures on base `e603a63` were
  resolved by `fix/mobile-body-rig` and the suite was rewritten for
  `fix/body-rig-v2` (passing).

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

## Whitewater density + lifecycle (S3)
- Player: looks at a broken wave: the whitewater reads as one dense, long
  whitewater zone with lace holes and texture (not sparse transparent foam),
  stays visible far down the wave through the closeout, and decays gradually
  instead of vanishing or reverting to calm green.
- Drive: `node scripts/whitewater-density-probe.mjs` (current) and
  `node scripts/whitewater-density-probe.mjs --baseline` (pre-S3 model +
  lifecycle through the same sample set); `node --test
  test/whitewater-density.test.mjs` (probe targets + baseline improvement +
  scene wiring + CPU/GLSL foam parity + closeout display alpha); continuity
  remains in `test/wave-continuity.test.mjs`, `test/p08-wave-continuity-ride.test.mjs`;
  waterline/streak invariants in `test/sea-reflection-foam.test.mjs`.
- Proof (measured 2027-01-02, branch `visual/whitewater-density`, base
  `deaa9e0`): the probe compiles the exact rendered GLSL helper
  `iwWhitewaterAlpha` from `seaDisplayGlsl()` through `test/glsl-eval.mjs`
  and feeds it the CPU wave equation `sampleWave` state from production
  seeded schedules: 3 seeds (`inwave`, `naive-player`, `seed-3`), every
  good/exceptional wave arriving in 0-240 s (15 waves), 8 along positions in
  `[1, min(shoulderLength, 40)]` m, 10 across-crest offsets over the foam
  footprint (base dzGate >= 0.20), foam ages 0.8-16 s, kept where
  `broken >= 0.9`, wave visibility >= 0.5, `t <= endTime`; display inputs
  `pixelWorld=0.04`, noon (`lowSunAmt=0`), prone (`proneAmt=1`), n=11270.
  - Mean alpha **0.249 -> 0.632** (target 0.45-0.85); std **0.329 -> 0.254**
    (>= 0.12); alpha > 0.5 on **25.3% -> 72.6%** (>= 55%); alpha > 0.1 on
    **42.6% -> 94.9%** (>= 85%); openHole > 0.5 on **42.4% -> 13.7%**
    (<= 20%); flat white (alpha >= 0.85) **5.4% -> 12.6%** (< 35%).
  - Age ordering strict and long-lived: fresh mean **0.440 -> 0.734**
    (n=2870), mid **0.223 -> 0.602** (n=2530), old (> 9.5 s) **0.133 -> 0.574**
    (n=3290) (>= 0.30).
  - Lifecycle: `WAVE_SHAPE.foamVeilAge` 9.5 -> 8, `foamFadeSpan` 1.9 -> 10
    (veil fade zero end 18.05 s -> 80 s), generated in `waveFieldGlsl()`
    (`smoothstepGlsl(8.0, 80.0, foamAge)`), CPU/GLSL foam parity <= 1e-5
    sampled through 4-16 s; old foam keeps ~0.96 veil at 16 s (was ~0.15).
    Closeout continuity stays: >= 5 boards travel past `closeEnd`, max
    per-frame foam jump <= 0.02, exactly zero at the per-wave fade end, and
    display alpha mean stays >= 0.20 at closeEnd + 5 boards over audited
    production closeouts (min sampled closeEnd mean 0.48, +5 boards 0.29
    across 46 audited waves/12 seeds).
  - Display model extracted to `iwWhitewaterAlpha` (`seaDisplayGlsl()`,
    returns `vec4(foamAlpha, openHole, litRaw, fleckMix)`) using scalar
    mirrors of the scene's `hash21`/`noise2` (`iwSceneHash21`/
    `iwSceneNoise2`); `src/scene.ts` calls it, so the probe measures the exact
    rendered coverage/alpha formula. Fine froth grain folded into `litRaw`
    so surface grain is preserved without a fifth return channel.
  - Signature guard (post-merge fix, 2027-01-02): `iwWhitewaterAlpha` returns
    `vec4(foamAlpha, openHole, litRaw, fleckMix)` and must be declared `vec4`;
    the earlier `float` declaration compiled in the offline JS evaluator but
    failed real WebGL shader compilation, blanking the sea. The suite now
    asserts the `vec4` signature, and `scripts/capture-player-view.mjs`
    refuses to write a PNG when the page reports a shader compile error or
    uncaught exception.
- Gotchas: acceptance is the deterministic alpha/hole model, not screenshot
  iteration (repo verification economy: Lucy/Wyatt check one preview and
  player-view feel). The truncation-fade foam jump bound in
  `test/wave-continuity.test.mjs` moved 0.003 -> 0.005 because the
  long-lived veil keeps ~2x more foam at that age (measured 0.0017 -> 0.0036,
  same ~7% relative step, geometry bound unchanged).

## Hand readability (S5, owner report "mitten hands")
- Player: prone rest hands on the water and seated hands on the rails read as
  hands with separated fingers in both landscape and portrait; the dark
  contour no longer welds adjacent digits into a mitten and the fingers no
  longer point straight down the view ray.
- Drive: `node --test test/arms.test.mjs test/seated-body-frustum.test.mjs`
  (projection through the shipped prone cameras: landscape FOV 71.5, portrait
  FOV 102, eye z -0.04 / 0.04; seated uses the shared board pitch frame).
- Proof (measured 2027-01-02, branch `visual/hand-readability`, merged into
  `main`): `OUTLINE_WIDTH` 0.0034 -> 0.0022 m; `FINGER_SPLAY` opens the
  rest-hand fingers instead of converging them; `REST_VALUES` and
  `SIT_ARM_VALUES` roll/pitch the hand so its back faces the camera; seated
  splay widens while resting and tightens during active stroke recovery.
  Prone assertions: middle-finger foreshortening > 0.55 (measured 0.747
  landscape / 0.687 portrait), dorsal visibility > 0.6 (0.829 / 0.803),
  mid-finger skin gap after both outlines > 1.0 px (4.79 / 2.94 px), whole
  hand |ndc| <= 0.90 (0.752 / 0.710). Seated assertions: foreshortening
  > 0.5 (0.734 both), dorsal > 0.55 (0.850), fingertip separation > 8 px
  (11.09 / 18.13 px), skin gap after outline > 0.8 px (1.56 / 2.55 px),
  hand |ndc| <= 0.95 (0.498 landscape / 0.933 portrait). Wrist/shoulder
  anchors, stroke paths, board hull clearance (rest +0.0011 m, 400 stroke
  phases 0 vertices inside hull) and frame membership all stay intact.
- Gotchas: pure mesh-projection proof, not a rendered player-view check;
  final visual judgment is Wyatt's phone playtest. Only hand/finger
  presentation changed; `ARM_KEYS`, arm mesh data, board, camera, wave and
  night colours untouched.

## Riding camera gimbal + input-driven arm cadence (2027-01-02)
- Player: while standing/riding the horizon and pitch stay steady under board
  roll/bob (chicken-head gimbal), yaw still follows the steering look exactly
  and rotates with the body during the seated turn-around; leaving a ride
  holds the wave-frame look and FOV through the fade instead of popping;
  paddle strokes advance at the player's input cadence only and both arms
  rest while RIDING.
- Drive: `node --test test/camera-rig.test.mjs test/arm-stroke.test.mjs
  test/motion-continuity.test.mjs`; `src/scene.ts` wiring assertions in
  `test/arm-stroke.test.mjs` prove the scene steps `stepArmStroke` and routes
  every FOV write through `stepSceneFov`/`resizeSceneFov`.
- Proof (measured 2027-01-02, branch `fix/riding-camera`, merged into `main`):
  - `src/camera-rig.ts`: `stepCameraGimbal` always returns a non-null frame
    (snaps to the blended target on the first frame even for dt <= 0); at
    standing = 1 with a > 0.15 rad board-roll/pitch perturbation the horizon
    roll error and pitch error stay <= 0.02 rad while a 0.07 rad carve lean is
    retained; view yaw equals the intended look exactly outside a turn and is
    unaffected by board tilt/bob; during turn-around yaw is monotone with no
    overshoot (<= 0.01) and settles on the body heading. Single FOV authority
    `resolveCameraFov`/`stepSceneFov`/`resizeSceneFov` keeps `ridingFov`
    clamped 68/80..84/94 and transition steps < 1.5 deg. `stepRideCameraHold`
    keeps the last wave-frame look/FOV while rideBlend fades and releases at
    rideBlend <= 1e-4 with max exit step yaw < 0.08 rad / pitch < 0.02 rad /
    FOV < 1.0 deg.
  - `src/arm-stroke.ts`: each arm owns phase/rate/blend; trajectories are
    bit-identical regardless of board speed/acceleration, the measured phase
    rate equals the supplied input cadence within 0.02 strokes/s, one-sided
    input moves only that arm, and a resting arm freezes mid-cycle. In
    `src/movement.ts`/`src/surfer.ts`/`src/pose.ts` the `armRate` command is
    the input cadence; RIDING assist reports `armRate = 0` and freezes pose
    stroke phase, auto-chase prescribes `strokeCadence(1)`, turning reports 0;
    `src/main.ts` passes per-side `armRates` to the scene.
- Gotchas: pure-module + wiring proof; no rendered player-view pass yet
  (`?review` capture pending Wyatt's phone playtest). Steering look gain
  2.4 and swipe-proportional angle are unchanged; ride framing direction and
  composition stay owned by the existing wave-frame camera.

## Performance / mobile
- Player: opens on mid-range phone, portrait, touch drag only.
- Drive: build size check + perf harness; real-device check when available.
- Proof: gzip <= 300KB, first frame <= 2s, 60fps target, quality governor does
  not oscillate, no page scroll / accidental gestures, backgrounding does not
  jump time.
- Gotchas: real-device 60fps not yet verified (gap queue); numbers need method — the repeatable
  method + pass criteria now live in docs/perf-hillclimb-2027-01-01.md §3/§4 (first-frame marks,
  4-run device matrix, what one sample is).