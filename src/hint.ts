// First-visit hint lifecycle (pure, testable without DOM).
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
    return { phase: "fading", persisted: "paddled", shouldPersist: true };
  }
  return { ...state, persisted: "paddled", shouldPersist: state.persisted !== "paddled" };
}

/** Fade completed: remove from layout; storage remains permanently "paddled". */
export function hintOnFadeDone(state: HintState): HintState {
  return {
    phase: state.phase === "visible" ? "hidden" : "done",
    persisted: state.persisted === "paddled" ? "paddled" : state.persisted,
    shouldPersist: false,
  };
}

/** True when a drag frame is the first real paddle gesture. */
export function isFirstPaddleGesture(active: boolean, action: string, distance: number): boolean {
  return active && action === "paddle" && distance >= HINT_GESTURE_MIN_DISTANCE;
}
