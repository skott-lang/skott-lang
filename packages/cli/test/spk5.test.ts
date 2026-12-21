// E02-S09 (SPK5): injected-error source-map check over the real pipeline
// (transpile the edited .skott -> parseDiagnostics on the captured
// compiler.txt -> mapDiagnostic with the SourceMapV1). Offline: the
// compiler text was captured on r38 by scripts/gen-skott-injected-corpus.mjs.
// AC1: 20 selected cases (>=5 type, >=5 proof, >=5 parse), 20/20 on the
// correct .skott line (expected.line, in .skott coordinates, columnUnit
// codepoint per docs/gates/M0-spk4.md). AC2: mapped column inside the
// injected token range (expected.token* fields, UTF-16 cols of the
// replacement text in the mutated source) for >=15/20; count printed.
// AC3: cases live in corpus/failing/ (`ls corpus/failing | wc -l` >= 50).
// AC4: a forced miss is reported naming the case + its unmapped .rt snippet.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseDiagnostics } from "../../compiler-adapter/src/index.ts";
import { mapDiagnostic, spanText, type MappedRtSpan } from "../../protocol/src/index.ts";
import { transpile, SUPPORTED_EDITION } from "../../transpiler/src/index.ts";

const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";
const ROOT = join(import.meta.dirname, "../../..");
const FAILING = join(ROOT, "corpus", "failing");

// The 20 selected from the 24 captured injected cases (recorded here and
// in docs/gates/M1-spk5.md). Excluded: skott-rpn-link-nomain (spanless
// link step, no .skott line to report), skott-c06-proof-bound3 (multi-line
// fn+contract edit whose token range starts at the fn line, so the AC2
// column check cannot discriminate it), skott-grades-type-arity (mapped
// span is the whole-statement chunk segment, column at statement start),
// skott-grades-type-best (same whole-statement mapping; kept in the
// corpus and covered by the compiler-adapter skott-corpus test).
const SELECTION = [
  "skott-bank-parse-main",
  "skott-grades-parse-main",
  "skott-meter-parse-main",
  "skott-todo-parse-main",
  "skott-wordfreq-parse-main",
  "skott-c01-proof-twice",
  "skott-c02-proof-turnup",
  "skott-c03-proof-ready",
  "skott-c04-proof-addsmall",
  "skott-c05-proof-inc",
  "skott-bank-type-div",
  "skott-bank-type-nofield",
  "skott-fraction-type-mod",
  "skott-meter-type-total",
  "skott-rpn-type-nomethod",
  "skott-rpn-type-plus",
  "skott-search-type-current",
  "skott-settings-type-darkmode",
  "skott-shapes-type-total",
  "skott-todo-type-done",
] as const;

interface SkottEdit {
  source: string;
  file: string;
  edits: { line: number; old: string; new: string }[];
}
interface SkottExpected {
  code: string;
  file: string;
  line: number | null;
  column: number | null;
  columnUnit: string;
  origin: string;
  tokenLine: number;
  tokenStartCol: number;
  tokenEndLine: number;
  tokenEndCol: number;
}

type CaseClass = "parse" | "type" | "proof" | "other";
function classOf(code: string): CaseClass {
  if (code === "RATTLE-PARSE") return "parse";
  if (code === "RATTLE-TYPE-BORROW") return "type";
  if (code === "RATTLE-PROOF-OBLIGATION") return "proof";
  return "other";
}

interface Row {
  name: string;
  cls: CaseClass;
  expected: SkottExpected;
  mapped: MappedRtSpan;
  rtSnippet: string;
  lineOk: boolean;
  colOk: boolean;
}

function posCmp(aLine: number, aCol: number, bLine: number, bCol: number): number {
  return aLine !== bLine ? aLine - bLine : aCol - bCol;
}

function runCase(name: string): Row {
  const dir = join(FAILING, name);
  const edit = JSON.parse(readFileSync(join(dir, "edit.json"), "utf8")) as SkottEdit;
  const expected = JSON.parse(readFileSync(join(dir, "expected.json"), "utf8")) as SkottExpected;
  assert.equal(expected.origin, "skott", `${name}: expected.origin must be "skott"`);
  assert.equal(expected.columnUnit, "codepoint", `${name}: columnUnit (M0-spk4)`);
  assert.ok(expected.line !== null, `${name}: selected case must carry a .skott line`);
  assert.ok(
    Number.isInteger(expected.tokenLine) && expected.tokenLine >= 1,
    `${name}: tokenLine missing/invalid`,
  );
  let src = readFileSync(join(ROOT, edit.source), "utf8");
  for (const e of edit.edits) {
    assert.ok(src.includes(e.old), `${name}: edit old text not found in ${edit.source}`);
    src = src.replace(e.old, e.new);
  }
  const out = transpile(src, { file: edit.file, edition: SUPPORTED_EDITION });
  const tErrors = out.diagnostics.filter((d) => d.severity === "error");
  assert.deepEqual(
    tErrors.map((d) => d.code),
    [],
    `${name}: transpile errors ${tErrors.map((d) => d.code).join(",")}`,
  );
  assert.ok(out.rt.length > 0, `${name}: transpile produced no .rt`);
  const text = readFileSync(join(dir, "compiler.txt"), "utf8");
  const diag = parseDiagnostics(REV, text).find((d) => d.code === expected.code);
  assert.ok(diag, `${name}: no diagnostic with code ${expected.code} in compiler.txt`);
  const mapped = mapDiagnostic(out.map, diag.span, out.rt, { goalText: diag.goal?.text });
  const lineOk = mapped.origin === "skott" && mapped.span.startLine === expected.line;
  const colOk =
    mapped.origin === "skott" &&
    posCmp(
      mapped.span.startLine,
      mapped.span.startCol,
      expected.tokenLine,
      expected.tokenStartCol,
    ) >= 0 &&
    posCmp(
      mapped.span.startLine,
      mapped.span.startCol,
      expected.tokenEndLine,
      expected.tokenEndCol,
    ) < 0;
  return {
    name,
    cls: classOf(expected.code),
    expected,
    mapped,
    rtSnippet: spanText(out.rt, diag.span),
    lineOk,
    colOk,
  };
}

/** AC4 report line: names the case and shows its unmapped .rt snippet. */
function formatMiss(row: Row): string {
  const snippet = row.mapped.origin === "rt" ? row.mapped.snippet : row.rtSnippet;
  return (
    `SPK5 MISS ${row.name}: expected .skott line ${row.expected.line}, ` +
    `mapped origin=${row.mapped.origin} ${row.mapped.span.startLine}:${row.mapped.span.startCol}, ` +
    `unmapped .rt snippet: ${JSON.stringify(snippet)}`
  );
}

let cache: Row[] | null = null;
function runAll(): Row[] {
  if (cache === null) cache = SELECTION.map(runCase);
  return cache;
}

test("AC1: 20 selected injected errors, >=5 per class, 20/20 on the correct .skott line", () => {
  const rows = runAll();
  assert.equal(rows.length, 20);
  const counts: Record<CaseClass, number> = { parse: 0, type: 0, proof: 0, other: 0 };
  for (const r of rows) counts[r.cls]++;
  console.log(
    `SPK5 selection: 20 cases (parse=${counts.parse} type=${counts.type} proof=${counts.proof} other=${counts.other})`,
  );
  assert.ok(counts.parse >= 5, `parse count ${counts.parse} < 5`);
  assert.ok(counts.type >= 5, `type count ${counts.type} < 5`);
  assert.ok(counts.proof >= 5, `proof count ${counts.proof} < 5`);
  for (const r of rows) {
    console.log(
      `SPK5 ${r.name} class=${r.cls} expected=${r.expected.line} token=${r.expected.tokenLine}:${r.expected.tokenStartCol}-${r.expected.tokenEndLine}:${r.expected.tokenEndCol} mapped=${r.mapped.origin} ${r.mapped.span.startLine}:${r.mapped.span.startCol} line=${r.lineOk ? "PASS" : "FAIL"} column=${r.colOk ? "PASS" : "FAIL"}`,
    );
  }
  const lineCount = rows.filter((r) => r.lineOk).length;
  console.log(`SPK5 lines: ${lineCount}/20`);
  const misses = rows.filter((r) => !r.lineOk).map(formatMiss);
  assert.deepEqual(misses, [], `line misses:\n${misses.join("\n")}`);
  assert.equal(lineCount, 20, `SPK5 lines ${lineCount}/20, want 20/20`);
});

test("AC2: mapped column inside the injected token range for >=15/20 (count printed)", () => {
  const rows = runAll();
  const colCount = rows.filter((r) => r.colOk).length;
  console.log(`SPK5 columns: ${colCount}/20`);
  for (const r of rows.filter((r) => !r.colOk)) {
    console.log(
      `SPK5 column miss ${r.name}: mapped ${r.mapped.span.startLine}:${r.mapped.span.startCol} outside token ${r.expected.tokenLine}:${r.expected.tokenStartCol}-${r.expected.tokenEndLine}:${r.expected.tokenEndCol}`,
    );
  }
  assert.ok(colCount >= 15, `SPK5 columns ${colCount}/20 below the >=15 bar`);
});

test("AC3: selected cases join corpus/failing/ (>=50 entries, literal ls count)", () => {
  const entries = readdirSync(FAILING, { withFileTypes: true }).filter((e) => e.isDirectory());
  console.log(`SPK5 corpus/failing entries: ${entries.length}`);
  assert.ok(entries.length >= 50, `ls corpus/failing | wc -l = ${entries.length}, want >=50`);
  for (const name of SELECTION) {
    assert.ok(
      entries.some((e) => e.name === name),
      `${name} missing from corpus/failing/`,
    );
  }
});

test("AC4: a forced miss names the case and its unmapped .rt snippet", () => {
  const name = "skott-bank-type-div";
  const dir = join(FAILING, name);
  const edit = JSON.parse(readFileSync(join(dir, "edit.json"), "utf8")) as SkottEdit;
  let src = readFileSync(join(ROOT, edit.source), "utf8");
  for (const e of edit.edits) src = src.replace(e.old, e.new);
  const out = transpile(src, { file: edit.file, edition: SUPPORTED_EDITION });
  // Find a real generated position outside every segment and map a
  // small span there: mapDiagnostic must fall back to origin "rt".
  const rtLines = out.rt.split("\n");
  let forced: MappedRtSpan | null = null;
  for (let ln = 1; ln <= rtLines.length && forced === null; ln++) {
    const lineText = rtLines[ln - 1] ?? "";
    for (let col = 1; col + 1 <= lineText.length + 1; col++) {
      const span = { startLine: ln, startCol: col, endLine: ln, endCol: col + 2 };
      const m = mapDiagnostic(out.map, span, out.rt);
      if (m.origin === "rt" && m.snippet.length > 0) {
        forced = m;
        break;
      }
    }
  }
  assert.ok(forced !== null, "expected an unmapped generated span to force a miss");
  const base = runCase(name);
  const row: Row = { ...base, mapped: forced, lineOk: false, colOk: false };
  const report = formatMiss(row);
  console.log(report);
  assert.ok(report.includes(`SPK5 MISS ${name}`), `report does not name the case: ${report}`);
  assert.ok(
    report.includes(JSON.stringify(forced.snippet)),
    `report does not show the unmapped .rt snippet: ${report}`,
  );
});
