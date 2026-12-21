// E03-S08 AC1/AC2 backend: remote MCP proxy over the E03-S05 job
// protocol with a fake transport (no real ssh in unit tests).
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createRemoteMcpBackend,
  remoteEventsToJobView,
  type RemoteMcpJobRecord,
  type RemoteRunResult,
} from "../src/remote.ts";

const VERSION_OK: RemoteRunResult = {
  exitCode: 0,
  stdout: `${JSON.stringify({ version: "0.1.0", schemaVersion: 1 })}\n`,
  stderr: "",
};

function fakeTransport(
  opts: {
    remoteRunExit?: number;
    tailLines?: (since: number) => string[];
    version?: RemoteRunResult;
  } = {},
) {
  const calls: { ssh: string[][]; rsync: string[][] } = { ssh: [], rsync: [] };
  const seams = {
    sshRun: async (_host: string, argv: readonly string[]): Promise<RemoteRunResult> => {
      calls.ssh.push([...argv]);
      const sub = argv[1];
      if (sub === "version") return opts.version ?? VERSION_OK;
      if (sub === "remote-run") {
        if ((opts.remoteRunExit ?? 0) !== 0)
          return { exitCode: opts.remoteRunExit!, stdout: "", stderr: "refused" };
        return {
          exitCode: 0,
          stdout: `${JSON.stringify({ seq: 0, ts: "t", kind: "progress", phase: "started", lastLine: "started" })}\n`,
          stderr: "",
        };
      }
      if (sub === "remote-tail") {
        const since = Number(argv[argv.indexOf("--since") + 1] ?? "0");
        const lines = (opts.tailLines ?? (() => []))(since);
        return { exitCode: 0, stdout: lines.length > 0 ? `${lines.join("\n")}\n` : "", stderr: "" };
      }
      return { exitCode: 1, stdout: "", stderr: `unexpected subcommand ${String(sub)}` };
    },
    rsyncRun: async (...argv: string[][]): Promise<RemoteRunResult> => {
      calls.rsync.push(argv[0] ?? []);
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };
  return { calls, seams };
}

function setup(opts: Parameters<typeof fakeTransport>[0] = {}) {
  const root = mkdtempSync(join(tmpdir(), "skott-rmcp-"));
  const { calls, seams } = fakeTransport(opts);
  const backend = createRemoteMcpBackend({
    host: "skott@192.168.1.40",
    remoteDirBase: "/data/skott-run",
    projectRoot: root,
    localVersion: { version: "0.1.0", schemaVersion: 1 },
    seams,
    pollMs: 1,
  });
  return { root, calls, backend };
}

const RESULT_LINE = JSON.stringify({
  seq: 3,
  ts: "2026-01-01T00:00:03.000Z",
  kind: "result",
  phase: "succeeded",
  lastLine: "exit 0",
  result: { exit: 0, diagnostics: [], artifacts: ["target/bin/main"] },
});
const PROGRESS_1 = JSON.stringify({
  seq: 1,
  ts: "2026-01-01T00:00:01.000Z",
  kind: "progress",
  phase: "compiling",
  lastLine: "cargo",
  severity: "info",
});
const PROGRESS_2 = JSON.stringify({
  seq: 2,
  ts: "2026-01-01T00:00:02.000Z",
  kind: "progress",
  phase: "compiling",
  lastLine: "linking",
  severity: "error",
});

test("AC1: start handshakes, rsyncs, launches a typed JobSpec remote-run (no ssh mcp tunnel), persists the mapping", async (t) => {
  const { root, calls, backend } = setup();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { jobId, progress } = await backend.start("build", ["src/main.skott"], "proved");
  assert.match(jobId, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.equal(progress.seq, 0);
  const subs = calls.ssh.map((a) => a[1]);
  assert.deepEqual(
    subs,
    ["version", "remote-run"],
    "exactly version + remote-run one-shot ssh calls",
  );
  assert.ok(!calls.ssh.flat().includes("mcp"), "no `ssh host skott mcp` tunnel is ever built");
  const spec = JSON.parse(Buffer.from(calls.ssh[1]![2]!, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
  assert.equal(spec.command, "build");
  assert.deepEqual(spec.args, ["src/main.skott"]);
  assert.equal(spec.mode, "proved");
  assert.equal(spec.jobId, jobId);
  assert.equal(calls.rsync.length, 1);
  const jobsFile = join(root, ".skott", "remote-mcp-jobs.json");
  assert.ok(existsSync(jobsFile), "job->session mapping persisted");
  const saved = JSON.parse(readFileSync(jobsFile, "utf8")) as Record<string, { host: string }>;
  assert.equal(saved[jobId]?.host, "skott@192.168.1.40");
});

test("SPK6 knob: backend outputRoot rides the JobSpec; unsafe outputRoot refused before ssh", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "skott-rmcp-outroot-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { calls, seams } = fakeTransport();
  const backend = createRemoteMcpBackend({
    host: "skott@192.168.1.40",
    remoteDirBase: "/data/skott-run",
    projectRoot: root,
    localVersion: { version: "0.1.0", schemaVersion: 1 },
    seams,
    pollMs: 1,
    outputRoot: "/data/skott-run/spk6-claude-root/",
  });
  await backend.start("build", ["todo.skott"], "proved");
  const spec = JSON.parse(Buffer.from(calls.ssh[1]![2]!, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
  assert.equal(spec.outputRoot, "/data/skott-run/spk6-claude-root", "normalized into JobSpec");
  const bad = createRemoteMcpBackend({
    host: "skott@192.168.1.40",
    remoteDirBase: "/data/skott-run",
    projectRoot: root,
    localVersion: { version: "0.1.0", schemaVersion: 1 },
    seams,
    pollMs: 1,
    outputRoot: "/data/x;rm -rf /",
  });
  const sshBefore = calls.ssh.length;
  await assert.rejects(() => bad.start("build", ["todo.skott"], "proved"), /unsafe outputRoot/);
  assert.equal(calls.ssh.length, sshBefore, "refused before any ssh call");
});

test("jobs lock: a stale (>30s) lockfile from a crashed proxy is taken over, save succeeds and lock is released", async (t) => {
  const { root, backend } = setup();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const jobsFile = join(root, ".skott", "remote-mcp-jobs.json");
  mkdirSync(join(root, ".skott"), { recursive: true });
  const lock = `${jobsFile}.lock`;
  writeFileSync(lock, "999999:stale");
  const longAgo = new Date(Date.now() - 60_000);
  utimesSync(lock, longAgo, longAgo);
  const { jobId } = await backend.start("build", ["src/main.skott"], "proved");
  assert.ok(existsSync(jobsFile), "mapping persisted despite stale lock");
  const saved = JSON.parse(readFileSync(jobsFile, "utf8")) as Record<string, unknown>;
  assert.ok(jobId in saved);
  assert.ok(!existsSync(lock), "lock released after save");
});

test("AC1: version mismatch at start fails before rsync/run (exit-2 class, nothing launched)", async (t) => {
  const { root, calls, backend } = setup({
    version: {
      exitCode: 0,
      stdout: `${JSON.stringify({ version: "0.2.0", schemaVersion: 1 })}\n`,
      stderr: "",
    },
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  await assert.rejects(() => backend.start("check", ["main.rt"], "both"), /version mismatch/);
  assert.equal(calls.rsync.length, 0, "no rsync after a failed handshake");
  assert.equal(calls.ssh.length, 1, "only the version probe ran");
});

test("AC2: get_job on an unknown id is RangeError job-not-found (server maps JOB_NOT_FOUND)", async (t) => {
  const { root, backend } = setup();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  await assert.rejects(
    () => backend.getJob({ jobId: "01ARZ3NDEKTSV4RRFFQ69G5FAV" }),
    (e: unknown) => e instanceof RangeError && /job not found/.test((e as Error).message),
  );
});

test("AC2: get_job tails the remote job: succeeded state, sinceSeq/severity/limit filtering", async (t) => {
  const { root, backend } = setup({
    // Return every line regardless of --since: filtering by
    // sinceSeq/severity happens in the backend conversion.
    tailLines: () => [PROGRESS_1, PROGRESS_2, RESULT_LINE],
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { jobId } = await backend.start("check", ["main.rt"], "both");
  const view = await backend.getJob({ jobId });
  assert.equal(view.state, "succeeded");
  assert.equal(view.kind, "check");
  assert.equal(view.result?.exit, 0);
  assert.equal(view.entries.length, 2);
  assert.equal(view.nextSinceSeq, 2);
  const delta = await backend.getJob({ jobId, sinceSeq: 1, severity: "error" });
  assert.deepEqual(
    delta.entries.map((e) => e.seq),
    [2],
    "since+severity filter (fake tail honors since=1 by returning all; backend filters severity)",
  );
  const limited = await backend.getJob({ jobId, limit: 1 });
  assert.equal(limited.entries.length, 1);
  assert.equal(limited.hasMore, true, "limit cutting the delta sets hasMore");
  const afterTerminal = await backend.getJob({ jobId, sinceSeq: 99 });
  assert.equal(
    afterTerminal.state,
    "succeeded",
    "a poll after the terminal seq still sees the result (tails from 0, filters locally)",
  );
  assert.equal(afterTerminal.entries.length, 0);
  assert.equal(afterTerminal.nextSinceSeq, 99);
});

test("AC2: runSync polls remote-tail to the terminal result; remote-run policy exit 4 propagates as a failure", async (t) => {
  const a = setup({ tailLines: (since) => (since === 0 ? [PROGRESS_1, RESULT_LINE] : []) });
  t.after(() => rmSync(a.root, { recursive: true, force: true }));
  const result = await a.backend.runSync("build", ["main.skott"], "proved");
  assert.equal(result.exit, 0);
  assert.deepEqual(result.artifacts, ["target/bin/main"]);

  const b = setup({ remoteRunExit: 4 });
  t.after(() => rmSync(b.root, { recursive: true, force: true }));
  await assert.rejects(
    () => b.backend.runSync("build", ["main.skott"], "proved"),
    /exit 4|refused/,
  );
});

test("AC1/AC4: a JOB_NOT_FOUND tail maps to lost (remote pid+result absent), never running forever", () => {
  const record: RemoteMcpJobRecord = {
    jobId: "job-1",
    sessionId: "session-1",
    sessionDir: "/data/skott-run/session-1",
    host: "skott@192.168.1.40",
    command: "build",
    mode: "proved",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const view = remoteEventsToJobView(
    record,
    [
      {
        seq: 0,
        ts: "2026-01-01T00:00:01.000Z",
        kind: "error",
        jobId: "job-1",
        phase: "not-found",
        error: {
          code: "JOB_NOT_FOUND",
          message: "job not found on the remote host",
          retryable: false,
        },
      },
    ],
    {},
  );
  assert.equal(view.state, "lost");
  assert.equal(view.error?.code, "JOB_LOST");
});
