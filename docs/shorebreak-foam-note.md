# ShoreBreak foam/whitewater — Lucy's reading note (2026-12-30)

Read personally: `src/glsl/foam.js` (331 lines), `src/whitewater/
foamNoise.js` (69), `src/glsl/breaker.js` stage table + header,
`src/whitewater/Whitewater.js` header/structure (1,853). MIT licence
(Christopher Canavan) — adapt with attribution.

## Borrow / adapt

1. Foam lifecycle, not foam texture: blanket (opaque, lumpy) ->
   tearing (holes nucleate and grow, soft grey pockets first) ->
   lace (Voronoi-wall net, broken segments, patchy) -> veil. Our
   whitewater behind the peel front should age through these stages
   by time-since-breaking, which P01 geometry gives us per point.
2. `foamHoles` / `laceWall` GLSL: additively-weighted Voronoi holes
   (smooth-min, soft walls) and F2-F1 lace walls, both in a local
   metric stretched along flow direction. Small, self-contained,
   adapt directly with attribution. Flow direction for us = peel/
   shoreward direction from wave-local coords.
3. Mean-preserving detail fade: unresolved filaments keep mean cover
   (faint veil), never dim to nothing; footprint-filtered via dFdx.
   Fixes distant foam disappearing / shimmering.
4. Crest foam gating: only on crest top (surface normal check),
   noise-broken, never streaking down the steep face. Matches our
   t=12 failure (straight crest stripe): break the stripe with noise
   + let whitewater cascade only behind the breaking front.
5. Baked tileable Worley noise texture (foamNoise.js): 128px RGBA,
   lumps + erosion channels, mip-mapped. Cheap; use for blanket
   lump shading instead of per-pixel Voronoi where possible.
6. Breaker stage-table idea: morphology as keyframed stages over
   normalised time-to-impact (steepening -> lip -> impact ->
   collapse), logistic peel timing along crest. Informs P01/P02
   interface; do not copy their camera-matched constants.

## Do not adopt

- GPGPU whitewater particles (Whitewater.js): half-res multi-pass,
  ring buffers, SWE solver coupling. Far beyond phone 60fps and our
  flat-colour art direction.
- Shallow-water/swash solver, advected material coordinate sets,
  far-field handoff: their foam state comes from a simulation we do
  not have; ours comes analytically from peel-front age.
- Photoreal constants (bubble grain 380/m etc.): our scale/art is
  stylised; keep structure, retune scales up.

## Interface to inwave

P01 provides per-point: distance behind breaking front, time since
breaking, peel direction, wave height/steepness. Foam shader maps
age -> blanket/tearing/lace mix; crest foam from crest proximity +
normal gate. No simulation state.

## Harsh acceptance for the Kimi foam brief (after P01 accepted)

- Noon t=12: breaking wave reads as breaking — noise-broken crest,
  whitewater cascading behind front, shoulder clean ahead of front.
- Foam ages visibly: fresh blanket near front, torn/lace further
  behind; no uniform white patch, no straight stripes, no grid.
- Sunset same readability, no cream blowout.
- 60fps budget intact, bundle <=300KB gzip, attribution comment in
  shader source.
