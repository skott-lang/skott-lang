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
  const rtLines = [
    "#[total]",
    "pub fn f(x: &u32) -> u32",
    "    requires { x.now < 128 }",
    "    ensures { result \u2261 x + 1 } {",
    "    *x + 1",
    "}",
  ];
  const rtText = rtLines.join("\n");
  // Without a goal the head span maps to the fn line (pre-E02-S09-r2 behaviour).
  const plain = mapDiagnostic(goalMap, head);
  assert.equal(plain.origin, "skott");
  assert.equal(plain.span.startLine, 1);
  assert.equal(plain.contractLink, undefined);
  assert.equal(plain.goalUnmatched, undefined);
  // Goal line on the return line (rt line 5, after the ensures): the
  // proposition matches exactly one lowered genSpan text.
  const redirected = mapDiagnostic(goalMap, head, rtText, {
    goalText: "goal returns, line 5 : \u27e6result \u2261 x + 1\u27e7 where result = x",
  });
  assert.equal(redirected.origin, "skott");
  assert.deepEqual(redirected.span, { startLine: 3, startCol: 3, endLine: 3, endCol: 40 });
  assert.equal(redirected.contractLink?.kind, "ensures");
  assert.equal(redirected.contractLink?.id, "contract-2");
  assert.equal(redirected.goalUnmatched, undefined);
  // Same goal without the .rt text cannot be matched: no positional
  // guess, marked unmatched, function head shown.
  const noText = mapDiagnostic(goalMap, head, undefined, {
    goalText: "goal returns, line 5 : \u27e6result \u2261 x + 1\u27e7 where result = x",
  });
  assert.equal(noText.origin, "skott");
  assert.equal(noText.span.startLine, 1);
  assert.equal(noText.contractLink, undefined);
  assert.equal(noText.goalUnmatched, true);
  // Containment rule stays first: goal line inside a genSpan wins
  // outright, no proposition or .rt text needed.
  const inside = mapDiagnostic(goalMap, head, undefined, { goalText: "goal returns, line 4 : x" });
  assert.equal(inside.origin, "skott");
  assert.equal(inside.span.startLine, 3);
  assert.equal(inside.contractLink?.id, "contract-2");
  // No parseable line and no proposition, or a line before every
  // link: fall back to the head span, marked unmatched.
  for (const goalText of ["goal returns : x", "goal returns, line 1 : x"]) {
    const fb = mapDiagnostic(goalMap, head, rtText, { goalText });
    assert.equal(fb.origin, "skott");
    assert.equal(fb.span.startLine, 1, goalText);
    assert.equal(fb.contractLink, undefined);
    assert.equal(fb.goalUnmatched, true, goalText);
  }
  assert.throws(
    () => mapDiagnostic(goalMap, head, undefined, { goalText: 5 as unknown as string }),
    TypeError,
  );
});

test("mapDiagnostic goal proposition: two-ensures function pinpoints by proposition, never by position", () => {
  // Real-shaped fixture from corpus/failing/skott-c02-proof-turnup
  // (TurnUp has two ensures) and the c01 capture's goal-text shape
  // (`goal returns, line <n> : \u27e6<prop>\u27e7 where ...`). The goal line
  // is the return line (rt 7), after BOTH ensures, so any positional
  // rule picks the last clause; only the proposition discriminates.
  const rtText = [
    "#[total]",
    "pub fn turn_up(vol: &mut u32, step: u32) -> u32",
    "    requires { vol.old + step \u2264 100 }",
    "    ensures { result \u2261 vol.old + step }",
    "    ensures { vol.new \u2261 result } {",
    "    *vol += step;",
    "    *vol",
    "}",
  ].join("\n");
  const seg = (
    genLine: number,
    genCol: number,
    genEndLine: number,
    genEndCol: number,
    srcLine: number,
    srcCol: number,
    srcEndLine: number,
    srcEndCol: number,
  ) => ({ genLine, genCol, genEndLine, genEndCol, srcLine, srcCol, srcEndLine, srcEndCol });
  const twoMap: SourceMapV1 = {
    ...sample,
    segments: [
      seg(2, 1, 2, 46, 1, 1, 1, 45),
      seg(3, 5, 3, 38, 2, 3, 2, 34),
      seg(4, 5, 4, 40, 3, 3, 3, 36),
      seg(5, 5, 5, 35, 4, 3, 4, 29),
    ],
    contractLinks: [
      {
        id: "contract-1",
        kind: "requires",
        srcSpan: { startLine: 2, startCol: 3, endLine: 2, endCol: 34 },
        genSpan: { startLine: 3, startCol: 5, endLine: 3, endCol: 38 },
      },
      {
        id: "contract-2",
        kind: "ensures",
        srcSpan: { startLine: 3, startCol: 3, endLine: 3, endCol: 36 },
        genSpan: { startLine: 4, startCol: 5, endLine: 4, endCol: 40 },
      },
      {
        id: "contract-3",
        kind: "ensures",
        srcSpan: { startLine: 4, startCol: 3, endLine: 4, endCol: 29 },
        genSpan: { startLine: 5, startCol: 5, endLine: 5, endCol: 35 },
      },
    ],
  };
  const head = { startLine: 2, startCol: 1, endLine: 2, endCol: 2 };
  // (a) FIRST ensures fails: maps to the first clause (.skott line 3).
  const first = mapDiagnostic(twoMap, head, rtText, {
    goalText:
      "goal returns, line 7 : \u27e6result \u2261 vol.old + step\u27e7 where vol = args.vol, step = args.step",
  });
  assert.equal(first.origin, "skott");
  assert.equal(first.contractLink?.id, "contract-2");
  assert.deepEqual(first.span, { startLine: 3, startCol: 3, endLine: 3, endCol: 36 });
  // (b) SECOND ensures fails: maps to the second clause (.skott line 4).
  const second = mapDiagnostic(twoMap, head, rtText, {
    goalText:
      "goal returns, line 7 : \u27e6vol.new \u2261 result\u27e7 where vol = args.vol, result = *vol",
  });
  assert.equal(second.origin, "skott");
  assert.equal(second.contractLink?.id, "contract-3");
  assert.deepEqual(second.span, { startLine: 4, startCol: 3, endLine: 4, endCol: 29 });
  // (c) Unmatchable proposition: function head, marked unmatched.
  const unmatchable = mapDiagnostic(twoMap, head, rtText, {
    goalText:
      "goal returns, line 7 : \u27e6result \u2261 vol.old + step + 1\u27e7 where vol = args.vol",
  });
  assert.equal(unmatchable.origin, "skott");
  assert.equal(unmatchable.span.startLine, 1);
  assert.equal(unmatchable.contractLink, undefined);
  assert.equal(unmatchable.goalUnmatched, true);
  // Proposition matching both clauses (`result` occurs in each):
  // ambiguous, so likewise head + unmatched, never a guess.
  const ambiguous = mapDiagnostic(twoMap, head, rtText, {
    goalText: "goal returns, line 7 : \u27e6result\u27e7 where result = *vol",
  });
  assert.equal(ambiguous.origin, "skott");
  assert.equal(ambiguous.span.startLine, 1);
  assert.equal(ambiguous.contractLink, undefined);
  assert.equal(ambiguous.goalUnmatched, true);
});

test("spanText extracts single- and multi-line spans (end-exclusive)", () => {
  const text = "abcdef\nghijkl\nmnop";
  assert.equal(spanText(text, { startLine: 1, startCol: 2, endLine: 1, endCol: 5 }), "bcd");
  assert.equal(spanText(text, { startLine: 1, startCol: 4, endLine: 2, endCol: 3 }), "def\ngh");
});
