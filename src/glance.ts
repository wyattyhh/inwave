// Look-back glance, subtle peak head bias and the angled-takeoff channel.
// Pure maths: no DOM, no Three.js. One horizontal drag offset feeds both the
// head glance and (during the auto catch-paddle) the board angle target, while
// the movement layer alone owns the board heading.

import type { Params } from "./params.ts";
import { wrapAngle } from "./state-machine.ts";
import { waveCrestZ, type Wave } from "./wave.ts";

export const GLANCE = {
  /** Normalised horizontal offset (drag reference widths) where look/angle starts. */
  deadZone: 0.08,
  /** Normalised horizontal offset for a full look/angle. */
  fullOffset: 0.62,
  /** Inertia tau engaging a glance (head leads the slower board). */
  engageTau: 0.16,
  /** Inertia tau returning the head forward after release/centre. */
  returnTau: 0.42,
  /** Relative bearing (rad) where the automatic peak bias starts to engage. */
  biasNearAngle: 1.0,
  /** Relative bearing (rad) where the automatic peak bias is full. */
  biasFullAngle: 2.2,
  /** Approaching-wave range (m) where the automatic bias starts to engage. */
  biasWaveRange: 38,
  /**
   * Metres the crest may pass behind (shoreward of) the rider while its bias
   * fades to zero. Without this window the wave is dropped the instant it
   * passes and the bias target snaps to zero in one frame.
   */
  biasPassFade: 1.8,
  /** Lateral metres over which the peak side gate opens (no flip at dead behind). */
  biasSideMeters: 1.5,
  /** Manual glance amplifies the automatic bias up to 1 + this. */
  biasAmplify: 0.8,
  /** Seated-turn base gaze lead toward shore (existing readable sweep). */
  turnLead: 0.62,
} as const;

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / Math.max(1e-6, b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** 0..1 eased amount from a smoothed horizontal offset (dead zone removed). */
export function glanceAmount(offsetNorm: number): number {
  const mag = Math.abs(offsetNorm);
  if (mag <= GLANCE.deadZone) return 0;
  const k = clamp((mag - GLANCE.deadZone) / (GLANCE.fullOffset - GLANCE.deadZone), 0, 1);
  return k * k * (3 - 2 * k);
}

/** Signed manual look offset (rad) from the smoothed horizontal drag offset. */
export function manualLookOffset(offsetNorm: number, maxYaw: number): number {
  return Math.sign(offsetNorm) * Math.max(0, maxYaw) * glanceAmount(offsetNorm);
}

/** Signed board angle offset from straight-to-shore for an angled takeoff (rad). */
export function angleOffset(offsetNorm: number, maxAngle: number): number {
  return Math.sign(offsetNorm) * Math.max(0, maxAngle) * glanceAmount(offsetNorm);
}

/**
 * Linear look channel used by the standing/chase/takeoff camera look (owner
 * 2027-01-02): look angle = drag offset (reference swipe widths) * sensitivity
 * (rad per reference width), clamped to the cap. Strictly proportional — no
 * dead-zone subtraction, no ease curve, no fixed step — so double the drag
 * doubles the look and 4–8 px micro swipes turn the camera proportionally.
 */
export function linearLook(offsetNorm: number, sensitivity: number, maxYaw: number): number {
  const cap = Math.max(0, Number.isFinite(maxYaw) ? maxYaw : 0);
  const gain = Number.isFinite(sensitivity) && sensitivity > 0 ? sensitivity : 0;
  return clamp(offsetNorm * gain, -cap, cap);
}

/**
 * Chase look-back glance: the linear look plus the subtle automatic peak
 * bias, which fades as the manual look reaches the cap so it never pulls a
 * committed look-back off the wave. Only the head/camera channel moves; the
 * board line stays automatic.
 */
export function linearChaseGlance(
  offsetNorm: number,
  bias: number,
  sensitivity: number,
  maxYaw: number,
): number {
  const cap = Math.max(0, Number.isFinite(maxYaw) ? maxYaw : 0);
  const manual = linearLook(offsetNorm, sensitivity, cap);
  const w = Math.min(1, Math.abs(manual) / Math.max(0.2, cap));
  const b = Number.isFinite(bias) ? bias : 0;
  return clamp(manual + b * (1 - 0.75 * w), -cap, cap);
}

/** Manual offset amplifies the subtle automatic peak bias, then clamps to the cap. */
export function amplifiedLook(manual: number, bias: number, maxYaw: number): number {
  const cap = Math.max(0, maxYaw);
  const amp = 1 + GLANCE.biasAmplify * Math.min(1, Math.abs(manual) / Math.max(0.2, cap));
  return clamp(manual + bias * amp, -cap, cap);
}

export interface ApproachingPeak {
  wave: Wave;
  /** Peak world x. */
  x: number;
  /** Crest world z at the sampled time. */
  z: number;
  /**
   * Metres the crest is behind (seaward of) the player; slightly negative
   * (up to `GLANCE.biasPassFade`) while a just-passed crest's bias fades out.
   */
  gap: number;
}

/**
 * Nearest wave crest approaching from seaward (behind a shore-facing surfer),
 * kept briefly after the crest passes so its head bias can fade out smoothly
 * instead of snapping to zero the frame it crosses the rider.
 */
export function nearestApproachingPeak(
  waves: readonly Wave[],
  x: number,
  z: number,
  t: number,
  range: number = GLANCE.biasWaveRange,
): ApproachingPeak | null {
  let best: ApproachingPeak | null = null;
  for (const wave of waves) {
    if (t > wave.endTime) continue;
    const crestZ = waveCrestZ(wave, t);
    const gap = z - crestZ;
    if (gap < -GLANCE.biasPassFade || gap > range) continue;
    if (best === null || gap < best.gap) {
      best = { wave, x: wave.peakX, z: crestZ, gap };
    }
  }
  return best;
}

/** Signed subtle head bias (rad) toward the nearest approaching wave peak. */
export function peakHeadBias(
  peak: ApproachingPeak | null,
  x: number,
  z: number,
  boardYaw: number,
  params: Params,
): number {
  if (!peak) return 0;
  const dx = peak.x - x;
  const dz = peak.z - z;
  const bearing = Math.atan2(dx, -dz);
  const rel = wrapAngle(bearing - boardYaw);
  const behind = smoothstep(GLANCE.biasNearAngle, GLANCE.biasFullAngle, Math.abs(rel));
  // Board right vector is (cos yaw, sin yaw); its sign picks the shoulder side.
  const lateral = dx * Math.cos(boardYaw) + dz * Math.sin(boardYaw);
  const side = smoothstep(0, GLANCE.biasSideMeters, Math.abs(lateral));
  // Engagement envelope: fades in over the approach range and back out while
  // the crest passes behind, so the bias never pops in or out at full strength.
  const approach = 1 - smoothstep(GLANCE.biasWaveRange * 0.35, GLANCE.biasWaveRange, Math.max(0, peak.gap));
  const passed = 1 - smoothstep(0, GLANCE.biasPassFade, Math.max(0, -peak.gap));
  const proximity = approach * passed;
  return Math.sign(lateral) * params.glanceBias * behind * side * proximity;
}

export interface ChaseLook {
  /** Board angle target offset from straight-to-shore (rad, + right). */
  angle: number;
  /** Total gaze offset from straight-to-shore (rad, + right / right shoulder). */
  look: number;
  /** Head-only offset relative to the board's angled gaze direction (rad). */
  glance: number;
}

/**
 * One horizontal drag drives the angled takeoff and the diagonal look-back
 * over the same shoulder. `glance` is the head-only offset relative to the
 * board's angled line (capped at the glance cap) so the surfer can look
 * almost straight back over the chosen shoulder even with the board angled;
 * `look` is the total gaze offset from straight-to-shore (angle + glance).
 */
export function chaseLook(
  offsetNorm: number,
  bias: number,
  maxYaw: number,
  maxAngle: number,
): ChaseLook {
  const cap = Math.max(0, maxYaw);
  // The board angle and the head glance are independent channels with
  // independent caps (chaseAngleMax / glanceMaxYaw); neither may clamp the
  // other (tuning can cross them: chaseAngleMax up to 1.05, glanceMaxYaw 0.4).
  const angleCap = Math.max(0, maxAngle);
  const manual = manualLookOffset(offsetNorm, cap);
  const angle = clamp(angleOffset(offsetNorm, angleCap), -angleCap, angleCap);
  // The automatic peak bias is full near the centre and fades as the manual
  // look reaches the cap, so it never pulls a committed look-back off the wave.
  const w = Math.min(1, Math.abs(manual) / Math.max(0.2, cap));
  const biasAmt = bias * (1 - 0.75 * w);
  const glance = clamp(manual + biasAmt, -cap, cap);
  const look = angle + glance;
  return { angle, look, glance };
}

export interface TurnGaze {
  /** Base gaze target before the head-only glance offset (world yaw). */
  desiredYaw: number;
  /** Head-only look-back offset relative to `desiredYaw` (rad). */
  glance: number;
  /** Pre-set angled-takeoff offset from straight-to-shore (rad). */
  angle: number;
}

/**
 * Seated pull-around: the board rotates toward shore under the rider while
 * the head glances back over the chosen shoulder toward the incoming wave.
 * Manual glance takes over from the base shore lead as it grows.
 */
export function seatedTurnGaze(
  offsetNorm: number,
  bias: number,
  maxYaw: number,
  maxAngle: number,
  boardYaw: number,
  shoreTarget: number,
): TurnGaze {
  const cap = Math.max(0, maxYaw);
  const manual = manualLookOffset(offsetNorm, cap);
  const w = Math.min(1, Math.abs(manual) / Math.max(0.2, cap));
  const diff = wrapAngle(shoreTarget - boardYaw);
  const lead = Math.sign(diff) * Math.min(Math.abs(diff), GLANCE.turnLead);
  const glance = amplifiedLook(manual, bias, cap);
  // Pre-set angled takeoff: capped by chaseAngleMax only, never by the glance cap.
  const angleCap = Math.max(0, maxAngle);
  const angle = clamp(angleOffset(offsetNorm, angleCap), -angleCap, angleCap);
  return { desiredYaw: wrapAngle(boardYaw + lead * (1 - w)), glance, angle };
}
