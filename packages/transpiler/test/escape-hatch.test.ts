// Escape hatch + out-of-subset diagnostics (E02-S04):
// AC1 one case per `rejected` row of docs/grammar-coverage.md (10 alias
// rows from E02-S03 plus the `break <value>` row added here = 11 cases;
// each asserts code, file and 1-based span, and that transpile returns a
// diagnostic instead of crashing), AC2 verbatim `rt { ... }` + one map
// segment + `.rt` import, AC3 file-scoped namespace wrapper, AC4 macro
// format-string warning.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRODUCTIONS, ParseError, parseSource } from "../src/parser.ts";
import { transpile, SUPPORTED_EDITION } from "../src/index.ts";
import { DiagnosticSchema, SourceMapV1Schema, spanText } from "../../protocol/src/index.ts";
import { repoRoot } from "./originals.ts";

const OPTS = { file: "escape.skott", edition: SUPPORTED_EDITION } as const;
const run = (src: string) => transpile(src, OPTS);

test("AC1: every rejected grammar row yields a coded diagnostic with file+span, no throw", () => {
  const cases: Record<string, { src: string; code: string; line: number }> = {
    "alias:pipe-closure": { src: "fn main() { let f = |a| a; }", code: "SKOTT-T102", line: 1 },
    "alias:amp-type": { src: "fn f(x: &i64): i64 { 0 }", code: "SKOTT-T103", line: 1 },
    "alias:arrow-return": { src: "fn f() -> i64 { 0 }", code: "SKOTT-T104", line: 1 },
    "alias:struct": { src: "struct R { F: i64 }", code: "SKOTT-T105", line: 1 },
    "alias:use": { src: "use std::fmt;", code: "SKOTT-T106", line: 1 },
    "alias:owned-receiver-bare-this": {
      src: "record R { F: i64 }\nimpl R { fn Get(this): i64 { this.F } }",
      code: "SKOTT-T110",
      line: 2,
    },
    "alias:owned-receiver-own-without-this": {
      src: "impl R { own fn Get(): i64 { 0 } }",
      code: "SKOTT-T111",
      line: 1,
    },
    "alias:receiver-rust-self": {
      src: "impl R { fn Get(self): i64 { 0 } }",
      code: "SKOTT-T112",
      line: 1,
    },
    "alias:receiver-ref-this": {
      src: "impl R { fn Get(ref this): i64 { 0 } }",
      code: "SKOTT-T113",
      line: 1,
    },
    "alias:receiver-mut-static-this": {
      src: "impl R { mut fn Inc(this) {} }",
      code: "SKOTT-T114",
      line: 1,
    },
    "alias:break-value": {
      src: "fn main(): i64 { loop { break 42; } }",
      code: "SKOTT-T001",
      line: 1,
    },
  };
  const rejected = PRODUCTIONS.filter((p) => p.status === "rejected");
  assert.ok(rejected.length >= 10, `expected >=10 rejected rows, got ${rejected.length}`);
  for (const row of rejected) {
    const c = cases[row.name];
    assert.ok(c !== undefined, `no AC1 case for rejected row ${row.name}`);
    const out = run(c.src);
    assert.equal(out.rt, "", `${row.name}: rejected input must emit no .rt`);
    assert.equal(out.diagnostics.length, 1, `${row.name}: exactly one diagnostic`);
    const d = out.diagnostics[0]!;
    DiagnosticSchema.parse(d);
    SourceMapV1Schema.parse(out.map);
    assert.equal(d.code, c.code, `${row.name}: code`);
    assert.equal(d.severity, "error", `${row.name}: severity`);
    assert.equal(d.file, "escape.skott", `${row.name}: file`);
    assert.equal(d.span.startLine, c.line, `${row.name}: 1-based line`);
    assert.ok(d.span.startCol >= 1, `${row.name}: 1-based col`);
    assert.ok(d.span.endCol > d.span.startCol, `${row.name}: span covers the token`);
  }
});

test("AC1: break <value> span is the break keyword on line 2, cols 10-15", () => {
  const out = run("fn main(): i64 {\n  loop { break 42; }\n}");
  const d = out.diagnostics[0]!;
  assert.equal(d.code, "SKOTT-T001");
  assert.deepEqual(d.span, { startLine: 2, startCol: 10, endLine: 2, endCol: 15 });
  // The parser-level error carries the same span for direct consumers.
  assert.throws(
    () => parseSource("fn main(): i64 { loop { continue 42; } }"),
    (err: unknown) => err instanceof ParseError && err.code === "SKOTT-T001",
  );
  const cont = run("fn main(): i64 { loop { continue 42; } }");
  assert.equal(cont.diagnostics[0]?.code, "SKOTT-T001");
});

test("AC1: transpiler CLI exits 1 (no crash, no output file) on a rejected construct", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-ac1-"));
  const input = join(dir, "bad.skott");
  const output = join(dir, "bad.rt");
  writeFileSync(input, "fn main(): i64 {\n  loop { break 42; }\n}\n");
  const res = spawnSync(
    "node",
    [join(repoRoot, "packages", "transpiler", "src", "cli.ts"), input, "-o", output],
    { encoding: "utf8", timeout: 60_000 },
  );
  assert.equal(res.status, 1, `expected exit 1, got ${res.status}: ${res.stderr}`);
  assert.match(res.stderr, /bad\.skott:2:10 SKOTT-T001/);
  assert.equal(existsSync(output), false, "no .rt written for a rejected input");
});

test("AC2: rt { ... } body is emitted byte-verbatim and mapped as ONE segment", () => {
  const body = " fn helper(x: i64) -> i64 { x + 1 } ";
  const src = `rt {${body}}\nfn main(): i64 { 42 }`;
  const out = run(src);
  assert.deepEqual(out.diagnostics, []);
  assert.ok(out.rt.includes(body), `rt must contain the body byte-for-byte:\n${out.rt}`);
  SourceMapV1Schema.parse(out.map);
  const bodySegments = out.map.segments.filter(
    (s) => s.srcLine === 1 && s.srcCol === 5 && s.srcEndLine === 1,
  );
  assert.equal(bodySegments.length, 1, "exactly one segment for the rt block");
  const seg = bodySegments[0]!;
  assert.equal(
    spanText(out.rt, {
      startLine: seg.genLine,
      startCol: seg.genCol,
      endLine: seg.genEndLine,
      endCol: seg.genEndCol,
    }),
    body,
  );
  assert.equal(seg.srcEndCol, 5 + body.length);
});

test("AC2: multi-line rt { ... } body keeps its bytes and its nested braces", () => {
  const src = "rt {\nfn helper(): i64 { 7 }\n}\nfn main(): i64 { helper() }";
  const out = run(src);
  assert.ok(out.rt.includes("fn helper(): i64 { 7 }"));
  const segs = out.map.segments.filter((s) => s.srcEndLine === 3);
  assert.equal(segs.length, 1);
  assert.equal(
    spanText(out.rt, {
      startLine: segs[0]!.genLine,
      startCol: segs[0]!.genCol,
      endLine: segs[0]!.genEndLine,
      endCol: segs[0]!.genEndCol,
    }),
    "\nfn helper(): i64 { 7 }\n",
  );
});

test("AC2: a quoted .rt file import is accepted; a non-.rt quoted import is rejected", () => {
  const out = run('using "lib/helper.rt";\nfn main(): i64 { 42 }');
  assert.deepEqual(out.diagnostics, []);
  assert.ok(out.rt.includes('// rt-import "lib/helper.rt"'));
  assert.throws(
    () => run('using "lib/helper.txt";\nfn main(): i64 { 42 }'),
    (err: unknown) => err instanceof ParseError && /quoted \.rt path/.test(err.message),
  );
});

test("AC3: file-scoped namespace wraps the rest of the file in `mod x { ... }`", () => {
  const out = run("namespace Foo;\nfn main(): i64 { 42 }");
  assert.deepEqual(out.diagnostics, []);
  assert.match(out.rt, /mod foo \{/);
  assert.ok(
    out.rt.indexOf("mod foo {") < out.rt.indexOf("fn main"),
    "the following item is inside the wrapper",
  );
});

test("AC3: file-scoped namespace with nothing after it still emits `mod x {}` (not dropped)", () => {
  const out = run("namespace Foo;");
  assert.match(out.rt, /mod foo \{\s*\}/);
  assert.ok(!out.rt.includes("dropped"), "no silent-drop comment");
});

test("AC4: macro format string capturing a capitalised binding warns SKOTT-T201", () => {
  const out = run('fn main() { println!("value {Title}"); }');
  assert.equal(out.diagnostics.length, 1);
  const d = out.diagnostics[0]!;
  DiagnosticSchema.parse(d);
  assert.equal(d.code, "SKOTT-T201");
  assert.equal(d.severity, "warning");
  assert.equal(d.span.startLine, 1);
  assert.ok(out.rt.includes("value {Title}"), "the .rt is still emitted (warning, not error)");
});

test("AC4: lowercase capture and positional args do not warn", () => {
  assert.deepEqual(run('fn main() { println!("value {title}"); }').diagnostics, []);
  assert.deepEqual(run('fn main() { println!("{}", Title); }').diagnostics, []);
});

test("AC4: transpiler CLI writes files and exits 0 with a T201 warning on stderr", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-ac4-"));
  const input = join(dir, "warn.skott");
  const output = join(dir, "warn.rt");
  writeFileSync(input, 'fn main() { println!("value {Title}"); }\n');
  const res = spawnSync(
    "node",
    [join(repoRoot, "packages", "transpiler", "src", "cli.ts"), input, "-o", output],
    { encoding: "utf8", timeout: 60_000 },
  );
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);
  assert.match(res.stderr, /warning: .*SKOTT-T201/);
  assert.ok(readFileSync(output, "utf8").includes("value {Title}"));
});
