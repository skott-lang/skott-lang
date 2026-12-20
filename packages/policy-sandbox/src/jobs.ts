import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  JobProgressEntrySchema,
  JobSchema,
  JobResultSchema,
  SCHEMA_VERSION,
  type ErrorObject,
  type Job,
  type JobExitCode,
  type JobKind,
  type JobProgressEntry,
  type JobResult,
  type JobState,
  type JobView,
} from "@skott-lang/protocol";
import { runSandboxed, SandboxRefusal, type GateSeams, type RunSpec } from "./index.ts";

/**
 * Detached job runner (E03-S04, R20). A job is started detached
 * (`setsid`, unref'd) so it survives the parent/CLI exit; the host
 * process re-reads its spec from disk, takes the per-host flock queue
 * (N=1), and runs the inner command ONLY through `runSandboxed`
 * (check-deps child_process rule: this package is a legal spawner).
 *
 * On-disk layout (architecture-base Job model store):
 *   <jobsRoot>/<id>/job.json     stored Job snapshot (atomic tmp+rename)
 *   <jobsRoot>/<id>/log.ndjson   append-only progress entries (seq)
 *   <jobsRoot>/<id>/result.json  result file {exit,diagnostics,artifacts}
 *   <jobsRoot>/<id>/spec.json    serialized RunSpec for the detached host
 *   <queueDir>/queue.lock        flock file; content = holder JSON
 *                                {pid, pidStartedAt, flockPid} (AC4)
 * Locally jobsRoot = <project>/.skott/jobs and queueDir = <project>/.skott;
 * remotely queueDir = <remote.dir> so the lock is <remote.dir>/queue.lock.
 */

/** Seams for pid liveness/start-time so unit tests never depend on real pids. */
export interface JobPidSeams {
  pidAlive?: (pid: number) => boolean;
  /** /proc/<pid>/stat start-time ticks as a string, or null when unreadable. */
  pidStartedAt?: (pid: number) => string | null;
}

export interface StartJobOptions {
  /** Inner command spec; spawned only via runSandboxed inside the host. */
  spec: RunSpec;
  kind?: JobKind;
  host?: string;
  /** Directory holding one subdir per job. Default <projectRoot>/.skott/jobs. */
  jobsRoot?: string;
  /** Directory holding queue.lock. Default dirname(jobsRoot). */
  queueDir?: string;
  /** Explicit job id (ulid). Generated when omitted. */
  jobId?: string;
  gateSeams?: GateSeams;
}

export interface StartJobResult {
  jobId: string;
  jobDir: string;
  pid: number;
}

export interface GetJobOptions extends JobPidSeams {
  /** Directory holding one subdir per job (same defaulting as start). */
  jobsRoot?: string;
  projectRoot?: string;
  sinceSeq?: number;
  severity?: JobProgressEntry["severity"];
  limit?: number;
}

/** Default cap for one get_job delta when no limit is given. */
export const DEFAULT_GET_JOB_LIMIT = 500;
/** Hard cap: a limit above this is clamped, never honoured unbounded. */
export const MAX_GET_JOB_LIMIT = 1000;

/** Crockford-base32 ulid-shaped id (timestamp + random), no dependency. */
const ULID_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function newJobId(now: number = Date.now()): string {
  let t = now;
  const time: string[] = new Array(10);
  for (let i = 9; i >= 0; i--) {
    time[i] = ULID_ALPHABET[t % 32] ?? "0";
    t = Math.floor(t / 32);
  }
  const rand = randomBytes(10);
  let r = "";
  for (let i = 0; i < 16; i++) {
    const byte = rand[Math.floor(i / 2)] ?? 0;
    const nibble = i % 2 === 0 ? byte >> 4 : byte & 0x0f;
    r += ULID_ALPHABET[nibble] ?? "0";
  }
  return `${time.join("")}${r}`;
}

const JOB_ID_RE = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;
export function assertSafeJobId(jobId: string): void {
  // jobId names an on-disk directory: no separators, no dot segments.
  if (typeof jobId !== "string" || jobId.length === 0 || jobId.length > 128 || !JOB_ID_RE.test(jobId) || jobId.includes("..")) {
    throw new RangeError(`jobId ${JSON.stringify(jobId)} is not a safe job directory name`);
  }
}

export function jobDirFor(jobsRoot: string, jobId: string): string {
  assertSafeJobId(jobId);
  return join(jobsRoot, jobId);
}

export function queueLockPathFor(queueDir: string): string {
  return join(queueDir, "queue.lock");
}

function resolveJobsRoot(opts: { jobsRoot?: string; projectRoot?: string }): string {
  if (opts.jobsRoot !== undefined && opts.jobsRoot.length > 0) return opts.jobsRoot;
  if (opts.projectRoot !== undefined && opts.projectRoot.length > 0) return join(opts.projectRoot, ".skott", "jobs");
  throw new RangeError("job store: jobsRoot or projectRoot is required");
}

function resolveQueueDir(opts: { jobsRoot?: string; projectRoot?: string; queueDir?: string }): string {
  if (opts.queueDir !== undefined && opts.queueDir.length > 0) return opts.queueDir;
  return dirname(resolveJobsRoot(opts));
}

/** Atomic JSON write: tmp sibling + rename (same directory/filesystem). */
export function writeJsonAtomic(path: string, value: unknown): void {
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, `${JSON.stringify(value)}\n`, "utf8");
  renameSync(tmp, path);
}

export function readJobFile(jobDir: string): Job {
  let text: string;
  try {
    text = readFileSync(join(jobDir, "job.json"), "utf8");
  } catch (error) {
    console.error(`[jobs.readJobFile ${jobDir}] job.json read failed`, error);
    throw new RangeError(`job not found: ${jobDir}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    console.error(`[jobs.readJobFile ${jobDir}] job.json parse failed`, error);
    throw new RangeError(`job.json is corrupt in ${jobDir}`);
  }
  const v = JobSchema.safeParse(parsed);
  if (!v.success) {
    console.error(`[jobs.readJobFile ${jobDir}] job.json schema failed`, v.error);
    throw new RangeError(`job.json does not match the Job schema in ${jobDir}`);
  }
  return v.data;
}

export function writeJobFile(jobDir: string, job: Job): void {
  writeJsonAtomic(join(jobDir, "job.json"), JobSchema.parse(job));
}

/** Append one progress entry; caller owns seq allocation (host is sole writer). */
export function appendJobEntry(jobDir: string, entry: JobProgressEntry): void {
  appendFileSync(join(jobDir, "log.ndjson"), `${JSON.stringify(entry)}\n`, "utf8");
}

export function readJobEntries(jobDir: string): JobProgressEntry[] {
  const path = join(jobDir, "log.ndjson");
  if (!existsSync(path)) return [];
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    console.error(`[jobs.readJobEntries ${jobDir}] log read failed`, error);
    return [];
  }
  const out: JobProgressEntry[] = [];
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue;
    try {
      const parsed = JSON.parse(line) as unknown;
      const v = JobProgressEntrySchema.safeParse(parsed);
      if (v.success) out.push(v.data);
      else console.error(`[jobs.readJobEntries ${jobDir}] malformed entry skipped`, v.error);
    } catch (error) {
      console.error(`[jobs.readJobEntries ${jobDir}] unparsable entry skipped`, error);
    }
  }
  return out;
}

/** Parse field 22 (starttime) from /proc/<pid>/stat text; comm may contain spaces/parens. */
export function parseProcStartTime(statText: string): string | null {
  const close = statText.lastIndexOf(")");
  if (close < 0) return null;
  const rest = statText.slice(close + 2).split(" ").filter((s) => s.length > 0);
  // rest[0] is field 3 (state); starttime is field 22 -> index 19.
  return rest[19] ?? null;
}

export function defaultPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EPERM") return true; // exists, owned by someone else
    return false; // ESRCH or anything else: not alive for our purposes
  }
}

export function defaultPidStartedAt(pid: number): string | null {
  try {
    return parseProcStartTime(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch (error) {
    console.error(`[jobs.pidStartedAt ${pid}] /proc read failed`, error);
    return null;
  }
}

/** True when the recorded holder is gone or its pid was reused (start-time differs). */
export function isHolderStale(
  holder: { pid: number; pidStartedAt?: string | null },
  seams: Required<JobPidSeams>,
): boolean {
  if (!seams.pidAlive(holder.pid)) return true;
  if (holder.pidStartedAt !== undefined && holder.pidStartedAt !== null) {
    const now = seams.pidStartedAt(holder.pid);
    if (now !== null && now !== holder.pidStartedAt) return true;
  }
  return false;
}

/**
 * Map any inner exit to the CLI table {0..4} (AC5): 0-4 pass through,
 * other non-zero codes are a failed check/proof (1), a signal death
 * (null code) is an environment failure (3).
 */
export function normalizeJobExit(code: number | null): JobExitCode {
  if (code === null) return 3;
  if (code === 0 || code === 1 || code === 2 || code === 3 || code === 4) return code;
  return 1;
}

/** Pure delta filter (AC2): seq > sinceSeq, optional severity, then limit. */
export function filterJobEntries(
  entries: readonly JobProgressEntry[],
  opts: { sinceSeq?: number; severity?: JobProgressEntry["severity"]; limit?: number } = {},
): JobProgressEntry[] {
  const sinceSeq = opts.sinceSeq ?? 0;
  if (!Number.isInteger(sinceSeq) || sinceSeq < 0) {
    throw new RangeError(`get_job: sinceSeq must be an integer >= 0, got ${String(opts.sinceSeq)}`);
  }
  if (opts.severity !== undefined && !["info", "error", "warning", "note"].includes(opts.severity)) {
    throw new RangeError(`get_job: severity must be info|error|warning|note, got ${JSON.stringify(opts.severity)}`);
  }
  let limit = opts.limit ?? DEFAULT_GET_JOB_LIMIT;
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new RangeError(`get_job: limit must be a positive integer, got ${String(opts.limit)}`);
  }
  limit = Math.min(limit, MAX_GET_JOB_LIMIT);
  const out: JobProgressEntry[] = [];
  for (const e of entries) {
    if (e.seq <= sinceSeq) continue;
    if (opts.severity !== undefined && e.severity !== opts.severity) continue;
    out.push(e);
    if (out.length >= limit) break;
  }
  return out;
}

function readResultFile(jobDir: string): JobResult | null {
  const path = join(jobDir, "result.json");
  if (!existsSync(path)) return null;
  try {
    const v = JobResultSchema.safeParse(JSON.parse(readFileSync(path, "utf8")) as unknown);
    if (!v.success) {
      console.error(`[jobs.readResultFile ${jobDir}] result.json schema failed`, v.error);
      return null;
    }
    return v.data;
  } catch (error) {
    console.error(`[jobs.readResultFile ${jobDir}] result.json read failed`, error);
    return null;
  }
}

/**
 * Derive the effective state (AC3): a result file wins
 * (succeeded/failed by exit); otherwise a queued/running job whose
 * recorded pid is gone (or reused) is `lost`.
 */
export function deriveJobState(job: Job, result: JobResult | null, seams: Required<JobPidSeams>): { state: JobState; result: JobResult | undefined } {
  if (result !== null) {
    return { state: result.exit === 0 ? "succeeded" : "failed", result };
  }
  if ((job.state === "queued" || job.state === "running") && job.pid !== undefined) {
    if (isHolderStale({ pid: job.pid, pidStartedAt: job.pidStartedAt ?? null }, seams)) {
      return { state: "lost", result: job.result };
    }
  }
  return { state: job.state, result: job.result };
}

/** Read tier: `get_job(jobId, sinceSeq, severity, limit)` (AC2/AC3). */
export function getJob(jobId: string, opts: GetJobOptions = {}): JobView {
  assertSafeJobId(jobId);
  const jobsRoot = resolveJobsRoot(opts);
  const jobDir = jobDirFor(jobsRoot, jobId);
  const stored = readJobFile(jobDir);
  // Validate the delta params before any derivation (fail fast, exit-2 class).
  const all = readJobEntries(jobDir);
  const entries = filterJobEntries(all, opts);
  const seams: Required<JobPidSeams> = {
    pidAlive: opts.pidAlive ?? defaultPidAlive,
    pidStartedAt: opts.pidStartedAt ?? defaultPidStartedAt,
  };
  const result = readResultFile(jobDir);
  const derived = deriveJobState(stored, result, seams);
  const lastSeq = entries.length > 0 ? entries[entries.length - 1]?.seq ?? 0 : (opts.sinceSeq ?? 0);
  const hasMore = all.some((e) => e.seq > lastSeq && (opts.severity === undefined || e.severity === opts.severity));
  const view: JobView = {
    ...stored,
    state: derived.state,
    ...(derived.result !== undefined ? { result: derived.result } : {}),
    entries,
    nextSinceSeq: entries.length > 0 ? lastSeq : (opts.sinceSeq ?? 0),
    hasMore,
  };
  return view;
}

// ---------------------------------------------------------------------------
// Queue lock (AC4): flock binary holds <queueDir>/queue.lock for the
// job's life via a `flock -n <lock> sleep` holder child. The lock file
// itself records {pid, pidStartedAt, flockPid} of the holder host.
// Stale reclaim: when flock -n refuses and the recorded holder pid is
// gone or its start time differs (pid reuse), the orphaned holder
// flockPid is killed, releasing the kernel lock for the waiter.
// ---------------------------------------------------------------------------

export interface QueueHolderInfo {
  pid: number;
  pidStartedAt: string | null;
  flockPid: number;
}

export function readQueueHolder(lockPath: string): QueueHolderInfo | null {
  try {
    const v = JSON.parse(readFileSync(lockPath, "utf8")) as Partial<QueueHolderInfo>;
    if (typeof v.pid === "number" && typeof v.flockPid === "number") {
      return { pid: v.pid, pidStartedAt: typeof v.pidStartedAt === "string" ? v.pidStartedAt : null, flockPid: v.flockPid };
    }
  } catch (error) {
    console.error(`[jobs.readQueueHolder ${lockPath}] read failed`, error);
  }
  return null;
}

/**
 * Reclaim a stale lock: if the recorded holder is stale, kill its
 * orphaned flock holder (if still alive) so the kernel lock drops.
 * Returns true when reclaim was needed (holder stale), false when the
 * recorded holder is live — or when no usable holder record exists
 * (then flock -n itself decides on the next attempt).
 */
export function reclaimStaleLockIfNeeded(lockPath: string, seams: JobPidSeams & { kill?: (pid: number, signal: NodeJS.Signals) => void } = {}): boolean {
  const holder = readQueueHolder(lockPath);
  if (holder === null) return false;
  const full: Required<JobPidSeams> = {
    pidAlive: seams.pidAlive ?? defaultPidAlive,
    pidStartedAt: seams.pidStartedAt ?? defaultPidStartedAt,
  };
  if (!isHolderStale(holder, full)) return false;
  const kill = seams.kill ?? ((pid: number, signal: NodeJS.Signals) => { process.kill(pid, signal); });
  if (full.pidAlive(holder.flockPid) && holder.flockPid !== process.pid) {
    try {
      // The holder leads its own process group (spawned detached), so
      // signalling the group also drops any flock child inheriting the
      // lock fd. Never signal our own group.
      kill(-holder.flockPid, "SIGKILL");
    } catch (error) {
      console.error(`[jobs.reclaimStaleLock ${lockPath}] group-kill of stale flock holder ${holder.flockPid} failed; trying pid`, error);
      try { kill(holder.flockPid, "SIGKILL"); } catch (e2) { console.error(`[jobs.reclaimStaleLock ${lockPath}] pid-kill of stale flock holder failed`, e2); }
    }
  }
  return true;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export interface QueueLockHandle {
  lockPath: string;
  holder: ChildProcess;
  release: () => void;
}

/**
 * Block until the queue lock is held by this process (N=1, AC4).
 * Polls `flock -n`; on contention, reclaims a stale holder first.
 * The returned handle's holder child keeps the kernel flock for the
 * job's life; release() kills it (and the lock drops immediately).
 */
export async function acquireQueueLock(queueDir: string, opts: { pollMs?: number; seams?: JobPidSeams } = {}): Promise<QueueLockHandle> {
  mkdirSync(queueDir, { recursive: true });
  const lockPath = queueLockPathFor(queueDir);
  // Ensure the lock file exists so holder records have a stable inode.
  if (!existsSync(lockPath)) writeFileSync(lockPath, "", "utf8");
  const pollMs = opts.pollMs ?? 200;
  for (;;) {
    const holder = spawn("flock", ["-n", lockPath, "sleep", "86400"], { shell: false, stdio: "ignore", detached: true });
    let exited = false;
    let exitCode: number | null = null;
    holder.on("error", (error) => {
      console.error("[jobs.acquireQueueLock] flock spawn failed (is util-linux flock on PATH?)", error);
      exited = true;
      exitCode = 127;
    });
    holder.on("close", (code) => { exited = true; exitCode = code; });
    // Grace window: a refused flock exits at once; a holder stays up.
    await sleepMs(150);
    if (!exited && holder.pid !== undefined) {
      const info: QueueHolderInfo = { pid: process.pid, pidStartedAt: defaultPidStartedAt(process.pid), flockPid: holder.pid };
      try {
        writeFileSync(lockPath, JSON.stringify(info), "utf8");
      } catch (error) {
        console.error(`[jobs.acquireQueueLock] recording holder in ${lockPath} failed`, error);
      }
      let released = false;
      return {
        lockPath,
        holder,
        release: () => {
          if (released) return;
          released = true;
          try { if (holder.pid !== undefined) process.kill(-holder.pid, "SIGKILL"); else holder.kill("SIGKILL"); } catch (error) { console.error("[jobs.acquireQueueLock] holder group-kill failed; trying child kill", error); try { holder.kill("SIGKILL"); } catch (e2) { console.error("[jobs.acquireQueueLock] holder kill failed", e2); } }
        },
      };
    }
    if (exitCode === 127) {
      throw new Error("flock binary unavailable: the per-host job queue needs util-linux `flock` on PATH (fail closed)");
    }
    // Lock busy: reclaim if the recorded holder is gone/reused, then poll.
    reclaimStaleLockIfNeeded(lockPath, opts.seams ?? {});
    await sleepMs(pollMs);
  }
}

function kindForCommand(command: string): JobKind {
  if (command === "check" || command === "build" || command === "bake" || command === "bench" || command === "setup") return command;
  return "check";
}

let hostSeq = 0;
function nextEntry(job: Job, phase: string, lastLine: string, severity: JobProgressEntry["severity"], pct?: number): JobProgressEntry {
  hostSeq += 1;
  return {
    seq: job.progress.seq + hostSeq,
    ts: new Date().toISOString(),
    phase,
    ...(pct !== undefined ? { pct } : {}),
    lastLine: lastLine.slice(0, 2000),
    severity,
  };
}

/**
 * The detached host body (jobs-host.ts entry). Sole writer of
 * log.ndjson/job.json for its job. Queue first (state stays queued),
 * then running, then the inner command through runSandboxed only.
 * Result file is written BEFORE the terminal job.json (AC3: result
 * existence is authoritative). Host process exit code is always 0 on
 * a completed job; the job's own exit lives in result.exit.
 */
export async function runJobHost(jobDir: string, queueDir: string): Promise<JobExitCode> {
  hostSeq = 0;
  let job = readJobFile(jobDir);
  const specPath = join(jobDir, "spec.json");
  let spec: RunSpec;
  try {
    spec = JSON.parse(readFileSync(specPath, "utf8")) as RunSpec;
  } catch (error) {
    console.error(`[jobs.runJobHost ${jobDir}] spec.json read failed; failing job closed`, error);
    const entry = nextEntry(job, "failed", "job spec unreadable on disk", "error");
    appendJobEntry(jobDir, entry);
    const result: JobResult = { exit: 3, diagnostics: [], artifacts: [] };
    writeJsonAtomic(join(jobDir, "result.json"), result);
    job = { ...job, state: "failed", endedAt: new Date().toISOString(), progress: { seq: entry.seq, phase: "failed", lastLine: entry.lastLine }, result, error: { code: "JOB_SPEC_UNREADABLE", message: "serialized job spec could not be read", retryable: false } };
    writeJobFile(jobDir, job);
    return 3;
  }
  job = { ...job, pid: process.pid, pidStartedAt: defaultPidStartedAt(process.pid) ?? undefined };
  writeJobFile(jobDir, job);
  let entry = nextEntry(job, "queued", "waiting for the per-host queue lock (N=1)", "info");
  appendJobEntry(jobDir, entry);
  job = { ...job, progress: { seq: entry.seq, phase: "queued", lastLine: entry.lastLine } };
  writeJobFile(jobDir, job);
  let lock: QueueLockHandle;
  try {
    lock = await acquireQueueLock(queueDir);
  } catch (error) {
    console.error(`[jobs.runJobHost ${jobDir}] queue lock failed`, error);
    entry = nextEntry(job, "failed", "queue lock unavailable (flock missing?)", "error");
    appendJobEntry(jobDir, entry);
    const result: JobResult = { exit: 3, diagnostics: [], artifacts: [] };
    writeJsonAtomic(join(jobDir, "result.json"), result);
    writeJobFile(jobDir, { ...job, state: "failed", endedAt: new Date().toISOString(), progress: { seq: entry.seq, phase: "failed", lastLine: entry.lastLine }, result, error: { code: "QUEUE_LOCK_FAILED", message: "flock queue lock could not be acquired", retryable: false } });
    return 3;
  }
  try {
    // startedAt is stamped AFTER the queue lock is held (AC4): a queued
    // job's startedAt must be >= the previous job's endedAt.
    const startedAt = new Date().toISOString();
    entry = nextEntry(job, "running", `${spec.command} started`, "info", 0);
    appendJobEntry(jobDir, entry);
    job = { ...job, state: "running", startedAt, progress: { seq: entry.seq, phase: "running", pct: 0, lastLine: entry.lastLine } };
    writeJobFile(jobDir, job);
    let exit: JobExitCode;
    let errorObj: ErrorObject | undefined;
    try {
      const ran = await runSandboxed(spec);
      exit = normalizeJobExit(ran.exitCode);
      const severity: JobProgressEntry["severity"] = exit === 0 ? "info" : "error";
      for (const text of [ran.stdout, ran.stderr]) {
        for (const line of text.split("\n").slice(0, 500)) {
          if (line.length === 0) continue;
          const e = nextEntry(job, "output", line, severity);
          appendJobEntry(jobDir, e);
          entry = e;
        }
      }
    } catch (caught) {
      console.error(`[jobs.runJobHost ${jobDir}] sandboxed run failed`, caught);
      if (caught instanceof SandboxRefusal) {
        exit = caught.exitCode;
        errorObj = { code: "SANDBOX_REFUSAL", message: caught.message, retryable: false };
      } else {
        exit = 3;
        errorObj = { code: "JOB_RUN_FAILED", message: "sandboxed run failed unexpectedly", retryable: true };
      }
      const e = nextEntry(job, "failed", errorObj.message, "error");
      appendJobEntry(jobDir, e);
      entry = e;
    }
    const result: JobResult = { exit, diagnostics: [], artifacts: [] };
    // Result file FIRST (AC3 authority), then the terminal snapshot.
    writeJsonAtomic(join(jobDir, "result.json"), result);
    const finalEntry = nextEntry(job, exit === 0 ? "succeeded" : "failed", `exit ${exit}`, exit === 0 ? "info" : "error", 100);
    appendJobEntry(jobDir, finalEntry);
    const endedAt = new Date().toISOString();
    writeJobFile(jobDir, {
      ...job,
      state: exit === 0 ? "succeeded" : "failed",
      endedAt,
      progress: { seq: finalEntry.seq, phase: exit === 0 ? "succeeded" : "failed", pct: 100, lastLine: finalEntry.lastLine },
      result,
      ...(errorObj !== undefined ? { error: errorObj } : {}),
    });
    return exit;
  } finally {
    lock.release();
  }
}

function hostScriptPath(): string {
  const here = dirname(new URL(import.meta.url).pathname);
  const tsPath = join(here, "jobs-host.ts");
  if (existsSync(tsPath)) return tsPath;
  return join(here, "jobs-host.js");
}

/**
 * Start a job detached (AC1): writes job.json/spec.json/entry seq 1
 * queued, spawns the host with setsid (via the `setsid` binary +
 * Node detached:true, which calls setsid in the child) and unref()s
 * it, records the host pid, and returns {jobId} immediately — the
 * caller never waits for the inner run unless it polls getJob.
 */
export function startJob(opts: StartJobOptions): StartJobResult {
  const spec = opts.spec;
  if (spec === null || typeof spec !== "object" || typeof spec.command !== "string" || !Array.isArray(spec.argv) || spec.argv.length === 0) {
    throw new RangeError("startJob: spec.command and a non-empty argv are required");
  }
  const jobsRoot = resolveJobsRoot(opts);
  const queueDir = resolveQueueDir(opts);
  const jobId = opts.jobId ?? newJobId();
  assertSafeJobId(jobId);
  const jobDir = jobDirFor(jobsRoot, jobId);
  mkdirSync(jobDir, { recursive: true });
  mkdirSync(queueDir, { recursive: true });
  const createdAt = new Date().toISOString();
  const logPath = join(jobDir, "log.ndjson");
  const first: JobProgressEntry = { seq: 1, ts: createdAt, phase: "queued", lastLine: "job created; host starting", severity: "info" };
  appendFileSync(logPath, `${JSON.stringify(first)}\n`, "utf8");
  const job: Job = {
    schemaVersion: SCHEMA_VERSION,
    id: jobId,
    kind: opts.kind ?? kindForCommand(spec.command),
    state: "queued",
    createdAt,
    host: opts.host ?? "local",
    progress: { seq: 1, phase: "queued", lastLine: first.lastLine },
    logPath,
  };
  writeJobFile(jobDir, job);
  writeJsonAtomic(join(jobDir, "spec.json"), spec);
  const host = spawn("setsid", [process.execPath, hostScriptPath(), jobDir, queueDir], {
    detached: true,
    shell: false,
    stdio: "ignore",
    cwd: spec.cwd ?? spec.projectRoot,
  });
  host.on("error", (error) => console.error(`[jobs.startJob ${jobId}] host spawn failed`, error));
  host.unref();
  if (host.pid === undefined) {
    throw new Error(`startJob: detached host for ${jobId} did not spawn (pid missing)`);
  }
  // setsid execs node in place, so the host pid stays host.pid; the
  // host itself records pid/pidStartedAt in job.json as its first act.
  return { jobId, jobDir, pid: host.pid };
}

