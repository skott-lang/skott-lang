// E02-S12: C1 acceptance pins that run in the ordinary package suite.
// AC4 (silent-green-tick guard): a fixture whose emitter drops a contract
// must make this suite fail naming SKOTT-T900 — deleting the preservation
// guard in the transpiler turns the dropped-contract case below green and
// this test red. AC2: README links docs/grammar-coverage.md and the table
// states the subset is frozen per benchmark release. AC3: docs/gates/M1.md
// records PASS/FAIL for SPK3b, SPK5 20/20, the SEA check and the four
// frozen snapshots.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ContractDroppedError,
  assertContractPreservation,
  countContracts,
  emit,
} from "../../transpiler/src/emitter.ts";
import { parseSource } from "../../transpiler/src/parser.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const CONTRACT_SRC = [
  "fn Add(a: i64, b: i64): i64",
  "  requires a >= 0;",
  "  ensures result == a + b;",
  "{ a + b }",
].join("\n");

test("E02-S12 AC4: emitter-dropped contract fails the suite naming SKOTT-T900", () => {
  const ast = parseSource(CONTRACT_SRC);
  assert.equal(countContracts(ast), 2);
  // Positive control: the intact emission preserves both contracts.
  const good = emit(ast, CONTRACT_SRC);
  assert.equal(good.contractLinks.length, 2);
  assertContractPreservation(ast, good.code, good.contractLinks);
  // The dropped-contract fixture: splice one contract out of the AST the
  // emitter sees, so its output has one link for two source contracts.
  const dropped = JSON.parse(JSON.stringify(ast)) as typeof ast;
  const fnDecl = dropped.items.find((it) => it.k === "fn")!;
  assert.equal(fnDecl.k, "fn");
  if (fnDecl.k === "fn") fnDecl.contracts.splice(0, 1);
  const mangled = emit(dropped, CONTRACT_SRC);
  assert.equal(mangled.contractLinks.length, 1);
  assert.throws(
    () => assertContractPreservation(ast, mangled.code, mangled.contractLinks),
    (err: unknown) =>
      err instanceof ContractDroppedError &&
      err.code === "SKOTT-T900" &&
      /SKOTT-T900/.test(err.message),
  );
});

test("E02-S12 AC2: README links grammar-coverage and the subset is frozen per benchmark release", () => {
  const readme = readFileSync(join(repoRoot, "README.md"), "utf8");
  assert.match(readme, /\(docs\/grammar-coverage\.md\)/);
  const coverage = readFileSync(join(repoRoot, "docs", "grammar-coverage.md"), "utf8");
  assert.match(coverage, /frozen per benchmark release/);
});

test("E02-S12 AC3: M1.md records PASS/FAIL for SPK3b, SPK5 20/20, SEA and the four snapshots", () => {
  const m1Path = join(repoRoot, "docs", "gates", "M1.md");
  assert.ok(existsSync(m1Path), "docs/gates/M1.md must exist");
  const m1 = readFileSync(m1Path, "utf8");
  for (const row of [/SPK3b[^\n]*(PASS|FAIL)/, /SPK5[^\n]*20\/20/, /SEA[^\n]*(PASS|FAIL)/]) {
    assert.match(m1, row);
  }
  for (const schema of ["Diagnostic", "SourceMapV1", "SkottToml", "CliEvent"]) {
    assert.match(m1, new RegExp(`${schema}[^\\n]*(PASS|FAIL)`));
  }
});
