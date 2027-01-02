// Runs every test/*.test.mjs except soak tests, cross-platform (no shell
// command substitution, so it works in cmd, PowerShell and bash alike).
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

const tests = readdirSync("test")
  .filter((name) => name.endsWith(".test.mjs") && !name.includes("soak"))
  .sort()
  .map((name) => `test/${name}`);

const result = spawnSync(
  process.execPath,
  ["--test", "--test-concurrency=4", ...tests],
  { stdio: "inherit" },
);
if (result.error) throw result.error;
process.exit(result.status ?? 1);
