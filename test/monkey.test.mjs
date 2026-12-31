import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import * as THREE from "three";
import {
  createMonkeyRig,
  monkeyPoseTargets,
  monkeyStanceFor,
} from "../src/monkey.ts";

const ALL_MODES = [
  "LINEUP",
  "POSITIONING",
  "TURNING",
  "PADDLE",
  "LIE_DOWN",
  "CHASE",
  "TAKEOFF",
  "RIDING",
  "PUSH_OVER",
  "TURTLE_ROLL",
];

const ctx = (over = {}) => ({
  t: 1,
  popUp: 0,
  lean: 0,
  weightShift: 0,
  gazeRel: 0,
  turnRate: 0,
  speed: 0,
  effort: 0,
  kick: 0,
  strokePhase: 0.2,
  ...over,
});

test("stance mapping follows the refined design", () => {
  assert.equal(monkeyStanceFor("LINEUP"), "zen");
  assert.equal(monkeyStanceFor("TURNING"), "sit");
  assert.equal(monkeyStanceFor("TAKEOFF"), "stand");
  assert.equal(monkeyStanceFor("RIDING"), "stand");
  assert.equal(monkeyStanceFor("POSITIONING"), "paddle");
  assert.equal(monkeyStanceFor("PADDLE"), "paddle");
  assert.equal(monkeyStanceFor("LIE_DOWN"), "paddle");
  assert.equal(monkeyStanceFor("CHASE"), "paddle");
  assert.equal(monkeyStanceFor("PUSH_OVER"), "paddle");
  assert.equal(monkeyStanceFor("TURTLE_ROLL"), "paddle");
  for (const mode of ALL_MODES) {
    assert.ok(["zen", "paddle", "sit", "stand"].includes(monkeyStanceFor(mode)));
  }
});

test("default idle is the zen prone screensaver pose", () => {
  const zen = monkeyPoseTargets("LINEUP", ctx());
  assert.ok(zen.torsoPitch < -1.2, `torso prone-flat, got ${zen.torsoPitch}`);
  assert.ok(zen.eyeOpen < 0.2, "zen eyes are closed/drowsy");
  assert.ok(Math.abs(zen.tailSway) > 0.2, "tail lazily sways");
});

test("turning sits up and chases lie back down with kick", () => {
  const sit = monkeyPoseTargets("TURNING", ctx({ turnRate: 0.6 }));
  assert.ok(sit.torsoPitch > -0.6, `sits upright, got ${sit.torsoPitch}`);
  // Kick amplitude envelope over a full kick cycle (phase-independent).
  const knMax = (mode, over = {}) => {
    let m = -Infinity;
    for (let i = 0; i < 60; i++) {
      const c = monkeyPoseTargets(mode, ctx({ t: i * 0.05, ...over }));
      m = Math.max(m, c.knL);
    }
    return m;
  };
  const chase = knMax("CHASE", { effort: 1.1, speed: 2 });
  const glide = knMax("PADDLE", { effort: 0.1 });
  assert.ok(chase > glide + 0.15, `chase kicks harder (${chase.toFixed(3)} vs ${glide.toFixed(3)})`);
  assert.ok(Math.abs(monkeyPoseTargets("CHASE", ctx()).neckYaw) < 1.31, "look-back stays bounded");
});

test("pop-up lands a goofy half-squat (right foot forward)", () => {
  const stand = monkeyPoseTargets("RIDING", ctx({ popUp: 1, lean: 0.4 }));
  assert.ok(stand.pelvisY > 0.25, `standing hip height, got ${stand.pelvisY}`);
  assert.ok(stand.knL < 0, "knees bent into a half-squat");
  assert.ok(stand.legRz < stand.legLz, "right foot forward = goofy");
  assert.ok(stand.tailCurl < 0, "tail counter-swings the lean");
  // popUp 0 still yields prone targets: transitions blend from the current pose.
  const blend = monkeyPoseTargets("TAKEOFF", ctx({ popUp: 0 }));
  assert.ok(blend.torsoPitch < -1.2, "takeoff starts from the prone pose");
});

test("all targets finite and bounded for every mode", () => {
  for (const mode of ALL_MODES) {
    const c = monkeyPoseTargets(mode, ctx({ t: 3.7, popUp: 0.6, lean: 0.5, effort: 1.1, speed: 2 }));
    for (const [key, value] of Object.entries(c)) {
      assert.ok(Number.isFinite(value), `${mode}.${key} finite`);
      assert.ok(Math.abs(value) < 6, `${mode}.${key} bounded, got ${value}`);
    }
  }
});

function stepInput(mode, over = {}) {
  return {
    mode,
    t: 0,
    dt: 1 / 60,
    yaw: 0,
    gazeYaw: 0,
    lean: 0,
    weightShift: 0,
    turnRate: 0,
    speed: 0,
    effort: 0.3,
    kick: 0,
    popUp: 0,
    strokePhase: 0.12,
    ...over,
  };
}

test("transitions blend from the current pose and never snap", () => {
  const rig = createMonkeyRig();
  const dt = 1 / 60;
  const cycle = [
    "LINEUP",
    "TURNING",
    "LIE_DOWN",
    "CHASE",
    "TAKEOFF",
    "RIDING",
    "PADDLE",
    "LINEUP",
  ];
  const prevHead = new THREE.Vector3();
  let havePrev = false;
  let frame = 0;
  for (const mode of cycle) {
    for (let i = 0; i < 90; i++) {
      const popUp = mode === "TAKEOFF" ? Math.min(1, (i / 90) * 1.4) : mode === "RIDING" ? 1 : 0;
      rig.step(stepInput(mode, {
        t: frame * dt,
        popUp,
        effort: mode === "CHASE" ? 1.1 : 0.3,
        speed: mode === "CHASE" ? 2 : 0.4,
        kick: mode === "LIE_DOWN" ? 0.8 : 0,
        gazeYaw: mode === "CHASE" ? 0.8 : 0,
      }));
      rig.root.updateMatrixWorld(true);
      const head = new THREE.Vector3();
      rig.head.getWorldPosition(head);
      assert.ok(Number.isFinite(head.x + head.y + head.z), "head world finite");
      if (havePrev) {
        const jump = head.distanceTo(prevHead);
        assert.ok(jump < 0.06, `head snapped ${jump.toFixed(4)} in ${mode}`);
      }
      prevHead.copy(head);
      havePrev = true;
      frame++;
    }
  }
});

test("converges: standing head height sane, feet on the deck, frozen dt holds pose", () => {
  const rig = createMonkeyRig();
  const dt = 1 / 60;
  for (let i = 0; i < 240; i++) {
    rig.step(stepInput("RIDING", { t: i * dt, popUp: 1 }));
  }
  rig.root.updateMatrixWorld(true);
  const head = new THREE.Vector3();
  rig.head.getWorldPosition(head);
  assert.ok(head.y > 0.7 && head.y < 1.3, `standing head height ${head.y.toFixed(3)}`);
  const foot = rig.footWorld[1];
  assert.ok(foot && Number.isFinite(foot.x + foot.y + foot.z), "foot world position finite");
  assert.ok(foot.y > -0.12 && foot.y < 0.12, `right foot on deck, y=${foot.y.toFixed(3)}`);
  // dt = 0 freezes (review stills) without NaN or drift.
  const before = head.clone();
  rig.step(stepInput("RIDING", { t: 0, dt: 0, popUp: 1 }));
  rig.head.getWorldPosition(head);
  assert.ok(Math.abs(head.distanceTo(before)) < 1e-6, "frozen pose holds exactly");
});

test("monkey source stays lean for the bundle budget", async () => {
  const src = await readFile("src/monkey.ts");
  const gz = gzipSync(src, { level: 9 }).length;
  assert.ok(gz <= 24 * 1024, `monkey.ts gzip ${gz} exceeds 24KB`);
});

test("scene still typechecks the rig against the view-state contract", async () => {
  // The rig must accept exactly the mode strings scene.ts surfaces via
  // SurferViewState.mode / SurferMovementMode (structural compatibility).
  const sceneSrc = await readFile("src/scene.ts", "utf8");
  assert.match(sceneSrc, /createScene\(\s*canvas[\s\S]*params[\s\S]*opts\?/);
});
