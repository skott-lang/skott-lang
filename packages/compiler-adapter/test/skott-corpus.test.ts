// E03-S09: diagnostics parser hardening on the full failing corpus.
// AC1: >=50 cases (30 defect-injected .rt builds + >=20 injected .skott
// errors), >=90% classified with correct file+line (.rt coords for the M0
// set, .skott coords after mapDiagnostic for the injected set); the rate
// is printed. AC2: >=10 M0 held-out builds, >=80%, reported separately,
// with their frozen sha256 manifest verified before parsing. AC3: hints
// come from the per-class table only. AC4: goal extraction share printed.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { mapDiagnostic } from "../../protocol/src/index.ts";
import { transpile, SUPPORTED_EDITION } from "../../transpiler/src/index.ts";
import { CLASS_HINTS, hintForCode, parseDiagnostics } from "../src/index.ts";

const REV = "3237c1496bb7566637d2bacf51c67d8c984d4e56";
const ROOT = join(import.meta.dirname, "../../..");

interface RtExpected {
  code: string;
  file: string;
  line: number | null;
}

interface SkottEdit {
  source: string;
  file: string;
  edits: { line: number; old: string; new: string }[];
}
interface SkottExpected {
  code: string;
  file: string;
  line: number | null;
  editLine: number;
}

function loadRtCorpus(set: string): { name: string; text: string; expected: RtExpected }[] {
  const dir = join(ROOT, "corpus", set);
  return (
    readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => ({
        name: e.name,
        text: readFileSync(join(dir, e.name, "compiler.txt"), "utf8"),
        expected: JSON.parse(
          readFileSync(join(dir, e.name, "expected.json"), "utf8"),
        ) as RtExpected,
      }))
      // E02-S09: the injected .skott cases joined corpus/failing/ as
      // `skott-<id>` (expected.origin === "skott"); the M0 .rt set is
      // every case without that marker. Partition, never merged.
      .filter((c) => (c.expected as { origin?: string }).origin !== "skott")
  );
}

function rtCorrect(text: string, expected: RtExpected): boolean {
  const diags = parseDiagnostics(REV, text);
  return diags.some(
    (d) =>
      d.code === expected.code &&
      d.file === expected.file &&
      (expected.line === null || d.span.startLine === expected.line),
  );
}

interface SkottCase {
  name: string;
  text: string;
  edit: SkottEdit;
  expected: SkottExpected;
}

function loadSkottCorpus(): SkottCase[] {
  // E02-S09: injected .skott cases live in corpus/failing/ as
  // `skott-<id>` alongside the M0 .rt builds (AC3 layout), partitioned
  // by expected.origin === "skott".
  const dir = join(ROOT, "corpus", "failing");
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith("skott-"))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => ({
      name: e.name,
      text: readFileSync(join(dir, e.name, "compiler.txt"), "utf8"),
      edit: JSON.parse(readFileSync(join(dir, e.name, "edit.json"), "utf8")) as SkottEdit,
      expected: JSON.parse(
        readFileSync(join(dir, e.name, "expected.json"), "utf8"),
      ) as SkottExpected,
    }))
    .filter((c) => (c.expected as { origin?: string }).origin === "skott");
}

/** Rebuild the .skott -> .rt map offline from the committed edit script. */
function skottCorrect(c: SkottCase): boolean {
  let src = readFileSync(join(ROOT, c.edit.source), "utf8");
  for (const e of c.edit.edits) {
    assert.ok(src.includes(e.old), `${c.name}: edit old text not found in ${c.edit.source}`);
    src = src.replace(e.old, e.new);
  }
  const out = transpile(src, { file: c.edit.file, edition: SUPPORTED_EDITION });
  assert.ok(out.rt.length > 0, `${c.name}: transpile produced no .rt`);
  const diags = parseDiagnostics(REV, c.text);
  return diags.some((d) => {
    if (d.code !== c.expected.code) return false;
    if (c.expected.line === null) return true; // spanless link-step: code only
    const mapped = mapDiagnostic(out.map, d.span, out.rt, { goalText: d.goal?.text });
    return (
      mapped.origin === "skott" &&
      mapped.span.startLine === c.expected.line &&
      (out.map.source === c.expected.file || c.edit.file === c.expected.file)
    );
  });
}

test("AC1: >=50 cases (30 .rt + >=20 .skott), >=90% classified with correct file+line", () => {
  const dev = loadRtCorpus("failing");
  const skott = loadSkottCorpus();
  const devOk = dev.filter((c) => rtCorrect(c.text, c.expected)).length;
  const skottOk = skott.filter((c) => skottCorrect(c)).length;
  const total = dev.length + skott.length;
  const ok = devOk + skottOk;
  console.log(
    `failing corpus rate: ${ok}/${total} = ${(ok / Math.max(1, total)).toFixed(4)} (rt ${devOk}/${dev.length}, skott ${skottOk}/${skott.length})`,
  );
  assert.ok(dev.length >= 30, `dev .rt corpus has ${dev.length}, want >=30`);
  assert.ok(skott.length >= 20, `.skott injected corpus has ${skott.length}, want >=20`);
  assert.ok(total >= 50, `AC1 corpus has ${total} cases, want >=50`);
  assert.ok(ok / total >= 0.9, `AC1 rate ${ok}/${total} below the 90% bar`);

  const failed = [
    ...dev.filter((c) => !rtCorrect(c.text, c.expected)).map((c) => `rt/${c.name}`),
    ...skott.filter((c) => !skottCorrect(c)).map((c) => `skott/${c.name}`),
  ];
  assert.deepEqual(failed.slice(0, 5), [], `first failures: ${failed.slice(0, 5).join(", ")}`);
});

test("AC2: held-out corpus frozen (sha256), >=80% classified, reported separately", () => {
  // Freeze verification BEFORE any held-out parse below: the manifest was
  // recorded from the M0 slice before this story's parser changes.
  const manifest = readFileSync(join(ROOT, "corpus/failing-heldout/FREEZE.sha256"), "utf8");
  const lines = manifest
    .trim()
    .split("\n")
    .filter((l) => l.length > 0);
  assert.ok(lines.length >= 40, `freeze manifest has ${lines.length} files, want >=40`);
  for (const line of lines) {
    const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
    assert.ok(m, `bad freeze line: ${line.slice(0, 40)}`);
    const bytes = readFileSync(join(ROOT, m[2] ?? ""));
    const got = createHash("sha256").update(bytes).digest("hex");
    assert.equal(got, m[1], `held-out file changed since freeze: ${m[2]}`);
  }
  const held = loadRtCorpus("failing-heldout");
  const ok = held.filter((c) => rtCorrect(c.text, c.expected)).length;
  console.log(
    `held-out rate: ${ok}/${held.length} = ${(ok / Math.max(1, held.length)).toFixed(4)}`,
  );
  assert.ok(held.length >= 10, `held-out corpus has ${held.length}, want >=10`);
  assert.ok(ok / held.length >= 0.8, `held-out rate ${ok}/${held.length} below the 80% bar`);
});

test("AC3: every classified diagnostic's hint is the per-class table entry; no model import in parsers", () => {
  const codes = [
    "RATTLE-PARSE",
    "RATTLE-TYPE-BORROW",
    "RATTLE-PROOF-OBLIGATION",
    "RATTLE-BUILD-LINK",
    "RATTLE-UNCLASSIFIED",
  ] as const;
  const table = CLASS_HINTS as Record<string, string>;
  assert.equal(hintForCode("RATTLE-NOPE"), undefined, "unknown code has no hint (fail-closed)");
  for (const code of codes) {
    assert.ok(
      typeof table[code] === "string" && table[code]!.length > 0,
      `hint table missing ${code}`,
    );
  }
  const seen = new Set<string>();
  for (const c of [...loadRtCorpus("failing"), ...loadRtCorpus("failing-heldout")]) {
    for (const d of parseDiagnostics(REV, c.text)) {
      seen.add(d.code);
      assert.ok(
        (d.hint ?? "").includes(table[d.code] ?? "\u0000missing-code"),
        `${c.name}: hint for ${d.code} is not the table entry: ${d.hint}`,
      );
    }
  }
  assert.ok(seen.size >= 4, `expected >=4 distinct codes exercised, got ${seen.size}`);
  // No model/provider import anywhere in the parsers directory.
  const parsersDir = join(ROOT, "packages/compiler-adapter/src/parsers");
  for (const name of readdirSync(parsersDir)) {
    const text = readFileSync(join(parsersDir, name), "utf8");
    for (const line of text.split("\n")) {
      if (/^\s*(import|export).*from\s+["']/.test(line)) {
        assert.doesNotMatch(line, /model|openai|anthropic|llm|completion/i, `${name}: ${line}`);
      }
    }
  }
});

test("AC4: goal extracted share printed over all proof cases", () => {
  let n = 0;
  let m = 0;
  const sets: { text: string; code: string }[] = [
    ...loadRtCorpus("failing").map((c) => ({ text: c.text, code: c.expected.code })),
    ...loadRtCorpus("failing-heldout").map((c) => ({ text: c.text, code: c.expected.code })),
    ...loadSkottCorpus().map((c) => ({ text: c.text, code: c.expected.code })),
  ];
  for (const c of sets) {
    if (c.code !== "RATTLE-PROOF-OBLIGATION") continue;
    m++;
    if (
      parseDiagnostics(REV, c.text).some(
        (d) => d.code === "RATTLE-PROOF-OBLIGATION" && d.goal?.text,
      )
    )
      n++;
  }
  console.log(`goal extracted ${n}/${m}`);
  assert.ok(m >= 5, `want >=5 proof cases, got ${m}`);
});

test("hardening: proved-mode tactic shape classifies as proof-obligation with goal", () => {
  const text =
    "error: `ready` has goals that its tactic doesn't prove\n" +
    "  --> tests/skott_e03s09/c03/src/main.rt:3:1\n" +
    "    goal returns, line 5 : \u27e6result \u2261 true\u27e7 where result = id.result\n" +
    "found 1 error\n";
  const diags = parseDiagnostics(REV, text);
  assert.equal(diags[0]?.code, "RATTLE-PROOF-OBLIGATION");
  assert.ok(diags[0]?.goal?.text.includes("goal returns"), `goal: ${diags[0]?.goal?.text}`);
  assert.ok((diags[0]?.hint ?? "").includes(CLASS_HINTS["RATTLE-PROOF-OBLIGATION"]));
});

test("hardening: type/borrow marker shapes classify as RATTLE-TYPE-BORROW", () => {
  const shapes = [
    "error: `Vec<i64, Global>` has no method `push_missing` in scope\n  --> tests/skott_e03s09/rpn/src/main.rt:23:19\n   |\n23 | stack.push_missing(n);\n   |       ^^^^^^^^^^^^^\nfound 1 error\n",
    "error: `&mut Bank` has no visible field `nope_accounts`\n  --> tests/skott/bank/src/main.rt:34:23\n   |\n34 | self.nope_accounts.len()\n   |      ^^^^^^^^^^^^^\nfound 1 error\n",
    "error: this call takes 0 arguments, but has 1\n  --> tests/skott_e03s09/grades/src/main.rt:47:20\n   |\n47 | scores.iter(1)\n   |             ^\nfound 1 error\n",
    "error: `bool` does not implement `Sum<u32>`\n  --> tests/skott/x/src/main.rt:47:71\n   |\nfound 1 error\n",
  ];
  for (const text of shapes) {
    const diags = parseDiagnostics(REV, text);
    assert.equal(diags[0]?.code, "RATTLE-TYPE-BORROW", text.split("\n")[0]);
    assert.ok((diags[0]?.hint ?? "").includes(CLASS_HINTS["RATTLE-TYPE-BORROW"]));
  }
});

test("raw invariant: .skott corpus inputs are fully covered by diagnostic raws", () => {
  for (const c of loadSkottCorpus()) {
    const ds = parseDiagnostics(REV, c.text);
    const coversAll = ds.some((d) => d.code === "RATTLE-UNCLASSIFIED" && d.raw === c.text);
    const partitions = ds.map((d) => d.raw).join("") === c.text;
    assert.ok(coversAll || partitions, `${c.name}: input text not fully covered by raws`);
    for (const d of ds) {
      assert.ok(d.hint !== undefined && d.hint.length > 0, `${c.name}: diagnostic without hint`);
    }
  }
});

test("E02-S09: every injected case carries a token range matching its edit.json", () => {
  // The generator (scripts/gen-skott-injected-corpus.mjs) derives these
  // fields from the edit's old/new texts; recompute them independently
  // here so a stale or hand-tuned range fails. Range = UTF-16 cols
  // (end-exclusive) of the replacement text in the mutated source.
  interface TokExpected extends SkottExpected {
    tokenLine: number;
    tokenStartCol: number;
    tokenEndLine: number;
    tokenEndCol: number;
  }
  for (const c of loadSkottCorpus()) {
    const exp = c.expected as TokExpected;
    const orig = readFileSync(join(ROOT, c.edit.source), "utf8");
    const e = c.edit.edits[0]!;
    const idx = orig.indexOf(e.old);
    assert.ok(idx >= 0, `${c.name}: old text not found`);
    const upto = orig.slice(0, idx);
    const line = upto.split("\n").length;
    const col = idx - (upto.lastIndexOf("\n") + 1) + 1;
    const mut = orig.replace(e.old, e.new);
    const endAbs = idx + e.new.length;
    const endUpto = mut.slice(0, endAbs);
    const endLine = endUpto.split("\n").length;
    const endCol = endAbs - (endUpto.lastIndexOf("\n") + 1) + 1;
    assert.deepEqual(
      [exp.tokenLine, exp.tokenStartCol, exp.tokenEndLine, exp.tokenEndCol],
      [line, col, endLine, endCol],
      `${c.name}: token range stale vs edit.json`,
    );
  }
});

test("hardening: empty and whitespace-only compiler text classify fail-closed", () => {
  for (const text of ["", "\n\n", "   \n"]) {
    const diags = parseDiagnostics(REV, text);
    assert.equal(diags.length, 1);
    assert.equal(diags[0]?.code, "RATTLE-UNCLASSIFIED");
    assert.equal(diags[0]?.raw, text);
  }
});
