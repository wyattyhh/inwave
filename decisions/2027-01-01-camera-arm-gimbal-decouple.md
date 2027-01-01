# 2027-01-01 — Camera/arm decoupling + gimbal

Owner brief: AGENTS.md "Camera/arm decoupling + gimbal" (2027-01-01 18:24-18:27).
Implemented on branch `gimbal-decouple` (base `1a63260` = main).

## Decisions

1. **Arm stroke frequency = the input cadence, exactly.** New pure module
   `src/arm-stroke.ts` owns per-arm stroke state (independent phase + rate per
   side). The rate is taken directly from the input cadence command
   (`LocomotionState.armRate` = `strokeCadence(throttle)` while manually
   paddling; `AssistDrive.armRate` prescribed for auto-chase). Board speed /
   acceleration / inertia are NOT inputs to the arm rate anywhere in the
   chain — the old scene cadence folded in board speed (`0.12 * speed`) and
   effort, which let inertia speed up and slow down the arms; that formula is
   gone. Stroke AMPLITUDE still eases with posture/effort (docs/
   movement-inertia.md: animation varies continuously with the movement
   state) — amplitude is not rate.
2. **Left/right arms decoupled.** Alternating is the default (half-cycle
   offset, left 0.5 / right 0); each arm advances at its own input cadence
   and a one-sided input strokes only that arm. The shared `mov.strokePhase`
   + `mov.armOffset` coupling in the scene is replaced by the per-arm state.
3. **Chicken-head camera gimbal.** New pure module `src/camera-gimbal.ts`:
   while standing/riding the roll cancels the board-roll disturbance exactly
   (horizon level, feed-forward — no observer lag), the pitch follows the
   intended look only (board pitch/bob are structurally not inputs), and the
   yaw follows the intended heading with zero added lag — while turning (the
   turn-around) it TRACKS THE BODY HEADING through a single-pole exponential
   (critically damped: converges, never overshoots, never springs back).
   Prone/sitting keeps the existing sway (the gimbal engages with the standing
   blend only). The head-only glance still adds on top of the gimbal yaw and
   never feeds its body tracking.
4. **Arrival settle (steering/body brake law).** The discrete sqrt-brake law
   in `src/steering.ts` / `src/pose.ts` chattered around the target forever
   (a ±0.02 rad/s limit cycle at ±0.0002 rad — measured). Fixed with exact
   trapezoidal integration (constant-acceleration step) plus a sub-quantum
   dust band, so the body/route brakes to a stop AT the set angle with
   exactly zero alignment velocity. This is requirement 1's "the body then
   aligns/turns toward that set angle" — and stays there.
5. **Pose stroke phase decoupled from board speed** (`src/pose.ts` lost its
   `0.05 * input.speed` term): it advances at the input cadence command; the
   `motion-continuity` bound for it moved to `STROKE_RATE_MAX` (the true
   cadence cap the locomotion phase already asserts).

## Tolerances (asserted in `test/gimbal-decouple.test.mjs`)

- No pullback: velocity toward the old angle after release <= 0.01 rad/s;
  look holds the set angle within 0.02 rad.
- Body alignment: converges to the set angle within 0.02 rad, alignment
  angular velocity settles to <= 0.01 rad/s, never exceeds the config-derived
  alignment rate.
- Camera follows body in a turn: yaw angular velocity within 0.05 rad/s of
  the body's, monotone (no pullback), no overshoot <= 0.01 rad at turn end.
- Horizon stability (standing, board roll/pitch perturbation): horizon roll
  error <= 0.02 rad, pitch error <= 0.02 rad, |yawVel| <= 0.01 rad/s.
- Arm input rate: measured stroke rate within 0.02 strokes/s of the input
  cadence regardless of board velocity/inertia (bit-identical phase
  trajectories across board-speed scenarios); one side's input change leaves
  the other side's rate within 0.02 strokes/s and its phase trajectory
  bit-identical.
