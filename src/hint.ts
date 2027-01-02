// First-minute, phase-driven control hints (pure logic + one injected
// stylesheet). Hints belong to the surfer state machine, not to a timer:
// each line appears only while its state asks for it, dissolves the moment the
// action is performed, shows at most once, and stops permanently after the
// first ride or the first minute. Returning visitors who already finished the
// onboarding are never nudged again.

import type { SurferState } from "./state-machine.ts";

export const HINT_KEY = "inwave.hint.v1";

/** Hints belong to the first minute of active play; afterwards the sea is left alone. */
export const HINT_WINDOW_MS = 60_000;

export type HintStepId = "paddle" | "turn" | "chase" | "ride";

/** One calm, single-line instruction per actionable state (brand.md §7). */
export const HINT_STEPS: Readonly<Record<HintStepId, string>> = {
  paddle: "Drag up to paddle.",
  turn: "Hold back to turn.",
  chase: "Drag up to chase the wave.",
  ride: "Look along the shoulder.",
};

export const HINT_STEP_IDS: readonly HintStepId[] = ["paddle", "turn", "chase", "ride"];

/**
 * The physical state asks for a hint only when there is a player action to
 * take. Transition states (TURNING, LIE_DOWN, CHASE, TAKEOFF) and encounter
 * states (PUSH_OVER, TURTLE_ROLL, WIPEOUT) are silent: the moment a gesture
 * succeeds, its hint is already gone.
 */
export function hintStepForState(mode: SurferState): HintStepId | null {
  switch (mode) {
    case "LINEUP":
      return "paddle";
    case "SITTING":
      return "turn";
    case "READY":
      return "chase";
    case "RIDING":
      return "ride";
    default:
      return null;
  }
}

/** Copy/timing contract shared with index.html (all milliseconds). */
export const HINT_FADE_IN_DELAY_MS = 700;
export const HINT_FADE_IN_MS = 650;
/** Completion dissolves quickly so a performed gesture is not followed by a lingering tip. */
export const HINT_FADE_OUT_MS = 300;
/** Step-to-step copy swap: a brief dissolve, then a quick arrival with no calm-sea delay. */
export const HINT_STEP_SWAP_MS = 160;
export const HINT_SWAP_FADE_MS = 200;
/** Removal timeout in main.ts; fade-out must complete before hiding. */
export const HINT_REMOVE_MS = 360;
export const HINT_LEGIBLE_MS = HINT_FADE_IN_DELAY_MS + HINT_FADE_IN_MS;

/** Reduced-motion dismissal uses a near-immediate removal so fade is skipped. */
export const HINT_REDUCED_MOTION_REMOVE_MS = 30;

export function hintRemovalDelay(reducedMotion: boolean): number {
  return reducedMotion ? HINT_REDUCED_MOTION_REMOVE_MS : HINT_REMOVE_MS;
}

// --- Legibility over bright foam, sunset ember and deep night --------------
// The hint sits in the bottom HUD band over a moving sea whose luminance
// swings from moonlit dark to near-white foam. A compact deep-teal frosted pill
// with a hairline edge keeps the copy readable in every palette without
// reaching up into the wave face.
export const HINT_TEXT_RGB: readonly [number, number, number] = [242, 248, 245];
export const HINT_SCRIM_RGB: readonly [number, number, number] = [5, 34, 47];
export const HINT_SCRIM_ALPHA = 0.8;

/** WCAG relative luminance of an sRGB triple (0..255). */
export function relativeLuminance(rgb: readonly [number, number, number]): number {
  const channel = (v: number): number => {
    const c = Math.max(0, Math.min(255, v)) / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

/** Contrast ratio of the hint text over a given backdrop after the scrim. */
export function hintContrastRatio(backdrop: readonly [number, number, number]): number {
  const a = HINT_SCRIM_ALPHA;
  const composite: [number, number, number] = [
    HINT_SCRIM_RGB[0] * a + backdrop[0] * (1 - a),
    HINT_SCRIM_RGB[1] * a + backdrop[1] * (1 - a),
    HINT_SCRIM_RGB[2] * a + backdrop[2] * (1 - a),
  ];
  const lText = relativeLuminance(HINT_TEXT_RGB);
  const lBg = relativeLuminance(composite);
  return (Math.max(lText, lBg) + 0.05) / (Math.min(lText, lBg) + 0.05);
}

export const HINT_STYLE_ID = "inwave-hint-legibility";

/**
 * Overrides only the visual/safe-area properties of `#hint` from index.html;
 * transitions and copy stay owned by index.html so the timing contract holds.
 * Appended last in <head> so the equal-specificity `#hint` rules win, and
 * `pointer-events: none` guarantees the hint never intercepts a drag.
 */
export const HINT_POLISH_CSS = `
#hint {
  pointer-events: none !important;
  touch-action: none;
  -webkit-user-select: none;
  user-select: none;
  z-index: 15;
  box-sizing: border-box;
  width: max-content;
  max-width: calc(100vw - 28px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px));
  left: calc(50% + (env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)) / 2);
  /* Bottom HUD band only: never reaches the horizon / breaking wave band. */
  bottom: calc(50px + env(safe-area-inset-bottom, 0px));
  padding: 5px 13px;
  border: 1px solid rgba(242, 248, 245, 0.18);
  border-radius: 999px;
  background: linear-gradient(180deg, rgba(6, 42, 58, 0.82), rgba(4, 26, 36, 0.78));
  -webkit-backdrop-filter: blur(6px) saturate(115%);
  backdrop-filter: blur(6px) saturate(115%);
  box-shadow: 0 1px 8px rgba(2, 18, 28, 0.2), inset 0 1px 0 rgba(242, 248, 245, 0.06);
  color: #f2f8f5;
  font: 400 11.5px/1.35 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  letter-spacing: 0.04em;
  text-shadow: 0 1px 2px rgba(2, 18, 28, 0.85), 0 0 8px rgba(2, 18, 28, 0.6);
}
#hint[hidden] { display: none; }
#hint * { pointer-events: none; }
@media (max-width: 520px) {
  #hint { font-size: 11.5px; bottom: calc(50px + env(safe-area-inset-bottom, 0px)); }
}
@media (max-height: 460px) and (orientation: landscape) {
  #hint { font-size: 11px; padding: 4px 11px; bottom: calc(44px + env(safe-area-inset-bottom, 0px)); }
}
/* Phase-to-phase line changes skip the entry delay so short states stay legible. */
#hint.is-swap, #hint.is-visible.is-swap {
  transition: opacity 200ms ease, transform 200ms ease;
}
@media (prefers-reduced-motion: reduce) {
  #hint, #hint.is-visible, #hint.is-swap, #hint.is-visible.is-swap { transition: none; }
}
`;

/** Idempotently install the hint legibility stylesheet in a browser document. */
export function installHintStyles(doc?: Document): HTMLStyleElement | null {
  const target = doc ?? (typeof document !== "undefined" ? document : null);
  if (!target || !target.head) return null;
  if (target.getElementById(HINT_STYLE_ID)) return null;
  const style = target.createElement("style");
  style.id = HINT_STYLE_ID;
  style.textContent = HINT_POLISH_CSS;
  target.head.appendChild(style);
  return style;
}

if (typeof document !== "undefined") installHintStyles(document);

export type HintStatus = "unseen" | "seen" | "paddled";

export function hintStatus(stored: string | null | undefined): HintStatus {
  if (stored === "paddled") return "paddled";
  if (stored === "seen") return "seen";
  return "unseen";
}

export interface HintController {
  status: HintStatus;
  /** Steps already shown this visit; each appears at most once (say it once). */
  shown: readonly HintStepId[];
  /** Step currently applicable, or null when the sea should stay unobstructed. */
  step: HintStepId | null;
  /** True once the first-minute onboarding is over for good. */
  done: boolean;
}

export interface HintAdvance {
  controller: HintController;
  /** Non-null only when persisted status changed (written once by main.ts). */
  persist: string | null;
}

export function createHintController(stored: string | null | undefined): HintController {
  const status = hintStatus(stored);
  return { status, shown: [], step: null, done: status === "paddled" };
}

/**
 * Follow the physical state machine: show the current state's step at most
 * once, clear it immediately when that state completes, and end the onboarding
 * after the first ride or at the first-minute mark. `elapsedMs` is active play
 * time, not wall time, so a backgrounded tab never burns the window.
 */
export function advanceHintController(
  prev: HintController,
  mode: SurferState,
  elapsedMs: number,
): HintAdvance {
  if (prev.done) return { controller: prev, persist: null };
  let status = prev.status;
  let persist: string | null = null;
  const mark = (next: HintStatus): void => {
    if (status === next) return;
    status = next;
    persist = next;
  };

  if (elapsedMs >= HINT_WINDOW_MS) {
    mark("paddled");
    return { controller: { ...prev, status, step: null, done: true }, persist };
  }

  const candidate = hintStepForState(mode);
  // Leaving RIDING after the first ride completes the whole first-minute journey.
  if (prev.step === "ride" && candidate !== "ride") {
    mark("paddled");
    return { controller: { ...prev, status, step: null, done: true }, persist };
  }
  if (candidate === null) {
    if (prev.step === null) return { controller: prev, persist: null };
    return { controller: { ...prev, step: null }, persist };
  }
  if (prev.shown.includes(candidate)) {
    if (prev.step === candidate) return { controller: prev, persist: null };
    return { controller: { ...prev, step: null }, persist };
  }
  mark("seen");
  return {
    controller: { ...prev, status, shown: [...prev.shown, candidate], step: candidate },
    persist,
  };
}
