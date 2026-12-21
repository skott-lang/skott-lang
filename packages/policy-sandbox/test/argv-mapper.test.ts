import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { argvToPolicyRequest, validate, defaultGateSeams, type GateSeams } from "../src/index.ts";

function seams(over: Partial<GateSeams> = {}): GateSeams {
  return {
    ...defaultGateSeams(),
    stdinIsTTY: false,
    stdoutIsTTY: false,
    openDevTty: () => false,
    hostname: () => "testhost",
    now: () => "2026-01-01T00:00:00.000Z",
    writeStderr: () => {},
    ...over,
  };
}

const FIXTURES: { argv: unknown; request: Record<string, unknown> }[] = [
  { argv: ["check", "src/main.skott"], request: { command: "check", args: ["src/main.skott"] } },
  { argv: ["check", "src/main.skott", "--mode", "proved"], request: { command: "check", args: ["src/main.skott", "--mode", "proved"] } },
  { argv: ["config-get", "jeeves.model"], request: { command: "config-get", args: ["jeeves.model"] } },
  { argv: ["config", "get", "jeeves.model"], request: { command: "config-get", args: ["jeeves.model"] } },
  { argv: ["skott", "config", "set", "jeeves.temperature", "0", "--yes"], request: { command: "config-set", args: ["jeeves.temperature", "0"], yes: true } },
  { argv: ["lookup-lemma", "Nat.add_comm"], request: { command: "lookup-lemma", args: ["Nat.add_comm"] } },
  { argv: ["doctor", "--json"], request: { command: "doctor", args: ["--json"] } },
  { argv: ["setup", "--yes"], request: { command: "setup", args: [], yes: true } },
  {
    argv: ["remote-run", "check", "src/main.skott", "--mode", "proved", "--job", "job-1", "--session", "sess-1"],
    request: { command: "remote-run", args: ["src/main.skott"], payload: { command: "check", args: ["src/main.skott"], jobId: "job-1", sessionId: "sess-1", mode: "proved" }, yes: true },
  },
  {
    argv: ["remote-tail", "--remote", "r38", "--session", "sess-1", "--job", "job-1", "--since", "4"],
    request: { command: "remote-tail", args: ["--remote", "r38", "--session", "sess-1", "--job", "job-1", "--since", "4"] },
  },
];

test("AC2a: 10 argv fixtures map identically (one parse, protocol tokens)", () => {
  const root = "/proj";
  for (const f of FIXTURES) {
    const mapped = argvToPolicyRequest(f.argv, { actor: "jeeves", projectRoot: root });
    assert.equal(mapped.ok, true, JSON.stringify(f.argv));
    if (!mapped.ok) continue;
    const { actor, projectRoot, ...rest } = mapped.request;
    assert.equal(actor, "jeeves");
    assert.equal(projectRoot, root);
    assert.deepEqual(rest, f.request, `argv ${JSON.stringify(f.argv)}`);
  }
});

test("AC2a: shell strings, empty and non-string argv are structural failures, never requests", () => {
  for (const bad of ["check src/main.skott", "", [], ["check", 42], null, undefined, 42]) {
    const mapped = argvToPolicyRequest(bad, { actor: "jeeves", projectRoot: "/proj" });
    assert.equal(mapped.ok, false, JSON.stringify(bad));
  }
  assert.equal(argvToPolicyRequest(["remote-run", "check"], { actor: "jeeves", projectRoot: "/proj" }).ok, false, "remote-run needs mode/job/session");
  assert.equal(argvToPolicyRequest(["remote-run", "check", "--mode"], { actor: "jeeves", projectRoot: "/proj" }).ok, false, "flag without value");
});

test("AC2a: mapped fixtures validate identically through validate() (eval argv accepted)", () => {
  const root = mkdtempSync(join(tmpdir(), "skott-mapper-"));
  try {
    for (const f of FIXTURES) {
      const mapped = argvToPolicyRequest(f.argv, { actor: "jeeves", projectRoot: root });
      assert.equal(mapped.ok, true);
      if (!mapped.ok) continue;
      const decision = validate(mapped.request, seams());
      assert.equal(decision.allow, true, `${JSON.stringify(f.argv)} -> ${decision.reason ?? ""}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("AC2: unknown command passes through the mapper so validate() denies AND audits it", () => {
  const root = mkdtempSync(join(tmpdir(), "skott-mapper-deny-"));
  try {
    const mapped = argvToPolicyRequest(["rm", "-rf", "~"], { actor: "jeeves", projectRoot: root });
    assert.equal(mapped.ok, true, "mapper does not pre-judge the allow-list");
    if (!mapped.ok) return;
    const decision = validate(mapped.request, seams());
    assert.equal(decision.allow, false);
    assert.equal(decision.exit, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
