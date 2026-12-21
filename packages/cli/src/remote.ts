import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  JobViewSchema,
  RemoteEventSchema,
  SCHEMA_VERSION,
  VersionInfoSchema,
  type JobProgress,
  type JobResult,
  type JobSpec,
  type JobView,
  type RemoteEvent,
  type VersionInfo,
} from "@skott-lang/protocol";
import {
  assertSafeJobId,
  getJob,
  kernelAtLeastRunFloor,
  RUN_KERNEL_FLOOR,
  startJob,
  validate,
  type GateSeams,
  type JobPidSeams,
  type RunSpec,
} from "@skott-lang/policy-sandbox";
import { sanitizedCrateName } from "@skott-lang/compiler-adapter";
import { mapProgrammeExit } from "./exit-codes.ts";

/**
 * The cli ssh/rsync wrapper — the ONLY cli file allowed to touch the
 * process-spawn module (enforced by scripts/check-deps.ts). Fixed safe
 * ssh options, argv arrays only, never a shell. Remote execution itself
 * (jobs, sandbox re-validation on the remote) lands in E03; this wrapper
 * is the transport one-call-site it will use.
 */

const HOST_RE = /^[A-Za-z0-9._-]+(@[A-Za-z0-9._-]+)?$/;

function assertHost(host: string): void {
  if (!HOST_RE.test(host)) throw new TypeError(`remote wrapper: unsafe host "${host}"`);
}

function assertArgv(argv: readonly string[], what: string): void {
  if (argv.length === 0 || !argv.every((a) => typeof a === "string" && a.length > 0)) {
    throw new TypeError(`remote wrapper: ${what} argv must be non-empty strings`);
  }
}

/**
 * ssh JOINS argv into one remote-shell command line before any remote
 * handler runs, so every token placed in an ssh argv must be a safe
 * shell token at BUILD time (cap BE-FAILPATH-SWEEP, ssh-token class).
 * The one exception is SKOTT_REMOTE_BIN ("$HOME/bin/skott"), whose `$`
 * is expanded by the remote shell itself and is a fixed constant.
 */
const SAFE_SSH_TOKEN_RE = /^[A-Za-z0-9._\/:@%+=\-]+$/;

export function assertSafeRemotePath(path: string, what: string): void {
  const segments = path.split("/");
  if (!path.startsWith("/") || !/^[A-Za-z0-9._\/-]+$/.test(path) || segments.includes("..")) {
    throw new TypeError(
      `remote wrapper: ${what} ${JSON.stringify(path)} must be a safe absolute path (no shell metachars, no ..)`,
    );
  }
}

/**
 * Per-invocation remote output root (`[remote].outputRoot`, v2):
 * validate + normalize (strip trailing slashes). Null/absent stays
 * null (host wrapper default). Throws TypeError on unsafe values —
 * callers at the transport boundary must never send it unchecked.
 */
export function normalizeRemoteOutputRoot(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  assertSafeRemotePath(value, "outputRoot");
  return value.replace(/\/+$/, "") || "/";
}

export function assertSafeJobToken(jobId: string, what = "jobId"): void {
  try {
    assertSafeJobId(jobId);
  } catch (error) {
    console.error(`[cli.remote] unsafe ${what} refused before ssh`, error);
    throw new TypeError(`remote wrapper: unsafe ${what} ${JSON.stringify(jobId)}`);
  }
}

function assertSshToken(token: string): void {
  if (token === SKOTT_REMOTE_BIN) return;
  if (!SAFE_SSH_TOKEN_RE.test(token)) {
    throw new TypeError(
      `remote wrapper: unsafe ssh argv token ${JSON.stringify(token)} (ssh joins argv into a remote shell line; metacharacters would execute remotely)`,
    );
  }
}

/** Fixed-option ssh argv: BatchMode, timeouts, quiet, no TTY allocation. */
export function buildSshArgs(host: string, remoteArgv: readonly string[]): string[] {
  assertHost(host);
  assertArgv(remoteArgv, "ssh");
  for (const token of remoteArgv) assertSshToken(token);
  return [
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "LogLevel=ERROR",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=4",
    "-T",
    host,
    ...remoteArgv,
  ];
}

/**
 * Project sync argv: excludes the WHOLE local `.skott/` tree (audit.log,
 * earlier `remote/<session>/result.json` fetches, out/) — the remote
 * creates its own; shipping the local copy pollutes the remote audit
 * log and stale results. The two hosts never talk directly. The
 * exclude is ANCHORED (`/.skott`, root only) so a nested directory
 * that merely shares the name (e.g. `fixtures/.skott/`) is shipped,
 * not silently dropped.
 */
export function buildRsyncArgs(
  localPaths: readonly string[],
  host: string,
  remoteDir: string,
): string[] {
  assertHost(host);
  assertArgv(localPaths, "rsync source");
  assertSafeRemotePath(remoteDir, "remoteDir");
  return [
    "-a",
    "--delete",
    "--exclude",
    "/.skott",
    "-e",
    "ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR",
    ...localPaths,
    `${host}:${remoteDir}/`,
  ];
}

export interface RemoteRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface RunTransportOptions {
  stdin?: string;
  onStdout?: (chunk: string) => void;
}

function run(
  binary: string,
  args: readonly string[],
  opts: RunTransportOptions = {},
): Promise<RemoteRunResult> {
  return spawnRemote(binary, args, opts).done;
}

/** Spawn with argv arrays only (never a shell); kill() is the caller's ssh-drop/reconnect lever (AC4). */
export function spawnRemote(
  binary: string,
  args: readonly string[],
  opts: RunTransportOptions = {},
): { done: Promise<RemoteRunResult>; kill: () => void; pid: number | undefined } {
  let child: ChildProcess;
  try {
    child = spawn(binary, [...args], { shell: false });
  } catch (error) {
    console.error(`[cli.remote ${binary}] spawn threw`, error);
    return { done: Promise.reject(error), kill: () => {}, pid: undefined };
  }
  const done = new Promise<RemoteRunResult>((resolve, reject) => {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (c: Buffer) => {
      out.push(c);
      if (opts.onStdout !== undefined) {
        try {
          opts.onStdout(c.toString("utf8"));
        } catch (error) {
          console.error(`[cli.remote ${binary}] stdout handler failed`, error);
        }
      }
    });
    child.stderr?.on("data", (c: Buffer) => err.push(c));
    if (opts.stdin !== undefined) {
      child.stdin?.on("error", (error) =>
        console.error(`[cli.remote ${binary}] stdin write failed`, error),
      );
      child.stdin?.end(opts.stdin);
    }
    child.on("error", (error) => {
      console.error(`[cli.remote ${binary}] spawn failed`, error);
      reject(error);
    });
    child.on("close", (code) => {
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
  return {
    done,
    pid: child.pid,
    kill: () => {
      try {
        child.kill("SIGKILL");
      } catch (error) {
        console.error(`[cli.remote ${binary}] kill failed`, error);
      }
    },
  };
}

/**
 * AC6 limits for a job-starting remote command: `nice -n 15 taskset
 * -c 0-23 <argv…>` by default on r38, configurable via `[remote].
 * cpuset` (null cpuset omits taskset; null nice omits nice).
 */
export function wrapRemoteLimits(
  remoteArgv: readonly string[],
  limits: { nice?: number | null; cpuset?: string | null } = {},
): string[] {
  assertArgv(remoteArgv, "ssh");
  const nice = limits.nice === undefined ? 15 : limits.nice;
  const cpuset = limits.cpuset === undefined ? "0-23" : limits.cpuset;
  if (cpuset !== null && !/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(cpuset)) {
    throw new TypeError(`remote wrapper: unsafe cpuset ${JSON.stringify(cpuset)}`);
  }
  if (nice !== null && (!Number.isInteger(nice) || nice < -20 || nice > 19)) {
    throw new TypeError(`remote wrapper: unsafe nice ${String(nice)}`);
  }
  const out: string[] = [];
  if (nice !== null) out.push("nice", "-n", String(nice));
  if (cpuset !== null) out.push("taskset", "-c", cpuset);
  out.push(...remoteArgv);
  return out;
}

export function buildSshArgsWithLimits(
  host: string,
  remoteArgv: readonly string[],
  limits: { nice?: number | null; cpuset?: string | null } = {},
): string[] {
  return buildSshArgs(host, wrapRemoteLimits(remoteArgv, limits));
}

export function runSsh(
  host: string,
  remoteArgv: readonly string[],
  limits: { nice?: number | null; cpuset?: string | null } = {},
  opts: RunTransportOptions = {},
): Promise<RemoteRunResult> {
  return run("ssh", buildSshArgsWithLimits(host, remoteArgv, limits), opts);
}

/** Killable ssh handle: killing it drops only the ssh channel; the detached remote job continues (AC4). */
export function spawnSsh(
  host: string,
  remoteArgv: readonly string[],
  limits: { nice?: number | null; cpuset?: string | null } = {},
  opts: RunTransportOptions = {},
): { done: Promise<RemoteRunResult>; kill: () => void; pid: number | undefined } {
  return spawnRemote("ssh", buildSshArgsWithLimits(host, remoteArgv, limits), opts);
}

export function runRsync(
  localPaths: readonly string[],
  host: string,
  remoteDir: string,
): Promise<RemoteRunResult> {
  return run("rsync", buildRsyncArgs(localPaths, host, remoteDir));
}

// ---------------------------------------------------------------------------
// E03-S05: remote mode over ssh. Session = ulid (in-package, no new
// dependency); version handshake; typed-JobSpec remote-run;
// NDJSON remote-tail; reconnect/resume; doctor --clean.
// ---------------------------------------------------------------------------

const ULID_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** ULID session/job id: 10 chars of Crockford time + 16 random, `newSessionId()`. */
export function newSessionId(now: number = Date.now()): string {
  let t = Math.floor(now);
  const time: string[] = new Array(10);
  for (let i = 9; i >= 0; i--) {
    time[i] = ULID_ALPHABET[t % 32] ?? "0";
    t = Math.floor(t / 32);
  }
  const rand = randomBytes(10);
  let r = "";
  for (let i = 0; i < 16; i++) {
    const byte = rand[Math.floor(i / 2)] ?? 0;
    r += ULID_ALPHABET[i % 2 === 0 ? byte >> 4 : byte & 0x0f] ?? "0";
  }
  return `${time.join("")}${r}`;
}

export function installCommandFor(host: string): string {
  return `scripts/install-remote.sh ${host}`;
}

/** macOS setup hint (AC5): remote is mandatory on macOS; never a local attempt. */
export function macRemoteHint(host: string | null): string {
  const hostPart =
    host !== null
      ? `set [remote].host (or pass --remote <user@host|alias>)`
      : `set [remote].host = "skott@<build-host>" in skott.toml (or pass --remote <user@host|alias>)`;
  return [
    "skott: macOS never runs check/build locally — remote mode only (exit 3)",
    `1) install the remote CLI as the unprivileged skott account: ${installCommandFor(host ?? "skott@<build-host>")}`,
    `2) ${hostPart}`,
    "3) re-run: skott check <file>  (rsync -> remote-run -> remote-tail)",
  ].join("\n");
}

export function majorMinorOf(version: string): string | null {
  const m = /^(\d+)\.(\d+)/.exec(version);
  return m !== null ? `${m[1]}.${m[2]}` : null;
}

/** Parse `skott version --json` output; null when unparsable/malformed (treated as mismatch). */
export function parseVersionJson(text: string): VersionInfo | null {
  try {
    const firstLine = text.split("\n").find((l) => l.trim().startsWith("{")) ?? text.trim();
    const parsed = VersionInfoSchema.safeParse(JSON.parse(firstLine) as unknown);
    return parsed.success ? parsed.data : null;
  } catch (error) {
    console.error("[cli.remote version] parse failed", error);
    return null;
  }
}

/** AC3 handshake: schemaVersion AND major.minor must both match. */
export function versionsCompatible(local: VersionInfo, remote: VersionInfo | null): boolean {
  if (remote === null) return false;
  if (remote.schemaVersion !== local.schemaVersion) return false;
  const a = majorMinorOf(local.version);
  const b = majorMinorOf(remote.version);
  return a !== null && b !== null && a === b;
}

/** Test seam for the transport: fake runners let unit tests prove handshake/retry logic without network. */
export interface RemoteTransportSeams {
  sshRun?: (
    host: string,
    remoteArgv: readonly string[],
    limits?: { nice?: number | null; cpuset?: string | null },
  ) => Promise<RemoteRunResult>;
  rsyncRun?: (
    localPaths: readonly string[],
    host: string,
    remoteDir: string,
  ) => Promise<RemoteRunResult>;
  rsyncPullRun?: (host: string, remoteFile: string, localDir: string) => Promise<RemoteRunResult>;
}

const TRANSPORT_LIMITS: { nice: null; cpuset: null } = { nice: null, cpuset: null };

function jobLimits(cpuset: string | null | undefined): { cpuset?: string | null } {
  // Unset cpuset = host default (0-23 on r38, per wrapRemoteLimits).
  return cpuset === undefined || cpuset === null ? {} : { cpuset };
}

/**
 * Remote argv[0]: ssh joins argv into ONE remote-shell command line,
 * and the non-interactive PATH lacks ~/bin — so the skott binary is
 * addressed as `$HOME/bin/skott` (expanded by the remote shell),
 * installed there by scripts/install-remote.sh (E03-S05 AC8).
 */
export const SKOTT_REMOTE_BIN = "$HOME/bin/skott" as const;

/**
 * JobSpec wire encoding for ssh: base64url(JSON). ssh concatenates
 * argv into a remote shell string, so raw JSON (quotes/spaces) would
 * be mangled by the remote shell; base64url is one shell-safe token.
 * The remote handler also accepts a plain JSON object (local form).
 */
export function encodeJobSpec(jobSpec: JobSpec): string {
  return Buffer.from(JSON.stringify(jobSpec), "utf8").toString("base64url");
}

export function buildVersionSshArgs(host: string): string[] {
  return buildSshArgs(host, [SKOTT_REMOTE_BIN, "version", "--json"]);
}

export function buildRemoteRunSshArgs(
  host: string,
  jobSpec: JobSpec,
  sessionDir: string,
  cpuset?: string | null,
): string[] {
  assertSafeRemotePath(sessionDir, "sessionDir");
  assertSafeJobToken(jobSpec.jobId, "jobId");
  assertSafeJobToken(jobSpec.sessionId, "sessionId");
  return buildSshArgsWithLimits(
    host,
    [SKOTT_REMOTE_BIN, "remote-run", encodeJobSpec(jobSpec), sessionDir],
    jobLimits(cpuset),
  );
}

export function buildRemoteTailSshArgs(
  host: string,
  sessionDir: string,
  jobId: string,
  since: number,
): string[] {
  assertSafeRemotePath(sessionDir, "sessionDir");
  assertSafeJobToken(jobId, "jobId");
  if (!Number.isInteger(since) || since < 0)
    throw new TypeError(`remote wrapper: unsafe --since ${String(since)}`);
  return buildSshArgs(host, [
    SKOTT_REMOTE_BIN,
    "remote-tail",
    "--since",
    String(since),
    "--session-dir",
    sessionDir,
    "--job",
    jobId,
  ]);
}

/** Reverse rsync (result fetch): remote file -> local dir, same fixed ssh options. */
export function buildRsyncPullArgs(host: string, remoteFile: string, localDir: string): string[] {
  assertHost(host);
  assertSafeRemotePath(remoteFile, "remoteFile");
  if (localDir.length === 0) throw new TypeError("remote wrapper: localDir must be non-empty");
  return [
    "-a",
    "-e",
    "ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR",
    `${host}:${remoteFile}`,
    `${localDir}/`,
  ];
}

/** E06-S03: pull a finished remote bake's `proofs/` tree into the local project root (`<localRoot>/proofs/`). */
export function pullRemoteProofs(opts: {
  host: string;
  remoteSessionDir: string;
  localProofsDir: string;
  seams?: RemoteTransportSeams;
}): Promise<RemoteRunResult> {
  assertSafeRemotePath(opts.remoteSessionDir.replace(/\/+$/, ""), "remoteSessionDir");
  return pullFile(
    opts.host,
    `${opts.remoteSessionDir.replace(/\/+$/, "")}/proofs`,
    opts.localProofsDir,
    opts.seams ?? {},
  );
}

function pullFile(
  host: string,
  remoteFile: string,
  localDir: string,
  seams: RemoteTransportSeams,
): Promise<RemoteRunResult> {
  if (seams.rsyncPullRun !== undefined) return seams.rsyncPullRun(host, remoteFile, localDir);
  return run("rsync", buildRsyncPullArgs(host, remoteFile, localDir));
}

const RAW_REMOTE_BINARIES: ReadonlySet<string> = new Set([
  "sleep",
  "true",
  "false",
  "echo",
  "cat",
  "python3",
  "node",
]);

/**
 * Map a validated JobSpec to the RunSpec the detached host executes
 * through runSandboxed (the one spawn call site). Raw bare-binary
 * args (`sleep 120`, used for transport/kill tests on hosts without a
 * compiler) run verbatim; check/build args are source paths and run
 * `skott <command> <paths…> --mode <mode>` inside the sandbox.
 */
export function buildInnerRunSpec(jobSpec: JobSpec, sessionDir: string): RunSpec {
  const args = jobSpec.args;
  const first = args[0] ?? "";
  let argv: string[];
  if (RAW_REMOTE_BINARIES.has(first)) argv = [...args];
  else if (jobSpec.command === "bake") {
    // E06-S03: a remote bake runs the inner `skott bake` (proved
    // checks inside the nested sandbox) writing proofs/ into the
    // session dir; `--local` stops the inner dispatch re-selecting
    // the session's [remote].host. The local client pulls proofs/
    // back after the job (pullRemoteProofs).
    const innerEntry = join(
      dirname(sessionDir),
      "skott-cli",
      "packages",
      "cli",
      "dist",
      "index.js",
    );
    argv = existsSync(innerEntry)
      ? [process.execPath, innerEntry, "bake", ...args, "--local"]
      : ["skott", "bake", ...args, "--local"];
  } else if (jobSpec.command === "check" || jobSpec.command === "build") {
    // Inside the outer bwrap $HOME is tmpfs-hidden, so a ~/bin/skott
    // wrapper is invisible: install-remote also installs a tree copy
    // at <remote.dir>/skott-cli (outside $HOME); prefer its entry.
    const innerEntry = join(
      dirname(sessionDir),
      "skott-cli",
      "packages",
      "cli",
      "dist",
      "index.js",
    );
    // `--local`: the session's skott.toml carries [remote].host for
    // the OUTER dispatch; the inner invocation must execute here,
    // not re-dispatch over ssh from inside the sandbox (E03-S11).
    argv = existsSync(innerEntry)
      ? [process.execPath, innerEntry, jobSpec.command, ...args, "--mode", jobSpec.mode, "--local"]
      : ["skott", jobSpec.command, ...args, "--mode", jobSpec.mode, "--local"];
  } else argv = args.length > 0 ? [...args] : ["skott", jobSpec.command];
  // Env pass-through for the nested remote check (E03-S05): the remote
  // wrapper exports SKOTT_COMPILER_TREE/SKOTT_OUTPUT_USER_ROOT on the
  // build host; values are paths, filtered again by the sandbox env
  // allow-list inside buildSandboxArgv.
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === "string") env[k] = v;
  // E03-S08 SPK6 per-invocation output root (JobSpec.outputRoot): wins
  // over the host wrapper's shared SKOTT_OUTPUT_USER_ROOT default for
  // THIS job only; the wrapper itself is never mutated. The zod
  // JobSpec parse already validated the shape; re-normalize cheaply.
  if (jobSpec.outputRoot !== undefined) {
    env.SKOTT_OUTPUT_USER_ROOT = normalizeRemoteOutputRoot(jobSpec.outputRoot) ?? "/";
  }
  // The outer sandbox binds / read-only; a nested check/build writes
  // its audit log + generated crate + Bazel outputs, so those host
  // paths are RW-bound at the outer layer (the inner sandbox then
  // re-binds them per its own policy).
  const rwBinds = [
    join(sessionDir, ".skott"),
    ...(jobSpec.command === "bake" ? [join(sessionDir, "proofs")] : []),
  ];
  for (const key of ["SKOTT_COMPILER_TREE", "SKOTT_OUTPUT_USER_ROOT", "BAZELISK_HOME"] as const) {
    const v = env[key];
    if (typeof v === "string" && v.startsWith("/")) rwBinds.push(v);
  }
  // E03-S11: a `run` job executes a prebuilt artefact under the RUN
  // host role (userns+bwrap only — r141 has no Bazel by design); the
  // artefact path is jobSpec.args[0], already pushed into the session
  // dir by the local client (see runRoutedRun). Bounded wall-clock so
  // a hung programme cannot wedge the per-host queue forever.
  const hostRole = jobSpec.command === "run" ? ("run" as const) : undefined;
  return {
    command: jobSpec.command,
    ...(jobSpec.command === "check" || jobSpec.command === "build" ? { mode: jobSpec.mode } : {}),
    argv,
    projectRoot: sessionDir,
    cwd: sessionDir,
    actor: "cli",
    env,
    readWriteBinds: rwBinds,
    ...(hostRole !== undefined ? { hostRole } : {}),
    ...(jobSpec.command === "run" ? { timeoutMs: 600_000 } : {}),
  };
}

export interface RemoteRunHandleOptions {
  jobSpecText: string;
  sessionDir: string;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  gate?: GateSeams;
  jobsRoot?: string;
  queueDir?: string;
  host?: string;
  seams?: RemoteTransportSeams;
}

/**
 * Remote side of `skott remote-run` (AC7 defence in depth): accepts
 * ONLY a typed JobSpec JSON object, re-validates it through the same
 * policy-sandbox allow-list (`validate`, which also refuses a shell
 * string / unknown keys / metacharacter args), refuses root, then
 * starts the detached E03-S04 job (which re-authorizes the inner
 * command through runSandboxed). Disallowed -> exit 4, nothing runs.
 * Emits one initial NDJSON RemoteEvent (kind progress).
 */
export async function handleRemoteRun(opts: RemoteRunHandleOptions): Promise<number> {
  const writeOut = opts.writeOut ?? ((t: string) => console.log(t));
  const writeErr = opts.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const euid =
    opts.gate?.getEuid !== undefined
      ? opts.gate.getEuid()
      : typeof process.geteuid === "function"
        ? process.geteuid()
        : -1;
  if (euid === 0) {
    writeErr("remote-run: refusing to run as root (euid 0); use the unprivileged skott account");
    return 4;
  }
  let payload: unknown;
  try {
    const text = opts.jobSpecText.trim();
    const jsonText =
      text.startsWith("{") || text.startsWith('"')
        ? text
        : Buffer.from(text, "base64url").toString("utf8");
    payload = JSON.parse(jsonText) as unknown;
  } catch (error) {
    console.error("[cli.remote-run] JobSpec parse failed", error);
    writeErr(
      "remote-run accepts only a typed JobSpec (JSON object or its base64url form), never a shell string",
    );
    return 2;
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    writeErr("remote-run accepts only a typed JobSpec JSON object (never a shell string)");
    return 4;
  }
  const decision = validate(
    { command: "remote-run", payload, actor: "cli", projectRoot: opts.sessionDir, yes: true },
    opts.gate,
  );
  if (!decision.allow) {
    writeErr(
      `remote-run refused by policy (exit ${decision.exit}): ${decision.reason ?? "disallowed request"}`,
    );
    return decision.exit;
  }
  const jobSpec = payload as JobSpec;
  try {
    assertSafeJobId(jobSpec.jobId);
    assertSafeJobId(jobSpec.sessionId);
  } catch (error) {
    console.error("[cli.remote-run] unsafe job/session id", error);
    writeErr("remote-run refused: jobId/sessionId is not a safe directory name");
    return 4;
  }
  const jobsRoot = opts.jobsRoot ?? join(opts.sessionDir, ".skott", "jobs");
  // Per-host queue: <remote.dir>/queue.lock = dirname(<remote.dir>/<sessionId>).
  const queueDir = opts.queueDir ?? dirname(opts.sessionDir);
  try {
    const started = startJob({
      spec: buildInnerRunSpec(jobSpec, opts.sessionDir),
      jobsRoot,
      queueDir,
      jobId: jobSpec.jobId,
      ...(opts.host !== undefined ? { host: opts.host } : {}),
    });
    const event = RemoteEventSchema.parse({
      seq: 0,
      ts: new Date().toISOString(),
      kind: "progress",
      jobId: jobSpec.jobId,
      sessionId: jobSpec.sessionId,
      phase: "started",
      lastLine: `job ${started.jobId} started (detached host pid ${started.pid})`,
    });
    writeOut(JSON.stringify(event));
    return 0;
  } catch (error) {
    console.error("[cli.remote-run] startJob failed", error);
    writeErr("remote-run: detached job could not be started; see stderr log");
    return 3;
  }
}

/**
 * Convert a JobView delta to RemoteEvents; terminal result/lost appended once (AC4).
 * Terminal events get a DISTINCT seq beyond every progress entry AND
 * beyond `view.progress.seq` (never reusing a progress seq — a
 * seq-deduping consumer would drop a reused-seq terminal event), and
 * result diagnostics are emitted as their own `diagnostic` events
 * before the `result`. Allocation is a pure function of the stored
 * view, so re-emission is idempotent (same seqs). Suppression is
 * PER-EVENT: each synthetic event is emitted iff its own seq >
 * `since` — gating on the block's first seq instead would suppress
 * the terminal result whenever a resume (ssh drop mid-response)
 * lands on a diagnostic seq, wedging the client forever.
 */
export function jobViewToRemoteEvents(
  view: JobView,
  sessionId?: string,
  now: string = new Date().toISOString(),
  since: number = 0,
): RemoteEvent[] {
  const events: RemoteEvent[] = view.entries.map((e) =>
    RemoteEventSchema.parse({
      seq: e.seq,
      ts: e.ts,
      kind: e.severity === "error" ? "error" : "progress",
      jobId: view.id,
      ...(sessionId !== undefined ? { sessionId } : {}),
      phase: e.phase,
      ...(e.pct !== undefined ? { pct: e.pct } : {}),
      lastLine: e.lastLine,
      severity: e.severity,
    }),
  );
  const lastSeq =
    events.length > 0 ? (events[events.length - 1]?.seq ?? view.progress.seq) : view.progress.seq;
  const baseSeq = Math.max(lastSeq, view.progress.seq) + 1;
  const base = { ts: now, jobId: view.id, ...(sessionId !== undefined ? { sessionId } : {}) };
  if (
    (view.state === "succeeded" || view.state === "failed" || view.state === "cancelled") &&
    view.result !== undefined
  ) {
    let seq = baseSeq;
    for (const d of view.result.diagnostics) {
      if (seq > since) {
        events.push(
          RemoteEventSchema.parse({
            ...base,
            seq,
            kind: "diagnostic",
            phase: d.phase,
            severity: d.severity,
            lastLine: d.message,
            diagnostic: d,
          }),
        );
      }
      seq++;
    }
    if (seq > since) {
      events.push(
        RemoteEventSchema.parse({
          ...base,
          seq,
          kind: "result",
          phase: view.state,
          lastLine: `exit ${view.result.exit}`,
          result: view.result,
        }),
      );
    }
  } else if (view.state === "lost") {
    // AC4: lost ONLY when remote pid and result are both absent (getJob derives this).
    if (baseSeq > since) {
      events.push(
        RemoteEventSchema.parse({
          ...base,
          seq: baseSeq,
          kind: "error",
          phase: "lost",
          lastLine: "job lost: remote pid and result are both absent",
          error: {
            code: "JOB_LOST",
            message: "job lost: remote pid and result are both absent",
            retryable: false,
          },
        }),
      );
    }
  } else if (view.state === "failed" && view.error !== undefined) {
    if (baseSeq > since) {
      events.push(
        RemoteEventSchema.parse({
          ...base,
          seq: baseSeq,
          kind: "error",
          phase: "failed",
          lastLine: view.error.message,
          error: view.error,
        }),
      );
    }
  }
  return events;
}

export interface RemoteTailHandleOptions {
  jobDir?: string;
  sessionDir?: string;
  jobsRoot?: string;
  jobId?: string;
  sessionId?: string;
  since?: number;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  pidSeams?: JobPidSeams;
}

/** Remote side of `skott remote-tail --since <seq>`: NDJSON RemoteEvents after `since` (AC1). */
export function handleRemoteTail(opts: RemoteTailHandleOptions): number {
  const writeOut = opts.writeOut ?? ((t: string) => console.log(t));
  const writeErr = opts.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const since = opts.since ?? 0;
  let jobId = opts.jobId;
  let jobsRoot = opts.jobsRoot;
  if (opts.jobDir !== undefined) {
    jobId = jobId ?? basename(opts.jobDir);
    jobsRoot = jobsRoot ?? dirname(opts.jobDir);
  } else if (opts.sessionDir !== undefined) {
    jobsRoot = jobsRoot ?? join(opts.sessionDir, ".skott", "jobs");
  }
  if (jobId === undefined || jobsRoot === undefined) {
    writeErr("remote-tail: a jobDir or (--session-dir and --job) is required");
    return 2;
  }
  try {
    assertSafeJobId(jobId);
    const view = getJob(jobId, {
      jobsRoot,
      sinceSeq: since,
      limit: 1000,
      ...(opts.pidSeams ?? {}),
    });
    for (const event of jobViewToRemoteEvents(
      view,
      opts.sessionId,
      new Date().toISOString(),
      since,
    ))
      writeOut(JSON.stringify(event));
    return 0;
  } catch (error) {
    console.error(`[cli.remote-tail ${jobId}]`, error);
    // Distinguish missing from corrupt: getJob throws RangeError for
    // both, so key on the on-disk state — no job.json means the job
    // was never (fully) started here; a present-but-unreadable/
    // unparsable/schema-mismatching job.json (or corrupt result/log)
    // is JOB_CORRUPT, never mislabelled not-found.
    const missing = !existsSync(join(jobsRoot, jobId, "job.json"));
    const event = RemoteEventSchema.parse({
      seq: since,
      ts: new Date().toISOString(),
      kind: "error",
      jobId,
      ...(opts.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
      phase: missing ? "not-found" : "corrupt",
      lastLine: missing
        ? "job not found on the remote host"
        : "job state on the remote host is corrupt",
      error: missing
        ? { code: "JOB_NOT_FOUND", message: "job not found on the remote host", retryable: false }
        : {
            code: "JOB_CORRUPT",
            message: "job state on the remote host is corrupt",
            retryable: false,
          },
    });
    writeOut(JSON.stringify(event));
    writeErr(
      missing
        ? "remote-tail: job not found; see stderr log"
        : "remote-tail: job state corrupt; see stderr log",
    );
    return 3;
  }
}

export interface RemoteSessionOptions {
  host: string;
  remoteDirBase: string;
  cpuset?: string | null;
  /** Per-invocation remote output root (JobSpec.outputRoot); null = host default. */
  outputRoot?: string | null;
  projectRoot: string;
  command: string;
  args: readonly string[];
  mode?: string | null;
  dryRun?: boolean;
  localVersion: VersionInfo;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  seams?: RemoteTransportSeams;
  pollMs?: number;
  /** Test seam: give up after this many polls (default: poll until terminal). */
  maxPolls?: number;
  sessionId?: string;
  jobId?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Boundary-map a result event's raw programme exit into the CLI
 * table BEFORE schema validation (cap HIGH-1): a remote producer
 * that emits the programme's raw exit (e.g. 7) must neither leak it
 * to our process exit nor make the whole terminal event malformed
 * (schema exit is {0..4}). Numeric exits outside the table map via
 * mapProgrammeExit (7→1); non-numeric exits stay untouched so the
 * schema still rejects the line as malformed.
 */
function normalizeRawResultExit(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  const result = (raw as { result?: unknown }).result;
  if (typeof result !== "object" || result === null || Array.isArray(result)) return raw;
  const exit = (result as { exit?: unknown }).exit;
  if (typeof exit !== "number") return raw;
  return { ...(raw as object), result: { ...(result as object), exit: mapProgrammeExit(exit) } };
}

/** Parse NDJSON RemoteEvents; unparsable/malformed lines are COUNTED, never silently dropped (a stream of garbage must count toward the poll give-up bound, not read as health). */
function parseRemoteEventsDetailed(text: string): { events: RemoteEvent[]; malformed: number } {
  const out: RemoteEvent[] = [];
  let malformed = 0;
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const parsed = RemoteEventSchema.safeParse(
        normalizeRawResultExit(JSON.parse(line) as unknown),
      );
      if (parsed.success) out.push(parsed.data);
      else {
        malformed++;
        console.error("[cli.remote] malformed RemoteEvent line skipped", parsed.error);
      }
    } catch (error) {
      malformed++;
      console.error("[cli.remote] unparsable tail line skipped", error);
    }
  }
  return { events: out, malformed };
}

function parseRemoteEvents(text: string): RemoteEvent[] {
  return parseRemoteEventsDetailed(text).events;
}

/** Terminal, non-retryable tail errors: absent/corrupt job — polling again cannot heal either. */
function isTerminalTailError(event: RemoteEvent): boolean {
  return event.error?.code === "JOB_NOT_FOUND" || event.error?.code === "JOB_CORRUPT";
}

/**
 * Local client orchestration (AC1-AC4): version handshake (exit 2 +
 * install command on mismatch) -> rsync to `<dir>/<sessionId>/` ->
 * `skott remote-run` with a typed JobSpec -> poll `remote-tail
 * --since <seq>` emitting each RemoteEvent -> fetch result.json.
 * An ssh drop during polling reconnects and resumes from the last
 * seq; the detached remote job continues throughout (AC4). Returns
 * the job's exit code (0-4), 2 on handshake mismatch, 3 on transport
 * or lost-job failure.
 */
export async function runRemoteSession(opts: RemoteSessionOptions): Promise<number> {
  const writeOut = opts.writeOut ?? ((t: string) => console.log(t));
  const writeErr = opts.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const sshRun = opts.seams?.sshRun ?? runSsh;
  const rsyncRun = opts.seams?.rsyncRun ?? runRsync;
  const sessionId = opts.sessionId ?? newSessionId();
  const jobId = opts.jobId ?? newSessionId();
  const remoteSessionDir = `${opts.remoteDirBase.replace(/\/+$/, "")}/${sessionId}`;
  // Validate every token that will reach the remote shell BEFORE any
  // transport (the injectable seam bypasses the argv builders, so the
  // check must live here too — metachars here execute remotely).
  try {
    assertSafeRemotePath(opts.remoteDirBase.replace(/\/+$/, "") || "/", "remoteDir");
    assertSafeJobToken(sessionId, "sessionId");
    assertSafeJobToken(jobId, "jobId");
  } catch (error) {
    console.error("[cli.remote session] unsafe remote token refused", error);
    writeErr("remote session refused: unsafe remote dir/session/job id (see stderr log)");
    return 2;
  }
  const mode =
    opts.mode === "unproved" || opts.mode === "proved" || opts.mode === "both" ? opts.mode : "both";
  let outputRoot: string | null;
  try {
    outputRoot = normalizeRemoteOutputRoot(opts.outputRoot);
  } catch (error) {
    console.error("[cli.remote session] unsafe outputRoot refused", error);
    writeErr("remote session refused: unsafe outputRoot (see stderr log)");
    return 2;
  }
  const jobSpec: JobSpec = {
    command: opts.command as JobSpec["command"],
    args: [...opts.args],
    jobId,
    sessionId,
    mode,
    ...(outputRoot !== null ? { outputRoot } : {}),
  };
  const limits = jobLimits(opts.cpuset);
  if (opts.dryRun === true) {
    // AC2: --dry-run prints the exact argv arrays, spawns nothing.
    writeOut(JSON.stringify(buildVersionSshArgs(opts.host)));
    writeOut(JSON.stringify(buildRsyncArgs([`${opts.projectRoot}/`], opts.host, remoteSessionDir)));
    writeOut(
      JSON.stringify(buildRemoteRunSshArgs(opts.host, jobSpec, remoteSessionDir, opts.cpuset)),
    );
    writeOut(JSON.stringify(buildRemoteTailSshArgs(opts.host, remoteSessionDir, jobId, 0)));
    return 0;
  }
  // 1) Version handshake.
  let versionRes: RemoteRunResult;
  try {
    versionRes = await sshRun(opts.host, [SKOTT_REMOTE_BIN, "version", "--json"], TRANSPORT_LIMITS);
  } catch (error) {
    console.error("[cli.remote version]", error);
    writeErr(
      `remote version handshake failed for ${opts.host}; install with: ${installCommandFor(opts.host)}`,
    );
    return 3;
  }
  if (versionRes.exitCode !== 0) {
    writeErr(
      `remote version handshake failed (ssh exit ${versionRes.exitCode}) for ${opts.host}; install with: ${installCommandFor(opts.host)}`,
    );
    return 3;
  }
  const remoteVersion = parseVersionJson(versionRes.stdout);
  if (!versionsCompatible(opts.localVersion, remoteVersion)) {
    writeErr(
      `remote skott version mismatch (local ${opts.localVersion.version}/schema ${opts.localVersion.schemaVersion} vs remote ${remoteVersion?.version ?? "unparsable"}/schema ${remoteVersion?.schemaVersion ?? "?"}); install with: ${installCommandFor(opts.host)}`,
    );
    return 2;
  }
  // 2) Rsync the project into the fresh session dir.
  let rsyncRes: RemoteRunResult;
  try {
    rsyncRes = await rsyncRun([`${opts.projectRoot}/`], opts.host, remoteSessionDir);
  } catch (error) {
    console.error("[cli.remote rsync]", error);
    writeErr("remote rsync failed; see stderr log");
    return 3;
  }
  if (rsyncRes.exitCode !== 0) {
    writeErr(
      `remote rsync failed (exit ${rsyncRes.exitCode})${rsyncRes.stderr ? `: ${rsyncRes.stderr.trim().slice(0, 300)}` : ""}`,
    );
    return 3;
  }
  // 3) Launch the typed JobSpec remotely (detached job; ssh may drop safely).
  let runRes: RemoteRunResult;
  try {
    runRes = await sshRun(
      opts.host,
      [SKOTT_REMOTE_BIN, "remote-run", encodeJobSpec(jobSpec), remoteSessionDir],
      limits,
    );
  } catch (error) {
    console.error("[cli.remote-run launch]", error);
    writeErr("remote-run launch failed; see stderr log");
    return 3;
  }
  for (const event of parseRemoteEvents(runRes.stdout)) writeOut(JSON.stringify(event));
  if (runRes.exitCode === 4) {
    writeErr(runRes.stderr.trim().slice(0, 500) || "remote-run refused by policy (exit 4)");
    return 4;
  }
  if (runRes.exitCode !== 0) {
    writeErr(
      `remote-run launch failed (exit ${runRes.exitCode})${runRes.stderr ? `: ${runRes.stderr.trim().slice(0, 300)}` : ""}`,
    );
    return 3;
  }
  // 4) Poll remote-tail, resuming from seq after any ssh drop (AC4).
  const pollMs = opts.pollMs ?? 1500;
  const maxPolls = opts.maxPolls ?? Number.POSITIVE_INFINITY;
  let seq = 0;
  let failures = 0;
  let polls = 0;
  let resultExit: number | null = null;
  let lost = false;
  while (resultExit === null && !lost) {
    if (polls >= maxPolls) {
      writeErr(
        "remote-tail polling gave up (maxPolls); job continues remotely — resume with skott remote-tail --since <seq>",
      );
      return 3;
    }
    polls++;
    let tailRes: RemoteRunResult;
    try {
      tailRes = await sshRun(
        opts.host,
        [
          SKOTT_REMOTE_BIN,
          "remote-tail",
          "--since",
          String(seq),
          "--session-dir",
          remoteSessionDir,
          "--job",
          jobId,
        ],
        TRANSPORT_LIMITS,
      );
    } catch (error) {
      console.error("[cli.remote-tail poll]", error);
      failures++;
      if (failures > 30) {
        writeErr("remote-tail: ssh keeps failing; giving up (job continues remotely)");
        return 3;
      }
      await sleep(pollMs);
      continue;
    }
    const { events, malformed } = parseRemoteEventsDetailed(tailRes.stdout);
    // A poll is HEALTHY only when ssh succeeded, every line parsed,
    // and no terminal tail error arrived. ANY other outcome — ssh
    // exit != 0 (even with a parseable JOB_NOT_FOUND/JOB_CORRUPT or
    // progress line), malformed NDJSON, or a terminal error event —
    // counts toward the consecutive-failure bound. An error event is
    // not progress: resetting `failures` on any parsed line wedged
    // this loop forever on a permanently absent/corrupt job.
    const healthy = tailRes.exitCode === 0 && malformed === 0 && !events.some(isTerminalTailError);
    for (const event of events) {
      writeOut(JSON.stringify(event));
      if (event.seq > seq) seq = event.seq;
      if (event.kind === "result" && event.result !== undefined) resultExit = event.result.exit;
      if (event.kind === "error" && event.error?.code === "JOB_LOST") lost = true;
    }
    if (resultExit !== null || lost) break;
    if (healthy) {
      failures = 0;
    } else {
      failures++;
      if (failures > 30) {
        const terminal = events.find(isTerminalTailError);
        writeErr(
          terminal !== undefined
            ? `remote-tail: ${terminal.error?.code ?? "tail error"} persists; giving up after ${failures} failed polls (job state on the remote host is absent or corrupt)`
            : "remote-tail: ssh keeps failing; giving up (job continues remotely)",
        );
        return 3;
      }
    }
    await sleep(pollMs);
  }
  if (lost) {
    writeErr("remote job lost (remote pid and result both absent)");
    return 3;
  }
  // 5) Fetch the result file (events already carried it; this is the persisted copy).
  const remoteJobDir = `${remoteSessionDir}/.skott/jobs/${jobId}`;
  const localDir = join(opts.projectRoot, ".skott", "remote", sessionId);
  try {
    mkdirSync(localDir, { recursive: true });
    const fetched = await pullFile(
      opts.host,
      `${remoteJobDir}/result.json`,
      localDir,
      opts.seams ?? {},
    );
    if (fetched.exitCode !== 0) {
      console.error(`[cli.remote fetch] rsync exit ${fetched.exitCode}`, fetched.stderr);
      writeErr(
        `note: result.json fetch failed (exit ${fetched.exitCode}); result event above is authoritative`,
      );
    }
  } catch (error) {
    console.error("[cli.remote fetch] failed", error);
    writeErr("note: result.json fetch failed; result event above is authoritative");
  }
  // Sink map (defense in depth over the parse-boundary map): a raw
  // programme exit never reaches the process exit unmapped (HIGH-1).
  return mapProgrammeExit(resultExit);
}

/** Local `remote-tail` proxy over ssh (one-shot): prints NDJSON events, resumable via --since. */
export async function runRemoteTailProxy(opts: {
  host: string;
  sessionDir: string;
  jobId: string;
  since?: number;
  dryRun?: boolean;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  seams?: RemoteTransportSeams;
}): Promise<number> {
  const writeOut = opts.writeOut ?? ((t: string) => console.log(t));
  const writeErr = opts.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const since = opts.since ?? 0;
  try {
    assertSafeRemotePath(opts.sessionDir, "sessionDir");
    assertSafeJobToken(opts.jobId, "jobId");
    if (!Number.isInteger(since) || since < 0)
      throw new TypeError(`unsafe --since ${String(since)}`);
  } catch (error) {
    console.error("[cli.remote-tail proxy] unsafe token refused", error);
    writeErr("remote-tail refused: unsafe session-dir/job id (see stderr log)");
    return 2;
  }
  if (opts.dryRun === true) {
    writeOut(JSON.stringify(buildRemoteTailSshArgs(opts.host, opts.sessionDir, opts.jobId, since)));
    return 0;
  }
  const sshRun = opts.seams?.sshRun ?? runSsh;
  let res: RemoteRunResult;
  try {
    res = await sshRun(
      opts.host,
      [
        SKOTT_REMOTE_BIN,
        "remote-tail",
        "--since",
        String(since),
        "--session-dir",
        opts.sessionDir,
        "--job",
        opts.jobId,
      ],
      TRANSPORT_LIMITS,
    );
  } catch (error) {
    console.error("[cli.remote-tail proxy]", error);
    writeErr("remote-tail over ssh failed; see stderr log");
    return 3;
  }
  for (const event of parseRemoteEvents(res.stdout)) writeOut(JSON.stringify(event));
  if (res.exitCode === 0) return 0;
  if (res.stdout.trim().length > 0) return 3;
  writeErr(
    `remote-tail over ssh failed (exit ${res.exitCode})${res.stderr ? `: ${res.stderr.trim().slice(0, 300)}` : ""}`,
  );
  return 3;
}

// ---------------------------------------------------------------------------
// AC6: `skott doctor --clean` — stale remote session dirs (>7 days),
// listed first, deleted only after confirmation, never an active job's.
// ---------------------------------------------------------------------------

export const STALE_SESSION_MS = 7 * 24 * 60 * 60 * 1000;

export interface SessionDirInfo {
  sessionId: string;
  path: string;
  mtimeMs: number;
  active: boolean;
}

function sessionIsActive(sessionDir: string, pidSeams?: JobPidSeams): boolean {
  const jobsRoot = join(sessionDir, ".skott", "jobs");
  let ids: string[];
  try {
    if (!existsSync(jobsRoot)) return false;
    ids = readdirSync(jobsRoot);
  } catch (error) {
    console.error(
      `[cli.doctor-clean] listing jobs in ${sessionDir} failed (treating as active)`,
      error,
    );
    return true;
  }
  for (const id of ids) {
    try {
      if (!existsSync(join(jobsRoot, id, "job.json"))) continue;
      const view = getJob(id, { jobsRoot, ...(pidSeams ?? {}) });
      if (view.state === "queued" || view.state === "running") return true;
    } catch (error) {
      // Unreadable job state: fail safe — never delete a dir we cannot prove inactive.
      console.error(`[cli.doctor-clean] job ${id} unreadable (treating session as active)`, error);
      return true;
    }
  }
  return false;
}

export function scanSessionDirs(baseDir: string, pidSeams?: JobPidSeams): SessionDirInfo[] {
  let names: string[];
  try {
    names = readdirSync(baseDir);
  } catch (error) {
    console.error(`[cli.doctor-clean] cannot list ${baseDir}`, error);
    throw new RangeError(`remote session dir not listable: ${baseDir}`);
  }
  const out: SessionDirInfo[] = [];
  for (const name of names) {
    if (!ULID_RE.test(name)) continue;
    const path = join(baseDir, name);
    try {
      const st = statSync(path);
      if (!st.isDirectory()) continue;
      out.push({
        sessionId: name,
        path,
        mtimeMs: st.mtimeMs,
        active: sessionIsActive(path, pidSeams),
      });
    } catch (error) {
      console.error(`[cli.doctor-clean] stat ${path} failed`, error);
    }
  }
  return out;
}

/** Stale = older than 7 days AND not active (AC6). Active dirs are never selected. */
export function selectStaleSessions(
  infos: readonly SessionDirInfo[],
  nowMs: number,
): SessionDirInfo[] {
  return infos.filter((i) => !i.active && nowMs - i.mtimeMs > STALE_SESSION_MS);
}

/** Remote side: list stale session dirs as JSON lines. */
export function handleDoctorCleanList(opts: {
  baseDir: string;
  nowMs?: number;
  writeOut?: (t: string) => void;
  writeErr?: (t: string) => void;
  pidSeams?: JobPidSeams;
}): number {
  const writeOut = opts.writeOut ?? ((t: string) => console.log(t));
  const writeErr = opts.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  try {
    const now = opts.nowMs ?? Date.now();
    for (const info of selectStaleSessions(scanSessionDirs(opts.baseDir, opts.pidSeams), now)) {
      writeOut(
        JSON.stringify({
          sessionId: info.sessionId,
          path: info.path,
          ageDays: Math.floor((now - info.mtimeMs) / 86_400_000),
          active: false,
        }),
      );
    }
    return 0;
  } catch (error) {
    console.error("[cli.doctor-clean list]", error);
    writeErr("doctor --clean: cannot list remote session dirs; see stderr log");
    return 3;
  }
}

/** Remote side: delete only ids re-proven stale+inactive at delete time (AC6). */
export function handleDoctorCleanDelete(opts: {
  baseDir: string;
  ids: readonly string[];
  nowMs?: number;
  writeOut?: (t: string) => void;
  writeErr?: (t: string) => void;
  pidSeams?: JobPidSeams;
}): number {
  const writeOut = opts.writeOut ?? ((t: string) => console.log(t));
  const writeErr = opts.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  try {
    const now = opts.nowMs ?? Date.now();
    const stale = new Map(
      selectStaleSessions(scanSessionDirs(opts.baseDir, opts.pidSeams), now).map((i) => [
        i.sessionId,
        i.path,
      ]),
    );
    for (const id of opts.ids) {
      if (!ULID_RE.test(id)) {
        writeOut(
          JSON.stringify({ sessionId: id, deleted: false, reason: "not a ulid session id" }),
        );
        continue;
      }
      const path = stale.get(id);
      if (path === undefined) {
        writeOut(
          JSON.stringify({ sessionId: id, deleted: false, reason: "not stale or active; refused" }),
        );
        continue;
      }
      try {
        rmSync(path, { recursive: true, force: false });
        writeOut(JSON.stringify({ sessionId: id, deleted: true }));
      } catch (error) {
        console.error(`[cli.doctor-clean delete ${id}]`, error);
        writeOut(
          JSON.stringify({
            sessionId: id,
            deleted: false,
            reason: "delete failed; see stderr log",
          }),
        );
      }
    }
    return 0;
  } catch (error) {
    console.error("[cli.doctor-clean delete]", error);
    writeErr("doctor --clean: delete pass failed; see stderr log");
    return 3;
  }
}

export function buildDoctorCleanListSshArgs(host: string, baseDir: string): string[] {
  assertSafeRemotePath(baseDir, "baseDir");
  return buildSshArgs(host, [
    SKOTT_REMOTE_BIN,
    "doctor",
    "--clean",
    "--list-only",
    "--session-dir",
    baseDir,
  ]);
}

export function buildDoctorCleanDeleteSshArgs(
  host: string,
  baseDir: string,
  ids: readonly string[],
): string[] {
  assertSafeRemotePath(baseDir, "baseDir");
  for (const id of ids) {
    if (!ULID_RE.test(id))
      throw new TypeError(
        `remote wrapper: unsafe doctor-clean session id ${JSON.stringify(id)} (must be a ulid)`,
      );
  }
  return buildSshArgs(host, [
    SKOTT_REMOTE_BIN,
    "doctor",
    "--clean",
    "--delete-only",
    "--session-dir",
    baseDir,
    ...ids,
  ]);
}

/**
 * Local `skott doctor --clean` (AC6): list stale remote sessions,
 * delete ONLY after `confirm()` returns true; the remote re-proves
 * staleness/inactivity at delete time. No confirmation = no deletion.
 */
export async function runDoctorCleanRemote(opts: {
  host: string;
  baseDir: string;
  confirm: () => boolean;
  dryRun?: boolean;
  writeOut?: (t: string) => void;
  writeErr?: (t: string) => void;
  seams?: RemoteTransportSeams;
}): Promise<number> {
  const writeOut = opts.writeOut ?? ((t: string) => console.log(t));
  const writeErr = opts.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const sshRun = opts.seams?.sshRun ?? runSsh;
  try {
    assertSafeRemotePath(opts.baseDir, "baseDir");
  } catch (error) {
    console.error("[cli.doctor-clean] unsafe baseDir refused", error);
    writeErr("doctor --clean refused: unsafe remote base dir (see stderr log)");
    return 2;
  }
  if (opts.dryRun === true) {
    writeOut(JSON.stringify(buildDoctorCleanListSshArgs(opts.host, opts.baseDir)));
    return 0;
  }
  let listRes: RemoteRunResult;
  try {
    listRes = await sshRun(
      opts.host,
      [SKOTT_REMOTE_BIN, "doctor", "--clean", "--list-only", "--session-dir", opts.baseDir],
      TRANSPORT_LIMITS,
    );
  } catch (error) {
    console.error("[cli.doctor-clean list ssh]", error);
    writeErr("doctor --clean: listing remote sessions failed; see stderr log");
    return 3;
  }
  if (listRes.exitCode !== 0) {
    writeErr(`doctor --clean: remote listing failed (exit ${listRes.exitCode})`);
    return 3;
  }
  const lines = listRes.stdout.split("\n").filter((l) => l.trim().length > 0);
  const ids: string[] = [];
  for (const line of lines) {
    writeOut(line);
    try {
      const parsed = JSON.parse(line) as { sessionId?: unknown; ageDays?: unknown };
      // Ids come from remote output (untrusted): only ulids ever reach the delete ssh argv.
      if (typeof parsed.sessionId === "string" && ULID_RE.test(parsed.sessionId))
        ids.push(parsed.sessionId);
      else if (typeof parsed.sessionId === "string")
        console.error(
          `[cli.doctor-clean] non-ulid session id from remote list skipped: ${parsed.sessionId}`,
        );
      else console.error(`[cli.doctor-clean] malformed list line skipped: ${line}`);
    } catch (error) {
      console.error("[cli.doctor-clean] malformed list line skipped", error);
    }
  }
  if (ids.length === 0) {
    writeOut("doctor --clean: no remote session dirs older than 7 days");
    return 0;
  }
  if (!opts.confirm()) {
    writeOut("doctor --clean: not confirmed — nothing deleted");
    return 0;
  }
  let delRes: RemoteRunResult;
  try {
    delRes = await sshRun(
      opts.host,
      [
        SKOTT_REMOTE_BIN,
        "doctor",
        "--clean",
        "--delete-only",
        "--session-dir",
        opts.baseDir,
        ...ids,
      ],
      TRANSPORT_LIMITS,
    );
  } catch (error) {
    console.error("[cli.doctor-clean delete ssh]", error);
    writeErr("doctor --clean: remote delete pass failed; see stderr log");
    return 3;
  }
  for (const line of delRes.stdout.split("\n")) if (line.trim().length > 0) writeOut(line);
  return delRes.exitCode === 0 ? 0 : 3;
}

// ---------------------------------------------------------------------------
// E03-S11 AC3: cross-host `skott run`. The LOCAL client pulls the built
// artefact from the build host and pushes it to the run host's session
// dir (rsync via this wrapper; the two hosts never talk to each other),
// verifies the run host meets the kernel floor, then launches it there
// through the same typed remote-run protocol and sandbox (run role:
// userns+bwrap, no Bazel). `run` is a CLI-only surface — never an MCP
// tool (the mcp package exposes no run tool; tools/list has no `run`).
// ---------------------------------------------------------------------------

export interface RoutedRunOptions {
  /** Build host (`user@host|alias`) for source mode; null in artefact mode. */
  buildHost: string | null;
  /** Executing run host (`user@host|alias`, kernel >= 6.18 expected). */
  runHost: string;
  /** Remote session base dir on BOTH hosts (existing [remote].dir convention). */
  remoteDirBase: string;
  /** Source path (project-relative .rt/.rs) in source mode. */
  sourcePath?: string;
  /** Local artefact file in artefact mode (skips build+pull). */
  localArtefactPath?: string;
  /** Programme arguments forwarded after the artefact on the run host. */
  runtimeArgs?: readonly string[];
  projectRoot: string;
  mode?: string | null;
  localVersion: VersionInfo;
  json?: boolean;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
  seams?: RemoteTransportSeams;
  pollMs?: number;
  maxPolls?: number;
  sessionId?: string;
  jobId?: string;
  buildSessionId?: string;
  buildJobId?: string;
}

export async function runRoutedRun(opts: RoutedRunOptions): Promise<number> {
  const writeOut = opts.writeOut ?? ((t: string) => console.log(t));
  const writeErr = opts.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const sshRun = opts.seams?.sshRun ?? runSsh;
  const rsyncRun = opts.seams?.rsyncRun ?? runRsync;
  const sessionId = opts.sessionId ?? newSessionId();
  const jobId = opts.jobId ?? newSessionId();
  const baseDir = opts.remoteDirBase.replace(/\/+$/, "") || "/";
  const runSessionDir = `${baseDir}/${sessionId}`;
  const transfer = (message: string, extra: Record<string, unknown> = {}): void => {
    if (opts.json === true) writeOut(JSON.stringify({ event: "run-transfer", message, ...extra }));
    else writeErr(message);
  };
  try {
    assertSafeRemotePath(baseDir, "remoteDir");
    assertSafeJobToken(sessionId, "sessionId");
    assertSafeJobToken(jobId, "jobId");
  } catch (error) {
    console.error("[cli.run routed] unsafe remote token refused", error);
    writeErr("skott run refused: unsafe remote dir/session/job id (see stderr log)");
    return 2;
  }
  let localArtefact: string;
  if (opts.localArtefactPath !== undefined) {
    localArtefact = opts.localArtefactPath;
    transfer(`skott run: routing local artefact ${localArtefact} to run host ${opts.runHost}`, {
      phase: "route",
      runHost: opts.runHost,
    });
  } else {
    const sourcePath = opts.sourcePath;
    if (opts.buildHost === null || sourcePath === undefined) {
      writeErr(
        `skott run: no build host configured for a source run — set [remote].host (build host) and [remote].runHost, or pass --remote/--run-host`,
      );
      return 3;
    }
    transfer(
      `skott run: routing to run host ${opts.runHost} (building on ${opts.buildHost} first)`,
      { phase: "route", buildHost: opts.buildHost, runHost: opts.runHost },
    );
    const buildCode = await runRemoteSession({
      host: opts.buildHost,
      remoteDirBase: baseDir,
      projectRoot: opts.projectRoot,
      command: "build",
      args: [sourcePath],
      ...(opts.mode !== undefined ? { mode: opts.mode } : {}),
      localVersion: opts.localVersion,
      writeOut,
      writeErr,
      ...(opts.seams !== undefined ? { seams: opts.seams } : {}),
      ...(opts.pollMs !== undefined ? { pollMs: opts.pollMs } : {}),
      ...(opts.buildSessionId !== undefined ? { sessionId: opts.buildSessionId } : {}),
      ...(opts.buildJobId !== undefined ? { jobId: opts.buildJobId } : {}),
    });
    if (buildCode !== 0) {
      writeErr(
        `skott run: build on ${opts.buildHost} failed (exit ${buildCode}); nothing was routed`,
      );
      return buildCode;
    }
    // Artefact path on the build host: <compilerTree>/bazel-bin/tests/skott_e02s07/<crate>/<crate>.
    // The tree location comes from the install wrapper itself
    // (`$HOME/bin/skott remote-env`): only the wrapper has the env.
    let tree = "";
    try {
      const res = await sshRun(opts.buildHost, [SKOTT_REMOTE_BIN, "remote-env"], TRANSPORT_LIMITS);
      const firstLine = (res.stdout.split("\n").find((l) => l.trim().startsWith("{")) ?? "").trim();
      const parsedEnv = JSON.parse(firstLine) as { SKOTT_COMPILER_TREE?: unknown };
      tree = typeof parsedEnv.SKOTT_COMPILER_TREE === "string" ? parsedEnv.SKOTT_COMPILER_TREE : "";
      if (res.exitCode !== 0 || !tree.startsWith("/"))
        throw new Error(`remote-env exit ${res.exitCode}`);
    } catch (error) {
      console.error("[cli.run routed] SKOTT_COMPILER_TREE lookup failed", error);
      writeErr(
        "skott run: cannot locate the built artefact on the build host (SKOTT_COMPILER_TREE); see stderr log",
      );
      return 3;
    }
    const crate = sanitizedCrateName(sourcePath, new Set());
    let artefactRemote: string;
    try {
      artefactRemote = `${tree.replace(/\/+$/, "")}/bazel-bin/tests/skott_e02s07/${crate}/${crate}`;
      assertSafeRemotePath(artefactRemote, "artefact");
    } catch (error) {
      console.error("[cli.run routed] unsafe artefact path", error);
      writeErr("skott run: unsafe artefact path on the build host (see stderr log)");
      return 3;
    }
    const localDir = join(opts.projectRoot, ".skott", "run", sessionId);
    transfer(`pull: rsync ${opts.buildHost}:${artefactRemote} -> ${localDir}/`, {
      phase: "pull",
      from: opts.buildHost,
      remotePath: artefactRemote,
      to: localDir,
    });
    try {
      mkdirSync(localDir, { recursive: true });
      const pulled = await pullFile(opts.buildHost, artefactRemote, localDir, opts.seams ?? {});
      if (pulled.exitCode !== 0)
        throw new Error(`rsync pull exit ${pulled.exitCode}: ${pulled.stderr.slice(0, 300)}`);
    } catch (error) {
      console.error("[cli.run routed] artefact pull failed", error);
      writeErr("skott run: pulling the built artefact from the build host failed; see stderr log");
      return 3;
    }
    localArtefact = join(localDir, crate);
    if (!existsSync(localArtefact)) {
      console.error(`[cli.run routed] pulled artefact missing at ${localArtefact}`);
      writeErr("skott run: pulled artefact is missing locally; refusing to run");
      return 3;
    }
  }
  transfer(`push: rsync ${localArtefact} -> ${opts.runHost}:${runSessionDir}/`, {
    phase: "push",
    from: localArtefact,
    to: opts.runHost,
    remotePath: runSessionDir,
  });
  try {
    const pushed = await rsyncRun([localArtefact], opts.runHost, runSessionDir);
    if (pushed.exitCode !== 0)
      throw new Error(`rsync push exit ${pushed.exitCode}: ${pushed.stderr.slice(0, 300)}`);
  } catch (error) {
    console.error("[cli.run routed] artefact push failed", error);
    writeErr("skott run: pushing the artefact to the run host failed; see stderr log");
    return 3;
  }
  // Kernel floor on the EXECUTING host (R02): refuse below 6.18 here,
  // before anything launches in the run-host sandbox.
  try {
    const kres = await sshRun(opts.runHost, ["uname", "-r"], TRANSPORT_LIMITS);
    const release = (kres.stdout.split("\n")[0] ?? "").trim();
    if (kres.exitCode !== 0 || !kernelAtLeastRunFloor(release)) {
      writeErr(
        `skott run: run host ${opts.runHost} kernel ${release || "unknown"} is below the ${RUN_KERNEL_FLOOR} floor; refusing to execute there (exit 3)`,
      );
      return 3;
    }
    transfer(`run host ${opts.runHost}: kernel ${release} meets the ${RUN_KERNEL_FLOOR} floor`, {
      phase: "kernel-ok",
      kernel: release,
    });
  } catch (error) {
    console.error("[cli.run routed] run-host kernel check failed", error);
    writeErr("skott run: cannot verify the run host kernel floor; see stderr log");
    return 3;
  }
  const artefactOnRunHost = `${runSessionDir}/${basename(localArtefact)}`;
  const jobSpec: JobSpec = {
    command: "run",
    args: [artefactOnRunHost, ...(opts.runtimeArgs ?? [])],
    jobId,
    sessionId,
    mode: "both",
  };
  let launchRes: RemoteRunResult;
  try {
    launchRes = await sshRun(
      opts.runHost,
      [SKOTT_REMOTE_BIN, "remote-run", encodeJobSpec(jobSpec), runSessionDir],
      {},
    );
  } catch (error) {
    console.error("[cli.run routed] remote-run launch failed", error);
    writeErr("skott run: launching on the run host failed; see stderr log");
    return 3;
  }
  for (const event of parseRemoteEvents(launchRes.stdout)) writeOut(JSON.stringify(event));
  if (launchRes.exitCode === 4) {
    writeErr(
      launchRes.stderr.trim().slice(0, 500) ||
        "skott run refused by policy on the run host (exit 4)",
    );
    return 4;
  }
  if (launchRes.exitCode !== 0) {
    writeErr(
      `skott run: remote-run launch failed (exit ${launchRes.exitCode})${launchRes.stderr ? `: ${launchRes.stderr.trim().slice(0, 300)}` : ""}`,
    );
    return 3;
  }
  const pollMs = opts.pollMs ?? 1500;
  const maxPolls = opts.maxPolls ?? Number.POSITIVE_INFINITY;
  let seq = 0;
  let failures = 0;
  let polls = 0;
  let resultExit: number | null = null;
  let lost = false;
  while (resultExit === null && !lost) {
    if (polls >= maxPolls) {
      writeErr(
        "skott run: polling gave up (maxPolls); the programme continues on the run host — resume with skott remote-tail",
      );
      return 3;
    }
    polls++;
    let tailRes: RemoteRunResult;
    try {
      tailRes = await sshRun(
        opts.runHost,
        [
          SKOTT_REMOTE_BIN,
          "remote-tail",
          "--since",
          String(seq),
          "--session-dir",
          runSessionDir,
          "--job",
          jobId,
        ],
        TRANSPORT_LIMITS,
      );
    } catch (error) {
      console.error("[cli.run routed remote-tail]", error);
      failures++;
      if (failures > 30) {
        writeErr(
          "skott run: ssh to the run host keeps failing; giving up (programme continues there)",
        );
        return 3;
      }
      await sleep(pollMs);
      continue;
    }
    const { events, malformed } = parseRemoteEventsDetailed(tailRes.stdout);
    const healthy = tailRes.exitCode === 0 && malformed === 0 && !events.some(isTerminalTailError);
    for (const event of events) {
      writeOut(JSON.stringify(event));
      if (event.seq > seq) seq = event.seq;
      if (event.kind === "result" && event.result !== undefined) resultExit = event.result.exit;
      if (event.kind === "error" && event.error?.code === "JOB_LOST") lost = true;
    }
    if (resultExit !== null || lost) break;
    if (healthy) failures = 0;
    else if (++failures > 30) {
      writeErr(
        "skott run: remote-tail keeps failing; giving up (programme state on the run host is absent or corrupt)",
      );
      return 3;
    }
    await sleep(pollMs);
  }
  if (lost) {
    writeErr("skott run: job lost on the run host (remote pid and result both absent)");
    return 3;
  }
  // Sink map: mirror the local run mapping (0→0, 2/3/4 pass, else 1;
  // no result → 3) so a raw programme exit (e.g. 7) is never the CLI
  // exit (HIGH-1).
  return mapProgrammeExit(resultExit);
}

// ---------------------------------------------------------------------------
// E03-S08: remote MCP proxy backend. `skott mcp --remote <alias>`
// runs as a LOCAL stdio server (one server, two backends): check/
// build start a detached remote job through the E03-S05 protocol
// (version handshake -> rsync -> typed-JobSpec remote-run) and
// return immediately; `skott_get_job` tails the remote job over
// short-lived ssh calls. No long-lived `ssh host skott mcp` tunnel
// exists during a build (AC1): every ssh here is one-shot.
// Job -> session mapping persists under `<project>/.skott/` so a
// restarted proxy server can still poll its jobs.
// ---------------------------------------------------------------------------

export interface RemoteMcpJobRecord {
  jobId: string;
  sessionId: string;
  sessionDir: string;
  host: string;
  command: "check" | "build";
  mode: "unproved" | "proved" | "both";
  createdAt: string;
}

export interface RemoteMcpBackendOptions {
  host: string;
  remoteDirBase: string;
  projectRoot: string;
  cpuset?: string | null;
  /** Per-invocation remote output root (JobSpec.outputRoot); null/absent = host default. */
  outputRoot?: string | null;
  localVersion: VersionInfo;
  seams?: RemoteTransportSeams;
  pollMs?: number;
  /** Mapping file override (default `<projectRoot>/.skott/remote-mcp-jobs.json`). */
  jobsFile?: string;
}

export interface RemoteMcpBackend {
  start: (
    command: "check" | "build",
    relPaths: readonly string[],
    mode: "unproved" | "proved" | "both",
  ) => Promise<{ jobId: string; progress: JobProgress }>;
  getJob: (input: {
    jobId: string;
    sinceSeq?: number;
    severity?: "info" | "error" | "warning" | "note";
    limit?: number;
  }) => Promise<JobView>;
  runSync: (
    command: "check" | "build",
    relPaths: readonly string[],
    mode: "unproved" | "proved" | "both",
  ) => Promise<JobResult>;
}

function loadRemoteMcpJobs(file: string): Map<string, RemoteMcpJobRecord> {
  if (!existsSync(file)) return new Map();
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch (error) {
    console.error(`[cli.remote-mcp] jobs file ${file} is unreadable`, error);
    throw new Error("remote MCP job mapping file is corrupt; refusing to guess job locations");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("remote MCP job mapping file is corrupt; refusing to guess job locations");
  }
  const out = new Map<string, RemoteMcpJobRecord>();
  for (const [jobId, value] of Object.entries(parsed as Record<string, unknown>)) {
    const r = value as Partial<RemoteMcpJobRecord>;
    if (
      typeof r?.sessionId !== "string" ||
      typeof r?.sessionDir !== "string" ||
      typeof r?.host !== "string" ||
      (r.command !== "check" && r.command !== "build")
    ) {
      throw new Error("remote MCP job mapping file is corrupt; refusing to guess job locations");
    }
    out.set(jobId, {
      jobId,
      sessionId: r.sessionId,
      sessionDir: r.sessionDir,
      host: r.host,
      command: r.command,
      mode: r.mode === "unproved" || r.mode === "proved" ? r.mode : "both",
      createdAt: typeof r.createdAt === "string" ? r.createdAt : new Date(0).toISOString(),
    });
  }
  return out;
}

/**
 * Cross-process lock for the jobs mapping: two proxies sharing a
 * project root must not lose each other's records in a
 * load-modify-write race. Exclusive-create lockfile (`<file>.lock`)
 * held only for the synchronous save; a lock older than 30 s is
 * stale (a crashed holder) and taken over. Bounded wait (10 s),
 * then fail closed rather than writing unlocked.
 */
function acquireJobsLock(file: string): { release: () => void } {
  mkdirSync(dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  const token = `${String(process.pid)}:${String(Date.now())}:${randomBytes(6).toString("hex")}`;
  const deadline = Date.now() + 10_000;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      const fd = openSync(lock, "wx");
      writeFileSync(fd, token);
      return {
        release: () => {
          closeSync(fd);
          try {
            if (readFileSync(lock, "utf8") === token) unlinkSync(lock);
          } catch {
            // Lock already taken over/removed; nothing to release.
          }
        },
      };
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 30_000) {
          unlinkSync(lock);
          continue;
        }
      } catch {
        continue; // holder released between EEXIST and stat; retry now
      }
      if (Date.now() >= deadline) {
        throw new Error("remote MCP job mapping lock timed out; refusing unlocked write");
      }
      Atomics.wait(sleeper, 0, 0, 5);
    }
  }
}

function saveRemoteMcpJob(file: string, record: RemoteMcpJobRecord): void {
  const { release } = acquireJobsLock(file);
  try {
    const all = loadRemoteMcpJobs(file);
    all.set(record.jobId, record);
    const tmp = `${file}.${String(process.pid)}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(Object.fromEntries(all), null, 2)}\n`);
    renameSync(tmp, file);
  } finally {
    release();
  }
}

/** Convert one remote-tail batch into the frozen JobView delta (AC2 polling shape). */
export function remoteEventsToJobView(
  record: RemoteMcpJobRecord,
  events: readonly RemoteEvent[],
  input: { sinceSeq?: number; severity?: "info" | "error" | "warning" | "note"; limit?: number },
): JobView {
  const since = input.sinceSeq ?? 0;
  const isEntry = (e: RemoteEvent): boolean =>
    (e.kind === "progress" || e.kind === "error") &&
    e.error?.code !== "JOB_LOST" &&
    !isTerminalTailError(e) &&
    e.seq >= 1;
  let entries = events
    .filter((e) => isEntry(e) && e.seq > since)
    .map((e) => ({
      seq: e.seq,
      ts: e.ts,
      phase: e.phase ?? e.kind,
      ...(e.pct !== undefined ? { pct: e.pct } : {}),
      lastLine: e.lastLine ?? "",
      severity: e.severity ?? (e.kind === "error" ? ("error" as const) : ("info" as const)),
    }));
  if (input.severity !== undefined) entries = entries.filter((e) => e.severity === input.severity);
  const total = entries.length;
  if (input.limit !== undefined) entries = entries.slice(0, input.limit);
  const resultEvent = [...events].reverse().find((e) => e.kind === "result");
  const lostEvent = events.find(
    (e) => e.error?.code === "JOB_LOST" || e.error?.code === "JOB_NOT_FOUND",
  );
  const corruptEvent = events.find((e) => e.error?.code === "JOB_CORRUPT");
  const last = events.length > 0 ? events[events.length - 1]! : undefined;
  const progress: JobProgress =
    last !== undefined
      ? {
          seq: last.seq,
          phase: last.phase ?? last.kind,
          ...(last.pct !== undefined ? { pct: last.pct } : {}),
          lastLine: last.lastLine ?? "",
        }
      : { seq: since, phase: "queued", lastLine: "" };
  const state: JobView["state"] =
    resultEvent?.result !== undefined
      ? resultEvent.result.exit === 0
        ? "succeeded"
        : "failed"
      : lostEvent !== undefined
        ? "lost"
        : corruptEvent !== undefined
          ? "failed"
          : events.length === 0
            ? "queued"
            : "running";
  const view: Record<string, unknown> = {
    schemaVersion: SCHEMA_VERSION,
    id: record.jobId,
    kind: record.command,
    state,
    createdAt: record.createdAt,
    startedAt: record.createdAt,
    host: record.host,
    progress,
    logPath: `${record.sessionDir}/.skott/jobs/${record.jobId}/log.ndjson`,
    entries,
    nextSinceSeq: entries.length > 0 ? entries[entries.length - 1]!.seq : since,
    hasMore: total > entries.length,
  };
  if (resultEvent?.result !== undefined) view.result = resultEvent.result;
  if (state === "lost") {
    view.error = {
      code: "JOB_LOST",
      message: "job lost: remote pid and result are both absent",
      retryable: false,
    };
  } else if (corruptEvent?.error !== undefined) {
    view.error = corruptEvent.error;
  }
  return JobViewSchema.parse(view);
}

export function createRemoteMcpBackend(opts: RemoteMcpBackendOptions): RemoteMcpBackend {
  const sshRun = opts.seams?.sshRun ?? runSsh;
  const rsyncRun = opts.seams?.rsyncRun ?? runRsync;
  const pollMs = opts.pollMs ?? 1500;
  const jobsFile = opts.jobsFile ?? join(opts.projectRoot, ".skott", "remote-mcp-jobs.json");
  const remoteDirBase = opts.remoteDirBase.replace(/\/+$/, "");

  const tailRaw = async (record: RemoteMcpJobRecord, since: number) => {
    const res = await sshRun(
      record.host,
      [
        SKOTT_REMOTE_BIN,
        "remote-tail",
        "--since",
        String(since),
        "--session-dir",
        record.sessionDir,
        "--job",
        record.jobId,
      ],
      TRANSPORT_LIMITS,
    );
    const detailed = parseRemoteEventsDetailed(res.stdout);
    return { res, ...detailed };
  };

  const start: RemoteMcpBackend["start"] = async (command, relPaths, mode) => {
    try {
      assertSafeRemotePath(remoteDirBase || "/", "remoteDir");
    } catch (error) {
      console.error("[cli.remote-mcp] unsafe remote dir refused", error);
      throw new Error("remote MCP refused: unsafe remote base dir (see stderr log)");
    }
    const sessionId = newSessionId();
    const jobId = newSessionId();
    const sessionDir = `${remoteDirBase}/${sessionId}`;
    let outputRoot: string | null;
    try {
      outputRoot = normalizeRemoteOutputRoot(opts.outputRoot);
    } catch (error) {
      console.error("[cli.remote-mcp] unsafe outputRoot refused", error);
      throw new Error("remote MCP refused: unsafe outputRoot (see stderr log)");
    }
    const jobSpec: JobSpec = {
      command,
      args: [...relPaths],
      jobId,
      sessionId,
      mode,
      ...(outputRoot !== null ? { outputRoot } : {}),
    };
    let versionRes: RemoteRunResult;
    try {
      versionRes = await sshRun(
        opts.host,
        [SKOTT_REMOTE_BIN, "version", "--json"],
        TRANSPORT_LIMITS,
      );
    } catch (error) {
      console.error("[cli.remote-mcp version]", error);
      throw new Error(
        `remote version handshake failed for ${opts.host}; install with: ${installCommandFor(opts.host)}`,
      );
    }
    if (
      versionRes.exitCode !== 0 ||
      !versionsCompatible(opts.localVersion, parseVersionJson(versionRes.stdout))
    ) {
      throw new Error(
        `remote skott version mismatch for ${opts.host}; install with: ${installCommandFor(opts.host)}`,
      );
    }
    let rsyncRes: RemoteRunResult;
    try {
      rsyncRes = await rsyncRun([`${opts.projectRoot}/`], opts.host, sessionDir);
    } catch (error) {
      console.error("[cli.remote-mcp rsync]", error);
      throw new Error("remote rsync failed; see stderr log");
    }
    if (rsyncRes.exitCode !== 0) {
      throw new Error(
        `remote rsync failed (exit ${rsyncRes.exitCode})${rsyncRes.stderr ? `: ${rsyncRes.stderr.trim().slice(0, 300)}` : ""}`,
      );
    }
    let runRes: RemoteRunResult;
    try {
      runRes = await sshRun(
        opts.host,
        [SKOTT_REMOTE_BIN, "remote-run", encodeJobSpec(jobSpec), sessionDir],
        jobLimits(opts.cpuset),
      );
    } catch (error) {
      console.error("[cli.remote-mcp remote-run]", error);
      throw new Error("remote-run launch failed; see stderr log");
    }
    if (runRes.exitCode === 4) {
      throw new Error(
        runRes.stderr.trim().slice(0, 500) || "remote-run refused by policy (exit 4)",
      );
    }
    if (runRes.exitCode !== 0) {
      throw new Error(
        `remote-run launch failed (exit ${runRes.exitCode})${runRes.stderr ? `: ${runRes.stderr.trim().slice(0, 300)}` : ""}`,
      );
    }
    const record: RemoteMcpJobRecord = {
      jobId,
      sessionId,
      sessionDir,
      host: opts.host,
      command,
      mode,
      createdAt: new Date().toISOString(),
    };
    saveRemoteMcpJob(jobsFile, record);
    return {
      jobId,
      progress: {
        seq: 0,
        phase: "started",
        lastLine: `remote job ${jobId} started on ${opts.host}`,
      },
    };
  };

  const getJob: RemoteMcpBackend["getJob"] = async (input) => {
    assertSafeJobToken(input.jobId, "jobId");
    const record = loadRemoteMcpJobs(jobsFile).get(input.jobId);
    if (record === undefined) throw new RangeError(`job not found: ${input.jobId}`);
    let batch: Awaited<ReturnType<typeof tailRaw>>;
    try {
      // Tail from 0, filter locally: a poll issued AFTER the
      // terminal seq must still see the terminal result/state,
      // not an empty (queued-looking) view. Progress history is
      // bounded by the remote tail's own limit.
      batch = await tailRaw(record, 0);
    } catch (error) {
      console.error("[cli.remote-mcp remote-tail]", error);
      throw new Error("remote-tail over ssh failed; see stderr log");
    }
    if (batch.res.exitCode !== 0 && batch.events.length === 0) {
      throw new Error(
        `remote-tail failed (exit ${batch.res.exitCode})${batch.res.stderr ? `: ${batch.res.stderr.trim().slice(0, 300)}` : ""}`,
      );
    }
    return remoteEventsToJobView(record, batch.events, input);
  };

  const runSync: RemoteMcpBackend["runSync"] = async (command, relPaths, mode) => {
    const { jobId } = await start(command, relPaths, mode);
    const record = loadRemoteMcpJobs(jobsFile).get(jobId)!;
    let seq = 0;
    let failures = 0;
    for (;;) {
      let batch: Awaited<ReturnType<typeof tailRaw>>;
      try {
        batch = await tailRaw(record, seq);
      } catch (error) {
        console.error("[cli.remote-mcp poll]", error);
        if (++failures > 30)
          throw new Error("remote-tail: ssh keeps failing; giving up (job continues remotely)");
        await sleep(pollMs);
        continue;
      }
      const healthy =
        batch.res.exitCode === 0 &&
        batch.malformed === 0 &&
        !batch.events.some(isTerminalTailError);
      for (const event of batch.events) {
        if (event.seq > seq) seq = event.seq;
        if (event.kind === "result" && event.result !== undefined) return event.result;
        if (
          event.kind === "error" &&
          (event.error?.code === "JOB_LOST" || event.error?.code === "JOB_NOT_FOUND")
        ) {
          throw new Error("remote job lost (remote pid and result are both absent)");
        }
      }
      if (healthy) failures = 0;
      else if (++failures > 30) {
        throw new Error(
          "remote-tail keeps failing; giving up (job state on the remote host is absent or corrupt; job continues remotely)",
        );
      }
      await sleep(pollMs);
    }
  };

  return { start, getJob, runSync };
}
