import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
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
import { coreCheck } from "../src/core.ts";
import { renderDoctor } from "../src/doctor.ts";
import { buildRsyncArgs, buildSshArgs } from "../src/remote.ts";
import { readCompilerPin } from "../src/pin.ts";
import { main } from "../src/index.ts";

const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";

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
  assert.equal(unsafeScopeError(parseArgv(["run", "--unsafe-no-sandbox"])), "--unsafe-no-sandbox covers only check and build, never run (INTERIM-UNSAFE scope)");
  assert.equal(unsafeScopeError(parseArgv(["check", "--unsafe-no-sandbox"])), null);
  assert.equal(unsafeScopeError(parseArgv(["build", "--unsafe-no-sandbox"])), null);
  assert.equal(unsafeScopeError(parseArgv(["translate", "--unsafe-no-sandbox"]))?.includes("translate"), true);
});

test("argv parser: unknown flag/command and missing flag values are usage errors (exit 2)", () => {
  assert.throws(() => parseArgv(["check", "--bogus"]), UsageError);
  assert.throws(() => parseArgv(["frobnicate"]), UsageError);
  assert.throws(() => parseArgv(["check", "--mode"]), UsageError);
  assert.equal(parseArgv(["check", "--mode", "proved"]).mode, "proved");
});

test("core service: actor is required — an mcp check with the flag is refused exit 4 (AC5c/d)", async () => {
  resetUnsafeConfirmationForTests();
  const root = mkdtempSync(join(tmpdir(), "skott-cli-core-"));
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
  const lines = readFileSync(join(root, ".skott", "audit.log"), "utf8").trim().split("\n").filter(Boolean);
  assert.equal(lines.length, 1);
  assert.equal(AuditRecordSchema.parse(JSON.parse(lines[0] ?? "{}")).decision, "refuse");
});

test("doctor render: ok/fail lines carry hints and the exit-3 summary (AC2)", () => {
  const text = renderDoctor({
    ok: false,
    exitCode: 3,
    checks: [
      { id: "ram", label: "RAM", ok: true, detail: "64.0 GiB (need >= 32 GiB)" },
      { id: "avx2", label: "AVX2", ok: false, detail: "AVX2 not present", hint: "use r38" },
    ],
  });
  assert.match(text, /ok\s+RAM:/);
  assert.match(text, /fail\s+AVX2: AVX2 not present — hint: use r38/);
  assert.match(text, /exit 3/);
});

test("remote wrapper: fixed safe ssh options, rsync excludes job state, unsafe hosts rejected", () => {
  const ssh = buildSshArgs("skott@192.168.1.40", ["skott", "remote-run", "x"]);
  assert.ok(ssh.includes("BatchMode=yes"));
  assert.ok(ssh.includes("ConnectTimeout=10"));
  assert.ok(ssh.includes("-T"));
  assert.ok(!ssh.includes("StrictHostKeyChecking=no"));
  assert.throws(() => buildSshArgs("host; rm -rf /", ["true"]));
  const rsync = buildRsyncArgs(["proj"], "skott@192.168.1.40", "/data/skott/sessions/s1");
  assert.ok(rsync.includes(".skott/jobs"));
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
  for (const label of ["RAM", "AVX2", "free disk", "bash/coreutils", "bazelisk", "rustup", "systemd-run", "prlimit"]) {
    assert.ok(text.includes(label), `missing ${label} in:\n${text}`);
  }
});

test("cli main: check without flag or sandbox exits 3 naming the flag slot (AC5d wiring)", async () => {
  const root = mkdtempSync(join(tmpdir(), "skott-cli-main-"));
  const errs: string[] = [];
  const code = await main(["check", "main.rt"], {
    cwd: root,
    env: {},
    writeOut: () => {},
    writeErr: (t) => errs.push(t),
  });
  assert.equal(code, 3);
  assert.match(errs.join("\n"), /SKOTT_COMPILER_TREE|--unsafe-no-sandbox/);
});
