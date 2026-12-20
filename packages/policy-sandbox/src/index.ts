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
  readSync,
  realpathSync,
  statSync,
  writeSync,
} from "node:fs";
import { hostname as osHostname } from "node:os";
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

export interface RunSpec {
  command: string;
  argv: readonly string[];
  cwd?: string;
  projectRoot: string;
  actor: Actor;
  /** Only ever set from the argv flag `--unsafe-no-sandbox` by the cli parser. */
  unsafeNoSandbox?: boolean;
  remote?: boolean;
  writesOutsideProject?: boolean;
  env?: Record<string, string>;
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
  /** M1: no working sandbox exists; default false. */
  sandboxAvailable: () => boolean;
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
    sandboxAvailable: () => false,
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
  return createHash("sha256").update(JSON.stringify([command, ...argv]), "utf8").digest("hex");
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
    refuse(spec, seams, 4, "refusing to run the compiler as root (euid 0); use an unprivileged account");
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
    throw new SandboxRefusal(3, "audit append failed (.skott/audit.log); refusing to spawn the compiler");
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
  const payload = (candidate as Record<symbol, unknown>)[AUTHORIZATION_TOKEN] as AuthorizationTokenPayload | undefined;
  if (payload === undefined || payload.used === true || payload.specKey !== specKeyFor(spec)) return false;
  payload.used = true;
  return true;
}

const MAX_CAPTURE = 10 * 1024 * 1024;

/** The M1 branch: spawn with no shell, argv array only. */
function runUnsandboxed(spec: RunSpec): Promise<{ exitCode: number; stdout: string; stderr: string; truncated: boolean }> {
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
 * The single call site for every compiler/Bazel spawn. At M1 its only
 * branch is `runUnsandboxed`, reachable only via INTERIM-UNSAFE.
 */
export async function runSandboxed(spec: RunSpec, seams: GateSeams = defaultGateSeams(), opts: RunSandboxedOptions = {}): Promise<RunResult> {
  const audit =
    opts.authorization !== undefined && consumeAuthorization(opts.authorization, spec)
      ? opts.authorization
      : authorize(spec, seams);
  const ran = await runUnsandboxed(spec);
  return { ...ran, audit };
}

/** Read-only PATH lookup for `skott doctor` probes (no spawn). */
export function whichInPath(name: string, pathEnv: string | undefined, extraDirs: readonly string[] = []): string | null {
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
  const res = spawnSync(argv0, argv.slice(1), { shell: false, encoding: "utf8", timeout: opts.timeoutMs ?? 10_000 });
  if (res.error !== undefined) {
    console.error(`[policy-sandbox.captureReadonly ${argv0}]`, res.error);
    return { exitCode: 127, stdout: "" };
  }
  return { exitCode: res.status ?? 1, stdout: res.stdout ?? "" };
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
  "mcp",
]);
const CODE_EXECUTION_COMMANDS: ReadonlySet<string> = new Set(["check", "build", "run", "translate", "bake", "bench"]);
const ASK_FIRST_COMMANDS: ReadonlySet<string> = new Set(["setup", "config-set", "init", "remote-run"]);
const REMOTE_INNER_COMMANDS: ReadonlySet<string> = new Set(["check", "build", "run", "translate"]);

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
  if (ctx.writesOutsideProject === true || ctx.network === true || ctx.escalation === true || ctx.remoteHostChange === true) {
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
export function validate(request: PolicyRequest, seams: GateSeams = defaultGateSeams()): PolicyDecision {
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
  } else if (!args.every((a) => typeof a === "string") || !paths.every((p) => typeof p === "string")) {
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
    if (typeof payload === "string" || payload === null || typeof payload !== "object" || Array.isArray(payload)) {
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
  const data = body.endsWith("\n") || body.length === 0 ? `${body}${MODEL_DATA_TRUNCATION_MARKER}` : `${body}\n${MODEL_DATA_TRUNCATION_MARKER}`;
  return { data, truncated: true };
}
