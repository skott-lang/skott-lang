import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Actor, Diagnostic } from "@skott-lang/protocol";
import {
  runSandboxed,
  type GateSeams,
  type RunResult,
  type RunSpec,
} from "@skott-lang/policy-sandbox";
import { parseDiagnostics } from "./index.ts";

/**
 * Generated-crate checks for `.rt` and `.rs` sources (E02-S07 AC6).
 * Every source — transpiled `.skott` output (`.rt`), hand-written `.rt`,
 * or upstream `.rs` — goes through the same generated crate wrapper:
 * `tests/skott_e02s07/<name>/` under the compiler tree with a proved
 * `rattle_binary` and an unproved (`proved = False`) twin. The check
 * runs unproved first, then proved, and keeps both columns; a source is
 * accepted only when the proved column passes (for `.rs`, that proved
 * build is also the link, so accepted means proved ok and linked).
 */

export type SourceKind = "rt" | "rs";

export interface SourceInput {
  /** Display/basename path, e.g. `main.rt` or `temporaries/main.rs`. */
  path: string;
  content: string;
  /**
   * Auxiliary crate files copied next to the source (e.g. `proofs/*.antt`,
   * `specs/*` for corpus contract programmes). Relative paths only.
   */
  aux?: readonly { path: string; content: string }[];
}

export interface ColumnResult {
  ok: boolean;
  exitCode: number | null;
  diagnostics: Diagnostic[];
}

export interface CheckRow {
  source: string;
  kind: SourceKind;
  unproved: ColumnResult | null;
  proved: ColumnResult | null;
  verdict: "accepted" | "rejected";
}

export interface CheckResult {
  rows: CheckRow[];
  accepted: boolean;
}

export type SandboxRunner = (spec: RunSpec) => Promise<Pick<RunResult, "exitCode" | "stdout" | "stderr">>;

export interface CheckOptions {
  rev: string;
  /** Skott-owned copy of the pinned compiler tree (workspace root). */
  compilerTree: string;
  bazelPath: string;
  outputUserRoot: string;
  projectRoot: string;
  actor: Actor;
  unsafeNoSandbox?: boolean;
  seams?: GateSeams;
  runner?: SandboxRunner;
  env?: Record<string, string>;
}

export function sourceKindOf(path: string): SourceKind {
  if (path.endsWith(".rt")) return "rt";
  if (path.endsWith(".rs")) return "rs";
  throw new TypeError(`unsupported source ${path}: only .rt and .rs sources take the generated crate wrapper`);
}

export function sanitizedCrateName(path: string, taken: ReadonlySet<string>): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  const stem = base.replace(/\.(rt|rs)$/, "").replace(/[^a-zA-Z0-9_]/g, "_").replace(/^_+|_+$/g, "") || "main";
  let name = stem.replace(/^[0-9]/, "c$&");
  let i = 2;
  while (taken.has(name)) {
    name = `${stem}_${i}`;
    i++;
  }
  return name;
}

/** The generated crate files for one source (same wrapper for .rt and .rs). */
export function generateCrateFiles(
  crateName: string,
  kind: SourceKind,
  content: string,
): { sourceRelPath: string; buildText: string; content: string } {
  const sourceRelPath = kind === "rs" ? "src/main.rs" : "src/main.rt";
  const rootAttrs = kind === "rs" ? `    root = "src/main.rs",\n    srcs = ["src/main.rs"],\n` : "";
  const buildText =
    `load("//bazel:rules.bzl", "rattle_binary")\n\n` +
    `rattle_binary(\n    name = "${crateName}",\n${rootAttrs}    deps = ["//library/std"],\n)\n\n` +
    `rattle_binary(\n    name = "${crateName}_unproved",\n${rootAttrs}    proved = False,\n    deps = ["//library/std"],\n)\n`;
  return { sourceRelPath, buildText, content };
}

async function generateCrate(
  compilerTree: string,
  crateName: string,
  source: SourceInput,
  kind: SourceKind,
): Promise<string> {
  const crateRel = `tests/skott_e02s07/${crateName}`;
  const files = generateCrateFiles(crateName, kind, source.content);
  const dir = join(compilerTree, crateRel, "src");
  await mkdir(dir, { recursive: true });
  await writeFile(join(compilerTree, crateRel, files.sourceRelPath), source.content, "utf8");
  await writeFile(join(compilerTree, crateRel, "BUILD.bazel"), files.buildText, "utf8");
  for (const aux of source.aux ?? []) {
    if (aux.path.startsWith("/") || aux.path.split("/").includes("..")) {
      throw new TypeError(`checkSources: aux path ${aux.path} must be crate-relative without ..`);
    }
    const auxAbs = join(compilerTree, crateRel, aux.path);
    await mkdir(join(auxAbs, ".."), { recursive: true });
    await writeFile(auxAbs, aux.content, "utf8");
  }
  return crateRel;
}

export interface BuildResult {
  ok: boolean;
  exitCode: number;
  diagnostics: Diagnostic[];
  target: string;
}

function columnOf(rev: string, ran: { exitCode: number; stdout: string; stderr: string }): ColumnResult {
  const text = `${ran.stdout}${ran.stderr}`;
  return {
    ok: ran.exitCode === 0,
    exitCode: ran.exitCode,
    diagnostics: ran.exitCode === 0 ? [] : parseDiagnostics(rev, text),
  };
}

/** Run the adapter's commander through the single sandbox call site. */
async function bazelBuild(
  opts: CheckOptions,
  target: string,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const argv = [opts.bazelPath, `--output_user_root=${opts.outputUserRoot}`, "build", target];
  const spec: RunSpec = {
    command: "check",
    argv,
    cwd: opts.compilerTree,
    projectRoot: opts.projectRoot,
    actor: opts.actor,
    ...(opts.unsafeNoSandbox !== undefined ? { unsafeNoSandbox: opts.unsafeNoSandbox } : {}),
    ...(opts.env !== undefined ? { env: opts.env } : {}),
  };
  const runner: SandboxRunner =
    opts.runner ??
    (async (s) => {
      const seams = opts.seams;
      return seams !== undefined ? runSandboxed(s, seams) : runSandboxed(s);
    });
  return runner(spec);
}

/**
 * Check sources unproved-then-proved through the generated crate wrapper.
 * `mode: "both"` (default) fills both columns; single modes leave the
 * other column null and can never accept a source on their own.
 */
export async function checkSources(
  sources: readonly SourceInput[],
  opts: CheckOptions & { mode?: "both" | "unproved" | "proved" },
): Promise<CheckResult> {
  if (sources.length === 0) throw new TypeError("checkSources: at least one source is required");
  const mode = opts.mode ?? "both";
  const taken = new Set<string>();
  const rows: CheckRow[] = [];
  for (const source of sources) {
    const kind = sourceKindOf(source.path);
    if (typeof source.content !== "string") throw new TypeError(`checkSources: content for ${source.path} must be a string`);
    const crateName = sanitizedCrateName(source.path, taken);
    taken.add(crateName);
    const crateRel = await generateCrate(opts.compilerTree, crateName, source, kind);
    let unproved: ColumnResult | null = null;
    let proved: ColumnResult | null = null;
    if (mode === "both" || mode === "unproved") {
      unproved = columnOf(opts.rev, await bazelBuild(opts, `//${crateRel}:${crateName}_unproved`));
    }
    if (mode === "both" || mode === "proved") {
      proved = columnOf(opts.rev, await bazelBuild(opts, `//${crateRel}:${crateName}`));
    }
    const accepted =
      proved?.ok === true && (mode !== "both" || unproved?.ok === true);
    rows.push({ source: source.path, kind, unproved, proved, verdict: accepted ? "accepted" : "rejected" });
  }
  return { rows, accepted: rows.every((r) => r.verdict === "accepted") };
}

/** Build (link) one source's proved target through the same wrapper. */
export async function buildSource(source: SourceInput, opts: CheckOptions): Promise<BuildResult> {
  const kind = sourceKindOf(source.path);
  const crateName = sanitizedCrateName(source.path, new Set());
  const crateRel = await generateCrate(opts.compilerTree, crateName, source, kind);
  const target = `//${crateRel}:${crateName}`;
  const ran = await bazelBuild(opts, target);
  const col = columnOf(opts.rev, ran);
  return { ok: col.ok, exitCode: ran.exitCode, diagnostics: col.diagnostics, target };
}
