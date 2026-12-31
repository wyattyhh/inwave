import { context } from "esbuild";
import { copyFile, mkdir, readdir } from "node:fs/promises";

await mkdir("dist", { recursive: true });
await copyFile("index.html", "dist/index.html");
// Static public assets (favicons, og-image) for the dev preview.
try {
  for (const entry of await readdir("public")) {
    await copyFile(`public/${entry}`, `dist/${entry}`);
  }
} catch {
  // no public/ directory yet
}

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
