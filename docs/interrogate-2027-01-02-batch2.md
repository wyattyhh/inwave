# Adversarial interrogate — 2027-01-02 second merge batch

- **Review baseline**: `main` `67e6181` (`Rule: every push to main is followed by a preview deploy`), branch `wb-interrogate-batch2` cut from it.
- **Review targets** (three merges on `main`, all three reviewed vs their first parents):
  - `a98057a` (`Merge wb-crest-spray into main`, slice commit `4e12424`) — crest spray display layer.
  - `10ed44f` (`Merge wb-continuity-guard into main`, slice commit `80d8eda`) — restores F3+F4 guards from `interrogate-2027-01-02-batch.md`.
  - `2ca124a` (`Merge wb-faceslope-decouple into main`, slice commit `f63043d`) — fixes F2 slope saturation.
- **Environment / baseline verification**: Node `v22.22.3`; `npm ci && npm run typecheck` clean; `npm run build` 261.1 KB gzip / 300 KB budget; full `seaFragment` compiled cleanly by `glslangValidator -S frag` (GLSL ES 1.00 + `GL_OES_standard_derivatives` + Three.js `cameraPosition` / colorspace stub). Targeted suites for the three slices pass on `main`: `test/crest-spray.test.mjs`, `test/wave-field.test.mjs`, `test/whitewater-density.test.mjs`, `test/riding-dynamics.test.mjs` **39/39**. On `2ca124a` (the tree right after all three merges, before the later body/steering merge), those four plus `test/soak-invariants.test.mjs` pass **45/45**. Current `main` has **24 pre-existing failures** (`npm test` 653/677) from later body/steering commits — arm/hand/leg clipping, `soak: yaw angular velocity stays within the movement law limits`, and real-WebGL context creation in this sandbox. `test/soak-invariants.test.mjs` passes 6/6 on both `10ed44f` and `2ca124a`, so those failures are not caused by this batch.
- **Conclusion**: **3 verified findings** — 2 real display-layer bugs in `wb-crest-spray`, 1 asymmetric (still-weakened) restored guard in `wb-continuity-guard`. `wb-faceslope-decouple` is clean and strengthens its assertions; the F4 restoration is exact. No shader compile/type error, CPU/GPU parity error, or gameplay-logic regression in this batch. No `src/`, `test/` or `scripts/` file was modified by the review.

---

## F1 [real bug] `smax` zero-inflation paints a global mist + droplet haze over the whole sea

- **Slice**: `wb-crest-spray` (`4e12424`, merged in `a98057a`).
- **Locations**: `src/scene.ts:341-342,416-417,753-759`; `src/render/wave-glsl.ts:292-295` (`smax` definition), `793` (`iwCrestSpray`).
- **Intent**: the slice commits "a torn mist band hugging the front ... plus a sparse droplet grain always masked by that mist", "never free speckle on open water", "so it never reads as snow or hides the wave face". `test/crest-spray.test.mjs` asserts `dropFree === 0` and `r.y <= r.x + 0.02` on the standalone helper.
- **Actual behaviour**: the per-wave accumulation uses the same polynomial smooth max as the lip/curl cues:

  ```glsl
  crestSprayMist = smax(crestSprayMist, sprayIn.x, 0.10);
  crestSprayDrop = smax(crestSprayDrop, sprayIn.y, 0.06);
  ```

  `smax(0, 0, k) = k/4` — it is **not zero-preserving**. Unlike `lipCore` / `curlPocket` / `peakAccent`, which feed `smoothstep(0.22,0.78,...)`, `smoothstep(0.12,0.60,...)` etc. that erase the floor, `crestSprayMist` and `crestSprayDrop` go **straight into `col = mix(...)`** with only `sprayGate = (1.0 - foamAlpha) * (1.0 - 0.85 * camInFoam)`. On open water `foamAlpha == 0` (`fleck *= smoothstep(0.05, 0.22, foamField)`), so `sprayGate == 1`: every pixel with **zero raw spray** receives a uniform mist + droplet white wash that grows with the number of active waves (approaching `k` per channel). This also breaks the "droplets always ride mist" invariant at the compositing stage: droplets are painted where no mist band exists.
- **Repro** (repo root; feed the exact `iwCrestSpray` output for `behindFront = -99`, i.e. no band, through the shader's `smax` chain):

  ```bash
  node --input-type=module <<'EOF'
  import { seaDisplayGlsl } from "./src/render/wave-glsl.ts";
  import { glslToJs } from "./test/glsl-eval.mjs";
  const V2=(x,y)=>({x,y:y??x}),V4=(x,y,z,w)=>({x,y,z,w}),clamp=(x,a,b)=>x<a?a:x>b?b:x,mix=(a,b,t)=>a+(b-a)*t,ss=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t)},smax=(a,b,k)=>{const h=clamp(0.5+0.5*(a-b)/Math.max(k,1e-4),0,1);return mix(b,a,h)+k*h*(1-h)};
  const js=glslToJs(seaDisplayGlsl());
  const f=new Function("V2","V4","clamp","mix","smoothstep","max","min","abs","sqrt","floor","fract","exp","sin","cos","dot","length","pow","tan",js+"\nreturn { iwCrestSpray };")(V2,V4,clamp,mix,ss,Math.max,Math.min,Math.abs,Math.sqrt,Math.floor,x=>x-Math.floor(x),Math.exp,Math.sin,Math.cos,(a,b)=>a.x*b.x+a.y*b.y,(v)=>Math.hypot(v.x,v.y,v.z??0),Math.pow,Math.tan);
  const zero=f.iwCrestSpray(-99,0,0.75,2.4,1,V2(0,0),12,0.04,12,0,0);
  let mist=0,drop=0;
  for(let n=1;n<=8;n++){mist=smax(mist,zero.x,0.10);drop=smax(drop,zero.y,0.06);if(n===1||n===8)console.log(`n=${n} raw=(${zero.x},${zero.y}) -> crestSprayMist=${mist.toFixed(4)} crestSprayDrop=${drop.toFixed(4)}`);}
  EOF
  ```

  Output:

  ```text
  n=1 raw=(0,0) -> crestSprayMist=0.0250 crestSprayDrop=0.0150
  n=8 raw=(0,0) -> crestSprayMist=0.0700 crestSprayDrop=0.0420
  ```

- **Impact**: with 8 active waves (`MAX_WAVES = 8`), 7.0% mist + 4.2% near-white droplets are blended into every calm-water pixel. At noon deep sea (`uSeaDeep = (0.010, 0.135, 0.255)`, `uFoam ≈ (0.930, 0.950, 0.910)`), this lifts linear RGB to `(0.100, 0.213, 0.316)` — a 10× red lift across the entire open ocean, washing out the deep-sea contrast the sea-light-path work established. At night it adds a cool veil everywhere. A grid probe over the real opening wave field at `t = 0/6/12` found 99.1–99.2% of sampled sea pixels with zero raw spray, yet `crestSprayMist >= 0.025` on all of them.
- **Why tests missed it**: `test/crest-spray.test.mjs` evaluates `iwCrestSpray` standalone (returns exact `0` outside the band) and only does string matching on `sprayGate`; it never evaluates the `smax` accumulation or the composited colour.
- **Fix direction (owner slice)**: use a zero-preserving smooth max (`s = max(a,b); smax = s + ...` only when both are positive, or subtract `k/4` floor / threshold the accumulators as `lipCore` does), or accumulate with `max`, and add a numeric compositing-level test on real wave uniforms that asserts `crestSprayMist == 0 && crestSprayDrop == 0` where every `iwCrestSpray` call returns `0`.

---

## F2 [real bug] Spray ignores `uWaveFade`: full-strength mist on the calm first frame

- **Slice**: `wb-crest-spray` (`4e12424`, merged in `a98057a`).
- **Locations**: `src/scene.ts:413-417,753-759`; `src/main.ts:355-358` (`waveFadeAt`); `src/scene.ts:442-444` (`foamField`/`faceField`/`crestField` all multiplied by `uWaveFade`).
- **Intent**: `AGENTS.md` performance/first-frame rule: "First frame is calm sea + prone surfer; the wave system fades in after"; `waveFadeAt(0) = 0` in normal play, fading over `WAVE_FADE_IN_SECONDS`. The sea fragment shader fades `foamField`, `faceField`, `crestField` and `camFoam` by `uWaveFade`.
- **Actual behaviour**: `sprayAlive = alive * smoothstepGlsl(0.0, 1.2, uTime - misc.y)` reads raw, unfaded `sw.x`, and `crestSprayMist` / `crestSprayDrop` are never multiplied by `uWaveFade`. The opening wave's `breakStart` is `-0.975 s` (already breaking at page open), so at `t = 0` spray is live while wave height and foam are faded to zero.
- **Repro** (repo root):

  ```bash
  node --input-type=module <<'EOF'
  import { WaveField } from "./src/wave.ts";
  import { DEFAULT_PARAMS } from "./src/params.ts";
  import { waveFadeAt } from "./src/main.ts";
  import { glslToJs } from "./test/glsl-eval.mjs";
  import { waveFieldGlsl, seaDisplayGlsl, packWaves } from "./src/render/wave-glsl.ts";
  const V2=(x,y)=>({x,y:y??x}),V4=(x,y,z,w)=>({x,y,z,w}),clamp=(x,a,b)=>x<a?a:x>b?b:x,mix=(a,b,t)=>a+(b-a)*t,ss=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t)};
  const js=glslToJs(waveFieldGlsl()+"\n"+seaDisplayGlsl());
  const f=new Function("V2","V4","clamp","mix","smoothstep","max","min","abs","sqrt","floor","fract","exp","sin","cos","dot","length","pow","tan",js+"\nreturn { sampleWaveGlsl, waveInfoGlsl, waveVisibilityGlsl, waveTruncGlsl, waveSpeedGlsl, iwCrestSpray };")(V2,V4,clamp,mix,ss,Math.max,Math.min,Math.abs,Math.sqrt,Math.floor,x=>x-Math.floor(x),Math.exp,Math.sin,Math.cos,(a,b)=>a.x*b.x+a.y*b.y,(v)=>Math.hypot(v.x,v.y,v.z??0),Math.pow,Math.tan);
  const t=0,p=packWaves(new WaveField(DEFAULT_PARAMS,"inwave").activeWavesAt(t));
  const o=0,core=V4(p.core[o],p.core[o+1],p.core[o+2],p.core[o+3]),peel=V4(p.peel[o],p.peel[o+1],p.peel[o+2],p.peel[o+3]),misc=V4(p.misc[o],p.misc[o+1],p.misc[o+2],p.misc[o+3]);
  let best={mist:0};
  for(let x=-40;x<=40;x+=0.5) for(let z=-50;z<=40;z+=0.5){
    const sw=f.sampleWaveGlsl(core,peel,misc,1,V2(x,z),t),inf=f.waveInfoGlsl(core,peel,misc,1,V2(x,z),t);
    const spd=f.waveSpeedGlsl(core.z),crestZ=spd*(t-core.x),dz=z-crestZ;
    const alive=ss(0.05,0.40,sw.x)*f.waveVisibilityGlsl(core,peel,misc,crestZ)*f.waveTruncGlsl(dz,spd*core.z);
    const sprayAlive=alive*ss(0,1.2,t-misc.y),along=misc.z*(x-peel.x);
    const r=f.iwCrestSpray(inf.y,along,core.w,peel.z,sprayAlive,V2(x,z),t,0.04,12,0,0);
    if(r.x>best.mist) best={x,z,mist:r.x,sprayAlive};
  }
  console.log("uWaveFade at t=0 (normal play) =",waveFadeAt(0),"; peak spray at t=0 =",best);
  EOF
  ```

  Output:

  ```text
  uWaveFade at t=0 (normal play) = 0 ; peak spray at t=0 = { x: 18.5, z: -50, mist: 0.34, sprayAlive: 0.9076561494279111 }
  ```

- **Impact**: during the 0.8 s fade-in, a bright 0.34-alpha mist band (plus the F1 global floor) appears on a geometrically flat, foam-free sea — a visible pop when `uWaveFade` reaches 1 does not change the spray at all.
- **Fix direction**: multiply `crestSprayMist` and `crestSprayDrop` by `uWaveFade` alongside `foamField`/`faceField`/`crestField`, and add a `uWaveFade = 0` assertion in the scene-level spray test.

---

## F3 [weakened assertion] Restored F3 break-continuity guard is asymmetric: downward steps up to ~0.097 m still pass

- **Slice**: `wb-continuity-guard` (`80d8eda`, merged in `10ed44f`).
- **Locations**: `test/wave-field.test.mjs:420-433`; commit message of `80d8eda`.
- **Intent / claim**: restore the cross-breakpoint height comparison lost in `aa6bdda`. Commit `80d8eda` claims the new `0.05` bound gives "guaranteed detection of true steps >= ~0.085 m; same-sign smaller steps also trip it" and the code comment repeats "fails on any true step >= ~0.085 m of wall height".
- **Actual behaviour**: on the fixture, legitimate crest translation gives `before.height = 10.704014`, `after.height = 10.752643` (`+0.048629` over the 20 ms window), and `|slopeAfter - slopeBefore| = 0.00329`. A **downward** step of size `d` at `breakStart` subtracts from `after` (and `after2`), leaving the slope pair unchanged and bringing `|after - before|` closer to zero. Both guards therefore **pass for every downward step from 0 up to ~0.0973 m** (on a 1.4 m wave: ~7% of wave height). The claim ">= ~0.085 m guaranteed" holds only for positive steps; the guard is roughly 70× more permissive in the negative direction than the positive (~1.4 mm).
- **Repro** (repo root):

  ```bash
  node --input-type=module <<'EOF'
  import { createWave, sampleWave, waveCrestZ } from "./src/wave.ts";
  const w=createWave({id:"density-life-wave",seed:"density-life",arrival:100,height:1.4,period:10,peelAngle:55,peelSpeed:1.2,steepness:0.7,shoulderLength:40,consistency:0.9,peakX:8,peelDir:-1,quality:"good",setIndex:0,indexInSet:1,setSize:4});
  const cz=waveCrestZ(w,w.breakStart),x=w.peakX+12,z=cz+2,s=dt=>sampleWave(w,x,z,w.breakStart+dt);
  const b2=s(-0.02),b=s(-0.01),a=s(0.01),a2=s(0.02);
  console.log("current: |after-before| =",Math.abs(a.height-b.height).toFixed(5),"(bound 0.05)","|slopeAfter-slopeBefore| =",Math.abs((a2.height-a.height)-(b.height-b2.height)).toFixed(5),"(bound 0.01)");
  const step=-0.05, ah=a.height+step, a2h=a2.height+step;
  console.log(`injected ${step} m downward step at breakStart: |after-before| =`,Math.abs(ah-b.height).toFixed(5),"< 0.05 ->",Math.abs(ah-b.height)<0.05,"; slope diff =",Math.abs((a2h-ah)-(b.height-b2.height)).toFixed(5),"< 0.01 ->",Math.abs((a2h-ah)-(b.height-b2.height))<0.01);
  EOF
  ```

  Output:

  ```text
  current: |after-before| = 0.04863 (bound 0.05) |slopeAfter-slopeBefore| = 0.00329 (bound 0.01)
  injected -0.05 m downward step at breakStart: |after-before| = 0.00137 < 0.05 -> true ; slope diff = 0.00329 < 0.01 -> true
  ```

- **Impact**: the restored guard still cannot certify "continuous across break start" for a 5 cm downward wall-height pop; the claim of symmetric `>= 0.085 m` detection is false.
- **Fix direction**: anchor the cross-boundary comparison to a one-sided linear extrapolation from the pre-break slope, e.g. `|after.height - (before.height + 2 * slopeBefore)| < 0.01` (residual `0.00294` on the real fixture, `0.05294` for a `-0.05` m step, `0.04706` for `+0.05` m), so translation is admitted without cancelling a step of either sign.

---

## Verified clean (dropped / no finding)

- **Real GLSL compile**: full `seaFragment` with `waveFieldGlsl + seaDisplayGlsl + RIDE_GLSL` compiles clean under `glslangValidator -S frag`; the `iwCrestSpray` signature and all 11 call arguments (`inf.y`, `along`, `core.w`, `peel.z`, `sprayAlive`, `vWorld.xz`, `uTime`, `pixelWorld`, `vViewDist`, `nightAmt`, `lowSunAmt`) match their packed uniform meanings. No repeat of the earlier `vec4`/`float` shader compile break.
- **`wb-faceslope-decouple` (`f63043d`)**: `RIDE.slopeGain 2.4 -> 1.3` restores the pre-`wb-wave-strip` calibration on the F2 fixture — `soft 0.6051 / 5.5401`, `medium 0.9453 / 5.9012`, `steep 1.5000 / 6.4702` (pre-regression `7bd09e7`: `0.5442 / 5.4853`, `0.9461 / 5.9019`, `1.5000 / 6.4702`). Strict `>` ordering plus adjacent-pair margins and `mediumState.targetSpeed < 6.0` are genuine strengthening. `scripts/ride-duration-probe.mjs` good-wave median `10.892 s` (target >= 10 s), zero lost-face exits.
- **`wb-continuity-guard` F4 restoration**: `meanAlpha >= 0.45`, `fracGt05 >= 0.55`, `fracGt01 >= 0.85` are the exact pre-`8c517ab` thresholds; current probe measures `0.539 / 59.3% / 88.7%` and passes all tighter bounds. `stdAlpha >= 0.24`, `fracFlatWhite < 0.10` retained. No weakening here.
- **Dead parameter** `lowSunAmt` in `iwCrestSpray` (used only in `scene.ts` spray tinting) and the `0.5 m ahead` vs `3.2 m ahead` wording difference between commit `4e12424` and the GLSL doc comment are style/documentation nits, not proven bugs; dropped per the AGENTS.md interrogate rule.
