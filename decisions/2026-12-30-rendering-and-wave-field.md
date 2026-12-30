# Rendering and wave-field route

> Note: the WebGL2-vs-Three.js part of this record was superseded on 2026-12-30 by decisions/2026-12-30-threejs.md (owner accepted Three.js). The wave-field decision stands.

## Context
The game needs single readable peeling reef waves (shoulder, peak, random quality) in first person, outline + flat-colour style, low cost on phones, instant open. Research in `docs/wave-research.md`: FFT oceans and Gerstner waves cannot produce a single peeling wave; shallow-water physics cannot draw a folding lip and leaves quality uncontrolled; surfing games all use analytic parametric wave fields.

## Options considered
1. Self-built analytic parametric wave field (each wave a parameter set: peak, peel direction/angle, height, period, quality) + a few Gerstner waves for sea heave/glitter/wind texture + WebGL2 low-poly flat shading.
2. Same wave field + Canvas 2D strip rendering (lowest cost, purest flat look; glitter and face gradients are harder).
3. Ready-made FFT/Gerstner ocean projects (jbouny/fft-ocean, gasgiant/FFT-Ocean, etc.) — open sea, no wave selection.
4. Celeris-WebGPU shallow-water simulation — most physical, no lip, uncontrolled quality, needs WebGPU.

## Decision
Wyatt approved the research recommendation: option 1. Canvas 2D stays a fallback only; no dual implementation. Peel angle is the single quality scale (0° closeout, ~30° rideable floor, 45–66° most comfortable).

## Consequences
- Picture and gameplay read the same equation; reading waves is learnable and the visuals stay honest (constitution, principle 4).
- The wave-field maths is the project's core asset; M1 validates it before visual polish.
- surf-js is the closest reference but has no licence: read its design, copy no code.
