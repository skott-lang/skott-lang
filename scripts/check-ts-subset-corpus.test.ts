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
import {
  binaryVersion,
  checkCorpus,
  countLines,
  FORBIDDEN_OUTPUT,
  parseCorpusTable,
  resolvePinnedNode,
  runProgram,
} from "./check-ts-subset-corpus.ts";

interface FixtureProgram {
  name: string;
  source: string;
  expected: string;
  inSubset: boolean;
  provenanceCell?: string;
}

function writeCorpus(
  programs: FixtureProgram[],
  options: { numberSubject?: string; omitMainFor?: string } = {},
): { corpusDir: string; docPath: string } {
  const root = mkdtempSync(join(tmpdir(), "ts-subset-corpus-"));
  const corpusDir = join(root, "corpus");
  const rows = programs
    .map(
      (p) =>
        `| ${p.name} | ${p.inSubset ? "yes" : "no (negative)"} | ${p.provenanceCell ?? "own — fixture"} |`,
    )
    .join("\n");
  const docPath = join(root, "ts-subset.md");
  const subject = options.numberSubject ?? "`number`";
  writeFileSync(
    docPath,
    [
      "# Fixture subset",
      "",
      "The number rule: " + subject + " maps to `f64`; TypeScript has no integer type.",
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
    if (options.omitMainFor !== program.name) {
      writeFileSync(join(dir, "main.ts"), program.source);
    }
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
    {
      name: "01-fixture",
      source: ADAPTED_SOURCE,
      expected: "answer: 42\n",
      inSubset: true,
      provenanceCell: "adapted — https://example.com/fixture.ts (MIT licence)",
    },
    { name: "02-negative-box", source: NEGATIVE_SOURCE, expected: "boxed: 7\n", inSubset: false },
  ];
}

function checkFixture(
  programs: FixtureProgram[],
  overrides: object = {},
  corpusOptions: { numberSubject?: string; omitMainFor?: string } = {},
) {
  const { corpusDir, docPath } = writeCorpus(programs, corpusOptions);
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

test("FORBIDDEN_OUTPUT catches -0, -0.0, -0.5 and exponent forms, passes plain values", () => {
  for (const bad of ["-0", "-0.0", "-0.5", "1e+21", "2.5E-3", ".5e2", "Infinity", "NaN"]) {
    assert.ok(FORBIDDEN_OUTPUT.test(bad), bad);
  }
  for (const good of ["0", "0.0", "3.14", "-12.5", "100", "month 1: 652.50"]) {
    assert.equal(FORBIDDEN_OUTPUT.test(good), false, good);
  }
});

test("-0.0 and -0.5 outputs fail the number-rule scan", () => {
  for (const value of ["-0.0", "-0.5"]) {
    const programs = basePrograms();
    programs[0] = {
      ...programs[0],
      source: `console.log("${value}");\n`,
      expected: `${value}\n`,
    };
    const result = checkFixture(programs);
    assert.ok(
      result.failures.some((f) => f.includes("number-rule value")),
      `${value}: ${result.failures.join("; ")}`,
    );
  }
});

test("resolvePinnedNode: TS_SUBSET_NODE override resolves env, nonexistent fails closed", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "ts-subset-pin-"));
  const emptyHome = mkdtempSync(join(tmpdir(), "ts-subset-home-"));
  const viaEnv = resolvePinnedNode(repoRoot, emptyHome, process.execPath);
  assert.equal(viaEnv?.source, "env");
  assert.equal(viaEnv?.version, binaryVersion(process.execPath));
  assert.equal(resolvePinnedNode(repoRoot, emptyHome, join(emptyHome, "no-such-node")), null);
});

test("resolvePinnedNode: no install of the pin and ambient version differs -> null (fail closed)", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "ts-subset-pin-"));
  const emptyHome = mkdtempSync(join(tmpdir(), "ts-subset-home-"));
  writeFileSync(join(repoRoot, ".nvmrc"), "99.99.99\n");
  assert.equal(resolvePinnedNode(repoRoot, emptyHome, "", process.execPath, "v26.0.0"), null);
});

test("resolvePinnedNode: ambient binary accepted only when its version IS the pin", () => {
  const repoRoot = mkdtempSync(join(tmpdir(), "ts-subset-pin-"));
  const emptyHome = mkdtempSync(join(tmpdir(), "ts-subset-home-"));
  const pinned = process.version.replace(/^v/, "");
  writeFileSync(join(repoRoot, ".nvmrc"), pinned + "\n");
  const resolved = resolvePinnedNode(repoRoot, emptyHome, "");
  assert.equal(resolved?.source, "execPath");
  assert.equal(resolved?.version, pinned);
});

test("runProgram: spawn error and timeout surface as failures, not hangs or passes", () => {
  const dir = mkdtempSync(join(tmpdir(), "ts-subset-run-"));
  const main = join(dir, "main.ts");
  writeFileSync(main, "console.log(1);\n");
  const missing = runProgram(join(dir, "no-such-node"), main);
  assert.notEqual(missing.status, 0);
  assert.notEqual(missing.stderr.trim(), "");
  writeFileSync(main, "setTimeout(() => {}, 5000);\n");
  const timedOut = runProgram(process.execPath, main, 100);
  assert.equal(timedOut.status, 1);
  assert.match(timedOut.stderr, /ETIMEDOUT|timed out/i);
});

test("missing main.ts fails the corpus check", () => {
  const result = checkFixture(basePrograms(), {}, { omitMainFor: "01-fixture" });
  assert.ok(result.failures.some((f) => f.includes("missing main.ts")));
});

test("Provenance header without doc-table URL+licence fails the cross-check", () => {
  const programs = basePrograms();
  programs[0] = { ...programs[0], provenanceCell: "own — fixture" };
  const result = checkFixture(programs);
  assert.ok(result.failures.some((f) => f.includes("not cross-checked in doc table")));
});

test("doc stating a different subject for the f64 rule fails (subject is pinned)", () => {
  const result = checkFixture(basePrograms(), {}, { numberSubject: "`int`" });
  assert.ok(result.failures.some((f) => f.includes("number rule (`number` maps to `f64`)")));
});

test("checkCorpus with an unrunnable configured Node fails closed", () => {
  const { corpusDir, docPath } = writeCorpus(basePrograms());
  const result = checkCorpus({ corpusDir, docPath, nodePath: join(corpusDir, "no-node") });
  assert.ok(result.failures.some((f) => f.includes("not runnable")));
  assert.equal(result.nodeVersion, null);
});

test("CLI on a missing corpus dir exits 3 (fail closed)", () => {
  const script = join(process.cwd(), "scripts", "check-ts-subset-corpus.ts");
  const run = spawnSync(process.execPath, [script, join(tmpdir(), "no-such-corpus-dir")], {
    encoding: "utf8",
  });
  assert.equal(run.status, 3);
});
