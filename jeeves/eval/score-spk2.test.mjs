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
  MIN_CASES_FOR_VERDICT, RECALL_BAR, REPAIR_STRATEGIES, buildBm25, filterToIndex,
  heldOutCrate, heldOutViolations, predictionsByKey, recallAtK,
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
check("verdict refuses stable below 20 cases", verdict(0.9, 1, 99, MIN_CASES_FOR_VERDICT - 1) === "experimental");
check("verdict stable allowed at exactly 20 cases", verdict(0.9, 1, 99, MIN_CASES_FOR_VERDICT) === "stable");

// Manifest binding + candidate-set filtering
check("heldOutCrate tests/programs", heldOutCrate("tests/programs/cat/Lib.antt") === "tests/programs/cat");
check("heldOutViolations flags train-pool pair", heldOutViolations([{ file: "library/foo/Lib.antt" }], ["tests/programs/cat"]).length === 1);
check("heldOutViolations passes manifest held-out pair", heldOutViolations([{ file: "tests/programs/cat/Lib.antt" }], ["tests/programs/cat"]).length === 0);
check("filterToIndex drops non-index picks", JSON.stringify(filterToIndex(["ghost", "append-nil"], new Set(["append-nil"]))) === JSON.stringify(["append-nil"]));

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
const filteredScored = scoreCases([caseRow], bm25, predictionsByKey([{ id: "spk2-01", lemmas: ["append-nil", "ghost"] }], new Set(["ghost"])), new Set(["ghost"]));
check("scoreCases filters finetune picks to index names", filteredScored[0].roundsWith === 11 && !filteredScored[0].finetuneTop10.includes("append-nil"), JSON.stringify(filteredScored[0]));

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
  const manifestPath = join(dir, "pairs.manifest.json");
  writeFileSync(manifestPath, JSON.stringify({ heldOutCrates: ["tests/programs/cat"] }) + "\n");
  const gate = join(dir, "gate.md");
  writeFileSync(gate, "# Gate\n");
  const baseArgs = ["--pairs", pairs, "--lemma-index", index, "--cases", cases,
    "--finetune-predictions", preds, "--gate", gate, "--ledger", join(dir, "bench-ledger.json")];
  const noManifest = spawnSync(process.execPath, [SCORE, ...baseArgs], { encoding: "utf8" });
  check("CLI without --manifest exits 1", noManifest.status === 1, String(noManifest.status));
  const trainPoolPairs = join(dir, "trainpool.jsonl");
  writeFileSync(trainPoolPairs, JSON.stringify({ file: "library/foo/Lib.antt", goal: "append nil", tactic: "rw", lemmas: ["append-nil"] }) + "\n");
  const trainPool = spawnSync(process.execPath, [SCORE, "--pairs", trainPoolPairs, "--manifest", manifestPath, "--lemma-index", index, "--cases", cases, "--dry-run"], { encoding: "utf8" });
  check("CLI rejects train-pool pair vs manifest", trainPool.status === 1 && /held-out/.test(trainPool.stderr), `${trainPool.status} ${trainPool.stderr}`);
  const limited = spawnSync(process.execPath, [SCORE, "--pairs", pairs, "--manifest", manifestPath, "--lemma-index", index, "--cases", cases, "--finetune-predictions", preds, "--limit-cases", "1", "--dry-run"], { encoding: "utf8" });
  check("CLI --limit-cases run reports smoke/no-verdict", limited.status === 0 && /smoke\/no-verdict/.test(limited.stdout), `${limited.stdout} ${limited.stderr}`);
  const r = spawnSync(process.execPath, [SCORE, ...baseArgs, "--manifest", manifestPath,
    "--spend-json", JSON.stringify({ kind: "smoke", tokens: 10, tag: "evil", date: "1970-01-01" })], { encoding: "utf8" });
  check("CLI smoke scoring exits 0", r.status === 0, `${r.stdout}\n${r.stderr}`);
  check("gate file got results block", readFileSync(gate, "utf8").includes("SPK2 results"));
  check("gate block defines top-10 recall", readFileSync(gate, "utf8").includes("any-gold-per-pair"));
  check("gate verdict is smoke/no-verdict (<20 cases)", /smoke\/no-verdict/.test(readFileSync(gate, "utf8")));
  const ledger = JSON.parse(readFileSync(join(dir, "bench-ledger.json"), "utf8"));
  check("ledger entry tagged jeeves-spk2", ledger.length === 1 && ledger[0].tag === "jeeves-spk2", JSON.stringify(ledger));
  check("ledger tag/date cannot be overridden by spend spread", ledger[0].tag === "jeeves-spk2" && ledger[0].date !== "1970-01-01", JSON.stringify(ledger[0]));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(allOk ? "PASS: score-spk2 tests" : "FAIL: score-spk2 tests");
process.exitCode = allOk ? 0 : 1;
