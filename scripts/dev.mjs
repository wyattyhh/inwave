import { context } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";

await mkdir("dist", { recursive: true });
await copyFile("index.html", "dist/index.html");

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
