# M1 comparison — Lucy vs Kimi K3.2 Flash

Wyatt asked (2026-12-30): keep the current version, let Kimi K3.2 do
the same job, compare the result.

## Setup

- **Lucy version**: tag `m1-lucy`, branch `main`, preview at
  https://preview.inwave-d3e.pages.dev
- **Kimi version**: branch `kimi-m1`, preview at
  https://kimi.inwave-d3e.pages.dev
- Kimi received the same product spec and a fixed module contract
  (written by Lucy — orchestration is part of the comparison), then
  wrote `src/wave.ts`, `src/scene.ts`, `src/main.ts`, `src/tune.ts`
  in four parallel API calls. Lucy landed the files unchanged except
  mechanical strict-null fixes (32 type errors, 8 edit sites) and one
  retry after a 503 on the main.ts call.
- Credits: 4.95 total for the Kimi implementation.

## Objective metrics

| Metric | Lucy | Kimi |
|---|---|---|
| Source lines | 1,194 | 1,228 |
| Bundle gzip (entry) | 148.5KB | 149.9KB |
| Typecheck as delivered | green | 32 strict-null errors |
| Unit tests | 19 passing | none written |
| Files | 9 modules | 4 modules |

## Visual comparison (browser inspection, same seed, noon, 16s wait)

- **Sea**: Lucy wins narrowly — deeper teal, more contrast; Kimi's
  lighter turquoise is cheerful but flatter. Both too textureless.
- **Glitter**: Lucy wins decisively — dense sparkle path; Kimi's sea
  is essentially glitter-free and lifeless.
- **Board**: split — Kimi wins size/composition and curved outline;
  Lucy wins surface detail (wax speckle, stripe). Lucy's board reads
  oversized and plank-like in frame.
- **Arms/hands**: Lucy wins clearly — smooth and organic; Kimi's hand
  is blocky, plank-fingered, mannequin-like.
- **Wave readability**: neither — at this timestamp both show flat
  water with only a distant foam smear. Shared biggest problem:
  a readable wave must be present far more of the time.
- **Overall**: Lucy version ahead on depth and believability; Kimi
  version cleaner and tidier but emptier and cruder.

**Wyatt's verdict (2026-12-30): Kimi did the better job — its wave
is more realistic. Kimi's implementation becomes the main base**
(Lucy version preserved at tag `m1-lucy`). His one correction: the
board was off — render it like his reference funboard photo (full
rounded nose, pinline, thin stringer, small logo), and the nose
always stays on the water; it only goes under for a duck dive,
turtle roll, or nose dive. Applied: outline/deck rebuilt from the
reference, nose rocker, nose-clearance constraint in stepBoard with
a regression test. Note the Kimi board had also been mounted
backwards (nose toward the camera); fixed.
