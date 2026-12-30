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

## Running tally

- Calls: 3 (1 infra, 2 work)
- Work outcomes: 0 accepted as-is, 1 edited, 1 rejected
- Credits spent on work: 0.13 known, plus one failed translation batch

## Judgement after M1

At the M1 gate, Wyatt and Lucy review this table and decide:

1. **Keep** — specialists continue per slice as planned.
2. **Shrink** — specialists only for second-opinion reviews and visual variants; Lucy writes all core code.
3. **Drop** — Lucy does everything; credits saved for other uses.

Criteria: acceptance rate, time saved vs cost across M1 slices, credits per landed slice, and whether the practice value (professional multi-agent management training) still justifies any overhead.
