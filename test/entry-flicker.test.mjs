// Entry flicker regression suite.
//
// Root cause this locks down: WebGL reallocates (and wipes) the drawing
// buffer whenever the canvas size changes - a quality-scale step, a
// device-pixel-ratio change, a CSS size change. A frame that ENDS with a
// wiped buffer is presented as a blank canvas, so the page background
// gradient flashes straight through the 3D scene. On a phone that is exactly
// when the adaptive quality governor steps the scale down: entry is the
// slowest moment (shader compile, texture upload), so the governor fires
// there and every step was a visible flash.
//
// The rules the suite enforces:
//   1. A buffer reallocation happens inside the frame that redraws it.
//   2. The canvas is revealed only after a frame has actually been drawn.
//   3. The pre-paint splash uses the same palette as the scene.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { FrameGate } from "../src/scene.ts";
import { FrameClock, QualityGovernor, displayHex } from "../src/main.ts";
import { paletteAtHour } from "../src/time-color.ts";

// --- Frame gate: the ordering rules ----------------------------------------

test("FrameGate: the canvas may only be revealed after a frame has been drawn", () => {
  const gate = new FrameGate();
  assert.equal(gate.hasRendered, false, "nothing has been drawn yet");
  assert.equal(gate.shouldReveal, false, "must not reveal before the first draw");

  gate.endRenderFrame();
  assert.equal(gate.hasRendered, true);
  assert.equal(gate.shouldReveal, true, "reveal once a frame exists");

  gate.markRevealed();
  assert.equal(gate.revealed, true);
  assert.equal(gate.shouldReveal, false, "reveal happens exactly once");

  gate.endRenderFrame();
  assert.equal(gate.shouldReveal, false, "later frames must not re-reveal");
});

test("FrameGate: a reallocation is bound to the frame that redraws the buffer", () => {
  const gate = new FrameGate();
  assert.equal(gate.beginRenderFrame(), false, "no resize owed");

  // A resize asked for between frames (quality scale / dpr change).
  gate.requestResize();
  assert.equal(gate.resizeOwed, true);
  assert.equal(gate.beginRenderFrame(), true, "the next drawing frame applies it");
  assert.equal(gate.resizeOwed, false, "and the debt is cleared there");
  assert.equal(gate.beginRenderFrame(), false, "applied once, not twice");
});

test("FrameGate: a resize requested after a draw waits for the next drawing frame", () => {
  const gate = new FrameGate();
  gate.endRenderFrame();
  // The governor samples AFTER the render, so the resize is requested late.
  gate.requestResize();
  assert.equal(gate.resizeOwed, true);
  // The frame that asked for it has already drawn: the buffer must not be
  // wiped now, it waits for the next frame that draws.
  assert.equal(gate.hasRendered, true);
  const next = gate.beginRenderFrame();
  assert.equal(next, true, "the next drawing frame applies it");
  assert.equal(gate.resizeOwed, false);
});

// --- The real pipeline: quality governor + scene frame -----------------------

/**
 * A stand-in for the scene that models the WebGL drawing buffer exactly:
 * reallocating it wipes it, drawing it fills it again.
 */
class FakeScene {
  constructor(gate) {
    this.gate = gate;
    this.bufferValid = false;
    this.scale = 1;
    this.allocations = 0;
  }

  /** Mirrors scene.setQualityScale: request, never reallocate. */
  setQualityScale(scale) {
    this.scale = scale;
    this.gate.requestResize();
  }

  /** Mirrors scene.update: reallocate (if owed) then draw. */
  update() {
    if (this.gate.beginRenderFrame()) {
      this.allocations++;
      this.bufferValid = false; // the drawing buffer was wiped
    }
    this.bufferValid = true; // ...and the same frame draws it again
    this.gate.endRenderFrame();
  }
}

/**
 * The old behaviour, kept as the counter-example: setQualityScale resized
 * the buffer immediately, outside the render path.
 */
class LegacyScene extends FakeScene {
  setQualityScale(scale) {
    this.scale = scale;
    this.allocations++;
    this.bufferValid = false; // wiped outside any drawing frame
  }
}

function runPipeline(SceneClass, frameMs) {
  const gate = new FrameGate();
  const scene = new SceneClass(gate);
  const governor = new QualityGovernor();
  const clock = new FrameClock(0);
  let now = 0;
  let blankFrames = 0;
  let revealed = false;

  for (let i = 0; i < 400; i++) {
    now += frameMs;
    const tick = clock.tick(now);
    scene.update();
    // main.ts samples the governor AFTER the render and applies the new
    // scale immediately - this is the path that used to flash.
    if (!tick.stalled && tick.rawMs > 0) {
      const next = governor.sample(tick.rawMs);
      if (next !== null) scene.setQualityScale(next);
    }
    if (!scene.bufferValid) blankFrames++;
    if (!revealed && gate.shouldReveal) {
      revealed = true;
      gate.markRevealed();
    }
  }
  return { blankFrames, allocations: scene.allocations, revealed, governor };
}

test("pipeline: a struggling device never presents a blank canvas", () => {
  // A device that cannot hold 60fps: the governor steps the scale down
  // repeatedly, which is exactly when the flicker was reported.
  const r = runPipeline(FakeScene, 26);
  assert.ok(r.allocations > 0, "the governor must have reallocated at least once");
  assert.ok(r.revealed, "the canvas must be revealed");
  assert.equal(r.blankFrames, 0, `${r.blankFrames} blank frames presented`);
});

test("pipeline: the legacy resize-outside-the-render-path really did flash", () => {
  // The counter-example proves the assertion above has teeth: the old
  // setQualityScale reallocated the buffer outside the render path and every
  // quality step presented a blank canvas.
  const legacy = runPipeline(LegacyScene, 26);
  assert.ok(legacy.allocations > 0, "the legacy path must have reallocated");
  assert.ok(legacy.blankFrames > 0, "the legacy path is expected to flash");
});

test("pipeline: a fast device never reallocates and never blanks", () => {
  const r = runPipeline(FakeScene, 16.7);
  assert.equal(r.allocations, 0, "a healthy device must not resize the buffer");
  assert.equal(r.blankFrames, 0);
  assert.ok(r.revealed);
});

// --- Palette -> splash ------------------------------------------------------

test("displayHex converts the scene palette to the CSS splash colours", () => {
  assert.equal(displayHex(paletteAtHour(12).skyTop), "#2976bd");
  assert.equal(displayHex(paletteAtHour(12).skyHorizon), "#bce2eb");
  assert.equal(displayHex(paletteAtHour(2).skyTop), "#162b4a");
  // A colour outside the palette range must clamp per channel, never overflow.
  assert.equal(displayHex([2, -1, 0]), "#ff0000");
});

// --- Production wiring ------------------------------------------------------

test("scene.ts: the quality scale never reallocates the buffer outside a frame", async () => {
  const src = await readFile("src/scene.ts", "utf8");
  const setter = src.slice(src.indexOf("setQualityScale(scale: number)"), src.indexOf("hasRenderedFrame()"));
  assert.ok(setter.length > 0, "setQualityScale not found");
  assert.ok(!/\bresize\(\)/.test(setter), "setQualityScale must not resize the drawing buffer");
  assert.match(setter, /frameGate\.requestResize\(\)/, "it must request the resize instead");
  assert.match(src, /frameGate\.beginRenderFrame\(\)/, "update() must apply the pending resize");
  assert.match(src, /frameGate\.endRenderFrame\(\)/, "update() must close the rendering frame");
});

test("main.ts: the canvas is revealed only after the scene has drawn a frame", async () => {
  const src = await readFile("src/main.ts", "utf8");
  assert.match(src, /scene\.hasRenderedFrame\(\)/, "main.ts must ask the scene whether it drew");
  const reveal = src.slice(src.indexOf("canvasRevealed = true"), src.indexOf("canvasRevealed = true") + 120);
  assert.match(reveal, /classList\.add\("is-ready"\)/, "the reveal must add the is-ready class");
  // The splash theme comes from the same palette as the scene.
  assert.match(src, /applySplashTheme\(/);
  assert.match(src, /displayHex\(palette\.skyTop\)/);
});

test("index.html: the canvas starts hidden and dissolves in", async () => {
  const html = await readFile("index.html", "utf8");
  assert.match(html, /#scene\s*\{[^}]*opacity:\s*0/s, "the canvas must start transparent");
  assert.match(html, /#scene\.is-ready\s*\{\s*opacity:\s*1;\s*\}/, "the reveal must fade it in");
  assert.match(html, /#scene\s*\{[^}]*transition:\s*opacity/s, "the reveal must be a dissolve, not a cut");
  // The pre-paint splash uses the scene palette, so the entry is a dissolve.
  for (const hex of ["#193248", "#32596b", "#3e7682"]) {
    assert.ok(html.includes(hex), `splash token ${hex} missing`);
  }
});
