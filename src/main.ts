import { DEFAULT_PARAMS, WaveField } from "./wave.ts";
import { paramsFromSearch } from "./params.ts";
import type { Params } from "./wave.ts";
import { paletteAt, type Palette, type Rgb } from "./time-color.ts";
import { createScene } from "./scene.ts";
import { PointerDrag } from "./input.ts";
import { createSurfer, setOutcomeOverride, stepSurfer } from "./surfer.ts";
import {
  HINT_KEY,
  HINT_STEPS,
  HINT_STEP_SWAP_MS,
  HINT_SWAP_FADE_MS,
  advanceHintController,
  createHintController,
  hintRemovalDelay,
  type HintController,
  type HintStepId,
} from "./hint.ts";
import type { SurferState } from "./state-machine.ts";
import type { SeaState, SoundToggleState } from "./sound.ts";
import type { OceanSound } from "./audio.ts";
import type { ScriptRunner, ScriptWaveConfig } from "./script-test.ts";

// --- Pure timing / performance logic (exported for the perf test) -----------
// Everything above the boot() call is DOM-free so `node --test` can import and
// exercise it directly without a browser.

/** A frame gap longer than this means the tab was hidden/suspended, not jank. */
export const STALL_GAP_SECONDS = 0.4;
const GAME_DT_MAX = 0.05;
const WAVE_DT_MAX = 0.25;

export interface FrameClockTick {
  /** Gameplay/physics step in seconds; 0 on the frame that follows a stall. */
  dtReal: number;
  /** Raw frame gap in milliseconds (0 when stalled/resumed). */
  rawMs: number;
  /**
   * Active wall-clock seconds since boot, excluding hidden/suspended gaps.
   * Used for the wave clock and the wave fade-in so nothing jumps on resume.
   */
  waveTime: number;
  /** True when this frame followed a hidden/suspended gap. */
  stalled: boolean;
}

/**
 * Pause-aware frame clock. Hidden tabs stop requestAnimationFrame; when the
 * page resumes, the raw timestamp gap can be minutes wide. This clock drops
 * that gap instead of feeding it into the wave clock, gameplay step or the
 * quality governor, so a resume continues exactly where it paused.
 */
export class FrameClock {
  private lastNow: number;
  private elapsed = 0;

  constructor(now: number) {
    this.lastNow = now;
  }

  get waveTime(): number {
    return this.elapsed;
  }

  /** Re-anchor to `now` (called on visibilitychange -> visible). */
  resume(now: number): void {
    this.lastNow = now;
  }

  tick(now: number): FrameClockTick {
    const gap = Math.max(0, (now - this.lastNow) / 1000);
    this.lastNow = now;
    if (gap > STALL_GAP_SECONDS) {
      return { dtReal: 0, rawMs: 0, waveTime: this.elapsed, stalled: true };
    }
    const waveDt = Math.min(gap, WAVE_DT_MAX);
    this.elapsed += waveDt;
    return { dtReal: Math.min(GAME_DT_MAX, gap), rawMs: gap * 1000, waveTime: this.elapsed, stalled: false };
  }
}

export interface QualityGovernorOptions {
  minScale?: number;
  maxScale?: number;
  windowMs?: number;
  minSamples?: number;
  degradeRatio?: number;
  recoverRatio?: number;
  degradeHoldMs?: number;
  recoverHoldMs?: number;
  probeCooldownMs?: number;
  maxProbeCooldownMs?: number;
  minRefreshMs?: number;
  maxRefreshMs?: number;
  hitchMs?: number;
  stepDown?: number;
  stepUp?: number;
}

export interface QualityGovernorState {
  scale: number;
  refreshMs: number;
  p50Ms: number;
  pendingProbe: boolean;
  probeFailures: number;
  scaleChanges: number;
  degradeCount: number;
  recoverCount: number;
}

const QUALITY_DEFAULTS: Required<QualityGovernorOptions> = {
  minScale: 0.55,
  maxScale: 1,
  windowMs: 700,
  minSamples: 10,
  // Sustained median above 1.18x the display interval = genuinely over budget
  // (60Hz: 19.7ms). Below 1.06x (17.7ms) sustained = room to raise quality.
  // The band in between is a dead zone, so borderline frames never flap.
  degradeRatio: 1.18,
  recoverRatio: 1.06,
  degradeHoldMs: 450,
  recoverHoldMs: 3000,
  probeCooldownMs: 20000,
  maxProbeCooldownMs: 300000,
  minRefreshMs: 6.9,
  maxRefreshMs: 16.7,
  hitchMs: 250,
  stepDown: 0.85,
  stepUp: 1.06,
};

/**
 * Adaptive resolution governor (drives scene.setQualityScale).
 *
 * Root causes it fixes versus the old fixed-threshold logic:
 *  - Old `recoverMs = 14.5ms` could never be met on a steady 60Hz display
 *    (16.7ms), so a device that degraded once never recovered. Thresholds are
 *    now relative to the measured display refresh interval (lower-quantile of
 *    recent clean frames, capped at 60Hz so a 60Hz device stuck at 30fps still
 *    counts as slow).
 *  - Single hitches (GC, tab switch, OS freeze) no longer trigger a degrade:
 *    frames above the hitch limit are ignored, and decisions use the median
 *    of a rolling window instead of individual frame times.
 *  - Recovery no longer oscillates: upward moves are small trials above a
 *    proven scale; a failed trial reverts straight back to the proven scale
 *    (no undershoot) and the next trial waits an exponentially growing
 *    cooldown (20s, 40s, 80s ... capped at 300s). A long clean run forgives
 *    earlier failures so a device that really gets faster climbs all the way.
 */
export class QualityGovernor {
  private readonly cfg: Required<QualityGovernorOptions>;
  private samples: number[] = [];
  /** Reused scratch copy of `samples` for quantiles (no per-frame slice). */
  private readonly sortedBuf: number[] = [];
  private windowSpanMs = 0;
  private timeMs = 0;
  private slowMs = 0;
  private fastMs = 0;
  private pendingProbe = false;
  private probeBaseScale: number;
  private probeTargetScale = 0;
  private probeFailures = 0;
  private nextRecoverAtMs = 0;
  private ceiling: number;
  private currentScale: number;

  refreshMs: number;
  p50Ms: number;
  scaleChanges = 0;
  degradeCount = 0;
  recoverCount = 0;

  constructor(options: QualityGovernorOptions = {}) {
    this.cfg = { ...QUALITY_DEFAULTS, ...options };
    this.currentScale = this.cfg.maxScale;
    this.ceiling = this.cfg.maxScale;
    this.probeBaseScale = this.cfg.maxScale;
    this.refreshMs = 1000 / 60;
    this.p50Ms = 1000 / 60;
  }

  get scale(): number {
    return this.currentScale;
  }

  state(): QualityGovernorState {
    return {
      scale: this.currentScale,
      refreshMs: this.refreshMs,
      p50Ms: this.p50Ms,
      pendingProbe: this.pendingProbe,
      probeFailures: this.probeFailures,
      scaleChanges: this.scaleChanges,
      degradeCount: this.degradeCount,
      recoverCount: this.recoverCount,
    };
  }

  /** Forget the rolling timing window (scale/backoff state is kept). */
  resetWindow(): void {
    this.samples = [];
    this.windowSpanMs = 0;
    this.slowMs = 0;
    this.fastMs = 0;
  }

  /**
   * Feed one frame interval (ms). Returns the new scale when it changed,
   * otherwise null.
   */
  sample(frameMs: number): number | null {
    const c = this.cfg;
    if (!Number.isFinite(frameMs) || frameMs <= 0) return null;
    const hitchLimit = Math.max(c.hitchMs, this.refreshMs * 8);
    if (frameMs > hitchLimit) {
      // Suspension, tab resume or a huge GC pause: not a rendering verdict.
      this.resetWindow();
      return null;
    }
    this.timeMs += frameMs;
    this.samples.push(frameMs);
    this.windowSpanMs += frameMs;
    while (this.samples.length > c.minSamples && this.windowSpanMs - this.samples[0]! > c.windowMs) {
      this.windowSpanMs -= this.samples.shift()!;
    }
    if (this.samples.length < c.minSamples) return null;

    const sorted = this.sortedBuf;
    sorted.length = this.samples.length;
    for (let i = 0; i < this.samples.length; i++) sorted[i] = this.samples[i]!;
    sorted.sort((a, b) => a - b);
    const at = (fraction: number): number =>
      sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))]!;
    const base = Math.min(c.maxRefreshMs, Math.max(c.minRefreshMs, at(0.2)));
    const p50 = at(0.5);
    const p90 = at(0.9);
    this.refreshMs = base;
    this.p50Ms = p50;

    const slow = p50 > base * c.degradeRatio;
    const fast = p50 <= base * c.recoverRatio && p90 <= base * c.recoverRatio * 1.45;
    if (slow) {
      this.slowMs += frameMs;
      this.fastMs = 0;
    } else if (fast) {
      this.fastMs += frameMs;
      this.slowMs = 0;
    } else {
      this.slowMs = 0;
      this.fastMs = 0;
    }

    if (slow && this.slowMs >= c.degradeHoldMs) return this.handleSlow();

    if (fast) {
      // A raised scale is "proven" after a clean run of recoverHoldMs; a slow
      // frame before that is a failed trial (revert straight to the proven
      // scale), a slow frame after it is a genuine degrade.
      if (this.pendingProbe && this.fastMs >= c.recoverHoldMs) {
        this.pendingProbe = false;
        this.probeBaseScale = this.currentScale;
        if (this.currentScale >= this.ceiling - 1e-4) {
          // The scale that failed before now runs clean: forgive and retry
          // higher scales with a fresh backoff.
          this.ceiling = c.maxScale;
          this.probeFailures = 0;
        }
      }
      if (
        !this.pendingProbe &&
        this.currentScale < c.maxScale - 1e-6 &&
        this.fastMs >= c.recoverHoldMs &&
        this.timeMs >= this.nextRecoverAtMs
      ) {
        const cap = Math.min(c.maxScale, this.ceiling);
        const next = Math.min(cap, Math.floor(this.currentScale * c.stepUp * 1000) / 1000);
        if (next > this.currentScale + 1e-4) {
          this.probeBaseScale = this.currentScale;
          this.probeTargetScale = next;
          this.pendingProbe = true;
          this.currentScale = next;
          this.recoverCount++;
          this.scaleChanges++;
          this.resetWindow();
          return next;
        }
      }
    }
    return null;
  }

  private handleSlow(): number | null {
    const c = this.cfg;
    if (this.pendingProbe) {
      // Trial above a proven scale was too heavy: fall straight back to the
      // proven scale (never undershoot) and back off the next trial.
      const target = this.probeTargetScale;
      this.pendingProbe = false;
      this.ceiling = Math.min(this.ceiling, target);
      this.probeFailures++;
      this.currentScale = this.probeBaseScale;
      this.nextRecoverAtMs =
        this.timeMs + Math.min(c.maxProbeCooldownMs, c.probeCooldownMs * 2 ** (this.probeFailures - 1));
      this.scaleChanges++;
      this.resetWindow();
      return this.currentScale;
    }
    if (this.currentScale <= c.minScale + 1e-6) {
      this.slowMs = 0;
      return null;
    }
    const from = this.currentScale;
    const next = Math.max(c.minScale, Math.floor(from * c.stepDown * 1000) / 1000);
    // A transient load can make any scale slow; only a failed upward trial
    // locks a ceiling, otherwise a short slowdown would block recovery once
    // the scale climbs back.
    this.currentScale = next;
    this.degradeCount++;
    this.scaleChanges++;
    this.nextRecoverAtMs = this.timeMs + c.recoverHoldMs;
    this.resetWindow();
    return next;
  }
}

function mark(name: string): void {
  try {
    performance.mark?.(name);
  } catch {
    // Performance API can be unavailable/restricted; marks are diagnostics only.
  }
}

/**
 * Normal-play wave fade-in duration (seconds of active wave time). The first
 * frame stays calm sea as the entry requirement asks, but the opening wave is
 * already peeling at t=0, so the fade is short rather than hiding it ~4.4 s.
 */
export const WAVE_FADE_IN_SECONDS = 0.8;

export interface WaveFadeMode {
  /** ?still freezes the wave clock at ?t=; the wave state is established. */
  still?: boolean;
  /** ?review steps the wave clock with the simulation, not wall time. */
  review?: boolean;
  /** A ?tune script run advances the wave clock with the simulation. */
  scriptClock?: boolean;
}

/**
 * Visibility (0..1) of the wave field handed to scene.update as uWaveFade.
 *
 * Review, script and still modes derive the wave time from the simulation
 * clock (review substeps advance it up to 12x per rendered frame), so it is
 * authoritative from the first frame and must not be faded by unrelated wall
 * elapsed time: doing so captured a flat sea with no waves. Normal play fades
 * the wave system in after the calm first frame over a short window.
 */
export function waveFadeAt(elapsed: number, mode: WaveFadeMode = {}): number {
  if (mode.still || mode.review || mode.scriptClock) return 1;
  return Math.min(1, Math.max(0, elapsed / WAVE_FADE_IN_SECONDS));
}

/**
 * Scene palette colour (linear working space) -> CSS hex (sRGB display).
 *
 * The pre-paint splash and the scene must agree on one palette, otherwise the
 * entry transition is a hard cut between two different colours. The scene
 * palette is linear; CSS wants sRGB, so convert the same way the renderer
 * does.
 */
export function displayHex(rgb: Rgb): string {
  const to8 = (v: number): number => {
    const c = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, c)) * 255);
  };
  return `#${rgb.map((v) => to8(v).toString(16).padStart(2, "0")).join("")}`;
}

function isControlTarget(target: EventTarget | null): boolean {
  return typeof Element !== "undefined" && target instanceof Element && target.closest("a,button,input,textarea,select,label") !== null;
}

function boot(): void {
  mark("inwave:boot");
  const search = new URLSearchParams(location.search);
  const params: Params = paramsFromSearch(location.search);
  void DEFAULT_PARAMS;

  const seed = search.get("seed") ?? "inwave";
  const timeRaw = search.get("time");
  const timeValue = timeRaw === null ? NaN : Number(timeRaw);
  let hourOverride = Number.isFinite(timeValue) ? timeValue : undefined;
  const tRaw = search.get("t");
  const tValue = tRaw === null ? NaN : Number(tRaw);
  const startOffset = Number.isFinite(tValue) ? tValue : 0;
  // ?still freezes time at ?t= for deterministic review screenshots.
  const still = search.has("still");
  // ?script=perfect-wave runs the deterministic scripted movement harness and
  // reports its pass/fail list (lazy chunk, never touches normal gameplay).
  const scriptName = search.get("script");

  // --- Scripted movement harness (?script=perfect-wave) ------------------------
  // Deterministic pure-logic run (perfect wave + scripted inputs asserting
  // state/heading/gaze every step). Lazy import keeps it out of the main bundle;
  // the pass/fail list is logged, exposed on __inwaveScript and shown on screen.
  if (scriptName === "perfect-wave") {
    void import("./script-test.ts")
      .then(({ runPerfectWaveScript, formatScriptReport }) => {
        const report = runPerfectWaveScript();
        (globalThis as Record<string, unknown>).__inwaveScript = report;
        const lines = formatScriptReport(report);
        for (const line of lines) console.log(line);
        const panel = document.createElement("pre");
        panel.id = "script-report";
        panel.dataset.ok = report.ok ? "true" : "false";
        panel.setAttribute("aria-label", "Scripted movement test report");
        panel.style.position = "fixed";
        panel.style.top = "12px";
        panel.style.left = "12px";
        panel.style.zIndex = "9999";
        panel.style.margin = "0";
        panel.style.padding = "10px 12px";
        panel.style.maxWidth = "min(760px, calc(100vw - 48px))";
        panel.style.maxHeight = "calc(100vh - 48px)";
        panel.style.overflow = "auto";
        panel.style.background = "rgba(6, 16, 22, 0.88)";
        panel.style.color = report.ok ? "#dff7e6" : "#ffe0e0";
        panel.style.font = "11px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
        panel.style.whiteSpace = "pre-wrap";
        panel.style.borderRadius = "8px";
        panel.style.pointerEvents = "auto";
        panel.textContent = lines.join("\n");
        document.body.appendChild(panel);
      })
      .catch((err: unknown) => {
        console.error("[script:perfect-wave] failed to run", err);
      });
  }
  // ?review exposes a small read-only state snapshot for scripted-drag review
  // captures; it never changes gameplay or rendering. In review mode the wave
  // clock follows the simulation clock instead of wall time so software-rendered
  // capture runs can fast-forward with ?steps=N (fixed 50 ms physics steps).
  const review = search.has("review");
  const reviewState: Record<string, unknown> = {};
  let reviewSteps = review ? Math.min(12, Math.max(1, Math.floor(Number(search.get("steps")) || 1))) : 1;
  if (review) {
    (globalThis as Record<string, unknown>).__inwave = reviewState;
    (globalThis as Record<string, unknown>).__inwaveSetSteps = (n: number) => {
      // 0 freezes gameplay/review time for deterministic still captures.
      reviewSteps = Math.min(12, Math.max(0, Math.floor(Number(n) || 0)));
    };
  }

  const canvasEl = document.querySelector<HTMLCanvasElement>("#scene");
  if (!canvasEl) throw new Error("Canvas #scene not found");
  const canvas: HTMLCanvasElement = canvasEl;

  // --- Pre-paint theme follows the scene palette -----------------------------
  // The head script in index.html paints a clock-matched gradient before any
  // JavaScript runs. Its buckets are only an approximation, so the real
  // palette is applied here - before the first frame - and the canvas then
  // dissolves over a background that is exactly the scene it will show.
  // Without this the entry is a hard cut from one palette to another, which
  // reads as a flash on a phone.
  function applySplashTheme(palette: Palette): void {
    const root = document.documentElement.style;
    root.setProperty("--iw-splash-top", displayHex(palette.skyTop));
    root.setProperty("--iw-splash-mid", displayHex(palette.skyHorizon));
    root.setProperty("--iw-splash-bot", displayHex(palette.seaShallow));
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", displayHex(palette.seaDeep));
  }
  applySplashTheme(
    paletteAt(new Date(), hourOverride, {
      nightLift: params.nightLift,
      sunsetWarmth: params.sunsetWarmth,
    }),
  );

  // Mobile browser niceties: no pinch-zoom / pull-to-refresh / page scroll
  // interference on the scene. Pointer Events plus touch-action: none already
  // cover the drag itself; these guards cover iOS Safari's gesture events and
  // document-level touch scrolling (controls keep working).
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
    document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
  }
  document.addEventListener(
    "touchmove",
    (e) => {
      if (!isControlTarget(e.target)) e.preventDefault();
    },
    { passive: false },
  );
  document.addEventListener("dblclick", (e) => e.preventDefault(), { passive: false });
  window.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey) e.preventDefault();
    },
    { passive: false },
  );
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  let fieldSeed = seed;
  let field = new WaveField(params, fieldSeed);
  // ?monkey=1: third-person monkey surfer prototype riding the same wave,
  // physics, input and state machine; the default first-person view is unchanged.
  const monkeyMode = search.has("monkey");
  const scene = createScene(canvas, params, { monkey: monkeyMode });
  const drag = new PointerDrag(canvas);
  let surfer = createSurfer();

  // --- ?tune script harness (lazy, only with ?tune) ---------------------------
  // Pressing "Run script" in the tune panel resets the sim to a clean start and
  // feeds scripted drag frames through the same stepSurfer() path as the pointer.
  // Tune params, the wave seed, the hour and the catch outcome stay live during
  // a run: params are the same live object, the field is rebuilt on a seed edit.
  let tunePanel: { setFps(fps: number): void; setFrameMs(ms: number): void } | undefined;
  let scriptApi: typeof import("./script-test.ts") | null = null;
  let scriptRunner: ScriptRunner | null = null;
  let scriptClock = review;
  let scriptOutcome: ScriptWaveConfig["outcome"] = "natural";

  function applyOutcomeOverride(mode: ScriptWaveConfig["outcome"]): void {
    if (mode === "natural") setOutcomeOverride(null);
    else setOutcomeOverride(() => mode);
  }

  const scriptHost = {
    getConfig(): ScriptWaveConfig {
      return {
        seed: fieldSeed,
        hour: hourOverride ?? new Date().getHours(),
        outcome: scriptOutcome,
      };
    },
    startScript(cfg: ScriptWaveConfig): ScriptRunner {
      if (!scriptApi) throw new Error("script harness module is not loaded");
      fieldSeed = cfg.seed.trim() || "inwave";
      if (Number.isFinite(cfg.hour)) hourOverride = cfg.hour;
      scriptOutcome = cfg.outcome;
      scriptClock = true;
      waveClock = 0;
      field = new WaveField(params, fieldSeed);
      surfer = createSurfer();
      applyOutcomeOverride(cfg.outcome);
      const runner = scriptApi.createScriptRunner(scriptApi.FULL_LOOP_SCRIPT);
      scriptRunner = runner;
      return runner;
    },
    setWaveConfig(partial: Partial<ScriptWaveConfig>): void {
      if (partial.seed !== undefined) {
        const nextSeed = partial.seed.trim() || "inwave";
        if (nextSeed !== fieldSeed) {
          fieldSeed = nextSeed;
          field = new WaveField(params, fieldSeed);
        }
      }
      if (partial.hour !== undefined && Number.isFinite(partial.hour)) hourOverride = partial.hour;
      if (partial.outcome !== undefined) {
        scriptOutcome = partial.outcome;
        if (scriptRunner && scriptRunner.running) applyOutcomeOverride(partial.outcome);
      }
    },
    stopScript(): void {
      scriptRunner?.abort();
      scriptRunner = null;
      applyOutcomeOverride("natural");
    },
  };

  if (search.has("tune")) {
    Promise.all([import("./tune.ts"), import("./script-test.ts")]).then(([{ mountTunePanel }, scriptModule]) => {
      scriptApi = scriptModule;
      tunePanel = mountTunePanel(
        params,
        (next) => {
          Object.assign(params, next);
          field.setParams(params);
        },
        scriptHost,
      );
    });
  }

  // --- First-minute, state-driven hints -------------------------------------
  // The hint is a quiet reflection of the surfer's physical state: it appears
  // only when the current state asks for a gesture, and dissolves as soon as
  // that state completes. No timers hanging over the player, no repeated nudges.
  const hintEl = document.querySelector<HTMLElement>("#hint");
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
  function readHintStorage(): string | null {
    try {
      return window.localStorage.getItem(HINT_KEY);
    } catch {
      return null;
    }
  }
  function writeHintStorage(value: string | null): void {
    if (value === null) return;
    try {
      window.localStorage.setItem(HINT_KEY, value);
    } catch {
      // Storage can be unavailable in private modes; the hints still end after
      // the first minute.
    }
  }
  let hintController: HintController = createHintController(readHintStorage());
  let renderedHint: HintStepId | null = null;
  let hintTimer = 0;
  let hintSwapTimer = 0;
  let hintQuickTimer = 0;

  function applyHintStep(step: HintStepId, quick: boolean): void {
    if (!hintEl) return;
    hintEl.hidden = false;
    hintEl.dataset.step = step;
    hintEl.textContent = HINT_STEPS[step];
    if (quick) hintEl.classList.add("is-swap");
    if (reducedMotion) {
      hintEl.classList.add("is-visible");
      return;
    }
    // Let the opacity-0 state settle before rising, so the fade always plays.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (renderedHint === step) hintEl.classList.add("is-visible");
    }));
    if (quick) {
      window.clearTimeout(hintQuickTimer);
      hintQuickTimer = window.setTimeout(() => hintEl.classList.remove("is-swap"), HINT_SWAP_FADE_MS + 60);
    }
  }

  function renderHintStep(step: HintStepId | null): void {
    if (!hintEl || step === renderedHint) return;
    const previous = renderedHint;
    renderedHint = step;
    window.clearTimeout(hintTimer);
    window.clearTimeout(hintSwapTimer);
    window.clearTimeout(hintQuickTimer);
    hintEl.classList.remove("is-swap");
    if (step === null) {
      hintEl.classList.remove("is-visible");
      hintTimer = window.setTimeout(() => {
        hintEl.hidden = true;
        hintEl.removeAttribute("data-step");
      }, hintRemovalDelay(reducedMotion));
      return;
    }
    if (previous !== null && !reducedMotion) {
      hintEl.classList.remove("is-visible");
      hintSwapTimer = window.setTimeout(() => applyHintStep(step, true), HINT_STEP_SWAP_MS);
    } else {
      applyHintStep(step, false);
    }
  }

  function syncHint(mode: SurferState, elapsedMs: number): void {
    const next = advanceHintController(hintController, mode, elapsedMs);
    hintController = next.controller;
    if (next.persist !== null) writeHintStorage(next.persist);
    renderHintStep(hintController.step);
  }

  // --- Procedural ocean sound (lazy, default off) ----------------------------
  // The pure sound-state module (labels, sea-state mapping) stays out of the
  // initial graph too: the toggle state is a single flag until the visitor
  // enables sound, and both audio.ts and sound.ts load together on that click.
  const soundButton = document.querySelector<HTMLButtonElement>("#sound-toggle");
  let soundState: SoundToggleState = { enabled: false };
  let oceanSound: OceanSound | null = null;
  let oceanSoundImport: Promise<OceanSound> | null = null;
  let seaSmooth: SeaState | null = null;
  let soundApi: typeof import("./sound.ts") | null = null;
  const soundLabel = (enabled: boolean): string => (enabled ? "Ocean sound on" : "Ocean sound off");

  function syncSoundButton(): void {
    if (!soundButton) return;
    const on = soundState.enabled;
    soundButton.dataset.sound = on ? "on" : "off";
    soundButton.setAttribute("aria-pressed", on ? "true" : "false");
    soundButton.setAttribute("aria-label", soundLabel(on));
    soundButton.title = soundLabel(on);
  }

  function loadOceanSound(): Promise<OceanSound> {
    if (!oceanSoundImport) {
      oceanSoundImport = Promise.all([import("./audio.ts"), import("./sound.ts")]).then(
        ([{ createOceanSound }, soundModule]) => {
          soundApi = soundModule;
          seaSmooth = soundModule.createSeaState();
          oceanSound = createOceanSound(params.soundVolume);
          return oceanSound;
        },
      );
    }
    return oceanSoundImport;
  }

  async function enableOceanSound(): Promise<void> {
    try {
      const controller = await loadOceanSound();
      controller.setVolume(params.soundVolume);
      if (soundState.enabled) await controller.enable();
    } catch {
      // No Web Audio: fail quietly and reflect the off state.
      soundState = { enabled: false };
      syncSoundButton();
    }
  }

  if (soundButton) {
    soundButton.addEventListener("pointerdown", (e) => e.stopPropagation());
    soundButton.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      soundState = { enabled: !soundState.enabled };
      syncSoundButton();
      if (soundState.enabled) {
        void enableOceanSound();
      } else {
        oceanSound?.disable();
      }
    });
  }
  syncSoundButton();

  // --- Adaptive quality governor ---------------------------------------------
  const governor = new QualityGovernor({ minScale: 0.55 });
  let qualityScale = governor.scale;
  let lastDpr = window.devicePixelRatio || 1;
  let resizeRaf = 0;

  function applyQuality(next: number | null): void {
    if (next === null) return;
    qualityScale = next;
    scene.setQualityScale(next);
  }

  // viewport/orientation: scene.update() already resizes the drawing buffer
  // whenever the CSS size changes; this catches devicePixelRatio changes
  // (browser zoom, moving between displays) which do not change CSS size, and
  // restarts the governor's timing window after a layout/resolution change.
  function onViewportChange(): void {
    if (resizeRaf !== 0) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      if (document.hidden) return;
      const dpr = window.devicePixelRatio || 1;
      if (Math.abs(dpr - lastDpr) > 1e-3) {
        lastDpr = dpr;
        scene.setQualityScale(qualityScale);
      }
      governor.resetWindow();
    });
  }
  window.addEventListener("resize", onViewportChange, { passive: true });
  window.addEventListener("orientationchange", onViewportChange, { passive: true });
  window.visualViewport?.addEventListener("resize", onViewportChange, { passive: true });

  const start = performance.now();
  const clock = new FrameClock(start);
  let last = start;
  let frames = 0;
  let waveClock = startOffset;
  let firstFrameMarked = false;
  let canvasRevealed = false;

  // --- Per-frame palette cache ------------------------------------------------
  // The palette follows the real clock, which moves over hours; recomputing it
  // every frame (a fresh Date + a fresh Palette object + the full curve) was
  // pure per-frame waste. Recompute at most every PALETTE_REFRESH_MS, and
  // immediately whenever a tune slider or an hour override changes, so the
  // rendered palette is identical to before while the per-frame cost drops.
  const PALETTE_REFRESH_MS = 10000;
  let cachedPalette: Palette | null = null;
  let cachedPaletteAtNow = -Infinity;
  let cachedNightLift = Number.NaN;
  let cachedSunsetWarmth = Number.NaN;
  let cachedHourOverride: number | undefined = undefined;
  function paletteForFrame(now: number): Palette {
    if (
      cachedPalette !== null &&
      now - cachedPaletteAtNow < PALETTE_REFRESH_MS &&
      params.nightLift === cachedNightLift &&
      params.sunsetWarmth === cachedSunsetWarmth &&
      hourOverride === cachedHourOverride
    ) {
      return cachedPalette;
    }
    cachedPalette = paletteAt(new Date(), hourOverride, {
      nightLift: params.nightLift,
      sunsetWarmth: params.sunsetWarmth,
    });
    cachedPaletteAtNow = now;
    cachedNightLift = params.nightLift;
    cachedSunsetWarmth = params.sunsetWarmth;
    cachedHourOverride = hourOverride;
    return cachedPalette;
  }

  // --- Visibility pause / resume ---------------------------------------------
  // rAF stops while hidden; when the page returns, the FrameClock drops the
  // hidden gap (no wave-clock jump, no gameplay step), the governor forgets
  // its stale frame window, and the ocean sound fades back in if it was on.
  let resumePending = false;
  document.addEventListener("visibilitychange", () => {
    resumePending = true;
    if (document.hidden) {
      if (soundState.enabled) oceanSound?.disable();
      return;
    }
    clock.resume(performance.now());
    governor.resetWindow();
    if (soundState.enabled) void enableOceanSound();
  });

  function frame(now: number): void {
    if (document.hidden) {
      // Some browsers still deliver a throttled rAF in background tabs; skip
      // simulation and rendering entirely and re-anchor on return.
      clock.resume(now);
      last = now;
      frames = 0;
      requestAnimationFrame(frame);
      return;
    }
    if (resumePending) {
      resumePending = false;
      clock.resume(now);
      governor.resetWindow();
      last = now;
      frames = 0;
    }

    const tick = clock.tick(now);
    const dtReal = tick.dtReal;
    const elapsed = tick.waveTime;
    if (tick.stalled) {
      // Frozen without a visibility event (OS suspend, dead tab): drop the
      // gap and resume from the exact same moment.
      governor.resetWindow();
      last = now;
      frames = 0;
    }

    const t = still ? startOffset : review || scriptClock ? waveClock : elapsed + startOffset;
    const waveFade = waveFadeAt(elapsed, { still, review, scriptClock });
    // Read-only capture hook for every mode (?still / ?review / normal play);
    // __inwave* survives production minification via RESERVE_PROPS.
    (globalThis as Record<string, unknown>)["__inwaveWaveFade"] = waveFade;
    if (review) reviewState.waveFade = waveFade;
    const palette = paletteForFrame(now);
    const realInput = drag.sample();

    let simT = t;
    if (dtReal > 0) {
      const substeps = review ? reviewSteps : 1;
      for (let i = 0; i < substeps; i++) {
        const activeRunner = scriptRunner && scriptRunner.running ? scriptRunner : null;
        const inputFrame = activeRunner ? activeRunner.input() : realInput;
        if (review || scriptClock) waveClock += dtReal;
        const stepT = review || scriptClock ? waveClock : t;
        simT = stepT;
        surfer = stepSurfer(surfer, inputFrame, dtReal, stepT, field, params).state;
        syncHint(surfer.mode, elapsed * 1000);
        if (activeRunner) {
          activeRunner.observe(surfer, dtReal, waveClock, params, field);
          if (!activeRunner.running) {
            scriptRunner = null;
            applyOutcomeOverride("natural");
          }
        }
      }
      const loco = surfer.locomotion;
      const pose = surfer.pose;
      scene.setMovementState({
        mode: surfer.mode,
        speed: loco.speed,
        acceleration: loco.acceleration,
        turnRate: loco.yawRate,
        effort: loco.effort,
        popUp: pose.popUp,
        // Arm stroke cadence command per side (the input cadence; never
        // board-derived). The scene's per-arm state alternates them; a
        // one-sided value would stroke only that arm (src/arm-stroke.ts).
        armRates: { left: loco.armRate, right: loco.armRate },
      });
      scene.setSurferState({
        x: loco.x,
        z: loco.z,
        yaw: loco.yaw,
        speed: loco.speed,
        lean: pose.lean,
        weightShift: pose.weightShift,
        gazeYaw: pose.gazeYaw,
        gazePitch: pose.gazePitch,
        bodyYaw: pose.bodyYaw,
        popUp: pose.popUp,
        roll: pose.roll,
        sit: pose.sit,
        kick: pose.kick,
        pivot: pose.pivot,
        mode: surfer.mode,
        rideWaveId: surfer.rideWave?.id ?? "",
        rideZone: surfer.riding?.zone ?? "pocket",
        peelOffset: surfer.riding?.peelOffset ?? 0,
        peelOffsetNorm: surfer.riding?.peelOffsetNorm ?? 0,
        peelProgress: surfer.riding?.peelProgress ?? 0,
        faceHeightM: surfer.riding?.faceHeightM ?? 0,
        rideKickOut: surfer.riding?.kickOut !== null && surfer.riding?.kickOut !== undefined,
        zoneGrip: surfer.riding?.zoneGrip ?? 0,
        zoneScore: surfer.riding?.zoneScore ?? 0,
        glanceYaw: pose.glanceYaw,
        waveArm: pose.waveArm,
        waveArmSide: pose.waveArmSide,
        wavePhase: pose.wavePhase,
      });

      // Sound follows the sea state calmly; only smoothed while enabled.
      if (soundState.enabled && soundApi && seaSmooth && oceanSound) {
        const target = soundApi.seaStateTarget(field.activeWavesAt(simT), loco.x, loco.z, simT);
        seaSmooth = soundApi.stepSeaState(seaSmooth, target, dtReal);
        oceanSound.setVolume(params.soundVolume);
        oceanSound.update(seaSmooth, dtReal);
      }

      if (review) {
        reviewState.t = simT;
        reviewState.simT = surfer.elapsed;
        reviewState.mode = surfer.mode;
        reviewState.x = loco.x;
        reviewState.z = loco.z;
        reviewState.yaw = loco.yaw;
        reviewState.speed = loco.speed;
        reviewState.popUp = pose.popUp;
        reviewState.gazeYaw = pose.gazeYaw;
        reviewState.gazePitch = pose.gazePitch;
        reviewState.lean = pose.lean;
        reviewState.weightShift = pose.weightShift;
        reviewState.line = surfer.riding?.line ?? "";
        reviewState.trim = surfer.riding?.trim ?? 0;
        reviewState.zone = surfer.riding?.zone ?? "";
        reviewState.peelOffset = surfer.riding?.peelOffset ?? 0;
        reviewState.peelOffsetNorm = surfer.riding?.peelOffsetNorm ?? 0;
        reviewState.peelProgress = surfer.riding?.peelProgress ?? 0;
        reviewState.faceHeightM = surfer.riding?.faceHeightM ?? 0;
        reviewState.zoneGrip = surfer.riding?.zoneGrip ?? 0;
        reviewState.zoneScore = surfer.riding?.zoneScore ?? 0;
        reviewState.zoneBlend = surfer.riding?.zoneBlend ?? null;
        reviewState.bindingActive = surfer.riding?.bindingActive ?? false;
        reviewState.bindingGate = surfer.riding?.bindingGate ?? 0;
        reviewState.encounter = surfer.encounter?.kind ?? "";
        reviewState.outcome = surfer.outcome ?? "";
        reviewState.outcomeTime = surfer.outcomeTime;
        reviewState.weakGlide = surfer.weakGlide;
        reviewState.slipTime = surfer.slipTime;
        reviewState.roll = pose.roll;
        reviewState.sit = pose.sit;
        reviewState.kick = pose.kick;
        reviewState.pivot = pose.pivot;
        reviewState.holdTime = surfer.holdTime;
        reviewState.chaseAngle = surfer.chaseAngle;
        reviewState.turnBack = surfer.turnBack;
        reviewState.strokePhase = scene.getStrokePhase();
        reviewState.hint = hintController.done ? "done" : hintController.step ?? "hidden";
        reviewState.sound = soundState.enabled;
        reviewState.quality = qualityScale;
      }
    }

    // Review fast-forward also advances the visual animation clock by the same
    // simulated time so poses stay in sync with locomotion.
    scene.update(
      still ? startOffset : review || scriptClock ? waveClock : t,
      palette,
      field,
      params,
      waveFade,
      false,
      review ? dtReal * reviewSteps : dtReal,
    );
    // Entry reveal: the canvas only becomes visible once a frame has really
    // been drawn. Before that the clock-matched splash gradient stands in for
    // the scene, so the WebGL surface dissolves in instead of popping over it.
    if (!canvasRevealed && scene.hasRenderedFrame()) {
      canvasRevealed = true;
      canvas.classList.add("is-ready");
    }
    if (!firstFrameMarked) {
      firstFrameMarked = true;
      mark("inwave:first-frame");
    }

    frames++;
    const windowSeconds = (now - last) / 1000;
    if (windowSeconds >= 0.5) {
      const fps = frames / windowSeconds;
      tunePanel?.setFps(fps);
      frames = 0;
      last = now;
    }
    if (!tick.stalled && tick.rawMs > 0) {
      applyQuality(governor.sample(tick.rawMs));
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

// Tests import the pure classes above; only a real browser boots the game.
if (typeof document !== "undefined" && typeof location !== "undefined") {
  boot();
}
