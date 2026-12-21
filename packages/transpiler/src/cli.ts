// skottc <in.skott> -o <out.rt> [--map <out.map.json>]
// Writes the .rt file and, beside it, `<name>.rt.map.json` (SourceMap v1).
// A transpile failure (incl. SKOTT-T900) throws before any file is written.
// The only file in this package allowed to import Node APIs.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  collectRtImportRefs,
  resolveRtImports,
  RtImportError,
  transpile,
  SUPPORTED_EDITION,
  type RtImportRef,
  type TranspileResult,
} from "./index.ts";
import { DIAGNOSTIC_CODES } from "./diagnostics.ts";

/** `.rt` import paths declared by `using "<path>.rt";` in `src` (E02-S04 AC2). */
export function collectRtImports(src: string): string[] {
  return collectRtImportRefs(src).map((r) => r.path);
}

/**
 * Stage rt imports: resolve each against `fromDir` (the importing
 * file's directory is the root here — an import escaping it is
 * refused), read every file first (a missing/unreadable import
 * throws {@link RtImportError} at its `using` line before anything
 * is written), then copy byte-for-byte flattened to `<stem>.rt`
 * under `toDir` — beside the generated output, where the emitted
 * plain `mod <stem>;` resolves it at build time.
 * This is the one staging implementation shared with `skott check`
 * preparation (which stages via the same resolver into aux).
 */
export function stageRtImports(
  refs: readonly RtImportRef[],
  fromDir: string,
  toDir: string,
  skipDestAbs?: string,
): void {
  const resolved = resolveRtImports(refs, "", {
    rootAbs: resolve(fromDir),
    realpathSync: (p) => realpathSync(p),
  });
  const pending = resolved.map((r) => {
    let bytes: Buffer;
    try {
      bytes = readFileSync(join(fromDir, r.projectRelPath));
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      throw new RtImportError(
        "missing",
        r.path,
        r.line,
        `imported .rt file not readable: ${r.path} (${why})`,
      );
    }
    const stem = r.projectRelPath.split("/").pop()?.replace(/\.rt$/, "") ?? "";
    const to = join(toDir, `${stem}.rt`);
    // Same-stem import whose staged path is the generated output
    // itself: never overwrite the generated file with the import.
    return {
      to: skipDestAbs !== undefined && resolve(to) === resolve(skipDestAbs) ? null : to,
      bytes,
    };
  });
  for (const { to, bytes } of pending) {
    if (to === null) continue;
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, bytes);
  }
}

/**
 * Copy each imported `.rt` file from `fromDir` flattened to
 * `<stem>.rt` under `toDir` (the generated output dir), byte-for-byte,
 * so the plain `mod <stem>;` emitted for the import resolves at build
 * time. All sources are read first: a missing import throws before
 * anything is written.
 */
export function copyRtImports(imports: readonly string[], fromDir: string, toDir: string): void {
  stageRtImports(
    imports.map((p) => ({ path: p, line: 0 })),
    fromDir,
    toDir,
  );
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
  const refs = collectRtImportRefs(src);
  const rtImports = refs.map((r) => r.path);
  if (opts?.rtImportsToDir !== undefined) {
    stageRtImports(refs, dirname(resolve(sourceName)), opts.rtImportsToDir);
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
    // E02-S04 AC2: the emitted plain `mod <stem>;` declarations are only
    // usable if the imported .rt files sit beside the generated output.
    // Reading them first (inside stageRtImports) fails before any write,
    // with a SKOTT-T901 diagnostic at the `using` line.
    try {
      stageRtImports(
        collectRtImportRefs(src),
        dirname(resolve(input)),
        dirname(resolve(output)),
        resolve(output),
      );
    } catch (error) {
      if (error instanceof RtImportError) {
        const line = error.line >= 1 ? error.line : 1;
        console.error(`${input}:${line}:1 ${DIAGNOSTIC_CODES.RT_IMPORT_FILE} ${error.message}`);
        return 1;
      }
      throw error;
    }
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
