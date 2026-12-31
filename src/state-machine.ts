// Physical surfer state machine (P02): LINEUP / POSITIONING / TURNING /
// PADDLE / TAKEOFF. States are physical, not level flow: the wave does not
// wait, and every transition is interruptible. TAKEOFF is triggered
// automatically by the catch window (established propulsion), never by a
// button or a fixed timer.

import type { DragAction } from "./input.ts";

export const SURFER_STATES = ["LINEUP", "POSITIONING", "TURNING", "PADDLE", "LIE_DOWN", "CHASE", "TAKEOFF", "RIDING", "PUSH_OVER", "TURTLE_ROLL"] as const;
export type SurferState = (typeof SURFER_STATES)[number];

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
  /** True once the down-drag turn has completed; cleared after leaving the turn sector. */
  turnDisconnected: boolean;
  turnAtShore: boolean;
  /** Set when the catch window reaches its takeoff phase. */
  takeoff: boolean;
}

/**
 * Pure transition rules. The caller owns yaw/turn completion; this maps the
 * continuous input sector and turn edge flags to a physical state.
 */
export function resolveState(prev: SurferState, ctx: StateContext): SurferState {
  if (prev === "RIDING") return "RIDING";
  if (prev === "PUSH_OVER" || prev === "TURTLE_ROLL") return prev;
  // Established propulsion (catch window) and a fresh pull-down abort are the
  // two events that interrupt the automatic lie-down / chase; idle, paddle and
  // positioning keep the hands-free chase on its committed line.
  if (prev === "TAKEOFF" || ctx.takeoff) return "TAKEOFF";
  if (ctx.action === "turn" && !ctx.turnDisconnected && !ctx.turnAtShore) {
    return "TURNING";
  }
  if (prev === "LIE_DOWN" || prev === "CHASE") return prev;
  if (ctx.action === "paddle") return "PADDLE";
  if (ctx.action === "positioning") return "POSITIONING";
  return "LINEUP";
}
