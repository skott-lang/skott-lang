import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AuditRecordSchema,
  CommandNameSchema,
  JobSpecSchema,
  PolicyDecisionSchema,
} from "../src/index.ts";

test("CommandName: closed enum incl. E03 additions, unknown refused", () => {
  for (const c of [
    "check",
    "build",
    "run",
    "translate",
    "lookup",
    "doctor",
    "config-get",
    "config-set",
    "setup",
    "remote-run",
    "remote-tail",
    "bake",
    "bench",
    "mcp",
    "version",
    "pending",
    "audit",
    "explain",
    "init",
  ]) {
    assert.equal(CommandNameSchema.parse(c), c);
  }
  for (const c of ["rm", "sh", "eval", "", "config", "CHECK"]) {
    assert.throws(() => CommandNameSchema.parse(c), undefined, c);
  }
});

test("JobSpec: typed object parses; extra key and string payload refused (E03-S02 AC3)", () => {
  const spec = {
    command: "check",
    args: ["src/a.skott"],
    jobId: "j1",
    sessionId: "s1",
    mode: "proved",
  };
  assert.deepEqual(JobSpecSchema.parse(spec), spec);
  assert.throws(() => JobSpecSchema.parse({ ...spec, extra: 1 }));
  assert.throws(() => JobSpecSchema.parse("check src/a.skott"));
  assert.throws(() => JobSpecSchema.parse({ ...spec, command: "rm" }));
  assert.throws(() => JobSpecSchema.parse({ ...spec, jobId: "" }));
});

test("PolicyDecision: allow/deny shapes parse (E03-S02 AC1)", () => {
  assert.deepEqual(
    PolicyDecisionSchema.parse({ allow: true, exit: 0, tier: "read", command: "lookup" }),
    {
      allow: true,
      exit: 0,
      tier: "read",
      command: "lookup",
    },
  );
  const denied = PolicyDecisionSchema.parse({
    allow: false,
    exit: 4,
    tier: "ask-first",
    command: "rm",
    reason: "outside allow-list",
  });
  assert.equal(denied.allow, false);
  assert.equal(denied.exit, 4);
  assert.throws(() =>
    PolicyDecisionSchema.parse({ allow: true, exit: 1, tier: "read", command: "lookup" }),
  );
});

test("AuditRecord: allow-unsafe decision value retained, fields unrenamed (E03-S02 AC5)", () => {
  const rec = AuditRecordSchema.parse({
    schemaVersion: 1,
    ts: "2026-01-01T00:00:00.000Z",
    actor: "cli",
    command: "check",
    argvHash: "a".repeat(64),
    tier: "check",
    decision: "allow-unsafe",
    userConfirmed: true,
    host: "h",
    jobId: "j1",
  });
  assert.equal(rec.decision, "allow-unsafe");
  assert.equal(rec.jobId, "j1");
});
