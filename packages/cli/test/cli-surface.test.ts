import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { VersionInfoSchema } from "../../protocol/src/index.ts";
import {
  defaultGateSeams,
  resetUnsafeConfirmationForTests,
  type GateSeams,
} from "../../policy-sandbox/src/index.ts";
import {
  looksLikeSecretValue,
  readHostRole,
  runConfigCommand,
  shannonEntropy,
} from "../src/config.ts";
import { runDoctorCommand } from "../src/doctor.ts";
import { EXIT_CODES, mapProgrammeExit } from "../src/exit-codes.ts";
import { main } from "../src/index.ts";
import { runRemoteSession, type RemoteMcpBackend, type RemoteRunResult } from "../src/remote.ts";

const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";
const LOCAL_VERSION = VersionInfoSchema.parse({ version: "0.1.0", schemaVersion: 1 });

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

function project(over: { toml?: string; files?: Record<string, string> } = {}): string {
  const root = mkdtempSync(join(tmpdir(), "skott-surface-"));
  writeFileSync(
    join(root, "skott.toml"),
    over.toml ??
      `[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "${REV}"\nsha256 = "${"0".repeat(64)}"\n`,
  );
  for (const [name, content] of Object.entries(over.files ?? { "main.rt": "fn main() {}" })) {
    writeFileSync(join(root, name), content);
  }
  return root;
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, writeOut: (t: string) => out.push(t), writeErr: (t: string) => err.push(t) };
}

// ---------------------------------------------------------------------------
// AC1: ONE exit-code table, one case per code per command
// (check, build, run, doctor, mcp). Codes a command cannot emit are
// listed as n/a with the reason — the coverage assertion below fails
// if any command/code cell is neither exercised nor documented n/a.
// ---------------------------------------------------------------------------

interface TableRow {
  command: string;
  code: number;
  scenario: string;
  na?: string;
  run?: () => Promise<number>;
}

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

function doctorSeams(over: Record<string, unknown> = {}) {
  return {
    totalMemBytes: () => 64 * 1024 ** 3,
    detectAvx2: () => true,
    freeDiskBytes: () => 100 * 1024 ** 3,
    which: (name: string) => `/usr/bin/${name}`,
    diskPath: "/tmp",
    cacheDir: "/tmp/skott-cache-test",
    cacheSizeBytes: () => 42 * 1024 ** 2,
    sandboxProbe: () => HEALTHY_PROBE,
    ...over,
  };
}

async function tableRows(): Promise<TableRow[]> {
  const rows: TableRow[] = [];
  const add = (command: string, code: number, scenario: string, run: () => Promise<number>) =>
    rows.push({ command, code, scenario, run });

  // check + build share the same dispatch; exercise both names.
  for (const cmd of ["check", "build"] as const) {
    add(cmd, 0, "dry-run prints argv", async () => {
      resetUnsafeConfirmationForTests();
      const root = project();
      const c = capture();
      return main([cmd, "--dry-run", "main.rt"], {
        platform: "linux",
        cwd: root,
        env: { SKOTT_COMPILER_TREE: root, PATH: "/usr/bin:/bin" },
        gate: fakeGate({ sandboxAvailable: () => true }),
        ...c,
      });
    });
    add(cmd, 1, "proof failed (remote session result exit 1)", async () => {
      const root = project();
      const c = capture();
      return main([cmd, "--remote", "skott@192.168.1.40", "main.rt"], {
        cwd: root,
        gate: fakeGate(),
        remoteSession: async () => 1,
        ...c,
      });
    });
    add(cmd, 2, "usage: unknown flag", async () =>
      main(["--bogus"], {
        cwd: project(),
        gate: fakeGate(),
        writeOut: () => {},
        writeErr: () => {},
      }),
    );
    add(cmd, 2, "usage: remote version/pin handshake mismatch", async () =>
      runRemoteSession({
        host: "skott@192.168.1.40",
        remoteDirBase: "/data/skott-run",
        projectRoot: "/tmp/proj",
        command: cmd,
        args: ["main.rt"],
        localVersion: LOCAL_VERSION,
        writeOut: () => {},
        writeErr: () => {},
        pollMs: 1,
        seams: {
          sshRun: async (): Promise<RemoteRunResult> => ({
            exitCode: 0,
            stdout: '{"version":"0.9.0","schemaVersion":1}',
            stderr: "",
          }),
          rsyncRun: async () => {
            throw new Error("must not rsync");
          },
        },
      }),
    );
    add(cmd, 2, "usage: unsupported [language].edition", async () => {
      const root = project({
        toml: `[language]\nedition = "9.9"\n[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "${REV}"\nsha256 = "${"0".repeat(64)}"\n`,
      });
      const c = capture();
      const code = await main([cmd, "main.rt"], {
        platform: "linux",
        cwd: root,
        env: { SKOTT_COMPILER_TREE: root, PATH: "/usr/bin:/bin" },
        gate: fakeGate({ sandboxAvailable: () => true }),
        ...c,
      });
      assert.match(c.err.join("\n"), /edition/);
      return code;
    });
    add(cmd, 3, "environment missing: no compiler tree / no sandbox", async () => {
      const root = project();
      const c = capture();
      return main([cmd, "main.rt"], {
        platform: "linux",
        cwd: root,
        env: {},
        gate: fakeGate(),
        ...c,
      });
    });
    add(cmd, 4, "policy refused: --unsafe-no-sandbox --remote", async () => {
      resetUnsafeConfirmationForTests();
      const root = project();
      const c = capture();
      return main([cmd, "--unsafe-no-sandbox", "--remote", "skott@192.168.1.40", "main.rt"], {
        cwd: root,
        gate: fakeGate(),
        ...c,
      });
    });
  }

  // run
  const localArtefact = () =>
    project({ files: { prog: "#!/bin/sh\necho hi\n", "main.rt": "fn main() {}" } });
  add("run", 0, "local artefact executes (kernel 7.0, sandbox seam)", async () => {
    const root = localArtefact();
    const c = capture();
    return main(["run", "prog"], {
      platform: "linux",
      kernelRelease: "7.0.0-29-generic",
      cwd: root,
      gate: fakeGate({ sandboxAvailable: () => true }),
      localRun: async () => ({ exitCode: 0, stdout: "hi\n", stderr: "" }),
      ...c,
    });
  });
  add("run", 1, "executed programme fails (exit 7 -> proof failed)", async () => {
    const root = localArtefact();
    const c = capture();
    return main(["run", "prog"], {
      platform: "linux",
      kernelRelease: "7.0.0-29-generic",
      cwd: root,
      gate: fakeGate({ sandboxAvailable: () => true }),
      localRun: async () => ({ exitCode: 7, stdout: "", stderr: "boom\n" }),
      ...c,
    });
  });
  add("run", 2, "usage: no target", async () =>
    main(["run"], { cwd: project(), gate: fakeGate(), writeOut: () => {}, writeErr: () => {} }),
  );
  add("run", 3, "environment missing: kernel 5.15 below floor, no run host", async () => {
    const root = localArtefact();
    const c = capture();
    const code = await main(["run", "prog"], {
      platform: "linux",
      kernelRelease: "5.15.0-208-generic",
      cwd: root,
      gate: fakeGate(),
      ...c,
    });
    assert.match(c.err.join("\n"), /runHost|6\.18/);
    return code;
  });
  add("run", 4, "policy refused: --unsafe-no-sandbox never covers run", async () => {
    const root = localArtefact();
    const c = capture();
    return main(["run", "--unsafe-no-sandbox", "prog"], { cwd: root, gate: fakeGate(), ...c });
  });

  // doctor
  add("doctor", 0, "all probes ok", async () => runDoctorCommand(doctorSeams() as never, () => {}));
  rows.push({
    command: "doctor",
    code: 1,
    scenario: "proof step",
    na: "doctor is a read-only preflight with no proof step; exit 1 is never emitted (0 ok / 3 any fail)",
  });
  add("doctor", 2, "usage: unknown flag", async () =>
    main(["doctor", "--bogus"], {
      cwd: project(),
      gate: fakeGate(),
      writeOut: () => {},
      writeErr: () => {},
    }),
  );
  add("doctor", 3, "environment missing: RAM probe fails", async () =>
    runDoctorCommand(doctorSeams({ totalMemBytes: () => 1024 ** 3 }) as never, () => {}),
  );
  add("doctor", 4, "policy refused: --unsafe-no-sandbox never covers doctor", async () => {
    const root = project();
    const c = capture();
    return main(["doctor", "--unsafe-no-sandbox"], { cwd: root, gate: fakeGate(), ...c });
  });

  // mcp (E03-S07): the stdio server owns stdout; exit 0 = clean EOF,
  // exit 3 = server/env failure. Tool-level failures ride ErrorObject
  // inside frames, never process exit 1.
  add("mcp", 0, "success: stdio runner seam exits 0 at EOF", async () => {
    const root = project();
    const c = capture();
    let sawInfo: unknown;
    const code = await main(["mcp"], {
      cwd: root,
      gate: fakeGate(),
      ...c,
      mcpStdio: async (deps) => {
        sawInfo = deps.info;
        return 0;
      },
    });
    assert.equal((sawInfo as { compilerRev?: string })?.compilerRev, REV);
    return code;
  });
  rows.push({
    command: "mcp",
    code: 1,
    scenario: "proof failed",
    na: "MCP tool errors ride ErrorObject in frames, not process exit 1 (E03-S07 AC2)",
  });
  add("mcp", 2, "usage: unknown flag", async () =>
    main(["mcp", "--bogus"], {
      cwd: project(),
      gate: fakeGate(),
      writeOut: () => {},
      writeErr: () => {},
    }),
  );
  add("mcp", 3, "env missing: stdio runner seam returns 3", async () => {
    const root = project();
    const c = capture();
    return main(["mcp"], {
      cwd: root,
      gate: fakeGate(),
      ...c,
      mcpStdio: async () => 3,
    });
  });
  add(
    "mcp",
    0,
    "success: --remote wires the remote backend into the local stdio server (E03-S08)",
    async () => {
      const root = project();
      const c = capture();
      const started: unknown[] = [];
      const fakeBackend: RemoteMcpBackend = {
        start: async (command, relPaths, mode) => {
          started.push({ command, relPaths, mode });
          return {
            jobId: "job-remote-1",
            progress: { seq: 0, phase: "started", lastLine: "remote" },
          };
        },
        getJob: async (input) => {
          throw new RangeError(`job not found: ${input.jobId}`);
        },
        runSync: async () => ({ exit: 0, diagnostics: [], artifacts: [] }),
      };
      let sawGetJob = false;
      const code = await main(["mcp", "--remote", "skott@192.168.1.40"], {
        cwd: root,
        gate: fakeGate(),
        ...c,
        remoteMcpBackend: (() => fakeBackend) as never,
        mcpStdio: async (deps) => {
          sawGetJob = deps.getJob !== undefined;
          const out = await deps.check!({
            paths: ["main.rt"],
            mode: "proved",
            wait: false,
            projectRoot: root,
          });
          assert.equal((out as { jobId?: string }).jobId, "job-remote-1");
          return 0;
        },
      });
      assert.ok(sawGetJob, "remote get_job backend injected");
      assert.deepEqual(started, [{ command: "check", relPaths: ["main.rt"], mode: "proved" }]);
      return code;
    },
  );
  add("mcp", 4, "policy refused: --unsafe-no-sandbox never covers mcp", async () => {
    const root = project();
    const c = capture();
    return main(["mcp", "--unsafe-no-sandbox"], { cwd: root, gate: fakeGate(), ...c });
  });
  return rows;
}

test("exit codes: the table is exactly 0 ok / 1 proof / 2 usage / 3 env / 4 policy (AC1)", () => {
  assert.deepEqual(
    { ...EXIT_CODES },
    { ok: 0, proofFailed: 1, usage: 2, envMissing: 3, policyRefused: 4 },
  );
});

test("exit-code table: one case per code per command (check/build/run/doctor/mcp), n/a documented (AC1)", async () => {
  const rows = await tableRows();
  for (const row of rows) {
    if (row.na !== undefined) continue;
    const code = await row.run!();
    assert.equal(code, row.code, `${row.command} exit ${row.code} (${row.scenario})`);
  }
  for (const cmd of ["check", "build", "run", "doctor", "mcp"]) {
    for (const code of [0, 1, 2, 3, 4]) {
      const covered = rows.some((r) => r.command === cmd && r.code === code);
      assert.ok(covered, `${cmd} code ${code} neither exercised nor documented n/a`);
    }
  }
});

test("check --local: config [remote].host does not re-dispatch remotely (nested-build guard)", async () => {
  resetUnsafeConfirmationForTests();
  const root = project({
    toml: `[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "${REV}"\nsha256 = "${"0".repeat(64)}"\n[remote]\nhost = "skott@192.168.1.40"\n`,
  });
  const c = capture();
  let sessions = 0;
  const code = await main(["check", "--local", "--dry-run", "main.rt"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: root, PATH: "/usr/bin:/bin" },
    gate: fakeGate({ sandboxAvailable: () => true }),
    remoteSession: async () => {
      sessions++;
      return 1;
    },
    ...c,
  });
  assert.equal(code, 0, "--local executes the local dry-run path");
  assert.equal(sessions, 0, "no remote session dispatched");
  assert.match(c.out.join(""), /--unshare-net/, "local sandbox argv printed");
});

// ---------------------------------------------------------------------------
// AC2: --json — stdout only NDJSON events + one final object (jq -c .
// parses every line); human/log lines go to stderr. Four commands.
// ---------------------------------------------------------------------------

function assertAllJsonLines(lines: string[], what: string): Record<string, unknown>[] {
  assert.ok(lines.length > 0, `${what}: no stdout lines`);
  return lines.map((l) => {
    const v = JSON.parse(l) as unknown;
    assert.ok(
      typeof v === "object" && v !== null,
      `${what}: stdout line is not a JSON object: ${l.slice(0, 80)}`,
    );
    return v as Record<string, unknown>;
  });
}

test("--json: version emits one parseable final object (AC2)", async () => {
  const c = capture();
  const code = await main(["version", "--json"], { ...c });
  assert.equal(code, 0);
  const lines = assertAllJsonLines(c.out, "version");
  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.version, "0.1.0");
});

test("--json: doctor events + final object on stdout, human render on stderr (AC2)", async () => {
  const c = capture();
  const code = await main(["doctor", "--json"], { writeOut: c.writeOut, writeErr: c.writeErr });
  assert.ok(code === 0 || code === 3);
  const parsed = assertAllJsonLines(c.out, "doctor");
  const last = parsed[parsed.length - 1];
  assert.equal(last?.command, "doctor");
  assert.equal(last?.exit, code);
  assert.ok(
    parsed.slice(0, -1).every((l) => l.event === "doctor-check"),
    "events precede the final object",
  );
  assert.match(c.err.join("\n"), /RAM:/, "human render went to stderr");
  assert.ok(!c.out.join("\n").includes("RAM:"), "no human lines on stdout");
});

test("--json: check --dry-run argv event + final object (AC2)", async () => {
  resetUnsafeConfirmationForTests();
  const root = project();
  const c = capture();
  const code = await main(["check", "--json", "--dry-run", "main.rt"], {
    platform: "linux",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: root, PATH: "/usr/bin:/bin" },
    gate: fakeGate({ sandboxAvailable: () => true }),
    ...c,
  });
  assert.equal(code, 0);
  const parsed = c.out.map((l) => JSON.parse(l) as unknown);
  assert.ok(Array.isArray(parsed[0]), "dry-run argv array line");
  const last = parsed[parsed.length - 1] as Record<string, unknown>;
  assert.equal(last.command, "check");
  assert.equal(last.exit, 0);
});

test("--json: config get event + final object on stdout, human lines on stderr (AC2)", async () => {
  const home = mkdtempSync(join(tmpdir(), "skott-home-json-"));
  const env = { HOME: home };
  assert.equal(
    await main(["config", "set", "ssh.alias", "skott@192.168.1.40"], {
      env,
      writeOut: () => {},
      writeErr: () => {},
    }),
    0,
  );
  const c = capture();
  const code = await main(["config", "get", "--json"], { env, ...c });
  assert.equal(code, 0);
  const parsed = assertAllJsonLines(c.out, "config");
  assert.equal(parsed[0]?.event, "config");
  assert.equal(parsed[parsed.length - 1]?.command, "config");
  assert.match(c.err.join("\n"), /ssh\.alias/);
});

// ---------------------------------------------------------------------------
// AC4: config get|set — env-var-name references only; plaintext key
// values rejected by key name AND by shape; path/URL/model pass.
// ---------------------------------------------------------------------------

test("config: set/get round-trips ssh alias, jeeves endpoint/model, escalation provider (AC4)", async () => {
  const home = mkdtempSync(join(tmpdir(), "skott-home-cfg-"));
  const env = { HOME: home };
  for (const [k, v] of [
    ["ssh.alias", "skott@192.168.1.40"],
    ["jeeves.endpoint", "https://api.example.com/v1"],
    ["jeeves.model", "claude-sonnet-4-5-20250929"],
    ["escalation.provider", "anthropic"],
    ["jeeves.apiKeyEnv", "ANTHROPIC_API_KEY"],
  ] as const) {
    const c = capture();
    assert.equal(await main(["config", "set", k, v], { env, ...c }), 0, k);
  }
  const text = readFileSync(join(home, ".config", "skott", "config.toml"), "utf8");
  assert.match(text, /\[ssh\]\nalias = "skott@192\.168\.1\.40"/);
  assert.match(text, /apiKeyEnv = "ANTHROPIC_API_KEY"/, "key referenced by env-var NAME only");
  const got = runConfigCommand({ paths: ["get", "jeeves.model"], homeDir: home });
  assert.equal(got.exit, 0);
  assert.deepEqual(got.lines, ["jeeves.model = claude-sonnet-4-5-20250929"]);
});

test("config: plaintext key rejected by apiKey-like NAME, value never echoed or written (AC4)", async () => {
  const home = mkdtempSync(join(tmpdir(), "skott-home-name-"));
  const env = { HOME: home };
  assert.equal(
    await main(["config", "set", "ssh.alias", "r38"], {
      env,
      writeOut: () => {},
      writeErr: () => {},
    }),
    0,
  );
  const before = readFileSync(join(home, ".config", "skott", "config.toml"), "utf8");
  const secret = "sensitive-value-123";
  for (const key of ["jeeves.apiKey", "jeeves.api_key", "escalation.token", "ssh.password"]) {
    const c = capture();
    const code = await main(["config", "set", key, secret], { env, ...c });
    assert.equal(code, 2, key);
    assert.match(c.err.join("\n") + c.out.join("\n"), /env-var NAME/);
    assert.ok(
      !c.err.join("\n").includes(secret) && !c.out.join("\n").includes(secret),
      `${key}: rejected value must never be echoed`,
    );
  }
  assert.equal(
    readFileSync(join(home, ".config", "skott", "config.toml"), "utf8"),
    before,
    "nothing written",
  );
});

test("config: long random-looking value rejected by SHAPE under a neutral name (AC4)", async () => {
  const home = mkdtempSync(join(tmpdir(), "skott-home-shape-"));
  const env = { HOME: home };
  const secret = "xK9f2Qw8PzR4mNv7TyH3sJ6dKq9";
  const c = capture();
  const code = await main(["config", "set", "jeeves.model", secret], { env, ...c });
  assert.equal(code, 2);
  assert.match(c.err.join("\n") + c.out.join("\n"), /plaintext secret|random-looking/);
  assert.ok(
    !c.err.join("\n").includes(secret) && !c.out.join("\n").includes(secret),
    "rejected value never echoed",
  );
  assert.equal(existsSync(join(home, ".config", "skott", "config.toml")), false, "nothing written");
  // known prefixes rejected by shape too
  assert.ok(looksLikeSecretValue("sk-proj-abcdefghijklmnopqrstuv"));
  assert.ok(looksLikeSecretValue("ghp_abcdefghijklmnopqrstuvwx"));
  assert.ok(looksLikeSecretValue("AKIAIOSFODNN7EXAMPLE"));
  assert.ok(looksLikeSecretValue("a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8"));
});

test("exit table: mapProgrammeExit maps every programme exit into {0..4} (AC1 HIGH-1 sink helper)", () => {
  assert.equal(mapProgrammeExit(0), 0);
  assert.equal(mapProgrammeExit(1), 1);
  assert.equal(mapProgrammeExit(2), 2);
  assert.equal(mapProgrammeExit(3), 3);
  assert.equal(mapProgrammeExit(4), 4);
  assert.equal(mapProgrammeExit(7), 1);
  assert.equal(mapProgrammeExit(124), 1);
  assert.equal(mapProgrammeExit(137), 1);
  assert.equal(mapProgrammeExit(-1), 1);
  assert.equal(mapProgrammeExit(null), 3);
  assert.equal(mapProgrammeExit(undefined), 3);
});

test("config: slash-bearing random secret is rejected by SHAPE — '/' anywhere is no exemption (AC4 MEDIUM)", async () => {
  const slashy = "xK9f2Qw8PzR4mNv7/TyH3sJ6dKq9Bm4Zx";
  assert.ok(
    slashy.length >= 32 && shannonEntropy(slashy) >= 3.8,
    "fixture sanity: long + high entropy",
  );
  assert.equal(looksLikeSecretValue(slashy), true, "slashy random secret must be flagged");
  assert.equal(
    looksLikeSecretValue(`${slashy}/extra9Qw"`),
    true,
    "trailing slash segment must not exempt either",
  );
  const home = mkdtempSync(join(tmpdir(), "skott-home-slashy-"));
  const c = capture();
  const code = await main(["config", "set", "jeeves.model", slashy], { env: { HOME: home }, ...c });
  assert.equal(code, 2);
  assert.ok(
    !c.err.join("\n").includes(slashy) && !c.out.join("\n").includes(slashy),
    "rejected value never echoed",
  );
  assert.equal(existsSync(join(home, ".config", "skott", "config.toml")), false, "nothing written");
  // Endpoint key: shape leg is exempt there (URL validated separately), same shape elsewhere is not.
  assert.equal(
    looksLikeSecretValue(
      "https://xK9f2Qw8PzR4mNv7TyH3sJ6dKq9Bm4Zx.example.com/v1",
      "jeeves.endpoint",
    ),
    false,
    "endpoint URL exempt by key",
  );
  assert.equal(
    runConfigCommand({
      paths: ["set", "jeeves.endpoint", "https://api.example.com/v1"],
      homeDir: home,
    }).exit,
    0,
  );
});

test("config: shape rule passes a path, a URL and model names (no false positives) (AC4)", () => {
  assert.equal(looksLikeSecretValue("/data/skott-run/e02s07/tree/rattle"), false, "path");
  assert.equal(looksLikeSecretValue("https://api.openai.com/v1"), false, "URL");
  assert.equal(looksLikeSecretValue("claude-sonnet-4-5-20250929"), false, "model name");
  assert.equal(looksLikeSecretValue("gpt-4o-mini-2024-07-18"), false, "model name");
  assert.ok(shannonEntropy("xK9f2Qw8PzR4mNv7TyH3sJ6dKq9") >= 4.5, "entropy fixture sanity");
  const home = mkdtempSync(join(tmpdir(), "skott-home-ok-"));
  assert.equal(
    runConfigCommand({
      paths: ["set", "jeeves.endpoint", "https://api.openai.com/v1"],
      homeDir: home,
    }).exit,
    0,
  );
  assert.equal(
    runConfigCommand({
      paths: ["set", "jeeves.model", "claude-sonnet-4-5-20250929"],
      homeDir: home,
    }).exit,
    0,
  );
});

test("run: unsupported [language].edition exits 2 on local source path before building (AC1 LOW)", async () => {
  const root = project({
    toml: `[language]\nedition = "9.9"\n[compiler]\nrepo = "https://github.com/anthropics/rattle"\nrev = "${REV}"\nsha256 = "${"0".repeat(64)}"\n`,
  });
  const c = capture();
  let localRunCalls = 0;
  const code = await main(["run", "main.rt"], {
    platform: "linux",
    kernelRelease: "7.0.0-29-generic",
    cwd: root,
    env: { SKOTT_COMPILER_TREE: root, PATH: "/usr/bin:/bin" },
    gate: fakeGate({ sandboxAvailable: () => true }),
    localRun: async () => {
      localRunCalls++;
      return { exitCode: 0, stdout: "", stderr: "" };
    },
    ...c,
  });
  assert.equal(code, 2);
  assert.match(c.err.join("\n"), /edition/);
  assert.equal(localRunCalls, 0, "nothing executed");
});

test("config: set refuses on unreadable existing config instead of overwriting it (AC4 LOW)", async () => {
  const home = mkdtempSync(join(tmpdir(), "skott-home-unreadable-"));
  // A directory where the config file belongs: reads fail deterministically (EISDIR) on any uid.
  mkdirSync(join(home, ".config", "skott", "config.toml"), { recursive: true });
  const result = runConfigCommand({ paths: ["set", "ssh.alias", "r38"], homeDir: home });
  assert.equal(result.exit, 3);
  assert.match(result.lines.join("\n"), /cannot read|unreadable/i);
  assert.ok(
    existsSync(join(home, ".config", "skott", "config.toml")),
    "existing entry untouched (still a directory, no fresh overwrite)",
  );
});

test("config: host.role round-trips build|run, bogus refused, readHostRole defaults build (AC5 role-aware doctor)", () => {
  const home = mkdtempSync(join(tmpdir(), "skott-home-role-"));
  assert.equal(readHostRole(home), "build", "missing config defaults to build (stricter)");
  assert.equal(runConfigCommand({ paths: ["set", "host.role", "run"], homeDir: home }).exit, 0);
  assert.equal(readHostRole(home), "run");
  assert.match(
    readFileSync(join(home, ".config", "skott", "config.toml"), "utf8"),
    /\[host\]\nrole = "run"/,
  );
  assert.equal(runConfigCommand({ paths: ["set", "host.role", "bogus"], homeDir: home }).exit, 2);
  assert.equal(readHostRole(home), "run", "rejected set writes nothing");
  assert.equal(runConfigCommand({ paths: ["set", "host.role", "build"], homeDir: home }).exit, 0);
  assert.equal(readHostRole(home), "build");
});

test("doctor: run floor informational on build host, gating on run host (build-host r38 regression)", async () => {
  const belowFloor = { ...HEALTHY_PROBE, kernel: "5.15.0-208-generic" };
  const buildOut: string[] = [];
  const buildCode = await runDoctorCommand(
    doctorSeams({ sandboxProbe: () => belowFloor, runHostConfigured: true }) as never,
    (t) => buildOut.push(t),
  );
  assert.equal(buildCode, 0, "build host below the floor: doctor all ok (E02-S07 AC2)");
  assert.match(buildOut.join("\n"), /run floor.*5\.15\.0-208-generic.*run routes to the run host/);
  const runOut: string[] = [];
  const runCode = await runDoctorCommand(
    doctorSeams({ hostRole: "run", sandboxProbe: () => belowFloor }) as never,
    (t) => runOut.push(t),
  );
  assert.equal(runCode, 3, "run host below the floor: fails closed");
  assert.match(runOut.join("\n"), /fail\s+run floor/);
  // Production-path probe: ./skott.toml [remote].runHost, validated, silent when absent.
  const { readConfiguredRunHost } = await import("../src/pin.ts");
  const proj = mkdtempSync(join(tmpdir(), "skott-runhost-"));
  assert.equal(readConfiguredRunHost(proj), null, "no skott.toml: not configured, no crash");
  writeFileSync(join(proj, "skott.toml"), '[remote]\nrunHost = "skott@192.168.1.141"\n');
  assert.equal(readConfiguredRunHost(proj), "skott@192.168.1.141");
  writeFileSync(join(proj, "skott.toml"), '[remote]\nrunHost = "bad; rm -rf /"\n');
  assert.equal(readConfiguredRunHost(proj), null, "invalid runHost reads as not configured");
});

test("config: apiKeyEnv must be an env-var NAME; unknown keys and missing config exit defined codes (AC4)", async () => {
  const home = mkdtempSync(join(tmpdir(), "skott-home-env-"));
  const env = { HOME: home };
  const bad = runConfigCommand({
    paths: ["set", "jeeves.apiKeyEnv", "xK9f2Qw8PzR4mNv7TyH3sJ6dKq9"],
    homeDir: home,
  });
  assert.equal(bad.exit, 2);
  assert.ok(!bad.lines.join("\n").includes("xK9f2Qw8PzR4mNv7TyH3sJ6dKq9"));
  assert.equal(runConfigCommand({ paths: ["set", "bogus.key", "v"], homeDir: home }).exit, 2);
  assert.equal(runConfigCommand({ paths: ["get"], homeDir: home }).exit, 3, "no config file yet");
  assert.equal(runConfigCommand({ paths: ["get", "bogus.key"], homeDir: home }).exit, 2);
  const c = capture();
  assert.equal(await main(["config", "set", "jeeves.endpoint", "not a url"], { env, ...c }), 2);
  assert.equal(await main(["config", "bogus"], { env, ...c }), 2);
});
