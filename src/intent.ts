// Intent layer: the continuous guidance signal between raw drag input and the
// movement layer. It carries direction, distance, pointer speed and a gradual
// release rather than a discrete command. Input never drives animation
// directly (docs/movement-inertia.md).

import type { DragAction, DragFrame } from "./input.ts";

export interface IntentState {
  /** Sector of the current held drag ("idle" once released). */
  action: DragAction;
  active: boolean;
  /** Smoothed drag direction, +x right, +y down; decays after release. */
  dirX: number;
  dirY: number;
  /** Smoothed distance / intensity 0..1. */
  distance: number;
  /** Smoothed pointer speed (reference widths per second, 0..4). */
  pointerSpeed: number;
  /** Low-passed horizontal drag offset in reference widths (+right, -left). */
  offsetX: number;
  /** Smoothed forward paddle throttle 0..1. */
  forward: number;
  /** Smoothed lateral positioning steer -1..1. */
  lateral: number;
  /** Smoothed down-drag (sit-up / turn hold) throttle 0..1. */
  turn: number;
  /** Smoothed overall effort 0..1. */
  effort: number;
  /** 0 while held; rises smoothly 0..1 after release (gradual release). */
  release: number;
}

export function createIntent(): IntentState {
  return {
    action: "idle",
    active: false,
    dirX: 0,
    dirY: 0,
    distance: 0,
    pointerSpeed: 0,
    offsetX: 0,
    forward: 0,
    lateral: 0,
    turn: 0,
    effort: 0,
    release: 0,
  };
}

/**
 * Step the intent layer. A fast pointer changes intent faster than a slow
 * subtle drag (speed = intent change rate); releasing decays toward rest
 * instead of snapping to zero.
 */
export function stepIntent(prev: IntentState, input: DragFrame, dt: number): IntentState {
  const step = Math.max(0, dt);
  if (step <= 0) return { ...prev };
  const active = input.active;
  const speedFactor = 1 + Math.min(input.speed, 4) * 0.55;
  const followRate = active ? 2.6 * speedFactor : 1.15;
  const releaseRate = active ? 7 : 1.35;
  const k = 1 - Math.exp(-step * followRate);
  const kr = 1 - Math.exp(-step * releaseRate);

  let targetForward = 0;
  let targetLateral = 0;
  let targetTurn = 0;
  let targetEffort = 0;
  if (active) {
    if (input.action === "paddle") {
      targetForward = input.distance;
      targetEffort = input.distance;
    } else if (input.action === "positioning") {
      // Diagonal drag keeps a forward component and steers sideways.
      const fwd = Math.max(0, -input.dirY);
      targetForward = input.distance * fwd;
      targetLateral = input.dirX * input.distance;
      targetEffort = input.distance;
    } else if (input.action === "turn") {
      targetTurn = input.distance;
      targetEffort = input.distance;
    }
  }

  const forward = prev.forward + (targetForward - prev.forward) * k;
  const lateral = prev.lateral + (targetLateral - prev.lateral) * k;
  const turn = prev.turn + (targetTurn - prev.turn) * k;
  const effort = prev.effort + (targetEffort - prev.effort) * k;

  const dx = active ? input.dirX : 0;
  const dy = active ? input.dirY : 0;
  const dirX = prev.dirX + (dx - prev.dirX) * k;
  const dirY = prev.dirY + (dy - prev.dirY) * k;
  const distance = prev.distance + ((active ? input.distance : 0) - prev.distance) * k;
  const pointerSpeed = prev.pointerSpeed + (input.speed - prev.pointerSpeed) * (1 - Math.exp(-step * 8));
  // Low-pass the horizontal offset so look-back / angle targets never inherit
  // per-frame pointer noise; the dead zone is applied later by glanceAmount.
  // Clamp the raw target to +/-1 reference widths: a swipe is a normalized
  // 0..1 steering channel that scales within the matched takeoff cap instead
  // of growing without bound on long drags.
  const rawOffsetX = active && input.refPx > 0 ? input.dx / input.refPx : 0;
  const targetOffsetX = rawOffsetX < -1 ? -1 : rawOffsetX > 1 ? 1 : rawOffsetX;
  const offsetX = prev.offsetX + (targetOffsetX - prev.offsetX) * (1 - Math.exp(-step * 10));
  const release = prev.release + ((active ? 0 : 1) - prev.release) * kr;

  return {
    action: active ? input.action : "idle",
    active,
    dirX,
    dirY,
    distance,
    pointerSpeed,
    offsetX,
    forward,
    lateral,
    turn,
    effort,
    release,
  };
}
