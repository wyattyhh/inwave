# Deploy every passed milestone to the inwave.cc homepage

## Context
Spec 001 originally kept the game on preview URLs and replaced the inwave.cc root homepage only at the final milestone (M5). During slice 1.1, Wyatt changed this.

## Decision
Wyatt (2026-12-30): after every milestone, push it to the domain's main page.

Each milestone that passes Wyatt's playtest gate deploys to the inwave.cc root homepage. Work in progress between milestones stays on Cloudflare Pages preview URLs. M1's gate therefore replaces the current wave homepage; M2–M5 update the live page step by step.

## Consequences
- The live homepage is always the latest passed milestone; each milestone is tagged in git so rollback is redeploying the previous tag.
- Cloudflare Pages production wiring (repo → Pages → inwave.cc root) is part of slice 1.7, before the M1 gate.
- Spec, plan, tasks, AGENTS, README, and ROADMAP deployment wording updated to match.
