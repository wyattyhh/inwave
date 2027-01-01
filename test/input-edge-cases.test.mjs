// Edge-case audit for the input layer (src/input.ts, src/intent.ts):
// rapid reversals, dead-zone jitter, drag leaving the window / pointer cancel,
// multi-touch second finger, very long holds, diagonal cone boundaries and
// release during the seated turn before/after the commit threshold.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEAD_ZONE_PX,
  DOWN_CONE,
  MAX_SPEED_NORM,
  MIN_REFERENCE_PX,
  PointerDrag,
  UP_CONE,
  buildDragFrame,
  classifyDrag,
  idleFrame,
  referenceDistance,
} from "../src/input.ts";
import { createIntent, stepIntent } from "../src/intent.ts";
import { DEFAULT_PARAMS } from "../src/params.ts";
import { createSurfer, stepSurfer } from "../src/surfer.ts";

const VIEW = 320;
const DT = 1 / 60;
const EMPTY_FIELD = { activeWavesAt: () => [] };
const actualWindow = globalThis.window;
const actualNow = performance.now;

class FakeTarget {
  constructor() {
    this.handlers = new Map();
  }
  addEventListener(type, fn) {
    const list = this.handlers.get(type) ?? [];
    list.push(fn);
    this.handlers.set(type, list);
  }
  removeEventListener(type, fn) {
    const list = this.handlers.get(type);
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  emit(type, event) {
    for (const fn of [...(this.handlers.get(type) ?? [])]) fn(event);
  }
  count(type) {
    return (this.handlers.get(type) ?? []).length;
  }
}

class FakeElement extends FakeTarget {
  constructor(w, h) {
    super();
    this.clientWidth = w;
    this.clientHeight = h;
    this.captureThrows = false;
  }
  setPointerCapture() {
    if (this.captureThrows) throw new Error("capture unavailable");
  }
}

function withDom(run, w = 320, h = 640) {
  const clock = { t: 1000 };
  const win = new FakeTarget();
  win.innerWidth = w;
  win.innerHeight = h;
  const el = new FakeElement(w, h);
  globalThis.window = win;
  performance.now = () => clock.t;
  try {
    return run({ clock, win, el });
  } finally {
    performance.now = actualNow;
    globalThis.window = actualWindow;
  }
}

function ev(pointerId, x, y, extra = {}) {
  return {
    pointerId,
    pointerType: "touch",
    isPrimary: true,
    button: 0,
    buttons: 1,
    clientX: x,
    clientY: y,
    preventDefault() {},
    ...extra,
  };
}

function polar(angleRad, mag) {
  return { dx: Math.sin(angleRad) * mag, dy: -Math.cos(angleRad) * mag };
}

// --- 1. rapid direction reversals -----------------------------------------

test("edge: rapid direction reversals stay bounded and continuous", () => {
  const dirs = [
    [0, -140, "paddle"],
    [0, 140, "turn"],
    [90, -90, "positioning"],
    [-90, -90, "positioning"],
  ];
  for (let i = 0; i < 240; i++) {
    const [dx, dy, expected] = dirs[i % dirs.length];
    const f = buildDragFrame(true, dx, dy, 2400, VIEW);
    assert.equal(f.action, expected);
    assert.ok(Number.isFinite(f.distance) && f.distance >= 0 && f.distance <= 1);
    assert.ok(Math.abs(Math.hypot(f.dirX, f.dirY) - 1) < 1e-9);
    assert.ok(f.speed <= MAX_SPEED_NORM);
  }

  // Intent from a settled paddle into an instant reversal never snaps.
  let intent = createIntent();
  for (let i = 0; i < 120; i++) {
    intent = stepIntent(intent, buildDragFrame(true, 0, -200, 180, VIEW), DT);
  }
  assert.ok(intent.forward > 0.95 && intent.turn === 0);
  const beforeForward = intent.forward;
  intent = stepIntent(intent, buildDragFrame(true, 0, 200, 180, VIEW), DT);
  assert.ok(intent.forward > beforeForward * 0.85, `forward snapped: ${intent.forward}`);
  assert.ok(intent.turn > 0 && intent.turn < 0.2, `turn ramped: ${intent.turn}`);

  // Flip every frame for ten seconds: all channels stay finite and in range.
  for (let i = 0; i < 600; i++) {
    const up = i % 2 === 0;
    const f = buildDragFrame(true, up ? 0 : 60, up ? -200 : 200, 3000, VIEW);
    intent = stepIntent(intent, f, DT);
    for (const k of [
      "dirX",
      "dirY",
      "distance",
      "pointerSpeed",
      "offsetX",
      "forward",
      "lateral",
      "turn",
      "effort",
      "release",
    ]) {
      assert.ok(Number.isFinite(intent[k]), `${k} finite at ${i}`);
    }
    assert.ok(intent.forward >= -1e-12 && intent.forward <= 1 + 1e-12);
    assert.ok(intent.turn >= -1e-12 && intent.turn <= 1 + 1e-12);
    assert.ok(intent.lateral >= -1 - 1e-12 && intent.lateral <= 1 + 1e-12);
    assert.ok(intent.effort >= -1e-12 && intent.effort <= 1 + 1e-12);
    assert.ok(Math.hypot(intent.dirX, intent.dirY) <= 1 + 1e-9);
  }
});

test("edge: pointer drag tracks rapid reversals then settles on the last position", () => {
  withDom(({ clock, el }) => {
    const drag = new PointerDrag(el);
    el.emit("pointerdown", ev(1, 160, 400));
    for (let i = 0; i < 60; i++) {
      clock.t += 16;
      el.emit("pointermove", ev(1, 160, i % 2 === 0 ? 260 : 540));
      const f = drag.sample();
      assert.equal(f.active, true);
      assert.equal(f.pointerId, 1);
      assert.ok(f.speed <= MAX_SPEED_NORM && f.speed >= 0);
      assert.ok(f.distance >= 0 && f.distance <= 1);
      assert.ok(Math.hypot(f.dirX, f.dirY) <= 1 + 1e-9);
      assert.ok(Number.isFinite(f.dx) && Number.isFinite(f.dy));
    }
    // Final position is down (+140px) and the finger rests there.
    clock.t += 16;
    el.emit("pointermove", ev(1, 160, 540));
    for (let i = 0; i < 300; i++) {
      clock.t += 16.667;
      drag.sample();
    }
    const settled = drag.sample();
    assert.equal(settled.active, true);
    assert.equal(settled.action, "turn");
    assert.ok(Math.abs(settled.dy - 140) < 0.5, `dy settled ${settled.dy}`);
    assert.ok(settled.distance > 0.999, `distance settled ${settled.distance}`);
    assert.ok(settled.speed < 0.01, `speed settled ${settled.speed}`);
    drag.dispose();
  });
});

// --- 2. tiny jitter inside the dead zone ----------------------------------

test("edge: tiny jitter inside the dead zone never steers or drifts", () => {
  for (const r of [0, 1, 4, 9.99]) {
    for (let deg = 0; deg < 360; deg += 15) {
      const a = (deg * Math.PI) / 180;
      assert.equal(classifyDrag(Math.sin(a) * r, -Math.cos(a) * r), "idle", `r=${r} deg=${deg}`);
    }
  }
  for (const r of [0, 9.9]) {
    for (let deg = 0; deg < 360; deg += 45) {
      const a = (deg * Math.PI) / 180;
      const f = buildDragFrame(true, Math.sin(a) * r, -Math.cos(a) * r, 4000, VIEW);
      assert.equal(f.action, "idle");
      assert.equal(f.distance, 0);
    }
  }
  assert.equal(classifyDrag(0, -DEAD_ZONE_PX), "paddle");
  assert.ok(buildDragFrame(true, 0, -(DEAD_ZONE_PX + 0.5), 100, VIEW).distance > 0);

  // Resting intent stays exactly at zero under continuous dead-zone jitter.
  let intent = createIntent();
  for (let i = 0; i < 300; i++) {
    const jx = [3, -2, 4, -4, 0][i % 5];
    const jy = [-4, 3, 1, -3, 2][i % 5];
    intent = stepIntent(intent, buildDragFrame(true, jx, jy, 4000, VIEW), DT);
    assert.equal(intent.action, "idle");
    assert.equal(intent.forward, 0);
    assert.equal(intent.lateral, 0);
    assert.equal(intent.turn, 0);
    assert.equal(intent.effort, 0);
    assert.equal(intent.distance, 0);
    assert.equal(intent.release, 0);
    assert.ok(Math.abs(intent.offsetX) <= DEAD_ZONE_PX / referenceDistance(VIEW) + 1e-9);
  }

  // Jitter during an existing glide decays smoothly instead of freezing.
  let moving = createIntent();
  for (let i = 0; i < 120; i++) {
    moving = stepIntent(moving, buildDragFrame(true, 0, -200, 180, VIEW), DT);
  }
  const peak = moving.forward;
  let first = true;
  for (let i = 0; i < 180; i++) {
    const prev = moving.forward;
    moving = stepIntent(
      moving,
      buildDragFrame(true, i % 2 ? 2 : -2, i % 2 ? -3 : 3, 120, VIEW),
      DT,
    );
    if (first) {
      assert.ok(moving.forward > peak * 0.85, `no snap into dead zone: ${moving.forward}`);
      first = false;
    }
    assert.ok(moving.forward <= prev + 1e-12);
  }
  assert.ok(moving.forward < 0.05 && moving.effort < 0.05);
  assert.equal(moving.turn, 0);
  assert.equal(moving.lateral, 0);
});

test("edge: pointer jitter inside the dead zone keeps the drag idle", () => {
  withDom(({ clock, el }) => {
    const drag = new PointerDrag(el);
    el.emit("pointerdown", ev(1, 150, 400));
    for (let i = 0; i < 120; i++) {
      clock.t += 16;
      el.emit("pointermove", ev(1, 150 + (i % 2 ? 3 : -3), 400 + (i % 3 === 0 ? 4 : -4)));
      const f = drag.sample();
      assert.equal(f.active, true);
      assert.equal(f.action, "idle");
      assert.equal(f.distance, 0);
      assert.ok(Math.abs(f.dx) < DEAD_ZONE_PX && Math.abs(f.dy) < DEAD_ZONE_PX);
      assert.equal(f.released, false);
    }
    el.emit("pointerup", ev(1, 150, 400, { buttons: 0 }));
    const rel = drag.sample();
    assert.equal(rel.active, false);
    assert.equal(rel.released, true);
    drag.dispose();
  });
});

// --- 3. drag leaving window / pointer cancel ------------------------------

test("edge: drag leaving the window and pointer cancel release cleanly", () => {
  withDom(({ clock, win, el }) => {
    const drag = new PointerDrag(el);

    // Drag far outside the window and release there (capture delivers up).
    el.emit("pointerdown", ev(1, 160, 400));
    clock.t += 16;
    el.emit("pointermove", ev(1, 4000, -3000));
    let f = drag.sample();
    assert.equal(f.active, true);
    assert.equal(f.distance, 1);
    assert.ok(Math.abs(Math.hypot(f.dirX, f.dirY) - 1) < 1e-9);
    assert.ok(f.speed <= MAX_SPEED_NORM);
    el.emit("pointerup", ev(1, 4000, -3000, { buttons: 0 }));
    f = drag.sample();
    assert.equal(f.active, false);
    assert.equal(f.released, true);
    assert.equal(drag.sample().released, false, "release edge reported once");

    // pointercancel mid-drag.
    el.emit("pointerdown", ev(2, 160, 400));
    clock.t += 16;
    el.emit("pointermove", ev(2, 160, 250));
    assert.equal(drag.sample().active, true);
    el.emit("pointercancel", ev(2, 160, 250, { buttons: 0 }));
    f = drag.sample();
    assert.equal(f.active, false);
    assert.equal(f.released, true);
    assert.equal(drag.sample().released, false);

    // Lost pointer capture.
    el.emit("pointerdown", ev(3, 160, 400));
    el.emit("lostpointercapture", ev(3, 160, 400, { buttons: 0 }));
    f = drag.sample();
    assert.equal(f.active, false);
    assert.equal(f.released, true);
    assert.equal(drag.sample().released, false);

    // Window blur.
    el.emit("pointerdown", ev(4, 160, 400));
    win.emit("blur", {});
    f = drag.sample();
    assert.equal(f.active, false);
    assert.equal(f.released, true);
    assert.equal(drag.sample().released, false);

    // Capture unavailable: a pointerup over the window still ends the drag.
    el.captureThrows = true;
    el.emit("pointerdown", ev(5, 160, 400));
    clock.t += 16;
    el.emit("pointermove", ev(5, 160, 250));
    assert.equal(drag.sample().active, true);
    win.emit("pointerup", ev(5, 160, 250, { buttons: 0 }));
    f = drag.sample();
    assert.equal(f.active, false);
    assert.equal(f.released, true);

    // Mouse released outside with no pointerup delivered: a buttonless move
    // over the element clears the stale drag instead of steering forever.
    el.emit("pointerdown", ev(6, 160, 400, { pointerType: "mouse" }));
    clock.t += 16;
    el.emit("pointermove", ev(6, 160, 250, { pointerType: "mouse" }));
    assert.equal(drag.sample().active, true);
    clock.t += 16;
    el.emit("pointermove", ev(6, 160, 249, { pointerType: "mouse", buttons: 0 }));
    f = drag.sample();
    assert.equal(f.active, false);
    assert.equal(f.released, true);

    // A fresh press works afterwards.
    el.emit("pointerdown", ev(7, 160, 400));
    assert.equal(drag.sample().active, true);
    el.emit("pointerup", ev(7, 160, 400, { buttons: 0 }));
    assert.equal(drag.sample().released, true);
    drag.dispose();
  });
});

test("edge: dispose detaches element and window listeners", () => {
  withDom(({ win, el }) => {
    const drag = new PointerDrag(el);
    for (const t of ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture"]) {
      assert.ok(el.count(t) >= 1, `${t} attached`);
    }
    drag.dispose();
    for (const t of ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture"]) {
      assert.equal(el.count(t), 0, `${t} removed`);
    }
    for (const t of ["blur", "pointerup", "pointercancel"]) {
      assert.equal(win.count(t), 0, `window ${t} removed`);
    }
  });
});

// --- 4. multi-touch second finger -----------------------------------------

test("edge: a second finger never hijacks or releases the active drag", () => {
  withDom(({ clock, el }) => {
    const drag = new PointerDrag(el);
    el.emit("pointerdown", ev(1, 100, 300));
    clock.t += 16;
    el.emit("pointermove", ev(1, 100, 180));
    let f = drag.sample();
    assert.equal(f.action, "paddle");
    assert.equal(f.pointerId, 1);
    assert.equal(f.pressX, 100);
    assert.equal(f.pressY, 300);

    // Second finger down + moves: ignored on every event.
    clock.t += 16;
    el.emit("pointerdown", ev(2, 260, 500, { isPrimary: false }));
    clock.t += 16;
    el.emit("pointermove", ev(2, 20, 40, { isPrimary: false }));
    clock.t += 16;
    el.emit("pointermove", ev(1, 100, 180));
    f = drag.sample();
    assert.equal(f.active, true);
    assert.equal(f.pointerId, 1);
    assert.equal(f.pressX, 100);
    assert.equal(f.pressY, 300);
    assert.equal(f.action, "paddle");
    assert.equal(f.dx, 0);

    // Second finger up/cancel never releases the first.
    el.emit("pointerup", ev(2, 20, 40, { buttons: 0 }));
    assert.equal(drag.sample().active, true);
    el.emit("pointercancel", ev(2, 20, 40, { buttons: 0 }));
    f = drag.sample();
    assert.equal(f.active, true);
    assert.equal(f.pointerId, 1);

    // First finger up releases once.
    el.emit("pointerup", ev(1, 100, 180, { buttons: 0 }));
    f = drag.sample();
    assert.equal(f.active, false);
    assert.equal(f.released, true);
    assert.equal(drag.sample().released, false);

    // A leftover second finger produces no ghost drag after the release.
    clock.t += 16;
    el.emit("pointermove", ev(2, 200, 200));
    const ghost = drag.sample();
    assert.equal(ghost.active, false);
    assert.equal(ghost.action, "idle");
    assert.equal(ghost.distance, 0);
    el.emit("pointerup", ev(2, 200, 200, { buttons: 0 }));
    assert.equal(drag.sample().active, false);

    // Primary cancelled while the second finger stays down: stays idle.
    el.emit("pointerdown", ev(8, 150, 400));
    el.emit("pointerdown", ev(9, 200, 420, { isPrimary: false }));
    el.emit("pointercancel", ev(8, 150, 400, { buttons: 0 }));
    const cancelled = drag.sample();
    assert.equal(cancelled.active, false);
    assert.equal(cancelled.released, true);
    clock.t += 16;
    el.emit("pointermove", ev(9, 250, 100, { isPrimary: false }));
    assert.equal(drag.sample().active, false);

    // Fresh press with a new id works.
    el.emit("pointerdown", ev(3, 150, 400));
    f = drag.sample();
    assert.equal(f.active, true);
    assert.equal(f.pointerId, 3);
    assert.equal(f.pressX, 150);
    el.emit("pointerup", ev(3, 150, 400, { buttons: 0 }));
    drag.dispose();
  });
});

// --- 5. very long holds ----------------------------------------------------

test("edge: very long holds stay bounded and settle without drift", () => {
  const ref = referenceDistance(VIEW);
  const hold = buildDragFrame(true, 0, -200, 180, VIEW);
  let intent = createIntent();
  for (let i = 0; i < 600; i++) intent = stepIntent(intent, hold, DT);
  // 30 minutes of holding at 60 Hz.
  for (let i = 0; i < 30 * 60 * 60; i++) {
    intent = stepIntent(intent, hold, DT);
    if (i % 6000 === 0) {
      assert.ok(Number.isFinite(intent.forward) && Number.isFinite(intent.effort));
      assert.ok(intent.forward <= 1 + 1e-12 && intent.effort <= 1 + 1e-12);
      assert.ok(intent.forward >= 0.9999 && intent.effort >= 0.9999);
      assert.ok(intent.distance >= 0.9999 && intent.distance <= 1);
      assert.equal(intent.release, 0);
      assert.equal(intent.action, "paddle");
    }
  }
  assert.ok(intent.forward > 0.9999);
  assert.ok(Math.abs(intent.offsetX) < 1e-12);

  // A long sideways hold converges to the raw offset in reference widths.
  let side = createIntent();
  const sideFrame = buildDragFrame(true, ref, 0, 0, VIEW);
  for (let i = 0; i < 36000; i++) side = stepIntent(side, sideFrame, 1 / 30);
  assert.ok(Math.abs(side.offsetX - 1) < 1e-9, `offsetX ${side.offsetX}`);
  assert.ok(Math.abs(side.lateral - 1) < 1e-6, `lateral ${side.lateral}`);
  assert.ok(side.forward < 1e-9, `horizontal drag has no forward target: ${side.forward}`);
  assert.ok(Math.abs(side.dirX - 1) < 1e-9 && Math.abs(side.dirY) < 1e-9);

  // Very large single steps stay finite and land on the target.
  const jumped = stepIntent(createIntent(), hold, 3600);
  assert.ok(jumped.forward > 0.999 && jumped.distance > 0.999);
  assert.ok(Number.isFinite(jumped.forward) && Number.isFinite(jumped.offsetX));

  // Zero and negative dt are no-ops and return a copy.
  const zero = stepIntent(jumped, hold, 0);
  assert.notEqual(zero, jumped);
  assert.deepEqual(zero, jumped);
  assert.deepEqual(stepIntent(jumped, hold, -1), jumped);
});

test("edge: a down swipe is classified on the very first move sample (no ramp)", () => {
  withDom(({ clock, el }) => {
    const drag = new PointerDrag(el);
    el.emit("pointerdown", ev(1, 160, 400));
    clock.t += 16;
    el.emit("pointermove", ev(1, 160, 520)); // 120 px straight down
    const f = drag.sample();
    assert.equal(f.active, true);
    assert.equal(f.action, "turn", "down swipe is a turn on the first sample");
    assert.ok(Math.abs(f.dy - 120) < 1e-9, `raw offset applied immediately ${f.dy}`);
    assert.ok(f.distance > 0.3, `distance reflects the swipe immediately ${f.distance}`);
    el.emit("pointerup", ev(1, 160, 520, { buttons: 0 }));
    drag.dispose();
  });
});

test("edge: holding a drag still converges to the pointer and settles speed", () => {
  withDom(({ clock, el }) => {
    const drag = new PointerDrag(el);
    el.emit("pointerdown", ev(1, 100, 500));
    clock.t += 16;
    el.emit("pointermove", ev(1, 100, 300)); // quick 200px pull, then finger rests
    for (let i = 0; i < 600; i++) {
      clock.t += 16.667;
      drag.sample();
    }
    const f = drag.sample();
    assert.equal(f.active, true);
    assert.equal(f.action, "paddle");
    assert.ok(Math.abs(f.dy + 200) < 0.5, `dy settled ${f.dy}`);
    assert.ok(Math.abs(f.dx) < 0.5, `dx settled ${f.dx}`);
    assert.ok(f.distance > 0.999, `distance settled ${f.distance}`);
    assert.ok(f.speed < 0.01, `speed settles at rest: ${f.speed}`);
    el.emit("pointerup", ev(1, 100, 300, { buttons: 0 }));
    assert.equal(drag.sample().released, true);
    drag.dispose();
  });
});

// --- 6. diagonal cone boundaries ------------------------------------------

test("edge: diagonal cone boundaries are exact and mirror-symmetric", () => {
  const eps = 1e-4;
  const cases = [
    [0, "paddle"],
    [UP_CONE - eps, "paddle"],
    [UP_CONE + eps, "positioning"],
    [Math.PI / 4, "positioning"],
    [Math.PI / 2, "positioning"],
    [Math.PI - DOWN_CONE - eps, "positioning"],
    [Math.PI - DOWN_CONE + eps, "turn"],
    [Math.PI, "turn"],
  ];
  for (const sign of [1, -1]) {
    for (const [angle, expected] of cases) {
      const { dx, dy } = polar(angle * sign, 120);
      assert.equal(classifyDrag(dx, dy), expected, `sign=${sign} angle=${angle}`);
    }
  }

  // Axis drags and negative zero.
  assert.equal(classifyDrag(0, -120), "paddle");
  assert.equal(classifyDrag(-0, -120), "paddle");
  assert.equal(classifyDrag(0, 120), "turn");
  assert.equal(classifyDrag(-0, 120), "turn");
  assert.equal(classifyDrag(120, 0), "positioning");
  assert.equal(classifyDrag(-120, 0), "positioning");

  // Left/right mirror symmetry across the full sweep.
  for (let deg = 5; deg < 180; deg += 7) {
    const { dx, dy } = polar((deg * Math.PI) / 180, 100);
    assert.equal(classifyDrag(dx, dy), classifyDrag(-dx, dy), `symmetry ${deg}`);
  }

  // Dead zone beats the cone classification at every boundary.
  for (const angle of [0, UP_CONE + 0.001, Math.PI - DOWN_CONE + 0.001, Math.PI]) {
    const inside = polar(angle, DEAD_ZONE_PX - 0.01);
    assert.equal(classifyDrag(inside.dx, inside.dy), "idle");
  }

  // Distance depends on magnitude only; direction is the unit ray.
  const expectedDistance = (80 - DEAD_ZONE_PX) / (referenceDistance(VIEW) - DEAD_ZONE_PX);
  for (const angle of [0, 20, 45, 90, 135, 170, 180]) {
    const a = (angle * Math.PI) / 180;
    const p = polar(a, 80);
    const f = buildDragFrame(true, p.dx, p.dy, 100, VIEW);
    assert.ok(Math.abs(f.distance - expectedDistance) < 1e-9, `distance at ${angle}`);
    assert.ok(Math.abs(f.dirX - Math.sin(a)) < 1e-9, `dirX at ${angle}`);
    assert.ok(Math.abs(f.dirY + Math.cos(a)) < 1e-9, `dirY at ${angle}`);
    assert.ok(Number.isFinite(f.speed) && f.speed >= 0 && f.speed <= MAX_SPEED_NORM);
  }

  // Minimum reference keeps tiny viewports sane.
  assert.equal(referenceDistance(10), MIN_REFERENCE_PX);
  const tiny = buildDragFrame(true, 0, -100, 10, 10);
  assert.equal(tiny.refPx, MIN_REFERENCE_PX);
  assert.ok(tiny.distance > 0 && tiny.distance <= 1);
});

// --- 7. new turn scheme: one continuous pull-back hold = sit up -> pivot ---

test("edge: release timing on the held pull decides nothing / sitting / pivot", () => {
  withDom(({ clock, el }) => {
    const drag = new PointerDrag(el);
    const DT_LOCAL = 1 / 60;
    let state = createSurfer();
    let t = 0;
    const stepWith = (frame) => {
      state = stepSurfer(state, frame, DT_LOCAL, t, EMPTY_FIELD, DEFAULT_PARAMS).state;
      t += DT_LOCAL;
    };
    const swipe = (steps) => {
      el.emit("pointerdown", ev(1, 160, 300));
      clock.t += 16;
      el.emit("pointermove", ev(1, 160, 500));
      for (let i = 0; i < steps; i++) {
        clock.t += 16.7;
        stepWith(drag.sample());
      }
      el.emit("pointerup", ev(1, 160, 500, { buttons: 0 }));
      const releaseFrame = drag.sample();
      assert.equal(releaseFrame.active, false);
      assert.equal(releaseFrame.released, true);
      assert.equal(drag.sample().released, false, "release edge reported once");
      stepWith(releaseFrame);
    };
    const holdSteps = Math.ceil(DEFAULT_PARAMS.turnHold / DT_LOCAL);

    // Short flick/swipe down: the body action executes immediately and the
    // surfer stays sitting facing the sea on release (no slow hold ramp).
    const flickSteps = Math.max(1, Math.floor(holdSteps / 4));
    swipe(flickSteps);
    assert.equal(state.mode, "SITTING", "short flick sits up immediately");
    assert.ok(state.pose.sit > 0.99, `sits up immediately ${state.pose.sit}`);
    assert.ok(Math.abs(state.locomotion.yaw) < 0.05, "no accidental yaw");

    // Swipe down and release before the pivot commit: stays sitting facing the sea.
    swipe(holdSteps - 2);
    assert.equal(state.mode, "SITTING", "release before turnHold stays sitting");
    for (let i = 0; i < 60; i++) stepWith(idleFrame());
    assert.equal(state.mode, "SITTING", "sitting is stable after release");
    assert.ok(state.pose.sit > 0.7, `sits up ${state.pose.sit}`);
    assert.ok(Math.abs(state.locomotion.yaw) < 0.05, "no turn from a released sit-up");

    // Keep holding past the 0.8 s anticipation: the pivot triggers fluidly
    // and always completes into READY facing shore (release no longer matters
    // after the trigger).
    el.emit("pointerdown", ev(1, 160, 300));
    clock.t += 16;
    el.emit("pointermove", ev(1, 160, 500));
    for (let i = 0; i < holdSteps + 3; i++) {
      clock.t += 16.7;
      stepWith(drag.sample());
    }
    el.emit("pointerup", ev(1, 160, 500, { buttons: 0 }));
    stepWith(drag.sample());
    assert.equal(state.mode, "TURNING", "triggered pivot ignores release");
    let ready = state;
    for (let i = 0; i < 600 && ready.mode !== "READY"; i++) {
      ready = stepSurfer(ready, idleFrame(), DT_LOCAL, t, EMPTY_FIELD, DEFAULT_PARAMS).state;
      t += DT_LOCAL;
    }
    assert.equal(ready.mode, "READY", "committed pivot completes into READY");
    assert.ok(Math.abs(ready.locomotion.yaw - Math.PI) < 0.05, `faces shore ${ready.locomotion.yaw}`);
    drag.dispose();
  });
});

test("edge: a consumed gesture never re-triggers; fresh drags do", () => {
  // After the pivot triggers and completes, holding down keeps READY waiting
  // (the gesture is consumed); release + forward starts the chase manually.
  let state = createSurfer();
  let t = 0;
  const down = () => buildDragFrame(true, 0, 200, 180, VIEW);
  const up = () => buildDragFrame(true, 0, -200, 180, VIEW);
  const still = () => idleFrame();
  const step = (frame) => {
    state = stepSurfer(state, frame, DT, t, EMPTY_FIELD, DEFAULT_PARAMS).state;
    t += DT;
  };
  const holdSteps = Math.ceil(DEFAULT_PARAMS.turnHold / DT) + 3;
  // One continuous held pull sits up on the beat and triggers the pivot.
  for (let i = 0; i < holdSteps; i++) step(down());
  assert.equal(state.mode, "TURNING");
  let sawReady = false;
  for (let i = 0; i < 600 && !sawReady; i++) {
    step(down());
    if (state.mode === "READY") sawReady = true;
  }
  assert.ok(sawReady, "pivot completed while still holding");
  assert.equal(state.mode, "READY");
  // The consumed gesture keeps READY waiting: holding down never re-triggers.
  for (let i = 0; i < 120; i++) {
    step(down());
    assert.equal(state.mode, "READY", "the consumed hold never re-triggers");
  }
  // Release, then forward: the chase starts manually.
  step(still());
  step(up());
  assert.equal(state.mode, "LIE_DOWN", "forward drag starts the chase");
  // Release mid-lie-down: the chase keeps running hands-free.
  for (let i = 0; i < 120; i++) step(still());
  assert.equal(state.mode, "CHASE");
});
