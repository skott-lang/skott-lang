// Golden tests for the spike transpiler copied into corpus/tools/ for the
// E01-S05 corpus gate only. Each dev program in corpus/programs/dev/ must
// transpile to a .rt token-equivalent to its upstream original, read from
// the sha256-verified cache scripts/fetch-originals.sh maintains at
// ~/.cache/skott/originals/<rev>/ (originals are never committed).
// Token equivalence ignores whitespace/comments and trailing commas before
// closers (see tokensEqual in src/lexer.ts). Outputs are written to out/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { parseSource } from "../src/parser.ts";
import { emit, snake, fieldName } from "../src/emitter.ts";
import { tokensEqual } from "../src/lexer.ts";
import { transpile } from "../src/cli.ts";

const here = dirname(fileURLToPath(import.meta.url));
const toolsDir = join(here, "..");
const repoRoot = join(toolsDir, "..", "..");
const toml = readFileSync(join(repoRoot, "skott.toml"), "utf8");
const rev = /rev\s*=\s*"([^"]+)"/.exec(toml)?.[1];
assert.ok(rev, "skott.toml [compiler] rev not found");
const cacheDir = process.env.SKOTT_ORIGINALS_DIR ?? join(homedir(), ".cache", "skott", "originals", rev);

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

mkdirSync(join(toolsDir, "out"), { recursive: true });

for (const name of PROGRAMS) {
  test(`golden: ${name} is token-equivalent to the original .rt`, () => {
    const skottPath = join(repoRoot, "corpus", "programs", "dev", `${name}.skott`);
    const originalPath = join(cacheDir, "rattle", "tests", "first_programs", name, "src", "main.rt");
    assert.ok(
      existsSync(originalPath),
      `original missing from sha256-verified cache (${originalPath}); run scripts/fetch-originals.sh`,
    );
    const skott = readFileSync(skottPath, "utf8");
    const expected = readFileSync(originalPath, "utf8");
    const { code, mapJson } = transpile(skott, `corpus/programs/dev/${name}.skott`);
    writeFileSync(join(toolsDir, "out", `${name}.rt`), code);
    writeFileSync(join(toolsDir, "out", `${name}.rt.map.json`), mapJson);
    const result = tokensEqual(code, expected);
    assert.ok(result.equal, `${name}: ${result.detail}`);
    // Line map sanity: every emitted line maps to a .skott line in range.
    const map = JSON.parse(mapJson) as { lines: Record<string, number> };
    const skottLines = skott.split("\n").length;
    const rtLines = code.split("\n").length - 1;
    assert.equal(Object.keys(map.lines).length, rtLines, `${name}: map must cover every .rt line`);
    for (const v of Object.values(map.lines)) {
      assert.ok(v >= 1 && v <= skottLines, `${name}: mapped line ${v} out of range`);
    }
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
    "  println!(\"{}\", v);",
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
  assert.throws(() => parseSource("fn main() { loop { break 42; } }"), /outside the Skott spike subset/);
  assert.throws(() => parseSource("fn main() { let x = ; }"), /unexpected token/);
  assert.throws(() => parseSource("hello world"), /unsupported top-level/);
});
