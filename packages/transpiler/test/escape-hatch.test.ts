// Escape hatch + out-of-subset diagnostics (E02-S04):
// AC1 one case per `rejected` row of docs/grammar-coverage.md (10 alias
// rows from E02-S03 plus the `break <value>` row, plus the 4 contract-
// subset rows from E02-S06 (SKOTT-T010-T013) = 15 cases;
// each asserts code, file and 1-based span, and that transpile returns a
// diagnostic instead of crashing), AC2 verbatim `rt { ... }` + one map
// segment + `.rt` import, AC3 file-scoped namespace wrapper, AC4 macro
// format-string warning.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRODUCTIONS, ParseError, parseSource } from "../src/parser.ts";
import { DIAGNOSTIC_CODES } from "../src/diagnostics.ts";
import {
  collectRtImportRefs,
  resolveRtImports,
  RtImportError,
  transpile,
  SUPPORTED_EDITION,
} from "../src/index.ts";
import { transpileToFiles } from "../src/cli.ts";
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
    // E02-S06 contract-subset rows (merged): own range T010-T013 so codes
    // never collide with the E02-S04 meanings above (T001-T004).
    "contract-rejected:quantifier": {
      src: "fn F(n: u32): u32\n  ensures result == 3 && ((j : u32) → j < result);\n{ 3 }",
      code: "SKOTT-T010",
      line: 2,
    },
    "contract-rejected:self-field-model": {
      src: "record Score { Points: u32 }\nimpl Model for Score { }\nfn main(): u32 { 1 }",
      code: "SKOTT-T011",
      line: 2,
    },
    "contract-rejected:and-spelling": {
      src: "fn F(x: u32, y: u32): u32\n  requires x <= 10 ∧ y <= 10;\n{ x + y }",
      code: "SKOTT-T012",
      line: 2,
    },
    "contract-rejected:bare-bool": {
      src: "fn F(x: u32): bool\n  ensures (result);\n{ x != 0 }",
      code: "SKOTT-T013",
      line: 2,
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
  // Usable, not a comment: a plain module declaration the build loads
  // from the staged `<stem>.rt` beside the generated output.
  assert.ok(out.rt.includes("mod helper;"), out.rt);
  assert.throws(
    () => run('using "lib/helper.txt";\nfn main(): i64 { 42 }'),
    (err: unknown) => err instanceof ParseError && /quoted \.rt path/.test(err.message),
  );
});

test("AC2: rt{} body with Rattle/AnTT unicode operators is byte-verbatim (lexer masks it)", () => {
  const body = " fn h(): i64 requires { a ≡ b ∧ c → d × e } { 1 } ";
  const out = run(`rt {${body}}\nfn main(): i64 { 42 }`);
  assert.deepEqual(out.diagnostics, []);
  assert.ok(out.rt.includes(body), `unicode body must survive byte-for-byte:\n${out.rt}`);
  const segs = out.map.segments.filter((s) => s.srcLine === 1 && s.srcCol === 5);
  assert.equal(segs.length, 1, "unicode rt body mapped as ONE segment");
});

test("AC2: rt{} brace matching respects nested braces, strings, char literals and comments", () => {
  const body = " fn h() { let s = \"}\"; let c = '}'; /* } { */ { let x = 2; } } ";
  const out = run(`rt {${body}}\nfn main(): i64 { 42 }`);
  assert.deepEqual(out.diagnostics, []);
  assert.ok(out.rt.includes(body), `body with brace look-alikes verbatim:\n${out.rt}`);
});

test("AC2 failure path: unterminated rt{} is a coded SKOTT-T002 diagnostic with span, no throw", () => {
  const out = run("rt { fn h() { 1 }");
  assert.equal(out.rt, "");
  assert.equal(out.diagnostics.length, 1);
  const d = out.diagnostics[0]!;
  DiagnosticSchema.parse(d);
  assert.equal(d.code, "SKOTT-T002");
  assert.equal(d.severity, "error");
  assert.equal(d.file, "escape.skott");
  assert.deepEqual(d.span, { startLine: 1, startCol: 4, endLine: 1, endCol: 5 });
});

test("AC2: CLI copies the imported .rt next to the generated output; missing import fails before writes", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-ac2-"));
  const srcDir = join(dir, "src");
  const outDir = join(dir, "out");
  mkdirSync(join(srcDir, "lib"), { recursive: true });
  mkdirSync(outDir, { recursive: true });
  const helperBytes = "pub fn seven() -> i64 { 7 }\n";
  writeFileSync(join(srcDir, "lib", "helper.rt"), helperBytes);
  const input = join(srcDir, "main.skott");
  const output = join(outDir, "main.rt");
  writeFileSync(input, 'using "lib/helper.rt";\nfn main(): i64 { 42 }\n');
  const cli = join(repoRoot, "packages", "transpiler", "src", "cli.ts");
  const res = spawnSync("node", [cli, input, "-o", output], { encoding: "utf8", timeout: 60_000 });
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}: ${res.stderr}`);
  const copied = join(outDir, "helper.rt");
  assert.ok(existsSync(copied), "imported .rt exists in the output dir");
  assert.equal(readFileSync(copied, "utf8"), helperBytes);
  assert.ok(readFileSync(output, "utf8").includes("mod helper;"));
  // Failure path: a missing imported file exits 1 and writes nothing.
  const badOut = join(outDir, "bad.rt");
  writeFileSync(join(srcDir, "bad.skott"), 'using "lib/missing.rt";\nfn main(): i64 { 42 }\n');
  const bad = spawnSync("node", [cli, join(srcDir, "bad.skott"), "-o", badOut], {
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(bad.status, 1, `expected exit 1, got ${bad.status}: ${bad.stderr}`);
  assert.equal(existsSync(badOut), false, "no .rt written when an import is missing");
  assert.match(bad.stderr, /bad\.skott:1:1 SKOTT-T901/, bad.stderr);
});

test("AC2: transpileToFiles copies imported .rt files when given an output dir", () => {
  const dir = mkdtempSync(join(tmpdir(), "skott-ac2b-"));
  const outDir = join(dir, "out");
  writeFileSync(join(dir, "helper.rt"), "pub fn one() -> i64 { 1 }\n");
  const { code, rtImports } = transpileToFiles(
    'using "helper.rt";\nfn main(): i64 { 42 }',
    join(dir, "main.skott"),
    { rtImportsToDir: outDir },
  );
  assert.deepEqual(rtImports, ["helper.rt"]);
  assert.ok(code.includes("mod helper;"));
  assert.equal(readFileSync(join(outDir, "helper.rt"), "utf8"), "pub fn one() -> i64 { 1 }\n");
});

test("rt-import resolver: refs carry using lines; resolution normalizes .. within the root and refuses escapes/absolutes", () => {
  const refs = collectRtImportRefs(
    'using "lib/helper.rt";\nusing "../shared.rt";\nusing "lib/helper.rt";\nfn main(): i64 { 42 }',
  );
  assert.deepEqual(refs, [
    { path: "lib/helper.rt", line: 1 },
    { path: "../shared.rt", line: 2 },
  ]);
  assert.deepEqual(
    resolveRtImports(refs, "sub/deep").map((r) => r.projectRelPath),
    ["sub/deep/lib/helper.rt", "sub/shared.rt"],
  );
  assert.throws(
    () => resolveRtImports([{ path: "../../x.rt", line: 7 }], "sub"),
    (err: unknown) => err instanceof RtImportError && err.kind === "escape" && err.line === 7,
  );
  assert.throws(
    () => resolveRtImports([{ path: "/abs/x.rt", line: 3 }], ""),
    (err: unknown) => err instanceof RtImportError && err.kind === "absolute" && err.line === 3,
  );
  assert.throws(
    () =>
      resolveRtImports(
        [
          { path: "a/helper.rt", line: 1 },
          { path: "b/helper.rt", line: 2 },
        ],
        "",
      ),
    (err: unknown) => err instanceof RtImportError && err.kind === "duplicate" && err.line === 2,
  );
});

test("rt-import symlink: a symlinked dir escaping the root is refused (SKOTT-T901 path, nothing staged)", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "skott-link-escape-"));
  const outside = mkdtempSync(join(tmpdir(), "skott-link-outside-"));
  writeFileSync(join(outside, "evil.rt"), "pub fn evil() -> i64 { 13 }\n");
  try {
    symlinkSync(outside, join(dir, "link"), "dir");
  } catch {
    t.skip("symlink creation not permitted on this platform");
    return;
  }
  const outDir = join(dir, "out");
  assert.throws(
    () =>
      transpileToFiles('using "link/evil.rt";\nfn main(): i64 { 42 }', join(dir, "main.skott"), {
        rtImportsToDir: outDir,
      }),
    (err: unknown) => err instanceof RtImportError && err.kind === "escape" && err.line === 1,
    "realpath outside the root must throw escape at the using line",
  );
  assert.equal(existsSync(join(outDir, "evil.rt")), false, "outside file never staged");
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

test("AC2 regression: statement-position rt{} is emitted byte-verbatim as ONE segment, never dropped", () => {
  // The MAIN repro: rt as a statement inside a fn body (lexer masks it,
  // parser used to read ident + empty block and drop the body).
  const body = ' let x: u32 = 1; /* a ≡ b ∧ c → d */ let s = "}"; ';
  const out = run(`fn main() {\n  rt {${body}}\n}\n`);
  assert.deepEqual(out.diagnostics, []);
  assert.ok(out.rt.includes(body), `statement rt body verbatim:\n${out.rt}`);
  const segs = out.map.segments.filter((s) => s.srcLine === 2 && s.srcCol === 7);
  assert.equal(segs.length, 1, "statement rt body mapped as exactly ONE segment");
  assert.equal(
    spanText(out.rt, {
      startLine: segs[0]!.genLine,
      startCol: segs[0]!.genCol,
      endLine: segs[0]!.genEndLine,
      endCol: segs[0]!.genEndCol,
    }),
    body,
  );
});

test("AC2 regression: rt{} as the last expression of a block is emitted verbatim", () => {
  const body = " let y ≡ 1; /* → */ ";
  const out = run(`fn main(): i64 { rt {${body}42} }`);
  assert.deepEqual(out.diagnostics, []);
  assert.ok(out.rt.includes(`${body}42`), `last-expression rt body verbatim:\n${out.rt}`);
});

test("AC2 guard: no masked rt{} body is ever missing from the output at a supported position", () => {
  const marker = " let guardMarker ≡ 99 ∧ x → y; ";
  const cases: [string, string][] = [
    ["item", `rt {${marker}}\nfn main(): i64 { 42 }`],
    ["statement", `fn main() { rt {${marker}} }`],
    ["last-expression", `fn main(): i64 { rt {${marker}42} }`],
    ["let-init", `fn main(): i64 { let x = rt {${marker}42}; x }`],
    ["return", `fn main(): i64 { return rt {${marker}6}; }`],
    ["call-arg", `fn g(x: i64): i64 { x }\nfn main(): i64 { g(rt {${marker}5}) }`],
    ["binary-operand", `fn main(): i64 { 1 + rt {${marker}7} }`],
    ["const-value", `const C: i64 = rt {${marker}4};\nfn main(): i64 { C }`],
    ["impl-item", `record R { F: i64 }\nimpl R { rt {${marker}} }`],
  ];
  for (const [name, src] of cases) {
    const out = run(src);
    assert.deepEqual(out.diagnostics, [], `${name}: no diagnostics`);
    assert.ok(out.rt.includes(marker), `${name}: masked body must appear verbatim:\n${out.rt}`);
  }
});

test("AC2 guard: rt{} in unsupported positions is SKOTT-T004 (coded, span, no throw, no output)", () => {
  const marker = " let guardMarker ≡ 99; ";
  const cases: [string, string][] = [
    ["type", `fn main(x: rt {${marker}}): i64 { 42 }`],
    ["pattern", `fn main() { let rt {${marker}} = 1; }`],
    ["macro-tokens", `fn main() { foo!{ rt {${marker}} } }`],
    ["macro-arg", `fn main() { println!("{}", rt {${marker}1}); }`],
    ["attr", `#[foo(rt {${marker}})]\nfn main() {}`],
    ["generic-arg", `fn main() { let x: Vec<rt {${marker}}> = y; }`],
    ["where-clause", `fn main() where rt {${marker}} { }`],
  ];
  for (const [name, src] of cases) {
    const out = run(src);
    assert.equal(out.rt, "", `${name}: no output`);
    assert.equal(out.diagnostics[0]?.code, "SKOTT-T004", `${name}: SKOTT-T004`);
    assert.ok(
      (out.diagnostics[0]?.span.endCol ?? 0) > (out.diagnostics[0]?.span.startCol ?? 0),
      `${name}: diagnostic carries a span`,
    );
  }
});

test("AC2 guard: rt{} in contract/array-length/field-access positions is coded SKOTT-T004, never a raw ParseError", () => {
  const marker = " let guardMarker ≡ 99; ";
  const cases: [string, string][] = [
    ["contract-requires", `fn f(x: u32): u32\n  requires rt {${marker}};\n{ x }`],
    [
      "contract-ensures-nested",
      `fn f(x: u32): u32\n  ensures result > 0 && rt {${marker}};\n{ x }`,
    ],
    ["contract-requires-paren", `fn f(x: u32): u32\n  requires (rt {${marker}});\n{ x }`],
    ["array-length-type-param", `fn f(x: [u32; rt {${marker}3 }]) {}`],
    ["array-length-type-let", `fn main() { let a: [u32; rt{3}] = b; }`],
    ["field-access", `fn main() { let y = rt {${marker}foo}.bar; }`],
    ["field-access-paren", `fn main() { let y = (rt { foo }).bar; }`],
    ["method-access", `fn main() { rt { foo }.bar(); }`],
  ];
  for (const [name, src] of cases) {
    const out = run(src);
    assert.equal(out.rt, "", `${name}: no output`);
    assert.equal(out.diagnostics.length, 1, `${name}: exactly one diagnostic`);
    const d = out.diagnostics[0]!;
    DiagnosticSchema.parse(d);
    assert.equal(d.code, DIAGNOSTIC_CODES.RT_POSITION, `${name}: coded T004`);
    assert.equal(d.severity, "error", `${name}: severity`);
    assert.equal(d.file, "escape.skott", `${name}: file`);
    assert.ok(d.span.endCol > d.span.startCol, `${name}: span covers the rt token`);
    assert.throws(
      () => parseSource(src),
      (err: unknown) => err instanceof ParseError && err.code === DIAGNOSTIC_CODES.RT_POSITION,
      `${name}: parser-level error is the coded T004, not a raw ParseError`,
    );
  }
});

test("AC2 speculation: parenthesised rt{} survives the failed closure-paren speculation; re-parse captures it and the guard holds", () => {
  // `(rt { ... })` first goes through tryParseClosureParen, which fails
  // speculatively and restores pos (and, since round 4, capturedRtBlocks);
  // the paren re-parse then captures the block, so the end-of-parse guard
  // must pass and the body must be emitted verbatim.
  const body = " guardMarker ≡ 7 ";
  const out = run(`fn main(): i64 { let y = (rt {${body}42}); y }`);
  assert.deepEqual(out.diagnostics, []);
  assert.ok(out.rt.includes(body), `paren rt body verbatim after speculation restore:\n${out.rt}`);
});

test("AC3: a second file-scoped namespace is SKOTT-T003 with span (never an empty wrapper)", () => {
  const out = run("namespace A;\nnamespace B;\nfn main(): i64 { 42 }");
  assert.equal(out.rt, "");
  const d = out.diagnostics[0]!;
  assert.equal(d.code, "SKOTT-T003");
  assert.deepEqual(d.span, { startLine: 2, startCol: 1, endLine: 2, endCol: 10 });
});

test("AC3: a file-scoped namespace inside a mod is SKOTT-T003 with span", () => {
  const out = run("mod inner {\n  namespace B;\n  fn f(): i64 { 1 }\n}");
  assert.equal(out.rt, "");
  const d = out.diagnostics[0]!;
  assert.equal(d.code, "SKOTT-T003");
  assert.equal(d.span.startLine, 2);
  assert.ok(d.span.startCol >= 1 && d.span.endCol > d.span.startCol);
});

test("AC3: a file-scoped namespace after another top-level item is SKOTT-T003", () => {
  const out = run("fn main(): i64 { 42 }\nnamespace B;");
  assert.equal(out.rt, "");
  assert.equal(out.diagnostics[0]?.code, "SKOTT-T003");
  assert.equal(out.diagnostics[0]?.span.startLine, 2);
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

test("AC4: doubled-brace {{Title}} is an escaped literal, not a capture, and does not warn", () => {
  assert.deepEqual(run('fn main() { println!("value {{Title}}"); }').diagnostics, []);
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
