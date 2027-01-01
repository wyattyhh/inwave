# inwave — Brand Language

> One system for how inwave looks and sounds in words. Scope: all UI chrome
> (corner, hint, sound toggle, `?tune` panel, favicons, OG art, future pages).
> The in-scene look — sea, board, surfer, shaders — belongs to the scene/logo
> agent (`src/scene.ts`); this file governs everything wrapped around it.
> North star (constitution): minimal, relaxing, no start and no end. Every
> rule below serves calm.

---

## 1. The mark

The mark is the lowercase word **inwave** rendered as a liquid chrome
wordmark: the letterforms are drawn in a thick, rounded, glassy script with
the "w" rising into a wave curl on the right. It reads as water, not as type.

- **Case**: always lowercase. Never `Inwave`, never `INWAVE`.
- **Material**: chrome on deep blue — bright specular highlights along the
  top of each stroke, a dark navy core, and a cool blue mid-tone. The mark
  is the only place in the system that carries a *material*; everything else
  around it is flat colour.
- **No tagline in the lockup**. The tagline — *Somewhere in the wave* — lives
  in prose and meta descriptions, never bolted onto the logo.

### Construction (raster, not vector)

The mark is a **raster** asset, not a traced vector. This is a measured
decision, not a shortcut: the source is a continuous-tone chrome render, and
a faithful vector trace needs one flat path per visible facet.

| Asset | Trace | Size | Verdict |
|---|---|---|---|
| `vtracer` fine trace | 8 827 paths | 2 679 KB | 80x the raster, still shows edge fringe |
| `vtracer` poster (16 colours) | 564 paths | 296 KB | bands; the chrome collapses into flat facets |
| **Optimised transparent WebP** | — | **35.6 KB** | **pixel-faithful — shipped** |

So the shipped mark is an optimised transparent raster plus an SVG wrapper
around it:

- `public/logo.webp` — 512px wide, transparent WebP. The runtime asset.
- `public/logo.png` — 341px wide, transparent PNG. The lossless raster.
- `public/logo.svg` — a self-contained SVG wrapper that embeds the PNG
  raster as a data URI, so it works anywhere an image does.

Both are produced by `scripts/generate-logo.py`, which cuts the mark out of
its source plate (`assets/logo-source.webp`): the cream plate, the drop
shadow and the warm halo are removed, the edge pixels are un-premultiplied
against the local plate colour (this is what kills the cream fringe), and the
result is cropped tight to the mark's content.

### How the binary assets are stored

The PNGs and the WebP are committed as **base64 sidecars** —
`public/logo.webp.b64`, `public/logo.png.b64` and the icon sidecars — and
`scripts/build.mjs` (and the dev server) decode them back into the exact
binary bytes in `dist/`. The reason is transport, not taste: this repository
is pushed through a GitHub transport that writes file bodies as text, so a
raw PNG cannot be pushed as a file body at all, while its base64 can. The
sidecars are plain ASCII and are the canonical form in git; `dist/` ships
byte-for-byte what a binary push would have produced, and
`test/logo-integration.test.mjs` asserts that decode is exact. The SVG
wrappers (`logo.svg`, `favicon.svg`) need no such treatment — they are text
already, and they embed their raster as a data URI.

If the repository is ever pushed over a transport that can carry binary,
running `python3 scripts/generate-logo.py && python3 scripts/generate-icons.py`
and committing the decoded files directly is the equivalent change.

### On-page use

The homepage loads **no webfont** — the bundle budget is a hard gate and
external assets are banned. The mark is a static file in `public/`, fetched
once and reused by the corner badge and the deck badge. Because
`scripts/build.mjs` counts only the JS initial graph against the gzip
budget, a static logo costs the budget nothing.

---

## 2. Colour palette

The sea is the brand. Everything else is light on the sea.

| Token | Hex | Name | Role |
|---|---|---|---|
| Night | `#062a3a` | Deep teal **sea** | Page base, panel ground, deepest water |
| Deep teal | `#0a4a63` | **Deep teal sea** | Mid-water, gradient midpoint |
| Sea teal | `#0e7a8a` | **Sea** | Horizon water, filled controls |
| Glitter blue | `#59b8c4` | **Blue** | The one interactive accent: sliders, focus, links-on-hover |
| Wave pink | `#f2a5b8` | **Pink** | Warm accent; dusk light only |
| Sunset gold | `#efc57e` | **Sunset gold** | Rarest accent: highlights, the favicon curl dot |
| Foam | `#f2f8f5` | **Off-white (foam)** | All UI text, strokes on dark ground |
| Foam dim | `rgba(242,248,245,0.66)` | Foam at rest | Secondary text, corner at rest |

Usage rules:

1. **Sea colours dominate** (~90% of any surface). Foam is for type and thin
   strokes. Blue is interactive-only — never decoration. Pink and gold are
   accents of light (the mark, dusk, night windows), never large fills.
2. **Text on dark always passes** AA: foam on Night ≈ 12.6:1; foam-dim ≈ 8:1.
   Never set body text below foam-dim opacity, never use gold or pink for
   small text — they fail contrast on the sea.
3. **Grounds are translucent, not opaque.** Panels float on the sea like
   mist: 0.24–0.94 alpha of Night over the scene, never a solid slab.
4. **One gradient only**: Glitter Blue → Wave Pink, reserved for the mark
   and the wave mark. It is never used for buttons, backgrounds or borders.
5. Hairlines (separators, control borders) are foam at 0.18–0.5 alpha —
   light on water, never solid grey.

---

## 3. Typography

Two voices only: the **mark** and the **system sans UI**.

- **Brand moments**: the chrome mark (see §1). It is the only brand element;
  there is no wordmark typeface in the system any more.
- **All UI copy**: the platform stack
  `-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif` — the sea is
  the visual subject; the type stays quiet and native.

Scale (as shipped on the homepage):

| Element | Size / line | Weight | Tracking | Case |
|---|---|---|---|---|
| Corner mark | 76–100px wide | — | — | — |
| Hint pill | 12px / 1.45 | 400 | 0.06em | sentence |
| Tune panel title | 12px / 1.35 | 600 | normal | sentence |
| Tune group heading | 11px | 600 | 0.08em | UPPERCASE |
| Tune label / stat | 12px / 1.35 | 400 | normal | sentence, `tabular-nums` for numbers |

Rules: mobile sizes drop 1px, never more; letter-spacing never exceeds 0.11em
(air, not shouting); no text under 10px; numbers that update live use
`font-variant-numeric: tabular-nums` so nothing twitches.

---

## 4. Logo usage

**Clear space**: on all four sides, keep a margin at least the height of the
wave curl on the right (≈ 12% of the mark's height). Nothing — text, edge,
UI — enters it.

**Minimum sizes**: the mark on the homepage is 76–100px wide; the favicon
renders at 16–32px by design, on the Night tile.

**Don'ts**:

- Don't stretch, skew or rotate the mark.
- Don't recolour it — the chrome material is the mark. On the deck it is
  deliberately warmed into the resin (see §11), and that is the only place
  its colour is altered.
- Don't add taglines, URLs, borders or boxes to the mark.
- Don't place it on a light ground without the Night tile behind it (the
  icon set); on the page it sits directly on the sea.
- Don't animate it letter-by-letter; if it moves at all, the whole mark
  moves as one (see §6).

---

## 5. Favicon & app icon

**Favicon**: a rounded Night tile with the chrome mark centred on it, at 82%
of the tile width. The mark is a raster, so `public/favicon.svg` is a
self-contained SVG that embeds a 64px PNG of that composition (an external
reference would not load in a favicon).

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <image width="64" height="64" href="data:image/png;base64,..."/>
</svg>
```

The 16px and 32px PNGs, the 180px apple-touch icon and the 1200x630 OG card
are all generated from the same composition by `scripts/generate-icons.py`
(the PNGs land in the repo as base64 sidecars — see §1, *How the binary
assets are stored*),
so the icon set can never drift from the mark.

**App icon (512×512)**: the same construction scaled — Night ground, corner
radius 22.5% (platform mask safe), the mark centred on the 512 grid with
≥ 64px clear space.

---

## 6. Corner identity

The bottom-left corner is the brand's only permanent on-page footprint. It is
the **mark and nothing else**:

```
[chrome inwave mark]
```

- No text, no link, no pill, no box around it. The old lockup
  (`inwave · GitHub · Wyatt`) is gone: the corner identifies, it does not
  navigate.
- On hover under a fine pointer the mark **pops like a bubble**: a damped
  spring scale (zeta 0.45, omega 13.5 rad/s) that overshoots its resting
  size and settles back onto it. The pop is a `transform`, so it never
  reflows the page; `transform-origin` is the mark's own centre.
- `prefers-reduced-motion: reduce` switches the pop off entirely — the mark
  stays exactly where it is.
- `pointer-events` is enabled only under `(hover: hover) and (pointer: fine)`,
  so a finger that starts on the mark still reaches the canvas and the
  one-input drag is untouched.
- Position: bottom-left, safe-area aware.

---

## 6b. The mark on the board

The surfboard deck carries the same mark, and this is where it is the hardest
to get right: a flat sticker on a fibreglass board reads as pasted on, not
printed on. The deck texture (`src/deck-texture.ts`) therefore paints the
mark the way a real print sits under a resin gloss:

1. **Specular knock-down** — the source mark is a lit 3D render whose white
   highlights are hotter than any print can hold. Multiplying it toward the
   resin tone flattens the highlights into the mid-tones; the mark keeps its
   shape and its blue but stops looking like a separate solid.
2. **Warm tint** — the mark borrows the deck's cream, so it takes the board's
   colour instead of its own photo's backdrop.
3. **Directional sheen** — light comes from the upper left on the deck, so
   the mark lifts there and falls into shadow at the lower right.
4. **Grain mask** — the ink field is broken up by a noise tile, so the print
   carries the wax tooth and never reads as an even digital fill.
5. **Multiply into the deck** — the ink sinks into the board's own tone.
6. **Contact shadow** — a soft shadow along the light direction seats the
   print on the deck.

The layer order matters: the mark goes down **before** the wax speckle and
the rail buff, so the board's own texture and lighting fall across it, and
the rail pinline passes *under* the ink (visible only in the gaps between
the letters, the way a decal sits over a fibreglass line).

---

## 7. Hint & UI copy voice

**Calm, minimal, no pressure.** Copy is a hand on the shoulder, not a coach.

Rules:

1. **One line.** If it wraps on a 320px phone, it is too long.
2. **Gentle imperative or none.** Describe what to do, never what will happen
   if they don't.
3. **No pressure words**: never "don't miss", "quickly", "try now", "you must",
   countdowns, numbers of any kind. There is no score, so there is no
   score-language.
4. **No exclamation marks. Ever.** One calm period per line.
5. **Sentence case.** No ALL CAPS except the tune panel's group headings.
6. **Surfer's vocabulary, plain words**: paddle, wave, shoulder, drag — not
   "controls", "state", "parameters".
7. **Say it once.** Hints fade permanently; UI never repeats a nudge.

| Write | Don't write |
|---|---|
| Drag down to turn and catch a wave | Ready to surf? Drag NOW to catch your first wave! |
| Ocean sound | 🔊 Sound ON — enjoy! |
| Changes apply instantly | Changes are applied immediately in real time |
| A set is a group of waves arriving together | Sets are wave-group spawn intervals (s) |

---

## 8. Motion principles

**Graceful, with inertia.** Nothing in inwave snaps, bounces, or pops.

1. **Everything eases.** No `linear` on visible motion, no `steps()`, no
   spring overshoot in UI chrome.
2. **Slow enough to breathe**: UI fades run 900–1100ms. The hint waits
   1000ms after load, so the calm sea lands first, then the words rise —
   never the reverse.
3. **Exit is a fade, not a slide**: elements leave by dissolving where they
   stand (the hint's 900ms fade completes before removal).
4. **Inertia over immediacy**: wherever the scene leads, UI follows; UI motion
   never jerks the player's attention.
5. **No attention-seekers**: no pulsing, blinking, looping, or shimmering UI.
   If something needs to be seen, it is placed well — not made louder.
6. **Reduced motion is respected**: `prefers-reduced-motion: reduce` removes
   transitions; the page stays fully usable, just still.

---

## 9. Imagery & art direction

**Outline + flat colour, artistic, never photoreal.** (Constitution §3.)

- **Flat colour blocks** for sea, sky, land: no textures, no noise, no photo
  overlays, no 3D-looking gradient meshes. Depth comes from tone steps
  (Night → Deep teal → Sea teal), not from rendering tricks.
- **Outline strokes** for drawn things: icons and marks are single-weight
  (≈1.45px at 20px) rounded-cap strokes in foam — like the sound toggle's
  hand-drawn wave lines. Never filled cartoon icons, never emoji.
- **One gradient in the whole system** — the brand gradient. Scene
  light (sunset warmth, glitter) is earned by the time-of-day palette, not by
  the brand gradient leaking into decoration.
- **Silhouettes for the world**: shore, headland, island are tone-on-tone
  shapes fading into haze — suggested, not detailed.
- **Foam is negative space**: lightness marks energy (whitewater, glitter);
  UI stays dark and quiet so the sea keeps the light.
- **Human warmth in sparing gold**: night window lights, the favicon curl
  dot — small warm points in a cool world, never floodlit.

---

## 10. Application — homepage design tokens

All homepage chrome colours are applied through CSS variables defined once in
`index.html` (`:root`). Components never hardcode a colour; they consume a
token, so re-theming and dark-ground checks happen in one place.

| Variable | Value | Consumed by |
|---|---|---|
| `--iw-night` | `#062a3a` | page ground, text-shadow base |
| `--iw-teal-deep` | `#0a4a63` | page gradient mid |
| `--iw-teal-sea` | `#0e7a8a` | page gradient light end |
| `--iw-blue` | `#59b8c4` | range slider accent |
| `--iw-pink` | `#f2a5b8` | warm accent; dusk light only |
| `--iw-gold` | `#efc57e` | favicon curl dot |
| `--iw-foam` / `--iw-foam-soft` (0.92) / `--iw-foam-bright` (0.95) / `--iw-foam-dim` (0.66) | foam alphas | text states (body → emphasis → rest) |
| `--iw-hairline` (0.28) / `--iw-hairline-strong` (0.5) / `--iw-hairline-dim` (0.18) | foam alpha | borders, separators |
| `--iw-hint-bg`, `--iw-panel-bg`, `--iw-panel-bg-strong`, `--iw-toggle-bg(-hover)`, `--iw-select-bg`, `--iw-btn-bg` | Night/Sea-teal translucents | surfaces |
| `--iw-gradient` | blue → pink, 100° | reserved brand gradient |

Applied surfaces: `#corner` (the mark's drop shadow), `#hint`,
`#sound-toggle` (rest / hover / on), and `#tune-panel` with its header,
selects, range accents and buttons. The tune panel builds inline styles in
`src/tune.ts`; until that file consumes the variables directly, `index.html`
overrides those inline colours with `!important` rules keyed to the same
tokens — a deliberate shim, to be removed when `tune.ts` adopts the variables.

`<meta name="theme-color" content="#062a3a">` keeps browser chrome on Night.

---

*Owner approves deviations. Proposals are labelled proposals (AGENTS.md
working rules); this file describes what is shipped, not what is wished.*
