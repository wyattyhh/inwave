// Wave-fade clock regression suite.
//
// Defect this locks down: main.ts derived uWaveFade from wall elapsed time
// (`clamp((elapsed - 0.4) / 4)`) even in ?review / ?tune script modes, where
// the authoritative wave time advances with the simulation (up to 12 substeps
// per rendered frame). With synthetic 16.7 ms frames the wave clock advanced
// ~0.2 s/frame while elapsed advanced 0.0167 s/frame, so seated/standing
// captures froze at waveFade 0-0.4 and the sea shader multiplied the whole
// wave field away - a flat sea with no waves. Normal play also hid the already
// peeling opening wave for ~4.4 s. Review/script/still wave time is
// authoritative and must render at waveFade = 1; normal play keeps the calm
// first frame but fades in over a short window (< 1 s).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { WAVE_FADE_IN_SECONDS, waveFadeAt } from "../src/main.ts";

const FRAME = 0.0167;

test("review/script/still modes render the wave field at waveFade 1 from the first frame", () => {
  for (const mode of [
    { review: true },
    { scriptClock: true },
    { still: true },
    { still: true, review: true },
  ]) {
    assert.equal(waveFadeAt(0, mode), 1, `${JSON.stringify(mode)} at elapsed 0`);
    assert.equal(waveFadeAt(0.0835, mode), 1, `${JSON.stringify(mode)} at 5 frames`);
    assert.equal(waveFadeAt(1.67, mode), 1, `${JSON.stringify(mode)} at 100 frames`);
    assert.equal(waveFadeAt(999, mode), 1, `${JSON.stringify(mode)} after long elapsed`);
  }
});

test("review mode after 5 and 100 synthetic frames stays at full wave strength (was 0 / 0.32)", () => {
  // Mirror the capture loop: synthetic 60 Hz rAF timestamps, review steps=12.
  const steps = 12;
  const sampleAfter = (frames) => {
    let elapsed = 0;
    let waveClock = 0;
    let fade = 0;
    for (let i = 0; i < frames; i++) {
      elapsed += FRAME;
      // waveClock advances dtReal per substep (x reviewSteps); waveFade must
      // follow the authoritative wave time, not the unrelated wall elapsed.
      waveClock += FRAME * steps;
      fade = waveFadeAt(elapsed, { review: true, scriptClock: false });
      assert.ok(waveClock > 0);
    }
    return fade;
  };
  assert.equal(sampleAfter(5), 1, "5 frames (~0.08 s elapsed, ~1 s wave time)");
  for (const frames of [80, 100, 120]) {
    assert.equal(sampleAfter(frames), 1, `${frames} frames (old formula gave 0.23-0.40)`);
  }
});

test("normal play starts calm on the first frame and reaches full waves promptly", () => {
  assert.equal(waveFadeAt(0), 0, "first frame is calm sea");
  assert.ok(WAVE_FADE_IN_SECONDS > 0 && WAVE_FADE_IN_SECONDS <= 1, `fade ${WAVE_FADE_IN_SECONDS}s`);
  // Small early values ramp monotonically and stay bounded.
  let prev = 0;
  for (const t of [0, 0.01, 0.05, 0.2, 0.4, 0.6, 0.8, 1.0, 4.4]) {
    const f = waveFadeAt(t);
    assert.ok(f >= 0 && f <= 1, `waveFade(${t}) = ${f} out of range`);
    assert.ok(f >= prev - 1e-12, `waveFade not monotonic at ${t}`);
    prev = f;
  }
  assert.ok(waveFadeAt(0.05) > 0, "fade starts immediately, not after a 0.4 s hold");
  // Old formula: 0.1 at 0.8 s, 0.15 at 1.0 s, 1 only at 4.4 s.
  assert.ok(waveFadeAt(0.8) >= 0.9, `waveFade at 0.8 s = ${waveFadeAt(0.8)}`);
  assert.ok(waveFadeAt(1.0) >= 0.9, `waveFade at 1.0 s = ${waveFadeAt(1.0)}`);
  assert.equal(waveFadeAt(4.4), 1);
});

test("main.ts uses the pure fade clock and exposes waveFade to capture hooks", async () => {
  const main = await readFile("src/main.ts", "utf8");
  assert.match(main, /waveFadeAt\(elapsed,\s*\{\s*still,\s*review,\s*scriptClock\s*\}\)/);
  assert.ok(!/\(elapsed\s*-\s*0\.4\)\s*\/\s*4/.test(main), "old wall-time fade formula must be gone");
  assert.match(main, /reviewState\.waveFade\s*=\s*waveFade/);
  assert.match(main, /__inwaveWaveFade/);
});

test("capture-player-view.mjs waits for waveFade >= 0.99 and refuses faded captures", async () => {
  const capture = await readFile("scripts/capture-player-view.mjs", "utf8");
  assert.match(capture, /fade >= 0\.99/);
  assert.match(capture, /fadeAtCapture < 0\.99/);
  assert.match(capture, /--allow-faded/);
  assert.ok(!/wait:\s*1200/.test(capture), "no arbitrary 1.2 s default wait");
});
