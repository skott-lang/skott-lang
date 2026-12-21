// SourceMap v1 tests (E02-S05 AC1-AC4): schema conformance of every
// transpile map, mapDiagnostic table (30 cases incl. 5 unmapped),
// contractLinks over three hand-written fixtures, and SKOTT-T900.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SourceMapV1Schema, mapDiagnostic, spanText } from "../../protocol/src/index.ts";
import type { SourceMapV1, Span } from "../../protocol/src/index.ts";
import { transpile, SUPPORTED_EDITION } from "../src/index.ts";
import {
  ContractDroppedError,
  assertContractPreservation,
  countContracts,
  emit,
} from "../src/emitter.ts";
import { parseSource } from "../src/parser.ts";
import { sha256Hex } from "../src/sha256.ts";

const OPTS = (file: string) => ({ file, edition: SUPPORTED_EDITION });
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

test("sha256Hex matches node:crypto incl. empty, unicode and multi-block inputs", () => {
  for (const s of ["", "abc", "fn main() { 42 }\n", "≡ × ≤ 😀", "x".repeat(1000)]) {
    assert.equal(sha256Hex(s), sha(s), `digest mismatch for ${JSON.stringify(s.slice(0, 20))}`);
  }
});

const FIXTURES: { name: string; src: string; kinds: string[] }[] = [
  {
    name: "two-contracts",
    src: [
      "fn Add(a: i64, b: i64): i64",
      "  requires a >= 0;",
      "  ensures result == a + b;",
      "{ a + b }",
    ].join("\n"),
    kinds: ["requires", "ensures"],
  },
  {
    name: "three-contracts-named",
    src: [
      "fn Bump(n: i64): i64",
      "  requires n > 0;",
      "  ensures result > n;",
      "  ensures changed: old(n) == n - 1;",
      "{ n + 1 }",
    ].join("\n"),
    kinds: ["requires", "ensures", "ensures"],
  },
  {
    name: "method-contract-in-impl",
    src: [
      "record Counter { Value: i64 }",
      "impl Counter {",
      "  fn Get(): i64",
      "    ensures result == this.Value;",
      "  { this.Value }",
      "}",
      "fn Plain(): i64 { 1 }",
    ].join("\n"),
    kinds: ["ensures"],
  },
];

for (const fx of FIXTURES) {
  test(`AC1+AC3 fixture ${fx.name}: map validates against SourceMapV1, ${fx.kinds.length} contractLinks`, () => {
    const file = `fixtures/${fx.name}.skott`;
    const { rt, map } = transpile(fx.src, OPTS(file));
    const parsed = SourceMapV1Schema.parse(map);
    assert.equal(parsed.version, 1);
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.kind, "skott-rt");
    assert.equal(parsed.source, file);
    assert.equal(parsed.generated, `fixtures/${fx.name}.rt`);
    assert.equal(parsed.sourceSha256, sha(fx.src));
    assert.equal(parsed.generatedSha256, sha(rt));
    // Segments sorted by generated position, each inside the .rt text.
    const rtLines = rt.split("\n");
    for (let i = 0; i < parsed.segments.length; i++) {
      const seg = parsed.segments[i]!;
      if (i > 0) {
        const prev = parsed.segments[i - 1]!;
        assert.ok(
          seg.genLine > prev.genLine || (seg.genLine === prev.genLine && seg.genCol >= prev.genCol),
          `segments unsorted at ${i}`,
        );
      }
      assert.ok(
        spanText(rt, {
          startLine: seg.genLine,
          startCol: seg.genCol,
          endLine: seg.genEndLine,
          endCol: seg.genEndCol,
        }).length > 0,
        `segment ${i} has no .rt text`,
      );
      assert.ok(
        seg.genEndCol - 1 <= (rtLines[seg.genEndLine - 1] ?? "").length + 0 ||
          seg.genEndLine > seg.genLine,
      );
    }
    assert.ok(parsed.segments.length > 0);
    // AC3: exactly N links, kinds in order, genSpan text present in .rt.
    assert.equal(parsed.contractLinks.length, fx.kinds.length);
    assert.deepEqual(
      parsed.contractLinks.map((l) => l.kind),
      fx.kinds,
    );
    const srcLines = fx.src.split("\n");
    parsed.contractLinks.forEach((link, i) => {
      const text = spanText(rt, link.genSpan);
      assert.ok(text.length > 0 && rt.includes(text), `link ${i} text absent from .rt`);
      assert.ok(
        text.includes(link.kind),
        `link ${i} text ${JSON.stringify(text)} lacks ${link.kind}`,
      );
      const srcText = srcLines.slice(link.srcSpan.startLine - 1, link.srcSpan.endLine).join("\n");
      assert.ok(srcText.includes(link.kind), `link ${i} srcSpan does not cover the clause`);
      assert.equal(link.srcSpan.startLine, link.srcSpan.endLine);
      assert.ok(link.id.length > 0);
    });
  });
}

test("AC3 zero-contract source has zero links and still validates", () => {
  const { map } = transpile("fn main(): i64 { 42 }", OPTS("x.skott"));
  assert.deepEqual(SourceMapV1Schema.parse(map).contractLinks, []);
});

// --- AC2: 30 table-driven mapDiagnostic cases (hand map over a hand .rt) ---
const RT_TEXT = [
  "fn main() {",
  "    requires { x > 0 }",
  "    ensures { result == x }",
  "    x + 1",
  "}",
  "synth line here",
].join("\n");

const HAND_MAP: SourceMapV1 = {
  schemaVersion: 1,
  version: 1,
  kind: "skott-rt",
  source: "hand.skott",
  generated: "hand.rt",
  sourceSha256: "a".repeat(64),
  generatedSha256: "b".repeat(64),
  segments: [
    {
      genLine: 1,
      genCol: 1,
      genEndLine: 1,
      genEndCol: 3,
      srcLine: 1,
      srcCol: 1,
      srcEndLine: 1,
      srcEndCol: 3,
    },
    {
      genLine: 1,
      genCol: 4,
      genEndLine: 1,
      genEndCol: 8,
      srcLine: 1,
      srcCol: 4,
      srcEndLine: 1,
      srcEndCol: 8,
    },
    {
      genLine: 2,
      genCol: 5,
      genEndLine: 2,
      genEndCol: 13,
      srcLine: 2,
      srcCol: 3,
      srcEndLine: 2,
      srcEndCol: 11,
    },
    {
      genLine: 2,
      genCol: 16,
      genEndLine: 2,
      genEndCol: 21,
      srcLine: 2,
      srcCol: 12,
      srcEndLine: 2,
      srcEndCol: 17,
    },
    {
      genLine: 2,
      genCol: 16,
      genEndLine: 2,
      genEndCol: 17,
      srcLine: 2,
      srcCol: 12,
      srcEndLine: 2,
      srcEndCol: 13,
    },
    {
      genLine: 2,
      genCol: 18,
      genEndLine: 2,
      genEndCol: 19,
      srcLine: 2,
      srcCol: 14,
      srcEndLine: 2,
      srcEndCol: 15,
    },
    {
      genLine: 2,
      genCol: 20,
      genEndLine: 2,
      genEndCol: 21,
      srcLine: 2,
      srcCol: 16,
      srcEndLine: 2,
      srcEndCol: 17,
    },
    {
      genLine: 3,
      genCol: 5,
      genEndLine: 3,
      genEndCol: 12,
      srcLine: 3,
      srcCol: 3,
      srcEndLine: 3,
      srcEndCol: 10,
    },
    {
      genLine: 4,
      genCol: 5,
      genEndLine: 4,
      genEndCol: 10,
      srcLine: 4,
      srcCol: 5,
      srcEndLine: 4,
      srcEndCol: 10,
    },
    {
      genLine: 4,
      genCol: 5,
      genEndLine: 4,
      genEndCol: 6,
      srcLine: 4,
      srcCol: 5,
      srcEndLine: 4,
      srcEndCol: 6,
    },
    {
      genLine: 4,
      genCol: 9,
      genEndLine: 4,
      genEndCol: 10,
      srcLine: 4,
      srcCol: 9,
      srcEndLine: 4,
      srcEndCol: 10,
    },
    {
      genLine: 5,
      genCol: 1,
      genEndLine: 5,
      genEndCol: 2,
      srcLine: 5,
      srcCol: 1,
      srcEndLine: 5,
      srcEndCol: 2,
    },
  ],
  contractLinks: [],
};
SourceMapV1Schema.parse(HAND_MAP);

interface Case {
  name: string;
  span: Span;
  /** Expected origin; for "skott" the expected src span start/end cols. */
  origin: "skott" | "rt";
  src?: [number, number, number, number];
  snippet?: string;
}
const S = (startLine: number, startCol: number, endLine: number, endCol: number): Span => ({
  startLine,
  startCol,
  endLine,
  endCol,
});
const CASES: Case[] = [
  { name: "fn token exact", span: S(1, 1, 1, 3), origin: "skott", src: [1, 1, 1, 3] },
  { name: "inside fn token", span: S(1, 2, 1, 3), origin: "skott", src: [1, 1, 1, 3] },
  { name: "point inside fn token", span: S(1, 2, 1, 2), origin: "skott", src: [1, 1, 1, 3] },
  { name: "point at fn start", span: S(1, 1, 1, 1), origin: "skott", src: [1, 1, 1, 3] },
  { name: "main token exact", span: S(1, 4, 1, 8), origin: "skott", src: [1, 4, 1, 8] },
  { name: "inside main token", span: S(1, 6, 1, 7), origin: "skott", src: [1, 4, 1, 8] },
  { name: "requires keyword exact", span: S(2, 5, 2, 13), origin: "skott", src: [2, 3, 2, 11] },
  { name: "inside requires keyword", span: S(2, 9, 2, 12), origin: "skott", src: [2, 3, 2, 11] },
  { name: "point at requires start", span: S(2, 5, 2, 5), origin: "skott", src: [2, 3, 2, 11] },
  {
    name: "whole contract expr picks wide segment",
    span: S(2, 16, 2, 21),
    origin: "skott",
    src: [2, 12, 2, 17],
  },
  {
    name: "x token smallest enclosing",
    span: S(2, 16, 2, 17),
    origin: "skott",
    src: [2, 12, 2, 13],
  },
  {
    name: "point inside x token picks token not wide",
    span: S(2, 16, 2, 16),
    origin: "skott",
    src: [2, 12, 2, 13],
  },
  { name: "> token smallest", span: S(2, 18, 2, 19), origin: "skott", src: [2, 14, 2, 15] },
  { name: "0 token smallest", span: S(2, 20, 2, 21), origin: "skott", src: [2, 16, 2, 17] },
  {
    name: "x > 0 picks wide over tokens",
    span: S(2, 16, 2, 19),
    origin: "skott",
    src: [2, 12, 2, 17],
  },
  { name: "ensures keyword", span: S(3, 5, 3, 12), origin: "skott", src: [3, 3, 3, 10] },
  { name: "inside ensures keyword", span: S(3, 6, 3, 9), origin: "skott", src: [3, 3, 3, 10] },
  { name: "body wide segment whole", span: S(4, 5, 4, 10), origin: "skott", src: [4, 5, 4, 10] },
  { name: "body x token smallest", span: S(4, 5, 4, 6), origin: "skott", src: [4, 5, 4, 6] },
  {
    name: "body operator area picks wide",
    span: S(4, 7, 4, 8),
    origin: "skott",
    src: [4, 5, 4, 10],
  },
  { name: "body 1 token smallest", span: S(4, 9, 4, 10), origin: "skott", src: [4, 9, 4, 10] },
  {
    name: "point at body 1 start picks token",
    span: S(4, 9, 4, 9),
    origin: "skott",
    src: [4, 9, 4, 10],
  },
  {
    name: "point at wide end exclusive unmapped-in-wide but in token? x+1 end",
    span: S(4, 6, 4, 9),
    origin: "skott",
    src: [4, 5, 4, 10],
  },
  { name: "closing brace exact", span: S(5, 1, 5, 2), origin: "skott", src: [5, 1, 5, 2] },
  { name: "point at closing brace", span: S(5, 1, 5, 1), origin: "skott", src: [5, 1, 5, 2] },
  {
    name: "point at fn token end (exclusive) between segments",
    span: S(1, 3, 1, 3),
    origin: "rt",
    snippet: "",
  },
  { name: "gap space between fn and main", span: S(1, 3, 1, 4), origin: "rt", snippet: " " },
  {
    name: "synthesised line unmapped snippet",
    span: S(6, 1, 6, 6),
    origin: "rt",
    snippet: "synth",
  },
  { name: "after last segment", span: S(7, 1, 7, 4), origin: "rt", snippet: "" },
  {
    name: "span crossing segment boundary",
    span: S(4, 5, 5, 2),
    origin: "rt",
    snippet: "x + 1\n}",
  },
];

test("AC2 mapDiagnostic: 30 table-driven cases incl. exactly 5 unmapped", () => {
  assert.equal(CASES.length, 30);
  assert.equal(CASES.filter((c) => c.origin === "rt").length, 5);
  for (const c of CASES) {
    const got = mapDiagnostic(HAND_MAP, c.span, RT_TEXT);
    assert.equal(got.origin, c.origin, `${c.name}: origin`);
    if (c.origin === "skott") {
      assert.equal(got.origin, "skott");
      const [l1, c1, l2, c2] = c.src!;
      assert.deepEqual(got.span, { startLine: l1, startCol: c1, endLine: l2, endCol: c2 }, c.name);
    } else {
      assert.equal(got.origin, "rt");
      assert.deepEqual(got.span, c.span, `${c.name}: span untouched`);
      assert.equal(got.snippet, c.snippet, `${c.name}: snippet`);
    }
  }
});

test("AC2 mapDiagnostic rejects invalid rtSpans at the boundary", () => {
  assert.throws(() => mapDiagnostic(HAND_MAP, S(0, 1, 1, 2), RT_TEXT), RangeError);
  assert.throws(() => mapDiagnostic(HAND_MAP, S(2, 5, 1, 1), RT_TEXT), RangeError);
  assert.throws(() => mapDiagnostic(HAND_MAP, S(1, 1.5, 1, 2), RT_TEXT), RangeError);
  // No rtText: unmapped snippet is empty, never a crash.
  const got = mapDiagnostic(HAND_MAP, S(6, 1, 6, 3));
  assert.equal(got.origin, "rt");
  if (got.origin === "rt") assert.equal(got.snippet, "");
});

test("AC2 mapDiagnostic over a real transpile map lands on the .skott contract line", () => {
  const src = FIXTURES[0]!.src;
  const { rt, map } = transpile(src, OPTS("fixtures/two-contracts.skott"));
  const link = map.contractLinks[0]!;
  const got = mapDiagnostic(map, link.genSpan, rt);
  assert.equal(got.origin, "skott");
  assert.deepEqual(got.span, link.srcSpan);
});

test("AC4 deleting a contract in the emitter fixture raises SKOTT-T900", () => {
  const src = FIXTURES[0]!.src;
  const ast = parseSource(src);
  assert.equal(countContracts(ast), 2);
  // Delete one contract from the emitter fixture AST, emit, then verify
  // the original AST's contracts against the fixture's links.
  const dropped = JSON.parse(JSON.stringify(ast)) as typeof ast;
  const fnDecl = dropped.items.find((it) => it.k === "fn")!;
  assert.equal(fnDecl.k, "fn");
  if (fnDecl.k === "fn") fnDecl.contracts.splice(0, 1);
  const emitted = emit(dropped, src);
  assert.equal(emitted.contractLinks.length, 1);
  assert.throws(
    () => assertContractPreservation(ast, emitted.code, emitted.contractLinks),
    (err: unknown) =>
      err instanceof ContractDroppedError &&
      err.code === "SKOTT-T900" &&
      /SKOTT-T900/.test(err.message),
  );
  // Also: deleting a link from an otherwise-good emission is caught.
  const good = emit(ast, src);
  assert.throws(
    () => assertContractPreservation(ast, good.code, good.contractLinks.slice(1)),
    /SKOTT-T900/,
  );
  // And a link whose generated text was deleted from the .rt is caught.
  const mangled = good.contractLinks.map((l, i) =>
    i === 0 ? { ...l, genSpan: { ...l.genSpan, startLine: 99, endLine: 99 } } : l,
  );
  assert.throws(() => assertContractPreservation(ast, good.code, mangled), /SKOTT-T900/);
});

test("parser captures contract clause spans; truncated clause still rejects", () => {
  const ast = parseSource(FIXTURES[0]!.src);
  const fnDecl = ast.items.find((it) => it.k === "fn")!;
  assert.equal(fnDecl.k, "fn");
  if (fnDecl.k === "fn") {
    const [req, ens] = fnDecl.contracts;
    assert.deepEqual([req!.line, req!.col, req!.endLine, req!.endCol], [2, 3, 2, 18]);
    assert.deepEqual([ens!.line, ens!.col, ens!.endLine, ens!.endCol], [3, 3, 3, 26]);
  }
  assert.throws(
    () => parseSource("fn F(): i64 requires a > 0 { 1 }"),
    /SKOTT|expected|unexpected|;/,
  );
});

test("E02-S09 multi-line chunk tokens map to their own source line, not the enclosing construct's", () => {
  // A switch arm inside a for loop: the whole for statement is one
  // multi-line emitter chunk. Before the E02-S09 fix every token of
  // the chunk was located on the for header line, so a diagnostic on
  // the arm mapped to the header. The `true` token must map to the
  // arm's own line/column.
  const src = [
    "fn Main(): i64 {",
    "    let mut total: i64 = 0;",
    "    for x in [1, 2] {",
    "        switch (x) {",
    "            1 => total = total + true,",
    "            _ => total = total + 2,",
    "        }",
    "    }",
    "    total",
    "}",
  ].join("\n");
  const armLine = 5;
  const { rt, map, diagnostics } = transpile(src, OPTS("multi.skott"));
  assert.deepEqual(
    diagnostics.filter((d) => d.severity === "error").map((d) => d.code),
    [],
  );
  SourceMapV1Schema.parse(map); // every segment well-formed (no NaN/inverted)
  const trueTok = rt
    .split("\n")
    .flatMap((lineText, i) =>
      [...lineText.matchAll(/true/g)].map((m) => ({ line: i + 1, col: (m.index ?? 0) + 1 })),
    )[0]!;
  const got = mapDiagnostic(
    map,
    {
      startLine: trueTok.line,
      startCol: trueTok.col,
      endLine: trueTok.line,
      endCol: trueTok.col + 4,
    },
    rt,
  );
  assert.equal(got.origin, "skott");
  assert.equal(got.span.startLine, armLine, "arm token must map to the arm line");
  const armText = src.split("\n")[armLine - 1]!;
  assert.ok(
    got.span.startCol >= 1 && got.span.startCol <= armText.length,
    `mapped col ${got.span.startCol} outside arm line`,
  );
  assert.equal(spanText(src, got.span), "true");
});

test("AC4 no .rt is written when transpilation fails (cli exit 1, output absent)", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-t900-"));
  const bad = join(dir, "bad.skott");
  const outRt = join(dir, "bad.rt");
  writeFileSync(bad, "fn main() { let x = ; }\n", "utf8");
  const cliPath = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli.ts");
  const res = spawnSync(process.execPath, [cliPath, bad, "-o", outRt], { encoding: "utf8" });
  assert.equal(res.status, 1);
  assert.equal(existsSync(outRt), false);
  assert.equal(existsSync(`${outRt}.map.json`), false);
});
