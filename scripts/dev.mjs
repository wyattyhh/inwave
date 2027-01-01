import { context } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";
import { copyPublicAssets } from "./public-assets.mjs";

await mkdir("dist", { recursive: true });
await copyFile("index.html", "dist/index.html");
// Static public assets (favicons, og-image) for the dev preview. Binary
// assets travel as base64 sidecars and are decoded by the same helper the
// production build uses, so the dev preview serves identical bytes.
await copyPublicAssets();

const ctx = await context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  splitting: true,
  outdir: "dist",
  entryNames: "[name]",
  sourcemap: true,
});
await ctx.watch();
const { port } = await ctx.serve({ servedir: "dist", port: 8000 });
console.log(`inwave dev server: http://127.0.0.1:${port}/`);
