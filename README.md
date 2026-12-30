# inwave

Somewhere in the wave.

The inwave.cc homepage is a first-person surf-selection game: prone on a mid-length board, drifting in the lineup of an offshore reef break, judging by glitter and wave shape which wave is worth chasing — then turning, paddling, standing up to ride the shoulder, and paddling back out. No score, no failure, no start, no end. When you do not feel like surfing, it is a screensaver for watching waves.

## How this repo is run

Spec-driven, agent-operated, owner-decided:

- `AGENTS.md` — the contract every AI agent follows
- `.specify/memory/constitution.md` — non-negotiable principles (the north star: minimal, relaxing, no pressure)
- `specs/` — feature specs, plans, task breakdowns (Spec Kit workflow)
- `STATE.md` — current status, updated every session
- `ROADMAP.md` — milestones M1–M5, each gated by the owner playing it
- `decisions/` — decision records
- `journal/` — dated work log
- `docs/` — research (wave generation algorithms, how surfers read waves)

## Deployment

Cloudflare Pages from this repo. Preview URLs for work in progress; every passed milestone deploys to the inwave.cc root homepage.
