// skottc <in.skott> -o <out.rt> [--map <out.map.json>]
// Writes the .rt file and, beside it, `<name>.rt.map.json` (SourceMap v1).
// A transpile failure (incl. SKOTT-T900) throws before any file is written.
// The only file in this package allowed to import Node APIs.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { transpile, SUPPORTED_EDITION } from "./index.ts";

export function transpileToFiles(
  src: string,
  sourceName: string,
): { code: string; mapJson: string } {
  const { rt, map } = transpile(src, { file: sourceName, edition: SUPPORTED_EDITION });
  return { code: rt, mapJson: JSON.stringify(map, null, 2) + "\n" };
}

function main(argv: string[]): number {
  const args = argv.slice(2);
  let input: string | null = null;
  let output: string | null = null;
  let mapPath: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-o") output = args[++i] ?? null;
    else if (a === "--map") mapPath = args[++i] ?? null;
    else if (a !== undefined && !a.startsWith("-") && input === null) input = a;
    else throw new Error(`unexpected argument '${a}'`);
  }
  if (!input || !output) {
    console.error("[skottc] usage: skottc <in.skott> -o <out.rt> [--map <path>]");
    return 2;
  }
  const src = readFileSync(input, "utf8");
  // E02-S04 AC1: a classified rejection is a diagnostic, not a crash:
  // print `file:line:col CODE message` per diagnostic and exit 1,
  // writing nothing. Warnings (AC4) go to stderr; files still write.
  try {
    const result = transpile(src, { file: input, edition: SUPPORTED_EDITION });
    let failed = false;
    for (const d of result.diagnostics) {
      const line = `${d.file}:${d.span.startLine}:${d.span.startCol} ${d.code} ${d.message}`;
      if (d.severity === "error") {
        failed = true;
        console.error(line);
      } else {
        console.error(`warning: ${line}`);
      }
    }
    if (failed) return 1;
    const { code, mapJson } = transpileToFiles(src, input);
    writeFileSync(output, code);
    writeFileSync(mapPath ?? output + ".map.json", mapJson);
    return 0;
  } catch (err) {
    console.error("[skottc]", err);
    return 1;
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  try {
    process.exit(main(process.argv));
  } catch (err) {
    console.error("[skottc]", err);
    process.exit(1);
  }
}
