export interface Params {
  goodWaveShare: number;
  heightMin: number;
  heightMax: number;
  periodMin: number;
  periodMax: number;
  waveGapMin: number;
  waveGapMax: number;
  lullMin: number;
  lullMax: number;
  peakJitter: number;
  peelDir: number;
  glitterStrength: number;
  seaHeave: number;
  dprCap: number;
}

export const DEFAULT_PARAMS: Params = {
  goodWaveShare: 0.35,
  heightMin: 0.6,
  heightMax: 1.6,
  periodMin: 9,
  periodMax: 14,
  waveGapMin: 7,
  waveGapMax: 10,
  lullMin: 14,
  lullMax: 28,
  peakJitter: 18,
  peelDir: -1,
  glitterStrength: 1,
  seaHeave: 1,
  dprCap: 2,
};

export type Rgb = readonly [number, number, number];

export interface Palette {
  skyTop: Rgb;
  skyHorizon: Rgb;
  seaDeep: Rgb;
  seaShallow: Rgb;
  faceDark: Rgb;
  foam: Rgb;
  glitter: Rgb;
  sunElevation: number;
  starAlpha: number;
}

interface PaletteAnchor {
  hour: number;
  palette: Palette;
}

const NIGHT: Palette = {
  skyTop: [0.012, 0.035, 0.065],
  skyHorizon: [0.035, 0.11, 0.15],
  seaDeep: [0.014, 0.065, 0.09],
  seaShallow: [0.025, 0.14, 0.17],
  faceDark: [0.01, 0.045, 0.065],
  foam: [0.2, 0.29, 0.32],
  glitter: [0.48, 0.62, 0.68],
  sunElevation: -0.45,
  starAlpha: 0.95,
};

const DAWN: Palette = {
  skyTop: [0.09, 0.2, 0.29],
  skyHorizon: [0.72, 0.49, 0.34],
  seaDeep: [0.016, 0.11, 0.19],
  seaShallow: [0.032, 0.205, 0.285],
  faceDark: [0.012, 0.07, 0.12],
  foam: [0.78, 0.78, 0.73],
  glitter: [1, 0.68, 0.36],
  sunElevation: 0.03,
  starAlpha: 0,
};

const MORNING: Palette = {
  skyTop: [0.12, 0.42, 0.62],
  skyHorizon: [0.58, 0.79, 0.83],
  seaDeep: [0.012, 0.125, 0.22],
  seaShallow: [0.028, 0.275, 0.38],
  faceDark: [0.01, 0.09, 0.155],
  foam: [0.91, 0.93, 0.89],
  glitter: [1, 0.94, 0.78],
  sunElevation: 0.42,
  starAlpha: 0,
};

const NOON: Palette = {
  skyTop: [0.1, 0.43, 0.67],
  skyHorizon: [0.62, 0.83, 0.87],
  seaDeep: [0.01, 0.135, 0.255],
  seaShallow: [0.024, 0.32, 0.45],
  faceDark: [0.008, 0.095, 0.18],
  foam: [0.93, 0.95, 0.91],
  glitter: [1, 0.98, 0.88],
  sunElevation: 0.95,
  starAlpha: 0,
};

const DUSK: Palette = {
  skyTop: [0.11, 0.17, 0.28],
  skyHorizon: [0.96, 0.53, 0.22],
  seaDeep: [0.01, 0.068, 0.12],
  seaShallow: [0.022, 0.14, 0.19],
  faceDark: [0.009, 0.05, 0.088],
  foam: [0.86, 0.75, 0.64],
  glitter: [1, 0.61, 0.24],
  sunElevation: 0.025,
  starAlpha: 0.04,
};

const ANCHORS: readonly PaletteAnchor[] = [
  { hour: 0, palette: NIGHT },
  { hour: 4.8, palette: NIGHT },
  { hour: 6.4, palette: DAWN },
  { hour: 8, palette: MORNING },
  { hour: 12, palette: NOON },
  { hour: 16.2, palette: NOON },
  { hour: 18.2, palette: DUSK },
  { hour: 19.7, palette: NIGHT },
  { hour: 24, palette: NIGHT },
];

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
}

function mixPalette(a: Palette, b: Palette, t: number): Palette {
  return {
    skyTop: mixRgb(a.skyTop, b.skyTop, t),
    skyHorizon: mixRgb(a.skyHorizon, b.skyHorizon, t),
    seaDeep: mixRgb(a.seaDeep, b.seaDeep, t),
    seaShallow: mixRgb(a.seaShallow, b.seaShallow, t),
    faceDark: mixRgb(a.faceDark, b.faceDark, t),
    foam: mixRgb(a.foam, b.foam, t),
    glitter: mixRgb(a.glitter, b.glitter, t),
    sunElevation: mix(a.sunElevation, b.sunElevation, t),
    starAlpha: mix(a.starAlpha, b.starAlpha, t),
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export function paletteAtHour(hour: number): Palette {
  const h = ((hour % 24) + 24) % 24;
  for (let i = 0; i < ANCHORS.length - 1; i++) {
    const a = ANCHORS[i]!;
    const b = ANCHORS[i + 1]!;
    if (h >= a.hour && h <= b.hour) {
      const span = b.hour - a.hour;
      const raw = span > 0 ? (h - a.hour) / span : 0;
      const t = raw * raw * (3 - 2 * raw);
      return mixPalette(a.palette, b.palette, t);
    }
  }
  return NIGHT;
}

export function paletteAt(date: Date, hourOverride?: number): Palette {
  const hour =
    hourOverride === undefined
      ? date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600
      : hourOverride;
  return paletteAtHour(hour);
}

export interface Wave {
  arrival: number;
  height: number;
  period: number;
  peelAngle: number;
  peakX: number;
}

function hashSeed(seed: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

function makeRng(seed: string): () => number {
  let state = hashSeed(seed) || 0x6d2b79f5;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seconds before lineup arrival that breaking starts at the peak. */
export const BREAK_LEAD = 7;

/** Shared analytic reef profile constants (CPU sample + GLSL vertex mirror). */
export const REEF_SHAPE = {
  backRatio: 0.28,
  backMin: 11,
  faceRatio: 0.19,
  faceMin: 8.5,
  shoulderBase: 34,
  shoulderSlope: 1.1,
  shoulderBack: 34,
  foamWidthRatio: 0.055,
  foamWidthMin: 4.5,
  foamCenter: 1.8,
  laceDecay: 9,
  billowHeight: 1.45,
  billowDecay: 12,
  heightScale: 2.5,
  pocketCollapse: 0.42,
  spentCollapse: 0.4,
} as const;

export function waveSpeed(period: number): number {
  return clamp(0.45 * period, 3.5, 6.5);
}

export function peelFrontX(w: Wave, t: number, peelDir: number): number {
  const angle = Math.max(3, w.peelAngle) * (Math.PI / 180);
  const speed = waveSpeed(w.period) / Math.sin(angle);
  const elapsed = Math.max(0, t - (w.arrival - BREAK_LEAD));
  return w.peakX + peelDir * elapsed * speed;
}

export class WaveField {
  private params: Params;
  private rng: () => number;
  private waves: Wave[] = [];
  private nextArrival = 4;

  constructor(params: Params, seed = "inwave") {
    this.params = { ...params };
    this.rng = makeRng(seed);
    this.ensureUntil(1800);
  }

  setParams(p: Params): void {
    this.params = { ...p };
  }

  private randomRange(lo: number, hi: number): number {
    return lo + (hi - lo) * this.rng();
  }

  private ensureUntil(limit: number): void {
    const p = this.params;
    while (this.nextArrival < limit) {
      const count = 3 + Math.floor(this.rng() * 3);
      for (let i = 0; i < count; i++) {
        const good = this.rng() < p.goodWaveShare;
        const heightRange = p.heightMax - p.heightMin;
        const height = good
          ? p.heightMin + heightRange * (0.55 + 0.45 * this.rng())
          : p.heightMin + heightRange * this.rng() * 0.7;
        const peelAngle = good
          ? this.randomRange(45, 66)
          : this.randomRange(0.5, 31);
        this.waves.push({
          arrival: this.nextArrival,
          height,
          period: this.randomRange(p.periodMin, p.periodMax),
          peelAngle,
          peakX: (this.rng() * 2 - 1) * p.peakJitter,
        });
        if (i < count - 1) {
          this.nextArrival += this.randomRange(p.waveGapMin, p.waveGapMax);
        }
      }
      this.nextArrival += this.randomRange(p.lullMin, p.lullMax);
    }
  }

  wavesAt(t: number): readonly Wave[] {
    this.ensureUntil(t + 120);
    const out: Wave[] = [];
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i]!;
      if (w.arrival < t - 48) continue;
      if (w.arrival > t + 90) break;
      if (t >= w.arrival - 75 && t <= w.arrival + 38) out.push(w);
    }
    return out;
  }

  sample(
    x: number,
    z: number,
    t: number,
  ): { height: number; steepness: number; foam: number; face: number } {
    const p = this.params;
    const peelDir = p.peelDir >= 0 ? 1 : -1;
    const active = this.wavesAt(t);
    let height = 0;
    let steepness = 0;
    let foam = 0;
    let face = 0;

    for (let i = 0; i < active.length; i++) {
      const w = active[i]!;
      const c = waveSpeed(w.period);
      const wavelength = c * w.period;
      const crestZ = c * (t - w.arrival);
      const d = z - crestZ; // >0 on the shore-facing face, <0 on the back
      if (Math.abs(d) > wavelength * 0.55) continue;

      // Along-crest shoulder: long taper in the peel direction and a broad
      // tapering shoulder on the other side of the peak.
      const s = REEF_SHAPE;
      const alongDist = peelDir * (x - w.peakX);
      const shoulderLen = s.shoulderBase + w.peelAngle * s.shoulderSlope;
      const envelope = alongDist >= 0
        ? 1 - 0.72 * smoothstep(shoulderLen * 0.45, shoulderLen, alongDist)
        : 1 - 0.9 * smoothstep(0, s.shoulderBack, -alongDist);
      if (envelope <= 0.01) continue;

      // Peel front starts at peakX and travels along peelDir. behindFront > 0
      // is the already-broken side; ahead of it (and on the non-peel side of
      // the peak) the unbroken face stays clean.
      const frontX = peelFrontX(w, t, peelDir);
      const behindFront = peelDir * (frontX - x);
      const breakAge = t - (w.arrival - BREAK_LEAD);
      const brokenPlane = smoothstep(-1, 2, behindFront) * smoothstep(0, 1.5, breakAge);
      const broken = brokenPlane * smoothstep(-3, 0, alongDist);
      const unbroken = 1 - broken;

      // Broad asymmetric swell: readable shore face, longer seaward back.
      // Shoaling stands the approaching swell up in the 30-70m window before
      // arrival; broken sections keep a lower swell under their foam pillow.
      const widthBack = Math.max(wavelength * s.backRatio, s.backMin);
      const widthFace = Math.max(wavelength * s.faceRatio, s.faceMin);
      const width = d > 0 ? widthFace : widthBack;
      const profile = Math.exp(-(d * d) / (width * width));

      // Foam is strictly local to the breaking crest: gated by |d| proximity
      // and 0-25m behind the peel front with fast decay (zero open-sea sheets).
      const foamHalfWidth = Math.max(s.foamWidthMin, wavelength * s.foamWidthRatio);
      const foamDz = d - s.foamCenter;
      const dzGate = Math.exp(-(foamDz * foamDz) / (foamHalfWidth * foamHalfWidth));
      const ageInFront = Math.max(behindFront, 0);
      const laceGate = smoothstep(0, 1.8, behindFront) *
        Math.exp(-ageInFront / s.laceDecay) *
        (1 - smoothstep(15, 25, behindFront));

      // Aerated whitewater billow behind the peel front forms a raised foam
      // ridge on the shore-facing crest so foam catches the prone eye angle.
      const billowWidth = foamHalfWidth * 1.2;
      const billowDz = foamDz / billowWidth;
      const billow = s.billowHeight * broken * envelope *
        Math.exp(-ageInFront / s.billowDecay) * Math.exp(-(billowDz * billowDz));

      // Collapse grows with distance behind the peel front: an active pocket
      // near the front under a raised foam pillow, settling to a low spent
      // swell beyond the 25m lace zone (no lingering dark walls).
      const spent = smoothstep(12, 28, ageInFront);
      const collapse = brokenPlane * (s.pocketCollapse + s.spentCollapse * spent);
      const shoal = 1.1 + 0.28 * smoothstep(w.arrival - 28, w.arrival - 6, t);
      const localHeight = w.height * s.heightScale * shoal * profile * envelope * (1 - collapse) + billow;
      height += localHeight;

      const slopeBand = Math.exp(-(d * d) / (widthFace * widthFace * 1.4));
      steepness = Math.max(
        steepness,
        slopeBand * envelope * unbroken * (0.55 + 0.45 * smoothstep(w.arrival - 12, w.arrival, t)),
      );
      foam = Math.max(foam, broken * envelope * dzGate * laceGate * 1.65);

      // Dark shore-facing face band, strongest on swells 30-70m before arrival.
      const faceCenter = widthFace * 0.5;
      const faceOffset = (d - faceCenter) / (widthFace * 0.95);
      const faceBand = Math.exp(-faceOffset * faceOffset) * smoothstep(-0.5, 2, d);
      const distBeforeArrival = -crestZ;
      const approachGate = 0.62 + 0.38 * smoothstep(10, 26, distBeforeArrival);
      face = Math.max(face, faceBand * envelope * unbroken * approachGate);
    }

    return {
      height,
      steepness: clamp(steepness, 0, 1),
      foam: clamp(foam, 0, 1),
      face: clamp(face, 0, 1),
    };
  }
}

export function seaHeight(x: number, z: number, t: number, heave = 1): number {
  return heave * (
    0.115 * Math.sin(0.071 * x + 0.113 * z - 0.56 * t) +
    0.075 * Math.sin(-0.094 * x + 0.079 * z - 0.47 * t + 1.7) +
    0.043 * Math.sin(0.19 * x + 0.21 * z - 1.08 * t + 3.1) +
    0.024 * Math.sin(-0.31 * x + 0.27 * z - 1.51 * t + 0.4)
  );
}

export interface BoardState {
  heave: number;
  heaveVel: number;
  pitch: number;
  pitchVel: number;
  roll: number;
  rollVel: number;
}

export function initialBoardState(): BoardState {
  return {
    heave: 0,
    heaveVel: 0,
    pitch: 0,
    pitchVel: 0,
    roll: 0,
    rollVel: 0,
  };
}

export function stepBoard(
  s: BoardState,
  heightAt: (x: number, z: number) => number,
  dt: number,
): BoardState {
  const step = clamp(dt, 0, 0.05);
  const halfLength = 0.96;
  const halfWidth = 0.23;

  const hBow = heightAt(0, -halfLength); // nose is -z (forward)
  const hStern = heightAt(0, halfLength);
  const hRight = heightAt(halfWidth, 0);
  const hLeft = heightAt(-halfWidth, 0);
  const hCenter = heightAt(0, 0);
  const targetHeave = (hBow + hStern + hRight + hLeft + hCenter * 2) / 6 - 0.025;

  const targetPitch = Math.atan2(hBow - hStern, halfLength * 2);
  const targetRoll = Math.atan2(hRight - hLeft, halfWidth * 2);

  const heaveAcc = 30 * (targetHeave - s.heave) - 8.2 * s.heaveVel;
  const pitchAcc = 25 * (targetPitch - s.pitch) - 7.4 * s.pitchVel;
  const rollAcc = 31 * (targetRoll - s.roll) - 8.4 * s.rollVel;

  const heaveVel = s.heaveVel + heaveAcc * step;
  const pitchVel = s.pitchVel + pitchAcc * step;
  const rollVel = s.rollVel + rollAcc * step;

  let heave = s.heave + heaveVel * step;
  let pitch = s.pitch + pitchVel * step;
  let nextPitchVel = pitchVel;
  // The nose stays on the water: it does not submerge in normal
  // floating/paddling. Only a deliberate duck dive, turtle roll, or
  // nose dive (later milestones) may push it under.
  const noseDeckY = heave + Math.sin(pitch) * 1.08 + 0.075;
  const noseClearance = hBow + 0.012;
  if (noseDeckY < noseClearance) {
    const deficit = noseClearance - noseDeckY;
    heave += deficit * 0.65;
    pitch += deficit * 0.45;
    nextPitchVel += deficit * 1.6;
  }
  return {
    heave,
    heaveVel,
    pitch,
    pitchVel: nextPitchVel,
    roll: s.roll + rollVel * step,
    rollVel,
  };
}
