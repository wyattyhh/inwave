# Night sea: deep indigo water + single moon reflection path (2027-01-02)

Context -> Options considered -> Decision -> Consequences.

Branch `visual/night-sea-moonlight`, base `e603a63`. Display-only slice
(no wave physics/geometry/scheduling, riding, camera, body or arms).

## Context
Wyatt's night playtest: the night sea read grey-blue and cartoonish, and did
not reflect the moon on the water. Three constraints bound the fix:

1. Night water must be true deep sea indigo/navy (blue-dominant, saturated),
   not cyan-grey or a flat wash.
2. Moonlight must form one realistic reflection path from the moon's
   direction, broken by wavelets and shimmer, with cool moonlit wave
   crests/faces and moonlit whitewater - no painted texture, no cartoon glare.
3. Noon/dusk/dawn must not regress; 24h curve continuity and night
   readability floors stay; no performance/assets blow-up.

Historical constraint (owner decision after pop-up): the old twin reflection
streaks came from normal/fresnel/faceBlend-driven specular terms that split
the light path into two parallel rails; calm water must never get a white
foam ring. A moon path may return only if it is a single column that cannot
split.

## Root causes
- **Grey-blue water**: the NIGHT anchors were cyan-grey (`seaDeep`
  `[0.024,0.086,0.116]`, green ~74% of blue), the shader night multiplier
  `seaTint = (0.38,0.52,0.86)` let green stay high, and - most of all - a
  flat additive night wash `col += (0.030,0.048,0.070)` lifted every pixel
  toward desaturated grey-blue. The backlit subsurface term stayed jade
  green at night (28% of full strength).
- **No moon path**: all normal-driven paths were removed (correctly) with
  no replacement, so the moon only existed in the sky dome.
- **Flat cartoon look**: `reflectionSky` used fixed teal-ish multipliers at
  night and the foam fresh-foam lift/crest lip stayed neutral-warm.

## Options considered
- **(a) Normal/fresnel-driven moon specular** (re-add reflect/view-dot
  style path). Rejected: that is exactly the mechanism that split into twin
  rails after pop-up; test/sea-reflection-foam forbids it.
- **(b) Screen-space or projected moon texture**. Rejected: reads as a
  decal, does not sit on the wave surface, needs an asset.
- **(c) Geometric world-plane moon column** (`iwMoonPathWeight`): the mirror
  path on the sea plane is one angular wedge around the moon azimuth as seen
  from the camera. Compute only from world xz, camera xz and `uSunDir.xz`
  (no surface normal, no `faceBlend`, no `geoSlope`), with anisotropic
  world-space noise (high frequency along the sightline, low across) that
  stretches fragments horizontally across the column like moon glitter, plus
  sparse bright cores and a faint soft column underneath. Adopted.
- **(d) Palette only / shader only**. Neither alone fixes both the
  grey-blue wash and the missing reflection; both layers were changed, with
  day anchors and day shader paths untouched (night-only `mix` branches).

## Decision

### Palette (`src/time-color.ts`, NIGHT anchor only; all other anchors untouched)
- `skyTop [0.008,0.024,0.068]`, `skyHorizon [0.030,0.075,0.170]`
- `seaDeep [0.016,0.048,0.140]` (floor lifts to L=0.050)
- `seaShallow [0.034,0.112,0.310]` (floor lifts to L=0.120)
- `faceDark [0.010,0.034,0.100]` (L=0.034)
- `foam [0.32,0.42,0.53]` (cool moonlit silver-blue, max channel 0.53 < 0.55)
- `glitter [0.66,0.79,0.98]` (moon silver-blue)

Readability floors/ceilings and `nightLift` are unchanged.

### Sea shading (`src/scene.ts`, `src/render/wave-glsl.ts`)
- Night `seaTint` `(0.38,0.52,0.86)` -> `(0.36,0.46,0.96)`: keeps green
  down and blue up.
- Flat night wash `(0.030,0.048,0.070)` removed; replaced by a subtle
  blue-biased lift `(0.003,0.008,0.024)` (the wash was the grey-blue
  culprit). Rendered night tones: deep ~sRGB (4,24,65), shallow/crest
  ~(14,52,118) before the moon path.
- `reflectionSky` gets night-only cooler blue multipliers (day unchanged).
- Moonlit layers: face moon-rim and new crest lip moon-rim are cool
  silver-blue; fresh foam lift cooled; night subsurface translucency becomes
  blue instead of residual jade green.
- `iwMoonPathWeight` added at the end of `seaDisplayGlsl` (display-only,
  parity-exempt, scalar args so `test/glsl-eval.mjs` evaluates it exactly):
  `(px, pz, camX, camZ, moonX, moonZ, t, viewDist, nightAmt, strength)`.
  Angular column half-width 0.050..0.082 rad (soft edge), near fade
  2.2..7.5 m (no splotch under the board), far fade 120..280 m, three
  anisotropic value-noise octaves remapped to full contrast, glints + bright
  cores + faint soft column, clamped to 0.85. Scene adds cool moonlight
  `vec3(0.62,0.78,1.0) * moonPath * 0.62`, masked by existing foam/spray/
  wake so whitewater stays whitewater. `iwNaturalGlitter` dimmed to 55% at
  full night so scattered sparkle does not dilute the path.
- Cost: +3 value-noise evaluations in one helper, no assets, no new
  uniforms (`uSunDir.xz` already existed). Build 249.6 KB gzip / 300 KB
  (+2.0 KB from 247.6 KB).

## Consequences / verification
- `test/sea-reflection-foam.test.mjs` (8/8): old streak prohibitions kept;
  new moon path tests: off-column max 0, on-column max 0.850, mean 0.365,
  53.8% bright (>0.25) and 33.2% dark (<0.08) gaps; cross-sections one
  contiguous envelope (<0.16 rad half-width) with zero 1.5 m outside either
  edge (no twin rail); centroid follows a rotated moon azimuth within 0.02;
  fixed-point twinkle swing > 0.15; day/strength-0/near/far/degenerate all
  exactly 0; source test forbids faceBlend/nGeo/geoSlope/fresnel/sheen/
  sunPath/reflect( in the helper and a single scene wire.
- `test/time-color-curve.test.mjs` (10/10 incl. new assertion): night
  seaDeep/seaShallow/faceDark/skyHorizon blue-dominant B >= 1.8 G, G > R,
  saturation >= 0.70; 24h 6-minute sampling max component step 0.066
  (limit 0.10), max luminance step 0.042 (limit 0.05); dusk continuity
  unchanged; readability floors + foam ceiling + nightLift pass.
- `test/entry-flicker.test.mjs`: night splash skyTop hex updated
  `#193248` -> `#162b4a` (palette-derived expectation).
- Noon/dusk/dawn palette anchors untouched; day shader branches unchanged
  (night-only mixes).
- Full fast suite: 512/514 pass; the 2 failures
  (`test/seated-body-frustum.test.mjs`) reproduce on base `e603a63` and
  belong to the body lane (other session), not this slice.
- Sanity: numeric probes of the palette, GLSL helper and curve (no
  screenshot loop; browser binary absent in this container). No production
  deploy, no merge to main. Wyatt phone playtest needed for the moon path
  brightness/width and the night blue depth on a real screen.
