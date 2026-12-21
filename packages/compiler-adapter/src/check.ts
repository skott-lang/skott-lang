import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { Actor, AuditRecord, Diagnostic } from "@skott-lang/protocol";
import {
  authorize,
  buildSandboxArgv,
  defaultGateSeams,
  runSandboxed,
  type GateSeams,
  type RunResult,
  type RunSpec,
} from "@skott-lang/policy-sandbox";
import { parseDiagnostics } from "./index.ts";
import { assertCompilerWorkspace } from "./workspace.ts";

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

export type SandboxRunner = (
  spec: RunSpec,
) => Promise<Pick<RunResult, "exitCode" | "stdout" | "stderr">>;

export interface CheckOptions {
  rev: string;
  /** Skott-owned copy of the pinned compiler tree (workspace root). */
  compilerTree: string;
  bazelPath: string;
  outputUserRoot: string;
  projectRoot: string;
  actor: Actor;
  unsafeNoSandbox?: boolean;
  /** Threaded to the sandbox gate: INTERIM-UNSAFE never covers remote. */
  remote?: boolean;
  seams?: GateSeams;
  runner?: SandboxRunner;
  env?: Record<string, string>;
  /** Read-only compiler cache bind inside the sandbox (AC2). */
  compilerCacheDir?: string;
  /** Wall-clock limit passed to the sandbox `timeout` wrapper. */
  timeoutMs?: number;
  /** `[remote].cpuset` / taskset affinity; undefined = host default. */
  cpuset?: string | null;
  /** Bazelisk home env name forwarded through the env allow-list extension. */
  bazeliskHome?: string;
  /** Check mode persisted on every RunSpec this check mints (spec.json; read by skott_pending_proofs). */
  mode?: "both" | "unproved" | "proved";
}

export function sourceKindOf(path: string): SourceKind {
  if (path.endsWith(".rt")) return "rt";
  if (path.endsWith(".rs")) return "rs";
  throw new TypeError(
    `unsupported source ${path}: only .rt and .rs sources take the generated crate wrapper`,
  );
}

export function sanitizedCrateName(path: string, taken: ReadonlySet<string>): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  const stem =
    base
      .replace(/\.(rt|rs)$/, "")
      .replace(/[^a-zA-Z0-9_]/g, "_")
      .replace(/^_+|_+$/g, "") || "main";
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
    if (
      aux.path.startsWith("/") ||
      aux.path.split("/").includes("..") ||
      aux.path.split("\\").includes("..")
    ) {
      throw new TypeError(`checkSources: aux path ${aux.path} must be crate-relative without ..`);
    }
    const crateAbs = resolve(compilerTree, crateRel);
    const auxAbs = resolve(crateAbs, aux.path);
    const rel = relative(crateAbs, auxAbs);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      throw new TypeError(`checkSources: aux path ${aux.path} escapes the generated crate`);
    }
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

function columnOf(
  rev: string,
  ran: { exitCode: number; stdout: string; stderr: string },
): ColumnResult {
  const text = `${ran.stdout}${ran.stderr}`;
  return {
    ok: ran.exitCode === 0,
    exitCode: ran.exitCode,
    diagnostics: ran.exitCode === 0 ? [] : parseDiagnostics(rev, text),
  };
}

/** Default sandbox wall-clock for a Bazel check/build (4 h cold-build allowance). */
export const DEFAULT_CHECK_TIMEOUT_MS = 4 * 60 * 60 * 1000;

function specFor(opts: CheckOptions, target: string): RunSpec {
  // AC2 binds: compiler tree (generated crate + Bazel symlinks) and
  // the Bazel output_base RW; project `.skott/out` RW; the per-rev
  // compiler cache RO when the caller supplies it. Bazelisk home, when
  // supplied, rides the env allow-list + a read-only bind.
  const readOnlyBinds: string[] = [];
  if (opts.compilerCacheDir !== undefined) readOnlyBinds.push(opts.compilerCacheDir);
  if (opts.bazeliskHome !== undefined) readOnlyBinds.push(opts.bazeliskHome);
  const envAllowlist: string[] = [];
  if (opts.bazeliskHome !== undefined) envAllowlist.push("BAZELISK_HOME");
  const env: Record<string, string> = { ...(opts.env ?? {}) };
  if (opts.bazeliskHome !== undefined) env.BAZELISK_HOME = opts.bazeliskHome;
  return {
    command: "check",
    ...(opts.mode !== undefined ? { mode: opts.mode } : {}),
    argv: [opts.bazelPath, `--output_user_root=${opts.outputUserRoot}`, "build", target],
    cwd: opts.compilerTree,
    projectRoot: opts.projectRoot,
    actor: opts.actor,
    readOnlyBinds,
    readWriteBinds: [
      opts.compilerTree,
      opts.outputUserRoot,
      join(opts.projectRoot, ".skott", "out"),
    ],
    timeoutMs: opts.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS,
    ...(opts.cpuset !== undefined ? { cpuset: opts.cpuset } : {}),
    ...(envAllowlist.length > 0 ? { envAllowlist } : {}),
    ...(opts.unsafeNoSandbox !== undefined ? { unsafeNoSandbox: opts.unsafeNoSandbox } : {}),
    ...(opts.remote !== undefined ? { remote: opts.remote } : {}),
    ...(Object.keys(env).length > 0 ? { env } : {}),
  };
}

/** `--dry-run` argv for one check/build target (AC2): the exact sandbox command, spawned nothing. */
export function buildCheckSandboxArgv(opts: CheckOptions, target: string): string[] {
  return buildSandboxArgv(specFor(opts, target));
}

/**
 * `--dry-run` argv for checking/building ONE source: derives the
 * generated-crate target with the same `sanitizedCrateName` +
 * `specFor` path `checkSources`/`buildSource` execute, so the
 * dry-run argv is byte-identical to the executed argv for that
 * column (`proved` default; `unproved` is the `both`-mode twin).
 */
export function buildCheckSandboxArgvForSource(
  opts: CheckOptions,
  sourcePath: string,
  column: "proved" | "unproved" = "proved",
): string[] {
  const crateName = sanitizedCrateName(sourcePath, new Set());
  const target = `//tests/skott_e02s07/${crateName}:${crateName}${column === "unproved" ? "_unproved" : ""}`;
  return buildSandboxArgv(specFor(opts, target));
}

/**
 * Authorize BEFORE generating the crate in the compiler tree: a
 * refused check (non-cli actor, remote, no flag, declined) must not
 * mutate the tree outside the project. Returns the minted
 * authorization record for the first spawn to consume (single-use,
 * spec-bound — see policy-sandbox). Undefined only when a custom
 * runner seam replaces the sandbox (tests/scripts), which is itself
 * the explicit, disclosed spawn seam.
 */
function preauthorize(opts: CheckOptions, target: string): AuditRecord | undefined {
  if (opts.runner !== undefined) return undefined;
  const spec = specFor(opts, target);
  return authorize(spec, opts.seams ?? defaultGateSeams());
}

/** Run the adapter's commander through the single sandbox call site. */
async function bazelBuild(
  opts: CheckOptions,
  target: string,
  authorization?: AuditRecord,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const spec = specFor(opts, target);
  const runner: SandboxRunner =
    opts.runner ??
    (async (s) => {
      const seams = opts.seams;
      const runOpts = authorization !== undefined ? { authorization } : {};
      return seams !== undefined
        ? runSandboxed(s, seams, runOpts)
        : runSandboxed(s, undefined, runOpts);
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
  const eff: CheckOptions & { mode?: "both" | "unproved" | "proved" } = {
    ...opts,
    mode: opts.mode ?? "both",
    compilerTree: assertCompilerWorkspace(opts.compilerTree),
  };
  const mode = eff.mode ?? "both";
  const taken = new Set<string>();
  const rows: CheckRow[] = [];
  for (const source of sources) {
    const kind = sourceKindOf(source.path);
    if (typeof source.content !== "string")
      throw new TypeError(`checkSources: content for ${source.path} must be a string`);
    const crateName = sanitizedCrateName(source.path, taken);
    taken.add(crateName);
    const crateRel = `tests/skott_e02s07/${crateName}`;
    const firstTarget =
      mode === "proved" ? `//${crateRel}:${crateName}` : `//${crateRel}:${crateName}_unproved`;
    // Authorize before any write into the compiler tree; the first
    // spawn below consumes the minted token (one audit per spawn).
    const authorization = preauthorize(eff, firstTarget);
    await generateCrate(eff.compilerTree, crateName, source, kind);
    let unproved: ColumnResult | null = null;
    let proved: ColumnResult | null = null;
    let firstSpawn = true;
    if (mode === "both" || mode === "unproved") {
      unproved = columnOf(
        eff.rev,
        await bazelBuild(
          eff,
          `//${crateRel}:${crateName}_unproved`,
          firstSpawn ? authorization : undefined,
        ),
      );
      firstSpawn = false;
    }
    if (mode === "both" || mode === "proved") {
      proved = columnOf(
        eff.rev,
        await bazelBuild(eff, `//${crateRel}:${crateName}`, firstSpawn ? authorization : undefined),
      );
      firstSpawn = false;
    }
    const accepted = proved?.ok === true && (mode !== "both" || unproved?.ok === true);
    rows.push({
      source: source.path,
      kind,
      unproved,
      proved,
      verdict: accepted ? "accepted" : "rejected",
    });
  }
  return { rows, accepted: rows.every((r) => r.verdict === "accepted") };
}

/** Build (link) one source's proved target through the same wrapper. */
export async function buildSource(source: SourceInput, opts: CheckOptions): Promise<BuildResult> {
  const eff: CheckOptions = {
    ...opts,
    mode: opts.mode ?? "proved",
    compilerTree: assertCompilerWorkspace(opts.compilerTree),
  };
  const kind = sourceKindOf(source.path);
  const crateName = sanitizedCrateName(source.path, new Set());
  const crateRel = `tests/skott_e02s07/${crateName}`;
  const target = `//${crateRel}:${crateName}`;
  const authorization = preauthorize(eff, target);
  await generateCrate(eff.compilerTree, crateName, source, kind);
  const ran = await bazelBuild(eff, target, authorization);
  const col = columnOf(eff.rev, ran);
  return { ok: col.ok, exitCode: ran.exitCode, diagnostics: col.diagnostics, target };
}
