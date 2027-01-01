// Per-arm paddle stroke state (owner, 2027-01-01 — AGENTS.md "Camera/arm
// decoupling + gimbal": "Paddle arm animation decoupled from board speed:
// arms match player input rate directly; board speed/start accelerate
// gradually (inertia). Left/right arm motion also decoupled.").
//
// The contract in one line: the arm stroke FREQUENCY is the player's input
// cadence, exactly — never a function of board speed, acceleration or inertia.
//
//   1. Each arm owns its own continuous cycle phase 0..1 and its own cadence.
//      The phase advances `phase += dt * rate` with the rate taken DIRECTLY
//      from the input cadence (strokes/s). No smoothing, no speed term: the
//      board accelerating or coasting can never speed up or slow the arms.
//   2. Board speed / acceleration / inertia are NOT inputs to this module.
//      Structural decoupling: there is no channel for them to leak through.
//   3. Left and right are independent state. Alternating is the default (the
//      right arm starts at phase 0, the left at a half-cycle offset), but a
//      one-sided input advances only that arm and can never move the other.
//   4. Stroke AMPLITUDE (`blend`) is separate from rate: it may ease with
//      effort/posture (docs/movement-inertia.md — animation varies
//      continuously with the movement state), so the motion stays graceful
//      while the cadence stays exactly the input cadence.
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
  /** Input cadence currently driving this arm (strokes/s); 0 = at rest. */
  rate: number;
  /** Stroke amplitude blend 0..1 (idle rest .. full stroke). */
  blend: number;
}

export interface ArmStrokeState {
  left: ArmStrokeSide;
  right: ArmStrokeSide;
}

export interface ArmStrokeInput {
  dt: number;
  /** Left-arm input cadence (strokes/s); 0 rests the left arm (phase holds). */
  leftRate: number;
  /** Right-arm input cadence (strokes/s); 0 rests the right arm. */
  rightRate: number;
  /**
   * Optional amplitude blend targets 0..1 (posture/effort may ease the stroke
   * size). Default: 1 while the arm's cadence is above 0, 0 while resting.
   * Blend never affects the stroke rate.
   */
  leftBlend?: number | undefined;
  rightBlend?: number | undefined;
}

export const ARM_STROKE = {
  /**
   * Half-cycle offset between the arms when both stroke together
   * (alternating). Left starts at 0.5, right at 0.
   */
  alternateOffset: 0.5,
  /** Amplitude blend ease time constant (s). Rate is never smoothed. */
  blendTau: 0.22,
} as const;

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function finiteRate(x: number): number {
  return Number.isFinite(x) ? Math.max(0, x) : 0;
}

export function createArmStroke(): ArmStrokeState {
  return {
    left: { phase: ARM_STROKE.alternateOffset, rate: 0, blend: 0 },
    right: { phase: 0, rate: 0, blend: 0 },
  };
}

function stepSide(
  prev: ArmStrokeSide,
  dt: number,
  rateIn: number,
  blendIn: number | undefined,
): ArmStrokeSide {
  // Rate is taken directly from the input cadence — no smoothing, no board
  // term anywhere in this function.
  const rate = finiteRate(rateIn);
  // A resting arm freezes mid-cycle; resuming continues seamlessly (the same
  // contract as the propulsion stroke phase in src/movement.ts).
  const phase = (prev.phase + dt * rate) % 1;
  const blendTarget = clamp(
    blendIn !== undefined && Number.isFinite(blendIn) ? blendIn : rate > 0 ? 1 : 0,
    0,
    1,
  );
  const blend =
    prev.blend + (blendTarget - prev.blend) * (1 - Math.exp(-dt / ARM_STROKE.blendTau));
  return { phase, rate, blend };
}

/**
 * One dt-correct step of the per-arm stroke state. Pure. The returned phases
 * advance exactly at the input cadences, whatever the board is doing.
 */
export function stepArmStroke(prev: ArmStrokeState, input: ArmStrokeInput): ArmStrokeState {
  const dt = Math.max(0, Number.isFinite(input.dt) ? input.dt : 0);
  if (dt <= 0) {
    return {
      left: { ...prev.left, rate: finiteRate(input.leftRate) },
      right: { ...prev.right, rate: finiteRate(input.rightRate) },
    };
  }
  return {
    left: stepSide(prev.left, dt, input.leftRate, input.leftBlend),
    right: stepSide(prev.right, dt, input.rightRate, input.rightBlend),
  };
}
