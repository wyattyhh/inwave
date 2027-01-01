// The chase gesture state machine.
//
// One input only (constitution 5): a continuous pointer drag. This module
// resolves that drag into the gestures the owner control scheme defines
// (AGENTS.md, "Intuitive controls principle", Wyatt 2027-01-01):
//
//   pull down               -> sit up (prone -> SITTING), on the input frame
//   pull down held 0.8 s   -> continuous automatic turn, then auto-prone
//   swipe up                -> sit -> prone; prone facing shore -> sprint chase
//   left/right in the chase -> head look + takeoff angle only (never steering)
//   pull down when locked in-> abandon: turn back to the sea
//
// The machine is pure: no DOM, no Three.js, no wave field. It owns the hold
// threshold, the gesture consumption (a committed gesture can never fire
// twice) and the direction of the automatic turn, and it reports the arm
// that waves during the turn - always the arm OPPOSITE the turn, so the
// surfer balances the turn with the outside arm.

import type { DragAction } from "./input.ts";
import { PRONE_STATES, wrapAngle, type SurferState } from "./state-machine.ts";

/**
 * Pull-back hold that commits the automatic turn (seconds). The owner value
 * is 0.8 s (params.turnHold carries it at runtime so it stays tunable).
 */
export const TURN_HOLD_SECONDS = 0.8;

/** States where the surfer is locked in on the shoreward line. */
export const LOCKED_IN_STATES = ["READY", "LIE_DOWN", "CHASE"] as const;

/** The gesture sectors a drag can resolve to. */
export const CHASE_GESTURES = ["idle", "pull", "sprint", "sideways"] as const;
export type ChaseGesture = (typeof CHASE_GESTURES)[number];

/** Direction of an automatic turn. */
export type TurnDirection = "shoreward" | "seaward";

export interface ChaseGestureState {
  /** The gesture sector the current drag resolves to. */
  gesture: ChaseGesture;
  /** Seconds the pull-back hold has accumulated in this gesture. */
  holdTime: number;
  /**
   * The gesture is spent: a committed turn consumed it, so it cannot act
   * again until the pointer leaves the down sector.
   */
  spent: boolean;
}

export interface ChaseGestureStep {
  /** The gesture state after this step. */
  state: ChaseGestureState;
  /** The pull-down sits the prone surfer up on this frame. */
  sitUp: boolean;
  /** The gesture commits an automatic turn on this frame (null = no turn). */
  turn: TurnDirection | null;
  /** Signed direction of that turn: +1 = right, -1 = left, 0 = none. */
  turnSign: 0 | 1 | -1;
  /** The arm that waves during that turn (always opposite the turn). */
  waveArm: -1 | 0 | 1;
}

export interface ChaseGestureInput {
  /** The physical state the gesture is applied to. */
  mode: SurferState;
  /** The drag sector of the current frame. */
  action: DragAction;
  /** The pointer is down. */
  active: boolean;
  /** Seconds since the last step. */
  dt: number;
  /** The pull-back hold threshold in seconds (params.turnHold). */
  hold: number;
  /** The board heading the turn direction is measured from (rad). */
  yaw: number;
  /**
   * The pop-up owns the board: a down drag is camera-only there, so it can
   * never sit the rider up nor commit a turn.
   */
  popUp?: boolean;
}

export function createChaseGestureState(): ChaseGestureState {
  return { gesture: "idle", holdTime: 0, spent: false };
}

/** The gesture sector a drag resolves to (pure classification). */
export function classifyChaseGesture(action: DragAction, active: boolean): ChaseGesture {
  if (!active) return "idle";
  if (action === "turn") return "pull";
  if (action === "paddle") return "sprint";
  return "sideways";
}

/** True while the surfer is locked in on the shoreward line. */
export function isLockedIn(mode: SurferState): boolean {
  return (LOCKED_IN_STATES as readonly string[]).includes(mode);
}

/** True while the surfer lies prone on the board (facing the sea). */
export function isProneState(mode: SurferState): boolean {
  return (PRONE_STATES as readonly string[]).includes(mode);
}

/**
 * Signed direction of a turn toward the given target: +1 = the board turns
 * right, -1 = it turns left. Uses the same shortest-path wrap as the
 * movement layer, so the branch cut never flips the sign.
 */
export function turnSignToward(targetYaw: number, yaw: number): 0 | 1 | -1 {
  const d = wrapAngle(targetYaw - yaw);
  if (d > 1e-6) return 1;
  if (d < -1e-6) return -1;
  return 0;
}

/**
 * The arm that waves during an automatic turn: the arm OPPOSITE the turn
 * direction (+1 right turn -> -1 left arm waves). Zero when there is no turn.
 */
export function turnWaveArm(turnSign: number): -1 | 0 | 1 {
  if (turnSign > 0) return -1;
  if (turnSign < 0) return 1;
  return 0;
}

/**
 * Step the gesture machine.
 *
 * The rules, in the order they apply:
 *  1. A gesture is spent when the pull that committed a turn was consumed.
 *     It stays spent until the pointer leaves the down sector, so one hold
 *     can never fire two turns.
 *  2. The pull-down sits the prone surfer up immediately (a body action on
 *     input, no slow ramp).
 *  3. The same continuous pull accumulates the hold; at the threshold
 *     (0.8 s) it commits the automatic turn toward shore.
 *  4. Releasing (or leaving the down sector) before the threshold cancels
 *     the hold: no turn, the surfer stays where it is.
 *  5. A fresh pull while locked in (facing shore, chasing) abandons the
 *     shoreward line and turns back to the sea.
 */
export function stepChaseGesture(
  prev: ChaseGestureState,
  input: ChaseGestureInput,
): ChaseGestureStep {
  const dt = Math.max(0, input.dt);
  const threshold = Math.max(0.01, input.hold);

  let spent = input.action === "turn" ? prev.spent : false;
  if (input.popUp && input.action === "turn") spent = true;

  const gesture = classifyChaseGesture(input.action, input.active);

  let holdTime = prev.holdTime;
  let sitUp = false;
  let turn: TurnDirection | null = null;

  const prone = isProneState(input.mode);
  const holdingPull = input.active && input.action === "turn" && !spent;

  // The pull-down body action: the prone surfer sits up at once.
  if (prone && holdingPull) sitUp = true;

  // The hold logic sees the state after the sit-up.
  const seated = sitUp || input.mode === "SITTING";
  if (seated || (holdingPull && prone)) {
    if (holdingPull) {
      holdTime += dt;
      // The threshold: 0.8 s of held pull commits the automatic turn. Compare
      // THIS frame's accumulated hold (not the previous frame's) so the turn
      // fires on the exact frame the threshold is reached, with no one-frame lag.
      if (seated && holdTime + 1e-9 >= threshold) {
        turn = "shoreward";
        spent = true;
        holdTime = 0;
      }
    } else {
      // Release / sector change cancels a partial hold.
      holdTime = 0;
    }
  } else if (input.mode !== "TURNING") {
    holdTime = 0;
  }

  // A fresh pull while locked in abandons the shoreward line: turn back to
  // the sea with the same orchestrator-owned abort path.
  if (isLockedIn(input.mode) && input.action === "turn" && !spent) {
    turn = "seaward";
    spent = true;
    holdTime = 0;
  }

  let turnSign: 0 | 1 | -1 = 0;
  if (turn === "shoreward") turnSign = turnSignToward(Math.PI, input.yaw);
  else if (turn === "seaward") turnSign = turnSignToward(0, input.yaw);

  return {
    state: { gesture, holdTime, spent },
    sitUp,
    turn,
    turnSign,
    waveArm: turnWaveArm(turnSign),
  };
}
