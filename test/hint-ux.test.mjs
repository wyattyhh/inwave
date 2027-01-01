import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HINT_FADE_IN_DELAY_MS,
  HINT_FADE_IN_MS,
  HINT_FADE_OUT_MS,
  HINT_KEY,
  HINT_POLISH_CSS,
  HINT_REDUCED_MOTION_REMOVE_MS,
  HINT_REMOVE_MS,
  HINT_STYLE_ID,
  HINT_TEXT,
  createHintState,
  hintContrastRatio,
  hintOnFadeDone,
  hintOnFirstPaddle,
  hintRemovalDelay,
  hintStatus,
  installHintStyles,
  isFirstPaddleGesture,
  shouldShowHint,
} from "../src/hint.ts";

function fakeDocument() {
  const head = {
    children: [],
    appendChild(el) { this.children.push(el); return el; },
  };
  const byId = new Map();
  return {
    head,
    createElement(tag) {
      return {
        tagName: tag.toUpperCase(),
        id: "",
        textContent: "",
      };
    },
    getElementById(id) { return byId.get(id) ?? null; },
    // Mirror style registration so idempotency is exercised.
    install(id, el) { byId.set(id, el); },
  };
}

test("hint lifecycle is first-visit only, idempotent, and fades permanently after first paddle", () => {
  assert.equal(HINT_KEY, "inwave.hint.v1");
  assert.equal(shouldShowHint(null), true);
  assert.equal(shouldShowHint(""), true);
  assert.equal(shouldShowHint("seen"), false);
  assert.equal(shouldShowHint("paddled"), false);

  let state = createHintState(undefined);
  assert.equal(state.phase, "visible");
  assert.equal(state.persisted, "seen");
  assert.equal(state.shouldPersist, true);

  // A reload before paddling never shows the hint a second time.
  assert.equal(createHintState(state.persisted).phase, "hidden");
  assert.equal(createHintState("seen").shouldPersist, false);

  state = hintOnFirstPaddle(state);
  assert.equal(state.phase, "fading");
  assert.equal(state.persisted, "paddled");
  assert.equal(state.shouldPersist, true);

  // Repeated paddle frames during the fade do not re-persist or revive it.
  const repeated = hintOnFirstPaddle(state);
  assert.equal(repeated.phase, "fading");
  assert.equal(repeated.shouldPersist, false);
  assert.equal(repeated.persisted, "paddled");

  state = hintOnFadeDone(repeated);
  assert.equal(state.phase, "done");
  assert.equal(state.shouldPersist, false);
  assert.equal(hintOnFirstPaddle(state).phase, "done");
  assert.equal(hintStatus("paddled"), "paddled");
  assert.equal(createHintState("paddled").phase, "hidden");
  assert.equal(hintOnFadeDone(createHintState("seen")).phase, "hidden");

  // Only an intentional forward paddle gesture dismisses it.
  assert.equal(isFirstPaddleGesture(true, "paddle", 0.22), true);
  assert.equal(isFirstPaddleGesture(true, "paddle", 0.21), false);
  assert.equal(isFirstPaddleGesture(true, "turn", 1), false);
  assert.equal(isFirstPaddleGesture(true, "positioning", 1), false);
  assert.equal(isFirstPaddleGesture(false, "paddle", 1), false);
});

test("hint timing contract stays calm and fade finishes before removal", () => {
  assert.equal(HINT_FADE_IN_DELAY_MS, 1000);
  assert.equal(HINT_FADE_IN_MS, 1100);
  assert.equal(HINT_FADE_OUT_MS, 900);
  assert.equal(HINT_REMOVE_MS, 1650);
  assert.ok(HINT_FADE_OUT_MS < HINT_REMOVE_MS, "fade-out completes before DOM removal");
  assert.equal(hintRemovalDelay(false), HINT_REMOVE_MS);
  assert.equal(hintRemovalDelay(true), HINT_REDUCED_MOTION_REMOVE_MS);
  assert.ok(HINT_TEXT.length <= 40 && !HINT_TEXT.includes("\n"));
});

test("hint stays legible over bright foam, night sea and dusk ember", () => {
  const brightFoam = [242, 248, 245];
  const nightSea = [6, 42, 58];
  const duskEmber = [224, 138, 60];
  for (const backdrop of [brightFoam, nightSea, duskEmber]) {
    const ratio = hintContrastRatio(backdrop);
    assert.ok(ratio >= 7, `WCAG AAA contrast ${ratio.toFixed(1)}:1 over ${backdrop.join(",")}`);
  }
  assert.match(HINT_POLISH_CSS, /background: linear-gradient\(180deg, rgba\(6, 42, 58, 0\.82\), rgba\(4, 26, 36, 0\.78\)\)/);
  assert.match(HINT_POLISH_CSS, /color: #f2f8f5/);
  assert.match(HINT_POLISH_CSS, /text-shadow:/);
  assert.match(HINT_POLISH_CSS, /backdrop-filter: blur\(8px\)/);
});

test("hint polish CSS never blocks input, is safe-area/portrait/landscape aware, and keeps transitions", () => {
  assert.match(HINT_POLISH_CSS, /#hint \{[^}]*pointer-events: none !important/);
  assert.match(HINT_POLISH_CSS, /#hint \* \{ pointer-events: none; \}/);
  assert.match(HINT_POLISH_CSS, /#hint \{[^}]*touch-action: none/);
  assert.match(HINT_POLISH_CSS, /#hint \{[^}]*max-width: calc\(100vw - 28px - env\(safe-area-inset-left, 0px\) - env\(safe-area-inset-right, 0px\)\)/);
  assert.match(HINT_POLISH_CSS, /@media \(max-width: 520px\)/);
  assert.match(HINT_POLISH_CSS, /@media \(max-height: 460px\) and \(orientation: landscape\)/);
  assert.match(HINT_POLISH_CSS, /env\(safe-area-inset-bottom, 0px\)/);
  assert.match(HINT_POLISH_CSS, /@media \(prefers-reduced-motion: reduce\) \{\s*#hint, #hint\.is-visible \{ transition: none; \}\s*\}/);
  // No base transition override: index.html owns the 900ms fade-out contract.
  assert.doesNotMatch(HINT_POLISH_CSS, /#hint \{[^}]*transition:/);
});

test("installHintStyles is idempotent and safe without a DOM", () => {
  assert.equal(installHintStyles(), null);
  const doc = fakeDocument();
  const style = installHintStyles(doc);
  assert.ok(style);
  assert.equal(style.id, HINT_STYLE_ID);
  assert.equal(style.textContent, HINT_POLISH_CSS);
  assert.equal(doc.head.children.length, 1);
  doc.install(HINT_STYLE_ID, style);
  assert.equal(installHintStyles(doc), null, "installed once only");
  assert.equal(doc.head.children.length, 1);
});
