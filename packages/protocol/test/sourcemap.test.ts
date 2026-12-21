import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { SCHEMA_VERSION, SourceMapV1Schema, spanText } from "../src/index.ts";
import type { SourceMapV1 } from "../src/index.ts";

const sample: SourceMapV1 = {
  schemaVersion: 1,
  version: 1,
  kind: "skott-rt",
  source: "src/main.skott",
  generated: "src/main.rt",
  sourceSha256: "a".repeat(64),
  generatedSha256: "b".repeat(64),
  segments: [
    {
      genLine: 1,
      genCol: 1,
      genEndLine: 1,
      genEndCol: 4,
      srcLine: 1,
      srcCol: 1,
      srcEndLine: 1,
      srcEndCol: 4,
    },
    {
      genLine: 1,
      genCol: 5,
      genEndLine: 1,
      genEndCol: 9,
      srcLine: 1,
      srcCol: 5,
      srcEndLine: 1,
      srcEndCol: 9,
    },
  ],
  contractLinks: [
    {
      id: "contract-1",
      kind: "requires",
      srcSpan: { startLine: 2, startCol: 3, endLine: 2, endCol: 20 },
      genSpan: { startLine: 2, startCol: 5, endLine: 2, endCol: 22 },
    },
  ],
};

test("SourceMapV1 parses the frozen shape (version/schemaVersion 1, kind skott-rt)", () => {
  const parsed = SourceMapV1Schema.parse(sample);
  assert.equal(parsed.schemaVersion, SCHEMA_VERSION);
  assert.equal(parsed.version, 1);
  assert.equal(parsed.kind, "skott-rt");
  assert.equal(parsed.contractLinks[0]?.kind, "requires");
});

test("SourceMapV1 rejects bad kind, version, sha256, unknown keys and unsorted segments", () => {
  assert.equal(SourceMapV1Schema.safeParse({ ...sample, kind: "other" }).success, false);
  assert.equal(SourceMapV1Schema.safeParse({ ...sample, version: 2 }).success, false);
  assert.equal(SourceMapV1Schema.safeParse({ ...sample, schemaVersion: 2 }).success, false);
  assert.equal(SourceMapV1Schema.safeParse({ ...sample, sourceSha256: "xyz" }).success, false);
  assert.equal(
    SourceMapV1Schema.safeParse({ ...sample, generatedSha256: "A".repeat(64) }).success,
    false,
  );
  assert.equal(SourceMapV1Schema.safeParse({ ...sample, lines: {} }).success, false);
  const unsorted = { ...sample, segments: [sample.segments[1]!, sample.segments[0]!] };
  assert.equal(SourceMapV1Schema.safeParse(unsorted).success, false);
  const backwards = {
    ...sample,
    segments: [{ ...sample.segments[0]!, genCol: 2, genEndCol: 1 }, sample.segments[1]!],
  };
  assert.equal(SourceMapV1Schema.safeParse(backwards).success, false);
});

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, stable((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

test("snapshot: SourceMapV1 JSON schema matches test/sourcemap-snapshot.json", () => {
  const path = join(dirname(fileURLToPath(import.meta.url)), "sourcemap-snapshot.json");
  const snapshot = JSON.parse(readFileSync(path, "utf8")) as unknown;
  assert.deepEqual(
    stable(z.toJSONSchema(SourceMapV1Schema)),
    stable(snapshot),
    "SourceMapV1 schema changed: re-accept the snapshot deliberately (SCHEMA_VERSION discipline)",
  );
});

test("spanText extracts single- and multi-line spans (end-exclusive)", () => {
  const text = "abcdef\nghijkl\nmnop";
  assert.equal(spanText(text, { startLine: 1, startCol: 2, endLine: 1, endCol: 5 }), "bcd");
  assert.equal(spanText(text, { startLine: 1, startCol: 4, endLine: 2, endCol: 3 }), "def\ngh");
});
