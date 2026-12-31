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
