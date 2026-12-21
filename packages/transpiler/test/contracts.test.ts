// Contract lowering for the frozen subset (E02-S06, docs/contract-subset.md):
// AC2 weakened-twin golden diff, AC3 one test per `rejected` row naming the
// construct in a SKOTT-T01x diagnostic, AC4 old(e)/result goldens against the
// mapping table in docs/contract-subset.md, AC5 property test over every
// corpus/contracts/ program, plus the local token-equal corollary of AC1
// (the r38 proved/unproved run itself is scripts/r38-gate.sh contracts).
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { spanText } from "../../protocol/src/index.ts";
import { transpile, SUPPORTED_EDITION } from "../src/index.ts";
import { countContracts } from "../src/emitter.ts";
import { lex, tokensEqual } from "../src/lexer.ts";
import { ParseError, parseSource } from "../src/parser.ts";
import { repoRoot } from "./originals.ts";

const OPTS = (file: string) => ({ file, edition: SUPPORTED_EDITION });
const rt = (src: string) => transpile(src, OPTS("contracts-fixture.skott")).rt;

function parseFailure(src: string): ParseError {
  try {
    parseSource(src);
  } catch (err) {
    assert.ok(err instanceof ParseError, `expected ParseError, got ${String(err)}`);
    return err;
  }
  assert.fail("expected parseSource to throw");
}

// --- AC4: goldens against the mapping table of docs/contract-subset.md ---
// Row 1 of the table: old(e) -> e.old, result -> result (plus the symmetric
// new(e) -> e.new / now(e) -> e.now documented in the subset notes).
test("AC4 golden (docs/contract-subset.md mapping table): old(e) lowers to e.old verbatim", () => {
  const out = rt(
    [
      "pub total fn AddTo(x: ref u32, d: u32): u32",
      "  requires old(x) + d < 256;",
      "  ensures result == old(x) + d;",
      "  ensures new(x) == result;",
      "{ *x += d; *x }",
    ].join("\n"),
  );
  assert.ok(out.includes("    requires { x.old + d < 256 }"), out);
  assert.ok(out.includes("    ensures { result ≡ x.old + d }"), out);
  assert.ok(out.includes("    ensures { x.new ≡ result }"), out);
});

test("AC4 golden (docs/contract-subset.md mapping table): result lowers to result verbatim", () => {
  const out = rt(
    [
      "pub total fn AddBounded(x: u32, y: u32): u32",
      "  requires x + y < 256;",
      "  ensures result == x + y;",
      "{ x + y }",
    ].join("\n"),
  );
  assert.ok(out.includes("    requires { x + y < 256 }"), out);
  assert.ok(out.includes("    ensures { result ≡ x + y }"), out);
});

// Cap round 2 (HIGH): a view suffix binds to the whole argument, so a
// non-atomic argument must be parenthesized — old(x + 1) must not lower
// to `x + 1.old` and old(specs.Inc(x)) must not lower to `specs.inc x.old`.
test("AC4 golden (docs/contract-subset.md mapping table): old of binary/call args is parenthesized before .old", () => {
  const out = rt(
    [
      "pub total fn ViewArgs(x: u32, d: u32): u32",
      "  requires old(x + d) < 256;",
      "  ensures result == old(x + d);",
      "  ensures result == old(specs.Inc(x));",
      "  ensures result == new(x + d);",
      "  ensures result == now(x + d);",
      "{ x + d }",
    ].join("\n"),
  );
  assert.ok(out.includes("    requires { (x + d).old < 256 }"), out);
  assert.ok(out.includes("    ensures { result ≡ (x + d).old }"), out);
  assert.ok(out.includes("    ensures { result ≡ (specs.inc x).old }"), out);
  assert.ok(out.includes("    ensures { result ≡ (x + d).new }"), out);
  assert.ok(out.includes("    ensures { result ≡ (x + d).now }"), out);
  assert.ok(!out.includes("1.old") && !out.includes("x.old + d"), out);
});

// Same defect class at the sibling postfix sites in spec mode: a field
// suffix on a juxtaposed application must bind to the whole application.
test("spec postfix: field suffix on a spec call application is parenthesized", () => {
  const out = rt(
    ["pub total fn FieldOnCall(x: u32): u32", "  ensures specs.Inc(x).v == result;", "{ x }"].join(
      "\n",
    ),
  );
  assert.ok(out.includes("    ensures { (specs.inc x).v ≡ result }"), out);
});

test("subset mapping: || lowers to AnTT ⊎ in clauses (docs/contract-subset.md)", () => {
  const out = rt(
    [
      "pub total fn Either(x: u32, y: u32): u32",
      "  requires x < 1 || y < 1;",
      "  ensures result == x;",
      "{ x }",
    ].join("\n"),
  );
  assert.ok(out.includes("    requires { x < 1 ⊎ y < 1 }"), out);
});

// --- AC3: one unit test per `rejected` row of docs/contract-subset.md ---
const REJECTED: {
  row: string;
  code: string;
  names: RegExp;
  cases: { src: string; line: number }[];
}[] = [
  {
    row: "row 6 Quantifiers",
    code: "SKOTT-T010",
    names: /quantifier/i,
    cases: [
      {
        src: "fn F(n: u32): u32\n  ensures result == 3 && ((j : u32) → j < result);\n{ 3 }",
        line: 2,
      },
    ],
  },
  {
    row: "row 2 self.field model meaning",
    code: "SKOTT-T011",
    names: /model meaning|impl Model/i,
    cases: [
      {
        src: "record Score { Points: u32 }\nimpl Model for Score { }\nfn main(): u32 { 1 }",
        line: 2,
      },
      {
        src: "fn F(): u32\n  ensures result == self.now;\n{ 1 }",
        line: 2,
      },
    ],
  },
  {
    row: "row 4 × vs ∧ (the ∧ spelling)",
    code: "SKOTT-T012",
    names: /∧/,
    cases: [
      {
        src: "fn F(x: u32, y: u32): u32\n  requires x <= 10 ∧ y <= 10;\n{ x + y }",
        line: 2,
      },
    ],
  },
  {
    row: "row 3 Bool vs ≡ true (bare Bool proposition)",
    code: "SKOTT-T013",
    names: /bare Bool/i,
    cases: [
      { src: "fn F(x: u32): bool\n  ensures result;\n{ x != 0 }", line: 2 },
      { src: "fn F(x: u32): bool\n  ensures true;\n{ x != 0 }", line: 2 },
      // Cap round 2 (MEDIUM): grouping parens must not evade the check.
      { src: "fn F(x: u32): bool\n  ensures (result);\n{ x != 0 }", line: 2 },
      { src: "fn F(x: u32): bool\n  ensures ((true));\n{ x != 0 }", line: 2 },
      {
        src: "fn F(x: u32): bool\n  requires (false);\n  ensures result == true;\n{ x != 0 }",
        line: 2,
      },
    ],
  },
];

for (const { row, code, names, cases } of REJECTED) {
  test(`AC3 rejected ${row}: diagnostic ${code} names the construct`, () => {
    for (const { src, line } of cases) {
      const err = parseFailure(src);
      assert.equal(err.code, code, err.message);
      assert.match(err.message, names, err.message);
      assert.equal(err.line, line, err.message);
      assert.ok(
        err.col >= 1 && err.endCol > err.col,
        `span for ${code}: ${err.col}..${err.endCol}`,
      );
      // The public entry point fails closed the same way (merged
      // E02-S04 API: a classified rejection returns one diagnostic,
      // empty rt, no partial emission — it does not throw).
      const out = transpile(src, OPTS("rejected.skott"));
      assert.equal(out.rt, "", `${code}: no partial .rt`);
      assert.equal(out.diagnostics.length, 1, `${code}: exactly one diagnostic`);
      assert.equal(out.diagnostics[0]?.code, code);
      assert.equal(out.diagnostics[0]?.severity, "error");
      assert.match(out.diagnostics[0]?.message ?? "", names);
      assert.equal(out.diagnostics[0]?.span.startLine, line);
    }
  });
}

// Positive control for the paren unwrap: a parenthesized proposition
// (not a bare Bool) still transpiles.
test("AC3 positive control: ensures (result == true); transpiles", () => {
  const out = rt("fn F(x: u32): bool\n  ensures (result == true);\n{ x != 0 }");
  assert.ok(out.includes("ensures { (result ≡ true) }"), out);
});

// --- AC2: weakened twin differs by exactly the removed clause ---
test("AC2 weakened twin: .rt differs by exactly the removed ensures clause, contractLinks drops by 1", () => {
  const dir = join(repoRoot, "corpus", "contracts", "c10_bound_add");
  const src = readFileSync(join(dir, "main.skott"), "utf8");
  const removed = "  ensures result == x + y;\n";
  assert.ok(src.includes(removed), "fixture must contain the clause being removed");
  const weakened = src.replace(removed, "");

  const original = transpile(src, OPTS("c10_bound_add/main.skott"));
  const weakenedOut = transpile(weakened, OPTS("c10_bound_add/main.skott"));
  assert.equal(weakenedOut.map.contractLinks.length, original.map.contractLinks.length - 1);

  // Token-level exact diff: the weakened .rt tokens are the original .rt
  // tokens with precisely the removed clause's token sequence spliced out.
  const toks = (s: string) =>
    lex(s)
      .filter((t) => t.t !== "eof" && t.v !== ",")
      .map((t) => t.v);
  const clause = ["ensures", "{", "result", "≡", "x", "+", "y", "}"];
  const origToks = toks(original.rt);
  const at = origToks.indexOf("ensures");
  assert.deepEqual(origToks.slice(at, at + clause.length), clause);
  const expected = [...origToks.slice(0, at), ...origToks.slice(at + clause.length)];
  assert.deepEqual(toks(weakenedOut.rt), expected);
  assert.ok(!weakenedOut.rt.includes("result ≡ x + y"), weakenedOut.rt);
});

// --- AC5: property test over every program of corpus/contracts/ ---
test("AC5 property: exactly one contractLinks entry per requires/ensures, genSpan text in .rt", () => {
  const root = join(repoRoot, "corpus", "contracts");
  const dirs = readdirSync(root)
    .filter((d) => statSync(join(root, d)).isDirectory())
    .sort();
  let failures = 0;
  for (const d of dirs) {
    const file = join(root, d, "main.skott");
    const src = readFileSync(file, "utf8");
    const { rt: out, map } = transpile(src, OPTS(`corpus/contracts/${d}/main.skott`));
    const expected = countContracts(parseSource(src));
    const problems: string[] = [];
    if (map.contractLinks.length !== expected)
      problems.push(`${map.contractLinks.length} links != ${expected} clauses`);
    for (const link of map.contractLinks) {
      const text = spanText(out, link.genSpan);
      if (text.trim() === "" || !out.includes(text))
        problems.push(`link ${link.id} genSpan text absent from .rt: ${JSON.stringify(text)}`);
    }
    if (problems.length > 0) {
      failures++;
      console.error(`[contracts AC5 ${d}]`, problems.join("; "));
    }
  }
  console.log(`contracts property: ${dirs.length} programs, ${failures} failures`);
  assert.ok(dirs.length >= 10, `expected >=10 corpus programs, found ${dirs.length}`);
  assert.equal(failures, 0);
});

// --- AC1 local corollary: package twins token-equal to the hand .rt ---
test("AC1 local: package transpiler twins are token-equal to hand-written .rt for >=9 of 10", () => {
  const root = join(repoRoot, "corpus", "contracts");
  const dirs = readdirSync(root)
    .filter((d) => statSync(join(root, d)).isDirectory())
    .sort();
  let equal = 0;
  for (const d of dirs) {
    const src = readFileSync(join(root, d, "main.skott"), "utf8");
    const want = readFileSync(join(root, d, "main.rt"), "utf8");
    const { rt: out } = transpile(src, OPTS(`corpus/contracts/${d}/main.skott`));
    if (tokensEqual(out, want).equal) equal++;
  }
  console.log(`contracts token-equal (package transpiler): ${equal}/${dirs.length}`);
  assert.ok(equal >= 9, `only ${equal}/${dirs.length} twins token-equal`);
  // The two unequal twins are exactly the rejected-surface rows (c06
  // quantifier, c11 impl Model), as in the spike: 11/13 at the frozen subset.
  assert.equal(equal, 11);
});
