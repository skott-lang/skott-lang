import type { Diagnostic, SourceMapV1 } from "@skott-lang/protocol";
import { parseSource, ParseError } from "./parser.ts";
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

/** Every SKOTT-Txxx code, defined once (src/diagnostics.ts); one code = one meaning. */
export { DIAGNOSTIC_CODES, type DiagnosticCode } from "./diagnostics.ts";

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

/** One `using "<path>.rt";` import (E02-S04 AC2), with its 1-based source line. */
export interface RtImportRef {
  path: string;
  line: number;
}

export type RtImportErrorKind = "missing" | "escape" | "absolute" | "duplicate";

/**
 * An rt-import staging failure at a known `using` line. Drivers
 * (skottc, `skott check` preparation) turn this into a SKOTT-T901
 * diagnostic before anything is written or spawned.
 */
export class RtImportError extends Error {
  readonly kind: RtImportErrorKind;
  readonly path: string;
  readonly line: number;
  constructor(kind: RtImportErrorKind, path: string, line: number, message: string) {
    super(message);
    this.name = "RtImportError";
    this.kind = kind;
    this.path = path;
    this.line = line;
  }
}

/**
 * Every `.rt` import declared by `using "<path>.rt";` in `src`
 * (deduped by path, first `using` line kept). Pure: parse only.
 */
export function collectRtImportRefs(src: string): RtImportRef[] {
  const refs: RtImportRef[] = [];
  const seen = new Set<string>();
  const walk = (items: readonly Item[]): void => {
    for (const item of items) {
      if (item.k === "rtImport" && !seen.has(item.path)) {
        seen.add(item.path);
        refs.push({ path: item.path, line: item.line });
      }
      if (item.k === "mod" && item.items !== null) walk(item.items);
      if (item.k === "trait" || item.k === "impl") walk(item.items);
    }
  };
  walk(parseSource(src).items);
  return refs;
}

export interface ResolvedRtImport {
  /** The import path exactly as written in the `using`. */
  path: string;
  line: number;
  /** Project-relative (posix) path the import resolves to from `sourceDirRel`. */
  projectRelPath: string;
}

function splitPathSegments(p: string): string[] {
  return p.split(/[/\\]/).filter((seg) => seg !== "" && seg !== ".");
}

/**
 * Optional on-disk confinement for {@link resolveRtImports}. When
 * `rootAbs` is given, every resolved import's real path must stay
 * under the root's real path — a symlinked directory inside the
 * project cannot smuggle an outside `.rt` past the logical `..`
 * check. `realpathSync` is injected by the (Node-aware) drivers so
 * this module stays I/O-free; a file whose realpath cannot be
 * resolved is left to the caller's read, which reports it as
 * `"missing"` exactly as before.
 */
export interface ResolveRtImportsOnDiskOptions {
  rootAbs: string;
  realpathSync: (path: string) => string;
}

/**
 * Resolve each import against the importing file's project-relative
 * directory (`""` for the project root), normalizing `.`/`..`
 * segments. An absolute import path or one escaping the root
 * throws {@link RtImportError} at the `using` line; callers check
 * existence/readability and rethrow as `RtImportError` (`"missing"`)
 * so every failure carries the line. With `onDisk`, a resolved
 * import whose real path leaves the real root throws `"escape"`
 * (SKOTT-T901 in the drivers) — logical confinement alone is not
 * enough once symlinks are on disk.
 */
export function resolveRtImports(
  refs: readonly RtImportRef[],
  sourceDirRel: string,
  onDisk?: ResolveRtImportsOnDiskOptions,
): ResolvedRtImport[] {
  const dirSegs = splitPathSegments(sourceDirRel);
  const resolved = refs.map((ref) => {
    if (ref.path.startsWith("/") || ref.path.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(ref.path)) {
      throw new RtImportError(
        "absolute",
        ref.path,
        ref.line,
        `rt import ${JSON.stringify(ref.path)} is an absolute path; imports must be relative to the importing file`,
      );
    }
    const segs = [...dirSegs];
    for (const seg of splitPathSegments(ref.path)) {
      if (seg === "..") {
        if (segs.pop() === undefined) {
          throw new RtImportError(
            "escape",
            ref.path,
            ref.line,
            `rt import ${JSON.stringify(ref.path)} escapes the project root`,
          );
        }
      } else {
        segs.push(seg);
      }
    }
    return { path: ref.path, line: ref.line, projectRelPath: segs.join("/") };
  });
  // Staging flattens imports to `<stem>.rt` beside the generated file
  // (plain `mod <stem>;` resolution), so two imports with the same
  // stem would collide — refuse the later one at its `using` line.
  const stems = new Map<string, RtImportRef>();
  for (const ref of refs) {
    const stem = ref.path.split("/").pop()?.split("\\").pop()?.replace(/\.rt$/, "") ?? "";
    const first = stems.get(stem);
    if (first !== undefined) {
      throw new RtImportError(
        "duplicate",
        ref.path,
        ref.line,
        `rt import ${JSON.stringify(ref.path)} duplicates the module stem ${JSON.stringify(stem)} already imported at line ${first.line} (${JSON.stringify(first.path)})`,
      );
    }
    stems.set(stem, ref);
  }
  if (onDisk !== undefined) {
    const rootTrimmed = onDisk.rootAbs.replace(/[/\\]+$/, "");
    let realRoot: string;
    try {
      realRoot = onDisk.realpathSync(onDisk.rootAbs);
    } catch {
      // Root itself unresolvable: no import can be read either;
      // the caller's read reports each one as missing.
      return resolved;
    }
    const realRootTrimmed = realRoot.replace(/[/\\]+$/, "");
    for (const r of resolved) {
      let realPath: string;
      try {
        realPath = onDisk.realpathSync(`${rootTrimmed}/${r.projectRelPath}`);
      } catch {
        continue; // missing/unreadable: caller reports it as missing
      }
      const inside =
        realPath === realRootTrimmed ||
        realPath.startsWith(`${realRootTrimmed}/`) ||
        realPath.startsWith(`${realRootTrimmed}\\`);
      if (!inside) {
        throw new RtImportError(
          "escape",
          r.path,
          r.line,
          `rt import ${JSON.stringify(r.path)} escapes the project root`,
        );
      }
    }
  }
  return resolved;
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

function makeDiagnostic(args: {
  severity: "error" | "warning";
  code: string;
  message: string;
  file: string;
  span: { startLine: number; startCol: number; endLine: number; endCol: number };
  raw: string;
}): Diagnostic {
  const { span } = args;
  return {
    schemaVersion: SCHEMA_VERSION,
    id: sha256Hex(
      `${args.code}|${args.file}|${span.startLine}:${span.startCol}-${span.endLine}:${span.endCol}|${args.message}`,
    ),
    severity: args.severity,
    phase: "parse",
    code: args.code,
    message: args.message,
    file: args.file,
    span,
    origin: "skott",
    raw: args.raw,
    // Transpiler-phase diagnostic: no compiler pin is consulted yet.
    compiler: { repo: "@skott-lang/transpiler", rev: "unpinned" },
  };
}

/**
 * Transpile one Skott source to Rattle `.rt` text.
 *
 * Pure (no I/O, no Node APIs). `diagnostics` is empty on clean success
 * and carries SKOTT-T2xx warnings (E02-S04 AC4) when they fire. A
 * classified rejection (any `SKOTT-T0xx`/`SKOTT-T1xx` code — one per
 * `rejected` row of docs/grammar-coverage.md, E02-S04 AC1) does NOT
 * throw: the result carries that diagnostic (file + 1-based span),
 * `rt` is empty and no partial emission escapes. Unclassified parse
 * failures still throw the typed `ParseError`/`LexError`. A contract
 * the emitter would drop raises `SKOTT-T900` (`ContractDroppedError`)
 * before any `.rt` is returned. The map is validated against the
 * protocol zod schema in tests only; the transpiler itself never
 * imports it at runtime.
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
  let ast: ReturnType<typeof parseSource>;
  try {
    ast = parseSource(src);
  } catch (err) {
    if (err instanceof ParseError && err.code !== null) {
      const span = err.span();
      const diagnostic = makeDiagnostic({
        severity: "error",
        code: err.code,
        message: err.message.replace(/ \(line \d+\)$/, ""),
        file: opts.file,
        span,
        raw: err.message,
      });
      return {
        rt: "",
        map: {
          schemaVersion: SCHEMA_VERSION,
          version: SCHEMA_VERSION,
          kind: "skott-rt",
          source: opts.file,
          generated: generatedName(opts.file),
          sourceSha256: sha256Hex(src),
          generatedSha256: sha256Hex(""),
          segments: [],
          contractLinks: [],
        },
        diagnostics: [diagnostic],
        coverage: { constructs: {} },
      };
    }
    throw err;
  }
  const { code, segments, contractLinks, warnings } = emit(ast, src);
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
  const seen = new Set<string>();
  const diagnostics: Diagnostic[] = [];
  for (const w of warnings) {
    const d = makeDiagnostic({
      severity: "warning",
      code: w.code,
      message: w.message,
      file: opts.file,
      span: { startLine: w.line, startCol: w.col, endLine: w.line, endCol: w.endCol },
      raw: w.message,
    });
    if (!seen.has(d.id)) {
      seen.add(d.id);
      diagnostics.push(d);
    }
  }
  return {
    rt: code,
    map,
    diagnostics,
    coverage: { constructs },
  };
}
