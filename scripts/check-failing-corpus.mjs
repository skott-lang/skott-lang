#!/usr/bin/env node
// Corpus checker for E01-S06 (SPK4): prints per-class and per-program counts
// for corpus/failing/ (dev) and corpus/failing-heldout/, and exits non-zero
// when a quota is unmet (AC1: >=30 dev, >=3 per dev program, >=5 per class
// for parse, type/borrow, proof-obligation, build/link; AC9: >=10 held-out).
// Labels are read from each case's expected.json, which was labelled from the
// injected defect and the compiler text at generation time -- never from a
// parser. Usage: node scripts/check-failing-corpus.mjs [root]
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] ?? new URL("..", import.meta.url).pathname;
const CLASS_CODES = [
  "RATTLE-PARSE",
  "RATTLE-TYPE-BORROW",
  "RATTLE-PROOF-OBLIGATION",
  "RATTLE-BUILD-LINK",
];

function scan(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => {
      const caseDir = join(dir, e.name);
      const expected = JSON.parse(readFileSync(join(caseDir, "expected.json"), "utf8"));
      const edit = JSON.parse(readFileSync(join(caseDir, "edit.json"), "utf8"));
      // E02-S09: injected .skott cases (skott-<id>, expected.origin
      // "skott", object edit.json) joined corpus/failing/; they are
      // reported separately and never counted toward the M0 quotas.
      if (expected.origin === "skott") {
        return { name: e.name, program: edit.file ?? "(skott)", skott: true, ...expected };
      }
      const program = edit[0].file.split("/")[3]; // rattle/tests/first_programs/<prog>/src/main.rt
      return { name: e.name, program, ...expected };
    });
}

let failed = false;
function report(label, dir, { minTotal, minPerClass, minPerProgram }) {
  const all = scan(dir);
  const cases = all.filter((c) => !c.skott);
  const skottCount = all.length - cases.length;
  if (skottCount > 0) console.log(`${label}: skott-injected=${skottCount} (reported separately)`);
  const byClass = new Map();
  const byProgram = new Map();
  for (const c of cases) {
    byClass.set(c.code, (byClass.get(c.code) ?? 0) + 1);
    byProgram.set(c.program, (byProgram.get(c.program) ?? 0) + 1);
  }
  console.log(`${label}: total=${cases.length} (min ${minTotal})`);
  for (const code of CLASS_CODES) {
    const n = byClass.get(code) ?? 0;
    console.log(`  ${code}: ${n}${minPerClass ? ` (min ${minPerClass})` : ""}`);
    if (minPerClass && n < minPerClass) failed = true;
  }
  for (const [prog, n] of [...byProgram.entries()].sort()) {
    console.log(`  program ${prog}: ${n}${minPerProgram ? ` (min ${minPerProgram})` : ""}`);
    if (minPerProgram && n < minPerProgram) failed = true;
  }
  if (cases.length < minTotal) failed = true;
  return cases.length;
}

const dev = report("corpus/failing (dev)", join(root, "corpus/failing"), {
  minTotal: 30,
  minPerClass: 5,
  minPerProgram: 3,
});
const heldout = report("corpus/failing-heldout", join(root, "corpus/failing-heldout"), {
  minTotal: 10,
  minPerClass: 0,
  minPerProgram: 0,
});
console.log(`dev=${dev} heldout=${heldout}`);
if (failed) {
  console.error("check-failing-corpus: quota unmet (exit 1)");
  process.exit(1);
}
console.log("check-failing-corpus: quotas met");
