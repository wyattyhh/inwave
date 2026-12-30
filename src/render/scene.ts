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
    vec3 cell = floor(vDir * 220.0);
    float star = step(0.997, hash(cell));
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
  float faceShade = clamp(vSample.w * (0.35 + vSample.y), 0.0, 1.0);
  col = mix(col, uFaceDark, faceShade * 0.75);
  // Subsurface rim near the crest lip.
  float rim = pow(clamp(vSample.x, 0.0, 1.4) / 1.4, 2.0) * vSample.w;
  col += uSeaShallow * rim * 0.35;

  // Foam lace: noise-broken whitewater behind the peel front.
  float lace = noise(vWorld.xz * 1.7 + vec2(uTime * 0.35, -uTime * 0.8));
  float foamMask = smoothstep(0.25, 0.75, vSample.z * (0.65 + 0.6 * lace));
  col = mix(col, uFoam, foamMask);
  // Lip outline where foam begins.
  float lip = smoothstep(0.06, 0.0, abs(vSample.z - 0.32)) * step(0.05, vSample.z);
  col = mix(col, uFoam, lip * 0.8);

  // Glitter: hashed facets, thresholded, distance-faded, suppressed on
  // the dark face band ahead of the crest (reading cue 5).
  vec3 sunDir = normalize(vec3(-0.28, max(uSunElevation, 0.06), -0.95));
  vec3 facet = normalize(normal + vec3(hash(floor(vWorld.xz * 26.0)) - 0.5, 0.0,
                                       hash(floor(vWorld.xz * 26.0) + 31.0) - 0.5) * 0.9);
  float spec = pow(max(dot(reflect(-sunDir, facet), viewDir), 0.0), 60.0);
  float sparkle = smoothstep(0.55, 0.95, spec) * uGlitterStrength;
  sparkle *= exp(-dist * 0.006);
  sparkle *= 1.0 - faceShade * 0.85;
  sparkle *= 1.0 - foamMask;
  col += uGlitter * sparkle * 0.9;

  // Horizon fog into the sky colour.
  float fog = 1.0 - exp(-0.000045 * dist * dist);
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
  camera.position.set(0, 1.15, 0);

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


  // Board and hands as Three.js meshes (owner decision 2026-12-30:
  // the whole game renders in Three.js, no 2D overlay).
  scene.add(camera);
  const boardGroup = new THREE.Group();
  const inkMat = new THREE.LineBasicMaterial({ color: 0x062a3a, transparent: true, opacity: 0.85 });
  const boardMat = new THREE.MeshBasicMaterial({ color: 0xf2ede2 });
  const stripeMat = new THREE.MeshBasicMaterial({ color: 0x0e7a8a });
  const skinMat = new THREE.MeshBasicMaterial({ color: 0xc98d64, side: THREE.DoubleSide });

  const boardShape = new THREE.Shape();
  boardShape.moveTo(0, 1.45);
  boardShape.quadraticCurveTo(0.2, 0.95, 0.31, 0.25);
  boardShape.quadraticCurveTo(0.35, -0.4, 0.32, -1.05);
  boardShape.lineTo(-0.32, -1.05);
  boardShape.quadraticCurveTo(-0.35, -0.4, -0.31, 0.25);
  boardShape.quadraticCurveTo(-0.2, 0.95, 0, 1.45);
  const boardGeo = new THREE.ShapeGeometry(boardShape, 24);
  boardGeo.rotateX(-Math.PI / 2);
  const board = new THREE.Mesh(boardGeo, boardMat);
  boardGroup.add(board);
  const outlinePts = boardShape.getPoints(48).map((pt) => new THREE.Vector3(pt.x, 0.004, -pt.y));
  boardGroup.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(outlinePts), inkMat));
  const stripeShape = new THREE.Shape();
  stripeShape.moveTo(-0.028, 1.32);
  stripeShape.lineTo(0.028, 1.32);
  stripeShape.lineTo(0.028, -1.05);
  stripeShape.lineTo(-0.028, -1.05);
  stripeShape.closePath();
  const stripeGeo = new THREE.ShapeGeometry(stripeShape);
  stripeGeo.rotateX(-Math.PI / 2);
  const stripe = new THREE.Mesh(stripeGeo, stripeMat);
  stripe.position.y = 0.003;
  boardGroup.add(stripe);

  function handMesh(flip: number): THREE.Mesh {
    const s = new THREE.Shape();
    s.moveTo(-0.09, -0.14);
    s.quadraticCurveTo(-0.11, 0.03, -0.065, 0.12);
    s.quadraticCurveTo(-0.045, 0.19, -0.015, 0.14);
    s.quadraticCurveTo(0, 0.21, 0.03, 0.145);
    s.quadraticCurveTo(0.05, 0.2, 0.07, 0.13);
    s.quadraticCurveTo(0.11, 0.16, 0.11, 0.05);
    s.quadraticCurveTo(0.13, -0.05, 0.09, -0.14);
    s.closePath();
    const geo = new THREE.ShapeGeometry(s, 12);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, skinMat);
    mesh.scale.x = flip;
    return mesh;
  }
  const handL = handMesh(1);
  const handR = handMesh(-1);
  handL.position.set(-0.37, 0.02, -0.28);
  handR.position.set(0.37, 0.02, -0.28);
  boardGroup.add(handL, handR);
  boardGroup.position.set(0, -0.44, -0.62);
  boardGroup.rotation.x = 0.1;
  camera.add(boardGroup);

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

    // Prone camera: bob with the sea, gentle sway, look out to sea.
    const bob = seaHeight(0, 0, t, p.seaHeave) + field.sample(0, 0, t).height * 0.55 * waveFade;
    camera.position.y = 1.15 + bob;
    camera.position.x = Math.sin(t * 0.11) * 0.35;
    camera.lookAt(camera.position.x * 0.6, 1.0 + bob * 0.7, -60);
    camera.rotation.z += Math.sin(t * 0.23) * 0.012;
    (waveUniforms.uCameraPos!.value as THREE.Vector3).copy(camera.position);

    // Board/hands: bob, roll, idle paddle sway; relit by time of day.
    const ambient = 0.38 + 0.62 * Math.max(0, palette.sunElevation);
    boardMat.color.setRGB(0.95 * ambient, 0.93 * ambient, 0.89 * ambient, THREE.SRGBColorSpace);
    skinMat.color.setRGB(0.79 * ambient, 0.55 * ambient, 0.39 * ambient, THREE.SRGBColorSpace);
    stripeMat.color.setRGB(0.05 * ambient + 0.02, 0.48 * ambient, 0.54 * ambient, THREE.SRGBColorSpace);
    boardGroup.position.y = -0.44 + bob * 0.12;
    boardGroup.rotation.z = Math.sin(t * 0.23) * 0.03;
    boardGroup.rotation.x = 0.1 + Math.sin(t * 0.31) * 0.02;
    const paddle = Math.sin(t * 1.1);
    handL.position.z = -0.28 + paddle * 0.07;
    handL.position.y = 0.02 + Math.max(0, paddle) * 0.03;
    handR.position.z = -0.28 - paddle * 0.07;
    handR.position.y = 0.02 + Math.max(0, -paddle) * 0.03;

    renderer.render(scene, camera);
  }

  return {
    update,
    resize,
    bobAt: (t, p) => seaHeight(0, 0, t, p.seaHeave),
  };
}
