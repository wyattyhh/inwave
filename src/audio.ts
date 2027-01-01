// Procedural ocean sound: WebAudio only, no audio assets. Dynamically
// imported after the user clicks the sound toggle, so no AudioContext is
// created (and nothing is downloaded) before consent.
//
// Signal design: three decorrelated seamless noise beds feed seven filtered
// gain buses — sub rumble, deep swell, mid swell, rising-face wash, breaking
// body, breaking foam hiss and a soft airy wind layer. The mono bed (deep +
// sub + swell + wash) stays phase-coherent so the low end never thins out on
// any speaker; the stereo air and wind beds use independent per-channel
// streams so whitewater and breeze spread gently across headphones.
//
// Movement and texture: filter centres and stereo panners breathe on slow,
// incommensurate LFOs; the three beds run at slightly different playback
// rates so their 10-second loop periods never align. Gain envelopes are
// smoothed with asymmetric attack/release (fast crash, long hiss-out) and a
// fixed short audio-thread smoothing constant, so there are no zipper seams,
// clicks, or pumping. A gentle compressor catches rare coincident peaks.

import {
  createSeaBands,
  createSeaState,
  seaBands,
  stepSeaBands,
  stepSeaState,
  type SeaBands,
  type SeaState,
} from "./sound.ts";

export interface OceanSound {
  enable(): Promise<void>;
  disable(): void;
  update(sea: SeaState, dt: number): void;
  setVolume(volume: number): void;
  isRunning(): boolean;
  dispose(): void;
}

const BUFFER_SECONDS = 10;
const CROSSFADE_SECONDS = 0.9;
const FALLBACK_SAMPLE_RATE = 44100;
// One-pole lowpass mix for the noise tilt; tuned for a ~2kHz corner at
// 44.1kHz (the swell bed stays visibly redder than the foam and wind).
const NOISE_LP_MIX = 0.25;
const CONTROL_INTERVAL = 0.06;
const CONTROL_SMOOTHING = 0.10;
const MASTER_LEVEL = 0.9;
const FADE_IN_TAU = 0.45;
const FADE_OUT_SECONDS = 0.9;
const SUSPEND_DELAY_MS = 1200;

function clamp01(x: number): number {
  return Number.isFinite(x) ? (x < 0 ? 0 : x > 1 ? 1 : x) : 0;
}

/**
 * Generate one channel of an equal-power crossfaded, seamless noise loop.
 * The tail `raw[n .. n+f)` is folded onto the head with sin/cos weights:
 * sample continuity is exact at the loop boundary (out[0] = raw[n]) and RMS
 * stays constant across the fold (sin² + cos² = 1), so there is no periodic
 * amplitude dip or seam click. Each seed gets its own xorshift stream.
 */
export function seamlessNoiseChannel(
  length: number,
  fade: number,
  tilt: number,
  seed: number,
): Float32Array<ArrayBuffer> {
  const n = Math.max(2, Math.floor(length));
  const f = Math.min(Math.max(1, Math.floor(fade)), Math.floor(n / 2));
  const total = n + f;
  const mix = clamp01(tilt);
  const raw = new Float32Array(total);
  let state = seed >>> 0;
  const rand = (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) / 4294967296) * 2 - 1;
  };
  // Pink-tilted noise: one-pole lowpass mixed with white.
  let lp = 0;
  for (let i = 0; i < total; i++) {
    const white = rand();
    lp += (white - lp) * NOISE_LP_MIX;
    raw[i] = white * (1 - mix) + lp * mix;
  }
  const out = new Float32Array(n);
  for (let i = 0; i < f; i++) {
    const t = (i / f) * Math.PI * 0.5;
    out[i] = raw[i]! * Math.sin(t) + raw[n + i]! * Math.cos(t);
  }
  out.set(raw.subarray(f, n), f);
  return out;
}

function makeNoiseBuffer(
  ctx: AudioContext,
  channels: number,
  tilt: number,
  seed: number,
): AudioBuffer {
  const rate = Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : FALLBACK_SAMPLE_RATE;
  const length = Math.round(BUFFER_SECONDS * rate);
  const fade = Math.round(CROSSFADE_SECONDS * rate);
  const buffer = ctx.createBuffer(channels, length, rate);
  for (let ch = 0; ch < channels; ch++) {
    buffer.copyToChannel(
      seamlessNoiseChannel(length, fade, tilt, (seed ^ (ch * 0x85ebca6b)) >>> 0),
      ch,
    );
  }
  return buffer;
}

/** Hold the current automated value before starting a new ramp (no jumps). */
function holdParam(param: AudioParam, now: number): void {
  const extended = param as AudioParam & { cancelAndHoldAtTime?: (time: number) => AudioParam };
  if (typeof extended.cancelAndHoldAtTime === "function") {
    extended.cancelAndHoldAtTime(now);
  } else {
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
  }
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
  let windGain: GainNode | null = null;
  let sources: AudioBufferSourceNode[] = [];
  let oscillators: OscillatorNode[] = [];
  let volume = clamp01(initialVolume);
  let enabled = false;
  let suspending: ReturnType<typeof setTimeout> | null = null;
  let phase = 0;
  let lastParamTime = -1;
  let smoothed: SeaState = createSeaState();
  let bands: SeaBands = createSeaBands();

  function ensureGraph(): void {
    if (ctx) return;
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new Error("Web Audio unavailable");
    ctx = new Ctor();

    // Three decorrelated beds, each with its own loop length alignment.
    const bed = ctx.createBufferSource();
    bed.buffer = makeNoiseBuffer(ctx, 1, 0.74, 0x9e3779b9);
    bed.loop = true;

    const air = ctx.createBufferSource();
    air.buffer = makeNoiseBuffer(ctx, 2, 0.44, 0x243f6a88);
    air.loop = true;
    air.playbackRate.value = 0.987;

    const wind = ctx.createBufferSource();
    wind.buffer = makeNoiseBuffer(ctx, 2, 0.28, 0x13198a2e);
    wind.loop = true;
    wind.playbackRate.value = 1.019;

    const deepFilter = ctx.createBiquadFilter();
    deepFilter.type = "lowpass";
    deepFilter.frequency.value = 255;
    deepFilter.Q.value = 0.65;

    const subFilter = ctx.createBiquadFilter();
    subFilter.type = "lowpass";
    subFilter.frequency.value = 115;
    subFilter.Q.value = 0.55;

    const swellFilter = ctx.createBiquadFilter();
    swellFilter.type = "bandpass";
    swellFilter.frequency.value = 500;
    swellFilter.Q.value = 0.5;

    // Rising-face wash: the drawn mid-band "draw" of water gathering before
    // the front breaks. Leads the foam hiss by a couple of seconds.
    const washFilter = ctx.createBiquadFilter();
    washFilter.type = "bandpass";
    washFilter.frequency.value = 370;
    washFilter.Q.value = 0.62;

    const foamFilter = ctx.createBiquadFilter();
    foamFilter.type = "bandpass";
    foamFilter.frequency.value = 1750;
    foamFilter.Q.value = 0.45;

    // Lower hiss body under the sparkle band so breaks carry weight, not
    // just air.
    const breakFilter = ctx.createBiquadFilter();
    breakFilter.type = "bandpass";
    breakFilter.frequency.value = 820;
    breakFilter.Q.value = 0.55;

    // Soft onshore air: broadband but rolled off so it never turns harsh.
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = "bandpass";
    windFilter.frequency.value = 2400;
    windFilter.Q.value = 0.38;

    const windSoft = ctx.createBiquadFilter();
    windSoft.type = "lowpass";
    windSoft.frequency.value = 6200;
    windSoft.Q.value = 0.5;

    // Airy sparkle above the hiss band so breaking foam shimmers.
    const foamAir = ctx.createBiquadFilter();
    foamAir.type = "highshelf";
    foamAir.frequency.value = 4800;
    foamAir.gain.value = 3.2;

    deepGain = ctx.createGain();
    subGain = ctx.createGain();
    swellGain = ctx.createGain();
    washGain = ctx.createGain();
    foamGain = ctx.createGain();
    breakGain = ctx.createGain();
    windGain = ctx.createGain();
    master = ctx.createGain();
    for (const g of [deepGain, subGain, swellGain, washGain, foamGain, breakGain, windGain, master]) {
      g.gain.value = 0;
    }

    // Slow stereo drift: breaking water and breeze drift across the field
    // like wind shifting, while the mono wash leans gently the other way.
    const airPanner = ctx.createStereoPanner();
    const washPanner = ctx.createStereoPanner();
    const windPanner = ctx.createStereoPanner();

    bed.connect(deepFilter).connect(deepGain).connect(master);
    bed.connect(subFilter).connect(subGain).connect(master);
    bed.connect(swellFilter).connect(swellGain).connect(master);
    bed.connect(washFilter).connect(washGain).connect(washPanner).connect(master);
    air.connect(foamFilter).connect(foamGain).connect(airPanner);
    air.connect(breakFilter).connect(breakGain).connect(airPanner);
    airPanner.connect(foamAir).connect(master);
    wind.connect(windFilter).connect(windGain).connect(windPanner).connect(windSoft).connect(master);

    // Warm ceiling + DC block + gentle safety compression: bands occasionally
    // peak together, and sub-bass should never eat headroom or thump on mute.
    const dcBlock = ctx.createBiquadFilter();
    dcBlock.type = "highpass";
    dcBlock.frequency.value = 24;
    dcBlock.Q.value = 0.5;

    const softCeiling = ctx.createBiquadFilter();
    softCeiling.type = "lowpass";
    softCeiling.frequency.value = 9500;
    softCeiling.Q.value = 0.5;

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -18;
    limiter.knee.value = 26;
    limiter.ratio.value = 2.5;
    limiter.attack.value = 0.04;
    limiter.release.value = 0.6;

    master.connect(dcBlock).connect(softCeiling).connect(limiter).connect(ctx.destination);

    // Filter breathing: slow, incommensurate LFOs sweep band centres and
    // panners so the surf never sounds like a static filtered noise loop.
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
    breathe(deepFilter.frequency, 26, 0.029);
    breathe(subFilter.frequency, 12, 0.023);
    breathe(swellFilter.frequency, 65, 0.037);
    breathe(washFilter.frequency, 55, 0.031);
    breathe(foamFilter.frequency, 230, 0.043);
    breathe(breakFilter.frequency, 110, 0.053);
    breathe(windFilter.frequency, 620, 0.019);
    breathe(airPanner.pan, 0.28, 0.021);
    breathe(washPanner.pan, 0.14, 0.017);
    breathe(windPanner.pan, 0.38, 0.013);

    bed.start(0);
    air.start(0);
    wind.start(0);
    sources = [bed, air, wind];
  }

  function writeGains(next: SeaBands, now: number): void {
    if (
      !ctx || !deepGain || !subGain || !swellGain ||
      !washGain || !foamGain || !breakGain || !windGain
    ) return;
    deepGain.gain.setTargetAtTime(next.deep, now, CONTROL_SMOOTHING);
    subGain.gain.setTargetAtTime(next.sub, now, CONTROL_SMOOTHING);
    swellGain.gain.setTargetAtTime(next.swell, now, CONTROL_SMOOTHING);
    washGain.gain.setTargetAtTime(next.wash, now, CONTROL_SMOOTHING);
    foamGain.gain.setTargetAtTime(next.foam, now, CONTROL_SMOOTHING);
    breakGain.gain.setTargetAtTime(next.break, now, CONTROL_SMOOTHING);
    windGain.gain.setTargetAtTime(next.wind, now, CONTROL_SMOOTHING);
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
      if (ctx.state === "suspended") {
        try {
          await ctx.resume();
        } catch (err) {
          enabled = false;
          throw err;
        }
      }
      // A toggle-off may have arrived while resume() was pending.
      if (!enabled || !ctx || !master) return;
      const now = ctx.currentTime;
      holdParam(master.gain, now);
      // Exponential-style bloom: the sea fades in the way it swells.
      master.gain.setTargetAtTime(MASTER_LEVEL, now, FADE_IN_TAU);
      writeGains(bands, now);
      lastParamTime = now;
    },

    disable(): void {
      enabled = false;
      if (!ctx || !master) return;
      const now = ctx.currentTime;
      holdParam(master.gain, now);
      // Ramp to an exact zero before suspending, so the suspend is inaudible
      // even after a rapid on/off/on toggle sequence.
      master.gain.linearRampToValueAtTime(0, now + FADE_OUT_SECONDS);
      if (suspending !== null) clearTimeout(suspending);
      suspending = setTimeout(() => {
        suspending = null;
        if (!enabled && ctx && ctx.state === "running") {
          void ctx.suspend().catch(() => undefined);
        }
      }, SUSPEND_DELAY_MS);
    },

    update(sea: SeaState, dt: number): void {
      if (!enabled || !ctx || ctx.state !== "running") return;
      // Cap huge frame gaps (background tab resume) so the sound eases in
      // instead of snapping to a new sea state.
      const step = Math.min(0.25, Math.max(0, Number.isFinite(dt) ? dt : 0));
      phase += step;
      smoothed = stepSeaState(smoothed, sea, step);
      bands = stepSeaBands(bands, seaBands(smoothed, phase, volume), step);
      const now = ctx.currentTime;
      if (now - lastParamTime >= CONTROL_INTERVAL) {
        lastParamTime = now;
        writeGains(bands, now);
      }
    },

    setVolume(v: number): void {
      volume = clamp01(v);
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
      master = null;
    },
  };
}
