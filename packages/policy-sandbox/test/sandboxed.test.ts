import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ALL_BWRAP_FEATURES,
  SandboxRefusal,
  authorize,
  buildSandboxArgv,
  defaultGateSeams,
  probeSandbox,
  resetSandboxProbeCacheForTests,
  resetUnsafeConfirmationForTests,
  runSandboxed,
  unsandboxedAvailable,
  whichInPath,
  type GateSeams,
  type RunSpec,
} from "../src/index.ts";

/**
 * E03-S03: bwrap argv (pure, every host), authorize sandbox branch,
 * and the native probes (Linux only — skipped with a reason elsewhere,
 * never fake-passed; on r38/r141 run with SKOTT_REQUIRE_SANDBOX=1).
 */

const FIXTURES = join(import.meta.dirname, "fixtures");
const IS_LINUX = process.platform === "linux";
const BWRAP = IS_LINUX ? whichInPath("bwrap", process.env.PATH ?? "") : null;
const REQUIRE = process.env.SKOTT_REQUIRE_SANDBOX === "1";
const NATIVE_SKIP = !IS_LINUX
  ? "native bwrap probes are Linux-only (skipped on this host)"
  : BWRAP === null
    ? "bwrap not on PATH here"
    : false;
if (REQUIRE && NATIVE_SKIP !== false) {
  test("native probes environment", () =>
    assert.fail(`SKOTT_REQUIRE_SANDBOX=1 but ${String(NATIVE_SKIP)}`));
}

function spec(over: Partial<RunSpec> = {}): RunSpec {
  return {
    command: "check",
    argv: ["/bin/true"],
    projectRoot: "/tmp/skott-proj",
    actor: "cli",
    readOnlyBinds: ["/cache/compilers/abc"],
    readWriteBinds: ["/tmp/skott-proj/.skott/out", "/bazel/output"],
    timeoutMs: 5000,
    ...over,
  };
}

const ENV = {
  PATH: "/usr/bin:/bin",
  RUSTUP_HOME: "/rustup",
  CARGO_HOME: "/cargo",
  LANG: "C.UTF-8",
  TMPDIR: "/somewhere",
  SKOTT_TEST_SECRET: "planted-secret-value",
  SSH_AUTH_SOCK: "/tmp/agent.sock",
};

test("argv: every AC2 flag present, wrappers ordered nice<taskset<prlimit<timeout<bwrap", () => {
  const argv = buildSandboxArgv(spec(), {
    env: ENV,
    homeDir: "/home/tester",
    defaultCpuset: "0-23",
  });
  const has = (...parts: string[]) => {
    for (let i = 0; i + parts.length <= argv.length; i++) {
      if (parts.every((p, j) => argv[i + j] === p)) return true;
    }
    return false;
  };
  for (const flag of [
    "--unshare-net",
    "--unshare-pid",
    "--unshare-ipc",
    "--unshare-user",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
  ]) {
    assert.ok(argv.includes(flag), `missing ${flag} in ${argv.join(" ")}`);
  }
  assert.ok(has("--cap-drop", "ALL"), "cap-drop ALL");
  assert.ok(has("--proc", "/proc"), "fresh /proc");
  assert.ok(has("--tmpfs", "/tmp"), "tmpfs /tmp");
  assert.ok(has("--tmpfs", "/home/tester"), "HOME hidden via tmpfs");
  assert.ok(has("--ro-bind", "/cache/compilers/abc", "/cache/compilers/abc"), "compiler cache RO");
  assert.ok(has("--bind", "/bazel/output", "/bazel/output"), "output_base RW");
  assert.ok(
    has("--bind", "/tmp/skott-proj/.skott/out", "/tmp/skott-proj/.skott/out"),
    ".skott/out RW",
  );
  assert.equal(argv[0], "nice");
  assert.ok(has("nice", "-n", "15"));
  assert.ok(has("taskset", "-c", "0-23"));
  assert.ok(has("prlimit", "--core=0"));
  assert.ok(argv.includes("5s"), "timeout 5s present");
  const order = ["nice", "taskset", "prlimit", "timeout", "bwrap"].map((n) => argv.indexOf(n));
  assert.ok(
    order.every((v, i) => v >= 0 && (i === 0 || order[i - 1]! < v)),
    `wrapper order ${order.join(",")}`,
  );
  // Inner command is last, after "--".
  assert.equal(argv[argv.lastIndexOf("--") + 1], "/bin/true");
});

test("argv: clearenv allow-list — planted secret and SSH_AUTH_SOCK absent, HOME synthetic", () => {
  const argv = buildSandboxArgv(spec(), { env: ENV, homeDir: "/home/tester" });
  const joined = argv.join(" ");
  assert.ok(!joined.includes("planted-secret-value"), "secret leaked into argv");
  assert.ok(!joined.includes("SSH_AUTH_SOCK"), "SSH_AUTH_SOCK leaked");
  assert.ok(argv.includes("--clearenv"));
  const clearIdx = argv.indexOf("--clearenv");
  for (const [name, value] of [
    ["PATH", "/usr/bin:/bin"],
    ["RUSTUP_HOME", "/rustup"],
    ["CARGO_HOME", "/cargo"],
    ["LANG", "C.UTF-8"],
  ] as const) {
    const i = argv.indexOf("--setenv");
    assert.ok(i > clearIdx, "setenv after clearenv");
    assert.ok(
      argv.some((a, j) => a === name && argv[j + 1] === value),
      `${name} allow-listed`,
    );
  }
  assert.ok(
    argv.some((a, j) => a === "TMPDIR" && argv[j + 1] === "/tmp"),
    "TMPDIR forced to sandbox /tmp",
  );
  assert.ok(
    argv.some((a, j) => a === "HOME" && argv[j + 1] === "/nonexistent-home"),
    "HOME hidden",
  );
});

test("argv: nested sandbox — homedir /nonexistent-home (outer sentinel) mounts tmpfs on existing /tmp, not the sentinel", () => {
  const argv = buildSandboxArgv(spec(), { env: ENV, homeDir: "/nonexistent-home" });
  assert.ok(
    !argv.some((a, i) => a === "--tmpfs" && argv[i + 1] === "/nonexistent-home"),
    "no tmpfs on a path that does not exist under the outer RO root (bwrap: Can't mkdir)",
  );
  assert.ok(
    argv.some((a, j) => a === "HOME" && argv[j + 1] === "/nonexistent-home"),
    "HOME env still the synthetic sentinel",
  );
});

test("argv: feature-detected absence — no --unshare-user/--cap-drop when bwrap lacks them", () => {
  const argv = buildSandboxArgv(spec(), {
    env: ENV,
    features: { ...ALL_BWRAP_FEATURES, unshareUser: false, capDrop: false },
  });
  assert.ok(!argv.includes("--unshare-user"));
  assert.ok(!argv.includes("--cap-drop"));
  assert.ok(argv.includes("--unshare-net"), "supported flags still emitted");
});

test("argv: cpuset/nice configurable and omittable (AC6), validated", () => {
  const custom = buildSandboxArgv(spec({ cpuset: "4-7" }), { env: ENV, defaultCpuset: "0-23" });
  assert.ok(custom.some((a, i) => a === "-c" && custom[i + 1] === "4-7"));
  const none = buildSandboxArgv(spec({ cpuset: null, nice: null }), { env: ENV });
  assert.ok(!none.includes("taskset") && !none.includes("nice"));
  assert.throws(
    () => buildSandboxArgv(spec({ cpuset: "0-23; rm -rf /" }), { env: ENV }),
    (e: unknown) => e instanceof SandboxRefusal && e.exitCode === 2,
  );
  assert.throws(
    () => buildSandboxArgv(spec({ nice: 99 }), { env: ENV }),
    (e: unknown) => e instanceof SandboxRefusal && e.exitCode === 2,
  );
});

test("argv: setup phase — network shared, writes only to cacheDir (AC1)", () => {
  const argv = buildSandboxArgv(
    spec({
      command: "setup",
      network: true,
      cacheDir: "/home/tester/.cache/skott/compilers/abc",
      readOnlyBinds: [],
      readWriteBinds: [],
    }),
    { env: ENV, homeDir: "/home/tester" },
  );
  assert.ok(!argv.includes("--unshare-net"), "setup keeps the network namespace");
  assert.ok(
    argv.some(
      (a, i) => a === "--bind" && argv[i + 1] === "/home/tester/.cache/skott/compilers/abc",
    ),
    "only cache dir RW",
  );
  assert.ok(
    !argv.some((a, i) => a === "--bind" && argv[i + 1] === "/bazel/output"),
    "no other RW binds",
  );
});

test("argv: RW / and relative binds refused; envAllowlist cannot smuggle SSH_AUTH_SOCK/HOME", () => {
  assert.throws(
    () => buildSandboxArgv(spec({ readWriteBinds: ["/"] }), { env: ENV }),
    SandboxRefusal,
  );
  assert.throws(
    () => buildSandboxArgv(spec({ readOnlyBinds: ["relative/path"] }), { env: ENV }),
    SandboxRefusal,
  );
  const argv = buildSandboxArgv(spec({ envAllowlist: ["MY_BAZEL_VAR", "SSH_AUTH_SOCK", "HOME"] }), {
    env: { ...ENV, MY_BAZEL_VAR: "v1", HOME: "/home/tester" },
    homeDir: "/home/tester",
  });
  assert.ok(argv.some((a, i) => a === "MY_BAZEL_VAR" && argv[i + 1] === "v1"));
  assert.ok(!argv.includes("SSH_AUTH_SOCK"));
  assert.ok(
    !argv.some((a, i) => a === "HOME" && argv[i + 1] === "/home/tester"),
    "real HOME never setenv'd",
  );
});

function sandboxSeams(over: Partial<GateSeams> = {}): { seams: GateSeams; root: string } {
  resetUnsafeConfirmationForTests();
  const root = mkdtempSync(join(tmpdir(), "skott-sandbox-auth-"));
  const seams: GateSeams = {
    ...defaultGateSeams(),
    stdinIsTTY: true,
    stdoutIsTTY: true,
    openDevTty: () => true,
    promptYes: () => "yes\n",
    getEuid: () => 1001,
    hostname: () => "testhost",
    sandboxAvailable: () => true,
    now: () => new Date().toISOString(),
    writeStderr: () => {},
    ...over,
  };
  return { seams, root };
}

function auditLines(root: string): Record<string, unknown>[] {
  const file = join(root, ".skott", "audit.log");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

test("authorize (sandbox available): mcp check allowed sandboxed, audited allow", () => {
  const { seams, root } = sandboxSeams();
  const record = authorize(
    { command: "check", argv: ["/bin/true"], projectRoot: root, actor: "mcp" },
    seams,
  );
  assert.equal(record.decision, "allow");
  assert.equal(record.tier, "check");
  const lines = auditLines(root);
  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.decision, "allow");
});

test("authorize (sandbox available): euid 0 refused exit 4; network on check refused exit 4", () => {
  const root1 = sandboxSeams({ getEuid: () => 0 });
  assert.throws(
    () =>
      authorize(
        { command: "check", argv: ["/bin/true"], projectRoot: root1.root, actor: "cli" },
        root1.seams,
      ),
    (e: unknown) => e instanceof SandboxRefusal && e.exitCode === 4,
  );
  const root2 = sandboxSeams();
  assert.throws(
    () =>
      authorize(
        {
          command: "check",
          argv: ["/bin/true"],
          projectRoot: root2.root,
          actor: "cli",
          network: true,
        },
        root2.seams,
      ),
    (e: unknown) => e instanceof SandboxRefusal && e.exitCode === 4,
  );
});

test("authorize (sandbox available): setup needs --yes or TTY (ask-first), cli actor only", async () => {
  const noTty = sandboxSeams({ stdinIsTTY: false });
  assert.throws(
    () =>
      authorize(
        {
          command: "setup",
          argv: ["/bin/true"],
          projectRoot: noTty.root,
          actor: "cli",
          network: true,
        },
        noTty.seams,
      ),
    (e: unknown) => e instanceof SandboxRefusal && e.exitCode === 3,
  );
  const withYes = sandboxSeams({ stdinIsTTY: false });
  const record = authorize(
    {
      command: "setup",
      argv: ["/bin/true"],
      projectRoot: withYes.root,
      actor: "cli",
      network: true,
      yes: true,
    },
    withYes.seams,
  );
  assert.equal(record.decision, "allow");
  assert.equal(record.tier, "ask-first");
  assert.equal(record.userConfirmed, true);
  const mcp = sandboxSeams();
  assert.throws(
    () =>
      authorize(
        {
          command: "setup",
          argv: ["/bin/true"],
          projectRoot: mcp.root,
          actor: "mcp",
          network: true,
          yes: true,
        },
        mcp.seams,
      ),
    (e: unknown) => e instanceof SandboxRefusal && e.exitCode === 4,
  );
  await Promise.resolve();
});

test("probe: simulated unshare denial fails closed; unsandboxed available only then (AC4/AC5)", () => {
  const denied = probeSandbox({ denyUserns: true, force: true });
  try {
    assert.equal(denied.userns, false);
    assert.equal(denied.ok, false);
    assert.equal(unsandboxedAvailable(denied), true);
  } finally {
    resetSandboxProbeCacheForTests();
  }
  const healthy = { ...denied, ok: true };
  assert.equal(unsandboxedAvailable(healthy), false);
});

// --- Native probes (Linux only; skip with reason on the Mac, never fake-pass) ---

interface NativeCtx {
  root: string;
  home: string;
  seams: GateSeams;
}
function nativeCtx(): NativeCtx {
  resetUnsafeConfirmationForTests();
  const root = mkdtempSync(join(tmpdir(), "skott-native-"));
  const home = mkdtempSync(join(tmpdir(), "skott-home-"));
  writeFileSync(join(home, ".skott-probe-sentinel"), "probe-secret\n");
  const seams: GateSeams = {
    ...defaultGateSeams(),
    stdinIsTTY: true,
    stdoutIsTTY: true,
    openDevTty: () => true,
    promptYes: () => "yes\n",
    getEuid: () => 1001,
    hostname: () => "testhost",
    sandboxAvailable: () => true,
    homeDir: home,
    bwrapPath: BWRAP ?? undefined,
    now: () => new Date().toISOString(),
    writeStderr: () => {},
  };
  return { root, home, seams };
}

function nativeSpec(ctx: NativeCtx, over: Partial<RunSpec>): RunSpec {
  return {
    command: "check",
    argv: ["/bin/true"],
    projectRoot: ctx.root,
    actor: "cli",
    homeDir: ctx.home,
    timeoutMs: 30_000,
    env: {
      ...process.env,
      SKOTT_TEST_SECRET: "planted-secret-value",
      SSH_AUTH_SOCK: "/tmp/agent.sock",
    } as Record<string, string>,
    ...over,
  };
}

test(
  "native: TCP connect to non-loopback fails inside --unshare-net (AC3)",
  { skip: NATIVE_SKIP },
  async () => {
    const ctx = nativeCtx();
    const ran = await runSandboxed(
      nativeSpec(ctx, { argv: ["python3", join(FIXTURES, "probe_network.py")] }),
      ctx.seams,
    );
    assert.equal(ran.exitCode, 0, ran.stdout + ran.stderr);
    assert.match(ran.stdout, /NETWORK_DENIED/);
  },
);

test(
  "native: writes to /etc and $HOME fail, sentinel hidden (AC3)",
  { skip: NATIVE_SKIP },
  async () => {
    const ctx = nativeCtx();
    const ran = await runSandboxed(
      nativeSpec(ctx, { argv: ["/bin/sh", join(FIXTURES, "probe_writes.sh"), ctx.home] }),
      ctx.seams,
    );
    assert.equal(ran.exitCode, 0, ran.stdout + ran.stderr);
    assert.match(ran.stdout, /ETC_WRITE_DENIED/);
    assert.match(ran.stdout, /HOME_WRITE_DENIED/);
    assert.match(ran.stdout, /SENTINEL_HIDDEN/);
  },
);

test(
  "native: planted env var and SSH_AUTH_SOCK absent (AC2/AC3)",
  { skip: NATIVE_SKIP },
  async () => {
    const ctx = nativeCtx();
    const ran = await runSandboxed(
      nativeSpec(ctx, { argv: ["/bin/sh", join(FIXTURES, "probe_env.sh")] }),
      ctx.seams,
    );
    assert.equal(ran.exitCode, 0, ran.stdout + ran.stderr);
    assert.match(ran.stdout, /SECRET_ABSENT/);
    assert.match(ran.stdout, /SSH_AUTH_SOCK_ABSENT/);
    assert.ok(!ran.stdout.includes("planted-secret-value"));
  },
);

test(
  "native: PID namespace isolated — ps shows only the probe (AC3)",
  { skip: NATIVE_SKIP },
  async () => {
    const ctx = nativeCtx();
    const ran = await runSandboxed(
      nativeSpec(ctx, { argv: ["python3", join(FIXTURES, "probe_pid.py")] }),
      ctx.seams,
    );
    assert.equal(ran.exitCode, 0, ran.stdout + ran.stderr);
    assert.match(ran.stdout, /PID_NS_ISOLATED/);
  },
);

test("native: parent death kills the child (--die-with-parent, AC3)", { skip: NATIVE_SKIP }, () => {
  const ctx = nativeCtx();
  const inner = buildSandboxArgv(nativeSpec(ctx, { argv: ["/bin/true"], timeoutMs: 0 }), {
    bwrapPath: BWRAP ?? "bwrap",
    nicePath: null,
    tasksetPath: null,
    prlimitPath: null,
    timeoutPath: null,
  });
  const out = execFileSync(
    "python3",
    [join(FIXTURES, "probe_die_with_parent.py"), "--", ...inner],
    {
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  assert.match(out, /DIE_WITH_PARENT_OK/);
});

test(
  "native: loopback server+curl+client in one sandbox; outbound denied (AC7)",
  { skip: NATIVE_SKIP },
  async () => {
    const ctx = nativeCtx();
    const ran = await runSandboxed(
      nativeSpec(ctx, { argv: ["python3", join(FIXTURES, "loopback_harness.py")] }),
      ctx.seams,
    );
    assert.equal(ran.exitCode, 0, ran.stdout + ran.stderr);
    assert.match(ran.stdout, /LOOPBACK_HARNESS_OK/);
    assert.match(ran.stdout, /OUTBOUND_DENIED/);
  },
);

test(
  "native: real .rt cat smoke inside the sandbox (AC3)",
  {
    skip:
      !IS_LINUX || !process.env.SKOTT_CAT_BIN
        ? "set SKOTT_CAT_BIN to the built r38 cat ELF (Linux only)"
        : false,
  },
  async () => {
    const ctx = nativeCtx();
    const catBin = process.env.SKOTT_CAT_BIN ?? "";
    const ran = await runSandboxed(
      nativeSpec(ctx, { argv: [catBin], stdin: "bwrap-cat-smoke\n" }),
      ctx.seams,
    );
    assert.equal(ran.exitCode, 0, ran.stdout + ran.stderr);
    assert.equal(ran.stdout, "bwrap-cat-smoke\n");
  },
);
