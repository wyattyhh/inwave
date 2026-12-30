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

## Visual comparison

Pending browser inspection (same seed, noon, 16s wait) and Wyatt's
own playtest on his phone — his verdict decides.
