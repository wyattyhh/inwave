// ?tune panel: every tunable parameter in params.ts, live-editable.
// Loaded only via dynamic import when the URL has ?tune, so normal visitors
// never download this code. Copy-parameters writes a JSON blob for freezing
// tuned values back into params.ts.
//
// Written for tuning sessions, not for programmers: groups speak the surfer's
// vocabulary, each group opens with a one-line "what this changes", and every
// control carries a tooltip explaining the knob in plain words.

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
  /** Plain-language tooltip shown on hover/long-press. */
  hint?: string;
}

export const TUNE_GROUPS = [
  "Sets & rhythm",
  "Wave shape",
  "Sea & view",
  "Paddling & turning",
  "Looking around",
  "The chase",
  "Distant shore",
  "Sound & light",
] as const;

/** One-line "what this changes" under each group heading. */
export const TUNE_GROUP_INFO: Readonly<Record<(typeof TUNE_GROUPS)[number], string>> = {
  "Sets & rhythm": "How many waves arrive, how far apart, and how long the quiet spells last.",
  "Wave shape": "What each wave is like: size, speed, and how long the rideable wall holds up.",
  "Sea & view": "Open-water swell motion, sun glitter, and render sharpness.",
  "Paddling & turning": "How fast you move and how forgiving catching a wave feels.",
  "Looking around": "How far you can turn your head to keep an eye on a coming wave.",
  "The chase": "The automatic paddle once you have committed to a wave.",
  "Distant shore": "The shore, headland and island on the horizon.",
  "Sound & light": "Ocean volume, and how night and sunset look.",
};

export const TUNE_CONTROLS: readonly TuneControl[] = [
  // Sets & rhythm
  { key: "wavesPerSetMin", label: "Fewest waves in a set", group: "Sets & rhythm", min: 1, max: 8, step: 1, hint: "A set is a group of waves arriving together." },
  { key: "wavesPerSetMax", label: "Most waves in a set", group: "Sets & rhythm", min: 1, max: 8, step: 1 },
  { key: "waveGapMin", label: "Shortest gap between waves (s)", group: "Sets & rhythm", min: 1, max: 30, step: 0.5 },
  { key: "waveGapMax", label: "Longest gap between waves (s)", group: "Sets & rhythm", min: 1, max: 40, step: 0.5 },
  { key: "lullMin", label: "Shortest lull between sets (s)", group: "Sets & rhythm", min: 5, max: 90, step: 1, hint: "The quiet spell while you wait for the next set." },
  { key: "lullMax", label: "Longest lull between sets (s)", group: "Sets & rhythm", min: 5, max: 120, step: 1 },
  { key: "goodWaveShare", label: "Share of good waves", group: "Sets & rhythm", min: 0, max: 1, step: 0.01, hint: "0 = almost every wave is weak; 1 = a dream session." },
  // Wave shape
  { key: "peelAngleMin", label: "Least peel angle (deg)", group: "Wave shape", min: 0, max: 70, step: 1, hint: "Small angle = the wave closes out fast; large angle = a long open wall." },
  { key: "peelAngleMax", label: "Most peel angle (deg)", group: "Wave shape", min: 0, max: 75, step: 1 },
  { key: "peelSpeedMin", label: "Slowest peel speed (m/s)", group: "Wave shape", min: 0.2, max: 5, step: 0.1, hint: "How fast the unbroken wall travels down the line." },
  { key: "peelSpeedMax", label: "Fastest peel speed (m/s)", group: "Wave shape", min: 0.2, max: 5, step: 0.1 },
  { key: "heightMin", label: "Smallest waves (m)", group: "Wave shape", min: 0.2, max: 3, step: 0.05 },
  { key: "heightMax", label: "Biggest waves (m)", group: "Wave shape", min: 0.2, max: 4, step: 0.05 },
  { key: "steepnessMin", label: "Gentlest wave face", group: "Wave shape", min: 0, max: 1, step: 0.05, hint: "How pitchy the takeoff feels." },
  { key: "steepnessMax", label: "Steepest wave face", group: "Wave shape", min: 0, max: 1, step: 0.05 },
  { key: "shoulderLengthMin", label: "Shortest rideable wall (m)", group: "Wave shape", min: 5, max: 80, step: 1 },
  { key: "shoulderLengthMax", label: "Longest rideable wall (m)", group: "Wave shape", min: 5, max: 80, step: 1 },
  { key: "consistencyMin", label: "Least even crest", group: "Wave shape", min: 0, max: 1, step: 0.05, hint: "How regularly the wave breaks along its crest." },
  { key: "consistencyMax", label: "Most even crest", group: "Wave shape", min: 0, max: 1, step: 0.05 },
  { key: "periodMin", label: "Shortest swell period (s)", group: "Wave shape", min: 4, max: 20, step: 0.5, hint: "Longer period = heavier, more powerful water." },
  { key: "periodMax", label: "Longest swell period (s)", group: "Wave shape", min: 4, max: 24, step: 0.5 },
  { key: "peakJitter", label: "Peak scatter (m)", group: "Wave shape", min: 0, max: 60, step: 1, hint: "How far wave starting points wander along the reef." },
  {
    key: "peelDir",
    label: "Peel direction",
    group: "Wave shape",
    min: -1,
    max: 1,
    step: 2,
    kind: "select",
    options: [
      { value: -1, label: "Right-hander" },
      { value: 1, label: "Left-hander (hook)" },
    ],
    hint: "Which way the wall peels from the peak.",
  },
  // Sea & view
  { key: "dprCap", label: "Render sharpness (DPR cap)", group: "Sea & view", min: 1, max: 3, step: 0.05, hint: "Lower this if a phone struggles; it saves battery too." },
  { key: "glitterStrength", label: "Sun glitter", group: "Sea & view", min: 0, max: 3, step: 0.05, hint: "The sparkle you read waves by." },
  { key: "seaHeave", label: "Open-sea swell motion", group: "Sea & view", min: 0, max: 3, step: 0.05, hint: "How much the whole sea gently rises and falls." },
  // Paddling & turning
  { key: "paddleSpeed", label: "Paddle speed (m/s)", group: "Paddling & turning", min: 0.4, max: 3.5, step: 0.05 },
  { key: "turnRate", label: "Turn speed (rad/s)", group: "Paddling & turning", min: 0.4, max: 3.5, step: 0.05 },
  { key: "catchGenerosity", label: "Catch forgiveness", group: "Paddling & turning", min: 0.5, max: 2, step: 0.05, hint: "How wide the window is for catching a wave." },
  { key: "sitShuffleScale", label: "Seated shuffle speed", group: "Paddling & turning", min: 0.15, max: 1, step: 0.05, hint: "Small calm repositioning while sitting in the lineup." },
  { key: "pushOverHeight", label: "Turtle-roll threshold (m)", group: "Paddling & turning", min: 0.4, max: 3.5, step: 0.05, hint: "Oncoming waves taller than this flip you into the roll; smaller ones just wash over." },
  { key: "sitUpHold", label: "Sit-up hold (s)", group: "Paddling & turning", min: 0.3, max: 1.5, step: 0.05, hint: "How long you hold the pull-back before the prone surfer sits up." },
  { key: "turnHoldProne", label: "Turn hold from prone (s)", group: "Paddling & turning", min: 1, max: 4, step: 0.05, hint: "Total held seconds from prone that commit the seated pivot turn." },
  { key: "turnHoldSitting", label: "Turn hold from sitting (s)", group: "Paddling & turning", min: 0.3, max: 2, step: 0.05, hint: "Held seconds from sitting that commit the seated pivot turn." },
  // Looking around
  { key: "gazeYawRange", label: "Head turn range (rad)", group: "Looking around", min: 0.3, max: 1.4, step: 0.02, hint: "How far you can look left and right." },
  { key: "gazePitchRange", label: "Look up/down range (rad)", group: "Looking around", min: 0.2, max: 1.1, step: 0.02 },
  { key: "glanceMaxYaw", label: "Look-back range (rad)", group: "Looking around", min: 0.4, max: 2.2, step: 0.02, hint: "Over-the-shoulder glance while chasing a wave." },
  { key: "glanceBias", label: "Auto head bias (rad)", group: "Looking around", min: 0, max: 0.4, step: 0.01, hint: "Your head leans slightly toward the nearest incoming peak." },
  // The chase
  { key: "chaseAngleMax", label: "Takeoff angle cap (rad)", group: "The chase", min: 0, max: 1.05, step: 0.01, hint: "How far off straight-to-shore you can angle your line." },
  { key: "chaseEffort", label: "Chase paddle effort ×", group: "The chase", min: 0.6, max: 1.3, step: 0.01 },
  { key: "chaseMaxTime", label: "Ease-off time (s)", group: "The chase", min: 2, max: 12, step: 0.1, hint: "Chasing this long with nothing there eases off; you paddle back manually." },
  { key: "footSlipChance", label: "Foot slip chance", group: "The chase", min: 0, max: 0.3, step: 0.01, hint: "Chance the pop-up slips on marginal timing only; perfect timing never slips." },
  // Distant shore
  { key: "shoreDistance", label: "Shore distance (m)", group: "Distant shore", min: 120, max: 320, step: 5 },
  { key: "shoreSize", label: "Shore size ×", group: "Distant shore", min: 0.4, max: 2.2, step: 0.05 },
  { key: "headlandDistance", label: "Headland distance (m)", group: "Distant shore", min: 260, max: 640, step: 10 },
  { key: "headlandSize", label: "Headland size ×", group: "Distant shore", min: 0.3, max: 2.2, step: 0.05 },
  { key: "islandDistance", label: "Island distance (m)", group: "Distant shore", min: 240, max: 640, step: 10 },
  { key: "islandSize", label: "Island size ×", group: "Distant shore", min: 0.3, max: 2.2, step: 0.05 },
  { key: "landmarkHaze", label: "Horizon haze", group: "Distant shore", min: 0, max: 1, step: 0.02, hint: "How much distance fades the silhouettes." },
  { key: "landmarkLights", label: "Night window lights", group: "Distant shore", min: 0, max: 1, step: 0.05 },
  // Sound & light
  { key: "soundVolume", label: "Ocean volume", group: "Sound & light", min: 0, max: 1, step: 0.02, hint: "Only after the sound toggle is switched on." },
  { key: "nightLift", label: "Night brightness", group: "Sound & light", min: 0.7, max: 1.6, step: 0.02 },
  { key: "sunsetWarmth", label: "Sunset warmth", group: "Sound & light", min: 0.4, max: 1.6, step: 0.02 },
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
    marginBottom: "8px",
    position: "sticky",
    top: "-10px",
    background: "rgba(6, 42, 58, 0.94)",
    padding: "4px 0 6px",
  } as Partial<CSSStyleDeclaration>);

  const titleRow = document.createElement("div");
  Object.assign(titleRow.style, {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
  } as Partial<CSSStyleDeclaration>);

  const title = document.createElement("strong");
  title.textContent = "Tune";

  const stats = document.createElement("span");
  stats.style.fontVariantNumeric = "tabular-nums";
  stats.textContent = "-- fps · -- ms";

  titleRow.append(title, stats);

  const subtitle = document.createElement("div");
  Object.assign(subtitle.style, {
    fontSize: "10.5px",
    opacity: "0.6",
    marginTop: "2px",
  } as Partial<CSSStyleDeclaration>);
  subtitle.textContent = "Changes apply instantly · Reset undoes everything · Copy saves the numbers";

  header.append(titleRow, subtitle);
  panel.append(header);

  const refreshers: Array<() => void> = [];

  for (const group of TUNE_GROUPS) {
    const controls = TUNE_CONTROLS.filter((c) => c.group === group);
    if (controls.length === 0) continue;
    const heading = document.createElement("div");
    heading.textContent = group;
    Object.assign(heading.style, {
      margin: "10px 0 3px",
      paddingTop: "7px",
      borderTop: "1px solid rgba(238, 244, 242, 0.18)",
      fontSize: "11px",
      letterSpacing: "0.08em",
      textTransform: "uppercase",
      color: "rgba(238, 244, 242, 0.68)",
    } as Partial<CSSStyleDeclaration>);
    panel.append(heading);

    const info = document.createElement("div");
    Object.assign(info.style, {
      fontSize: "10.5px",
      lineHeight: "1.3",
      opacity: "0.55",
      marginBottom: "6px",
    } as Partial<CSSStyleDeclaration>);
    info.textContent = TUNE_GROUP_INFO[group as keyof typeof TUNE_GROUP_INFO] ?? "";
    panel.append(info);

    for (const spec of controls) {
      const row = document.createElement("label");
      row.style.display = "block";
      row.style.marginBottom = "7px";
      if (spec.hint) row.title = spec.hint;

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
  reset.title = "Put every value back to the shipped defaults";
  reset.addEventListener("click", () => {
    Object.assign(current, DEFAULT_PARAMS);
    for (const refresh of refreshers) refresh();
    onChange({ ...current });
  });

  const copy = makeButton("Copy parameters");
  copy.title = "Copy all values as JSON, for freezing them into params.ts";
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
