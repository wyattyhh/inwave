import { build } from "esbuild";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { copyPublicAssets } from "./public-assets.mjs";
import { entryOutput, initialOutputs, injectModulePreload } from "./bundle-report.mjs";

// Owner-approved budget (decisions/2026-12-30-threejs.md):
// normal-visitor bundle gzip <= 300KB. The budget counts the whole initial
// static graph (entry + every chunk it statically imports, e.g. three.js);
// lazy chunks (?tune, audio, script-test, monkey) are excluded and reported
// separately so the honest first-load cost is visible.
export const BUDGET_GZIP_BYTES = 300 * 1024;
const LAZY_ENTRIES = ["src/tune.ts", "src/audio.ts", "src/script-test.ts", "src/monkey.ts"];

// Static public assets (favicon SVG/PNGs, apple-touch-icon, og-image) are
// copied into dist/ — they are browser/crawler-fetched files, not part of
// the JS gzip budget. Binary assets travel in the repo as base64 sidecars
// (public/<name>.b64) because the repository is pushed through a text-only
// GitHub transport; they are decoded back to their exact bytes here.

await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
await copyPublicAssets();
const result = await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  minify: true,
  // Shorten underscore-prefixed internal properties (three.js private fields).
  // Public/DOM API property names never start with "_", and every access to a
  // mangled name lives inside this bundle, so the rename is consistent.
  mangleProps: /^_/,
  format: "esm",
  target: "es2022",
  splitting: true,
  outdir: "dist",
  entryNames: "[name]",
  metafile: true,
  logLevel: "info",
});

const mainOutput = entryOutput(result.metafile, "src/main.ts");
const initial = initialOutputs(result.metafile, "src/main.ts");

// Guard the lazy-chunk contract: audio / tune / script-test / monkey must
// never creep into the initial static graph.
for (const source of LAZY_ENTRIES) {
  for (const [file, info] of Object.entries(result.metafile.outputs)) {
    if (info.entryPoint === source && initial.has(path.resolve(file))) {
      throw new Error(`${source} is statically linked into the initial bundle (${file})`);
    }
  }
}

let initialGzip = 0;
let initialRaw = 0;
let lazyGzip = 0;
let lazyRaw = 0;
const preloadHrefs = [];
const rows = [];
for (const [file, info] of Object.entries(result.metafile.outputs)) {
  if (!file.endsWith(".js")) continue;
  const abs = path.resolve(file);
  const raw = await readFile(abs);
  const gz = gzipSync(raw, { level: 9 }).length;
  const isInitial = initial.has(abs);
  if (isInitial) {
    initialGzip += gz;
    initialRaw += raw.length;
    if (abs !== path.resolve(mainOutput)) preloadHrefs.push(`./${path.basename(file)}`);
  } else {
    lazyGzip += gz;
    lazyRaw += raw.length;
  }
  rows.push({ file, raw, gz, isInitial, entry: info.entryPoint ?? "" });
}
rows.sort((a, b) => Number(b.isInitial) - Number(a.isInitial) || b.gz - a.gz);
for (const row of rows) {
  const tag = row.isInitial ? "initial" : `lazy${row.entry ? ` ${path.basename(row.entry)}` : ""}`;
  console.log(
    `dist/${path.basename(row.file)}: ${(row.raw.length / 1024).toFixed(1)}KB min, ${(row.gz / 1024).toFixed(1)}KB gzip (${tag})`,
  );
}

const htmlSrc = await readFile("index.html", "utf8");
const htmlOut = injectModulePreload(htmlSrc, preloadHrefs);
await writeFile("dist/index.html", htmlOut);
const htmlStat = await stat("dist/index.html");
const htmlGz = gzipSync(htmlOut, { level: 9 }).length;
console.log(`dist/index.html: ${(htmlStat.size / 1024).toFixed(1)}KB (${(htmlGz / 1024).toFixed(1)}KB gzip), ${preloadHrefs.length} modulepreload`);
console.log(
  `JS initial graph: ${(initialGzip / 1024).toFixed(1)}KB gzip (${(initialRaw / 1024).toFixed(1)}KB min) / budget ${(BUDGET_GZIP_BYTES / 1024).toFixed(0)}KB`,
);
console.log(`JS lazy chunks: ${(lazyGzip / 1024).toFixed(1)}KB gzip (${(lazyRaw / 1024).toFixed(1)}KB min), excluded from budget`);
console.log(`JS total: ${(initialGzip / 1024).toFixed(1)}KB gzip / budget ${(BUDGET_GZIP_BYTES / 1024).toFixed(0)}KB`);
if (initialGzip > BUDGET_GZIP_BYTES) {
  console.error("BUDGET EXCEEDED");
  process.exit(1);
}
