import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AuditRecordSchema } from "../../protocol/src/index.ts";
import {
  SandboxRefusal,
  defaultGateSeams,
  resetUnsafeConfirmationForTests,
  runSandboxed,
  type GateSeams,
  type RunSpec,
} from "../src/index.ts";

/**
 * INTERIM-UNSAFE refusal table (E02-S07 AC5 Verify). TTY/euid/actor seams
 * are injected; the spawn target is a marker-file touch so "nothing
 * spawned" is directly observable.
 */
function setup(over: Partial<GateSeams> = {}) {
  resetUnsafeConfirmationForTests();
  const root = mkdtempSync(join(tmpdir(), "skott-policy-"));
  const marker = join(root, "spawned.txt");
  const banners: string[] = [];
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
    writeStderr: (t) => banners.push(t),
    ...over,
  };
  const spec = (extra: Partial<RunSpec> = {}): RunSpec => ({
    command: "check",
    argv: ["/usr/bin/touch", marker],
    projectRoot: root,
    actor: "cli",
    ...extra,
  });
  const auditLines = (): Record<string, unknown>[] => {
    const file = join(root, ".skott", "audit.log");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  };
  return { root, marker, banners, seams, spec, auditLines };
}

async function expectRefusal(p: Promise<unknown>, exitCode: number, messageRe: RegExp): Promise<void> {
  await assert.rejects(p, (error: unknown) => {
    assert.ok(error instanceof SandboxRefusal, `expected SandboxRefusal, got ${String(error)}`);
    assert.equal(error.exitCode, exitCode);
    assert.match(error.message, messageRe);
    return true;
  });
}

test("no flag -> exit 3 naming the flag, audited, nothing spawned", async () => {
  const s = setup();
  await expectRefusal(runSandboxed(s.spec(), s.seams), 3, /--unsafe-no-sandbox/);
  assert.equal(existsSync(s.marker), false);
  const lines = s.auditLines();
  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.decision, "refuse");
});

test("env var never unlocks: SKOTT_UNSAFE_NO_SANDBOX set but no argv flag -> exit 3", async () => {
  const s = setup();
  process.env.SKOTT_UNSAFE_NO_SANDBOX = "1";
  try {
    await expectRefusal(runSandboxed(s.spec(), s.seams), 3, /--unsafe-no-sandbox/);
  } finally {
    delete process.env.SKOTT_UNSAFE_NO_SANDBOX;
  }
  assert.equal(existsSync(s.marker), false);
});

test("flag with piped stdin -> exit 4", async () => {
  const s = setup({ stdinIsTTY: false });
  await expectRefusal(runSandboxed(s.spec({ unsafeNoSandbox: true }), s.seams), 4, /TTY/);
  assert.equal(existsSync(s.marker), false);
});

test("flag with no openable /dev/tty -> exit 4", async () => {
  const s = setup({ openDevTty: () => false });
  await expectRefusal(runSandboxed(s.spec({ unsafeNoSandbox: true }), s.seams), 4, /TTY/);
  assert.equal(existsSync(s.marker), false);
});

test('flag with actor "mcp" -> exit 4 (also jeeves and bench)', async () => {
  for (const actor of ["mcp", "jeeves", "bench"] as const) {
    const s = setup();
    await expectRefusal(runSandboxed(s.spec({ unsafeNoSandbox: true, actor }), s.seams), 4, /actor/);
    assert.equal(existsSync(s.marker), false, actor);
  }
});

test("flag with euid 0 -> exit 4", async () => {
  const s = setup({ getEuid: () => 0 });
  await expectRefusal(runSandboxed(s.spec({ unsafeNoSandbox: true }), s.seams), 4, /root/);
  assert.equal(existsSync(s.marker), false);
});

test("flag with declined confirmation -> exit 4, nothing spawned", async () => {
  const s = setup({ promptYes: () => "no\n" });
  await expectRefusal(runSandboxed(s.spec({ unsafeNoSandbox: true }), s.seams), 4, /declined/);
  assert.equal(existsSync(s.marker), false);
  assert.match(s.banners.join(""), /UNSANDBOXED: the compiler and its build scripts run with your user's privileges/);
});

test("flag with TTY and typed yes -> runs, audit line present (0600), banner shown, confirmed once per process", async () => {
  let prompts = 0;
  const s = setup({
    promptYes: () => {
      prompts++;
      return "yes\n";
    },
  });
  const r1 = await runSandboxed(s.spec({ unsafeNoSandbox: true }), s.seams);
  assert.equal(r1.exitCode, 0);
  assert.equal(existsSync(s.marker), true);
  writeFileSync(s.marker, ""); // touch again via second run proves spawn ran twice
  const r2 = await runSandboxed(s.spec({ unsafeNoSandbox: true, command: "build" }), s.seams);
  assert.equal(r2.exitCode, 0);
  assert.equal(prompts, 1, "typed yes is asked once per process");
  const lines = s.auditLines();
  assert.equal(lines.length, 2);
  for (const line of lines) {
    const parsed = AuditRecordSchema.parse(line);
    assert.equal(parsed.decision, "allow-unsafe");
    assert.equal(parsed.userConfirmed, true);
    assert.equal(parsed.actor, "cli");
    assert.equal(parsed.host, "testhost");
  }
  assert.equal(lines[0]?.command, "check");
  assert.equal(lines[1]?.command, "build");
  assert.equal(statSync(join(s.root, ".skott", "audit.log")).mode & 0o777, 0o600);
});

test("read-only audit dir -> exit 3 and nothing spawns", async () => {
  const s = setup();
  // audit.log as a directory: the append must fail and fail closed.
  mkdirSync(join(s.root, ".skott", "audit.log"), { recursive: true });
  await expectRefusal(runSandboxed(s.spec({ unsafeNoSandbox: true }), s.seams), 3, /audit append failed/);
  assert.equal(existsSync(s.marker), false);
});

test("scope: flag never unlocks run/translate/bake/bench/remote/outside writes -> exit 4", async () => {
  for (const command of ["run", "translate", "bake", "bench", "setup", "remote-run"]) {
    const s = setup();
    await expectRefusal(runSandboxed(s.spec({ unsafeNoSandbox: true, command }), s.seams), 4, /only check and build/);
    assert.equal(existsSync(s.marker), false, command);
  }
  const remote = setup();
  await expectRefusal(
    runSandboxed(remote.spec({ unsafeNoSandbox: true, remote: true }), remote.seams),
    4,
    /remote host/,
  );
  const outside = setup();
  await expectRefusal(
    runSandboxed(outside.spec({ unsafeNoSandbox: true, writesOutsideProject: true }), outside.seams),
    4,
    /remote host/,
  );
});
