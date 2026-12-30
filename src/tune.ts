import type { Params } from "./wave.ts";

type SliderKey =
  | "goodWaveShare"
  | "heightMin"
  | "heightMax"
  | "periodMin"
  | "periodMax"
  | "waveGapMin"
  | "waveGapMax"
  | "lullMin"
  | "lullMax"
  | "peakJitter"
  | "glitterStrength"
  | "seaHeave";

const SLIDERS: ReadonlyArray<{
  key: SliderKey;
  label: string;
  min: number;
  max: number;
  step: number;
}> = [
  { key: "goodWaveShare", label: "Good waves", min: 0, max: 1, step: 0.01 },
  { key: "heightMin", label: "Height min", min: 0.2, max: 3, step: 0.05 },
  { key: "heightMax", label: "Height max", min: 0.2, max: 4, step: 0.05 },
  { key: "periodMin", label: "Period min", min: 4, max: 20, step: 0.5 },
  { key: "periodMax", label: "Period max", min: 4, max: 24, step: 0.5 },
  { key: "waveGapMin", label: "Wave gap min", min: 2, max: 30, step: 0.5 },
  { key: "waveGapMax", label: "Wave gap max", min: 2, max: 40, step: 0.5 },
  { key: "lullMin", label: "Lull min", min: 5, max: 90, step: 1 },
  { key: "lullMax", label: "Lull max", min: 5, max: 120, step: 1 },
  { key: "peakJitter", label: "Peak jitter", min: 0, max: 60, step: 1 },
  { key: "glitterStrength", label: "Glitter", min: 0, max: 3, step: 0.05 },
  { key: "seaHeave", label: "Sea heave", min: 0, max: 3, step: 0.05 },
];

export function mountTunePanel(
  params: Params,
  onChange: (p: Params) => void,
): { setFps(fps: number): void } {
  const current: Params = { ...params };

  const panel = document.createElement("div");
  Object.assign(panel.style, {
    position: "fixed",
    top: "12px",
    right: "12px",
    zIndex: "1000",
    width: "268px",
    maxHeight: "calc(100vh - 24px)",
    overflowY: "auto",
    boxSizing: "border-box",
    padding: "10px 12px",
    borderRadius: "8px",
    background: "rgba(6, 42, 58, 0.82)",
    color: "#eef4f2",
    font: "12px/1.35 system-ui, sans-serif",
    userSelect: "none",
  } as Partial<CSSStyleDeclaration>);

  const header = document.createElement("div");
  Object.assign(header.style, {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: "8px",
  } as Partial<CSSStyleDeclaration>);

  const title = document.createElement("strong");
  title.textContent = "Wave tune";

  const fps = document.createElement("span");
  fps.textContent = "-- fps";

  header.append(title, fps);
  panel.append(header);

  for (const spec of SLIDERS) {
    const row = document.createElement("label");
    Object.assign(row.style, {
      display: "block",
      marginBottom: "7px",
    } as Partial<CSSStyleDeclaration>);

    const top = document.createElement("div");
    Object.assign(top.style, {
      display: "flex",
      justifyContent: "space-between",
      marginBottom: "2px",
    } as Partial<CSSStyleDeclaration>);

    const name = document.createElement("span");
    name.textContent = spec.label;
    const value = document.createElement("span");
    value.textContent = String(current[spec.key]);
    top.append(name, value);

    const input = document.createElement("input");
    input.type = "range";
    input.min = String(spec.min);
    input.max = String(spec.max);
    input.step = String(spec.step);
    input.value = String(current[spec.key]);
    input.style.width = "100%";

    input.addEventListener("input", () => {
      current[spec.key] = Number(input.value);
      value.textContent = input.value;
      onChange({ ...current });
    });

    row.append(top, input);
    panel.append(row);
  }

  const copy = document.createElement("button");
  copy.type = "button";
  copy.textContent = "Copy parameters";
  Object.assign(copy.style, {
    width: "100%",
    marginTop: "4px",
    padding: "6px 8px",
    border: "1px solid rgba(238, 244, 242, 0.4)",
    borderRadius: "5px",
    background: "rgba(14, 122, 138, 0.55)",
    color: "#eef4f2",
    font: "inherit",
    cursor: "pointer",
  } as Partial<CSSStyleDeclaration>);

  copy.addEventListener("click", () => {
    const text = JSON.stringify(current, null, 2);
    const done = () => {
      copy.textContent = "Copied";
      setTimeout(() => {
        copy.textContent = "Copy parameters";
      }, 1200);
    };

    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  });

  panel.append(copy);
  document.body.append(panel);

  return {
    setFps(value: number): void {
      fps.textContent = `${Math.round(value)} fps`;
    },
  };
}

function fallbackCopy(text: string, done: () => void): void {
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  try {
    document.execCommand("copy");
    done();
  } catch {
    // Clipboard access is unavailable; leave the current button label unchanged.
  }
  area.remove();
}
