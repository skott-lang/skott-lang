#!/usr/bin/env node
/**
 * Tests for check-spk2-cases.mjs (E04-S06 AC3a). Each case writes a
 * temp jsonl, runs the real checker as a subprocess, asserts exit
 * code — including reject branches (too few cases, missing goal,
 * non-held-out crate, duplicate id) that must FAIL.
 *
 * Run: node jeeves/eval/check-spk2-cases.test.mjs
 * Exit 0 = all cases pass.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHECKER = join(HERE, "check-spk2-cases.mjs");

function makeCases(n, mutate) {
  const rows = [];
  for (let i = 1; i <= n; i++) {
    rows.push({
      id: `spk2-${String(i).padStart(2, "0")}`,
      crate: `tests/programs/crate-${(i % 12) + 1}`,
      file: `tests/programs/crate-${(i % 12) + 1}/proofs/Lib.antt`,
      declaration: `decl-${i}`,
      tactic: "grind",
      lemmaThatCloses: "append-nil",
      goalSignature: "pub decl : goal",
      failingGoal: ["error: grind found no proof"],
      target: `//tests/programs/crate-${(i % 12) + 1}:crate.dev`,
    });
  }
  if (mutate) mutate(rows);
  return rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
}

let allOk = true;
function runCase(name, setup, expectExit) {
  const dir = mkdtempSync(join(tmpdir(), "skott-spk2-"));
  try {
    const path = join(dir, "cases.jsonl");
    if (setup) writeFileSync(path, setup);
    const r = spawnSync(process.execPath, [CHECKER, path], { encoding: "utf8" });
    const ok = r.status === expectExit;
    console.log(`${ok ? "PASS" : "FAIL"}: ${name} (exit ${r.status}, expected ${expectExit})`);
    if (!ok) console.log(r.stdout, r.stderr);
    allOk &&= ok;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

runCase("20 valid cases pass", makeCases(20), 0);
runCase("19 cases fail (below minimum)", makeCases(19), 1);
runCase("missing failing goal fails", makeCases(20, (rs) => { rs[0].failingGoal = []; }), 1);
runCase("non-held-out crate fails", makeCases(20, (rs) => { rs[0].crate = "library/core"; }), 1);
runCase("duplicate id fails", makeCases(20, (rs) => { rs[1].id = rs[0].id; }), 1);
runCase("missing lemmaThatCloses fails", makeCases(20, (rs) => { rs[2].lemmaThatCloses = ""; }), 1);
runCase("unreadable file fails closed", null, 1);
runCase("invalid JSON line fails", makeCases(20) + "not json\n", 1);
runCase("malformed id fails", makeCases(20, (rs) => { rs[0].id = "case-01"; }), 1);
runCase("non-.dev target fails", makeCases(20, (rs) => { rs[0].target = rs[0].target.replace(".dev", ""); }), 1);
runCase("non-.antt file fails", makeCases(20, (rs) => { rs[0].file = rs[0].file.replace(".antt", ".txt"); }), 1);
runCase("empty-string goal fails", makeCases(20, (rs) => { rs[0].failingGoal = [""]; }), 1);
runCase("fewer than 10 crates fails", makeCases(20, (rs) => { for (const r of rs) r.crate = "tests/programs/crate-1"; }), 1);

console.log(allOk ? "PASS: check-spk2-cases tests" : "FAIL: check-spk2-cases tests");
process.exitCode = allOk ? 0 : 1;
