// Static assets live in public/ in two flavours:
//
//   * plain files - SVG wrappers, and anything else the browser can read as
//     text. These are copied into dist/ verbatim.
//   * "<name>.b64" sidecars - the base64 of a BINARY asset (PNG, WebP).
//     The sidecar exists because this repository is pushed through a
//     text-only GitHub transport: a raw PNG cannot be written as a file
//     body there, but its base64 can. scripts/generate-logo.py and
//     scripts/generate-icons.py write the sidecars; the build and the dev
//     server decode them back into the exact binary bytes, so dist/ ships
//     byte-for-byte the assets a binary push would have produced.
//
// The sidecars are the canonical form in git. Nothing in the repo depends
// on the raw binaries existing in the working tree - only dist/ consumes
// them, and only after this decode step.

import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";

export const B64_SUFFIX = ".b64";

/**
 * Copy public/ into dist/, decoding any base64 sidecar into its binary
 * asset on the way. The .b64 files themselves are not copied.
 */
export async function copyPublicAssets(publicDir = "public", distDir = "dist") {
  await mkdir(distDir, { recursive: true });
  let entries;
  try {
    entries = await readdir(publicDir);
  } catch {
    return; // no public/ directory - nothing to copy
  }
  for (const entry of entries) {
    if (entry.endsWith(B64_SUFFIX)) {
      const target = entry.slice(0, -B64_SUFFIX.length);
      const encoded = await readFile(`${publicDir}/${entry}`, "utf8");
      await writeFile(`${distDir}/${target}`, Buffer.from(encoded.trim(), "base64"));
    } else {
      await copyFile(`${publicDir}/${entry}`, `${distDir}/${entry}`);
    }
  }
}
