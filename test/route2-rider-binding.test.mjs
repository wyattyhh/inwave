// Route 2 — peel-relative rider binding, pocket/shoulder/tail zones, and
// turn/kick-out regression.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PARAMS } from "../src/params.ts";
import {
  classifyRideZone,
  peelCoordinates,
  rideZoneBlend,
  rideZoneEffects,
  stepRiderBinding,
  wavePeelFrontAlong,
} from "../src/rider-binding.ts";
import { RIDE, createRideState, stepRide } from "../src/riding.ts";
import { buildDragFrame, idleFrame } from "../src/input.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";
import { createWave, sampleWave, waveCrestZ, waveSpeed } from "../src/wave.ts";
import { SHORE_YAW } from "../src/state-machine.ts";

const DT = 1 / 60;
const P = { ...DEFAULT_PARAMS };
const VIEW = 320;

function makeWave(overrides = {}) {
  return createWave({
    id: "route2-binding-wave",
    seed: "route2",
    arrival: 100,
    height: 1.4,
    period: 9,
    peelAngle: 55,
    peelSpeed: 1.2,
    steepness: 0.8,
    shoulderLength: 44,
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

function bindingInput(wave, overrides = {}) {
  const t = wave.breakStart + 3;
  const front = wavePeelFrontAlong(wave, t);
  const peelDir = wave.peelDir >= 0 ? 1 : -1;
  const along = front + (overrides.offset ?? P.peelPocketOffset);
  return {
    dt: DT,
    wave,
    x: wave.peakX + peelDir * along,
    z: waveCrestZ(wave, t) + 3.2,
    yaw: SHORE_YAW,
    t,
    params: P,
    rail: 0.85,
    trim: 0.2,
    cutback: false,
    unbind: false,
    ...overrides,
  };
}

test("route2 binding: zones blend smoothly, sum to one and order pocket > shoulder > tail", () => {
  let prev = rideZoneBlend(-20, P);
  assert.ok(Math.abs(prev.pocket + prev.shoulder + prev.tail - 1) < 1e-9);
  for (let off = -20; off <= 40; off += 0.02) {
    const b = rideZoneBlend(off, P);
    assert.ok(b.pocket >= -1e-9 && b.shoulder >= -1e-9 && b.tail >= -1e-9);
    assert.ok(Math.abs(b.pocket + b.shoulder + b.tail - 1) < 1e-9, `sum at ${off}`);
    for (const k of ["pocket", "shoulder", "tail"]) {
      assert.ok(Math.abs(b[k] - prev[k]) < 0.02, `weight ${k} jumped at offset ${off}`);
    }
    prev = b;
  }
  const pocket = rideZoneBlend(1, P);
  const shoulder = rideZoneBlend(P.zonePocketEnd + P.zoneBlendWidth, P);
  const tail = rideZoneBlend(-P.zoneTailBehind - P.zoneBlendWidth, P);
  assert.ok(pocket.pocket > 0.99, "inside pocket weight should be ~1");
  assert.ok(shoulder.shoulder > 0.99, "past pocket end weight should be ~1");
  assert.ok(tail.tail > 0.99, "behind the tail boundary weight should be ~1");
  // Monotonic pocket weight across the pocket boundary.
  let lastPocket = 2;
  for (let off = 0; off <= P.zonePocketEnd + P.zoneBlendWidth + 1; off += 0.25) {
    const w = rideZoneBlend(off, P).pocket;
    assert.ok(w <= lastPocket + 1e-9, `pocket weight not monotonic at ${off}`);
    lastPocket = w;
  }
});

test("route2 binding: zone label uses hysteresis at boundaries and never chatters", () => {
  const pocketEnd = P.zonePocketEnd;
  const tailBehind = P.zoneTailBehind;
  const h = Math.max(P.zoneBlendWidth * 0.35, 0.15);
  // Inside pocket, just past the boundary but within hysteresis stays pocket.
  assert.equal(classifyRideZone(pocketEnd + h * 0.5, P, "pocket"), "pocket");
  assert.equal(classifyRideZone(pocketEnd + h * 1.5, P, "pocket"), "shoulder");
  // From shoulder it takes crossing back by hysteresis to relabel pocket.
  assert.equal(classifyRideZone(pocketEnd - h * 0.5, P, "shoulder"), "shoulder");
  assert.equal(classifyRideZone(pocketEnd - h * 1.5, P, "shoulder"), "pocket");
  // Tail side hysteresis.
  assert.equal(classifyRideZone(-tailBehind - h * 0.5, P, "pocket"), "pocket");
  assert.equal(classifyRideZone(-tailBehind - h * 1.5, P, "pocket"), "tail");
  assert.equal(classifyRideZone(-tailBehind + h * 0.5, P, "tail"), "tail");
  assert.equal(classifyRideZone(-tailBehind + h * 1.5, P, "tail"), "pocket");
  // A jittering coordinate just across the boundary does not flip the label.
  let zone = classifyRideZone(pocketEnd, P, "pocket");
  const seen = new Set([zone]);
  for (let i = 0; i < 40; i++) {
    const off = pocketEnd + (i % 2 === 0 ? h * 0.4 : -h * 0.4);
    zone = classifyRideZone(off, P, zone);
    seen.add(zone);
  }
  assert.equal(seen.size, 1, "zone label chattered on small boundary jitter");
});

test("route2 binding: zone effects preserve ordering and vary continuously", () => {
  const pocket = rideZoneEffects(2, P);
  const shoulder = rideZoneEffects(P.zonePocketEnd + P.zoneBlendWidth, P);
  const tail = rideZoneEffects(-P.zoneTailBehind - P.zoneBlendWidth, P);
  assert.ok(pocket.speed > shoulder.speed, "pocket faster than shoulder");
  assert.ok(shoulder.speed > tail.speed, "shoulder faster than tail");
  assert.ok(pocket.grip > shoulder.grip && shoulder.grip > tail.grip, "grip decays across zones");
  assert.ok(pocket.control >= shoulder.control && shoulder.control > tail.control, "tail loses steering authority");
  assert.ok(pocket.score > shoulder.score && shoulder.score > tail.score, "score feedback ordering");
  assert.ok(Math.abs(pocket.grip - 1) < 1e-9);
  assert.ok(Math.abs(pocket.control - 1) < 1e-9);
  // Continuity across the pocket/shoulder and shoulder/tail boundaries.
  for (const edge of [P.zonePocketEnd, -P.zoneTailBehind]) {
    for (const key of ["speed", "grip", "control", "score"]) {
      const a = rideZoneEffects(edge - 0.005, P)[key];
      const b = rideZoneEffects(edge + 0.005, P)[key];
      assert.ok(Math.abs(a - b) < 0.05, `${key} jumped at boundary ${edge}: ${a} -> ${b}`);
    }
  }
});

test("route2 binding: peel coordinates are relative to the advancing front", () => {
  const wave = makeWave();
  const t = wave.breakStart + 4;
  const front = wavePeelFrontAlong(wave, t);
  const peelDir = -1;
  const x = wave.peakX + peelDir * (front + 6);
  const z = waveCrestZ(wave, t) + 2.5;
  const c = peelCoordinates(wave, x, z, t);
  assert.ok(Math.abs(c.frontAlong - front) < 1e-9);
  assert.ok(Math.abs(c.peelOffset - 6) < 1e-9);
  assert.ok(Math.abs(c.peelOffsetNorm - 6 / wave.shoulderLength) < 1e-9);
  assert.ok(Math.abs(c.faceHeightM - 2.5) < 1e-9);
  assert.ok(c.peelProgress > 0 && c.peelProgress < 1);
  // Same world position later in the peel has a smaller (more behind) offset.
  const later = peelCoordinates(wave, x, z, t + 1.5);
  assert.ok(later.peelOffset < c.peelOffset);
  assert.ok(Math.abs((c.peelOffset - later.peelOffset) - wave.peelSpeed * 1.5) < 0.05);
});

test("route2 binding: varying peel speed never teleports the front or offset", () => {
  const waveSlow = makeWave({ peelSpeed: 1.2 });
  const waveFast = makeWave({ peelSpeed: 2.6 });
  const t0 = waveSlow.breakStart + 1.5;
  const peelDir = -1;
  const x = waveSlow.peakX + peelDir * (wavePeelFrontAlong(waveSlow, t0) + 5.2);
  const z = waveCrestZ(waveSlow, t0) + 3.2;
  let prev = null;
  let prevResult = null;
  let maxOffsetStep = 0;
  let maxFrontStep = 0;
  let switchStep = null;
  for (let i = 0; i < 240; i++) {
    const t = t0 + i * DT;
    const wave = i < 120 ? waveSlow : waveFast;
    const result = stepRiderBinding(prev, {
      dt: DT,
      wave,
      x,
      z,
      yaw: SHORE_YAW,
      t,
      params: P,
      rail: 0.9,
      trim: 0.1,
      cutback: false,
      unbind: false,
    });
    if (prevResult) {
      const dFront = result.frontAlong - prevResult.frontAlong;
      const dOff = result.peelOffset - prevResult.peelOffset;
      maxOffsetStep = Math.max(maxOffsetStep, Math.abs(dOff));
      maxFrontStep = Math.max(maxFrontStep, Math.abs(dFront));
      if (i === 120) switchStep = { dFront, dOff };
      assert.ok(dFront >= -1e-9, "front must not move backwards");
      assert.ok(dFront < 2.8 * DT + 1e-6, `front jumped ${dFront} at frame ${i}`);
    }
    prev = {
      frontAlong: result.frontAlong,
      lastT: t,
      lastPeelSpeed: Math.max(wave.peelSpeed, 0.05),
      zone: result.zone,
    };
    prevResult = result;
  }
  // On the first frame after the peel-speed increase, the front still advances
  // with the previous speed (no snap to the new analytic position).
  assert.ok(switchStep, "expected a speed-switch frame");
  assert.ok(
    Math.abs(switchStep.dFront - 1.2 * DT) < 1e-6,
    `speed switch snapped front by ${switchStep.dFront}`,
  );
  // The offset itself moves smoothly (bounded by peel advance + binding cap).
  assert.ok(maxOffsetStep < (2.6 + P.peelBindMaxSpeed) * DT + 1e-6, `offset stepped ${maxOffsetStep}`);
  assert.ok(maxFrontStep < 2.6 * DT + 1e-6);
});

test("route2 binding: exact exponential approach is frame-rate independent", () => {
  // Anchor the peel at the end of the shoulder (front clamped) so the
  // coordinate does not drift while we isolate the spring law.
  const wave = makeWave({ peelSpeed: 1.2, shoulderLength: 44 });
  const t0 = wave.breakStart + wave.shoulderLength / wave.peelSpeed + 1;
  const peelDir = -1;
  const target = P.peelPocketOffset;
  const initialOffset = target + 0.25; // small enough to stay below the speed cap
  const x = wave.peakX + peelDir * (wavePeelFrontAlong(wave, t0) + initialOffset);
  const z = waveCrestZ(wave, t0) + 3.2;
  const run = (dts) => {
    let prev = null;
    let t = t0;
    let px = x;
    let result = null;
    for (const dt of dts) {
      result = stepRiderBinding(prev, {
        dt,
        wave,
        x: px,
        z,
        yaw: SHORE_YAW,
        t,
        params: P,
        rail: 0.95,
        trim: 0.2,
        cutback: false,
        unbind: false,
      });
      px += peelDir * result.deltaAlong;
      prev = {
        frontAlong: result.frontAlong,
        lastT: t,
        lastPeelSpeed: wave.peelSpeed,
        zone: result.zone,
      };
      t += dt;
    }
    return result;
  };
  const total = 0.8;
  const fixed = (hz) => Array.from({ length: Math.round(total * hz) }, () => 1 / hz);
  const r30 = run(fixed(30));
  const r60 = run(fixed(60));
  const r120 = run(fixed(120));
  // Variable frame times summing to the same total.
  const variable = [];
  let sum = 0;
  let k = 0;
  while (sum < total - 1e-9) {
    const dt = Math.min(total - sum, [1 / 45, 1 / 90, 1 / 50, 1 / 144][k++ % 4]);
    variable.push(dt);
    sum += dt;
  }
  const rVar = run(variable);
  const gate = r60.gate;
  const expected = target + (initialOffset - target) * Math.exp(-P.peelBindStiffness * gate * total);
  for (const [name, r] of [["30Hz", r30], ["60Hz", r60], ["120Hz", r120], ["variable", rVar]]) {
    const after = r.peelOffset + r.deltaAlong;
    assert.ok(
      Math.abs(after - expected) < 1e-6,
      `${name}: offset ${after} vs exact ${expected}`,
    );
  }
  const after = (r) => r.peelOffset + r.deltaAlong;
  assert.ok(Math.abs(after(r30) - after(r60)) < 1e-6, "30Hz vs 60Hz differ");
  assert.ok(Math.abs(after(r60) - after(r120)) < 1e-6, "60Hz vs 120Hz differ");
  assert.ok(Math.abs(after(r60) - after(rVar)) < 1e-6, "fixed vs variable dt differ");
});

test("route2 binding: passive rider drifts into the tail; engaged rail pulls toward the pocket", () => {
  const wave = makeWave({ peelSpeed: 1.2 });
  const t0 = wave.breakStart + 1;
  const peelDir = wave.peelDir >= 0 ? 1 : -1;
  const front = wavePeelFrontAlong(wave, t0);
  const x = wave.peakX + peelDir * (front + 1.0);
  const z = waveCrestZ(wave, t0) + 3.2;

  // Pure layer: a passive rider (no rail, no trim) drifts behind the peel
  // into the tail zone while an engaged rail pulls back toward the pocket.
  const runBinding = (overrides, seconds) => {
    let prev = null;
    let result = null;
    let t = t0;
    let px = x;
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      result = stepRiderBinding(prev, {
        dt: DT,
        wave,
        x: px,
        z,
        yaw: SHORE_YAW,
        t,
        params: P,
        rail: 0,
        trim: 0,
        cutback: false,
        unbind: false,
        ...overrides,
      });
      px += peelDir * result.deltaAlong;
      prev = {
        frontAlong: result.frontAlong,
        lastT: t,
        lastPeelSpeed: wave.peelSpeed,
        zone: result.zone,
      };
      t += DT;
    }
    result.finalOffset = result.peelOffset + result.deltaAlong;
    return result;
  };
  const passive = runBinding({}, 4.0);
  const active = runBinding({ rail: 0.9, trim: 0.2 }, 4.0);
  assert.equal(passive.zone, "tail", "passive rider should end up in the tail zone");
  assert.ok(passive.finalOffset < -P.zoneTailBehind, `passive offset ${passive.finalOffset} not behind peel`);
  assert.ok(active.finalOffset > passive.finalOffset + 0.5, "engaged rail should hold the pocket better");
  assert.ok(passive.gate < 0.1 && active.gate > passive.gate * 3, "passive gate stays weak");
  const passiveEarly = runBinding({}, 0.2);
  assert.equal(passiveEarly.active, false, "passive rider has no active binding");
  assert.ok(active.active, "engaged rider is actively bound");

  // Full pipeline: an idle rider never camps in the pocket; it loses the wave.
  const field = { activeWavesAt: () => [wave] };
  const base = createSurfer();
  const startState = {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: { ...base.locomotion, x, z, yaw: SHORE_YAW, speed: waveSpeed(wave) },
    pose: { ...base.pose, gazeYaw: SHORE_YAW, popUp: 1, sit: 0 },
    riding: createRideState(t0),
  };
  let state = startState;
  let tt = t0;
  let minOffset = Infinity;
  for (let i = 0; i < Math.round(12 / DT); i++) {
    state = stepSurfer(state, idleFrame(), DT, tt, field, P).state;
    tt += DT;
    if (state.riding) minOffset = Math.min(minOffset, state.riding.peelOffset);
    if (state.mode !== "RIDING" && state.mode !== "TAKEOFF") break;
  }
  assert.ok(state.mode !== "RIDING", "idle rider eventually loses the wave (no pocket camping)");
  assert.ok(minOffset < P.peelPocketOffset - 1, "idle rider should drift behind the pocket target");

  // Engaged carve (moderate look) changes the trajectory vs idling.
  let carved = startState;
  tt = t0;
  let carveMin = Infinity;
  for (let i = 0; i < Math.round(1.4 / DT); i++) {
    carved = stepSurfer(carved, buildDragFrame(true, 80, 0, 180, VIEW), DT, tt, field, P).state;
    tt += DT;
    if (carved.riding) carveMin = Math.min(carveMin, carved.riding.peelOffset);
    if (carved.mode !== "RIDING" && carved.mode !== "TAKEOFF") break;
  }
  assert.ok(Number.isFinite(carveMin));
  assert.ok(Math.abs(carved.locomotion.x - startState.locomotion.x) > 0.1 || carveMin > minOffset,
    "steering should change the rider trajectory/peel offset");
});

test("route2 binding: cutback and kick-out release the binding cleanly", () => {
  const wave = makeWave({ shoulderLength: 60, peelSpeed: 0.5 });
  const field = { activeWavesAt: () => [wave] };
  const t0 = wave.breakStart + 1;
  const base = createSurfer();
  const start = {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: {
      ...base.locomotion,
      x: wave.peakX + wave.peelDir * 8,
      z: waveCrestZ(wave, t0) + 3.5,
      yaw: SHORE_YAW,
      speed: waveSpeed(wave),
    },
    pose: { ...base.pose, gazeYaw: SHORE_YAW, popUp: 1, sit: 0 },
    riding: createRideState(t0),
  };
  let state = start;
  let t = t0;
  const hold = buildDragFrame(true, 160, 0, 180, VIEW);
  let sawKickOut = false;
  let maxDeltaWhileKick = 0;
  let maxGateWhileKick = 0;
  let lastRiding = null;
  for (let i = 0; i < Math.round(8 / DT); i++) {
    state = stepSurfer(state, hold, DT, t, field, P).state;
    t += DT;
    if (state.mode !== "RIDING" && state.mode !== "TAKEOFF") break;
    lastRiding = state.riding;
    if (lastRiding && lastRiding.kickOut) {
      sawKickOut = true;
      maxDeltaWhileKick = Math.max(maxDeltaWhileKick, Math.abs(lastRiding.bindingDelta));
      maxGateWhileKick = Math.max(maxGateWhileKick, Math.abs(lastRiding.bindingGate));
      assert.equal(lastRiding.bindingActive, false, "kick-out must unbind the binding");
    }
  }
  assert.ok(sawKickOut, "sustained over-turn should confirm a kick-out");
  assert.ok(lastRiding !== null && lastRiding.kickOut !== null, "exit was not the over-turn kick-out");
  assert.equal(maxDeltaWhileKick, 0, "binding must apply no correction during kick-out");
  assert.equal(maxGateWhileKick, 0, "binding gate must be zero during kick-out");
  assert.equal(state.mode, "PADDLE", "kick-out returns control to non-riding behaviour");
  assert.equal(state.riding, null, "ride state is cleared after kick-out");
});

test("route2 binding: unbind input zeroes the binding while a cutback only softens it", () => {
  const wave = makeWave();
  const input = bindingInput(wave, { offset: 9, rail: 0.9 });
  const free = stepRiderBinding(null, input);
  const cut = stepRiderBinding(null, { ...input, cutback: true });
  const off = stepRiderBinding(null, { ...input, unbind: true });
  assert.ok(free.gate > 0.1 && Math.abs(free.deltaAlong) > 0, "engaged rider binds");
  assert.ok(cut.gate > 0 && cut.gate < free.gate * 0.2, "cutback releases most of the spring");
  assert.ok(Math.abs(cut.deltaAlong) < Math.abs(free.deltaAlong), "cutback correction is smaller");
  assert.equal(off.gate, 0);
  assert.equal(off.deltaAlong, 0);
  assert.equal(off.active, false);
});

test("route2 binding: peelOffset changes with steering, so turns leave the pocket", () => {
  // Pure layer check: with the same world position, facing along the peel
  // (rail engaged) vs across/away from it produces different gate/offset.
  const wave = makeWave();
  const alongPeelYaw = Math.PI / 2 * (wave.peelDir >= 0 ? 1 : -1);
  const forward = bindingInput(wave, { x: wave.peakX, yaw: alongPeelYaw, offset: 5.2, rail: 0 });
  const back = bindingInput(wave, { x: wave.peakX, yaw: -alongPeelYaw, offset: 5.2, rail: 0 });
  const dirFwd = stepRiderBinding(null, forward);
  const dirBack = stepRiderBinding(null, back);
  assert.ok(dirFwd.gate > dirBack.gate, "heading along the peel engages the binding, away from it releases");
  assert.ok(dirFwd.active && !dirBack.active);
});

test("route2 binding: stepRide exposes zone/binding fields and stays finite", () => {
  const wave = makeWave();
  const t = wave.breakStart + 2.5;
  const front = wavePeelFrontAlong(wave, t);
  const x = wave.peakX + wave.peelDir * (front + 4.6);
  const z = waveCrestZ(wave, t) + 3;
  let state = createRideState(t);
  for (let i = 0; i < 180; i++) {
    const tt = t + i * DT;
    const sample = sampleWave(wave, x, z, tt);
    const res = stepRide(state, {
      dt: DT,
      t: tt,
      x,
      z,
      yaw: SHORE_YAW,
      gazeYaw: SHORE_YAW,
      trimInput: 0,
      wave,
      sample,
      params: P,
    });
    state = res.state;
    for (const key of [
      "peelOffset",
      "peelOffsetNorm",
      "peelProgress",
      "faceHeightM",
      "zoneGrip",
      "zoneControl",
      "zoneScore",
      "zoneSpeed",
      "bindingGate",
      "bindingDelta",
    ]) {
      assert.ok(Number.isFinite(state[key]), `${key} became non-finite`);
    }
    assert.ok(["pocket", "shoulder", "tail"].includes(state.zone));
    const b = state.zoneBlend;
    assert.ok(Math.abs(b.pocket + b.shoulder + b.tail - 1) < 1e-6);
  }
  // With no steering input the rider should have drifted toward/behind the
  // pocket, not been parked in it forever.
  assert.ok(state.peelOffset < P.peelPocketOffset, "binding should not pin an idle rider in the pocket");
});

test("route2 binding: carve line changes the rider's zone relative to peel", () => {
  // Hold a moderate carve (below kick-out) and confirm the strip of zones
  // visited differs from an idle ride: the binding is not strong enough to
  // erase steering.
  const wave = makeWave({ shoulderLength: 70, peelSpeed: 0.5 });
  const field = { activeWavesAt: () => [wave] };
  const t0 = wave.breakStart + 1;
  const base = createSurfer();
  const start = {
    ...base,
    mode: "RIDING",
    rideWave: wave,
    activeWaveId: wave.id,
    locomotion: {
      ...base.locomotion,
      x: wave.peakX + wave.peelDir * 8,
      z: waveCrestZ(wave, t0) + 3.5,
      yaw: SHORE_YAW,
      speed: waveSpeed(wave),
    },
    pose: { ...base.pose, gazeYaw: SHORE_YAW, popUp: 1, sit: 0 },
    riding: createRideState(t0),
  };
  const run = (frameFn) => {
    let state = start;
    let t = t0;
    const offsets = [];
    const zones = new Set();
    for (let i = 0; i < Math.round(3.0 / DT); i++) {
      state = stepSurfer(state, frameFn(i), DT, t, field, P).state;
      t += DT;
      if (state.riding) {
        offsets.push(state.riding.peelOffset);
        zones.add(state.riding.zone);
      }
      if (state.mode !== "RIDING") break;
    }
    return { offsets, zones, state };
  };
  const idle = run(() => idleFrame());
  // dx 150 @ 320px viewport is a ~45deg sustained look at the calmer
  // lookGain (2.05 rad/reference width), past the 36deg / 0.35s onset gate.
  // Hold it long enough for the alignment-rate route to reach the shoulder;
  // a dx 70 (~21deg) look stays camera-only and must not steer.
  const carve = run((i) => (i < Math.round(2.0 / DT) ? buildDragFrame(true, 150, 0, 180, VIEW) : idleFrame()));
  assert.ok(idle.offsets.length > 30 && carve.offsets.length > 30);
  const minIdle = Math.min(...idle.offsets);
  const minCarve = Math.min(...carve.offsets);
  const maxCarve = Math.max(...carve.offsets);
  const maxIdle = Math.max(...idle.offsets);
  assert.ok(
    Math.abs(minCarve - minIdle) > 0.05 || Math.abs(maxCarve - maxIdle) > 0.05 || carve.zones.size !== idle.zones.size,
    "steering did not change the peel-relative zone trajectory",
  );
  assert.ok(RIDE.maxYawRateScale > 0);
});
