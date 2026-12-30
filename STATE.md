# State

> Updated at the end of every working session. This is the single source of truth for "where are we".

## Now
- Phase: M1 in progress; slice 1.1 scaffold done and verified 2026-12-30; next is slice 1.2
- Active spec: `specs/001-inwave-homepage/spec.md`
- Last verified: slice 1.1 — typecheck, 3 tests, build green; bundle 129.5KB gzip of 300KB budget (Three.js WebGLRenderer stub); dev server serves index and bundle. WorkBuddy gateway restarted after a VM deployment stopped it; DeepSeek review of the scaffold config caught the tune-chunk budget counting, fixed.

## Next
1. Slice 1.2: parameters, seeded RNG, time-of-day colour (pure modules + unit tests). Slice 1.3 wave-field core can follow; 1.4 scene in parallel after 1.2.
2. Milestone gates M1-M5 each need Wyatt's playtest nod.

## Blocked / open questions
- Spec proposed defaults remain working assumptions in the tunable parameter set until Wyatt tunes/freezes them (set rhythm, palette, board look, sun curve, sound toggle placement, corner identity, first-visit hint).

## Recently done
- 2026-12-30 — Project defined point by point with Wyatt; repo created; constitution, spec, plan approved; task slices written. Three.js accepted, budget 300KB gzip / 2s first frame.
