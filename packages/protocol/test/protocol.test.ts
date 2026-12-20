import assert from "node:assert/strict";
import { test } from "node:test";
import { DiagnosticSchema, SCHEMA_VERSION, toUtf16Col } from "../src/index.ts";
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
  assert.throws(() =>
    DiagnosticSchema.parse({ ...sample, span: { ...sample.span, startCol: 0 } }),
  );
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
  const offsets = [toUtf16Col(line, 10, "byte"), toUtf16Col(line, 4, "codepoint"), toUtf16Col(line, 5, "utf16")];
  assert.deepEqual(new Set(offsets), new Set([5]));
});

test("toUtf16Col: start and end-of-line positions", () => {
  assert.equal(toUtf16Col(line, 1, "byte"), 1);
  assert.equal(toUtf16Col(line, 1, "codepoint"), 1);
  assert.equal(toUtf16Col(line, 11, "byte"), 6); // one past last byte
  assert.equal(toUtf16Col(line, 6, "utf16"), 6); // one past last UTF-16 unit
});

test("toUtf16Col: rejects out-of-range and mid-character byte columns", () => {
  assert.throws(() => toUtf16Col(line, 0, "byte"), RangeError);
  assert.throws(() => toUtf16Col(line, 12, "byte"), RangeError);
  assert.throws(() => toUtf16Col(line, 2, "byte"), RangeError); // inside ≡ (3 bytes)
  assert.throws(() => toUtf16Col(line, 1.5, "utf16"), RangeError);
  assert.throws(() => toUtf16Col(line, 4, "utf16"), RangeError); // inside the emoji surrogate pair (cols 3-4)
});
