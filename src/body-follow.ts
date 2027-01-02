// Body follow-through chain: decouples the visible first-person body segments
// (chest -> hips -> legs/feet) from the board heading so a turn ripples
// head -> chest -> hips -> legs with progressively more lag instead of the
// whole body yawing as one rigid piece with the board.
//
// Root cause this replaces: every visible body part (torso mesh, thighs,
// knees, shins, feet) is a child of boardGroup, so before this module the
// whole body rotated as one rigid doll with the board heading; the only
// decoupling was `torsoMesh.rotation.y = bodyDelta * 0.12` and a symmetric
// arm `turnSpread`, with no lag, no per-segment chain and no joint limits.
//
// Model (body-local relative yaw offsets, NOT world yaws):
//   head   = wrapped (base gaze - board heading)  — already leads via the pose
//            layer's gaze cascade (GAZE_CASCADE_TAU); glance never feeds the
//            body chain (docs/movement-inertia.md), so the glance offset is
//            subtracted before use.
//   chest  = underdamped 2nd-order spring toward a head-lead blend of
//            head/body, giving the small natural overshoot-and-settle.
//   hips   = exponential lag following the chest, clamped to a joint limit
//            relative to the chest.
//   legs   = exponential lag following the hips, clamped relative to the hips.
// Every stage is dt-correct (exact exponential laws / substepped semi-implicit
// spring), so 30/60/120 Hz and variable frame times trace the same curve.
// All angles are relative offsets wrapped through wrapAngle, so a world yaw
// crossing +/-180 deg never spins a segment the long way.
//
// Arm modulation: prone paddling gains inside/outside stroke asymmetry
// (phase shift + amplitude per arm) proportional to turn rate; riding gains
// a brace/counter-balance (lead arm reaches, trailing arm counter-rotates)
// proportional to turn rate, easing to neutral when going straight.
//
// Pure TypeScript: no DOM / Three.js, unit-testable in node --test.

import type { Params } from "./params.ts";
import { wrapAngle } from "./state-machine.ts";

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** Resolved (clamped-to-safe-ranges) body-follow parameters. */
export interface BodyFollowConfig {
  headLead: number;
  chestTau: number;
  chestOvershoot: number;
  hipsTau: number;
  legsTau: number;
  chestYawClamp: number;
  hipsYawClamp: number;
  legsYawClamp: number;
  rollGain: number;
  hipShift: number;
  kneeCompress: number;
  armPaddleAsym: number;
  armBrace: number;
  turnRef: number;
}

/**
 * Safe ranges for every body-follow ?tune param. Parsed URL values are
 * clamped here at consumption time, so an out-of-range or absurd ?tune value
 * can never destabilise the animation; defaults below are the shipped look.
 */
const BODY_PARAM_LIMITS: readonly (readonly [number, number])[] = [
  [0, 1], // headLead
  [0.03, 0.5], // chestTau
  [0, 0.3], // chestOvershoot (fraction of step, 0 = no overshoot)
  [0.05, 0.8], // hipsTau
  [0.05, 1.2], // legsTau
  [0, 1.2], // chestYawClamp (rad)
  [0, 0.9], // hipsYawClamp (rad, relative to chest)
  [0, 0.7], // legsYawClamp (rad, relative to hips)
  [0, 0.6], // rollGain (rad at full turn)
  [0, 0.2], // hipShift (m at full turn)
  [0, 0.15], // kneeCompress (m at full carve)
  [0, 1], // armPaddleAsym
  [0, 1], // armBrace
  [0.4, 3], // turnRef (rad/s that counts as a "full" turn)
];

/** Clamp every body-follow param into its safe range (non-finite -> default). */
export function resolveBodyFollowParams(params: Params): BodyFollowConfig {
  const raw = [
    params.bodyHeadLead,
    params.bodyChestTau,
    params.bodyChestOvershoot,
    params.bodyHipsTau,
    params.bodyLegsTau,
    params.bodyChestYawClamp,
    params.bodyHipsYawClamp,
    params.bodyLegsYawClamp,
    params.bodyRollGain,
    params.bodyHipShift,
    params.bodyKneeCompress,
    params.bodyArmPaddleAsym,
    params.bodyArmBrace,
    params.bodyTurnRef,
  ];
  const out = {} as BodyFollowConfig;
  const keys: (keyof BodyFollowConfig)[] = [
    "headLead",
    "chestTau",
    "chestOvershoot",
    "hipsTau",
    "legsTau",
    "chestYawClamp",
    "hipsYawClamp",
    "legsYawClamp",
    "rollGain",
    "hipShift",
    "kneeCompress",
    "armPaddleAsym",
    "armBrace",
    "turnRef",
  ];
  for (let i = 0; i < keys.length; i++) {
    const v = raw[i]!;
    const [lo, hi] = BODY_PARAM_LIMITS[i]!;
    const safe = typeof v === "number" && Number.isFinite(v) ? v : (lo + hi) / 2;
    (out[keys[i]!] as number) = clamp(safe, lo, hi);
  }
  return out;
}

export interface BodyFollowState {
  /** Chest relative-yaw spring (position + velocity, board-local rad). */
  chestX: number;
  chestV: number;
  hipsYaw: number;
  legsYaw: number;
  /** Smoothed roll into the turn (rad) and lateral hip shift (m). */
  roll: number;
  hipShift: number;
  /** Smoothed riding carve knee compression (m). */
  kneeCompress: number;
  /** Smoothed arm modulator intensities 0..1 (prone paddle asym, ride brace). */
  paddleAsym: number;
  brace: number;
  /** Smoothed kick-out swing boost blend 0..1. */
  kickOut: number;
  /** Last applied frame (external re-seed detection / debugging). */
  last: BodyFollowFrame | null;
}

export interface BodyFollowInput {
  dt: number;
  /** Board heading (world rad). */
  boardYaw: number;
  /** Full gaze yaw including the glance offset (world rad). */
  gazeYaw: number;
  /** Head-only glance offset relative to the base gaze (rad); never feeds the body. */
  glanceYaw?: number;
  /** Lagged body/shoulder heading from the pose layer (world rad). */
  bodyYaw: number;
  /** Smoothed signed yaw rate (rad/s, + right). */
  turnRate: number;
  /** Smoothed lean into the turn -1..1. */
  lean?: number;
  /** 0..1 standing/riding blend (0 prone, 1 standing). */
  popUp: number;
  /** 0..1 kick-start activity (feet kicking / kick-out splash). */
  kick?: number;
  /** Confirmed kick-out: legs swing through with extra lag, arms brace harder. */
  kickOut?: boolean;
  params: Params;
}

export interface BodyFollowFrame {
  /** Head segment yaw relative to the board (rad; base gaze, glance excluded). */
  headYaw: number;
  /** Chest yaw relative to the board (rad, board-local rotation.y sense). */
  chestYaw: number;
  /** Hips yaw relative to the board (rad). */
  hipsYaw: number;
  /** Legs/feet yaw relative to the board (rad). */
  legsYaw: number;
  /** Roll into the turn: chest (rad) and hips (rad), + = same sense as board lean. */
  chestRoll: number;
  hipsRoll: number;
  /** Lateral hip shift into the turn (m, + toward the inside rail). */
  hipShift: number;
  /** Riding carve knee compression (m). */
  kneeCompress: number;
  /** Clamped |turnRate| / turnRef, 0..1. */
  turnIntensity: number;
  /** Signed normalised turn rate (turnRate / turnRef, clamped -1.5..1.5). */
  turnNorm: number;
  /** Prone paddle stroke asymmetry intensity 0..1 (fades out standing). */
  paddleAsym: number;
  /** Riding arm brace intensity 0..1 (fades in standing, boosted on kick-out). */
  brace: number;
  /** @internal spring velocity, kept for tests/debugging. */
  chestV: number;
}

const SPRING_MAX_SUBSTEP = 1 / 90;
// 2027-01-02 body-response retune (owner: faster, more responsive, still
// graceful): the arm brace engages promptly with the carve and eases out
// without lingering; roll / hip shift / knee compression follow the turn
// intensity within a carve beat (~0.2 s to 90%) instead of trailing it.
const ARM_TAU_UP = 0.06;
const ARM_TAU_DOWN = 0.2;
const ROLL_TAU = 0.09;
const KICKOUT_TAU = 0.1;

export function createBodyFollow(): BodyFollowState {
  return {
    chestX: 0,
    chestV: 0,
    hipsYaw: 0,
    legsYaw: 0,
    roll: 0,
    hipShift: 0,
    kneeCompress: 0,
    paddleAsym: 0,
    brace: 0,
    kickOut: 0,
    last: null,
  };
}

/**
 * Damping ratio for a target overshoot fraction (fraction of the step size
 * the spring may overshoot once). OS = exp(-pi*z/sqrt(1-z^2)); 0 -> critical.
 */
function dampingRatioForOvershoot(overshoot: number): number {
  if (overshoot <= 1e-4) return 1;
  const ln = Math.log(clamp(overshoot, 1e-4, 0.3));
  const z = Math.sqrt((Math.PI * Math.PI) / (ln * ln + Math.PI * Math.PI));
  return clamp(z, 0.4, 1);
}

/**
 * Advance the per-segment follow-through chain one frame. Returns the new
 * state AND the applied frame (callers read segment yaws / roll / arm
 * intensities off the frame).
 */
export function stepBodyFollow(
  prev: BodyFollowState,
  input: BodyFollowInput,
): BodyFollowState {
  const dt = clamp(Number.isFinite(input.dt) ? input.dt : 0, 0, 0.5);
  const cfg = resolveBodyFollowParams(input.params);
  const next: BodyFollowState = { ...prev, last: prev.last };

  if (dt <= 0) {
    // Frozen (review still capture): keep the last applied pose, no motion.
    return prev.last ? { ...prev, last: prev.last } : prev;
  }

  const turnRate = Number.isFinite(input.turnRate) ? input.turnRate : 0;
  const turnNorm = clamp(turnRate / cfg.turnRef, -1.5, 1.5);
  const intensity = Math.min(1, Math.abs(turnNorm));

  // Segments are board-LOCAL relative yaw offsets. All inputs are wrapped
  // through shortest-arc diffs so a world heading crossing +/-180 deg is a
  // small step, never a long-way spin.
  const glance = Number.isFinite(input.glanceYaw ?? 0) ? (input.glanceYaw ?? 0) : 0;
  const headYaw = wrapAngle(
    (Number.isFinite(input.gazeYaw) ? input.gazeYaw : input.boardYaw) -
      glance -
      input.boardYaw,
  );
  const bodyYawRel = wrapAngle(
    (Number.isFinite(input.bodyYaw) ? input.bodyYaw : input.boardYaw) - input.boardYaw,
  );

  // 1. Chest: underdamped spring toward the head-lead blend, clamped to its
  //    joint range off the board heading. Substepped semi-implicit Euler on a
  //    fixed grid keeps it stable and near-identical at any frame rate.
  const chestTarget = clamp(
    cfg.headLead * headYaw + (1 - cfg.headLead) * bodyYawRel,
    -cfg.chestYawClamp,
    cfg.chestYawClamp,
  );
  const zeta = dampingRatioForOvershoot(cfg.chestOvershoot);
  const omega = 1 / cfg.chestTau;
  const substeps = Math.max(1, Math.ceil(dt / SPRING_MAX_SUBSTEP));
  const h = dt / substeps;
  let x = prev.chestX;
  let v = prev.chestV;
  for (let i = 0; i < substeps; i++) {
    const a = omega * omega * (chestTarget - x) - 2 * zeta * omega * v;
    v += a * h;
    x += v * h;
  }
  const chestYaw = clamp(x, -cfg.chestYawClamp, cfg.chestYawClamp);

  // 2. Hips: exponential lag following the chest, joint-limited relative to
  //    the chest so the hips can never twist impossibly far off the torso.
  const hipsLag = Math.exp(-dt / cfg.hipsTau);
  let hips = chestYaw + (prev.hipsYaw - chestYaw) * hipsLag;
  hips = chestYaw - clamp(wrapAngle(chestYaw - hips), -cfg.hipsYawClamp, cfg.hipsYawClamp);

  // 3. Legs/feet: most lag, joint-limited relative to the hips; on a kick-out
  //    the swing target gets extra throw so the legs sweep through and settle.
  const kickOutBlend = clamp(
    prev.kickOut + ((input.kickOut ? 1 : 0) - prev.kickOut) * (1 - Math.exp(-dt / KICKOUT_TAU)),
    0,
    1,
  );
  const legsTarget = clamp(
    hips + turnNorm * 0.18 * kickOutBlend,
    hips - cfg.legsYawClamp,
    hips + cfg.legsYawClamp,
  );
  const legsLag = Math.exp(-dt / cfg.legsTau);
  let legs = hips + (prev.legsYaw - hips) * legsLag;
  legs = hips - clamp(wrapAngle(hips - legs), -cfg.legsYawClamp, cfg.legsYawClamp);

  // 4. Roll / hip shift / knee compression follow the smoothed turn intensity
  //    with one lag, so onset and release ease identically (no pops).
  const rollTarget = turnNorm * cfg.rollGain;
  const roll = prev.roll + (rollTarget - prev.roll) * (1 - Math.exp(-dt / ROLL_TAU));
  const hipShiftTarget = turnNorm * cfg.hipShift;
  const hipShift =
    prev.hipShift + (hipShiftTarget - prev.hipShift) * (1 - Math.exp(-dt / ROLL_TAU));
  const popUp = clamp(Number.isFinite(input.popUp) ? input.popUp : 0, 0, 1);
  const kneeCompressTarget = intensity * cfg.kneeCompress * popUp;
  const kneeCompress =
    prev.kneeCompress +
    (kneeCompressTarget - prev.kneeCompress) * (1 - Math.exp(-dt / ROLL_TAU));

  // 5. Arm modulator intensities: prone paddle asymmetry fades out standing,
  //    riding brace fades in standing. Rise faster than release so a carve
  //    engages promptly and eases out when going straight.
  const asymTarget = cfg.armPaddleAsym * intensity * (1 - popUp);
  const braceTarget =
    cfg.armBrace * intensity * popUp * (1 + 0.6 * kickOutBlend);
  const armK = (target: number, value: number): number =>
    value + (target - value) * (1 - Math.exp(-dt / (Math.abs(target) > Math.abs(value) ? ARM_TAU_UP : ARM_TAU_DOWN)));
  const paddleAsym = armK(asymTarget, prev.paddleAsym);
  const brace = armK(braceTarget, prev.brace);

  const frame: BodyFollowFrame = {
    headYaw,
    chestYaw,
    hipsYaw: hips,
    legsYaw: legs,
    chestRoll: roll,
    hipsRoll: roll * 0.55,
    hipShift,
    kneeCompress: clamp(kneeCompress, 0, cfg.kneeCompress),
    turnIntensity: intensity,
    turnNorm,
    paddleAsym,
    brace,
    chestV: v,
  };

  next.chestX = chestYaw; // store the clamped pose so a clamp never accumulates
  next.chestV = v;
  next.hipsYaw = hips;
  next.legsYaw = legs;
  next.roll = roll;
  next.hipShift = hipShift;
  // (The carve knee compression is part of the smoothed state too; it used to
  // be left out of the state write, so it re-approached from zero every frame
  // and never built past one step's worth of compression.)
  next.kneeCompress = clamp(kneeCompress, 0, cfg.kneeCompress);
  next.paddleAsym = paddleAsym;
  next.brace = brace;
  next.kickOut = kickOutBlend;
  next.last = frame;
  return next;
}

/** Per-arm modulation derived from a body-follow frame. */
export interface ArmFollow {
  /** Cycle-phase shift for this arm (fraction of the stroke cycle). */
  phaseShift: number;
  /** Multiplier on the prone paddle stroke blend for this arm. */
  strokeGain: number;
  /** Brace offsets in arm-solve channels (board-local m / rad). */
  wristX: number;
  wristZ: number;
  yawOut: number;
  roll: number;
  /** Total modulation intensity (0 = fully neutral). */
  active: number;
}

/**
 * Derive one arm's modulation. `side` is +1 right / -1 left; the *inside* arm
 * (on the side the turn is carving toward) strokes later and stronger in
 * prone, and reaches/leads while bracing standing; the *outside* arm strokes
 * earlier and lighter in prone and counter-rotates while bracing.
 */
export function armFollow(frame: BodyFollowFrame, side: number): ArmFollow {
  const asym = clamp(frame.paddleAsym, 0, 1);
  const brace = clamp(frame.brace, 0, 1);
  if (asym <= 1e-4 && brace <= 1e-4) {
    // Fully neutral: no shifts at all (also avoids -0 leaking into pose data).
    return { phaseShift: 0, strokeGain: 1, wristX: 0, wristZ: 0, yawOut: 0, roll: 0, active: 0 };
  }
  const s = side >= 0 ? 1 : -1;
  const inside = frame.turnNorm * s > 0;
  // Prone paddle asymmetry: inside arm delays (deeper plant) and strokes
  // harder; outside arm advances and strokes lighter. Zero when straight.
  const phaseShift = inside ? 0.1 : -0.07;
  const strokeGain = inside ? 1 + 0.3 : 1 - 0.18;
  // Riding brace: lead/inside arm reaches forward down the line and presses
  // toward the carved rail; trailing arm swings back and counter-rotates.
  const wristZ = inside ? -0.16 : 0.07;
  const wristX = inside ? s * 0.06 : -s * 0.03;
  const yawOut = inside ? -s * 0.12 : s * 0.45;
  const roll = inside ? s * 0.1 : s * 0.3;
  return {
    phaseShift: phaseShift * asym + 0,
    strokeGain: 1 + (strokeGain - 1) * asym,
    wristX: wristX * brace + 0,
    wristZ: wristZ * brace + 0,
    yawOut: yawOut * brace + 0,
    roll: roll * brace + 0,
    active: clamp(asym + brace, 0, 1),
  };
}

/**
 * Apply arm modulation to a sampled 10-channel arm pose array (channels:
 * 0 wristX, 1 wristZ, 6 yawOut, 7 roll). Shifts are clamped to plausible
 * ranges so a bracing arm can never clip grossly through the torso/board.
 */
export function applyArmPose(cycleParams: number[], mod: ArmFollow): void {
  if (mod.active <= 1e-4) return;
  cycleParams[0] = clamp(cycleParams[0]! + mod.wristX, -0.55, 0.55);
  cycleParams[1] = clamp(cycleParams[1]! + mod.wristZ, -1.0, 0.55);
  cycleParams[6] = clamp(cycleParams[6]! + mod.yawOut, -1.2, 1.2);
  cycleParams[7] = clamp(cycleParams[7]! + mod.roll, -0.8, 0.8);
}
