# Inwave physics architecture — audit and design

**Baseline:** `wyattyhh/inwave`, branch `main`, commit `21d8997` (2026-12-31).  
**Status:** design document only. No code, no runtime behaviour, and no push are included in this change.  
**Scope:** the gameplay physics stack only:

> forecast / schedule -> analytic wave field -> board buoyancy -> movement inertia -> catch probability -> riding

Rendering parity, parameter schema, invariants, extensibility, physical approximations, and a migration plan are included because the physics contract cannot be separated from them.

---

## 1. Executive summary

Inwave's physics is a self-contained analytic stack. The strongest property is that the wave field, the GLSL surface, the catch window, and the riding model all read the same closed-form wave equation, and a numeric CPU/GPU parity test guards that equality. The second strongest property is the movement law: speed and heading are continuous, rate-limited, and never snap to input.

The audit also found structural debt that will block clean extension:

| #  | Finding                                                                                                                                                                                                                                                                                                             | Severity |
| -- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 1  | The **live scene** uses the older board integrator in `src/wave.ts`, while the newer, tested `src/board-physics.ts` is only used by tests and an unused scene module. Two board physics models coexist.                                                                                                             | High     |
| 2  | Two sea models coexist: `SEA_HEAVE_TERMS` in `src/wave.ts` (live CPU and GPU) and the Gerstner layer in `src/sea.ts` (unused by the live scene).                                                                                                                                                                    | High     |
| 3  | `sampleCatch()` samples the wave with `peelSpeed * 0.45` while the rendered wave and the riding layer use the true peel speed. The catch window therefore judges a **different wave** from the one the player sees, contrary to the AGENTS.md honesty rule.                                                         | High     |
| 4  | `peelAngle` is an independent parameter; the geometric peel angle produced by the kinematic motion is `atan(waveSpeed / peelSpeed)` (48°–79° at defaults), so the advertised 2°–70° range, including true closeouts, is not reachable as geometry. Closeouts are faked through broken-edge width and quality bands. | High     |
| 5  | There is no physical dispersion relation: wave speed is a clamped linear function of period, wavelength is `speed * period`, and the sea-heave terms use arbitrary omegas. Period, wavelength, and speed are mutually inconsistent.                                                                                 | Medium   |
| 6  | The "forecast" layer is currently a deterministic seeded schedule generator. Spot geometry (`peakOrigin`, peak jitter) is derived from hard-coded ratios inside `wave.ts`, not from a spot schema.                                                                                                                  | Medium   |
| 7  | `height` is a nominal amplitude, not a crest height. The rendered/board-sampled crest is roughly 2.3–3.4 times `height` at the peak after `heightScale`, `shoal`, `lifeHeight`, and the swell row are applied.                                                                                                      | Medium   |
| 8  | Board buoyancy is a leaf: it drives the rendered board and camera, but it never feeds movement, catch, or riding. Wave propulsion is a target-speed override, not a force from the surface.                                                                                                                         | Medium   |
| 9  | Tune parameters have no central validation or unit metadata; URL overrides can produce negative heights, periods, or jitter. Quality-band degree thresholds are hard-coded for the default 2°–70° bounds and drift when bounds change.                                                                              | Medium   |
| 10 | CPU/GPU parity is enforced for the rendered wave and base sea, but not for the catch-sampling variant, the wave fade, the legacy board, or long-run float32 time precision.                                                                                                                                         | Medium   |

The recommended direction is not a rewrite. It is a **single canonical physics core** with explicit schemas, one board model, one sea model, one truth for catch versus render, and adapters for spots, boards, and future forecast sources.

---

## 2. Source map and audit method

| Area                                                        | Primary source            | Consumed by                                                                |
| ----------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------- |
| Tunables                                                    | `src/params.ts`           | `main.ts`, tune panel, tests                                               |
| Wave generation, lifecycle, surface, base sea, legacy board | `src/wave.ts`             | `scene.ts`, `catch-window.ts`, `riding.ts`, `surfer.ts`, `sound.ts`, tests |
| Schedule metrics and legacy re-export                       | `src/wave-field.ts`       | tests                                                                      |
| GLSL mirror and uniform packing                             | `src/render/wave-glsl.ts` | `scene.ts`, `test/parity.test.mjs`                                         |
| Board buoyancy (newer)                                      | `src/board-physics.ts`    | tests, unused `src/render/scene.ts`                                        |
| Gerstner sea (orphan)                                       | `src/sea.ts`              | unused `src/render/scene.ts`, soak test import                             |
| Movement inertia                                            | `src/movement.ts`         | `surfer.ts`, tests                                                         |
| Catch window and probability                                | `src/catch-window.ts`     | `surfer.ts`, tests                                                         |
| Riding                                                      | `src/riding.ts`           | `surfer.ts`, tests                                                         |
| Orchestration                                               | `src/surfer.ts`           | `main.ts`, soak tests                                                      |
| Live scene integration                                      | `src/scene.ts`            | `main.ts`                                                                  |
| Legacy/alternate scene                                      | `src/render/scene.ts`     | nothing in `src/`                                                          |

Method: read the implementation, tests, decision records, and roadmap; traced every consumer of the wave, sea, and board functions; checked formulas against the stated units and physical definitions; reviewed the parity, board, catch, riding, and soak tests. No code was executed outside reading and repository inspection, because this task changes documentation only.

---

## 3. Actual dependency architecture

The requested layer order is a useful mental model, but the implemented dependency graph is not a strict linear chain:

| Layer               | Depends on                                            | Feeds                           | Current role                                                       |
| ------------------- | ----------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------ |
| Forecast / schedule | params, seeded RNG                                    | wave field                      | Generates arrival times, set/lull rhythm, per-wave parameter draws |
| Wave field          | schedule, time, world x/z                             | buoyancy, catch, riding, render | Closed-form surface and world-fixed geometry                       |
| Board buoyancy      | wave field, base sea, player position/yaw, time       | render/pose only                | Heave, pitch, roll of the board and camera                         |
| Movement inertia    | intent, mode, params, wave drive, assist drive        | position/yaw/speed              | Board translation, heading, effort                                 |
| Catch probability   | wave sample, player state, params, seeded outcome RNG | movement drive, state machine   | Gates, propulsion build-up, outcome roll                           |
| Riding              | wave sample, gaze, trim, movement assist              | movement drive, state machine   | Gaze-selected line, target heading, target speed, exits            |

Two consequences follow:

1. **Buoyancy is not in the force path.** Board heave/pitch/roll do not affect speed, heading, catch, or riding. The board floats on the wave visually; movement is driven by control-law target speeds and the wave-drive scalar.
2. **Catch and riding read different variants of the wave.** Catch uses `sampleCatch` (scaled peel front); riding uses `sampleWave` (true peel front); buoyancy/render use the summed active field with the wave fade. This must be made explicit or unified in the target architecture.

---

## 4. Layer-by-layer audit

### 4.1 Forecast and schedule layer

**What exists**

- `WaveField` is a seeded, stateful generator. It draws sets deterministically with mulberry32 from a string seed.
- A set has `wavesPerSetMin..Max` waves (default 3–5), in-set gaps `8–14 s`, lulls `20–45 s`.
- Each wave draws an independent quality class from `qualityShares`, then independent values for height, period, peel angle, peel speed, steepness, shoulder length, and consistency from class-specific normalized bands.
- Set size/rhythm is explicit; set height envelope is a half-sine `0.65 + 0.5 sin(pi (i+0.5)/setSize)`, clamped at `1.15 * heightMax`.
- `nextArrival` starts at 20 s; the generator precomputes to `t = 1800 s` on construction and extends to `t + 120 s` when queried.
- `activeWavesAt(t)` returns up to 8 waves whose crest `z` lies in `[-170, 50] m`, sorted by distance from the lineup.

**Findings**

| ID | Finding                                                                                                                                                                                                                                                                                | Impact                                                                                                                          |
| -- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| F1 | The first wave arrives at 20 s, breaks at 4 s, and its approach phase starts before `t = 0` (`waveStartTime = -9 s`). There is no pre-roll or initial-state contract.                                                                                                                  | First-frame and first-20-second behaviour depends on this hidden warm-up; a new forecast source must reproduce it deliberately. |
| F2 | Peak position is derived inside `wave.ts` with magic ratios: `peakOrigin = -peelDir * (22 + peakJitter * 4/18)`, per-wave jitter `peakJitter * 3.2/18`. `peakJitter` is documented as metres but behaves as a normalized dial (default 18 gives a 4 m centre shift and ±3.2 m jitter). | Not a spot model; cannot describe a different reef without editing generator code.                                              |
| F3 | `QUALITY_BANDS` encodes absolute degree thresholds (30°, 40°, 66°) as normalized fractions of the default 2°–70° range. Changing `peelAngleMin/Max` silently changes the meaning of the quality classes.                                                                               | Tune and future spots can break the quality semantics that tests and gameplay rely on.                                          |
| F4 | Draw order is fixed and shared: quality, period, height, peel angle, peel speed, steepness, shoulder, consistency, peak X. Adding or reordering a parameter changes every subsequent wave for the same seed.                                                                           | Extensibility hazard; seed compatibility cannot be promised across versions unless draws are keyed or versioned.                |
| F5 | `setParams()` regenerates the entire sequence from the seed when any wave-generation key changes. This is deterministic, but any live tune edit replaces waves already in the water.                                                                                                   | Acceptable for tuning, but should be an explicit contract and not used by a live forecast source.                               |
| F6 | No validation of parameter ranges. Negative height/period or inverted min/max can enter through URL overrides; only peel speed, shoulder length, and a few downstream values are floored.                                                                                              | Physics invariants depend on defaults remaining sane.                                                                           |
| F7 | The schedule is a synthetic rhythm, not an ocean forecast. The roadmap explicitly parks real weather/swell data.                                                                                                                                                                       | The "forecast" layer name should mean "schedule + sea-state source", with a synthetic default and a future live adapter.        |


### 4.2 Analytic wave field

**What exists**

- World-fixed geometry: peak, breaking front, shoulder end, whitewater extent. Coordinates: `+z` shoreward, `+y` up, `+x` such that a shore-facing rider's right is `-x`; default `peelDir = -1` is a right-hander.
- Speed: `waveSpeed = clamp(0.45 * period, 3.5, 6.5) m/s`; wavelength `= waveSpeed * period`; crest `z = waveSpeed * (t - arrival)`.
- Timeline: `breakStart = arrival - 16 s`; `breakEnd = breakStart + shoulderLength / peelSpeed &middot; m/s`; `closeEnd = breakEnd + 3.5 s`; `endTime = closeEnd + 12 s`; visible life starts `breakStart - 13 s`.
- Breaking front along the crest: `frontX = peakX + peelDir * clamp(peelSpeed * (t - breakStart), 0, shoulderLength)`.
- Surface: per wave, a Gaussian cross-section in `d = z - crestZ`, with narrower face width on the shoreward side and wider back width. Height is modulated by along-crest envelope, consistency lump, shoaling gain, lifecycle height, closing/dissipating fades, broken/spent collapse, a foam billow, and a continuing swell row.
- Masks: `broken` is a smoothstep of distance behind the front, widened for low peel angles; `face`, `steepness`, `crest`, `foam` are bounded 0–1 masks derived from the same coordinates.
- Field aggregation over active waves: heights sum; steepness, face, crest, and foam take the maximum; foam age and behind-front distance come from the wave with maximum foam.

**Findings**

| ID  | Finding                                                                                                                                                                                                                                                                                                                        | Impact                                                                                                                            |                                                                                           |                                                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| W1  | `peelAngle` does not drive the kinematics. The geometric angle between the crest and the breaking-point trajectory is `atan(waveSpeed / peelSpeed)`; at default ranges this is roughly 48°–79°, never the configured 2°–14° closeout band. The `peelAngle` parameter only affects the closeout flag and the broken-edge width. | The central physical claim of the research ("peel angle is the quality scale") is not geometrically true in the model.            |                                                                                           |                                                                                                                                            |
| W2  | No dispersion relation. For period 9–14 s, deep-water phase speed would be about 14–22 m/s; the model uses 4.05–6.3 m/s (equivalent to shallow water about 1.7–4.1 m deep) while keeping 36–88 m wavelengths. Period, wavelength, and speed cannot all be physical.                                                            | Visual pacing is tuned, not physical; any forecast or new spot that imports real period must map it deliberately.                 |                                                                                           |                                                                                                                                            |
| W3  | Breaking is a kinematic mask on `behindFront`; there is no depth-limited criterion (`H ≈ 0.78 d`), reef bathymetry, refraction, diffraction, or shoaling energy conservation. `shoal` is a smoothstep gain from 32 s to 5 s before arrival.                                                                                    | Waves break wherever the parameter schedule says, not where the reef says.                                                        |                                                                                           |                                                                                                                                            |
| W4  | `height` is a nominal draw. Rendered/board-sampled crest height is multiplied by `heightScale 2.35`, `shoal 1.12–1.42`, `lifeHeight` up to 0.75 at breaking, envelope, lump, and the swell-row share; at the peak near breaking it is roughly 2.3–3.4 times the nominal value before billow.                                   | Catch/encounter thresholds using `wave.height` are in nominal units, not visible metres.                                          |                                                                                           |                                                                                                                                            |
| W5  | `sampleCatch` creates a derived wave with `peelSpeed * 0.45`, recalculates its lifecycle (`breakEnd`, `closeEnd`, `endTime`), and samples that instead. Render and riding keep the true front.                                                                                                                                 | Catch window closes later than the visible whitewater and lifetime is extended only for catch; violates the "same wave" contract. |                                                                                           |                                                                                                                                            |
| W6  | The surface has no horizontal orbital motion, no wave-wave interaction (height sums linearly; masks use max), and no conservation of mass or momentum. The swell row adds a symmetric cosine undulation along the whole crest, including beyond the breaking section.                                                          | Qualitative look is controllable; quantitative behaviour is not a shallow-water or Boussinesq model.                              |                                                                                           |                                                                                                                                            |
| W7  | Sampling is truncated at \`                                                                                                                                                                                                                                                                                                    | d                                                                                                                                 | > 0.55 * wavelength`; the active band is `crestZ ∈ [-170, 50] m\` and the cap is 8 waves. | Fast paddles or a future spot with a wider playable area can lose waves at the edge or cap; edge behaviour is not covered by parity tests. |
| W8  | The field is a mix of per-wave `Wave` data and hard-coded shape/lifecycle constants (`WAVE_SHAPE`, `LIFECYCLE`, `MAX_ACTIVE_WAVES`). Shape constants are compile-time and not parameters.                                                                                                                                      | Tunable feel is split between two mechanisms; new spots/boards cannot vary shape without code changes.                            |                                                                                           |                                                                                                                                            |
| W9  | Base sea uses four sine terms with shoreward-positive `kz`, amplitudes totaling 0.257 m at heave 1. Omegas are 0.56, 0.47, 1.08, 1.51 rad/s while deep-water values for their wavenumbers would be about 1.14, 1.10, 1.67, 2.01 rad/s.                                                                                         | Sea motion is intentionally slower than dispersion would give; it is a presentation layer, not a physical swell spectrum.         |                                                                                           |                                                                                                                                            |
| W10 | `src/sea.ts` defines a separate four-wave Gerstner sea with deep-water dispersion, used only by the unused legacy scene and imported by the soak test.                                                                                                                                                                         | Duplicate sea physics with a different height function and no live parity contract.                                               |                                                                                           |                                                                                                                                            |

### 4.3 Board buoyancy

**What exists**

Two implementations:

- **Legacy, live:** `stepBoard` in `src/wave.ts`, imported by `src/scene.ts`. Five samples (bow, stern, left rail, right rail, centre weighted twice) at ±0.96 m and ±0.23 m; target heave `mean - 0.025 m`, pitch `atan2(bow - stern, 1.92)`, roll `atan2(right - left, 0.46)`; spring accelerations `30x - 8.2v`, `25x - 7.4v`, `31x - 8.4v`; dt clamped to 0.05 s; ad-hoc nose correction with gains 0.65, 0.45, 1.6 and a velocity kick; nose probe 1.08 m, deck offset 0.075 m, clearance 0.012 m.
- **Newer, tested but not live:** `src/board-physics.ts`, imported by tests and the unused `src/render/scene.ts`. Four samples at `0.42 * length = 0.9828 m` and `0.5 * width = 0.275 m`; mean plus 0.055 m; pitch bias +0.035 rad; exact critically damped steps with `omega = sqrt(14)` and `sqrt(18)`; substeps at most 1/60 s; position-only minimum-norm nose projection (12 iterations) with 0.025 m clearance.

**Findings**

| ID | Finding                                                                                                                                                                                                                                                                                                        | Impact                                                                                                                                    |
| -- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| B1 | The live rendered board is driven by `wave.ts`'s legacy integrator. `board-physics.ts`, the model validated by board and soak tests, is not what users see. In addition, the soak test feeds `board-physics.ts` heights from the Gerstner `sea.ts` while the live scene uses `SEA_HEAVE_TERMS` from `wave.ts`. | Verified physics, soak coverage, and shipped physics diverge in both the integrator and the sea input.                                    |
| B2 | The legacy model is not critically damped: damping ratios are about 0.75, 0.74, and 0.75; the new model is critically damped. Heave offsets and initial heave differ (`-0.025` vs `+0.055`; initial `0` vs `0.06`).                                                                                            | Motion character differs between the two paths; switching models will change first-frame settle and feel.                                 |
| B3 | Nose handling differs: legacy adds an impulse-like velocity kick to pitch; new model projects position only and preserves spring velocities.                                                                                                                                                                   | Nose clearance and continuity guarantees only hold for the tested model.                                                                  |
| B4 | Probe geometry is inset from the physical board ends (`0.96 m` or `0.983 m` vs half-length `1.17 m`; `0.23 m` or `0.275 m` vs half-width `0.275 m`).                                                                                                                                                           | Buoyancy samples the board body, not the rail/tip extremes; acceptable approximation, but must be documented as part of the board schema. |
| B5 | Buoyancy is decoupled per axis (independent heave, pitch, roll springs) with no inertia tensor, added mass, planing lift, forward-speed dependence, or water drag coupling.                                                                                                                                    | Visually convincing bob and tilt, not rigid-body hydrodynamics.                                                                           |
| B6 | Buoyancy does not feed gameplay. Pitch/heave do not affect speed, drag, catch, or riding; the camera follows board heave/roll only for presentation.                                                                                                                                                           | Adding "board-water coupling" later requires a new interface, not a tuning change.                                                        |
| B7 | Both models sample the surface at board-local points using player x/yaw, with no yaw-rate or velocity sweep; a moving board can skip a steep face between samples.                                                                                                                                             | At normal speeds and 60 Hz this is small; at low frame rates or high takeoff speeds it can alias.                                         |

### 4.4 Movement inertia

**What exists**

- State: position, yaw, yaw rate, low-passed target yaw rate, forward speed, smoothed acceleration, effort, turn-completed flag.
- Speed follows a first-order exponential toward a mode/assist/wave-drive target: `tau = 1.25 s` accelerating, `2.0 s` coasting; stop deadband 0.012 m/s; effort smoothed with `tau = 0.55 s`; acceleration smoothed with `tau = 0.16 s`.
- Heading: target yaw rate is low-passed (`tau` 0.12–0.16 s), followed by another low-pass (`0.18–0.42 s`), hard-limited in angular acceleration (`max(1.2, 4.5 * turnRate)`) and angular rate (`turnRate`, default 1.4 rad/s). Turning uses PD steering with rates capped; completion is a signal, not a snap.
- Wave drive is a target-speed floor: `pushed = driveSpeed * (0.45 + 0.55 * strength)`, suppressed while turning.
- Modes: PADDLE, POSITIONING, TURNING, TAKEOFF, RIDING/CHASE assist; everything else targets zero speed.

**Findings**

| ID | Finding                                                                                                                                                                                              | Impact                                                                                              |
| -- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| M1 | Inertia is a control-theoretic lag chain, not Newtonian dynamics: no mass, no force, no momentum, no lateral slip. Speed is constrained to the heading axis; position integrates forward speed only. | Predictable and smooth, but cannot represent drift, sideslip, wave push as impulse, or planing.     |
| M2 | Wave propulsion changes the speed target, not a force; it is applied through the same first-order lag as paddling.                                                                                   | "Wave carries the board" is a speed controller, not momentum exchange.                              |
| M3 | Turning is allowed at zero speed (seated pivot), which is a deliberate gameplay pose but non-physical for a planing board.                                                                           | Keep as an explicit gameplay affordance, not a physics invariant.                                   |
| M4 | Speed and yaw limits are hard-coded constants in `movement.ts` (plus a few params); changing board or spot cannot retune inertia through a schema.                                                   | New boards require editing constants or adding params.                                              |
| M5 | Rate/acceleration limits depend on `turnRate`, which is also the nominal gameplay turn rate; the soak test validates absolute caps.                                                                  | Invariant is enforced at default params, but unusual tuned `turnRate` values can change cap ratios. |


### 4.5 Catch window and catch probability

**What exists**

- Candidate selection: among active waves, prefers the wave already caught if its sample is non-trivial; otherwise scores `face * (1 - min(1, foam)) + 0.02 * steepness` with a tiny floor. The catch window only runs while paddling, chasing, or taking off; passive rest never latches.
- Gates: face zone (`face >= faceMin/g`, `foam <= 0.9`, `broken <= 0.9`), heading alignment (`-cos(yaw)` vs tolerance up to 80°), speed (`>= requiredCatchSpeed`). Line relative to peel direction eases face/heading/timing toward the open shoulder and penalizes the peak side.
- Propulsion build-up: approach phase requires `propulsion >= 0.34` and at least 0.08 s; propulsion is an exponential ramp with `tau` 0.24 s shaped by generosity, shoulder line, and wave `steepness` parameter; sustain requires 0.30 s scaled by generosity, line, and steepness; then one takeoff event.
- Probability is evaluated once per wave attempt at the fire moment: quality base (closeout 0.12, weak 0.30, average 0.55, good 0.92, exceptional 0.97), steepness factor 0.85–1.15, moment curve `0.25 + 1.15 * m^0.85` with `m = 0.55 faceMargin + 0.30 speedMargin + 0.15 headingMargin`, line factor 0.75–1.30, generosity factor 0.75–1.00, clamped to [0.02, 0.97].
- Outcome is seeded from `outcome:<waveId>:<round(t*1000)>`: roll >= p gives weak glide; a success roll in the marginal band p ∈ [0.30, 0.62) may foot-slip at `footSlipChance` (default 0.10); otherwise ride.
- Too-early pass-under, too-late whitewater wipeout, and chase timeout are separate geometric paths in `surfer.ts`.

**Findings**

| ID | Finding                                                                                                                                                                                                                                                                            | Impact                                                                                                                     |
| -- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| C1 | `sampleCatch` uses the scaled peel speed (finding W5). The deterministic gates, sustain timer, and probability margins are all computed on a wave whose whitewater timing differs from the visual and riding wave.                                                                 | Catch acceptance is not honest to the rendered geometry; the fix is already flagged in code comments as a deliberate ease. |
| C2 | The catch layer mixes two steepness sources: gates and probability use the wave parameter `steepness`; the sampled analytic steepness mask drives rendering and riding.                                                                                                            | A tuned/edge wave can have a steep rendered face but a different catch steepness, and vice versa.                          |
| C3 | Probability is a designed curve, not calibrated from data. It is monotone in margins and quality but not a derived hazard model; `catchGenerosity` changes both window sizes and probability, coupling difficulty twice.                                                           | Fine as feel design; must be labelled empirical and tested for ordering, not physical accuracy.                            |
| C4 | Outcome sampling is reproducible per wave and simulation millisecond, but `time` rounding makes the result sensitive to the exact step time; a different fixed timestep can produce a different outcome for the same seed and wave.                                                | Determinism is to the simulation trace, not to an abstract attempt; document this contract.                                |
| C5 | `outcomeOverride` is a module-global test hook.                                                                                                                                                                                                                                    | Tests can leak override state across cases; not a runtime concern, but a test-isolation hazard.                            |
| C6 | Speed requirement is capped at `0.85 * paddleSpeed` (1.36 m/s at default) while wave speed is 4.05–6.3 m/s. Required speed therefore varies only from about 0.97 to 1.36 m/s across default periods; longer-period waves do not meaningfully demand more speed once the cap binds. | The stated "longer-period waves demand more speed" behaviour is weak at defaults and should be remeasured after tuning.    |
| C7 | `catchGenerosity` is clamped to 0.5–2, but `faceMargin`/`headingMargin`/`speedMargin` normalisations can saturate or become discontinuous when `g` is far from 1.                                                                                                                  | Probability margins are robust at defaults; test coverage should include tuned extremes.                                   |

### 4.6 Riding

**What exists**

- Gaze selects one of three lines relative to shore: shoulder, shore, cutback, with a hysteresis band; shoulder direction is a fixed vector `(peelDir * 0.52, 0.854)` (normalised, not the local face normal).
- Face slope is a finite difference of the sampled analytic height across 0.8 m; target speed blends wave speed (`1.12 * c`), face slope, sampled steepness, pocket bonus, shoulder drag, and trim; clamped 0.25–9.5 m/s.
- Cutback steers toward the breaking front point, with a fallback vector if too close.
- Exits are gentle heuristics: wave end (`t >= breakEnd` or `endTime`), shoulder end (within 0.7 m), cutback behind front > 5 m or held 1.8 s with milk/foam, or face/foam unreadable for more than 1.6 s. Every exit returns to prone in place; no wipeout, score, or auto paddle-back.
- Movement assist uses `RIDE` taus and gains; pose lag is handled by the pose layer, not here.

**Findings**

| ID | Finding                                                                                                                                  | Impact                                                                                                                                     |
| -- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| R1 | Shoulder heading is a constant world vector independent of local wave angle, crest orientation, or face curvature.                       | The ride line reads well on the authored right-hander but will not follow a new spot's peel geometry without a new line model.             |
| R2 | Target speed is a heuristic linear blend, not gravity-driven acceleration along the face or a pump/trim model.                           | Good feel control; cannot reproduce acceleration in the pocket or loss of speed on a soft shoulder except through the chosen coefficients. |
| R3 | Face slope uses finite differences at 60 Hz and clamps to 1.5; this is a sampled approximation of the analytic derivative.               | Stable for the current Gaussian profile; document step size and consider exact analytic derivative if the profile changes.                 |
| R4 | Riding uses the true wave life and ends at `breakEnd` before the closing/dissipating phases.                                             | Ride duration is tied to peel duration, not to wave dissipation; long peel waves may ride out the timeline.                                |
| R5 | Cutback exit can trigger on `foam > 0.86` after 1.8 s, which couples a visual mask to an exit state.                                     | Readable and gentle, but the threshold should be an explicit shared constant with tests.                                                   |
| R6 | `shoulderPos` is clamped 0–1; behind the front it reads 0, at the shoulder end 1, and the remaining-distance denominator clamps at 1e-3. | Stable, but near the end the normalisation can amplify small position errors.                                                              |

### 4.7 Cross-layer and parity findings

| ID | Finding                                                                                                                                                                                                                                        | Impact                                                                                                         |
| -- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| X1 | The live scene imports `stepBoard` and `seaHeight` from `wave.ts`; `board-physics.ts` and `sea.ts` are parallel implementations.                                                                                                               | Duplicate physics, divergent test coverage, dead code confusion.                                               |
| X2 | The catch path samples a modified wave; GPU/visual/riding do not mirror the modification.                                                                                                                                                      | Parity test passes for the rendered field but not for catch decisions.                                         |
| X3 | `waveFade` scales the rendered/CPU-buoyancy wave amplitude during startup, while gameplay sampling does not apply the fade.                                                                                                                    | During fade-in the player can catch a wave whose visible surface is attenuated.                                |
| X4 | GPU uses float32 uniforms and absolute timestamps; parity tests cover `t` up to 420 s, CPU uses float64 and time can grow unbounded.                                                                                                           | Long sessions can lose phase precision on GPU relative to CPU; rebasing time or periodic re-sync is advisable. |
| X5 | GLSL is generated from shared constants, but only `WAVE_SHAPE`, `LIFECYCLE`, and `SEA_HEAVE_TERMS` are mirrored; hard-coded recomputation of `breakEnd`/`closeEnd` in GLSL must stay in lockstep if lifecycle changes.                         | Any new lifecycle field or derived timing must be added in two places or generated.                            |
| X6 | The parity test covers 9 times × 300 random points in a 240 m × 240 m band, seven surface fields, and base sea at 1e-3 relative tolerance (overall max < 1e-4), but not `envelope`, `broken`, wave-fade, catch variant, or extreme parameters. | Good baseline; not a full contract for future boards/spots.                                                    |

---

## 5. Target physics architecture

Keep the pure-TypeScript, zero-Three.js core. Make one canonical core with explicit contracts:

1. **Sea-state source (forecast)** — produces a deterministic, time-indexed set of wave specifications for a spot and seed. Default implementation is the existing seeded schedule; a future adapter can map real buoy/swell data to the same specification. It must be pure for a given `(source, seed, time range)` and must never mutate waves already returned.
2. **Wave field** — owns all world-fixed geometry, lifecycle, and analytic sampling. One sampling function is the canonical surface; any gameplay variant must be expressed as an explicit field or window parameter, not a private rewrite of the wave.
3. **Board model** — one buoyancy integrator and one board schema. It reads the canonical surface and outputs heave/pitch/roll. Optionally expose surface force/torque to movement in a later phase; until then document it as presentation-only.
4. **Movement law** — pure state machine over intent and drives; owns position and heading; consumes board/board-schema parameters and optional wave force.
5. **Interaction layer** — catch gates, catch probability, and riding read the same canonical wave and player state. Catch may have an explicit, named grace window, but that window must be visible in one place and, if it changes sampling, mirrored by a named gameplay field rather than a silent peel-speed multiplier.
6. **Render parity layer** — GLSL is generated from the same constants and wave specs; the GPU receives the exact canonical active-wave list. Any gameplay-only field must be labelled and excluded from the parity claim.

Non-negotiable architectural rules:

- One equation, one name, one owner. No duplicate `seaHeight`/`stepBoard`.
- All state transitions are pure functions of inputs; RNG is explicit and keyed.
- Gameplay never reads a hidden variant of the rendered surface without an explicit, tested field.
- All world quantities carry units in their names or schema metadata.
- Parameters are validated at the boundary; internal code may assume the schema invariants.

---

## 6. Analytic parameter schema


### 6.1 Conventions and units

| Quantity | Convention | Units |
|---|---|---|
| World position | `x` along reef, `y` up, `z` shoreward; lineup near `z = 0`; waves travel `+z` | m |
| Board heading | `yaw = 0` seaward (`-z`), `yaw = +π/2` right (`+x`), `yaw = π` shoreward (`+z`); right turn positive | rad |
| Forward vector | `(sin yaw, -cos yaw)` in `(x, z)` | dimensionless |
| Peel direction | `peelDir = -1` peels toward `-x` and is a right-hander in this frame; `+1` mirrors | sign |
| Time | seconds on the simulation clock; `arrival` is when the crest reaches `z = 0` | s |
| Angles in schema | `peelAngle` is stored in degrees; all runtime yaw/pitch/roll are radians | deg / rad |
| Heights | metres above mean sea level for positions; wave `height` is nominal amplitude, not crest height | m |
| Speeds | m/s; accelerations m/s²; angular rates rad/s; angular acceleration rad/s² | SI |
| Tuning dials | `goodWaveShare`, `consistency`, `steepness` are 0–1 dimensionless; `catchGenerosity` is a dimensionless multiplier in [0.5, 2] | — |

### 6.2 Wave schema

**Per-wave generated specification**

| Field | Meaning | Units | Default-derived range / constraint |
|---|---|---|---|
| `id`, `seed` | Stable identity and seed label | — | string |
| `arrival` | Crest reaches lineup | s | schedule; first 20 s, then gaps/lulls |
| `height` | Nominal wave amplitude before shape gains | m | `[0.65 heightMin, 1.15 heightMax]` envelope-adjusted (at default set sizes 3–5 the floor is `0.8045 heightMin`); defaults `heightMin 1.2`, `heightMax 2.8` |
| `period` | Wave period | s | `[periodMin, periodMax]` (9–14) |
| `peelAngle` | Quality/closeout parameter; currently also scales broken-edge width | deg | `[peelAngleMin, peelAngleMax]` (2–70), class bands as documented below |
| `peelSpeed` | Breaking-front advance along the crest | m/s | `>= 0.05`; drawn 1.2–3.6 at defaults |
| `steepness` | Nominal face steepness parameter | 0–1 | 0.2–1.0 at defaults, class bands 0.1–1.0 |
| `shoulderLength` | Unbroken rideable wall length | m | `>= 1`; 14–52 at defaults |
| `consistency` | Along-crest regularity | 0–1 | 0.35–1.0 at defaults |
| `peakX` | World peak position | m | `peakOrigin + jitter`; defaults centre 26 m, jitter ±3.2 m for right-hander |
| `peakZ` | World peak position at break start | m | `waveSpeed * (breakStart - arrival) = -16 * waveSpeed` |
| `peelDir` | Peel side | sign | `-1` or `+1` |
| `quality` | Classification only; not a drawing input | enum | closeout / weak / average / good / exceptional |
| `setIndex`, `indexInSet`, `setSize` | Set bookkeeping | — | set size 1–∞; default 3–5 |

**Derived wave geometry**

| Field | Formula | Units |
|---|---|---|
| `waveSpeed` | `clamp(0.45 * period, 3.5, 6.5)` | m/s |
| `wavelength` | `waveSpeed * period` | m |
| `breakStart` | `arrival - 16` | s |
| `breakEnd` | `breakStart + shoulderLength / peelSpeed` | s |
| `closeEnd` | `breakEnd + 3.5` | s |
| `endTime` | `closeEnd + 12` | s |
| life start | `breakStart - 13` | s |
| crest `z` | `waveSpeed * (t - arrival)` | m |
| breaking front `x` | `peakX + peelDir * clamp(peelSpeed * (t - breakStart), 0, shoulderLength)` | m |
| shoulder end `x` | `peakX + peelDir * shoulderLength` | m |
| whitewater back `x` | `peakX - peelDir * 26` | m |
| along coordinate | `peelDir * (x - peakX)` | m |
| behind-front | `frontAlong - along` | m |

**Quality class shares** (default `goodWaveShare = 0.35`): exceptional `0.28 g`, good `0.72 g`, closeout `0.26 (1 - g)`, weak `0.30 (1 - g)`, average `0.44 (1 - g)`. At default: exceptional 9.8%, good 25.2%, average 28.6%, weak 19.5%, closeout 16.9%.

**Quality bands** are normalized within `[peelAngleMin, peelAngleMax]`; at defaults they map to closeout 2–14.2°, weak 19–30°, average 30–40°, good 40–59.8°, exceptional 51–66°. The overlap at 51–59.8° is intentional in the table; the class is drawn independently.

**Sampled fields** (per wave, CPU and GPU): `height` (m, sum across active waves), `steepness`, `foam`, `face`, `crest`, `envelope`, `broken` (0–1 masks), `foamAge` (s), `behindFront` (m). Field aggregation: height sum; masks max; foam age/behind-front from the max-foam wave.

### 6.3 Board schema

| Field | Meaning | Units | Current values |
|---|---|---|---|
| `length`, `width` | Board dimensions | m | 2.34 × 0.55 (7'8" funboard) |
| Probe station | Half-span of buoyancy samples | m | legacy 0.96 / 0.23; newer `0.42 L = 0.9828` / `0.5 W = 0.275` |
| Deck offsets | Target heave offset, pitch bias | m / rad | legacy `-0.025`, 0; newer `+0.055`, `+0.035` |
| Heave dynamics | Spring stiffness, damping or natural frequency / damping ratio | 1/s², 1/s or rad/s | legacy 30 / 8.2 (ζ ≈ 0.75); newer ω = √14, ζ = 1 |
| Pitch/roll dynamics | Same | as above | legacy 25 / 7.4 and 31 / 8.4 (ζ ≈ 0.75); newer ω = √18, ζ = 1 |
| Nose probe | Forward probe distance, deck rocker offset, clearance | m | 1.08, 0.075; legacy clearance 0.012; newer 0.025 |
| Integrator limit | Max internal step | s | legacy dt clamp 0.05; newer substep 1/60 and dt clamp 0.25 |
| Submersion exemption | Modes allowed to pearl/submerge nose | enum | pearl / turtle only (live implementation currently only turtle) |
| Locomotion | Paddle speed, accel/glide taus, turn rate, yaw taus | m/s, s, rad/s | defaults 1.6; 1.25/2.0; 1.4; 0.42/0.18/0.12/0.16 |

A board schema should carry all of these as one record, including the probe stations and the dynamics constants, and a board-specific set of locomotion/catch parameter overrides. The board must not be represented by constants embedded in the buoyancy function.

### 6.4 Catch and riding schema (constants currently in code)

| Constant | Value | Units | Meaning |
|---|---|---|---|
| `faceMin`, `foamMax`, `brokenMax` | 0.07, 0.62, 0.56 | 0–1 | Face-zone gates at generosity 1 |
| `headingAngle`, `maxHeadingAngle` | 60°, 80° | deg | Heading tolerance and hard cap |
| `speedRatio`, `minSpeed`, `reachRatio` | 0.24, 0.25, 0.85 | —, m/s, — | Required-speed scaling and paddle reach cap |
| `approachMin`, `propulsionTau`, `propulsionEstablish`, `sustainTime` | 0.08 s, 0.24 s, 0.34, 0.30 s | s / 0–1 | Window timing |
| `peelScale` | 0.45 | dimensionless | **Legacy hidden catch ease; target for removal** |
| `lineHeadingBonus`, `lineFaceEase`, `linePeakFacePenalty`, `lineTauEase`, `lineSustainEase` | 0.25, 0.35, 0.5, 0.5, 0.7 | — | Takeoff-line shaping |
| `steepRef`, `steepFloor`, `steepCeil`, `steepTauGain`, `steepSustainGain` | 0.8, 0.5, 1.15, 0.9, 0.9 | — | Wave-steepness shaping |
| `CATCH_LUCK` | base 0.12–0.97; floor 0.25, gain 1.15, exp 0.85; line ±0.3/0.25; clamp 0.02–0.97 | — | Probability curve |
| `footSlipChance` | 0.10 | 0–1 | Conditional slip on marginal band p ∈ [0.30, 0.62) |
| `RIDE` | shoulder vector (0.52, 0.854); steer gain 2.6; taus; slope gain 2.4; speed cap 9.5 m/s; exit bounds | mixed | Riding heuristics |

### 6.5 Parameter validation rules

The schema should reject or clamp at the boundary: positive `height`, `period`, `shoulderLength`, `paddleSpeed`, `turnRate`, `seaHeave >= 0`; `0 <= steepness, consistency, goodWaveShare <= 1`; `peelAngleMin <= peelAngleMax`, `peelSpeedMin <= peelSpeedMax`, `heightMin <= heightMax`, `gapMin <= gapMax`, `lullMin <= lullMax`; `wavesPerSetMin <= wavesPerSetMax`; `catchGenerosity` in [0.5, 2]; `dprCap > 0`; `footSlipChance` in [0, 1]; `peakJitter >= 0` with explicitly defined units; finite values only. The tune panel may show the raw control range, but the simulation core must never receive an invalid value silently.

---


## 7. Invariants

Each invariant should be enforceable by an assertion, a property test, or a documented test coverage boundary. "Status" reflects the current repository at `21d8997`.

| ID | Invariant | Current enforcement | Status |
|---|---|---|---|
| I1 | World geometry is player-independent: `peak`, shoulder end, and breaking front do not depend on `x/z/yaw`. | `wave-field.test.mjs` geometry invariance | Covered |
| I2 | `breakingFrontX` speed along the crest equals `peelSpeed`, clamped at shoulder end. | `wave-field.test.mjs` | Covered |
| I3 | `0 <= shoulder.remaining <= shoulderLength`; broken section never extends beyond the shoulder end. | Geometry formulas plus tests | Partly covered |
| I4 | Wave lifecycle phases occur in order approaching → forming → peeling → closing → dissipating; `breakStart < breakEnd <= closeEnd < endTime`. | Formula construction; phase tests | Covered by construction, not a dedicated property test |
| I5 | Finite output everywhere for finite inputs, including tuned extremes. | Soak NaN check; 648,000 steps across 6 seeds | Covered at defaults; not at tuned extremes |
| I6 | Same seed + same generation params produces identical wave sequence, samples, and packed uniforms. | `wave-field.test.mjs`, RNG determinism test | Covered |
| I7 | Changing only non-generation params does not regenerate wave sequence; changing a generation key regenerates deterministically. | `WaveField.setParams` logic; tests | Partly |
| I8 | `activeWavesAt` returns at most `MAX_ACTIVE_WAVES = 8` waves, ordered nearest-first with deterministic tie-break. | Soak cap check; implementation | Covered |
| I9 | CPU and GPU agree on height, steepness, foam, face, crest, foamAge, behindFront, and base sea within relative tolerance 1e-3 per sample and max 1e-4 over the test matrix. | `test/parity.test.mjs` | Covered for rendered field only |
| I10 | Catch and ride evaluate the same wave surface the player sees; any grace window is explicit and shared. | **Not satisfied** because of `peelScale` | Gap |
| I11 | Board nose clearance >= -0.02 m outside pearl/turtle states in soak; new model clearance >= 0. | Soak nose check; `board-physics` unit tests | Covered for `board-physics`; live legacy board not the tested model |
| I12 | Yaw rate stays within `turnRate` and yaw acceleration within `max(1.2, 4.5 * turnRate)`; no snaps on mode changes. | Soak rate/accel checks; yaw smoothness tests | Covered at defaults |
| I13 | Idle rest does not drift: at speed 0 in LINEUP/PADDLE, position is unchanged step to step. | Soak drift check; p02-inertia test | Covered |
| I14 | Every entered state exits within bounded dwell time except intentional rest states. | Soak dwell bounds | Covered |
| I15 | Catch probability is in [0.02, 0.97]; gate margins are in [0, 1]; phases only advance path none → approach → propulsion → takeoff and reset cleanly when gates drop. | `p02-catch-window.test.mjs`, probability tests | Covered |
| I16 | One takeoff event per attempt; a wave already sampled for an outcome cannot re-fire a new outcome in the same attempt. | Catch tests, `outcomeWaveId` guard | Covered |
| I17 | Riding exits are gentle and always return to prone in place; no automatic paddle-back. | `p03-riding.test.mjs`, soak settle check | Covered |
| I18 | Race-free determinism: no wall-clock time or unseeded randomness in physics; only the world simulation clock and keyed RNG. | Code review; seeded tests | Covered at present (outcome RNG keyed by rounded time) |
| I19 | Active-wave band and cap do not drop a wave near the player anywhere in the playable area. | **Not enforced**; fixed band and cap | Gap for future spots |

---

## 8. CPU/GPU parity

**Mechanism**

- `WAVE_SHAPE` and `LIFECYCLE` in `src/wave.ts` are the source for generated GLSL in `src/render/wave-glsl.ts`; `SEA_HEAVE_TERMS` generates `baseHeight`.
- `packWaves` packs `arrival`, `height`, `period`, `steepness`, `peakX`, `peelAngle`, `peelSpeed`, `shoulderLength`, `consistency`, `breakStart`, `peelDir` into three `vec4[8]` uniform arrays.
- `scene.ts` uploads exactly `field.activeWavesAt(t).slice(0, MAX_WAVES)`, the same list CPU queries use.
- `test/parity.test.mjs` compiles the generated GLSL through a numeric evaluator and compares seven fields plus base sea at 9 times (0–420 s) and 300 random points per time; it also asserts the live scene contains the generated shader and shared active list.

**What parity guarantees today**

- Rendered surface equals CPU surface for the canonical active list, within the tested tolerance.
- Sea heave and wave height use the same generators, not hand-copied numbers.

**What it does not guarantee**

| Gap | Consequence | Design fix |
|---|---|---|
| Catch uses `sampleCatch` with `peelSpeed * 0.45`; no GPU mirror | Catch timing disagrees with rendered whitewater | Remove hidden scaling or expose a named gameplay field and test it separately against the render |
| `waveFade` is applied to render/buoyancy but not to gameplay sampling | Startup attenuation mismatch | Apply fade consistently to physics or start gameplay only after fade; document |
| GPU float32, CPU float64, absolute time uniforms | Phase precision drift in long sessions | Rebase time per session/window; extend parity test to long `t` and replay |
| Parity matrix limited to default params and one seed | Tuned/special waves can diverge | Add seeds, extreme heights/periods, left-hander, max active waves |
| `envelope`/`broken` masks and aggregate ties not checked | Future mask consumers can diverge | Expose and test all sampled fields or derive them from tested fields |
| Two sea models and two board models | Parity claim applies only to live path | Delete or merge the orphan paths |
| GPU has no board parity | Not applicable; board is CPU-state driven, but verified model must be the live one | Use one board model and add transform-invariance tests |

**Target parity contract**

One canonical surface sample per active wave; GLSL generated from the same schema; CPU and GPU consume the same active list and the same time base; gameplay sampling is either the canonical sample or a named variant with its own parity test; parity CI covers the full playable parameter matrix and long time horizons.

---

## 9. Extensibility

### 9.1 New boards

Add a board specification with dimensions, probe stations, deck offsets, per-axis buoyancy dynamics (or a shared physical parameterisation with mass/volume later), nose geometry and submersion rules, plus its locomotion profile and catch reach parameters. The buoyancy step and movement law should read the spec, not board-specific constants. Required checks: float equilibrium on flat water, pitch/roll response to a known plane, nose clearance soak, yaw/acceleration invariant, and catch reachability with the board's paddle speed. The live scene should consume the same board spec as the tests.

### 9.2 New spots

Add a spot specification covering: world origin and orientation, coast/shore distance and landmark anchors, reef/peak band (centre and allowed jitter in metres), allowed peel direction and side, bathymetry or at least a depth/break-threshold curve, shoaling profile, playable corridor and active-wave band, and the local wave parameter ranges. Remove `peakOrigin`, `peakJitter` ratios, and `SHORE_YAW` assumptions from the generic wave generator. Wave quality bands should be expressed in physical degrees, not normalized to whichever parameter bounds happen to be configured. Spot tests should prove world-fixed geometry, active-wave coverage across the playable corridor, and rider line compatibility (shoulder direction must follow the spot, not a global constant).

### 9.3 New forecast sources

Define a source contract with: source id, valid time window, seed/snapshot key, a sequence of wave specifications (or a compact schedule/sea-state description from which the existing draws are derived), and a deterministic fallback. The default source is the current seeded synthetic schedule. A real source (buoy, weather model, manual "set today" recipe) must be mapped into the same schema and must not touch rendering directly. Time compression, cache/snapshot behaviour, offline fallback, and reproducible review keys should be explicit. The roadmap currently parks real weather/swell data; this contract leaves a clean seam without changing current behaviour.

### 9.4 New wave shapes or gameplay windows

Any new effect (e.g. depth-limited breaking, a second swell direction) should be added to the schema and the generated GLSL from one definition, with a CPU/GPU parity case and an invariant. Gameplay-only easing must be declared as such, never disguised as the rendered wave.

---


## 10. Known approximations versus real physics

| Area | Inwave model | Real physics | Consequence / status |
|---|---|---|---|
| Wave generation | Seeded explicit sets and lulls, independent parameter draws | Swell spectra, interference beats, fetch/duration, refraction over reef | Chosen for controllability and readable rhythm; keep as synthetic default |
| Surface shape | Gaussian cross-section plus envelope, lump, shoal, billow, swell row | Nonlinear wave profile, orbital motion, wave-wave interaction | Visually controllable; not quantitative |
| Dispersion | `c = clamp(0.45 T, 3.5, 6.5)`; `λ = c T` | Deep water `c = gT/(2π)`; shallow water `c = sqrt(g h)`; dispersion relation `ω² = gk tanh(kh)` | Period and wavelength are not physically linked; document as pacing model |
| Peel geometry | `peelAngle` independent of `peelSpeed`; front moves along crest at `Vp` | Breaking-point trajectory linked to wave celerity and peel angle (`Vp ≈ c / sin α`, or `Vp = c / tan α` depending on angle convention) | Geometric angle is `atan(c/Vp)` (≈48–79° at defaults); true closeouts are not geometric; main physics debt |
| Breaking | Kinematic behind-front mask with edge width driven by peel angle | Depth-limited breaking (`H ≈ 0.78 d`), reef bathymetry, steepness and lip instability | Breaking location is authored, not predicted |
| Shoaling | Smoothstep amplitude gain 32 s → 5 s before arrival | Energy flux conservation, Green's law, refraction/diffraction | Visual amplification only |
| Whitewater | Age-decayed foam mask plus Gaussian billow | Turbulent bore, entrainment, advection | Presentation approximation |
| Catch | Deterministic gates plus designed probability curve; hidden peel scaling | Board trim, planing, entry timing, wave steepness and pocket | Feel model; `peelScale` is the one deliberately hidden correction to remove |
| Board buoyancy | Decoupled one-dimensional springs toward a sampled plane; no mass/inertia/added mass/lift | Rigid-body hydrostatics/hydrodynamics with coupled heave/pitch/roll, planing lift, drag | Good visual lag; two implementations must be unified; not a force source |
| Movement | First-order speed/yaw lag toward targets; wave drive as speed target | Mass, thrust, drag, momentum transfer, sideslip | Smooth control law, deliberately not Newtonian |
| Encounters | Threshold by nominal `height > 2.4 m`; scripted ease displacement and 360° roll | Wave impact, buoyancy loss, roll moments | Readable stage effect, not dynamics |
| Riding | Gaze-select line, fixed shoulder vector, heuristic target speed, finite-difference slope | Gravity along face, rail pressure, trim, pump, pocket acceleration | Good feel on authored wave; generalize line model for new spots |
| Sea | Four non-dispersive sine terms, total amplitude 0.257 m | Directional spectrum with dispersion | Presentation layer; orphan Gerstner sea should be removed or explicitly adopted |

---

## 11. Migration plan

The migration is ordered to preserve current feel and tests at every step. Each phase should land as its own slice with a runnable verification; no phase changes gameplay defaults without an owner playtest.

| Phase | Goal | Changes | Verification / acceptance | Risk and rollback |
|---|---|---|---|---|
| 0. Baseline and contracts | Lock current observable behaviour and document schemas | This document; add missing invariant tests only in a later code slice (no behaviour change); record golden wave traces and parity vectors | Existing suite green; trace at `21d8997` stored as reference | Low; documentation only at this step |
| 1. Canonical board and sea | Remove duplicate physics paths | Route `src/scene.ts` through `board-physics.ts` (or explicitly choose the legacy model and delete the other); delete/retire legacy stepBoard and BoardState from `wave.ts` and `wave-field.ts`; retire Gerstner `sea.ts` or make it the single sea model; align probe stations and constants | Board unit tests, nose-clearance soak, first-frame settle check, player-view visual sanity check; no change in wave/surface parity | Medium visual/feel risk; keep a temporary adaptation switch only during the phase, remove after acceptance |
| 2. Wave honesty | Make catch and ride see the same wave as the render | Replace `peelScale` with an explicit catch grace (e.g. a named approach window or front-lead field sampled consistently) or remove it; make `waveFade` consistent between physics and render; unify steepness source for catch; document outcome determinism key | Catch window, angle balance, naive-catch, riding, and soak tests; new parity test that gameplay sampling matches rendered fields at the same time | High gameplay sensitivity; tune behind a default-off flag until owner playtest accepts |
| 3. Parameter schema and validation | Single source of units, ranges, and quality semantics | Extract wave/board/spot/catch schemas; move degree-based quality bands to physical thresholds; remove generator magic ratios into spot spec; validate at parse/update boundary; keep URL tune backward compatible | Schema tests for valid/invalid inputs; invariant suite at tuned extremes; verify same defaults produce same traces | Medium test churn; adapters preserve parameter names for existing tune links |
| 4. Physical kinematics (optional, after playtest) | Make peel geometry and dispersion physical | Define the peel-angle convention explicitly; derive `peelSpeed` from `waveSpeed` and `peelAngle`; add dispersion-consistent speed/wavelength; replace or layer depth-limited breaking and shoaling over a reef profile; update render/lifecycle from the same equations | New spot/wave property tests; CPU/GPU parity expanded; soak invariants; owner playtest of feel and readability | Highest feel risk; stage behind a spot/wave "model version" so the current synthetic model remains reproducible |
| 5. Forecast seam | Prepare external wave sources | Introduce forecast source contract; keep seeded synthetic source as default; add snapshot/cache and deterministic replay keys; leave real weather data out until owner unparks it | Deterministic schedule tests; source-swap test using a fixed snapshot; no live network dependency in gameplay | Low until a real source is added; adapter can be removed without affecting core |
| 6. Extensibility hardening | Make boards/spots data-driven | Board, spot, and forecast schemas become the only inputs; remove remaining global assumptions (`SHORE_YAW`, fixed active band, hard-coded shoulder vector); add per-board/per-spot test matrices and parity/soak slices | Multi-board buoyancy/movement tests; multi-spot geometry corridor tests; full CI matrix within performance budget | Incremental; each new spec is opt-in and defaults remain unchanged |

**Migration guardrails**

- Never land a physics migration and a tuning change in the same slice; change one axis at a time.
- Every phase must keep the full soak invariants green, not only targeted tests.
- Preserve deterministic review seeds and tune URL keys; version any RNG draw-order change.
- Keep `MAX_ACTIVE_WAVES` and render-uniform budget constraints in the acceptance check; physics extensions must not silently exceed the performance budget.
- Update AGENTS.md/STATE.md decision records when a settled choice (for example, the catch ease or the board model) is superseded.

---

## 12. Open questions for owner decision

1. **Board model:** adopt the critically damped `board-physics.ts` as the single live model, or port its nose projection into the legacy integrator? (Recommendation: adopt `board-physics.ts` and tune offsets to preserve the current first-frame look.)
2. **Sea model:** keep the slower non-dispersive `SEA_HEAVE_TERMS` as the sole sea layer, or move to the Gerstner dispersion model? (Recommendation: keep `SEA_HEAVE_TERMS` for now; remove the orphan path.)
3. **Catch honesty:** should the hidden catch ease become a visible longer approach window, or be removed and replaced by a wave-schema grace parameter that all layers share?
4. **Peel angle:** which convention is authoritative for a future physical peel model — `Vp ≈ c / sin α` or the geometric `Vp = c / tan α` — and should the current `peelAngle` parameter be kept as a feel dial or redefined as the geometric angle?
5. **Forecast scope:** confirm that real weather/swell data stays parked and that only the seeded synthetic source is in scope for this milestone.
6. **Wave quality semantics:** should the documented 30°/40°/66° thresholds remain fixed physical degrees when parameter bounds are tuned, or become relative bands?

---


## 13. File-level audit summary

| File | Role in target architecture | Required action |
|---|---|---|
| `src/params.ts` | Tunable defaults and schema source | Add validation metadata and unit/range descriptions; separate wave-gen, feel, scene, and sound groups |
| `src/wave.ts` | Canonical wave field and base sea | Remove legacy board model and duplicate sea ownership after canonical board/sea decision; parameterize spot geometry |
| `src/wave-field.ts` | Schedule metrics and compatibility alias | Keep metrics; remove re-exported duplicate physics if any remain |
| `src/render/wave-glsl.ts` | Generated GLSL and pack layout | Extend generated mirror for any new schema field; keep parity generation test |
| `src/board-physics.ts` | Canonical board buoyancy (proposed) | Make live; move constants into board schema; add board-spec tests |
| `src/sea.ts` | Orphan Gerstner sea | Retire, or adopt as the single sea model in a future physical phase |
| `src/movement.ts` | Movement inertia law | Move board-specific constants into board schema; document control-law nature |
| `src/catch-window.ts` | Catch gates, probability, outcomes | Remove hidden peel scaling; unify steepness source; keep seeded outcome contract |
| `src/riding.ts` | Riding line, speed, exits | Generalize shoulder/line model for spot geometry; keep gentle exit guarantees |
| `src/surfer.ts` | Layer orchestration | Keep modes and outcome stages; route all physics through canonical layer APIs |
| `src/scene.ts` | Live render/buoyancy integration | Consume canonical board/sea/wave modules; fix `waveFade` consistency |
| `test/parity.test.mjs`, `test/soak-invariants.test.mjs` | Contract enforcement | Extend matrix for gameplay variant, long time, tuned extremes, multi-board/spot |

*End of document.*
