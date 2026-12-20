import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AuditRecordSchema, COMMAND_NAMES } from "../../protocol/src/index.ts";
import {
  MODEL_DATA_MAX_BYTES,
  MODEL_DATA_TRUNCATION_MARKER,
  classify,
  defaultGateSeams,
  validate,
  wrapModelData,
  type GateSeams,
} from "../src/index.ts";

function seams(over: Partial<GateSeams> = {}): GateSeams {
  return {
    ...defaultGateSeams(),
    stdinIsTTY: false,
    stdoutIsTTY: false,
    openDevTty: () => false,
    hostname: () => "testhost",
    now: () => "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

const JOB_SPEC = {
  command: "check",
  args: ["src/a.skott"],
  jobId: "job-1",
  sessionId: "sess-1",
  mode: "proved",
} as const;

test("AC1: >=30 denied command-table cases incl. rm, sh -c, ;, backticks, $(...)", () => {
  const denied = [
    "rm", "rm -rf /", "sh", "sh -c", "sh -c id", "bash", "bash -c id", "zsh", "eval", "exec",
    "sudo", "curl", "wget", "cat", "ls", "git", "find", "xargs", "nc", "ncat",
    "python", "python3 -c pass", "node -e x", "echo", "printf", "touch", "chmod", "chown",
    "kill", "pkill", "dd", "mkfs", "mount", "systemctl", "docker", "kubectl", "ssh", "scp",
    "rsync", "ftp", "telnet", "unknown-command", "check;rm -rf /", "check && id", "check | cat",
    "check `id`", "$(id)", "check $(id)", "", "config", "config-delete", "remote-run-now",
    "CHECK", " check", "check ", "../check",
  ];
  assert.ok(denied.length >= 30, `table has ${denied.length} cases`);
  for (const command of denied) {
    const d = validate({ command });
    assert.equal(d.allow, false, JSON.stringify(command));
    assert.equal(d.exit, 4, JSON.stringify(command));
  }
});

test("AC1: shell metacharacters in args are denied (no free shell)", () => {
  for (const arg of ["; rm -rf /", "$(id)", "`id`", "a && b", "a | b", "a > /etc/passwd", "line\nfeed", "a;b"]) {
    const d = validate({ command: "check", args: [arg] });
    assert.equal(d.allow, false, JSON.stringify(arg));
    assert.equal(d.exit, 4, JSON.stringify(arg));
  }
});

test("AC1/AC3: every closed-enum command is allowed under its tier conditions", () => {
  const expectedTier: Record<string, string> = {
    check: "code-execution", build: "code-execution", run: "code-execution",
    translate: "code-execution", bake: "code-execution", bench: "code-execution",
    lookup: "read", "lookup-contract": "read", "lookup-lemma": "read", pending: "read",
    audit: "read", explain: "read", doctor: "read", "config-get": "read", version: "read",
    "remote-tail": "read", mcp: "read",
    setup: "ask-first", "config-set": "ask-first", init: "ask-first", "remote-run": "ask-first",
  };
  for (const command of COMMAND_NAMES) {
    const req =
      command === "remote-run"
        ? { command, payload: JOB_SPEC, yes: true }
        : expectedTier[command] === "ask-first"
          ? { command, yes: true }
          : { command };
    const d = validate(req);
    assert.equal(d.allow, true, `${command}: ${d.reason ?? ""}`);
    assert.equal(d.tier, expectedTier[command], command);
    assert.equal(classify(command), expectedTier[command], command);
  }
  // Two-word spellings normalize to the closed names.
  assert.equal(validate({ command: "config get" }).allow, true);
  assert.equal(validate({ command: "config set", yes: true }).allow, true);
  assert.equal(classify("config set"), "ask-first");
});

test("AC3: tier table incl. contextual ask-first elevation; unknown fails closed", () => {
  assert.equal(classify("check", { writesOutsideProject: true }), "ask-first");
  assert.equal(classify("lookup", { network: true }), "ask-first");
  assert.equal(classify("doctor", { escalation: true }), "ask-first");
  assert.equal(classify("build", { remoteHostChange: true }), "ask-first");
  assert.equal(classify("definitely-unknown"), "ask-first");
  assert.equal(classify(""), "ask-first");
  const d = validate({ command: "check", writesOutsideProject: true }, seams());
  assert.equal(d.allow, false);
  assert.equal(d.tier, "ask-first");
});

test("AC2: 8+ path cases incl. symlink escape via realpath", () => {
  const root = mkdtempSync(join(tmpdir(), "skott-policy-root-"));
  const outside = mkdtempSync(join(tmpdir(), "skott-policy-outside-"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "inside.txt"), "in");
  writeFileSync(join(root, "src", "nested.txt"), "in");
  writeFileSync(join(outside, "secret.txt"), "out");
  symlinkSync(join(outside, "secret.txt"), join(root, "link-escape.txt"));
  symlinkSync(join(root, "inside.txt"), join(root, "link-inside.txt"));
  symlinkSync(outside, join(root, "linkdir"));
  const cases: Array<[string, boolean]> = [
    ["inside.txt", true],
    ["src/nested.txt", true],
    ["../escape.txt", false],
    ["src/../../escape.txt", false],
    [join(outside, "secret.txt"), false],
    [join(root, "inside.txt"), true],
    ["link-escape.txt", false],
    ["link-inside.txt", true],
    ["src/new-file.txt", true],
    ["linkdir/secret.txt", false],
  ];
  assert.ok(cases.length >= 8);
  for (const [p, ok] of cases) {
    const d = validate({ command: "check", paths: [p], projectRoot: root });
    assert.equal(d.allow, ok, `${p} -> ${d.reason ?? "allowed"}`);
    if (!ok) assert.equal(d.exit, 4, p);
  }
});

test("AC3: remote-run accepts only a typed JobSpec; extra key / string payload denied", () => {
  const root = mkdtempSync(join(tmpdir(), "skott-policy-remote-"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "a.skott"), "x");
  const ok = validate({ command: "remote-run", payload: JOB_SPEC, yes: true, projectRoot: root });
  assert.equal(ok.allow, true, ok.reason ?? "");
  assert.equal(ok.tier, "ask-first");

  const extra = validate({ command: "remote-run", payload: { ...JOB_SPEC, shell: "rm -rf /" }, yes: true });
  assert.equal(extra.allow, false);
  assert.equal(extra.exit, 4);

  const stringPayload = validate({ command: "remote-run", payload: "check src/a.skott; rm -rf /", yes: true });
  assert.equal(stringPayload.allow, false);
  assert.equal(stringPayload.exit, 4);

  const missing = validate({ command: "remote-run", payload: { command: "check", args: [] }, yes: true });
  assert.equal(missing.allow, false);

  const innerRm = validate({ command: "remote-run", payload: { ...JOB_SPEC, command: "rm" }, yes: true });
  assert.equal(innerRm.allow, false);

  const innerShellArg = validate({ command: "remote-run", payload: { ...JOB_SPEC, args: ["$(id)"] }, yes: true });
  assert.equal(innerShellArg.allow, false);

  const innerSetup = validate({ command: "remote-run", payload: { ...JOB_SPEC, command: "setup" }, yes: true });
  assert.equal(innerSetup.allow, false);

  const noPayload = validate({ command: "remote-run", yes: true });
  assert.equal(noPayload.allow, false);
});

test("AC4: ask-first with no TTY and no --yes denies fail-closed; TTY or --yes allows", () => {
  const noTty = seams({ stdinIsTTY: false });
  for (const command of ["setup", "config-set", "init"]) {
    const d = validate({ command }, noTty);
    assert.equal(d.allow, false, command);
    assert.equal(d.exit, 4, command);
  }
  assert.equal(validate({ command: "setup" }, seams({ stdinIsTTY: true })).allow, true);
  assert.equal(validate({ command: "setup", yes: true }, noTty).allow, true);
  // Read tier needs no confirmation even without a TTY.
  assert.equal(validate({ command: "lookup" }, noTty).allow, true);
});

test("AC5: 5 decisions append 5 audit records, mode 0600, planted secret absent", () => {
  const root = mkdtempSync(join(tmpdir(), "skott-policy-audit-"));
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "a.skott"), "x");
  const s = seams();
  const secret = "PLANTED_SECRET_XYZ_123";
  validate({ command: "lookup", args: ["foo"], actor: "mcp", projectRoot: root }, s);
  validate({ command: "check", args: [secret], actor: "cli", projectRoot: root }, s);
  validate({ command: "rm", actor: "cli", projectRoot: root }, s);
  validate({ command: "setup", yes: true, actor: "cli", projectRoot: root }, s);
  validate({ command: "remote-run", payload: JOB_SPEC, yes: true, actor: "cli", projectRoot: root }, s);

  const file = join(root, ".skott", "audit.log");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const text = readFileSync(file, "utf8");
  assert.equal(text.includes(secret), false, "planted secret must never appear in audit.log");
  const lines = text.trim().split("\n").filter(Boolean);
  assert.equal(lines.length, 5);
  const records = lines.map((l) => AuditRecordSchema.parse(JSON.parse(l) as unknown));
  assert.deepEqual(records.map((r) => r.decision), ["allow", "allow", "refuse", "allow", "allow"]);
  assert.equal(records[0]?.actor, "mcp");
  assert.equal(records[3]?.tier, "setup");
  assert.equal(records[4]?.jobId, "job-1");
  assert.equal(records[4]?.command, "remote-run");
  for (const r of records) assert.match(r.argvHash, /^[0-9a-f]{64}$/);
});

test("AC5 failure path: audit append failure denies fail-closed with exit 3", () => {
  const root = mkdtempSync(join(tmpdir(), "skott-policy-auditfail-"));
  mkdirSync(join(root, ".skott", "audit.log"), { recursive: true }); // audit.log as a directory: append must fail
  const d = validate({ command: "lookup", projectRoot: root }, seams());
  assert.equal(d.allow, false);
  assert.equal(d.exit, 3);
});

test("AC6: 1 MB model-facing data is truncated with marker at documented caps", () => {
  const big = "x".repeat(1024 * 1024);
  const wrapped = wrapModelData(big);
  assert.equal(wrapped.truncated, true);
  assert.ok(wrapped.data.includes(MODEL_DATA_TRUNCATION_MARKER));
  assert.ok(Buffer.byteLength(wrapped.data, "utf8") <= MODEL_DATA_MAX_BYTES + MODEL_DATA_TRUNCATION_MARKER.length + 2);
  assert.ok(Buffer.byteLength(wrapped.data, "utf8") < 1024 * 1024);

  const manyLines = Array.from({ length: 2000 }, () => "line").join("\n");
  const lineWrapped = wrapModelData(manyLines);
  assert.equal(lineWrapped.truncated, true);
  assert.ok(lineWrapped.data.split("\n").length <= 502);
  assert.ok(lineWrapped.data.includes(MODEL_DATA_TRUNCATION_MARKER));

  const small = wrapModelData("hello\nworld");
  assert.deepEqual(small, { data: "hello\nworld", truncated: false });

  const atCap = wrapModelData(Array.from({ length: 500 }, () => "a").join("\n"));
  assert.equal(atCap.truncated, false);
});
