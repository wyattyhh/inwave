# HANDOFF.md — takeover snapshot (2027-01-01 21:15 CST)

> **2027-01-02 shutdown notice:** the VM session is stopped and work moves to
> Wyatt's local PC. `STATE.md` is the current truth. `main` is synced with
> `origin/main` at the shutdown commit, the tree is clean, all slice branches
> are merged, and no agents are running. Latest preview:
> https://preview.inwave-d3e.pages.dev (production untouched). Pending Wyatt
> phone playtest: body-rig-v2, board identity, opening wave, whitewater
> density, hand readability, riding camera, night sea. The dated snapshot
> below is historical context only.

Written by Lucy at Wyatt's request when OpenCode was paired to this VM as his
phone-dispatch backup channel (in case Muse usage runs out). This is a dated
snapshot, not a contract: `AGENTS.md` is the operating contract and `STATE.md`
is the source of truth for "where are we". If STATE.md is newer than this
file, STATE.md wins.

## Read order (cold start)

1. `AGENTS.md` — contract, roles, working rules, shutdown protocol.
2. `STATE.md` — current state, newest entries first under "Now".
3. `ROADMAP.md`, `.specify/memory/constitution.md`, active spec in `specs/`.
4. This file for the takeover context below.

## The project in five lines

- First-person surf-selection game = the inwave.cc homepage. Prone on a 7'8"
  funboard at a Bali Sanur Baby Reef-like right-hand reef break; read waves,
  turn, paddle, catch, ride the shoulder, paddle back. No score, no failure,
  no pressure; lying watching the sea is valid use.
- North star: extreme minimalism and relaxation. Beautiful picture and
  graceful motion are acceptance criteria, not polish. Tests green with an
  ugly or mechanical result is a FAIL.
- Wyatt makes every product/gameplay decision. Agents propose, research,
  execute. Surfing claims are research-first; correct Wyatt with sources
  before adjusting, never guess.
- Stack: Three.js only runtime dependency, custom shaders, analytic wave
  model. Budget: initial JS gzip <= 300KB, first frame <= 2s, 60fps phone.
- Repo: GitHub `wyattyhh/inwave` (public), VM checkout
  `~/workspace/inwave-repo`. Preview: https://preview.inwave-d3e.pages.dev
  (`?time=12` noon, `?tune` panel + script test). Production inwave.cc still
  serves the old homepage: **never deploy production without Wyatt's
  playtest gate nod. No milestone gate has passed yet.**

## Verified baseline at handover

- `main` = `cb309e9`, tree clean, synced with origin.
- Script tests first: 23/23. Typecheck clean. `npm run test:fast` 511/511.
  Build 247.6KB gzip / 300KB.
- Commands: `npm run dev`, `npm run typecheck`, `npm run test:fast`,
  `npm test` (full incl. soak), `npm run build`.

## What just happened (2027-01-01)

- Wave model refactored: each wave is an independent long-strip module with
  internal state; rider binds to the matched wave and reacts by position
  (head/pocket, shoulder, tail); two-level set randomness, fixed good first
  set. Wyatt playtested: wave-shape direction approved.
- Opening-wave readability landed: first readable wave 9.57s -> 4.57s, lull
  capped, CPU/GPU face-onset parity bug fixed (rendered wave must be the
  gameplay wave — same equation, always).
- Sit-body (deck-anchored legs), interrogate fixes, twin-streak/calm-ring
  foam fix, and the settled rounded 3D liquid logo (bottom-left, hover
  bubble-enlarge, click to GitHub; board logo) are on main/preview.
  **Logo work is Lucy's own — do not dispatch or redesign it.** Slogan is
  undecided; do not pick one.
- Camera-stabilization/gimbal merge `0be80ab` broke rendering (gradient
  only) and was **reverted in `cb309e9`**. Branches `fix/camera-stabilization`
  and `gimbal-decouple` are kept. Re-merge only after screenshot acceptance:
  player-view, phone portrait AND landscape, noon and night. Gimbal-stable
  riding camera + arm motion decoupled from board speed is still wanted;
  the implementation is what failed.

## Harsh acceptance: still FAILING (player view)

Latest harsh check on the rendering preview: no breaking wave visible at
capture, board reads as a beige slab, stubby/mitten hands, sparse snow-like
foam. Wyatt's standing FAIL list: hands, sitting body, board; wave must
close out into a long, impactful whitewater zone with its own texture/state
that decays gradually (never suddenly disappear, never shrink back to calm
green), and crossing a wave needs a clear drop so it reads as a raised
strip, not sea level rising. Riding camera still unsatisfying. No white
foam ring around the board on calm water; no twin sun-reflection streaks
after pop-up.

## Pending decision #1: wave spacing params (do not silently land or drop)

Wyatt's playtest: in-set gaps of 8-14s read fake (shorter than the swell
period). An uncommitted change set `waveGapMin/Max 12/18`, `lullMin/Max
30/55` in `src/params.ts`. It is preserved outside the repo at
`~/workspace/inwave-params-wyatt-playtest.patch` (against an older base —
apply the values manually, not `git apply` blindly). Current main has
8/14 and 15/23 because the opening-wave lane capped lulls for readability
(longest arrival gap asserted ~23s). These two directions conflict and
need a reconciled design (e.g. fixed readable opening set, realistic
spacing after) with re-measured test numbers, then Wyatt confirms the feel
on his phone. Propose first; his playtest verdict decides.

## WorkBuddy swarm state (the other execution channel)

- Three WorkBuddy accounts swarm in parallel lanes; Lucy supervises,
  collects by file ownership, merges to main, deploys preview only, harsh-
  tests player-view, refills lanes. A 30-minute recurring check does this.
- At handover: **0 lanes running.** All three accounts are below Wyatt's
  800-point paid floor (about 705 / 484 / 739) and free-model quotas are
  429-limited until 2027-01-02 morning/afternoon. Queued briefs: hands
  (account 1), cam-fix (account 2), metrics + badge (account 3);
  interrogate / whitewater / perf briefs are ready to dispatch after the
  quota reset. Kimi is permanently fired — never dispatch it.
- If you (OpenCode) implement directly instead: one branch per task, never
  edit files a running lane owns, and follow the same merge gate — script
  test first, typecheck, fast suite, build, preview deploy only, harsh
  player-view check (portrait + landscape), then report. Do not zip-dispatch;
  everything goes through GitHub branches and main.

## Rules digest (full text in AGENTS.md)

- Intuitive controls only, no memorised gestures: pull down sit; pull-hold
  ~0.8s smooth auto-turn then prone; swipe up chase/prone; locked-on
  left/right = head-check + slight angle only; standing swipes move the
  camera proportionally with slow body/route alignment; kick out only on a
  sustained over-turn past the exit angle with grace period.
- Physics-first: fix the wrong algorithm layer, never patch over it. Every
  animation/motion binds to wave-model parameters with researched
  thresholds. Movement inertia: input guides, never instantly controls.
- Wave continuity is a hard rule (see whitewater above). One input only.
  All feel parameters tunable via `?tune`, defaults right out of the box.
- Free models first, then low-price; stop paid models below 800 points on
  a WorkBuddy account; report spend. Never commit secrets or paste tokens.
- Reports to Wyatt lead with what the new version added/fixed and what he
  should retest. Keep chat answers short; repo content in English, chat
  with Wyatt in his language (Chinese/English mix).
- Shutdown protocol every session: update `STATE.md`, append
  `journal/YYYY-MM-DD.md`, tick `ROADMAP.md`/tasks, commit saying why,
  leave the tree green or say exactly why not in STATE.md.

## Suggested first moves

1. Confirm the baseline above and report status + next step to Wyatt
   before changing code.
2. Propose the wave-spacing reconciliation (pending decision #1).
3. Cam-fix from `fix/camera-stabilization` behind the screenshot gate.
4. Hands / sitting body / board visual quality; whitewater zone.

## OpenCode specifics

You run on Lucy's VM; Wyatt dispatches from his phone. Default model is
dl.new free DeepSeek V4.1 Flash (GLM 5.3 Flash and Hy4.1 Flash are also
configured). Work in `~/workspace/inwave-repo`. If Wyatt asks for a pairing
link, Lucy generates it with `opencode pair --remote` (one-time, 5 minutes).
