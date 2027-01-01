import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOARD_DIMS,
  BOARD_THICKNESS,
  HYDRO_FLOAT_HEAVE,
  HYDRO_MASS,
  HYDRO_WATER_DENSITY,
  boardHydrodynamics,
  dragCoefficient,
  flowAngles,
  liftCoefficient,
  planformArea,
  railBiteFraction,
  waterContact,
} from "../src/board-physics.ts";

const near = (actual, expected, tol, label) => {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label ?? "value"}: ${actual} vs ${expected} (tol ${tol})`,
  );
};

function assertFiniteResult(result, label = "result") {
  for (const key of [
    "speed",
    "dynamicPressure",
    "angleOfAttack",
    "sideslip",
    "contact",
    "liftCoefficient",
    "dragCoefficient",
    "lift",
    "buoyancy",
    "drag",
    "sideForce",
    "railBite",
    "railDrag",
    "lateralDrag",
  ]) {
    assert.ok(Number.isFinite(result[key]), `${label}: ${key} is not finite`);
  }
  for (const key of ["x", "y", "z"]) {
    assert.ok(Number.isFinite(result.force[key]), `${label}: force.${key} is not finite`);
  }
  for (const key of ["pitch", "roll", "yaw"]) {
    assert.ok(Number.isFinite(result.moment[key]), `${label}: moment.${key} is not finite`);
  }
}

test("flow angles: trim and vertical speed set attack angle, lateral speed sets sideslip", () => {
  const level = flowAngles(5);
  near(level.speed, 5, 1e-12, "speed");
  near(level.angleOfAttack, 0, 1e-12, "level alpha");
  near(level.sideslip, 0, 1e-12, "level beta");

  // Nose-up trim raises the angle of attack.
  near(flowAngles(5, 0, 0, 0.12).angleOfAttack, 0.12, 1e-12, "trim alpha");

  // Climbing through the water reduces alpha; dropping increases it.
  const climbing = flowAngles(5, 0, 1, 0);
  const dropping = flowAngles(5, 0, -1, 0);
  assert.ok(climbing.angleOfAttack < 0);
  assert.ok(dropping.angleOfAttack > 0);
  near(dropping.angleOfAttack, Math.atan2(1, 5), 1e-12, "vertical alpha");

  // Sliding right is positive sideslip.
  const slipping = flowAngles(4, 1, 0, 0);
  assert.ok(slipping.sideslip > 0);
  near(slipping.sideslip, Math.atan2(1, 4), 1e-12, "sideslip");
  near(flowAngles(4, -1, 0, 0).sideslip, -slipping.sideslip, 1e-12, "sideslip symmetry");

  // Speed is the full 3D magnitude and stationary input stays finite.
  near(flowAngles(3, 4, 0, 0).speed, 5, 1e-12, "3-4-5 speed");
  const still = flowAngles(0, 0, 0, 0.2);
  assert.ok(Number.isFinite(still.angleOfAttack) && Number.isFinite(still.sideslip));
});

test("lift curve: linear at small incidence, odd, monotonic and bounded", () => {
  near(liftCoefficient(0), 0, 1e-15, "zero alpha");
  const small = 1e-4;
  near(liftCoefficient(small) / small, liftCoefficient(0.02) / 0.02, 0.02, "small-alpha slope");
  assert.ok(liftCoefficient(0.02) > 0);

  for (const alpha of [0.05, 0.15, 0.35, 0.8, 2]) {
    near(liftCoefficient(-alpha), -liftCoefficient(alpha), 1e-12, `odd at ${alpha}`);
    assert.ok(Math.abs(liftCoefficient(alpha)) <= 1.25 + 1e-12, "lift coefficient bounded");
  }
  assert.ok(liftCoefficient(0.1) < liftCoefficient(0.2));
  assert.ok(liftCoefficient(0.2) < liftCoefficient(0.4));
  // Far past stall the curve saturates instead of blowing up.
  near(liftCoefficient(20), 1.25, 1e-9, "saturation");
});

test("drag coefficient: even, positive, and grows with induced lift and spray", () => {
  near(dragCoefficient(0), 0.012, 1e-12, "zero-incidence parasitic drag");
  for (const alpha of [0.05, 0.2, 0.6]) {
    assert.ok(dragCoefficient(alpha) >= 0.012);
    near(dragCoefficient(-alpha), dragCoefficient(alpha), 1e-12, `even drag at ${alpha}`);
    assert.ok(dragCoefficient(alpha) > dragCoefficient(0));
  }
  assert.ok(dragCoefficient(0.1) < dragCoefficient(0.3));
  // With zero lift only parasitic + spray remain.
  assert.ok(dragCoefficient(0.2, 0) > dragCoefficient(0, 0));
  assert.ok(dragCoefficient(0.2, 0.8) > dragCoefficient(0.2, 0.2));
});

test("hydrostatic buoyancy supports the rider at float height and vanishes airborne", () => {
  near(planformArea(), BOARD_DIMS.length * BOARD_DIMS.width * 0.78, 1e-12, "planform area");

  const rest = boardHydrodynamics({ heave: HYDRO_FLOAT_HEAVE });
  near(rest.buoyancy, HYDRO_MASS * 9.81, HYDRO_MASS * 9.81 * 0.01, "weight support");
  near(rest.contact, 1, 1e-12, "resting contact");
  near(rest.lift, 0, 1e-12, "no dynamic lift at rest");
  near(rest.drag, 0, 1e-12, "no dynamic drag at rest");
  near(rest.force.y, rest.buoyancy, 1e-12, "rest vertical force");
  assert.deepEqual(rest.force, { x: 0, y: rest.buoyancy, z: 0 });

  // Buoyancy falls linearly as the board rises and caps at full submersion.
  let previous = Infinity;
  for (const heave of [0.0, 0.04, 0.08, 0.11, 0.125]) {
    const b = boardHydrodynamics({ heave }).buoyancy;
    assert.ok(b >= 0 && b < previous, `buoyancy monotonic at heave ${heave}`);
    previous = b;
  }
  const fullVolume = HYDRO_WATER_DENSITY * 9.81 * planformArea() * BOARD_THICKNESS;
  near(boardHydrodynamics({ heave: -0.5 }).buoyancy, fullVolume, 1e-9, "submerged cap");
  near(boardHydrodynamics({ heave: BOARD_THICKNESS }).buoyancy, 0, 1e-12, "cleared water");
  near(boardHydrodynamics({ heave: 0.5 }).buoyancy, 0, 1e-12, "airborne buoyancy");

  // Contact fades smoothly from fully wetted to dry.
  near(waterContact(HYDRO_FLOAT_HEAVE), 1, 1e-12);
  assert.ok(waterContact(0.105) > 0 && waterContact(0.105) < 1);
  assert.ok(waterContact(0.115) < waterContact(0.105));
  near(waterContact(BOARD_THICKNESS), 0, 1e-12);
  near(waterContact(0.3), 0, 1e-12);
});

test("planing lift scales with speed squared, incidence, wetted area and contact", () => {
  const slow = boardHydrodynamics({ forwardSpeed: 2, pitch: 0.05 });
  const fast = boardHydrodynamics({ forwardSpeed: 4, pitch: 0.05 });
  assert.ok(slow.lift > 0);
  near(fast.lift / slow.lift, 4, 1e-9, "lift ~ speed^2");

  const upright = boardHydrodynamics({ forwardSpeed: 4, pitch: 0.05 });
  const negative = boardHydrodynamics({ forwardSpeed: 4, pitch: -0.05 });
  near(negative.lift, -upright.lift, 1e-9, "lift odd in incidence");

  const flat = boardHydrodynamics({ forwardSpeed: 4 });
  near(flat.lift, 0, 1e-12, "no lift at zero incidence");

  // Doubling the planform doubles lift at the same speed/trim/immersion.
  const doubleDims = { length: BOARD_DIMS.length * 2, width: BOARD_DIMS.width };
  const doubled = boardHydrodynamics({ forwardSpeed: 4, pitch: 0.05, dims: doubleDims });
  near(doubled.lift / upright.lift, 2, 1e-9, "lift ~ planform area");

  // Lift grows monotonically through the normal trim range then saturates.
  let prev = -Infinity;
  for (const pitch of [0.0, 0.03, 0.08, 0.16, 0.3, 0.6]) {
    const lift = boardHydrodynamics({ forwardSpeed: 4, pitch }).lift;
    assert.ok(lift > prev, `lift monotonic at pitch ${pitch}`);
    prev = lift;
  }

  // Airborne: no planing force at all, even at speed.
  const air = boardHydrodynamics({ forwardSpeed: 5, pitch: 0.08, roll: 0.2, heave: 0.2 });
  near(air.contact, 0, 1e-12);
  near(air.lift, 0, 1e-12);
  near(air.drag, 0, 1e-12);
  near(air.sideForce, 0, 1e-12);
  near(air.railBite, 0, 1e-12);
  assert.equal(air.railSide, "none");
  assert.deepEqual(air.force, { x: 0, y: 0, z: 0 });
});

test("planing drag opposes forward motion and splits into parasitic, induced and spray", () => {
  const slow = boardHydrodynamics({ forwardSpeed: 2, pitch: 0.05 });
  const fast = boardHydrodynamics({ forwardSpeed: 4, pitch: 0.05 });
  assert.ok(slow.drag > 0);
  near(fast.drag / slow.drag, 4, 1e-9, "drag ~ speed^2");
  near(fast.dragCoefficient, dragCoefficient(fast.angleOfAttack), 1e-12, "reported CD");
  near(fast.force.z, fast.drag, 1e-12, "drag acts along +z (backward)");

  const flat = boardHydrodynamics({ forwardSpeed: 4 });
  assert.ok(flat.drag > 0, "parasitic drag at zero incidence");
  assert.ok(fast.drag > flat.drag, "incidence adds induced and spray drag");

  // Drag is even in incidence while lift is odd.
  const negative = boardHydrodynamics({ forwardSpeed: 4, pitch: -0.05 });
  near(negative.drag, fast.drag, 1e-9, "drag even in incidence");

  // Lift/drag efficiency in the normal trim band is finite and positive.
  const lOverD = fast.lift / fast.drag;
  assert.ok(lOverD > 1 && Number.isFinite(lOverD), `L/D ${lOverD}`);
});

test("moments: lift and drag trim the nose down; rail force steadies roll and turns the bow", () => {
  const planing = boardHydrodynamics({ forwardSpeed: 4, pitch: 0.05 });
  assert.ok(planing.lift > 0 && planing.drag > 0);
  assert.ok(planing.moment.pitch < 0, "positive lift/drag gives nose-down restoring pitch");
  near(planing.moment.roll, 0, 1e-12, "no roll moment without roll");
  near(planing.moment.yaw, 0, 1e-12, "no yaw moment without rail bite");

  const negative = boardHydrodynamics({ forwardSpeed: 4, pitch: -0.05 });
  assert.ok(negative.moment.pitch > 0, "negative incidence gives nose-up restoring pitch");

  const rightRail = boardHydrodynamics({ forwardSpeed: 5, roll: 0.2 });
  // Positive roll (right rail down) drives the bow right and rolls back to level.
  assert.ok(rightRail.sideForce > 0, "rail force points toward the immersed rail");
  assert.ok(rightRail.moment.yaw > 0, "rail bite yaws the bow into the turn");
  assert.ok(rightRail.moment.roll < 0, "rail force below CG restores roll");

  const leftRail = boardHydrodynamics({ forwardSpeed: 5, roll: -0.2 });
  near(leftRail.sideForce, -rightRail.sideForce, 1e-9, "side force mirrors");
  near(leftRail.moment.yaw, -rightRail.moment.yaw, 1e-9, "yaw moment mirrors");
  near(leftRail.moment.roll, -rightRail.moment.roll, 1e-9, "roll moment mirrors");
  near(leftRail.moment.pitch, rightRail.moment.pitch, 1e-9, "pitch moment unchanged by roll");

  // Moment arms are constant: moment/sideForce is independent of speed and roll.
  const harder = boardHydrodynamics({ forwardSpeed: 8, roll: 0.35 });
  near(
    rightRail.moment.yaw / rightRail.sideForce,
    harder.moment.yaw / harder.sideForce,
    1e-12,
    "yaw arm",
  );
  near(
    rightRail.moment.roll / rightRail.sideForce,
    harder.moment.roll / harder.sideForce,
    1e-12,
    "roll arm",
  );
});

test("rail bite: immersion grows smoothly with roll, saturates, and picks the leeward rail", () => {
  near(railBiteFraction(0), 0, 1e-15, "zero roll");
  const right = railBiteFraction(0.2);
  const left = railBiteFraction(-0.2);
  near(left, right, 1e-15, "left/right symmetry");
  assert.ok(right > 0 && right < 1);

  let previous = 0;
  for (const roll of [0.02, 0.1, 0.2, 0.4, 0.7, 1.2]) {
    const bite = railBiteFraction(roll);
    assert.ok(bite > previous, `bite grows at roll ${roll}`);
    previous = bite;
  }
  assert.ok(railBiteFraction(Math.PI / 2) > 0.999, "rail bite saturates");
  assert.ok(railBiteFraction(3) <= 1 + 1e-12, "bite stays normalised");

  const rightState = boardHydrodynamics({ forwardSpeed: 5, roll: 0.2 });
  const leftState = boardHydrodynamics({ forwardSpeed: 5, roll: -0.2 });
  const flat = boardHydrodynamics({ forwardSpeed: 5 });
  near(rightState.railBite, railBiteFraction(0.2), 1e-12, "effective bite includes contact");
  assert.equal(rightState.railSide, "right");
  assert.equal(leftState.railSide, "left");
  assert.equal(flat.railSide, "none");
  near(flat.railBite, 0, 1e-15);
  assert.ok(rightState.railBite > 0.5, "a 0.2 rad edge is a real bite");

  // Losing water contact unloads the rail.
  const skipped = boardHydrodynamics({ forwardSpeed: 5, roll: 0.2, heave: 0.11 });
  assert.ok(skipped.contact > 0 && skipped.contact < 1);
  near(
    skipped.railBite,
    railBiteFraction(0.2) * skipped.contact,
    1e-12,
    "bite scales with wetted contact",
  );
});

test("rail force scales with speed and roll, adds drag, and opposes slip", () => {
  const slow = boardHydrodynamics({ forwardSpeed: 2, roll: 0.2 });
  const fast = boardHydrodynamics({ forwardSpeed: 4, roll: 0.2 });
  assert.ok(slow.sideForce > 0);
  near(fast.sideForce / slow.sideForce, 4, 1e-9, "rail force ~ speed^2");

  let previous = 0;
  for (const roll of [0.02, 0.05, 0.1, 0.2, 0.5]) {
    const side = boardHydrodynamics({ forwardSpeed: 4, roll }).sideForce;
    assert.ok(side > previous, `side force grows at roll ${roll}`);
    previous = side;
  }

  near(boardHydrodynamics({ forwardSpeed: 4 }).sideForce, 0, 1e-12, "no roll, no rail force");
  near(boardHydrodynamics({ roll: 0.2 }).sideForce, 0, 1e-12, "no speed, no rail force");

  // Rail force carries an induced drag penalty in the forward direction.
  const flat = boardHydrodynamics({ forwardSpeed: 4 });
  const carved = boardHydrodynamics({ forwardSpeed: 4, roll: 0.2 });
  assert.ok(carved.railDrag > 0);
  near(carved.drag, flat.drag + carved.railDrag, 1e-9, "rail drag adds to total drag");
  near(carved.force.z, carved.drag, 1e-12, "rail drag acts backward");
  near(carved.force.x, carved.sideForce, 1e-12, "force.x is the rail force without slip");

  // Lateral slip feels cross-flow drag that opposes the motion.
  const slipRight = boardHydrodynamics({ forwardSpeed: 4, lateralSpeed: 1 });
  const slipHarder = boardHydrodynamics({ forwardSpeed: 4, lateralSpeed: 2 });
  assert.ok(slipRight.lateralDrag > 0);
  assert.ok(slipRight.force.x < 0, "rightward slip is dragged left");
  near(slipRight.force.x, -slipRight.lateralDrag, 1e-12, "slip drag direction");
  near(slipHarder.lateralDrag / slipRight.lateralDrag, 4, 1e-9, "cross-flow ~ speed^2");
  const slipLeft = boardHydrodynamics({ forwardSpeed: 4, lateralSpeed: -1 });
  assert.ok(slipLeft.force.x > 0, "leftward slip is dragged right");
  near(slipLeft.lateralDrag, slipRight.lateralDrag, 1e-12, "slip drag magnitude symmetric");

  // With a biting rail, slip to the right is opposed but still leaves the carve force sign.
  const carvingSlip = boardHydrodynamics({ forwardSpeed: 4, lateralSpeed: 0.2, roll: 0.2 });
  assert.ok(carvingSlip.sideForce > 0);
  assert.ok(carvingSlip.lateralDrag > 0);
});

test("hydrodynamics is mirror-symmetric, pure, deterministic and finite at extremes", () => {
  const input = Object.freeze({
    forwardSpeed: 3.5,
    lateralSpeed: 0.6,
    verticalSpeed: -0.4,
    pitch: 0.08,
    roll: 0.18,
    heave: 0.05,
  });
  const a = boardHydrodynamics(input);
  const b = boardHydrodynamics(input);
  assert.deepEqual(a, b, "same input returns identical result");
  assertFiniteResult(a, "base");

  const mirrored = boardHydrodynamics({
    ...input,
    lateralSpeed: -input.lateralSpeed,
    roll: -input.roll,
  });
  near(mirrored.lift, a.lift, 1e-9, "mirror lift");
  near(mirrored.buoyancy, a.buoyancy, 1e-12, "mirror buoyancy");
  near(mirrored.drag, a.drag, 1e-9, "mirror drag");
  near(mirrored.railBite, a.railBite, 1e-12, "mirror bite");
  near(mirrored.force.x, -a.force.x, 1e-9, "mirror lateral force");
  near(mirrored.force.y, a.force.y, 1e-9, "mirror vertical force");
  near(mirrored.force.z, a.force.z, 1e-9, "mirror drag force");
  near(mirrored.moment.pitch, a.moment.pitch, 1e-9, "mirror pitch moment");
  near(mirrored.moment.roll, -a.moment.roll, 1e-9, "mirror roll moment");
  near(mirrored.moment.yaw, -a.moment.yaw, 1e-9, "mirror yaw moment");

  // Extreme but legal states stay bounded and finite.
  const extremes = [
    { forwardSpeed: -12, lateralSpeed: 9, verticalSpeed: 6, pitch: 2, roll: 5, heave: -2 },
    { forwardSpeed: 20, lateralSpeed: -15, verticalSpeed: -10, pitch: -2, roll: -4, heave: 3 },
    { forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0, pitch: 1, roll: 1, heave: 0 },
  ];
  for (const state of extremes) {
    const result = boardHydrodynamics(state);
    assertFiniteResult(result, JSON.stringify(state));
    assert.ok(result.drag >= 0);
    assert.ok(result.railBite >= 0 && result.railBite <= 1);
    assert.ok(result.contact >= 0 && result.contact <= 1);
  }
});

test("forces are smooth across incidence and roll (no analytic discontinuities)", () => {
  const step = 1e-3;
  let maxAlphaJump = 0;
  let previous = boardHydrodynamics({ forwardSpeed: 5, pitch: -0.6 });
  for (let alpha = -0.6 + step; alpha <= 0.6; alpha += step) {
    const current = boardHydrodynamics({ forwardSpeed: 5, pitch: alpha });
    maxAlphaJump = Math.max(
      maxAlphaJump,
      Math.abs(current.lift - previous.lift),
      Math.abs(current.drag - previous.drag),
      Math.abs(current.moment.pitch - previous.moment.pitch),
    );
    previous = current;
  }
  assert.ok(maxAlphaJump < 40, `incidence step jump ${maxAlphaJump}`);

  let maxRollJump = 0;
  previous = boardHydrodynamics({ forwardSpeed: 5, roll: -0.8 });
  for (let roll = -0.8 + step; roll <= 0.8; roll += step) {
    const current = boardHydrodynamics({ forwardSpeed: 5, roll });
    maxRollJump = Math.max(
      maxRollJump,
      Math.abs(current.sideForce - previous.sideForce),
      Math.abs(current.moment.yaw - previous.moment.yaw),
      Math.abs(current.moment.roll - previous.moment.roll),
    );
    previous = current;
  }
  assert.ok(maxRollJump < 25, `roll step jump ${maxRollJump}`);
});
