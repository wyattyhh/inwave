import { DEFAULT_PARAMS, paletteAt, WaveField } from "./wave.ts";
import type { Params } from "./wave.ts";
import { createScene } from "./scene.ts";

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

const canvas = document.querySelector<HTMLCanvasElement>("#scene");
if (!canvas) throw new Error("Canvas #scene not found");

const field = new WaveField(params, seed);
const scene = createScene(canvas, params);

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

function frame(now: number) {
  const elapsed = (now - start) / 1000;
  const t = still ? startOffset : elapsed + startOffset;
  const waveFade = still ? 1 : Math.min(1, Math.max(0, (elapsed - 0.4) / 4));
  const palette = paletteAt(new Date(), hourOverride);

  scene.update(t, palette, field, params, waveFade);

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
