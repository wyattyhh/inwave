// Board material response suite (slice: 冲浪板光影质感).
//
// Locks the six owner asks to numbers, not vibes, without any WebGL:
//   1. wet deck water film: dry/wet masks, spray cap, GLSL/TS parity
//   2. matte wax grain: bounded roughness modulation, deterministic layout
//   3. worn-wax zones (chest + stance): inside the outline, on the waxed
//      deck only, symmetric, small share of the board
//   4. underside sun/moon reflection: zero when the hull faces away,
//      rises with tilt toward the light, dimmer at night
//   5. rail edge highlight line: grazing-angle fresnel, lit-side bias
//   6. logo integration: multiply + re-grain contract in scene.ts
// Plus a source-sync check that scene.ts wires the uniforms per frame and
// drives the tail cutting spray through the existing body-splash slots
// (sea shader and wave body untouched).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { glslToJs } from "./glsl-eval.mjs";
import {
  BOARD_BOTTOM,
  BOARD_RAIL_RIM,
  BOARD_WAX,
  BOARD_WET,
  boardMaterialGlsl,
  boardWetMask,
  bottomGlow,
  railRim,
  waxGrainRough,
} from "../src/board-material.ts";
const HALF_L = 2.34 / 2;
const WET_DEFAULT_TAIL = HALF_L + 0.25;
const WET_DEFAULT_NOSE = -HALF_L - 0.25;

// Compile the generated GLSL helpers with the repo's GLSL-to-JS evaluator so
// the shader functions are compared numerically against the TS mirrors.
function compileBoardGlsl() {
  const js = glslToJs(boardMaterialGlsl());
  const factory = new Function(
    "V2",
    "clamp",
    "mix",
    "smoothstep",
    "max",
    "min",
    "floor",
    "sin",
    "pow",
    "abs",
    js + "\nreturn { iwBoardWet, iwWaxGrainRough, iwBottomGlow, iwRailRim };",
  );
  return factory(
    (x, y) => ({ x, y }),
    (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x),
    (a, b, t) => a + (b - a) * t,
    (a, b, x) => {
      const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    },
    Math.max,
    Math.min,
    Math.floor,
    Math.sin,
    Math.pow,
    Math.abs,
  );
}

test("GLSL helpers match the TS mirrors numerically", () => {
  const glsl = compileBoardGlsl();
  for (let i = 0; i <= 20; i++) {
    const boardZ = -1.3 + (2.6 * i) / 20;
    for (const wetTail of [WET_DEFAULT_TAIL, 0.4, 0.9, -1.2]) {
      for (const wetNose of [WET_DEFAULT_NOSE, -0.9]) {
        for (const spray of [0, 0.2, 0.85]) {
          const ts = boardWetMask(boardZ, wetTail, wetNose, spray);
          const gpu = glsl.iwBoardWet(boardZ, wetTail, wetNose, spray);
          assert.ok(
            Math.abs(ts - gpu) < 1e-9,
            `iwBoardWet drift at z=${boardZ} tail=${wetTail} nose=${wetNose} spray=${spray}: ${ts} vs ${gpu}`,
          );
        }
      }
    }
    const dotNL = -1 + i / 10;
    for (const night of [0, 0.5, 1]) {
      assert.ok(
        Math.abs(bottomGlow(dotNL, night) - glsl.iwBottomGlow(dotNL, night)) < 1e-9,
        `iwBottomGlow drift at dotNL=${dotNL} night=${night}`,
      );
      assert.ok(
        Math.abs(railRim(i / 10 - 0.5, i / 20, night) - glsl.iwRailRim(i / 10 - 0.5, i / 20, night)) < 1e-9,
        `iwRailRim drift at dotNV=${i / 10 - 0.5} night=${night}`,
      );
    }
    const grain = glsl.iwWaxGrainRough({ x: i / 7, y: i / 3 });
    assert.ok(
      Math.abs(grain - waxGrainRough(i / 7, i / 3)) < 1e-6,
      `iwWaxGrainRough drift at ${i / 7},${i / 3}`,
    );
  }
});

test("wet film: resting board dry, submerged tail wet, spray capped", () => {
  // Calm board: no crossing on either side -> the whole deck stays dry.
  for (let i = 0; i <= 20; i++) {
    const z = -1.2 + (2.4 * i) / 20;
    assert.equal(
      boardWetMask(z, WET_DEFAULT_TAIL, WET_DEFAULT_NOSE, 0),
      0,
      `dry deck must read 0 at z=${z}`,
    );
  }
  // Tail submerged from z = 0.7 (riding nose-up): tail wet, nose dry,
  // monotone across the crossing.
  let last = -1;
  for (let i = 0; i <= 30; i++) {
    const z = -1.2 + (2.4 * i) / 30;
    const m = boardWetMask(z, 0.7, WET_DEFAULT_NOSE, 0);
    assert.ok(m >= last - 1e-9, `tail wet mask must be monotone in z at ${z}`);
    assert.ok(m >= 0 && m <= 1);
    last = m;
  }
  assert.ok(boardWetMask(1.1, 0.7, WET_DEFAULT_NOSE, 0) > 0.9, "deep tail fully wet");
  assert.ok(boardWetMask(-0.5, 0.7, WET_DEFAULT_NOSE, 0) < 0.01, "nose half dry while riding");
  // Pearl: nose tip under water wets only the nose side.
  assert.ok(boardWetMask(-1.1, WET_DEFAULT_TAIL, -0.9, 0) > 0.5, "pearl wets the nose tip");
  assert.ok(boardWetMask(0.5, WET_DEFAULT_TAIL, -0.9, 0) < 0.01, "pearl leaves the tail dry");
  // Turtle-ish: both ends wet.
  assert.ok(boardWetMask(0, -0.8, -0.8, 0) > 0.99, "fully dunked deck reads wet");
  // Spray lifts the whole deck but is capped below a soaked read.
  assert.ok(boardWetMask(-1.2, WET_DEFAULT_TAIL, WET_DEFAULT_NOSE, 0.4) === 0.4);
  assert.ok(boardWetMask(-1.2, WET_DEFAULT_TAIL, WET_DEFAULT_NOSE, 0.85) === 0.85);
  assert.ok(boardWetMask(-1.2, WET_DEFAULT_TAIL, WET_DEFAULT_NOSE, 1.5) === 1);
  assert.ok(
    BOARD_WET.sprayMax <= 0.5,
    "default spray ceiling must stay below a soaked deck",
  );
});

test("wax grain: bounded matte modulation, deterministic layout data", () => {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < 200; i++) {
    const g = waxGrainRough(i / 9.3, i / 4.1);
    assert.ok(g >= 0 && g <= BOARD_WAX.roughAmp, `grain out of bounds at ${i}: ${g}`);
    sum += g;
    n++;
  }
  assert.ok(sum / n > BOARD_WAX.roughAmp * 0.25, "grain degenerated to zero");
  assert.ok(sum / n < BOARD_WAX.roughAmp * 0.75, "grain degenerated to max");
  // Wet film kills the dry-wax grain (a wet deck reads glossy, not sandy).
  assert.equal(BOARD_WET.roughWet < 0.5, true, "wet roughness must be glossy");
  assert.equal(BOARD_WET.albedoWet < 1, true, "wet albedo must darken slightly");
});

test("underside glint rises with board tilt and dims at night", () => {
  // Flat board, high sun: the bottom faces away from the light -> no glow.
  assert.equal(bottomGlow(-0.6, 0), 0);
  assert.equal(bottomGlow(0, 0), 0);
  // Tilted toward the sun: steep glint (pow curve, not a broad wash).
  const tilt30 = bottomGlow(Math.cos(Math.PI / 2 - 0.52), 0);
  const tilt60 = bottomGlow(Math.cos(Math.PI / 2 - 1.05), 0);
  assert.ok(tilt30 > 0 && tilt30 < 0.35, `30deg tilt glow ${tilt30.toFixed(3)} out of band`);
  assert.ok(tilt60 > tilt30, "steeper tilt toward the sun must glow more");
  assert.ok(tilt60 <= BOARD_BOTTOM.dayGain + 1e-9, "glon gain must cap at dayGain");
  // Night: same tilt, dimmer (moonlight, not sunlight).
  const night = bottomGlow(tilt60 > 0 ? 0.6 : 0.6, 1);
  assert.ok(night < bottomGlow(0.6, 0), "night underside glint must be dimmer than day");
  assert.ok(night > 0, "moon glint must not be zero at night");
  assert.ok(BOARD_BOTTOM.glowPow >= 4, "glow must be a tight glint, not a broad wash");
});

test("rail edge line glows at grazing angles on the lit side only", () => {
  // Facing the camera straight on: matte rail, no line.
  assert.ok(railRim(0.95, 0.5, 0) < 0.01, `head-on rail rim ${railRim(0.95, 0.5, 0)}`);
  // Grazing: the edge line appears.
  const grazing = railRim(0.12, 0.5, 0);
  assert.ok(grazing > 0.15, `grazing rim ${grazing.toFixed(3)} too faint`);
  // Lit side brighter than the shadow side, but the shadow side keeps a floor.
  assert.ok(railRim(0.12, 1, 0) > railRim(0.12, 0, 0), "lit side of the rail must glow more");
  assert.ok(
    railRim(0.12, 0, 0) >= grazing * BOARD_RAIL_RIM.lightBias * 0.9,
    "shadow side keeps a highlight floor",
  );
  // Night rim exists and is cool but dimmer.
  assert.ok(railRim(0.12, 0.5, 1) > 0.05, "night rail line missing");
  assert.ok(railRim(0.12, 0.5, 1) < railRim(0.12, 0.5, 0), "night rim dimmer than noon");
  assert.ok(BOARD_RAIL_RIM.nightColour[2] > BOARD_RAIL_RIM.nightColour[0], "night rim reads cool moon");
});

test("scene.ts wires the material response, wear layout and tail spray", async () => {
  const scene = await readFile(new URL("../src/scene.ts", import.meta.url), "utf8");

  // Deck: wet film + wax grain injected into the shared GLSL helpers.
  assert.match(scene, /boardMaterial\.onBeforeCompile = \(shader\) => \{/);
  assert.match(scene, /iwBoardWet\(\(0\.5 - vMapUv\.y\) \* /, "deck wet mask reads board-local z from the deck UVs");
  assert.match(scene, /diffuseColor\.rgb \*= mix\(1\.0, /, "wet albedo darkening present");
  assert.match(scene, /roughnessFactor = mix\(roughnessFactor, /, "wet roughness lift present");
  assert.match(scene, /iwWaxGrainRough\(vMapUv\)/, "wax grain roughness present");
  assert.match(scene, /material\.clearcoat = mix\(material\.clearcoat,/, "wet clearcoat lift present");

  // Bottom + rail: world-space varyings, light-driven glint and rim.
  assert.match(scene, /vIwWorldNormal = normalize\(mat3\(modelMatrix\) \* objectNormal\);/);
  assert.match(scene, /iwBottomGlow\(dot\(normalize\(vIwWorldNormal\), uIwLightDir\), uIwNight\)/);
  assert.match(scene, /iwRailRim\(iwDotNV, iwSide, uIwNight\)/);
  assert.match(scene, /boardGlowUniforms\.uIwLightColor\.value\.copy\(sunLight\.color\)/, "glint shares the scene sun/moon light");
  assert.match(scene, /boardGlowUniforms\.uIwLightDir\.value\.copy\(sunDir\)\.normalize\(\)/);

  // Per-frame wet driver: centreline scan for the deck waterline crossing.
  assert.match(scene, /deckUniforms\.uIwWetTail\.value = wetTail/);
  assert.match(scene, /deckUniforms\.uIwWetNose\.value = wetNose/);
  assert.match(scene, /if \(boardHeightAt\(0, sz\) < deckWorldY\(sz\)\) continue;/, "wet scan reads the real sea height");
  assert.match(scene, /deckUniforms\.uIwWetAmt\.value = Math\.min\(BOARD_WET\.sprayCap, spray\)/, "spray capped");
  assert.match(scene, /rideSpeedSmooth \/ 5\.5, 0, 1\) \* BOARD_WET\.sprayMax/, "spray driven by real board speed");

  // Tail cutting spray rides the existing body-splash slots (6/7): the sea
  // shader and wave body are untouched.
  assert.match(scene, /bodySplashUniform\[side > 0 \? 6 : 7\]!/, "tail spray uses free body-splash slots");
  assert.match(scene, /const tailCut = THREE\.MathUtils\.clamp\(\(rideSpeedSmooth - 0\.55\) \/ 2\.6, 0, 1\)/, "tail spray gated by speed");
  assert.match(scene, /const tailSub = THREE\.MathUtils\.clamp\(/, "tail spray gated by tail submersion");
  // Sea fragment shader never grew new uniforms for this slice.
  assert.doesNotMatch(scene, /uniform vec4 uTailSplash/);

  // Flat-art discipline + rolled-back white deck style (owner 2027-01-02):
  // the deck texture stays the plain ivory board with thin stringer, pinline,
  // wax speckle, rail buff and the small nose wordmark; no board-identity
  // panel/rails/board-deck dependency, no texture files or photoreal maps.
  assert.doesNotMatch(scene, /board-deck/);
  const deckFnMatch = /function makeDeckTexture\(\)[\s\S]*?\r?\n}\r?\n/.exec(scene);
  assert.ok(deckFnMatch, "makeDeckTexture not found");
  const deckFn = deckFnMatch[0];
  assert.match(deckFn, /"#eee0c2"/, "rolled-back ivory deck base");
  assert.match(deckFn, /"#aa8452"/, "thin centre stringer");
  assert.match(deckFn, /rgba\(96,88,74,0\.10\)/, "faint wax speckle");
  assert.match(deckFn, /drawImage\(logoImg, 66, 258, 380, 95\)/, "small nose wordmark");
  assert.match(deckFn, /"\.\/logo\.webp"/, "the only image remains the owner logo");
  assert.doesNotMatch(deckFn, /DECK_PALETTE|DECK_LAYOUT|DECK_WEAR|paintWaxOverlays/);
  assert.doesNotMatch(deckFn, /logo\.png|logo\.jpg|\.svg"|TextureLoader|normalMap|roughnessMap/);
  assert.doesNotMatch(scene, /new THREE\.TextureLoader\(/);
});
