// ?tune panel: live parameter sliders + FPS. Dynamically imported,
// so normal visitors never download it.

import type { Params } from "./params.ts";

const SLIDERS: { key: keyof Params; label: string; min: number; max: number; step: number }[] = [
  { key: "goodWaveShare", label: "Good wave share", min: 0, max: 1, step: 0.01 },
  { key: "heightMin", label: "Height min (m)", min: 0.2, max: 2, step: 0.05 },
  { key: "heightMax", label: "Height max (m)", min: 0.5, max: 3, step: 0.05 },
  { key: "periodMin", label: "Period min (s)", min: 5, max: 16, step: 0.5 },
  { key: "periodMax", label: "Period max (s)", min: 6, max: 20, step: 0.5 },
  { key: "waveGapMin", label: "Wave gap min (s)", min: 3, max: 20, step: 0.5 },
  { key: "waveGapMax", label: "Wave gap max (s)", min: 4, max: 25, step: 0.5 },
  { key: "lullMin", label: "Lull min (s)", min: 5, max: 60, step: 1 },
  { key: "lullMax", label: "Lull max (s)", min: 10, max: 90, step: 1 },
  { key: "peakJitter", label: "Peak jitter (m)", min: 0, max: 60, step: 1 },
  { key: "glitterStrength", label: "Glitter", min: 0, max: 2, step: 0.05 },
  { key: "seaHeave", label: "Sea heave", min: 0, max: 2, step: 0.05 },
];

export function mountTunePanel(params: Params, onChange: (p: Params) => void): { setFps(fps: number): void } {
  const panel = document.createElement("div");
  panel.style.cssText =
    "position:fixed;top:12px;right:12px;z-index:10;background:rgba(6,42,58,.88);color:#eaf6f8;" +
    "font:12px/1.5 -apple-system,sans-serif;padding:12px 14px;border-radius:12px;width:230px;" +
    "max-height:calc(100vh - 24px);overflow:auto;backdrop-filter:blur(6px)";
  const title = document.createElement("div");
  title.textContent = "inwave tune";
  title.style.cssText = "font-size:13px;letter-spacing:.15em;margin-bottom:6px";
  panel.append(title);
  const fpsEl = document.createElement("div");
  fpsEl.textContent = "fps —";
  fpsEl.style.cssText = "opacity:.7;margin-bottom:8px";
  panel.append(fpsEl);

  for (const s of SLIDERS) {
    const row = document.createElement("label");
    row.style.cssText = "display:block;margin:7px 0";
    const head = document.createElement("span");
    head.style.cssText = "display:flex;justify-content:space-between";
    const name = document.createElement("span");
    name.textContent = s.label;
    const value = document.createElement("span");
    value.textContent = String(params[s.key]);
    head.append(name, value);
    const input = document.createElement("input");
    input.type = "range";
    input.min = String(s.min);
    input.max = String(s.max);
    input.step = String(s.step);
    input.value = String(params[s.key]);
    input.style.cssText = "width:100%";
    input.addEventListener("input", () => {
      params[s.key] = Number(input.value);
      value.textContent = input.value;
      onChange(params);
    });
    row.append(head, input);
    panel.append(row);
  }

  const copy = document.createElement("button");
  copy.textContent = "Copy parameters";
  copy.style.cssText =
    "margin-top:10px;width:100%;padding:7px;border:1px solid rgba(234,246,248,.4);" +
    "background:transparent;color:inherit;border-radius:8px;cursor:pointer";
  copy.addEventListener("click", () => {
    void navigator.clipboard?.writeText(JSON.stringify(params, null, 2));
    copy.textContent = "Copied";
    setTimeout(() => (copy.textContent = "Copy parameters"), 1200);
  });
  panel.append(copy);
  document.body.append(panel);

  return {
    setFps(fps: number) {
      fpsEl.textContent = `fps ${fps.toFixed(0)}`;
    },
  };
}
