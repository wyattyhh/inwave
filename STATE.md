# State

> Updated at the end of every working session. This is the single source of truth for "where are we".

## Now
- Phase: M1 visual fix rounds PAUSED 2026-12-30 evening for plan reorganisation after design review (`docs/design-review-2026-12-30.md`) and open-source reuse research. WorkBuddy round 3 (hands in water, t=26 wave) was running; round 4 queued (arms rework, water grid, breaking-point readability) — both held pending new briefs.
- Preview: https://preview.inwave-d3e.pages.dev (round 2 build). Production inwave.cc untouched; M1 gate nod not yet given.
- Wyatt playtest feedback 2026-12-30: arms weird, water surface grid pattern (glitter tiling), breaking point fixed in world is GOOD — paddling to the target is the essence.

## Underlying logic changes from the review (adopted)
1. Wave quality multi-parameter (peel angle/speed, height, steepness, shoulder, consistency), never one score.
2. Geometry vocabulary peak/breaking front/shoulder/whitewater; wave geometry fixed in world coords, front advances; player never moves wave geometry. World/player/camera/wave-local coordinates separated; wave lifecycle + world ID.
3. Catch window (approach -> propulsion established -> takeoff), hidden catchability for tuning; state machine LINEUP/POSITIONING/TURNING/PADDLE/TAKEOFF/RIDING; Intent/Locomotion/Pose/WaveInteraction layers.
4. Input continuous (distance/direction/speed/release), Pointer Events; gaze leads, body delays, board follows by inertia.
5. Movement-inertia spec (`docs/movement-inertia.md`) governs all action work.
6. Wave logic to be extracted as standalone open-source core: wave.ts stays zero-Three.js pure TS from M2.
7. Open-source reuse verdicts: surf-js design-only (no licence), ShoreBreak foam chunks selectively, Animouse deferred, jbouny/threejs-water-free/cannon-es not adopted.

## Next
1. Re-brief M1 remaining fixes under new logic (arms via movement layer, grid tiling, breaking-point readability) — decide with Wyatt whether M1 gate waits for these.
2. Before foam/whitewater visual brief: Lucy personally reads ShoreBreak key files, distilled note, dispatch only after P01 accepted.
3. M2 slices rewritten around P0 prototypes: P01 wave geometry, P02 paddle+catch window, P03 riding lag chain.
3. Wyatt nod at M1 gate -> deploy inwave.cc root, tag m1.

## Blocked / open questions
- Spec proposed defaults remain working assumptions in the tunable parameter set until Wyatt tunes/freezes them (set rhythm, palette, board look, sun curve, sound toggle placement, corner identity, first-visit hint).

## Recently done
- 2026-12-30 (local WorkBuddy session, UNCOMMITTED, not pushed): Replaced procedural tube/ball arms with CC0 MakeHuman-derived SkinnedMesh arms + hands (`src/arms.ts`, `src/arm-mesh-data.ts`; 1500 tris / 752 verts, 18 bones/arm, embedded ~15.6KB gzip). Three-band toon skin material; stroke cycle driven by existing movement dynamics + `setMovementState`; pull knifes open hands into the surface with lacy fingertip waterline foam. Verified typecheck, 23/23 tests, build 175.34KB gzip (+17.43KB over base `d84cbb4` 157.91KB). Noon `time=12` review captures and harsh self-judge notes live outside repo in `/workspace/arm-review/` and `/workspace/inwave-makehuman-arms.patch`. Local DeepSeek arms fix noted by Wyatt was absent from remote base `d84cbb4`.
- 2026-12-30 — Project defined point by point with Wyatt; repo created; constitution, spec, plan approved; task slices written. Three.js accepted, budget 300KB gzip / 2s first frame.
