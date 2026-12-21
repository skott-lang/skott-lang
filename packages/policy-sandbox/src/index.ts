import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
  writeSync,
} from "node:fs";
import {
  cpus as osCpus,
  homedir as osHomedir,
  hostname as osHostname,
  release as osRelease,
} from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  AUDIT_RECORD_PROVISIONAL,
  ActorSchema,
  AuditRecordSchema,
  COMMAND_NAMES,
  CommandNameSchema,
  JobSpecSchema,
  PolicyDecisionSchema,
  SCHEMA_VERSION,
  type Actor,
  type AuditRecord,
  type AuditTier,
  type PolicyDecision,
  type PolicyTier,
} from "@skott-lang/protocol";

export { COMMAND_NAMES, ActorSchema, CommandNameSchema, JobSpecSchema, PolicyDecisionSchema };
export type { PolicyDecision, PolicyTier };

/** Allow-list validator and sandboxed runner (M1: INTERIM-UNSAFE branch only). */
export const PACKAGE_NAME = "@skott-lang/policy-sandbox" as const;
export { AUDIT_RECORD_PROVISIONAL };

export const UNSANDBOXED_BANNER =
  "UNSANDBOXED: the compiler and its build scripts run with your user's privileges and network access";

/** Exit codes: 2 usage/malformed, 3 environment missing (incl. no flag, audit failure), 4 policy refused. */
export class SandboxRefusal extends Error {
  readonly exitCode: 2 | 3 | 4;
  constructor(exitCode: 2 | 3 | 4, message: string) {
    super(message);
    this.name = "SandboxRefusal";
    this.exitCode = exitCode;
  }
}

/**
 * Host role for the sandbox probe (E03-S11): a BUILD host needs
 * Bazel-in-bwrap; a RUN host needs only userns+bwrap+the run-tier
 * argv (no compiler by design, e.g. r141). Default "build".
 */
export type HostRole = "build" | "run";

/** Shared $HOME sentinel inside the sandbox (E03-S11): exported once so the bwrap argv producer, the sentinel matcher and the doctor/probe smoke can never drift apart. */
export const HOME_SENTINEL = "/nonexistent-home" as const;

/** Minimum kernel for `skott run` on the executing host (R02/E03-S11 AC3/AC5). */
export const RUN_KERNEL_FLOOR = "6.18" as const;

/** Parse `major.minor` from a kernel release string; null when unparsable (fail closed). */
export function parseKernelMajorMinor(release: string): { major: number; minor: number } | null {
  const m = /^(\d+)\.(\d+)/.exec(release);
  if (m === null) return null;
  return { major: Number(m[1]), minor: Number(m[2]) };
}

/** True iff `release` is at or above the 6.18 run floor; unparsable releases fail closed (false). */
export function kernelAtLeastRunFloor(release: string): boolean {
  const v = parseKernelMajorMinor(release);
  if (v === null) return false;
  return v.major > 6 || (v.major === 6 && v.minor >= 18);
}

export interface RunSpec {
  command: string;
  /** Check mode of this run (`unproved|proved|both`); persisted verbatim in the job's spec.json (jobs.ts) and read back by `skott_pending_proofs` to decide proved-ness — producers of check/build specs must set it (absent = fail closed to unknown there). */
  mode?: "both" | "unproved" | "proved";
  /** Host role this spec executes under (default "build"); "run" specs skip the Bazel-in-bwrap probe requirement (E03-S11). */
  hostRole?: HostRole;
  argv: readonly string[];
  cwd?: string;
  projectRoot: string;
  actor: Actor;
  /** Only ever set from the argv flag `--unsafe-no-sandbox` by the cli parser. */
  unsafeNoSandbox?: boolean;
  remote?: boolean;
  writesOutsideProject?: boolean;
  env?: Record<string, string>;
  /** Text fed to the child's stdin (the `cat` .rt smoke). */
  stdin?: string;
  /** Read-only bind mounts inside the sandbox (absolute paths). */
  readOnlyBinds?: readonly string[];
  /** Read-write bind mounts inside the sandbox (absolute paths; never `/`). */
  readWriteBinds?: readonly string[];
  /** Setup phase only: network namespace shared (no `--unshare-net`). */
  network?: boolean;
  /** Setup phase only: the sole read-write bind (the compiler cache dir). */
  cacheDir?: string;
  /** Wall-clock limit for the sandboxed command (ms); wrapped with `timeout`. */
  timeoutMs?: number;
  /** CPU affinity for `taskset -c`; undefined = host default, null = omit. */
  cpuset?: string | null;
  /** `nice -n` value; undefined = 15 (r38 default), null = omit nice. */
  nice?: number | null;
  /** Extra env-var names the adapter may pass, beyond the base allow-list. */
  envAllowlist?: readonly string[];
  /** `--yes` confirmation for the ask-first setup phase (never implies unsafe). */
  yes?: boolean;
  /** Explicit bwrap binary path; default PATH lookup, then `bwrap`. */
  bwrapPath?: string;
  /** Home dir to hide with a tmpfs; default `os.homedir()`. */
  homeDir?: string;
}

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  truncated: boolean;
  audit: AuditRecord;
}

/** Injectable seams so tests never need a real TTY, euid or clock. */
export interface GateSeams {
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  openDevTty: () => boolean;
  /** Read one typed line from /dev/tty (never stdin). */
  promptYes: () => string;
  getEuid: () => number;
  hostname: () => string;
  /** Real bwrap probe by default (E03-S03); role-aware since E03-S11 (run role needs no Bazel). Tests inject false/true. */
  sandboxAvailable: (role?: HostRole) => boolean;
  /** Home dir hidden inside the sandbox; default real homedir. */
  homeDir?: string;
  /** Explicit bwrap binary path; default PATH lookup. */
  bwrapPath?: string;
  now: () => string;
  writeStderr: (text: string) => void;
}

export function defaultGateSeams(): GateSeams {
  return {
    stdinIsTTY: process.stdin.isTTY === true,
    stdoutIsTTY: process.stdout.isTTY === true,
    openDevTty: () => {
      const fd = devTtyFd();
      if (fd === null) return false;
      closeSync(fd);
      return true;
    },
    promptYes: () => {
      const fd = devTtyFd();
      if (fd === null) return "";
      try {
        const buf = Buffer.alloc(256);
        const n = readSync(fd, buf, 0, buf.length, null);
        return buf.subarray(0, n).toString("utf8");
      } catch (error) {
        console.error("[policy-sandbox.promptYes]", error);
        return "";
      } finally {
        closeSync(fd);
      }
    },
    getEuid: () => (typeof process.geteuid === "function" ? process.geteuid() : -1),
    hostname: () => osHostname(),
    sandboxAvailable: (role) => probeSandbox(role !== undefined ? { role } : {}).ok,
    now: () => new Date().toISOString(),
    writeStderr: (text) => process.stderr.write(text),
  };
}

function devTtyFd(): number | null {
  try {
    return openSync("/dev/tty", "r+");
  } catch {
    return null;
  }
}

/** Tier per command (architecture-base Sandbox and policy). */
export function classifyTier(command: string): AuditTier {
  switch (command) {
    case "check":
      return "check";
    case "build":
      return "build";
    case "run":
      return "run";
    case "setup":
      return "ask-first";
    case "doctor":
    case "version":
    case "audit":
      return "read";
    default:
      return "ask-first";
  }
}

export function argvHashFor(command: string, argv: readonly string[]): string {
  return createHash("sha256")
    .update(JSON.stringify([command, ...argv]), "utf8")
    .digest("hex");
}

function buildRecord(
  spec: RunSpec,
  decision: AuditRecord["decision"],
  userConfirmed: boolean,
  seams: GateSeams,
): AuditRecord {
  return AuditRecordSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    ts: seams.now(),
    actor: spec.actor,
    command: spec.command,
    argvHash: argvHashFor(spec.command, spec.argv),
    tier: classifyTier(spec.command),
    decision,
    userConfirmed,
    host: seams.hostname(),
  });
}

/**
 * Append one NDJSON audit record to `<projectRoot>/.skott/audit.log`
 * (mode 0600). Throws when the append fails; callers must fail closed.
 */
export function appendAuditRecord(projectRoot: string, record: AuditRecord): void {
  const dir = join(projectRoot, ".skott");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "audit.log");
  const fd = openSync(file, "a", 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, `${JSON.stringify(record)}\n`, null, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Once-per-process human confirmation for the unsafe branch. */
let unsafeConfirmed = false;
/** Test seam: forget the per-process confirmation. */
export function resetUnsafeConfirmationForTests(): void {
  unsafeConfirmed = false;
}

function auditRefusal(spec: RunSpec, seams: GateSeams): void {
  try {
    appendAuditRecord(spec.projectRoot, buildRecord(spec, "refuse", false, seams));
  } catch (error) {
    console.error("[policy-sandbox.audit refusal] append failed", error);
  }
}

/** Audit a refusal without spawning (exported for cli env-missing refusals). */
export function auditRefusalRecord(spec: RunSpec, seams: GateSeams = defaultGateSeams()): void {
  auditRefusal(spec, seams);
}

function refuse(spec: RunSpec, seams: GateSeams, exitCode: 3 | 4, message: string): never {
  auditRefusal(spec, seams);
  throw new SandboxRefusal(exitCode, message);
}

const UNSAFE_COMMANDS: ReadonlySet<string> = new Set(["check", "build"]);
const NO_FLAG_HINT =
  "no working sandbox on this host; compiler step refused. Pass --unsafe-no-sandbox for an interim unsandboxed check/build (human TTY confirmation required).";

/**
 * Authorize a compiler/Bazel spawn under INTERIM-UNSAFE. On allow, the
 * `allow-unsafe` audit record is already appended (audit before spawn);
 * an audit failure here throws exit 3 and nothing may spawn. Every
 * refusal is audited (best effort) and throws {@link SandboxRefusal}.
 */
export function authorize(spec: RunSpec, seams: GateSeams): AuditRecord {
  if (typeof spec.projectRoot !== "string" || spec.projectRoot.length === 0) {
    throw new SandboxRefusal(2, "runSandboxed: projectRoot is required");
  }
  if (
    typeof spec.command !== "string" ||
    spec.command.length === 0 ||
    !Array.isArray(spec.argv) ||
    spec.argv.length === 0 ||
    !spec.argv.every((a) => typeof a === "string")
  ) {
    throw new SandboxRefusal(2, "runSandboxed: command and a non-empty string argv are required");
  }
  if (spec.network === true && spec.command !== "setup") {
    refuse(
      spec,
      seams,
      4,
      "network inside the runner is the approved setup phase only; never for " + spec.command,
    );
  }
  const unsafe = spec.unsafeNoSandbox === true;
  if (unsafe && !UNSAFE_COMMANDS.has(spec.command)) {
    refuse(
      spec,
      seams,
      4,
      `--unsafe-no-sandbox covers only check and build, never ${spec.command} (INTERIM-UNSAFE scope)`,
    );
  }
  if (unsafe && (spec.remote === true || spec.writesOutsideProject)) {
    refuse(
      spec,
      seams,
      4,
      "--unsafe-no-sandbox never covers a remote host or writes outside the project (INTERIM-UNSAFE scope)",
    );
  }
  // E03-S03: a working sandbox is the normal path. The unsandboxed
  // branch below survives ONLY as the probe-fallback (doctor failed
  // the sandbox probe on this host), under every INTERIM-UNSAFE rule.
  if (seams.sandboxAvailable(spec.hostRole ?? "build")) {
    if (seams.getEuid() === 0) {
      refuse(
        spec,
        seams,
        4,
        "refusing to run the compiler as root (euid 0); use an unprivileged account",
      );
    }
    let userConfirmed = false;
    if (spec.command === "setup") {
      if (spec.actor !== "cli") {
        refuse(
          spec,
          seams,
          4,
          `compiler setup is honoured only for actor "cli", not "${spec.actor}"`,
        );
      }
      userConfirmed =
        spec.yes === true || (seams.stdinIsTTY && seams.stdoutIsTTY && seams.openDevTty());
      if (!userConfirmed) {
        refuse(
          spec,
          seams,
          3,
          "compiler setup is an ask-first action: it needs a human confirmation on a TTY or --yes (fail closed)",
        );
      }
    }
    const record = buildRecord(spec, "allow", userConfirmed, seams);
    try {
      appendAuditRecord(spec.projectRoot, record);
    } catch (error) {
      console.error("[policy-sandbox.audit allow] append failed; nothing spawns", error);
      throw new SandboxRefusal(
        3,
        "audit append failed (.skott/audit.log); refusing to spawn the compiler",
      );
    }
    return mintAuthorization(record, spec);
  }
  if (!unsafe) {
    if (spec.command === "setup") {
      refuse(
        spec,
        seams,
        3,
        "compiler setup is a separate ask-first action needing its own human confirmation; --unsafe-no-sandbox and --yes do not cover it",
      );
    }
    refuse(spec, seams, 3, NO_FLAG_HINT);
  }
  if (spec.actor !== "cli") {
    refuse(
      spec,
      seams,
      4,
      `--unsafe-no-sandbox is honoured only for actor "cli", not "${spec.actor}" (INTERIM-UNSAFE)`,
    );
  }
  if (seams.getEuid() === 0) {
    refuse(
      spec,
      seams,
      4,
      "refusing to run the compiler as root (euid 0); use an unprivileged account",
    );
  }
  if (!(seams.stdinIsTTY && seams.stdoutIsTTY && seams.openDevTty())) {
    refuse(
      spec,
      seams,
      4,
      "--unsafe-no-sandbox requires stdin and stdout TTYs and an openable /dev/tty (INTERIM-UNSAFE)",
    );
  }
  if (!unsafeConfirmed) {
    seams.writeStderr(`${UNSANDBOXED_BANNER}\nType "yes" to continue unsandboxed: `);
    const typed = seams.promptYes().trim();
    if (typed !== "yes") {
      refuse(spec, seams, 4, "unsandboxed confirmation declined (typed value was not `yes`)");
    }
    unsafeConfirmed = true;
  }
  const record = buildRecord(spec, "allow-unsafe", true, seams);
  try {
    appendAuditRecord(spec.projectRoot, record);
  } catch (error) {
    console.error("[policy-sandbox.audit allow-unsafe] append failed; nothing spawns", error);
    throw new SandboxRefusal(
      3,
      "audit append failed (.skott/audit.log); refusing to spawn the compiler",
    );
  }
  return mintAuthorization(record, spec);
}

/**
 * Authorization token: an unforgeable, spec-bound capability minted
 * only by a successful authorize() and attached to its returned
 * record under a module-private symbol (non-enumerable, so it never
 * serializes into the audit log). A boolean can be asserted by any
 * caller; this symbol cannot be referenced outside this module, so
 * no caller can fabricate it. Payload binds the exact spec (command,
 * argv, cwd, project root, actor, scope flags) and is single-use.
 */
const AUTHORIZATION_TOKEN = Symbol("skott.policySandbox.authorization");

interface AuthorizationTokenPayload {
  specKey: string;
  used: boolean;
}

function specKeyFor(spec: RunSpec): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        spec.command,
        spec.argv,
        spec.cwd ?? null,
        spec.projectRoot,
        spec.actor,
        spec.unsafeNoSandbox === true,
        spec.remote === true,
        spec.writesOutsideProject === true,
        spec.network === true,
        spec.hostRole ?? null,
        spec.readOnlyBinds ?? null,
        spec.readWriteBinds ?? null,
        spec.cacheDir ?? null,
        spec.timeoutMs ?? null,
        spec.cpuset ?? null,
        spec.nice ?? null,
        spec.yes === true,
      ]),
      "utf8",
    )
    .digest("hex");
}

function mintAuthorization(record: AuditRecord, spec: RunSpec): AuditRecord {
  const payload: AuthorizationTokenPayload = { specKey: specKeyFor(spec), used: false };
  Object.defineProperty(record, AUTHORIZATION_TOKEN, {
    value: payload,
    enumerable: false,
    writable: false,
  });
  return record;
}

/** Consume a minted token for this exact spec; forged/absent/reused/mismatched tokens never validate. */
function consumeAuthorization(candidate: unknown, spec: RunSpec): boolean {
  if (typeof candidate !== "object" || candidate === null) return false;
  const payload = (candidate as Record<symbol, unknown>)[AUTHORIZATION_TOKEN] as
    AuthorizationTokenPayload | undefined;
  if (payload === undefined || payload.used === true || payload.specKey !== specKeyFor(spec))
    return false;
  payload.used = true;
  return true;
}

const MAX_CAPTURE = 10 * 1024 * 1024;

/** The M1 branch: spawn with no shell, argv array only. */
function runUnsandboxed(
  spec: RunSpec,
): Promise<{ exitCode: number; stdout: string; stderr: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const argv0 = spec.argv[0] ?? "";
    const child = spawn(argv0, spec.argv.slice(1), {
      cwd: spec.cwd ?? spec.projectRoot,
      shell: false,
      env: spec.env ?? process.env,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let truncated = false;
    const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_CAPTURE) chunks.push(chunk);
      else truncated = true;
    };
    child.stdout?.on("data", collect(out));
    child.stderr?.on("data", collect(err));
    if (spec.stdin !== undefined) {
      child.stdin?.on("error", (error) =>
        console.error(`[policy-sandbox.runUnsandboxed ${spec.command}] stdin write failed`, error),
      );
      child.stdin?.end(spec.stdin);
    }
    child.on("error", (error) => {
      console.error(`[policy-sandbox.runUnsandboxed ${spec.command}] spawn failed`, error);
      reject(new SandboxRefusal(3, `failed to spawn ${argv0}: ${error.message}`));
    });
    child.on("close", (code) => {
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        truncated,
      });
    });
  });
}

export interface RunSandboxedOptions {
  /**
   * The record returned by authorize() for the IDENTICAL spec,
   * obtained immediately before (same call stack, before any side
   * effect it gates). Its minted token is consumed single-use and
   * binds that exact spec; any other value (absent, forged, reused,
   * or for a different spec) is ignored and the spawn goes through
   * the full authorize() path — prompt, scope checks and audit.
   * No caller assertion can substitute for a minted token.
   */
  authorization?: AuditRecord;
}

/**
 * The single call site for every compiler/Bazel spawn. Normal path:
 * bwrap (E03-S03). `runUnsandboxed` survives ONLY as the
 * probe-fallback branch, reached when authorize() minted an
 * `allow-unsafe` record (no working sandbox + human TTY rules).
 */
export async function runSandboxed(
  spec: RunSpec,
  seams: GateSeams = defaultGateSeams(),
  opts: RunSandboxedOptions = {},
): Promise<RunResult> {
  const audit =
    opts.authorization !== undefined && consumeAuthorization(opts.authorization, spec)
      ? opts.authorization
      : authorize(spec, seams);
  const ran =
    audit.decision === "allow-unsafe"
      ? await runUnsandboxed(spec)
      : await runBwrapSandboxed(spec, seams);
  return { ...ran, audit };
}

/** Append an `allow` audit record for a decision made by a caller that already verified its confirmation (setup success paths). */
export function auditAllowRecord(
  spec: RunSpec,
  seams: GateSeams = defaultGateSeams(),
  userConfirmed = false,
): AuditRecord {
  const record = buildRecord(spec, "allow", userConfirmed, seams);
  appendAuditRecord(spec.projectRoot, record);
  return record;
}

/** Read-only PATH lookup for `skott doctor` probes (no spawn). */
export function whichInPath(
  name: string,
  pathEnv: string | undefined,
  extraDirs: readonly string[] = [],
): string | null {
  const dirs = [...(pathEnv ?? "").split(":").filter(Boolean), ...extraDirs];
  for (const dir of dirs) {
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // keep searching
    }
  }
  return null;
}

/** Read-only capture for doctor probes (e.g. sysctl on macOS). Never a shell. */
export function captureReadonly(
  argv: readonly string[],
  opts: { timeoutMs?: number } = {},
): { exitCode: number; stdout: string } {
  const argv0 = argv[0] ?? "";
  const res = spawnSync(argv0, argv.slice(1), {
    shell: false,
    encoding: "utf8",
    timeout: opts.timeoutMs ?? 10_000,
  });
  if (res.error !== undefined) {
    console.error(`[policy-sandbox.captureReadonly ${argv0}]`, res.error);
    return { exitCode: 127, stdout: "" };
  }
  return { exitCode: res.status ?? 1, stdout: res.stdout ?? "" };
}

// ---------------------------------------------------------------------------
// E03-S03: bwrap argv builder + host probe. The argv is built here and
// nowhere else; callers keep passing the same RunSpec they passed to
// the M1 unsandboxed branch (implementation swapped, callers unchanged).
// ---------------------------------------------------------------------------

/** Env vars allowed into the sandbox (base allow-list, E03-S03 AC2). */
export const SANDBOX_ENV_ALLOWLIST: readonly string[] = [
  "PATH",
  "RUSTUP_HOME",
  "CARGO_HOME",
  "LANG",
  "TMPDIR",
  "BAZELISK_HOME",
  "SKOTT_OUTPUT_USER_ROOT",
  "BAZEL_OUTPUT_USER_ROOT",
  // E03-S05: a remote `check` runs `skott check` inside the outer
  // sandbox; the inner cli needs the compiler-tree/output env the
  // adapter knobs already read (path values only, no secrets).
  "SKOTT_COMPILER_TREE",
  "SKOTT_BAZEL",
];

/** Names that must NEVER enter via an adapter envAllowlist extension. */
const SANDBOX_ENV_DENYLIST: ReadonlySet<string> = new Set(["SSH_AUTH_SOCK", "HOME"]);
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CPUSET_RE = /^\d+(-\d+)?(,\d+(-\d+)?)*$/;

/** Which optional bwrap flags this host's bwrap understands (`bwrap --help`). */
export interface BwrapFeatures {
  unshareUser: boolean;
  capDrop: boolean;
  clearenv: boolean;
  dieWithParent: boolean;
  newSession: boolean;
  unshareNet: boolean;
  unsharePid: boolean;
  unshareIpc: boolean;
}

export const ALL_BWRAP_FEATURES: BwrapFeatures = {
  unshareUser: true,
  capDrop: true,
  clearenv: true,
  dieWithParent: true,
  newSession: true,
  unshareNet: true,
  unsharePid: true,
  unshareIpc: true,
};

/** Flags without which the sandbox is refused outright (probe-ok false). */
export const REQUIRED_BWRAP_FLAGS: readonly string[] = [
  "--unshare-net",
  "--unshare-pid",
  "--unshare-ipc",
  "--die-with-parent",
  "--new-session",
  "--clearenv",
  "--cap-drop",
  "--proc",
  "--tmpfs",
  "--ro-bind",
  "--bind",
  "--setenv",
  "--dev",
];

export function detectBwrapFeatures(bwrapPath: string): BwrapFeatures {
  const res = captureReadonly([bwrapPath, "--help"]);
  const text = res.exitCode === 0 ? res.stdout : "";
  return {
    unshareUser: text.includes("--unshare-user"),
    capDrop: text.includes("--cap-drop"),
    clearenv: text.includes("--clearenv"),
    dieWithParent: text.includes("--die-with-parent"),
    newSession: text.includes("--new-session"),
    unshareNet: text.includes("--unshare-net"),
    unsharePid: text.includes("--unshare-pid"),
    unshareIpc: text.includes("--unshare-ipc"),
  };
}

/** Host default affinity (AC6): `0-23` on >=24-core hosts (r38), else all cores. */
export function defaultCpusetForCoreCount(coreCount: number): string {
  const n = Math.max(1, Math.floor(coreCount));
  return n >= 24 ? "0-23" : `0-${n - 1}`;
}

export interface SandboxArgvOptions {
  bwrapPath?: string;
  features?: BwrapFeatures;
  /** Env source for the allow-list filter; default spec.env ?? process.env. */
  env?: Record<string, string | undefined>;
  homeDir?: string;
  /** Wrapper binaries: undefined = assume present (dry-run), null = absent, string = path. */
  prlimitPath?: string | null;
  timeoutPath?: string | null;
  nicePath?: string | null;
  tasksetPath?: string | null;
  defaultCpuset?: string;
}

function assertAbsoluteBind(path: string, kind: string): void {
  if (typeof path !== "string" || !isAbsolute(path)) {
    throw new SandboxRefusal(
      2,
      `sandbox ${kind} bind must be an absolute path, got ${JSON.stringify(path)}`,
    );
  }
}

/**
 * Build the full sandboxed command argv for `spec` (pure; spawns
 * nothing). Shape: `nice -n 15 taskset -c 0-23 prlimit --core=0 --
 * timeout …s bwrap <flags> -- <spec.argv…>`. AC2 flags: namespace
 * unshares, `--die-with-parent`, `--new-session`, `--cap-drop ALL`,
 * `--clearenv` + allow-list `--setenv`s only (never `$SSH_AUTH_SOCK`),
 * fresh `--proc /proc`, tmpfs `/tmp`, `$HOME` tmpfs-hidden with
 * `HOME=/nonexistent-home`, compiler cache read-only binds, project
 * `.skott/out` + Bazel `output_base` read-write binds, `prlimit`/
 * `timeout` limits. Setup phase (`network:true`): no `--unshare-net`,
 * `$HOME` hidden, writes ONLY to `cacheDir` when given.
 */
export function buildSandboxArgv(spec: RunSpec, opts: SandboxArgvOptions = {}): string[] {
  const features = opts.features ?? ALL_BWRAP_FEATURES;
  const bwrapPath = opts.bwrapPath ?? spec.bwrapPath ?? "bwrap";
  // Nested sandbox (a remote job's inner check runs inside the outer
  // job sandbox, which sets HOME=HOME_SENTINEL): osHomedir() then
  // returns that sentinel, which does not exist under the outer
  // read-only root — bwrap dies with "Can't mkdir /nonexistent-home".
  // The outer sandbox already hid the real home; mount the tmpfs on
  // the existing /tmp instead (already tmpfs-mounted above).
  const rawHomeDir = opts.homeDir ?? spec.homeDir ?? osHomedir();
  const homeDir = rawHomeDir === HOME_SENTINEL ? "/tmp" : rawHomeDir;
  const argv: string[] = [bwrapPath];
  if (spec.network !== true && features.unshareNet) argv.push("--unshare-net");
  if (features.unsharePid) argv.push("--unshare-pid");
  if (features.unshareIpc) argv.push("--unshare-ipc");
  if (features.unshareUser) argv.push("--unshare-user");
  if (features.dieWithParent) argv.push("--die-with-parent");
  if (features.newSession) argv.push("--new-session");
  if (features.clearenv) argv.push("--clearenv");
  if (features.capDrop) argv.push("--cap-drop", "ALL");
  argv.push(
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
    "--tmpfs",
    "/dev/shm",
  );
  const hideHome = typeof homeDir === "string" && homeDir.length > 1 && isAbsolute(homeDir);
  if (hideHome) argv.push("--tmpfs", homeDir);
  const seenRo = new Set<string>();
  for (const p of spec.readOnlyBinds ?? []) {
    assertAbsoluteBind(p, "read-only");
    if (seenRo.has(p)) continue;
    seenRo.add(p);
    argv.push("--ro-bind", p, p);
  }
  const seenRw = new Set<string>();
  const addRw = (p: string): void => {
    assertAbsoluteBind(p, "read-write");
    if (p === "/") throw new SandboxRefusal(2, "sandbox read-write bind of / is refused");
    if (seenRw.has(p)) return;
    seenRw.add(p);
    argv.push("--bind", p, p);
  };
  for (const p of spec.readWriteBinds ?? []) addRw(p);
  if (spec.cacheDir !== undefined) addRw(spec.cacheDir);
  // Env: allow-list only, rebuilt after --clearenv. Never SSH_AUTH_SOCK/HOME.
  const sourceEnv: Record<string, string | undefined> = opts.env ?? {
    ...process.env,
    ...(spec.env ?? {}),
  };
  const extra = (spec.envAllowlist ?? []).filter(
    (n) => ENV_NAME_RE.test(n) && !SANDBOX_ENV_DENYLIST.has(n),
  );
  const names = [...SANDBOX_ENV_ALLOWLIST, ...extra];
  const set = (name: string, value: string): void => {
    argv.push("--setenv", name, value);
  };
  let pathSet = false;
  let tmpdirSet = false;
  for (const name of names) {
    const value = sourceEnv[name];
    if (typeof value !== "string" || value.length === 0) continue;
    set(name, name === "TMPDIR" ? "/tmp" : value);
    if (name === "PATH") pathSet = true;
    if (name === "TMPDIR") tmpdirSet = true;
  }
  if (!pathSet) set("PATH", "/usr/local/bin:/usr/bin:/bin");
  if (!tmpdirSet) set("TMPDIR", "/tmp");
  if (hideHome) set("HOME", HOME_SENTINEL);
  argv.push("--", ...spec.argv);
  let full = argv;
  const timeoutMs = spec.timeoutMs ?? 0;
  if (timeoutMs > 0) {
    const secs = Math.max(1, Math.ceil(timeoutMs / 1000));
    const timeoutBin = opts.timeoutPath === undefined ? "timeout" : opts.timeoutPath;
    // GNU timeout takes no `--` separator before COMMAND (verified on r38).
    if (timeoutBin !== null)
      full = [timeoutBin, "--signal=TERM", "--kill-after=10s", `${secs}s`, ...full];
  }
  const prlimitBin = opts.prlimitPath === undefined ? "prlimit" : opts.prlimitPath;
  if (prlimitBin !== null) full = [prlimitBin, "--core=0", "--", ...full];
  const cpuset =
    spec.cpuset === null
      ? null
      : spec.cpuset !== undefined
        ? spec.cpuset
        : (opts.defaultCpuset ?? defaultCpusetForCoreCount(osCpus().length));
  if (cpuset !== null && !CPUSET_RE.test(cpuset)) {
    throw new SandboxRefusal(
      2,
      `sandbox cpuset ${JSON.stringify(cpuset)} is not a valid taskset list`,
    );
  }
  const tasksetBin = opts.tasksetPath === undefined ? "taskset" : opts.tasksetPath;
  if (cpuset !== null && tasksetBin !== null) full = [tasksetBin, "-c", cpuset, ...full];
  const nice = spec.nice === undefined ? 15 : spec.nice;
  if (nice !== null && (!Number.isInteger(nice) || nice < -20 || nice > 19)) {
    throw new SandboxRefusal(2, `sandbox nice ${String(nice)} must be an integer in [-20, 19]`);
  }
  const niceBin = opts.nicePath === undefined ? "nice" : opts.nicePath;
  if (nice !== null && niceBin !== null) full = [niceBin, "-n", String(nice), ...full];
  return full;
}

export interface SandboxProbe {
  /** Role-adjusted verdict: build-role ok unless probeSandbox({role:"run"}) was asked (E03-S11). */
  ok: boolean;
  /** Build-role verdict (legacy `ok`): linux + bwrap + userns + required flags + Bazel-in-bwrap. */
  okBuild: boolean;
  /** Run-role verdict: linux + bwrap + userns + required flags + run-tier smoke; no Bazel required (r141 by design). */
  okRun: boolean;
  userns: boolean;
  apparmor: string;
  bwrapVersion: string | null;
  bwrapPath: string | null;
  features: BwrapFeatures;
  kernel: string;
  bazelInBwrap: boolean;
  /** `/bin/true` executed through the run-tier argv shape (unshare/clearenv/cap-drop/tmpfs) exited 0. */
  runSmoke: boolean;
  platform: string;
}

function probeSlot(): { value: SandboxProbe | null } {
  const g = globalThis as Record<symbol, unknown>;
  const key = Symbol.for("skott.policySandbox.sandboxProbe");
  const existing = g[key] as { value: SandboxProbe | null } | undefined;
  if (existing !== undefined) return existing;
  const slot = { value: null as SandboxProbe | null };
  g[key] = slot;
  return slot;
}

/** Test seam: forget the cached host probe. */
export function resetSandboxProbeCacheForTests(): void {
  probeSlot().value = null;
}

function readApparmorSetting(): string {
  try {
    const fd = openSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "r");
    try {
      const buf = Buffer.alloc(64);
      const n = readSync(fd, buf, 0, buf.length, null);
      return buf.subarray(0, n).toString("utf8").trim() || "absent";
    } finally {
      closeSync(fd);
    }
  } catch {
    return "absent";
  }
}

/**
 * Probe this host for a working bwrap sandbox (E03-S03 AC4):
 * unprivileged userns, AppArmor setting, bwrap version + required
 * flags (feature-detected from `bwrap --help`), kernel, and a
 * Bazel-in-bwrap smoke (`bazel --version` inside `--unshare-net`).
 * Result is cached process-wide (keyed on globalThis so bundle copies
 * share one verdict). `denyUserns` is the test simulation seam
 * (unshare denial): it can only make the probe FAIL closed.
 */
export function probeSandbox(
  opts: { denyUserns?: boolean; force?: boolean; role?: HostRole } = {},
): SandboxProbe {
  const slot = probeSlot();
  const adjust = (p: SandboxProbe): SandboxProbe =>
    opts.role === "run" ? { ...p, ok: p.okRun } : { ...p, ok: p.okBuild };
  if (!opts.force && opts.denyUserns !== true && slot.value !== null) return adjust(slot.value);
  const platform = process.platform;
  const kernel = osRelease();
  const apparmor = readApparmorSetting();
  const bwrapPath = whichInPath("bwrap", process.env.PATH ?? "");
  let bwrapVersion: string | null = null;
  let features: BwrapFeatures = {
    unshareUser: false,
    capDrop: false,
    clearenv: false,
    dieWithParent: false,
    newSession: false,
    unshareNet: false,
    unsharePid: false,
    unshareIpc: false,
  };
  if (bwrapPath !== null) {
    const v = captureReadonly([bwrapPath, "--version"]);
    if (v.exitCode === 0 && v.stdout.trim().length > 0)
      bwrapVersion = v.stdout.trim().split("\n")[0] ?? null;
    features = detectBwrapFeatures(bwrapPath);
  }
  let userns = false;
  if (platform === "linux" && opts.denyUserns !== true) {
    const unshare = captureReadonly(["unshare", "--user", "--map-current-user", "true"]);
    const bwrapOk =
      bwrapPath === null ? null : captureReadonly([bwrapPath, "--ro-bind", "/", "/", "true"]);
    userns = unshare.exitCode === 0 && bwrapOk !== null && bwrapOk.exitCode === 0;
  }
  let bazelInBwrap = false;
  const bazelPath = whichInPath("bazel", process.env.PATH ?? "");
  if (platform === "linux" && bwrapPath !== null && bazelPath !== null && userns) {
    const smokeArgv = (bin: string): string[] => [
      bwrapPath,
      "--unshare-net",
      "--ro-bind",
      "/",
      "/",
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      "--tmpfs",
      "/tmp",
      "--clearenv",
      "--setenv",
      "PATH",
      process.env.PATH ?? "/usr/bin:/bin",
      "--setenv",
      "HOME",
      HOME_SENTINEL,
      "--",
      bin,
      "--version",
    ];
    bazelInBwrap = captureReadonly(smokeArgv(bazelPath), { timeoutMs: 60_000 }).exitCode === 0;
    if (!bazelInBwrap) {
      // Bazelisk wrappers cannot resolve/download a version inside
      // --unshare-net (verified on r38: hang/No such file for HOME
      // cache). Fall back to a real Bazel binary already in the
      // bazelisk download cache — still a true Bazel-in-bwrap smoke.
      const homes = [process.env.BAZELISK_HOME, join(osHomedir(), ".cache", "bazelisk")];
      for (const home of homes) {
        if (bazelInBwrap || home === undefined) continue;
        try {
          for (const sha of readdirSync(join(home, "downloads", "sha256"))) {
            const real = join(home, "downloads", "sha256", sha, "bin", "bazel");
            try {
              accessSync(real, constants.X_OK);
            } catch {
              continue;
            }
            if (captureReadonly(smokeArgv(real), { timeoutMs: 60_000 }).exitCode === 0) {
              bazelInBwrap = true;
              break;
            }
          }
        } catch (error) {
          console.error(`[policy-sandbox.probeSandbox] bazelisk cache scan ${home} failed`, error);
        }
      }
    }
  }
  const requiredOk =
    features.unshareNet &&
    features.unsharePid &&
    features.unshareIpc &&
    features.dieWithParent &&
    features.newSession &&
    features.clearenv &&
    features.capDrop;
  // E03-S11 run-tier smoke: execute a trivial command through the
  // run-tier argv shape (the flags a `run` spec's bwrap uses). This is
  // what lets a compiler-less run host (r141) prove its sandbox
  // without Bazel — while still failing closed when bwrap/userns fail.
  let runSmoke = false;
  if (platform === "linux" && bwrapPath !== null && userns && requiredOk) {
    const smoke = [
      bwrapPath,
      "--unshare-net",
      "--unshare-pid",
      "--unshare-ipc",
      "--die-with-parent",
      "--new-session",
      "--clearenv",
      "--cap-drop",
      "ALL",
      "--ro-bind",
      "/",
      "/",
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      "--tmpfs",
      "/tmp",
      "--tmpfs",
      "/dev/shm",
      "--setenv",
      "PATH",
      process.env.PATH ?? "/usr/bin:/bin",
      "--setenv",
      "HOME",
      HOME_SENTINEL,
      "--",
      "/bin/true",
    ];
    runSmoke = captureReadonly(smoke, { timeoutMs: 30_000 }).exitCode === 0;
  }
  const baseOk =
    platform === "linux" && bwrapPath !== null && bwrapVersion !== null && userns && requiredOk;
  const probe: SandboxProbe = {
    ok: baseOk && bazelInBwrap,
    okBuild: baseOk && bazelInBwrap,
    okRun: baseOk && runSmoke,
    userns,
    apparmor,
    bwrapVersion,
    bwrapPath,
    features,
    kernel,
    bazelInBwrap,
    runSmoke,
    platform,
  };
  slot.value = probe;
  return adjust(probe);
}

/** True when the fallback branch is available, i.e. the sandbox probe failed (AC5 doctor line). */
export function unsandboxedAvailable(probe: SandboxProbe = probeSandbox()): boolean {
  return !probe.ok;
}

function runBwrapSandboxed(
  spec: RunSpec,
  seams: GateSeams,
): Promise<{ exitCode: number; stdout: string; stderr: string; truncated: boolean }> {
  if (process.platform !== "linux") {
    return Promise.reject(
      new SandboxRefusal(
        3,
        "sandboxed execution needs a Linux host (bwrap); this host has no working sandbox",
      ),
    );
  }
  const bwrapPath =
    spec.bwrapPath ?? seams.bwrapPath ?? whichInPath("bwrap", process.env.PATH ?? "") ?? "bwrap";
  const probe = probeSandbox({ role: spec.hostRole ?? "build" });
  if (!probe.ok && probe.bwrapPath !== bwrapPath) {
    // A caller-pinned bwrap differing from the probed one still needs the probe verdict for THAT binary.
    const features = detectBwrapFeatures(bwrapPath);
    if (!(features.unshareNet && features.clearenv && features.capDrop)) {
      return Promise.reject(
        new SandboxRefusal(
          3,
          `bwrap at ${bwrapPath} lacks required flags on this host; sandbox unavailable`,
        ),
      );
    }
  }
  const features = probe.bwrapPath === bwrapPath ? probe.features : detectBwrapFeatures(bwrapPath);
  // Prepare bind sources: RW dirs are created, RO dirs must exist (fail closed, named).
  for (const p of [
    ...(spec.readWriteBinds ?? []),
    ...(spec.cacheDir !== undefined ? [spec.cacheDir] : []),
  ]) {
    try {
      mkdirSync(p, { recursive: true });
    } catch (error) {
      console.error(
        `[policy-sandbox.runBwrapSandboxed ${spec.command}] creating RW bind ${p} failed`,
        error,
      );
      return Promise.reject(new SandboxRefusal(3, `cannot create sandbox bind dir ${p}`));
    }
  }
  for (const p of spec.readOnlyBinds ?? []) {
    try {
      statSync(p);
    } catch (error) {
      console.error(
        `[policy-sandbox.runBwrapSandboxed ${spec.command}] RO bind ${p} missing`,
        error,
      );
      return Promise.reject(
        new SandboxRefusal(3, `sandbox read-only bind source does not exist: ${p}`),
      );
    }
  }
  const pathEnv = (spec.env ?? process.env).PATH ?? process.env.PATH ?? "";
  const resolveBin = (name: string): string | null => whichInPath(name, pathEnv);
  let argv: string[];
  try {
    argv = buildSandboxArgv(spec, {
      bwrapPath,
      features,
      ...((seams.homeDir ?? spec.homeDir) !== undefined
        ? { homeDir: seams.homeDir ?? spec.homeDir }
        : {}),
      prlimitPath: resolveBin("prlimit"),
      timeoutPath: resolveBin("timeout"),
      nicePath: resolveBin("nice"),
      tasksetPath: resolveBin("taskset"),
    });
  } catch (error) {
    if (error instanceof SandboxRefusal) return Promise.reject(error);
    console.error(`[policy-sandbox.runBwrapSandboxed ${spec.command}] argv build failed`, error);
    return Promise.reject(new SandboxRefusal(3, "failed to build sandbox argv"));
  }
  return new Promise((resolve, reject) => {
    const argv0 = argv[0] ?? bwrapPath;
    const child = spawn(argv0, argv.slice(1), {
      cwd: spec.cwd ?? spec.projectRoot,
      shell: false,
      env: process.env,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let truncated = false;
    const collect = (chunks: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_CAPTURE) chunks.push(chunk);
      else truncated = true;
    };
    child.stdout?.on("data", collect(out));
    child.stderr?.on("data", collect(err));
    if (spec.stdin !== undefined) {
      child.stdin?.on("error", (error) =>
        console.error(
          `[policy-sandbox.runBwrapSandboxed ${spec.command}] stdin write failed`,
          error,
        ),
      );
      child.stdin?.end(spec.stdin);
    }
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    if ((spec.timeoutMs ?? 0) > 0) {
      killTimer = setTimeout(
        () => {
          console.error(
            `[policy-sandbox.runBwrapSandboxed ${spec.command}] node-side timeout kill after ${spec.timeoutMs}ms`,
          );
          child.kill("SIGKILL");
        },
        (spec.timeoutMs ?? 0) + 10_000,
      );
    }
    child.on("error", (error) => {
      if (killTimer !== undefined) clearTimeout(killTimer);
      console.error(`[policy-sandbox.runBwrapSandboxed ${spec.command}] spawn failed`, error);
      reject(new SandboxRefusal(3, `failed to spawn sandbox (${argv0}): ${error.message}`));
    });
    child.on("close", (code) => {
      if (killTimer !== undefined) clearTimeout(killTimer);
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        truncated,
      });
    });
  });
}

// ---------------------------------------------------------------------------
// E03-S02: closed allow-list validator, tier table, path checks, audit,
// and model-facing data caps. Extends (never forks) the E02-S07 audit
// writer above: validate() appends through appendAuditRecord and the
// single AuditRecord schema (fields unchanged; `allow-unsafe` already
// present from E02-S07).
// ---------------------------------------------------------------------------

/** Normalize the two-word `config get` / `config set` spellings to the closed enum names. */
function normalizeCommand(command: unknown): string {
  if (typeof command !== "string") return "";
  if (command === "config get") return "config-get";
  if (command === "config set") return "config-set";
  return command;
}

const READ_COMMANDS: ReadonlySet<string> = new Set([
  "lookup",
  "lookup-contract",
  "lookup-lemma",
  "pending",
  "audit",
  "explain",
  "doctor",
  "config-get",
  "version",
  "remote-tail",
  // "remote-env" deliberately absent: internal CLI ssh probe, not in
  // the agent-facing allow-list (protocol COMMAND_NAMES); validate()
  // denies it exit 4 and classify() fails closed to ask-first.
  "mcp",
]);
const CODE_EXECUTION_COMMANDS: ReadonlySet<string> = new Set([
  "check",
  "build",
  "run",
  "translate",
  "bake",
  "bench",
]);
const ASK_FIRST_COMMANDS: ReadonlySet<string> = new Set([
  "setup",
  "config-set",
  "init",
  "remote-run",
]);
const REMOTE_INNER_COMMANDS: ReadonlySet<string> = new Set([
  "check",
  "build",
  "run",
  "translate",
  // E06-S03: `skott bake --remote` re-validates the typed bake job
  // remotely like check/build; the inner bake still spawns only
  // through runSandboxed.
  "bake",
]);

export interface ClassifyContext {
  writesOutsideProject?: boolean;
  /** Any network outside the approved setup phase. */
  network?: boolean;
  /** Escalation to a cloud model. */
  escalation?: boolean;
  remoteHostChange?: boolean;
}

/**
 * Tier table (E03-S02 AC3): read = lookup/pending/audit/doctor-read/
 * version (+ lookup-contract, lookup-lemma, explain, config-get,
 * remote-tail, mcp dispatch); code-execution = check/build/run
 * (+ translate/bake/bench, which execute project code); ask-first =
 * setup, config-set, init, remote-run (highest-risk entry), and any
 * request flagged writes-outside-project / network / escalation /
 * remote-host-change. Unknown commands fail closed to ask-first.
 * Note: architecture-base tiers remote-run by JobSpec kind; AC3 (which
 * wins) makes remote-run itself the highest-risk, ask-first entry and
 * re-validates its inner command on the remote.
 */
export function classify(command: string, ctx: ClassifyContext = {}): PolicyTier {
  const name = normalizeCommand(command);
  if (
    ctx.writesOutsideProject === true ||
    ctx.network === true ||
    ctx.escalation === true ||
    ctx.remoteHostChange === true
  ) {
    return "ask-first";
  }
  if (READ_COMMANDS.has(name)) return "read";
  if (CODE_EXECUTION_COMMANDS.has(name)) return "code-execution";
  if (ASK_FIRST_COMMANDS.has(name)) return "ask-first";
  return "ask-first";
}

function auditTierFor(command: string, tier: PolicyTier): AuditTier {
  if (tier === "read") return "read";
  if (tier === "ask-first") return command === "setup" ? "setup" : "ask-first";
  if (command === "check" || command === "build" || command === "run") return command;
  return "code-execution";
}

/**
 * Shell metacharacters that must never appear in a command or argument:
 * no free shell, and no character a downstream shell-join consumer could
 * reinterpret (`$`, quotes, backslash, glob/home characters included).
 */
const SHELL_METACHAR_RE = /[;`;&|$\\'"*?~()]|[><\n\r]/;

function hasDotDotSegment(raw: string): boolean {
  return raw.split(/[\\/]+/).some((seg) => seg === "..");
}

/** realpath of the deepest existing prefix, with the non-existing tail re-appended. */
function realpathExistingPrefix(candidate: string): string {
  let cur = resolve(candidate);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync.native(cur);
      return tail.length === 0 ? real : join(real, ...tail.reverse());
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return resolve(candidate);
      tail.push(basename(cur));
      cur = parent;
    }
  }
}

/**
 * Path check (AC2): deny when the raw argument contains a `..` segment,
 * or when its realpath (existing prefix resolved, symlinks followed)
 * escapes the project root. Returns a deny reason or null when inside.
 */
function pathDenyReason(projectRoot: string, raw: string): string | null {
  if (typeof raw !== "string" || raw.length === 0) return "empty path argument";
  if (hasDotDotSegment(raw)) return "path argument refused: contains a '..' segment";
  const realRoot = realpathExistingPrefix(projectRoot);
  const candidate = isAbsolute(raw) ? raw : resolve(projectRoot, raw);
  const realCandidate = realpathExistingPrefix(candidate);
  const rel = relative(realRoot, realCandidate);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return "path argument refused: resolves outside the project root";
  }
  return null;
}

/**
 * Single chokepoint for every string argument channel (args, paths,
 * JobSpec.args) on every tier: shell-metacharacter scan, `..` segment
 * scan, then realpath containment against the project root. A bare
 * relative name is NOT exempt — a symlink with a bare name inside the
 * root may realpath outside it. Returns a generic deny reason (raw
 * argument text is never echoed into a model-facing decision).
 */
function argChannelDenyReason(projectRoot: string, values: readonly string[]): string | null {
  for (const arg of values) {
    if (arg === "") continue; // empty arg names no path (the argv slot itself is inert)
    if (typeof arg !== "string" || SHELL_METACHAR_RE.test(arg)) {
      return "argument refused: shell metacharacters (no free shell)";
    }
    if (hasDotDotSegment(arg)) return "argument refused: contains a '..' segment";
    const bad = pathDenyReason(projectRoot, arg);
    if (bad !== null) return bad;
  }
  return null;
}

export interface PolicyRequest {
  command: string;
  args?: readonly string[];
  /** Explicit path arguments; checked at the same chokepoint as args. */
  paths?: readonly string[];
  /** remote-run only: the typed JobSpec object (never a shell string). */
  payload?: unknown;
  /** Required: provenance for the audit record; never fabricated. */
  actor: Actor;
  /** Required: containment root for path checks and the audit log location. */
  projectRoot: string;
  /** `--yes` confirmation for ask-first tiers. */
  yes?: boolean;
  writesOutsideProject?: boolean;
  network?: boolean;
  escalation?: boolean;
  remoteHostChange?: boolean;
  jobId?: string;
}

/**
 * Validate a request against the closed allow-list (AC1-AC5).
 * Unknown/metacharacter commands return `{allow:false, exit:4}`;
 * ask-first requests with no TTY and no `--yes` deny fail-closed.
 * `projectRoot` and `actor` are REQUIRED: absent or invalid either one
 * denies with exit 3 (fail closed) — there is no unaudited allow path.
 * Exactly one NDJSON AuditRecord is appended per decision (mode 0600,
 * argv hashed — no source text or secret values) whenever root+actor
 * are present; an audit-append failure denies with exit 3. validate()
 * only ever emits audit decisions `allow`/`refuse`; `allow-unsafe` is
 * exclusive to authorize().
 */
export function validate(
  request: PolicyRequest,
  seams: GateSeams = defaultGateSeams(),
): PolicyDecision {
  const command = normalizeCommand(request.command);
  const args: readonly string[] = Array.isArray(request.args) ? request.args : [];
  const paths: readonly string[] = Array.isArray(request.paths) ? request.paths : [];
  const tier = classify(command, request);
  const decisionCommand = command.length > 0 ? command.slice(0, 128) : "(empty)";
  const rootOk = typeof request.projectRoot === "string" && request.projectRoot.length > 0;
  const actorOk = ActorSchema.safeParse(request.actor).success;
  let allow = true;
  let exit: 0 | 3 | 4 = 0;
  let reason = "";
  let jobId: string | undefined = request.jobId;
  let jobSpecForHash: unknown;
  const deny = (r: string): void => {
    allow = false;
    exit = 4;
    reason = r;
  };

  if (request.args !== undefined && !Array.isArray(request.args)) {
    deny("args must be an array of strings");
  } else if (request.paths !== undefined && !Array.isArray(request.paths)) {
    deny("paths must be an array of strings");
  } else if (
    !args.every((a) => typeof a === "string") ||
    !paths.every((p) => typeof p === "string")
  ) {
    deny("args and paths must be arrays of strings");
  } else if (!COMMAND_NAMES.includes(command as (typeof COMMAND_NAMES)[number])) {
    deny("command is outside the closed CommandName allow-list");
  } else if (/[^a-z0-9-]/.test(command)) {
    deny("command contains characters outside the closed allow-list");
  }

  // Single chokepoint: EVERY arg/path string on EVERY tier (no slash or
  // tier gating — a bare symlink name can escape). Skipped only when the
  // root precondition below will deny exit 3 anyway.
  if (allow && rootOk) {
    const bad = argChannelDenyReason(request.projectRoot, [...args, ...paths]);
    if (bad !== null) deny(bad);
  }

  if (allow && command === "remote-run") {
    const payload: unknown = request.payload;
    if (
      typeof payload === "string" ||
      payload === null ||
      typeof payload !== "object" ||
      Array.isArray(payload)
    ) {
      deny("remote-run accepts only a typed JobSpec object, never a shell string");
    } else {
      const parsed = JobSpecSchema.safeParse(payload);
      if (!parsed.success) {
        deny("remote-run JobSpec invalid (unknown keys refused)");
      } else {
        jobSpecForHash = parsed.data;
        jobId = parsed.data.jobId;
        const inner = parsed.data.command;
        if (!REMOTE_INNER_COMMANDS.has(inner)) {
          deny("remote-run inner command is not re-validatable remotely");
        } else if (rootOk) {
          const bad = argChannelDenyReason(request.projectRoot, parsed.data.args);
          if (bad !== null) deny(bad);
        }
      }
    }
  }

  // Precondition chokepoint: no projectRoot or no valid actor means no
  // path containment and no honest audit record — deny exit 3 instead
  // of allowing unaudited. (An already-computed policy deny exit 4 keeps
  // its code; it is returned unaudited only because audit is impossible.)
  if (!rootOk || !actorOk) {
    if (allow) {
      allow = false;
      exit = 3;
      reason = "validate requires a projectRoot and a valid actor (fail closed)";
    }
    return PolicyDecisionSchema.parse({
      allow,
      exit,
      tier,
      command: decisionCommand,
      ...(reason.length > 0 ? { reason } : {}),
      userConfirmed: false,
    });
  }

  const userConfirmed =
    allow && tier === "ask-first" && (request.yes === true || seams.stdinIsTTY === true);
  if (allow && tier === "ask-first" && !userConfirmed) {
    deny("ask-first request refused: no TTY and no --yes (fail closed)");
  }

  {
    const hashInputs: string[] = [...args, ...paths];
    if (jobSpecForHash !== undefined) hashInputs.push(JSON.stringify(jobSpecForHash));
    const record: AuditRecord = {
      schemaVersion: SCHEMA_VERSION,
      ts: seams.now(),
      actor: request.actor,
      command: decisionCommand,
      argvHash: argvHashFor(decisionCommand, hashInputs),
      tier: auditTierFor(command, tier),
      decision: allow ? "allow" : "refuse",
      userConfirmed: allow && (userConfirmed || request.yes === true),
      host: seams.hostname(),
      ...(jobId !== undefined && jobId.length > 0 ? { jobId } : {}),
    };
    try {
      appendAuditRecord(request.projectRoot, AuditRecordSchema.parse(record));
    } catch (error) {
      console.error("[policy-sandbox.validate audit] append failed; failing closed", error);
      return PolicyDecisionSchema.parse({
        allow: false,
        exit: 3,
        tier,
        command: decisionCommand,
        reason: "audit append failed (.skott/audit.log); decision denied (fail closed)",
        userConfirmed: false,
      });
    }
  }

  return PolicyDecisionSchema.parse({
    allow,
    exit,
    tier,
    command: decisionCommand,
    ...(reason.length > 0 ? { reason } : {}),
    userConfirmed: allow && (userConfirmed || request.yes === true),
  });
}

// ---------------------------------------------------------------------------
// E04-S02 AC2a: the ONE argv -> PolicyRequest mapper. Owned here so
// the Jeeves loop, the CLI ask executor and the eval gate
// (check-asks.mjs) all share a single parse; no second argv parser
// may exist in runtime code. Accepts ONLY a string[] argv (never a
// shell string). Structural failures return {ok:false}; an
// allow-list violation is NOT a mapper failure — the request is
// passed through so validate() denies it and writes the audit
// record (fail closed, audited).
// ---------------------------------------------------------------------------

export interface ArgvMapperContext {
  actor: Actor;
  projectRoot: string;
  /** Extra confirmation folded into the request (OR-ed with an argv `--yes`). */
  yes?: boolean;
}

export type ArgvToPolicyRequestResult =
  { ok: true; request: PolicyRequest } | { ok: false; reason: string };

/** Two-word CLI spellings normalized to the closed CommandName tokens. */
function normalizeArgvCommand(argv: readonly string[]): { command: string; rest: string[] } {
  const first = argv[0] ?? "";
  if (first === "skott") {
    const next = argv[1] ?? "";
    if (next === "config" && (argv[2] === "get" || argv[2] === "set")) {
      return { command: `config-${argv[2]}`, rest: argv.slice(3) };
    }
    return { command: next, rest: argv.slice(2) };
  }
  if (first === "config" && (argv[1] === "get" || argv[1] === "set")) {
    return { command: `config-${argv[1]}`, rest: argv.slice(2) };
  }
  return { command: first, rest: argv.slice(1) };
}

/**
 * Turn a model/CLI `argv` (protocol CommandName token first, e.g.
 * `config-get`; two-word `config get` and a leading `skott` are
 * normalized) into the {@link PolicyRequest} `validate()` decides
 * on. `--yes` tokens are consumed into `request.yes` and removed
 * from args. `remote-run` uses the typed slot grammar
 * `[inner, paths..., --mode <m>, --job <id>, --session <id>]`
 * (`--remote <host>` is transport and dropped) and yields a typed
 * JobSpec payload — never a shell string.
 */
export function argvToPolicyRequest(
  argv: unknown,
  ctx: ArgvMapperContext,
): ArgvToPolicyRequestResult {
  if (typeof argv === "string") {
    return { ok: false, reason: "argv must be a string[] array, never a shell string" };
  }
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((a) => typeof a === "string")) {
    return { ok: false, reason: "argv must be a non-empty string[] array" };
  }
  const { command, rest } = normalizeArgvCommand(argv);
  if (command.length === 0) {
    return { ok: false, reason: "argv has no command token" };
  }
  const yes = ctx.yes === true || rest.includes("--yes");
  if (command !== "remote-run") {
    return {
      ok: true,
      request: {
        command,
        args: rest.filter((t) => t !== "--yes"),
        actor: ctx.actor,
        projectRoot: ctx.projectRoot,
        ...(yes ? { yes: true } : {}),
      },
    };
  }
  let inner: string | null = null;
  const innerArgs: string[] = [];
  let mode: string | null = null;
  let jobId: string | null = null;
  let sessionId: string | null = null;
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i] ?? "";
    if (t === "--yes") continue;
    if (t === "--mode" || t === "--job" || t === "--session" || t === "--remote") {
      const v = rest[i + 1];
      if (typeof v !== "string") return { ok: false, reason: `remote-run: ${t} without a value` };
      i++;
      if (t === "--mode") mode = v;
      else if (t === "--job") jobId = v;
      else if (t === "--session") sessionId = v;
      continue;
    }
    if (inner === null) inner = t;
    else innerArgs.push(t);
  }
  if (inner === null || mode === null || jobId === null || sessionId === null) {
    return {
      ok: false,
      reason: "remote-run: expected <inner> [paths...] --mode <m> --job <id> --session <id>",
    };
  }
  return {
    ok: true,
    request: {
      command: "remote-run",
      args: innerArgs,
      payload: { command: inner, args: innerArgs, jobId, sessionId, mode },
      actor: ctx.actor,
      projectRoot: ctx.projectRoot,
      // Confirmation is never synthesized: yes only from ctx.yes or an
      // explicit --yes token in argv (same rule as every other command
      // above). A model remote-run with neither must fail validate()'s
      // ask-first gate unconfirmed.
      ...(yes ? { yes: true } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// AC6: model-facing data caps. Diagnostics/source/compiler output handed
// to a model sits in a field named `data`, capped at documented limits.
// ---------------------------------------------------------------------------

/** Maximum lines of model-facing `data` (documented cap, AC6). */
export const MODEL_DATA_MAX_LINES = 500;
/** Maximum bytes (UTF-8) of model-facing `data` body (documented cap, AC6). */
export const MODEL_DATA_MAX_BYTES = 64 * 1024;
/** Marker appended when model-facing `data` is truncated. */
export const MODEL_DATA_TRUNCATION_MARKER = "[skott: output truncated]";

export interface ModelData {
  data: string;
  truncated: boolean;
}

/** Wrap untrusted text for a model: `{data}` capped at the line/byte limits above, with a truncation marker when capped. */
export function wrapModelData(text: string): ModelData {
  if (typeof text !== "string") {
    throw new TypeError("wrapModelData: text must be a string");
  }
  const lines = text.split("\n");
  let truncated = lines.length > MODEL_DATA_MAX_LINES;
  let body = lines.slice(0, MODEL_DATA_MAX_LINES).join("\n");
  const bytes = Buffer.from(body, "utf8");
  if (bytes.length > MODEL_DATA_MAX_BYTES) {
    truncated = true;
    body = bytes.subarray(0, MODEL_DATA_MAX_BYTES).toString("utf8");
    if (body.endsWith("\uFFFD")) body = body.slice(0, -1);
  }
  if (!truncated) return { data: body, truncated: false };
  const data =
    body.endsWith("\n") || body.length === 0
      ? `${body}${MODEL_DATA_TRUNCATION_MARKER}`
      : `${body}\n${MODEL_DATA_TRUNCATION_MARKER}`;
  return { data, truncated: true };
}

// E03-S04: detached job runner (R20). Re-exported here so every caller
// reaches jobs through the one policy-sandbox package; the inner
// command still spawns only through runSandboxed above.
export {
  DEFAULT_GET_JOB_LIMIT,
  MAX_GET_JOB_LIMIT,
  MAX_OUTPUT_LINES_PER_STREAM,
  acquireQueueLock,
  appendJobEntry,
  assertSafeJobId,
  capOutputLines,
  defaultPidAlive,
  defaultPidStartedAt,
  deriveJobState,
  filterJobEntries,
  getJob,
  isHolderStale,
  jobDirFor,
  newJobId,
  normalizeJobExit,
  parseProcStartTime,
  queueLockPathFor,
  readJobEntries,
  readJobFile,
  readQueueHolder,
  reclaimStaleLockIfNeeded,
  runJobHost,
  settleJobFailed,
  startJob,
  writeJobFile,
  type GetJobOptions,
  type JobPidSeams,
  type QueueHolderInfo,
  type QueueLockHandle,
  type StartJobOptions,
  type StartJobResult,
} from "./jobs.ts";
