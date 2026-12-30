# Agent scorecard — is the multi-agent setup earning its place?

Wyatt asked (2026-12-30) whether the DeepSeek/Kimi specialist models work better than Lucy doing everything alone. Instead of guessing, every specialist call is scored here, and the setup is judged on this data after the M1 gate: keep it, shrink it to review-only, or drop it.

## How to score

One row per specialist call (or parallel batch for one slice):

- **Outcome**: `accepted` (landed as-is), `edited` (landed after Lucy's changes), `rejected` (thrown away, Lucy redid it)
- **Time**: `saved`, `neutral`, or `cost` — judged honestly at landing time, including context-packing and review overhead
- **Credits**: WorkBuddy credits spent, from the gateway usage report

## Scorecard

| Date | Slice | Model | Task | Credits | Outcome | Time | Notes |
|---|---|---|---|---|---|---|---|
| 2026-12-30 | infra test | DeepSeek V4.1 Flash + Kimi K3.2 Flash | Parallel ping, reply OK | 0 / 0.01 | accepted | neutral | Proved parallel calling works; both <1s |
| 2026-12-30 | docs | DeepSeek V4.1 Flash | Translate wave-research.md to English (4 parallel chunks) | unknown (one chunk 503) | rejected | cost | Output bloated and still largely Chinese; Lucy retranslated the whole report |
| 2026-12-30 | 1.1 | DeepSeek V4.1 Flash | Review scaffold config files | 0.13 | edited | saved | Caught a real bug (lazy chunks counting against the visitor budget); answer truncated after spending its token budget on thinking, but the catch landed |
| 2026-12-30 | 1.3 | DeepSeek V4.1 Flash | Review wave-field maths | 0.45 | edited | neutral | Thinking dump truncated again, but two valid catches (break-start discontinuity, face factor not scaled by ridge) fixed with regression test; review overhead roughly ate the saving |
| 2026-12-30 | 1.4 | Kimi K3.2 Flash | Visual design brief for shaders | 0.13 | edited | saved | Six concrete techniques, five adopted (quantised bands, threshold glitter, subsurface rim, horizon fog, dithering); fast, on-brief, no truncation |
| 2026-12-30 | M1 redo | Kimi K3.2 Flash | Whole M1 implementation, 4 parallel files vs fixed contract | 4.95 | edited | neutral | Complete building implementation in ~1 minute of calls; 32 strict-null type errors needed mechanical fixes; one 503 retry; no tests. Visual verdict pending (docs/m1-comparison.md) |

## Running tally

- Calls: 9 (1 infra, 8 work)
- Work outcomes: 0 accepted as-is, 4 edited, 1 rejected (M1 redo counts as one edited batch)
- Credits spent on work: 5.66 known, plus one failed translation batch

## Judgement after M1

At the M1 gate, Wyatt and Lucy review this table and decide:

1. **Keep** — specialists continue per slice as planned.
2. **Shrink** — specialists only for second-opinion reviews and visual variants; Lucy writes all core code.
3. **Drop** — Lucy does everything; credits saved for other uses.

Criteria: acceptance rate, time saved vs cost across M1 slices, credits per landed slice, and whether the practice value (professional multi-agent management training) still justifies any overhead.

| 2026-12-30 | M1 fixes | Kimi K3.2 Flash | Logo/water-contact/arms/face-contrast diff | 6.33 | edited | cost | Full-file rewrite truncated at token limit; diff retry malformed/truncated; hunks applied manually by Lucy. Lesson: small exact-replacement tasks only |
| 2026-12-30 | M1 fixes | DeepSeek V4.1 Flash | Wave-presence logic fix | 2.2 | rejected | cost | Output truncated to a 48-char fragment (thinking budget). Re-dispatched to Kimi: scheduling fix landed cleanly (2.77 credits) |
| 2026-12-30 | ocean | Kimi K3.2 Flash | Deeper/real ocean surface, exact-replacement JSON | 0.65 | edited | saved | 5/5 replacements applied cleanly; new dispatch format works |
| 2026-12-30 | ocean rounds 2-3 | Kimi K3.2 Flash | Palette/chop/framing/foam fixes | 4.42 | edited | cost | Harsh tests still failing: cream foam plane foreground, wave unreadable. Then WorkBuddy 429 rate limit |
| 2026-12-30 | foam fix (agent mode) | Kimi K3.2 Flash via WorkBuddy web | Full task: clone, fix, self-test, diff delivery | 172.34 | pending retest | cost | 1h1m. Root cause found: GLSL pow(negative,2) NaN discarding sea triangles. Diff applied cleanly, typecheck/build pass locally |
| 2026-12-30 | wave/arms fix (agent mode) | Kimi K3.2 Flash via WorkBuddy web | Wave readability, arms contact, waterline foam | 163.05 | pending retest | cost | 1h4m, diff applied cleanly, build 155.6KB gzip |
| 2026-12-30 | round 3 hands/wave (agent mode) | Kimi K3.2 Flash via WorkBuddy web | Hands enter water, wave readable t=26 | 101.09 | pending harsh retest | cost | 38m34s, diff applied cleanly, typecheck/test/build 156.0KB gzip pass, preview deployed. Then paused for design-review reorganisation; round 4 not dispatched |
| 2026-12-30 | direct visual spike | Lucy herself | Board/hands/ocean/wave one-prompt spike at spike.inwave-d3e.pages.dev | 0 | pending Wyatt verdict | saved | Isolated copy, main/preview untouched, ~20min |
| 2026-12-30 | direct visual spike verdict | Lucy herself | 3 iterations harsh FAIL (only no-grid passed) | 0 | rejected by Wyatt | cost | Wyatt: stop spike, keep original architecture (manager + DeepSeek logic / Kimi visual). Spike stays isolated at spike branch, not merged |
