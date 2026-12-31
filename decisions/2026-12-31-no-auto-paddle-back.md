# No automatic paddle-back; the player paddles out manually

Wyatt, 2026-12-31 (owner, supersedes the automatic two-stroke paddle-back from M4).

## Decision
Remove every auto paddle-back path. After a miss (too-early ease-off), a ride
exit, or a whitewater encounter (push-over / turtle-roll / wipeout), the
surfer stays exactly where the water left them: prone, coasting down by the
normal glide inertia, then resting. There is no return trip, no anchor snap,
no `paddleBack` state; the player paddles back out manually by dragging
forward while prone (the prone-first hold scheme stays as decided).

## Consequences
- `PaddleBackState`, `stepPaddleBack`, `AUTO_STROKES` and `lineupX/lineupZ`
  are gone from `src/surfer.ts`; the chase ease-off ends prone in place.
- Idle LINEUP / PADDLE never drifts (settle invariants in the soak audit).
- The PADDLE pose is now also a rest state (screensaver prone), like LINEUP.
- Encounter recovery keeps the displaced position (no repositioning).
- `catchActive` gating ensures passive rest (LINEUP / sitting / pivot /
  READY) never latches a catch, so resting on a leftover face cannot
  ghost-pop-up.
