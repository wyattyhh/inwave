// ?tune panel: every tunable parameter in params.ts, live-editable.
// Loaded only via dynamic import when the URL has ?tune, so normal visitors
// never download this code. Copy-parameters writes a JSON blob for freezing
// tuned values back into params.ts.

import { DEFAULT_PARAMS, type Params } from "./params.ts";

export interface TuneControl {
  key: keyof Params;
  label: string;
  group: string;
  min: number;
  max: number;
  step: number;
  kind?: "range" | "select";
  options?: ReadonlyArray<{ value: number; label: string }>;
}

export const TUNE_GROUPS = [
  "Set rhythm",
  "Wave generation",
  "Scene",
  "Feel",
  "Chase & glance",
  "Landmarks",
  "Sound & atmosphere",
] as const;

export const TUNE_CONTROLS: readonly TuneControl[] = [
  // Set rhythm
  { key: "wavesPerSetMin", label: "Waves per set min", group: "Set rhythm", min: 1, max: 8, step: 1 },
  { key: "wavesPerSetMax", label: "Waves per set max", group: "Set rhythm", min: 1, max: 8, step: 1 },
  { key: "waveGapMin", label: "Wave gap min (s)", group: "Set rhythm", min: 1, max: 30, step: 0.5 },
  { key: "waveGapMax", label: "Wave gap max (s)", group: "Set rhythm", min: 1, max: 40, step: 0.5 },
  { key: "lullMin", label: "Lull min (s)", group: "Set rhythm", min: 5, max: 90, step: 1 },
  { key: "lullMax", label: "Lull max (s)", group: "Set rhythm", min: 5, max: 120, step: 1 },
  { key: "goodWaveShare", label: "Good waves", group: "Set rhythm", min: 0, max: 1, step: 0.01 },
  // Wave generation
  { key: "peelAngleMin", label: "Peel angle min (deg)", group: "Wave generation", min: 0, max: 70, step: 1 },
  { key: "peelAngleMax", label: "Peel angle max (deg)", group: "Wave generation", min: 0, max: 75, step: 1 },
  { key: "peelSpeedMin", label: "Peel speed min (m/s)", group: "Wave generation", min: 0.2, max: 5, step: 0.1 },
  { key: "peelSpeedMax", label: "Peel speed max (m/s)", group: "Wave generation", min: 0.2, max: 5, step: 0.1 },
  { key: "heightMin", label: "Height min (m)", group: "Wave generation", min: 0.2, max: 3, step: 0.05 },
  { key: "heightMax", label: "Height max (m)", group: "Wave generation", min: 0.2, max: 4, step: 0.05 },
  { key: "steepnessMin", label: "Steepness min", group: "Wave generation", min: 0, max: 1, step: 0.05 },
  { key: "steepnessMax", label: "Steepness max", group: "Wave generation", min: 0, max: 1, step: 0.05 },
  { key: "shoulderLengthMin", label: "Shoulder min (m)", group: "Wave generation", min: 5, max: 80, step: 1 },
  { key: "shoulderLengthMax", label: "Shoulder max (m)", group: "Wave generation", min: 5, max: 80, step: 1 },
  { key: "consistencyMin", label: "Consistency min", group: "Wave generation", min: 0, max: 1, step: 0.05 },
  { key: "consistencyMax", label: "Consistency max", group: "Wave generation", min: 0, max: 1, step: 0.05 },
  { key: "periodMin", label: "Period min (s)", group: "Wave generation", min: 4, max: 20, step: 0.5 },
  { key: "periodMax", label: "Period max (s)", group: "Wave generation", min: 4, max: 24, step: 0.5 },
  { key: "peakJitter", label: "Peak jitter (m)", group: "Wave generation", min: 0, max: 60, step: 1 },
  {
    key: "peelDir",
    label: "Peel direction",
    group: "Wave generation",
    min: -1,
    max: 1,
    step: 2,
    kind: "select",
    options: [
      { value: -1, label: "Right-hander" },
      { value: 1, label: "Left-hander (hook)" },
    ],
  },
  // Scene
  { key: "dprCap", label: "DPR cap", group: "Scene", min: 1, max: 3, step: 0.05 },
  { key: "glitterStrength", label: "Glitter", group: "Scene", min: 0, max: 3, step: 0.05 },
  { key: "seaHeave", label: "Sea heave", group: "Scene", min: 0, max: 3, step: 0.05 },
  // Feel
  { key: "paddleSpeed", label: "Paddle speed (m/s)", group: "Feel", min: 0.4, max: 3.5, step: 0.05 },
  { key: "turnRate", label: "Turn rate (rad/s)", group: "Feel", min: 0.4, max: 3.5, step: 0.05 },
  { key: "catchGenerosity", label: "Catch generosity", group: "Feel", min: 0.5, max: 2, step: 0.05 },
  { key: "gazeYawRange", label: "Gaze yaw range (rad)", group: "Feel", min: 0.3, max: 1.4, step: 0.02 },
  { key: "gazePitchRange", label: "Gaze pitch range (rad)", group: "Feel", min: 0.2, max: 1.1, step: 0.02 },
  { key: "pushOverHeight", label: "Push-over height (m)", group: "Feel", min: 0.4, max: 2.5, step: 0.05 },
  { key: "sitShuffleScale", label: "Seated shuffle speed", group: "Feel", min: 0.15, max: 1, step: 0.05 },
  // Chase & glance
  { key: "glanceMaxYaw", label: "Glance cap (rad)", group: "Chase & glance", min: 0.4, max: 2.2, step: 0.02 },
  { key: "glanceBias", label: "Peak head bias (rad)", group: "Chase & glance", min: 0, max: 0.4, step: 0.01 },
  { key: "chaseAngleMax", label: "Takeoff angle cap (rad)", group: "Chase & glance", min: 0, max: 1.05, step: 0.01 },
  { key: "chaseEffort", label: "Auto-chase effort x", group: "Chase & glance", min: 0.6, max: 1.3, step: 0.01 },
  { key: "chaseMaxTime", label: "Chase timeout (s)", group: "Chase & glance", min: 2, max: 12, step: 0.1 },
  // Landmarks
  { key: "shoreDistance", label: "Shore distance (m)", group: "Landmarks", min: 120, max: 320, step: 5 },
  { key: "shoreSize", label: "Shore size x", group: "Landmarks", min: 0.4, max: 2.2, step: 0.05 },
  { key: "headlandDistance", label: "Headland distance (m)", group: "Landmarks", min: 260, max: 640, step: 10 },
  { key: "headlandSize", label: "Headland size x", group: "Landmarks", min: 0.3, max: 2.2, step: 0.05 },
  { key: "islandDistance", label: "Island distance (m)", group: "Landmarks", min: 240, max: 640, step: 10 },
  { key: "islandSize", label: "Island size x", group: "Landmarks", min: 0.3, max: 2.2, step: 0.05 },
  { key: "landmarkHaze", label: "Landmark haze", group: "Landmarks", min: 0, max: 1, step: 0.02 },
  { key: "landmarkLights", label: "Landmark night lights", group: "Landmarks", min: 0, max: 1, step: 0.05 },
  // Sound & atmosphere
  { key: "soundVolume", label: "Ocean sound volume", group: "Sound & atmosphere", min: 0, max: 1, step: 0.02 },
  { key: "nightLift", label: "Night lift", group: "Sound & atmosphere", min: 0.7, max: 1.6, step: 0.02 },
  { key: "sunsetWarmth", label: "Sunset warmth", group: "Sound & atmosphere", min: 0.4, max: 1.6, step: 0.02 },
];

export function missingTuneKeys(params: Params = DEFAULT_PARAMS): (keyof Params)[] {
  const covered = new Set(TUNE_CONTROLS.map((c) => c.key));
  return (Object.keys(params) as (keyof Params)[]).filter((k) => !covered.has(k));
}

export interface TunePanelHandle {
  setFps(fps: number): void;
  setFrameMs(ms: number): void;
}

export function mountTunePanel(
  params: Params,
  onChange: (p: Params) => void,
): TunePanelHandle {
  const current: Params = { ...DEFAULT_PARAMS, ...params };

  const panel = document.createElement("div");
  panel.id = "tune-panel";
  Object.assign(panel.style, {
    position: "fixed",
    top: "12px",
    right: "12px",
    zIndex: "1000",
    width: "292px",
    maxHeight: "calc(100vh - 24px)",
    overflowY: "auto",
    overscrollBehavior: "contain",
    touchAction: "pan-y",
    boxSizing: "border-box",
    padding: "10px 12px",
    borderRadius: "8px",
    background: "rgba(6, 42, 58, 0.86)",
    color: "#eef4f2",
    font: "12px/1.35 system-ui, sans-serif",
    userSelect: "none",
  } as Partial<CSSStyleDeclaration>);
  // Keep panel gestures away from the scene drag controller entirely.
  panel.addEventListener("pointerdown", (e) => e.stopPropagation());

  const header = document.createElement("div");
  Object.assign(header.style, {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: "8px",
    position: "sticky",
    top: "-10px",
    background: "rgba(6, 42, 58, 0.94)",
    padding: "4px 0 6px",
  } as Partial<CSSStyleDeclaration>);

  const title = document.createElement("strong");
  title.textContent = "Tune";

  const stats = document.createElement("span");
  stats.style.fontVariantNumeric = "tabular-nums";
  stats.textContent = "-- fps · -- ms";

  header.append(title, stats);
  panel.append(header);

  const refreshers: Array<() => void> = [];

  for (const group of TUNE_GROUPS) {
    const controls = TUNE_CONTROLS.filter((c) => c.group === group);
    if (controls.length === 0) continue;
    const heading = document.createElement("div");
    heading.textContent = group;
    Object.assign(heading.style, {
      margin: "10px 0 5px",
      paddingTop: "7px",
      borderTop: "1px solid rgba(238, 244, 242, 0.18)",
      fontSize: "11px",
      letterSpacing: "0.08em",
      textTransform: "uppercase",
      color: "rgba(238, 244, 242, 0.68)",
    } as Partial<CSSStyleDeclaration>);
    panel.append(heading);

    for (const spec of controls) {
      const row = document.createElement("label");
      row.style.display = "block";
      row.style.marginBottom = "7px";

      const top = document.createElement("div");
      Object.assign(top.style, {
        display: "flex",
        justifyContent: "space-between",
        gap: "8px",
        marginBottom: "2px",
      } as Partial<CSSStyleDeclaration>);

      const name = document.createElement("span");
      name.textContent = spec.label;
      const value = document.createElement("span");
      value.style.opacity = "0.82";
      value.style.fontVariantNumeric = "tabular-nums";
      top.append(name, value);

      let input: HTMLInputElement | HTMLSelectElement;
      if (spec.kind === "select" && spec.options) {
        const select = document.createElement("select");
        select.dataset.param = spec.key;
        Object.assign(select.style, {
          width: "100%",
          padding: "3px 5px",
          background: "rgba(14, 122, 138, 0.45)",
          color: "#eef4f2",
          border: "1px solid rgba(238, 244, 242, 0.3)",
          borderRadius: "4px",
          font: "inherit",
        } as Partial<CSSStyleDeclaration>);
        for (const opt of spec.options) {
          const o = document.createElement("option");
          o.value = String(opt.value);
          o.textContent = opt.label;
          select.append(o);
        }
        input = select;
      } else {
        const range = document.createElement("input");
        range.type = "range";
        range.dataset.param = spec.key;
        range.min = String(spec.min);
        range.max = String(spec.max);
        range.step = String(spec.step);
        range.style.width = "100%";
        range.style.accentColor = "#59b8c4";
        input = range;
      }

      const refresh = (): void => {
        const v = current[spec.key];
        input.value = String(v);
        if (spec.kind === "select" && spec.options) {
          const found = spec.options.find((o) => Math.abs(o.value - v) < 1e-9);
          value.textContent = found ? found.label : String(v);
        } else {
          value.textContent = Number.isInteger(spec.step) ? String(Math.round(v)) : String(Number(v.toFixed(3)));
        }
      };
      refresh();
      refreshers.push(refresh);

      input.addEventListener("input", () => {
        const v = Number(input.value);
        if (!Number.isFinite(v)) return;
        current[spec.key] = v;
        refresh();
        onChange({ ...current });
      });

      row.append(top, input);
      panel.append(row);
    }
  }

  const buttonRow = document.createElement("div");
  Object.assign(buttonRow.style, {
    display: "flex",
    gap: "6px",
    marginTop: "8px",
  } as Partial<CSSStyleDeclaration>);

  const makeButton = (label: string): HTMLButtonElement => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    Object.assign(button.style, {
      flex: "1",
      padding: "6px 8px",
      border: "1px solid rgba(238, 244, 242, 0.4)",
      borderRadius: "5px",
      background: "rgba(14, 122, 138, 0.55)",
      color: "#eef4f2",
      font: "inherit",
      cursor: "pointer",
    } as Partial<CSSStyleDeclaration>);
    return button;
  };

  const reset = makeButton("Reset defaults");
  reset.addEventListener("click", () => {
    Object.assign(current, DEFAULT_PARAMS);
    for (const refresh of refreshers) refresh();
    onChange({ ...current });
  });

  const copy = makeButton("Copy parameters");
  copy.addEventListener("click", () => {
    const text = JSON.stringify(current, null, 2);
    const done = (): void => {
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

  buttonRow.append(reset, copy);
  panel.append(buttonRow);
  document.body.append(panel);

  const setStats = (fpsValue: number, ms: number): void => {
    stats.textContent = `${Math.round(fpsValue)} fps · ${ms.toFixed(1)} ms`;
  };

  return {
    setFps(fpsValue: number): void {
      setStats(fpsValue, fpsValue > 0 ? 1000 / fpsValue : 0);
    },
    setFrameMs(msValue: number): void {
      setStats(msValue > 0 ? 1000 / msValue : 0, msValue);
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
