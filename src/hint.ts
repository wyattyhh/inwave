// First-visit hint lifecycle + legibility polish (pure logic + one injected
// stylesheet; no changes to index.html required).
// Shown only on the first visit; fades out permanently after the first
// paddle and never returns. Storage value is "seen" after the first show and
// "paddled" after the first paddle.

export const HINT_KEY = "inwave.hint.v1";

/**
 * One-line sitting-start hint. The surfer begins seated facing the sea: the
 * single downward drag turns toward the incoming wave, then lying down and the
 * automatic catch paddle follow. Kept short so it stays one line on a 320px
 * phone without competing with the calm sea.
 */
export const HINT_TEXT = "Drag up to paddle · hold back to turn";
export const HINT_TEXT_ALTERNATES: readonly string[] = [HINT_TEXT, "Drag up · hold back to turn", "Hold back to turn, drag up to chase"];

/** Copy/timing contract shared with index.html (all milliseconds). */
export const HINT_FADE_IN_DELAY_MS = 1000;
export const HINT_FADE_IN_MS = 1100;
export const HINT_FADE_OUT_MS = 900;
/** Removal timeout in main.ts; fade-out must complete before it. */
export const HINT_REMOVE_MS = 1650;
export const HINT_GESTURE_MIN_DISTANCE = 0.22;
export const HINT_LEGIBLE_MS = 2100;

/** Reduced-motion dismissal uses a near-immediate removal so fade is skipped. */
export const HINT_REDUCED_MOTION_REMOVE_MS = 30;

export function hintRemovalDelay(reducedMotion: boolean): number {
  return reducedMotion ? HINT_REDUCED_MOTION_REMOVE_MS : HINT_REMOVE_MS;
}

// --- Legibility over bright foam, sunset ember and deep night --------------
// The hint sits over a moving sea whose luminance swings from moonlit dark to
// near-white foam. A calm deep-teal frosted pill with a hairline edge keeps
// the copy readable in every palette without shouting or stealing attention.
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
  bottom: calc(56px + env(safe-area-inset-bottom, 0px));
  padding: 7px 15px;
  border: 1px solid rgba(242, 248, 245, 0.22);
  border-radius: 999px;
  background: linear-gradient(180deg, rgba(6, 42, 58, 0.82), rgba(4, 26, 36, 0.78));
  -webkit-backdrop-filter: blur(8px) saturate(120%);
  backdrop-filter: blur(8px) saturate(120%);
  box-shadow: 0 2px 14px rgba(2, 18, 28, 0.28), inset 0 1px 0 rgba(242, 248, 245, 0.08);
  color: #f2f8f5;
  font: 400 13px/1.4 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  letter-spacing: 0.05em;
  text-shadow: 0 1px 2px rgba(2, 18, 28, 0.85), 0 0 8px rgba(2, 18, 28, 0.6);
}
#hint * { pointer-events: none; }
@media (max-width: 520px) {
  #hint { font-size: 12px; bottom: calc(66px + env(safe-area-inset-bottom, 0px)); }
}
@media (max-height: 460px) and (orientation: landscape) {
  #hint { font-size: 11.5px; padding: 5px 12px; bottom: calc(46px + env(safe-area-inset-bottom, 0px)); }
}
@media (prefers-reduced-motion: reduce) {
  #hint, #hint.is-visible { transition: none; }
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
export type HintPhase = "hidden" | "visible" | "fading" | "done";

export interface HintState {
  phase: HintPhase;
  /** Value that should be persisted (null when storage was already empty/absent). */
  persisted: string | null;
  /** Whether this page load should write `persisted` to storage. */
  shouldPersist: boolean;
}

export function hintStatus(stored: string | null | undefined): HintStatus {
  if (stored === "paddled") return "paddled";
  if (stored === "seen") return "seen";
  return "unseen";
}

export function shouldShowHint(stored: string | null | undefined): boolean {
  return hintStatus(stored) === "unseen";
}

export function createHintState(stored: string | null | undefined): HintState {
  if (shouldShowHint(stored)) {
    // Mark seen immediately so a reload before paddling still counts as the
    // same first visit and never shows the hint a second time.
    return { phase: "visible", persisted: "seen", shouldPersist: true };
  }
  return {
    phase: "hidden",
    persisted: stored === "paddled" ? "paddled" : "seen",
    shouldPersist: false,
  };
}

/** First paddle after the hint is visible starts the fade and locks it off. */
export function hintOnFirstPaddle(state: HintState): HintState {
  if (state.phase === "visible" || state.phase === "fading") {
    if (state.phase === "fading" && state.persisted === "paddled") {
      return { ...state, shouldPersist: false };
    }
    return { phase: "fading", persisted: "paddled", shouldPersist: true };
  }
  return { ...state, persisted: "paddled", shouldPersist: state.persisted !== "paddled" };
}

/** Fade completed: remove from layout; storage remains permanently "paddled". */
export function hintOnFadeDone(state: HintState): HintState {
  const phase: HintPhase =
    state.phase === "visible" ? "hidden" : state.phase === "fading" ? "done" : state.phase;
  return {
    phase,
    persisted: state.persisted === "paddled" ? "paddled" : state.persisted,
    shouldPersist: false,
  };
}

/** True when a drag frame is the first real paddle gesture. */
export function isFirstPaddleGesture(active: boolean, action: string, distance: number): boolean {
  return active && action === "paddle" && distance >= HINT_GESTURE_MIN_DISTANCE;
}
