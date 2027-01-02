# AGENTS.md — Agent Operating Contract

> Any AI agent (Lucy/Muse, WorkBuddy models, OpenCode, others) working in this repo
> follows this contract. Read this file, `STATE.md`, and the active spec before writing code.

## Project
- Name: inwave
- What it is: a first-person surf-selection game that is the inwave.cc homepage. Prone on a mid-length board at an offshore reef break; judge waves by glitter and shape, turn, paddle, catch, ride the shoulder with gaze steering, paddle back out. No score, no failure; doubles as a screensaver.
- Positioning: purely for fun, run with professional project management as deliberate practice. The owner (Wyatt) makes every product decision; agents propose, research, and execute.
- Stack: no framework, zero external assets. Three.js (WebGL2 renderer) flat-colour rendering with custom shaders; analytic parametric reef wave field + a few Gerstner waves. Procedural audio.
- Deploy target: Cloudflare Pages from GitHub; preview URLs for work in progress, and every passed milestone deploys to the inwave.cc root homepage.

## Cold start protocol
0. If you are taking over from another agent (e.g. OpenCode dispatched by Wyatt
   from his phone), read `HANDOFF.md` first — a dated takeover snapshot.
   `STATE.md` wins wherever it is newer.
1. Read `STATE.md` (where we are), `ROADMAP.md` (where we are going).
2. Read the active feature spec under `specs/` named in STATE.md.
3. Check `decisions/` before re-litigating a settled choice.
4. Read `.specify/memory/constitution.md`. The north star outranks every feature idea.

## Spec-driven workflow (Spec Kit)
Every feature goes through four gates. Do not skip gates; do not write code before Gate 3.
1. **Constitution** — `.specify/memory/constitution.md`: non-negotiable principles. Changes need owner approval.
2. **Specify** — `specs/<nnn>-<feature>/spec.md`: user stories, acceptance criteria, out of scope. No tech choices here.
3. **Plan** — `specs/<nnn>-<feature>/plan.md`: architecture, data model, contracts, risks, verification strategy.
4. **Tasks** — `specs/<nnn>-<feature>/tasks.md`: ordered, independently verifiable slices. Implement one slice at a time.

## Manager model (owner decision, 2026-12-30)

Lucy is the manager, not the implementer. Specialist sub-agents
(Kimi K3.2 Flash for visual/scene work, DeepSeek V4.1 Flash for
logic) do the implementation in parallel slices against contracts
Lucy writes. Lucy briefs, reviews every outcome against the spec,
fixes only mechanical breakage, runs tests and builds, tests the
result in the browser, scores each call in docs/agent-scorecard.md,
and reports to Wyatt at milestone gates. Wyatt's playtest verdict
outranks any internal review — as it did when Kimi's M1 beat Lucy's
own and became the base.

## Roles
- **Wyatt (owner)**: all product decisions; milestone acceptance by playing it himself.
- **Lucy (orchestrator)**: specs, plans, task briefs, integration, tests, commits, deployment, acceptance checks. Rejects work that misses the spec.
- **WorkBuddy models** (called in parallel via the VM gateway): five specialist roles — wave-field algorithm, rendering/visual, input & state machine, audio, test/acceptance. Visual work: Kimi K3.2 Flash. Logic work: DeepSeek V4.1 Flash — strictly (Wyatt, 2026-12-30). Wave model, state machine, catch window, movement/inertia, input semantics and tests are logic: DeepSeek. Scene/shader/board/arms appearance are visual: Kimi. Mixed slices split into two briefs, logic first, visual consumes its interface. Recent M1 fix rounds wrongly sent logic (wave schedule/readability) to Kimi; do not repeat. Models produce proposals and code; Lucy lands files and verifies. Models never commit directly.

## Working rules
- Smallest usable slice first. Ship, verify, then extend.
- Every slice ends with a runnable verification (test, script, or manual checklist in tasks.md). "Looks done" is not done.
- The rendered wave and the gameplay wave are the same equation. Never fake wave quality visually or secretly correct the catch judgement.
- One input only (mouse hold-drag / touch drag). Corner links and the sound toggle are the only exceptions.
- Performance budget is a hard gate: gzip ≤ 300KB, first frame ≤ 2s, 60fps on a mid-range phone. First frame is calm sea + prone surfer; the wave system fades in after.
- All feel parameters are tunable via `?tune`; defaults must be right out of the box. The panel never shows to normal visitors.
- Consequential choices are recorded in `decisions/` before implementation.
- Never commit secrets. `.env` stays local; `.env.example` documents required keys.
- If a requirement is ambiguous and the choice is expensive to reverse, ask the owner. Otherwise propose a default, label it as a proposal, and record it in the spec's pending-defaults list.

## Commands
- Install: `npm install` (Three.js is the only runtime dependency; esbuild/TypeScript are dev dependencies)
- Dev: `npm run dev` (esbuild serve, from Gate 4)
- Test: `npm test` (`node --test`, from Gate 4)
- Build: `npm run build` (single bundle + size check, from Gate 4)
- Deploy: Cloudflare Pages (preview per push; production root updated at each passed milestone gate)

## Shutdown protocol (every session, no exceptions)
1. Update `STATE.md`: what changed, what is verified, what is next, what is blocked.
2. Append one entry to `journal/YYYY-MM-DD.md`: done, decisions, surprises, open questions.
3. Tick completed items in `ROADMAP.md` and the active `tasks.md`.
4. Commit with a message that says why, not just what. Leave the tree green or say exactly why not in STATE.md.

- Character movement follows `docs/movement-inertia.md` (input -> target state -> movement -> animation). Arms/posture work must obey it.

- **Cost policy** (Wyatt, 2026-12-30): if WorkBuddy credits run low, switch to free models rather than stopping. DeepSeek is discounted at night — prefer scheduling logic briefs (DeepSeek) into night hours and batch them. Check balance before dispatching large rounds; report credits per round in the scorecard.

- **Reference-first dispatch** (Wyatt, 2026-12-30): when a brief depends on an external reference repo, Lucy personally reads the key source files first, forms her own distilled design and acceptance criteria, and only then assigns the specialist job with an accurate brief. Never merely forward repo references or rely solely on a delegated research summary.

- **Reuse before rebuild** (Wyatt, 2026-12-30): before building any subsystem, check whether a mature project/library already solves that basic layer. Lucy personally reads key source/API, then adopts it if licence, bundle size, phone performance and architecture fit. Build custom only with the mismatch documented. Current verdicts stand: Three.js adopted; cannon-es/Rapier reference-only (one board on analytic wave needs custom buoyancy/inertia reading the same equation); surf projects are references, not drop-in libraries (surf-js no licence/monolith, ShoreBreak heavy FFT/shore, Ultra-Water FFT/photoreal). Core product logic — wave geometry/quality judgement, catch window, movement inertia, board buoyancy tuning — is self-built because that is the game itself, not generic basic code.


## Model policy update (2026-12-30, Wyatt)

All WorkBuddy tasks use DeepSeek-V4.1-Flash only. Do not use Kimi until Wyatt says otherwise (Kimi credit consumption too high: arms rounds 143.78 + 178.54 credits vs DeepSeek 39.48 for comparable work). Arms work paused; resume with P02 paddle gameplay.

## Autonomous continuation (2026-12-30, Wyatt)
Keep working through milestones without waiting to be told: dispatch next slice (DeepSeek only), harsh-verify, deploy preview, report at gates. Only stop for Wyatt playtest gate, paid-plan decisions, or blockers only he can clear.

## Verification economy (2026-12-31, Wyatt)
- Agents do not screenshot-iterate: no capture loops, no acceptance matrices, no before/after strips. A visual task may take at most ONE final screenshot to sanity-check it is not broken/blank. Lucy screenshots harshly after merge to preview and sends concrete visual feedback for one fix round if needed.
- Agents run typecheck + targeted tests for touched files; full suite (incl. soak) is Lucy's batch gate before push, not per task.
- Rationale: screenshot iteration is the main credit/time sink; one harsh external check beats agent self-judged frames.
- Lucy acceptance is player-view only: default forward camera as a visitor sees it (sit idle facing sea, drag-down turn, auto-chase, ride, paddle-back; landscape + portrait; noon + night). No debug angles, no down-45/down-80 matrices. If it does not read in the player's forward view, it fails regardless of agent acceptance shots.
- Quality bar (Wyatt, 2026-12-31): the picture must be genuinely beautiful and every motion graceful. "Works" is not passing. Jerky, twitchy, mechanical or ugly output fails acceptance even if tests pass; elegance of motion (inertia, easing, continuity) is a first-class criterion in every visual/movement review.

## Kimi ban (owner, 2026-12-31)
Kimi is permanently fired from this project. Never dispatch Kimi models again; use DeepSeek / GLM / Hy free models.

## Swarm verification discipline (adapted from cursor/plugins pstack, MIT, 2027-01-01 Wyatt)
Adapted, not installed: pstack targets Cursor/Claude Code with paid model routing; here the same
playbooks run on free GLM/DeepSeek/Hy across two WorkBuddy accounts. Lucy owns verdicts, never
the code: nothing merges on the author's own claim.
- **Interrogate (cross-model adversarial review)**: for any non-trivial logic slice, a different
  model family than the author tries to break it (GLM-authored -> DeepSeek/Hy reviewer and vice
  versa). A finding survives only when a run proves it: failing test, repro script, or command
  output vs the intent. Style/naming/speculative risks are dropped. No verified findings is a
  valid result. Reviewer reports only; fixes go back to an owner slice.
- **Arena (visual/no-unique-answer work)**: same brief to 2-3 candidates (different models or
  directions), rubric of 3-6 gradeable criteria written BEFORE dispatch (candidates see only the
  task), Lucy scores criterion-by-criterion from the player view, picks a base, grafts 1-2 best
  parts from losers by hand. Wild divergence = brief was under-specified: reframe, do not average.
- **Verification feature map**: `docs/verification-feature-map.md` is the maintained proof map.
  Every feature lists how a player reaches it, how the ?tune script / harness drives it, and the
  observable end state that proves it. A proof that drives one convenient entry point is
  incomplete when the map lists others. Never weaken a journey to make it pass; record the
  blocker in Gotchas. New feature = new map entry in the same slice.
- **Hillclimb (metric work)**: fps, gzip size, catch-rate, first-frame: baseline first, one
  hypothesis at a time, before/after numbers with method (sample count, what one sample is).
  A number without its method does not count.
- **Correct (encode lessons in structure)**: a mistake class that happens twice gets fixed at
  the highest level that works: architecture > types > lint/CI check whose error names the fix >
  test > docs last. Prove the new check fails on a real past mistake. Rule table below pairs
  each rule with what enforces it; a rule nothing enforces is a repeat waiting to happen.

| Rule | Enforced by |
|---|---|
| Swarm checked/collected without Wyatt chasing | cron `inwave-swarm-30m` every 30m (not in-chat intention) |
| Script test runs first, real-time, no step skipping | ?tune harness gate before typecheck/full suite in cron + merge checklist |
| Post-pop-up: sustained look turns, brief look does not, over-turn kick-out only | movement assertions in script harness (thresholds reported) |
| No production deploy without Wyatt playtest gate | preview-only deploy in cron hard constraints |
| Free models only, Kimi banned, paid needs Wyatt | cron hard constraints + dispatch brief model line |
| Agents do not screenshot-iterate (max 1 final) | brief template; Lucy player-view acceptance after merge |

## Wave continuity (Wyatt, 2027-01-01)
The wave the player is riding must never suddenly disappear. A wave continues along its arm; when it ends it closes out into whitewater that keeps travelling a visible distance, decaying gradually. Ride end = wave energy spent into whitewater, never a vanishing wall. Assertions: ridden wave face persists while riding; closeout produces whitewater segment continuing >= several board lengths with gradual decay; no frame where wave geometry pops out of existence.

## Wave module architecture (Wyatt 2027-01-01 13:39-13:53)
Each wave is an independent long-strip module advancing shoreward with internal state (swell rise -> steepen -> break/peel along arm -> closeout whitewater -> dissipate). Width is core: long clean reef wall, defined peak, whitewater at one end, unbroken face/shoulder extending far (reference photos Wyatt sent); never a short mound. Arm sections vary in steepness/peel speed. Peel point is core state; rider matches/binds to a wave + position relative to peel point (pocket/shoulder/tail reactions differ), motion driven by wave state, camera rig in wave frame (riding camera redesign). Exits in wave frame: kick-out, shoulder fade, whitewater gentle end. Set generation is two-level random: set baseline params (height/period/direction/width/peel), waves in set vary small around baseline, lull between sets, next set new baseline. Intervals longer than current. FIRST set on game open is a fixed good set for testing. Incremental strangler refactor: keep render/foam/catch anchors, replace wave definition + rider binding stepwise, tests green each step, preview always playable.

## Physics-first rule (Wyatt, 2027-01-01)
The underlying wave/body physics algorithm must be correct. Do not patch symptoms on top of a wrong algorithm (e.g. envelope bumps/cosine dips shaping the crest, ad-hoc height hacks). If the model is wrong, refactor the model: derive crest profile, shoaling, breaking, peel and dissipation from the wave entity state and reef geometry, with assertions on physical invariants (crest continuity, no saddle, energy/height monotonicity where physics requires). Visual tuning parameters may scale a correct model, never substitute for it.

## Steering model (Wyatt 2027-01-01 16:12, supersedes sustained-gaze turn)
Standing: swipe any direction = camera look only, mature linear/smoothed look control, swipe distance proportional to angle (划多少转多少), no fixed steps, no auto-recenter added. Body and route align slowly to camera heading; alignment speed derives from board + wave configuration (7'8" funboard slow; wave steepness/speed modulate), not a hard constant. Kick-out only when aligned heading over-turns past exit angle and held. Phone-optimized acceptance: two parallel harsh acceptance routes (phone portrait + landscape).

## Intuitive controls principle (Wyatt 2027-01-01 16:19)
Every operation must be intuitive: player executes by instinct, no memorised gestures. Sit->prone = swipe up (push body forward/down onto board); pull down = sit up / turn-around hold 0.8s continuous turn then auto-prone; swipe up prone = sprint chase; locked-in chase left/right = head look + angle takeoff only; abandon = pull-down hold turn back. Reject any gesture mapping that needs explanation.

## Camera/arm decoupling + gimbal (Wyatt 2027-01-01 18:24-18:27)
Left/right swipe sets look angle, no pull-back/recenter; body aligns slowly to camera angle. Turn-around: camera rotates with body. Paddle arm animation decoupled from board speed: arms match player input rate directly; board speed/start accelerate gradually (inertia). Left/right arm motion also decoupled. Standing ride camera gimbal-stabilized like a chicken head: horizon/heading stabilized against board pitch/roll/bob, no dizziness.

## Whitewater + crest drop (Wyatt playtest 2027-01-01 19:00)
Wave shape direction approved. Fixes: (1) broken wave converts to LONG whitewater zone, not shrink/vanish; whitewater is its own state/material with impact (foam volume/turbulence), not white paint over green face; once whitewater, stays whitewater far until dissipate, never jumps back to calm green. (2) Crossing crest: clear drop relative wave height; wave is a raised ridge, not whole sea level rising; back side falls to trough.

## Push main = deploy preview (Wyatt, 2027-01-02)
Every push to `main` is immediately followed by a preview deploy (`npx wrangler pages deploy dist
--project-name inwave --branch preview --commit-dirty=true`, or `scripts/deploy.py preview`) built
from that exact pushed commit, with live `main.js`/`index.html` md5 verification against local
`dist/`. Production inwave.cc still requires Wyatt's explicit playtest gate — never deploy production.

## Correct-layer rule — no patching a wrong foundation (Wyatt, 2027-01-02)
Correct underlying direction and algorithm come first. If a requirement conflicts with the current
architecture, DO NOT add more parameters, edge cases or cosmetic patches on top of the wrong model:
call out the conflict, record the decision, and refactor the foundation. Evidence > patch count:
the same symptom returning after multiple parameter tweaks is proof the layer is wrong. Keep
gameplay/feel logic and unrelated systems untouched while refactoring; recalibrate tests from
fresh measurements, never weaken invariant assertions to keep a wrong base alive.

## First-person body = complete human model, camera at the eyes (Wyatt, 2027-01-02; supersedes body-rig-v2 no-torso / piecemeal anchors)
- The rider is ONE complete flat-colour cartoon human model, roughly **1.78 m tall** in real
  proportions relative to the real **7'8" surfboard (2.34 m × 0.55 m; BOARD_DIMS unchanged)**.
  Flat-cartoon limbs/outfit matching the scene palette (rashguard, boardshorts, skin); existing
  MakeHuman arm/hand mesh may be reused (scaled to human proportions) with the same flat-toon look.
- **One authoritative skeleton** owns head/eye, neck, spine/chest/shoulders, hips, legs/feet,
  arms/hands for every pose (prone, seated, turn, pop-up, standing/riding). Segment lengths,
  joint anchors and poses live in `src/body-pose.ts`; mesh, camera and tests read the same data.
  No separate invisible-only torso anchors, no detached leg/arm hacks, no "no torso mesh" state.
- **Camera is rigidly mounted at the skeleton's eye anchor** (first-person GoPro at the eyes):
  eye position comes from the posed head, not from independent tuned camera constants
  (`proneY/proneZ/sitY/standY/standEyeY/standEyeZ` stop being an independent source; FOV/framing
  may still be tuned on top of a correct eye anchor). Own head mesh is hidden/culled from inside
  in first person (visible in third-person/optional debug), neck/torso/arms/legs connect naturally.
- **GoPro visibility rule**: body parts outside the lens / behind the camera are hidden naturally;
  only naturally visible forearms/hands/torso/legs enter from frame edges. No floating detached
  blobs or closed limb stumps in mid-frame. Looking down during riding must show a connected
  body (chest/torso, boardshort hips, thighs/knees/shins/feet on board, arms from shoulders).
- Hard constraints: no clipping (穿模) — body vs board hull, body vs itself (arms/legs/torso),
  camera near-sphere; real-size proportions; full-action verification through the ?tune script
  loop (prone, paddle, sit, turn, chase/look-back, pop-up, ride forward, look down/up/left/right;
  portrait + landscape, noon + night). Preview-only until Wyatt's playtest gate.

## Steering / riding feel (Wyatt, 2027-01-02; supersedes slow alignment in Steering model 2027-01-01)
- Scope: CHASE + TAKEOFF + RIDING. Prone LINEUP/POSITIONING/PADDLE camera/look stays as-is.
- Swipe → look angle is strictly linear with swipe distance (`lookSensitivity` default 2.4 rad per
  reference width, adjustable in `?tune`), no dead-zone subtraction, no steps/curves, no auto
  recenter; micro swipes give proportional fine control; camera look 90% response ≤ ~1–2 frames
  (≤35 ms), no overshoot/trailing.
- Body/board align to the look faster and naturally like real surfing (look/head → shoulders/chest
  → hips → legs/feet → rail/carve): typical 90% alignment 0.25–0.5 s, big turns 0.5–0.8 s arcs,
  board/wave config dependence kept; kick-out rule unchanged (aligned + over-turn past exit + held).
- Arm paddling stays structurally decoupled from board speed (input cadence only), but cadence
  changes/start/stop/alternation use natural short-inertia dynamics; no rigid metronome snap.
