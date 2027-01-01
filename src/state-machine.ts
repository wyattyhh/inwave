// Physical surfer state machine: LINEUP (prone zen idle) / PADDLE /
// POSITIONING / SITTING / TURNING (seated pivot) / READY (facing shore,
// auto-lied prone, waiting for the player) / LIE_DOWN (kick start) / CHASE
// (catch paddle) / TAKEOFF / RIDING / PUSH_OVER / TURTLE_ROLL / WIPEOUT.
// States are physical, not level flow: the wave does not wait, and every
// transition is interruptible except the committed pivot.
//
// Control scheme (owner, 2026-12-31): the default pose is PRONE on the board
// facing the sea. Drag forward paddles / positions; a down swipe/drag sits
// the prone surfer up immediately (body action executes on input, no slow
// ramp), and continuing the held pull to ~turnHold (0.8 s) commits the seated
// pivot turn toward shore in one fluid motion (no segmented stop). The board
// turn keeps its acceleration inertia and the pivot is uninterruptible once
// triggered. Sitting + a held pull-back commits the pivot after turnHold;
// sitting + drag forward lies back down. After the pivot completes the surfer
// auto-lies prone facing shore (READY): the chase does NOT start by itself -
// a forward drag starts the catch paddling. A pull back during the chase
// aborts it back to the seaward sitting pose. TAKEOFF is still triggered by the catch window
// (established propulsion), never by a button or a fixed timer - but the
// outcome is probabilistic (owner 2026-12-31): ride / caught-but-weak glide /
// foot slip on marginal timing. There is NO automatic paddle-back anywhere:
// after a miss, a wipeout or the end of a ride the surfer stays where they
// are and paddles back manually. After pop-up (TAKEOFF/RIDING) every drag
// direction only sways the camera/gaze; a swipe down must never sit the
// standing rider or lie them prone.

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
 * catch flags to a physical state. TURNING is orchestrator-owned and
 * uninterruptible once committed; READY waits prone for the player's forward
 * drag to start the chase.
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
    // Facing shore, already auto-lied prone: a forward drag starts the catch
    // paddling, a fresh pull-back turns back around to face the sea. The
    // orchestrator owns that abort's turnBack=true (yaw 0 -> SITTING), just
    // as it does for the chase abort.
    if (ctx.action === "paddle") return "LIE_DOWN";
    if (ctx.action === "turn" && !ctx.turnDisconnected) return "TURNING";
    return "READY";
  }
  if (prev === "SITTING") {
    // Drag forward lies back down prone; the pivot trigger is hold-gated by
    // the orchestrator, so a plain turn sector stays sitting.
    if (ctx.action === "paddle") return "PADDLE";
    if (ctx.action === "positioning") return "POSITIONING";
    return "SITTING";
  }
  if (prev === "TURNING") {
    // Fully orchestrator-owned and uninterruptible once triggered: completes
    // into READY (auto-lied prone) or SITTING on an abort turn-back.
    return "TURNING";
  }
  // Prone states (LINEUP / PADDLE / POSITIONING): forward paddles, diagonals
  // position; a fresh down swipe/drag sits the surfer up immediately. The
  // pivot commit stays hold-gated by the orchestrator (the board turn itself
  // keeps its acceleration inertia).
  if (ctx.action === "paddle") return "PADDLE";
  if (ctx.action === "positioning") return "POSITIONING";
  if (ctx.action === "turn" && !ctx.turnDisconnected) return "SITTING";
  return "LINEUP";
}
