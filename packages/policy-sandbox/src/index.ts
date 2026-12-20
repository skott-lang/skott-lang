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
  statSync,
  writeSync,
} from "node:fs";
import { hostname as osHostname } from "node:os";
import { join } from "node:path";
import {
  AUDIT_RECORD_PROVISIONAL,
  AuditRecordSchema,
  SCHEMA_VERSION,
  type Actor,
  type AuditRecord,
  type AuditTier,
} from "@skott-lang/protocol";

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
