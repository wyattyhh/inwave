# State

> Updated at the end of every working session. This is the single source of truth for "where are we".

## Now
- Phase: M1 complete on the Kimi base (Wyatt verdict 2026-12-30), at the gate — preview deployed, awaiting his nod before deploying to inwave.cc root
- Active spec: `specs/001-inwave-homepage/spec.md`
- Last verified: M1 slices 1.1–1.7 — typecheck green, 16 tests pass, bundle 137KB gzip of 300KB (tune chunk 1KB lazy, excluded). Preview live at https://preview.inwave-d3e.pages.dev (branch preview; production inwave.cc untouched). Temp Cloudflare tokens minted for deploy and deleted after use, confirmed.

## Next
1. Wyatt playtests the M1 preview (screensaver: prone, sets, time-of-day colour). On his nod: deploy to inwave.cc root, tag m1, start M2.
2. Agent scorecard judgement after M1 (keep / shrink / drop specialists).

## Blocked / open questions
- Spec proposed defaults remain working assumptions in the tunable parameter set until Wyatt tunes/freezes them (set rhythm, palette, board look, sun curve, sound toggle placement, corner identity, first-visit hint).

## Recently done
- 2026-12-30 — Project defined point by point with Wyatt; repo created; constitution, spec, plan approved; task slices written. Three.js accepted, budget 300KB gzip / 2s first frame.
