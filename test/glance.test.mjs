import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  GLANCE,
  amplifiedLook,
  angleOffset,
  chaseLook,
  glanceAmount,
  manualLookOffset,
  nearestApproachingPeak,
  peakHeadBias,
  seatedTurnGaze,
} from "../src/glance.ts";
import { wrapAngle } from "../src/state-machine.ts";
import { createWave } from "../src/wave.ts";

const P = { ...DEFAULT_PARAMS };
const MAX_YAW = P.glanceMaxYaw;
const MAX_ANGLE = P.chaseAngleMax;

function waveAt(arrival = 20, peakX = 10) {
  return createWave({
    id: "w",
    seed: "test",
    arrival,
    height: 1.4,
    period: 9,
    peelAngle: 55,
    peelSpeed: 0.3,
    steepness: 0.8,
    shoulderLength: 50,
    consistency: 0.9,
    peakX,
    peelDir: -1,
    quality: "good",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
  });
}

test("glance tuning defaults: cap ~100-120 deg, angle cap ~35-45 deg, subtle bias", () => {
  assert.ok(MAX_YAW >= (100 * Math.PI) / 180 && MAX_YAW <= (120 * Math.PI) / 180, `glanceMaxYaw ${MAX_YAW}`);
  assert.ok(MAX_ANGLE >= (35 * Math.PI) / 180 && MAX_ANGLE <= (45 * Math.PI) / 180, `chaseAngleMax ${MAX_ANGLE}`);
  assert.ok(P.glanceBias >= 0.05 && P.glanceBias <= 0.45, `subtle bias ${P.glanceBias}`);
  assert.ok(Number.isFinite(P.glanceBias), "bias can be tuned to 0");
});

test("glance mapping: dead zone, monotonic ease, full offset cap", () => {
  assert.equal(glanceAmount(0), 0);
  assert.equal(glanceAmount(GLANCE.deadZone), 0);
  assert.equal(glanceAmount(-GLANCE.deadZone * 0.5), 0);
  let prev = 0;
  for (let x = 0.1; x <= 1.2; x += 0.05) {
    const g = glanceAmount(x);
    assert.ok(g >= prev - 1e-9, "monotonic");
    assert.ok(g <= 1 + 1e-9);
    prev = g;
  }
  assert.equal(glanceAmount(GLANCE.fullOffset), 1);
  assert.equal(glanceAmount(5), 1);
});

test("manual look and board angle are signed, symmetric and capped", () => {
  assert.ok(manualLookOffset(0.4, MAX_YAW) > 0);
  assert.ok(manualLookOffset(-0.4, MAX_YAW) < 0);
  assert.equal(manualLookOffset(0.4, MAX_YAW), -manualLookOffset(-0.4, MAX_YAW));
  assert.ok(Math.abs(manualLookOffset(9, MAX_YAW)) <= MAX_YAW + 1e-9);
  assert.ok(Math.abs(angleOffset(9, MAX_ANGLE)) <= MAX_ANGLE + 1e-9);
  assert.equal(angleOffset(0.3, MAX_ANGLE), -angleOffset(-0.3, MAX_ANGLE));
  assert.equal(angleOffset(0, MAX_ANGLE), 0);
});

test("automatic head bias is subtle, directional and amplified by manual look", () => {
  assert.equal(amplifiedLook(0, 0, 2), 0);
  assert.equal(amplifiedLook(0.5, 0, 2), 0.5);
  // Bias alone never exceeds the subtle tunable magnitude.
  assert.ok(Math.abs(amplifiedLook(0, P.glanceBias, 2.0)) <= P.glanceBias + 1e-9);
  // A manual look on the same side amplifies it.
  const withManual = amplifiedLook(0.5, 0.2, 2.0);
  assert.ok(withManual > 0.5 + 0.2, `amplified ${withManual}`);
  assert.ok(Math.abs(amplifiedLook(9, 5, 2.0)) <= 2.0 + 1e-9, "clamped to the glance cap");
  // bias = 0 disables the automatic component entirely.
  assert.equal(amplifiedLook(0.3, 0, 2.0), 0.3);
});

test("nearest approaching peak ignores passed waves and respects range", () => {
  const w = waveAt(20);
  const before = nearestApproachingPeak([w], 0, 0, 16, 90);
  assert.ok(before, "approaching wave found");
  assert.ok(before.gap > 0);
  assert.equal(nearestApproachingPeak([w], 0, 0, 16, 1), null, "outside range");
  assert.equal(nearestApproachingPeak([w], 0, 0, 20.5, 90), null, "passed wave ignored");
});

test("peak head bias points over the shoulder toward the peak and stays subtle", () => {
  const w = waveAt(20, 10);
  const peak = nearestApproachingPeak([w], 0, 0, 17, 90);
  assert.ok(peak);
  // Facing the sea the wave is in front, so no look-back bias is added.
  const facingSea = peakHeadBias(peak, 0, 0, 0, P);
  assert.ok(Math.abs(facingSea) < 1e-6, `facing sea bias ${facingSea}`);
  // Facing shore the peak is behind the rider's left shoulder (+x world = left
  // when facing +z), so the bias is negative (left) and bounded by glanceBias.
  const facingShore = peakHeadBias(peak, 0, 0, Math.PI, P);
  assert.ok(facingShore < 0, `bias should point left ${facingShore}`);
  assert.ok(Math.abs(facingShore) <= P.glanceBias + 1e-9);
  // Mirror the peak to the other side: the bias flips sign.
  const mirrored = peakHeadBias(peak, 0, 0, Math.PI, { ...P }) * 1;
  assert.ok(mirrored < 0);
  const peakRight = { ...peak, x: -10 };
  const flipped = peakHeadBias(peakRight, 0, 0, Math.PI, P);
  assert.ok(flipped > 0, `mirrored bias ${flipped}`);
  // bias = 0 disables it.
  assert.ok(Math.abs(peakHeadBias(peak, 0, 0, Math.PI, { ...P, glanceBias: 0 })) < 1e-12);
});

test("chaseLook: one drag angles the board and turns the gaze further over the same shoulder", () => {
  const r = chaseLook(0.5, 0, MAX_YAW, MAX_ANGLE);
  assert.ok(r.angle > 0 && r.angle <= MAX_ANGLE + 1e-9, `right angle ${r.angle}`);
  assert.ok(r.glance > r.angle, "head glance larger than the board angle");
  assert.ok(r.glance <= MAX_YAW + 1e-9, "head glance capped");
  assert.ok(Math.abs(r.look - (r.angle + r.glance)) < 1e-9, "total look is angle + glance");
  assert.ok(r.look > r.angle, "gaze leads the board");

  const l = chaseLook(-0.5, 0, MAX_YAW, MAX_ANGLE);
  assert.ok(l.angle < 0 && l.glance < 0 && l.look < l.angle, "left drag mirrors both channels");
  assert.equal(l.angle, -r.angle);
  assert.equal(l.glance, -r.glance);
  assert.equal(l.look, -r.look);

  assert.equal(chaseLook(0, 0, MAX_YAW, MAX_ANGLE).angle, 0);
  assert.equal(chaseLook(0, 0, MAX_YAW, MAX_ANGLE).glance, 0);
  assert.equal(chaseLook(0, 0, MAX_YAW, MAX_ANGLE).look, 0);

  const full = chaseLook(9, 0, MAX_YAW, MAX_ANGLE);
  assert.ok(Math.abs(full.angle - MAX_ANGLE) < 1e-9);
  assert.ok(Math.abs(full.glance - MAX_YAW) < 1e-9);
  // Angled board + capped head glance looks almost straight back over the
  // shoulder (well past sideways) so the approaching wave is in view.
  assert.ok(full.look > (150 * Math.PI) / 180 && full.look < Math.PI, `full look-back ${full.look}`);

  // An automatic bias on the opposite side never flips the manual look and
  // never pulls a committed full look-back off the wave.
  const biased = chaseLook(0.5, -0.2, MAX_YAW, MAX_ANGLE);
  assert.ok(biased.angle > 0 && biased.glance > 0);
  const biasedFull = chaseLook(9, -0.2, MAX_YAW, MAX_ANGLE);
  assert.ok(biasedFull.glance > MAX_YAW - 0.08, `bias fades at full drag ${biasedFull.glance}`);
});

test("angle cap independence: the board angle channel is capped by chaseAngleMax only", () => {
  // ?tune can cross the caps (chaseAngleMax up to 1.05, glanceMaxYaw down to
  // 0.4); the glance cap must never silently flatten the committed takeoff
  // line. Each channel respects only its own cap.
  const yaw = 0.4;
  const ang = 1.05;
  const full = chaseLook(9, 0, yaw, ang);
  assert.equal(full.angle, ang, "chaseLook full drag uses its own angle cap");
  assert.ok(full.glance <= yaw + 1e-9, "glance still capped by the glance cap");
  // Mid-drag and sweep: the angle channel tracks angleOffset exactly.
  const mid = chaseLook(0.5, 0, yaw, ang);
  assert.equal(mid.angle, angleOffset(0.5, ang));
  for (let x = 0; x <= 1.2; x += 0.05) {
    const r = chaseLook(x, 0, yaw, ang);
    assert.ok(
      Math.abs(r.angle - angleOffset(x, ang)) < 1e-9,
      `chaseLook angle at offset ${x}: ${r.angle} vs ${angleOffset(x, ang)}`,
    );
  }
  // The seated-turn pre-set is capped by its own angle cap too.
  const st = seatedTurnGaze(9, 0, yaw, ang, 0.6, Math.PI);
  assert.equal(st.angle, ang, "seatedTurnGaze pre-set uses its own angle cap");
  // Defaults are unaffected: angle cap < glance cap, full look-back contract intact.
  const d = chaseLook(9, 0, MAX_YAW, MAX_ANGLE);
  assert.equal(d.angle, MAX_ANGLE);
  assert.ok(d.look > (150 * Math.PI) / 180 && d.look < Math.PI);
});

test("seatedTurnGaze: board lead toward shore eases out as a manual glance grows", () => {
  const base = seatedTurnGaze(0, 0, MAX_YAW, MAX_ANGLE, 0, Math.PI);
  assert.ok(base.desiredYaw > 0 && base.desiredYaw <= GLANCE.turnLead + 1e-9);
  assert.equal(base.glance, 0);
  assert.equal(base.angle, 0);

  const right = seatedTurnGaze(0.6, 0, MAX_YAW, MAX_ANGLE, 0, Math.PI);
  assert.ok(right.glance > 0, "right pull glances right");
  assert.ok(right.angle > 0 && right.angle <= MAX_ANGLE + 1e-9, "pre-sets the angled-takeoff side");
  assert.ok(right.desiredYaw < base.desiredYaw, "manual glance takes over from the shore lead");

  const left = seatedTurnGaze(-0.6, 0, MAX_YAW, MAX_ANGLE, 0, Math.PI);
  assert.ok(left.glance < 0 && left.angle < 0);
  assert.equal(left.angle, -right.angle);

  // Near the end of the turn the shore lead is small; the sign stays correct.
  const late = seatedTurnGaze(0, 0, MAX_YAW, MAX_ANGLE, Math.PI - 0.1, Math.PI);
  assert.ok(late.desiredYaw > Math.PI - 0.1 && late.desiredYaw <= Math.PI + 1e-9);
  assert.ok(Math.abs(wrapAngle(late.desiredYaw - Math.PI)) <= GLANCE.turnLead + 1e-9);
});
