import assert from "node:assert/strict";
// NOTE (E02-S07 AC5 census): this test file must not import the
// child-process module itself — the packages/ census lists only
// policy-sandbox + the cli ssh/rsync wrapper. Process execution for
// the corpus-checker probe goes through policy-sandbox's read-only
// capture helper instead.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { captureReadonly } from "../../policy-sandbox/src/index.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DiagnosticSchema } from "../../protocol/src/index.ts";
import { parseDiagnostics, COLUMN_UNIT } from "../src/index.ts";

const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";
const ROOT = join(import.meta.dirname, "../../..");

interface Expected {
  code: string;
  file: string;
  line: number | null;
  column: number | null;
  columnUnit: string;
  /** E02-S09: injected .skott cases in corpus/failing/ carry "skott". */
  origin?: string;
}

function loadCorpus(set: string): { name: string; text: string; expected: Expected }[] {
  const dir = join(ROOT, "corpus", set);
  return (
    readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => ({
        name: e.name,
        text: readFileSync(join(dir, e.name, "compiler.txt"), "utf8"),
        expected: JSON.parse(readFileSync(join(dir, e.name, "expected.json"), "utf8")) as Expected,
      }))
      // E02-S09 AC3: corpus/failing/ also holds the injected .skott cases
      // (skott-<id>); this .rt-coordinate rate covers the M0 set only.
      // The .skott set is rated in skott-corpus.test.ts + cli spk5.test.ts.
      .filter((c) => c.expected.origin !== "skott")
  );
}

/** Correct = classified with the expected code, .rt file, and (when the
 * compiler reported one) line. Spanless link-step errors have line=null in
 * expected.json (taxonomy convention: parser anchors at src/main.rt:1:1). */
function isCorrect(text: string, expected: Expected): boolean {
  const diags = parseDiagnostics(REV, text);
  return diags.some(
    (d) =>
      d.code === expected.code &&
      d.file === expected.file &&
      (expected.line === null || d.span.startLine === expected.line),
  );
}

function report(
  set: string,
  label: string,
): {
  n: number;
  total: number;
  spannedN: number;
  spannedTotal: number;
  goalN: number;
  goalTotal: number;
} {
  const cases = loadCorpus(set);
  let n = 0;
  let spannedN = 0;
  let spannedTotal = 0;
  let goalN = 0;
  let goalTotal = 0;
  for (const c of cases) {
    const ok = isCorrect(c.text, c.expected);
    if (ok) n++;
    // Spanned-only subset: the compiler reported a span (expected.line
    // non-null). Spanless link-step cases prove code only, so the headline
    // rate must never depend on their waiver — report both rates.
    if (c.expected.line !== null) {
      spannedTotal++;
      if (ok) spannedN++;
    }
    if (c.expected.code === "RATTLE-PROOF-OBLIGATION") {
      goalTotal++;
      const diags = parseDiagnostics(REV, c.text);
      if (diags.some((d) => d.code === "RATTLE-PROOF-OBLIGATION" && d.goal?.text)) goalN++;
    }
  }
  console.log(
    `${label} rate: ${n}/${cases.length} = ${((n / Math.max(1, cases.length)) * 100).toFixed(1)}%`,
  );
  console.log(
    `${label} spanned-only rate: ${spannedN}/${spannedTotal} = ${((spannedN / Math.max(1, spannedTotal)) * 100).toFixed(1)}%`,
  );
  console.log(
    `${label} strict rate (spanless=fail): ${spannedN}/${cases.length} = ${((spannedN / Math.max(1, cases.length)) * 100).toFixed(1)}%`,
  );
  return { n, total: cases.length, spannedN, spannedTotal, goalN, goalTotal };
}

test("dev corpus: >=90% classified with right .rt file and line (AC2)", () => {
  const dev = report("failing", "dev");
  assert.ok(dev.total >= 30, `dev corpus has ${dev.total} cases, want >=30`);
  assert.ok(dev.n / dev.total >= 0.9, `dev rate ${dev.n}/${dev.total} below the 90% bar`);
  assert.ok(
    dev.spannedTotal > 0 && dev.spannedN / dev.spannedTotal >= 0.9,
    `spanned-only dev rate ${dev.spannedN}/${dev.spannedTotal} below the 90% bar`,
  );
});

test("held-out corpus: rate reported separately, never merged (AC9, E03-S09 AC2 bar)", () => {
  const held = report("failing-heldout", "held-out");
  assert.ok(held.total >= 10, `held-out corpus has ${held.total} cases, want >=10`);
  assert.ok(
    held.n / held.total >= 0.8,
    `held-out rate ${held.n}/${held.total} below the E03-S09 80% overfit-guard bar`,
  );
});

test("proof-failure goals extracted and counted (AC5)", () => {
  const dev = report("failing", "dev");
  const held = report("failing-heldout", "held-out");
  const goalN = dev.goalN + held.goalN;
  const goalTotal = dev.goalTotal + held.goalTotal;
  console.log(`goal extracted ${goalN}/${goalTotal}`);
  assert.ok(goalTotal >= 5, `want >=5 proof cases, got ${goalTotal}`);
  assert.equal(goalN, goalTotal, "every proof-failure case should yield goal.text");
});

test("unknown text -> RATTLE-UNCLASSIFIED with raw = verbatim input (AC3)", () => {
  const text = "some totally unknown compiler prose\nsecond line of it\n";
  const diags = parseDiagnostics(REV, text);
  assert.equal(diags.length, 1);
  assert.equal(diags[0]?.code, "RATTLE-UNCLASSIFIED");
  assert.equal(diags[0]?.raw, text);
});

test("error-shaped unknown block -> RATTLE-UNCLASSIFIED raw === full verbatim input (AC3)", () => {
  const text =
    "preamble prose before the compiler block\n" +
    "error: some novel frobnicate exploded in an unprecedented way\n" +
    "  --> tests/skott_s3/rpn/src/main.rt:9:3\n" +
    "   |\n" +
    "9 | xyz\n" +
    "   |   ^^^\n" +
    "found 1 error\n";
  const diags = parseDiagnostics(REV, text);
  assert.equal(diags.length, 1);
  assert.equal(diags[0]?.code, "RATTLE-UNCLASSIFIED");
  assert.equal(
    diags[0]?.raw,
    text,
    "unclassified raw must be the exact input incl. preamble, trailer and trailing newline",
  );
});

test("raw invariant: covered spans + leftovers reproduce the input exactly", () => {
  // Classified synthetic with preamble + trailer: raws partition the input.
  const classified =
    "preamble prose\n" +
    "error: expected `i64`, found `bool`\n" +
    "  --> tests/skott_s3/rpn/src/main.rt:42:5\n" +
    "   |\n" +
    "42 | left + true\n" +
    "   |        ^^^^\n" +
    "found 1 error\n";
  const diags = parseDiagnostics(REV, classified);
  assert.equal(diags[0]?.code, "RATTLE-TYPE-BORROW");
  assert.equal(
    diags.map((d) => d.raw).join(""),
    classified,
    "classified raws must partition the input (nothing dropped)",
  );
  // Every corpus case: either some unclassified raw covers the whole input,
  // or the classified raws concatenated reproduce it byte-for-byte.
  for (const set of ["failing", "failing-heldout"]) {
    for (const c of loadCorpus(set)) {
      const ds = parseDiagnostics(REV, c.text);
      const coversAll = ds.some((d) => d.code === "RATTLE-UNCLASSIFIED" && d.raw === c.text);
      const partitions = ds.map((d) => d.raw).join("") === c.text;
      assert.ok(
        coversAll || partitions,
        `${set}/${c.name}: input text not fully covered by diagnostic raws`,
      );
    }
  }
});

test("column conversion failure -> placeholder column + hint with native unit, never the native number (AC8 branch)", () => {
  // Native codepoint col 52 against a 1-char snippet: toUtf16Col throws.
  const text =
    "error: expected `i64`, found `bool`\n" +
    "  --> tests/skott_s3/rpn/src/main.rt:42:52\n" +
    "   |\n" +
    "42 | x\n" +
    "   | ^\n" +
    "found 1 error\n";
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  let diags: ReturnType<typeof parseDiagnostics>;
  try {
    diags = parseDiagnostics(REV, text);
  } finally {
    console.warn = origWarn;
  }
  assert.equal(diags[0]?.code, "RATTLE-TYPE-BORROW", "diagnostic is kept (fail loud-but-safe)");
  assert.notEqual(diags[0]?.span.startCol, 52, "must never emit the codepoint column as if UTF-16");
  assert.equal(
    diags[0]?.span.startCol,
    1,
    "protocol span columns are int>=1; placeholder column is 1",
  );
  assert.match(diags[0]?.hint ?? "", /column unavailable/);
  assert.match(
    diags[0]?.hint ?? "",
    /52 \(codepoint\)/,
    "hint records native column and columnUnit",
  );
  assert.ok(
    warnings.some((w) => w.includes("[parseRattle3237c149]") && w.includes("52")),
    `server-side warn expected, got: ${warnings.join(" | ")}`,
  );
  assert.ok(
    DiagnosticSchema.safeParse(diags[0]).success,
    "diagnostic still validates against the protocol schema",
  );
});

test("unknown rev -> raw pass-through only + warning naming the rev (AC4)", () => {
  const text =
    "error: expected `i64`, found `bool`\n  --> tests/skott_s3/rpn/src/main.rt:42:35\n   |\n42 |             Token::Plus => left + true,\n   |                                   ^^^^\nfound 1 error\n";
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  let diags: ReturnType<typeof parseDiagnostics>;
  try {
    diags = parseDiagnostics("0000000000000000000000000000000000000000", text);
  } finally {
    console.warn = origWarn;
  }
  assert.ok(diags.length >= 1);
  assert.ok(
    diags.every((d) => d.code === "RATTLE-UNCLASSIFIED"),
    "only raw pass-through",
  );
  assert.equal(diags.map((d) => d.raw).join(""), text, "raw pass-through is verbatim");
  assert.ok(
    warnings.some((w) => w.includes("0000000000000000000000000000000000000000")),
    `warning should name the rev, got: ${warnings.join(" | ")}`,
  );
});

test("proof goal text populated from a corpus proof block (AC5)", () => {
  const cases = loadCorpus("failing");
  const bank = cases.find((c) => c.name === "bank-proof-open");
  assert.ok(bank, "bank-proof-open case exists");
  const diags = parseDiagnostics(REV, bank.text);
  const proof = diags.find((d) => d.code === "RATTLE-PROOF-OBLIGATION");
  assert.ok(proof?.goal?.text.includes("goal returns"), `goal text: ${proof?.goal?.text}`);
});

test("column unit is codepoint and converts to UTF-16 (AC8)", () => {
  assert.equal(COLUMN_UNIT, "codepoint");
  // Measured on r38: `true` sits at codepoint col 52 on this line; the same
  // position is UTF-16 col 53 (astral 𝄞 counts 2) and byte col 57.
  const line = '            Token::Plus => { let _s = "\u2261\u{1d11e}"; left + true },';
  const text =
    "error: expected `i64`, found `bool`\n" +
    "  --> tests/skott_s3/rpn/src/main.rt:42:52\n" +
    "   |\n" +
    `42 | ${line}\n` +
    "   |                                                       ^^^^\n" +
    "found 1 error\n";
  const diags = parseDiagnostics(REV, text);
  assert.equal(diags[0]?.code, "RATTLE-TYPE-BORROW");
  assert.equal(diags[0]?.span.startCol, 53);
});

test("corpus checker exits non-zero below quota and zero at quota", () => {
  const checker = join(ROOT, "scripts/check-failing-corpus.mjs");
  const ok = captureReadonly([process.execPath, checker, ROOT], { timeoutMs: 120_000 });
  assert.equal(ok.exitCode, 0, ok.stdout);
  assert.match(ok.stdout, /dev=30 heldout=10/);
  // E02-S09 AC3 partition branch: injected .skott cases in the same
  // directory are reported separately, never counted in M0 quotas.
  assert.match(ok.stdout, /skott-injected=24/);
  // Failure branch: a fixture root with one case must fail the quota (exit 1),
  // proving the checker fails closed instead of silently passing.
  const fixture = mkdtempSync(join(tmpdir(), "skott-corpus-check-"));
  const caseDir = join(fixture, "corpus/failing/only-case");
  mkdirSync(caseDir, { recursive: true });
  writeFileSync(
    join(caseDir, "expected.json"),
    JSON.stringify({
      code: "RATTLE-PARSE",
      file: "src/main.rt",
      line: 1,
      column: 1,
      columnUnit: "codepoint",
    }),
  );
  writeFileSync(
    join(caseDir, "edit.json"),
    JSON.stringify([
      { file: "rattle/tests/first_programs/bank/src/main.rt", line: 1, old: "a", new: "b" },
    ]),
  );
  const bad = captureReadonly([process.execPath, checker, fixture], { timeoutMs: 120_000 });
  assert.equal(bad.exitCode, 1);
  // Quota context is on stdout (dev=/heldout= line); exit 1 is the
  // checker's quota-unmet signal (its stderr line is not captured).
  assert.match(bad.stdout, /dev=1 heldout=0/);
});

test("every corpus diagnostic validates against the protocol schema", () => {
  for (const set of ["failing", "failing-heldout"]) {
    for (const c of loadCorpus(set)) {
      for (const d of parseDiagnostics(REV, c.text)) {
        const r = DiagnosticSchema.safeParse(d);
        assert.ok(r.success, `${set}/${c.name}: ${JSON.stringify(r.error?.issues)}`);
      }
    }
  }
});
