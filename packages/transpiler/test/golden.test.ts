// Golden tests (moved from the S3 spike, test names preserved): each dev
// corpus program in corpus/programs/dev/<name>.skott must transpile to a
// .rt token-equivalent to the upstream original
// rattle/tests/first_programs/<name>/src/main.rt, read from the
// sha256-verified cache fetched per corpus/originals.lock (see
// ./originals.ts) — no expected.rt copy of an upstream file is committed.
// Token equivalence ignores whitespace/comments and trailing commas before
// closers (see tokensEqual in src/lexer.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSource } from "../src/parser.ts";
import { emit, snake, fieldName } from "../src/emitter.ts";
import { tokensEqual } from "../src/lexer.ts";
import { transpile, SUPPORTED_EDITION } from "../src/index.ts";
import { DiagnosticSchema, SourceMapV1Schema } from "../../protocol/src/index.ts";
import { readOriginal, repoRoot } from "./originals.ts";

const PROGRAMS = [
  "bank",
  "fraction_arithmetic",
  "grades",
  "rpn",
  "search_tree",
  "meter_ring_buffer",
  "settings_parser",
  "shapes",
  "todo",
  "word_frequency",
];

for (const name of PROGRAMS) {
  test(`golden: ${name} is token-equivalent to the original .rt`, () => {
    const skott = readFileSync(
      join(repoRoot, "corpus", "programs", "dev", `${name}.skott`),
      "utf8",
    );
    const expected = readOriginal(name);
    const file = `corpus/programs/dev/${name}.skott`;
    const { rt, map, diagnostics, coverage } = transpile(skott, {
      file,
      edition: SUPPORTED_EDITION,
    });
    // Diagnostics validated against the protocol zod schema (tests only;
    // the transpiler itself never imports protocol at runtime).
    for (const d of diagnostics) DiagnosticSchema.parse(d);
    assert.deepEqual(diagnostics, [], `${name}: successful transpile must carry no diagnostics`);
    assert.ok(
      Object.keys(coverage.constructs).length > 0,
      `${name}: coverage must census constructs`,
    );
    const result = tokensEqual(rt, expected);
    assert.ok(result.equal, `${name}: ${result.detail}`);
    // SourceMap v1 (E02-S05 AC1): schema-parsed in every golden test.
    const parsedMap = SourceMapV1Schema.parse(map);
    assert.equal(parsedMap.version, 1);
    assert.equal(parsedMap.schemaVersion, 1);
    assert.equal(parsedMap.kind, "skott-rt");
    assert.equal(parsedMap.source, file);
    const skottLines = skott.split("\n").length;
    assert.ok(parsedMap.segments.length > 0, `${name}: map must carry segments`);
    const coveredGenLines = new Set<number>();
    for (const seg of parsedMap.segments) {
      coveredGenLines.add(seg.genLine);
      assert.ok(
        seg.srcLine >= 1 && seg.srcLine <= skottLines,
        `${name}: segment srcLine ${seg.srcLine} out of range`,
      );
    }
    assert.ok(coveredGenLines.size > 0);
  });
}

test("unit: snake_case mapping", () => {
  assert.equal(snake("ParseSettings"), "parse_settings");
  assert.equal(snake("ToF64"), "to_f64");
  assert.equal(snake("OkOr"), "ok_or");
  assert.equal(snake("NoSuchAccount"), "no_such_account");
  assert.equal(snake("Main"), "main");
  assert.equal(fieldName("FontSize"), "font_size");
  assert.equal(fieldName("X"), "x");
  assert.equal(fieldName("0"), "0");
});

test("unit: borrows, receivers, switch, total and contracts lower to Rattle forms", () => {
  const src = [
    "#![dialect(Rust)]",
    "record Counter { Value: i64 }",
    "total fn Bump(c: ref Counter, delta: in i64): i64",
    "  requires delta >= 0;",
    "  ensures result == c.Value + delta;",
    "  ensures changed: old(c.Value) == c.Value - delta;",
    "{",
    "  c.Value + delta",
    "}",
    "impl Counter {",
    "  mut fn Inc() { this.Value += 1; }",
    "  fn Get(): i64 { this.Value }",
    "  static fn Zero(): Counter { Counter { Value: 0 } }",
    "  own fn Take(this): i64 { this.Value }",
    "}",
    "fn main() {",
    "  let mut c = Counter::Zero();",
    "  c.Inc();",
    "  let v = switch (c.Get()) { 0 => 1, _ => 2 };",
    '  println!("{}", v);',
    "}",
  ].join("\n");
  const { code } = emit(parseSource(src));
  assert.match(code, /#\[total\]\nfn bump\(c: &mut Counter, delta: &i64\) -> i64/);
  assert.match(code, /requires \{ delta ≥ 0 \}/);
  assert.match(code, /ensures \{ result ≡ c\.value \+ delta \}/);
  assert.match(code, /ensures changed \{ c\.value\.old ≡ c\.value - delta \}/);
  assert.match(code, /fn inc\(&mut self\)/);
  assert.match(code, /fn get\(&self\) -> i64/);
  assert.match(code, /fn zero\(\) -> Counter/);
  assert.match(code, /fn take\(self\) -> i64/);
  assert.match(code, /match c\.get\(\)/);
  assert.match(code, /Counter::zero\(\)/);
});

test("unit: constructs outside the subset are rejected, not silently misparsed", () => {
  assert.throws(
    () => parseSource("fn main() { loop { break 42; } }"),
    /outside the Skott spike subset/,
  );
  assert.throws(() => parseSource("fn main() { let x = ; }"), /unexpected token/);
  assert.throws(() => parseSource("hello world"), /unsupported top-level/);
});
