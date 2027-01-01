# Spec 003 — Camera/arm decoupling + gimbal

Owner brief: AGENTS.md "Camera/arm decoupling + gimbal" (Wyatt, 2027-01-01
18:24-18:27). No tech choices here.

## Problem

1. Swipe-set look angle must hold with no pull-back/spring-back; the body
   aligns to the set angle on its own slow clock.
2. During the turn-around the camera must rotate with the body (yaw tracks
   body heading smoothly, never lagging into a pullback).
3. Paddle arm animation is currently coupled to board speed/inertia and the
   two arms share one phase. Arms must match the PLAYER INPUT rate directly,
   decoupled from board acceleration/inertia, and the left/right arms must be
   decoupled from each other (independent phase/rate per side).
4. The standing/riding camera must act like a chicken-head gimbal: horizon
   level (roll compensated), pitch/yaw stabilized against board bobbing and
   tilt, while still following intended heading changes. No dizziness.

## User stories

- US-1 (swipe sets angle): As a standing rider, I swipe left/right; the look
  angle I set stays exactly where I left it after release (no elastic return).
  The body and route slowly turn to that angle.
- US-2 (turn-around camera): As a rider turning around, the camera turns with
  my body — smooth, no lag-and-snap-back.
- US-3 (input-rate arms): As a paddler, my arms stroke at the cadence my input
  asks for. The board speeding up or slowing down (inertia) never changes my
  arm cadence. Each arm has its own cycle: alternating strokes by default, and
  a one-sided input drives only that arm.
- US-4 (chicken-head camera): While standing/riding, the horizon stays level
  and the view steadies against board pitch/roll/bob; I can still turn my head
  to the intended heading without dizziness.

## Acceptance criteria

- AC-1 (angular velocity, no pullback): after a swipe sets the look angle and
  releases, the angular velocity toward the old angle is ~0 (stated epsilon),
  the look holds the set angle, and the body/route angular velocity converges
  to zero AT the set angle (converged within stated tolerance).
- AC-2 (camera follows body in a turn): during a sustained body turn the
  camera's yaw angular velocity follows the body's yaw angular velocity within
  a stated tolerance, monotonically (no pullback), with no overshoot at the
  end of the turn.
- AC-3 (horizon stability): while standing, with board roll/pitch
  perturbations applied, the camera horizon roll error stays within a stated
  small tolerance; the camera pitch holds the intended pitch within a stated
  tolerance (board pitch never reaches it).
- AC-4 (arm input rate): the arm stroke rate matches the input cadence within
  a stated tolerance regardless of board velocity/inertia; changing one arm's
  input rate changes only that arm (the other arm's rate and phase trajectory
  are unaffected).
- AC-5: full existing suite + new assertions green (`npm test`), typecheck
  clean.

## Out of scope

- New gestures / input redesign (one input rule stands).
- Wave physics, rendering, audio.
- Prone/sitting camera behaviour (unchanged; gimbal engages with standing).
- Third-person monkey camera (unchanged except shared stroke phase source).
