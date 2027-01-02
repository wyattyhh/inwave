# Tasks 001 — inwave homepage: task slices

> Status: Gate 4. Plan approved by Wyatt on 2026-12-30 (Three.js accepted; budget gzip ≤ 300KB, first frame ≤ 2s).
> Spec proposed defaults remain working assumptions inside the tunable parameter set until Wyatt tunes/freezes them.
> Slices are ordered and independently verifiable. One slice at a time; a slice is done only when its verification passes.
> Milestone gates: Wyatt plays the preview and nods before the next milestone starts; each passed milestone is then deployed to the inwave.cc root homepage (owner decision, 2026-12-30).

## Conventions

- **Roles**: Lucy orchestrates, lands files, runs verification, commits, deploys. WorkBuddy specialist models are called in parallel per slice where marked (visual: Kimi K3.2 Flash; logic: DeepSeek V4.1 Flash). Models never commit directly. Every specialist call is scored in `docs/agent-scorecard.md`; the setup is judged on that data after the M1 gate.
- **Definition of done (every slice)**: code landed, verification command output green, bundle size within budget, STATE.md and journal updated, commit message says why.
- **Verification commands** (created in slice 1.1): `npm test`, `npm run build` (includes size check), `npm run dev` for manual/preview checks.
- **Deterministic review**: `?seed=` and `?time=` freeze conditions for screenshots and Wyatt's review.
- Slices marked ∥ can run in parallel with the previous slice (different specialist role, no shared files).

---

## M1 — Screensaver: open the page, already prone in the sea

### 1.1 Project scaffold — done 2026-12-30 (bundle 129.5KB gzip / 300KB)
- Role: Lucy (logic model reviews config)
- Deliverable: `package.json` (three as the only runtime dependency; esbuild + typescript as dev dependencies), `tsconfig.json`, `index.html` with inline critical CSS, `src/main.ts` boot stub, scripts: `dev`, `build` (bundle + gzip size report + budget check), `test` (`node --test`). GitHub Actions workflow running test + build + size check on push.
- Verify: `npm install && npm test && npm run build` green; size report printed; empty page serves locally.

### 1.2 Parameters, seeded RNG, time-of-day colour ∥ — done 2026-12-30
- Role: logic model proposes, Lucy lands
- Deliverable: `src/params.ts` (every tunable from spec 001 with proposed defaults), seedable RNG, `src/time-color.ts` (four anchors night/morning/noon/dusk, smooth interpolation, night brightness floor, coarse 06:00/18:00 solar curve).
- Verify: unit tests — anchor colours exact at anchor hours, interpolation monotonic between anchors, night floor never below minimum, same seed reproduces same sequence.

### 1.3 Wave-field core — done 2026-12-30
- Role: wave-field algorithm model proposes maths, Lucy lands and tests
- Depends: 1.2
- Deliverable: `src/wave-field.ts` — Wave parameter set, set generator (waves per set, in-set gaps and height curve, lull, peel-angle distribution), crest/face height `h(x,z,t)`, peel front and foam mask, face steepness, shoulder extent. Pure functions, no DOM/GL. Peel direction is a sign parameter (right-hander default).
- Verify: unit tests — peel speed `c/sin α`; closeout at α→0; good-wave share matches the configured distribution over 10,000 generated waves; set rhythm statistics match params; height/steepness sanity at sampled points.
- Status 2027-01-02: opening-wave readability fix on branch `fix/opening-wave-readable`
  (base `d2d0338b`) — opening set policy (first arrival 15 s, capped lull at
  23 s, fixed opening in-set gap), every wave's peak anchor clamped to the
  spawn frustum, and a CPU/GPU face-onset parity fix in the wave mirror.
  Measured: first readable wave 9.57 s -> 4.57 s (deterministic), longest
  arrival gap 36.96-37.97 s -> 22.58-22.99 s, worst crest saddle 2.20 %.
  Proof: `test/opening-wave.test.mjs`, `scripts/opening-wave-probe.mjs`,
  `docs/verification-feature-map.md`. Pending Wyatt's harsh acceptance.
- Status 2027-01-02 (owner playtest): branch `fix/opening-perfect-then-realistic`
  (base `8bacc8e`) — opening fixture reduced to one fixed exceptional wave
  at 15 s; lull/gap caps removed; shipped rhythm is now realistic
  (`waveGapMin/Max` 12/18, `lullMin/Max` 30/55). Measured: first readable
  wave 4.52 s deterministic, opening set 1 exceptional @15 s, longest
  arrival gap 53.70-54.96 s, rhythm 2.55-2.80 waves/min per seed (mean
  2.66), worst crest saddle 1.83-2.20 %. Ride duration on realistic schedule
  (n=60): median 10.758 / p25 9.954 / mean 10.933 s, exits only wave-done +
  whitewater-end. Proof: `test/opening-wave.test.mjs`,
  `test/wave-field.test.mjs`, `scripts/ride-duration-probe.mjs`,
  `decisions/2027-01-02-single-perfect-opener-realistic-rhythm.md`.
  Pending Wyatt's phone playtest.
- Status 2027-01-02 (merged): forward-view composition + catchability retune on
  merged `main` — opener arrival 16 s, peakX 21 m, peel 48 deg, steepness 0.50
  (steepness 0.40 met the portrait grid bars but caused a natural `?script`
  wipeout); landscape t0/t6 foam 9.05/9.42 % face 6.51/7.65 %, portrait t4/5/6
  foam 4.88/4.81/4.66 % face 9.11/8.06/7.28 %, readable window 10.93 s;
  `test/opening-wave.test.mjs` 9/9 and `test/script-test.test.mjs` 17/17.
  Pending Wyatt's phone playtest.

### 1.4 Sea, sky, glitter scene — done 2026-12-30
- Role: rendering/visual model proposes shaders, Lucy lands
- Depends: 1.1, 1.2
- Deliverable: Three.js scene — sky gradient from time colour, stars at night, sea mesh (dense near player, sparse to horizon) displaced by the Gerstner layer (`src/sea.ts`, constants shared CPU/GPU), fragment-shader glitter sparkle, flat-shaded colour blocks, DPR cap. `?seed=`/`?time=` hooks live.
- Verify: screenshots at noon / dusk / night with fixed seed+time; 60fps on Wyatt's iPhone via preview; build size within budget.

### 1.5 Analytic wave rendering + reading cues (first pass) — done 2026-12-30, visual check at gate
- Role: rendering/visual + wave-field models in parallel, Lucy integrates
- Depends: 1.3, 1.4
- Deliverable: wave faces from the analytic field — shoulder shape, peak and peel direction, face darkening by steepness, lip line, foam band advancing at peel speed, glitter dark band ahead of the crest. Cues 1–3 and 5 from the research ranking visible from the lineup.
- Verify: CPU/GPU wave-height parity test at sampled points; fixed-seed screenshots of a good wave, a closeout, and a soft wave side by side — distinguishable at a glance; Wyatt eyeballs the preview.
- Status 2027-01-02 (merged): whitewater density/lifecycle — rendered coverage
  extracted to `iwWhitewaterAlpha` and measured by `scripts/whitewater-density-probe.mjs`
  (mean alpha 0.249 -> 0.632, >0.5 25.3 -> 72.6 %, openHole>0.5 42.4 -> 13.7 %,
  old >9.5 s foam 0.133 -> 0.574, veil fade 18.05 -> 80 s); CPU/GLSL foam
  parity and closeout continuity preserved (`test/whitewater-density.test.mjs`).

### 1.6 Foreground: board tip and hands, prone — done 2026-12-30
- Role: rendering/visual model proposes shapes, Lucy lands
- Depends: 1.4
- Deliverable: 2D overlay line art — board tip, hands resting/paddling idle, gentle bobbing synced to the Gerstner height under the board. Off-white board, one teal stripe (proposed default).
- Verify: screenshots prone at three times of day; overlay never blocks pointer input; resize/orientation change keeps composition.
- Status 2027-01-02 (merged): board identity descriptor `src/board-deck.ts`
  (visible deck coverage 8.70 % landscape / 35.04 % portrait, day rail/panel
  contrast 7.25:1, night 2.16:1, owner logo 281x44 / 302x42 px) and S5 hand
  readability (outline 0.0022, open finger splay, hand presentation rotation;
  prone/seated projection tests pass in both viewports).

### 1.7 Boot sequence, tune panel (basic), preview deploy — done 2026-12-30 (preview.inwave-d3e.pages.dev)
- Role: Lucy
- Depends: 1.4–1.6
- Deliverable: progressive boot (calm sea + surfer first frame, wave system fades in), `?tune` panel as a dynamically imported chunk (set rhythm, good-wave share, height range, peel distribution, FPS meter), Cloudflare Pages deployment from GitHub (preview for work in progress; production root inwave.cc updated at each passed milestone gate).
- Verify: first frame ≤ 2s on throttled 4G profile; normal-visitor bundle excludes the tune chunk and stays ≤ 300KB gzip; preview URL opens on Wyatt's iPhone.

**M1 gate**: Wyatt opens the preview, lies prone watching sets roll in at the real time of day, and nods — or sends it back with tuning notes. On the nod, M1 deploys to the inwave.cc root homepage, replacing the current wave page.

---

## M2 — Wave selection: judge, turn, chase (rewritten 2026-12-30)

Architecture: `docs/design-review-2026-12-30.md` + `docs/movement-inertia.md`.
Logic slices go to DeepSeek V4.1 Flash (night discount preferred),
visual slices to Kimi K3.2 Flash. Repo is private: briefs ship a
source snapshot; agents return unified diffs; Lucy lands/verifies.

### P01 Wave geometry core — done 2026-12-30 (logic + scene integration; 24/24 tests, 179.3KB gzip / 300KB)
- Deliverable: `src/wave.ts` refactor, zero Three.js dependency.
  Multi-parameter wave (peel angle, peel speed, height, steepness,
  shoulder length, consistency — independent, never one score);
  peak / breaking front / shoulder / whitewater geometry; world
  coordinates, wave lifecycle (Approaching/Forming/Peeling/Closing/
  Dissipating), world ID; set generation with quality distribution
  (closeout/weak/average/good/exceptional, good ~35% tunable).
  Keep the existing exported surface scene.ts consumes, or list
  breaking changes explicitly in the diff summary.
- Verify: unit tests — geometry invariant under player position,
  breaking front advances at peel speed, distribution over seeds,
  lifecycle transitions. Typecheck + tests + build budget green.

### P02 Paddle, turn, catch window — DeepSeek (logic)
- Depends: P01
- Deliverable: input layer (Pointer Events, continuous distance/
  direction/speed/release) -> Intent -> movement layer (inertia,
  progressive acceleration, natural deceleration, interruptible
  turn with disconnect) -> state machine LINEUP/POSITIONING/TURNING/
  PADDLE/TAKEOFF/RIDING; Intent/Locomotion/Pose/WaveInteraction
  layers; catch window three phases + hidden catchability tuning
  parameter; misses = environmental feedback only.
- Verify: timing simulation tests — correct judgement catches within
  window at stated paddle capability; interrupt tests; idle no-drift.

### P03 Riding lag chain — DeepSeek logic + Kimi visual
- Depends: P02
- Deliverable: gaze leads, body delays, board follows by inertia;
  cutback; pop-up on established propulsion; trim for speed.
- Verify: Wyatt playtest nod.

### M1 arms (parallel, Kimi visual)
- Natural realistic arms with forearms and palms, hands enter water
  in pull phase with contact foam, natural elbows/wrists, posture
  driven by movement state per movement-inertia spec (interface
  reserved for P02). scene.ts only.

**M2 gate**: Wyatt plays selection — judge, position, turn, chase,
catch or miss without penalty — and nods. M1 gate (arms natural,
wave readable after P01 visual follow-up) deploys to inwave.cc root.

## M3 — Riding: pop-up and gaze steering

### 3.1 Pop-up and standing viewpoint
- Role: visual + logic models, Lucy integrates
- Depends: 2.3
- Deliverable: catch triggers pop-up animation, viewpoint rises, foreground switches to board + feet, gaze yaw/pitch from drag offset within a limited range over a wide FOV.
- Verify: fixed-seed ride screenshots (look down at feet, sideways at shoulder, back at shore); no viewpoint clipping through the face.
- Status 2027-01-02: first-person body rig fixed on branch `fix/mobile-body-rig` (seated rail grip at real +/-0.275, shared board-pitch camera frame, 10 deg seated widen = 94 portrait / 78 landscape, complete standing torso/arms/legs/feet with shared limb lengths and one foot mesh family, prone portrait arms entering from the bottom), merged into `main` together with the night-sea slice. `test/seated-body-frustum.test.mjs` 13/13 with `test/arms.test.mjs`; merged full suite 526/526, build 250.0KB gzip; preview deployed. Pending Wyatt's phone playtest (WebGL screenshot blocked in sandbox).
- Status 2027-01-02 (merged, body-rig-v2): torso mesh removed entirely
  (invisible shoulder anchor roots only), shared board hull/outline collision,
  seated low hips/knees on deck + underwater outboard calves/feet with
  clipping/wet cue, rail-resting hands, prone portrait arms full-width (no
  `widthScale` shrink) and 102 deg portrait prone camera; riding camera
  gimbal + ride-exit hold + input-driven per-arm cadence landed in
  `src/camera-rig.ts` / `src/arm-stroke.ts`. Merged full suite 562/562,
  build 253.7KB gzip; pending Wyatt's phone playtest.

### 3.2 Face physics and steering
- Role: wave-field + logic models, Lucy integrates
- Depends: 3.1
- Deliverable: velocity from face slope and shoulder position, gaze-heading steering with lag and turn-rate cap, trim high/low for speed, cutback against the peel, ride exit conditions → prone paddle-back state. No wipeout punishment.
- Verify: unit tests for speed/steering/exit cases; manual rides on a good right-hander end to end; cutback exits cleanly behind the wave.
- Status 2027-01-01: the owner steering model (AGENTS.md 16:12) replaced the sustained-gaze turn - a standing swipe moves the look only, the body and route align to it slowly at the board+wave derived rate, and the kick-out needs an aligned heading held past the exit angle. Landed on branch `steering-align` (base `d59e3fd`); full suite 450/450. The M3 gate still needs Wyatt to play it.

**M3 gate**: Wyatt rides waves by looking where he wants to go, and nods.

---

## M4 — Paddle back out: the full loop

### 4.1 Paddle-back, push-over, turtle-roll
- Role: logic + visual models, Lucy integrates
- Depends: M3 gate
- Deliverable: paddle-back to the lineup, oncoming-wave handling by height threshold (push over small, turtle-roll big, mid-length style), whitewater interaction, auto repositioning, seamless loop back to waiting.
- Verify: full-loop soak — 15 minutes unattended idling plus repeated catch/ride/paddle-back cycles with no stuck states; state-machine tests cover the new transitions.
- Status 2026-12-31: landed locally (patch `/workspace/inwave-m45.patch`), tests green; M4 gate not yet played by Wyatt.

**M4 gate**: Wyatt plays the full loop and nods.

---

## M5 — Finish: sound, identity, deploy

### 5.1 Procedural ocean sound ∥
- Role: audio model proposes, Lucy lands
- Deliverable: `src/audio.ts` — filtered-noise ocean with slow swell LFO, intensity following set proximity, corner toggle, default off, created only after the toggle click.
- Verify: toggle on/off on desktop + iPhone; no audio before first click; no clicks/pops on toggle.
- Status 2026-12-31: landed locally (patch `/workspace/inwave-m45.patch`); default off + lazy chunk verified in browser, iPhone check pending Wyatt.

### 5.2 Tune panel complete, defaults frozen
- Role: Lucy with Wyatt tuning
- Deliverable: every parameter from spec 001 exposed in `?tune`, FPS meter, copy-parameters-to-clipboard for committing tuned defaults; final tuning session; defaults frozen in `params.ts`.
- Verify: panel absent without `?tune`; normal bundle still ≤ 300KB gzip; frozen defaults reproduce Wyatt's tuned feel on a fresh load.
- Status 2026-12-31: panel complete locally (all 35 params, 5 groups, Reset/Copy, fps/ms), defaults NOT yet frozen — Wyatt tuning session pending.

### 5.3 Corner identity and first-visit hint
- Role: visual model proposes, Lucy lands
- Deliverable: bottom-left small semi-transparent `inwave · GitHub · Wyatt` (proposed default), GitHub link, one-line first-visit hint fading after the first paddle.
- Verify: links tappable without triggering drag; hint shows once, never returns; composition holds on phone portrait/landscape.
- Status 2026-12-31: landed locally; hint lifecycle verified in browser, portrait composition verified at 390x844, landscape phone pending Wyatt.

### 5.4 Final QA and production polish
- Role: Lucy; Wyatt approves the switch explicitly
- Deliverable: device pass (Wyatt's iPhone + desktop), performance pass (bundle, first frame, FPS), reduced-motion respect check, final production polish on inwave.cc (live since the M1 gate), rollback note (each milestone is a git tag; rollback is redeploying the previous tag).
- Verify: inwave.cc opens into the sea within budget on 4G; Wyatt plays production and nods.
- Status 2026-12-31: local QA done (typecheck, 56/56 tests, build 192.6KB gzip, software-GL frame-time + adaptive-DPR check, mobile portrait/touch smoke); real-device performance and production deploy pending Wyatt.

**M5 gate**: inwave.cc is the game. Done means Wyatt leaves it open as a screensaver.

---

## Parking lot (not slices yet)

- Left-hand wave / direction switch (parameter hook exists from 1.3)
- Post-processing (bloom for glitter/sunset) if performance headroom allows
- Weather or real swell data (explicitly out of scope in spec 001)