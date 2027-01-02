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
  HINT_STEPS,
  HINT_STEP_SWAP_MS,
  HINT_SWAP_FADE_MS,
  HINT_STYLE_ID,
  HINT_WINDOW_MS,
  advanceHintController,
  createHintController,
  hintContrastRatio,
  hintRemovalDelay,
  hintStatus,
  hintStepForState,
  installHintStyles,
} from "../src/hint.ts";
import { SURFER_STATES } from "../src/state-machine.ts";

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

test("hint follows the physical state machine and vanishes on completion", () => {
  assert.equal(HINT_KEY, "inwave.hint.v1");
  assert.equal(HINT_WINDOW_MS, 60_000);

  // Exactly the actionable states ask for a line; in-progress and encounter
  // states are silent, so performing a gesture already clears its hint.
  assert.equal(hintStepForState("LINEUP"), "paddle");
  assert.equal(hintStepForState("SITTING"), "turn");
  assert.equal(hintStepForState("READY"), "chase");
  assert.equal(hintStepForState("RIDING"), "ride");
  for (const mode of SURFER_STATES) {
    if (!["LINEUP", "SITTING", "READY", "RIDING"].includes(mode)) {
      assert.equal(hintStepForState(mode), null, `${mode} stays silent`);
    }
  }

  let state = createHintController(null);
  assert.equal(state.status, "unseen");
  assert.equal(state.done, false);

  const first = advanceHintController(state, "LINEUP", 0);
  assert.equal(first.controller.step, "paddle");
  assert.equal(first.persist, "seen");
  state = first.controller;

  // Entering PADDLE ends the paddle hint on that same frame.
  state = advanceHintController(state, "PADDLE", 400).controller;
  assert.equal(state.step, null);
  // A stray tap or positioning drag never brings it back.
  assert.equal(advanceHintController(state, "LINEUP", 450).controller.step, null);
  assert.equal(advanceHintController(state, "POSITIONING", 500).controller.step, null);

  // Sitting asks for the hold-back turn; committing the pivot clears it.
  state = advanceHintController(state, "SITTING", 600).controller;
  assert.equal(state.step, "turn");
  state = advanceHintController(state, "TURNING", 900).controller;
  assert.equal(state.step, null);

  // READY asks for the forward chase; LIE_DOWN / CHASE are hands-free and silent.
  state = advanceHintController(state, "READY", 4000).controller;
  assert.equal(state.step, "chase");
  state = advanceHintController(state, "LIE_DOWN", 4200).controller;
  assert.equal(state.step, null);
  assert.equal(advanceHintController(state, "CHASE", 5000).controller.step, null);
  assert.equal(advanceHintController(state, "TAKEOFF", 6000).controller.step, null);

  // The first ride gets one quiet gaze line; the ride ending retires hints for good.
  state = advanceHintController(state, "RIDING", 7000).controller;
  assert.equal(state.step, "ride");
  const ended = advanceHintController(state, "LINEUP", 18_000);
  assert.equal(ended.controller.step, null);
  assert.equal(ended.controller.done, true);
  assert.equal(ended.persist, "paddled");
  assert.equal(advanceHintController(ended.controller, "READY", 20_000).controller.step, null);
  assert.equal(hintStatus(ended.persist), "paddled");
  assert.equal(createHintController("paddled").done, true);
});

test("hints end at the first-minute mark and never repeat on a later visit", () => {
  const ctrl = createHintController(null);
  assert.equal(advanceHintController(ctrl, "LINEUP", HINT_WINDOW_MS - 1).controller.step, "paddle");
  const after = advanceHintController(ctrl, "LINEUP", HINT_WINDOW_MS);
  assert.equal(after.controller.done, true);
  assert.equal(after.controller.step, null);
  assert.equal(after.persist, "paddled");

  // A visitor who saw "seen" before paddling still gets the first-minute guide,
  // while a completed visitor ("paddled") stays silent forever.
  assert.equal(createHintController("seen").done, false);
  assert.equal(createHintController("paddled").done, true);
  assert.equal(advanceHintController(createHintController("paddled"), "RIDING", 0).persist, null);
});

test("hint timing contract: calm entry, quick completion dissolve, safe removal", () => {
  assert.equal(HINT_FADE_IN_DELAY_MS, 700);
  assert.equal(HINT_FADE_IN_MS, 650);
  assert.equal(HINT_FADE_OUT_MS, 300);
  assert.ok(HINT_STEP_SWAP_MS > 0 && HINT_STEP_SWAP_MS <= 200, "phase swap is quick");
  assert.ok(HINT_SWAP_FADE_MS > 0 && HINT_SWAP_FADE_MS <= 300, "phase change fades in quickly");
  assert.equal(HINT_REMOVE_MS, 360);
  assert.ok(HINT_FADE_OUT_MS < HINT_REMOVE_MS, "fade-out completes before hide");
  assert.equal(hintRemovalDelay(false), HINT_REMOVE_MS);
  assert.equal(hintRemovalDelay(true), HINT_REDUCED_MOTION_REMOVE_MS);
  for (const line of Object.values(HINT_STEPS)) {
    assert.ok(line.length <= 40 && !line.includes("\n"));
  }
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
  assert.match(HINT_POLISH_CSS, /backdrop-filter: blur\(6px\)/);
});

test("hint CSS never blocks input, stays in the bottom HUD band clear of the wave, and keeps transitions", () => {
  assert.match(HINT_POLISH_CSS, /#hint \{[^}]*pointer-events: none !important/);
  assert.match(HINT_POLISH_CSS, /#hint \* \{ pointer-events: none; \}/);
  assert.match(HINT_POLISH_CSS, /#hint \{[^}]*touch-action: none/);
  assert.match(HINT_POLISH_CSS, /#hint\[hidden\] \{ display: none; \}/);
  assert.match(HINT_POLISH_CSS, /#hint \{[^}]*max-width: calc\(100vw - 28px - env\(safe-area-inset-left, 0px\) - env\(safe-area-inset-right, 0px\)\)/);
  // Bottom band only (<= 72px from the bottom edge in every orientation),
  // below the horizon / wave viewing band and clear of the corner identity.
  for (const bottom of HINT_POLISH_CSS.matchAll(/bottom: calc\((\d+)px \+ env\(safe-area-inset-bottom, 0px\)\)/g)) {
    assert.ok(Number(bottom[1]) <= 72, `hint stays low, never over the wave (${bottom[1]}px)`);
  }
  assert.match(HINT_POLISH_CSS, /@media \(max-width: 520px\)/);
  assert.match(HINT_POLISH_CSS, /@media \(max-height: 460px\) and \(orientation: landscape\)/);
  assert.match(HINT_POLISH_CSS, /env\(safe-area-inset-bottom, 0px\)/);
  assert.match(HINT_POLISH_CSS, /#hint\.is-swap, #hint\.is-visible\.is-swap \{[^}]*transition: opacity 200ms ease, transform 200ms ease;/);
  assert.match(HINT_POLISH_CSS, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?#hint\.is-visible\.is-swap \{ transition: none; \}/);
  // No base transition override: index.html owns the 300ms fade-out contract.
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
