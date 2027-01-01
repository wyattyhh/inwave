# Tasks 002 — Intuitive chase controls: task slices

> Status: all slices done on branch `chase-controls` (base `e4c757a`).
> Every slice ends with a runnable verification; a slice is only done when
> its verification command is green.

## Conventions

- Definition of done (every slice): code landed, verification command output
  green, bundle size inside the 300KB gzip budget, `STATE.md` + journal
  updated, commit message says why.
- Verification commands: `npm test`, `npm run typecheck`, `npm run build`.

---

### 2.1 Extract the chase gesture state machine — done
- Role: logic
- Deliverable: `src/gesture-machine.ts` — pure module owning the gesture
  classification, the hold timer, the 0.8 s threshold, the consumption of a
  committed gesture, the turn direction (`turnSignToward`) and the wave arm
  (`turnWaveArm`). `src/surfer.ts` consumes it; the inline gesture block is
  removed; `SurferState` gains `turnSign`.
- Verify: the full suite stays green with no behaviour change (460/460).

### 2.2 Opposite-arm wave during the automatic turn — done
- Role: visual (logic owns the decision, the rig owns the motion)
- Depends: 2.1
- Deliverable: pose channels `waveArm` / `waveArmSide` / `wavePhase` with
  their own inertia; `src/arms.ts` wave pose (the arm lifts off the rail, the
  elbow comes up, the palm opens) and a continuous blend; `src/scene.ts` and
  `src/main.ts` plumb the channels through.
- Verify: `test/arms.test.mjs` — the waving hand leaves the rail, the arc is
  smooth, the bone lengths stay exact, the left arm mirrors the right.

### 2.3 Gesture state machine assertions — done
- Role: test/acceptance
- Depends: 2.1, 2.2
- Deliverable: `test/chase-controls.test.mjs` — Part A: the pure machine
  (classification, sit-up, the 0.8 s threshold, the cancel-on-release, the
  spent gesture, the locked-in abandon, the invalid / no-op transitions, the
  turn sign). Part B: the whole pipeline (behaviours 1-5, the turn timing and
  continuity, the turn direction with the opposite-arm wave, the turn-back
  direction, and the no-op transitions of a ride).
- Verify: `node --test test/chase-controls.test.mjs` green; `npm test` green.

### 2.4 Docs and close-out — done
- Role: orchestration
- Deliverable: `decisions/2027-01-01-intuitive-chase-controls.md`,
  `specs/002-chase-controls/{spec,plan,tasks}.md`,
  `docs/verification-feature-map.md` entry, `STATE.md`, journal entry.
- Verify: `npm test`, `npm run typecheck`, `npm run build` green; the branch
  `chase-controls` is pushed.

## Not in this slice

- Any change to the wave field, the catch window or the ride.
- A player-chosen turn direction.
- Any new input device.
