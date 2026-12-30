
import * as THREE from "three";
import {
  seaHeight,
  stepBoard,
  initialBoardState,
  type BoardState,
  type Params,
  type Palette,
  type WaveField,
} from "./wave.ts";

const MAX_WAVES = 16;
const UP = new THREE.Vector3(0, 1, 0);
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Vector3();

const seaVertex = /* glsl */ `
uniform float uTime;
uniform float uWaveFade;
uniform int uWaveCount;
uniform vec4 uWaves[${MAX_WAVES}];
uniform vec4 uWaveMeta[${MAX_WAVES}];
uniform float uHeave;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vFoam;
varying float vFace;
varying float vCrest;
varying float vHeight;
varying float vViewDist;

float waveSpeed(float period) {
  return clamp(0.45 * period, 3.5, 6.5);
}

float analyticHeight(vec2 p, out float face, out float foam, out float crest) {
  float h = 0.0;
  face = 0.0;
  foam = 0.0;
  crest = 0.0;
  for (int i = 0; i < ${MAX_WAVES}; i++) {
    if (i >= uWaveCount) break;
    vec4 w = uWaves[i];
    vec4 m = uWaveMeta[i];
    float speed = waveSpeed(w.z);
    float zc = (uTime - w.x) * speed;
    float wavelength = speed * w.z;
    float dz = p.y - zc;
    float env = exp(-pow(dz / max(wavelength * 0.29, 3.0), 2.0));
    float peel = sin(radians(max(w.w, 12.0)));
    float age = uTime - (w.x - 7.0);
    float frontX = m.x + m.z * max(age, 0.0) * (speed / peel);
    float behind = (frontX - p.x) * m.z;
    float broken = smoothstep(-2.0, 5.0, behind) * step(0.0, age);
    float endFade = smoothstep(48.0, 12.0, abs(p.x - m.x));
    float localBreak = broken * endFade;
    float shoulder = smoothstep(85.0, 18.0, abs(p.x - m.x));
    float breaking = smoothstep(-22.0, -8.0, uTime - w.x + 7.0);
    float heightScale = mix(1.45, 2.25, localBreak) * breaking + (1.0 - breaking) * 1.05;
    float phase = dz / max(wavelength, 1.0) * 6.2831853;
    float prof = cos(phase) * 0.78 + cos(phase * 2.0 - 0.9) * 0.3 - sin(phase) * 0.24;
    float wh = w.y * heightScale * env * shoulder * prof;
    h += wh;

    float faceBand = exp(-pow((dz - w.y * 0.42) / max(w.y * 1.9 + 1.2, 1.4), 2.0));
    float localFace = faceBand * shoulder * (1.0 - localBreak * 0.42) * breaking * env;
    face = max(face, clamp(localFace * 1.65, 0.0, 1.0));

    float laceZone = smoothstep(-1.0, 5.0, behind) * exp(-max(behind, 0.0) / 68.0);
    float crestBand = exp(-pow(dz / max(w.y * 0.85 + 1.0, 1.2), 2.0));
    float f = (laceZone * 1.15 + crestBand * 1.25) * localBreak * endFade * env * breaking;
    foam = max(foam, clamp(f, 0.0, 1.0));
    crest = max(crest, exp(-pow(dz / 0.62, 2.0)) * env * shoulder * breaking * 1.35);
  }
  return h;
}

float baseHeight(vec2 p, float t) {
  float h = sin(p.x * 0.11 + p.y * 0.16 + t * 0.62) * 0.34;
  h += sin(p.x * -0.17 + p.y * 0.095 + t * 0.47) * 0.24;
  h += sin(p.x * 0.31 + p.y * -0.26 + t * 0.95) * 0.12;
  h += sin(p.x * 0.065 + p.y * 0.37 - t * 0.38) * 0.1;
  h += sin(p.x * -0.48 + p.y * -0.41 + t * 1.31) * 0.055;
  h += sin(p.x * 0.62 + p.y * 0.53 + t * 1.57) * 0.035;
  return h * uHeave;
}

float totalHeight(vec2 p, out float face, out float foam, out float crest) {
  float wh = analyticHeight(p, face, foam, crest) * uWaveFade;
  face *= uWaveFade;
  foam *= uWaveFade;
  crest *= uWaveFade;
  return baseHeight(p, uTime) + wh;
}

void main() {
  vec4 worldBase = modelMatrix * vec4(position, 1.0);
  float face = 0.0;
  float foam = 0.0;
  float crest = 0.0;
  float h = totalHeight(worldBase.xz, face, foam, crest);
  float ef = 0.0;
  float efoam = 0.0;
  float ecrest = 0.0;
  float eps = 0.32;
  float hx = totalHeight(worldBase.xz + vec2(eps, 0.0), ef, efoam, ecrest) - h;
  float hz = totalHeight(worldBase.xz + vec2(0.0, eps), ef, efoam, ecrest) - h;
  vec3 n = normalize(vec3(-hx / eps, 1.0, -hz / eps));
  worldBase.y += h;
  vWorld = worldBase.xyz;
  vNormalW = n;
  vFoam = foam;
  vFace = face;
  vCrest = crest;
  vHeight = h;
  vec4 mv = viewMatrix * worldBase;
  vViewDist = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

const seaFragment = /* glsl */ `
uniform vec3 uSeaDeep;
uniform vec3 uSeaShallow;
uniform vec3 uFaceDark;
uniform vec3 uFoam;
uniform vec3 uGlitter;
uniform vec3 uSkyHorizon;
uniform vec3 uSunDir;
uniform float uTime;
uniform float uGlitterStrength;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vFoam;
varying float vFace;
varying float vCrest;
varying float vHeight;
varying float vViewDist;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0)), f.x), f.y);
}

void main() {
  vec3 n = normalize(vNormalW);
  vec3 viewDir = normalize(cameraPosition - vWorld);
  vec2 chopUv = vWorld.xz * vec2(1.35, 2.15) + vec2(uTime * 1.15, -uTime * 1.65);
  vec2 chopUv2 = vWorld.xz * vec2(4.7, 6.3) + vec2(-uTime * 2.1, uTime * 2.6);
  float chopX = noise2(chopUv) - noise2(chopUv + vec2(0.16, 0.0));
  float chopZ = noise2(chopUv) - noise2(chopUv + vec2(0.0, 0.16));
  float chopX2 = noise2(chopUv2) - noise2(chopUv2 + vec2(0.09, 0.0));
  float chopZ2 = noise2(chopUv2) - noise2(chopUv2 + vec2(0.0, 0.09));
  float chopFade = 1.0 - smoothstep(60.0, 240.0, vViewDist);
  n = normalize(n + vec3(chopX * 3.1 + chopX2 * 2.2, 0.0, chopZ * 3.1 + chopZ2 * 2.2) * 1.75 * chopFade);
  float shallow = smoothstep(-0.3, 1.6, vHeight);
  vec3 deepTone = uSeaDeep * vec3(0.78, 0.94, 1.0);
  vec3 shallowTone = mix(uSeaShallow, uSeaDeep, 0.3) * 0.9;
  vec3 col = mix(deepTone, shallowTone, shallow * 0.38);
  float troughDepth = 1.0 - smoothstep(-1.1, 0.3, vHeight);
  col = mix(col, deepTone, troughDepth * 0.38);

  float band = floor((vHeight + 1.5) * 5.0) / 5.0;
  col = mix(col, shallowTone, clamp(band * 0.07, 0.0, 0.08));
  float steepFace = clamp(vFace * 3.4 + max(0.0, -n.z) * 0.85, 0.0, 1.0);
  col = mix(col, uFaceDark * vec3(0.42, 0.72, 0.86), smoothstep(0.05, 0.46, steepFace) * 0.98);
  float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 5.0);
  float grazingReflection = min(fresnel, 0.42) * (0.22 + 0.2 * smoothstep(65.0, 260.0, vViewDist));
  vec3 reflectionSky = min(uSkyHorizon * vec3(0.36, 0.52, 0.62), vec3(0.42, 0.56, 0.62));
  col = mix(col, reflectionSky, clamp(grazingReflection * (1.0 - steepFace * 0.75), 0.0, 0.12));

  float laceNoise = noise2(vWorld.xz * vec2(0.85, 1.7) + vec2(uTime * 0.22, -uTime * 0.5));
  float fineNoise = noise2(vWorld.xz * 4.2 - vec2(uTime * 0.7, uTime * 1.1));
  float lace = smoothstep(0.3, 0.5, vFoam * (0.82 + laceNoise * 0.9) + fineNoise * 0.2 * vFoam);
  float solidFoam = smoothstep(0.58, 0.72, vFoam);
  col = mix(col, uFoam, clamp(lace * 0.9 + solidFoam * 0.95, 0.0, 1.0));

  float crestLine = smoothstep(0.42, 0.78, vCrest) * (0.78 + 0.22 * fineNoise);
  col = mix(col, uFoam, clamp(crestLine * 1.15, 0.0, 1.0));

  vec3 halfVec = normalize(uSunDir + viewDir);
  float ndh = max(dot(n, halfVec), 0.0);
  float spec = pow(ndh, 48.0);
  float tightSpec = pow(ndh, 150.0);
  float sheen = pow(ndh, 12.0);
  float glitterNoise = noise2(vWorld.xz * vec2(8.0, 15.0) + vec2(uTime * 2.1, -uTime * 2.7));
  float glitterFine = noise2(vWorld.xz * vec2(19.0, 27.0) - vec2(uTime * 2.8, uTime * 1.9));
  float glitterPatch = noise2(vWorld.xz * vec2(0.7, 1.35) + vec2(uTime * 0.35, -uTime * 0.5));
  float sparkle = pow(ndh, 90.0) * smoothstep(0.48, 0.78, glitterNoise) * 2.4;
  float glitter = smoothstep(0.08, 0.52, spec * (0.85 + glitterNoise * 1.3) + tightSpec * 0.85 + sparkle);
  glitter *= (0.5 + 0.5 * smoothstep(0.2, 0.68, glitterPatch)) * (0.55 + 0.45 * glitterFine);
  float nearFade = smoothstep(8.0, 24.0, vViewDist);
  float sparkleMask = smoothstep(0.72, 0.94, glitterNoise) * smoothstep(0.68, 0.96, glitterFine);
  float glint = (pow(ndh, 90.0) * 1.2 * smoothstep(0.58, 0.85, glitterNoise) + pow(ndh, 1400.0) * 40.0 * sparkleMask) * nearFade * uGlitterStrength;
  float sheenCap = min(sheen * 0.025 * uGlitterStrength * nearFade, 0.035);
  col = mix(col, min(uGlitter, vec3(1.0, 0.88, 0.72)), clamp(sheenCap + glint, 0.0, 0.28) * (1.0 - clamp(vFace * 1.4 + vFoam, 0.0, 0.9)));

  float fog = smoothstep(165.0, 460.0, vViewDist) * 0.42;
  vec3 fogTone = mix(uSkyHorizon, vec3(0.2, 0.36, 0.4), 0.48) * vec3(0.62, 0.68, 0.72);
  col = mix(col, min(fogTone, vec3(0.52, 0.58, 0.6)), fog);
  col = min(col, mix(uSeaShallow, vec3(0.92, 0.88, 0.82), 0.65));
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`;

const skyVertex = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;
}
`;

const skyFragment = /* glsl */ `
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform vec3 uGlitter;
uniform vec3 uSunDir;
uniform float uSunElevation;
uniform float uStarAlpha;
uniform float uTime;
varying vec3 vDir;

float starHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

void main() {
  vec3 d = normalize(vDir);
  float h = clamp(d.y, 0.0, 1.0);
  float gradient = pow(h, 0.58);
  vec3 col = mix(uSkyHorizon, uSkyTop, gradient);

  float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
  float glow = pow(sunDot, 28.0) * 0.16 + pow(sunDot, 220.0) * 0.32;
  float disc = smoothstep(0.99935, 0.99965, sunDot);
  float sunVisible = smoothstep(-0.06, 0.08, uSunElevation);
  col += uGlitter * glow * sunVisible;
  col = mix(col, uGlitter, disc * sunVisible);

  if (uStarAlpha > 0.001 && d.y > 0.015) {
    vec3 cell = floor(d * 420.0);
    float r = starHash(cell);
    vec3 local = fract(d * 420.0) - 0.5;
    float point = smoothstep(0.16, 0.02, length(local));
    float star = step(0.994, r) * point;
    float twinkle = 0.78 + 0.22 * sin(uTime * 1.4 + r * 90.0);
    col += uGlitter * star * uStarAlpha * twinkle * smoothstep(0.015, 0.18, d.y);
  }
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`;

function colorFromRgb(rgb: readonly [number, number, number]): THREE.Color {
  return new THREE.Color(rgb[0], rgb[1], rgb[2]);
}

function makeDeckTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 1024;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#f7f5ef";
    ctx.fillRect(0, 0, 256, 1024);
    // Thin centre stringer.
    ctx.fillStyle = "#c9a877";
    ctx.fillRect(126, 12, 3, 1000);
    // Pinline following the outline, inset from the rail.
    ctx.strokeStyle = "rgba(40,44,48,0.55)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(128, 18);
    ctx.bezierCurveTo(205, 40, 232, 190, 230, 430);
    ctx.bezierCurveTo(228, 700, 205, 920, 168, 1002);
    ctx.quadraticCurveTo(128, 1014, 88, 1002);
    ctx.bezierCurveTo(51, 920, 28, 700, 26, 430);
    ctx.bezierCurveTo(24, 190, 51, 40, 128, 18);
    ctx.stroke();
    // Large swirl + wordmark on the forward deck (canvas top is the nose).
    ctx.strokeStyle = "rgba(30,38,44,0.9)";
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(128, 210, 38, 0.4, Math.PI * 1.75);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(128, 210, 19, Math.PI * 0.9, Math.PI * 2.4);
    ctx.stroke();
    ctx.fillStyle = "rgba(30,38,44,0.95)";
    ctx.font = "700 46px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("inwave", 128, 298);
    // Faint wax speckle.
    ctx.fillStyle = "rgba(90,100,105,0.07)";
    for (let i = 0; i < 1500; i++) ctx.fillRect(Math.random() * 256, Math.random() * 1024, 2, 2);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

interface ArmRig {
  side: number;
  phase: number;
  shoulder: THREE.Vector3;
  upper: THREE.Mesh;
  fore: THREE.Mesh;
  hand: THREE.Group;
}

function segmentMesh(material: THREE.Material, radius: number): THREE.Mesh {
  const geometry = new THREE.CapsuleGeometry(radius, 1, 6, 16);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

function placeSegment(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, radius: number): void {
  const length = a.distanceTo(b);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  tmpA.copy(b).sub(a).normalize();
  mesh.quaternion.setFromUnitVectors(UP, tmpA);
  mesh.scale.set(1, Math.max(length, 0.02), 1);
  void radius;
}

function solveArm(
  rig: ArmRig,
  target: THREE.Vector3,
): void {
  const l1 = 0.31;
  const l2 = 0.28;
  tmpA.copy(target).sub(rig.shoulder);
  const d = THREE.MathUtils.clamp(tmpA.length(), 0.08, l1 + l2 - 0.006);
  const dir = tmpA.normalize();
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  tmpB.set(rig.side * 0.85, -0.7, 0.15);
  tmpB.addScaledVector(dir, -tmpB.dot(dir)).normalize();
  const elbow = new THREE.Vector3().copy(rig.shoulder).addScaledVector(dir, a).addScaledVector(tmpB, h);
  placeSegment(rig.upper, rig.shoulder, elbow, 0.048);
  placeSegment(rig.fore, elbow, target, 0.039);
  rig.hand.position.copy(target);
  tmpC.copy(target).sub(elbow).normalize();
  rig.hand.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), tmpC);
}

function createArm(side: number, phase: number, material: THREE.Material): ArmRig {
  const upper = segmentMesh(material, 0.048);
  const fore = segmentMesh(material, 0.039);
  const hand = new THREE.Group();
  const palm = new THREE.Mesh(new THREE.SphereGeometry(0.05, 20, 14), material);
  palm.scale.set(0.85, 0.28, 1.08);
  palm.position.z = -0.035;
  hand.add(palm);
  for (let i = 0; i < 4; i++) {
    const finger = new THREE.Mesh(new THREE.CapsuleGeometry(0.0085, 0.048 - i * 0.003, 5, 12), material);
    finger.rotation.x = Math.PI / 2;
    finger.position.set((i - 1.5) * 0.019, 0, -0.105 + i * 0.002);
    hand.add(finger);
  }
  const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.009, 0.038, 5, 12), material);
  thumb.rotation.set(Math.PI / 2, 0, side * 0.45);
  thumb.position.set(-side * 0.045, 0, -0.04);
  hand.add(thumb);
  return {
    side,
    phase,
    shoulder: new THREE.Vector3(side * 0.27, 0.16, -0.38),
    upper,
    fore,
    hand,
  };
}

export function createScene(canvas: HTMLCanvasElement, params: Params) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: "high-performance",
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, params.dprCap));
  renderer.setClearColor(0x062a3a, 1);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(68, 1, 0.05, 1100);

  const waveVectors: THREE.Vector4[] = [];
  const waveMeta: THREE.Vector4[] = [];
  for (let i = 0; i < MAX_WAVES; i++) {
    waveVectors.push(new THREE.Vector4());
    waveMeta.push(new THREE.Vector4());
  }

  const seaUniforms = {
    uTime: { value: 0 },
    uWaveFade: { value: 0 },
    uWaveCount: { value: 0 },
    uWaves: { value: waveVectors },
    uWaveMeta: { value: waveMeta },
    uHeave: { value: params.seaHeave },
    uSeaDeep: { value: new THREE.Color(0x062a3a) },
    uSeaShallow: { value: new THREE.Color(0x0e7a8a) },
    uFaceDark: { value: new THREE.Color(0x031c28) },
    uFoam: { value: new THREE.Color(0xf0f2e8) },
    uGlitter: { value: new THREE.Color(0xfff3cf) },
    uSkyHorizon: { value: new THREE.Color(0x4c9da4) },
    uSunDir: { value: new THREE.Vector3(0.3, 0.6, -0.7).normalize() },
    uGlitterStrength: { value: params.glitterStrength },
  };
  const seaGeometry = new THREE.PlaneGeometry(520, 560, 170, 190);
  seaGeometry.rotateX(-Math.PI / 2);
  const seaMaterial = new THREE.ShaderMaterial({
    uniforms: seaUniforms,
    vertexShader: seaVertex,
    fragmentShader: seaFragment,
  });
  const sea = new THREE.Mesh(seaGeometry, seaMaterial);
  sea.frustumCulled = false;
  scene.add(sea);

  const skyUniforms = {
    uSkyTop: { value: new THREE.Color() },
    uSkyHorizon: { value: new THREE.Color() },
    uGlitter: { value: new THREE.Color() },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunElevation: { value: 0.5 },
    uStarAlpha: { value: 0 },
    uTime: { value: 0 },
  };
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(700, 32, 20),
    new THREE.ShaderMaterial({
      uniforms: skyUniforms,
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      side: THREE.BackSide,
      depthWrite: false,
    }),
  );
  sky.frustumCulled = false;
  sky.renderOrder = -10;
  scene.add(sky);

  const sunLight = new THREE.DirectionalLight(0xfff2d2, 1.6);
  sunLight.position.set(20, 40, -30);
  scene.add(sunLight);
  const hemiLight = new THREE.HemisphereLight(0x9dd9dc, 0x063848, 1.5);
  scene.add(hemiLight);

  const boardGroup = new THREE.Group();
  scene.add(boardGroup);

  const halfW = 0.275; // 7'8" funboard: 2.34m x 0.55m
  const halfL = 1.17;
  const shape = new THREE.Shape();
  // Outline from Wyatt's reference: full rounded nose, widest just
  // forward of middle, rails tapering to a rounded pin tail.
  shape.moveTo(0, halfL);
  shape.bezierCurveTo(halfW * 0.82, halfL * 0.985, halfW, halfL * 0.72, halfW, halfL * 0.3);
  shape.bezierCurveTo(halfW, -halfL * 0.25, halfW * 0.88, -halfL * 0.78, halfW * 0.55, -halfL * 0.985);
  shape.quadraticCurveTo(0, -halfL * 1.01, -halfW * 0.55, -halfL * 0.985);
  shape.bezierCurveTo(-halfW * 0.88, -halfL * 0.78, -halfW, -halfL * 0.25, -halfW, halfL * 0.3);
  shape.bezierCurveTo(-halfW, halfL * 0.72, -halfW * 0.82, halfL * 0.985, 0, halfL);

  const boardGeometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.055,
    bevelEnabled: true,
    bevelThickness: 0.016,
    bevelSize: 0.014,
    bevelSegments: 3,
    curveSegments: 36,
  });
  boardGeometry.rotateX(-Math.PI / 2); // nose (+y in shape) -> -z, forward
  // Nose rocker: tip curves up, tail nearly flat.
  const bpos = boardGeometry.attributes.position!;
  const buv = new Float32Array(bpos.count * 2);
  for (let i = 0; i < bpos.count; i++) {
    const z = bpos.getZ(i);
    const noseT = Math.max(0, (-z - halfL * 0.55) / (halfL * 0.45));
    bpos.setY(i, bpos.getY(i) + noseT * noseT * 0.055);
    buv[i * 2] = bpos.getX(i) / (halfW * 2) + 0.5;
    buv[i * 2 + 1] = -z / (halfL * 2) + 0.5;
  }
  boardGeometry.setAttribute("uv", new THREE.BufferAttribute(buv, 2));
  boardGeometry.computeVertexNormals();
  const boardMaterial = new THREE.MeshStandardMaterial({
    map: makeDeckTexture(),
    roughness: 0.42,
    metalness: 0,
  });
  const boardMesh = new THREE.Mesh(boardGeometry, boardMaterial);
  boardGroup.add(boardMesh);

  const outline = new THREE.LineSegments(
    new THREE.EdgesGeometry(boardGeometry, 26),
    new THREE.LineBasicMaterial({ color: 0x062a3a, transparent: true, opacity: 0.72 }),
  );
  boardGroup.add(outline);

  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.95, 2.7),
    new THREE.MeshBasicMaterial({ color: 0x021820, transparent: true, opacity: 0.11, depthWrite: false }),
  );
  contactShadow.geometry.rotateX(-Math.PI / 2);
  contactShadow.renderOrder = 1;
  scene.add(contactShadow);
  const railPositions: number[] = [];
  const railPts = shape.getPoints(80);
  for (let i = 0; i < railPts.length; i++) {
    const a = railPts[i]!;
    const b = railPts[(i + 1) % railPts.length]!;
    const push = (pt: THREE.Vector2, s: number): void => { railPositions.push(pt.x * s, 0, -pt.y * s); };
    push(a, 0.91); push(a, 1.07); push(b, 1.07);
    push(a, 0.91); push(b, 1.07); push(b, 0.91);
  }
  const railGeo = new THREE.BufferGeometry();
  railGeo.setAttribute("position", new THREE.Float32BufferAttribute(railPositions, 3));
  const waterline = new THREE.Mesh(
    railGeo,
    new THREE.MeshBasicMaterial({ color: 0xf0f2e8, transparent: true, opacity: 0.68, side: THREE.DoubleSide, depthWrite: false }),
  );
  waterline.frustumCulled = false;
  scene.add(waterline);

  const finGeometry = new THREE.BufferGeometry();
  finGeometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(
      [-0.008, 0.02, 0.82, 0.008, 0.02, 0.82, 0, -0.18, 1.03, 0.008, 0.02, 0.82, -0.008, 0.02, 0.82, 0, -0.18, 1.03],
      3,
    ),
  );
  finGeometry.computeVertexNormals();
  boardGroup.add(finGeometry as unknown as THREE.Object3D);
  const finMesh = new THREE.Mesh(
    finGeometry,
    new THREE.MeshLambertMaterial({ color: 0x0b3b4b, side: THREE.DoubleSide }),
  );
  boardGroup.remove(finGeometry as unknown as THREE.Object3D);
  boardGroup.add(finMesh);

  const skinMaterial = new THREE.MeshLambertMaterial({ color: 0xc58b68, flatShading: true });
  const leftArm = createArm(-1, 0, skinMaterial);
  const rightArm = createArm(1, Math.PI, skinMaterial);
  for (const rig of [leftArm, rightArm]) {
    boardGroup.add(rig.upper, rig.fore, rig.hand);
  }

  let board: BoardState = initialBoardState();
  let lastT: number | null = null;
  let smoothedT = 0;

  function resize(): void {
    const width = Math.max(1, canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, canvas.clientHeight || window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, params.dprCap));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    if (camera.userData.baseFov === undefined) camera.userData.baseFov = camera.fov;
    camera.fov = camera.aspect < 1 ? 80 : camera.userData.baseFov;
    camera.updateProjectionMatrix();
  }

  return {
    update(t: number, palette: Palette, field: WaveField, currentParams: Params, waveFade: number): void {
      if (canvas.width !== Math.floor(canvas.clientWidth * renderer.getPixelRatio()) ||
          canvas.height !== Math.floor(canvas.clientHeight * renderer.getPixelRatio())) {
        resize();
      }

      const dt = lastT === null ? 1 / 60 : Math.min(Math.max(t - lastT, 0), 0.05);
      lastT = t;
      smoothedT += (t - smoothedT) * (lastT === null ? 1 : Math.min(1, dt * 4));

      const sunElevation = palette.sunElevation;
      const sunAzimuth = 0.52;
      const horizontal = Math.cos(sunElevation);
      const sunDir = tmpA.set(
        Math.sin(sunAzimuth) * horizontal,
        Math.sin(sunElevation),
        -Math.cos(sunAzimuth) * horizontal,
      ).normalize();
      if (sunDir.y < -0.1) sunDir.set(0.2, 0.45, -0.85).normalize();

      skyUniforms.uSkyTop.value.copy(colorFromRgb(palette.skyTop));
      skyUniforms.uSkyHorizon.value.copy(colorFromRgb(palette.skyHorizon));
      skyUniforms.uGlitter.value.copy(colorFromRgb(palette.glitter));
      skyUniforms.uSunDir.value.copy(sunDir);
      skyUniforms.uSunElevation.value = sunElevation;
      skyUniforms.uStarAlpha.value = palette.starAlpha;
      skyUniforms.uTime.value = t;

      seaUniforms.uTime.value = t;
      seaUniforms.uWaveFade.value = waveFade;
      seaUniforms.uHeave.value = currentParams.seaHeave;
      seaUniforms.uGlitterStrength.value = currentParams.glitterStrength;
      seaUniforms.uSeaDeep.value.copy(colorFromRgb(palette.seaDeep));
      seaUniforms.uSeaShallow.value.copy(colorFromRgb(palette.seaShallow));
      seaUniforms.uFaceDark.value.copy(colorFromRgb(palette.faceDark));
      seaUniforms.uFoam.value.copy(colorFromRgb(palette.foam));
      seaUniforms.uGlitter.value.copy(colorFromRgb(palette.glitter));
      seaUniforms.uSkyHorizon.value.copy(colorFromRgb(palette.skyHorizon));
      seaUniforms.uSunDir.value.copy(sunDir);

      const waves = field.wavesAt(t).slice(0, MAX_WAVES);
      seaUniforms.uWaveCount.value = waves.length;
      for (let i = 0; i < waves.length; i++) {
        const w = waves[i]!;
        waveVectors[i]!.set(w.arrival, w.height, w.period, w.peelAngle);
        waveMeta[i]!.set(w.peakX, 0, currentParams.peelDir, 0);
      }

      const heightAt = (x: number, z: number): number => {
        let h = seaHeight(x, z, t, currentParams.seaHeave);
        for (const w of waves) h += field.sample(x, z, t).height * waveFade * 0;
        h += field.sample(x, z, t).height * waveFade;
        return h;
      };
      board = stepBoard(board, heightAt, dt || 1 / 60);
      boardGroup.position.set(0, board.heave, 0);
      boardGroup.rotation.set(board.pitch, 0, board.roll, "XYZ");
      contactShadow.position.set(0, heightAt(0, 0) + 0.01, 0);
      waterline.position.set(0, heightAt(0, 0) + 0.012, 0);

      for (const rig of [leftArm, rightArm]) {
        const cycle = (t * 0.82 + rig.phase) % (Math.PI * 2);
        const stroke = Math.sin(cycle);
        const recovery = Math.max(0, Math.cos(cycle));
        const pull = Math.max(0, -stroke);
        const target = new THREE.Vector3(
          rig.side * (camera.aspect < 1 ? 0.26 : 0.32),
          0.12 + (recovery - pull) * 0.1,
          -0.85 + (stroke * 0.5 + 0.5) * 0.8,
        );
        solveArm(rig, target);
      }

      boardGroup.updateMatrixWorld(true);
      const portrait = camera.aspect < 1;
      const camLocal = new THREE.Vector3(0, (portrait ? 0.72 : 0.58) + Math.sin(t * 0.7) * 0.012, portrait ? 0.7 : 0.55);
      camera.position.copy(boardGroup.localToWorld(camLocal));
      const lookLocal = new THREE.Vector3(Math.sin(t * 0.09) * 0.4, portrait ? -2.2 : -1.4, -14);
      const lookAt = boardGroup.localToWorld(lookLocal);
      camera.up.set(0, 1, 0);
      camera.lookAt(lookAt);
      camera.rotateZ(-board.roll * 0.38);

      sky.position.copy(camera.position);
      sunLight.position.copy(camera.position).addScaledVector(sunDir, 60);
      sunLight.intensity = 0.35 + Math.max(0, Math.sin(sunElevation)) * 1.9;
      sunLight.color.copy(colorFromRgb(palette.glitter));
      hemiLight.color.copy(colorFromRgb(palette.skyHorizon));
      hemiLight.groundColor.copy(colorFromRgb(palette.seaDeep));
      hemiLight.intensity = palette.starAlpha > 0.3 ? 1.05 : 1.45;

      renderer.render(scene, camera);
    },
  };
}
