import type { Diagnostic, SourceMapV1 } from "@skott-lang/protocol";
import { parseSource } from "./parser.ts";
import { assertContractPreservation, emit } from "./emitter.ts";
import { sha256Hex } from "./sha256.ts";
import type { Item } from "./ast.ts";

/** Skott transpiler (lexer, parser, AST, emitter). Zero runtime deps. */
export const PACKAGE_NAME = "@skott-lang/transpiler" as const;
/** Local copy of SCHEMA_VERSION; equality with @skott-lang/protocol is asserted by tests. */
export const SCHEMA_VERSION = 1 as const;

/** The only grammar edition this transpiler accepts (E02-S03 owns the CLI exit-2 surface). */
export const SUPPORTED_EDITION = "0.1" as const;

/** SourceMap v1 (`<name>.rt.map.json`): see host `SourceMapV1` type re-exported below. */
export type { SourceMapV1 };

export interface TranspileOptions {
  /** Project-relative .skott path, recorded in the map and in error messages. */
  file: string;
  /** Grammar edition, e.g. "0.1" (distinct from the compiler rev pin). */
  edition: string;
}

/** Construct census of the parsed file, feeding the grammar-coverage table (E02-S03). */
export interface Coverage {
  /** Top-level and nested item kinds (`fn`, `record`, `enum`, ...) -> count. */
  constructs: Record<string, number>;
}

export interface TranspileResult {
  rt: string;
  map: SourceMapV1;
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

/** `<name>.skott` -> `<name>.rt`; any other source name gains `.rt`. */
function generatedName(source: string): string {
  return source.endsWith(".skott") ? `${source.slice(0, -".skott".length)}.rt` : `${source}.rt`;
}

/**
 * Transpile one Skott source to Rattle `.rt` text.
 *
 * Pure (no I/O, no Node APIs). `diagnostics` is empty on success; invalid
 * input fails closed by throwing the parser's typed `ParseError`/`LexError`
 * (carrying the 1-based line) — never a partial emission. A contract the
 * emitter would drop raises `SKOTT-T900` (`ContractDroppedError`) before
 * any `.rt` is returned. The map is validated against the protocol zod
 * schema in tests only; the transpiler itself never imports it at runtime.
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
  const { code, segments, contractLinks } = emit(ast, src);
  // AC4: a dropped contract is SKOTT-T900 and no .rt leaves this function.
  assertContractPreservation(ast, code, contractLinks);
  const constructs: Record<string, number> = {};
  countConstructs(ast.items, constructs);
  const map: SourceMapV1 = {
    schemaVersion: SCHEMA_VERSION,
    version: SCHEMA_VERSION,
    kind: "skott-rt",
    source: opts.file,
    generated: generatedName(opts.file),
    sourceSha256: sha256Hex(src),
    generatedSha256: sha256Hex(code),
    segments,
    contractLinks,
  };
  return {
    rt: code,
    map,
    diagnostics: [],
    coverage: { constructs },
  };
}
