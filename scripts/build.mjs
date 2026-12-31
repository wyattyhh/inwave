import { build } from "esbuild";
import { copyFile, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { gzipSync } from "node:zlib";

// Owner-approved budget (decisions/2026-12-30-threejs.md):
// normal-visitor bundle gzip <= 300KB. The ?tune chunk is excluded
// from the initial bundle via dynamic import and counted separately.
export const BUDGET_GZIP_BYTES = 300 * 1024;

// Static public assets (favicon SVG/PNGs, apple-touch-icon, og-image) are
// copied verbatim into dist/ — they are browser/crawler-fetched files, not
// part of the JS gzip budget.
async function copyPublic() {
  try {
    for (const entry of await readdir("public")) {
      await copyFile(`public/${entry}`, `dist/${entry}`);
    }
  } catch {
    // no public/ directory — nothing to copy
  }
}

await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
await copyPublic();
const result = await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2022",
  splitting: true,
  outdir: "dist",
  entryNames: "[name]",
  metafile: true,
  logLevel: "info",
});
await copyFile("index.html", "dist/index.html");

let totalGzip = 0;
for (const [file, info] of Object.entries(result.metafile.outputs)) {
  if (!file.endsWith(".js")) continue;
  const raw = await readFile(file);
  const gz = gzipSync(raw, { level: 9 }).length;
  const isEntry = info.entryPoint === "src/main.ts";
  if (isEntry) totalGzip += gz;
  console.log(`${file}: ${(info.bytes / 1024).toFixed(1)}KB min, ${(gz / 1024).toFixed(1)}KB gzip${isEntry ? "" : " (lazy chunk, excluded from budget)"}`);
}
const html = await stat("dist/index.html");
console.log(`dist/index.html: ${(html.size / 1024).toFixed(1)}KB`);
console.log(`JS total: ${(totalGzip / 1024).toFixed(1)}KB gzip / budget ${(BUDGET_GZIP_BYTES / 1024).toFixed(0)}KB`);
if (totalGzip > BUDGET_GZIP_BYTES) {
  console.error("BUDGET EXCEEDED");
  process.exit(1);
}
