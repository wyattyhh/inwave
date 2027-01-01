# Intuitive chase controls — one gesture, one meaning (2027-01-01)

## Context
AGENTS.md (Wyatt, 2027-01-01 16:19) states the intuitive-controls principle:
every operation must be readable by instinct, with no memorised gestures:
*sit->prone = swipe up; pull down = sit up / turn-around hold 0.8 s continuous
turn then auto-prone; swipe up prone = sprint chase; locked-in chase
left/right = head look + angle takeoff only; abandon = pull-down hold turn
back.* Reject any gesture mapping that needs explanation.

Most of that mapping was already in the codebase (the prone hold scheme of
2026-12-31 plus the owner steering model of 16:12), but two parts were missing
or implicit:

1. The gesture rules were inlined in the 900-line `stepSurfer` orchestrator:
   the hold threshold, the gesture consumption and the turn direction were not
   reachable as a unit, so they could not be asserted directly.
2. The automatic turn had no body read. The AGENTS line asks for the turn to
   wave the *opposite* arm; nothing implemented that, so the pivot read as a
   board rotation with a frozen rider.

## Options considered
1. Leave the gesture logic inline and only add assertions against `stepSurfer`.
   Cheapest, but the rules stay buried in the orchestrator and every new
   gesture needs another inline branch there.
2. Extract the gesture rules into a pure module (`src/gesture-machine.ts`)
   that owns the hold threshold, the gesture consumption and the turn
   direction, and have the orchestrator consume it. Chosen.
3. Replace the gesture scheme with a new button/multi-touch scheme. Rejected
   out of principle: constitution 5 (one input only) and the owner's
   "no memorised gestures" rule.

## Decision
- `src/gesture-machine.ts` is the single owner of the chase gesture state
  machine. It is pure (no DOM, no Three.js, no wave field):
  - `classifyChaseGesture` maps a drag sector to `idle | pull | sprint |
    sideways`.
  - `stepChaseGesture` holds the hold timer, the 0.8 s threshold
    (`TURN_HOLD_SECONDS`, mirrored by `params.turnHold`), the consumption of a
    committed gesture and the direction of the turn.
  - `turnSignToward` / `turnWaveArm` derive the signed turn direction from the
    shortest path and the arm that balances it.
- The gesture rules themselves are unchanged from the owner's 2026-12-31 scheme:
  - pull down -> sit up on the input frame (a body action, no ramp);
  - the same continuous pull held for 0.8 s -> the continuous automatic turn,
    which is uninterruptible and always ends in the automatic prone lie-down;
  - releasing before the threshold cancels the hold (no turn, the surfer stays
    sitting facing the sea);
  - swipe up -> sit -> prone; prone facing shore -> the sprint / catch paddle;
  - locked in (READY / LIE_DOWN / CHASE), left/right -> head look and the
    automatic profile takeoff angle only; the swipe never reaches the
    movement layer, so it can never steer the board or twist the body;
  - a fresh pull while locked in -> abandon: turn back to the sea and settle
    sitting.
- The automatic turn now waves the arm OPPOSITE the turn direction: a shore
  turn is a right turn, so the LEFT arm waves; the turn back to the sea is a
  left turn, so the RIGHT arm waves. The wave lives in the pose layer
  (`waveArm`, `waveArmSide`, `wavePhase`), is rendered by the arm rig and
  fades out when the surfer auto-lies prone.
- `src/state-machine.ts` keeps the physical states; the gesture machine never
  moves the board itself — it only reports intent to the orchestrator, which
  stays the sole owner of the board heading.

## Consequences
- The gesture rules are now unit-testable in isolation and the orchestrator
  shrinks; `test/chase-controls.test.mjs` asserts every transition of the
  scheme (including the invalid / no-op ones), the 0.8 s threshold, the turn
  timing and the turn direction.
- `SurferState` gained `turnSign` (the signed direction of the committed turn);
  it is the single source of truth for which arm waves.
- The wave arm is visual; it obeys the movement-inertia rules (continuous
  blend, no snap, exact bone lengths, mirrored left/right).
