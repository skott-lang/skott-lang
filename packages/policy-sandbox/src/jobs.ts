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
  /** Test seam: host executable for the detached spawn (default process.execPath). */
  hostBinary?: string;
  /** Test seam: host script path overriding the bundled jobs-host entry. */
  hostScript?: string;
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
  if (
    typeof jobId !== "string" ||
    jobId.length === 0 ||
    jobId.length > 128 ||
    !JOB_ID_RE.test(jobId) ||
    jobId.includes("..")
  ) {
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
  if (opts.projectRoot !== undefined && opts.projectRoot.length > 0)
    return join(opts.projectRoot, ".skott", "jobs");
  throw new RangeError("job store: jobsRoot or projectRoot is required");
}

function resolveQueueDir(opts: {
  jobsRoot?: string;
  projectRoot?: string;
  queueDir?: string;
}): string {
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
    // The log exists but is unreadable: corrupt, never silently empty
    // (an empty delta would misread a broken job as healthy).
    console.error(`[jobs.readJobEntries ${jobDir}] log read failed`, error);
    throw new RangeError(`job log is unreadable in ${jobDir}`);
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
  const rest = statText
    .slice(close + 2)
    .split(" ")
    .filter((s) => s.length > 0);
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
  if (
    opts.severity !== undefined &&
    !["info", "error", "warning", "note"].includes(opts.severity)
  ) {
    throw new RangeError(
      `get_job: severity must be info|error|warning|note, got ${JSON.stringify(opts.severity)}`,
    );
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
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; // genuinely missing: job not finished
    console.error(`[jobs.readResultFile ${jobDir}] result.json read failed`, error);
    throw new RangeError(`result.json is unreadable in ${jobDir}`);
  }
  // Present but corrupt: fail closed. Returning null here would make a
  // broken terminal job read as running/lost-forever instead of erroring.
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    console.error(`[jobs.readResultFile ${jobDir}] result.json parse failed`, error);
    throw new RangeError(`result.json is corrupt in ${jobDir}`);
  }
  const v = JobResultSchema.safeParse(parsed);
  if (!v.success) {
    console.error(`[jobs.readResultFile ${jobDir}] result.json schema failed`, v.error);
    throw new RangeError(`result.json does not match the schema in ${jobDir}`);
  }
  return v.data;
}

/**
 * Derive the effective state (AC3): a result file wins
 * (succeeded/failed by exit); otherwise a queued/running job whose
 * recorded pid is gone (or reused) is `lost`.
 */
export function deriveJobState(
  job: Job,
  result: JobResult | null,
  seams: Required<JobPidSeams>,
): { state: JobState; result: JobResult | undefined } {
  if (result !== null) {
    return { state: result.exit === 0 ? "succeeded" : "failed", result };
  }
  if (job.state === "queued" || job.state === "running") {
    // startJob persists the host pid before returning, so a queued/
    // running job with no pid has no live host that can prove itself:
    // fail closed to lost rather than queued-forever.
    if (job.pid === undefined) return { state: "lost", result: job.result };
    if (isHolderStale({ pid: job.pid, pidStartedAt: job.pidStartedAt ?? null }, seams)) {
      return { state: "lost", result: job.result };
    }
  }
  return { state: job.state, result: job.result };
}

/**
 * Settle a job into failed/exit-3 without a sandboxed run (spawn
 * failure, unreadable spec, queue-lock failure, dead host). Result
 * file first, then terminal job.json (AC3 authority order). Idempotent:
 * a job that already has a result or a terminal state is left alone.
 * Returns true when this call settled the job.
 */
export function settleJobFailed(jobDir: string, errorCode: string, message: string): boolean {
  const job = readJobFile(jobDir);
  if (existsSync(join(jobDir, "result.json"))) return false;
  if (
    job.state === "succeeded" ||
    job.state === "failed" ||
    job.state === "cancelled" ||
    job.state === "lost"
  )
    return false;
  let lastSeq = job.progress.seq;
  try {
    for (const e of readJobEntries(jobDir)) lastSeq = Math.max(lastSeq, e.seq);
  } catch (error) {
    console.error(
      `[jobs.settleJobFailed ${jobDir}] log re-read failed; using job progress seq`,
      error,
    );
  }
  const entry: JobProgressEntry = {
    seq: lastSeq + 1,
    ts: new Date().toISOString(),
    phase: "failed",
    lastLine: message.slice(0, 2000),
    severity: "error",
  };
  appendJobEntry(jobDir, entry);
  const result: JobResult = { exit: 3, diagnostics: [], artifacts: [] };
  writeJsonAtomic(join(jobDir, "result.json"), result);
  writeJobFile(jobDir, {
    ...job,
    state: "failed",
    endedAt: new Date().toISOString(),
    progress: { seq: entry.seq, phase: "failed", lastLine: entry.lastLine },
    result,
    error: { code: errorCode, message, retryable: false },
  });
  return true;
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
  const lastSeq =
    entries.length > 0 ? (entries[entries.length - 1]?.seq ?? 0) : (opts.sinceSeq ?? 0);
  const hasMore = all.some(
    (e) => e.seq > lastSeq && (opts.severity === undefined || e.severity === opts.severity),
  );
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
  /** Start-time ticks of flockPid when recorded; verifies pid reuse before any group-kill. */
  flockPidStartedAt?: string | null;
}

export function readQueueHolder(lockPath: string): QueueHolderInfo | null {
  try {
    const v = JSON.parse(readFileSync(lockPath, "utf8")) as Partial<QueueHolderInfo>;
    if (typeof v.pid === "number" && typeof v.flockPid === "number") {
      return {
        pid: v.pid,
        pidStartedAt: typeof v.pidStartedAt === "string" ? v.pidStartedAt : null,
        flockPid: v.flockPid,
        flockPidStartedAt: typeof v.flockPidStartedAt === "string" ? v.flockPidStartedAt : null,
      };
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
export function reclaimStaleLockIfNeeded(
  lockPath: string,
  seams: JobPidSeams & { kill?: (pid: number, signal: NodeJS.Signals) => void } = {},
): boolean {
  const holder = readQueueHolder(lockPath);
  if (holder === null) return false;
  const full: Required<JobPidSeams> = {
    pidAlive: seams.pidAlive ?? defaultPidAlive,
    pidStartedAt: seams.pidStartedAt ?? defaultPidStartedAt,
  };
  if (!isHolderStale(holder, full)) return false;
  const kill =
    seams.kill ??
    ((pid: number, signal: NodeJS.Signals) => {
      process.kill(pid, signal);
    });
  // Pid-reuse guard for the flock holder itself: when its start time was
  // recorded, the group-kill is allowed only if the live flockPid still
  // has that start time. A recycled pid leads an unrelated group — and
  // the real flock holder is already dead, so the kernel lock is free
  // and the waiter's next flock -n succeeds without any kill.
  const flockPidStartedAt = holder.flockPidStartedAt ?? null;
  if (flockPidStartedAt !== null && full.pidStartedAt(holder.flockPid) !== flockPidStartedAt) {
    console.error(
      `[jobs.reclaimStaleLock ${lockPath}] flockPid ${holder.flockPid} start-time mismatch (pid reused); skipping group-kill`,
    );
    return true;
  }
  if (full.pidAlive(holder.flockPid) && holder.flockPid !== process.pid) {
    try {
      // The holder leads its own process group (spawned detached), so
      // signalling the group also drops any flock child inheriting the
      // lock fd. Never signal our own group.
      kill(-holder.flockPid, "SIGKILL");
    } catch (error) {
      console.error(
        `[jobs.reclaimStaleLock ${lockPath}] group-kill of stale flock holder ${holder.flockPid} failed; trying pid`,
        error,
      );
      try {
        kill(holder.flockPid, "SIGKILL");
      } catch (e2) {
        console.error(
          `[jobs.reclaimStaleLock ${lockPath}] pid-kill of stale flock holder failed`,
          e2,
        );
      }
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

const LOCK_READY_MARKER = "__SKOTT_LOCK_READY__";

type FlockAttempt =
  { status: "acquired"; holder: ChildProcess } | { status: "refused"; code: number | null };

/**
 * One flock attempt with a kernel readiness handshake: flock prints the
 * ready marker (via the locked command's stdout) ONLY after the kernel
 * grants the lock, so acquisition is proven by the marker, never by a
 * grace-window sleep. A spawn error (e.g. flock ENOENT) is sticky — it
 * settles the attempt as a spawn failure and is never overwritten by
 * the following close event (-2). Refusal settles on close without the
 * marker, however slow flock is to answer.
 */
function attemptFlockOnce(lockPath: string, flockBinary: string): Promise<FlockAttempt> {
  return new Promise((resolve, reject) => {
    const holder = spawn(
      flockBinary,
      ["-n", lockPath, "sh", "-c", `printf '${LOCK_READY_MARKER}\\n'; exec sleep 86400`],
      { shell: false, stdio: ["ignore", "pipe", "ignore"], detached: true },
    );
    let settled = false;
    holder.on("error", (error) => {
      console.error(
        "[jobs.acquireQueueLock] flock spawn failed (is util-linux flock on PATH?)",
        error,
      );
      if (settled) return;
      settled = true;
      reject(
        new Error(
          `flock binary unavailable (${flockBinary}): the per-host job queue needs util-linux \`flock\` on PATH (fail closed)`,
        ),
      );
    });
    holder.stdout?.on("data", (chunk: Buffer) => {
      if (settled) return;
      if (chunk.toString("utf8").includes(LOCK_READY_MARKER)) {
        settled = true;
        holder.stdout?.pause();
        resolve({ status: "acquired", holder });
      }
    });
    holder.on("close", (code) => {
      if (settled) return;
      settled = true;
      resolve({ status: "refused", code });
    });
  });
}

/**
 * Block until the queue lock is held by this process (N=1, AC4).
 * Polls `flock -n` with the kernel readiness handshake; on contention,
 * reclaims a stale holder first. A flock spawn error throws (fail
 * closed) instead of looping. The returned handle's holder child
 * keeps the kernel flock for the job's life; release() kills it (and
 * the lock drops immediately).
 */
export async function acquireQueueLock(
  queueDir: string,
  opts: { pollMs?: number; seams?: JobPidSeams; flockBinary?: string } = {},
): Promise<QueueLockHandle> {
  mkdirSync(queueDir, { recursive: true });
  const lockPath = queueLockPathFor(queueDir);
  // Ensure the lock file exists so holder records have a stable inode.
  if (!existsSync(lockPath)) writeFileSync(lockPath, "", "utf8");
  const pollMs = opts.pollMs ?? 200;
  const flockBinary = opts.flockBinary ?? "flock";
  for (;;) {
    const attempt = await attemptFlockOnce(lockPath, flockBinary);
    if (attempt.status === "acquired") {
      const holder = attempt.holder;
      if (holder.pid === undefined) {
        throw new Error("flock holder spawned without a pid (fail closed)");
      }
      const flockPid = holder.pid;
      const info: QueueHolderInfo = {
        pid: process.pid,
        pidStartedAt: defaultPidStartedAt(process.pid),
        flockPid,
        flockPidStartedAt: defaultPidStartedAt(flockPid),
      };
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
          try {
            process.kill(-flockPid, "SIGKILL");
          } catch (error) {
            console.error(
              "[jobs.acquireQueueLock] holder group-kill failed; trying child kill",
              error,
            );
            try {
              holder.kill("SIGKILL");
            } catch (e2) {
              console.error("[jobs.acquireQueueLock] holder kill failed", e2);
            }
          }
        },
      };
    }
    // Lock busy (kernel refused, however slow): reclaim if the recorded
    // holder is gone/reused, then poll again.
    reclaimStaleLockIfNeeded(lockPath, opts.seams ?? {});
    await sleepMs(pollMs);
  }
}

function kindForCommand(command: string): JobKind {
  if (
    command === "check" ||
    command === "build" ||
    command === "bake" ||
    command === "bench" ||
    command === "setup"
  )
    return command;
  return "check";
}

/** Per-stream cap on output lines materialised as progress entries. */
export const MAX_OUTPUT_LINES_PER_STREAM = 500;

/**
 * Split a captured stream into the kept lines (first cap non-empty
 * lines) plus the dropped count. When anything is dropped the caller
 * MUST append a truncation-marker entry so the seq stream shows the
 * gap instead of silently discarding lines.
 */
export function capOutputLines(
  text: string,
  cap: number = MAX_OUTPUT_LINES_PER_STREAM,
): { kept: string[]; dropped: number } {
  const nonEmpty = text.split("\n").filter((line) => line.length > 0);
  return { kept: nonEmpty.slice(0, cap), dropped: Math.max(0, nonEmpty.length - cap) };
}

let hostSeq = 0;
function nextEntry(
  job: Job,
  phase: string,
  lastLine: string,
  severity: JobProgressEntry["severity"],
  pct?: number,
): JobProgressEntry {
  // Monotonic per job: seq is always last-allocated + 1 (job.progress
  // is only refreshed at phase changes, not per output entry).
  hostSeq = Math.max(hostSeq, job.progress.seq) + 1;
  return {
    seq: hostSeq,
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
  let job = readJobFile(jobDir);
  hostSeq = job.progress.seq;
  const specPath = join(jobDir, "spec.json");
  let spec: RunSpec;
  try {
    spec = JSON.parse(readFileSync(specPath, "utf8")) as RunSpec;
  } catch (error) {
    console.error(`[jobs.runJobHost ${jobDir}] spec.json read failed; failing job closed`, error);
    settleJobFailed(jobDir, "JOB_SPEC_UNREADABLE", "serialized job spec could not be read");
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
    settleJobFailed(jobDir, "QUEUE_LOCK_FAILED", "flock queue lock could not be acquired");
    return 3;
  }
  try {
    // startedAt is stamped AFTER the queue lock is held (AC4): a queued
    // job's startedAt must be >= the previous job's endedAt.
    const startedAt = new Date().toISOString();
    entry = nextEntry(job, "running", `${spec.command} started`, "info", 0);
    appendJobEntry(jobDir, entry);
    job = {
      ...job,
      state: "running",
      startedAt,
      progress: { seq: entry.seq, phase: "running", pct: 0, lastLine: entry.lastLine },
    };
    writeJobFile(jobDir, job);
    let exit: JobExitCode;
    let errorObj: ErrorObject | undefined;
    try {
      const ran = await runSandboxed(spec);
      exit = normalizeJobExit(ran.exitCode);
      const severity: JobProgressEntry["severity"] = exit === 0 ? "info" : "error";
      for (const [streamLabel, text] of [
        ["stdout", ran.stdout],
        ["stderr", ran.stderr],
      ] as const) {
        const { kept, dropped } = capOutputLines(text);
        for (const line of kept) {
          const e = nextEntry(job, "output", line, severity);
          appendJobEntry(jobDir, e);
          entry = e;
        }
        if (dropped > 0) {
          const e = nextEntry(
            job,
            "output-truncated",
            `output truncated: ${dropped} ${streamLabel} line(s) beyond ${MAX_OUTPUT_LINES_PER_STREAM} dropped`,
            "warning",
          );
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
        errorObj = {
          code: "JOB_RUN_FAILED",
          message: "sandboxed run failed unexpectedly",
          retryable: true,
        };
      }
      const e = nextEntry(job, "failed", errorObj.message, "error");
      appendJobEntry(jobDir, e);
      entry = e;
    }
    const result: JobResult = { exit, diagnostics: [], artifacts: [] };
    // Result file FIRST (AC3 authority), then the terminal snapshot.
    writeJsonAtomic(join(jobDir, "result.json"), result);
    const finalEntry = nextEntry(
      job,
      exit === 0 ? "succeeded" : "failed",
      `exit ${exit}`,
      exit === 0 ? "info" : "error",
      100,
    );
    appendJobEntry(jobDir, finalEntry);
    const endedAt = new Date().toISOString();
    writeJobFile(jobDir, {
      ...job,
      state: exit === 0 ? "succeeded" : "failed",
      endedAt,
      progress: {
        seq: finalEntry.seq,
        phase: exit === 0 ? "succeeded" : "failed",
        pct: 100,
        lastLine: finalEntry.lastLine,
      },
      result,
      ...(errorObj !== undefined ? { error: errorObj } : {}),
    });
    return exit;
  } finally {
    lock.release();
  }
}

function hostScriptPath(): string {
  // E02-S10: in the single-file CJS bundle (the SEA input) esbuild
  // empties `import.meta`, and the bundle ships no sibling
  // `jobs-host` script at all. Fail closed with a named error
  // instead of crashing on `new URL(undefined)`; detached jobs stay
  // a workspace-dist feature (`skott mcp` decides availability).
  const metaUrl = (import.meta as { url?: unknown }).url;
  const candidates: string[] = [];
  if (typeof metaUrl === "string" && metaUrl.length > 0) {
    const here = dirname(new URL(metaUrl).pathname);
    candidates.push(join(here, "jobs-host.ts"), join(here, "jobs-host.js"));
  }
  const entry = process.argv[1];
  if (entry !== undefined) {
    const here = dirname(entry);
    candidates.push(join(here, "jobs-host.ts"), join(here, "jobs-host.js"));
  }
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  throw new Error(
    "detached job host script (jobs-host.js) not found next to this executable; " +
      "single-file bundles and the Node SEA do not ship the detached job host — " +
      "run the job through the workspace build instead",
  );
}

/**
 * Start a job detached (AC1): writes job.json/spec.json/entry seq 1
 * queued, spawns the host detached (Node detached:true calls
 * setsid() in the child pre-exec; pid-stable) and unref()s
 * it, records the host pid, and returns {jobId} immediately — the
 * caller never waits for the inner run unless it polls getJob.
 */
export function startJob(opts: StartJobOptions): StartJobResult {
  const spec = opts.spec;
  if (
    spec === null ||
    typeof spec !== "object" ||
    typeof spec.command !== "string" ||
    !Array.isArray(spec.argv) ||
    spec.argv.length === 0
  ) {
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
  const first: JobProgressEntry = {
    seq: 1,
    ts: createdAt,
    phase: "queued",
    lastLine: "job created; host starting",
    severity: "info",
  };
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
  // detached:true makes libuv call setsid() in the child before exec,
  // so the spawned pid IS the host pid (spawned through the setsid(1)
  // binary it would fork first when already a group leader, and the
  // recorded pid would be the short-lived forker — a false `lost`).
  const host = spawn(
    opts.hostBinary ?? process.execPath,
    [opts.hostScript ?? hostScriptPath(), jobDir, queueDir],
    {
      detached: true,
      shell: false,
      stdio: "ignore",
      cwd: spec.cwd ?? spec.projectRoot,
    },
  );
  const settleSpawnError = (error: unknown): void => {
    console.error(`[jobs.startJob ${jobId}] host spawn failed`, error);
    try {
      settleJobFailed(jobDir, "HOST_SPAWN_FAILED", "detached job host could not be spawned");
    } catch (settleError) {
      console.error(`[jobs.startJob ${jobId}] settling spawn-failed job failed`, settleError);
    }
  };
  host.on("error", settleSpawnError);
  host.unref();
  if (host.pid === undefined) {
    // Synchronous spawn failure (e.g. host binary ENOENT): settle the job to
    // failed/exit-3 BEFORE throwing — never leave a queued-forever job.
    settleSpawnError(new Error("host spawn returned no pid"));
    throw new Error(
      `startJob: detached host for ${jobId} did not spawn (pid missing, job settled failed/exit 3)`,
    );
  }
  // Persist the host pid NOW: a dead-at-birth host then reads `lost`
  // (pid gone) instead of queued-forever. The host re-records same pid.
  const hostStartedAt = defaultPidStartedAt(host.pid);
  writeJobFile(jobDir, {
    ...job,
    pid: host.pid,
    ...(hostStartedAt !== null ? { pidStartedAt: hostStartedAt } : {}),
  });
  return { jobId, jobDir, pid: host.pid };
}
