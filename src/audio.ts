// Procedural ocean sound: WebAudio only, no audio assets. Dynamically
// imported after the user clicks the sound toggle, so no AudioContext is
// created (and nothing is downloaded) before consent.
//
// Signal design: a mono "bed" noise source feeds the deep swell low-pass, a
// sub-bass rumble low-pass, the mid swell band and the wash band, so the low
// end stays solid and phase-coherent on any speaker. A separate stereo noise
// source (independent left/right channels) feeds the foam hiss band and the
// lower break-body band, so the breaking water spreads softly across the
// stereo field on headphones instead of sitting in the middle.
//
// Movement and texture: filter centre frequencies breathe on slow,
// incommensurate LFOs; the whole stereo-air path drifts across the field on
// a very slow pan (wind shifting); gains follow the smoothed sea state, so a
// set reads as draw (wash) -> crash (fast attack) -> hiss out (slow release).
// A gentle compressor catches the rare moments where every band peaks.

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
const BUFFER_RATE = 44100;
// One-pole lowpass mix for the noise tilt; tuned for a ~2kHz corner at
// BUFFER_RATE (the bed stays visibly redder than the hiss).
const NOISE_LP_MIX = 0.25;

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * Seamless crossfaded noise buffer. `tilt` mixes one-pole low-passed noise
 * (redder) with raw white noise: the bed is noticeably redder than the hiss.
 * Each channel gets its own xorshift stream so stereo channels are fully
 * decorrelated.
 */
function makeNoiseBuffer(
  ctx: AudioContext,
  channels: number,
  tilt: number,
): AudioBuffer {
  const length = Math.round(BUFFER_SECONDS * BUFFER_RATE);
  const fade = Math.round(CROSSFADE_SECONDS * BUFFER_RATE);
  const total = length + fade;
  const buffer = ctx.createBuffer(channels, length, BUFFER_RATE);
  const mix = clamp(tilt, 0, 1);
  for (let ch = 0; ch < channels; ch++) {
    let seed = (0x9e3779b9 ^ (ch * 0x85ebca6b)) >>> 0;
    const rand = (): number => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return ((seed >>> 0) / 4294967296) * 2 - 1;
    };
    const raw = new Float32Array(total);
    // Pink-tilted noise: one-pole lowpass mixed with white.
    let lp = 0;
    for (let i = 0; i < total; i++) {
      const white = rand();
      lp += (white - lp) * NOISE_LP_MIX;
      raw[i] = white * (1 - mix) + lp * mix;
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
  let subGain: GainNode | null = null;
  let swellGain: GainNode | null = null;
  let washGain: GainNode | null = null;
  let foamGain: GainNode | null = null;
  let breakGain: GainNode | null = null;
  let sources: AudioBufferSourceNode[] = [];
  let oscillators: OscillatorNode[] = [];
  let volume = clamp(initialVolume, 0, 1);
  let enabled = false;
  let suspending: ReturnType<typeof setTimeout> | null = null;
  let phase = 0;
  let lastParamTime = -1;
  let smoothed: SeaState = { swell: 0.15, wash: 0.02, foam: 0.025 };

  function ensureGraph(): void {
    if (ctx) return;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new Error("Web Audio unavailable");
    ctx = new Ctor();

    // Mono bed: deep swell + sub rumble + wash stay phase-coherent (sum safely).
    const bed = ctx.createBufferSource();
    bed.buffer = makeNoiseBuffer(ctx, 1, 0.72);
    bed.loop = true;

    // Stereo air: independent left/right channels for the breaking water.
    const air = ctx.createBufferSource();
    air.buffer = makeNoiseBuffer(ctx, 2, 0.5);
    air.loop = true;

    const deepFilter = ctx.createBiquadFilter();
    deepFilter.type = "lowpass";
    deepFilter.frequency.value = 260;
    deepFilter.Q.value = 0.7;

    const subFilter = ctx.createBiquadFilter();
    subFilter.type = "lowpass";
    subFilter.frequency.value = 120;
    subFilter.Q.value = 0.6;

    const swellFilter = ctx.createBiquadFilter();
    swellFilter.type = "bandpass";
    swellFilter.frequency.value = 520;
    swellFilter.Q.value = 0.55;

    // Rising-face wash: the drawn mid-band "draw" of water gathering before
    // the front breaks. Leads the foam hiss by a couple of seconds.
    const washFilter = ctx.createBiquadFilter();
    washFilter.type = "bandpass";
    washFilter.frequency.value = 380;
    washFilter.Q.value = 0.7;

    const foamFilter = ctx.createBiquadFilter();
    foamFilter.type = "bandpass";
    foamFilter.frequency.value = 1900;
    foamFilter.Q.value = 0.5;

    // Lower hiss body under the sparkle band so breaks carry weight, not
    // just air.
    const breakFilter = ctx.createBiquadFilter();
    breakFilter.type = "bandpass";
    breakFilter.frequency.value = 850;
    breakFilter.Q.value = 0.6;

    // Airy sparkle above the hiss band so breaking foam shimmers.
    const foamAir = ctx.createBiquadFilter();
    foamAir.type = "highshelf";
    foamAir.frequency.value = 5200;
    foamAir.gain.value = 4.5;

    deepGain = ctx.createGain();
    subGain = ctx.createGain();
    swellGain = ctx.createGain();
    washGain = ctx.createGain();
    foamGain = ctx.createGain();
    breakGain = ctx.createGain();
    master = ctx.createGain();
    deepGain.gain.value = 0;
    subGain.gain.value = 0;
    swellGain.gain.value = 0;
    washGain.gain.value = 0;
    foamGain.gain.value = 0;
    breakGain.gain.value = 0;
    master.gain.value = 0;

    // Slow stereo drift: the breaking water drifts across the field like
    // wind shifting, and the mono wash leans gently the other way so the
    // image breathes without ever sounding like an effect.
    const airPanner = ctx.createStereoPanner();
    const washPanner = ctx.createStereoPanner();

    bed.connect(deepFilter).connect(deepGain).connect(master);
    bed.connect(subFilter).connect(subGain).connect(master);
    bed.connect(swellFilter).connect(swellGain).connect(master);
    bed.connect(washFilter).connect(washGain).connect(washPanner).connect(master);
    air.connect(foamFilter).connect(foamGain).connect(airPanner);
    air.connect(breakFilter).connect(breakGain).connect(airPanner);
    airPanner.connect(foamAir).connect(master);

    // Gentle safety compression: bands occasionally peak together.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -14;
    limiter.knee.value = 24;
    limiter.ratio.value = 3;
    limiter.attack.value = 0.06;
    limiter.release.value = 0.5;
    master.connect(limiter);
    limiter.connect(ctx.destination);

    // Filter breathing: slow, incommensurate LFOs sweep the band centres so
    // the surf never sounds like a static filtered noise loop.
    const breathe = (target: AudioParam, depth: number, rate: number): void => {
      const osc = ctx!.createOscillator();
      osc.type = "sine";
      osc.frequency.value = rate;
      const amount = ctx!.createGain();
      amount.gain.value = depth;
      osc.connect(amount).connect(target);
      osc.start(0);
      oscillators.push(osc);
    };
    breathe(deepFilter.frequency, 28, 0.031);
    breathe(swellFilter.frequency, 70, 0.043);
    breathe(washFilter.frequency, 60, 0.037);
    breathe(foamFilter.frequency, 260, 0.057);
    breathe(breakFilter.frequency, 120, 0.047);
    breathe(airPanner.pan, 0.3, 0.024);
    breathe(washPanner.pan, 0.16, 0.017);

    bed.start(0);
    air.start(0);
    sources = [bed, air];
  }

  function writeGains(now: number, timeConstant: number): void {
    if (!ctx || !deepGain || !subGain || !swellGain || !washGain || !foamGain || !breakGain) return;
    const s = smoothed;
    // Incommensurate slow LFOs: breath, sway, and a long "set" swell that
    // builds and relaxes over roughly half a minute.
    const slowA = 0.5 + 0.5 * Math.sin(phase * 0.44);
    const slowB = 0.5 + 0.5 * Math.sin(phase * 0.29 + 1.7);
    const slowSet = 0.5 + 0.5 * Math.sin(phase * 0.17 + 4.2);
    const slow = slowA * 0.5 + slowB * 0.3 + slowSet * 0.2;
    const foamLfo = 0.68 + 0.32 * (0.5 + 0.5 * Math.sin(phase * 0.83 + 2.1));
    const breakLfo = 0.60 + 0.40 * (0.5 + 0.5 * Math.sin(phase * 0.61 + 0.9));
    const deep = volume * (0.16 + 0.40 * s.swell) * (0.70 + 0.30 * slow);
    const sub = volume * (0.10 + 0.34 * s.swell) * (0.60 + 0.40 * slowSet);
    const swell = volume * (0.09 + 0.30 * s.swell) * (0.55 + 0.45 * slowB);
    const wash = volume * (0.045 + 0.30 * s.wash + 0.04 * s.swell) * (0.62 + 0.38 * slowA);
    const foam = volume * (0.02 + 0.30 * s.foam + 0.05 * s.swell * s.swell) * foamLfo;
    const brk = volume * (0.015 + 0.24 * s.foam * s.foam) * breakLfo;
    deepGain.gain.setTargetAtTime(deep, now, timeConstant);
    subGain.gain.setTargetAtTime(sub, now, timeConstant);
    swellGain.gain.setTargetAtTime(swell, now, timeConstant);
    washGain.gain.setTargetAtTime(wash, now, 0.5);
    // Asymmetric envelope: a break blooms fast (the crash) and hisses out
    // slowly (whitewater lingers). Rising targets get a short constant,
    // falling ones a long tail.
    const risingFoam = foam > foamGain.gain.value + 1e-4;
    foamGain.gain.setTargetAtTime(foam, now, risingFoam ? 0.26 : 1.1);
    const risingBreak = brk > breakGain.gain.value + 1e-4;
    breakGain.gain.setTargetAtTime(brk, now, risingBreak ? 0.34 : 1.5);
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
      // Exponential-style bloom: the sea fades in the way it swells, not on
      // a linear ramp.
      master.gain.setTargetAtTime(0.9, now, 0.5);
      writeGains(now, 0.35);
      lastParamTime = now;
    },

    disable(): void {
      enabled = false;
      if (!ctx || !master) return;
      const now = ctx.currentTime;
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(master.gain.value, now);
      master.gain.setTargetAtTime(0, now, 0.3);
      if (suspending !== null) clearTimeout(suspending);
      suspending = setTimeout(() => {
        suspending = null;
        if (!enabled && ctx && ctx.state === "running") {
          void ctx.suspend().catch(() => undefined);
        }
      }, 1200);
    },

    update(sea: SeaState, dt: number): void {
      if (!enabled || !ctx || ctx.state !== "running") return;
      const step = Math.max(0, dt);
      phase += step;
      const kSwell = 1 - Math.exp(-step / 1.9);
      const kWash = 1 - Math.exp(-step / 1.5);
      const kFoam = 1 - Math.exp(-step / 0.85);
      smoothed = {
        swell: smoothed.swell + (clamp(sea.swell, 0, 1) - smoothed.swell) * kSwell,
        wash: smoothed.wash + (clamp(sea.wash ?? 0, 0, 1) - smoothed.wash) * kWash,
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
      for (const osc of oscillators) {
        try {
          osc.stop();
        } catch {
          // Oscillator may already be stopped.
        }
      }
      oscillators = [];
      for (const source of sources) {
        try {
          source.stop();
        } catch {
          // Source may already be stopped.
        }
      }
      sources = [];
      if (ctx) void ctx.close().catch(() => undefined);
      ctx = null;
    },
  };
}
