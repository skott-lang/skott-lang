import type { Diagnostic } from "@skott-lang/protocol";
import { parseSource } from "./parser.ts";
import { emit } from "./emitter.ts";
import type { Item } from "./ast.ts";

/** Skott transpiler (lexer, parser, AST, emitter). Zero runtime deps. */
export const PACKAGE_NAME = "@skott-lang/transpiler" as const;
/** Local copy of SCHEMA_VERSION; equality with @skott-lang/protocol is asserted by tests. */
export const SCHEMA_VERSION = 1 as const;

/** The only grammar edition this transpiler accepts (E02-S03 owns the CLI exit-2 surface). */
export const SUPPORTED_EDITION = "0.1" as const;

export interface TranspileOptions {
  /** Project-relative .skott path, recorded in the map and in error messages. */
  file: string;
  /** Grammar edition, e.g. "0.1" (distinct from the compiler rev pin). */
  edition: string;
}

/**
 * Chunk-level line map (the spike format; token-range SourceMapV1 is a
 * separate M1 story). `lines["<rt line>"] = <skott line>`, both 1-based.
 */
export interface LineMap {
  version: 1;
  source: string;
  lines: Record<string, number>;
}

/** Construct census of the parsed file, feeding the grammar-coverage table (E02-S03). */
export interface Coverage {
  /** Top-level and nested item kinds (`fn`, `record`, `enum`, ...) -> count. */
  constructs: Record<string, number>;
}

export interface TranspileResult {
  rt: string;
  map: LineMap;
  diagnostics: Diagnostic[];
  coverage: Coverage;
}

function countConstructs(items: readonly Item[], into: Record<string, number>): void {
  for (const item of items) {
    into[item.k] = (into[item.k] ?? 0) + 1;
    if (item.k === "trait" || item.k === "impl") countConstructs(item.items, into);
    if (item.k === "mod" && item.items !== null) countConstructs(item.items, into);
  }
}

/**
 * Transpile one Skott source to Rattle `.rt` text.
 *
 * Pure (no I/O, no Node APIs). `diagnostics` is empty on success; invalid
 * input fails closed by throwing the parser's typed `ParseError`/`LexError`
 * (carrying the 1-based line) — never a partial emission. Populating
 * structured diagnostics for parse failures is E02-S05 territory.
 */
export function transpile(src: string, opts: TranspileOptions): TranspileResult {
  if (typeof src !== "string") {
    throw new TypeError(`[transpile ${opts.file}] src must be a string`);
  }
  if (opts.file.trim() === "") {
    throw new Error("[transpile] opts.file must be a non-empty path");
  }
  if (opts.edition.trim() === "") {
    throw new Error(
      `[transpile ${opts.file}] opts.edition must be a non-empty string (supported: ${SUPPORTED_EDITION})`,
    );
  }
  if (opts.edition !== SUPPORTED_EDITION) {
    // Grammar edition (distinct from the compiler rev pin): anything but the
    // one supported edition is a usage error naming the supported edition.
    throw new Error(
      `[transpile ${opts.file}] unsupported opts.edition ${JSON.stringify(opts.edition)} (supported: ${SUPPORTED_EDITION}); edit skott.toml [language].edition`,
    );
  }
  const ast = parseSource(src);
  const { code, lineMap } = emit(ast);
  const constructs: Record<string, number> = {};
  countConstructs(ast.items, constructs);
  return {
    rt: code,
    map: { version: 1, source: opts.file, lines: lineMap },
    diagnostics: [],
    coverage: { constructs },
  };
}
