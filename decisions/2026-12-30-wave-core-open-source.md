# Extract wave logic as standalone open-source core

Wyatt, 2026-12-30: the wave logic may be extracted and open-sourced
separately.

Plan: `src/wave.ts` evolves into a pure TypeScript package with zero
Three.js dependency — analytic wave field (peak, peel angle/speed,
height, steepness, shoulder, consistency), set scheduling, lifecycle,
world coordinates, catch-window evaluation. Rendering (scene.ts)
consumes it; gameplay and tests read the same equations. Keep the
module boundary clean from M2 onward so extraction is a move, not a
rewrite. Licence decision pending Wyatt (MIT likely).
