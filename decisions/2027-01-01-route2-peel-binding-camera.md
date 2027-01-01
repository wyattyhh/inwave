# Route 2 — Peel-relative rider binding + wave-frame riding camera (2027-01-01)

## Context
The rider was steered/placed in world/player coordinates, so the pocket was
implicit and frame-rate / peel-speed changes could drift the relationship to
the breaking front. The riding camera used a world/board-attached first-person
frame and did not specifically frame the pocket and upcoming face in both
portrait and landscape.

## Options considered
1. Spring the rider in world x/z toward an analytic pocket point computed from
   the wave each frame. Simple, but a live peel-speed change moves the target
   discontinuously and the camera stays world-axis.
2. Bind in the wave's peel-relative frame (offset ahead of the advancing peel
   front + face height), with continuous zone weights and an exact exponential
   spring gated by rail/trim, and compute camera framing in the same wave frame
   with portrait/landscape parameter sets. Chosen.
3. Hard-pin the rider to the pocket offset. Rejected: steering could no longer
   change the trajectory and a passive rider would camp in the pocket.

## Decision
- `src/rider-binding.ts` owns peel-relative coordinates (`peelOffset` ahead of
  the front, `peelProgress`, `faceHeightM`), blended pocket/shoulder/tail
  weights (`rideZoneBlend`), hysteretic labels (`classifyRideZone`), zone
  effects (`rideZoneEffects`), and `stepRiderBinding`.
- The peel front integrates from the previous frame's peel speed, so a live
  peel-speed change never teleports the coordinate; the spring uses an exact
  exponential with a speed cap. Binding gate = idle grip + active rail/trim
  grip, clamped by heading toward the peel; cutback softens it, kick-out /
  grace over-turn unbinds it completely. A passive rider still drifts into the
  tail and loses the wave naturally.
- Zone effects blend smoothly: pocket adds speed/grip/control; shoulder adds
  mild drag and softer grip; tail adds strong drag, low grip and reduced
  steering authority. Tail is a distinct partition from pocket (not a partial
  pocket blend).
- `src/ride-camera.ts` computes the riding camera in the wave frame: wave yaw
  along the peeling shoulder, key points for rider/pocket/upcoming face, a
  safe-margin solver, and `stepRideCamera` first-order exact damping with a
  separately damped orientation blend. Portrait and landscape have independent
  look-ahead, zoom, damping and safe-margin parameters.
- `src/riding.ts` / `src/surfer.ts` apply the binding correction along the
  peel axis after locomotion; `src/scene.ts` blends the wave-frame camera in
  with `rideBlend`; `src/main.ts` passes ride/zone state and exposes it under
  `?review`. `?tune` exposes all 20 new parameters with defaults.

## Consequences
- All 20 parameters are in `DEFAULT_PARAMS` and `TUNE_CONTROLS` (m45 contract).
- Existing turn/kick-out tests stay green; kick-out zeros gate/delta and
  returns the camera to non-riding behaviour through the existing blend.
- Zone blend fix: the tail side suppresses pocket weight, so deep whitewater
  is pure tail (grip/control/speed effects stronger than a half-pocket mix).
