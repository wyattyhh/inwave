// Procedural ocean sound: WebAudio only, no audio assets. Dynamically
// imported after the user clicks the sound toggle, so no AudioContext is
// created (and nothing is downloaded) before consent.
//
// Signal: one seamless crossfaded noise buffer feeds three parallel filtered
// bands (deep swell low-pass, body band-pass, foam hiss band-pass). Gains
// follow the smoothed sea state and slow, incommensurate swell LFOs, so the
// surf breathes with sets instead of beeping or looping a short clip.

import type { SeaState } from "./sound.ts";

export interface OceanSound {
  enable(): Promise<void>;
  disable(): void;
  update(sea: SeaState, dt: number): void;
  setVolume(volume: number): void;
  isRunning(): boolean;
  dispose(): void;
}

const BUFFER_SECONDS = 8;
const CROSSFADE_SECONDS = 0.7;
const BUFFER_RATE = 22050;

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function makeNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const length = Math.round(BUFFER_SECONDS * BUFFER_RATE);
  const fade = Math.round(CROSSFADE_SECONDS * BUFFER_RATE);
  const total = length + fade;
  const buffer = ctx.createBuffer(2, length, BUFFER_RATE);
  let seed = 0x9e3779b9;
  const rand = (): number => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) / 4294967296) * 2 - 1;
  };
  for (let ch = 0; ch < 2; ch++) {
    const raw = new Float32Array(total);
    // Slightly pink-tilted noise: one-pole lowpass mixed with white.
    let lp = 0;
    for (let i = 0; i < total; i++) {
      const white = rand();
      lp += (white - lp) * 0.34;
      raw[i] = white * 0.55 + lp * 0.65;
    }
    const out = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      if (i < fade) {
        const t = i / fade;
        out[i] = raw[i]! * t + raw[length + i]! * (1 - t);
      } else {
        out[i] = raw[i]!;
      }
    }
  }
  return buffer;
}

export function createOceanSound(initialVolume = 0.35): OceanSound {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let deepGain: GainNode | null = null;
  let swellGain: GainNode | null = null;
  let foamGain: GainNode | null = null;
  let source: AudioBufferSourceNode | null = null;
  let volume = clamp(initialVolume, 0, 1);
  let enabled = false;
  let suspending: ReturnType<typeof setTimeout> | null = null;
  let phase = 0;
  let lastParamTime = -1;
  let smoothed: SeaState = { swell: 0.15, foam: 0.025 };

  function ensureGraph(): void {
    if (ctx) return;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new Error("Web Audio unavailable");
    ctx = new Ctor();
    const buffer = makeNoiseBuffer(ctx);

    source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;

    const deepFilter = ctx.createBiquadFilter();
    deepFilter.type = "lowpass";
    deepFilter.frequency.value = 260;
    deepFilter.Q.value = 0.7;

    const swellFilter = ctx.createBiquadFilter();
    swellFilter.type = "bandpass";
    swellFilter.frequency.value = 520;
    swellFilter.Q.value = 0.55;

    const foamFilter = ctx.createBiquadFilter();
    foamFilter.type = "bandpass";
    foamFilter.frequency.value = 1650;
    foamFilter.Q.value = 0.7;

    deepGain = ctx.createGain();
    swellGain = ctx.createGain();
    foamGain = ctx.createGain();
    master = ctx.createGain();
    deepGain.gain.value = 0;
    swellGain.gain.value = 0;
    foamGain.gain.value = 0;
    master.gain.value = 0;

    source.connect(deepFilter).connect(deepGain).connect(master);
    source.connect(swellFilter).connect(swellGain).connect(master);
    source.connect(foamFilter).connect(foamGain).connect(master);
    master.connect(ctx.destination);
    source.start(0);
  }

  function writeGains(now: number, timeConstant: number): void {
    if (!ctx || !deepGain || !swellGain || !foamGain) return;
    const s = smoothed;
    const slowA = 0.5 + 0.5 * Math.sin(phase * 0.44);
    const slowB = 0.5 + 0.5 * Math.sin(phase * 0.29 + 1.7);
    const slow = slowA * 0.58 + slowB * 0.42;
    const foamLfo = 0.68 + 0.32 * (0.5 + 0.5 * Math.sin(phase * 0.83 + 2.1));
    const deep = volume * (0.20 + 0.42 * s.swell) * (0.70 + 0.30 * slow);
    const swell = volume * (0.10 + 0.34 * s.swell) * (0.55 + 0.45 * slowB);
    const foam = volume * (0.02 + 0.30 * s.foam + 0.06 * s.swell * s.swell) * foamLfo;
    deepGain.gain.setTargetAtTime(deep, now, timeConstant);
    swellGain.gain.setTargetAtTime(swell, now, timeConstant);
    foamGain.gain.setTargetAtTime(foam, now, timeConstant);
  }

  return {
    async enable(): Promise<void> {
      enabled = true;
      if (suspending !== null) {
        clearTimeout(suspending);
        suspending = null;
      }
      ensureGraph();
      if (!ctx || !master) return;
      if (ctx.state === "suspended") await ctx.resume();
      const now = ctx.currentTime;
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(master.gain.value, now);
      master.gain.linearRampToValueAtTime(0.9, now + 1.1);
      writeGains(now, 0.35);
      lastParamTime = now;
    },

    disable(): void {
      enabled = false;
      if (!ctx || !master) return;
      const now = ctx.currentTime;
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(master.gain.value, now);
      master.gain.linearRampToValueAtTime(0, now + 0.55);
      if (suspending !== null) clearTimeout(suspending);
      suspending = setTimeout(() => {
        suspending = null;
        if (!enabled && ctx && ctx.state === "running") {
          void ctx.suspend().catch(() => undefined);
        }
      }, 650);
    },

    update(sea: SeaState, dt: number): void {
      if (!enabled || !ctx || ctx.state !== "running") return;
      const step = Math.max(0, dt);
      phase += step;
      const kSwell = 1 - Math.exp(-step / 1.9);
      const kFoam = 1 - Math.exp(-step / 0.85);
      smoothed = {
        swell: smoothed.swell + (clamp(sea.swell, 0, 1) - smoothed.swell) * kSwell,
        foam: smoothed.foam + (clamp(sea.foam, 0, 1) - smoothed.foam) * kFoam,
      };
      const now = ctx.currentTime;
      if (now - lastParamTime >= 0.08) {
        lastParamTime = now;
        writeGains(now, 0.2);
      }
    },

    setVolume(v: number): void {
      volume = clamp(v, 0, 1);
    },

    isRunning(): boolean {
      return enabled && ctx !== null && ctx.state === "running";
    },

    dispose(): void {
      enabled = false;
      if (suspending !== null) clearTimeout(suspending);
      suspending = null;
      try {
        source?.stop();
      } catch {
        // Source may already be stopped.
      }
      if (ctx) void ctx.close().catch(() => undefined);
      ctx = null;
    },
  };
}
