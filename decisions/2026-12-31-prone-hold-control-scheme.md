# Prone-first hold-based control scheme (supersedes sit-idle + auto-chase)

Wyatt, 2026-12-31 (owner, refines the 2026-12-30 product-shape input scheme).

## Decision
The default pose is PRONE on the board facing the sea (zen idle, breathing /
bob). This supersedes the sitting-start lineup and the automatic catch paddle.

- Drag FORWARD (up) while prone = paddle strokes; move/position in the lineup
  (diagonal = angled positioning).
- Drag BACKWARD and HOLD while prone: at ~0.8 s hold the surfer sits up on the
  board facing the sea; kept held to ~2.5 s total it commits to the seated
  pivot turn (weight shifts BACK, nose rises high out of the water, tail
  sinks, surfer rotates board+body around to face shore - a seated pivot, not
  flipping the board). Release in between = stay sitting. Release before the
  sit-up threshold = nothing.
- Sitting + drag back held commits the pivot after a short hold
  (~0.9 s). Sitting + drag forward = lie back down prone paddle pose.
- Subtle hold-progress feedback (weight shifting back, nose starting to lift)
  so the player feels the thresholds - no UI bar. Thresholds live in ?tune
  (`sitUpHold`, `turnHoldProne`, `turnHoldSitting`).
- After the pivot completes (facing shore) the surfer waits in READY: the
  chase does NOT auto-start. A forward drag starts the catch paddling
  (hard paddle + kick); left/right drag during the chase still angles the
  takeoff line; a pull back aborts (turn back seaward to sitting).
- The catch window stays generous (easy-catch tuning runs in parallel; the
  hidden `catchGenerosity` path is untouched).

## Consequences
- New states `SITTING` and `READY` in the state machine; `TURN_COMMIT_ANGLE`
  (release-based commit) removed - commit is hold-time based.
- `LIE_DOWN`/`CHASE` are now player-started (from READY), still hands-free
  once started; abort and too-early/too-late paths unchanged.
- Paddle-back settles prone; LINEUP idle is the prone zen pose.
- Pose gains a `pivot` blend (hold feedback ramps it, the pivot holds it
  high); the scene lifts the board nose and shifts the rider back with it.
