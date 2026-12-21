import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { SCHEMA_VERSION, SourceMapV1Schema, mapDiagnostic, spanText } from "../src/index.ts";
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

test("mapDiagnostic goal redirect: proof span lands on the failing contract clause, not the fn head", () => {
  const goalMap: SourceMapV1 = {
    ...sample,
    segments: [
      {
        genLine: 2,
        genCol: 1,
        genEndLine: 2,
        genEndCol: 29,
        srcLine: 1,
        srcCol: 1,
        srcEndLine: 1,
        srcEndCol: 35,
      },
      {
        genLine: 3,
        genCol: 5,
        genEndLine: 3,
        genEndCol: 29,
        srcLine: 2,
        srcCol: 3,
        srcEndLine: 2,
        srcEndCol: 24,
      },
      {
        genLine: 4,
        genCol: 5,
        genEndLine: 4,
        genEndCol: 45,
        srcLine: 3,
        srcCol: 3,
        srcEndLine: 3,
        srcEndCol: 40,
      },
    ],
    contractLinks: [
      {
        id: "contract-1",
        kind: "requires",
        srcSpan: { startLine: 2, startCol: 3, endLine: 2, endCol: 24 },
        genSpan: { startLine: 3, startCol: 5, endLine: 3, endCol: 29 },
      },
      {
        id: "contract-2",
        kind: "ensures",
        srcSpan: { startLine: 3, startCol: 3, endLine: 3, endCol: 40 },
        genSpan: { startLine: 4, startCol: 5, endLine: 4, endCol: 45 },
      },
    ],
  };
  const head = { startLine: 2, startCol: 1, endLine: 2, endCol: 2 };
  // Without a goal the head span maps to the fn line (pre-E02-S09-r2 behaviour).
  const plain = mapDiagnostic(goalMap, head);
  assert.equal(plain.origin, "skott");
  assert.equal(plain.span.startLine, 1);
  assert.equal(plain.contractLink, undefined);
  // Goal line on the return line (rt line 5, after the ensures): the
  // nearest preceding ensures in the function is the primary span.
  const redirected = mapDiagnostic(goalMap, head, undefined, {
    goalText: "goal returns, line 5 : \u27e6result \u2261 x + 1\u27e7 where result = x",
  });
  assert.equal(redirected.origin, "skott");
  assert.deepEqual(redirected.span, { startLine: 3, startCol: 3, endLine: 3, endCol: 40 });
  assert.equal(redirected.contractLink?.kind, "ensures");
  assert.equal(redirected.contractLink?.id, "contract-2");
  // Goal line inside a genSpan: that link wins outright.
  const inside = mapDiagnostic(goalMap, head, undefined, { goalText: "goal returns, line 4 : x" });
  assert.equal(inside.origin, "skott");
  assert.equal(inside.span.startLine, 3);
  assert.equal(inside.contractLink?.id, "contract-2");
  // No parseable line, or a line before every link: fall back to segments.
  for (const goalText of ["goal returns : x", "goal returns, line 1 : x"]) {
    const fb = mapDiagnostic(goalMap, head, undefined, { goalText });
    assert.equal(fb.origin, "skott");
    assert.equal(fb.span.startLine, 1, goalText);
    assert.equal(fb.contractLink, undefined);
  }
  assert.throws(
    () => mapDiagnostic(goalMap, head, undefined, { goalText: 5 as unknown as string }),
    TypeError,
  );
});

test("spanText extracts single- and multi-line spans (end-exclusive)", () => {
  const text = "abcdef\nghijkl\nmnop";
  assert.equal(spanText(text, { startLine: 1, startCol: 2, endLine: 1, endCol: 5 }), "bcd");
  assert.equal(spanText(text, { startLine: 1, startCol: 4, endLine: 2, endCol: 3 }), "def\ngh");
});
