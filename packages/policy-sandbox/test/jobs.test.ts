import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  SCHEMA_VERSION,
  type Job,
  type JobProgressEntry,
  type JobResult,
} from "@skott-lang/protocol";
import {
  acquireQueueLock,
  appendJobEntry,
  capOutputLines,
  filterJobEntries,
  getJob,
  isHolderStale,
  normalizeJobExit,
  parseProcStartTime,
  reclaimStaleLockIfNeeded,
  startJob,
  writeJobFile,
} from "../src/index.ts";

/**
 * E03-S04: get_job delta (AC2), lost/succeeded/failed reads (AC3),
 * stale-lock rule (AC4 units), exit mapping (AC5 units). Native
 * detached/queue/exit runs are gated on SKOTT_JOBS_REAL=1 + Linux
 * (run for real on r38; see docs/gates/M2-jobs.md).
 */

const FIXTURES = join(import.meta.dirname, "fixtures");
const IS_LINUX = process.platform === "linux";
const REAL = process.env.SKOTT_JOBS_REAL === "1";
const NATIVE_SKIP = !REAL
  ? "set SKOTT_JOBS_REAL=1 (Linux/r38) for real detached-job runs"
  : !IS_LINUX
    ? "real job runs are Linux-only (bwrap/flock/setsid)"
    : false;
if (REAL && NATIVE_SKIP !== false) {
  test("native job environment", () => assert.fail(`SKOTT_JOBS_REAL=1 but ${String(NATIVE_SKIP)}`));
}

interface FixtureJob {
  jobsRoot: string;
  jobId: string;
  jobDir: string;
}

function fixtureJob(
  over: Partial<Job> = {},
  entries: readonly JobProgressEntry[] = [],
  result?: JobResult,
): FixtureJob {
  const jobsRoot = mkdtempSync(join(tmpdir(), "skott-jobs-"));
  const jobId = "01TESTJOB000000000000001";
  const jobDir = join(jobsRoot, jobId);
  mkdirSync(jobDir, { recursive: true });
  const job: Job = {
    schemaVersion: SCHEMA_VERSION,
    id: jobId,
    kind: "check",
    state: "running",
    createdAt: "2026-12-20T00:00:00.000Z",
    startedAt: "2026-12-20T00:00:01.000Z",
    host: "local",
    progress: { seq: entries.length, phase: "running", lastLine: "x" },
    logPath: join(jobDir, "log.ndjson"),
    ...over,
  };
  writeJobFile(jobDir, job);
  for (const e of entries) appendJobEntry(jobDir, e);
  if (result !== undefined)
    writeFileSync(join(jobDir, "result.json"), `${JSON.stringify(result)}\n`, "utf8");
  return { jobsRoot, jobId, jobDir };
}

function entry(
  seq: number,
  severity: JobProgressEntry["severity"],
  lastLine = `line-${seq}`,
): JobProgressEntry {
  return { seq, ts: "2026-12-20T00:00:00.000Z", phase: "running", lastLine, severity };
}

const DEAD_SEAMS = { pidAlive: () => false, pidStartedAt: () => null };

// --- AC2: since / severity / limit (3 unit tests) ---------------------------

test("get_job sinceSeq: only entries with seq > sinceSeq (AC2)", () => {
  const f = fixtureJob({}, [entry(1, "info"), entry(2, "info"), entry(3, "error")]);
  const view = getJob(f.jobId, { jobsRoot: f.jobsRoot, sinceSeq: 1, ...DEAD_SEAMS });
  assert.deepEqual(
    view.entries.map((e) => e.seq),
    [2, 3],
  );
  assert.equal(view.nextSinceSeq, 3);
  assert.equal(view.hasMore, false);
  const none = getJob(f.jobId, { jobsRoot: f.jobsRoot, sinceSeq: 3, ...DEAD_SEAMS });
  assert.deepEqual(none.entries, []);
  assert.equal(none.nextSinceSeq, 3);
  // Pure filter boundary: sinceSeq 0 returns from the first entry.
  assert.deepEqual(
    filterJobEntries([entry(1, "info")], { sinceSeq: 0 }).map((e) => e.seq),
    [1],
  );
});

test("get_job severity: filters to the requested severity only (AC2)", () => {
  const f = fixtureJob({}, [
    entry(1, "info"),
    entry(2, "error"),
    entry(3, "warning"),
    entry(4, "error"),
  ]);
  const errors = getJob(f.jobId, { jobsRoot: f.jobsRoot, severity: "error", ...DEAD_SEAMS });
  assert.deepEqual(
    errors.entries.map((e) => e.seq),
    [2, 4],
  );
  const infos = getJob(f.jobId, { jobsRoot: f.jobsRoot, severity: "info", ...DEAD_SEAMS });
  assert.deepEqual(
    infos.entries.map((e) => e.seq),
    [1],
  );
  assert.throws(
    () => getJob(f.jobId, { jobsRoot: f.jobsRoot, severity: "bogus" as never }),
    RangeError,
  );
});

test("get_job limit: caps the delta and sets hasMore/nextSinceSeq (AC2)", () => {
  const f = fixtureJob({}, [
    entry(1, "info"),
    entry(2, "info"),
    entry(3, "info"),
    entry(4, "info"),
  ]);
  const first = getJob(f.jobId, { jobsRoot: f.jobsRoot, limit: 2, ...DEAD_SEAMS });
  assert.deepEqual(
    first.entries.map((e) => e.seq),
    [1, 2],
  );
  assert.equal(first.nextSinceSeq, 2);
  assert.equal(first.hasMore, true);
  const resumed = getJob(f.jobId, {
    jobsRoot: f.jobsRoot,
    sinceSeq: first.nextSinceSeq,
    limit: 2,
    ...DEAD_SEAMS,
  });
  assert.deepEqual(
    resumed.entries.map((e) => e.seq),
    [3, 4],
  );
  assert.equal(resumed.hasMore, false);
  assert.throws(() => getJob(f.jobId, { jobsRoot: f.jobsRoot, limit: 0 }), RangeError);
  assert.throws(() => getJob(f.jobId, { jobsRoot: f.jobsRoot, sinceSeq: -1 }), RangeError);
});

// --- AC3: lost / succeeded / failed reads -----------------------------------

test("get_job lost: pid gone and no result file -> lost (AC3)", () => {
  const f = fixtureJob({ pid: 424242 });
  assert.equal(getJob(f.jobId, { jobsRoot: f.jobsRoot, ...DEAD_SEAMS }).state, "lost");
});

test("get_job lost: reused pid (start-time mismatch) -> lost (AC3)", () => {
  const f = fixtureJob({ pid: 424242, pidStartedAt: "1111" });
  const view = getJob(f.jobId, {
    jobsRoot: f.jobsRoot,
    pidAlive: () => true,
    pidStartedAt: () => "2222",
  });
  assert.equal(view.state, "lost");
  const aliveSame = getJob(f.jobId, {
    jobsRoot: f.jobsRoot,
    pidAlive: () => true,
    pidStartedAt: () => "1111",
  });
  assert.equal(aliveSame.state, "running");
});

test("get_job succeeded/failed: result file wins over stored running (AC3)", () => {
  const ok = fixtureJob({}, [], { exit: 0, diagnostics: [], artifacts: [] });
  const okView = getJob(ok.jobId, { jobsRoot: ok.jobsRoot, ...DEAD_SEAMS });
  assert.equal(okView.state, "succeeded");
  assert.equal(okView.result?.exit, 0);
  const bad = fixtureJob({}, [], { exit: 1, diagnostics: [], artifacts: [] });
  const badView = getJob(bad.jobId, { jobsRoot: bad.jobsRoot, ...DEAD_SEAMS });
  assert.equal(badView.state, "failed");
  assert.equal(badView.result?.exit, 1);
  // Terminal stored state without a result file is preserved.
  const term = fixtureJob({ state: "cancelled" });
  assert.equal(getJob(term.jobId, { jobsRoot: term.jobsRoot, ...DEAD_SEAMS }).state, "cancelled");
});

test("get_job: unknown id and unsafe id are rejected, never a silent empty job", () => {
  const jobsRoot = mkdtempSync(join(tmpdir(), "skott-jobs-"));
  assert.throws(() => getJob("01NOSUCHJOB00000000000000", { jobsRoot }), RangeError);
  assert.throws(() => getJob("../escape", { jobsRoot }), RangeError);
  assert.throws(() => getJob("", { jobsRoot }), RangeError);
});

// --- AC4 units: stale holder rule -------------------------------------------

test("stale lock: dead holder or reused pid is reclaimable, live holder is not (AC4)", () => {
  const dead = { pidAlive: () => false, pidStartedAt: () => null };
  const live = { pidAlive: () => true, pidStartedAt: () => "777" };
  assert.equal(isHolderStale({ pid: 10, pidStartedAt: "777" }, dead), true);
  assert.equal(isHolderStale({ pid: 10, pidStartedAt: "777" }, live), false);
  assert.equal(
    isHolderStale(
      { pid: 10, pidStartedAt: "777" },
      { pidAlive: () => true, pidStartedAt: () => "888" },
    ),
    true,
  );
  assert.equal(isHolderStale({ pid: 10, pidStartedAt: null }, live), false);
});

test("stale lock reclaim: kills only the stale holder's flock group (AC4)", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-lock-"));
  const lockPath = join(dir, "queue.lock");
  writeFileSync(
    lockPath,
    JSON.stringify({ pid: 999999, pidStartedAt: "1", flockPid: 888888, flockPidStartedAt: "9" }),
    "utf8",
  );
  const killed: Array<[number, string]> = [];
  const reclaimedDead = reclaimStaleLockIfNeeded(lockPath, {
    pidAlive: (pid) => pid === 888888,
    pidStartedAt: (pid) => (pid === 888888 ? "9" : null),
    kill: (pid, signal) => {
      killed.push([pid, signal]);
    },
  });
  assert.equal(reclaimedDead, true);
  assert.deepEqual(killed, [[-888888, "SIGKILL"]]);
  // Live matching holder: no kill, no reclaim.
  writeFileSync(
    lockPath,
    JSON.stringify({ pid: 999999, pidStartedAt: "5", flockPid: 888888 }),
    "utf8",
  );
  const killedLive: Array<[number, string]> = [];
  const reclaimedLive = reclaimStaleLockIfNeeded(lockPath, {
    pidAlive: () => true,
    pidStartedAt: () => "5",
    kill: (pid, signal) => {
      killedLive.push([pid, signal]);
    },
  });
  assert.equal(reclaimedLive, false);
  assert.deepEqual(killedLive, []);
});

test("stale lock reclaim: recycled flockPid (start-time mismatch) is NOT group-killed (AC4)", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-lock-reuse-"));
  const lockPath = join(dir, "queue.lock");
  writeFileSync(
    lockPath,
    JSON.stringify({ pid: 999999, pidStartedAt: "1", flockPid: 888888, flockPidStartedAt: "111" }),
    "utf8",
  );
  const killed: Array<[number, string]> = [];
  const reclaimed = reclaimStaleLockIfNeeded(lockPath, {
    pidAlive: () => true,
    pidStartedAt: (pid) => (pid === 888888 ? "222" : "333"), // flockPid reused by an unrelated process
    kill: (pid, signal) => {
      killed.push([pid, signal]);
    },
  });
  assert.equal(reclaimed, true);
  assert.deepEqual(killed, [], "no kill may be issued against a recycled flockPid");
});

// --- Fail-closed reads: corrupt files, dead-at-birth, flock missing ---------

test("get_job: corrupt result.json throws instead of reading running/empty (fail closed)", () => {
  const f = fixtureJob({});
  writeFileSync(join(f.jobDir, "result.json"), "not json{{\n", "utf8");
  assert.throws(() => getJob(f.jobId, { jobsRoot: f.jobsRoot, ...DEAD_SEAMS }), RangeError);
  writeFileSync(
    join(f.jobDir, "result.json"),
    `${JSON.stringify({ exit: 9, diagnostics: [], artifacts: [] })}\n`,
    "utf8",
  );
  assert.throws(() => getJob(f.jobId, { jobsRoot: f.jobsRoot, ...DEAD_SEAMS }), RangeError);
});

test("get_job: queued/running with no recorded pid reads lost, never queued-forever", () => {
  const q = fixtureJob({ state: "queued" });
  assert.equal(getJob(q.jobId, { jobsRoot: q.jobsRoot, ...DEAD_SEAMS }).state, "lost");
  const r = fixtureJob({ state: "running" });
  assert.equal(getJob(r.jobId, { jobsRoot: r.jobsRoot, ...DEAD_SEAMS }).state, "lost");
});

test("acquireQueueLock: missing flock binary fails closed fast, never loops (AC4)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-lock-missing-"));
  const outcome = await Promise.race([
    acquireQueueLock(dir, { flockBinary: "/nonexistent/flock" }).then(
      () => "acquired",
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    ),
    new Promise<string>((resolve) => setTimeout(() => resolve("TIMED-OUT-still-looping"), 5_000)),
  ]);
  assert.match(outcome, /flock binary unavailable/);
});

test("startJob: dead-at-birth host (setsid ENOENT) settles failed/exit-3, never queued-forever", () => {
  const jobsRoot = mkdtempSync(join(tmpdir(), "skott-jobs-dead-"));
  const projectRoot = mkdtempSync(join(tmpdir(), "skott-proj-dead-"));
  const jobId = "01DEADHOST00000000000001";
  assert.throws(
    () =>
      startJob({
        spec: { command: "check", argv: ["/bin/true"], projectRoot, actor: "cli" },
        jobsRoot,
        jobId,
        hostBinary: "/nonexistent/setsid",
      }),
    /did not spawn/,
  );
  const view = getJob(jobId, { jobsRoot, ...DEAD_SEAMS });
  assert.equal(view.state, "failed");
  assert.equal(view.result?.exit, 3);
  assert.equal(view.error?.code, "HOST_SPAWN_FAILED");
  assert.ok(
    existsSync(join(jobsRoot, jobId, "result.json")),
    "result file written for spawn-failed job",
  );
});

test("jobs-host entry: unreadable spec settles the job failed/exit-3 (host never leaves it queued)", () => {
  const f = fixtureJob({ state: "queued", pid: process.pid }); // no spec.json written
  const queueDir = mkdtempSync(join(tmpdir(), "skott-host-q-"));
  const hostScript = join(dirname(FIXTURES), "..", "src", "jobs-host.ts");
  const res = spawnSync(process.execPath, [hostScript, f.jobDir, queueDir], {
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(res.status, 0, `host failed: ${res.stderr}`);
  const view = getJob(f.jobId, { jobsRoot: f.jobsRoot, ...DEAD_SEAMS });
  assert.equal(view.state, "failed");
  assert.equal(view.result?.exit, 3);
  assert.equal(view.error?.code, "JOB_SPEC_UNREADABLE");
});

test("capOutputLines: keeps first 500 non-empty lines and counts the dropped tail", () => {
  const text = Array.from({ length: 600 }, (_, i) => `line-${i}`).join("\n") + "\n\n";
  const { kept, dropped } = capOutputLines(text);
  assert.equal(kept.length, 500);
  assert.equal(kept[0], "line-0");
  assert.equal(kept[499], "line-499");
  assert.equal(dropped, 100);
  const small = capOutputLines("a\n\nb\n");
  assert.deepEqual(small.kept, ["a", "b"]);
  assert.equal(small.dropped, 0);
});

// --- AC5 units: exit mapping --------------------------------------------------

test("normalizeJobExit: CLI table 0..4 passthrough, others clamp (AC5)", () => {
  for (const code of [0, 1, 2, 3, 4] as const) assert.equal(normalizeJobExit(code), code);
  assert.equal(normalizeJobExit(5), 1);
  assert.equal(normalizeJobExit(124), 1);
  assert.equal(normalizeJobExit(137), 1);
  assert.equal(normalizeJobExit(null), 3);
});

test("parseProcStartTime: field 22 after a comm containing spaces/parens", () => {
  const fields = Array.from({ length: 20 }, (_, i) => `f${i + 3}`);
  fields[19] = "987654";
  const stat = `123 (weird (comm) name) ${fields.join(" ")}`;
  assert.equal(parseProcStartTime(stat), "987654");
  assert.equal(parseProcStartTime("garbage"), null);
});

test("startJob validation: empty argv and unsafe jobId rejected", () => {
  const jobsRoot = mkdtempSync(join(tmpdir(), "skott-jobs-"));
  const projectRoot = mkdtempSync(join(tmpdir(), "skott-proj-"));
  assert.throws(
    () => startJob({ spec: { command: "check", argv: [], projectRoot, actor: "cli" }, jobsRoot }),
    RangeError,
  );
  assert.throws(
    () =>
      startJob({
        spec: { command: "check", argv: ["/bin/true"], projectRoot, actor: "cli" },
        jobsRoot,
        jobId: "../escape",
      }),
    RangeError,
  );
});

// --- Native (r38): detached survival, queue, stale reclaim, exits --------

function realProject(): { projectRoot: string; jobsRoot: string; queueDir: string } {
  const projectRoot = mkdtempSync(join(tmpdir(), "skott-jobproj-"));
  mkdirSync(join(projectRoot, ".skott"), { recursive: true });
  return {
    projectRoot,
    jobsRoot: join(projectRoot, ".skott", "jobs"),
    queueDir: join(projectRoot, ".skott"),
  };
}

async function pollJob(
  jobsRoot: string,
  jobId: string,
  want: (s: string) => boolean,
  timeoutMs: number,
  label: string,
) {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const view = getJob(jobId, { jobsRoot });
      last = view.state;
      if (want(view.state)) return view;
    } catch (error) {
      console.error(`[jobs.test poll ${label}]`, error);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.fail(`${label}: job ${jobId} never reached wanted state (last=${last})`);
}

function startViaStarter(
  jobsRoot: string,
  queueDir: string,
  projectRoot: string,
  argv: readonly string[],
): string {
  const res = spawnSync(
    process.execPath,
    [join(FIXTURES, "job-starter.ts"), jobsRoot, queueDir, projectRoot, JSON.stringify(argv)],
    { encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(res.status, 0, `starter failed: ${res.stderr}`);
  const jobId = (res.stdout ?? "").trim();
  assert.match(jobId, /^[0-9A-Z]{26}$/);
  return jobId;
}

test(
  "native: job survives parent exit and reaches succeeded (AC1)",
  { skip: NATIVE_SKIP },
  async () => {
    const { projectRoot, jobsRoot, queueDir } = realProject();
    const secs = Number(process.env.SKOTT_JOBS_SLEEP_SEC ?? "5");
    const t0 = Date.now();
    // The starter process exits right after startJob (kill-the-CLI); the
    // setsid host must survive and the job must still succeed.
    const jobId = startViaStarter(jobsRoot, queueDir, projectRoot, ["/bin/sleep", String(secs)]);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 20_000, `startJob must return {{jobId}} within 20s, took ${elapsed}ms`);
    const view = await pollJob(
      jobsRoot,
      jobId,
      (s) => s === "succeeded" || s === "failed" || s === "lost",
      120_000,
      "parent-exit",
    );
    assert.equal(view.state, "succeeded", JSON.stringify(view.entries.slice(-3)));
    assert.equal(view.result?.exit, 0);
    assert.ok(existsSync(join(jobsRoot, jobId, "result.json")), "result file exists");
    assert.ok(view.startedAt !== undefined && view.endedAt !== undefined);
  },
);

test(
  "native: second job stays queued behind the first, then runs (AC4)",
  { skip: NATIVE_SKIP },
  async () => {
    const { projectRoot, jobsRoot, queueDir } = realProject();
    const a = startJob({
      spec: { command: "check", argv: ["/bin/sleep", "6"], projectRoot, actor: "cli" },
      jobsRoot,
      queueDir,
    });
    // Host pid is persisted by startJob before it returns (dead-at-birth hosts read lost, not queued).
    assert.equal(
      getJob(a.jobId, { jobsRoot }).pid,
      a.pid,
      "startJob persists host pid in job.json immediately",
    );
    await pollJob(jobsRoot, a.jobId, (s) => s === "running", 30_000, "queue A running");
    const b = startJob({
      spec: { command: "check", argv: ["/bin/sleep", "1"], projectRoot, actor: "cli" },
      jobsRoot,
      queueDir,
    });
    await new Promise((r) => setTimeout(r, 1500));
    const bEarly = getJob(b.jobId, { jobsRoot });
    assert.equal(bEarly.state, "queued", `B must be queued while A runs, got ${bEarly.state}`);
    assert.equal(bEarly.startedAt, undefined);
    const aView = await pollJob(
      jobsRoot,
      a.jobId,
      (s) => s === "succeeded",
      60_000,
      "queue A done",
    );
    const bView = await pollJob(
      jobsRoot,
      b.jobId,
      (s) => s === "succeeded",
      60_000,
      "queue B done",
    );
    assert.ok(
      (bView.startedAt ?? "") >= (aView.endedAt ?? ""),
      `B startedAt ${bView.startedAt} must be >= A endedAt ${aView.endedAt}`,
    );
    assert.ok(existsSync(join(queueDir, "queue.lock")), "queue.lock exists on the queue dir");
  },
);

test(
  "native: killed holder is lost; stale lock reclaimed by the next job (AC3/AC4)",
  { skip: NATIVE_SKIP },
  async () => {
    const { projectRoot, jobsRoot, queueDir } = realProject();
    const a = startJob({
      spec: { command: "check", argv: ["/bin/sleep", "60"], projectRoot, actor: "cli" },
      jobsRoot,
      queueDir,
    });
    const running = await pollJob(
      jobsRoot,
      a.jobId,
      (s) => s === "running",
      30_000,
      "stale A running",
    );
    assert.ok(running.pid !== undefined, "running job records its host pid");
    process.kill(running.pid, "SIGKILL");
    const lost = await pollJob(jobsRoot, a.jobId, (s) => s === "lost", 30_000, "stale A lost");
    assert.equal(lost.state, "lost");
    assert.ok(!existsSync(join(jobsRoot, a.jobId, "result.json")), "killed job has no result file");
    // Third job must reclaim the stale lock (holder pid gone) and succeed.
    const c = startJob({
      spec: { command: "check", argv: ["/bin/sleep", "1"], projectRoot, actor: "cli" },
      jobsRoot,
      queueDir,
    });
    const cView = await pollJob(
      jobsRoot,
      c.jobId,
      (s) => s === "succeeded" || s === "failed" || s === "lost",
      60_000,
      "stale C done",
    );
    assert.equal(cView.state, "succeeded", "third job acquired the reclaimed lock and ran");
  },
);

test("native: one job per CLI exit code 0..4 (AC5)", { skip: NATIVE_SKIP }, async () => {
  const { projectRoot, jobsRoot, queueDir } = realProject();
  const python =
    spawnSync("/usr/bin/python3", ["--version"], { encoding: "utf8" }).status === 0
      ? "/usr/bin/python3"
      : "python3";
  for (const code of [0, 1, 2, 3, 4]) {
    const started = startJob({
      spec: {
        command: "check",
        argv: [python, "-c", `import sys; sys.exit(${code})`],
        projectRoot,
        actor: "cli",
      },
      jobsRoot,
      queueDir,
    });
    const view = await pollJob(
      jobsRoot,
      started.jobId,
      (s) => s === "succeeded" || s === "failed",
      90_000,
      `exit ${code}`,
    );
    assert.equal(
      view.result?.exit,
      code,
      `job for exit ${code}: got ${JSON.stringify(view.result)} entries=${JSON.stringify(view.entries.slice(-2))}`,
    );
    assert.equal(view.state, code === 0 ? "succeeded" : "failed");
  }
});

test(
  "native: >500 output lines keep 500 plus a truncation marker, seq contiguous",
  { skip: NATIVE_SKIP },
  async () => {
    const { projectRoot, jobsRoot, queueDir } = realProject();
    const python =
      spawnSync("/usr/bin/python3", ["--version"], { encoding: "utf8" }).status === 0
        ? "/usr/bin/python3"
        : "python3";
    const started = startJob({
      spec: {
        command: "check",
        argv: [python, "-c", "for i in range(600): print(f'line-{i}')"],
        projectRoot,
        actor: "cli",
      },
      jobsRoot,
      queueDir,
    });
    await pollJob(
      jobsRoot,
      started.jobId,
      (s) => s === "succeeded" || s === "failed",
      90_000,
      "truncation done",
    );
    const view = getJob(started.jobId, { jobsRoot, limit: 1000 });
    const lines = view.entries.filter((e) => e.phase === "output");
    assert.equal(lines.length, 500, `kept output lines: ${lines.length}`);
    assert.equal(lines[499]?.lastLine, "line-499");
    assert.ok(!lines.some((e) => e.lastLine === "line-500"), "line-500 must be dropped");
    const marker = view.entries.find((e) => e.phase === "output-truncated");
    assert.ok(marker !== undefined, "truncation marker entry present");
    assert.equal(marker?.severity, "warning");
    assert.match(marker?.lastLine ?? "", /100 stdout line\(s\) beyond 500 dropped/);
    const seqs = view.entries.map((e) => e.seq);
    for (let i = 1; i < seqs.length; i++)
      assert.equal(seqs[i], (seqs[i - 1] ?? 0) + 1, `seq gap at index ${i}`);
  },
);

test(
  "native: slow flock refusal is not mistaken for acquisition (handshake, AC4)",
  { skip: NATIVE_SKIP },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "skott-slowflock-"));
    const fakeFlock = join(dir, "flock");
    const realFlock = spawnSync("which", ["flock"], { encoding: "utf8" }).stdout.trim();
    assert.ok(realFlock.length > 0, "real flock on PATH");
    writeFileSync(fakeFlock, `#!/bin/sh\nsleep 1\nexec ${realFlock} "$@"\n`, {
      encoding: "utf8",
      mode: 0o755,
    });
    const first = await acquireQueueLock(dir);
    try {
      let secondAcquired = false;
      const pending = acquireQueueLock(dir, { flockBinary: fakeFlock, pollMs: 50 }).then((h) => {
        secondAcquired = true;
        return h;
      });
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(
        secondAcquired,
        false,
        "second acquire must wait for the kernel handshake, not a grace window",
      );
      first.release();
      const second = await pending;
      secondAcquired = true;
      assert.equal(secondAcquired, true, "second acquire completes after release");
      second.release();
    } finally {
      first.release();
    }
  },
);

test(
  "native: detached host is its own session leader (setsid)",
  { skip: NATIVE_SKIP },
  async () => {
    const { projectRoot, jobsRoot, queueDir } = realProject();
    const started = startJob({
      spec: { command: "check", argv: ["/bin/sleep", "4"], projectRoot, actor: "cli" },
      jobsRoot,
      queueDir,
    });
    const running = await pollJob(
      jobsRoot,
      started.jobId,
      (s) => s === "running",
      30_000,
      "setsid running",
    );
    const res = spawnSync("ps", ["-o", "sid=,pgid=,pid=", "-p", String(running.pid)], {
      encoding: "utf8",
    });
    const parts = (res.stdout ?? "").trim().split(/\s+/).map(Number);
    assert.equal(parts.length, 3, `ps sid output: ${res.stdout}`);
    assert.equal(parts[0], running.pid, "host pid is its session id (setsid leader)");
    await pollJob(jobsRoot, started.jobId, (s) => s === "succeeded", 60_000, "setsid done");
  },
);
