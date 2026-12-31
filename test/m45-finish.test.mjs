import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  HINT_FADE_IN_DELAY_MS,
  HINT_FADE_IN_MS,
  HINT_FADE_OUT_MS,
  HINT_KEY,
  HINT_REMOVE_MS,
  HINT_TEXT,
  createHintState,
  hintOnFadeDone,
  hintOnFirstPaddle,
  hintStatus,
  isFirstPaddleGesture,
  shouldShowHint,
} from "../src/hint.ts";
import {
  SOUND_DEFAULT_ENABLED,
  createSeaState,
  createSoundToggle,
  seaStateTarget,
  soundToggleLabel,
  stepSeaState,
  toggleSound,
} from "../src/sound.ts";
import { TUNE_CONTROLS, TUNE_GROUPS, missingTuneKeys } from "../src/tune.ts";
import { luminance, paletteAtHour } from "../src/time-color.ts";
import { SURFER_STATES, resolveState } from "../src/state-machine.ts";
import { createWave, waveStartTime } from "../src/wave.ts";

test("hint lifecycle: first visit only, fades permanently after first paddle", () => {
  assert.equal(HINT_KEY.length > 0, true);
  assert.equal(shouldShowHint(null), true);
  assert.equal(shouldShowHint("paddled"), false);

  let state = createHintState(null);
  assert.equal(state.phase, "visible");
  assert.equal(state.persisted, "seen", "seen is persisted on first show");
  assert.equal(state.shouldPersist, true);

  // Reloading before paddling never shows the hint a second time.
  const reloaded = createHintState("seen");
  assert.equal(reloaded.phase, "hidden");
  assert.equal(shouldShowHint("seen"), false);

  // First paddle starts the fade and locks it off.
  state = hintOnFirstPaddle(state);
  assert.equal(state.phase, "fading");
  assert.equal(state.persisted, "paddled");
  assert.equal(state.shouldPersist, true);
  state = hintOnFadeDone(state);
  assert.equal(state.phase, "done");
  assert.equal(createHintState("paddled").phase, "hidden");
  assert.equal(hintStatus("paddled"), "paddled");

  // Only a real drag-up paddle gesture dismisses it.
  assert.equal(isFirstPaddleGesture(true, "paddle", 0.35), true);
  assert.equal(isFirstPaddleGesture(true, "paddle", 0.1), false);
  assert.equal(isFirstPaddleGesture(true, "turn", 1), false);
  assert.equal(isFirstPaddleGesture(false, "paddle", 1), false);
});

test("first-visit hint copy, fade timing and mobile legibility match the sitting start", async () => {
  const html = await readFile("index.html", "utf8");

  // One-line hint for the sitting start: one downward drag turns toward the
  // wave; lying down and the catch paddle follow automatically.
  assert.match(HINT_TEXT, /^Drag down to turn and catch/);
  assert.ok(HINT_TEXT.length <= 40, "fits one line on a 320px phone");
  assert.match(html, /<div id="hint"[^>]*>[^<]+<\/div>/, "single-line hint element");
  assert.ok(html.includes(`>${HINT_TEXT}</div>`), "HTML copy matches HINT_TEXT");

  // Calm sea first, hint fully legible by ~2.1s, crisp dismissal on first drag.
  assert.ok(HINT_FADE_IN_DELAY_MS >= 800 && HINT_FADE_IN_DELAY_MS <= 1400);
  assert.ok(HINT_FADE_IN_DELAY_MS + HINT_FADE_IN_MS <= 2500);
  assert.ok(HINT_FADE_OUT_MS > 0 && HINT_FADE_OUT_MS <= HINT_REMOVE_MS, "fade finishes before removal");
  assert.match(
    html,
    new RegExp(`#hint \\{[^}]*transition: opacity ${HINT_FADE_OUT_MS}ms ease, transform ${HINT_FADE_OUT_MS}ms ease`),
    "fade-out duration matches the timing contract",
  );
  assert.match(
    html,
    new RegExp(
      `#hint\\.is-visible \\{[^}]*transition: opacity ${HINT_FADE_IN_MS}ms ease ${HINT_FADE_IN_DELAY_MS}ms, transform ${HINT_FADE_IN_MS}ms ease ${HINT_FADE_IN_DELAY_MS}ms`,
    ),
    "fade-in delay and duration match the timing contract",
  );

  // Mobile legibility: >= 12px, stronger contrast, safe-area clearance,
  // no horizontal overflow, and reduced-motion users get no transition.
  assert.match(html, /#hint \{[^}]*font: 400 12px\/1\.45/);
  assert.match(html, /#hint \{[^}]*width: max-content; max-width: calc\(100vw - 28px\)/);
  assert.match(html, /@media \(max-width: 520px\) \{[\s\S]*?#hint \{ font-size: 12px; letter-spacing: 0\.05em;/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?#hint, #sound-toggle \{ transition: none; \}/);
});

test("sound toggle defaults off and sea state follows swell/foam calmly", () => {
  assert.equal(SOUND_DEFAULT_ENABLED, false);
  let toggle = createSoundToggle();
  assert.equal(toggle.enabled, false);
  assert.equal(soundToggleLabel(false), "Ocean sound off");
  assert.equal(soundToggleLabel(true), "Ocean sound on");
  toggle = toggleSound(toggle);
  assert.equal(toggle.enabled, true);
  toggle = toggleSound(toggle);
  assert.equal(toggle.enabled, false);
  assert.equal(createSoundToggle(true).enabled, true);

  const wave = createWave({
    id: "sound-wave",
    seed: "sound",
    arrival: 60,
    height: 1.4,
    period: 9,
    peelAngle: 55,
    peelSpeed: 2,
    steepness: 0.8,
    shoulderLength: 40,
    consistency: 0.9,
    peakX: 10,
    peelDir: -1,
    quality: "good",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
  });
  const far = seaStateTarget([wave], 0, 0, 40);
  const approach = seaStateTarget([wave], 0, 0, 52);
  const crest = seaStateTarget([wave], 0, 0, 60);
  const passed = seaStateTarget([wave], 0, 0, 80);
  assert.ok(approach.swell > far.swell + 0.1, "approaching set raises the swell");
  assert.ok(crest.swell > far.swell + 0.3, "crest proximity raises the swell");
  assert.ok(crest.foam > far.foam + 0.2, "breaking crest raises foam hiss");
  assert.ok(withoutWave().swell <= far.swell, "base sea state is calm");
  assert.ok(passed.swell < crest.swell, "passed wave relaxes again");
  for (const s of [far, approach, crest, passed]) {
    assert.ok(s.swell >= 0 && s.swell <= 1);
    assert.ok(s.foam >= 0 && s.foam <= 1);
  }

  // Smoothing has inertia: no snap to the target in one frame.
  const start = createSeaState();
  const stepped = stepSeaState(start, { swell: 0.9, foam: 0.9 }, 1 / 60);
  assert.ok(stepped.swell > start.swell && stepped.swell < 0.2);
  assert.ok(stepped.foam > start.foam && stepped.foam < 0.2);
});

function withoutWave() {
  return seaStateTarget([], 0, 0, 0);
}

test("tune panel exposes every Params key with valid live ranges and stays lazy", async () => {
  assert.deepEqual(missingTuneKeys(), [], "every tunable parameter has a control");
  assert.equal(new Set(TUNE_CONTROLS.map((c) => c.key)).size, TUNE_CONTROLS.length, "no duplicate controls");
  for (const control of TUNE_CONTROLS) {
    assert.ok(TUNE_GROUPS.includes(control.group), `${control.key} has a valid group`);
    assert.ok(control.label.trim().length > 0);
    const value = DEFAULT_PARAMS[control.key];
    if (control.kind === "select") {
      assert.ok(control.options && control.options.some((o) => o.value === value), `${control.key} default selectable`);
    } else {
      assert.ok(control.min <= value && value <= control.max, `${control.key} default ${value} within [${control.min}, ${control.max}]`);
      assert.ok(control.step > 0);
    }
  }
  assert.equal(TUNE_CONTROLS.length, Object.keys(DEFAULT_PARAMS).length);

  const main = await readFile("src/main.ts", "utf8");
  assert.match(main, /import\("\.\/tune\.ts"\)/, "tune is dynamically imported");
  assert.doesNotMatch(main, /from "\.\/tune\.ts"/, "tune is not statically imported into the main bundle");
  assert.match(main, /Object\.assign\(params,\s*next\)/, "tune changes are applied to live params");
  assert.match(main, /field\.setParams\(params\)/, "tune changes update the wave field");
  assert.match(main, /import\("\.\/audio\.ts"\)/, "audio is lazily imported only after a click");
  assert.doesNotMatch(main, /import\s+(?!type\b)[^\n]*from "\.\/audio\.ts"/, "audio is not value-imported statically");
});

test("time-of-day readability: night floor, dark shoulder, warm sunset, foam ceiling", () => {
  const night = paletteAtHour(0);
  assert.equal(night.sunElevation, -1);
  assert.equal(night.starAlpha, 1);
  assert.ok(luminance(night.seaDeep) > 0.05, "night sea brightness floor");
  assert.ok(luminance(night.seaShallow) > luminance(night.seaDeep), "night shallow/shoulder contrast");
  assert.ok(luminance(night.faceDark) < luminance(night.seaShallow), "night shoulder stays darker than open water");
  assert.ok(luminance(night.foam) > luminance(night.seaShallow) * 2, "night foam readable");
  assert.ok(luminance(night.foam) < 0.62, "night foam is moonlit, not blown out");
  assert.ok(luminance(night.skyTop) < luminance(night.skyHorizon), "moonlit horizon glow");

  const lifted = paletteAtHour(0, { nightLift: 1.3 });
  assert.ok(luminance(lifted.seaShallow) > luminance(night.seaShallow) * 1.15, "nightLift is live");
  assert.ok(Math.max(...lifted.foam) <= 0.78, "nightLift never blows foam");

  const sunset = paletteAtHour(18.2);
  assert.ok(sunset.skyHorizon[0] > sunset.skyHorizon[2] * 2.5, "warm low sun horizon");
  assert.ok(luminance(sunset.faceDark) < luminance(sunset.seaShallow) * 0.5, "readable dark wave shoulder");
  assert.ok(luminance(sunset.seaShallow) > luminance(sunset.seaDeep), "warm shallow water reads");
  assert.ok(Math.max(...sunset.foam) <= 0.84, "sunset foam ceiling avoids a blown-out sheet");
  assert.ok(luminance(sunset.foam) > luminance(sunset.seaShallow) * 1.5, "sunset foam still readable");
  const warm = paletteAtHour(18.2, { sunsetWarmth: 1.3 });
  assert.ok(warm.skyHorizon[0] / warm.skyHorizon[2] > sunset.skyHorizon[0] / sunset.skyHorizon[2], "sunsetWarmth is live");
  assert.ok(Math.max(...warm.foam) <= 0.84, "sunsetWarmth respects foam ceiling");
});

test("M4 states are part of the state machine and hold until their own exit", async () => {
  assert.ok(SURFER_STATES.includes("PUSH_OVER"));
  assert.ok(SURFER_STATES.includes("TURTLE_ROLL"));
  const ctx = { action: "idle", turnDisconnected: false, turnAtShore: false, takeoff: false };
  assert.equal(resolveState("PUSH_OVER", ctx), "PUSH_OVER");
  assert.equal(resolveState("TURTLE_ROLL", ctx), "TURTLE_ROLL");

  const html = await readFile("index.html", "utf8");
  assert.match(html, /inwave<\/span> · <a href="https:\/\/github\.com\/wyattyhh\/inwave"[^>]*>GitHub<\/a> · <span>Wyatt/);
  assert.ok(html.includes(`>${HINT_TEXT}</div>`), "hint copy stays in sync with src/hint.ts");
  assert.match(html, /id="sound-toggle"[^>]*aria-label="Ocean sound off"[^>]*aria-pressed="false"[^>]*data-sound="off"/);
  assert.match(html, /#hint \{[^}]*pointer-events: none/);
  assert.match(html, /#corner \{[^}]*pointer-events: none/);
  assert.match(html, /#scene \{[^}]*touch-action: none/);
  assert.match(html, /user-scalable=no/);
  assert.match(html, /prefers-reduced-motion/);
});
