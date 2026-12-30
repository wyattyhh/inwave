import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("three is the only runtime dependency", async () => {
  const pkg = JSON.parse(await readFile("package.json", "utf8"));
  assert.deepEqual(Object.keys(pkg.dependencies), ["three"]);
});

test("build budget is the owner-approved 300KB gzip", async () => {
  const buildScript = await readFile("scripts/build.mjs", "utf8");
  assert.match(buildScript, /BUDGET_GZIP_BYTES = 300 \* 1024/);
});

test("index.html has no external assets", async () => {
  const html = await readFile("index.html", "utf8");
  const external = html.match(/(?:src|href)="https?:\/\/[^"]+"/g) ?? [];
  // The GitHub corner link is navigation, not an asset load.
  const assets = external.filter((s) => !s.includes("github.com/wyattyhh/inwave"));
  assert.deepEqual(assets, []);
});
