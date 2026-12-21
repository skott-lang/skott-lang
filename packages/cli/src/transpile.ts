import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SourceInput } from "@skott-lang/compiler-adapter";
import {
  mapDiagnostic,
  SCHEMA_VERSION,
  spanText,
  type Diagnostic,
  type SourceMapV1,
} from "@skott-lang/protocol";
import { transpile } from "@skott-lang/transpiler";

/**
 * The `.skott` -> `.rt` preparation step of `skott check/build`
 * (E02-S08 AC2-AC4): each `.skott` source is transpiled, its `.rt`
 * and `.rt.map.json` are written under `.skott/out/` mirroring the
 * project-relative path, and the generated `.rt` (with the source's
 * `proofs/`/`specs/` aux files carried over) is what the compiler
 * adapter checks. `.rt`/`.rs` sources pass through untouched.
 *
 * A transpile *error* (`SKOTT-T*`) fails the whole preparation: the
 * caller prints the diagnostics and exits 1 WITHOUT invoking the
 * compiler (AC4) — no source reaches `coreCheck`. Transpile
 * warnings (SKOTT-T2xx) are collected and reported but do not fail.
 */
export interface PreparedEntry {
  map: SourceMapV1;
  rtText: string;
  skottPath: string;
}

export interface PreparedSources {
  /** Sources for the compiler adapter (`.rt`/`.rs` inputs). */
  compilerSources: SourceInput[];
  /** Per generated-`.rt` path: the source map + texts for diagnostic mapping. */
  maps: Map<string, PreparedEntry>;
  /** Transpile warnings (and errors when `failed`). */
  diagnostics: Diagnostic[];
  /** True when any source had a transpile error: the compiler must not run. */
  failed: boolean;
}

/** Unclassified parse failures still throw from the transpiler; the CLI turns them into a diagnostic instead of crashing (SKOTT-T999 = unclassified, CLI-level). */
const UNCLASSIFIED_TRANSPILE_CODE = "SKOTT-T999" as const;

function thrownDiagnostic(error: unknown, file: string): Diagnostic {
  const err = error as {
    message?: unknown;
    code?: unknown;
    line?: unknown;
    col?: unknown;
    endCol?: unknown;
  };
  const line = typeof err.line === "number" && err.line >= 1 ? Math.floor(err.line) : 1;
  const col = typeof err.col === "number" && err.col >= 1 ? Math.floor(err.col) : 1;
  const endCol =
    typeof err.endCol === "number" && err.endCol >= col ? Math.floor(err.endCol) : col + 1;
  const code =
    typeof err.code === "string" && err.code.length > 0 ? err.code : UNCLASSIFIED_TRANSPILE_CODE;
  const message = error instanceof Error ? error.message : String(error);
  return {
    schemaVersion: SCHEMA_VERSION,
    id: `${code}-${file}:${line}:${col}`,
    severity: "error",
    phase: "parse",
    code,
    message: message.replace(/ \(line \d+\)$/, ""),
    file,
    span: { startLine: line, startCol: col, endLine: line, endCol },
    origin: "skott",
    raw: message,
    compiler: { repo: "@skott-lang/transpiler", rev: "unpinned" },
  };
}

export function prepareSources(
  sources: readonly SourceInput[],
  opts: { root: string; edition: string },
): PreparedSources {
  const compilerSources: SourceInput[] = [];
  const maps = new Map<string, PreparedEntry>();
  const diagnostics: Diagnostic[] = [];
  const written: string[] = [];
  let failed = false;
  for (const source of sources) {
    if (!source.path.endsWith(".skott")) {
      compilerSources.push(source);
      continue;
    }
    let result: ReturnType<typeof transpile>;
    try {
      result = transpile(source.content, { file: source.path, edition: opts.edition });
    } catch (error) {
      console.error(`[cli.transpile ${source.path}] transpile threw`, error);
      diagnostics.push(thrownDiagnostic(error, source.path));
      failed = true;
      continue;
    }
    diagnostics.push(...result.diagnostics);
    if (result.diagnostics.some((d) => d.severity === "error")) {
      failed = true;
      continue;
    }
    const rtRel = `${source.path.slice(0, -".skott".length)}.rt`;
    const outRel = join(".skott", "out", rtRel);
    const outAbs = join(opts.root, outRel);
    try {
      mkdirSync(dirname(outAbs), { recursive: true });
      written.push(outAbs, `${outAbs}.map.json`);
      writeFileSync(outAbs, result.rt, "utf8");
      writeFileSync(`${outAbs}.map.json`, `${JSON.stringify(result.map, null, 2)}\n`, "utf8");
    } catch (error) {
      console.error(`[cli.transpile ${source.path}] writing .skott/out failed`, error);
      diagnostics.push({
        schemaVersion: SCHEMA_VERSION,
        id: `SKOTT-T999-${source.path}`,
        severity: "error",
        phase: "env",
        code: UNCLASSIFIED_TRANSPILE_CODE,
        message: `cannot write generated output for ${source.path} under .skott/out`,
        file: source.path,
        span: { startLine: 1, startCol: 1, endLine: 1, endCol: 2 },
        origin: "skott",
        raw: error instanceof Error ? error.message : String(error),
        compiler: { repo: "@skott-lang/transpiler", rev: "unpinned" },
      });
      failed = true;
      continue;
    }
    maps.set(outRel, { map: result.map, rtText: result.rt, skottPath: source.path });
    compilerSources.push({
      path: outRel,
      content: result.rt,
      ...(source.aux !== undefined && source.aux.length > 0 ? { aux: source.aux } : {}),
    });
  }
  if (failed) {
    // No stale artefacts from this run may survive a failed preparation
    // (cap LOW): earlier files' .rt/.map are removed so .skott/out never
    // pairs a fresh failure verdict with a stale success-looking output.
    for (const abs of written) {
      try {
        rmSync(abs, { force: true });
      } catch (error) {
        console.error(`[cli.transpile] removing stale output ${abs} failed`, error);
      }
    }
  }
  return { compilerSources, maps, diagnostics, failed };
}

/**
 * Map one compiler diagnostic back to `.skott` coordinates (AC3)
 * through its source's map (`mapDiagnostic`, E02-S05): inside a
 * segment the diagnostic is rewritten to the `.skott` file/span with
 * the original `.rt` span kept under `rt`; outside every segment it
 * is returned untouched (origin `"rt"`).
 */
export function mapAdapterDiagnostic(
  diagnostic: Diagnostic,
  prepared: PreparedSources,
  compilerSourcePath: string,
): Diagnostic {
  const entry = prepared.maps.get(compilerSourcePath);
  if (entry === undefined || diagnostic.origin !== "rt") return diagnostic;
  const mapped = mapDiagnostic(entry.map, diagnostic.span, entry.rtText, {
    goalText: diagnostic.goal?.text,
  });
  if (mapped.origin !== "skott") return diagnostic;
  const hint =
    mapped.goalUnmatched === true
      ? [
          diagnostic.hint,
          "contract clause not pinpointed from the goal proposition; showing the function head",
        ]
          .filter((h) => h !== undefined && h !== "")
          .join(" ")
      : diagnostic.hint;
  return {
    ...diagnostic,
    ...(hint !== undefined ? { hint } : {}),
    file: entry.skottPath,
    span: mapped.span,
    origin: "skott",
    rt: {
      file: diagnostic.file,
      span: diagnostic.span,
      snippet: diagnostic.rt?.snippet ?? spanText(entry.rtText, diagnostic.span),
    },
  };
}
