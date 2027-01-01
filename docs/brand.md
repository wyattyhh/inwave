# inwave — Brand Language

> One system for how inwave looks and sounds in words. Scope: all UI chrome
> (corner, hint, sound toggle, `?tune` panel, favicons, OG art, future pages).
> The in-scene look — sea, board, surfer, shaders — belongs to the scene/logo
> agent (`src/scene.ts`); this file governs everything wrapped around it.
> North star (constitution): minimal, relaxing, no start and no end. Every
> rule below serves calm.

---

## 1. Wordmark

> Superseded 2027-01-01: the logo is the rounded 3D liquid blue-letter
> mark cut out of `assets/logo-source.webp` (cream ground and white
> shadow removed; `scripts/generate-logo-assets.py` regenerates the
> corner badge, board logo, favicons, apple-touch-icon and og-image
> from that one cutout). The Zilla Slab spec below is the old direction,
> kept for reference.

The wordmark is the lowercase word **inwave**, set in **Zilla Slab SemiBold (600)**.

- **Case**: always lowercase. Never `Inwave`, never `INWAVE`.
- **Typeface**: Zilla Slab SemiBold. A warm slab serif — human, not corporate —
  chosen so the word feels hand-lettered rather than a tech logo.
- **The i-dot wave curl**: the dot over the **i** is drawn as a small breaking
  wave curl — a comma-shaped crest that curls forward toward the "n", echoing
  the peel of a wave. It is the single custom glyph; everything else is the
  typeface as-is. At sizes where the curl would clog (below ~16 px cap height)
  the plain i-dot is used instead.
- **Gradient**: the wordmark is filled with the brand gradient
  **Glitter Blue → Wave Pink**, sweeping left→right slightly downward
  (~100°), like light moving across water at dusk. Flat teal sea type is not
  the wordmark.
- **No tagline in the lockup**. The tagline — *Somewhere in the wave* — lives
  in prose and meta descriptions, never bolted onto the logo.

### Construction (SVG spec)

```svg
<svg viewBox="0 0 300 84" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="iw-grad" x1="0" y1="0" x2="1" y2="0.28">
      <stop offset="0"   stop-color="#59b8c4"/>  <!-- Glitter Blue -->
      <stop offset="1"   stop-color="#f2a5b8"/>  <!-- Wave Pink -->
    </linearGradient>
  </defs>
  <!-- "inwave" set in Zilla Slab SemiBold, 72px, filled with url(#iw-grad).
       The i-dot is deleted and replaced by a curl: a 16px stroke arc
       sweeping forward like a pitching crest, same gradient. -->
</svg>
```

(Real geometry is produced by the logo agent from this spec; this block fixes
the intent, not the final path data.)

### On-page use

The homepage corner loads **no webfont** — the bundle budget is a hard gate
and external assets are banned. The corner wordmark uses a local-first stack:

```css
font-family: "Zilla Slab", Georgia, serif; font-weight: 600;
```

If Zilla Slab is installed it renders exactly; otherwise the nearest slab-like
serif carries the shape and the gradient still carries the identity.

---

## 2. Colour palette

The sea is the brand. Everything else is light on the sea.

| Token | Hex | Name | Role |
|---|---|---|---|
| Night | `#062a3a` | Deep teal **sea** | Page base, panel ground, deepest water |
| Deep teal | `#0a4a63` | **Deep teal sea** | Mid-water, gradient midpoint |
| Sea teal | `#0e7a8a` | **Sea** | Horizon water, filled controls |
| Glitter blue | `#59b8c4` | **Blue** | The one interactive accent: sliders, focus, links-on-hover |
| Wave pink | `#f2a5b8` | **Pink** | Warm accent; wordmark gradient end; dusk light only |
| Sunset gold | `#efc57e` | **Sunset gold** | Rarest accent: highlights, the favicon curl dot |
| Foam | `#f2f8f5` | **Off-white (foam)** | All UI text, strokes on dark ground |
| Foam dim | `rgba(242,248,245,0.66)` | Foam at rest | Secondary text, corner at rest |

Usage rules:

1. **Sea colours dominate** (~90% of any surface). Foam is for type and thin
   strokes. Blue is interactive-only — never decoration. Pink and gold are
   accents of light (wordmark, dusk, night windows), never large fills.
2. **Text on dark always passes** AA: foam on Night ≈ 12.6:1; foam-dim ≈ 8:1.
   Never set body text below foam-dim opacity, never use gold or pink for
   small text — they fail contrast on the sea.
3. **Grounds are translucent, not opaque.** Panels float on the sea like
   mist: 0.24–0.94 alpha of Night over the scene, never a solid slab.
4. **One gradient only**: Glitter Blue → Wave Pink, reserved for the wordmark
   and the wave mark. It is never used for buttons, backgrounds or borders.
5. Hairlines (separators, control borders) are foam at 0.18–0.5 alpha —
   light on water, never solid grey.

---

## 3. Typography

Two voices only: the **slab wordmark** and the **system sans UI**.

- **Wordmark / brand moments**: Zilla Slab SemiBold (local-first stack, see §1).
- **All UI copy**: the platform stack
  `-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif` — the sea is
  the visual subject; the type stays quiet and native.

Scale (as shipped on the homepage):

| Element | Size / line | Weight | Tracking | Case |
|---|---|---|---|---|
| Corner wordmark | 11px / 1.4 | 600 (slab) | 0.11em | lowercase |
| Corner links/name | 11px / 1.4 | 300 | 0.11em | sentence |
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
i-dot wave curl (≈ 18% of cap height). Nothing — text, edge, UI — enters it.

**Minimum sizes**: wordmark 16px cap height (below that, use the plain word
in system sans or the mark alone); wave mark 16px; favicon renders at 16–32px
by design.

**Don'ts**:

- Don't stretch, skew, rotate or outline the wordmark.
- Don't recolour the gradient — blue is always the start, pink the end.
- Don't set the wordmark in a colour, plain white, or a dark background
  without the Night ground behind it; the gradient assumes deep water.
- Don't add taglines, URLs, borders or boxes to the lockup.
- Don't replace the wave-curl i-dot with any other glyph (stars, droplets,
  circles).
- Don't animate the wordmark letter-by-letter; if it moves at all, the whole
  mark eases as one (see §8).

---

## 5. Favicon & app icon

**Favicon** (shipped inline in `index.html` as an SVG data URI — no extra
request): a rounded Night square, one gradient wave line curling across the
middle, and a Sunset-gold curl dot above it — the wave and the i-dot of the
wordmark, reduced to two gestures.

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#062a3a"/>
  <circle cx="32" cy="21" r="5" fill="#efc57e"/>
  <path d="M10 42c8-9 14-9 22 0s14 9 22 0" fill="none"
        stroke="url(#g)" stroke-width="6" stroke-linecap="round"/>
  <defs>
    <linearGradient id="g" x1="10" y1="42" x2="54" y2="42" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#59b8c4"/><stop offset="1" stop-color="#f2a5b8"/>
    </linearGradient>
  </defs>
</svg>
```

**App icon (512×512)**: same construction scaled — Night ground, corner
radius 22.5% (platform mask safe), wave stroke 48px, gold dot r = 40, both
centred on the 512 grid with ≥ 64px clear space. No wordmark inside the icon:
at icon sizes the mark carries the brand; the word needs a full-size canvas.

---

## 6. Corner identity

The bottom-left corner is the brand's only permanent on-page footprint:

```
inwave · GitHub · Wyatt
```

- Wordmark first (slab, gradient), then two hairline-separated names —
  the project's home and its maker. Never more than three items.
- Resting state is **foam-dim** at 11px; on hover/focus a link brightens to
  foam-bright. It never grows, bounces, or changes colour to hue accents.
- Separator is the middot `·` with single spaces — never pipes, slashes,
  or icons.
- Position: bottom-left, safe-area aware, `pointer-events` only on the links.
- The corner is quiet by design: it identifies; it never invites, never asks.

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
- **One gradient in the whole system** — the wordmark/favicon wave. Scene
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
| `--iw-pink` | `#f2a5b8` | wordmark gradient end |
| `--iw-gold` | `#efc57e` | favicon curl dot |
| `--iw-foam` / `--iw-foam-soft` (0.92) / `--iw-foam-bright` (0.95) / `--iw-foam-dim` (0.66) | foam alphas | text states (body → emphasis → rest) |
| `--iw-hairline` (0.28) / `--iw-hairline-strong` (0.5) / `--iw-hairline-dim` (0.18) | foam alpha | borders, separators |
| `--iw-hint-bg`, `--iw-panel-bg`, `--iw-panel-bg-strong`, `--iw-toggle-bg(-hover)`, `--iw-select-bg`, `--iw-btn-bg` | Night/Sea-teal translucents | surfaces |
| `--iw-gradient` | blue → pink, 100° | wordmark, wave mark |

Applied surfaces: `#corner` (wordmark span, links, shadows), `#hint`,
`#sound-toggle` (rest / hover / on), and `#tune-panel` with its header,
selects, range accents and buttons. The tune panel builds inline styles in
`src/tune.ts`; until that file consumes the variables directly, `index.html`
overrides those inline colours with `!important` rules keyed to the same
tokens — a deliberate shim, to be removed when `tune.ts` adopts the variables.

`<meta name="theme-color" content="#062a3a">` keeps browser chrome on Night.

---

*Owner approves deviations. Proposals are labelled proposals (AGENTS.md
working rules); this file describes what is shipped, not what is wished.*
