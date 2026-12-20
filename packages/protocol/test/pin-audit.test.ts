import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AuditRecordSchema,
  CompilerPinSchema,
  AUDIT_RECORD_PROVISIONAL,
  type AuditRecord,
} from "../src/index.ts";

const PIN = {
  repo: "https://github.com/anthropics/rattle",
  rev: "3237c1496bb7566637d2bacf51c67d8c984d4e56",
  sha256: "1fb28353a08fe399666b416240cea931f5c5ded699238903ab9fae31c066abea",
};

test("CompilerPin: a full 40-hex rev pin parses (AC1)", () => {
  const parsed = CompilerPinSchema.parse(PIN);
  assert.equal(parsed.rev, PIN.rev);
  assert.equal(parsed.sha256, PIN.sha256);
});

test("CompilerPin: a branch name instead of a 40-hex rev is rejected (AC1)", () => {
  assert.throws(() => CompilerPinSchema.parse({ ...PIN, rev: "main" }));
  assert.throws(() => CompilerPinSchema.parse({ ...PIN, rev: "3237c149" })); // short rev
  assert.throws(() => CompilerPinSchema.parse({ ...PIN, rev: PIN.rev.toUpperCase() }));
  assert.throws(() => CompilerPinSchema.parse({ ...PIN, sha256: "xyz" }));
});

test("AuditRecord: an AC5(e) record parses with the provisional schema (AC7)", () => {
  assert.equal(AUDIT_RECORD_PROVISIONAL, true);
  const record: AuditRecord = {
    schemaVersion: 1,
    ts: new Date().toISOString(),
    actor: "cli",
    command: "check",
    argvHash: "a".repeat(64),
    tier: "check",
    decision: "allow-unsafe",
    userConfirmed: true,
    host: "nodesv1",
  };
  const parsed = AuditRecordSchema.parse(record);
  assert.equal(parsed.decision, "allow-unsafe");
  assert.equal(parsed.userConfirmed, true);
  // Field names frozen for E03: renaming any AC5(e) field must fail.
  const { argvHash: _drop, ...renamed } = record as unknown as Record<string, unknown>;
  assert.throws(() => AuditRecordSchema.parse({ ...renamed, argv_hash: "a".repeat(64) }));
  assert.throws(() => AuditRecordSchema.parse({ ...record, actor: "root" }));
  assert.throws(() => AuditRecordSchema.parse({ ...record, unexpected: 1 }));
});
