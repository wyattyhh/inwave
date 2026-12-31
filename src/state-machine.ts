// Physical surfer state machine: LINEUP (prone zen idle) / PADDLE /
// POSITIONING / SITTING / TURNING (seated pivot) / READY (facing shore,
// waiting for the player) / LIE_DOWN (kick start) / CHASE (catch paddle) /
// TAKEOFF / RIDING / PUSH_OVER / TURTLE_ROLL / WIPEOUT. States are physical,
// not level flow: the wave does not wait, and every transition is
// interruptible.
//
// Control scheme (owner, 2026-12-31): the default pose is PRONE on the board
// facing the sea. Drag forward paddles / positions; dragging back and HOLDING
// sits up (after ~0.8 s) and, if held longer (~2.5 s total), commits the
// seated pivot turn toward shore. Sitting + a held pull-back commits the
// pivot after a short hold; sitting + drag forward lies back down. After the
// pivot completes the surfer waits facing shore (READY): the chase does NOT
// start by itself - a forward drag starts the catch paddling. A pull back
// during the chase aborts it back to the seaward sitting pose. TAKEOFF is
// still triggered by the catch window (established propulsion), never by a
// button or a fixed timer - but the outcome is probabilistic (owner
// 2026-12-31): ride / caught-but-weak glide / foot slip on marginal timing.
// There is NO automatic paddle-back anywhere: after a miss, a wipeout or the
// end of a ride the surfer stays where they are and paddles back manually.

import type { DragAction } from "./input.ts";

export const SURFER_STATES = [
  "LINEUP",
  "PADDLE",
  "POSITIONING",
  "SITTING",
  "TURNING",
  "READY",
  "LIE_DOWN",
  "CHASE",
  "TAKEOFF",
  "RIDING",
  "PUSH_OVER",
  "TURTLE_ROLL",
  "WIPEOUT",
] as const;
export type SurferState = (typeof SURFER_STATES)[number];

/** Prone states: the surfer lies on the board facing the sea. */
export const PRONE_STATES = ["LINEUP", "PADDLE", "POSITIONING"] as const;

export const SHORE_YAW = Math.PI;
export const AT_SHORE_EPS = 0.02;

/** Wrap an angle to (-PI, PI]. */
export function wrapAngle(a: number): number {
  let x = a % (Math.PI * 2);
  if (x <= -Math.PI) x += Math.PI * 2;
  if (x > Math.PI) x -= Math.PI * 2;
  return x;
}

/** Shore target from the current heading (shortest way around toward +z). */
export function shoreTargetYaw(yaw: number): number {
  return yaw >= 0 ? Math.PI : -Math.PI;
}

export function isAtShore(yaw: number, eps = AT_SHORE_EPS): boolean {
  const w = wrapAngle(yaw);
  return Math.abs(Math.abs(w) - Math.PI) <= eps;
}

export interface StateContext {
  action: DragAction;
  /** True once the current down-drag gesture has already been consumed. */
  turnDisconnected: boolean;
  /** Set when the catch window reaches its takeoff phase. */
  takeoff: boolean;
}

/**
 * Pure transition rules. The caller owns hold thresholds, turn completion and
 * the abort turn-back; this maps the continuous input sector and gesture /
 * catch flags to a physical state.
 */
export function resolveState(prev: SurferState, ctx: StateContext): SurferState {
  if (prev === "RIDING") return "RIDING";
  if (prev === "PUSH_OVER" || prev === "TURTLE_ROLL" || prev === "WIPEOUT") return prev;
  // Established propulsion (catch window) interrupts everything automatic.
  if (prev === "TAKEOFF" || ctx.takeoff) return "TAKEOFF";
  if (prev === "LIE_DOWN" || prev === "CHASE") {
    // Hands-free chase: only a fresh pull-down aborts it.
    if (ctx.action === "turn" && !ctx.turnDisconnected) return "TURNING";
    return prev;
  }
  if (prev === "READY") {
    // Facing shore, waiting: a forward drag starts the catch paddling, a
    // fresh pull-back turns back around to face the sea.
    if (ctx.action === "paddle") return "LIE_DOWN";
    if (ctx.action === "turn" && !ctx.turnDisconnected) return "TURNING";
    return "READY";
  }
  if (prev === "SITTING") {
    // Drag forward lies back down prone; the pivot commit is hold-gated by
    // the orchestrator, so a plain turn sector stays sitting.
    if (ctx.action === "paddle") return "PADDLE";
    if (ctx.action === "positioning") return "POSITIONING";
    return "SITTING";
  }
  if (prev === "TURNING") {
    // Fully orchestrator-owned: completes into READY (or SITTING on abort)
    // via turn completion; a drag up interrupts into the abort turn-back.
    return "TURNING";
  }
  // Prone states (LINEUP / PADDLE / POSITIONING): forward paddles, diagonals
  // position; a down-drag begins a hold (sit-up -> pivot commit) owned by the
  // orchestrator, so the turn sector itself keeps the surfer prone here.
  if (ctx.action === "paddle") return "PADDLE";
  if (ctx.action === "positioning") return "POSITIONING";
  return "LINEUP";
}
