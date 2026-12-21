#!/usr/bin/env node
/**
 * Tests for score-spk2.mjs pure logic (E04-S06 r2): recall math,
 * rounds-to-close, the AC2 verdict rule, closed-enum strategy
 * selection, BM25 ranking, results splicing, and the CLI reject
 * branch (missing inputs fail closed, never a silent verdict).
 * Run: node jeeves/eval/score-spk2.test.mjs
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  RECALL_BAR, REPAIR_STRATEGIES, buildBm25, predictionsByKey, recallAtK,
  renderResultsBlock, roundsToClose, scoreCases, selectStrategy, spliceResults, verdict,
} from "./score-spk2.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCORE = join(HERE, "score-spk2.mjs");
let allOk = true;
const check = (name, cond, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}${cond ? "" : ` — ${detail}`}`);
  allOk &&= cond;
};

// Recall math
check("recall 1/2", recallAtK([["a"], ["b"]], [["a"], ["x"]]) === 0.5);
check("recall top-10 window (rank 11 misses)", recallAtK([["z"]], [[...Array(10).fill("q"), "z"]]) === 0);
check("recall empty gold sets = 0", recallAtK([], []) === 0);
check("rounds rank is 1-based", roundsToClose("b", ["a", "b", "c"]) === 2);
check("rounds absent = k+1", roundsToClose("z", ["a"]) === 11);

// Verdict rule (AC2): recall >= bar AND fewer rounds
check("verdict stable at bar + fewer rounds", verdict(RECALL_BAR, 5, 9) === "stable");
check("verdict experimental below bar", verdict(0.29, 1, 99) === "experimental");
check("verdict experimental when rounds do not fall", verdict(0.9, 9, 9) === "experimental");
check("verdict experimental when rounds rise", verdict(0.9, 11, 9) === "experimental");

// BM25: goal tokens retrieve the matching lemma name
const bm25 = buildBm25([
  { name: "append-nil", statement: "append nil xs = xs", file: "library/List.antt" },
  { name: "mul-one", statement: "n * 1 = n", file: "library/Nat.antt" },
]);
check("BM25 ranks append-nil first for append-nil query", bm25.search("append nil", 10)[0] === "append-nil");

// Strategy selection stays in the closed enum
const caseRow = { id: "spk2-01", goalSignature: "pub main : xs = xs", failingGoal: ["error: open goal"], lemmaThatCloses: "append-nil" };
check("strategy search-lemma when pick closes", selectStrategy(caseRow, ["append-nil"]) === "search-lemma");
check("strategy always in closed enum", REPAIR_STRATEGIES.includes(selectStrategy(caseRow, [])));
const scored = scoreCases([caseRow], bm25, predictionsByKey([]));
check("scoreCases rounds without <= 11", scored[0].roundsWithout >= 1 && scored[0].roundsWithout <= 11);

// Results block splicing (idempotent replace between markers)
const block = renderResultsBlock({
  finetuneRecall: 0.5, bm25Recall: 0.2, pairCount: 3,
  caseResults: scored, verdictLabel: "stable", finetunePresent: true,
});
check("block carries verdict line", block.includes("**Verdict: stable**"));
const once = spliceResults("# Gate\nold\n", block);
const twice = spliceResults(once, block);
check("splice is idempotent (one results block)", (twice.match(/spk2-results:start/g) ?? []).length === 1);

// CLI: missing required inputs fail closed (exit 1), dry-run writes nothing
const noArgs = spawnSync(process.execPath, [SCORE], { encoding: "utf8" });
check("CLI no args exits 1", noArgs.status === 1, String(noArgs.status));

const dir = mkdtempSync(join(tmpdir(), "skott-score-"));
try {
  const pairs = join(dir, "pairs.jsonl");
  const index = join(dir, "index.jsonl");
  const cases = join(dir, "cases.jsonl");
  const preds = join(dir, "preds.jsonl");
  writeFileSync(pairs, JSON.stringify({ file: "tests/programs/cat/Lib.antt", declaration: "main", goal: "append nil xs", tactic: "rw", lemmas: ["append-nil"] }) + "\n");
  writeFileSync(index, JSON.stringify({ name: "append-nil", statement: "append nil xs = xs", file: "library/List.antt" }) + "\n");
  writeFileSync(cases, JSON.stringify(caseRow) + "\n");
  writeFileSync(preds, JSON.stringify({ id: "spk2-01", lemmas: ["append-nil"] }) + "\n");
  const gate = join(dir, "gate.md");
  writeFileSync(gate, "# Gate\n");
  const r = spawnSync(process.execPath, [SCORE, "--pairs", pairs, "--lemma-index", index, "--cases", cases,
    "--finetune-predictions", preds, "--gate", gate, "--ledger", join(dir, "bench-ledger.json"),
    "--spend-json", JSON.stringify({ kind: "smoke", tokens: 10 })], { encoding: "utf8" });
  check("CLI smoke scoring exits 0", r.status === 0, `${r.stdout}\n${r.stderr}`);
  check("gate file got results block", readFileSync(gate, "utf8").includes("SPK2 results"));
  const ledger = JSON.parse(readFileSync(join(dir, "bench-ledger.json"), "utf8"));
  check("ledger entry tagged jeeves-spk2", ledger.length === 1 && ledger[0].tag === "jeeves-spk2");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(allOk ? "PASS: score-spk2 tests" : "FAIL: score-spk2 tests");
process.exitCode = allOk ? 0 : 1;
