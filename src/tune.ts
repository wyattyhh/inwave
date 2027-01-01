// ?tune panel: every tunable parameter in params.ts, live-editable.
// Loaded only via dynamic import when the URL has ?tune, so normal visitors
// never download this code. Copy-parameters writes a JSON blob for freezing
// tuned values back into params.ts.
//
// Written for tuning sessions, not for programmers: groups speak the surfer's
// vocabulary, each group opens with a one-line "what this changes", and every
// control carries a tooltip explaining the knob in plain words.

import { DEFAULT_PARAMS, type Params } from "./params.ts";
import {
  buildScriptReport,
  formatScriptFeedback,
  type ScriptRunner,
} from "./script-test.ts";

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
  "Rider binding",
  "Riding camera",
  "Body follow",
] as const;

/** One-line "what this changes" under each group heading. */
export const TUNE_GROUP_INFO: Readonly<Record<(typeof TUNE_GROUPS)[number], string>> = {
  "Sets & rhythm": "What share of arriving waves are clean, rideable walls rather than closeouts or weak swells.",
  "Wave shape": "What each wave is like: size, speed, and how long the rideable wall holds up.",
  "Sea & view": "Open-water swell motion, sun glitter, and render sharpness.",
  "Paddling & turning": "How fast you move, how long the turn hold takes, and how forgiving catching a wave feels.",
  "Looking around": "How far you can turn your head to keep an eye on a coming wave.",
  "The chase": "The automatic paddle once you have committed to a wave.",
  "Distant shore": "The shore, headland and island on the horizon.",
  "Sound & light": "Ocean volume, and how night and sunset look.",
  "Rider binding": "How the rider locks to the moving peel: pocket target, zone edges and how hard each zone pushes back.",
  "Riding camera": "Wave-frame riding camera framing, separately tuned for landscape and portrait screens.",
  "Body follow": "How the body follows a turn: head/chest lead, hips and legs trail with lag, roll into the carve, and how the arms paddle or brace.",
};

export const TUNE_CONTROLS: readonly TuneControl[] = [
  // Sets & rhythm
  { key: "wavesPerSetMin", label: "Fewest waves in a set", group: "Sets & rhythm", min: 1, max: 8, step: 1, hint: "Level 1: each set randomly holds this few waves." },
  { key: "wavesPerSetMax", label: "Most waves in a set", group: "Sets & rhythm", min: 1, max: 8, step: 1, hint: "Level 1: each set randomly holds this many waves." },
  { key: "waveGapMin", label: "Shortest gap between waves (s)", group: "Sets & rhythm", min: 1, max: 30, step: 0.5, hint: "Level 2: each wave inside a set lands at least this long after the last." },
  { key: "waveGapMax", label: "Longest gap between waves (s)", group: "Sets & rhythm", min: 1, max: 40, step: 0.5 },
  { key: "lullMin", label: "Shortest lull between sets (s)", group: "Sets & rhythm", min: 5, max: 90, step: 1, hint: "The quiet spell with no waves while you wait for the next set." },
  { key: "lullMax", label: "Longest lull between sets (s)", group: "Sets & rhythm", min: 5, max: 120, step: 1 },
  { key: "setEnergyMin", label: "Weakest set energy", group: "Sets & rhythm", min: 0, max: 1, step: 0.05, hint: "Level 1: weak sets arrive small and mostly average; 0 lets dead sets through." },
  { key: "setEnergyMax", label: "Strongest set energy", group: "Sets & rhythm", min: 0, max: 1, step: 0.05, hint: "Level 1: strong sets arrive taller with a better share of good waves." },
  { key: "perWaveVariance", label: "Per-wave variance", group: "Sets & rhythm", min: 0, max: 1, step: 0.05, hint: "Level 2: how much each wave may differ from its set's size and energy." },
  { key: "firstSetSize", label: "First set waves", group: "Sets & rhythm", min: 1, max: 8, step: 1, hint: "Fixed opener fixture: shipped as one perfect wave, identical on every seed; realistic rhythm follows." },
  { key: "firstSetEnergy", label: "First set energy", group: "Sets & rhythm", min: 0.2, max: 1, step: 0.05, hint: "Height band and quality tilt of the guaranteed opening set." },
  { key: "goodWaveShare", label: "Share of good waves", group: "Sets & rhythm", min: 0, max: 1, step: 0.01, hint: "0 = almost every wave is weak; 1 = a dream session." },
  // Wave shape
  { key: "coreWidthMin", label: "Shortest rideable core (m)", group: "Wave shape", min: 2, max: 60, step: 1, hint: "The peak core where the face is fully rideable before it eases into the shoulder." },
  { key: "coreWidthMax", label: "Longest rideable core (m)", group: "Wave shape", min: 2, max: 80, step: 1 },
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
  { key: "boardDayExposure", label: "Deck daylight exposure", group: "Sea & view", min: 0.4, max: 1.05, step: 0.01, hint: "How bright the board deck reads in daylight; lower keeps the teal rails and cream rich, higher washes them out." },
  { key: "boardNightDim", label: "Deck night dimming", group: "Sea & view", min: 0.3, max: 0.95, step: 0.01, hint: "How far the deck dims under moonlight; lower keeps the board's identity readable at night." },
  // Paddling & turning
  { key: "paddleSpeed", label: "Paddle speed (m/s)", group: "Paddling & turning", min: 0.4, max: 3.5, step: 0.05 },
  { key: "turnRate", label: "Turn speed (rad/s)", group: "Paddling & turning", min: 0.4, max: 3.5, step: 0.05 },
  { key: "catchGenerosity", label: "Catch forgiveness", group: "Paddling & turning", min: 0.5, max: 2, step: 0.05, hint: "How wide the window is for catching a wave." },
  { key: "pushOverHeight", label: "Turtle-roll threshold (m)", group: "Paddling & turning", min: 0.4, max: 3.5, step: 0.05, hint: "Oncoming waves taller than this flip you into the roll; smaller ones just wash over." },
  { key: "turnHold", label: "Turn hold (s)", group: "Paddling & turning", min: 0.3, max: 2.5, step: 0.05, hint: "Hold a pull-back this long to sit up and trigger the seated pivot turn." },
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
  { key: "wipeoutDuration", label: "Wipeout roll time (s)", group: "The chase", min: 0.5, max: 4, step: 0.1, hint: "How long the gentle roll under the whitewater lasts when you are too late." },
  { key: "wipeoutPush", label: "Wipeout push × wave height", group: "The chase", min: 0, max: 1.5, step: 0.05, hint: "How far the whitewater nudges you shoreward on a too-late wipeout." },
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
  // Rider binding (Route 2)
  { key: "peelBindStiffness", label: "Peel binding stiffness (1/s)", group: "Rider binding", min: 0, max: 3, step: 0.05, hint: "How strongly the rider is pulled toward the pocket target relative to the advancing peel. Higher = tighter lock, lower = more drift." },
  { key: "peelBindMaxSpeed", label: "Max binding correction (m/s)", group: "Rider binding", min: 0, max: 5, step: 0.05, hint: "Speed cap on the binding pull so it never snaps the rider's position." },
  { key: "peelBindIdleGrip", label: "Passive binding grip", group: "Rider binding", min: 0, max: 0.6, step: 0.01, hint: "Grip the rider keeps without carving or trimming. Low values let an idle rider drift back into the tail." },
  { key: "peelPocketOffset", label: "Pocket target ahead of peel (m)", group: "Rider binding", min: 0, max: 16, step: 0.1, hint: "Where the binding tries to hold the rider relative to the breaking front." },
  { key: "zonePocketEnd", label: "Pocket ends ahead (m)", group: "Rider binding", min: 1, max: 20, step: 0.1, hint: "Distance ahead of the peel where the pocket power zone fades into the shoulder." },
  { key: "zoneTailBehind", label: "Tail starts behind peel (m)", group: "Rider binding", min: 0, max: 5, step: 0.05, hint: "How far behind the breaking front counts as broken-water tail." },
  { key: "zoneBlendWidth", label: "Zone blend width (m)", group: "Rider binding", min: 0.2, max: 6, step: 0.1, hint: "Softness of the pocket / shoulder / tail transitions." },
  { key: "zonePocketSpeedGain", label: "Pocket speed bonus (m/s)", group: "Rider binding", min: 0, max: 1.5, step: 0.02, hint: "Extra drive in the pocket power zone." },
  { key: "zoneShoulderSpeedDrag", label: "Shoulder drag (m/s)", group: "Rider binding", min: 0, max: 1.5, step: 0.02, hint: "Speed lost on the weaker, flatter shoulder." },
  { key: "zoneTailSpeedDrag", label: "Tail drag (m/s)", group: "Rider binding", min: 0, max: 6, step: 0.05, hint: "Speed lost in the broken whitewater behind the peel." },
  { key: "zoneShoulderGrip", label: "Shoulder edge grip", group: "Rider binding", min: 0.2, max: 1, step: 0.01, hint: "Rail bite and control authority on the shoulder (1 = same as pocket)." },
  { key: "zoneTailGrip", label: "Tail edge grip", group: "Rider binding", min: 0, max: 1, step: 0.01, hint: "Rail bite and control left in the broken tail." },
  // Riding camera (Route 2)
  { key: "camLookAheadLandscape", label: "Landscape look-ahead (m)", group: "Riding camera", min: 2, max: 24, step: 0.25, hint: "How far ahead along the peel the landscape riding camera aims." },
  { key: "camLookAheadPortrait", label: "Portrait look-ahead (m)", group: "Riding camera", min: 2, max: 18, step: 0.25, hint: "How far ahead along the peel the portrait riding camera aims." },
  { key: "camZoomLandscape", label: "Landscape zoom (x)", group: "Riding camera", min: 0.75, max: 1.35, step: 0.01, hint: "Above 1 zooms in (narrower field of view); below 1 shows more wave." },
  { key: "camZoomPortrait", label: "Portrait zoom (x)", group: "Riding camera", min: 0.75, max: 1.35, step: 0.01, hint: "Above 1 zooms in (narrower field of view); below 1 shows more wave." },
  { key: "camDampingLandscape", label: "Landscape follow damping (s)", group: "Riding camera", min: 0.03, max: 0.8, step: 0.01, hint: "Smoothing time for the camera yaw/pitch/zoom; higher = softer follow." },
  { key: "camDampingPortrait", label: "Portrait follow damping (s)", group: "Riding camera", min: 0.03, max: 0.8, step: 0.01, hint: "Smoothing time for the camera yaw/pitch/zoom; higher = softer follow." },
  { key: "camSafeMarginLandscape", label: "Landscape safe margin", group: "Riding camera", min: 0.55, max: 0.95, step: 0.01, hint: "How much of the frame (fraction from centre) the rider, pocket and upcoming face must stay inside." },
  { key: "camSafeMarginPortrait", label: "Portrait safe margin", group: "Riding camera", min: 0.55, max: 0.95, step: 0.01, hint: "How much of the frame (fraction from centre) the rider, pocket and upcoming face must stay inside." },
  // Body follow-through (turning animation)
  { key: "bodyHeadLead", label: "Head lead into turn", group: "Body follow", min: 0, max: 1, step: 0.05, hint: "How much the chest aims at where you LOOK rather than where the board points: 0 = body lags with the board, 1 = chest snaps to your gaze." },
  { key: "bodyChestTau", label: "Chest follow time (s)", group: "Body follow", min: 0.03, max: 0.5, step: 0.01, hint: "How quickly the chest turns toward the head; lower = snappier, higher = softer." },
  { key: "bodyChestOvershoot", label: "Chest overshoot", group: "Body follow", min: 0, max: 0.3, step: 0.01, hint: "Small natural over-rotation and settle as the chest catches the turn; 0 = no overshoot." },
  { key: "bodyHipsTau", label: "Hips lag (s)", group: "Body follow", min: 0.05, max: 0.8, step: 0.01, hint: "How much later the hips follow the chest in a turn — the ripple down the body." },
  { key: "bodyLegsTau", label: "Legs lag (s)", group: "Body follow", min: 0.05, max: 1.2, step: 0.01, hint: "How much later the legs and feet follow the hips; higher = more trailing swing." },
  { key: "bodyChestYawClamp", label: "Chest twist limit (rad)", group: "Body follow", min: 0, max: 1.2, step: 0.02, hint: "How far the chest may twist off the board heading, in radians." },
  { key: "bodyHipsYawClamp", label: "Hips twist limit (rad)", group: "Body follow", min: 0, max: 0.9, step: 0.02, hint: "How far the hips may twist relative to the chest (joint limit)." },
  { key: "bodyLegsYawClamp", label: "Legs twist limit (rad)", group: "Body follow", min: 0, max: 0.7, step: 0.02, hint: "How far the legs/feet may trail relative to the hips (joint limit)." },
  { key: "bodyRollGain", label: "Body roll into turn (rad)", group: "Body follow", min: 0, max: 0.6, step: 0.02, hint: "How much the chest and hips roll into the carve at a full-rate turn." },
  { key: "bodyHipShift", label: "Hip shift into turn (m)", group: "Body follow", min: 0, max: 0.2, step: 0.01, hint: "How far the hips slide toward the inside rail while carving." },
  { key: "bodyKneeCompress", label: "Knee compression (m)", group: "Body follow", min: 0, max: 0.15, step: 0.005, hint: "How much the knees compress (drop) while carving standing." },
  { key: "bodyArmPaddleAsym", label: "Paddle asymmetry", group: "Body follow", min: 0, max: 1, step: 0.05, hint: "Prone turning: how differently the inside and outside arms stroke (phase + depth)." },
  { key: "bodyArmBrace", label: "Arm brace (riding)", group: "Body follow", min: 0, max: 1, step: 0.05, hint: "Riding: how strongly the arms brace the carve — lead arm reaching, trailing arm counter-rotating." },
  { key: "bodyTurnRef", label: "Full-turn rate (rad/s)", group: "Body follow", min: 0.4, max: 3, step: 0.05, hint: "Turn rate that counts as a full-strength turn for all body follow effects." },
];

export function missingTuneKeys(params: Params = DEFAULT_PARAMS): (keyof Params)[] {
  const covered = new Set(TUNE_CONTROLS.map((c) => c.key));
  return (Object.keys(params) as (keyof Params)[]).filter((k) => !covered.has(k));
}

export interface TunePanelHandle {
  setFps(fps: number): void;
  setFrameMs(ms: number): void;
}

export interface ScriptRunConfig {
  seed: string;
  hour: number;
  outcome: "natural" | "ride" | "weak" | "slip";
}

export interface TuneScriptHost {
  getConfig(): ScriptRunConfig;
  startScript(config: ScriptRunConfig): ScriptRunner;
  setWaveConfig(config: Partial<ScriptRunConfig>): void;
  stopScript(): void;
}

function degLabel(rad: number): string {
  return `${Math.round((rad * 180) / Math.PI)}°`;
}

export function mountTunePanel(
  params: Params,
  onChange: (p: Params) => void,
  scriptHost?: TuneScriptHost,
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
  panel.dataset.collapsed = "false";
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

  const fieldStyle: Partial<CSSStyleDeclaration> = {
    flex: "1",
    minWidth: "0",
    padding: "3px 5px",
    background: "rgba(14, 122, 138, 0.45)",
    color: "#eef4f2",
    border: "1px solid rgba(238, 244, 242, 0.3)",
    borderRadius: "4px",
    font: "inherit",
  };

  // Parameter controls live in their own wrapper so a script run can fold the
  // panel down to a compact progress card and restore the controls afterwards.
  const controlsEl = document.createElement("div");
  controlsEl.id = "tune-controls";

  // --- Script test: run the full-loop script in the live game ----------------
  if (scriptHost) {
    const section = document.createElement("div");
    section.id = "tune-script";
    Object.assign(section.style, {
      margin: "2px 0 8px",
      padding: "8px",
      border: "1px solid rgba(238, 244, 242, 0.22)",
      borderRadius: "6px",
      background: "rgba(14, 122, 138, 0.18)",
    } as Partial<CSSStyleDeclaration>);

    const sectionHead = document.createElement("div");
    Object.assign(sectionHead.style, {
      display: "flex",
      justifyContent: "space-between",
      alignItems: "center",
      gap: "6px",
    } as Partial<CSSStyleDeclaration>);
    const sectionTitle = document.createElement("strong");
    sectionTitle.textContent = "Script test";
    const scriptState = document.createElement("span");
    Object.assign(scriptState.style, {
      fontSize: "10px",
      opacity: "0.8",
      fontVariantNumeric: "tabular-nums",
    } as Partial<CSSStyleDeclaration>);
    scriptState.textContent = "ready";
    sectionHead.append(sectionTitle, scriptState);

    const scriptDesc = document.createElement("div");
    Object.assign(scriptDesc.style, {
      fontSize: "10.5px",
      lineHeight: "1.3",
      opacity: "0.62",
      margin: "2px 0 6px",
    } as Partial<CSSStyleDeclaration>);
    scriptDesc.textContent =
      "Plays the full loop live at real speed. The panel folds to a compact progress card while it runs.";

    const actionRow = document.createElement("div");
    Object.assign(actionRow.style, { display: "flex", gap: "6px" } as Partial<CSSStyleDeclaration>);
    const runBtn = makeButton("Run script");
    runBtn.id = "tune-script-run";
    runBtn.title = "Reset the simulation and play the full-loop script live";
    const stopBtn = makeButton("Stop");
    stopBtn.id = "tune-script-stop";
    stopBtn.title = "Stop the script run and keep what ran so far";
    stopBtn.disabled = true;
    stopBtn.style.opacity = "0.5";
    actionRow.append(runBtn, stopBtn);

    const configWrap = document.createElement("div");
    configWrap.id = "tune-script-config";
    Object.assign(configWrap.style, { marginTop: "7px" } as Partial<CSSStyleDeclaration>);

    const initialConfig = scriptHost.getConfig();

    const makeConfigRow = (labelText: string): HTMLDivElement => {
      const row = document.createElement("div");
      Object.assign(row.style, {
        display: "flex",
        alignItems: "center",
        gap: "6px",
        marginBottom: "4px",
      } as Partial<CSSStyleDeclaration>);
      const label = document.createElement("span");
      label.textContent = labelText;
      Object.assign(label.style, {
        width: "68px",
        flex: "0 0 68px",
        fontSize: "10.5px",
        opacity: "0.72",
      } as Partial<CSSStyleDeclaration>);
      row.append(label);
      return row;
    };

    const seedRow = makeConfigRow("Wave seed");
    const seedInput = document.createElement("input");
    seedInput.id = "tune-script-seed";
    seedInput.type = "text";
    seedInput.value = initialConfig.seed;
    seedInput.spellcheck = false;
    seedInput.title = "Wave schedule seed; applies live (also during a run)";
    Object.assign(seedInput.style, fieldStyle);
    seedRow.append(seedInput);

    const outcomeRow = makeConfigRow("Catch outcome");
    const outcomeSelect = document.createElement("select");
    outcomeSelect.id = "tune-script-outcome";
    outcomeSelect.title = "Natural uses the seeded probability; forced outcomes let you check each branch";
    Object.assign(outcomeSelect.style, fieldStyle);
    for (const [value, label] of [
      ["natural", "Natural (seeded)"],
      ["ride", "Force ride"],
      ["weak", "Force weak glide"],
      ["slip", "Force foot slip"],
    ] as const) {
      const opt = document.createElement("option");
      opt.value = value;
      opt.textContent = label;
      outcomeSelect.append(opt);
    }
    outcomeSelect.value = initialConfig.outcome;
    outcomeRow.append(outcomeSelect);

    const hourRow = makeConfigRow("Hour");
    const hourRange = document.createElement("input");
    hourRange.id = "tune-script-hour";
    hourRange.type = "range";
    hourRange.min = "0";
    hourRange.max = "24";
    hourRange.step = "0.5";
    const initialHour = Math.min(24, Math.max(0, initialConfig.hour));
    hourRange.value = String(initialHour);
    hourRange.title = "Time of day; lighting changes live";
    Object.assign(hourRange.style, { flex: "1", minWidth: "0", accentColor: "#59b8c4" } as Partial<CSSStyleDeclaration>);
    const hourValue = document.createElement("span");
    Object.assign(hourValue.style, {
      width: "30px",
      flex: "0 0 30px",
      textAlign: "right",
      fontSize: "10.5px",
      opacity: "0.82",
      fontVariantNumeric: "tabular-nums",
    } as Partial<CSSStyleDeclaration>);
    hourValue.textContent = initialHour.toFixed(1);
    hourRow.append(hourRange, hourValue);

    configWrap.append(seedRow, outcomeRow, hourRow);

    const summary = document.createElement("div");
    summary.id = "tune-script-summary";
    Object.assign(summary.style, {
      marginTop: "6px",
      fontSize: "10.5px",
      lineHeight: "1.35",
      fontVariantNumeric: "tabular-nums",
      opacity: "0.9",
    } as Partial<CSSStyleDeclaration>);
    summary.textContent = "Ready — press Run script to play the full loop.";

    const offLine = document.createElement("div");
    offLine.id = "tune-script-off";
    Object.assign(offLine.style, {
      fontSize: "10px",
      lineHeight: "1.3",
      color: "#ffb4a2",
      marginTop: "2px",
    } as Partial<CSSStyleDeclaration>);

    const rowsEl = document.createElement("div");
    rowsEl.id = "tune-script-rows";
    Object.assign(rowsEl.style, {
      marginTop: "5px",
      maxHeight: "230px",
      overflowY: "auto",
      overscrollBehavior: "contain",
    } as Partial<CSSStyleDeclaration>);

    const exportRow = document.createElement("div");
    exportRow.id = "tune-script-export";
    Object.assign(exportRow.style, {
      display: "flex",
      flexWrap: "wrap",
      gap: "4px",
      marginTop: "6px",
    } as Partial<CSSStyleDeclaration>);
    const copyFeedback = makeButton("Copy feedback");
    const copyJson = makeButton("Copy JSON");
    const downloadJson = makeButton("Download");
    for (const btn of [copyFeedback, copyJson, downloadJson]) {
      Object.assign(btn.style, { flex: "1 1 auto", padding: "5px 6px", fontSize: "10.5px" } as Partial<CSSStyleDeclaration>);
      btn.disabled = true;
      btn.style.opacity = "0.45";
      exportRow.append(btn);
    }
    copyFeedback.title = "Copy Markdown feedback for agents (run config, flags, step table)";
    copyJson.title = "Copy the full JSON report";
    downloadJson.title = "Download the JSON report as a file";

    section.append(sectionHead, scriptDesc, actionRow, configWrap, summary, offLine, rowsEl, exportRow);
    panel.append(section);

    let runner: ScriptRunner | null = null;
    let report: ReturnType<typeof buildScriptReport> | null = null;
    let runConfigStart: ScriptRunConfig | null = null;
    let startedAtIso = "";
    let pollTimer: number | null = null;
    let finishedRun = true;

    const currentConfig = (): ScriptRunConfig => ({
      seed: seedInput.value.trim() || "inwave",
      hour: Number(hourRange.value),
      outcome: outcomeSelect.value as ScriptRunConfig["outcome"],
    });

    const applyWaveConfig = (): void => {
      const cfg = currentConfig();
      hourValue.textContent = cfg.hour.toFixed(1);
      scriptHost.setWaveConfig(cfg);
    };
    // Seed edits apply live after a short pause while typing (and at once on
    // Enter/blur), so the wave schedule can be swapped without a rebuild per
    // keystroke.
    let seedTimer: number | null = null;
    const applySeedSoon = (): void => {
      if (seedTimer !== null) window.clearTimeout(seedTimer);
      seedTimer = window.setTimeout(() => {
        seedTimer = null;
        applyWaveConfig();
      }, 350);
    };
    seedInput.addEventListener("input", applySeedSoon);
    seedInput.addEventListener("change", () => {
      if (seedTimer !== null) {
        window.clearTimeout(seedTimer);
        seedTimer = null;
      }
      applyWaveConfig();
    });
    hourRange.addEventListener("input", applyWaveConfig);
    outcomeSelect.addEventListener("change", applyWaveConfig);

    const setExportEnabled = (enabled: boolean): void => {
      for (const btn of [copyFeedback, copyJson, downloadJson]) {
        btn.disabled = !enabled;
        btn.style.opacity = enabled ? "1" : "0.45";
      }
    };

    const setCollapsedForRun = (collapsed: boolean): void => {
      panel.dataset.collapsed = collapsed ? "true" : "false";
      panel.style.width = collapsed ? "236px" : "292px";
      controlsEl.style.display = collapsed ? "none" : "";
      scriptDesc.style.display = collapsed ? "none" : "";
      configWrap.style.display = collapsed ? "none" : "";
      exportRow.style.display = collapsed ? "none" : "";
      rowsEl.style.maxHeight = collapsed ? "120px" : "230px";
    };

    const renderRows = (): void => {
      rowsEl.textContent = "";
      if (!runner) return;
      const rows = runner.rows();
      let runningEl: HTMLDivElement | null = null;
      for (const row of rows) {
        const rowEl = document.createElement("div");
        Object.assign(rowEl.style, {
          padding: "3px 0",
          borderTop: "1px solid rgba(238, 244, 242, 0.1)",
        } as Partial<CSSStyleDeclaration>);
        const top = document.createElement("div");
        Object.assign(top.style, {
          display: "flex",
          justifyContent: "space-between",
          gap: "6px",
          alignItems: "baseline",
        } as Partial<CSSStyleDeclaration>);
        const name = document.createElement("span");
        name.textContent = row.result ? `${row.result.index + 1}. ${row.label}` : row.label;
        Object.assign(name.style, {
          fontSize: "10.5px",
          opacity: row.status === "pending" ? "0.45" : "0.95",
        } as Partial<CSSStyleDeclaration>);
        const status = document.createElement("span");
        Object.assign(status.style, {
          fontSize: "9.5px",
          letterSpacing: "0.06em",
          flex: "0 0 auto",
        } as Partial<CSSStyleDeclaration>);
        if (row.status === "ok") {
          status.textContent = "OK";
          status.style.color = "#a7e3c0";
        } else if (row.status === "off") {
          status.textContent = "OFF";
          status.style.color = "#ff9b8a";
          status.style.fontWeight = "700";
        } else if (row.status === "running") {
          status.textContent = "LIVE";
          status.style.color = "#9fd8ff";
          runningEl = rowEl;
        } else {
          status.textContent = "·";
          status.style.color = "rgba(238, 244, 242, 0.35)";
        }
        top.append(name, status);

        const meta = document.createElement("div");
        Object.assign(meta.style, {
          fontSize: "10px",
          lineHeight: "1.3",
          opacity: row.status === "pending" ? "0.45" : "0.8",
          fontVariantNumeric: "tabular-nums",
        } as Partial<CSSStyleDeclaration>);
        const sample = row.result ? row.result.final : row.live;
        if (sample) {
          meta.textContent = `${sample.state} · heading ${degLabel(sample.heading)} · gaze ${degLabel(sample.gaze)}`;
        } else if (row.status === "pending") {
          meta.textContent = "pending";
        } else {
          meta.textContent = "starting…";
        }
        rowEl.append(top, meta);

        if (row.result && row.result.flags.length > 0) {
          const flags = document.createElement("div");
          Object.assign(flags.style, {
            fontSize: "10px",
            lineHeight: "1.3",
            color: "#ffb4a2",
            marginTop: "1px",
          } as Partial<CSSStyleDeclaration>);
          flags.textContent = row.result.flags.join("; ");
          rowEl.append(flags);
        }
        rowsEl.append(rowEl);
      }
      if (runner.running) {
        scriptState.textContent = `step ${rows.filter((r) => r.status !== "pending").length}/${rows.length}`;
        scriptState.style.color = "#9fd8ff";
        if (rowsEl.scrollHeight > rowsEl.clientHeight && runningEl) {
          rowsEl.scrollTop = Math.max(0, (runningEl as HTMLElement).offsetTop - rowsEl.offsetTop - 40);
        }
      }
    };

    const finishRun = (): void => {
      if (finishedRun || !runner) return;
      finishedRun = true;
      setCollapsedForRun(false);
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
      const result = runner.result();
      const endCfg = scriptHost.getConfig();
      report = buildScriptReport(result, {
        startedAt: startedAtIso,
        finishedAt: new Date().toISOString(),
        waveConfigStart: runConfigStart ? { ...runConfigStart } : { ...endCfg },
        waveConfigEnd: { ...endCfg },
      });
      (globalThis as Record<string, unknown>).__inwaveScriptReport = report;
      runBtn.disabled = false;
      runBtn.textContent = "Run script";
      runBtn.style.opacity = "1";
      stopBtn.disabled = true;
      stopBtn.style.opacity = "0.5";
      const ok = report.run.status === "completed" && report.run.stepsOff === 0;
      scriptState.textContent = report.run.status === "aborted" ? "aborted" : ok ? "pass" : "flagged";
      scriptState.style.color = report.run.status === "aborted" ? "#ffd48a" : ok ? "#a7e3c0" : "#ff9b8a";
      summary.textContent = `${report.run.status === "aborted" ? "Stopped" : ok ? "Complete" : "Complete — flags"} · ${report.run.stepsOk}/${report.run.stepsTotal} steps ok · ${report.run.stepsOff} flagged off · ${report.run.durationSec.toFixed(1)}s`;
      offLine.textContent =
        report.run.offSteps.length > 0
          ? `Off: ${report.run.offSteps.map((o) => `[${o.index}] ${o.label}`).join("; ")}`
          : "";
      setExportEnabled(true);
      renderRows();
      if (rowsEl.scrollHeight > rowsEl.clientHeight) rowsEl.scrollTop = rowsEl.scrollHeight;
    };

    const poll = (): void => {
      if (!runner) return;
      renderRows();
      if (!runner.running) finishRun();
    };

    runBtn.addEventListener("click", () => {
      if (runner && runner.running) return;
      if (seedTimer !== null) {
        window.clearTimeout(seedTimer);
        seedTimer = null;
      }
      const cfg = currentConfig();
      hourValue.textContent = cfg.hour.toFixed(1);
      runConfigStart = { ...cfg };
      startedAtIso = new Date().toISOString();
      try {
        runner = scriptHost.startScript(cfg);
      } catch {
        runner = null;
        summary.textContent = "Script harness failed to start.";
        return;
      }
      finishedRun = false;
      report = null;
      setCollapsedForRun(true);
      setExportEnabled(false);
      runBtn.disabled = true;
      runBtn.textContent = "Running…";
      runBtn.style.opacity = "0.6";
      stopBtn.disabled = false;
      stopBtn.style.opacity = "1";
      offLine.textContent = "";
      summary.textContent = "Running full loop…";
      renderRows();
      if (pollTimer !== null) window.clearInterval(pollTimer);
      pollTimer = window.setInterval(poll, 100);
    });

    stopBtn.addEventListener("click", () => {
      if (!runner || !runner.running) return;
      scriptHost.stopScript();
      if (runner.running) runner.abort();
      finishRun();
    });

    copyFeedback.addEventListener("click", () => {
      if (!report) return;
      copyText(formatScriptFeedback(report), copyFeedback, "Copy feedback");
    });
    copyJson.addEventListener("click", () => {
      if (!report) return;
      copyText(JSON.stringify(report, null, 2), copyJson, "Copy JSON");
    });
    downloadJson.addEventListener("click", () => {
      if (!report) return;
      const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `inwave-script-${report.script.id}-${report.run.status}.json`;
      document.body.append(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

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
    controlsEl.append(heading);

    const info = document.createElement("div");
    Object.assign(info.style, {
      fontSize: "10.5px",
      lineHeight: "1.3",
      opacity: "0.55",
      marginBottom: "6px",
    } as Partial<CSSStyleDeclaration>);
    info.textContent = TUNE_GROUP_INFO[group as keyof typeof TUNE_GROUP_INFO] ?? "";
    controlsEl.append(info);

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
      controlsEl.append(row);
    }
  }

  const buttonRow = document.createElement("div");
  Object.assign(buttonRow.style, {
    display: "flex",
    gap: "6px",
    marginTop: "8px",
  } as Partial<CSSStyleDeclaration>);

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
  controlsEl.append(buttonRow);
  panel.append(controlsEl);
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

function copyText(text: string, button: HTMLButtonElement, label: string): void {
  const done = (): void => {
    button.textContent = "Copied";
    window.setTimeout(() => {
      button.textContent = label;
    }, 1200);
  };
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
  } else {
    fallbackCopy(text, done);
  }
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
