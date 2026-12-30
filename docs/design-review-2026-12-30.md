# Design review — adopted points (2026-12-30)

External review Wyatt endorsed. Adopted into the plan:

## Highest principle (under the north star)

Natural continuity over input responsiveness. Every object follows
its own continuous movement law. Input changes movement intent, not
state directly. Actions evolve from the current actual state, intent
may change mid-way, no instant state switches for responsiveness.
But continuity must not cost playability: physics parameters, inertia
and interaction windows are designed together so reasonable play can
influence the outcome, keeping real uncertainty.

## Wave quality is multi-parameter, never one score

Peel angle (closeout tendency), height, peel speed, steepness,
shoulder length, consistency stay independent. Players learn by
reading waves, not by a hidden quality score. Wave scarcity is
natural variation, not a difficulty curve: closeout / weak / average
/ good / exceptional, good waves ~35% (tunable).

## Geometry vocabulary

Peak (where breaking starts), breaking front (advancing peel line),
shoulder (unbroken rideable part), whitewater (broken part). Initial
wave geometry is fixed in world coordinates; the breaking front
advances along the peel direction. Player movement never moves wave
geometry.

## State machine (physical states, not level flow)

LINEUP -> POSITIONING -> TURNING -> PADDLE -> TAKEOFF -> RIDING.
Interruptible throughout; the wave does not wait. Intent, Locomotion,
Pose and WaveInteraction are separate state layers (release input =
Intent idle while Locomotion still decelerates).

## Catch window, not collision

Catch requires: correct face zone, board heading aligned, enough
forward speed, wave propulsion establishing sustained motion, inside
the effective window. Three phases: approach (board starts
accelerating), propulsion established (stable relative speed),
takeoff (auto pop-up). Hidden catchability parameter for tuning
only, never shown. Inertia vs window conflict is solved by wave
speed + window + paddle capability together, never by removing
inertia. Peel speed correlates with catch difficulty.

## Input semantics

Drag is continuous: distance = intensity, direction = target
direction, speed = intent change rate, release = gradual release.
Pointer Events, no page scroll on touch. Gaze leads, body follows
with delay, board heading follows by inertia — cutback meaning comes
from this lag chain.

## Feedback and environment

No penalty does not mean no missed-wave feeling: environmental
feedback only (wave passes, breaks, dissipates; whitewater push).
Visual time and physics time fully separated; continuous solar
interpolation, smooth on clock jumps; night keeps wave readability
via moonlight highlight, never by changing wave geometry.

## Coordinate systems

World (waves, reef, shore fixed), player (board position), camera
(first person), wave-local (peak/peel/shoulder). Player is not glued
to origin with waves orbiting them. Each wave has a lifecycle
(Approaching -> Forming -> Peeling -> Closing -> Dissipating), a
world ID and fixed parameters.

## Clarifications written into spec

- No-drift = lineup anchoring state, not absolute stillness everywhere.
- Nose-on-water = normal buoyancy posture; extreme waves have
  special postures (turtle roll, duck dive, pearl).
- Auto pop-up triggers on established propulsion, not wave contact.
- Board parameters (paddle acceleration, glide drag, catch speed,
  turn response) derive from the 7'8" funboard as one consistent
  physical character.

## Prototype gates before full build

P01 wave geometry/peel in one analytic equation set (largely M1).
P02 paddle + catch window feel (M2/M3 boundary — the make-or-break).
P03 first-person riding gaze/body/board lag + cutback (M3).
