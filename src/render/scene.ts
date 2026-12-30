// Three.js scene: sky dome, sea mesh with analytic waves, glitter.
// Flat colour blocks + outline accents; custom shaders throughout.
// Visual techniques adapted from the Kimi K3.2 Flash design brief
// (quantised bands, threshold glitter, subsurface rim, horizon fog,
// dithering) — see docs/agent-scorecard.md.

import * as THREE from "three";
import type { Params } from "../params.ts";
import { seaHeight, gerstnerGlsl } from "../sea.ts";
import type { Palette, Rgb } from "../time-color.ts";
import type { Wave, WaveField } from "../wave-field.ts";
import { MAX_WAVES, waveFieldGlsl } from "./wave-glsl.ts";
import { BOARD_DIMS, initialBoardState, stepBoard, type BoardState } from "../board-physics.ts";

function color(rgb: Rgb): THREE.Color {
  return new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2], THREE.SRGBColorSpace);
}

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_Position.z = gl_Position.w; // pin to far plane
}
`;

const SKY_FRAG = /* glsl */ `
precision highp float;
varying vec3 vDir;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform vec3 uGlitter;
uniform float uStarAlpha;
uniform float uSunElevation;
uniform float uTime;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.17, 0.13));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  float h = clamp(vDir.y, -0.08, 1.0);
  float grad = pow(1.0 - max(h, 0.0), 2.4);
  vec3 col = mix(uSkyTop, uSkyHorizon, grad);
  // Warm glow toward the sun azimuth (west, -x) near the horizon.
  vec3 sunDir = normalize(vec3(-0.28, max(uSunElevation, -0.12), -0.95));
  float glow = pow(max(dot(normalize(vec3(vDir.x, 0.0, vDir.z)), normalize(vec3(sunDir.x, 0.0, sunDir.z))), 0.0), 3.0);
  float sunBand = exp(-abs(vDir.y - max(uSunElevation, 0.0) * 0.35) * 6.0);
  col += uGlitter * glow * sunBand * 0.35 * smoothstep(-0.25, 0.15, uSunElevation);
  // Stars: hashed cells on the dome, only above the horizon.
  if (uStarAlpha > 0.01 && vDir.y > 0.02) {
    vec3 cell = floor(vDir * 420.0);
    float star = step(0.9985, hash(cell));
    float twinkle = 0.75 + 0.25 * sin(uTime * 2.0 + hash(cell + 7.0) * 40.0);
    col += vec3(0.9, 0.95, 1.0) * star * twinkle * uStarAlpha * smoothstep(0.02, 0.25, vDir.y);
  }
  // Bayer-ish dither against gradient banding.
  float dither = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  gl_FragColor = vec4(col + dither, 1.0);
  #include <colorspace_fragment>
}
`;

function seaVertexShader(): string {
  return /* glsl */ `
uniform float uTime;
uniform float uHeave;
varying vec3 vWorld;
varying vec4 vSample; // height, steepness, foam, face
${gerstnerGlsl()}
${waveFieldGlsl()}
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vec2 p = world.xz;
  vec4 s = sampleFieldGlsl(p, uTime);
  float y = seaHeightGlsl(p, uTime) * uHeave * 1.5 + s.x * 1.7;
  world.y += y;
  vWorld = world.xyz;
  vSample = s;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;
}

const SEA_FRAG = /* glsl */ `
precision highp float;
varying vec3 vWorld;
varying vec4 vSample;
uniform vec3 uSeaDeep;
uniform vec3 uSeaShallow;
uniform vec3 uFaceDark;
uniform vec3 uFoam;
uniform vec3 uGlitter;
uniform vec3 uSkyHorizon;
uniform vec3 uCameraPos;
uniform float uTime;
uniform float uGlitterStrength;
uniform float uSunElevation;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}
float noise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

void main() {
  vec3 dx = dFdx(vWorld);
  vec3 dy = dFdy(vWorld);
  vec3 normal = normalize(cross(dx, dy));
  if (normal.y < 0.0) normal = -normal;
  vec3 viewDir = normalize(uCameraPos - vWorld);
  float dist = length(uCameraPos - vWorld);

  // Base colour: depth band toward shore + height lift, quantised into
  // intentional flat bands.
  float depthBand = smoothstep(-160.0, 60.0, vWorld.z);
  float lift = clamp(vSample.x * 0.8, 0.0, 1.0);
  float band = floor((depthBand * 0.6 + lift * 0.7) * 4.0) / 4.0;
  vec3 col = mix(uSeaDeep, uSeaShallow, clamp(band, 0.0, 1.0));

  // Unbroken face darkens with steepness (reading cue 3).
  float faceShade = clamp(vSample.w * (0.55 + vSample.y * 1.4), 0.0, 1.0);
  col = mix(col, uFaceDark, faceShade * 0.88);
  // Subsurface rim near the crest lip.
  float rim = pow(clamp(vSample.x, 0.0, 1.4) / 1.4, 2.0) * vSample.w;
  col += uSeaShallow * rim * 0.35;

  // Foam lace: noise-broken whitewater behind the peel front.
  float lace = noise(vWorld.xz * 1.7 + vec2(uTime * 0.35, -uTime * 0.8));
  float foamMask = smoothstep(0.38, 0.85, vSample.z * (0.6 + 0.55 * lace));
  col = mix(col, uFoam, foamMask);
  // Lip outline where foam begins.
  float lip = smoothstep(0.06, 0.0, abs(vSample.z - 0.32)) * step(0.05, vSample.z);
  col = mix(col, uFoam, lip * 0.8);

  float crestLine = smoothstep(0.55, 0.95, vSample.y) * vSample.w * (1.0 - foamMask);
  col = mix(col, uFoam, crestLine * 0.55);

  // Glitter: hashed facets, thresholded, distance-faded, suppressed on
  // the dark face band ahead of the crest (reading cue 5).
  vec3 sunDir = normalize(vec3(-0.28, max(uSunElevation, 0.06), -0.95));
  vec3 facet = normalize(normal + vec3(hash(floor(vWorld.xz * 64.0)) - 0.5, 0.0,
                                       hash(floor(vWorld.xz * 64.0) + 31.0) - 0.5) * 0.9);
  float spec = pow(max(dot(reflect(-sunDir, facet), viewDir), 0.0), 60.0);
  float sparkle = smoothstep(0.72, 0.98, spec) * uGlitterStrength;
  sparkle *= exp(-dist * 0.006);
  sparkle *= 1.0 - faceShade * 0.85;
  sparkle *= 1.0 - foamMask;
  col += uGlitter * sparkle * 0.9;

  // Horizon fog into the sky colour.
  float fog = 1.0 - exp(-0.000028 * dist * dist);
  col = mix(col, uSkyHorizon, clamp(fog, 0.0, 1.0));

  float dither = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  gl_FragColor = vec4(col + dither, 1.0);
  #include <colorspace_fragment>
}
`;

export interface SceneHandle {
  update(t: number, palette: Palette, field: WaveField, params: Params, waveFade: number): void;
  resize(): void;
  /** Camera bob height at the lineup, for foreground sync. */
  bobAt(t: number, params: Params): number;
}

export function createScene(canvas: HTMLCanvasElement, params: Params): SceneHandle {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(72, 1, 0.1, 900);
  camera.position.set(0, 0.62, 0.55);

  const skyUniforms = {
    uSkyTop: { value: new THREE.Color() },
    uSkyHorizon: { value: new THREE.Color() },
    uGlitter: { value: new THREE.Color() },
    uStarAlpha: { value: 0 },
    uSunElevation: { value: 1 },
    uTime: { value: 0 },
  };
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(700, 32, 16),
    new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      uniforms: skyUniforms,
      side: THREE.BackSide,
      depthWrite: false,
    }),
  );
  scene.add(sky);

  const waveUniforms: Record<string, THREE.IUniform> = {
    uTime: { value: 0 },
    uHeave: { value: params.seaHeave },
    uWaves: { value: Array.from({ length: MAX_WAVES }, () => new THREE.Vector4()) },
    uWavePeak: { value: Array.from({ length: MAX_WAVES }, () => new THREE.Vector2()) },
    uWaveCount: { value: 0 },
    uPeelDir: { value: params.peelDir },
    uWaveFade: { value: 0 },
    uSeaDeep: { value: new THREE.Color() },
    uSeaShallow: { value: new THREE.Color() },
    uFaceDark: { value: new THREE.Color() },
    uFoam: { value: new THREE.Color() },
    uGlitter: { value: new THREE.Color() },
    uSkyHorizon: { value: new THREE.Color() },
    uCameraPos: { value: new THREE.Vector3() },
    uGlitterStrength: { value: params.glitterStrength },
    uSunElevation: { value: 1 },
  };
  const seaGeo = new THREE.PlaneGeometry(520, 520, 190, 190);
  seaGeo.rotateX(-Math.PI / 2);
  const sea = new THREE.Mesh(
    seaGeo,
    new THREE.ShaderMaterial({
      vertexShader: seaVertexShader(),
      fragmentShader: SEA_FRAG,
      uniforms: waveUniforms,
    }),
  );
  sea.position.z = -110;
  scene.add(sea);


  // Board and arms: real objects in the world. The board floats on
  // sampled buoyancy physics; arms are articulated two-bone limbs
  // with hands that grip the rails and paddle. Lit by sun + sky.
  const sunLight = new THREE.DirectionalLight(0xffffff, 2.2);
  const skyLight = new THREE.HemisphereLight(0xbfe3ec, 0x0a4a63, 0.9);
  scene.add(sunLight, skyLight);

  const surfer = new THREE.Group(); // board + body frame at the lineup
  scene.add(surfer);
  let boardState: BoardState = initialBoardState();
  let lastT = 0;

  // Deck texture: off-white, teal centre stripe, wax speckle.
  const deckCanvas = document.createElement("canvas");
  deckCanvas.width = 256; deckCanvas.height = 1024;
  const dctx = deckCanvas.getContext("2d")!;
  dctx.fillStyle = "#f2ede2"; dctx.fillRect(0, 0, 256, 1024);
  dctx.fillStyle = "#0e7a8a"; dctx.fillRect(118, 0, 20, 1024);
  dctx.fillStyle = "rgba(6,42,58,0.10)";
  for (let i = 0; i < 2600; i++) {
    dctx.fillRect(Math.random() * 256, Math.random() * 1024, 2, 2);
  }
  const deckTex = new THREE.CanvasTexture(deckCanvas);
  deckTex.colorSpace = THREE.SRGBColorSpace;
  deckTex.anisotropy = 4;

  const boardShape = new THREE.Shape();
  const L = BOARD_DIMS.length / 2;
  const W = BOARD_DIMS.width / 2;
  boardShape.moveTo(0, L);
  boardShape.quadraticCurveTo(W * 0.88, L * 0.66, W, L * 0.1);
  boardShape.quadraticCurveTo(W * 1.04, -L * 0.45, W * 0.92, -L);
  boardShape.lineTo(-W * 0.92, -L);
  boardShape.quadraticCurveTo(-W * 1.04, -L * 0.45, -W, L * 0.1);
  boardShape.quadraticCurveTo(-W * 0.88, L * 0.66, 0, L);
  const boardGeo = new THREE.ExtrudeGeometry(boardShape, {
    depth: 0.055, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.018, bevelSegments: 3, curveSegments: 36,
  });
  boardGeo.rotateX(Math.PI / 2); // shape +y (nose) -> -z, extrusion down
  // UVs from plan position so the deck texture maps along the board.
  const pos = boardGeo.attributes.position!;
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uvs[i * 2] = pos.getX(i) / BOARD_DIMS.width + 0.5;
    uvs[i * 2 + 1] = -pos.getZ(i) / BOARD_DIMS.length + 0.5;
  }
  boardGeo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  const boardMat = new THREE.MeshStandardMaterial({ map: deckTex, roughness: 0.55, metalness: 0 });
  const board = new THREE.Mesh(boardGeo, boardMat);
  surfer.add(board);

  // Arms: upper arm + forearm capsules, hand = palm + curled fingers.
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xb97a52, roughness: 0.65 });
  function limbSegment(radius: number): THREE.Mesh {
    const geo = new THREE.CapsuleGeometry(radius, 1, 6, 12);
    geo.translate(0, 0.5, 0); // origin at joint, extends +y
    return new THREE.Mesh(geo, skinMat);
  }
  function makeHand(side: number): THREE.Group {
    const hand = new THREE.Group();
    const palm = new THREE.Mesh(new THREE.SphereGeometry(0.045, 16, 12), skinMat);
    palm.scale.set(0.85, 0.38, 1.25);
    hand.add(palm);
    for (let f = 0; f < 4; f++) {
      const finger = new THREE.Mesh(new THREE.CapsuleGeometry(0.0095, 0.045, 4, 8), skinMat);
      finger.position.set(side * (f - 1.5) * 0.02, -0.012, -0.062);
      finger.rotation.x = 1.15; // curled over the rail
      hand.add(finger);
    }
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.0105, 0.04, 4, 8), skinMat);
    thumb.position.set(-side * 0.042, -0.004, -0.03);
    thumb.rotation.set(0.7, 0, side * 0.8);
    hand.add(thumb);
    return hand;
  }
  interface Arm { upper: THREE.Mesh; fore: THREE.Mesh; hand: THREE.Group; side: number }
  const arms: Arm[] = [-1, 1].map((side) => {
    const upper = limbSegment(0.052);
    const fore = limbSegment(0.042);
    const hand = makeHand(side);
    surfer.add(upper, fore, hand);
    return { upper, fore, hand, side };
  });
  const _a = new THREE.Vector3(); const _b = new THREE.Vector3(); const _c = new THREE.Vector3();
  const _up = new THREE.Vector3(0, 1, 0); const _q = new THREE.Quaternion();
  function placeSegment(mesh: THREE.Mesh, from: THREE.Vector3, to: THREE.Vector3): void {
    mesh.position.copy(from);
    _c.subVectors(to, from);
    const len = Math.max(_c.length(), 0.001);
    mesh.scale.set(1, len, 1);
    _q.setFromUnitVectors(_up, _c.normalize());
    mesh.quaternion.copy(_q);
  }
  // Two-bone IK: shoulder -> elbow (pole out and down) -> hand target.
  function poseArm(arm: Arm, shoulder: THREE.Vector3, target: THREE.Vector3): void {
    const upperLen = 0.3; const foreLen = 0.42;
    _a.subVectors(target, shoulder);
    const dist = Math.min(_a.length(), upperLen + foreLen - 0.01);
    _a.normalize();
    const cosElbow = (upperLen * upperLen + dist * dist - foreLen * foreLen) / (2 * upperLen * dist);
    const elbowDist = upperLen * cosElbow;
    const elbowLift = Math.sqrt(Math.max(upperLen * upperLen - elbowDist * elbowDist, 0));
    _b.set(arm.side * 0.85, -0.55, 0.25).normalize(); // pole: out, down, slightly back
    const elbow = shoulder.clone().addScaledVector(_a, elbowDist).addScaledVector(_b, elbowLift);
    placeSegment(arm.upper, shoulder, elbow);
    placeSegment(arm.fore, elbow, target);
    arm.hand.position.copy(target);
    arm.hand.rotation.set(0.25, arm.side * 0.25, arm.side * 0.35);
  }

  function resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, params.dprCap));
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener("resize", resize);

  function update(t: number, palette: Palette, field: WaveField, p: Params, waveFade: number): void {
    // Palette
    skyUniforms.uSkyTop.value.copy(color(palette.skyTop));
    skyUniforms.uSkyHorizon.value.copy(color(palette.skyHorizon));
    skyUniforms.uGlitter.value.copy(color(palette.glitter));
    skyUniforms.uStarAlpha.value = palette.starAlpha;
    skyUniforms.uSunElevation.value = palette.sunElevation;
    skyUniforms.uTime.value = t;
    (waveUniforms.uSeaDeep!.value as THREE.Color).copy(color(palette.seaDeep));
    (waveUniforms.uSeaShallow!.value as THREE.Color).copy(color(palette.seaShallow));
    (waveUniforms.uFaceDark!.value as THREE.Color).copy(color(palette.faceDark));
    (waveUniforms.uFoam!.value as THREE.Color).copy(color(palette.foam));
    (waveUniforms.uGlitter!.value as THREE.Color).copy(color(palette.glitter));
    (waveUniforms.uSkyHorizon!.value as THREE.Color).copy(color(palette.skyHorizon));
    waveUniforms.uSunElevation!.value = palette.sunElevation;
    waveUniforms.uTime!.value = t;
    waveUniforms.uHeave!.value = p.seaHeave;
    waveUniforms.uGlitterStrength!.value = p.glitterStrength;
    waveUniforms.uPeelDir!.value = p.peelDir;
    waveUniforms.uWaveFade!.value = waveFade;

    // Nearest waves into the shader array.
    const waves = field
      .wavesAt(t)
      .filter((w: Wave) => Math.abs(t - w.arrival) < w.period * 2.4)
      .slice(0, MAX_WAVES);
    const uWaves = waveUniforms.uWaves!.value as THREE.Vector4[];
    const uPeak = waveUniforms.uWavePeak!.value as THREE.Vector2[];
    waves.forEach((w, i) => {
      uWaves[i]?.set(w.arrival, w.height, w.period, w.peelAngle);
      uPeak[i]?.set(w.peakX, 0);
    });
    waveUniforms.uWaveCount!.value = waves.length;

    // Board buoyancy: sample sea + analytic waves at the board.
    const dt = Math.min(Math.max(t - lastT, 0), 0.05);
    lastT = t;
    const heightAt = (x: number, z: number) =>
      seaHeight(x, z, t, p.seaHeave) * 1.5 + field.sample(x, z, t).height * 1.7 * waveFade;
    if (dt > 0) boardState = stepBoard(boardState, heightAt, dt);
    surfer.position.y = boardState.heave;
    surfer.rotation.set(-boardState.pitch, 0, boardState.roll);

    // Prone eye: above the tail half, following the board with lag.
    const eyeY = boardState.heave + 0.58;
    camera.position.set(Math.sin(t * 0.11) * 0.06, eyeY, 0.62);
    camera.lookAt(0, boardState.heave + 0.28, -40);
    camera.rotation.z += boardState.roll * 0.55;
    (waveUniforms.uCameraPos!.value as THREE.Vector3).copy(camera.position);

    // Sun/sky lighting for board and arms, from the palette.
    const elev = palette.sunElevation;
    sunLight.position.set(-28, Math.max(elev, 0.04) * 60 + 4, -80);
    sunLight.intensity = 0.25 + 2.1 * Math.max(0, elev);
    sunLight.color.copy(color(palette.glitter));
    skyLight.intensity = 0.32 + 0.75 * Math.max(0, elev);
    skyLight.color.copy(color(palette.skyHorizon));
    skyLight.groundColor.copy(color(palette.seaDeep));

    // Arms: shoulders beside the chest, hands grip rails / paddle.
    for (const arm of arms) {
      const shoulder = new THREE.Vector3(arm.side * 0.21, 0.34, 0.52);
      const phase = t * 1.05 + (arm.side > 0 ? Math.PI : 0);
      const stroke = Math.sin(phase);
      const reach = Math.cos(phase);
      // Hand path: forward reach in the air, pull back through water,
      // resting near the rail between strokes. Idle = gentle.
      const target = new THREE.Vector3(
        arm.side * (0.34 + Math.max(0, reach) * 0.05),
        0.1 + Math.max(0, reach) * 0.13 - Math.max(0, -reach) * 0.05,
        0.18 - stroke * 0.34,
      );
      poseArm(arm, shoulder, target);
    }

    renderer.render(scene, camera);
  }

  return {
    update,
    resize,
    bobAt: (t, p) => seaHeight(0, 0, t, p.seaHeave),
  };
}
