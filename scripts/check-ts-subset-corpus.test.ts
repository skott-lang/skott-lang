// Tests for scripts/check-ts-subset-corpus.ts (E08-S01 AC1-AC4):
// a conforming mini-corpus passes; stale output, wrong line counts,
// stdin/argv use, negative-tag mismatches, provenance shortfalls and
// number-rule values each fail; a missing corpus dir exits 3 (fail closed).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkCorpus, countLines, parseCorpusTable } from "./check-ts-subset-corpus.ts";

interface FixtureProgram {
  name: string;
  source: string;
  expected: string;
  inSubset: boolean;
}

function writeCorpus(programs: FixtureProgram[]): { corpusDir: string; docPath: string } {
  const root = mkdtempSync(join(tmpdir(), "ts-subset-corpus-"));
  const corpusDir = join(root, "corpus");
  const rows = programs
    .map((p) => `| ${p.name} | ${p.inSubset ? "yes" : "no (negative)"} | fixture |`)
    .join("\n");
  const docPath = join(root, "ts-subset.md");
  writeFileSync(
    docPath,
    [
      "# Fixture subset",
      "",
      "The number rule: `number` maps to `f64`; TypeScript has no integer type.",
      "",
      "## Supported constructs",
      "",
      "## Unsupported constructs",
      "",
      "| Program | In subset | Provenance / note |",
      "|---|---|---|",
      rows,
      "",
    ].join("\n"),
  );
  for (const program of programs) {
    const dir = join(corpusDir, program.name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "main.ts"), program.source);
    writeFileSync(join(dir, "expected-output.txt"), program.expected);
  }
  return { corpusDir, docPath };
}

const ADAPTED_SOURCE =
  "// Provenance: adapted from https://example.com/fixture.ts (MIT licence)\n" +
  'const x: number = 40 + 2;\nconsole.log("answer: " + x);\n';
const NEGATIVE_SOURCE =
  "// NEGATIVE: uses a class, outside the subset.\n" +
  'class Box { value: number = 7; }\nconsole.log("boxed: " + new Box().value);\n';

function basePrograms(): FixtureProgram[] {
  return [
    { name: "01-fixture", source: ADAPTED_SOURCE, expected: "answer: 42\n", inSubset: true },
    { name: "02-negative-box", source: NEGATIVE_SOURCE, expected: "boxed: 7\n", inSubset: false },
  ];
}

function checkFixture(programs: FixtureProgram[], overrides: object = {}) {
  const { corpusDir, docPath } = writeCorpus(programs);
  return checkCorpus({
    corpusDir,
    docPath,
    nodePath: process.execPath,
    expectedCount: programs.length,
    minLines: 1,
    maxLines: 150,
    minNegatives: 1,
    minProvenance: 1,
    ...overrides,
  });
}

test("countLines ignores a trailing newline; empty text is 0", () => {
  assert.equal(countLines(""), 0);
  assert.equal(countLines("one\n"), 1);
  assert.equal(countLines("one\ntwo"), 2);
});

test("parseCorpusTable reads yes/no rows and skips other tables", () => {
  const rows = parseCorpusTable(
    "| Program | In subset | Note |\n|---|---|---|\n| 01-a | yes | x |\n| 02-negative-b | no (negative) | y |\n",
  );
  assert.equal(rows.get("01-a")?.inSubset, true);
  assert.equal(rows.get("02-negative-b")?.inSubset, false);
  assert.equal(rows.size, 2);
});

test("a conforming mini-corpus passes with counts reported", () => {
  const result = checkFixture(basePrograms());
  assert.deepEqual(result.failures, []);
  assert.equal(result.checked, 2);
  assert.equal(result.negatives, 1);
  assert.equal(result.provenanceCount, 1);
});

test("stale expected-output.txt fails", () => {
  const programs = basePrograms();
  programs[0] = { ...programs[0], expected: "answer: 41\n" };
  const result = checkFixture(programs);
  assert.ok(result.failures.some((f) => f.includes("differs from expected-output.txt")));
});

test("line count below the minimum fails", () => {
  const result = checkFixture(basePrograms(), { minLines: 30 });
  assert.ok(result.failures.some((f) => f.includes("outside 30-150")));
});

test("program count mismatch fails", () => {
  const result = checkFixture(basePrograms(), { expectedCount: 15 });
  assert.ok(result.failures.some((f) => f.includes("expected 15 corpus programs, found 2")));
});

test("process.argv use fails", () => {
  const programs = basePrograms();
  programs[0] = {
    ...programs[0],
    source: "console.log(process.argv.length);\n",
    expected: "2\n",
  };
  const result = checkFixture(programs);
  assert.ok(result.failures.some((f) => f.includes("process.stdin/process.argv")));
});

test("negative tag mismatch between dir name and doc fails", () => {
  const programs = basePrograms();
  programs[1] = { ...programs[1], inSubset: true };
  const result = checkFixture(programs);
  assert.ok(result.failures.some((f) => f.includes("negative tagging mismatch")));
});

test("provenance shortfall fails", () => {
  const result = checkFixture(basePrograms(), { minProvenance: 2 });
  assert.ok(result.failures.some((f) => f.includes("provenance lines, need >=")));
});

test("exponent-form output fails the number rule", () => {
  const programs = basePrograms();
  programs[0] = {
    ...programs[0],
    source: 'console.log("1e+21");\n',
    expected: "1e+21\n",
  };
  const result = checkFixture(programs);
  assert.ok(result.failures.some((f) => f.includes("number-rule value")));
});

test("CLI on a missing corpus dir exits 3 (fail closed)", () => {
  const script = join(process.cwd(), "scripts", "check-ts-subset-corpus.ts");
  const run = spawnSync(process.execPath, [script, join(tmpdir(), "no-such-corpus-dir")], {
    encoding: "utf8",
  });
  assert.equal(run.status, 3);
});
