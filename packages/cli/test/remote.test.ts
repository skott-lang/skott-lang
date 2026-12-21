import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  RemoteEventSchema,
  VersionInfoSchema,
  type Diagnostic,
  type Job,
} from "../../protocol/src/index.ts";
import { defaultGateSeams, type GateSeams } from "../../policy-sandbox/src/index.ts";
import { appendJobEntry, writeJobFile, writeJsonAtomic } from "../../policy-sandbox/src/jobs.ts";
import { parseArgv } from "../src/argv.ts";
import { main } from "../src/index.ts";
import {
  ULID_RE,
  buildDoctorCleanDeleteSshArgs,
  buildDoctorCleanListSshArgs,
  buildRemoteRunSshArgs,
  buildRemoteTailSshArgs,
  buildRsyncPullArgs,
  buildSshArgs,
  buildVersionSshArgs,
  handleDoctorCleanDelete,
  handleDoctorCleanList,
  handleRemoteRun,
  buildInnerRunSpec,
  handleRemoteTail,
  macRemoteHint,
  pullRemoteProofs,
  newSessionId,
  parseVersionJson,
  runDoctorCleanRemote,
  runRemoteSession,
  scanSessionDirs,
  selectStaleSessions,
  versionsCompatible,
  type RemoteRunResult,
} from "../src/remote.ts";

function fakeGate(over: Partial<GateSeams> = {}): GateSeams {
  return {
    ...defaultGateSeams(),
    stdinIsTTY: true,
    stdoutIsTTY: true,
    openDevTty: () => true,
    promptYes: () => "yes\n",
    getEuid: () => 1001,
    hostname: () => "testhost",
    sandboxAvailable: () => false,
    now: () => new Date().toISOString(),
    writeStderr: () => {},
    ...over,
  };
}

const LOCAL_VERSION = VersionInfoSchema.parse({ version: "0.1.0", schemaVersion: 1 });

// AC2: exact ssh argv, argv arrays only (no shell string anywhere).
test("ssh argv: BatchMode/timeouts/-T/LogLevel exact, argv array only (AC2)", () => {
  const argv = buildSshArgs("skott@192.168.1.40", ["skott", "version", "--json"]);
  assert.deepEqual(argv.slice(0, 11), [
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
  ]);
  assert.equal(argv[11], "skott@192.168.1.40");
  assert.ok(
    argv.every((a) => typeof a === "string" && !/[;&|`$\\]/.test(a) && !a.includes("&&")),
    "no shell metacharacters in any argv element",
  );
  for (const built of [
    buildVersionSshArgs("skott@h"),
    buildRemoteTailSshArgs("skott@h", "/data/skott-run/S1", "J1", 3),
    buildDoctorCleanListSshArgs("skott@h", "/data/skott-run"),
  ]) {
    assert.ok(
      built.includes("BatchMode=yes") &&
        built.includes("ConnectTimeout=10") &&
        built.includes("-T"),
      built.join(" "),
    );
  }
  const runArgv = buildRemoteRunSshArgs(
    "skott@h",
    { command: "check", args: ["main.rt"], jobId: "J1", sessionId: "S1", mode: "both" },
    "/data/skott-run/S1",
    "0-23",
  );
  const tokenAt = runArgv.findIndex((a) => /^[A-Za-z0-9_-]{20,}$/.test(a) && !a.includes("@"));
  assert.ok(
    tokenAt > 0,
    "JobSpec travels as ONE base64url argv element (ssh joins argv into a remote shell string)",
  );
  assert.equal(
    JSON.parse(Buffer.from(runArgv[tokenAt] ?? "", "base64url").toString("utf8")).jobId,
    "J1",
  );
  assert.ok(
    buildRsyncPullArgs("skott@h", "/data/x/result.json", "/tmp/out")
      .join(" ")
      .includes("BatchMode=yes"),
  );
  assert.throws(() => buildSshArgs("h;id", ["true"]));
});

// AC1: ulid session ids; concurrent sessions never collide.
test("session ids are unique ulids (AC1)", () => {
  const ids = new Set(Array.from({ length: 500 }, () => newSessionId()));
  assert.equal(ids.size, 500);
  for (const id of ids) assert.match(id, ULID_RE);
});

// AC3: version handshake.
test("version handshake: schemaVersion and major.minor must match (AC3)", () => {
  assert.equal(
    versionsCompatible(LOCAL_VERSION, parseVersionJson('{"version":"0.1.7","schemaVersion":1}')),
    true,
  );
  assert.equal(
    versionsCompatible(LOCAL_VERSION, parseVersionJson('{"version":"0.2.0","schemaVersion":1}')),
    false,
  );
  assert.equal(
    versionsCompatible(LOCAL_VERSION, parseVersionJson('{"version":"1.1.0","schemaVersion":1}')),
    false,
  );
  assert.equal(
    versionsCompatible(LOCAL_VERSION, parseVersionJson('{"version":"0.1.0","schemaVersion":2}')),
    false,
  );
  assert.equal(versionsCompatible(LOCAL_VERSION, parseVersionJson("not json")), false);
  assert.equal(versionsCompatible(LOCAL_VERSION, null), false);
  assert.throws(
    () => VersionInfoSchema.parse({ version: "0.1.0", schemaVersion: 2 }),
    "schemaVersion is the literal 1",
  );
});

// AC2 dry-run + AC3 mismatch + AC4 resume, all through runRemoteSession with fake transport.
function sessionOpts(
  over: Partial<Parameters<typeof runRemoteSession>[0]> = {},
): Parameters<typeof runRemoteSession>[0] {
  return {
    host: "skott@192.168.1.40",
    remoteDirBase: "/data/skott-run",
    projectRoot: "/tmp/proj",
    command: "check",
    args: ["main.rt"],
    localVersion: LOCAL_VERSION,
    writeOut: () => {},
    writeErr: () => {},
    pollMs: 1,
    sessionId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
    jobId: "01ARZ3NDEKTSV4RRFFQ69G5FB0",
    ...over,
  };
}

test("remote --dry-run prints argv arrays and spawns nothing (AC2)", async () => {
  const outs: string[] = [];
  const boom = () => {
    throw new Error("must not spawn");
  };
  const code = await runRemoteSession(
    sessionOpts({
      dryRun: true,
      writeOut: (t) => outs.push(t),
      seams: { sshRun: boom as never, rsyncRun: boom as never },
    }),
  );
  assert.equal(code, 0);
  assert.equal(outs.length, 4);
  for (const line of outs) {
    const argv = JSON.parse(line) as string[];
    assert.ok(Array.isArray(argv) && argv.every((a) => typeof a === "string"));
  }
  assert.ok(
    outs[0]?.includes("BatchMode=yes") &&
      outs[1]?.includes("rsync") === false &&
      outs[1]?.includes('"--exclude","/.skott"'),
  );
  assert.ok(outs.join("\n").includes("/data/skott-run/01ARZ3NDEKTSV4RRFFQ69G5FAV"));
});

test("remote session: version mismatch exits 2 with install command (AC3)", async () => {
  const errs: string[] = [];
  const code = await runRemoteSession(
    sessionOpts({
      writeErr: (t) => errs.push(t),
      seams: {
        sshRun: async (): Promise<RemoteRunResult> => ({
          exitCode: 0,
          stdout: '{"version":"0.9.0","schemaVersion":1}',
          stderr: "",
        }),
        rsyncRun: async () => {
          throw new Error("rsync must not run after mismatch");
        },
      },
    }),
  );
  assert.equal(code, 2);
  assert.match(errs.join("\n"), /version mismatch/);
  assert.match(errs.join("\n"), /scripts\/install-remote\.sh skott@192\.168\.1\.40/);
});

test("remote session: ssh drop during tail reconnects and resumes from seq (AC4)", async () => {
  const outs: string[] = [];
  let tailCalls = 0;
  const ev = (seq: number, extra: object) =>
    JSON.stringify({ seq, ts: "2026-01-01T00:00:00.000Z", jobId: "J", ...extra });
  const code = await runRemoteSession(
    sessionOpts({
      writeOut: (t) => outs.push(t),
      seams: {
        sshRun: async (_host, argv) => {
          if (argv.includes("version"))
            return { exitCode: 0, stdout: '{"version":"0.1.0","schemaVersion":1}', stderr: "" };
          if (argv.includes("remote-run"))
            return {
              exitCode: 0,
              stdout: ev(0, { kind: "progress", phase: "started" }),
              stderr: "",
            };
          // remote-tail: first poll drops (ssh error), second returns progress, third the result.
          tailCalls++;
          if (tailCalls === 1) throw new Error("ssh dropped");
          if (tailCalls === 2) {
            assert.ok(argv.includes("0"), "first successful poll resumes from seq 0");
            return {
              exitCode: 0,
              stdout: ev(1, { kind: "progress", phase: "running", lastLine: "working" }),
              stderr: "",
            };
          }
          assert.ok(argv.includes("1"), "resume uses last seen seq");
          return {
            exitCode: 0,
            stdout: ev(2, { kind: "result", result: { exit: 0, diagnostics: [], artifacts: [] } }),
            stderr: "",
          };
        },
        rsyncRun: async (): Promise<RemoteRunResult> => ({ exitCode: 0, stdout: "", stderr: "" }),
        rsyncPullRun: async (): Promise<RemoteRunResult> => ({
          exitCode: 0,
          stdout: "",
          stderr: "",
        }),
      },
    }),
  );
  assert.equal(code, 0);
  const events = outs.map((l) => RemoteEventSchema.parse(JSON.parse(l) as unknown));
  assert.ok(events.some((e) => e.kind === "result" && e.result?.exit === 0));
  assert.ok(tailCalls >= 3);
});

// AC5: macOS local check exits 3 with the setup hint, never a local attempt.
test("macOS check without remote host exits 3 with setup hint, spawns nothing (AC5)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-mac-"));
  const errs: string[] = [];
  let sessions = 0;
  const code = await main(["check", "main.rt"], {
    platform: "darwin",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: root },
    gate: fakeGate({ sandboxAvailable: () => true }),
    remoteSession: async () => {
      sessions++;
      return 0;
    },
    writeOut: () => {},
    writeErr: (t) => errs.push(t),
  });
  assert.equal(code, 3);
  assert.match(errs.join("\n"), /macOS never runs check\/build locally/);
  assert.match(errs.join("\n"), /install-remote\.sh/);
  assert.match(errs.join("\n"), /\[remote\]\.host/);
  assert.equal(sessions, 0, "no remote session is even attempted without a host");
  assert.match(macRemoteHint("skott@192.168.1.40"), /might|skott@192\.168\.1\.40|\[remote\]/);
});

test("macOS check with [remote].host dispatches a remote session (AC1/AC5)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-mac-host-"));
  writeFileSync(
    join(root, "skott.toml"),
    '[remote]\nhost = "skott@192.168.1.40"\ndir = "/data/skott-run"\n',
  );
  let seenHost: string | null = null;
  const code = await main(["check", "main.rt"], {
    platform: "darwin",
    cwd: root,
    remoteSession: async (opts) => {
      seenHost = opts.host;
      return 0;
    },
    writeOut: () => {},
    writeErr: () => {},
  });
  assert.equal(code, 0);
  assert.equal(seenHost, "skott@192.168.1.40");
});

// AC7: remote-run re-validation (defence in depth) — disallowed requests exit 4 and start nothing.
test("remote-run: disallowed JobSpec (inner setup), shell string, metachar args -> exit 4 (AC7)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-rr-"));
  const base = {
    args: ["sleep", "1"],
    jobId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
    sessionId: "01ARZ3NDEKTSV4RRFFQ69G5FB0",
    mode: "both",
  };
  const run = (payload: unknown) =>
    handleRemoteRun({
      jobSpecText: typeof payload === "string" ? payload : JSON.stringify(payload),
      sessionDir: root,
      jobsRoot: join(root, "jobs"),
      queueDir: root,
      gate: fakeGate(),
      writeOut: () => {},
      writeErr: () => {},
    });
  assert.equal(
    await run({ ...base, command: "setup" }),
    4,
    "inner command not re-validatable remotely",
  );
  assert.equal(await run(JSON.stringify("rm -rf /")), 4, "a shell string is never a JobSpec");
  assert.equal(
    await run({ ...base, command: "check", args: ["main.rt;id"] }),
    4,
    "metacharacter arg refused",
  );
  assert.equal(
    await run({ ...base, command: "check", args: ["../escape.rt"] }),
    4,
    "path escape refused",
  );
  assert.equal(
    await run({ ...base, command: "check", extra: "x" }),
    4,
    "unknown keys refused (strict object)",
  );
  assert.equal(
    existsSync(join(root, "jobs")),
    false,
    "no job directory created for refused requests",
  );
});

test("remote-run: valid typed JobSpec starts a detached job and emits a progress event (AC1/AC7)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-rr-ok-"));
  const outs: string[] = [];
  const code = await handleRemoteRun({
    jobSpecText: JSON.stringify({
      command: "run",
      args: ["true"],
      jobId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      sessionId: "01ARZ3NDEKTSV4RRFFQ69G5FB0",
      mode: "both",
    }),
    sessionDir: root,
    jobsRoot: join(root, "jobs"),
    queueDir: join(root, "q"),
    gate: fakeGate(),
    writeOut: (t) => outs.push(t),
    writeErr: () => {},
  });
  assert.equal(code, 0);
  const event = RemoteEventSchema.parse(JSON.parse(outs[0] ?? "{}") as unknown);
  // (the base64url wire form is exercised by the builder test above and real r38/r141 runs)
  assert.equal(event.kind, "progress");
  assert.equal(event.jobId, "01ARZ3NDEKTSV4RRFFQ69G5FAV");
  assert.ok(existsSync(join(root, "jobs", "01ARZ3NDEKTSV4RRFFQ69G5FAV", "job.json")));
});

test("remote-run: base64url wire form (ssh) decodes to the same JobSpec", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-rr-b64-"));
  const spec = {
    command: "run",
    args: ["true"],
    jobId: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
    sessionId: "01ARZ3NDEKTSV4RRFFQ69G5FB0",
    mode: "both",
  };
  const code = await handleRemoteRun({
    jobSpecText: Buffer.from(JSON.stringify(spec), "utf8").toString("base64url"),
    sessionDir: root,
    jobsRoot: join(root, "jobs"),
    queueDir: join(root, "q"),
    gate: fakeGate(),
    writeOut: () => {},
    writeErr: () => {},
  });
  assert.equal(code, 0);
});

test("remote-run: root is refused exit 4 (AC7)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-rr-root-"));
  const code = await handleRemoteRun({
    jobSpecText: JSON.stringify({
      command: "run",
      args: ["true"],
      jobId: "J1",
      sessionId: "S1",
      mode: "both",
    }),
    sessionDir: root,
    gate: fakeGate({ getEuid: () => 0 }),
    writeOut: () => {},
    writeErr: () => {},
  });
  assert.equal(code, 4);
});

// AC1/AC4: remote-tail NDJSON conversion, --since resume, lost semantics.
function makeJob(
  jobsRoot: string,
  job: Job,
  entries: {
    seq: number;
    phase: string;
    lastLine: string;
    severity: "info" | "error" | "warning" | "note";
  }[],
  result?: { exit: 0 | 1 | 2 | 3 | 4; diagnostics: Diagnostic[]; artifacts: string[] },
): string {
  const dir = join(jobsRoot, job.id);
  mkdirSync(dir, { recursive: true });
  writeJobFile(dir, job);
  for (const e of entries)
    appendJobEntry(dir, { ts: "2026-01-01T00:00:00.000Z", pct: undefined, ...e } as never);
  if (result !== undefined) writeJsonAtomic(join(dir, "result.json"), result);
  return dir;
}

test("remote-tail: NDJSON RemoteEvents after --since, terminal result event (AC1)", () => {
  const root = mkdtempSync(join(tmpdir(), "skott-tail-"));
  const jobsRoot = join(root, "jobs");
  const id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
  makeJob(
    jobsRoot,
    {
      schemaVersion: 1,
      id,
      kind: "check",
      state: "succeeded",
      createdAt: "t",
      host: "h",
      progress: { seq: 2, phase: "succeeded", lastLine: "exit 0" },
      logPath: "x",
    },
    [
      { seq: 1, phase: "running", lastLine: "go", severity: "info" },
      { seq: 2, phase: "output", lastLine: "done", severity: "info" },
    ],
    { exit: 0, diagnostics: [], artifacts: [] },
  );
  const outs: string[] = [];
  const code = handleRemoteTail({
    jobsRoot,
    jobId: id,
    since: 1,
    writeOut: (t) => outs.push(t),
    writeErr: () => {},
  });
  assert.equal(code, 0);
  const events = outs.map((l) => RemoteEventSchema.parse(JSON.parse(l) as unknown));
  // Terminal seq is DISTINCT from the last progress seq (never reused:
  // a seq-deduping consumer would drop a reused-seq terminal event).
  assert.deepEqual(
    events.map((e) => [e.seq, e.kind]),
    [
      [2, "progress"],
      [3, "result"],
    ],
  );
  assert.equal(events[1]?.result?.exit, 0);
  // Idempotent --since re-emission: since=2 re-emits the same terminal seq; since=3 suppresses it.
  const again: string[] = [];
  assert.equal(
    handleRemoteTail({
      jobsRoot,
      jobId: id,
      since: 2,
      writeOut: (t) => again.push(t),
      writeErr: () => {},
    }),
    0,
  );
  assert.deepEqual(
    again.map((l) => [
      RemoteEventSchema.parse(JSON.parse(l) as unknown).seq,
      RemoteEventSchema.parse(JSON.parse(l) as unknown).kind,
    ]),
    [[3, "result"]],
  );
  const none: string[] = [];
  assert.equal(
    handleRemoteTail({
      jobsRoot,
      jobId: id,
      since: 3,
      writeOut: (t) => none.push(t),
      writeErr: () => {},
    }),
    0,
  );
  assert.deepEqual(none, []);
});

test("remote-tail: result diagnostics emitted as diagnostic events before result (distinct seqs)", () => {
  const root = mkdtempSync(join(tmpdir(), "skott-tail-diag-"));
  const jobsRoot = join(root, "jobs");
  const id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
  const diagnostic: Diagnostic = {
    schemaVersion: 1,
    id: "d1",
    severity: "error",
    phase: "parse",
    code: "E1",
    message: "bad thing",
    file: "main.rt",
    span: { startLine: 1, startCol: 1, endLine: 1, endCol: 4 },
    origin: "skott",
    raw: "bad",
    compiler: { repo: "r", rev: "a".repeat(40) },
  };
  makeJob(
    jobsRoot,
    {
      schemaVersion: 1,
      id,
      kind: "check",
      state: "failed",
      createdAt: "t",
      host: "h",
      progress: { seq: 2, phase: "failed", lastLine: "exit 1" },
      logPath: "x",
    },
    [{ seq: 2, phase: "output", lastLine: "done", severity: "info" }],
    { exit: 1, diagnostics: [diagnostic], artifacts: [] },
  );
  const outs: string[] = [];
  assert.equal(
    handleRemoteTail({
      jobsRoot,
      jobId: id,
      since: 0,
      writeOut: (t) => outs.push(t),
      writeErr: () => {},
    }),
    0,
  );
  const events = outs.map((l) => RemoteEventSchema.parse(JSON.parse(l) as unknown));
  assert.deepEqual(
    events.map((e) => [e.seq, e.kind]),
    [
      [2, "progress"],
      [3, "diagnostic"],
      [4, "result"],
    ],
  );
  assert.equal(events[1]?.diagnostic?.message, "bad thing");
});

// Class guard (never-settles, terminal arm): for EVERY --since in
// [0, terminalSeq+1] and 0/1/2-diagnostic jobs, each synthetic event
// (diagnostic i, result) is emitted iff its own seq > since. A resume
// landing mid-block (ssh drop after a diagnostic line) must still
// reach the terminal result; suppression keyed to the block's first
// seq wedged that case forever.
test("remote-tail: --since resume sweep over diagnostic block never suppresses terminal (class guard)", () => {
  const mkDiag = (id: string): Diagnostic => ({
    schemaVersion: 1,
    id,
    severity: "error",
    phase: "parse",
    code: "E1",
    message: `bad ${id}`,
    file: "main.rt",
    span: { startLine: 1, startCol: 1, endLine: 1, endCol: 4 },
    origin: "skott",
    raw: "bad",
    compiler: { repo: "r", rev: "a".repeat(40) },
  });
  for (const nDiag of [0, 1, 2]) {
    const root = mkdtempSync(join(tmpdir(), `skott-tail-sweep${nDiag}-`));
    const jobsRoot = join(root, "jobs");
    const id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
    makeJob(
      jobsRoot,
      {
        schemaVersion: 1,
        id,
        kind: "check",
        state: "failed",
        createdAt: "t",
        host: "h",
        progress: { seq: 2, phase: "failed", lastLine: "exit 1" },
        logPath: "x",
      },
      [{ seq: 2, phase: "output", lastLine: "done", severity: "info" }],
      {
        exit: 1,
        diagnostics: Array.from({ length: nDiag }, (_, i) => mkDiag(`d${i}`)),
        artifacts: [],
      },
    );
    const resultSeq = 3 + nDiag;
    for (let since = 0; since <= resultSeq + 1; since++) {
      const outs: string[] = [];
      assert.equal(
        handleRemoteTail({
          jobsRoot,
          jobId: id,
          since,
          writeOut: (t) => outs.push(t),
          writeErr: () => {},
        }),
        0,
      );
      const events = outs.map((l) => RemoteEventSchema.parse(JSON.parse(l) as unknown));
      const pairs = events.map((e) => [e.seq, e.kind] as const);
      const expected: (readonly [number, string])[] = [];
      if (2 > since) expected.push([2, "progress"]);
      for (let i = 0; i < nDiag; i++) if (3 + i > since) expected.push([3 + i, "diagnostic"]);
      if (resultSeq > since) expected.push([resultSeq, "result"]);
      assert.deepEqual(pairs, expected, `nDiag=${nDiag} since=${since}`);
    }
  }
  // Lost terminal: same rule at its own seq (progress seq 1 -> lost seq 2).
  const root = mkdtempSync(join(tmpdir(), "skott-tail-sweep-lost-"));
  const jobsRoot = join(root, "jobs");
  const id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
  makeJob(
    jobsRoot,
    {
      schemaVersion: 1,
      id,
      kind: "check",
      state: "running",
      createdAt: "t",
      host: "h",
      progress: { seq: 1, phase: "running", lastLine: "go" },
      logPath: "x",
      pid: 999999,
    },
    [{ seq: 1, phase: "running", lastLine: "go", severity: "info" }],
  );
  for (const [since, want] of [
    [0, true],
    [1, true],
    [2, false],
    [3, false],
  ] as const) {
    const outs: string[] = [];
    assert.equal(
      handleRemoteTail({
        jobsRoot,
        jobId: id,
        since,
        writeOut: (t) => outs.push(t),
        writeErr: () => {},
      }),
      0,
    );
    assert.equal(
      outs.some((l) => l.includes("JOB_LOST")),
      want,
      `lost since=${since}`,
    );
  }
});

test("remote-run --dry-run with unsafe sessionDir exits 2 (builder throw caught at CLI boundary)", async () => {
  const spec = JSON.stringify({
    command: "check",
    args: ["main.rt"],
    jobId: "J1",
    sessionId: "S1",
    mode: "both",
  });
  const errs: string[] = [];
  const code = await main(["remote-run", "--remote", "skott@h", "--dry-run", spec, "/data/x;id"], {
    cwd: mkdtempSync(join(tmpdir(), "skott-dryrun-")),
    writeOut: () => {},
    writeErr: (t) => errs.push(t),
  });
  assert.equal(code, 2);
  assert.match(errs.join("\n"), /unsafe|session/);
});

test("remote-tail: missing job -> JOB_NOT_FOUND, corrupt job.json -> JOB_CORRUPT (distinct)", () => {
  const root = mkdtempSync(join(tmpdir(), "skott-tail-corrupt-"));
  const jobsRoot = join(root, "jobs");
  const id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
  const missing: string[] = [];
  assert.equal(
    handleRemoteTail({ jobsRoot, jobId: id, writeOut: (t) => missing.push(t), writeErr: () => {} }),
    3,
  );
  assert.equal(
    RemoteEventSchema.parse(JSON.parse(missing[0] ?? "{}") as unknown).error?.code,
    "JOB_NOT_FOUND",
  );
  const dir = join(jobsRoot, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "job.json"), "{corrupt");
  const corrupt: string[] = [];
  assert.equal(
    handleRemoteTail({ jobsRoot, jobId: id, writeOut: (t) => corrupt.push(t), writeErr: () => {} }),
    3,
  );
  const ev = RemoteEventSchema.parse(JSON.parse(corrupt[0] ?? "{}") as unknown);
  assert.equal(ev.error?.code, "JOB_CORRUPT");
  assert.equal(ev.phase, "corrupt");
});

test("remote-tail: dead pid + no result -> JOB_LOST error event (AC4)", () => {
  const root = mkdtempSync(join(tmpdir(), "skott-tail-lost-"));
  const jobsRoot = join(root, "jobs");
  const id = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
  makeJob(
    jobsRoot,
    {
      schemaVersion: 1,
      id,
      kind: "check",
      state: "running",
      createdAt: "t",
      host: "h",
      progress: { seq: 1, phase: "running", lastLine: "go" },
      logPath: "x",
      pid: 999999,
    },
    [{ seq: 1, phase: "running", lastLine: "go", severity: "info" }],
  );
  const outs: string[] = [];
  const code = handleRemoteTail({
    jobsRoot,
    jobId: id,
    since: 0,
    writeOut: (t) => outs.push(t),
    writeErr: () => {},
  });
  assert.equal(code, 0);
  const events = outs.map((l) => RemoteEventSchema.parse(JSON.parse(l) as unknown));
  const lost = events[events.length - 1];
  assert.equal(lost?.kind, "error");
  assert.equal(lost?.error?.code, "JOB_LOST");
});

// AC6: doctor --clean selection + delete guards.
test("doctor --clean: only stale+inactive dirs selected; delete re-proves (AC6)", () => {
  const base = mkdtempSync(join(tmpdir(), "skott-clean-"));
  const old = newSessionId(Date.now() - 8 * 86_400_000);
  const oldActive = newSessionId(Date.now() - 9 * 86_400_000);
  const fresh = newSessionId();
  for (const id of [old, oldActive, fresh]) mkdirSync(join(base, id), { recursive: true });
  // active session: a running job owned by this (live) test process.
  const jobId = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
  makeJob(
    join(base, oldActive, ".skott", "jobs"),
    {
      schemaVersion: 1,
      id: jobId,
      kind: "check",
      state: "running",
      createdAt: "t",
      host: "h",
      progress: { seq: 1, phase: "running", lastLine: "go" },
      logPath: "x",
      pid: process.pid,
    },
    [{ seq: 1, phase: "running", lastLine: "go", severity: "info" }],
  );
  const eightDaysAgo = new Date(Date.now() - 8 * 86_400_000);
  utimesSync(join(base, old), eightDaysAgo, eightDaysAgo);
  const nineDaysAgo = new Date(Date.now() - 9 * 86_400_000);
  utimesSync(join(base, oldActive), nineDaysAgo, nineDaysAgo);
  const infos = scanSessionDirs(base);
  assert.deepEqual(
    selectStaleSessions(infos, Date.now()).map((i) => i.sessionId),
    [old],
  );
  const listed: string[] = [];
  assert.equal(
    handleDoctorCleanList({ baseDir: base, writeOut: (t) => listed.push(t), writeErr: () => {} }),
    0,
  );
  assert.equal(listed.length, 1);
  assert.equal(JSON.parse(listed[0] ?? "{}").sessionId, old);
  const deleted: string[] = [];
  assert.equal(
    handleDoctorCleanDelete({
      baseDir: base,
      ids: [old, oldActive, fresh, "../evil", "not-a-ulid"],
      writeOut: (t) => deleted.push(t),
      writeErr: () => {},
    }),
    0,
  );
  assert.equal(
    existsSync(join(base, old)),
    false,
    "stale inactive deleted after (simulated) confirmation pass",
  );
  assert.equal(existsSync(join(base, oldActive)), true, "active job dir never deleted");
  assert.equal(existsSync(join(base, fresh)), true, "fresh dir never deleted");
  const outcomes = deleted.map((l) => JSON.parse(l) as { sessionId: string; deleted: boolean });
  assert.deepEqual(
    outcomes.map((o) => o.deleted),
    [true, false, false, false, false],
  );
});

test("doctor --clean local flow: no confirmation deletes nothing (AC6)", async () => {
  const calls: string[][] = [];
  const staleId = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
  const fakeSsh = async (_host: string, argv: readonly string[]): Promise<RemoteRunResult> => {
    calls.push([...argv]);
    if (argv.includes("--list-only"))
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          sessionId: staleId,
          path: `/data/skott-run/${staleId}`,
          ageDays: 9,
          active: false,
        }),
        stderr: "",
      };
    return {
      exitCode: 0,
      stdout: JSON.stringify({ sessionId: staleId, deleted: true }),
      stderr: "",
    };
  };
  const declined = await runDoctorCleanRemote({
    host: "skott@h",
    baseDir: "/data/skott-run",
    confirm: () => false,
    seams: { sshRun: fakeSsh },
    writeOut: () => {},
    writeErr: () => {},
  });
  assert.equal(declined, 0);
  assert.equal(calls.length, 1, "only the list call happened");
  const confirmed = await runDoctorCleanRemote({
    host: "skott@h",
    baseDir: "/data/skott-run",
    confirm: () => true,
    seams: { sshRun: fakeSsh },
    writeOut: () => {},
    writeErr: () => {},
  });
  assert.equal(confirmed, 0);
  assert.equal(calls.length, 3);
  assert.ok(calls[2]?.includes("--delete-only") && calls[2]?.includes(staleId));
});

test("argv: --since validated, --clean/--session/--job parsed (AC1/AC6)", () => {
  assert.throws(() => parseArgv(["remote-tail", "--since", "-1"]), /--since/);
  assert.throws(() => parseArgv(["remote-tail", "--since", "abc"]), /--since/);
  const parsed = parseArgv(["remote-tail", "--since", "7", "--session", "S1", "--job", "J1"]);
  assert.equal(parsed.since, 7);
  assert.equal(parsed.session, "S1");
  assert.equal(parsed.job, "J1");
  assert.equal(parseArgv(["doctor", "--clean"]).clean, true);
});

test("remote session: JOB_LOST tail event -> exit 3 (AC4)", async () => {
  const ev = (seq: number, extra: object) =>
    JSON.stringify({ seq, ts: "2026-01-01T00:00:00.000Z", jobId: "J", ...extra });
  const code = await runRemoteSession(
    sessionOpts({
      seams: {
        sshRun: async (_host, argv) => {
          if (argv.includes("version"))
            return { exitCode: 0, stdout: '{"version":"0.1.0","schemaVersion":1}', stderr: "" };
          if (argv.includes("remote-run"))
            return { exitCode: 0, stdout: ev(0, { kind: "progress" }), stderr: "" };
          return {
            exitCode: 0,
            stdout: ev(5, {
              kind: "error",
              error: { code: "JOB_LOST", message: "gone", retryable: false },
            }),
            stderr: "",
          };
        },
        rsyncRun: async (): Promise<RemoteRunResult> => ({ exitCode: 0, stdout: "", stderr: "" }),
      },
    }),
  );
  assert.equal(code, 3);
});

// BE-FAILPATH-SWEEP wedge regressions: a permanently absent job and an
// all-malformed tail stream must SETTLE exit 3 within the failure bound,
// never poll forever (Promise.race turns a regression into a failure,
// not a hang). Each poll outcome below used to reset the failure counter.
async function withTimeout<T>(p: Promise<T>, ms = 5000): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_r, rej) =>
      setTimeout(() => rej(new Error("session did not settle (poll wedge)")), ms),
    ),
  ]);
}

test("remote session: permanent JOB_NOT_FOUND tail settles exit 3 within bound (wedge regression)", async () => {
  const ev = (seq: number, extra: object) =>
    JSON.stringify({ seq, ts: "2026-01-01T00:00:00.000Z", jobId: "J", ...extra });
  let tailCalls = 0;
  const errs: string[] = [];
  const code = await withTimeout(
    runRemoteSession(
      sessionOpts({
        writeErr: (t) => errs.push(t),
        seams: {
          sshRun: async (_host, argv) => {
            if (argv.includes("version"))
              return { exitCode: 0, stdout: '{"version":"0.1.0","schemaVersion":1}', stderr: "" };
            if (argv.includes("remote-run"))
              return { exitCode: 0, stdout: ev(0, { kind: "progress" }), stderr: "" };
            tailCalls++;
            return {
              exitCode: 3,
              stdout: ev(0, {
                kind: "error",
                phase: "not-found",
                error: { code: "JOB_NOT_FOUND", message: "gone", retryable: false },
              }),
              stderr: "",
            };
          },
          rsyncRun: async (): Promise<RemoteRunResult> => ({ exitCode: 0, stdout: "", stderr: "" }),
        },
      }),
    ),
  );
  assert.equal(code, 3);
  assert.ok(tailCalls > 1 && tailCalls <= 31, `bounded retries, got ${tailCalls}`);
  assert.match(errs.join("\n"), /JOB_NOT_FOUND/);
});

test("remote session: all-malformed tail lines settle exit 3 within bound (wedge regression)", async () => {
  let tailCalls = 0;
  const code = await withTimeout(
    runRemoteSession(
      sessionOpts({
        seams: {
          sshRun: async (_host, argv) => {
            if (argv.includes("version"))
              return { exitCode: 0, stdout: '{"version":"0.1.0","schemaVersion":1}', stderr: "" };
            if (argv.includes("remote-run")) return { exitCode: 0, stdout: "", stderr: "" };
            tailCalls++;
            return { exitCode: 0, stdout: "not json\n{broken\n", stderr: "" };
          },
          rsyncRun: async (): Promise<RemoteRunResult> => ({ exitCode: 0, stdout: "", stderr: "" }),
        },
      }),
    ),
  );
  assert.equal(code, 3);
  assert.ok(tailCalls > 1 && tailCalls <= 31, `bounded retries, got ${tailCalls}`);
});

test("remote session: JOB_CORRUPT tail settles exit 3 within bound (wedge regression)", async () => {
  const ev = (seq: number, extra: object) =>
    JSON.stringify({ seq, ts: "2026-01-01T00:00:00.000Z", jobId: "J", ...extra });
  let tailCalls = 0;
  const code = await withTimeout(
    runRemoteSession(
      sessionOpts({
        seams: {
          sshRun: async (_host, argv) => {
            if (argv.includes("version"))
              return { exitCode: 0, stdout: '{"version":"0.1.0","schemaVersion":1}', stderr: "" };
            if (argv.includes("remote-run")) return { exitCode: 0, stdout: "", stderr: "" };
            tailCalls++;
            return {
              exitCode: 3,
              stdout: ev(0, {
                kind: "error",
                phase: "corrupt",
                error: { code: "JOB_CORRUPT", message: "corrupt", retryable: false },
              }),
              stderr: "",
            };
          },
          rsyncRun: async (): Promise<RemoteRunResult> => ({ exitCode: 0, stdout: "", stderr: "" }),
        },
      }),
    ),
  );
  assert.equal(code, 3);
  assert.ok(tailCalls > 1 && tailCalls <= 31, `bounded retries, got ${tailCalls}`);
});

// ssh-token class: metachars in any builder token throw BEFORE ssh joins
// argv into a remote shell line; the proxy/session entry points refuse too.
test("ssh argv tokens: shell metacharacters throw in every builder (ssh-token regression)", () => {
  assert.throws(() => buildSshArgs("skott@h", ["skott", "x;id"]));
  assert.throws(() => buildSshArgs("skott@h", ["skott", "$(id)"]));
  assert.throws(() => buildRemoteTailSshArgs("skott@h", "/data/skott-run/S1;id", "J1", 0));
  assert.throws(() => buildRemoteTailSshArgs("skott@h", "/data/skott-run/S1", "J1`id`", 0));
  assert.throws(() => buildRemoteTailSshArgs("skott@h", "relative/path", "J1", 0));
  assert.throws(() => buildRemoteTailSshArgs("skott@h", "/data/../etc", "J1", 0));
  assert.throws(() => buildRemoteTailSshArgs("skott@h", "/data/skott-run/S1", "J1", -1));
  assert.throws(() =>
    buildRemoteRunSshArgs(
      "skott@h",
      { command: "check", args: ["main.rt"], jobId: "J1", sessionId: "S1", mode: "both" },
      "/data/x|id",
    ),
  );
  assert.throws(() => buildDoctorCleanDeleteSshArgs("skott@h", "/data/skott-run", ["x;id"]));
  assert.throws(() => buildDoctorCleanDeleteSshArgs("skott@h", "/data/skott-run", ["not-a-ulid"]));
});

test("remote-tail proxy: metachar sessionDir/jobId refused exit 2 before transport", async () => {
  const { runRemoteTailProxy } = await import("../src/remote.ts");
  let called = 0;
  const code = await runRemoteTailProxy({
    host: "skott@h",
    sessionDir: "/data/x;id",
    jobId: "J1",
    seams: {
      sshRun: async () => {
        called++;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    },
    writeOut: () => {},
    writeErr: () => {},
  });
  assert.equal(code, 2);
  assert.equal(called, 0);
});

test("pin reader: missing skott.toml logs one plain line (no stack), config defaults (MAIN verify)", async () => {
  const { readRemoteConfig, readRemoteCpuset } = await import("../src/pin.ts");
  const root = mkdtempSync(join(tmpdir(), "skott-notoml-"));
  const origError = console.error;
  const lines: string[] = [];
  console.error = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    assert.deepEqual(readRemoteConfig(root), {
      host: null,
      runHost: null,
      dir: "/data/skott-run",
      cpuset: null,
      outputRoot: null,
    });
    assert.equal(readRemoteCpuset(root), null);
  } finally {
    console.error = origError;
  }
  assert.equal(lines.length, 2, "one line per missing-file read");
  for (const line of lines) {
    assert.ok(
      !line.includes("ENOENT") && !line.includes("at ") && !line.includes("Error:"),
      `no stack in: ${line}`,
    );
    assert.match(line, /no readable skott\.toml/);
  }
});

test("E06-S03: buildInnerRunSpec bake — inner `skott bake --local` argv, proofs/ RW bind only for bake", () => {
  const bake = buildInnerRunSpec(
    {
      command: "bake",
      args: ["site/src/data/samples/twice.skott"],
      jobId: "J1",
      sessionId: "S1",
      mode: "proved",
    },
    "/data/skott-run/S1",
  );
  assert.equal(bake.command, "bake");
  assert.deepEqual(bake.argv.slice(-3), ["bake", "site/src/data/samples/twice.skott", "--local"]);
  assert.ok(
    (bake.readWriteBinds ?? []).includes("/data/skott-run/S1/proofs"),
    "bake writes proofs/ into the session dir",
  );
  const check = buildInnerRunSpec(
    { command: "check", args: ["main.rt"], jobId: "J1", sessionId: "S1", mode: "proved" },
    "/data/skott-run/S1",
  );
  assert.ok(
    !(check.readWriteBinds ?? []).includes("/data/skott-run/S1/proofs"),
    "proofs/ bind stays bake-only",
  );
});

test("E06-S03: pullRemoteProofs pulls <session>/proofs into the local root via the fixed rsync seam", async () => {
  const seen: string[] = [];
  const res = await pullRemoteProofs({
    host: "skott@192.168.1.40",
    remoteSessionDir: "/data/skott-run/S1",
    localProofsDir: "/work/proj",
    seams: {
      rsyncPullRun: async (host: string, remoteFile: string) => {
        seen.push(`${host}:${remoteFile}`);
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    },
  });
  assert.equal(res.exitCode, 0);
  assert.deepEqual(seen, ["skott@192.168.1.40:/data/skott-run/S1/proofs"]);
  assert.throws(
    () =>
      pullRemoteProofs({
        host: "skott@192.168.1.40",
        remoteSessionDir: "relative/path",
        localProofsDir: "/work/proj",
      }),
    /safe absolute path/,
    "unsafe remote session dir refused before any pull",
  );
});

test("pin reader: [remote].outputRoot parsed + normalized; unsafe values throw (SPK6)", async () => {
  const { readRemoteConfig } = await import("../src/pin.ts");
  const root = mkdtempSync(join(tmpdir(), "skott-outroot-"));
  writeFileSync(
    join(root, "skott.toml"),
    '[remote]\nhost = "skott@192.168.1.40"\noutputRoot = "/data/skott-run/spk6-claude-root/"\n',
  );
  assert.equal(
    readRemoteConfig(root).outputRoot,
    "/data/skott-run/spk6-claude-root",
    "trailing slash stripped",
  );
  for (const bad of ["relative/path", "/data/../etc", "/data/x;rm"]) {
    writeFileSync(join(root, "skott.toml"), `[remote]\noutputRoot = "${bad}"\n`);
    assert.throws(() => readRemoteConfig(root), /outputRoot/, `refused: ${bad}`);
  }
});

test("local linux check ignores invalid [remote] config with a warning, not exit 2", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-localcfg-"));
  writeFileSync(join(root, "skott.toml"), '[remote]\nhost = "bad;host"\n');
  writeFileSync(join(root, "main.rt"), "fn main() {}");
  const errs: string[] = [];
  const code = await main(["check", "main.rt"], {
    platform: "linux",
    cwd: root,
    gate: fakeGate({ sandboxAvailable: () => false }),
    writeOut: () => {},
    writeErr: (t) => errs.push(t),
  });
  assert.match(errs.join("\n"), /warning: invalid \[remote\] config ignored/);
  assert.notEqual(code, 2, "config error must not exit 2 on a purely local run");
});
