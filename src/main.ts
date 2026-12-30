// inwave boot: calm sea and prone surfer first frame, wave system
// fades in after. No menu, no start button — opening the page means
// already being in the sea (constitution, principle 1 and 6).
//
// Review hooks: ?seed=<string> deterministic waves, ?time=<hour>
// fixed time of day, ?t=<seconds> start-time offset, ?tune panel.

import { paramsFromSearch } from "./params.ts";
import { paletteAt } from "./time-color.ts";
import { WaveField } from "./wave-field.ts";
import { createScene } from "./render/scene.ts";
import { createForeground } from "./foreground.ts";

const query = new URLSearchParams(window.location.search);
const params = paramsFromSearch(window.location.search);
const seed = query.get("seed") ?? "inwave";
const timeOverride = query.has("time") ? Number(query.get("time")) : undefined;
const tOffset = query.has("t") ? Number(query.get("t")) : 0;

const sceneCanvas = document.querySelector<HTMLCanvasElement>("#scene");
const fgCanvas = document.querySelector<HTMLCanvasElement>("#foreground");
if (!sceneCanvas || !fgCanvas) throw new Error("missing canvases");

const scene = createScene(sceneCanvas, params);
const foreground = createForeground(fgCanvas);
const field = new WaveField(params, seed);

let tuneFps: ((fps: number) => void) | undefined;
if (query.has("tune")) {
  void import("./tune.ts").then(({ mountTunePanel }) => {
    const panel = mountTunePanel(params, (p) => field.setParams(p));
    tuneFps = panel.setFps;
  });
}

const start = performance.now();
let frames = 0;
let fpsWindowStart = start;

function frame(now: number): void {
  const elapsed = (now - start) / 1000;
  const t = elapsed + tOffset;
  // Progressive boot: calm first, waves fade in over ~4s.
  const waveFade = Math.min(1, Math.max(0, (elapsed - 0.4) / 4));
  const palette = paletteAt(new Date(), timeOverride);
  scene.update(t, palette, field, params, waveFade);
  foreground.draw(t, scene.bobAt(t, params), t * 1.1);

  frames++;
  if (now - fpsWindowStart >= 500) {
    tuneFps?.((frames * 1000) / (now - fpsWindowStart));
    frames = 0;
    fpsWindowStart = now;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
