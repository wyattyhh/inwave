import { test } from "node:test";
import assert from "node:assert/strict";
import { seamlessNoiseChannel } from "../src/audio.ts";

class MockParam {
  constructor(value = 0) {
    this.current = value;
    this.events = [];
  }
  get value() { return this.current; }
  set value(v) { this.current = v; }
  setValueAtTime(v, t) {
    this.events.push({ type: "set", v, t });
    this.current = v;
    return this;
  }
  linearRampToValueAtTime(v, t) {
    this.events.push({ type: "linear", v, t });
    this.current = v;
    return this;
  }
  setTargetAtTime(v, t, tc) {
    this.events.push({ type: "target", v, t, tc });
    this.current = v;
    return this;
  }
  cancelScheduledValues(t) {
    this.events.push({ type: "cancel", t });
    return this;
  }
  cancelAndHoldAtTime(t) {
    this.events.push({ type: "hold", t });
    return this;
  }
}

function makeNode(extra = {}) {
  return {
    connect(dest) { this.dest = dest; return dest; },
    disconnect() { this.dest = null; },
    ...extra,
  };
}

class MockAudioContext {
  static instances = [];
  constructor() {
    this.state = "suspended";
    this.currentTime = 0;
    this.sampleRate = 44100;
    this.destination = makeNode();
    this.gains = [];
    this.filters = [];
    this.sources = [];
    this.oscillators = [];
    this.panners = [];
    this.resumeCount = 0;
    this.suspendCount = 0;
    this.closeCount = 0;
    MockAudioContext.instances.push(this);
  }
  createBuffer(channels, length, sampleRate) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      data,
      copyToChannel(src, ch) { data[ch].set(src); },
    };
  }
  createBufferSource() {
    const node = makeNode({
      buffer: null,
      loop: false,
      playbackRate: new MockParam(1),
      start() { this.started = true; },
      stop() { this.stopped = true; },
    });
    this.sources.push(node);
    return node;
  }
  createGain() {
    const node = makeNode({ gain: new MockParam(1) });
    this.gains.push(node);
    return node;
  }
  createBiquadFilter() {
    const node = makeNode({ type: "lowpass", frequency: new MockParam(350), Q: new MockParam(1), gain: new MockParam(0) });
    this.filters.push(node);
    return node;
  }
  createStereoPanner() {
    const node = makeNode({ pan: new MockParam(0) });
    this.panners.push(node);
    return node;
  }
  createDynamicsCompressor() {
    return makeNode({
      threshold: new MockParam(-24),
      knee: new MockParam(30),
      ratio: new MockParam(12),
      attack: new MockParam(0.003),
      release: new MockParam(0.25),
    });
  }
  createOscillator() {
    const node = makeNode({
      type: "sine",
      frequency: new MockParam(440),
      start() { this.started = true; },
      stop() { this.stopped = true; },
    });
    this.oscillators.push(node);
    return node;
  }
  async resume() { this.resumeCount++; this.state = "running"; }
  async suspend() { this.suspendCount++; this.state = "suspended"; }
  async close() { this.closeCount++; this.state = "closed"; }
}

function installMockAudio() {
  MockAudioContext.instances = [];
  globalThis.window = { AudioContext: MockAudioContext };
}

test("no AudioContext before an explicit enable (user click)", async () => {
  installMockAudio();
  const { createOceanSound } = await import("../src/audio.ts");
  const sound = createOceanSound(0.35);
  assert.equal(MockAudioContext.instances.length, 0, "createOceanSound creates no context");
  sound.update({ swell: 0.9, wash: 0.9, foam: 0.9, wind: 0.7 }, 1 / 60);
  sound.disable();
  sound.setVolume(0.5);
  assert.equal(MockAudioContext.instances.length, 0, "update/disable/volume create no context");
  assert.equal(sound.isRunning(), false);
  sound.dispose();
  assert.equal(MockAudioContext.instances.length, 0);
});

test("toggle lifecycle: smooth fade in/out, exact zero before suspend, clean re-enable", async (t) => {
  installMockAudio();
  t.mock.timers.enable({ apis: ["setTimeout"], now: 0 });
  const { createOceanSound } = await import("../src/audio.ts");
  const sound = createOceanSound(0.35);

  await sound.enable();
  assert.equal(MockAudioContext.instances.length, 1, "one context on first enable");
  const ctx = MockAudioContext.instances[0];
  assert.equal(ctx.state, "running");
  assert.equal(sound.isRunning(), true);
  assert.equal(ctx.sources.length, 3, "bed + air + wind noise beds");
  assert.ok(ctx.gains.length >= 8, "seven band buses + master (plus LFO depths)");

  // Master ramps gently from zero; band gains all use a fixed smoothing time.
  const master = ctx.gains[7].gain;
  assert.equal(master.events[0].type, "hold");
  assert.ok(master.events.some((e) => e.type === "target" && e.v > 0.8 && e.tc > 0.2), "smooth bloom");
  assert.ok(!master.events.some((e) => e.type === "set" && e.v > 0.1), "no instant jump to audible level");
  const bandGains = ctx.gains.slice(0, 7).map((g) => g.gain);
  for (const g of bandGains) {
    assert.ok(g.events.every((e) => e.type === "target" && e.tc > 0.05), "band gains are smoothly scheduled");
  }

  // Update with changing sea state: gains respond continuously, never jump.
  for (let i = 0; i < 120; i++) {
    ctx.currentTime += 1 / 60;
    sound.update({ swell: 0.8, wash: i > 40 ? 0.7 : 0.1, foam: i > 55 ? 0.85 : 0.05, wind: 0.4 }, 1 / 60);
  }
  for (const g of bandGains) {
    const values = g.events.map((e) => e.v);
    assert.ok(values.every(Number.isFinite));
    let maxStep = 0;
    for (let i = 1; i < values.length; i++) maxStep = Math.max(maxStep, Math.abs(values[i] - values[i - 1]));
    assert.ok(maxStep < 0.12, `band target moves in small steps (${maxStep.toFixed(4)})`);
  }

  // Disable: gain ramps to exact zero BEFORE the context is suspended.
  const beforeDisableEvents = master.events.length;
  sound.disable();
  assert.equal(sound.isRunning(), false);
  const ramp = master.events.slice(beforeDisableEvents).find((e) => e.type === "linear" && e.v === 0);
  assert.ok(ramp, "master ramps to exact zero");
  assert.ok(ramp.t <= ctx.currentTime + 1.0, "fade finishes before suspend timer");
  assert.equal(ctx.suspendCount, 0, "context still running during fade-out");
  t.mock.timers.tick(1200);
  assert.equal(ctx.suspendCount, 1, "context suspends after fade completes");
  assert.equal(ctx.state, "suspended");

  // Re-enable: same graph, resumed context, smooth bloom again, no new nodes.
  await sound.enable();
  assert.equal(MockAudioContext.instances.length, 1);
  assert.equal(ctx.resumeCount, 2, "resumed on both enables");
  assert.equal(ctx.state, "running");
  assert.equal(ctx.sources.length, 3);
  assert.equal(sound.isRunning(), true);

  sound.dispose();
  assert.equal(ctx.closeCount, 1);
  assert.ok(ctx.sources.every((s) => s.stopped));
  assert.ok(ctx.oscillators.every((o) => o.stopped));
  assert.equal(sound.isRunning(), false);
});

test("rapid toggling never suspends an enabled context or clicks", async (t) => {
  installMockAudio();
  t.mock.timers.enable({ apis: ["setTimeout"], now: 0 });
  const { createOceanSound } = await import("../src/audio.ts");
  const sound = createOceanSound();

  await sound.enable();
  const ctx = MockAudioContext.instances[0];
  sound.disable();
  await sound.enable();
  t.mock.timers.tick(1200);
  assert.equal(ctx.suspendCount, 0, "re-enable cancels the pending suspend");
  assert.equal(ctx.state, "running");
  assert.equal(sound.isRunning(), true);

  sound.disable();
  sound.disable();
  t.mock.timers.tick(1200);
  assert.equal(ctx.suspendCount, 1, "disabled once only");
  assert.equal(MockAudioContext.instances.length, 1, "still one graph");
  sound.dispose();
});

test("seamless noise loops: continuous boundary, constant RMS, decorrelated, tilted", () => {
  const n = 8000;
  const fade = 800;
  const ch = seamlessNoiseChannel(n, fade, 0.7, 0x9e3779b9);
  assert.equal(ch.length, n);
  assert.ok(ch.every(Number.isFinite));
  assert.ok(Math.max(...Array.from(ch, Math.abs)) <= 1);

  const rms = (from, to) => {
    let sum = 0;
    for (let i = from; i < to; i++) sum += ch[i] * ch[i];
    return Math.sqrt(sum / (to - from));
  };
  const steady = rms(2000, 6000);
  const folded = rms(0, fade);
  assert.ok(folded > steady * 0.9 && folded < steady * 1.1, `equal-power fold keeps RMS (${(folded / steady).toFixed(3)})`);

  let stepSum = 0;
  for (let i = 3000; i < 5000; i++) stepSum += (ch[i] - ch[i - 1]) ** 2;
  const typicalStep = Math.sqrt(stepSum / 2000);
  const seamStep = Math.abs(ch[0] - ch[n - 1]);
  assert.ok(seamStep <= typicalStep * 2.5, `loop seam is an ordinary noise step (${seamStep.toFixed(4)} vs ${typicalStep.toFixed(4)})`);

  const other = seamlessNoiseChannel(n, fade, 0.7, 0x243f6a88);
  let dot = 0;
  for (let i = 0; i < n; i++) dot += ch[i] * other[i];
  assert.ok(Math.abs(dot / n) < 0.01, "independent seeds are decorrelated");

  // High-frequency roughness: the red swell bed is smoother than bright wind.
  const roughness = (tilt) => {
    const c = seamlessNoiseChannel(n, fade, tilt, 777);
    let s = 0;
    for (let i = 1; i < n; i++) s += (c[i] - c[i - 1]) ** 2;
    return s / n;
  };
  assert.ok(roughness(0.74) < roughness(0.28) * 0.7, "tilt controls spectral colour");
});
