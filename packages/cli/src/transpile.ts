import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { SourceInput } from "@skott-lang/compiler-adapter";
import {
  mapDiagnostic,
  SCHEMA_VERSION,
  spanText,
  type Diagnostic,
  type SourceMapV1,
} from "@skott-lang/protocol";
import {
  collectRtImportRefs,
  DIAGNOSTIC_CODES,
  resolveRtImports,
  RtImportError,
  transpile,
} from "@skott-lang/transpiler";

/**
 * The `.skott` -> `.rt` preparation step of `skott check/build`
 * (E02-S08 AC2-AC4): each `.skott` source is transpiled, its `.rt`
 * and `.rt.map.json` are written under `.skott/out/` mirroring the
 * project-relative path, and the generated `.rt` (with the source's
 * `proofs/`/`specs/` aux files carried over) is what the compiler
 * adapter checks. `.rt`/`.rs` sources pass through untouched.
 *
 * `using "<path>.rt";` imports (E02-S04) are staged the same way the
 * transpiler's skottc driver stages them: every imported file is
 * resolved against the importing file's directory, read BEFORE any
 * write, copied beside the generated `.rt` flattened to `<stem>.rt`,
 * and carried into the generated crate via `aux` at `src/<stem>.rt` —
 * where the emitted plain `mod <stem>;` resolves it. A
 * missing/unreadable/escaping/duplicate-stem import is a SKOTT-T901
 * error at the `using` line and fails the preparation (compiler
 * never spawns), exactly like a transpile error.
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

function rtImportDiagnostic(error: unknown, file: string): Diagnostic {
  const code = DIAGNOSTIC_CODES.RT_IMPORT_FILE;
  if (error instanceof RtImportError) {
    const line = error.line >= 1 ? error.line : 1;
    return {
      schemaVersion: SCHEMA_VERSION,
      id: `${code}-${file}:${line}:1`,
      severity: "error",
      phase: "parse",
      code,
      message: error.message,
      file,
      span: { startLine: line, startCol: 1, endLine: line, endCol: 2 },
      origin: "skott",
      raw: error.message,
      compiler: { repo: "@skott-lang/transpiler", rev: "unpinned" },
    };
  }
  return thrownDiagnostic(error, file);
}

/** Project-relative directory of `p` (posix separators), `""` at the root. */
function posixDirnameRel(p: string): string {
  const s = p.split(sep).join("/");
  const i = s.lastIndexOf("/");
  return i < 0 ? "" : s.slice(0, i);
}

/**
 * Resolve + read every `using "<path>.rt";` import of one source.
 * Pure staging computation (no writes): each import resolves
 * against the importing file's project-relative directory (escapes
 * refused by the shared transpiler resolver), must stay inside the
 * project root on disk, and is read byte-for-byte. Staging flattens
 * to `<stem>.rt` beside the generated `.rt` (the plain
 * `mod <stem>;` the emitter produces resolves there — the pinned
 * compiler's bodies step rejects `#[path]`, verified live on r38);
 * the crate path is `src/<stem>.rt` beside the crate's `src/main.rt`.
 * `outAbs` is beside the generated `.rt` under `.skott/out/`.
 */
function stageRtImportFiles(
  refs: readonly { path: string; line: number }[],
  sourcePath: string,
  root: string,
): { content: string; outAbs: string; cratePath: string }[] {
  const rootAbs = resolve(root);
  // Realpath confinement lives in the shared resolver: a symlinked
  // dir inside the project pointing outside must not stage the
  // outside file (logical `..` confinement alone is defeatable).
  const resolved = resolveRtImports(refs, posixDirnameRel(sourcePath), {
    rootAbs,
    realpathSync: (p) => realpathSync(p),
  });
  const sourceDirRel = posixDirnameRel(sourcePath);
  return resolved.map((r, i) => {
    const abs = resolve(rootAbs, r.projectRelPath);
    const rel = relative(rootAbs, abs);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new RtImportError(
        "escape",
        r.path,
        r.line,
        `rt import ${JSON.stringify(r.path)} escapes the project root`,
      );
    }
    let bytes: Buffer;
    try {
      bytes = readFileSync(abs);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      throw new RtImportError(
        "missing",
        r.path,
        r.line,
        `imported .rt file not readable: ${r.path} (looked for ${r.projectRelPath}; ${why})`,
      );
    }
    const stem = r.projectRelPath.split("/").pop()?.replace(/\.rt$/, "") ?? "";
    if (stem === "main") {
      // The generated crate source is always `src/main.rt`; an aux
      // file staged there would overwrite the generated source.
      throw new RtImportError(
        "duplicate",
        r.path,
        r.line,
        `rt import ${JSON.stringify(r.path)} collides with the generated crate source src/main.rt; rename the imported file`,
      );
    }
    const outAbs = resolve(
      rootAbs,
      ".skott",
      "out",
      ...(sourceDirRel === "" ? [] : sourceDirRel.split("/")),
      `${stem}.rt`,
    );
    return { content: bytes.toString("utf8"), outAbs, cratePath: `src/${stem}.rt` };
  });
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
    // Stage `using "<path>.rt";` imports (E02-S04): resolve + read
    // every import BEFORE writing anything for this source, so a
    // missing/escaping import fails with no partial output from it.
    let stagedImports: { content: string; outAbs: string; cratePath: string }[] = [];
    const importRefs = collectRtImportRefs(source.content);
    if (importRefs.length > 0) {
      try {
        stagedImports = stageRtImportFiles(importRefs, source.path, opts.root);
      } catch (error) {
        console.error(`[cli.transpile ${source.path}] staging .rt imports failed`, error);
        diagnostics.push(rtImportDiagnostic(error, source.path));
        failed = true;
        continue;
      }
    }
    const rtRel = `${source.path.slice(0, -".skott".length)}.rt`;
    const outRel = join(".skott", "out", rtRel);
    const outAbs = join(opts.root, outRel);
    try {
      mkdirSync(dirname(outAbs), { recursive: true });
      written.push(outAbs, `${outAbs}.map.json`);
      writeFileSync(outAbs, result.rt, "utf8");
      writeFileSync(`${outAbs}.map.json`, `${JSON.stringify(result.map, null, 2)}\n`, "utf8");
      for (const staged of stagedImports) {
        // Same-stem import (entry `core.skott` importing `core.rt`):
        // the staged path IS the generated output path — never
        // overwrite the generated file; the crate aux staging below
        // is unaffected (distinct path there).
        if (staged.outAbs === outAbs) continue;
        mkdirSync(dirname(staged.outAbs), { recursive: true });
        written.push(staged.outAbs);
        writeFileSync(staged.outAbs, staged.content, "utf8");
      }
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
    const auxByPath = new Map<string, { path: string; content: string }>();
    for (const a of source.aux ?? []) auxByPath.set(a.path, a);
    for (const staged of stagedImports) {
      if (!auxByPath.has(staged.cratePath))
        auxByPath.set(staged.cratePath, { path: staged.cratePath, content: staged.content });
    }
    const aux = [...auxByPath.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
    compilerSources.push({
      path: outRel,
      content: result.rt,
      ...(aux.length > 0 ? { aux } : {}),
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
