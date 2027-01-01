import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  PERFECT_SCRIPT_NAME,
  PERFECT_WAVE_SPEC,
  SCRIPT_DT,
  createPerfectWave,
  createPerfectWaveField,
  formatScriptReport,
  runPerfectWaveScript,
} from "../src/script-test.ts";

test("?script=perfect-wave harness: deterministic perfect wave passes every step", () => {
  const report = runPerfectWaveScript();
  assert.equal(report.script, PERFECT_SCRIPT_NAME);
  assert.equal(report.ok, true, `failures:\n${formatScriptReport(report).filter((l) => l.startsWith("FAIL")).join("\n")}`);
  assert.equal(report.failed, 0);
  assert.equal(report.passed, report.checks.length);
  assert.ok(report.steps.length >= 25, `expected a full movement script, got ${report.steps.length} steps`);
  assert.ok(report.checks.length >= report.steps.length * 4, "every step asserts state, heading, gaze and more");
  assert.equal(report.simSeconds > 60, true, `simulated ${report.simSeconds}s`);

  // Every scripted step asserts state, heading and gaze explicitly (plus invariants).
  for (const step of report.steps) {
    assert.equal(step.passed, true, `step ${step.id} failed`);
    const aspects = new Set(step.checks.map((c) => c.aspect));
    assert.ok(aspects.has("state"), `${step.id} missing state assertion`);
    assert.ok(aspects.has("heading"), `${step.id} missing heading assertion`);
    assert.ok(aspects.has("gaze"), `${step.id} missing gaze assertion`);
    assert.ok(aspects.has("invariant"), `${step.id} missing invariant assertion`);
  }
});

test("harness covers every surfing movement", () => {
  const report = runPerfectWaveScript();
  const ids = new Set(report.steps.map((s) => s.id));
  const requiredSteps = [
    "lineup",
    "paddle-out",
    "steer-right",
    "steer-left",
    "sit",
    "turn",
    "chase",
    "look-back",
    "catch",
    "pop-up",
    "look-up",
    "look-down",
    "look-right",
    "look-left",
    "ride-exit",
    "recover",
    "miss",
    "wipeout",
    "wipeout-recover",
  ];
  for (const id of requiredSteps) assert.ok(ids.has(id), `missing scripted step ${id}`);
  // Angled takeoff is asserted explicitly on both the look-back and catch steps.
  const catchStep = report.steps.find((s) => s.id === "catch");
  assert.ok(catchStep, "catch step present");
  assert.match(catchStep.label, /angled takeoff/i);
  assert.ok(
    catchStep.checks.some((c) => /angled takeoff/i.test(c.name) && c.pass),
    "angled takeoff check present and passing",
  );
  // After pop-up the up/down drags are camera-only (they tilt the gaze
  // without trim and never lie the rider prone), while a lateral swipe moves
  // the look: the camera follows it and the body/route follow it only at the
  // board+wave derived alignment rate. The look is steered back explicitly -
  // the model adds no auto re-centre. Wipeout rolls and recovers prone.
  assert.ok(report.checks.some((c) => /camera look-up only/.test(c.name) && c.pass));
  assert.ok(report.checks.some((c) => /down swipe keeps standing/.test(c.name) && c.pass));
  assert.ok(report.checks.some((c) => /head-only look right/.test(c.name) && c.pass));
  assert.ok(report.checks.some((c) => /look only steers at the alignment rate/.test(c.name) && c.pass));
  assert.ok(report.checks.some((c) => /look steered back explicitly/.test(c.name) && c.pass));
  assert.ok(report.checks.some((c) => /full roll under wave/.test(c.name) && c.pass));
  assert.ok(report.checks.some((c) => /no auto paddle-back/.test(c.name) && c.pass));
});

test("harness is deterministic across repeated runs", () => {
  const a = runPerfectWaveScript();
  const b = runPerfectWaveScript();
  assert.deepEqual(b, a, "same wave + same inputs + same fixed dt must yield identical checks");
  assert.deepEqual(formatScriptReport(b), formatScriptReport(a));
});

test("pass/fail report lists every check plus a summary", () => {
  const report = runPerfectWaveScript();
  const lines = formatScriptReport(report);
  assert.equal(lines.length, report.checks.length + 1);
  assert.match(lines[0], /^\[script=perfect-wave\] PASS \d+\/\d+ checks across \d+ steps/);
  for (let i = 1; i < lines.length; i++) {
    assert.match(lines[i], /^PASS \[/, `unexpected report line: ${lines[i]}`);
  }
});

test("perfect wave field is a fixed single exceptional wave in its visible band", () => {
  const field = createPerfectWaveField();
  const early = field.activeWavesAt(0);
  assert.ok(early.length >= 1, "wave active during the scripted run");
  const wave = early[0];
  assert.equal(wave.id, PERFECT_WAVE_SPEC.id);
  assert.equal(wave.quality, "exceptional");
  assert.equal(wave.peelDir, PERFECT_WAVE_SPEC.peelDir);
  assert.deepEqual(createPerfectWave(), createPerfectWave());
  assert.equal(SCRIPT_DT, 1 / 60);
  // Once the crest leaves the visible band the field drops it (gentle ride exit).
  assert.equal(field.activeWavesAt(120).length, 0);
});

test("?script=perfect-wave is wired in main.ts as a lazy harness hook", async () => {
  const main = await readFile("src/main.ts", "utf8");
  assert.match(main, /search\.get\("script"\)/);
  assert.match(main, /scriptName === "perfect-wave"/);
  assert.match(main, /import\("\.\/script-test\.ts"\)/);
  assert.match(main, /runPerfectWaveScript\(\)/);
  assert.match(main, /formatScriptReport\(report\)/);
  assert.match(main, /__inwaveScript/);
  assert.match(main, /panel\.id = "script-report"/);
});
