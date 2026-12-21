import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  defaultGateSeams,
  resetUnsafeConfirmationForTests,
  type GateSeams,
} from "../../policy-sandbox/src/index.ts";
import {
  checkSources,
  compilerAdapterForRev,
  computeCanonicalManifestHash,
  ensureCompiler,
  generateCrateFiles,
  rattleAnthropicAdapter,
  runDoctor,
  type CheckOptions,
  type DoctorSeams,
  type SandboxRunner,
} from "../src/index.ts";

const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";

test("ensure: a workspace-root-shaped tree seeds build/rattle (backlog (c); pre-fix path was <ws>/rattle/build/rattle)", async () => {
  const ws = mkdtempSync(join(tmpdir(), "skott-ws-seed-"));
  writeFileSync(join(ws, "MODULE.bazel"), "");
  mkdirSync(join(ws, "build"), { recursive: true });
  writeFileSync(join(ws, "build", "rattle"), "fake built compiler\n");
  writeFileSync(join(ws, "src.txt"), "src\n");
  const home = mkdtempSync(join(tmpdir(), "skott-seed-home-"));
  const sha = await computeCanonicalManifestHash(ws);
  const pin = { repo: "https://github.com/anthropics/rattle", rev: REV, sha256: sha };
  const result = await ensureCompiler(pin, {
    treeDir: ws,
    homeDir: home,
    yes: true,
    log: () => {},
  });
  assert.equal(result.cacheHit, false);
  assert.ok(result.binary !== null && existsSync(result.binary), "seeded binary verified in cache");
  assert.equal(readFileSync(result.binary ?? "", "utf8"), "fake built compiler\n");
});

test("CompilerAdapter registration: supports true only for the pinned rev range (AC4)", () => {
  assert.equal(rattleAnthropicAdapter.id, "rattle-anthropic");
  assert.equal(rattleAnthropicAdapter.supports(REV), true);
  assert.equal(rattleAnthropicAdapter.supports("3237c149" + "0".repeat(32)), true);
  assert.equal(rattleAnthropicAdapter.supports("3237c149" + "0".repeat(31)), false, "short rev");
  assert.equal(rattleAnthropicAdapter.supports("main"), false, "branch name");
  assert.equal(rattleAnthropicAdapter.supports("0000000000000000000000000000000000000000"), false);
  assert.equal(rattleAnthropicAdapter.supports(REV.toUpperCase()), false);
  assert.equal(compilerAdapterForRev(REV)?.id, "rattle-anthropic");
  assert.equal(compilerAdapterForRev("0".repeat(40)), null);
});

test("adapter parseDiagnostics reuses the per-rev parser (AC4)", () => {
  const text =
    "error: expected `i64`, found `bool`\n  --> tests/x/src/main.rt:42:5\n   |\n42 | left + true\n   |        ^^^^\nfound 1 error\n";
  const diags = rattleAnthropicAdapter.parseDiagnostics(REV, text);
  assert.equal(diags[0]?.code, "RATTLE-TYPE-BORROW");
});

function fakeRunner(results: Record<string, number>): { runner: SandboxRunner; calls: string[][] } {
  const calls: string[][] = [];
  const runner: SandboxRunner = async (spec) => {
    calls.push([...spec.argv]);
    const target = spec.argv[spec.argv.length - 1] ?? "";
    const code = results[target] ?? 0;
    return {
      exitCode: code,
      stdout: "",
      stderr:
        code === 0
          ? ""
          : "error: expected `i64`, found `bool`\n  --> src/main.rt:1:1\n   |\n1 | x\n   | ^\nfound 1 error\n",
    };
  };
  return { runner, calls };
}

function checkOpts(runner: SandboxRunner, tree: string): CheckOptions {
  // E02-S08 backlog (d): the adapter now refuses trees without
  // MODULE.bazel before spawning — fixture trees are workspaces.
  if (!existsSync(join(tree, "MODULE.bazel"))) writeFileSync(join(tree, "MODULE.bazel"), "");
  return {
    rev: REV,
    compilerTree: tree,
    bazelPath: "/fake/bazel",
    outputUserRoot: "/fake/bazel-root",
    projectRoot: tree,
    actor: "cli",
    runner,
  };
}

test("check: .rt and .rs take the same generated wrapper, unproved then proved, both columns kept (AC6)", async () => {
  const tree = mkdtempSync(join(tmpdir(), "skott-check-"));
  const { runner, calls } = fakeRunner({});
  const result = await rattleAnthropicAdapter.check(
    [
      { path: "main.rt", content: "rt body", aux: [{ path: "proofs/Lib.antt", content: "pub x" }] },
      { path: "temporaries/main.rs", content: "rs body" },
    ],
    checkOpts(runner, tree),
  );
  assert.equal(result.accepted, true);
  assert.equal(result.rows.length, 2);
  for (const row of result.rows) {
    assert.equal(row.unproved?.ok, true, row.source);
    assert.equal(row.proved?.ok, true, row.source);
    assert.equal(row.verdict, "accepted");
  }
  // Order: unproved target before proved target, per source.
  const targets = calls.map((c) => c[c.length - 1] ?? "");
  assert.match(targets[0] ?? "", /_unproved$/);
  assert.match(targets[1] ?? "", /:main$/);
  assert.match(targets[2] ?? "", /_unproved$/);
  assert.match(targets[3] ?? "", /:main_2$/); // second "main" source deduped to main_2
  // Both crates generated under the same wrapper dir.
  assert.ok(existsSync(join(tree, "tests", "skott_e02s07", "main", "src", "main.rt")));
  assert.equal(
    readFileSync(join(tree, "tests", "skott_e02s07", "main", "proofs", "Lib.antt"), "utf8"),
    "pub x",
  );
  assert.ok(existsSync(join(tree, "tests", "skott_e02s07", "main_2", "src", "main.rs")));
  const rsBuild = readFileSync(
    join(tree, "tests", "skott_e02s07", "main_2", "BUILD.bazel"),
    "utf8",
  );
  assert.match(rsBuild, /proved = False/);
  assert.match(rsBuild, /root = "src\/main\.rs"/);
});

test("check: a program passing unproved and failing proved is rejected, both columns shown (AC6)", async () => {
  const tree = mkdtempSync(join(tmpdir(), "skott-check-"));
  const { runner } = fakeRunner({ "//tests/skott_e02s07/main:main": 1 });
  const result = await checkSources([{ path: "main.rt", content: "x" }], checkOpts(runner, tree));
  assert.equal(result.accepted, false);
  const row = result.rows[0];
  assert.equal(row?.unproved?.ok, true);
  assert.equal(row?.proved?.ok, false);
  assert.equal(row?.verdict, "rejected");
  assert.equal(row?.proved?.diagnostics[0]?.code, "RATTLE-TYPE-BORROW");
});

test("check: an .rs source is accepted only when the proved column passes (AC6)", async () => {
  const tree = mkdtempSync(join(tmpdir(), "skott-check-"));
  const { runner } = fakeRunner({
    "//tests/skott_e02s07/main:main_unproved": 0,
    "//tests/skott_e02s07/main:main": 1,
  });
  const result = await checkSources([{ path: "main.rs", content: "x" }], checkOpts(runner, tree));
  assert.equal(result.rows[0]?.kind, "rs");
  assert.equal(result.rows[0]?.verdict, "rejected");
  const files = generateCrateFiles("demo", "rs", "body");
  assert.equal(files.sourceRelPath, "src/main.rs");
  await assert.rejects(
    checkSources([{ path: "main.txt", content: "" }], checkOpts(runner, tree)),
    /only \.rt and \.rs/,
  );
});

test("check: a refused gate (actor mcp) authorizes BEFORE generating — compiler tree untouched (round-2 regression)", async () => {
  resetUnsafeConfirmationForTests();
  const tree = mkdtempSync(join(tmpdir(), "skott-check-refused-"));
  writeFileSync(join(tree, "MODULE.bazel"), ""); // workspace fixture (backlog (d))
  const seams: GateSeams = {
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
  };
  await assert.rejects(
    checkSources([{ path: "main.rt", content: "x" }], {
      rev: REV,
      compilerTree: tree,
      bazelPath: "/fake/bazel",
      outputUserRoot: "/fake/bazel-root",
      projectRoot: tree,
      actor: "mcp",
      unsafeNoSandbox: true,
      seams,
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal((error as { exitCode?: number }).exitCode, 4);
      return true;
    },
  );
  assert.equal(
    existsSync(join(tree, "tests", "skott_e02s07")),
    false,
    "refused checks must not mutate the compiler tree",
  );
  assert.ok(existsSync(join(tree, ".skott", "audit.log")), "refusal audited");
});

test("check: real gate path (no runner seam) consumes the minted token — one audit per spawn (round-3)", async () => {
  resetUnsafeConfirmationForTests();
  const tree = mkdtempSync(join(tmpdir(), "skott-check-token-"));
  writeFileSync(join(tree, "MODULE.bazel"), ""); // workspace fixture (backlog (d))
  const seams: GateSeams = {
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
  };
  // bazelPath=/usr/bin/true: the real runSandboxed spawns it (argv
  // ignored beyond exit 0), so the token path is exercised end-to-end.
  const result = await checkSources([{ path: "main.rt", content: "x" }], {
    rev: REV,
    compilerTree: tree,
    bazelPath: "/usr/bin/true",
    outputUserRoot: join(tree, "bazel-root"),
    projectRoot: tree,
    actor: "cli",
    unsafeNoSandbox: true,
    seams,
  });
  assert.equal(result.accepted, true);
  assert.ok(existsSync(join(tree, "tests", "skott_e02s07", "main", "src", "main.rt")));
  const lines = readFileSync(join(tree, ".skott", "audit.log"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean);
  assert.equal(lines.length, 2, "preauthorize+token spawn and second spawn = 2 audits, not 3");
});

const HEALTHY_PROBE = {
  ok: true,
  okBuild: true,
  okRun: true,
  runSmoke: true,
  userns: true,
  apparmor: "0",
  bwrapVersion: "bubblewrap 0.9.0",
  bwrapPath: "/usr/bin/bwrap",
  features: {
    unshareUser: true,
    capDrop: true,
    clearenv: true,
    dieWithParent: true,
    newSession: true,
    unshareNet: true,
    unsharePid: true,
    unshareIpc: true,
  },
  kernel: "7.0.0-test",
  bazelInBwrap: true,
  platform: "linux",
};

function doctorSeams(over: Partial<DoctorSeams> = {}): DoctorSeams {
  return {
    totalMemBytes: () => 64 * 1024 ** 3,
    detectAvx2: () => true,
    freeDiskBytes: () => 100 * 1024 ** 3,
    which: (name) => `/usr/bin/${name}`,
    diskPath: "/tmp",
    cacheDir: "/tmp/skott-cache-test",
    cacheSizeBytes: () => 42 * 1024 ** 2,
    sandboxProbe: () => HEALTHY_PROBE,
    ...over,
  };
}

test("doctor: all probes ok -> exit 0 (AC2)", async () => {
  const result = await runDoctor(doctorSeams());
  assert.equal(result.ok, true);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(
    result.checks.map((c) => c.id),
    [
      "host-role",
      "ram",
      "avx2",
      "disk",
      "bash-coreutils",
      "bazelisk",
      "rustup",
      "systemd-run",
      "tool-rsync",
      "tool-flock",
      "tool-setsid",
      "prlimit",
      "sandbox-userns",
      "sandbox-apparmor",
      "sandbox-bwrap",
      "sandbox-kernel",
      "sandbox-bazel-smoke",
      "sandbox-run-tier",
      "run-floor",
      "compiler-cache",
    ],
  );
  assert.equal(
    result.unsandboxedAvailable,
    false,
    "sandbox healthy: no unsandboxed fallback (AC5)",
  );
  const floor = result.checks.find((c) => c.id === "run-floor");
  assert.equal(floor?.ok, true, "7.0 kernel meets the 6.18 run floor (E03-S11 AC5)");
  assert.match(floor?.detail ?? "", /6\.18/);
  assert.match(result.checks.find((c) => c.id === "compiler-cache")?.detail ?? "", /MiB|GiB/);
});

test("doctor: simulated unshare denial fails the sandbox probes -> exit 3, unsandboxed fallback available (AC4/AC5)", async () => {
  const result = await runDoctor(
    doctorSeams({
      sandboxProbe: () => ({ ...HEALTHY_PROBE, ok: false, userns: false, bazelInBwrap: false }),
    }),
  );
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 3);
  assert.equal(result.checks.find((c) => c.id === "sandbox-userns")?.ok, false);
  assert.equal(result.checks.find((c) => c.id === "sandbox-bazel-smoke")?.ok, false);
  assert.equal(result.unsandboxedAvailable, true);
});

const RUN_HOST_PROBE = {
  ...HEALTHY_PROBE,
  ok: false,
  okBuild: false,
  okRun: true,
  bazelInBwrap: false,
};

test("doctor run role: build-only rows are n/a (run host), exit 0, unsandboxed never available", async () => {
  const result = await runDoctor(
    doctorSeams({
      hostRole: "run",
      sandboxProbe: () => RUN_HOST_PROBE,
      which: (name) =>
        name === "bazelisk" || name === "bazel" || name === "rustup" ? null : `/usr/bin/${name}`,
    }),
  );
  assert.equal(result.hostRole, "run");
  assert.match(result.checks.find((c) => c.id === "host-role")?.detail ?? "", /run/);
  for (const id of ["bazelisk", "rustup", "sandbox-bazel-smoke"]) {
    const row = result.checks.find((c) => c.id === id);
    assert.equal(row?.ok, true, `${id} must not fail a run host`);
    assert.match(row?.detail ?? "", /n\/a \(run host\)/, id);
  }
  assert.equal(result.checks.find((c) => c.id === "sandbox-run-tier")?.ok, true);
  assert.equal(result.ok, true);
  assert.equal(result.exitCode, 0);
  assert.equal(
    result.unsandboxedAvailable,
    false,
    "run is never unsandboxed, even though the build probe fails",
  );
});

test("doctor run role: userns/bwrap failure still fails closed exit 3, unsandboxed still no", async () => {
  for (const probe of ["userns" as const, "bwrap" as const]) {
    const broken =
      probe === "userns"
        ? { ...RUN_HOST_PROBE, okRun: false, userns: false }
        : { ...RUN_HOST_PROBE, okRun: false, bwrapPath: null, bwrapVersion: null };
    const result = await runDoctor(doctorSeams({ hostRole: "run", sandboxProbe: () => broken }));
    assert.equal(result.exitCode, 3, probe);
    assert.equal(
      result.checks.find((c) => c.id === (probe === "userns" ? "sandbox-userns" : "sandbox-bwrap"))
        ?.ok,
      false,
      probe,
    );
    assert.equal(result.checks.find((c) => c.id === "sandbox-run-tier")?.ok, false, probe);
    assert.equal(
      result.unsandboxedAvailable,
      false,
      `${probe}: run hosts never report unsandboxed available`,
    );
  }
});

const BELOW_FLOOR_PROBE = { ...HEALTHY_PROBE, kernel: "5.15.0-208-generic" };

test("doctor build role: below-floor kernel is informational (run routes to the run host), exit 0", async () => {
  const routed = await runDoctor(
    doctorSeams({ sandboxProbe: () => BELOW_FLOOR_PROBE, runHostConfigured: true }),
  );
  assert.equal(routed.hostRole, "build");
  const floor = routed.checks.find((c) => c.id === "run-floor");
  assert.equal(
    floor?.ok,
    true,
    "build host never executes programmes: the floor must not fail doctor (E02-S07 AC2 on r38)",
  );
  assert.match(floor?.detail ?? "", /5\.15\.0-208-generic/);
  assert.match(floor?.detail ?? "", /run routes to the run host/);
  assert.doesNotMatch(floor?.detail ?? "", /no run host configured/);
  assert.equal(routed.exitCode, 0);

  const unconfigured = await runDoctor(doctorSeams({ sandboxProbe: () => BELOW_FLOOR_PROBE }));
  const floor2 = unconfigured.checks.find((c) => c.id === "run-floor");
  assert.equal(floor2?.ok, true, "still informational without a run host");
  assert.match(floor2?.detail ?? "", /no run host configured/);
  assert.match(floor2?.hint ?? "", /no run host configured/);
  assert.equal(unconfigured.exitCode, 0);
});

test("doctor run role: below-floor kernel still fails closed exit 3", async () => {
  const result = await runDoctor(
    doctorSeams({
      hostRole: "run",
      sandboxProbe: () => ({ ...RUN_HOST_PROBE, kernel: "5.15.0-208-generic" }),
    }),
  );
  const floor = result.checks.find((c) => c.id === "run-floor");
  assert.equal(floor?.ok, false, "a run host executes programmes there: the floor gates");
  assert.match(floor?.detail ?? "", /5\.15\.0-208-generic/);
  assert.equal(result.exitCode, 3);
  assert.equal(result.unsandboxedAvailable, false);
});

test("doctor build role (default): missing Bazel still fails exit 3", async () => {
  const result = await runDoctor(
    doctorSeams({
      sandboxProbe: () => RUN_HOST_PROBE,
      which: (name) =>
        name === "bazelisk" || name === "bazel" || name === "rustup" ? null : `/usr/bin/${name}`,
    }),
  );
  assert.equal(result.hostRole, "build");
  assert.equal(result.exitCode, 3);
  assert.equal(result.checks.find((c) => c.id === "sandbox-bazel-smoke")?.ok, false);
  assert.equal(result.checks.find((c) => c.id === "bazelisk")?.ok, false);
});

test("doctor: AVX2 missing -> fail with hint and exit 3 (AC2, the Mac case)", async () => {
  const result = await runDoctor(doctorSeams({ detectAvx2: () => false }));
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 3);
  const avx = result.checks.find((c) => c.id === "avx2");
  assert.equal(avx?.ok, false);
  assert.match(avx?.hint ?? "", /AVX2/);
});

test("doctor: low RAM and missing tools each fail closed with hints (AC2)", async () => {
  const result = await runDoctor(
    doctorSeams({
      totalMemBytes: () => 8 * 1024 ** 3,
      which: () => null,
      sandboxProbe: () => ({
        ...HEALTHY_PROBE,
        ok: false,
        userns: false,
        bwrapPath: null,
        bwrapVersion: null,
        bazelInBwrap: false,
        platform: "darwin",
        kernel: "25.0",
      }),
    }),
  );
  assert.equal(result.exitCode, 3);
  const failed = result.checks.filter((c) => !c.ok).map((c) => c.id);
  assert.ok(
    failed.includes("ram") && failed.includes("bazelisk") && failed.includes("rustup"),
    failed.join(","),
  );
  for (const c of result.checks.filter((c) => !c.ok)) assert.ok(c.hint && c.hint.length > 0, c.id);
});
