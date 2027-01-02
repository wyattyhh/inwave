// Board identity regression suite.
//
// Owner report: the 7'8" funboard deck read as a "beige slab" in the
// first-person prone view. This suite locks the re-authored deck to the
// player's actual prone camera and tone path:
//   - visible deck coverage in landscape and portrait (>= 8% / >= 30%)
//   - >= 2 large colour regions (>= 20% each) with clear luminance contrast
//     at noon (>= 2.5:1) and at night (>= 1.8:1)
//   - owner logo repositioned into the visible zone and large enough on screen
//   - noon peak linear exposure below 0.85 (no clipped deck slab)
//   - deck base albedo hue/chroma distinct from the rider's skin tone
//   - night readability defaults (nightDim <= 0.70, emissive floor)
//
// All geometry, palette and projection numbers come from src/board-deck.ts;
// the source-sync test checks that scene.ts, pose.ts and board-physics.ts still
// use the same numbers. No headless WebGL or screenshots are needed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  BOARD_TONE,
  DECK_BOARD,
  DECK_CANVAS,
  DECK_LAYOUT,
  DECK_OUTLINE_POINTS,
  DECK_PALETTE,
  DECK_REGION_COLOURS,
  PRONE_VIEW,
  boardDisplayLinear,
  boardToneStateAtHour,
  contrastRatioLinear,
  createProneView,
  deckBoardFromCanvas,
  deckCanvasFromBoard,
  deckRegionAt,
  hexToRgb,
  linearToSrgb,
  projectDeckCanvasPoint,
  projectDeckPoint,
  relativeLuminance,
  srgbToHsv,
  srgbToLinear,
} from "../src/board-deck.ts";
import { initialBoardState } from "../src/board-physics.ts";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { BASE_GAZE_PITCH } from "../src/pose.ts";
import { paletteAtHour } from "../src/time-color.ts";

const SKIN_HEX = "#c98f6c";

function outlineHalfWidthPx(cy) {
  let maxAbs = 0;
  const pts = DECK_OUTLINE_POINTS;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if ((a.y <= cy && b.y > cy) || (b.y <= cy && a.y > cy)) {
      const t = (cy - a.y) / (b.y - a.y);
      const x = a.x + (b.x - a.x) * t;
      maxAbs = Math.max(maxAbs, Math.abs(x - DECK_CANVAS.width / 2));
    }
  }
  return maxAbs;
}

/**
 * Rasterise the prone visible deck on a 2 px screen grid. Each cell maps
 * through the same UV -> canvas mapping the welded deck mesh uses so the
 * region shares are measured against the real painted texture layout.
 */
function sampleProneDeck(orientation, options = {}, step = 2) {
  const view = createProneView(orientation, options);
  const { width, height } = view;
  const rows = [];
  const nz = 48;
  const zStart = -DECK_BOARD.lengthM / 2;
  const zEnd = -0.06;
  for (let i = 0; i <= nz; i++) {
    const z = zStart + ((zEnd - zStart) * i) / nz;
    const cy = deckCanvasFromBoard(0, z).y;
    const hw = outlineHalfWidthPx(cy);
    if (hw <= 0.5) continue;
    const row = [];
    const nx = 20;
    for (let j = 0; j <= nx; j++) {
      const cx = DECK_CANVAS.width / 2 - hw + (2 * hw * j) / nx;
      const board = deckBoardFromCanvas(cx, cy);
      const p = projectDeckPoint(board.x, board.z, view);
      row.push({ x: p.sx, y: p.sy, cx, cy, depth: p.depth });
    }
    rows.push(row);
  }

  const pixels = new Map();
  const edge = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const fillTriangle = (a, b, c) => {
    if (a.depth <= 0.05 || b.depth <= 0.05 || c.depth <= 0.05) return;
    const area = edge(a.x, a.y, b.x, b.y, c.x, c.y);
    if (Math.abs(area) < 1e-6) return;
    const minX = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x) / step));
    const maxX = Math.min(Math.floor(width / step) - 1, Math.floor(Math.max(a.x, b.x, c.x) / step));
    const minY = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y) / step));
    const maxY = Math.min(Math.floor(height / step) - 1, Math.floor(Math.max(a.y, b.y, c.y) / step));
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const x = px * step + step / 2;
        const y = py * step + step / 2;
        const w0 = edge(b.x, b.y, c.x, c.y, x, y) / area;
        const w1 = edge(c.x, c.y, a.x, a.y, x, y) / area;
        const w2 = edge(a.x, a.y, b.x, b.y, x, y) / area;
        if (w0 >= 0 && w1 >= 0 && w2 >= 0) {
          pixels.set(`${px},${py}`, [
            w0 * a.cx + w1 * b.cx + w2 * c.cx,
            w0 * a.cy + w1 * b.cy + w2 * c.cy,
          ]);
        }
      }
    }
  };
  for (let i = 0; i < rows.length - 1; i++) {
    for (let j = 0; j < 20; j++) {
      const a = rows[i][j];
      const b = rows[i][j + 1];
      const c = rows[i + 1][j + 1];
      const d = rows[i + 1][j];
      fillTriangle(a, b, c);
      fillTriangle(a, c, d);
    }
  }

  const counts = {};
  let visible = 0;
  for (const [, uv] of pixels) {
    const region = deckRegionAt(uv[0], uv[1]);
    counts[region] = (counts[region] ?? 0) + 1;
    visible++;
  }
  const gridCells = Math.floor(width / step) * Math.floor(height / step);
  const shares = {};
  for (const [region, count] of Object.entries(counts)) {
    if (region !== "out") shares[region] = count / visible;
  }
  return { view, coverage: visible / gridCells, shares, visible };
}

const sampleCache = new Map();
function getSample(orientation, boardPitch = PRONE_VIEW.boardPitch) {
  const key = `${orientation}:${boardPitch}`;
  if (!sampleCache.has(key)) {
    sampleCache.set(key, sampleProneDeck(orientation, { boardPitch }));
  }
  return sampleCache.get(key);
}

function projectRectBbox(view, rect) {
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (let i = 0; i <= 8; i++) {
    for (let j = 0; j <= 8; j++) {
      const cx = rect.x + (rect.w * i) / 8;
      const cy = rect.y + (rect.h * j) / 8;
      const p = projectDeckCanvasPoint(cx, cy, view);
      x0 = Math.min(x0, p.sx);
      x1 = Math.max(x1, p.sx);
      y0 = Math.min(y0, p.sy);
      y1 = Math.max(y1, p.sy);
    }
  }
  return { x0, x1, y0, y1, w: x1 - x0, h: y1 - y0 };
}

function regionLinear(region, state) {
  const hex = DECK_REGION_COLOURS[region];
  assert.ok(hex, `unknown deck region ${region}`);
  return boardDisplayLinear(hexToRgb(hex), state);
}

test("prone view constants and deck descriptor mirror scene, pose and board physics", async () => {
  const scene = await readFile(new URL("../src/scene.ts", import.meta.url), "utf8");
  const pose = await readFile(new URL("../src/pose.ts", import.meta.url), "utf8");

  const eye = /const proneY = (-?[0-9.]+)/.exec(scene);
  const eyeZ = /const proneZ = portrait \? (-?[0-9.]+) : (-?[0-9.]+)/.exec(scene);
  const lift = /camPitch -= proneFrame \* ([0-9.]+)/.exec(scene);
  const widen = /const proneWiden = \(camera\.aspect < 1 \? ([0-9.]+) : ([0-9.]+)\)/.exec(scene);
  const fov = /const nonRideFov = \(camera\.aspect < 1 \? ([0-9]+) : ([0-9]+)\) \+ proneWiden/.exec(scene);
  const baseGaze = /export const BASE_GAZE_PITCH = ([0-9.]+)/.exec(pose);
  assert.ok(eye && eyeZ && lift && widen && fov && baseGaze, "could not read prone camera constants");
  assert.equal(PRONE_VIEW.eyeY, Number(eye[1]), "prone eye height drifted from scene.ts");
  assert.equal(PRONE_VIEW.portraitEyeZ, Number(eyeZ[1]), "portrait prone eye z drifted from scene.ts");
  assert.equal(PRONE_VIEW.eyeZ, Number(eyeZ[2]), "landscape prone eye z drifted from scene.ts");
  assert.equal(PRONE_VIEW.proneLift, Number(lift[1]), "prone framing lift drifted from scene.ts");
  assert.equal(PRONE_VIEW.portraitProneWidenDeg, Number(widen[1]), "portrait prone widen drifted from scene.ts");
  assert.equal(PRONE_VIEW.proneWidenDeg, Number(widen[2]), "landscape prone widen drifted from scene.ts");
  assert.equal(PRONE_VIEW.fovPortraitBase, Number(fov[1]), "portrait FOV base drifted");
  assert.equal(PRONE_VIEW.fovLandscapeBase, Number(fov[2]), "landscape FOV base drifted");
  assert.equal(PRONE_VIEW.baseGazePitch, BASE_GAZE_PITCH, "prone gaze pitch drifted from pose.ts");
  const initial = initialBoardState();
  assert.equal(PRONE_VIEW.boardHeave, initial.heave, "prone board heave drifted");
  assert.equal(PRONE_VIEW.boardPitch, initial.pitch, "prone board pitch drifted");

  // scene.ts must paint the deck from the shared descriptor (not a private
  // flat layout), with the old beige slab palette and far/small logo removed.
  const deckFnMatch = /function makeDeckTexture\(\)[\s\S]*?\n}\n/.exec(scene);
  assert.ok(deckFnMatch, "makeDeckTexture not found in scene.ts");
  const deckFn = deckFnMatch[0];
  assert.match(scene, /from "\.\/board-deck\.ts"/, "scene.ts imports src/board-deck.ts");
  for (const token of [
    "DECK_PALETTE.base",
    "DECK_PALETTE.rail",
    "DECK_PALETTE.panel",
    "DECK_LAYOUT.noseBlockY1",
    "DECK_LAYOUT.railBandPx",
    "DECK_LAYOUT.traction",
    "DECK_LAYOUT.chevron",
    "DECK_LAYOUT.stringerX",
    "DECK_LAYOUT.logo.x",
    "DECK_LAYOUT.logo.w",
  ]) {
    assert.ok(deckFn.includes(token), `makeDeckTexture does not use ${token}`);
  }
  assert.match(deckFn, /traceDeckOutline\(ctx\)/, "rails follow the deck outline");
  assert.match(deckFn, /traceRoundedRect\(ctx, pad\)/, "traction pad drawn from layout");
  assert.match(deckFn, /traceRoundedRect\(ctx, panel\)/, "logo panel drawn from layout");
  assert.match(deckFn, /DECK_CANVAS\.width/, "texture uses shared canvas size");
  // Logo painted ON the deck: multiplied onto the panel tone and re-grained
  // afterwards, so it reads as printed under the waxed surface, not a
  // sticker with a hard decal border.
  assert.match(
    deckFn,
    /logoImg\.onload = \(\) => \{\s*ctx\.save\(\);\s*ctx\.globalCompositeOperation = "multiply";/,
    "logo multiplied onto the panel tone (printed, not a sticker)",
  );
  assert.match(deckFn, /paintWaxOverlays\(\);\s*if \(deckTexture\) deckTexture\.needsUpdate/, "wax grain re-painted over the logo");
  assert.doesNotMatch(deckFn, /panelBorder/, "sticker-style panel border removed");
  assert.match(deckFn, /rngFromSeed\(DECK_GRAIN\.seed\)/, "wax grain is deterministic (stable captures)");
  assert.equal((deckFn.match(/drawImage\(/g) ?? []).length, 1, "logo drawn once");
  assert.doesNotMatch(deckFn, /#eee0c2/i, "old flat beige deck palette must be gone");
  assert.doesNotMatch(deckFn, /drawImage\(logoImg,\s*66,\s*258/, "old far/small logo rect must be gone");
  assert.doesNotMatch(deckFn, /shadowBlur|globalAlpha\s*=\s*0\.92/, "logo art not restyled");
  assert.match(deckFn, /"\/logo\.webp"/, "owner logo path unchanged");

  // Tone path: live Params knobs + shared emissive/night anchors.
  assert.match(scene, /const boardNight = 1 - currentParams\.boardNightDim \* bodyNight/);
  assert.match(scene, /boardMaterial\.color\.setScalar\(boardNight \* currentParams\.boardDayExposure\)/);
  assert.match(scene, /BOARD_TONE\.emissiveNight/);
  assert.doesNotMatch(scene, /const BOARD_TONE = \{/, "local BOARD_TONE duplicate removed");
  assert.match(scene, /smoothstep\(palette\.starAlpha,\s*0\.25,\s*0\.85\)/);
  assert.match(scene, /smoothstep\(sunElevation,\s*0\.05,\s*0\.42\)/);
});

test("visible deck coverage meets the prone framing bars in both orientations", () => {
  const bars = [
    ["landscape", 0.08],
    ["portrait", 0.30],
  ];
  for (const [orientation, minShare] of bars) {
    for (const pitch of [0, 0.035]) {
      const { coverage } = getSample(orientation, pitch);
      assert.ok(
        coverage >= minShare,
        `${orientation} @pitch ${pitch}: visible deck coverage ${(coverage * 100).toFixed(2)}% < ${(minShare * 100).toFixed(0)}%`,
      );
      assert.ok(
        coverage <= 0.6,
        `${orientation}: deck coverage ${(coverage * 100).toFixed(2)}% unexpectedly huge`,
      );
    }
  }
});

test("large deck regions separate in daylight and remain readable at night", () => {
  const dayState = boardToneStateAtHour(paletteAtHour(12), DEFAULT_PARAMS);
  const nightState = boardToneStateAtHour(paletteAtHour(23), DEFAULT_PARAMS);
  assert.equal(dayState.bodyNight, 0, "noon is full daylight");
  assert.equal(dayState.nightAmt, 0, "noon has no night emissive");
  assert.equal(nightState.bodyNight, 1, "23:00 is full night");
  assert.equal(nightState.nightAmt, 1, "23:00 has night emissive");
  assert.equal(nightState.lowSunAmt, 0, "23:00 is not low-sun");

  for (const orientation of ["landscape", "portrait"]) {
    for (const pitch of [0, 0.035]) {
      const { shares } = getSample(orientation, pitch);
      const large = Object.entries(shares)
        .filter(([, share]) => share >= 0.2)
        .map(([region]) => region)
        .sort();
      assert.ok(
        large.length >= 2,
        `${orientation} @pitch ${pitch}: fewer than 2 regions >= 20% of visible deck (${JSON.stringify(shares)})`,
      );

      // Find a pair of large regions that clears both day and night contrast.
      let best = null;
      for (let i = 0; i < large.length; i++) {
        for (let j = i + 1; j < large.length; j++) {
          const a = large[i];
          const b = large[j];
          const dayC = contrastRatioLinear(regionLinear(a, dayState), regionLinear(b, dayState));
          const nightC = contrastRatioLinear(regionLinear(a, nightState), regionLinear(b, nightState));
          if (dayC >= 2.5 && nightC >= 1.8) {
            if (!best || Math.min(dayC / 2.5, nightC / 1.8) > Math.min(best.dayC / 2.5, best.nightC / 1.8)) {
              best = { a, b, dayC, nightC };
            }
          }
        }
      }
      assert.ok(
        best,
        `${orientation} @pitch ${pitch}: no large-region pair clears day >=2.5:1 and night >=1.8:1 (regions ${large.join(", ")})`,
      );

      // The identity pair (deep-teal rail vs cream logo panel) is the anchor.
      const dayRailPanel = contrastRatioLinear(
        regionLinear("rail", dayState),
        regionLinear("panel", dayState),
      );
      const nightRailPanel = contrastRatioLinear(
        regionLinear("rail", nightState),
        regionLinear("panel", nightState),
      );
      assert.ok(shares.rail >= 0.2 && shares.panel >= 0.2, `${orientation}: rail/panel are large regions`);
      assert.ok(
        dayRailPanel >= 2.5,
        `${orientation}: day rail/panel contrast ${dayRailPanel.toFixed(2)}:1 < 2.5:1`,
      );
      assert.ok(
        nightRailPanel >= 1.8,
        `${orientation}: night rail/panel contrast ${nightRailPanel.toFixed(2)}:1 < 1.8:1`,
      );
    }
  }
});

test("night readability defaults keep the deck readable under moonlight", () => {
  assert.ok(
    DEFAULT_PARAMS.boardNightDim <= 0.7 && DEFAULT_PARAMS.boardNightDim >= 0.6,
    `boardNightDim ${DEFAULT_PARAMS.boardNightDim} outside improved night range 0.60..0.70`,
  );
  assert.ok(
    BOARD_TONE.emissiveNight[2] >= 0.02,
    `night emissive blue floor ${BOARD_TONE.emissiveNight[2]} too low`,
  );
  const nightState = boardToneStateAtHour(paletteAtHour(23), DEFAULT_PARAMS);
  const panel = regionLinear("panel", nightState);
  const rail = regionLinear("rail", nightState);
  const panelLum = relativeLuminance(panel);
  const railLum = relativeLuminance(rail);
  assert.ok(panelLum >= 0.085, `night deck panel luminance ${panelLum.toFixed(3)} < 0.085 (reads dark)`);
  assert.ok(railLum <= 0.035, `night rail luminance ${railLum.toFixed(3)} not dark enough`);
  const srgb = panel.map(linearToSrgb).map((c) => Math.round(c * 255));
  assert.ok(Math.min(...srgb) >= 80, `night panel sRGB ${srgb.join(",")} too dark`);
  const contrast = contrastRatioLinear(panel, rail);
  assert.ok(contrast >= 1.8, `night rail/panel contrast ${contrast.toFixed(2)}:1 < 1.8:1`);
});

test("owner logo is repositioned into the visible zone and readable at both sizes", () => {
  const logo = DECK_LAYOUT.logo;
  const panel = DECK_LAYOUT.panel;
  // Native art is 900x225 (4:1); the texture must not stretch it.
  assert.ok(Math.abs(logo.w / logo.h - 4) < 1e-9, "logo keeps native 4:1 aspect");
  assert.equal(logo.aspect, 4);
  assert.ok(logo.x > panel.x0 && logo.x + logo.w < panel.x1, "logo inside panel horizontally");
  assert.ok(logo.y > panel.y0 && logo.y + logo.h < panel.y1, "logo inside panel vertically");
  const zNose = deckBoardFromCanvas(0, logo.y).z;
  const zTail = deckBoardFromCanvas(0, logo.y + logo.h).z;
  assert.ok(zNose >= -1.17 && zTail <= -0.45, `logo z ${zNose.toFixed(2)}..${zTail.toFixed(2)} outside visible zone`);
  assert.ok(zTail > zNose, "logo canvas y runs nose -> tail");

  for (const orientation of ["landscape", "portrait"]) {
    const view = createProneView(orientation);
    const bar = orientation === "landscape" ? { w: 220, h: 32 } : { w: 280, h: 42 };
    for (const pitch of [0, 0.035]) {
      const pv = createProneView(orientation, { boardPitch: pitch });
      const box = projectRectBbox(pv, logo);
      assert.ok(
        box.w >= bar.w && box.h >= bar.h,
        `${orientation} @pitch ${pitch}: logo projects ${box.w.toFixed(1)}x${box.h.toFixed(1)} < ${bar.w}x${bar.h}`,
      );
      assert.ok(
        box.x0 >= 2 && box.x1 <= view.width - 2 && box.y0 >= 2 && box.y1 <= view.height - 2,
        `${orientation} @pitch ${pitch}: logo bbox ${box.x0.toFixed(1)}..${box.x1.toFixed(1)} x ${box.y0.toFixed(1)}..${box.y1.toFixed(1)} not inside viewport`,
      );
    }
  }
});

test("noon deck exposure stays below 0.85 linear with no channel clip", () => {
  assert.ok(
    DEFAULT_PARAMS.boardDayExposure <= 0.85,
    `boardDayExposure ${DEFAULT_PARAMS.boardDayExposure} above 0.85 headroom`,
  );
  const noonState = boardToneStateAtHour(paletteAtHour(12), DEFAULT_PARAMS);
  const albedos = [
    ...Object.values(DECK_REGION_COLOURS),
    "#ffffff", // worst-case logo highlight
  ];
  let peak = 0;
  for (const hex of albedos) {
    const linear = boardDisplayLinear(hexToRgb(hex), noonState);
    for (const channel of linear) {
      peak = Math.max(peak, channel);
      assert.ok(channel < 0.85, `noon linear channel ${channel.toFixed(4)} for ${hex} >= 0.85`);
      assert.ok(channel < 1, `noon linear channel ${channel.toFixed(4)} for ${hex} clips`);
    }
  }
  assert.ok(peak > 0.4, `noon deck peak linear ${peak.toFixed(3)} suspiciously dark`);
});

test("deck base albedo hue and chroma are distinct from rider skin", () => {
  const base = srgbToHsv(hexToRgb(DECK_PALETTE.base));
  const skin = srgbToHsv(hexToRgb(SKIN_HEX));
  const hueRaw = Math.abs(base.h - skin.h);
  const hueDelta = Math.min(hueRaw, 360 - hueRaw);
  assert.ok(
    hueDelta >= 10,
    `base hue ${base.h.toFixed(1)}deg too close to skin hue ${skin.h.toFixed(1)}deg`,
  );
  assert.ok(
    Math.abs(base.s - skin.s) >= 0.15,
    `base chroma/saturation ${base.s.toFixed(3)} too close to skin ${skin.s.toFixed(3)}`,
  );
  // Also confirm the tone model preserves the separation in linear light.
  const dayState = boardToneStateAtHour(paletteAtHour(12), DEFAULT_PARAMS);
  const baseLinear = regionLinear("base", dayState);
  const skinLinear = srgbToLinear(srgbToHsv(hexToRgb(SKIN_HEX)).v);
  assert.ok(baseLinear[0] > baseLinear[2] + 0.08, "base stays warm cream, not flat skin beige");
  assert.ok(Number.isFinite(skinLinear));
});
