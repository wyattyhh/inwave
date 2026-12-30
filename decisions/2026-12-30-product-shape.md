# Product shape (Wyatt's point-by-point decisions, 2026-12-30)

## Context
The inwave.cc homepage becomes an HTML surfing game. Everything below is Wyatt's own decision; the agent only asked questions and recorded answers.

## Decision
- The game is wave selection: first-person prone, judge good waves from distant glitter, turn and chase, ride along the shoulder, paddle back to the lineup. Normally a wave cannot be caught; only a well-judged one can.
- Reef break, reference Baby Reef in Sanur, Bali; only sea and horizon; fixed right-hander first, with a parameter hook for a later switch.
- One input: mouse hold-drag / touch drag. Up paddles, down turns (full animation, interruptible, stops at the intermediate angle, disconnects on completion so a fresh push up is needed to chase), sideways adjusts position. While riding, the mouse controls gaze direction and the board follows the gaze; catching triggers an automatic pop-up with a raised viewpoint and feet visible looking down.
- No rules, no failure, no score, no difficulty curve. Lying prone watching waves as a screensaver is a valid state. Minimal, relaxing, no start and no end, no psychological pressure (the north star).
- Real time only (rough browser-clock solar curve), always sunny, no clouds, the sun itself not drawn; night is moonlight plus stars with a brightness floor.
- Mid-length board: push over small waves, turtle-roll big ones. No drift; after being pushed, the surfer auto-paddles back to position.
- Parameters tunable via a `?tune` panel; agents propose defaults, Wyatt tunes them.
- Instant open: calm sea and surfer first, waves render after. Corner keeps inwave, the GitHub address, and his name. Procedural ocean sound, click to toggle.
- Public repo named inwave; purely for fun but run with the most professional project management as practice; Lucy orchestrates WorkBuddy multi-agent division of labour (five roles, milestone acceptance gates).
- All repo content in English.

## Consequences
- Spec 001 follows this record. Ideas that conflict with it amend this record first, with Wyatt's approval.
