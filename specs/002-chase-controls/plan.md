# Plan 002 — Intuitive chase controls: technical plan

> Status: Gate 4 (implemented on branch `chase-controls`). Owner rules only:
> AGENTS.md `cf9abd6` + the steering model of 16:12. No tech choices were
> invented here; the architecture follows the layers the repo already uses
> (input -> gesture -> state -> locomotion -> pose -> render).

## Architecture in one paragraph

The pointer drag already arrives as a sector (`idle | paddle | positioning |
turn`). A new pure module, `src/gesture-machine.ts`, turns that sector plus
the physical state into the owner's gestures: it holds the pull timer, fires
the 0.8 s threshold, consumes a committed gesture so it can never fire
twice, and reports the direction of the turn. `src/surfer.ts` (the
orchestrator) stays the only owner of the physical state and of the board
heading: it consumes the gesture decision and drives the existing state
machine, locomotion and pose layers. The pose layer owns the body read of the
turn (the opposite-arm wave) with its own inertia; the arm rig renders it.

## Modules

| Module | Responsibility | Change |
|---|---|---|
| `src/gesture-machine.ts` | The chase gesture state machine: classification, hold threshold, consumption, turn direction, wave arm | **new** |
| `src/state-machine.ts` | Physical surfer states | unchanged |
| `src/surfer.ts` | Orchestrator: consumes the gesture decision, owns the state and the board | gesture block replaced by the module call; `turnSign` added to the state |
| `src/pose.ts` | Body read: sit, pivot, glance, and the new wave channels | `waveArm`, `waveArmSide`, `wavePhase` added |
| `src/arms.ts` | Arm rig: stroke, seated rail grip | wave arm pose + continuous blend |
| `src/scene.ts` | Render the arm wave | wave amount/side/phase plumbed to the rig |
| `src/main.ts` | Boot loop | passes the new pose channels to the scene |

## Data flow

```
pointer drag --(src/input.ts: sector)--> gesture machine --(src/gesture-machine.ts)
    sitUp / turn / turnSign / waveArm --> src/surfer.ts (state + locomotion)
        --> src/pose.ts (waveArm, waveArmSide, wavePhase)
            --> src/scene.ts --> src/arms.ts (waving arm)
```

The gesture machine never moves the board: it reports intent only. The
movement layer stays the sole owner of the heading (docs/movement-inertia.md).

## Contracts

```ts
interface ChaseGestureState {
  gesture: "idle" | "pull" | "sprint" | "sideways";
  holdTime: number;   // seconds the pull-back hold has accumulated
  spent: boolean;     // a committed gesture cannot fire twice
}
interface ChaseGestureStep {
  state: ChaseGestureState;
  sitUp: boolean;                 // the pull-down sits the prone surfer up
  turn: "shoreward" | "seaward" | null;
  turnSign: 0 | 1 | -1;           // +1 = right, -1 = left
  waveArm: -1 | 0 | 1;            // the arm opposite the turn
}
```

`turnSign` uses the same shortest-path wrap as the movement layer, so the
branch cut never flips the sign; the wave arm is derived from it, so the
waving arm always matches the physical rotation.

## Risks

- **The extracted rules could drift from the previous inline behaviour.** The
  extraction was a pure move; the full suite (460 tests) stayed green before
  any new behaviour was added, which is the proof that nothing changed.
- **A wave arm that reads as a glitch.** Mitigated by making the wave a
  continuous blend of a raised, open-hand pose, exact bone lengths, a
  mirrored left/right and a phase that only advances while the turn runs.
- **The wave arm could fight the seated rail grip.** The wave blends from the
  seated pose, so the hand leaves the rail continuously instead of snapping.

## Verification strategy

- `test/chase-controls.test.mjs`: Part A unit-tests the gesture machine
  (every transition, the invalid / no-op ones, the threshold, the turn sign);
  Part B drives the whole `stepSurfer` pipeline and asserts the physical
  result of the same transitions, the turn timing, the turn direction and the
  opposite-arm wave.
- `test/arms.test.mjs`: the wave arm lifts off the rail, waves as one smooth
  arc, keeps exact bone lengths and mirrors left/right.
- `npm test` (full suite), `npm run typecheck`, `npm run build` (budget).
