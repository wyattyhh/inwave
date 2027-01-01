import path from "node:path";

/**
 * Resolve the JS outputs a normal visitor must download for the entry to run:
 * the entry itself plus everything reachable through static `import-statement`
 * edges. Dynamic-import chunks (tune, audio, script-test, monkey) are lazy and
 * deliberately excluded.
 */
export function initialOutputs(metafile, entrySource) {
  const byAbs = new Map(
    Object.entries(metafile.outputs).map(([file, info]) => [path.resolve(file), info]),
  );
  const entries = [...byAbs.entries()].filter(([, info]) => info.entryPoint === entrySource);
  if (entries.length === 0) throw new Error(`no bundle output for entry ${entrySource}`);
  const seen = new Set();
  const queue = entries.map(([file]) => file);
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file) || !file.endsWith(".js")) continue;
    seen.add(file);
    const info = byAbs.get(file);
    if (!info) throw new Error(`metafile is missing static import target ${file}`);
    for (const imp of info.imports ?? []) {
      if (imp.kind === "import-statement") queue.push(path.resolve(imp.path));
    }
  }
  return seen;
}

/** Entry output file (e.g. dist/main.js) for a source entry point. */
export function entryOutput(metafile, entrySource) {
  const match = Object.entries(metafile.outputs).find(([, info]) => info.entryPoint === entrySource);
  if (!match) throw new Error(`no bundle output for entry ${entrySource}`);
  return match[0];
}

/**
 * Replace the `<!--inwave:modulepreload-->` marker in index.html with
 * `<link rel="modulepreload">` tags for the static chunk graph. The browser can
 * then fetch the entry chunk and its dependencies in parallel instead of
 * discovering them only after main.js has parsed.
 */
export function injectModulePreload(html, hrefs) {
  const links = hrefs.map((href) => `<link rel="modulepreload" href="${href}">`).join("\n");
  const marker = "<!--inwave:modulepreload-->";
  if (html.includes(marker)) return html.replace(marker, links);
  if (links.length === 0) return html;
  return html.replace("</head>", `${links}\n</head>`);
}
