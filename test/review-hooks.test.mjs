import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { MANGLE_PROPS, RESERVE_PROPS, PROP_MANGLE_OPTIONS } from "../scripts/build-config.mjs";

const ENTRY = `
class Sample {
  _secret = 7;
  read() { return this._secret; }
}
const sample = new Sample();
globalThis.__inwave = { v: sample.read() };
globalThis.__inwaveSeated = { ndc: {} };
globalThis.__inwaveSetSteps = (n) => n;
globalThis.__inwaveScript = { ok: true };
console.log(globalThis.__inwave.v, globalThis.__inwaveSeated, globalThis.__inwaveSetSteps, globalThis.__inwaveScript);
`;

async function minifyEntry(options) {
  const result = await build({
    stdin: { contents: ENTRY, loader: "js" },
    bundle: true,
    write: false,
    minify: true,
    format: "esm",
    target: "es2022",
    logLevel: "silent",
    ...options,
  });
  return result.outputFiles[0].text;
}

test("minified build preserves __inwave* review-hook properties", async () => {
  const out = await minifyEntry(PROP_MANGLE_OPTIONS);
  for (const name of ["__inwave", "__inwaveSeated", "__inwaveSetSteps", "__inwaveScript"]) {
    assert.ok(out.includes(name), `expected ${name} to survive minification:\n${out}`);
  }
  // Internal single-underscore properties are still mangled.
  assert.ok(!out.includes("_secret"), `expected _secret to be mangled:\n${out}`);
});

test("production build applies the shared property-mangle options", async () => {
  assert.deepEqual(PROP_MANGLE_OPTIONS, { mangleProps: MANGLE_PROPS, reserveProps: RESERVE_PROPS });
  const buildScript = await readFile("scripts/build.mjs", "utf8");
  assert.match(buildScript, /\.\.\.PROP_MANGLE_OPTIONS/);
  assert.match(buildScript, /from "\.\/build-config\.mjs"/);
});
