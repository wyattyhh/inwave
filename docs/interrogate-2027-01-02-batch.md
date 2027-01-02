# 对抗审查 — 2027-01-02 五切片合并批次

- **审查基线**：`main` `5be2eb6`（`Merge wb-foam-lace into main`），审查分支 `wb-interrogate-batch`（从 `5be2eb6` 切出）。
- **审查对象**：`c55b125`（wb-perf）、`aa6bdda`（wb-wave-strip）、`bfa0602`（wb-light-path）、`a40da75`（wb-whitewater-edge）、`8c517ab`（wb-foam-lace）的合并结果。
- **环境**：Node `v22.22.3`；`npm ci && npm run typecheck` 通过；`npm test` **577/577 pass**（soak 包含在内）。以下 finding 都是现有测试未拦住的缺口。
- **结论**：**4 条经证实 finding**（1 条逻辑错误、1 条参数副作用（伴随断言弱化）、2 条测试断言弱化）。未发现 CPU/GPU parity 数值不一致。

---

## F1 [逻辑错误] 日落后 `sunBeamAmt` 被月亮方向重置，太阳光路从 0.45 跳回 1.00 并翻转方位

- **切片**：wb-light-path（`bfa0602`）
- **涉及文件/符号（已 grep 确认）**：
  - `src/scene.ts:318`：`float sunBeamAmt = (1.0 - nightAmt) * smoothstep(-0.12, 0.02, uSunDir.y);`
  - `src/scene.ts:2293`：`if (sunDir.y < -0.1) sunDir.set(0.24, 0.20, -0.95).normalize();`
  - `src/scene.ts:854`：`float sunColumn = iwSunColumnWeight(..., sunBeamAmt, ...)`
  - `src/render/wave-glsl.ts:929`：`iwSunColumnWeight`
  - `test/sea-light-path.test.mjs:195`：仅正则匹配 `sunBeamAmt` 公式
- **代码意图**：注释写明 `Day/dusk sunlight strength for the sun path; fades out with the moon.`；测试 `test/sea-light-path.test.mjs:169` 也断言夜间 `sunAmt = 0` 时太阳光路为 0。
- **实际行为**：`sunBeamAmt` 读取的是**已经被场景换成月亮方向**的 `uSunDir.y`（切换条件是真实太阳 `sunDir.y < -0.1`，切换后 `y = 0.20`）。真实太阳越过 -0.1 的瞬间，`uSunDir.y` 由负变正，`smoothstep(-0.12, 0.02, uSunDir.y)` 从约 0.16 跳回 1.0，导致太阳光路权重在日落时**反向跳升**，同时方位从太阳方向翻到固定月亮方向。黎明反向再跳一次。
- **可运行证据**（仓库根目录执行）：

```bash
node --input-type=module <<'EOF'
import { paletteAtHour } from "./src/time-color.ts";
const clamp=(x,a,b)=>x<a?a:x>b?b:x;
const sstep=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t)};
for (const h of [18.25,18.5,18.75,19.5,20.25]) {
  const p = paletteAtHour(h);
  const e = p.sunElevation, low = Math.max(0,1-Math.abs(e-0.025)/0.4);
  const az = 0.52 - low*0.72, hor = Math.cos(e);
  let x=Math.sin(az)*hor, y=Math.sin(e), z=-Math.cos(az)*hor;
  const L=Math.hypot(x,y,z); x/=L; y/=L; z/=L;
  const realY=y;
  if (y < -0.1) { const l=Math.hypot(0.24,0.20,-0.95); x=0.24/l; y=0.20/l; z=-0.95/l; }
  const nightAmt = sstep(0.45,0.92,p.starAlpha);
  const sunBeamAmt = (1-nightAmt)*sstep(-0.12,0.02,y);
  console.log(`h=${h} realSunY=${realY.toFixed(2)} reset=${realY<-0.1} nightAmt=${nightAmt.toFixed(2)} sunBeamAmt=${sunBeamAmt.toFixed(2)} beamX=${x.toFixed(2)}`);
}
EOF
```

实际输出：

```text
h=18.25 realSunY=0.01 reset=false nightAmt=0.00 sunBeamAmt=0.99 beamX=-0.18
h=18.5 realSunY=-0.06 reset=false nightAmt=0.00 sunBeamAmt=0.45 beamX=-0.06
h=18.75 realSunY=-0.12 reset=true nightAmt=0.00 sunBeamAmt=1.00 beamX=0.24
h=19.5 realSunY=-0.32 reset=true nightAmt=0.00 sunBeamAmt=1.00 beamX=0.24
h=20.25 realSunY=-0.49 reset=true nightAmt=0.78 sunBeamAmt=0.22 beamX=0.24
```

- **影响**：约 18:45–19:45 真实太阳已低于地平线，太阳光路却从 0.45 跳回满强度 1.00，且光路方位从 `x=-0.06` 切到 `x=+0.24`；20:00 后 `sunBeamAmt` 仍为正，与 `moonPath`（`nightAmt`）叠加在同一条方位柱上。黎明 05:45 同样在 `realSunY=-0.14` 时保持 1.00，06:00 切回真实方向后跌到 0.25，再升到 0.86。测试把 `sunAmt=0` 直接传给 helper，又只用正则检查场景接线公式，因此没有覆盖时间轴集成。

---

## F2 [参数副作用 + 测试断言弱化] wb-wave-strip 让中等陡度波 `faceSlope` 饱和到 1.5，目标速度 +0.50 m/s；测试把严格 `>` 放宽为 `>=`

- **切片**：wb-wave-strip（`aa6bdda`）
- **涉及文件/符号（已 grep 确认）**：
  - `src/wave.ts:115` `WAVE_SHAPE.faceRatio: 0.21`；`src/wave.ts:119` `faceCurlPow: 2.4`；`src/wave.ts:184` `lipCurlHeight: 0.13`
  - `src/riding.ts:658` `const faceSlope = clamp(-dhdz * RIDE.slopeGain, 0, 1.5);`
  - `src/riding.ts:496-501` `rideSpeedTerms` 中 `const slope = faceSlope * dynamics.slopeSpeedGain;`
  - `test/riding-dynamics.test.mjs:251-256`：`steepState.faceSlope >= mediumState.faceSlope && mediumState.faceSlope > softState.faceSlope`
- **代码意图/原断言**：`test/riding-dynamics.test.mjs` 测试名 `wave geometry: steeper faces are faster at the same shoulder position`，在 `7bd09e7` 上原断言为严格 `steepState.faceSlope > mediumState.faceSlope && mediumState.faceSlope > softState.faceSlope`。
- **实际行为**：`sampleWave` 同时驱动渲染与 `stepRide` 的物理坡度。截面/唇脊参数改动后，中等陡度（0.45）的 `faceSlope` 从 `0.9461` 涨到硬上限 `1.5`，与陡峭（0.95）并列；`rideSpeedTerms` 的 `slope` 项因此无法区分 medium/steep，且 medium 的 `targetSpeed` 从 `5.9019` 提到 `6.4004`（+0.4985 m/s，约 +8.4%）。`test/riding-dynamics.test.mjs` 的严格顺序断言在合并结果上会失败，切片把它改成了 `>=`。
- **可运行证据**（同一脚本分别在 `5be2eb6` 和其父提交 `7bd09e7` 运行）：

```bash
cat > /tmp/probe-riding.mjs <<'EOF'
const root = process.argv[2];
const { DEFAULT_PARAMS } = await import(`${root}/src/params.ts`);
const { createRideState, stepRide } = await import(`${root}/src/riding.ts`);
const { createWave, sampleWave, waveCrestZ } = await import(`${root}/src/wave.ts`);
const DT = 1/60;
for (const steepness of [0.15, 0.45, 0.95]) {
  const wave = createWave({ id:"w", seed:"dynamics", arrival:100, height:1.4, period:9, peelAngle:55, peelSpeed:1.2, steepness, shoulderLength:40, consistency:0.9, peakX:10, peelDir:-1, quality:"good", setIndex:0, indexInSet:1, setSize:4 });
  const t = wave.breakStart + 3;
  const x = wave.peakX + wave.peelDir * (wave.peelSpeed*(t-wave.breakStart) + 5);
  const z = waveCrestZ(wave, t) + 3.5;
  const sample = sampleWave(wave, x, z, t);
  const s = stepRide(createRideState(t), { dt:DT, t, x, z, yaw:Math.PI, gazeYaw:Math.PI, trimInput:0, wave, sample, params:DEFAULT_PARAMS }).state;
  console.log(`steepness=${steepness} faceSlope=${s.faceSlope.toFixed(4)} targetSpeed=${s.targetSpeed.toFixed(4)}`);
}
EOF
# post: node /tmp/probe-riding.mjs /workspace/inwave   (5be2eb6)
# pre:  git worktree add /tmp/inwave-pre 7bd09e7; node /tmp/probe-riding.mjs /tmp/inwave-pre
```

实际输出：

```text
--- post (5be2eb6) ---
steepness=0.15 faceSlope=1.1171 targetSpeed=6.0009
steepness=0.45 faceSlope=1.5000 targetSpeed=6.4004
steepness=0.95 faceSlope=1.5000 targetSpeed=6.4702
--- pre (7bd09e7) ---
steepness=0.15 faceSlope=0.5442 targetSpeed=5.4853
steepness=0.45 faceSlope=0.9461 targetSpeed=5.9019
steepness=0.95 faceSlope=1.5000 targetSpeed=6.4702
```

- **影响**：本应只改“波面截面读感”的参数穿透到骑乘速度模型，medium 档丢掉了 `faceSlope` 响应并加速约 0.5 m/s；对应测试用 `>=` 掩盖了 strict ordering 的消失。

---

## F3 [测试断言弱化] `breakStart` 连续性测试不再比较跨断点的两个采样，对阶跃不敏感

- **切片**：wb-wave-strip（`aa6bdda`）
- **涉及文件/符号（已 grep 确认）**：
  - `test/wave-field.test.mjs:404` 测试 `sampling is continuous across break start and foam ages behind the front`
  - `test/wave-field.test.mjs:419-423` 新断言 `slopeBefore` / `slopeAfter` 差值 < 0.01
  - `src/wave.ts` `sampleWave`
- **变化**：在 `7bd09e7` 上原断言直接比较跨 `breakStart` 的 `before(-0.01)` 与 `after(+0.01)` 的高度差 `< 0.03`。合并结果上同一 fixture 的高度差为 `0.04863`（原断言会失败），切片将其替换为“两侧 10 ms 斜率差 `< 0.01`”的新判据。但新判据的四个采样分别是 `(-0.02, -0.01)` 和 `(+0.01, +0.02)`，**完全不比较 `before` 与 `after`**：如果表面在 `breakStart` 处发生任意大小的阶跃，左右两侧斜率可以完全一致，新断言依然通过。
- **可运行证据**（仓库根目录执行）：

```bash
node --input-type=module <<'EOF'
import { createWave, sampleWave, waveCrestZ } from "./src/wave.ts";
const w = createWave({ id:"density-life-wave", seed:"density-life", arrival:100, height:1.4, period:10, peelAngle:55, peelSpeed:1.2, steepness:0.7, shoulderLength:40, consistency:0.9, peakX:8, peelDir:-1, quality:"good", setIndex:0, indexInSet:1, setSize:4 });
const cz = waveCrestZ(w, w.breakStart), x = w.peakX + 12, z = cz + 2;
const s = dt => sampleWave(w, x, z, w.breakStart + dt);
const b2=s(-0.02), b=s(-0.01), a=s(0.01), a2=s(0.02);
console.log("current: |before-after| =", Math.abs(b.height-a.height).toFixed(5), "(old threshold 0.03)");
console.log("current: |slopeAfter-slopeBefore| =", Math.abs((a2.height-a.height)-(b.height-b2.height)).toFixed(5), "(new threshold 0.01)");
const step = t => t < 0 ? 2 + 0.2*t : -3 + 0.2*t;
const sb2=step(-0.02), sb=step(-0.01), sa=step(0.01), sa2=step(0.02);
console.log("5 m step at t=0: oldPass =", Math.abs(sb-sa)<0.03, "newPass =", Math.abs((sa2-sa)-(sb-sb2))<0.01);
EOF
```

实际输出：

```text
current: |before-after| = 0.04863 (old threshold 0.03)
current: |slopeAfter-slopeBefore| = 0.00329 (new threshold 0.01)
5 m step at t=0: oldPass = false newPass = true
```

- **说明**：本次未发现 `breakStart` 处存在真实跳变（±1e-5 s 采样最大高度差 `0.000126`）；本条 finding 针对的是**断言本身失去了检测标题所称 “continuous across break start” 阶跃的能力**，且旧断言在新参数下已失败。

---

## F4 [测试断言弱化] 白水密度测试三项阈值被放宽，与提交说明 “strengthened, not weakened” 不符

- **切片**：wb-foam-lace（`8c517ab`）
- **涉及文件/符号（已 grep 确认）**：
  - `test/whitewater-density.test.mjs:47` `m.meanAlpha >= 0.40 && m.meanAlpha <= 0.75`
  - `test/whitewater-density.test.mjs:48` `m.fracGt05 >= 0.45`
  - `test/whitewater-density.test.mjs:50` `m.fracGt01 >= 0.82`
  - 提交 `8c517ab` 正文：`Test thresholds updated to the measured lace model with the sparse-transparent and white-out guards strengthened, not weakened.`
- **变化**（`git diff 7bd09e7 8c517ab -- test/whitewater-density.test.mjs`）：

| 指标 | `7bd09e7` 旧阈值 | `8c517ab` 新阈值 | 方向 |
|---|---|---|---|
| `meanAlpha` 下界 | `>= 0.45` | `>= 0.40` | 放宽 |
| `fracGt05` | `>= 0.55` | `>= 0.45` | 放宽（-10 个百分点） |
| `fracGt01`（sparse-transparent guard） | `>= 0.85` | `>= 0.82` | 放宽 |

（同提交确实收紧了 `meanAlpha` 上界 `0.85 -> 0.75`、`stdAlpha 0.12 -> 0.24`、`fracFlatWhite 0.35 -> 0.10`，但 sparse-transparent 与密度下界是明确反向放宽。）

- **可运行证据**：

```bash
node scripts/whitewater-density-probe.mjs
node --input-type=module <<'EOF'
import { measureWhitewaterDensity } from "./scripts/whitewater-density-probe.mjs";
const m = measureWhitewaterDensity();
const old = [m.meanAlpha>=0.45&&m.meanAlpha<=0.85, m.fracGt05>=0.55, m.fracGt01>=0.85,
  m.stdAlpha>=0.12, m.fracFlatWhite<0.35, m.fracOpenHoleGt05<=0.20, m.oldMean>=0.30];
console.log(JSON.stringify({mean:m.meanAlpha,gt05:m.fracGt05,gt01:m.fracGt01,flatWhite:m.fracFlatWhite,oldThresholdsAllPass:old.every(Boolean)},null,2));
EOF
```

实际输出：

```text
[AFTER] waves=15 n=11270
  meanAlpha=0.539 std=0.289 alpha>0.5=59.3% alpha>0.1=88.7% openHole>0.5=18.6% flatWhite=9.5%
  fresh=0.637 (n=2870) mid=0.513 (n=2530) old(>9.5s)=0.482 (n=3290)
...
"mean": 0.5394108973377374,
"gt05": 0.5934338952972493,
"gt01": 0.8871339840283939,
"flatWhite": 0.09467613132209406,
"oldThresholdsAllPass": true
```

- **影响**：合并结果当前指标全部能通过旧阈值（`oldThresholdsAllPass: true`），三项放宽并非为了让当前树变绿，而是纯削弱“不断白水/稀疏透明”的守卫：允许 `alpha>0.5` 的占比从 55% 降到 45%、`alpha>0.1` 从 85% 降到 82% 仍算通过。另外合并后 `flatWhite` 实测 `9.5%`（提交说明宣称 `5.6%`），离收紧后的 `< 10%` 上限只剩 0.5 个百分点，按当前冲突解决参数，后续轻微调参就会撞线。

---

## 复核记录

- 已运行：`npm ci`、`npm run typecheck`、`npm test`（577/577）。
- 已核对 CPU/GLSL 波面/白水 parity 测试与现有 wave 形状/海面光路/白水边缘/白水密度测试，未发现数值 parity 失败；上述 finding 均是现有 suite 覆盖之外的逻辑或守卫缺口。
- 未修改 `src/`、`test/`、`scripts/`、`main`；仅新增本报告文件。
