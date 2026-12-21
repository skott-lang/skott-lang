import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DiagnosticSchema,
  GetJobInputSchema,
  JobSchema,
  JobViewSchema,
  SCHEMA_VERSION,
  toUtf16Col,
} from "../src/index.ts";
import type { Diagnostic } from "../src/index.ts";

const sample: Diagnostic = {
  schemaVersion: 1,
  id: "abc123",
  severity: "error",
  phase: "parse",
  code: "RATTLE-PARSE",
  message: "expected expression",
  file: "src/main.skott",
  span: { startLine: 3, startCol: 5, endLine: 3, endCol: 9 },
  origin: "skott",
  raw: "error: expected expression",
  compiler: { repo: "https://github.com/anthropics/rattle", rev: "a".repeat(40) },
};

test("SCHEMA_VERSION is 1", () => {
  assert.equal(SCHEMA_VERSION, 1);
});

test("Diagnostic parses a full sample", () => {
  const parsed = DiagnosticSchema.parse(sample);
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.span.startCol, 5);
});

test("Diagnostic rejects a sample missing span", () => {
  const { span: _omitted, ...withoutSpan } = sample;
  assert.throws(() => DiagnosticSchema.parse(withoutSpan));
});

test("Diagnostic rejects 0-based span columns", () => {
  assert.throws(() => DiagnosticSchema.parse({ ...sample, span: { ...sample.span, startCol: 0 } }));
});

// "≡" U+2261 (3 UTF-8 bytes, 1 codepoint, 1 UTF-16 unit), "×" U+00D7
// (2 bytes, 1 codepoint, 1 UTF-16 unit), "😀" U+1F600 (4 bytes, 1 codepoint,
// 2 UTF-16 units), then "x". The position of "x" is byte col 10, codepoint
// col 4, utf16 col 5; all three convert to UTF-16 col 5.
const line = "≡×😀x";

test("toUtf16Col: distinct unit columns of x converge to one UTF-16 column", () => {
  assert.equal(toUtf16Col(line, 10, "byte"), 5);
  assert.equal(toUtf16Col(line, 4, "codepoint"), 5);
  assert.equal(toUtf16Col(line, 5, "utf16"), 5);
});

test("toUtf16Col: units give distinct results for the same character position", () => {
  // The emoji starts at byte 6, codepoint 3, utf16 3 -> utf16 col 3.
  assert.equal(toUtf16Col(line, 6, "byte"), 3);
  assert.equal(toUtf16Col(line, 3, "codepoint"), 3);
  assert.equal(toUtf16Col(line, 3, "utf16"), 3);
  // Raw offsets of "x" differ per unit (10 vs 4 vs 5) yet map to one column.
  const offsets = [
    toUtf16Col(line, 10, "byte"),
    toUtf16Col(line, 4, "codepoint"),
    toUtf16Col(line, 5, "utf16"),
  ];
  assert.deepEqual(new Set(offsets), new Set([5]));
});

test("toUtf16Col: start and end-of-line positions", () => {
  assert.equal(toUtf16Col(line, 1, "byte"), 1);
  assert.equal(toUtf16Col(line, 1, "codepoint"), 1);
  assert.equal(toUtf16Col(line, 11, "byte"), 6); // one past last byte
  assert.equal(toUtf16Col(line, 6, "utf16"), 6); // one past last UTF-16 unit
});

// E03-S04: provisional Job model (architecture-base R20).
test("Job parses the architecture shape incl. result and progress", () => {
  const job = JobSchema.parse({
    schemaVersion: 1,
    id: "01J00000000000000000000000",
    kind: "check",
    state: "succeeded",
    createdAt: "2026-12-20T00:00:00.000Z",
    startedAt: "2026-12-20T00:00:01.000Z",
    endedAt: "2026-12-20T00:00:05.000Z",
    host: "local",
    progress: { seq: 3, phase: "succeeded", pct: 100, lastLine: "exit 0" },
    result: { exit: 0, diagnostics: [], artifacts: [] },
    logPath: ".skott/jobs/01J00000000000000000000000/log.ndjson",
    pid: 1234,
    pidStartedAt: "98765",
  });
  assert.equal(job.result?.exit, 0);
  assert.equal(job.progress.seq, 3);
});

test("Job rejects exit outside 0..4, unknown state, and unknown keys (strict)", () => {
  const base = {
    schemaVersion: 1,
    id: "x",
    kind: "build",
    state: "running",
    createdAt: "2026-12-20T00:00:00.000Z",
    host: "r38",
    progress: { seq: 0, phase: "queued", lastLine: "" },
    logPath: "log.ndjson",
  };
  assert.equal(
    JobSchema.safeParse({ ...base, result: { exit: 5, diagnostics: [], artifacts: [] } }).success,
    false,
  );
  assert.equal(JobSchema.safeParse({ ...base, state: "exploded" }).success, false);
  assert.equal(JobSchema.safeParse({ ...base, surprise: true }).success, false);
  assert.equal(JobSchema.safeParse(base).success, true);
});

test("JobView carries the get_job delta; GetJobInput validates since/severity/limit", () => {
  const view = JobViewSchema.parse({
    schemaVersion: 1,
    id: "x",
    kind: "check",
    state: "running",
    createdAt: "2026-12-20T00:00:00.000Z",
    host: "local",
    progress: { seq: 2, phase: "running", lastLine: "hi" },
    logPath: "log.ndjson",
    entries: [
      {
        seq: 2,
        ts: "2026-12-20T00:00:01.000Z",
        phase: "running",
        lastLine: "hi",
        severity: "error",
      },
    ],
    nextSinceSeq: 2,
    hasMore: false,
  });
  assert.equal(view.entries[0]?.severity, "error");
  assert.equal(
    GetJobInputSchema.safeParse({ jobId: "x", sinceSeq: 2, severity: "warning", limit: 10 })
      .success,
    true,
  );
  assert.equal(GetJobInputSchema.safeParse({ jobId: "x", sinceSeq: -1 }).success, false);
  assert.equal(GetJobInputSchema.safeParse({ jobId: "x", limit: 0 }).success, false);
  assert.equal(GetJobInputSchema.safeParse({ jobId: "x", severity: "fatal" }).success, false);
});

test("toUtf16Col: rejects out-of-range and mid-character byte columns", () => {
  assert.throws(() => toUtf16Col(line, 0, "byte"), RangeError);
  assert.throws(() => toUtf16Col(line, 12, "byte"), RangeError);
  assert.throws(() => toUtf16Col(line, 2, "byte"), RangeError); // inside ≡ (3 bytes)
  assert.throws(() => toUtf16Col(line, 1.5, "utf16"), RangeError);
  assert.throws(() => toUtf16Col(line, 4, "utf16"), RangeError); // inside the emoji surrogate pair (cols 3-4)
});
