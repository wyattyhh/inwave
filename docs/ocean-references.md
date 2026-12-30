# Ocean references

External projects studied for shading techniques. We borrow mechanisms,
never wave fields: inwave waves stay analytic (peak, peel angle, height,
period) so picture and gameplay read the same equation.

## Ultra-Water (IanCadle, MIT) — studied 2026-12-30

Wyatt verdict: overall result not liked; configurations and
implementations worth referring to. Demo deployed for inspection at
ultra.inwave-d3e.pages.dev. Full demo bundle 206KB gzip (Three.js
0.186 + GUI + island), inside our 300KB budget, but FFT waves cannot
produce one judged peeling wave.

Techniques to refer to:
- Foam texture: lace pattern + "cauliflower" billow height/gradient;
  coverage erodes with age (solid -> holes -> lace); thin foam tinted
  by water beneath, glows backlit; waterline foam as broken drifting
  patches, never a white rim.
- Glints: GGX lobe as finite facets, Poisson count per pixel cell,
  crossfaded so they twinkle instead of speckling.
- Slope variance roughness (LEAN-style): mips of squared slopes give
  roughness; unresolved Cox-Munk remainder added. Grazing angles stay
  smooth instead of noisy.
- Plunging lean: lip lean and Gerstner pinch share one budget so the
  heightfield never folds. Relevant when our face steepens.
- Breaking limit 0.42 x depth, Green's law shoaling, peel sections
  breaking early/late with a new layout per wave.
- Mobile profile: resolution 0.6, 2x MSAA, reflections 0.35 scale, no
  bloom; auto-resolution steps down on missed vsync. 60fps live on a
  Snapdragon 7+ Gen 3 phone in their measurements.

## MengTo ultra-realistic water (MIT)

- 8 Gerstner waves, deep-water dispersion, L 78 -> 3.1m, A 0.8 -> 0.02m.
- Per-pixel analytic derivatives; each wave faded at its pixel
  footprint so glitter/foam stay sharp on coarse horizon triangles.
- Glitter: pow(R.L,90)*1.2 + pow(R.L,12)*0.06 + pow(R.L,1400)*40
  (HDR, bloom catches it; we cap instead, no bloom).
- Jacobian lace foam: crest smoothstep(0.6,0.28,J), Worley threshold.

## three-stylized-water (MIT)

- Intersection foam where surface meets objects: our board waterline.
- Crest colour from Gerstner height; surface foam parallax layer.
