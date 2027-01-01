# Spec 002 — Intuitive chase controls

> Status: implemented on branch `chase-controls` (base `e4c757a`, main at
> 2027-01-01 17:31 CST). Basis: AGENTS.md commit `cf9abd6`, "Intuitive
> controls principle" (Wyatt, 2027-01-01 16:19) and the owner steering model
> (16:12). Everything here is an owner rule, not an agent proposal.

## What this is

The chase - the moment between "I want that wave" and "I am riding it" - is
driven by one continuous pointer drag. This spec pins down exactly what each
gesture does, so the player never has to learn a mapping: the same gesture
always means the same thing, in every state.

## The gestures

| Gesture | Meaning | Where it applies |
|---|---|---|
| Pull down | Sit up | Prone (LINEUP / PADDLE / POSITIONING) |
| Pull down, held 0.8 s | Continuous automatic turn, then the surfer lies back down prone | Prone and sitting |
| Release before 0.8 s | Nothing turns; the surfer stays sitting facing the sea | Sitting |
| Swipe up | Lie back down prone | Sitting |
| Swipe up | Sprint / catch paddle | Prone, facing shore (READY) |
| Left / right | Look back with the head only | Locked in (READY / LIE_DOWN / CHASE) and riding |
| Pull down | Abandon the shoreward line: turn back to the sea and settle sitting | Locked in |

## Rules

1. **Pull down = sit up.** The body answers the swipe on the input frame (no
   slow ramp). The board keeps only its own speed and heading inertia: the
   sit-up never turns the board.
2. **Pull + hold 0.8 s = one continuous automatic turn.** The same continuous
   pull builds the hold; at the threshold the seated pivot commits and runs
   to completion on its own (no segmented stop, uninterruptible). While it
   runs, the arm opposite the turn direction waves - the outside arm balances
   the rotation. When the turn completes the surfer automatically lies back
   down prone, facing shore.
3. **Swipe up = sit -> prone; prone facing shore = sprint chase.** From
   sitting the swipe up lies the surfer back down on the board; from the prone
   shore-facing state it starts the lie-down kick and the hands-free catch
   paddle.
4. **Locked in, left/right = head look + takeoff angle only.** The horizontal
   drag glances the head back over the shoulder; the takeoff line stays the
   automatic board-profile angle (15 deg for the funboard reef, capped at 30
   deg). The swipe never reaches the movement layer: it cannot steer or turn
   the board and it cannot twist the body.
5. **The pull-hold abandons.** A fresh pull while locked in turns the board
   back to the sea and settles sitting facing it. The turn-back is a left
   turn, so the RIGHT arm waves. Releasing the pull before the threshold
   cancels the automatic turn instead.

## Out of scope

- Any new input device (constitution 5: one input only).
- Any change to the wave field, the catch window or the ride.
- Changing the automatic profile takeoff angle.
- A player-chosen turn direction (the turn-around is one gesture, one way).

## Acceptance criteria

- The gesture machine is a pure module with no DOM, Three.js or wave-field
  dependency.
- Every transition in the table above has an automated assertion, including
  the invalid / no-op transitions (a horizontal drag, an up swipe, the
  pop-up, a consumed gesture, a zero-length step).
- The 0.8 s threshold is asserted: no turn before it, the turn on it.
- The turn is asserted continuous: the heading only moves one way, never
  snaps, stays inside the rate cap, and takes real time.
- The turn direction is asserted: the shore turn turns right and waves the
  LEFT arm; the turn back turns left and waves the RIGHT arm.
- The full suite stays green and the bundle stays inside the 300KB gzip
  budget.
