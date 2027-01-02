import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS, DEFAULT_RIDE_DYNAMICS, cloneRideDynamics } from "../src/params.ts";
import {
  RIDE,
  analyticRideSpeed,
  createRideState,
  rideFacePosition,
  ridePositionFactors,
  rideSpeedTerms,
  stepRide,
} from "../src/riding.ts";
import {
  breakingFrontX,
  createWave,
  sampleWave,
  waveCrestZ,
} from "../src/wave.ts";

const DT = 1 / 60;

function makeWave(overrides = {}) {
  return createWave({
    id: "dynamics-wave",
    seed: "dynamics",
    arrival: 100,
    height: 1.4,
    period: 9,
    peelAngle: 55,
    peelSpeed: 1.2,
    steepness: 0.8,
    shoulderLength: 40,
    consistency: 0.9,
    peakX: 10,
    peelDir: -1,
    quality: "good",
    setIndex: 0,
    indexInSet: 1,
    setSize: 4,
    ...overrides,
  });
}

function speedInputs(overrides = {}) {
  return {
    waveCarry: 4,
    faceSlope: 0.9,
    steepness: 0.7,
    shoulderPos: 0.2,
    trim: 0,
    ...overrides,
  };
}

function rideAt(wave, pos, trimInput = 0, t = wave.breakStart + 3) {
  const frontAlong = wave.peelSpeed * (t - wave.breakStart);
  const remaining = Math.max(wave.shoulderLength - frontAlong, 1e-3);
  const along = frontAlong + pos * remaining;
  const x = wave.peakX + wave.peelDir * along;
  const z = waveCrestZ(wave, t) + 3.5;
  const sample = sampleWave(wave, x, z, t);
  return stepRide(createRideState(t), {
    dt: DT,
    t,
    x,
    z,
    yaw: Math.PI,
    gazeYaw: Math.PI,
    trimInput,
    wave,
    sample,
    params: DEFAULT_PARAMS,
  });
}

function settleAt(wave, pos, trimInput, t = wave.breakStart + 3) {
  const frontAlong = wave.peelSpeed * (t - wave.breakStart);
  const remaining = Math.max(wave.shoulderLength - frontAlong, 1e-3);
  const along = frontAlong + pos * remaining;
  const x = wave.peakX + wave.peelDir * along;
  const z = waveCrestZ(wave, t) + 3.5;
  const sample = sampleWave(wave, x, z, t);
  let state = createRideState(t);
  for (let i = 0; i < 150; i++) {
    state = stepRide(state, {
      dt: DT,
      t,
      x,
      z,
      yaw: Math.PI,
      gazeYaw: Math.PI,
      trimInput,
      wave,
      sample,
      params: DEFAULT_PARAMS,
    }).state;
  }
  return state;
}

test("analytic speed ordering: pocket and steep upper third beat the flat shoulder", () => {
  const pocket = analyticRideSpeed(speedInputs({ shoulderPos: 0 }));
  const upperThird = analyticRideSpeed(speedInputs({ shoulderPos: 0.2 }));
  const upperThirdEnd = analyticRideSpeed(speedInputs({ shoulderPos: DEFAULT_RIDE_DYNAMICS.upperThirdEnd }));
  const midShoulder = analyticRideSpeed(speedInputs({ shoulderPos: 0.5 }));
  const flatShoulder = analyticRideSpeed(speedInputs({ shoulderPos: 0.88 }));
  const shoulderEnd = analyticRideSpeed(speedInputs({ shoulderPos: 1 }));

  // The whole upper third (pocket included) is the fastest band.
  assert.ok(Math.abs(upperThird - pocket) < 1e-9, `pocket ${pocket} and upper third ${upperThird} tie`);
  assert.ok(Math.abs(upperThirdEnd - pocket) < 1e-9, `upper-third edge ${upperThirdEnd} still ties the pocket`);
  assert.ok(pocket > midShoulder + 0.2, `upper third ${pocket} > mid shoulder ${midShoulder}`);
  assert.ok(midShoulder > flatShoulder + 0.5, `mid shoulder ${midShoulder} > flat shoulder ${flatShoulder}`);
  assert.ok(flatShoulder > shoulderEnd, `flat shoulder ${flatShoulder} > shoulder end ${shoulderEnd}`);

  // Flat shoulder stalls below the wave's shoreward carry and sheds most of
  // the pocket's speed, so the wave can catch up or the section be missed.
  assert.ok(flatShoulder < speedInputs().waveCarry, `flat shoulder ${flatShoulder} stalls below wave carry`);
  assert.ok(pocket > flatShoulder * 2, `pocket ${pocket} is more than twice the flat shoulder ${flatShoulder}`);
  assert.ok(pocket - shoulderEnd > 3, `pocket ${pocket} sheds >3 m/s by the shoulder end ${shoulderEnd}`);
});

test("analytic speed ordering: slope, steepness, front-foot acceleration and back-foot braking", () => {
  const flatFace = analyticRideSpeed(speedInputs({ faceSlope: 0 }));
  const midFace = analyticRideSpeed(speedInputs({ faceSlope: 0.6 }));
  const steepFace = analyticRideSpeed(speedInputs({ faceSlope: 1.2 }));
  assert.ok(steepFace > midFace && midFace > flatFace, `slope ordering ${steepFace} > ${midFace} > ${flatFace}`);
  assert.ok(steepFace - flatFace > 0.9, `steep face adds ${steepFace - flatFace} m/s`);

  const soft = analyticRideSpeed(speedInputs({ steepness: 0.15 }));
  const medium = analyticRideSpeed(speedInputs({ steepness: 0.5 }));
  const steep = analyticRideSpeed(speedInputs({ steepness: 0.95 }));
  assert.ok(steep > medium && medium > soft, `steepness ordering ${steep} > ${medium} > ${soft}`);

  const frontFoot = analyticRideSpeed(speedInputs({ trim: 1 }));
  const neutral = analyticRideSpeed(speedInputs({ trim: 0 }));
  const backFoot = analyticRideSpeed(speedInputs({ trim: -1 }));
  assert.ok(frontFoot > neutral && neutral > backFoot, `trim ordering ${frontFoot} > ${neutral} > ${backFoot}`);
  assert.ok(frontFoot - backFoot > 1.5, `front/back foot swing ${frontFoot - backFoot}`);

  const terms = rideSpeedTerms(speedInputs({ trim: 0.5, shoulderPos: 0 }));
  assert.ok(Math.abs(terms.stance - 0.5 * DEFAULT_RIDE_DYNAMICS.frontFootGain) < 1e-9);
  const brakeTerms = rideSpeedTerms(speedInputs({ trim: -0.5, shoulderPos: 0 }));
  assert.ok(Math.abs(brakeTerms.stance + 0.5 * DEFAULT_RIDE_DYNAMICS.backFootBrake) < 1e-9);
});

test("analytic speed respects the configured band and cutback bleed", () => {
  const floor = analyticRideSpeed(speedInputs({ waveCarry: 0, faceSlope: 0, steepness: 0, shoulderPos: 1, trim: -1 }));
  const ceiling = analyticRideSpeed(speedInputs({ waveCarry: 20, faceSlope: 1.5, steepness: 1, shoulderPos: 0, trim: 1 }));
  assert.equal(floor, DEFAULT_RIDE_DYNAMICS.minSpeed);
  assert.equal(ceiling, DEFAULT_RIDE_DYNAMICS.maxSpeed);
  assert.equal(RIDE.minSpeed, DEFAULT_RIDE_DYNAMICS.minSpeed);
  assert.equal(RIDE.maxSpeed, DEFAULT_RIDE_DYNAMICS.maxSpeed);

  const shore = rideSpeedTerms(speedInputs({ line: "shore" }), DEFAULT_RIDE_DYNAMICS);
  const cutback = rideSpeedTerms(speedInputs({ line: "cutback" }), DEFAULT_RIDE_DYNAMICS);
  assert.ok(cutback.targetSpeed < shore.targetSpeed, `cutback ${cutback.targetSpeed} < shore ${shore.targetSpeed}`);
  assert.ok(
    Math.abs(cutback.targetSpeed - shore.raw * DEFAULT_RIDE_DYNAMICS.cutbackSpeedScale) < 1e-9,
    "cutback applies the analytic speed scale",
  );
});

test("position factors: upper-third plateau then flat-shoulder drag", () => {
  const p0 = ridePositionFactors(0);
  const p20 = ridePositionFactors(0.2);
  const pEnd = ridePositionFactors(DEFAULT_RIDE_DYNAMICS.upperThirdEnd);
  const p50 = ridePositionFactors(0.5);
  const pFlat = ridePositionFactors(1);

  assert.equal(p0.upperThird, 1);
  assert.equal(p20.upperThird, 1);
  assert.ok(Math.abs(pEnd.upperThird - 1) < 1e-9);
  assert.equal(p0.flatShoulder, 0);
  assert.equal(p50.flatShoulder, 0);
  assert.equal(pFlat.upperThird, 0);
  assert.equal(pFlat.flatShoulder, 1);
  assert.ok(p0.speed > p50.speed && p50.speed > pFlat.speed, `position speed ${p0.speed} > ${p50.speed} > ${pFlat.speed}`);

  // Analytic params are overridable without touching the live defaults.
  const noDrag = cloneRideDynamics({ ...DEFAULT_RIDE_DYNAMICS, flatShoulderDrag: 0 });
  const dragged = analyticRideSpeed(speedInputs({ shoulderPos: 1 }), DEFAULT_RIDE_DYNAMICS);
  const undragged = analyticRideSpeed(speedInputs({ shoulderPos: 1 }), noDrag);
  assert.ok(undragged > dragged, `flat-shoulder drag lowers speed: ${undragged} > ${dragged}`);
});

test("wave geometry: shoulder position orders speed pocket/upper third > mid > flat", () => {
  const wave = makeWave();
  const pocket = rideAt(wave, 0);
  const upperThird = rideAt(wave, 0.22);
  const midShoulder = rideAt(wave, 0.5);
  const flatShoulder = rideAt(wave, 0.88);
  const nearEnd = rideAt(wave, 0.97);

  for (const r of [pocket, upperThird, midShoulder, flatShoulder, nearEnd]) {
    assert.equal(r.state.line, "shore");
    assert.equal(r.exit, null);
    assert.ok(r.state.targetSpeed >= RIDE.minSpeed && r.state.targetSpeed <= RIDE.maxSpeed);
  }
  assert.ok(
    pocket.state.targetSpeed > midShoulder.state.targetSpeed + 0.3,
    `pocket ${pocket.state.targetSpeed} > mid ${midShoulder.state.targetSpeed}`,
  );
  assert.ok(
    upperThird.state.targetSpeed > midShoulder.state.targetSpeed + 0.3,
    `upper third ${upperThird.state.targetSpeed} > mid ${midShoulder.state.targetSpeed}`,
  );
  assert.ok(
    midShoulder.state.targetSpeed > flatShoulder.state.targetSpeed + 0.5,
    `mid ${midShoulder.state.targetSpeed} > flat ${flatShoulder.state.targetSpeed}`,
  );
  assert.ok(
    flatShoulder.state.targetSpeed < pocket.state.targetSpeed * 0.6,
    `flat shoulder stalls: ${flatShoulder.state.targetSpeed} vs pocket ${pocket.state.targetSpeed}`,
  );
  assert.ok(
    nearEnd.state.targetSpeed <= flatShoulder.state.targetSpeed + 1e-9,
    `flat shoulder end ${nearEnd.state.targetSpeed} <= flat shoulder ${flatShoulder.state.targetSpeed}`,
  );
  assert.equal(pocket.state.upperThird, 1);
  assert.equal(upperThird.state.upperThird, 1);
  assert.ok(flatShoulder.state.flatShoulder > 0.5);
});

test("wave geometry: steeper faces are faster at the same shoulder position", () => {
  const soft = makeWave({ steepness: 0.15 });
  const medium = makeWave({ steepness: 0.45 });
  const steep = makeWave({ steepness: 0.95 });
  const t = soft.breakStart + 3;
  const at = (wave) => {
    const frontAlong = wave.peelSpeed * (t - wave.breakStart);
    const x = wave.peakX + wave.peelDir * (frontAlong + 5);
    const z = waveCrestZ(wave, t) + 3.5;
    const sample = sampleWave(wave, x, z, t);
    return stepRide(createRideState(t), {
      dt: DT,
      t,
      x,
      z,
      yaw: Math.PI,
      gazeYaw: Math.PI,
      trimInput: 0,
      wave,
      sample,
      params: DEFAULT_PARAMS,
    }).state;
  };
  const softState = at(soft);
  const mediumState = at(medium);
  const steepState = at(steep);
  // Strict three-tier ordering must hold: the medium-steepness face may not
  // saturate into the 1.5 ride-model clamp and tie with steep faces
  // (wb-faceslope-decouple), so every adjacent pair keeps a real margin and
  // the medium target speed stays out of the steep band.
  assert.ok(
    steepState.faceSlope > mediumState.faceSlope && mediumState.faceSlope > softState.faceSlope,
    `slope ordering ${steepState.faceSlope} > ${mediumState.faceSlope} > ${softState.faceSlope}`,
  );
  assert.ok(
    mediumState.faceSlope - softState.faceSlope >= 0.15,
    `soft/medium slope separation ${mediumState.faceSlope - softState.faceSlope}`,
  );
  assert.ok(
    steepState.faceSlope - mediumState.faceSlope >= 0.3,
    `medium/steep slope separation ${steepState.faceSlope - mediumState.faceSlope}`,
  );
  assert.ok(
    steepState.targetSpeed > mediumState.targetSpeed && mediumState.targetSpeed > softState.targetSpeed,
    `steep face speed ordering ${steepState.targetSpeed} > ${mediumState.targetSpeed} > ${softState.targetSpeed}`,
  );
  assert.ok(
    mediumState.targetSpeed < 6.0,
    `medium target speed out of the steep band ${mediumState.targetSpeed}`,
  );
  assert.ok(
    steepState.targetSpeed - mediumState.targetSpeed >= 0.3,
    `medium/steep speed separation ${steepState.targetSpeed - mediumState.targetSpeed}`,
  );
});

test("front foot accelerates and back foot brakes through the full riding step", () => {
  const wave = makeWave();
  const high = settleAt(wave, 0.2, 1);
  const neutral = settleAt(wave, 0.2, 0);
  const low = settleAt(wave, 0.2, -1);
  assert.ok(high.trim > 0.95 && low.trim < -0.95);
  assert.ok(high.targetSpeed > neutral.targetSpeed, `front foot ${high.targetSpeed} > neutral ${neutral.targetSpeed}`);
  assert.ok(neutral.targetSpeed > low.targetSpeed, `neutral ${neutral.targetSpeed} > back foot ${low.targetSpeed}`);
  assert.ok(high.targetSpeed > low.targetSpeed + 1.5, `front/back foot swing ${high.targetSpeed - low.targetSpeed}`);
});

test("riding up/down the face tracks the analytic cross-face position", () => {
  const wave = makeWave();
  const t = wave.breakStart + 3;
  const x = wave.peakX + wave.peelDir * (wave.peelSpeed * (t - wave.breakStart) + 5);
  const crest = waveCrestZ(wave, t);
  const upper = rideFacePosition(wave, crest + 1, t);
  const mid = rideFacePosition(wave, crest + 3.5, t);
  const lower = rideFacePosition(wave, crest + 8, t);
  assert.ok(upper < mid && mid < lower, `down the face ${upper} < ${mid} < ${lower}`);
  assert.ok(upper < 1 / 3, `upper face is in the upper third, got ${upper}`);
  assert.ok(lower > 0.9, `lower face is near the trough, got ${lower}`);

  // StepRide reports the same cross-face coordinate while the rider trims
  // down (z shoreward) and back up (z toward the crest).
  const stepAt = (z) => stepRide(createRideState(t), {
    dt: DT,
    t,
    x,
    z,
    yaw: Math.PI,
    gazeYaw: Math.PI,
    trimInput: 0,
    wave,
    sample: sampleWave(wave, x, z, t),
    params: DEFAULT_PARAMS,
  }).state;
  const down = stepAt(crest + 3.5);
  const downMore = stepAt(crest + 8);
  const up = stepAt(crest + 1);
  assert.ok(downMore.facePos > down.facePos && down.facePos > up.facePos, "facePos tracks down/up the face");
  assert.ok(down.faceSlope > up.faceSlope, `mid-upper face is steeper: ${down.faceSlope} > ${up.faceSlope}`);
});

test("too slow gets caught gently by whitewater; too fast runs out onto the flat shoulder", () => {
  const wave = makeWave();
  const t = wave.breakStart + 3;
  const frontAlong = wave.peelSpeed * (t - wave.breakStart);
  const x = wave.peakX + wave.peelDir * (frontAlong + 4);
  const z = waveCrestZ(wave, t) + 3.5;
  const baseSample = sampleWave(wave, x, z, t);

  // Wave-frame whitewater catch (owner 2027-01-01): behind the breaking
  // front with foam on a non-cutback line marks the broken section after the
  // grace window, but must NOT end a live, peeling wall as lost-face.
  const caughtSample = {
    ...baseSample,
    behindFront: DEFAULT_RIDE_DYNAMICS.whitewaterCatchBehind + 0.5,
    foam: DEFAULT_RIDE_DYNAMICS.whitewaterCatchFoam + 0.1,
    face: 1,
    broken: 1,
  };
  let state = createRideState(t);
  const preGrace = Math.floor((DEFAULT_RIDE_DYNAMICS.whitewaterCatchGrace - 0.1) / DT);
  for (let i = 0; i < preGrace; i++) {
    const res = stepRide(state, {
      dt: DT, t, x, z, yaw: Math.PI, gazeYaw: Math.PI, trimInput: 0,
      wave, sample: caughtSample, params: DEFAULT_PARAMS,
    });
    assert.equal(res.exit, null, `whitewater caught early at step ${i}`);
    state = res.state;
    assert.ok(state.caughtTime > 0);
  }
  // A readable, non-whitewater frame resets the catch timer.
  const reset = stepRide(state, {
    dt: DT, t, x, z, yaw: Math.PI, gazeYaw: Math.PI, trimInput: 0,
    wave, sample: baseSample, params: DEFAULT_PARAMS,
  });
  assert.equal(reset.state.caughtTime, 0);

  // Hold the catch well past the grace: a live wall keeps riding.
  for (let i = 0; i < Math.ceil(3 / DT); i++) {
    const res = stepRide(state, {
      dt: DT, t, x, z, yaw: Math.PI, gazeYaw: Math.PI, trimInput: 0,
      wave, sample: caughtSample, params: DEFAULT_PARAMS,
    });
    assert.equal(res.exit, null, `live wall ended at catch step ${i}`);
    state = res.state;
  }
  assert.equal(state.caughtHeld, true, "catch grace marks the broken section");
  assert.ok(state.caughtTime > DEFAULT_RIDE_DYNAMICS.whitewaterCatchGrace);

  // Once that whitewater has spent its energy the ride ends gently as the
  // spec's whitewater end (never as an early face loss).
  const spentSample = {
    ...caughtSample,
    face: 0,
    foam: RIDE.whitewaterSpentFoam - 0.01,
  };
  let caughtExit = null;
  for (let i = 0; i < Math.ceil(0.5 / DT); i++) {
    const res = stepRide(state, {
      dt: DT, t, x, z, yaw: Math.PI, gazeYaw: Math.PI, trimInput: 0,
      wave, sample: spentSample, params: DEFAULT_PARAMS,
    });
    state = res.state;
    if (res.exit) { caughtExit = res.exit; break; }
  }
  assert.equal(caughtExit, "whitewater-end");
  assert.equal(state.targetSpeed, 0);

  // Too fast: riding out onto the flat shoulder slows the board, but the
  // nominal shoulder-end margin is never an early geometric exit while a
  // live face remains (the ride ends only by gradual whitewater decay).
  const flatEnd = rideAt(wave, 0.97);
  assert.equal(flatEnd.exit, null);
  assert.ok(flatEnd.state.targetSpeed < RIDE.minSpeed + 0.6, `flat shoulder nearly stalled at ${flatEnd.state.targetSpeed}`);
  const offWave = makeWave();
  const offT = offWave.breakStart + 3;
  const offZ = waveCrestZ(offWave, offT) + 3.5;
  const offMarginX = offWave.peakX + offWave.peelDir * (offWave.shoulderLength - 0.65);
  const offSample = {
    ...sampleWave(offWave, offMarginX, offZ, offT),
    face: 0.42,
    steepness: 0.18,
    foam: 0.07,
    behindFront: -0.68,
  };
  const off = stepRide(createRideState(offT), {
    dt: DT,
    t: offT,
    x: offMarginX,
    z: offZ,
    yaw: Math.PI,
    gazeYaw: Math.PI,
    trimInput: 0,
    wave: offWave,
    sample: offSample,
    params: DEFAULT_PARAMS,
  });
  assert.equal(off.exit, null, "no early geometric off-shoulder exit on a live face");
});
