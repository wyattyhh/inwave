# Tasks 003 — Camera/arm decoupling + gimbal

Ordered, independently verifiable slices.

- [x] T1 `src/arm-stroke.ts`: per-arm stroke state (phase/rate/blend per side,
  input-cadence-driven, alternating default, single-side support). Verified by
  T5 part (c).
- [x] T2 `src/camera-gimbal.ts`: chicken-head gimbal policy (yaw body-follow
  while turning / intended-heading follow otherwise, pitch hold, roll cancel,
  standing/turning blends, diagnostics `horizonRollError`/`pitchError`).
  Verified by T5 parts (a2), (b).
- [x] T3 Wiring: `movement.ts` armRate + AssistDrive.armRate; `surfer.ts`
  assist armRates (chase cadence, lie-down/riding 0); `pose.ts` stroke phase
  decoupled from speed (input cadence); `main.ts` armRates passthrough;
  `scene.ts` per-arm phases for `sampleArmCycle` + standing gimbal camera
  (roll cancels board roll; turn-around yaw tracks body + glance on top).
- [x] T5 `test/gimbal-decouple.test.mjs`: (a) swipe-set angle no pullback +
  body/route convergence + camera yaw velocity follows body yaw velocity in a
  turn; (b) horizon roll/pitch stability under board perturbation while
  standing; (c) arm rate matches input rate regardless of board inertia +
  left/right independence. Tolerances stated in the test and in the report.
- [x] T6 `test/motion-continuity.test.mjs`: pose stroke-phase rate bound moves
  to the cadence cap (`STROKE_RATE_MAX`), matching the locomotion bound.
- [x] T7 Gates: `npm test` (full suite) green, `npm run typecheck` clean,
  `npm run build` within budget.
- [x] T8 Shutdown protocol: decisions entry, verification-feature-map entry,
  STATE.md, journal entry, commit with why.
