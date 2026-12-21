#!/usr/bin/env node
/**
 * SPK2 scorer (E04-S06 AC1/AC2/AC3/AC3b).
 *
 * Measures, on held-out crates only:
 *   1. top-10 lemma recall of the fine-tune (predictions from
 *      predict-spk2.py) AND of the BM25 baseline over the E03 lemma
 *      index (lemma-index.jsonl: {name, statement, file} from the
 *      extractor; BM25 constants/tokenizer mirror
 *      packages/compiler-adapter/src/antt-index.ts).
 *   2. Repair rounds on the 21 AC3a cases: the rank (1-based) at
 *      which the closing lemma appears in each ranking is its
 *      round count (each tried lemma = one round); absent from
 *      the top-10 counts as 11 rounds (10 tried + not closed).
 *      "Without Jeeves" arm = BM25-only (v1 skott_lookup_lemma);
 *      "with" arm = fine-tune ranking.
 *   3. triage_repair strategy per case from the closed Decision
 *      enum (packages/protocol REPAIR_STRATEGIES, mirrored here).
 * Verdict (AC2): `stable` iff fine-tune top-10 recall >= 0.30 AND
 * with-rounds < without-rounds; otherwise `experimental`.
 *
 * Writes the results block into docs/gates/M3-spk2.md between the
 * spk2-results markers (appended when absent) and, when any
 * big-model spend is recorded (--spend-json), appends a
 * bench-ledger.json entry tagged `jeeves-spk2` (AC3b).
 *
 * Usage:
 *   node jeeves/eval/score-spk2.mjs \
 *     --pairs <heldout-pairs.jsonl> --manifest <pairs.manifest.json> \
 *     --lemma-index <lemma-index.jsonl> \
 *     --cases jeeves/eval/spk2-cases.jsonl \
 *     [--finetune-predictions <predictions.jsonl>] \
 *     [--limit-cases N] [--gate docs/gates/M3-spk2.md] \
 *     [--ledger bench-ledger.json] [--spend-json '<json>'] \
 *     [--dry-run]
 * --manifest is required: every scored pair must belong to a
 * held-out crate of the manifest (exit 1 otherwise), fine-tune
 * picks are filtered to the lemma-index names (the same candidate
 * set BM25 gets), and a `stable` verdict is refused when fewer
 * than 20 cases were scored (--limit-cases runs report
 * `smoke/no-verdict` only).
 * Exit 0 when scoring ran; 1 on IO/usage failure (fail closed —
 * a missing input is never a silent experimental verdict).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPAIR_STRATEGIES = [
  "retry-same", "fix-syntax", "fix-type-error", "add-proof-step", "search-lemma", "simplify-goal",
];
export const RECALL_BAR = 0.3;
export const TOP_K = 10;
export const RESULTS_START = "<!-- spk2-results:start -->";
export const RESULTS_END = "<!-- spk2-results:end -->";

function fail1(message) {
  console.error(`[score-spk2] ${message}`);
  process.exit(1);
}
function resolve(p) {
  return isAbsolute(p) ? p : join(process.cwd(), p);
}
function readJsonl(path, label) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    console.error(`[score-spk2] cannot read ${label} ${path}`, error);
    fail1(`unreadable ${label}`);
  }
  const rows = [];
  for (const [i, line] of text.split("\n").entries()) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch (error) {
      console.error(`[score-spk2] ${label} line ${i + 1} invalid JSON`, error);
      fail1(`${label} invalid JSON`);
    }
  }
  return rows;
}

/* --- BM25 (mirrors packages/compiler-adapter/src/antt-index.ts) --- */
const BM25_K1 = 1.2;
const BM25_B = 0.75;
const NAME_TOKEN_BOOST = 3;

function stemToken(token) {
  let t = token;
  if (t.length <= 3) return t;
  const undouble = (s) =>
    s.length >= 2 && s[s.length - 1] === s[s.length - 2] && !"aeiou".includes(s[s.length - 1] ?? "")
      ? s.slice(0, -1)
      : s;
  if (t.endsWith("ational")) t = `${t.slice(0, -7)}ate`;
  else if (t.endsWith("ition")) t = t.slice(0, -5);
  else if (t.endsWith("ative")) t = t.slice(0, -5);
  else if (t.length > 5 && t.endsWith("ing")) t = undouble(t.slice(0, -3));
  else if (t.length > 5 && t.endsWith("ed")) t = undouble(t.slice(0, -2));
  else if (t.length > 4 && t.endsWith("es")) t = t.slice(0, -2);
  else if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss")) t = t.slice(0, -1);
  if (t.length > 4 && t.endsWith("e")) t = t.slice(0, -1);
  return t;
}

export function tokenize(text) {
  const spaced = String(text ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  return spaced.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t !== "").map(stemToken);
}

export function buildBm25(records) {
  const docs = records.map((r) => {
    const nameTokens = tokenize(r.name);
    const boosted = [];
    for (let k = 0; k < NAME_TOKEN_BOOST; k++) boosted.push(...nameTokens);
    return [...boosted, ...tokenize(r.statement), ...tokenize(r.file ?? "")];
  });
  const docLen = docs.map((t) => t.length);
  const avgLen = docs.length === 0 ? 0 : docLen.reduce((a, b) => a + b, 0) / docs.length;
  const df = new Map();
  for (const tokens of docs) for (const term of new Set(tokens)) df.set(term, (df.get(term) ?? 0) + 1);
  const n = records.length;
  const idf = new Map();
  for (const [term, freq] of df) idf.set(term, Math.log(1 + (n - freq + 0.5) / (freq + 0.5)));
  return {
    search(query, limit) {
      const q = [...new Set(tokenize(query))];
      if (q.length === 0 || records.length === 0) return [];
      const scores = new Map();
      for (let d = 0; d < docs.length; d++) {
        const tokens = docs[d];
        const len = docLen[d];
        let score = 0;
        for (const term of q) {
          const w = idf.get(term);
          if (w === undefined) continue;
          const tf = tokens.filter((t) => t === term).length;
          if (tf === 0) continue;
          const denom = tf + BM25_K1 * (1 - BM25_B + (BM25_B * len) / Math.max(1, avgLen));
          score += w * ((tf * (BM25_K1 + 1)) / denom);
        }
        if (score > 0) scores.set(d, score);
      }
      return [...scores.entries()]
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .slice(0, limit)
        .map(([d]) => records[d].name);
    },
  };
}

/* --- recall / rounds / verdict (pure, unit-tested) --- */

/** Fraction of pairs whose gold lemma set intersects the top-k picks. */
export function recallAtK(goldSets, pickLists, k = TOP_K) {
  if (goldSets.length === 0) return 0;
  let hits = 0;
  for (let i = 0; i < goldSets.length; i++) {
    const picks = new Set((pickLists[i] ?? []).slice(0, k));
    if (goldSets[i].some((g) => picks.has(g))) hits++;
  }
  return hits / goldSets.length;
}

/** Rounds to close: 1-based rank of the closing lemma, else k+1. */
export function roundsToClose(closingLemma, pickList, k = TOP_K) {
  const rank = (pickList ?? []).slice(0, k).indexOf(closingLemma);
  return rank >= 0 ? rank + 1 : k + 1;
}

export const MIN_CASES_FOR_VERDICT = 20;

/** AC2 verdict rule; `stable` additionally requires >=20 scored cases. */
export function verdict(recall, roundsWith, roundsWithout, caseCount = MIN_CASES_FOR_VERDICT) {
  if (caseCount < MIN_CASES_FOR_VERDICT) return "experimental";
  return recall >= RECALL_BAR && roundsWith < roundsWithout ? "stable" : "experimental";
}

/** Held-out crate of a tree-relative file path, or null (tests/programs/<crate>, examples/<crate>). */
export function heldOutCrate(file) {
  const seg = String(file ?? "").split("/");
  if (seg[0] === "tests" && seg[1] === "programs" && seg[2]) return seg.slice(0, 3).join("/");
  if (seg[0] === "examples" && seg[1]) return seg.slice(0, 2).join("/");
  return null;
}

/** Failures for pairs not bound to a manifest held-out crate (empty = bound). */
export function heldOutViolations(pairs, heldOutCrates) {
  const held = new Set(heldOutCrates ?? []);
  const failures = [];
  for (const p of pairs) {
    const crate = heldOutCrate(p.file);
    if (crate === null || !held.has(crate)) failures.push(`pair ${p.file ?? "(no file)"} is not in a manifest held-out crate`);
  }
  return failures;
}

/** Filter picks to the lemma-index name set (same candidate set BM25 uses). */
export function filterToIndex(picks, indexNames) {
  if (!indexNames) return [...(picks ?? [])];
  return (picks ?? []).filter((n) => indexNames.has(n));
}

/** triage_repair: closed-enum strategy for one case (AC3). */
export function selectStrategy(caseRow, pickList) {
  const text = `${caseRow.goalSignature ?? ""} ${(caseRow.failingGoal ?? []).join(" ")}`.toLowerCase();
  let strategy;
  if (/syntax|parse|unexpected token|expected/.test(text) && !pickList.includes(caseRow.lemmaThatCloses)) {
    strategy = "fix-syntax";
  } else if (pickList.includes(caseRow.lemmaThatCloses)) {
    strategy = "search-lemma";
  } else if (/type|homogeneous|mismatch/.test(text)) {
    strategy = "fix-type-error";
  } else {
    strategy = "add-proof-step";
  }
  if (!REPAIR_STRATEGIES.includes(strategy)) throw new Error(`strategy ${strategy} outside closed enum`);
  return strategy;
}

export function scoreCases(cases, bm25, finetuneByKey, indexNames = null) {
  return cases.map((c) => {
    const query = c.goalSignature ?? (c.failingGoal ?? []).join(" ");
    const bm25Picks = bm25 ? bm25.search(query, TOP_K) : [];
    const ftPicks = filterToIndex(finetuneByKey.get(caseKey(c)) ?? [], indexNames);
    return {
      id: c.id,
      lemmaThatCloses: c.lemmaThatCloses,
      bm25Top10: bm25Picks,
      finetuneTop10: ftPicks,
      roundsWithout: roundsToClose(c.lemmaThatCloses, bm25Picks),
      roundsWith: roundsToClose(c.lemmaThatCloses, ftPicks),
      strategy: selectStrategy(c, ftPicks),
    };
  });
}

export function caseKey(row) {
  return row.id ?? `${row.file ?? ""}::${row.declaration ?? ""}::${row.goal ?? row.goalSignature ?? ""}`;
}

export function predictionsByKey(predictions, indexNames = null) {
  const map = new Map();
  for (const p of predictions) map.set(caseKey(p), filterToIndex(p.lemmas ?? [], indexNames));
  return map;
}

export function renderResultsBlock({ finetuneRecall, bm25Recall, pairCount, caseResults, verdictLabel, finetunePresent }) {
  const roundsWith = caseResults.reduce((s, c) => s + c.roundsWith, 0);
  const roundsWithout = caseResults.reduce((s, c) => s + c.roundsWithout, 0);
  const lines = [
    RESULTS_START,
    "",
    "## SPK2 results (AC1/AC2/AC3)",
    "",
    `Held-out pairs scored: ${pairCount}. Top-10 recall = fraction of scored pairs with at least one gold lemma among the top 10 picks (any-gold-per-pair). Top-10 lemma recall:`,
    "",
    `Stable requires >= ${MIN_CASES_FOR_VERDICT} scored cases; fewer (e.g. --limit-cases smoke runs) report smoke/no-verdict only.`,
    "",
    "| Arm | Top-10 recall |",
    "| --- | --- |",
    `| fine-tune | ${finetunePresent ? finetuneRecall.toFixed(4) : "n/a (no predictions)"} |`,
    `| BM25 (E03 lemma index, no-Jeeves arm) | ${bm25Recall.toFixed(4)} |`,
    "",
    `Repair rounds on ${caseResults.length} AC3a cases: with Jeeves (fine-tune) = ${roundsWith}; without (BM25-only) = ${roundsWithout}.`,
    "",
    "Per-case triage_repair strategies (closed Decision enum):",
    "",
    "| Case | Closing lemma | Rounds with | Rounds without | Strategy |",
    "| --- | --- | --- | --- | --- |",
    ...caseResults.map((c) => `| ${c.id} | ${c.lemmaThatCloses} | ${c.roundsWith} | ${c.roundsWithout} | ${c.strategy} |`),
    "",
    `**Verdict: ${verdictLabel}** (stable iff fine-tune top-10 recall >= ${RECALL_BAR}, rounds-with < rounds-without, and >= ${MIN_CASES_FOR_VERDICT} cases scored; AC2/AC3).`,
    "",
    RESULTS_END,
  ];
  return lines.join("\n") + "\n";
}

export function spliceResults(gateText, block) {
  const start = gateText.indexOf(RESULTS_START);
  const end = gateText.indexOf(RESULTS_END);
  if (start >= 0 && end > start) {
    return gateText.slice(0, start) + block.replace(/\n$/, "") + "\n" + gateText.slice(end + RESULTS_END.length);
  }
  return gateText.replace(/\s*$/, "\n\n") + block;
}

export function parseArgs(argv) {
  const out = { pairs: null, manifest: null, lemmaIndex: null, cases: null, predictions: null, limitCases: 0, gate: null, ledger: null, spendJson: null, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--pairs") out.pairs = argv[++i] ?? null;
    else if (a === "--manifest") out.manifest = argv[++i] ?? null;
    else if (a === "--lemma-index") out.lemmaIndex = argv[++i] ?? null;
    else if (a === "--cases") out.cases = argv[++i] ?? null;
    else if (a === "--finetune-predictions") out.predictions = argv[++i] ?? null;
    else if (a === "--limit-cases") out.limitCases = Number(argv[++i]);
    else if (a === "--gate") out.gate = argv[++i] ?? null;
    else if (a === "--ledger") out.ledger = argv[++i] ?? null;
    else if (a === "--spend-json") out.spendJson = argv[++i] ?? null;
    else if (a === "--dry-run") out.dryRun = true;
    else fail1(`unknown argument ${JSON.stringify(a)}`);
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.pairs || !args.manifest || !args.lemmaIndex || !args.cases) fail1("--pairs, --manifest, --lemma-index and --cases are required");
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(resolve(args.manifest), "utf8"));
  } catch (error) {
    console.error(`[score-spk2] cannot read manifest ${args.manifest}`, error);
    fail1("manifest unreadable");
  }
  if (!Array.isArray(manifest.heldOutCrates) || manifest.heldOutCrates.length === 0) fail1("manifest heldOutCrates missing/empty — scorer cannot bind pairs to held-out crates");
  const pairs = readJsonl(resolve(args.pairs), "pairs");
  const bindingFailures = heldOutViolations(pairs, manifest.heldOutCrates);
  if (bindingFailures.length > 0) {
    for (const f of bindingFailures.slice(0, 5)) console.error(`[score-spk2] ${f}`);
    fail1(`scored pairs must all belong to manifest held-out crates (${bindingFailures.length} violations)`);
  }
  const index = readJsonl(resolve(args.lemmaIndex), "lemma index");
  let cases = readJsonl(resolve(args.cases), "cases");
  if (args.limitCases > 0) cases = cases.slice(0, args.limitCases);
  const predictions = args.predictions ? readJsonl(resolve(args.predictions), "predictions") : [];
  const finetunePresent = predictions.length > 0;
  const bm25 = buildBm25(index);
  const indexNames = new Set(index.map((r) => r.name));
  const ftByKey = predictionsByKey(predictions, indexNames);
  // Pair predictions join on the same caseKey shape predict-spk2.py emits.
  const goldSets = pairs.map((p) => p.lemmas ?? []);
  const bm25Picks = pairs.map((p) => bm25.search(p.goal ?? p.declaration ?? "", TOP_K));
  const ftPicks = pairs.map((p) => filterToIndex(ftByKey.get(caseKey(p)) ?? [], indexNames));
  const finetuneRecall = finetunePresent ? recallAtK(goldSets, ftPicks) : 0;
  const bm25Recall = recallAtK(goldSets, bm25Picks);
  const caseResults = scoreCases(cases, bm25, ftByKey, indexNames);
  const roundsWith = caseResults.reduce((s, c) => s + c.roundsWith, 0);
  const roundsWithout = caseResults.reduce((s, c) => s + c.roundsWithout, 0);
  const verdictLabel = cases.length < MIN_CASES_FOR_VERDICT ? "smoke/no-verdict" : finetunePresent ? verdict(finetuneRecall, roundsWith, roundsWithout, cases.length) : "experimental";
  console.log(`held-out pairs: ${pairs.length}; cases: ${cases.length}`);
  console.log(`fine-tune top-${TOP_K} recall: ${finetunePresent ? finetuneRecall.toFixed(4) : "n/a (no predictions)"}`);
  console.log(`BM25 top-${TOP_K} recall: ${bm25Recall.toFixed(4)}`);
  console.log(`repair rounds with=${roundsWith} without=${roundsWithout}`);
  console.log(`verdict: ${verdictLabel}`);

  if (args.dryRun) return;
  const block = renderResultsBlock({ finetuneRecall, bm25Recall, pairCount: pairs.length, caseResults, verdictLabel, finetunePresent });
  const gatePath = resolve(args.gate ?? join(HERE, "../../docs/gates/M3-spk2.md"));
  let gateText = "";
  try {
    gateText = readFileSync(gatePath, "utf8");
  } catch (error) {
    console.error(`[score-spk2] cannot read gate file ${gatePath}`, error);
    fail1("gate file unreadable");
  }
  writeFileSync(gatePath, spliceResults(gateText, block));
  console.log(`wrote results block to ${gatePath}`);

  if (args.spendJson) {
    let spend;
    try {
      spend = JSON.parse(args.spendJson);
    } catch (error) {
      console.error(`[score-spk2] --spend-json invalid`, error);
      fail1("spend JSON invalid");
    }
    const ledgerPath = resolve(args.ledger ?? join(process.cwd(), "bench-ledger.json"));
    let ledger = [];
    if (existsSync(ledgerPath)) {
      try {
        ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
        if (!Array.isArray(ledger)) throw new Error("not an array");
      } catch (error) {
        console.error(`[score-spk2] bench ledger ${ledgerPath} unreadable`, error);
        fail1("bench ledger unreadable");
      }
    }
    ledger.push({
      kind: spend.kind ?? "big-model-eval",
      ...spend,
      tag: "jeeves-spk2",
      date: new Date().toISOString().slice(0, 10),
      finetuneRecall: finetunePresent ? finetuneRecall : null,
      bm25Recall,
      roundsWith, roundsWithout, verdict: verdictLabel,
    });
    writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + "\n");
    console.log(`appended jeeves-spk2 entry to ${ledgerPath}`);
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) main();
