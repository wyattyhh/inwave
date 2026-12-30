import { DEFAULT_PARAMS, paletteAt, WaveField } from "./wave.ts";
import type { Params } from "./wave.ts";
import { createScene } from "./scene.ts";
import { PointerDrag } from "./input.ts";
import { createSurfer, stepSurfer } from "./surfer.ts";

const search = new URLSearchParams(location.search);
const params: Params = { ...DEFAULT_PARAMS };

for (const key of Object.keys(DEFAULT_PARAMS) as (keyof Params)[]) {
  const raw = search.get(key);
  if (raw === null || raw.trim() === "") continue;
  const value = Number(raw);
  if (Number.isFinite(value) && typeof DEFAULT_PARAMS[key] === "number") {
    (params as unknown as Record<string, number>)[key] = value;
  }
}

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
    reviewSteps = Math.min(12, Math.max(1, Math.floor(Number(n) || 1)));
  };
}

const canvas = document.querySelector<HTMLCanvasElement>("#scene");
if (!canvas) throw new Error("Canvas #scene not found");

const field = new WaveField(params, seed);
const scene = createScene(canvas, params);
const drag = new PointerDrag(canvas);
let surfer = createSurfer();
let lastFrameNow = performance.now();

let tunePanel: { setFps(fps: number): void } | undefined;
if (search.has("tune")) {
  import("./tune.ts").then(({ mountTunePanel }) => {
    tunePanel = mountTunePanel(params, () => {
      field.setParams(params);
    });
  });
}

const start = performance.now();
let last = start;
let frames = 0;
let waveClock = startOffset;

function frame(now: number) {
  const elapsed = (now - start) / 1000;
  const t = still ? startOffset : review ? waveClock : elapsed + startOffset;
  const waveFade = still ? 1 : Math.min(1, Math.max(0, (elapsed - 0.4) / 4));
  const palette = paletteAt(new Date(), hourOverride);

  // Gameplay runs on real time even under ?still so the frozen review hook
  // can capture paddle / turn / takeoff poses against the same wave picture.
  const dtReal = Math.min(0.05, Math.max(0, (now - lastFrameNow) / 1000));
  lastFrameNow = now;
  const inputFrame = drag.sample();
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
      mode: surfer.mode,
    });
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
      reviewState.strokes = surfer.paddleBack?.strokesDone ?? 0;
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
    tunePanel?.setFps(frames / windowSeconds);
    frames = 0;
    last = now;
  }

  requestAnimationFrame(frame);
}

requestAnimationFrame(frame);
