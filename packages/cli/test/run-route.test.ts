import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { JobSpecSchema, VersionInfoSchema } from "../../protocol/src/index.ts";
import {
  defaultGateSeams,
  kernelAtLeastRunFloor,
  type GateSeams,
} from "../../policy-sandbox/src/index.ts";
import { main } from "../src/index.ts";
import {
  buildInnerRunSpec,
  buildRsyncPullArgs,
  runRoutedRun,
  type RemoteRunResult,
  type RemoteTransportSeams,
} from "../src/remote.ts";

const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";
const LOCAL_VERSION = VersionInfoSchema.parse({ version: "0.1.0", schemaVersion: 1 });
const BUILD_HOST = "skott@192.168.1.40";
const RUN_HOST = "skott@192.168.1.141";
const BUILD_SESSION = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const BUILD_JOB = "01ARZ3NDEKTSV4RRFFQ69G5FB0";
const RUN_SESSION = "01ARZ3NDEKTSV4RRFFQ69G5FC0";
const RUN_JOB = "01ARZ3NDEKTSV4RRFFQ69G5FD0";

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

interface RoutedFakes {
  seams: RemoteTransportSeams;
  pullCalls: { host: string; remoteFile: string; localDir: string }[];
  pushCalls: { localPaths: readonly string[]; host: string; remoteDir: string }[];
  runJobSpecs: { host: string; args: string[] }[];
  runLaunches: number;
}

function routedFakes(opts: { runKernel?: string; runExit?: number } = {}): RoutedFakes {
  const pullCalls: RoutedFakes["pullCalls"] = [];
  const pushCalls: RoutedFakes["pushCalls"] = [];
  const runJobSpecs: RoutedFakes["runJobSpecs"] = [];
  let runLaunches = 0;
  const ev = (seq: number, extra: object) =>
    JSON.stringify({ seq, ts: "2026-01-01T00:00:00.000Z", ...extra });
  const seams: RemoteTransportSeams = {
    sshRun: async (host, argv): Promise<RemoteRunResult> => {
      const a = [...argv];
      if (a.includes("version"))
        return { exitCode: 0, stdout: '{"version":"0.1.0","schemaVersion":1}', stderr: "" };
      if (a.includes("remote-env"))
        return {
          exitCode: 0,
          stdout: '{"SKOTT_COMPILER_TREE":"/data/skott-run/e02s07/tree/rattle"}\n',
          stderr: "",
        };
      if (a.includes("uname"))
        return { exitCode: 0, stdout: `${opts.runKernel ?? "7.0.0-29-generic"}\n`, stderr: "" };
      if (a.includes("remote-run")) {
        const token = a[a.indexOf("remote-run") + 1] ?? "";
        const spec = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as {
          command: string;
          args: string[];
          jobId: string;
          sessionId: string;
        };
        if (host === RUN_HOST) {
          runLaunches++;
          runJobSpecs.push({ host, args: spec.args });
          assert.equal(spec.command, "run");
        }
        return {
          exitCode: 0,
          stdout: ev(0, {
            kind: "progress",
            jobId: spec.jobId,
            sessionId: spec.sessionId,
            phase: "started",
          }),
          stderr: "",
        };
      }
      if (a.includes("remote-tail")) {
        const jobIdx = a.indexOf("--job");
        const jobId = a[jobIdx + 1] ?? "J";
        const isRun = jobId === RUN_JOB;
        return {
          exitCode: 0,
          stdout: ev(9, {
            kind: "result",
            jobId,
            phase: "succeeded",
            result: { exit: isRun ? (opts.runExit ?? 0) : 0, diagnostics: [], artifacts: [] },
          }),
          stderr: "",
        };
      }
      throw new Error(`unexpected ssh argv to ${host}: ${a.join(" ")}`);
    },
    rsyncRun: async (localPaths, host, remoteDir) => {
      pushCalls.push({ localPaths, host, remoteDir });
      return { exitCode: 0, stdout: "", stderr: "" };
    },
    rsyncPullRun: async (host, remoteFile, localDir) => {
      pullCalls.push({ host, remoteFile, localDir });
      // Simulate the pull landing the artefact in the local dir.
      writeFileSync(join(localDir, basename(remoteFile)), "fake-elf-artefact");
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  };
  return {
    seams,
    pullCalls,
    pushCalls,
    runJobSpecs,
    get runLaunches() {
      return runLaunches;
    },
  } as RoutedFakes;
}

test("cli internal remote-env: prints only SKOTT_COMPILER_TREE, exit 0 (routed-run probe, outside policy allow-list)", async () => {
  const outs: string[] = [];
  const code = await main(["remote-env"], {
    platform: "linux",
    env: { SKOTT_COMPILER_TREE: "/data/skott-run/e02s07/tree/rattle", PATH: "/usr/bin:/bin" },
    writeOut: (t) => outs.push(t),
    writeErr: () => {},
  });
  assert.equal(code, 0);
  assert.deepEqual(outs, ['{"SKOTT_COMPILER_TREE":"/data/skott-run/e02s07/tree/rattle"}']);
});

test("kernel floor: 6.18 parsing is fail-closed (AC3)", () => {
  assert.ok(kernelAtLeastRunFloor("7.0.0-29-generic"));
  assert.ok(kernelAtLeastRunFloor("6.18.0"));
  assert.ok(!kernelAtLeastRunFloor("6.17.9"));
  assert.ok(!kernelAtLeastRunFloor("5.15.0-208-generic"));
  assert.ok(!kernelAtLeastRunFloor("not-a-kernel"));
  assert.ok(!kernelAtLeastRunFloor(""));
});

test("run route: builds on r38, pulls artefact to the local client, pushes to r141, runs there (AC3)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-run-route-"));
  const fakes = routedFakes();
  const errs: string[] = [];
  const outs: string[] = [];
  const code = await runRoutedRun({
    buildHost: BUILD_HOST,
    runHost: RUN_HOST,
    remoteDirBase: "/data/skott-run",
    sourcePath: "main.rt",
    projectRoot: root,
    localVersion: LOCAL_VERSION,
    writeOut: (t) => outs.push(t),
    writeErr: (t) => errs.push(t),
    seams: fakes.seams,
    pollMs: 1,
    sessionId: RUN_SESSION,
    jobId: RUN_JOB,
    buildSessionId: BUILD_SESSION,
    buildJobId: BUILD_JOB,
  });
  assert.equal(code, 0);
  const log = errs.join("\n");
  assert.match(log, /routing to run host skott@192\.168\.1\.141/);
  assert.match(
    log,
    /pull: rsync skott@192\.168\.1\.40:\/data\/skott-run\/e02s07\/tree\/rattle\/bazel-bin\/tests\/skott_e02s07\/main\/main/,
  );
  assert.match(
    log,
    /push: rsync .* -> skott@192\.168\.1\.141:\/data\/skott-run\/01ARZ3NDEKTSV4RRFFQ69G5FC0\//,
  );
  const artefactPulls = fakes.pullCalls.filter((p) => p.remoteFile.includes("bazel-bin"));
  assert.equal(
    artefactPulls.length,
    1,
    "exactly one artefact pull (the build session's result.json fetch is separate)",
  );
  assert.equal(
    artefactPulls[0]?.host,
    BUILD_HOST,
    "pull comes FROM the build host to the local client",
  );
  assert.match(artefactPulls[0]?.remoteFile ?? "", /\/bazel-bin\/tests\/skott_e02s07\/main\/main$/);
  const runPushes = fakes.pushCalls.filter((p) => p.host === RUN_HOST);
  assert.equal(
    runPushes.length,
    1,
    "exactly one push to the run host (the build session's project sync goes to the build host)",
  );
  assert.equal(runPushes[0]?.remoteDir, `/data/skott-run/${RUN_SESSION}`);
  assert.equal(fakes.runLaunches, 1);
  assert.deepEqual(fakes.runJobSpecs[0]?.args, [`/data/skott-run/${RUN_SESSION}/main`]);
  // The local pull really materialised the artefact under .skott/run/<session>.
  assert.ok(existsSync(join(root, ".skott", "run", RUN_SESSION, "main")));
});

test("run route: run host below the 6.18 kernel floor is refused before launch (AC3)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-run-floor-"));
  const fakes = routedFakes({ runKernel: "5.15.0-208-generic" });
  const errs: string[] = [];
  const code = await runRoutedRun({
    buildHost: BUILD_HOST,
    runHost: RUN_HOST,
    remoteDirBase: "/data/skott-run",
    sourcePath: "main.rt",
    projectRoot: root,
    localVersion: LOCAL_VERSION,
    writeErr: (t) => errs.push(t),
    seams: fakes.seams,
    pollMs: 1,
    sessionId: RUN_SESSION,
    jobId: RUN_JOB,
    buildSessionId: BUILD_SESSION,
    buildJobId: BUILD_JOB,
  });
  assert.equal(code, 3);
  assert.match(errs.join("\n"), /below the 6\.18 floor/);
  assert.equal(fakes.runLaunches, 0, "nothing launches on a below-floor run host");
});

test("run route via main(): kernel 5.15 client routes to [remote].runHost and says so (AC3)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-run-main-"));
  writeFileSync(
    join(root, "skott.toml"),
    `[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "${REV}"\nsha256 = "${"0".repeat(64)}"\n[remote]\nhost = "${BUILD_HOST}"\nrunHost = "${RUN_HOST}"\ndir = "/data/skott-run"\n`,
  );
  writeFileSync(join(root, "main.rt"), "fn main() {}");
  const fakes = routedFakes();
  const errs: string[] = [];
  const code = await main(["run", "main.rt"], {
    platform: "linux",
    kernelRelease: "5.15.0-208-generic",
    cwd: root,
    gate: fakeGate(),
    runTransport: fakes.seams,
    remotePollMs: 1,
    writeOut: () => {},
    writeErr: (t) => errs.push(t),
  });
  assert.equal(code, 0);
  assert.match(errs.join("\n"), /routing to run host skott@192\.168\.1\.141/);
  assert.equal(fakes.runLaunches, 1);
});

test("run route: build failure on the build host propagates its code, nothing is pushed (AC3)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-run-buildfail-"));
  const fakes = routedFakes();
  // Build session tail reports exit 1 (proof failed).
  const orig = fakes.seams.sshRun!;
  fakes.seams.sshRun = async (host, argv, limits) => {
    if (host === BUILD_HOST && [...argv].includes("remote-tail")) {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          seq: 9,
          ts: "2026-01-01T00:00:00.000Z",
          kind: "result",
          jobId: BUILD_JOB,
          phase: "failed",
          result: { exit: 1, diagnostics: [], artifacts: [] },
        }),
        stderr: "",
      };
    }
    return orig(host, argv, limits);
  };
  const code = await runRoutedRun({
    buildHost: BUILD_HOST,
    runHost: RUN_HOST,
    remoteDirBase: "/data/skott-run",
    sourcePath: "main.rt",
    projectRoot: root,
    localVersion: LOCAL_VERSION,
    writeErr: () => {},
    seams: fakes.seams,
    pollMs: 1,
    sessionId: RUN_SESSION,
    jobId: RUN_JOB,
    buildSessionId: BUILD_SESSION,
    buildJobId: BUILD_JOB,
  });
  assert.equal(code, 1);
  assert.equal(
    fakes.pushCalls.filter((p) => p.host === RUN_HOST).length,
    0,
    "nothing pushed to the run host",
  );
  assert.equal(fakes.runLaunches, 0);
});

test("run route: programme exit is mapped into the CLI table at the routed sink — 7→1, 2→2, 3→3, 4→4, 0→0 (AC1 HIGH-1)", async () => {
  for (const [runExit, expected] of [
    [7, 1],
    [2, 2],
    [3, 3],
    [4, 4],
    [0, 0],
    [1, 1],
  ] as const) {
    const root = mkdtempSync(join(tmpdir(), "skott-run-exitmap-"));
    const fakes = routedFakes({ runExit });
    const code = await runRoutedRun({
      buildHost: BUILD_HOST,
      runHost: RUN_HOST,
      remoteDirBase: "/data/skott-run",
      sourcePath: "main.rt",
      projectRoot: root,
      localVersion: LOCAL_VERSION,
      writeOut: () => {},
      writeErr: () => {},
      seams: fakes.seams,
      pollMs: 1,
      sessionId: RUN_SESSION,
      jobId: RUN_JOB,
      buildSessionId: BUILD_SESSION,
      buildJobId: BUILD_JOB,
    });
    assert.equal(code, expected, `programme exit ${runExit} must map to CLI ${expected}`);
  }
});

test("buildInnerRunSpec: run jobs carry the run host role (no Bazel probe on r141) (AC3)", () => {
  const spec = buildInnerRunSpec(
    {
      command: "run",
      args: ["/data/skott-run/S1/main"],
      jobId: "J1",
      sessionId: "S1",
      mode: "both",
    },
    "/data/skott-run/S1",
  );
  assert.equal(spec.hostRole, "run");
  assert.deepEqual(spec.argv, ["/data/skott-run/S1/main"]);
  const check = buildInnerRunSpec(
    { command: "check", args: ["main.rt"], jobId: "J1", sessionId: "S1", mode: "both" },
    "/data/skott-run/S1",
  );
  assert.equal(check.hostRole, undefined, "check/build keep the build role");
});

test("JobSpec.outputRoot (SPK6): per-job SKOTT_OUTPUT_USER_ROOT override, schema-validated (AC2)", () => {
  const parsed = JobSpecSchema.parse({
    command: "build",
    args: ["todo.skott"],
    jobId: "J1",
    sessionId: "S1",
    mode: "proved",
    outputRoot: "/data/skott-run/spk6-claude-root",
  });
  assert.equal(parsed.outputRoot, "/data/skott-run/spk6-claude-root");
  for (const bad of ["relative/path", "/data/../etc", "/data/x;rm -rf /", "/data/x y"]) {
    assert.equal(
      JobSpecSchema.safeParse({
        command: "build",
        args: ["todo.skott"],
        jobId: "J1",
        sessionId: "S1",
        mode: "proved",
        outputRoot: bad,
      }).success,
      false,
      `unsafe outputRoot refused: ${bad}`,
    );
  }
  const prev = process.env.SKOTT_OUTPUT_USER_ROOT;
  process.env.SKOTT_OUTPUT_USER_ROOT = "/data/skott-run/shared-default";
  try {
    const spec = buildInnerRunSpec(parsed, "/data/skott-run/S1");
    assert.equal(
      spec.env.SKOTT_OUTPUT_USER_ROOT,
      "/data/skott-run/spk6-claude-root",
      "JobSpec knob wins over the host-passed default for this job only",
    );
    assert.ok(
      spec.readWriteBinds.includes("/data/skott-run/spk6-claude-root"),
      "knob root is RW-bound for the inner build",
    );
    const plain = buildInnerRunSpec(
      { command: "build", args: ["todo.skott"], jobId: "J1", sessionId: "S1", mode: "proved" },
      "/data/skott-run/S1",
    );
    assert.equal(
      plain.env.SKOTT_OUTPUT_USER_ROOT,
      "/data/skott-run/shared-default",
      "absent knob keeps the host-passed default (unchanged behavior)",
    );
  } finally {
    if (prev === undefined) delete process.env.SKOTT_OUTPUT_USER_ROOT;
    else process.env.SKOTT_OUTPUT_USER_ROOT = prev;
  }
});

test("rsync pull argv: fixed safe ssh options ride the wrapper (AC3)", () => {
  const argv = buildRsyncPullArgs(
    BUILD_HOST,
    "/data/skott-run/e02s07/tree/rattle/bazel-bin/x",
    "/tmp/out",
  );
  assert.match(argv.join(" "), /BatchMode=yes/, "BatchMode rides the fixed -e ssh string");
  assert.equal(
    argv[argv.length - 2],
    `${BUILD_HOST}:/data/skott-run/e02s07/tree/rattle/bazel-bin/x`,
  );
});
