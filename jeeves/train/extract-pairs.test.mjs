#!/usr/bin/env node
/**
 * Tests for extract-pairs.mjs (E04-S06 AC0). Fixture trees in a temp
 * dir; asserts the pair filter (universe membership, fact/ruleset
 * exclusion), the third_party/Mathlib exclusions, and fail-closed
 * behaviour on a missing root.
 *
 * Run: node jeeves/train/extract-pairs.test.mjs
 * Exit 0 = all cases pass.
 */
import { spawnSync } from "node:child_process";
import { cmpStr, licensesCsv, sortPairs } from "./extract-pairs.mjs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXTRACTOR = join(HERE, "extract-pairs.mjs");

let allOk = true;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}${cond ? "" : ` — ${detail}`}`);
  allOk &&= cond;
}

function run(root) {
  const r = spawnSync(process.execPath, [EXTRACTOR, "--root", root], { encoding: "utf8" });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const dir = mkdtempSync(join(tmpdir(), "skott-extract-"));
try {
  const proof = join(dir, "library", "demo", "proofs", "Lib.antt");
  mkdirSync(dirname(proof), { recursive: true });
  writeFileSync(
    proof,
    [
      "-- Copyright 2026 Anthropic PBC",
      "-- SPDX-License-Identifier: Apache-2.0",
      "from std.List use append-nil, append_assoc",
      "pub ruleset usual = (append-nil)",
      "pub my-lemma : (xs : List Nat) -> xs = xs",
      "my-lemma xs = grind (append-nil, known.fact, usual, not-a-lemma)",
      "pub other : Nat = 1",
      "",
    ].join("\n"),
  );
  const vendored = join(dir, "library", "demo", "third_party", "x", "V.antt");
  mkdirSync(dirname(vendored), { recursive: true });
  writeFileSync(vendored, "pub v : Nat = 1\nv = grind (append-nil)\n");
  const mathlibFile = join(dir, "library", "demo", "proofs", "M.antt");
  writeFileSync(mathlibFile, "from Mathlib.Foo use bar\npub m : Nat = 1\nm = grind (bar)\n");
  const topFile = join(dir, "library", "demo", "proofs", "Top.antt");
  writeFileSync(topFile, "-- SPDX-License-Identifier: Apache-2.0\ngrind (append-nil)\n");

  const r = run(dir);
  check("fixture run exits 0", r.status === 0, r.err);
  const inv = JSON.parse(r.out);
  check("third_party file excluded", inv.excluded.thirdParty === 1, JSON.stringify(inv.excluded));
  check("Mathlib-importing file excluded", inv.excluded.mathlib === 1, JSON.stringify(inv.excluded));
  check("two licence-clean files (incl. top-level tactic)", inv.filesLicenceClean === 2, String(inv.filesLicenceClean));
  check("one invocation pair (null-goal pair dropped)", inv.pairsInvocationLevel === 1, String(inv.pairsInvocationLevel));
  check("null-goal pair counted separately", inv.pairsDroppedNullGoal === 1, String(inv.pairsDroppedNullGoal));
  check("declaration pair counted", inv.pairsDeclarationLevel === 1, String(inv.pairsDeclarationLevel));

  const missing = run(join(dir, "does-not-exist"));
  check("missing root fails closed (exit 2)", missing.status === 2, String(missing.status));

  // Round-2 determinism branches: pair order and LICENSES.csv bytes
  // must not depend on input order (manifest sha256 reproduces).
  const p1 = { file: "b/B.antt", declaration: "d", goal: "g", tactic: "rw", lemmas: ["x"] };
  const p2 = { file: "a/A.antt", declaration: "d", goal: "g", tactic: "rw", lemmas: ["x"] };
  check("sortPairs orders by file regardless of input order", JSON.stringify(sortPairs([p1, p2])) === JSON.stringify(sortPairs([p2, p1])) && sortPairs([p1, p2])[0].file === "a/A.antt");
  check("cmpStr is codepoint, not locale", cmpStr("Z", "a") === -1 && cmpStr("a", "Z") === 1);
  const rows = [
    { path: "b/B.antt", licence: "MIT", sha256: "b".repeat(64) },
    { path: "a/A.antt", licence: "Apache-2.0", sha256: "a".repeat(64) },
  ];
  check("licensesCsv sorted + stable", licensesCsv(rows) === licensesCsv([...rows].reverse()) && licensesCsv(rows).startsWith("path,licence,sha256\na/A.antt,"));
  const r2run = run(dir);
  check("second fixture run byte-identical stdout", r2run.status === 0 && r2run.out === r.out);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(allOk ? "PASS: extract-pairs tests" : "FAIL: extract-pairs tests");
process.exitCode = allOk ? 0 : 1;
