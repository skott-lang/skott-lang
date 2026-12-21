import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AuditRecordSchema } from "../../protocol/src/index.ts";
import {
  defaultGateSeams,
  resetUnsafeConfirmationForTests,
  type GateSeams,
} from "../../policy-sandbox/src/index.ts";
import { parseArgv, unsafeScopeError, UsageError } from "../src/argv.ts";
import { coreCheck, coreSetup } from "../src/core.ts";
import { renderDoctor } from "../src/doctor.ts";
import { buildRsyncArgs, buildSshArgs, wrapRemoteLimits } from "../src/remote.ts";
import { readCompilerPin, readRemoteCpuset, SUPPORTED_EDITION } from "../src/pin.ts";
import { SUPPORTED_EDITION as TRANSPILER_SUPPORTED_EDITION } from "@skott-lang/transpiler";
import { main } from "../src/index.ts";

const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";

test("edition: cli SUPPORTED_EDITION is the transpiler constant (single source)", () => {
  assert.equal(SUPPORTED_EDITION, TRANSPILER_SUPPORTED_EDITION);
});

test("argv parser: actor defaults to cli inside the parser only (AC5c)", () => {
  const parsed = parseArgv(["check", "main.rt"]);
  assert.equal(parsed.actor, "cli");
  assert.equal(parsed.command, "check");
  assert.deepEqual(parsed.paths, ["main.rt"]);
});

test("argv parser: --unsafe-no-sandbox is argv-only — env and --yes never imply it (AC5b)", () => {
  process.env.SKOTT_UNSAFE_NO_SANDBOX = "1";
  try {
    assert.equal(parseArgv(["check"]).unsafeNoSandbox, false);
    assert.equal(parseArgv(["check", "--yes"]).unsafeNoSandbox, false);
  } finally {
    delete process.env.SKOTT_UNSAFE_NO_SANDBOX;
  }
  assert.equal(parseArgv(["check", "--unsafe-no-sandbox"]).unsafeNoSandbox, true);
});

test("argv parser: unsafe scope covers only check/build (AC5a)", () => {
  assert.equal(
    unsafeScopeError(parseArgv(["run", "--unsafe-no-sandbox"])),
    "--unsafe-no-sandbox covers only check and build, never run (INTERIM-UNSAFE scope)",
  );
  assert.equal(unsafeScopeError(parseArgv(["check", "--unsafe-no-sandbox"])), null);
  assert.equal(unsafeScopeError(parseArgv(["build", "--unsafe-no-sandbox"])), null);
  assert.equal(
    unsafeScopeError(parseArgv(["translate", "--unsafe-no-sandbox"]))?.includes("translate"),
    true,
  );
});

test("argv parser: unknown flag and missing flag values are usage errors (exit 2); a non-command word is a Jeeves ask (E04-S01)", () => {
  assert.throws(() => parseArgv(["check", "--bogus"]), UsageError);
  // E04-S01: any non-command first positional is `skott "<ask>"`, never an unknown-command usage error.
  assert.equal(parseArgv(["frobnicate"]).command, "ask");
  assert.equal(parseArgv(["frobnicate"]).ask, "frobnicate");
  assert.throws(() => parseArgv(["check", "--mode"]), UsageError);
  assert.equal(parseArgv(["check", "--mode", "proved"]).mode, "proved");
});

test("core service: actor is required — an mcp check with the flag is refused exit 4 (AC5c/d)", async () => {
  resetUnsafeConfirmationForTests();
  const root = mkdtempSync(join(tmpdir(), "skott-cli-core-"));
  // E02-S08 backlog (d): the MODULE.bazel guard now sits in the adapter
  // before authorize, so the fixture tree must be a workspace for the
  // actor refusal (this test's subject) to be the one that fires.
  writeFileSync(join(root, "MODULE.bazel"), "# fake workspace\n");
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
    coreCheck({
      actor: "mcp",
      sources: [{ path: "main.rt", content: "x" }],
      compiler: {
        rev: REV,
        compilerTree: root,
        bazelPath: "/usr/bin/touch",
        outputUserRoot: join(root, "bazel-root"),
        projectRoot: root,
        unsafeNoSandbox: true,
      },
      seams,
    }),
    (error: unknown) => {
      // src-imported class vs dist class in core: assert by shape, not instanceof.
      assert.ok(error instanceof Error);
      assert.equal((error as { name?: string }).name, "SandboxRefusal");
      assert.equal((error as { exitCode?: number }).exitCode, 4);
      return true;
    },
  );
  const lines = readFileSync(join(root, ".skott", "audit.log"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean);
  assert.equal(lines.length, 1);
  assert.equal(AuditRecordSchema.parse(JSON.parse(lines[0] ?? "{}")).decision, "refuse");
});

test("doctor render: ok/fail lines carry hints and the exit-3 summary (AC2)", () => {
  const text = renderDoctor({
    ok: false,
    exitCode: 3,
    hostRole: "build",
    unsandboxedAvailable: true,
    checks: [
      { id: "ram", label: "RAM", ok: true, detail: "64.0 GiB (need >= 32 GiB)" },
      { id: "avx2", label: "AVX2", ok: false, detail: "AVX2 not present", hint: "use r38" },
    ],
  });
  assert.match(text, /ok\s+RAM:/);
  assert.match(text, /fail\s+AVX2: AVX2 not present — hint: use r38/);
  assert.match(text, /exit 3/);
});

test("doctor render: unsandboxed mode line yes/no (E03-S03 AC5)", () => {
  const base = { ok: true, exitCode: 0 as const, hostRole: "build" as const, checks: [] };
  assert.match(
    renderDoctor({ ...base, unsandboxedAvailable: true }),
    /unsandboxed mode available: yes/,
  );
  assert.match(
    renderDoctor({ ...base, unsandboxedAvailable: false }),
    /unsandboxed mode available: no/,
  );
});

test("remote limits: nice -n 15 taskset -c 0-23 default, configurable, validated (AC6)", () => {
  assert.deepEqual(wrapRemoteLimits(["skott", "remote-run", "job1"]), [
    "nice",
    "-n",
    "15",
    "taskset",
    "-c",
    "0-23",
    "skott",
    "remote-run",
    "job1",
  ]);
  assert.deepEqual(wrapRemoteLimits(["x"], { cpuset: "4-7", nice: null }), [
    "taskset",
    "-c",
    "4-7",
    "x",
  ]);
  assert.deepEqual(wrapRemoteLimits(["x"], { cpuset: null }), ["nice", "-n", "15", "x"]);
  assert.throws(() => wrapRemoteLimits(["x"], { cpuset: "0-23;id" }));
  assert.throws(() => wrapRemoteLimits(["x"], { nice: 99 }));
});

test("[remote].cpuset parsed from skott.toml, invalid refused (AC6)", () => {
  const root = mkdtempSync(join(tmpdir(), "skott-cpuset-"));
  writeFileSync(
    join(root, "skott.toml"),
    '[compiler]\nrev = "x"\n[remote]\nhost = "r38"\ncpuset = "0-23"\n',
  );
  assert.equal(readRemoteCpuset(root), "0-23");
  writeFileSync(join(root, "skott.toml"), '[remote]\ncpuset = "bogus;rm"\n');
  assert.throws(() => readRemoteCpuset(root));
  writeFileSync(join(root, "skott.toml"), '[project]\nname = "x"\n');
  assert.equal(readRemoteCpuset(root), null);
});

test("remote wrapper: fixed safe ssh options, rsync excludes job state, unsafe hosts rejected", () => {
  const ssh = buildSshArgs("skott@192.168.1.40", ["skott", "remote-run", "x"]);
  assert.ok(ssh.includes("BatchMode=yes"));
  assert.ok(ssh.includes("ConnectTimeout=10"));
  assert.ok(ssh.includes("-T"));
  assert.ok(!ssh.includes("StrictHostKeyChecking=no"));
  assert.throws(() => buildSshArgs("host; rm -rf /", ["true"]));
  const rsync = buildRsyncArgs(["proj"], "skott@192.168.1.40", "/data/skott/sessions/s1");
  // Whole local .skott/ excluded ANCHORED at the transfer root (audit.log,
  // remote/ fetches, out/) — remote creates its own; a nested .skott ships.
  assert.equal(rsync[rsync.indexOf("--exclude") + 1], "/.skott");
  assert.ok(!rsync.includes(".skott"), "unanchored exclude would silently drop nested .skott dirs");
  assert.ok(!rsync.includes(".skott/jobs"));
  assert.ok(rsync[rsync.length - 1]?.startsWith("skott@192.168.1.40:/data/skott/sessions/s1/"));
  assert.throws(() => buildRsyncArgs(["proj"], "skott@h", "relative/path"));
});

test("pin reader: parses the repo skott.toml and rejects a branch rev", async () => {
  const repoRoot = join(import.meta.dirname, "..", "..", "..");
  const pin = readCompilerPin(repoRoot);
  assert.equal(pin.rev, REV);
  assert.match(pin.sha256, /^[0-9a-f]{64}$/);
  const bad = mkdtempSync(join(tmpdir(), "skott-pin-"));
  const { writeFileSync } = await import("node:fs");
  writeFileSync(
    join(bad, "skott.toml"),
    `[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "main"\nsha256 = "${"0".repeat(64)}"\n`,
  );
  assert.throws(() => readCompilerPin(bad));
});

test("cli main: doctor exits 3 on a failing host seam set and 0 when all ok (AC2 wiring)", async () => {
  // Real probes on this host are environment-dependent; assert the wiring
  // returns a doctor exit code (0|3) and prints every check line.
  const lines: string[] = [];
  const code = await main(["doctor"], { writeOut: (t) => lines.push(t) });
  assert.ok(code === 0 || code === 3, `doctor exit ${code}`);
  const text = lines.join("\n");
  for (const label of [
    "RAM",
    "AVX2",
    "free disk",
    "bash/coreutils",
    "bazelisk",
    "rustup",
    "systemd-run",
    "prlimit",
    "sandbox userns",
    "sandbox AppArmor",
    "sandbox bwrap",
    "sandbox kernel",
    "sandbox Bazel-in-bwrap",
    "unsandboxed mode available:",
  ]) {
    assert.ok(text.includes(label), `missing ${label} in:\n${text}`);
  }
});

test("cli main: check/build --dry-run prints the sandbox argv, spawns nothing (AC2)", async () => {
  resetUnsafeConfirmationForTests();
  const root = mkdtempSync(join(tmpdir(), "skott-cli-dryrun-"));
  writeFileSync(
    join(root, "skott.toml"),
    `[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "${REV}"\nsha256 = "${"0".repeat(64)}"\n[remote]\ncpuset = "0-23"\n`,
  );
  writeFileSync(join(root, "main.rt"), "x");
  const outs: string[] = [];
  const code = await main(["check", "--dry-run", "main.rt"], {
    platform: "linux", // local-path test: macOS now always dispatches remotely (E03-S05 AC5)
    cwd: root,
    env: { SKOTT_COMPILER_TREE: root, PATH: "/usr/bin:/bin" },
    gate: fakeGate({ sandboxAvailable: () => true }),
    writeOut: (t) => outs.push(t),
    writeErr: () => {},
  });
  assert.equal(code, 0);
  const argv = JSON.parse(outs.join("")) as string[];
  for (const flag of [
    "--unshare-net",
    "--unshare-pid",
    "--unshare-ipc",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--cap-drop",
  ]) {
    assert.ok(argv.includes(flag), `dry-run argv missing ${flag}: ${argv.join(" ")}`);
  }
  assert.ok(
    argv.some((a, i) => a === "-c" && argv[i + 1] === "0-23"),
    "cpuset from [remote] in argv",
  );
  assert.ok(
    argv.some((a, i) => a === "-n" && argv[i + 1] === "15"),
    "nice 15 in argv",
  );
});

test("cli main: SKOTT_COMPILER_TREE without MODULE.bazel exits 3 with one plain line naming the path, spawns nothing", async () => {
  resetUnsafeConfirmationForTests();
  const root = mkdtempSync(join(tmpdir(), "skott-cli-badtree-"));
  writeFileSync(
    join(root, "skott.toml"),
    `[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "${REV}"\nsha256 = "${"0".repeat(64)}"\n`,
  );
  writeFileSync(join(root, "main.rt"), "x");
  const badTree = mkdtempSync(join(tmpdir(), "skott-not-a-workspace-")); // no MODULE.bazel (the tree/ parent shape)
  const errs: string[] = [];
  const code = await main(["check", "main.rt"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: badTree, PATH: "/usr/bin:/bin" },
    gate: fakeGate(),
    writeOut: () => {},
    writeErr: (t) => errs.push(t),
  });
  assert.equal(code, 3);
  assert.equal(errs.length, 1, `exactly one plain line, got: ${errs.join(" | ")}`);
  assert.ok(errs[0]?.includes(badTree), "line names the offending tree path");
  assert.match(errs[0] ?? "", /MODULE\.bazel/);
  assert.ok(!/Error:|at \w+ \(/.test(errs[0] ?? ""), "no stack in the plain line");
  assert.deepEqual(auditDecisions(root), ["refuse"], "refusal audited like the unset-tree branch");
});

test("cli main: setup --dry-run prints network-on argv limited to the cache dir (AC1)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-cli-setup-dry-"));
  writeFileSync(
    join(root, "skott.toml"),
    `[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "${REV}"\nsha256 = "${"1".repeat(64)}"\n`,
  );
  const outs: string[] = [];
  const code = await main(["setup", "--dry-run"], {
    cwd: root,
    env: { HOME: root },
    gate: fakeGate(),
    writeOut: (t) => outs.push(t),
    writeErr: () => {},
  });
  assert.equal(code, 0);
  const argv = JSON.parse(outs.join("")) as string[];
  assert.ok(!argv.includes("--unshare-net"), "setup keeps network namespace");
  assert.ok(
    argv.some((a, i) => a === "--bind" && argv[i + 1]?.includes(".cache/skott/compilers/")),
    "writes only cache dir",
  );
});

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

function auditDecisions(root: string): string[] {
  if (!existsSync(join(root, ".skott", "audit.log"))) return [];
  return readFileSync(join(root, ".skott", "audit.log"), "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => AuditRecordSchema.parse(JSON.parse(l)).decision);
}

test("cli main: check --unsafe-no-sandbox --remote is refused exit 4 audited, never a local unsandboxed run (round-2 regression)", async () => {
  resetUnsafeConfirmationForTests();
  const root = mkdtempSync(join(tmpdir(), "skott-cli-remote-"));
  let prompts = 0;
  const errs: string[] = [];
  const code = await main(["check", "--unsafe-no-sandbox", "--remote", "r38", "main.rt"], {
    cwd: root,
    env: { SKOTT_COMPILER_TREE: root },
    gate: fakeGate({
      promptYes: () => {
        prompts++;
        return "yes\n";
      },
    }),
    writeOut: () => {},
    writeErr: (t) => errs.push(t),
  });
  assert.equal(code, 4);
  assert.match(errs.join("\n"), /remote/);
  assert.equal(prompts, 0, "refusal happens before any TTY prompt/spawn");
  assert.deepEqual(auditDecisions(root), ["refuse"]);
});

test("cli main: check with a source outside the project root exits 2 (round-2 regression)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-cli-outside-"));
  writeFileSync(
    join(root, "skott.toml"),
    `[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "${REV}"\nsha256 = "${"0".repeat(64)}"\n`,
  );
  const errs: string[] = [];
  const code = await main(["check", "../outside.rt"], {
    platform: "linux", // local-path regression: macOS exits 3 remotely before source checks (AC5)
    cwd: root,
    env: { SKOTT_COMPILER_TREE: root },
    gate: fakeGate(),
    writeOut: () => {},
    writeErr: (t) => errs.push(t),
  });
  assert.equal(code, 2);
  assert.match(errs.join("\n"), /outside the project root/);
});

test("cli main: setup refusals are audited with AC5 exit codes (round-2 regression)", async () => {
  resetUnsafeConfirmationForTests();
  const root1 = mkdtempSync(join(tmpdir(), "skott-cli-setup1-"));
  const code1 = await main(["setup", "--unsafe-no-sandbox"], {
    cwd: root1,
    gate: fakeGate(),
    writeOut: () => {},
    writeErr: () => {},
  });
  assert.equal(code1, 4);
  assert.deepEqual(auditDecisions(root1), ["refuse"]);
  const root2 = mkdtempSync(join(tmpdir(), "skott-cli-setup2-"));
  const code2 = await main(["setup"], {
    cwd: root2,
    gate: fakeGate(),
    writeOut: () => {},
    writeErr: () => {},
  });
  assert.equal(code2, 3);
  assert.deepEqual(auditDecisions(root2), ["refuse"]);
});

test("cli main: run --unsafe-no-sandbox (default dispatch) is exit 4 audited (round-2 regression)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-cli-run-"));
  const code = await main(["run", "--unsafe-no-sandbox"], {
    cwd: root,
    gate: fakeGate(),
    writeOut: () => {},
    writeErr: () => {},
  });
  assert.equal(code, 4);
  assert.deepEqual(auditDecisions(root), ["refuse"]);
});

test("coreSetup: non-cli actor and unconfirmed TTY are refused by core itself, audited (round-2 regression)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-coresetup-"));
  await assert.rejects(
    coreSetup({ pin: {}, opts: {}, actor: "mcp", projectRoot: root, seams: fakeGate() }),
    (error: unknown) => {
      assert.equal((error as { exitCode?: number }).exitCode, 4);
      return true;
    },
  );
  await assert.rejects(
    coreSetup({
      pin: {},
      opts: {},
      actor: "cli",
      projectRoot: root,
      seams: fakeGate({ stdinIsTTY: false }),
    }),
    (error: unknown) => {
      assert.equal((error as { exitCode?: number }).exitCode, 3);
      return true;
    },
  );
  assert.deepEqual(auditDecisions(root), ["refuse", "refuse"]);
});

test("cli main: check without flag or sandbox exits 3 naming the flag slot (AC5d wiring)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-cli-main-"));
  const errs: string[] = [];
  const code = await main(["check", "main.rt"], {
    platform: "linux", // local-path wiring: on macOS this same call exits 3 with the remote hint (AC5)
    cwd: root,
    env: {},
    writeOut: () => {},
    writeErr: (t) => errs.push(t),
  });
  assert.equal(code, 3);
  assert.match(errs.join("\n"), /SKOTT_COMPILER_TREE|--unsafe-no-sandbox/);
});
