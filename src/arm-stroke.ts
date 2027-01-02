// Per-arm paddle stroke state (AGENTS.md "Camera/arm decoupling + gimbal":
// "Paddle arm animation decoupled from board speed: arms match player input
// rate directly; board speed/start accelerate gradually (inertia). Left/right
// arm motion also decoupled.").
//
// Owner feedback (2027-01-02): the decoupling must stay structural, but the
// arms must feel like a body, not a metronome. The contract:
//
//   1. The stroke cadence is driven ONLY by the player's input cadence
//      command (or an assist's prescribed command). Board speed, acceleration
//      and inertia are NOT inputs to this module: there is no channel for
//      them to leak through. Structural decoupling.
//   2. Each arm's actual cadence follows its command through a short
//      critically damped (2nd-order) follower: phase velocity is C1-continuous,
//      so a step in input cadence accelerates/decelerates the stroke smoothly
//      instead of snapping the phase rate in one frame. Starting from rest
//      ramps the cadence up, stopping lets the arm finish its stroke and
//      settle (release is a touch slower than onset), resuming continues from
//      the settled phase with no jump. The integration is analytic in dt, so
//      30/60/120 Hz agree to floating-point noise.
//   3. Left and right own independent state. Alternating is the default
//      (right starts at phase 0, left at a half-cycle offset). While BOTH arms
//      are actively stroking the same cadence, a gentle phase coupling pulls
//      their relative phase back toward the half-cycle alternation (bounded
//      to a fraction of the slower arm's advance so neither arm ever stalls
//      or reverses). An arm that is not stroking is never moved by the other:
//      one-sided input moves only that arm, bit-for-bit. Deliberately
//      asymmetric cadence commands (beyond coupleMaxRateDiff) do not couple,
//      so each side keeps its own cadence without phase drag.
//   4. Stroke AMPLITUDE (`blend`) is separate from rate: it eases with
//      effort/posture (docs/movement-inertia.md — animation varies
//      continuously with the movement state). Blend never affects phase/rate.
//
// Upstream rate source: `strokeCadence(throttle)` in src/movement.ts maps the
// paddle throttle (input) to strokes/s; assist drives (auto-chase) carry a
// prescribed cadence. Both are cadence COMMANDS, not board-derived rates.
//
// Pure TypeScript: no DOM / Three.js, unit-testable in node --test.

/** One arm's stroke state. */
export interface ArmStrokeSide {
  /** Continuous stroke cycle phase 0..1 (never resets; resuming continues). */
  phase: number;
  /** Current smoothed stroke cadence (strokes/s); converges to the command; 0 = at rest. */
  rate: number;
  /** Stroke amplitude blend 0..1 (idle rest .. full stroke). */
  blend: number;
  /** Most recent input cadence command (strokes/s) for this arm. */
  targetRate?: number | undefined;
  /** Cadence rate of change (strokes/s^2) of the critically damped follower. */
  rateVel?: number | undefined;
}

export interface ArmStrokeState {
  left: ArmStrokeSide;
  right: ArmStrokeSide;
}

export interface ArmStrokeInput {
  dt: number;
  /** Left-arm input cadence command (strokes/s); 0 rests the left arm. */
  leftRate: number;
  /** Right-arm input cadence command (strokes/s); 0 rests the right arm. */
  rightRate: number;
  /**
   * Optional amplitude blend targets 0..1 (posture/effort may ease the stroke
   * size). Default: 1 while the arm's cadence command is above 0, 0 while
   * resting. Blend never affects the stroke rate.
   */
  leftBlend?: number | undefined;
  rightBlend?: number | undefined;
}

export const ARM_STROKE = {
  /**
   * Half-cycle offset between the arms when both stroke together
   * (alternating). Left starts at 0.5, right at 0.0.
   */
  alternateOffset: 0.5,
  /**
   * Critically damped cadence-follow time constant on onset / speed-up (s).
   * Natural frequency omega = 1 / cadenceTau; measured 50% cadence at ~0.12 s,
   * 90% at ~0.27 s, 95% at ~0.33 s (still input-driven, short enough to feel
   * responsive).
   */
  // Owner feedback 2027-01-02 (arm-first input chain): the hands must lead
  // the board — cadence onset and amplitude rise are faster (50% cadence at
  // ~74 ms, 90% at ~170 ms; 50% blend at ~41 ms) while staying critically
  // damped (no snap, no overshoot) and the release stays gentle.
  cadenceTau: 0.045,
  /** Critically damped cadence-follow time constant on release / slow-down (s). */
  cadenceReleaseTau: 0.1,
  /** Amplitude blend ease time constant on rise (s). */
  blendTau: 0.06,
  /** Amplitude blend ease time constant on release (s); settling after stop. */
  blendReleaseTau: 0.3,
  /**
   * Alternation phase-coupling gain (1/s) while both arms stroke: the
   * relative phase error decays with time constant 1 / gain.
   */
  alternateCoupleGain: 0.5,
  /**
   * Cap on the coupling's relative closing speed as a fraction of the slower
   * arm's forward cadence. Each arm gives at most half of that share, so
   * neither arm can ever stop or run backwards from the coupling.
   */
  alternateCoupleShare: 0.5,
  /** Cadence (strokes/s) at which an arm counts as fully active for coupling. */
  coupleFullRate: 0.25,
  /**
   * Cadence-command difference (strokes/s) at which alternation coupling
   * fades out completely. Both arms stroking the same cadence (normal paddling
   * and auto-chase) couple at full strength; deliberately asymmetric
   * commands keep each side fully independent (no persistent phase drag).
   */
  coupleMaxRateDiff: 0.08,
} as const;

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function finiteRate(x: number): number {
  return Number.isFinite(x) ? Math.max(0, x) : 0;
}

function mod1(x: number): number {
  const m = x % 1;
  return m < 0 ? m + 1 : m;
}

function wrapHalf(x: number): number {
  let w = x % 1;
  if (w >= 0.5) w -= 1;
  if (w < -0.5) w += 1;
  return w;
}

export function createArmStroke(): ArmStrokeState {
  return {
    left: { phase: ARM_STROKE.alternateOffset, rate: 0, blend: 0, targetRate: 0, rateVel: 0 },
    right: { phase: 0, rate: 0, blend: 0, targetRate: 0, rateVel: 0 },
  };
}

function stepSide(
  prev: ArmStrokeSide,
  dt: number,
  rateIn: number,
  blendIn: number | undefined,
): ArmStrokeSide {
  // Cadence command: input-only (no board term anywhere in this function).
  const command = finiteRate(rateIn);
  const rate0 = finiteRate(prev.rate);
  const vel0 = prev.rateVel !== undefined && Number.isFinite(prev.rateVel) ? prev.rateVel : 0;
  // Rise slightly faster than release; both critically damped.
  const tau = command >= rate0 ? ARM_STROKE.cadenceTau : ARM_STROKE.cadenceReleaseTau;
  const omega = 1 / tau;
  // Exact solution of r'' + 2*omega*r' + omega^2*(r - command) = 0 over dt
  // with constant command (white-box: e = r - command, a = r' + omega*e):
  //   e(t) = (e0 + a0*t) * exp(-omega*t)
  //   r'(t) = (a0 - omega*(e0 + a0*t)) * exp(-omega*t)
  // Phase advance is the exact integral of r over the step (dt-correct).
  const e0 = rate0 - command;
  const a0 = vel0 + omega * e0;
  const x = omega * dt;
  const decay = Math.exp(-x);
  const oneMinus = 1 - decay;
  const integral =
    command * dt +
    (e0 * oneMinus) / omega +
    (a0 * (1 - (1 + x) * decay)) / (omega * omega);
  const end = e0 + a0 * dt;
  let rate = command + end * decay;
  let rateVel = (a0 - omega * end) * decay;
  if (rate < 0) {
    // Cadence can never go negative (no backwards strokes).
    rate = 0;
    rateVel = 0;
  }
  const phase = mod1(prev.phase + integral);

  const blendTarget =
    blendIn !== undefined && Number.isFinite(blendIn)
      ? clamp(blendIn, 0, 1)
      : command > 0
        ? 1
        : 0;
  const blendTau = blendTarget > prev.blend ? ARM_STROKE.blendTau : ARM_STROKE.blendReleaseTau;
  let blend = prev.blend + (blendTarget - prev.blend) * (1 - Math.exp(-dt / blendTau));
  if (Math.abs(blendTarget - blend) < 1e-6) blend = blendTarget;

  return { phase, rate, blend, targetRate: command, rateVel };
}

/**
 * Gentle alternation coupling. Only active while BOTH arms are stroking; a
 * resting arm has rate exactly 0, so its coupling weight is exactly 0 and its
 * phase is never touched. Bounded so neither arm can stall or reverse.
 */
function coupleAlternation(left: ArmStrokeSide, right: ArmStrokeSide, dt: number): void {
  const full = ARM_STROKE.coupleFullRate;
  const aL = clamp(left.rate / full, 0, 1);
  const aR = clamp(right.rate / full, 0, 1);
  const leftCmd = left.targetRate ?? left.rate;
  const rightCmd = right.targetRate ?? right.rate;
  const mismatch = Math.abs(leftCmd - rightCmd) / ARM_STROKE.coupleMaxRateDiff;
  const weight = aL * aR * clamp(1 - mismatch, 0, 1);
  if (weight <= 0) return;
  // Signed error of left relative to the alternating half-cycle offset.
  const err = wrapHalf(left.phase - right.phase - ARM_STROKE.alternateOffset);
  const minRate = Math.min(left.rate, right.rate);
  // Exact exponential decay of the relative error (time constant 1 / gain
  // while near alternation), then a rate cap as a fraction of the slower
  // arm's forward advance so neither arm can stall or reverse.
  const decay = Math.exp(-ARM_STROKE.alternateCoupleGain * weight * dt);
  const maxMove = 0.5 * ARM_STROKE.alternateCoupleShare * minRate * dt;
  const move = clamp(0.5 * err * (1 - decay), -maxMove, maxMove);
  // Ease the pair symmetrically: left back / right forward.
  left.phase = mod1(left.phase - move);
  right.phase = mod1(right.phase + move);
}

/**
 * One dt-correct step of the per-arm stroke state. Pure. The returned phases
 * are driven only by the input cadence commands, whatever the board is doing.
 */
export function stepArmStroke(prev: ArmStrokeState, input: ArmStrokeInput): ArmStrokeState {
  const dt = Math.max(0, Number.isFinite(input.dt) ? input.dt : 0);
  if (dt <= 0) {
    return {
      left: { ...prev.left, targetRate: finiteRate(input.leftRate) },
      right: { ...prev.right, targetRate: finiteRate(input.rightRate) },
    };
  }
  const left = stepSide(prev.left, dt, input.leftRate, input.leftBlend);
  const right = stepSide(prev.right, dt, input.rightRate, input.rightBlend);
  coupleAlternation(left, right, dt);
  return { left, right };
}
