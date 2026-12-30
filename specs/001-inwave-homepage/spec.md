# Spec 001 — inwave homepage: first-person wave selection

> Status: draft, awaiting Wyatt's review. Anything marked "proposed default" is an agent proposal, not a settled decision.
> Basis: point-by-point discussion with Wyatt on 2026-12-30; wave generation and wave-reading research in `docs/wave-research.md`.

## What this is

The inwave.cc homepage is a first-person surfing game. The player lies prone on a mid-length board, drifting in the lineup of a reef break far from shore (reference: Baby Reef, Sanur, Bali), with only sea and horizon around. Waves arrive in sets from far away; the player judges by glitter and wave shape which one is good, turns at the right moment, paddles to catch it, stands up and rides along the shoulder, then paddles back out to the lineup.

It is also a screensaver: do nothing and just lie there watching waves pass, zoning out. No start, no end, no score, no failure, no psychological pressure.

Positioning: purely for fun, run with the most professional project management as deliberate practice (spec-driven, multi-agent division of labour, milestone acceptance gates).

## North star

Minimal, relaxing, no start and no end. Opening the page means already being in the sea. Every trade-off passes this test first.

## Core loop

1. **Wait**: first-person prone; board tip and the player's hands at the bottom of the frame. The sea heaves, the viewpoint sways gently with the swell. Waves appear in sets in the distance.
2. **Judge**: from distant glitter and wave shape, decide whether this wave is good, where the peak is, and which way it peels. Good and bad waves must be visually distinguishable, and the picture must agree with actual rideability.
3. **Turn**: commit to a wave and turn toward shore. The turn is a full animation and can be interrupted at any point; how early to turn is the player's own timing feel.
4. **Chase**: after the turn, paddle to match the wave's speed. Fail to catch it and the wave passes underneath; nothing happens.
5. **Ride**: the moment of catching triggers an automatic pop-up; the viewpoint rises. Mouse/finger controls where the eyes look, and the board follows the gaze: look at the shoulder to travel along it, look at shore to go straight, look back against the wave to cut back.
6. **Paddle back**: when the wave dies or the ride runs out, return to prone and paddle back to the lineup. Oncoming waves are handled mid-length style: push over small ones, turtle-roll big ones.
7. Back to 1. Infinite loop, no results screen.

## The break and the waves

- **Reef break, fixed right-hander** for the first version. The architecture leaves a hook: peel direction is a parameter, so a left-hander or a switch can be added later without a rewrite.
- **Only sea and horizon.** No beach, no headland, no buoy, no other surfers. Position sense comes from the waves alone.
- **Random conditions**: every set and every wave is generated from random parameters (peak position, height, period, peel angle/quality). Quality is measured by peel angle: near 0° is a closeout, about 30° is the rideable floor, 45–66° is the comfortable range. Bad waves must be readably bad in distinct ways — closeout, soft/crumbling, too small at minimum — never a binary good/bad label.
- **Compressed set rhythm**: real intervals of minutes are too slow; the game compresses them. Proposed defaults (tunable): 3–5 waves per set, 8–14s between waves in a set, 20–45s lull between sets, good waves (peel 40–66°) about 35% of waves.
- **Picture and judgement share one source**: rendering and gameplay read the same analytic wave-field equation. Learning to read waves here means learning the mapping from parameters to picture.
- **No drift**: with no input the surfer stays in the lineup forever. After being pushed by a wave, the surfer automatically paddles a couple of strokes back to position. Idling is never punished.

## Visual cues for judging a wave

Ranked by research (`docs/wave-research.md`); the first version implements at least the top five:

1. Shoulder length and shape (long and tapering = good)
2. Peak position and peel direction (where it starts breaking, how fast it peels right)
3. Face steepness and darkening (the wall stands up and deepens in colour, water drawn up the face in streaks)
4. Set rhythm and position within the set (which wave this is, whether a bigger one follows)
5. Glitter break (in the sparkling distant sea, a rising swell interrupts the glitter into a darker band — the far-off early warning Wyatt specifically named)
6. Foam/whitewater position (the part that has already broken)
7. Wind texture (first version is always sunny with light wind; texture only, not a variable)

## Controls (one input only)

Desktop: hold the left mouse button and drag. Mobile: touch drag. No other input exists.

### Waiting / paddling (prone)

- Drag direction from the press point decides the action:
  - **Up**: paddle forward (facing out to sea, this paddles out and adjusts lineup position)
  - **Up-left / up-right**: paddle diagonally, adjusting position sideways
  - **Down**: start the turn-around animation (turn toward shore)
- **The turn is interruptible**: push up or release mid-turn and the turn stops at the current intermediate angle. The player can change their mind halfway when a wave turns out to be uncatchable.
- **Completing the turn disconnects it**: after the turn finishes, holding down does not re-trigger turning. The player must push up again to start paddling toward shore after the wave. That second push-up is the moment of commitment and effort.
- Release: stop paddling and float with the heave (position does not drift; see above).

### Riding (standing)

- Catching the wave triggers an automatic pop-up; the viewpoint rises, hands disappear, and looking down shows the board and the player's feet.
- Mouse/finger movement turns **where the eyes look**: small offsets within a wide human field of view. Look down at the feet, sideways at the shoulder, back at the shore.
- **The board follows the gaze**: look toward the shoulder to travel onto it, look toward shore to go straight, look against the wave to cut back and turn. Trimming up and down the face for speed is part of it.
- When the wave dies, the ride runs off the shoulder, or a cutback exits behind the wave, the player returns to prone and paddles back. No wipeout punishment; going too late or too deep may briefly dip the viewpoint into whitewater before recovering to prone.

### Missing or misjudging a wave

- The wave passes underneath: nothing happens, keep waiting.
- Too late and whitewater pushes the surfer a short way, or the nose pearls and the viewpoint dips under briefly, then recovers. No penalty, no counter.

## Picture

- **Style**: built on the current inwave homepage language — outline + flat colour blocks, modern web-design feel. Not photorealistic. The essence of real detail, at the lowest rendering cost.
- Current homepage palette baseline: deep-sea teal gradient `#062a3a → #0a4a63 → #0e7a8a`, off-white text. Proposed default: the game stays on this teal axis and moves along it with the time of day (below).
- **First person**: prone shows board tip and hands (arms alternating into the water while paddling); standing shows board and feet. No full-body character model.
- Proposed defaults (Wyatt to decide): off-white board with one teal stripe; hands and feet as outline + colour block only, no fingernail detail.

## Real-time sync

- Only **time** is synced, never weather. Always sunny: no clouds, the sun itself is not drawn; only sky and sea colour move with the hour.
- A rough solar curve from the browser's local clock; no geolocation, no permission prompt. Time is atmosphere only and never affects waves or gameplay.
- Noon: bright, glittering. Afternoon: sunset, the sea turns golden. Night: moonlight brightness plus stars, with a brightness floor — like the sea under moonlight in a film, waves still readable.
- Proposed default: a coarse 06:00 sunrise / 18:00 sunset curve, colour interpolated smoothly between four anchors (night / morning / noon / dusk).

## Sound

- Procedurally synthesised ocean sound (no audio files), click to toggle. Default off; sound starts only after a click (browser autoplay rules, and politeness).
- Proposed default: a small corner icon for the toggle; tapping it does not trigger paddling input.

## Homepage identity

- A small `inwave`, the project GitHub address, and Wyatt's name stay in a corner. Quiet, never competing with the scene.
- Proposed default: one small semi-transparent line, bottom-left; name written as `Wyatt` (to confirm).
- Whether first entry shows a one-line control hint: Wyatt to decide. Proposed default: one small line at the bottom that fades out after the first successful paddle and never returns.

## Performance and loading

- **Instant open**: the first frame renders calm sea and the prone surfer; the wave system fades in after. The first thing seen is already being in the sea — no loading screen, no menu, no start button.
- No framework, zero external assets (no fonts, no images, no audio files; everything procedural).
- Budget (owner-approved 2026-12-30): gzip ≤ 300KB; 60fps on a mid-range phone; first frame ≤ 2s on 4G. A slightly bigger page is acceptable if the game looks better.
- Rendering route (settled, see decisions/): Three.js (WebGL2 renderer) low-poly flat shading with custom shaders; analytic reef wave field as the skeleton, a few Gerstner waves for sea heave, glitter, and wind texture. Canvas 2D is a fallback option only; no dual implementation.

## Parameters and the tuning panel

- Every feel parameter is tunable: set rhythm, waves per set, good-wave share, height range, peel-angle distribution, paddle speed, turn duration, catch-judgement generosity, gaze offset range, and so on.
- Adding `?tune` to the URL shows the tuning panel; normal visitors never see it.
- Defaults are proposed by agents; Wyatt tunes them on the panel until satisfied, then they are frozen as the new defaults.

## Deployment

- Repo: public GitHub repo `inwave` (wyattyhh/inwave).
- Cloudflare Pages auto-deploy. After every milestone passes Wyatt's playtest gate, that milestone is deployed to the inwave.cc root homepage (owner decision, 2026-12-30). Between milestones, work in progress stays on preview URLs.

## Milestones and acceptance gates

Each milestone proceeds only after Wyatt has played it and nodded.

- **M1 Screensaver**: open the page and already be prone watching waves. Scene, wave field, time-of-day colour, board tip and hands. Verifies atmosphere and instant open.
- **M2 Wave selection**: reading cues, interruptible turn, catch judgement. Verifies timing feel.
- **M3 Riding**: pop-up, gaze steering, shoulder travel, cutback. Verifies glide feel.
- **M4 Paddle back**: return to the lineup, push-over, turtle-roll, auto repositioning. Verifies the full loop.
- **M5 Finish**: sound, `?tune` panel, corner identity, final production polish on the homepage.

## Division of labour

- Wyatt: every product decision; milestone acceptance.
- Lucy: orchestrator. Writes spec/plan/tasks, assigns work, rejects what misses the spec, lands files, runs tests, commits, deploys.
- WorkBuddy models (called in parallel through the VM gateway): five roles — wave-field algorithm, rendering/visual, input & state machine, audio, test/acceptance. Visual work on Kimi K3.2 Flash, logic work on DeepSeek V4.1 Flash. If credits run out, revisit then (fallback: buy DeepSeek tokens).

## Out of scope

- Score, timers, leaderboards, achievements, levels, difficulty curves.
- Other surfers, NPCs, chat, accounts.
- Weather systems, real swell data, geolocation.
- Left-hand waves (first version; parameter hook only).
- Photorealistic rendering, textures, external assets.
- Keyboard/gamepad controls.

## Proposed defaults awaiting Wyatt's approval

1. Set rhythm: 3–5 waves per set, 8–14s within a set, 20–45s lull, good waves about 35%.
2. Palette stays on the current homepage teal axis; off-white board with a teal stripe; hands/feet as outline blocks.
3. Coarse solar curve 06:00/18:00, four-anchor colour interpolation.
4. Sound toggle as a small corner icon, default off.
5. Corner identity bottom-left, small and semi-transparent: `inwave · GitHub · Wyatt`.
6. First-visit hint: one small line, fades after the first paddle.
7. Performance budget: gzip ≤ 300KB, first frame ≤ 2s, 60fps on a mid-range phone. (Owner-approved 2026-12-30, alongside accepting Three.js.)

## Success criterion

Wyatt opens inwave.cc and is happy to leave it there as a screensaver — and when a wave comes, happy to turn and chase it, able to tell from the picture which waves are worth chasing.
