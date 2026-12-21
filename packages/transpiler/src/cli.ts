// skottc <in.skott> -o <out.rt> [--map <out.map.json>]
// Writes the .rt file and, beside it, `<name>.rt.map.json` (SourceMap v1).
// A transpile failure (incl. SKOTT-T900) throws before any file is written.
// The only file in this package allowed to import Node APIs.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { transpile, SUPPORTED_EDITION, type TranspileResult } from "./index.ts";
import { parseSource } from "./parser.ts";
import type { Item } from "./ast.ts";

/** `.rt` import paths declared by `using "<path>.rt";` in `src` (E02-S04 AC2). */
export function collectRtImports(src: string): string[] {
  const paths: string[] = [];
  const walk = (items: readonly Item[]): void => {
    for (const item of items) {
      if (item.k === "rtImport" && !paths.includes(item.path)) paths.push(item.path);
      if (item.k === "mod" && item.items !== null) walk(item.items);
      if (item.k === "trait" || item.k === "impl") walk(item.items);
    }
  };
  walk(parseSource(src).items);
  return paths;
}

/**
 * Copy each imported `.rt` file from `fromDir` to the same relative path
 * under `toDir` (the generated output dir), byte-for-byte, so the module
 * declaration emitted for the import resolves at build time. All sources
 * are read first: a missing import throws before anything is written.
 */
export function copyRtImports(imports: readonly string[], fromDir: string, toDir: string): void {
  const pending = imports.map((p) => ({
    from: join(fromDir, p),
    to: join(toDir, p),
    bytes: readFileSync(join(fromDir, p)),
  }));
  for (const { to, bytes } of pending) {
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, bytes);
  }
}

export function filesFromResult(result: TranspileResult): { code: string; mapJson: string } {
  return { code: result.rt, mapJson: JSON.stringify(result.map, null, 2) + "\n" };
}

export interface TranspileToFilesOptions {
  /** When set (with `rtImportsToDir`), imported `.rt` files are copied from the source file's directory to this directory. */
  rtImportsToDir?: string;
}

export function transpileToFiles(
  src: string,
  sourceName: string,
  opts?: TranspileToFilesOptions,
): { code: string; mapJson: string; rtImports: string[] } {
  const result = transpile(src, { file: sourceName, edition: SUPPORTED_EDITION });
  const rtImports = collectRtImports(src);
  if (opts?.rtImportsToDir !== undefined) {
    copyRtImports(rtImports, dirname(resolve(sourceName)), opts.rtImportsToDir);
  }
  return { ...filesFromResult(result), rtImports };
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
    // Reuse the first transpile result (no second transpile for the map).
    const { code, mapJson } = filesFromResult(result);
    // E02-S04 AC2: the emitted `#[path] mod <stem>;` declarations are only
    // usable if the imported .rt files sit beside the generated output.
    // Reading them first (inside copyRtImports) fails before any write.
    const rtImports = collectRtImports(src);
    copyRtImports(rtImports, dirname(resolve(input)), dirname(resolve(output)));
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
