// Alias-policy tests (E02-S03 AC2): one unit test per Rust-spelling alias.
// Passthrough rows assert the emitted code; rejected rows assert the
// SKOTT-T1xx code and its span (line + columns) on the typed ParseError.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSource, ParseError } from "../src/parser.ts";
import { transpile, SUPPORTED_EDITION } from "../src/index.ts";

function expectAlias(src: string, code: string, line: number): void {
  try {
    parseSource(src);
    assert.fail(`expected ${code} for: ${src}`);
  } catch (err) {
    assert.ok(err instanceof ParseError, `expected ParseError, got ${String(err)}`);
    assert.equal(err.code, code, `wrong code for: ${src}`);
    const span = err.span();
    assert.equal(span.startLine, line, `wrong line for: ${src}`);
    assert.ok(span.startCol >= 1, "span startCol must be >= 1");
    assert.ok(span.endCol > span.startCol, "span must cover the offending token");
    assert.equal(span.endLine, span.startLine);
  }
}

const rt = (src: string): string =>
  transpile(src, { file: "alias.skott", edition: SUPPORTED_EDITION }).rt;

test("alias: match is passthrough (table row alias:match)", () => {
  assert.match(rt("fn main(): i64 { match 1 { _ => 2 } }"), /match 1 \{/);
});

test("alias: |a| closure spelling rejected SKOTT-T102", () => {
  expectAlias("fn main() { let f = |a| a; }", "SKOTT-T102", 1);
});

test("alias: &T type spelling rejected SKOTT-T103", () => {
  expectAlias("fn f(x: &i64): i64 { 0 }", "SKOTT-T103", 1);
  expectAlias("record R {\n  F: &i64\n}", "SKOTT-T103", 2);
});

test("alias: -> return spelling rejected SKOTT-T104", () => {
  expectAlias("fn f() -> i64 { 0 }", "SKOTT-T104", 1);
});

test("alias: struct spelling rejected SKOTT-T105", () => {
  expectAlias("struct R { F: i64 }", "SKOTT-T105", 1);
});

test("alias: use spelling rejected SKOTT-T106", () => {
  expectAlias("use std::fmt;", "SKOTT-T106", 1);
});

test("alias: bare (this) receiver rejected SKOTT-T110, span on line 2", () => {
  expectAlias("record R { F: i64 }\nimpl R { fn Get(this): i64 { this.F } }", "SKOTT-T110", 2);
});

test("alias: own fn without (this) rejected SKOTT-T111", () => {
  expectAlias("impl R { own fn Get(): i64 { 0 } }", "SKOTT-T111", 1);
});

test("alias: Rust self receiver spellings rejected SKOTT-T112", () => {
  expectAlias("impl R { fn Get(self): i64 { 0 } }", "SKOTT-T112", 1);
  expectAlias("impl R { fn Get(&self): i64 { 0 } }", "SKOTT-T112", 1);
  expectAlias("impl R { fn Get(&mut self): i64 { 0 } }", "SKOTT-T112", 1);
  expectAlias("impl R { fn Get(mut self): i64 { 0 } }", "SKOTT-T112", 1);
});

test("alias: (ref this) receiver rejected SKOTT-T113", () => {
  expectAlias("impl R { fn Get(ref this): i64 { 0 } }", "SKOTT-T113", 1);
});

test("alias: mut fn/static fn with (this) rejected SKOTT-T114", () => {
  expectAlias("impl R { mut fn Inc(this) {} }", "SKOTT-T114", 1);
  expectAlias("impl R { static fn New(this): i64 { 0 } }", "SKOTT-T114", 1);
});

test("alias: non-first receiver spellings rejected SKOTT-T110 with span", () => {
  expectAlias("fn f(x: i64, this): i64 { 0 }", "SKOTT-T110", 1);
  expectAlias("fn f(x: i64, in this): i64 { 0 }", "SKOTT-T110", 1);
  expectAlias("impl R { own fn Get(x: i64, this): i64 { 0 } }", "SKOTT-T110", 1);
  expectAlias("impl R { fn Get(x: i64, ref this): i64 { 0 } }", "SKOTT-T113", 1);
});

test("alias: non-first receiver span names the misplaced 'this' token", () => {
  try {
    parseSource("fn f(x: i64, this): i64 { 0 }");
    assert.fail("expected SKOTT-T110");
  } catch (err) {
    assert.ok(err instanceof ParseError);
    assert.equal(err.code, "SKOTT-T110");
    // 'this' starts at column 14 (1-based) in "fn f(x: i64, this)...".
    assert.equal(err.span().startCol, 14);
    assert.equal(err.span().endCol, 18);
  }
});

test("alias: free own fn / mut fn / explicit receiver rejected (no method context)", () => {
  expectAlias("own fn Get(this): i64 { 0 }", "SKOTT-T111", 1);
  expectAlias("fn Get(in this): i64 { 0 }", "SKOTT-T110", 1);
  expectAlias("mut fn Inc(): i64 { 0 }", "SKOTT-T114", 1);
});

test("alias: the one owned form own fn Name(this, ...) is accepted", () => {
  const code = rt("record R { F: i64 }\nimpl R { own fn Get(this): i64 { this.F } }");
  assert.match(code, /fn get\(self\) -> i64/);
});

test("alias: (in 'a this) shared-with-lifetime receiver passes through", () => {
  const code = rt("impl R { fn Get(in 'a this): i64 { 0 } }");
  assert.match(code, /fn get\(&'a self\) -> i64/);
});
