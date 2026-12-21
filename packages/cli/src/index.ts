#!/usr/bin/env node
/** `skott` CLI entry point: argv -> core services (actor "cli" defaulted by the parser only). */
import { existsSync, lstatSync, readFileSync, readdirSync, statSync, type Dirent } from "node:fs";
import { release as osRelease } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildCheckSandboxArgv,
  CompilerWorkspaceError,
  compilerCacheDir,
  ensureAnttIndex,
  FIRST_BUILD_MESSAGE,
  sanitizedCrateName,
  seedBinaryPathOf,
  type Bm25Index,
  type DoctorSeams,
  type SandboxRunner,
} from "@skott-lang/compiler-adapter";
import type { SourceInput } from "@skott-lang/compiler-adapter";
import {
  auditRefusalRecord,
  authorize,
  buildSandboxArgv,
  defaultGateSeams,
  kernelAtLeastRunFloor,
  RUN_KERNEL_FLOOR,
  runSandboxed,
  SandboxRefusal,
  type GateSeams,
  type RunResult,
  type RunSpec,
} from "@skott-lang/policy-sandbox";
import {
  SCHEMA_VERSION,
  type Diagnostic,
  type JobSpec,
  type LemmaIndex,
} from "@skott-lang/protocol";
import {
  COMMANDS,
  USAGE,
  UsageError,
  parseArgv,
  unsafeScopeError,
  type ParsedArgs,
} from "./argv.ts";
import type {
  decide as jeevesDecideFn,
  DecisionProvider,
  JeevesExecutor,
  LlmProvider,
} from "@skott-lang/jeeves";
import { runAskCommand } from "./ask.ts";
import { runInitCommand } from "./init.ts";
import { startProgressReporter, type ProgressTimerSeams } from "./progress.ts";
import { mapAdapterDiagnostic, prepareSources } from "./transpile.ts";
import { runConfigCommand, resolveHome } from "./config.ts";
import {
  McpToolError,
  mcpToolError,
  runSkottMcpStdio,
  type BuildRunner,
  type CheckRunner,
  type GetJobRunner,
  type SkottMcpDeps,
} from "@skott-lang/mcp";
import { coreBuild, coreCheck, coreGetJob, coreSetup, coreStartJob } from "./core.ts";
import { runBakeCli, type BakeCheckFn } from "./bake.ts";
import { runDoctorCommand } from "./doctor.ts";
import { EXIT_CODES, EXIT_CODE_MEANINGS, mapProgrammeExit } from "./exit-codes.ts";
import { SKOTT_VERSION } from "./version.ts";

export { SKOTT_VERSION };
import {
  readCompilerPin,
  readEdition,
  readRemoteConfig,
  readRemoteCpuset,
  SUPPORTED_EDITION,
} from "./pin.ts";
import {
  assertSafeRemotePath,
  buildRemoteRunSshArgs,
  createRemoteMcpBackend,
  encodeJobSpec,
  handleDoctorCleanDelete,
  handleDoctorCleanList,
  handleRemoteRun,
  handleRemoteTail,
  installCommandFor,
  SKOTT_REMOTE_BIN,
  macRemoteHint,
  runDoctorCleanRemote,
  runRemoteSession,
  runRemoteTailProxy,
  runRoutedRun,
  runSsh,
  type RemoteMcpBackend,
  type RemoteSessionOptions,
  type RemoteTransportSeams,
} from "./remote.ts";

export const PACKAGE_NAME = "@skott-lang/cli" as const;

export interface MainSeams {
  gate?: GateSeams;
  stdinIsTTY?: boolean;
  env?: Record<string, string | undefined>;
  cwd?: string;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  /** Host platform override (tests inject "darwin" to prove the macOS remote rule). */
  platform?: string;
  /** Remote-session transport override (tests inject fakes; default is real ssh/rsync). */
  remoteSession?: (opts: RemoteSessionOptions) => Promise<number>;
  remoteTailProxy?: typeof runRemoteTailProxy;
  doctorCleanRemote?: typeof runDoctorCleanRemote;
  remotePollMs?: number;
  /** Kernel release of the local executing host (tests inject "5.15.0-208-generic" / "7.0.0-29-generic"). */
  kernelRelease?: string;
  /** Local `skott run` execution seam (default: policy-sandbox runSandboxed). */
  localRun?: (
    spec: RunSpec,
    seams: GateSeams,
  ) => Promise<Pick<RunResult, "exitCode" | "stdout" | "stderr">>;
  /** Routed-run transport fakes (tests); default is real ssh/rsync. */
  runTransport?: RemoteTransportSeams;
  /** Jeeves decide override (tests); default is the real endpoint client. */
  jeevesDecide?: typeof jeevesDecideFn;
  /** Jeeves loop executor override (tests); default re-dispatches through main(). */
  jeevesExecute?: JeevesExecutor;
  /** Jeeves session provider override (tests script multi-step plans). */
  jeevesNextDecision?: DecisionProvider;
  /** NL->command duty label override (E04-S05 tests); default = pinned verdict. */
  jeevesNlCommandLabel?: import("@skott-lang/jeeves").NlCommandDutyLabel;
  /** AnTT lemma index for lemma-pick validation (real index wires in at E03-S06). */
  jeevesLemmaIndex?: LemmaIndex;
  /** Escalation provider override (tests inject a counting stub); default built from escalation config. */
  jeevesEscalationProvider?: LlmProvider;
  /** Doctor seams override (tests inject healthy/failing probes); default probes the host. */
  doctorSeams?: DoctorSeams;
  /** Compiler sandbox runner override (tests inject a counting double); default is policy-sandbox. */
  sandboxRunner?: SandboxRunner;
  /** MCP stdio runner override (E03-S07; tests inject a fake so `skott mcp` never blocks on stdin). */
  mcpStdio?: (deps: SkottMcpDeps) => Promise<number>;
  /** Remote MCP backend factory override (E03-S08; tests inject fakes, never real ssh). */
  remoteMcpBackend?: typeof createRemoteMcpBackend;
  /** `skott run` source-build override (tests inject a failing build); default is coreBuild. */
  runBuild?: typeof coreBuild;
  /** Bake proved-check override (E06-S03 tests inject a fake proved column). */
  bakeCheckFn?: BakeCheckFn;
  /** Bake proofs-pull override (remote bake tests). */
  bakePullProofs?: (
    host: string,
    remoteSessionDir: string,
    localProofsDir: string,
  ) => Promise<{ exitCode: number }>;
  /** Bake stamp date override (tests pin the date). */
  bakeNow?: () => Date;
  /** Remote transport seams passthrough (bake proof pull). */
  remoteTransport?: RemoteTransportSeams;
  /** Progress heartbeat interval override (tests use a fake timer, never a real 30 s wait). */
  progressIntervalMs?: number;
  progressTimer?: ProgressTimerSeams;
}

/**
 * Translate a validated policy request back to CLI argv for executor
 * re-dispatch. The request already came from the one policy-sandbox
 * mapper (AC2a) — this is dispatch, not a second argv parser.
 * Returns null for protocol-only commands with no CLI dispatch
 * (lookup family): the loop has already previewed them.
 */
function cliArgvForRequest(request: {
  command: string;
  args?: readonly string[];
  payload?: unknown;
}): string[] | null {
  const args = [...(request.args ?? [])];
  if (request.command === "config-get") return ["config", "get", ...args];
  if (request.command === "config-set") return ["config", "set", ...args];
  if (request.command === "remote-run") {
    const spec = request.payload as JobSpec;
    return ["remote-run", JSON.stringify(spec)];
  }
  if ((COMMANDS as readonly string[]).includes(request.command)) return [request.command, ...args];
  return null;
}

const MAX_SOURCE_BYTES = 10 * 1024 * 1024;

const AUX_DIRS = ["proofs", "specs"] as const;

/**
 * Auxiliary files sitting `proofs/` or `specs/` next to a source
 * (E02-S08 backlog (a)): read recursively (depth-capped) into
 * `SourceInput.aux` under crate-relative paths (`proofs/Lib.antt`),
 * so contract programs prove through `skott check` exactly as
 * through the adapter API. A missing aux dir is the normal state;
 * an unreadable aux file is a usage error, never silently dropped.
 */
function readAuxFiles(
  sourceAbs: string,
  sourceDisplay: string,
): { path: string; content: string }[] {
  const sourceDir = dirname(sourceAbs);
  const aux: { path: string; content: string }[] = [];
  const walk = (dir: string, depth: number): void => {
    // Fail closed past the cap (cap F1 class): a silently dropped subtree
    // could hide aux the proof needs, turning a red check green.
    if (depth > 4)
      throw new UsageError(
        `aux directory ${dir} for source ${sourceDisplay} exceeds max scan depth 4; refusing to silently drop deeper aux files under it`,
      );
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      console.error(`[cli.check] reading aux dir ${dir} failed`, error);
      throw new UsageError(`cannot read aux directory ${dir} for source ${sourceDisplay}`);
    }
    for (const e of entries) {
      const abs = join(dir, e.name);
      if (e.isSymbolicLink())
        throw new UsageError(
          `refusing to follow symlinked aux entry ${abs} for source ${sourceDisplay}`,
        );
      if (e.isDirectory()) walk(abs, depth + 1);
      else if (!e.isFile())
        throw new UsageError(
          `aux entry ${abs} for source ${sourceDisplay} is neither file nor directory; refusing to silently drop it`,
        );
      else {
        let content: string;
        try {
          content = readFileSync(abs, "utf8");
        } catch (error) {
          console.error(`[cli.check] reading aux file ${abs} failed`, error);
          throw new UsageError(`cannot read aux file ${abs} for source ${sourceDisplay}`);
        }
        if (content.length > MAX_SOURCE_BYTES)
          throw new UsageError(`aux file ${abs} exceeds ${MAX_SOURCE_BYTES} bytes`);
        aux.push({ path: relative(sourceDir, abs).split(sep).join("/"), content });
      }
    }
  };
  for (const name of AUX_DIRS) {
    const dir = join(sourceDir, name);
    let st;
    try {
      st = lstatSync(dir);
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") continue;
      console.error(`[cli.check] stating aux dir ${dir} failed`, error);
      throw new UsageError(`cannot read aux directory ${dir} for source ${sourceDisplay}`);
    }
    if (st.isSymbolicLink())
      throw new UsageError(
        `refusing to follow symlinked aux directory ${dir} for source ${sourceDisplay}`,
      );
    if (!st.isDirectory())
      throw new UsageError(`aux path ${dir} for source ${sourceDisplay} is not a directory`);
    walk(dir, 0);
  }
  aux.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return aux;
}

export function readSources(paths: string[], root: string): SourceInput[] {
  return paths.map((p) => {
    const abs = resolve(root, p);
    // Current-project scope (AC5a): a source outside the project root
    // (absolute path elsewhere, or `../` escape) is a usage error
    // exit 2, never read — under --unsafe-no-sandbox or otherwise.
    const rel = relative(root, abs);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new UsageError(`source ${p} is outside the project root ${root}`);
    }
    let content: string;
    try {
      content = readFileSync(abs, "utf8");
    } catch (error) {
      console.error(`[cli.check] reading ${p} failed`, error);
      throw new UsageError(`cannot read source ${p}`);
    }
    if (content.length > MAX_SOURCE_BYTES)
      throw new UsageError(`source ${p} exceeds ${MAX_SOURCE_BYTES} bytes`);
    const aux = readAuxFiles(abs, p);
    return aux.length > 0 ? { path: p, content, aux } : { path: p, content };
  });
}

const SOURCE_EXTENSIONS = [".skott", ".rt", ".rs"] as const;
const DISCOVERY_SKIP = new Set(["node_modules", ".git", ".skott", "dist"]);

/**
 * Project-relative `.skott`/`.rt`/`.rs` files under `root` (bounded walk, sorted).
 * Fail-closed chokepoint (cap F1): ANY scan failure, depth-cap hit, or
 * symlinked entry throws — a subtree that was never scanned must never
 * read as "no (more) sources", or `check` exits 0 on unchecked files.
 */
export function collectProjectSources(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 6)
      throw new UsageError(
        `project scan exceeded max depth 6 at ${dir}; refusing to skip the unscanned subtree under it`,
      );
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      console.error(`[cli.check] scanning ${dir} for sources failed`, error);
      throw new UsageError(`cannot scan project directory ${dir} for sources`);
    }
    for (const e of entries) {
      const abs = join(dir, e.name);
      if (e.isSymbolicLink())
        throw new UsageError(`refusing to follow symlinked entry ${abs} during project scan`);
      if (e.isFile() && SOURCE_EXTENSIONS.some((ext) => e.name.endsWith(ext)))
        found.push(relative(root, abs).split(sep).join("/"));
      else if (e.isDirectory() && !DISCOVERY_SKIP.has(e.name)) walk(abs, depth + 1);
      else if (
        !e.isFile() &&
        !e.isDirectory() &&
        SOURCE_EXTENSIONS.some((ext) => e.name.endsWith(ext))
      )
        throw new UsageError(
          `project entry ${abs} looks like a source but is neither file nor directory; refusing to silently skip it`,
        );
    }
  };
  walk(root, 0);
  found.sort();
  return found;
}

/**
 * Expand check/build path args: a directory arg (one batch
 * `skott check <dir>`, E02-S08 AC2) expands to the sources under
 * it; anything else (files, missing paths) passes through to the
 * reader, which reports it precisely.
 */
function expandSourcePaths(paths: readonly string[], root: string): string[] {
  const out: string[] = [];
  for (const p of paths) {
    const abs = resolve(root, p);
    let isDir = false;
    try {
      isDir = statSync(abs).isDirectory();
    } catch {
      isDir = false;
    }
    if (isDir) out.push(...collectProjectSources(abs).map((rel) => join(relative(root, abs), rel)));
    else out.push(p);
  }
  return out;
}

function formatDiagnosticLine(d: Diagnostic): string {
  return `${d.file}:${d.span.startLine}:${d.span.startCol} ${d.code} ${d.message}`;
}

/**
 * `--json` framing (E03-S11 AC2): stdout carries ONLY NDJSON events
 * plus ONE final object (emitted by the dispatch wrapper in `main`);
 * every human/log line goes to stderr. The final object shape is
 * `{schemaVersion, command, exit, ok, meaning}` (+ extras per command).
 */
function finalJsonLine(
  command: string,
  exit: number,
  extra: Record<string, unknown> = {},
  meaningOverride?: string,
): string {
  const meaning =
    meaningOverride ?? EXIT_CODE_MEANINGS[exit as keyof typeof EXIT_CODE_MEANINGS] ?? "unknown";
  return JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    command,
    exit,
    ok: exit === EXIT_CODES.ok,
    meaning,
    ...extra,
  });
}

function emitJsonEvent(writeOut: (t: string) => void, obj: Record<string, unknown>): void {
  writeOut(JSON.stringify(obj));
}

async function runConfig(parsed: ParsedArgs, seams: MainSeams): Promise<number> {
  const writeOut = seams.writeOut ?? ((t: string) => console.log(t));
  const writeErr = seams.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const env = seams.env ?? process.env;
  // Direct human CLI surface (not a model-facing call): the invocation
  // itself is the user's ask; no TTY/`--yes` gate applies to `config`.
  const result = runConfigCommand({ paths: parsed.paths, homeDir: resolveHome(env) });
  if (parsed.json) {
    for (const line of result.lines) writeErr(line);
    if (result.data !== null)
      emitJsonEvent(writeOut, { event: "config", command: "config", ...result.data });
  } else {
    for (const line of result.lines) writeOut(line);
  }
  return result.exit;
}

/**
 * `skott run` (E03-S11 AC3): execute a built programme inside the
 * sandbox. Kernel floor 6.18 on the EXECUTING host: below it (or on
 * macOS) the run ROUTES to the configured run host (build host builds,
 * local client pulls/pushes the artefact, run host executes in its
 * sandbox) or exits 3 when no run host is configured. `--local` below
 * the floor refuses routing and exits 3. Never an MCP tool.
 */
async function runRun(
  parsed: ParsedArgs,
  seams: MainSeams,
  outcome?: { meaning?: string },
): Promise<number> {
  const writeOut = seams.writeOut ?? ((t: string) => console.log(t));
  const writeErr = seams.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const root = seams.cwd ?? process.cwd();
  const env = seams.env ?? process.env;
  const gate = seams.gate ?? defaultGateSeams();
  const target = parsed.paths[0];
  const runtimeArgs = parsed.paths.slice(1);
  if (parsed.unsafeNoSandbox) {
    auditRefusalRecord(
      {
        command: "run",
        argv: ["skott", "run"],
        projectRoot: root,
        actor: parsed.actor,
        unsafeNoSandbox: true,
      },
      gate,
    );
    writeErr("--unsafe-no-sandbox covers only check and build, never run (INTERIM-UNSAFE scope)");
    return EXIT_CODES.policyRefused;
  }
  if (target === undefined) {
    writeErr("skott run requires a target: skott run <source.rt|.rs|artefact> [args...]");
    return EXIT_CODES.usage;
  }
  let cfg: ReturnType<typeof readRemoteConfig> | null = null;
  try {
    cfg = readRemoteConfig(root);
  } catch (error) {
    console.error("[cli.run] [remote] config read failed", error);
    writeErr(error instanceof Error ? error.message : "invalid [remote] config");
    return EXIT_CODES.usage;
  }
  const runHost = parsed.runHost ?? cfg.runHost;
  const buildHost = parsed.remote ?? cfg.host;
  const platform = seams.platform ?? process.platform;
  const kernel = seams.kernelRelease ?? osRelease();
  const belowFloor = platform !== "linux" || !kernelAtLeastRunFloor(kernel);
  const wantsRoute = belowFloor || runHost !== null;
  const isSource = /\.(rt|rs)$/.test(target);
  // E03-S11 AC1 (cap LOW): a source run builds, so the unsupported-
  // edition usage gate enforced by check/build applies here too —
  // before either the routed or the local build, never after.
  if (isSource) {
    const edition = readEdition(root);
    if (edition !== null && edition !== SUPPORTED_EDITION) {
      writeErr(
        `skott: [language].edition ${JSON.stringify(edition)} is not supported (supported: ${SUPPORTED_EDITION}); edit skott.toml or run skott migrate when a migrator exists`,
      );
      return EXIT_CODES.usage;
    }
  }
  if (wantsRoute && !parsed.local) {
    if (runHost === null) {
      writeErr(
        platform === "linux"
          ? `skott run: kernel ${kernel} is below the ${RUN_KERNEL_FLOOR} run floor and no run host is configured — set [remote].runHost in skott.toml (e.g. "skott@192.168.1.141") or pass --run-host <user@host|alias> (exit 3)`
          : `skott run: macOS never executes locally (kernel floor ${RUN_KERNEL_FLOOR} applies to the executing Linux host) and no run host is configured — set [remote].runHost or pass --run-host <user@host|alias> (exit 3)`,
      );
      return EXIT_CODES.envMissing;
    }
    if (!isSource && !existsSync(resolve(root, target))) {
      writeErr(
        `skott run: target ${target} is not a source (.rt/.rs) and no local artefact file exists at ${resolve(root, target)}`,
      );
      return EXIT_CODES.usage;
    }
    return runRoutedRun({
      buildHost: isSource ? buildHost : null,
      runHost,
      remoteDirBase: cfg.dir,
      ...(isSource ? { sourcePath: target } : { localArtefactPath: resolve(root, target) }),
      runtimeArgs,
      projectRoot: root,
      mode: parsed.mode,
      localVersion: { version: SKOTT_VERSION, schemaVersion: SCHEMA_VERSION },
      json: parsed.json,
      writeOut,
      writeErr,
      ...(seams.runTransport !== undefined ? { seams: seams.runTransport } : {}),
      ...(seams.remotePollMs !== undefined ? { pollMs: seams.remotePollMs } : {}),
    });
  }
  if (belowFloor) {
    writeErr(
      `skott run --local: kernel ${kernel} is below the ${RUN_KERNEL_FLOOR} run floor on this host; refusing local execution (exit 3) — drop --local to route to the configured run host`,
    );
    return EXIT_CODES.envMissing;
  }
  // Local execution on a kernel >= 6.18 Linux host: build first when
  // the target is a source, then execute the artefact in the sandbox.
  const localRun = seams.localRun ?? (async (spec: RunSpec, s: GateSeams) => runSandboxed(spec, s));
  const emitOutput = (stdout: string, stderr: string): void => {
    if (parsed.json) {
      for (const line of stdout.split("\n"))
        if (line.length > 0)
          emitJsonEvent(writeOut, { event: "run-output", stream: "stdout", line });
      for (const line of stderr.split("\n"))
        if (line.length > 0)
          emitJsonEvent(writeOut, { event: "run-output", stream: "stderr", line });
    } else {
      if (stdout.length > 0) writeOut(stdout.trimEnd());
      if (stderr.length > 0) writeErr(stderr.trimEnd().split("\n").join("\n"));
    }
  };
  try {
    let artefact: string;
    if (isSource) {
      const compilerTree = env.SKOTT_COMPILER_TREE;
      if (compilerTree === undefined) {
        writeErr(
          "skott run: no compiler tree configured (SKOTT_COMPILER_TREE) to build the target — run `skott doctor`, set up the compiler, or route with [remote].runHost + [remote].host",
        );
        return EXIT_CODES.envMissing;
      }
      let pin;
      try {
        pin = readCompilerPin(root);
      } catch (error) {
        console.error("[cli.run] pin read failed", error);
        writeErr(error instanceof Error ? error.message : "invalid compiler pin");
        return EXIT_CODES.usage;
      }
      const sources = readSources([target], root);
      const first = sources[0];
      if (first === undefined) return EXIT_CODES.usage;
      const built = await (seams.runBuild ?? coreBuild)({
        actor: parsed.actor,
        source: first,
        compiler: {
          rev: pin.rev,
          compilerTree,
          bazelPath: env.SKOTT_BAZEL ?? "bazel",
          outputUserRoot: env.SKOTT_OUTPUT_USER_ROOT ?? join(root, ".skott", "bazel-root"),
          projectRoot: root,
        },
        seams: gate,
      });
      if (!built.ok) {
        for (const d of built.diagnostics)
          writeErr(`${d.file}:${d.span.startLine}:${d.span.startCol} ${d.code} ${d.message}`);
        // Cap E02-S10 (class sibling of the check/build LOW): a
        // build failure carrying SKOTT-T* transpile diagnostics is a
        // transpile failure, not a proof failure — same exit 1, its
        // own final --json meaning.
        if (outcome !== undefined && built.diagnostics.some((d) => d.code.startsWith("SKOTT-T")))
          outcome.meaning = "transpile failed";
        return EXIT_CODES.proofFailed;
      }
      const crate = basename(built.target).split(":").pop() ?? built.target;
      artefact = join(compilerTree, "bazel-bin", "tests", "skott_e02s07", crate, crate);
      if (!parsed.json)
        writeErr(
          `skott run: built ${built.target} (kernel ${kernel} meets the ${RUN_KERNEL_FLOOR} floor; executing locally in the sandbox)`,
        );
    } else {
      artefact = resolve(root, target);
      if (!existsSync(artefact)) {
        writeErr(`skott run: artefact ${target} not found at ${artefact}`);
        return EXIT_CODES.usage;
      }
    }
    const ran = await localRun(
      {
        command: "run",
        argv: [artefact, ...runtimeArgs],
        cwd: root,
        projectRoot: root,
        actor: parsed.actor,
        hostRole: "run",
      },
      gate,
    );
    emitOutput(ran.stdout, ran.stderr);
    return mapProgrammeExit(ran.exitCode);
  } catch (error) {
    if (error instanceof SandboxRefusal) {
      writeErr(error.message);
      return error.exitCode;
    }
    if (error instanceof UsageError) {
      writeErr(error.message);
      return EXIT_CODES.usage;
    }
    console.error("[cli.run] local run failed", error);
    writeErr("skott run failed unexpectedly; see stderr log");
    return EXIT_CODES.envMissing;
  }
}

async function runCheckOrBuild(
  parsed: ParsedArgs,
  seams: MainSeams,
  outcome?: { meaning?: string },
): Promise<number> {
  const writeErr = seams.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const root = seams.cwd ?? process.cwd();
  // `--mode` is validated at the boundary (E02-S08 AC2): anything but
  // unproved|proved|both is a usage error before any dispatch.
  const modeValue: string = parsed.mode ?? "both";
  if (modeValue !== "unproved" && modeValue !== "proved" && modeValue !== "both") {
    writeErr(
      `skott ${parsed.command}: --mode must be unproved, proved or both, got ${JSON.stringify(parsed.mode)}`,
    );
    return EXIT_CODES.usage;
  }
  // Source discovery (E02-S08 AC2): with no path args, check/build
  // the project's own .skott/.rt/.rs files; a directory arg expands
  // to the sources under it (one batch `skott check <dir>`).
  let discovered: string[] = [];
  let discoveryFailed = false;
  let discoveryError = "";
  if (parsed.paths.length === 0) {
    try {
      discovered = collectProjectSources(root);
    } catch (error) {
      console.error("[cli.check] project source discovery failed", error);
      discoveryFailed = true; // never claim the empty state on a failed scan
      discoveryError = error instanceof Error ? error.message : "project source scan failed";
    }
  }
  const mode = modeValue as "both" | "unproved" | "proved";
  let sourcePaths: string[];
  try {
    sourcePaths = parsed.paths.length > 0 ? expandSourcePaths(parsed.paths, root) : discovered;
  } catch (error) {
    if (error instanceof UsageError) {
      writeErr(error.message);
      return EXIT_CODES.usage;
    }
    console.error("[cli.check] expanding source paths failed", error);
    writeErr("cannot scan source paths; see stderr log");
    return EXIT_CODES.usage;
  }
  // E02-S04 AC5: no sources and no explicit paths -> the
  // "empty" state: hint `skott init`, exit 0, before any
  // remote/compiler gate (there is nothing to check).
  if (
    parsed.command === "check" &&
    parsed.paths.length === 0 &&
    discovered.length === 0 &&
    !discoveryFailed
  ) {
    const hint =
      "skott check: no .skott files found (state: empty) — run `skott init` to create a project";
    if (parsed.json) {
      writeErr(hint);
      emitJsonEvent(seams.writeOut ?? console.log, {
        event: "check-empty",
        command: "check",
        state: "empty",
        hint: "run `skott init` to create a project",
      });
    } else {
      (seams.writeOut ?? console.log)(hint);
    }
    return EXIT_CODES.ok;
  }
  const env = seams.env ?? process.env;
  const gate = seams.gate ?? defaultGateSeams();
  // E03-S05 remote mode (AC1/AC5): `[remote].host`, `--remote`, or
  // macOS selects remote execution — macOS NEVER attempts a local
  // check/build. `--unsafe-no-sandbox` still never covers a remote
  // host (INTERIM-UNSAFE): refused audited exit 4 before any prompt
  // or spawn.
  const platform = seams.platform ?? process.platform;
  let remoteCfg: ReturnType<typeof readRemoteConfig> | null = null;
  let remoteCfgError: unknown = null;
  try {
    remoteCfg = readRemoteConfig(root);
  } catch (error) {
    remoteCfgError = error;
  }
  const remoteHost = parsed.remote ?? remoteCfg?.host ?? null;
  // `--local` (E03-S11): an explicit local request suppresses the
  // CONFIG-based remote selection ([remote].host) — this is what the
  // remote job's inner check/build passes, since the session copy of
  // skott.toml legitimately carries [remote].host for the OUTER
  // dispatch and must not re-dispatch remotely from inside the
  // sandbox (no network there). An explicit `--remote` flag and the
  // macOS never-local rule still win over `--local`.
  const wantsRemote =
    parsed.remote !== null || (remoteHost !== null && !parsed.local) || platform === "darwin";
  // An invalid [remote] config is an error only when remote mode is
  // actually selected; a purely local Linux check warns and continues.
  if (remoteCfgError !== null && wantsRemote) {
    console.error("[cli] [remote] config read failed", remoteCfgError);
    writeErr(remoteCfgError instanceof Error ? remoteCfgError.message : "invalid [remote] config");
    return 2;
  }
  if (remoteCfgError !== null) {
    console.error("[cli] [remote] config read failed (ignored for local run)", remoteCfgError);
    writeErr(
      `warning: invalid [remote] config ignored for this local run: ${remoteCfgError instanceof Error ? remoteCfgError.message : "see stderr log"}`,
    );
  }
  if (wantsRemote) {
    if (remoteCfg === null) remoteCfg = readRemoteConfig(root);
    if (parsed.unsafeNoSandbox) {
      try {
        authorize(
          {
            command: parsed.command,
            argv: [env.SKOTT_BAZEL ?? "bazel", "build"],
            projectRoot: root,
            actor: parsed.actor,
            unsafeNoSandbox: true,
            remote: true,
          },
          gate,
        );
      } catch (error) {
        if (error instanceof SandboxRefusal) {
          writeErr(error.message);
          return error.exitCode;
        }
        console.error("[cli] remote unsafe refusal failed", error);
        return 4;
      }
      auditRefusalRecord(
        {
          command: parsed.command,
          argv: [env.SKOTT_BAZEL ?? "bazel", "build"],
          projectRoot: root,
          actor: parsed.actor,
          unsafeNoSandbox: true,
          remote: true,
        },
        gate,
      );
      writeErr("--unsafe-no-sandbox never covers a remote host (INTERIM-UNSAFE scope)");
      return 4;
    }
    if (remoteHost === null) {
      // macOS with no remote configured: exit 3 + setup hint, never local (AC5).
      writeErr(macRemoteHint(null));
      return 3;
    }
    // A failed local scan must never dispatch remotely as if the
    // (possibly empty) scanned set were the whole project (cap F1).
    if (discoveryFailed) {
      writeErr(discoveryError);
      return EXIT_CODES.usage;
    }
    const sessionRunner = seams.remoteSession ?? runRemoteSession;
    return sessionRunner({
      host: remoteHost,
      remoteDirBase: remoteCfg.dir,
      cpuset: remoteCfg.cpuset,
      ...(remoteCfg.outputRoot !== null ? { outputRoot: remoteCfg.outputRoot } : {}),
      projectRoot: root,
      command: parsed.command,
      args: sourcePaths,
      mode,
      dryRun: parsed.dryRun,
      localVersion: { version: SKOTT_VERSION, schemaVersion: SCHEMA_VERSION },
      ...(seams.writeOut !== undefined ? { writeOut: seams.writeOut } : {}),
      writeErr,
      ...(seams.remotePollMs !== undefined ? { pollMs: seams.remotePollMs } : {}),
    });
  }
  if (discoveryFailed) {
    writeErr(discoveryError);
    return EXIT_CODES.usage;
  }
  const scope = unsafeScopeError(parsed);
  if (scope !== null) {
    try {
      authorize(
        {
          command: parsed.command,
          argv: [env.SKOTT_BAZEL ?? "bazel", "build"],
          projectRoot: root,
          actor: parsed.actor,
          unsafeNoSandbox: true,
        },
        gate,
      );
    } catch (error) {
      if (error instanceof SandboxRefusal) {
        writeErr(error.message);
        return error.exitCode;
      }
      console.error("[cli] scope refusal failed", error);
      return 4;
    }
    // authorize() unexpectedly allowed an out-of-scope command:
    // refuse audited rather than proceeding.
    auditRefusalRecord(
      {
        command: parsed.command,
        argv: [env.SKOTT_BAZEL ?? "bazel", "build"],
        projectRoot: root,
        actor: parsed.actor,
        unsafeNoSandbox: true,
      },
      gate,
    );
    writeErr(scope);
    return 4;
  }
  const compilerTree = env.SKOTT_COMPILER_TREE;
  const bazelPath = env.SKOTT_BAZEL ?? "bazel";
  const outputUserRoot = env.SKOTT_OUTPUT_USER_ROOT ?? join(root, ".skott", "bazel-root");
  if (compilerTree === undefined || sourcePaths.length === 0) {
    auditRefusalRecord(
      {
        command: parsed.command,
        argv: [bazelPath, "build"],
        projectRoot: root,
        actor: parsed.actor,
        ...(parsed.unsafeNoSandbox ? { unsafeNoSandbox: true } : {}),
      },
      gate,
    );
    writeErr(
      compilerTree === undefined
        ? `${parsed.command}: no compiler tree configured (SKOTT_COMPILER_TREE); no working sandbox on this host either — run \`skott doctor\`, then pass --unsafe-no-sandbox for an interim unsandboxed ${parsed.command}`
        : `${parsed.command}: no source paths given (usage: skott ${parsed.command} <file.skott|file.rt|file.rs...>)`,
    );
    return 3;
  }
  let pin;
  try {
    pin = readCompilerPin(root);
  } catch (error) {
    console.error("[cli.check] pin read failed", error);
    writeErr(error instanceof Error ? error.message : "invalid compiler pin");
    return 2;
  }
  // E03-S11 AC1: an unsupported [language].edition is a usage error
  // (exit 2 + hint), independent of the compiler pin.
  const edition = readEdition(root);
  if (edition !== null && edition !== SUPPORTED_EDITION) {
    writeErr(
      `skott: [language].edition ${JSON.stringify(edition)} is not supported (supported: ${SUPPORTED_EDITION}); edit skott.toml or run skott migrate when a migrator exists`,
    );
    return EXIT_CODES.usage;
  }
  let sources: SourceInput[];
  try {
    sources = readSources(sourcePaths, root);
  } catch (error) {
    if (error instanceof UsageError) {
      writeErr(error.message);
      return 2;
    }
    console.error("[cli.check] source read failed", error);
    writeErr("cannot read sources; see stderr log");
    return 2;
  }
  let cpuset: string | null = null;
  try {
    cpuset = readRemoteCpuset(root);
  } catch (error) {
    console.error("[cli.check] [remote].cpuset read failed", error);
    writeErr(error instanceof Error ? error.message : "invalid [remote].cpuset");
    return 2;
  }
  const checkCompilerOpts = {
    rev: pin.rev,
    compilerTree,
    bazelPath,
    outputUserRoot,
    projectRoot: root,
    ...(cpuset !== null ? { cpuset } : {}),
    ...(env.BAZELISK_HOME !== undefined ? { bazeliskHome: env.BAZELISK_HOME } : {}),
    ...(seams.sandboxRunner !== undefined ? { runner: seams.sandboxRunner } : {}),
  };
  // Transpile `.skott` sources first (E02-S08 AC2/AC4): writes
  // `.skott/out/*.rt` + `.rt.map.json`; a transpile error prints its
  // SKOTT-T* diagnostics and exits 1 with ZERO compiler spawns.
  const prepared = prepareSources(sources, { root, edition: edition ?? SUPPORTED_EDITION });
  const printDiagnostic = (d: Diagnostic): void => {
    if (parsed.json) {
      emitJsonEvent(seams.writeOut ?? console.log, { event: "diagnostic", diagnostic: d });
    } else {
      writeErr(formatDiagnosticLine(d));
      // Backlog (b): unclassified compiler output is data — print the
      // verbatim raw text, never drop it behind a bare code line.
      if (d.code === "RATTLE-UNCLASSIFIED" && d.raw.length > 0) writeErr(d.raw.trimEnd());
    }
  };
  for (const d of prepared.diagnostics) printDiagnostic(d);
  if (prepared.failed) {
    // E02-S10 LOW (from E02-S08): a transpile/parse failure is NOT a
    // proof failure — the final --json object names its own meaning
    // (exit stays 1, the compiler still never runs).
    if (outcome !== undefined) outcome.meaning = "transpile failed";
    return EXIT_CODES.proofFailed;
  }
  if (parsed.dryRun) {
    // AC2: --dry-run prints the exact sandbox argv, spawns nothing.
    const first = prepared.compilerSources[0];
    const crateName = sanitizedCrateName(first?.path ?? "main.rt", new Set());
    const target = `//tests/skott_e02s07/${crateName}:${crateName}`;
    const argv = buildCheckSandboxArgv({ ...checkCompilerOpts, actor: parsed.actor }, target);
    (seams.writeOut ?? console.log)(JSON.stringify(argv));
    return 0;
  }
  // The MODULE.bazel workspace guard lives in the adapter now
  // (E02-S08 backlog (d)): coreCheck throws CompilerWorkspaceError
  // (exit 3) before spawning, for CLI and MCP callers alike; the CLI
  // audits it and prints the one plain line.
  try {
    const reporter = startProgressReporter({
      label: `${parsed.command} --mode ${mode}`,
      writeErr,
      ...(seams.progressIntervalMs !== undefined ? { intervalMs: seams.progressIntervalMs } : {}),
      ...(seams.progressTimer !== undefined ? { seams: seams.progressTimer } : {}),
    });
    let result: Awaited<ReturnType<typeof coreCheck>>;
    try {
      result = await coreCheck({
        actor: parsed.actor,
        sources: prepared.compilerSources,
        mode,
        compiler: {
          ...checkCompilerOpts,
          ...(parsed.unsafeNoSandbox ? { unsafeNoSandbox: true } : {}),
          ...(parsed.remote !== null ? { remote: true } : {}),
        },
        seams: gate,
      });
    } finally {
      reporter.stop();
    }
    const rowAccepted = (row: (typeof result.rows)[number]): boolean =>
      mode === "unproved"
        ? row.unproved?.ok === true
        : mode === "proved"
          ? row.proved?.ok === true
          : row.verdict === "accepted";
    for (const row of result.rows) {
      const col = (ok: boolean | null) => (ok === null ? "not-run" : ok ? "ok" : "fail");
      const verdict = rowAccepted(row) ? "accepted" : "rejected";
      if (parsed.json) {
        // AC3: NDJSON events on stdout; diagnostics are events too, never bare log lines.
        emitJsonEvent(seams.writeOut ?? console.log, {
          event: "check-row",
          source: row.source,
          unproved: row.unproved?.ok ?? null,
          proved: row.proved?.ok ?? null,
          verdict,
        });
      } else if (!parsed.quiet) {
        (seams.writeOut ?? console.log)(
          `${row.source}: unproved=${col(row.unproved?.ok ?? null)} proved=${col(row.proved?.ok ?? null)} verdict=${verdict}`,
        );
      }
      for (const raw of [
        ...(row.unproved?.diagnostics ?? []),
        ...(row.proved?.diagnostics ?? []),
      ]) {
        // AC3: map `.rt` diagnostics back to `.skott` file:line:col.
        printDiagnostic(mapAdapterDiagnostic(raw, prepared, row.source));
      }
    }
    return result.rows.every(rowAccepted) ? EXIT_CODES.ok : EXIT_CODES.proofFailed;
  } catch (error) {
    if (error instanceof CompilerWorkspaceError) {
      auditRefusalRecord(
        {
          command: parsed.command,
          argv: [bazelPath, "build"],
          projectRoot: root,
          actor: parsed.actor,
          ...(parsed.unsafeNoSandbox ? { unsafeNoSandbox: true } : {}),
        },
        gate,
      );
      writeErr(error.message);
      return EXIT_CODES.envMissing;
    }
    if (error instanceof SandboxRefusal) {
      writeErr(error.message);
      return error.exitCode;
    }
    console.error("[cli.check] adapter check failed", error);
    writeErr("compiler check failed unexpectedly; see stderr log");
    return EXIT_CODES.envMissing;
  }
}

/**
 * `skott mcp` (E03-S07): the composition root. Real check/build
 * runners over coreCheck/coreBuild + prepareSources (the same
 * transpile/map pipeline as the CLI check path); the server itself
 * lives in packages/mcp. Logs reach stderr only (the mcp package
 * redirects console.* there before connecting the transport).
 */
interface McpRunContext {
  root: string;
  env: Record<string, string | undefined>;
  gate: GateSeams;
}

function mcpSourcePaths(ctx: McpRunContext, paths: readonly string[] | undefined): string[] {
  try {
    return paths !== undefined && paths.length > 0
      ? expandSourcePaths(paths, ctx.root)
      : collectProjectSources(ctx.root);
  } catch (error) {
    if (error instanceof UsageError) {
      throw mcpToolError("INVALID_INPUT", error.message, false, "code-execution");
    }
    console.error("[cli.mcp] source discovery failed", error);
    throw mcpToolError("INVALID_INPUT", "cannot scan project sources", false, "code-execution");
  }
}

function mcpCompilerOpts(ctx: McpRunContext) {
  const compilerTree = ctx.env.SKOTT_COMPILER_TREE;
  if (compilerTree === undefined) {
    throw mcpToolError(
      "ENV_MISSING",
      "no compiler tree configured (SKOTT_COMPILER_TREE) on this host",
      true,
      "code-execution",
    );
  }
  let pin;
  try {
    pin = readCompilerPin(ctx.root);
  } catch (error) {
    console.error("[cli.mcp] pin read failed", error);
    throw mcpToolError(
      "ENV_MISSING",
      error instanceof Error ? error.message : "invalid compiler pin",
      false,
      "code-execution",
    );
  }
  let cpuset: string | null = null;
  try {
    cpuset = readRemoteCpuset(ctx.root);
  } catch (error) {
    console.error("[cli.mcp] [remote].cpuset read failed", error);
    throw mcpToolError("INVALID_INPUT", "invalid [remote].cpuset", false, "code-execution");
  }
  return {
    rev: pin.rev,
    compilerTree,
    bazelPath: ctx.env.SKOTT_BAZEL ?? "bazel",
    outputUserRoot: ctx.env.SKOTT_OUTPUT_USER_ROOT ?? join(ctx.root, ".skott", "bazel-root"),
    projectRoot: ctx.root,
    ...(cpuset !== null ? { cpuset } : {}),
    ...(ctx.env.BAZELISK_HOME !== undefined ? { bazeliskHome: ctx.env.BAZELISK_HOME } : {}),
  };
}

function mcpEdition(ctx: McpRunContext): string {
  const edition = readEdition(ctx.root) ?? SUPPORTED_EDITION;
  if (edition !== SUPPORTED_EDITION) {
    throw mcpToolError(
      "UNSUPPORTED_EDITION",
      `[language].edition ${JSON.stringify(edition)} is not supported (supported: ${SUPPORTED_EDITION})`,
      false,
      "code-execution",
    );
  }
  return edition;
}

function mcpPrepare(ctx: McpRunContext, sourcePaths: readonly string[]) {
  let sources;
  try {
    sources = readSources([...sourcePaths], ctx.root);
  } catch (error) {
    if (error instanceof UsageError) {
      throw mcpToolError("INVALID_INPUT", error.message, false, "code-execution");
    }
    console.error("[cli.mcp] source read failed", error);
    throw mcpToolError("INVALID_INPUT", "cannot read sources", false, "code-execution");
  }
  return prepareSources(sources, { root: ctx.root, edition: mcpEdition(ctx) });
}

function mcpStartDetached(
  ctx: McpRunContext,
  command: "check" | "build",
  sourcePaths: readonly string[],
  mode: string,
): { jobId: string; progress: ReturnType<typeof coreGetJob>["progress"] } {
  const compilerOpts = mcpCompilerOpts(ctx);
  const entry = resolve(process.argv[1] ?? join(ctx.root, "packages", "cli", "dist", "index.js"));
  const env: Record<string, string> = {};
  for (const key of [
    "SKOTT_COMPILER_TREE",
    "SKOTT_BAZEL",
    "SKOTT_OUTPUT_USER_ROOT",
    "BAZELISK_HOME",
  ]) {
    const v = ctx.env[key];
    if (v !== undefined) env[key] = v;
  }
  const spec: RunSpec = {
    command,
    argv: [process.execPath, entry, command, ...sourcePaths, "--mode", mode, "--local"],
    cwd: ctx.root,
    projectRoot: ctx.root,
    actor: "mcp",
    mode: mode as "unproved" | "proved" | "both",
    env,
    readWriteBinds: [
      join(ctx.root, ".skott"),
      compilerOpts.compilerTree,
      compilerOpts.outputUserRoot,
    ],
  };
  const started = coreStartJob({ spec, jobsRoot: join(ctx.root, ".skott", "jobs") });
  const view = coreGetJob({ jobId: started.jobId, jobsRoot: join(ctx.root, ".skott", "jobs") });
  return { jobId: started.jobId, progress: view.progress };
}

function makeMcpCheckRunner(ctx: McpRunContext): CheckRunner {
  return async ({ paths, mode, wait }) => {
    const sourcePaths = mcpSourcePaths(ctx, paths);
    if (sourcePaths.length === 0) {
      return { diagnostics: [], artifacts: [], accepted: true, exit: 0, state: "empty" };
    }
    if (!wait) {
      const { jobId, progress } = mcpStartDetached(ctx, "check", sourcePaths, mode);
      return { diagnostics: [], artifacts: [], jobId, progress };
    }
    const compilerOpts = mcpCompilerOpts(ctx);
    const prepared = mcpPrepare(ctx, sourcePaths);
    if (prepared.failed) {
      return {
        diagnostics: prepared.diagnostics,
        artifacts: [],
        accepted: false,
        exit: 1,
        rows: [],
      };
    }
    let result;
    try {
      result = await coreCheck({
        actor: "mcp",
        sources: prepared.compilerSources,
        mode,
        compiler: compilerOpts,
        seams: ctx.gate,
      });
    } catch (error) {
      if (error instanceof CompilerWorkspaceError) {
        throw mcpToolError("ENV_MISSING", error.message, true, "code-execution");
      }
      throw error;
    }
    const diagnostics: Diagnostic[] = [...prepared.diagnostics];
    const rows = result.rows.map((row) => {
      const mapCol = (col: (typeof row)["unproved"]) =>
        col === null || col === undefined
          ? undefined
          : {
              ok: col.ok,
              exitCode: col.exitCode,
              diagnostics: col.diagnostics.map((d) =>
                mapAdapterDiagnostic(d, prepared, row.source),
              ),
            };
      const unproved = mapCol(row.unproved);
      const proved = mapCol(row.proved);
      diagnostics.push(...(unproved?.diagnostics ?? []), ...(proved?.diagnostics ?? []));
      return {
        source: row.source,
        verdict: row.verdict,
        ...(unproved !== undefined ? { unproved } : {}),
        ...(proved !== undefined ? { proved } : {}),
      };
    });
    return {
      diagnostics,
      artifacts: [],
      accepted: result.accepted,
      exit: result.accepted ? 0 : 1,
      rows,
    };
  };
}

function makeMcpBuildRunner(ctx: McpRunContext): BuildRunner {
  return async ({ paths, mode, wait }) => {
    const sourcePaths = mcpSourcePaths(ctx, paths);
    if (sourcePaths.length === 0) {
      return { diagnostics: [], artifacts: [], ok: true, exit: 0, state: "empty" };
    }
    if (!wait) {
      const { jobId, progress } = mcpStartDetached(ctx, "build", sourcePaths, mode);
      return { diagnostics: [], artifacts: [], ok: false, jobId, progress };
    }
    const compilerOpts = mcpCompilerOpts(ctx);
    const prepared = mcpPrepare(ctx, sourcePaths);
    if (prepared.failed) {
      return { diagnostics: prepared.diagnostics, artifacts: [], ok: false, exit: 1, targets: [] };
    }
    const diagnostics: Diagnostic[] = [...prepared.diagnostics];
    const targets: string[] = [];
    let ok = true;
    try {
      for (const source of prepared.compilerSources) {
        const built = await coreBuild({
          actor: "mcp",
          source,
          compiler: compilerOpts,
          seams: ctx.gate,
        });
        targets.push(built.target);
        if (!built.ok) ok = false;
        for (const d of built.diagnostics)
          diagnostics.push(mapAdapterDiagnostic(d, prepared, source.path));
      }
    } catch (error) {
      if (error instanceof CompilerWorkspaceError) {
        throw mcpToolError("ENV_MISSING", error.message, true, "code-execution");
      }
      throw error;
    }
    return { diagnostics, artifacts: ok ? targets : [], ok, exit: ok ? 0 : 1, targets };
  };
}

/**
 * E03-S08 remote proxy runners: same server, remote backend.
 * Source paths are shipped project-relative (the remote session is
 * a copy of the project root); a path outside the root is refused
 * INVALID_INPUT — never silently re-rooted onto the remote host.
 */
function mcpRemoteRelPaths(ctx: McpRunContext, paths: readonly string[] | undefined): string[] {
  const sourcePaths = mcpSourcePaths(ctx, paths);
  return sourcePaths.map((p) => {
    const abs = resolve(ctx.root, p);
    const rel = relative(ctx.root, abs);
    if (rel === "" || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
      throw mcpToolError(
        "INVALID_INPUT",
        `source path ${JSON.stringify(p)} is outside the project root and cannot be shipped remotely`,
        false,
        "code-execution",
      );
    }
    return rel.split(sep).join("/");
  });
}

function makeRemoteMcpRunner(
  ctx: McpRunContext,
  backend: RemoteMcpBackend,
  command: "check" | "build",
): CheckRunner | BuildRunner {
  const run = async (args: {
    paths: readonly string[] | undefined;
    mode: "unproved" | "proved" | "both";
    wait: boolean;
  }) => {
    const relPaths = mcpRemoteRelPaths(ctx, args.paths);
    if (relPaths.length === 0) {
      return command === "check"
        ? { diagnostics: [], artifacts: [], accepted: true, exit: 0, state: "empty" }
        : { diagnostics: [], artifacts: [], ok: true, exit: 0, state: "empty" };
    }
    try {
      if (!args.wait) {
        const { jobId, progress } = await backend.start(command, relPaths, args.mode);
        return command === "check"
          ? { diagnostics: [], artifacts: [], jobId, progress }
          : { diagnostics: [], artifacts: [], ok: false, jobId, progress };
      }
      const result = await backend.runSync(command, relPaths, args.mode);
      const exit = result.exit as 0 | 1 | 2 | 3 | 4;
      return command === "check"
        ? {
            diagnostics: result.diagnostics,
            artifacts: result.artifacts,
            accepted: exit === 0,
            exit,
            rows: [],
          }
        : {
            diagnostics: result.diagnostics,
            artifacts: result.artifacts,
            ok: exit === 0,
            exit,
            targets: result.artifacts,
          };
    } catch (error) {
      if (error instanceof McpToolError || error instanceof UsageError) throw error;
      console.error(`[cli.mcp-remote ${command}] remote job failed`, error);
      throw mcpToolError(
        "ENV_MISSING",
        "remote job failed; see server stderr log",
        true,
        "code-execution",
      );
    }
  };
  return run as CheckRunner;
}

async function runMcpCommand(parsed: ParsedArgs, seams: MainSeams): Promise<number> {
  const writeErr = seams.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const root = seams.cwd ?? process.cwd();
  const env = seams.env ?? process.env;
  const gate = seams.gate ?? defaultGateSeams();
  if (parsed.unsafeNoSandbox) {
    auditRefusalRecord(
      {
        command: "mcp",
        argv: ["skott", "mcp"],
        projectRoot: root,
        actor: parsed.actor,
        unsafeNoSandbox: true,
      },
      gate,
    );
    writeErr("--unsafe-no-sandbox covers only check and build, never mcp (INTERIM-UNSAFE scope)");
    return EXIT_CODES.policyRefused;
  }
  // E03-S08 AC1: `skott mcp --remote <alias>` is a LOCAL stdio
  // server whose check/build/get_job run through the remote job
  // protocol — no long-lived ssh stdio tunnel.
  let remoteBackend: RemoteMcpBackend | undefined;
  if (parsed.remote !== null) {
    let remoteCfg: ReturnType<typeof readRemoteConfig>;
    try {
      remoteCfg = readRemoteConfig(root);
    } catch (error) {
      console.error("[cli.mcp-remote] [remote] config read failed", error);
      writeErr(error instanceof Error ? error.message : "invalid [remote] config");
      return EXIT_CODES.usage;
    }
    const factory = seams.remoteMcpBackend ?? createRemoteMcpBackend;
    remoteBackend = factory({
      host: parsed.remote,
      remoteDirBase: remoteCfg.dir,
      projectRoot: root,
      cpuset: remoteCfg.cpuset,
      ...(remoteCfg.outputRoot !== null ? { outputRoot: remoteCfg.outputRoot } : {}),
      localVersion: { version: SKOTT_VERSION, schemaVersion: SCHEMA_VERSION },
      ...(seams.remotePollMs !== undefined ? { pollMs: seams.remotePollMs } : {}),
    });
  }
  let compilerRev = "unknown";
  try {
    compilerRev = readCompilerPin(root).rev;
  } catch (error) {
    console.error("[cli.mcp] pin read failed; handshake compilerRev=unknown", error);
  }
  const edition = readEdition(root) ?? SUPPORTED_EDITION;
  if (edition !== SUPPORTED_EDITION) {
    writeErr(
      `skott: [language].edition ${JSON.stringify(edition)} is not supported (supported: ${SUPPORTED_EDITION}); edit skott.toml or run skott migrate when a migrator exists`,
    );
    return EXIT_CODES.usage;
  }
  const ctx: McpRunContext = { root, env, gate };
  // Lazy AnTT index: built (or cache-loaded) on first lookup only,
  // never at server start; absent a compiler tree the tool reports
  // LEMMA_INDEX_UNAVAILABLE instead of an empty result.
  let lemmaIndex: Bm25Index | undefined;
  let lemmaTried = false;
  const lemmaSearcher = {
    search: (query: string, limit: number) => {
      if (!lemmaTried) {
        lemmaTried = true;
        try {
          lemmaIndex = ensureAnttIndex({ treeRoot: env.SKOTT_COMPILER_TREE ?? "", env }).index;
        } catch (error) {
          console.error("[cli.mcp] AnTT index build failed", error);
          throw mcpToolError(
            "LEMMA_INDEX_UNAVAILABLE",
            "AnTT lemma index could not be built from the compiler tree",
            true,
            "read",
          );
        }
      }
      if (lemmaIndex === undefined) throw new Error("AnTT index unavailable");
      return lemmaIndex.search(query, limit);
    },
  };
  const remoteGetJob =
    (backend: RemoteMcpBackend): GetJobRunner =>
    async (input) => {
      try {
        return await backend.getJob(input);
      } catch (error) {
        if (error instanceof RangeError) throw error; // server maps job-not-found (AC2)
        console.error("[cli.mcp-remote get_job] remote tail failed", error);
        throw mcpToolError(
          "ENV_MISSING",
          "remote job lookup failed; see server stderr log",
          true,
          "read",
        );
      }
    };
  const deps: SkottMcpDeps = {
    projectRoot: root,
    info: { skottVersion: SKOTT_VERSION, schemaVersion: SCHEMA_VERSION, compilerRev, edition },
    check:
      remoteBackend !== undefined
        ? makeRemoteMcpRunner(ctx, remoteBackend, "check")
        : makeMcpCheckRunner(ctx),
    build:
      remoteBackend !== undefined
        ? (makeRemoteMcpRunner(ctx, remoteBackend, "build") as BuildRunner)
        : makeMcpBuildRunner(ctx),
    gateSeams: gate,
    ...(remoteBackend !== undefined ? { getJob: remoteGetJob(remoteBackend) } : {}),
    ...(env.SKOTT_COMPILER_TREE !== undefined && remoteBackend === undefined
      ? { lemmaSearcher }
      : {}),
  };
  const runStdio = seams.mcpStdio ?? runSkottMcpStdio;
  return runStdio(deps);
}

async function runSetup(parsed: ParsedArgs, seams: MainSeams): Promise<number> {
  const writeErr = seams.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const writeOut = seams.writeOut ?? ((t: string) => console.log(t));
  const root = seams.cwd ?? process.cwd();
  const env = seams.env ?? process.env;
  const gate = seams.gate ?? defaultGateSeams();
  // Every setup refusal below is audited (AC5d) with its AC5 exit code
  // before anything runs: unsafe flag -> 4, no --yes / no TTY -> 3,
  // typed decline -> 4.
  const setupSpec = {
    command: "setup",
    argv: ["skott", "setup"],
    projectRoot: root,
    actor: parsed.actor,
    ...(parsed.unsafeNoSandbox ? { unsafeNoSandbox: true } : {}),
  };
  if (parsed.unsafeNoSandbox) {
    auditRefusalRecord(setupSpec, gate);
    writeErr(
      "--unsafe-no-sandbox never covers compiler setup; setup is a separate ask-first action",
    );
    return 4;
  }
  if (parsed.dryRun) {
    // AC1/AC2: --dry-run prints the setup-phase sandbox argv (network on,
    // $HOME hidden, writes only to the cache dir), spawns nothing.
    let dryPin;
    try {
      dryPin = readCompilerPin(root);
    } catch (error) {
      console.error("[cli.setup] pin read failed (dry-run)", error);
      writeErr(error instanceof Error ? error.message : "invalid compiler pin");
      return 2;
    }
    const cacheDir = compilerCacheDir(dryPin.sha256, env.HOME ?? undefined);
    // Seed via the one workspace convention (E02-S08 backlog (c)).
    const seedSource =
      env.SKOTT_SEED_BINARY ??
      (env.SKOTT_COMPILER_TREE !== undefined
        ? seedBinaryPathOf(env.SKOTT_COMPILER_TREE)
        : undefined);
    const argv = buildSandboxArgv({
      command: "setup",
      argv:
        seedSource !== undefined
          ? ["/bin/cp", seedSource, join(cacheDir, "rattle")]
          : ["skott", "setup"],
      projectRoot: root,
      actor: parsed.actor,
      network: true,
      cacheDir,
      yes: true,
      ...(env.SKOTT_COMPILER_TREE !== undefined
        ? { readOnlyBinds: [env.SKOTT_COMPILER_TREE] }
        : {}),
    });
    writeOut(JSON.stringify(argv));
    return 0;
  }
  // AC2 (--json): the human first-build message is a log line -> stderr.
  if (parsed.json) writeErr(FIRST_BUILD_MESSAGE);
  else writeOut(FIRST_BUILD_MESSAGE);
  if (!parsed.yes) {
    auditRefusalRecord(setupSpec, gate);
    writeErr(
      "compiler setup refused: pass --yes after reading the first-build cost (setup also needs a TTY confirmation)",
    );
    return 3;
  }
  const isTty = seams.stdinIsTTY ?? gate.stdinIsTTY;
  if (!isTty || !gate.stdoutIsTTY || !gate.openDevTty()) {
    auditRefusalRecord(setupSpec, gate);
    writeErr("compiler setup refused: no TTY confirmation available (fail closed)");
    return 3;
  }
  gate.writeStderr('compiler setup (network on, fetch/verify/build) — type "yes" to continue: ');
  if (gate.promptYes().trim() !== "yes") {
    auditRefusalRecord(setupSpec, gate);
    writeErr("compiler setup declined");
    return 4;
  }
  let pin;
  try {
    pin = readCompilerPin(root);
  } catch (error) {
    console.error("[cli.setup] pin read failed", error);
    writeErr(error instanceof Error ? error.message : "invalid compiler pin");
    return 2;
  }
  try {
    const result = await coreSetup({
      pin,
      opts: {
        yes: true,
        log: writeOut,
        ...(env.SKOTT_COMPILER_TREE !== undefined ? { treeDir: env.SKOTT_COMPILER_TREE } : {}),
        ...(env.SKOTT_SEED_BINARY !== undefined ? { seedBinaryFrom: env.SKOTT_SEED_BINARY } : {}),
      },
      actor: parsed.actor,
      projectRoot: root,
      seams: gate,
    });
    if (parsed.json)
      writeErr(
        result.cacheHit ? `cache hit: ${result.cacheDir}` : `compiler ready: ${result.cacheDir}`,
      );
    else
      writeOut(
        result.cacheHit ? `cache hit: ${result.cacheDir}` : `compiler ready: ${result.cacheDir}`,
      );
    return 0;
  } catch (error) {
    if (error instanceof SandboxRefusal) {
      // coreSetup already audited this refusal before throwing.
      writeErr(error.message);
      return error.exitCode;
    }
    console.error("[cli.setup] ensureCompiler failed", error);
    writeErr(error instanceof Error ? error.message : "compiler setup failed");
    return 3;
  }
}

async function runRemoteRunCommand(parsed: ParsedArgs, seams: MainSeams): Promise<number> {
  const writeOut = seams.writeOut ?? ((t: string) => console.log(t));
  const writeErr = seams.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const root = seams.cwd ?? process.cwd();
  const jobSpecText = parsed.paths[0];
  if (jobSpecText === undefined) {
    writeErr("remote-run requires a typed JobSpec (JSON object argument), never a shell string");
    return 2;
  }
  const sessionDir = parsed.paths[1] ?? parsed.sessionDir ?? root;
  if (parsed.remote !== null) {
    // Local proxy form: `skott remote-run --remote <host> <JobSpec-json> <sessionDir>`.
    if (parsed.dryRun) {
      let spec: unknown = null;
      try {
        spec = JSON.parse(jobSpecText) as unknown;
      } catch (error) {
        console.error("[cli.remote-run dry-run] JobSpec parse failed", error);
      }
      if (spec !== null && typeof spec === "object") {
        try {
          writeOut(JSON.stringify(buildRemoteRunSshArgs(parsed.remote, spec as never, sessionDir)));
        } catch (error) {
          console.error("[cli.remote-run dry-run] argv build refused", error);
          writeErr("remote-run --dry-run refused: unsafe session dir/job id (see stderr log)");
          return 2;
        }
        return 0;
      }
      writeErr("remote-run --dry-run requires a parseable JobSpec JSON object");
      return 2;
    }
    let wireSpec: string;
    try {
      const parsedSpec = JSON.parse(jobSpecText) as unknown;
      if (parsedSpec === null || typeof parsedSpec !== "object" || Array.isArray(parsedSpec)) {
        writeErr("remote-run accepts only a typed JobSpec JSON object (never a shell string)");
        return 4;
      }
      // ONLY the base64url form crosses ssh: raw JSON contains shell
      // metachars/spaces and ssh would re-parse it remotely. An
      // already-encoded token (charset-checked by the ssh builder)
      // that is not JSON passes through unchanged.
      wireSpec = encodeJobSpec(parsedSpec as never);
    } catch (error) {
      if (/^[A-Za-z0-9_-]+$/.test(jobSpecText.trim())) {
        wireSpec = jobSpecText.trim();
      } else {
        console.error(
          "[cli.remote-run proxy] JobSpec re-encode failed; refusing to forward raw text over ssh",
          error,
        );
        writeErr(
          "remote-run over ssh requires a typed JobSpec JSON object (or its base64url form)",
        );
        return 2;
      }
    }
    try {
      assertSafeRemotePath(sessionDir, "sessionDir");
    } catch (error) {
      console.error("[cli.remote-run proxy] unsafe sessionDir refused", error);
      writeErr("remote-run refused: unsafe session dir (see stderr log)");
      return 2;
    }
    try {
      const res = await runSsh(parsed.remote, [
        SKOTT_REMOTE_BIN,
        "remote-run",
        wireSpec,
        sessionDir,
      ]);
      if (res.stdout.trim().length > 0)
        for (const line of res.stdout.split("\n")) if (line.trim().length > 0) writeOut(line);
      if (res.stderr.trim().length > 0) writeErr(res.stderr.trim());
      return res.exitCode === 0 || res.exitCode === 2 || res.exitCode === 3 || res.exitCode === 4
        ? res.exitCode
        : 3;
    } catch (error) {
      console.error("[cli.remote-run proxy]", error);
      writeErr("remote-run over ssh failed; see stderr log");
      return 3;
    }
  }
  // Remote side (invoked over ssh in the session dir): re-validate + start job.
  return handleRemoteRun({
    jobSpecText,
    sessionDir,
    writeOut,
    writeErr,
    ...(seams.gate !== undefined ? { gate: seams.gate } : {}),
  });
}

async function runRemoteTailCommand(parsed: ParsedArgs, seams: MainSeams): Promise<number> {
  const writeOut = seams.writeOut ?? ((t: string) => console.log(t));
  const writeErr = seams.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const root = seams.cwd ?? process.cwd();
  // Remote-side invocation always carries an explicit session dir or job dir.
  const explicitLocal = parsed.sessionDir !== null || parsed.paths[0] !== undefined;
  if (!explicitLocal) {
    let cfg: ReturnType<typeof readRemoteConfig> | null = null;
    try {
      cfg = readRemoteConfig(root);
    } catch (error) {
      console.error("[cli.remote-tail] [remote] config read failed", error);
      writeErr(error instanceof Error ? error.message : "invalid [remote] config");
      return 2;
    }
    const host = parsed.remote ?? cfg.host;
    if (host !== null && parsed.session !== null && parsed.job !== null) {
      const proxy = seams.remoteTailProxy ?? runRemoteTailProxy;
      return proxy({
        host,
        sessionDir: `${cfg.dir}/${parsed.session}`,
        jobId: parsed.job,
        since: parsed.since,
        dryRun: parsed.dryRun,
        writeOut,
        writeErr,
      });
    }
    if (host !== null && (parsed.session !== null || parsed.job !== null)) {
      writeErr(
        "remote-tail over ssh requires both --session <id> and --job <id> (or --remote with --session-dir/--job)",
      );
      return 2;
    }
    if (parsed.remote !== null) {
      writeErr("remote-tail --remote requires --session-dir <path> and --job <id>");
      return 2;
    }
  }
  if (parsed.remote !== null && parsed.sessionDir !== null && parsed.job !== null) {
    const proxy = seams.remoteTailProxy ?? runRemoteTailProxy;
    return proxy({
      host: parsed.remote,
      sessionDir: parsed.sessionDir,
      jobId: parsed.job,
      since: parsed.since,
      dryRun: parsed.dryRun,
      writeOut,
      writeErr,
    });
  }
  return handleRemoteTail({
    ...(parsed.paths[0] !== undefined ? { jobDir: parsed.paths[0] } : {}),
    ...(parsed.sessionDir !== null ? { sessionDir: parsed.sessionDir } : {}),
    ...(parsed.job !== null ? { jobId: parsed.job } : {}),
    ...(parsed.session !== null ? { sessionId: parsed.session } : {}),
    since: parsed.since,
    writeOut,
    writeErr,
  });
}

async function runDoctorCleanCommand(parsed: ParsedArgs, seams: MainSeams): Promise<number> {
  const writeOut = seams.writeOut ?? ((t: string) => console.log(t));
  const writeErr = seams.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const root = seams.cwd ?? process.cwd();
  let cfg: ReturnType<typeof readRemoteConfig> | null = null;
  try {
    cfg = readRemoteConfig(root);
  } catch (error) {
    console.error("[cli.doctor --clean] [remote] config read failed", error);
    writeErr(error instanceof Error ? error.message : "invalid [remote] config");
    return 2;
  }
  const baseDir = parsed.sessionDir ?? cfg.dir;
  // Remote-side modes (invoked over ssh by the local client).
  if (parsed.listOnly) {
    return handleDoctorCleanList({ baseDir, writeOut, writeErr });
  }
  if (parsed.deleteOnly) {
    return handleDoctorCleanDelete({ baseDir, ids: parsed.paths, writeOut, writeErr });
  }
  const host = parsed.remote ?? cfg.host;
  if (host === null) {
    writeErr(
      `doctor --clean needs a remote host: set [remote].host or pass --remote <user@host|alias> (install: ${installCommandFor("skott@<build-host>")})`,
    );
    return 3;
  }
  const gate = seams.gate ?? defaultGateSeams();
  const runner = seams.doctorCleanRemote ?? runDoctorCleanRemote;
  return runner({
    host,
    baseDir,
    dryRun: parsed.dryRun,
    writeOut,
    writeErr,
    confirm: () => {
      writeErr(
        `doctor --clean: delete the stale remote session dirs listed above on ${host}? Type "yes" to continue: `,
      );
      return gate.promptYes().trim() === "yes";
    },
  });
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  seams: MainSeams = {},
): Promise<number> {
  const writeOut = seams.writeOut ?? ((t: string) => console.log(t));
  const writeErr = seams.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  let parsed: ParsedArgs;
  try {
    parsed = parseArgv(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      writeErr(error.message);
      writeErr(USAGE);
      if (argv.includes("--json")) writeOut(finalJsonLine("unknown", EXIT_CODES.usage));
      return EXIT_CODES.usage;
    }
    throw error;
  }
  // --json wrapper (AC2): every dispatched command except `version`
  // (whose single object IS the final object — the version handshake
  // parses it) ends with exactly one final object on stdout.
  const finish = (code: number, meaning?: string): number => {
    if (parsed.json && parsed.command !== "version")
      writeOut(finalJsonLine(parsed.command, code, {}, meaning));
    return code;
  };
  switch (parsed.command) {
    case "help":
      if (parsed.json) {
        writeOut(finalJsonLine("help", EXIT_CODES.ok, { usage: USAGE }));
        return EXIT_CODES.ok;
      }
      writeOut(USAGE);
      return EXIT_CODES.ok;
    case "version":
      if (parsed.json) {
        writeOut(JSON.stringify({ version: SKOTT_VERSION, schemaVersion: SCHEMA_VERSION }));
      } else {
        writeOut(`skott ${SKOTT_VERSION}`);
      }
      return EXIT_CODES.ok;
    case "doctor": {
      if (parsed.unsafeNoSandbox) {
        const gate = seams.gate ?? defaultGateSeams();
        auditRefusalRecord(
          {
            command: "doctor",
            argv: ["skott", "doctor"],
            projectRoot: seams.cwd ?? process.cwd(),
            actor: parsed.actor,
            unsafeNoSandbox: true,
          },
          gate,
        );
        writeErr(
          "--unsafe-no-sandbox covers only check and build, never doctor (INTERIM-UNSAFE scope)",
        );
        return finish(EXIT_CODES.policyRefused);
      }
      if (parsed.clean || parsed.listOnly || parsed.deleteOnly)
        return finish(await runDoctorCleanCommand(parsed, seams));
      return finish(
        await runDoctorCommand(seams.doctorSeams, writeOut, { json: parsed.json, writeErr }),
      );
    }
    case "config":
      return finish(await runConfig(parsed, seams));
    case "run": {
      const outcome: { meaning?: string } = {};
      const code = await runRun(parsed, seams, outcome);
      return finish(code, outcome.meaning);
    }
    case "mcp": {
      // E03-S07: stdio MCP server (packages/mcp). No finish() wrapper:
      // the server owns stdout for its lifetime (protocol frames
      // only); a --json final line after EOF would corrupt nothing
      // but means nothing either.
      return runMcpCommand(parsed, seams);
    }
    case "remote-env":
      // Internal transport probe (E03-S11), dispatched OUTSIDE the
      // policy allow-list (not a protocol CommandName; validate()
      // denies agent requests for it exit 4): invoked ONLY as
      // `$HOME/bin/skott remote-env` over ssh, where the install
      // wrapper has exported the build-host env. Prints the compiler
      // tree location so the routed-run client can pull the built
      // artefact; a bare `printenv` over ssh would NOT see it.
      writeOut(
        JSON.stringify({
          SKOTT_COMPILER_TREE: (seams.env ?? process.env).SKOTT_COMPILER_TREE ?? null,
        }),
      );
      return EXIT_CODES.ok;
    case "remote-run":
      return finish(await runRemoteRunCommand(parsed, seams));
    case "remote-tail":
      return finish(await runRemoteTailCommand(parsed, seams));
    case "init": {
      // E02-S08 AC1: writes project files, prints the first-build cost
      // before any download, runs the doctor preflight. The unsafe
      // flag never covers init (INTERIM-UNSAFE scope): audited exit 4.
      if (parsed.unsafeNoSandbox) {
        const gate = seams.gate ?? defaultGateSeams();
        auditRefusalRecord(
          {
            command: "init",
            argv: ["skott", "init"],
            projectRoot: seams.cwd ?? process.cwd(),
            actor: parsed.actor,
            unsafeNoSandbox: true,
          },
          gate,
        );
        writeErr(
          "--unsafe-no-sandbox covers only check and build, never init (INTERIM-UNSAFE scope)",
        );
        return finish(EXIT_CODES.policyRefused);
      }
      return finish(
        await runInitCommand({
          root: seams.cwd ?? process.cwd(),
          json: parsed.json,
          writeOut,
          writeErr,
          ...(seams.doctorSeams !== undefined ? { doctorSeams: seams.doctorSeams } : {}),
        }),
      );
    }
    case "check":
    case "build": {
      const outcome: { meaning?: string } = {};
      const code = await runCheckOrBuild(parsed, seams, outcome);
      return finish(code, outcome.meaning);
    }
    case "bake": {
      // E06-S03: `skott bake` (remote via --remote/[remote].host/macOS,
      // else local with SKOTT_COMPILER_TREE). --unsafe-no-sandbox is
      // refused audited inside runBakeCli (never covers bake).
      return finish(
        await runBakeCli(
          {
            paths: parsed.paths,
            remote: parsed.remote,
            local: parsed.local,
            json: parsed.json,
            dryRun: parsed.dryRun,
            unsafeNoSandbox: parsed.unsafeNoSandbox,
          },
          {
            cwd: seams.cwd ?? process.cwd(),
            env: seams.env ?? process.env,
            platform: seams.platform ?? process.platform,
            writeOut,
            writeErr,
            gate: seams.gate ?? defaultGateSeams(),
            kernelRelease: seams.kernelRelease ?? osRelease(),
            ...(seams.bakeNow !== undefined ? { now: seams.bakeNow } : {}),
            ...(seams.bakeCheckFn !== undefined ? { checkFn: seams.bakeCheckFn } : {}),
            ...(seams.sandboxRunner !== undefined ? { sandboxRunner: seams.sandboxRunner } : {}),
            ...(seams.remoteSession !== undefined ? { remoteSession: seams.remoteSession } : {}),
            ...(seams.remoteTransport !== undefined
              ? { transportSeams: seams.remoteTransport }
              : {}),
            ...(seams.bakePullProofs !== undefined ? { pullProofs: seams.bakePullProofs } : {}),
            ...(seams.remotePollMs !== undefined ? { remotePollMs: seams.remotePollMs } : {}),
          },
        ),
      );
    }
    case "setup":
      return finish(await runSetup(parsed, seams));
    case "ask": {
      // E04-S01: `skott "<ask>"` — the ONLY command that may contact
      // a model endpoint. The raw ask text is never audited (it is
      // user text; a constant command name is recorded instead).
      if (parsed.unsafeNoSandbox) {
        const gate = seams.gate ?? defaultGateSeams();
        auditRefusalRecord(
          {
            command: "ask",
            argv: ["skott", "ask"],
            projectRoot: seams.cwd ?? process.cwd(),
            actor: parsed.actor,
            unsafeNoSandbox: true,
          },
          gate,
        );
        writeErr(
          "--unsafe-no-sandbox covers only check and build, never a Jeeves ask (INTERIM-UNSAFE scope)",
        );
        return finish(EXIT_CODES.policyRefused);
      }
      const env = seams.env ?? process.env;
      const jeevesExecute: JeevesExecutor =
        seams.jeevesExecute ??
        (async (request) => {
          const cliArgv = cliArgvForRequest(request);
          if (cliArgv === null) {
            writeErr(
              `jeeves: no CLI dispatch for ${request.command}; preview only (nothing executed)`,
            );
            return EXIT_CODES.ok;
          }
          return main(cliArgv, seams);
        });
      return finish(
        await runAskCommand(parsed.ask ?? "", {
          homeDir: resolveHome(env),
          env,
          writeOut,
          writeErr,
          json: parsed.json,
          yes: parsed.yes,
          dryRun: parsed.dryRun,
          gate: seams.gate ?? defaultGateSeams(),
          projectRoot: seams.cwd ?? process.cwd(),
          execute: jeevesExecute,
          ...(seams.jeevesDecide !== undefined ? { decideFn: seams.jeevesDecide } : {}),
          ...(seams.jeevesNextDecision !== undefined
            ? { nextDecision: seams.jeevesNextDecision }
            : {}),
          ...(seams.jeevesNlCommandLabel !== undefined
            ? { nlCommandLabel: seams.jeevesNlCommandLabel }
            : {}),
          ...(seams.jeevesLemmaIndex !== undefined ? { lemmaIndex: seams.jeevesLemmaIndex } : {}),
          ...(seams.jeevesEscalationProvider !== undefined
            ? { escalationProvider: seams.jeevesEscalationProvider }
            : {}),
        }),
      );
    }
    default: {
      // Audited refusal at dispatch (AC5d): with the unsafe flag this
      // is an out-of-scope command -> exit 4; without it the command
      // simply does not exist at M1 -> exit 3. Either way audited,
      // never a silent unaudited refusal.
      const gate = seams.gate ?? defaultGateSeams();
      auditRefusalRecord(
        {
          command: parsed.command,
          argv: ["skott", parsed.command],
          projectRoot: seams.cwd ?? process.cwd(),
          actor: parsed.actor,
          ...(parsed.unsafeNoSandbox ? { unsafeNoSandbox: true } : {}),
          ...(parsed.remote !== null ? { remote: true } : {}),
        },
        gate,
      );
      if (parsed.unsafeNoSandbox) {
        writeErr(
          `--unsafe-no-sandbox covers only check and build, never ${parsed.command} (INTERIM-UNSAFE scope)`,
        );
        return finish(EXIT_CODES.policyRefused);
      }
      writeErr(`skott ${parsed.command} lands in a later epic; see USAGE`);
      return finish(EXIT_CODES.envMissing);
    }
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(resolve(entry)).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error("[cli.main]", error);
      process.exitCode = 3;
    },
  );
}
