# Plan 003 — Camera/arm decoupling + gimbal

## Architecture

Two new pure modules (no DOM/Three.js, unit-testable with `node --test`),
wired into the existing input -> movement -> pose -> scene chain. The
rendering layer stays a consumer; no physics/rendering rewrite.

### 1. `src/arm-stroke.ts` (new) — per-arm stroke state

Owns the arm stroke cycle per side (left/right), each with its own continuous
phase and cadence:

- `createArmStroke()` / `stepArmStroke(prev, input)`.
- Input: `dt`, `leftRate`, `rightRate` (strokes/s, 0 = rest), optional blend
  targets (stroke AMPLITUDE only — amplitude may follow effort per
  docs/movement-inertia.md; RATE never does).
- Phase advances `phase += dt * rate` — rate is taken directly from the input
  cadence. Board speed/acceleration/inertia are NOT inputs to this module
  (structural decoupling).
- Default alternating: both arms at the same cadence keep their half-cycle
  offset (left starts at 0.5, right at 0). Independent per-side state means a
  one-sided input affects only that arm.
- Rate source upstream: `strokeCadence(throttle)` in `src/movement.ts` (input
  throttle -> strokes/s) for manual paddling; assist drives (auto-chase)
  carry a prescribed `armRate` (never derived from board speed).

### 2. `src/camera-gimbal.ts` (new) — chicken-head camera policy

Owns the standing camera attitude policy:

- Yaw: follows the intended heading (gaze) while riding; while turning
  (`turning` flag, the turn-around) the camera yaw TRACKS BODY HEADING via a
  single-pole exponential follow (critically damped: converges, never
  overshoots, never springs back). `yawVel` is exposed for assertions.
- Pitch: follows the intended look pitch only. Board pitch/bob are not inputs
  to the pitch channel (structural stabilization).
- Roll: horizon stabilization. The un-stabilised view carries `boardRoll`
  (head rigid with the board); the gimbal cancels it while standing
  (`roll = (1-standing) * boardRoll`), so the horizon roll error is ~0 at
  standing=1. Prone/sitting keeps the existing scene behaviour (scoped).
- State: smoothed `standing`/`turning` blends so engage/disengage never pops.

### 3. Wiring (scoped edits)

- `src/movement.ts`: `LocomotionState.armRate` (arm cadence command =
  `strokeCadence(throttle)` while manually paddling) + `AssistDrive.armRate`
  (prescribed cadence for automatic paddling; riding = 0). Propulsion
  `strokePhase`/`strokeRate` semantics untouched (existing tests stand).
- `src/surfer.ts`: chase assist gets `armRate = strokeCadence(1)` (hard
  paddle); lie-down/riding assists get `armRate = 0` (feet kick / brace).
- `src/pose.ts`: `stepPose` stroke phase decoupled from board speed (the
  `0.05 * input.speed` term goes); it advances at the arm input cadence when
  supplied, else an effort-only fallback.
- `src/main.ts`: passes `armRates: { left, right }` (= locomotion armRate) to
  the scene.
- `src/scene.ts`:
  - arms: `MovementDynamics.strokePhase/armOffset` replaced by an
    `ArmStrokeState` stepped with the input rates (fallback cadence derived
    from effort, never speed). Per-side phases drive `sampleArmCycle`
    (left/right decoupled); `armOffset` coupling removed.
  - camera: while standing the gimbal frame drives yaw/pitch/roll (roll
    cancels board roll -> horizon level; heave/pitch disturbances documented
    and asserted at module level). While turning, base camera yaw tracks body
    heading through the gimbal; the head-only glance still adds on top.
    Prone/sitting camera terms unchanged (blended out by the standing blend).

## Data/contracts

- `ArmStrokeState { left: {phase, rate, blend}, right: {...} }`.
- `GimbalFrame { yaw, yawVel, pitch, roll, horizonRollError, pitchError }`.
- `LocomotionState.armRate: number`; `AssistDrive.armRate?: number`.

## Risks

- Double-smoothing the look: avoided — the gimbal yaw is pass-through on the
  intended heading when not turning; body-tracking engages only while turning
  (smoothed blend).
- Existing stroke continuity bound (`motion-continuity`: pose stroke phase
  rate < 1.0): the pose phase now advances at the true input cadence
  (up to `STROKE_RATE_MAX` 1.25); the bound is updated to the cadence cap
  (same cap the locomotion phase already asserts).
- Bundle budget (gzip <= 300KB): two small pure modules, no assets.

## Verification strategy

- New `test/gimbal-decouple.test.mjs`:
  (a) angular velocity: no pullback after release (velocity toward the old
      angle <= 0.01 rad/s, look holds the set angle within 0.02 rad); body/route
      converges to the set angle within 0.02 rad with |routeVel| <= 0.01 rad/s;
      camera yaw velocity follows body yaw velocity within 0.05 rad/s during a
      turn, monotonic (no pullback), no overshoot at turn end.
  (b) horizon stability: standing + roll/pitch perturbation -> |horizon roll
      error| <= 0.02 rad, |pitch error| <= 0.02 rad (stated tolerances).
  (c) arm input rate: measured stroke rate matches input cadence within
      0.02 strokes/s regardless of board velocity/inertia (phase trajectory
      bit-identical across board-speed scenarios); one side's input change
      leaves the other side's rate (<= 0.02 strokes/s) and phase trajectory
      (bit-identical) untouched.
- Full suite `npm test` + `npm run typecheck` + `npm run build` green.
- Verification feature map entry added in the same slice.
