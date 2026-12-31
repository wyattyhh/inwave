import { DEFAULT_PARAMS, WaveField } from "./wave.ts";
import { paramsFromSearch } from "./params.ts";
import type { Params } from "./wave.ts";
import { paletteAt } from "./time-color.ts";
import { createScene } from "./scene.ts";
import { PointerDrag } from "./input.ts";
import { createSurfer, stepSurfer } from "./surfer.ts";
import {
  HINT_KEY,
  createHintState,
  hintOnFadeDone,
  hintOnFirstPaddle,
  isFirstPaddleGesture,
  type HintState,
} from "./hint.ts";
import {
  createSeaState,
  createSoundToggle,
  seaStateTarget,
  soundToggleLabel,
  stepSeaState,
  toggleSound,
  type SeaState,
  type SoundToggleState,
} from "./sound.ts";
import type { OceanSound } from "./audio.ts";

const search = new URLSearchParams(location.search);
const params: Params = paramsFromSearch(location.search);
void DEFAULT_PARAMS;

const seed = search.get("seed") ?? "inwave";
const timeRaw = search.get("time");
const timeValue = timeRaw === null ? NaN : Number(timeRaw);
const hourOverride = Number.isFinite(timeValue) ? timeValue : undefined;
const tRaw = search.get("t");
const tValue = tRaw === null ? NaN : Number(tRaw);
const startOffset = Number.isFinite(tValue) ? tValue : 0;
// ?still freezes time at ?t= for deterministic review screenshots.
const still = search.has("still");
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

const canvas = document.querySelector<HTMLCanvasElement>("#scene");
if (!canvas) throw new Error("Canvas #scene not found");

// Mobile browser niceties: no pinch-zoom / scroll interference on the scene.
// Pointer Events plus touch-action: none already cover the drag itself.
document.addEventListener("gesturestart", (e) => e.preventDefault(), { passive: false });
canvas.addEventListener("touchmove", (e) => e.preventDefault(), { passive: false });
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

const field = new WaveField(params, seed);
// ?monkey=1: third-person monkey surfer prototype riding the same wave,
// physics, input and state machine; the default first-person view is unchanged.
const monkeyMode = search.has("monkey");
const scene = createScene(canvas, params, { monkey: monkeyMode });
const drag = new PointerDrag(canvas);
let surfer = createSurfer();
let lastFrameNow = performance.now();

let tunePanel: { setFps(fps: number): void; setFrameMs(ms: number): void } | undefined;
if (search.has("tune")) {
  import("./tune.ts").then(({ mountTunePanel }) => {
    tunePanel = mountTunePanel(params, (next) => {
      Object.assign(params, next);
      field.setParams(params);
    });
  });
}

// --- First-visit hint ------------------------------------------------------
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
    // Storage can be unavailable in private modes; the hint still works once.
  }
}
let hintState: HintState = createHintState(readHintStorage());
if (hintState.shouldPersist) writeHintStorage(hintState.persisted);
if (hintState.phase === "visible" && hintEl) {
  const show = (): void => hintEl.classList.add("is-visible");
  if (reducedMotion) show();
  else requestAnimationFrame(() => requestAnimationFrame(show));
}
function dismissHint(): void {
  hintState = hintOnFirstPaddle(hintState);
  if (hintState.shouldPersist) writeHintStorage(hintState.persisted);
  if (!hintEl) return;
  hintEl.classList.remove("is-visible");
  window.setTimeout(() => {
    hintState = hintOnFadeDone(hintState);
    hintEl.remove();
  }, reducedMotion ? 30 : 1650);
}

// --- Procedural ocean sound (lazy, default off) ----------------------------
const soundButton = document.querySelector<HTMLButtonElement>("#sound-toggle");
let soundState: SoundToggleState = createSoundToggle();
let oceanSound: OceanSound | null = null;
let oceanSoundImport: Promise<OceanSound> | null = null;
let seaSmooth: SeaState = createSeaState();

function syncSoundButton(): void {
  if (!soundButton) return;
  const on = soundState.enabled;
  soundButton.dataset.sound = on ? "on" : "off";
  soundButton.setAttribute("aria-pressed", on ? "true" : "false");
  soundButton.setAttribute("aria-label", soundToggleLabel(on));
  soundButton.title = soundToggleLabel(on);
}

function loadOceanSound(): Promise<OceanSound> {
  if (!oceanSoundImport) {
    oceanSoundImport = import("./audio.ts").then(({ createOceanSound }) => {
      oceanSound = createOceanSound(params.soundVolume);
      return oceanSound;
    });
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
    soundState = createSoundToggle(false);
    syncSoundButton();
  }
}

if (soundButton) {
  soundButton.addEventListener("pointerdown", (e) => e.stopPropagation());
  soundButton.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    soundState = toggleSound(soundState);
    syncSoundButton();
    if (soundState.enabled) {
      void enableOceanSound();
    } else {
      oceanSound?.disable();
    }
  });
}
syncSoundButton();

const start = performance.now();
let last = start;
let frames = 0;
let frameMsAvg = 16.7;
let waveClock = startOffset;

// --- Performance governor --------------------------------------------------
// Mid-device budget: 60fps. If average frame time stays above ~19ms, lower
// the render pixel ratio in small steps (down to 55%); if frames are fast,
// recover gradually. Pure, conservative, and it never changes gameplay.
let qualityScale = 1;
let slowTime = 0;
let fastTime = 0;
const perf = { minScale: 0.55, targetMs: 16.7, degradeMs: 19.5, recoverMs: 14.5 };

function governPerformance(ms: number, dt: number): void {
  if (dt <= 0) return;
  frameMsAvg += (ms - frameMsAvg) * (1 - Math.exp(-dt / 1.2));
  if (ms > perf.degradeMs) {
    slowTime += dt;
    fastTime = 0;
  } else if (ms < perf.recoverMs) {
    fastTime += dt;
    slowTime = 0;
  } else {
    slowTime = 0;
    fastTime = 0;
  }
  if (slowTime > 0.8 && qualityScale > perf.minScale) {
    qualityScale = Math.max(perf.minScale, qualityScale - 0.12);
    scene.setQualityScale(qualityScale);
    slowTime = 0;
  } else if (fastTime > 4 && qualityScale < 1) {
    qualityScale = Math.min(1, qualityScale + 0.08);
    scene.setQualityScale(qualityScale);
    fastTime = 0;
  }
}

function frame(now: number) {
  const elapsed = (now - start) / 1000;
  const t = still ? startOffset : review ? waveClock : elapsed + startOffset;
  const waveFade = still ? 1 : Math.min(1, Math.max(0, (elapsed - 0.4) / 4));
  const palette = paletteAt(new Date(), hourOverride, {
    nightLift: params.nightLift,
    sunsetWarmth: params.sunsetWarmth,
  });

  // Gameplay runs on real time even under ?still so the frozen review hook
  // can capture paddle / turn / takeoff poses against the same wave picture.
  const dtReal = Math.min(0.05, Math.max(0, (now - lastFrameNow) / 1000));
  const frameMs = Math.max(0, now - lastFrameNow);
  lastFrameNow = now;
  const inputFrame = drag.sample();

  if (hintState.phase === "visible" && isFirstPaddleGesture(inputFrame.active, inputFrame.action, inputFrame.distance)) {
    dismissHint();
  }

  if (dtReal > 0) {
    if (review) {
      for (let i = 0; i < reviewSteps; i++) {
        waveClock += dtReal;
        surfer = stepSurfer(surfer, inputFrame, dtReal, waveClock, field, params).state;
      }
    } else {
      surfer = stepSurfer(surfer, inputFrame, dtReal, t, field, params).state;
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
    });

    // Sound follows the sea state calmly; only smoothed while enabled.
    if (soundState.enabled) {
      const target = seaStateTarget(field.activeWavesAt(t), loco.x, loco.z, t);
      seaSmooth = stepSeaState(seaSmooth, target, dtReal);
      if (oceanSound) {
        oceanSound.setVolume(params.soundVolume);
        oceanSound.update(seaSmooth, dtReal);
      }
    }

    if (review) {
      reviewState.t = t;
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
      reviewState.hint = hintState.phase;
      reviewState.sound = soundState.enabled;
    }
  }

  // Review fast-forward also advances the visual animation clock by the same
  // simulated time so poses stay in sync with locomotion.
  scene.update(
    still ? startOffset : review ? waveClock : t,
    palette,
    field,
    params,
    waveFade,
    false,
    review ? dtReal * reviewSteps : dtReal,
  );

  frames++;
  const windowSeconds = (now - last) / 1000;
  if (windowSeconds >= 0.5) {
    const fps = frames / windowSeconds;
    tunePanel?.setFps(fps);
    frames = 0;
    last = now;
  }
  governPerformance(frameMs, dtReal);

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
