import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_PARAMS, cloneParams } from "../src/params.ts";
import {
  HINT_FADE_IN_DELAY_MS,
  HINT_FADE_IN_MS,
  HINT_FADE_OUT_MS,
  HINT_GESTURE_MIN_DISTANCE,
  HINT_KEY,
  HINT_LEGIBLE_MS,
  HINT_REMOVE_MS,
  HINT_TEXT,
  HINT_TEXT_ALTERNATES,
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
import { WaveField, createWave, waveStartTime } from "../src/wave.ts";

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

  // Only a real, intentional drag-up paddle gesture dismisses it; a stray
  // tap, a light positioning drag, or a turn never does.
  assert.ok(HINT_GESTURE_MIN_DISTANCE >= 0.15 && HINT_GESTURE_MIN_DISTANCE <= 0.3);
  assert.equal(isFirstPaddleGesture(true, "paddle", HINT_GESTURE_MIN_DISTANCE), true);
  assert.equal(isFirstPaddleGesture(true, "paddle", HINT_GESTURE_MIN_DISTANCE * 0.5), false);
  assert.equal(isFirstPaddleGesture(true, "paddle", 0.1), false);
  assert.equal(isFirstPaddleGesture(true, "turn", 1), false);
  assert.equal(isFirstPaddleGesture(false, "paddle", 1), false);
});

test("first-visit hint copy, fade timing and mobile legibility match the prone start", async () => {
  const html = await readFile("index.html", "utf8");

  // One-line hint for the prone start: forward paddles; a held pull-back sits
  // up and (kept held) commits the pivot turn toward the wave.
  assert.match(HINT_TEXT, /^Drag up to paddle/);
  assert.ok(HINT_TEXT.length <= 40, "fits one line on a 320px phone");
  assert.match(html, /<div id="hint"[^>]*>[^<]+<\/div>/, "single-line hint element");
  assert.ok(html.includes(`>${HINT_TEXT}</div>`), "HTML copy matches HINT_TEXT");

  // Owner proposals: every candidate copy also stays one line on a 320px
  // phone and keeps the shipped default as the first entry.
  assert.ok(HINT_TEXT_ALTERNATES.length >= 2);
  assert.equal(HINT_TEXT_ALTERNATES[0], HINT_TEXT);
  for (const line of HINT_TEXT_ALTERNATES) {
    assert.ok(line.length <= 40, `one line on a 320px phone: ${line}`);
    assert.ok(!line.includes("\n"), `no newlines in copy: ${line}`);
    assert.match(line, /[a-z]/, "copy stays lowercase-calm, no shouting");
  }

  // Calm sea first, hint fully legible by ~2.1s, crisp dismissal on first drag.
  assert.ok(HINT_FADE_IN_DELAY_MS >= 800 && HINT_FADE_IN_DELAY_MS <= 1400);
  assert.ok(HINT_FADE_IN_DELAY_MS + HINT_FADE_IN_MS <= 2500);
  assert.equal(HINT_LEGIBLE_MS, HINT_FADE_IN_DELAY_MS + HINT_FADE_IN_MS, "legible-by is the derived constant");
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
    assert.ok(s.wash >= 0 && s.wash <= 1);
    assert.ok(s.foam >= 0 && s.foam <= 1);
  }

  // Anticipation arc: the wash builds while the face is still seaward, and
  // peaks BEFORE the foam hiss, so a set reads as draw -> crash -> hiss out.
  const midApproach = seaStateTarget([wave], 0, 0, 56);
  assert.ok(midApproach.wash > far.wash + 0.3, "approaching face raises the wash");
  assert.ok(midApproach.foam < crest.foam, "wash leads, foam has not peaked yet");
  let washPeakT = -1;
  let foamPeakT = -1;
  let washPeak = -1;
  let foamPeak = -1;
  let washOnsetT = -1;
  let foamOnsetT = -1;
  for (let t = 30; t <= 90; t += 0.5) {
    const s = seaStateTarget([wave], 0, 0, t);
    if (s.wash > washPeak) {
      washPeak = s.wash;
      washPeakT = t;
    }
    if (s.foam > foamPeak) {
      foamPeak = s.foam;
      foamPeakT = t;
    }
    if (washOnsetT < 0 && s.wash > 0.3) washOnsetT = t;
    if (foamOnsetT < 0 && s.foam > 0.3) foamOnsetT = t;
  }
  assert.ok(washPeak > 0.4, `wash reaches a musical level: ${washPeak}`);
  assert.ok(washPeakT < foamPeakT, `wash peaks before foam (${washPeakT} < ${foamPeakT})`);
  assert.ok(washOnsetT < foamOnsetT, `wash starts well before foam (${washOnsetT} < ${foamOnsetT})`);

  // Smoothing has inertia: no snap to the target in one frame.
  const start = createSeaState();
  assert.ok(start.wash >= 0 && start.wash <= 0.1, "initial wash is calm");
  const stepped = stepSeaState(start, { swell: 0.9, wash: 0.9, foam: 0.9 }, 1 / 60);
  assert.ok(stepped.swell > start.swell && stepped.swell < 0.2);
  assert.ok(stepped.wash > start.wash && stepped.wash < 0.2);
  assert.ok(stepped.foam > start.foam && stepped.foam < 0.2);
});

function withoutWave() {
  return seaStateTarget([], 0, 0, 0);
}

test("tune panel exposes every Params key with valid live ranges and stays lazy", async () => {
  // Forecast swell params are merged locally and intentionally outside the
  // tune panel whitelist for this slice; every predecessor key stays covered.
  const forecastOnly = ["periodS", "swellHeightM"];
  const missing = missingTuneKeys().map(String).sort();
  assert.deepEqual(missing, forecastOnly, "only forecast swell params lack tune controls");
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
  assert.equal(
    TUNE_CONTROLS.length,
    Object.keys(DEFAULT_PARAMS).length - forecastOnly.length,
  );
  assert.equal(DEFAULT_PARAMS.swellHeightM, 1.2);
  assert.equal(DEFAULT_PARAMS.periodS, 9);

  const main = await readFile("src/main.ts", "utf8");
  assert.match(main, /import\("\.\/tune\.ts"\)/, "tune is dynamically imported");
  assert.doesNotMatch(main, /from "\.\/tune\.ts"/, "tune is not statically imported into the main bundle");
  assert.match(main, /Object\.assign\(params,\s*next\)/, "tune changes are applied to live params");
  assert.match(main, /field\.setParams\(params\)/, "tune changes update the wave field");
  assert.match(main, /import\("\.\/audio\.ts"\)/, "audio is lazily imported only after a click");
  assert.doesNotMatch(main, /import\s+(?!type\b)[^\n]*from "\.\/audio\.ts"/, "audio is not value-imported statically");
});

test("every tune control maps to a live parameter in gameplay source", async () => {
  // Structural proof against re-adding dead panel knobs: for each exposed
  // control, its Params key must be consumed by at least one module other
  // than params.ts / tune.ts, and not merely listed in WaveField's
  // invalidation key list (which only resets the stream).
  async function collectTs(dir) {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...(await collectTs(full)));
      else if (entry.name.endsWith(".ts")) out.push(full);
    }
    return out;
  }
  const files = (await collectTs("src")).filter(
    (f) => !f.endsWith("src/params.ts") && !f.endsWith("src/tune.ts"),
  );
  const strip = (text) =>
    text
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1")
      .replace(/const WAVE_GEN_KEYS[\s\S]*?\];/, "");
  const sources = await Promise.all(
    files.map(async (file) => strip(await readFile(file, "utf8"))),
  );
  const liveRefCount = (key) => {
    const re = new RegExp(`\\b${key}\\b`, "g");
    let count = 0;
    for (const text of sources) count += (text.match(re) ?? []).length;
    return count;
  };

  const dead = TUNE_CONTROLS.map((c) => c.key).filter((key) => liveRefCount(key) === 0);
  assert.deepEqual(dead, [], "no tune control may be dead");

  // sitShuffleScale stays retired. The set-rhythm keys were dead, were
  // removed, then Route1's two-level set scheduler made them live again
  // (owner wave-module spec) — they are asserted live by the dead scan above.
  for (const legacy of ["sitShuffleScale"]) {
    assert.equal(legacy in DEFAULT_PARAMS, false, `${legacy} removed from Params`);
    assert.equal(
      TUNE_CONTROLS.some((c) => c.key === legacy),
      false,
      `${legacy} removed from the tune panel`,
    );
    if (!legacy.startsWith("lull")) {
      // lullMin/lullMax survive only as descriptive ScheduleMetrics field
      // names, never as Params inputs.
      assert.equal(liveRefCount(legacy), 0, `${legacy} fully retired from live code`);
    }
  }

  // The surviving rhythm control drives the live field: changing it retunes
  // the schedule's quality draw immediately.
  const base = cloneParams(DEFAULT_PARAMS);
  const field = new WaveField(base, "tune-live");
  const tuned = cloneParams(DEFAULT_PARAMS);
  tuned.goodWaveShare = 1;
  field.setParams(tuned);
  const waves = field.wavesAt(0);
  assert.ok(waves.length > 0, "field still generates waves after live retune");
  assert.ok(
    waves.every((w) => w.quality === "good" || w.quality === "exceptional"),
    "Share of good waves drives the live WaveField quality draw",
  );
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
  // The corner badge is the logo and nothing else: no GitHub link, no Wyatt
  // name, no text box around them.
  const corner = html.slice(html.indexOf('<footer id="corner">'), html.indexOf("</footer>"));
  assert.ok(corner.length > 0, "the corner badge must exist");
  assert.match(corner, /<img class="logo"[^>]*src="\.\/logo\.webp"/, "the corner badge shows the logo");
  assert.ok(!corner.includes("GitHub"), "the corner badge must not carry GitHub text");
  assert.ok(!corner.includes("Wyatt"), "the corner badge must not carry Wyatt text");
  assert.ok(!/<span/.test(corner), "the corner badge has no surrounding text box");
  assert.ok(!/<a\s/.test(corner), "the corner badge has no link");
  // The bubble pop: a spring scale-up that respects reduced motion and never
  // reflows the page (transform only, no layout properties).
  assert.match(html, /@keyframes logo-bubble \{/, "the bubble pop is a spring animation");
  assert.match(html, /#corner \.logo \{[^}]*transform-origin: 50% 50%/s, "the pop scales about its own centre");
  assert.match(html, /#corner \.logo \{[^}]*transform: scale\(1\)/s, "the mark rests at scale 1");
  assert.match(html, /#corner:hover \.logo \{[^}]*animation: logo-bubble/s, "hover runs the bubble pop");
  assert.match(html, /prefers-reduced-motion: reduce[\s\S]*?#corner:hover \.logo \{[^}]*animation: none/s,
    "reduced motion disables the bubble pop");
  assert.ok(!/translate|top:|left:|width:|height:/.test(
    (html.match(/@keyframes logo-bubble \{[^}]*\}/s) ?? [""])[0],
  ), "the bubble pop animates scale only, so it cannot shift the layout");
  assert.ok(html.includes(`>${HINT_TEXT}</div>`), "hint copy stays in sync with src/hint.ts");
  assert.match(html, /id="sound-toggle"[^>]*aria-label="Ocean sound off"[^>]*aria-pressed="false"[^>]*data-sound="off"/);
  assert.match(html, /#hint \{[^}]*pointer-events: none/);
  assert.match(html, /#corner \{[^}]*pointer-events: none/);
  assert.match(html, /#scene \{[^}]*touch-action: none/);
  assert.match(html, /user-scalable=no/);
  assert.match(html, /prefers-reduced-motion/);
});
