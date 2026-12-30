
import * as THREE from "three";
import {
  bindArm,
  createArm,
  fingerCrossingWorld,
  poseArmAndHand,
  sampleArmCycle,
  type ArmRig,
} from "./arms.ts";
import {
  seaHeight,
  stepBoard,
  initialBoardState,
  type BoardState,
  type Params,
  type Palette,
  type WaveField,
} from "./wave.ts";
import { MAX_WAVES, packWaves, seaHeightGlsl, waveFieldGlsl } from "./render/wave-glsl.ts";

const WAVE_GLSL = waveFieldGlsl();
const SEA_GLSL = seaHeightGlsl();
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Vector3();

const seaVertex = /* glsl */ `
uniform float uTime;
uniform float uWaveFade;
uniform float uHeave;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vHeight;
varying float vViewDist;

${WAVE_GLSL}
${SEA_GLSL}

float totalHeight(vec2 p) {
  return baseHeight(p, uTime) * uHeave + sampleFieldGlsl(p, uTime).x * uWaveFade;
}

void main() {
  vec4 worldBase = modelMatrix * vec4(position, 1.0);
  float h = totalHeight(worldBase.xz);
  float eps = 0.28;
  float hx = totalHeight(worldBase.xz + vec2(eps, 0.0)) - h;
  float hz = totalHeight(worldBase.xz + vec2(0.0, eps)) - h;
  vec3 n = normalize(vec3(-hx / eps, 1.0, -hz / eps));
  worldBase.y += h;
  vWorld = worldBase.xyz;
  vNormalW = n;
  vHeight = h;
  vec4 mv = viewMatrix * worldBase;
  vViewDist = length(cameraPosition - worldBase.xyz);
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
uniform float uWaveFade;
uniform vec4 uHandSplash[20]; // per hand: 4 finger-entry puffs + 1 palm contact patch + 5 wake churn patches
uniform vec2 uBoardPos;
uniform float uBoardYaw;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vHeight;
varying float vViewDist;

${WAVE_GLSL}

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
  vec3 nGeo = normalize(vNormalW);
  if (nGeo.y < 0.0) nGeo = -nGeo;
  vec3 viewDir = normalize(cameraPosition - vWorld);

  // Per-pixel analytic wave masks from the exact equations in wave.ts
  // (generated GLSL mirror), so the peel-front edge between clean face and
  // whitewater stays razor sharp and matches CPU queries.
  vec4 surf = vec4(0.0);
  float foamAge = 0.0;
  float foamBehind = 0.0;
  float crestField = 0.0;
  for (int i = 0; i < ${MAX_WAVES}; i++) {
    if (i >= uWaveCount) break;
    vec4 core = uWaveCore[i];
    vec4 peel = uWavePeel[i];
    vec4 misc = uWaveMisc[i];
    vec4 sw = sampleWaveGlsl(core, peel, misc, vWorld.xz, uTime);
    vec4 inf = waveInfoGlsl(core, peel, misc, vWorld.xz, uTime);
    surf.x += sw.x;
    surf.y = max(surf.y, sw.y);
    if (sw.z > surf.z) {
      surf.z = sw.z;
      foamAge = inf.x;
      foamBehind = inf.y;
    }
    surf.w = max(surf.w, sw.w);
    crestField = max(crestField, inf.w);
  }
  float foamField = clamp(surf.z * uWaveFade, 0.0, 1.0);
  float faceField = clamp(surf.w * uWaveFade, 0.0, 1.0);
  crestField = clamp(crestField * uWaveFade, 0.0, 1.0);

  // Wind chop: analytic wave slopes plus one noise derivative layer.
  vec2 chopGrad = vec2(0.0);
  chopGrad += vec2(1.7, 2.4) * cos(dot(vWorld.xz, vec2(1.7, 2.4)) - uTime * 3.1) * 0.11;
  chopGrad += vec2(-2.3, 1.9) * cos(dot(vWorld.xz, vec2(-2.3, 1.9)) - uTime * 3.7) * 0.085;
  chopGrad += vec2(3.6, -2.9) * cos(dot(vWorld.xz, vec2(3.6, -2.9)) - uTime * 4.6) * 0.05;
  chopGrad += vec2(-4.8, -4.1) * cos(dot(vWorld.xz, vec2(-4.8, -4.1)) + uTime * 5.3) * 0.035;
  vec2 chopUv = vWorld.xz * vec2(2.6, 3.9) + vec2(uTime * 1.3, -uTime * 1.8);
  float c0 = noise2(chopUv);
  float cx = noise2(chopUv + vec2(0.15, 0.0)) - c0;
  float cz = noise2(chopUv + vec2(0.0, 0.15)) - c0;
  chopGrad += vec2(cx, cz) * 7.5;
  float chopFade = 1.0 - smoothstep(65.0, 210.0, vViewDist);
  vec3 n = normalize(nGeo + vec3(chopGrad.x, 0.0, chopGrad.y) * 2.1 * chopFade);

  float sunHigh = smoothstep(0.06, 0.55, uSunDir.y);
  float goldWarmth = 1.0 - smoothstep(0.08, 0.45, uSunDir.y);
  vec3 deepTone = uSeaDeep * mix(vec3(0.22, 0.4, 0.38), vec3(0.28, 0.52, 0.46), sunHigh);
  vec3 shallowTone = uSeaShallow * mix(vec3(0.2, 0.32, 0.32), vec3(0.3, 0.6, 0.56), sunHigh);
  float crestLift = smoothstep(-0.3, 2.2, vHeight);
  float facetLight = clamp(dot(n, normalize(vec3(-0.45, 0.62, 0.64))), 0.0, 1.0);
  float toneMix = clamp(crestLift * 0.22 + (facetLight - 0.68) * 0.95, 0.0, 0.46);
  vec3 col = mix(deepTone, shallowTone, toneMix);

  float fineNoise = noise2(vWorld.xz * 5.2 + vec2(uTime * 0.7, -uTime * 1.4));

  // Dark shore-facing face band: dark trough-to-lip gradient with faint rake
  // streaks so the swell reads as a 3D wave face, not a flat stripe.
  float slopeFace = smoothstep(0.05, 0.38, nGeo.z);
  float faceMask = clamp(faceField * (0.85 + 0.35 * slopeFace), 0.0, 1.0);
  float faceBlend = smoothstep(0.08, 0.6, faceMask);
  float faceLift = smoothstep(0.2, 2.4, vHeight);
  vec3 faceDarkBase = uFaceDark * mix(vec3(0.2, 0.16, 0.17), vec3(0.24, 0.2, 0.2), sunHigh);
  vec3 faceLipTint = uFaceDark * mix(vec3(0.42, 0.48, 0.5), vec3(0.5, 0.58, 0.55), sunHigh);
  vec3 faceTone = mix(faceDarkBase, faceLipTint, faceLift * 0.85);
  col = mix(col, faceTone, faceBlend * 0.95);
  float faceStreak = sin(vWorld.x * 1.65 + c0 * 4.0 + sin(vWorld.z * 0.35) * 1.4) * 0.5 + 0.5;
  col = mix(col, faceLipTint * 1.25, smoothstep(0.65, 1.0, faceStreak) * faceBlend * 0.08);

  // Restrained grazing reflection keeps open water deep teal instead of cream.
  float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 5.0);
  float reflectionAmt = min(fresnel, 0.4) * 0.1 * smoothstep(18.0, 120.0, vViewDist) * (1.0 - faceBlend * 0.85);
  vec3 reflectionSky = uSkyHorizon * vec3(0.24, 0.38, 0.44);
  col = mix(col, reflectionSky, clamp(reflectionAmt, 0.0, 0.045));

  // Whitewater lifecycle (adapted from ShoreBreak by Christopher Canavan,
  // MIT; see docs/shorebreak-foam-note.md), reworked to read as a breaking
  // wave: a ragged advancing front, torn holes in the blanket even when
  // fresh, and cascade tongues streaming shoreward behind the peel line.
  float foamAlpha = 0.0;
  vec3 foamTone = uFoam;
  // Screen-space footprint drives a simple level of detail for whitewater:
  // nearFade keeps ~2-10 cm froth detail alive within a few metres of the
  // camera (it is sub-pixel further out), midFade covers the medium chunks.
  // Large-scale silhouettes never fade, so foam stays crisp-edged at every
  // distance instead of melting into soft grey gradients.
  float footprint = fwidth(vWorld.x) + fwidth(vWorld.z);
  float foamNear = 1.0 - smoothstep(0.012, 0.055, footprint);
  float foamMid = 1.0 - smoothstep(0.05, 0.20, footprint);
  if (foamField > 0.004) {
    vec2 flow = vec2(vWorld.x, vWorld.z - uTime * 0.85);
    float ageT = smoothstep(0.35, 5.5, foamAge);
    float clump = noise2(vec2(vWorld.x * 0.36 + uTime * 0.20, vWorld.z * 0.66 - uTime * 0.50));
    float detail = noise2(vec2(vWorld.x * 1.10, flow.y * 0.72) + vec2(0.0, -uTime * 0.35));
    float fine = noise2(vec2(vWorld.x * 3.7, flow.y * 2.9) + vec2(uTime * 0.6, -uTime * 0.45)) * 0.6 +
      noise2(vec2(vWorld.x * 8.3 - uTime * 0.8, flow.y * 6.7 + 1.7)) * 0.4;

    // Ragged, noise-broken advancing front (never a clean edge or straight
    // stripe). The band is kept narrow in world space so the front stays
    // torn and crisp even when viewed at grazing range from the board.
    float frontRag = noise2(vec2(vWorld.x * 1.65 + 3.1, flow.y * 1.30) + vec2(uTime * 0.28, -uTime * 0.42)) * 0.62 +
      noise2(vec2(vWorld.x * 3.9 - 1.4, flow.y * 2.9) + vec2(-uTime * 0.36, uTime * 0.25)) * 0.38;
    float edgeGate = smoothstep(-0.26, 0.26, foamBehind + (frontRag - 0.5) * 1.55);

    // Cascade tongues: broad, meandering white lobes streaming shoreward
    // behind the breaking front, separated by dark water troughs.
    float axisWarp = (noise2(vec2(flow.x * 0.20, flow.y * 0.10)) - 0.5) * 2.3;
    float tongueAxis = flow.x * 0.70 + axisWarp;
    float tongueA = noise2(vec2(tongueAxis, flow.y * 0.22));
    float tongueB = noise2(vec2(tongueAxis * 2.3 + 4.1, flow.y * 0.42 + 2.3));
    float tongue = smoothstep(0.40, 0.49, tongueA * 0.72 + tongueB * 0.28);

    // Torn holes cut into the lobes: coherent dark water openings 1-2m
    // across that nucleate in fresh whitewater and grow with age.
    vec2 wp = vec2(flow.x * 0.48, flow.y * 0.40);
    vec2 wc = floor(wp);
    vec2 wl = fract(wp) - 0.5;
    float f1 = 8.0;
    float f2 = 8.0;
    for (int gy = -1; gy <= 1; gy++) {
      for (int gx = -1; gx <= 1; gx++) {
        vec2 g = vec2(float(gx), float(gy));
        vec2 o = vec2(hash21(wc + g), hash21(wc + g + vec2(17.0, 31.0)));
        vec2 r = g + o - wl;
        float dd = dot(r, r);
        if (dd < f1) {
          f2 = f1;
          f1 = dd;
        } else if (dd < f2) {
          f2 = dd;
        }
      }
    }
    f1 = sqrt(f1);
    f2 = sqrt(f2);
    float holeR = mix(0.27, 0.52, ageT) * (0.62 + 0.55 * clump + 0.16 * detail);
    holeR *= 0.88 + 0.26 * detail;
    float hole = 1.0 - smoothstep(holeR * 0.90, holeR, f1);
    float tearN = noise2(vec2(vWorld.x * 1.8, flow.y * 1.05) + vec2(uTime * 0.2, 1.3));
    float tear = smoothstep(0.64, 0.73, tearN * 0.6 + detail * 0.4) * smoothstep(0.4, 2.0, foamAge);
    // Mid-scale torn holes (0.3-0.7 m): stay resolved far out, so the blanket
    // never collapses into solid white lobes with only a few big openings.
    float midField = noise2(vec2(vWorld.x * 0.95 + 4.3, flow.y * 1.15 + 2.1)) * 0.60 +
      noise2(vec2(vWorld.x * 2.1 - 3.3, flow.y * 2.5 - 1.2)) * 0.40;
    float midHole = smoothstep(0.60, 0.66, midField) * mix(0.60, 1.0, ageT);

    // High-frequency froth cells carve dark crevices into the blanket so it
    // never reads as a flat sheet at close range: white froth clumps over
    // visible water gaps rather than one soft grey wash. The froth only
    // modulates coverage where it is resolvable (foamNear); at distance the
    // torn hole/tear shapes stay crisp on their own.
    float frothA = noise2(vec2(vWorld.x * 5.4 + uTime * 0.35, flow.y * 4.8 - uTime * 0.25));
    float frothB = noise2(vec2(vWorld.x * 10.6 - uTime * 0.5, flow.y * 9.6 + 2.7));
    float froth = frothA * 0.62 + frothB * 0.38;
    float crevice = smoothstep(0.32, 0.44, froth);

    // Raw white cover: tongues carry the silhouette; holes and tears rip it.
    float raw = edgeGate * tongue * (1.0 - 0.96 * hole) * (1.0 - 0.85 * tear) * (1.0 - 0.88 * midHole);
    // Older whitewater breaks into a patchy lace net, then a faint veil.
    float wall = 1.0 - smoothstep(0.05, 0.18, f2 - f1);
    float seg = smoothstep(0.32, 0.58, detail);
    float lace = wall * (0.45 + 0.55 * seg) * smoothstep(3.8, 6.4, foamAge) * 0.62;
    raw = max(raw, lace);
    // Crisp flat-colour foam edges instead of a soft grey sheet.
    float cover = smoothstep(0.26, 0.40, raw * (0.74 + 0.26 * fine * foamNear));
    cover *= mix(1.0, mix(0.30, 1.0, crevice), foamNear);
    // Small pinholes break the surface at close range as it ages.
    float pin = smoothstep(0.62, 0.76, fine) * smoothstep(0.5, 2.0, foamAge) * foamNear;
    cover *= 1.0 - 0.6 * pin;

    // Hard, noise-dithered gate on the wave foam strength: the tail of the
    // foam field breaks into torn flecks instead of fading out as a
    // semi-transparent grey wash over the water.
    float surface = smoothstep(0.15, 0.22, foamField + (detail - 0.5) * 0.10 + (fine - 0.5) * 0.12 * foamNear);
    foamAlpha = clamp(cover * surface, 0.0, 0.96);
    // Clumpy billow shading: bright white froth tops, blue-grey only in the
    // thin torn rims and deep crevices - the interior stays near-white.
    float billow = clamp(0.35 * clump + 0.25 * detail + 0.40 * froth, 0.0, 1.0);
    float lit = smoothstep(0.20, 0.74, billow);
    vec3 foamBright = uFoam * mix(0.86, 1.0, lit);
    vec3 foamShade = uFoam * vec3(0.70, 0.82, 0.88);
    float rim = smoothstep(0.03, 0.22, cover) * (1.0 - smoothstep(0.22, 0.42, cover)) * foamNear;
    float shade = clamp(rim * 0.8 + (1.0 - crevice) * 0.5 * foamNear, 0.0, 1.0) * foamMid;
    foamTone = mix(foamBright, foamShade, shade);
  }
  col = mix(col, foamTone, foamAlpha);

  // Broken crest flecks: scattered crisp clumps on the crest top and fresh
  // breaking lip - never a smooth sheet, never a straight stripe. One
  // multi-octave noise field (40 cm down to 4 cm cells) carries all of the
  // fleck detail: resolved high octaves make torn froth at close range,
  // while at distance they average out and the 40 cm octave carries the
  // silhouette, so the edge stays crisp at every distance with no soft
  // alpha ramp. The crest envelope shifts the threshold instead of
  // multiplying alpha, which keeps flecks opaque white over dark water.
  float cf1 = noise2(vec2(vWorld.x * 2.3 + 3.7, vWorld.z * 2.9 - uTime * 0.22));
  float cf2 = noise2(vec2(vWorld.x * 5.6 - uTime * 0.40, vWorld.z * 6.6 + 1.9));
  float cf3 = noise2(vec2(vWorld.x * 12.5 + 5.1, vWorld.z * 14.0 - uTime * 0.42));
  float cf4 = noise2(vec2(vWorld.x * 25.0 - 2.7, vWorld.z * 28.0 + uTime * 0.50));
  float fleckSum = cf1 * 0.35 + cf2 * 0.29 + cf3 * 0.21 + cf4 * 0.15;
  // Whole-fleck raggedness along the wave face: a hard dithered threshold on
  // surface steepness instead of a wide gradient band.
  float upnessHard = smoothstep(0.36, 0.50, nGeo.y + (cf3 - 0.5) * 0.34 + (cf2 - 0.5) * 0.12);
  float envCrest = crestField * upnessHard;
  float lipRaw = smoothstep(2.0, 0.4, foamBehind) * smoothstep(-0.35, 0.3, foamBehind) * smoothstep(0.03, 0.20, foamField);
  float envLip = lipRaw * smoothstep(0.36, 0.50, nGeo.y + (cf4 - 0.5) * 0.30 + (cf2 - 0.5) * 0.14);
  // Torn dark holes inside dense whitewater patches.
  float holeCut = smoothstep(0.57, 0.63, noise2(vec2(vWorld.x * 1.25 + 7.3, vWorld.z * 1.65 - uTime * 0.18)));
  float crestWhite = smoothstep(0.86, 0.90, fleckSum - 0.42 * holeCut + 0.42 * envCrest + 0.30 * envLip);
  float crestGateOn = smoothstep(0.06, 0.16, max(envCrest, envLip * 0.9));
  float crestTotal = clamp(crestWhite * crestGateOn * (1.0 - foamAlpha * 0.9), 0.0, 0.95);
  // Subtle froth grain in the white: blue-grey only in the troughs between
  // froth cells that are actually resolvable.
  float crestGrain = clamp(0.5 + (cf3 - 0.5) * 1.0 + (cf4 - 0.5) * 0.9, 0.0, 1.0);
  vec3 crestTint = uFoam * mix(0.93, 1.0, mix(0.5, crestGrain, foamMid));
  col = mix(col, crestTint, crestTotal);

  // Intersection foam where the sea meets the board waterline: follows the
  // board's world position and heading; 2.34m long, half-width 0.28m, broken
  // into drifting lacy patches.
  vec2 boardDelta = vWorld.xz - uBoardPos;
  float bc = cos(uBoardYaw);
  float bs = sin(uBoardYaw);
  vec2 boardLocal = vec2(boardDelta.x * bc + boardDelta.y * bs, -boardDelta.x * bs + boardDelta.y * bc);
  float straightHalf = 1.17 - 0.28;
  vec2 boardQ = vec2(boardLocal.x, max(abs(boardLocal.y) - straightHalf, 0.0));
  float boardSdf = length(boardQ) - 0.28;
  float ringBand = smoothstep(-0.012, 0.016, boardSdf) * (1.0 - smoothstep(0.028, 0.095, boardSdf));
  float ringNoise = noise2(vWorld.xz * 30.0 + vec2(uTime * 0.6, -uTime * 0.8)) * 0.65 +
    noise2(vWorld.xz * 58.0 - vec2(uTime * 0.9, uTime * 0.5)) * 0.35;
  float ringPatches = smoothstep(0.50, 0.58, ringNoise);
  float waterlineFoam = ringBand * ringPatches * 0.72 * (1.0 - foamAlpha);
  col = mix(col, uFoam, waterlineFoam);

  // Hand waterline contact foam and pull wake: irregular flat-colour froth patches
  // with lacy bubble holes and a brighter churned core where palms, wrists and
  // fingers pierce the surface or pull back beneath it.
  for (int hIdx = 0; hIdx < 20; hIdx++) {
    vec4 hs = uHandSplash[hIdx];
    if (hs.w > 0.01) {
      float dHand = length(vWorld.xz - hs.xy);
      float splashNoise = noise2(vWorld.xz * 85.0 + vec2(uTime * 1.9, -uTime * 1.6)) * 0.62 +
        noise2(vWorld.xz * 190.0 - vec2(uTime * 2.5, uTime * 2.1)) * 0.38;
      float rad = hs.z * (0.88 + 0.3 * splashNoise);
      float outer = 1.0 - smoothstep(rad * 0.45, rad, dHand);
      float lacy = smoothstep(0.40, 0.52, splashNoise);
      float core = 1.0 - smoothstep(0.0, rad * 0.5, dHand);
      float alpha = outer * (0.66 + 0.24 * lacy + 0.20 * core) * hs.w;
      col = mix(col, uFoam, clamp(alpha, 0.0, 0.95));
    }
  }

  // Sun glitter: sparse irregular sparkles in warped noise fields instead
  // of a regular cell lattice of white dots (which read as tiling noise).
  vec3 sunDir = normalize(uSunDir);
  float ndh = max(dot(n, normalize(sunDir + viewDir)), 0.0);
  float tightSpec = pow(ndh, 320.0) * 0.65;
  float sunReflSmooth = max(dot(reflect(-viewDir, n), sunDir), 0.0);
  vec2 gp = vWorld.xz;
  float warpA = noise2(gp * vec2(0.23, 0.41) + vec2(uTime * 0.15, -uTime * 0.12)) - 0.5;
  float warpB = noise2(gp * vec2(0.61, 0.37) + vec2(-uTime * 0.11, uTime * 0.17)) - 0.5;
  vec2 gw = gp + vec2(warpA, warpB) * 2.8;
  float nA = noise2(vec2(gw.x * 27.0, gw.y * 33.0) + vec2(uTime * 0.9, -uTime * 0.7));
  float nB = noise2(vec2(gw.x * 61.0 - uTime * 1.3, gw.y * 53.0 + 7.3));
  float nC = noise2(vec2(gw.x * 113.0 + 11.2, gw.y * 127.0 - uTime * 1.7));
  float peak = smoothstep(0.70, 0.88, nA * 0.42 + nB * 0.34 + nC * 0.24);
  // Glints gather in loose sunlit patches with broad dark gaps between them,
  // instead of an even dusting of dots across the whole sea.
  float cluster = smoothstep(0.46, 0.74, noise2(gp * vec2(0.11, 0.17) + vec2(uTime * 0.05, -uTime * 0.03))) *
    smoothstep(0.34, 0.62, noise2(gp * vec2(0.035, 0.052) + vec2(-uTime * 0.03, uTime * 0.04)));
  float twinkle = 0.55 + 0.45 * sin(uTime * 3.6 + nB * 31.0 + nC * 17.0);
  float sparkle = peak * (0.45 + 0.55 * twinkle) * cluster;
  float sunPath = 0.30 + 0.70 * pow(max(sunReflSmooth, 0.0), 5.0);
  float nearFade = smoothstep(1.6, 3.6, vViewDist);
  float farFade = 1.0 - smoothstep(70.0, 210.0, vViewDist);
  float glint = (sparkle * 0.72 * sunPath + tightSpec * 0.5) * farFade * nearFade * uGlitterStrength;
  float geoSlope = smoothstep(0.04, 0.15, abs(nGeo.z));
  float glintAmount = clamp(glint, 0.0, 0.6) * (1.0 - clamp(foamAlpha + waterlineFoam, 0.0, 1.0)) * (1.0 - faceBlend * 0.88) * (1.0 - geoSlope * 0.9);
  vec3 goldLinear = mix(vec3(1.0, 0.38, 0.03), uGlitter * vec3(0.8, 0.46, 0.12), 0.18);
  vec3 glintColor = mix(uGlitter, goldLinear, goldWarmth * 0.95);
  col = mix(col, glintColor, glintAmount);

  // Distant horizon haze only, kept darker than the sky so no cream horizon sheet.
  float fog = smoothstep(150.0, 340.0, vViewDist) * 0.4;
  vec3 fogTone = min(uSkyHorizon * vec3(0.32, 0.46, 0.5), vec3(0.22, 0.32, 0.36));
  col = mix(col, fogTone, fog);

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

// Locomotion modes reserved for P02's state machine; arms consume actual
// movement state (speed, acceleration, turn rate, effort), never raw input.
export type SurferMovementMode = "LINEUP" | "POSITIONING" | "TURNING" | "PADDLE" | "TAKEOFF" | "RIDING";

export interface SurferMovementState {
  mode: SurferMovementMode;
  speed: number; // actual forward speed, m/s (movement layer output)
  acceleration: number; // actual forward acceleration, m/s^2
  turnRate: number; // signed yaw rate, rad/s (+ right, - left)
  effort: number; // paddling effort 0..1.5
  popUp: number; // 0..1 reserved for pop-up / takeoff blending (P02/P03)
}

// Actual world movement + pose layer output used by the scene. Keeping it a
// single view state means the board, camera and waterline read the same
// physical result as gameplay; wave geometry never follows the player.
export interface SurferViewState {
  x: number;
  z: number;
  yaw: number;
  speed: number;
  lean: number;
  weightShift: number;
  gazeYaw: number;
  bodyYaw: number;
  popUp: number;
  mode: SurferMovementMode;
}

// The camera rides the board, which can face seaward, turn through 90 degrees
// or end up facing shore (+z). The sea grid therefore surrounds the lineup:
// dense near the board and stretching smoothly out to the horizon on both
// sides so a turned surfer never looks into a hole under the sky.
function createSeaGeometry(nx = 176, nz = 280): THREE.BufferGeometry {
  const positions = new Float32Array((nx + 1) * (nz + 1) * 3);
  const indices = new Uint16Array(nx * nz * 6);
  let p = 0;
  for (let j = 0; j <= nz; j++) {
    const v = (j / nz) * 2 - 1;
    const z = Math.sign(v) * Math.pow(Math.abs(v), 1.9) * (v > 0 ? 240 : 330);
    for (let i = 0; i <= nx; i++) {
      const u = (i / nx) * 2 - 1;
      const x = Math.sign(u) * Math.pow(Math.abs(u), 2.25) * 260;
      positions[p++] = x;
      positions[p++] = 0;
      positions[p++] = z;
    }
  }
  let k = 0;
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      const b = a + 1;
      const c = a + (nx + 1);
      const d = c + 1;
      indices[k++] = a; indices[k++] = b; indices[k++] = c;
      indices[k++] = b; indices[k++] = d; indices[k++] = c;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  return geometry;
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

  const waveCore: THREE.Vector4[] = [];
  const wavePeel: THREE.Vector4[] = [];
  const waveMisc: THREE.Vector4[] = [];
  for (let i = 0; i < MAX_WAVES; i++) {
    waveCore.push(new THREE.Vector4());
    wavePeel.push(new THREE.Vector4());
    waveMisc.push(new THREE.Vector4());
  }

  const handSplashUniform = Array.from({ length: 20 }, () => new THREE.Vector4());
  const seaUniforms = {
    uTime: { value: 0 },
    uHandSplash: { value: handSplashUniform },
    uWaveFade: { value: 0 },
    uWaveCount: { value: 0 },
    uWaveCore: { value: waveCore },
    uWavePeel: { value: wavePeel },
    uWaveMisc: { value: waveMisc },
    uHeave: { value: params.seaHeave },
    uSeaDeep: { value: new THREE.Color(0x062a3a) },
    uSeaShallow: { value: new THREE.Color(0x0e7a8a) },
    uFaceDark: { value: new THREE.Color(0x031c28) },
    uFoam: { value: new THREE.Color(0xf0f2e8) },
    uGlitter: { value: new THREE.Color(0xfff3cf) },
    uSkyHorizon: { value: new THREE.Color(0x4c9da4) },
    uSunDir: { value: new THREE.Vector3(0.3, 0.6, -0.7).normalize() },
    uGlitterStrength: { value: params.glitterStrength },
    uBoardPos: { value: new THREE.Vector2(0, 0) },
    uBoardYaw: { value: 0 },
  };
  const seaGeometry = createSeaGeometry();
  const seaMaterial = new THREE.ShaderMaterial({
    uniforms: seaUniforms,
    vertexShader: seaVertex,
    fragmentShader: seaFragment,
    side: THREE.DoubleSide,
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
  // Small deck clearance above boardGroup origin (camera also parents to
  // boardGroup, so framing is unchanged) prevents isolated chop triangles
  // from poking through the rail at low freeboard.
  boardMesh.position.y = 0.028;
  boardGroup.add(boardMesh);

  const outline = new THREE.LineSegments(
    new THREE.EdgesGeometry(boardGeometry, 26),
    new THREE.LineBasicMaterial({ color: 0x062a3a, transparent: true, opacity: 0.72 }),
  );
  outline.position.y = 0.028;
  boardGroup.add(outline);

  const contactShadowGeometry = new THREE.CircleGeometry(0.48, 36);
  contactShadowGeometry.rotateX(-Math.PI / 2);
  contactShadowGeometry.scale(1, 1, 2.6);
  const contactShadow = new THREE.Mesh(
    contactShadowGeometry,
    new THREE.MeshBasicMaterial({ color: 0x021820, transparent: true, opacity: 0.09, depthWrite: false }),
  );
  contactShadow.renderOrder = 1;
  scene.add(contactShadow);

  const finGeometry = new THREE.BufferGeometry();
  finGeometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(
      [-0.008, 0.02, 0.82, 0.008, 0.02, 0.82, 0, -0.18, 1.03, 0.008, 0.02, 0.82, -0.008, 0.02, 0.82, 0, -0.18, 1.03],
      3,
    ),
  );
  finGeometry.computeVertexNormals();
  const finMesh = new THREE.Mesh(
    finGeometry,
    new THREE.MeshLambertMaterial({ color: 0x0b3b4b, side: THREE.DoubleSide }),
  );
  boardGroup.add(finMesh);

  // Flat artistic 3-band cel shading in the scene's warm skin palette (matches quantised shader blocks).
  const toonRamp = new THREE.DataTexture(new Uint8Array([115, 190, 255]), 3, 1, THREE.RedFormat);
  toonRamp.minFilter = THREE.NearestFilter;
  toonRamp.magFilter = THREE.NearestFilter;
  toonRamp.generateMipmaps = false;
  toonRamp.needsUpdate = true;
  const skinMaterial = new THREE.MeshToonMaterial({ color: 0xc98f6c, gradientMap: toonRamp });
  const leftArm = createArm(-1, skinMaterial);
  const rightArm = createArm(1, skinMaterial);
  boardGroup.add(leftArm.group, rightArm.group);
  boardGroup.updateMatrixWorld(true);
  bindArm(leftArm, boardGroup);
  bindArm(rightArm, boardGroup);

  // Movement layer state for arms (movement-inertia spec: input -> target
  // movement state -> actual movement state -> posture/animation). P02 pushes
  // real locomotion state through setMovementState; until then an internal
  // inertia model drives smooth non-repeating paddle/glide variation.
  interface MovementDynamics {
    mode: SurferMovementMode;
    speed: number;
    acceleration: number;
    turnRate: number;
    effort: number;
    popUp: number;
    paddleBlend: number;
    strokePhase: number;
    armOffset: number;
    waterRefY: number;
  }
  const mov: MovementDynamics = {
    mode: "PADDLE",
    speed: 0.9,
    acceleration: 0,
    turnRate: 0,
    effort: 0.5,
    popUp: 0,
    paddleBlend: 1,
    strokePhase: 0.12,
    armOffset: 0.48,
    waterRefY: 0.02,
  };
  let externalMovement: Partial<SurferMovementState> | null = null;
  let mainView: SurferViewState | null = null;

  const stepMovement = (dt: number, now: number): void => {
    if (dt <= 0) return;
    const subSteps = Math.max(1, Math.ceil(dt / (1 / 60)));
    const h = dt / subSteps;
    for (let i = 0; i < subSteps; i++) {
      const targetTurn = externalMovement?.turnRate ?? 0;
      const targetMode: SurferMovementMode = externalMovement?.mode ??
        (Math.abs(targetTurn) > 0.25 ? "TURNING" : "PADDLE");
      // Mode-specific fallback targets when P02 does not supply a field. All
      // are followed through exponential lags so transitions never snap.
      const modeEffortDefault = targetMode === "LINEUP" ? 0.02
        : targetMode === "POSITIONING" ? 0.2
        : targetMode === "RIDING" ? 0.05
        : targetMode === "TAKEOFF" ? 0.85
        : targetMode === "TURNING" ? 0.42 + Math.min(0.3, Math.abs(targetTurn) * 0.2)
        : (0.46 + 0.2 * Math.sin(now * 0.23) + 0.12 * Math.sin(now * 0.371 + 1.7));
      const targetEffort = externalMovement?.effort ?? modeEffortDefault;
      const targetPopUp = externalMovement?.popUp ?? (targetMode === "TAKEOFF" ? 0.85 : targetMode === "RIDING" ? 1 : 0);

      // Effort rises with moderate lag and releases with slower inertia; turning
      // and pop-up blend smoothly from current state (never snap or reset).
      const effortTau = targetEffort > mov.effort ? 0.85 : 1.6;
      mov.effort += (targetEffort - mov.effort) * (1 - Math.exp(-h / effortTau));
      mov.turnRate += (targetTurn - mov.turnRate) * (1 - Math.exp(-h / 0.7));
      mov.popUp += (targetPopUp - mov.popUp) * (1 - Math.exp(-h / 0.4));
      mov.mode = targetMode;

      // Progressive acceleration, natural coasting deceleration.
      const targetSpeed = externalMovement?.speed ?? (targetMode === 'LINEUP' ? 0.08 : 0.3 + 1.25 * Math.max(0, mov.effort) * (1 - mov.popUp * 0.5));
      const speedTau = targetSpeed > mov.speed ? 1.5 : 3.1;
      const prevSpeed = mov.speed;
      mov.speed += (targetSpeed - mov.speed) * (1 - Math.exp(-h / speedTau));
      const instAccel = (mov.speed - prevSpeed) / h;
      mov.acceleration += (instAccel - mov.acceleration) * (1 - Math.exp(-h * 4));

      // Blend between resting glide posture and paddling stroke with inertia.
      const eNorm = THREE.MathUtils.clamp(mov.effort / 1.1, 0, 1.5);
      const blendTarget = THREE.MathUtils.smoothstep(eNorm, 0.05, 0.32);
      mov.paddleBlend += (blendTarget - mov.paddleBlend) * (1 - Math.exp(-h / 0.9));

      // Phase integrates a movement-dependent rate (no fixed-period loop).
      const freq = (0.24 + 0.2 * eNorm + 0.05 * mov.speed) * (0.22 + 0.78 * mov.paddleBlend);
      mov.strokePhase += h * freq;

      // Inter-arm timing shifts subtly with turn effort and slow drift.
      const offsetTarget = 0.48 - 0.09 * Math.tanh(mov.turnRate * 1.6) + 0.016 * Math.sin(now * 0.41);
      mov.armOffset += (offsetTarget - mov.armOffset) * (1 - Math.exp(-h / 1.3));
    }
  };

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
    // Reserved interface for P02 locomotion: pass actual movement state to
    // drive arm posture/stroke, or pass null to return to internal M1 dynamics.
    setMovementState(state: Partial<SurferMovementState> | null): void {
      externalMovement = state ? { ...state } : null;
    },
    setSurferState(state: SurferViewState | null): void {
      mainView = state ? { ...state } : null;
    },
    getStrokePhase(): number {
      return mov.strokePhase;
    },
    update(t: number, palette: Palette, field: WaveField, currentParams: Params, waveFade: number, skipRender = false, simDt = 0): void {
      if (canvas.width !== Math.floor(canvas.clientWidth * renderer.getPixelRatio()) ||
          canvas.height !== Math.floor(canvas.clientHeight * renderer.getPixelRatio())) {
        resize();
      }

      const prevT = lastT;
      const firstFrame = prevT === null;
      const dt = firstFrame ? 1 / 60 : Math.min(Math.max(t - prevT, 0), 0.5);
      lastT = t;
      smoothedT += (t - smoothedT) * (firstFrame ? 1 : Math.min(1, dt * 4));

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

      // Upload the same active wave list the CPU surface queries sample, so
      // the rendered surface and CPU queries stay identical.
      const waves = field.activeWavesAt(t).slice(0, MAX_WAVES);
      const packed = packWaves(waves);
      seaUniforms.uWaveCount.value = packed.count;
      for (let i = 0; i < MAX_WAVES; i++) {
        const o = i * 4;
        waveCore[i]!.set(packed.core[o]!, packed.core[o + 1]!, packed.core[o + 2]!, packed.core[o + 3]!);
        wavePeel[i]!.set(packed.peel[o]!, packed.peel[o + 1]!, packed.peel[o + 2]!, packed.peel[o + 3]!);
        waveMisc[i]!.set(packed.misc[o]!, packed.misc[o + 1]!, packed.misc[o + 2]!, packed.misc[o + 3]!);
      }

      const view = mainView;
      const px = view ? view.x : 0;
      const pz = view ? view.z : 0;
      const yaw = view ? view.yaw : 0;
      const poseLean = view ? view.lean : 0;
      const popUp = view ? view.popUp : mov.popUp;
      seaUniforms.uBoardPos.value.set(px, pz);
      seaUniforms.uBoardYaw.value = yaw;

      const heightAt = (x: number, z: number, atTime = t): number =>
        seaHeight(x, z, atTime, currentParams.seaHeave) + field.sample(x, z, atTime).height * waveFade;
      const boardCos = Math.cos(yaw);
      const boardSin = Math.sin(yaw);
      const boardHeightAt = (lx: number, lz: number, atTime = t): number =>
        heightAt(px + lx * boardCos - lz * boardSin, pz + lx * boardSin + lz * boardCos, atTime);
      if (firstFrame) {
        // Start with the board already settled on the surface (no first-frame drop).
        for (let i = 0; i < 360; i++) board = stepBoard(board, (x, z) => boardHeightAt(x, z, t), 1 / 60);
      }
      // When time is frozen (?still review hook), keep settling the board on
      // the sampled surface instead of freezing it mid-fall.
      const waveDt = dt > 0 ? dt : 1 / 60;
      {
        const subSteps = Math.max(1, Math.ceil(waveDt * 60));
        const subDt = waveDt / subSteps;
        for (let i = 0; i < subSteps; i++) {
          const subTime = dt > 0 ? t - dt + subDt * (i + 1) : t;
          board = stepBoard(board, (x, z) => boardHeightAt(x, z, subTime), subDt);
        }
      }
      boardGroup.position.set(px, board.heave, pz);
      boardGroup.rotation.set(board.pitch + popUp * 0.07, -yaw, board.roll + poseLean, "YXZ");
      contactShadow.position.set(px, heightAt(px, pz) + 0.008, pz);
      contactShadow.rotation.y = -yaw;

      boardGroup.updateMatrixWorld(true);
      const portrait = camera.aspect < 1;
      const wrapPi = (a: number): number => {
        let w = a % (Math.PI * 2);
        if (w > Math.PI) w -= Math.PI * 2;
        if (w < -Math.PI) w += Math.PI * 2;
        return w;
      };
      const gazeDelta = view ? THREE.MathUtils.clamp(wrapPi(view.gazeYaw - yaw), -1.2, 1.2) : 0;
      const bodyDelta = view ? THREE.MathUtils.clamp(wrapPi(view.bodyYaw - yaw), -1.2, 1.2) : 0;
      const camLocal = new THREE.Vector3(
        Math.sin(bodyDelta) * 0.08,
        (portrait ? 0.72 : 0.58) + Math.sin(t * 0.7) * 0.012 + popUp * 0.82,
        (portrait ? 0.7 : 0.55) + popUp * 0.06
      );
      camera.position.copy(boardGroup.localToWorld(camLocal));
      const lookLocal = new THREE.Vector3(
        Math.sin(t * 0.09) * 0.4 + Math.sin(gazeDelta) * 1.5,
        (portrait ? -2.2 : -1.4) - popUp * 1.5,
        -14 + popUp * 5
      );
      const lookAt = boardGroup.localToWorld(lookLocal);
      camera.up.set(0, 1, 0);
      camera.lookAt(lookAt);
      camera.rotateZ(-board.roll * 0.38 + poseLean * 0.08);
      camera.updateMatrixWorld(true);

      const animDt = simDt > 0 ? simDt : dt;
      stepMovement(animDt, t);
      const armTempWorld = new THREE.Vector3();
      const crossTmp = new THREE.Vector3();
      // Smoothed, bounded board-local waterline reference for wrist targets.
      armTempWorld.set(0, 0, -0.2).applyMatrix4(boardGroup.matrixWorld);
      armTempWorld.y = heightAt(armTempWorld.x, armTempWorld.z, t);
      const rawRefLocalY = boardGroup.worldToLocal(armTempWorld).y;
      const targetRefLocalY = THREE.MathUtils.clamp(rawRefLocalY, -0.025, 0.055);
      if (animDt > 0) mov.waterRefY += (targetRefLocalY - mov.waterRefY) * (1 - Math.exp(-animDt / 0.45));
      const waterAt = (x: number, z: number): number => heightAt(x, z, t);
      const widthScale = camera.aspect < 1 ? 0.78 : 1;
      const eNorm = THREE.MathUtils.clamp(mov.effort / 1.1, 0, 1.5);
      // Smooth periodic time-warp shifts pull/recovery duty continuously with
      // effort while keeping phase velocity positive and C1-continuous.
      const warpA = THREE.MathUtils.clamp(0.16 - 0.12 * eNorm, -0.12, 0.2);
      const accelReach = THREE.MathUtils.clamp(mov.acceleration * 0.12, -0.04, 0.05);
      const cycleParams = new Array<number>(10).fill(0);

      for (let idx = 0; idx < 2; idx++) {
        const rig = idx === 0 ? leftArm : rightArm;
        const rawU = mov.strokePhase + (rig.side > 0 ? mov.armOffset : 0);
        const u = rawU - (warpA * Math.sin(rawU * Math.PI * 2)) / (Math.PI * 2);
        sampleArmCycle(u, mov.paddleBlend, cycleParams);
        // Harder acceleration lengthens forward reach smoothly around the catch.
        const reachWindow = Math.max(0, 1 - cycleParams[8]! * 2.5);
        cycleParams[1]! -= accelReach * reachWindow;
        poseArmAndHand(rig, cycleParams, mov.turnRate, widthScale, mov.popUp, mov.waterRefY, waterAt, animDt, boardGroup);

        // Foam slots: 4 finger waterline puffs + 1 palm boil + 5 wake trail patches.
        const base = idx * 10;
        for (let k = 0; k < 4; k++) {
          const slot = handSplashUniform[base + k]!;
          const tip = rig.fingerTipWorld[k]!;
          const tipDepth = waterAt(tip.x, tip.z) - tip.y;
          // Foam sits exactly where each finger shaft pierces the water surface.
          if (tipDepth > 0.004 && fingerCrossingWorld(rig.fingerBaseWorld[k]!, tip, waterAt, crossTmp)) {
            const radius = 0.033 + (k % 2) * 0.004 + Math.min(0.01, tipDepth * 0.1);
            const alpha = THREE.MathUtils.clamp(0.92 + tipDepth * 2, 0.92, 1.0);
            slot.set(crossTmp.x, crossTmp.z, radius, alpha);
          } else if (fingerCrossingWorld(rig.fingerBaseWorld[k]!, tip, waterAt, crossTmp)) {
            // Just-exiting fingertip leaves a small residual froth ring on the meniscus.
            slot.set(crossTmp.x, crossTmp.z, 0.026, 0.5);
          } else {
            slot.set(0, 0, 0.01, 0);
          }
        }
        // Subtle palm boil at the waterline under the heel of the hand.
        handSplashUniform[base + 4]!.set(rig.palmFoam.x, rig.palmFoam.z, 0.046, rig.palmFoam.strength * 0.38);
        for (let j = 0; j < 5; j++) {
          const tr = rig.trail[j]!;
          const slot = handSplashUniform[base + 5 + j]!;
          if (tr.age < 1.1 && tr.strength > 0.01) {
            const alpha = tr.strength * 0.4 * Math.exp(-tr.age * 3.0);
            slot.set(tr.x, tr.z, 0.038 + tr.age * 0.035, alpha);
          } else {
            slot.set(0, 0, 0.01, 0);
          }
        }
      }

      sky.position.copy(camera.position);
      sunLight.position.copy(camera.position).addScaledVector(sunDir, 60);
      sunLight.intensity = 0.35 + Math.max(0, Math.sin(sunElevation)) * 1.9;
      sunLight.color.copy(colorFromRgb(palette.glitter));
      hemiLight.color.copy(colorFromRgb(palette.skyHorizon));
      hemiLight.groundColor.copy(colorFromRgb(palette.seaDeep));
      hemiLight.intensity = palette.starAlpha > 0.3 ? 1.05 : 1.45;

      if (!skipRender) renderer.render(scene, camera);
    },
  };
}
