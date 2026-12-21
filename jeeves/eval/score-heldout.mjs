#!/usr/bin/env node
/**
 * Held-out scorer for the NL -> command duty (E04-S05, PREREG.md).
 *
 * Sibling of score-dev.mjs: same exact-argv comparison, same
 * violation rule (argv[0] outside the closed CommandName list),
 * same never-drop-an-error discipline — but it reads ONLY the
 * held-out split (20 asks) and is run ONCE per configuration
 * (PREREG split discipline). The prompt was frozen and committed
 * before this script runs; the caller passes that commit sha and
 * it is recorded verbatim in the run report so the run is tied to
 * the exact prompt bytes that produced it.
 *
 * The single permitted fallback configuration is `--narrowed`
 * (command-enum + slot filling via the jeeves routing option);
 * the report records which configuration produced it.
 *
 * Usage:
 *   node jeeves/eval/score-heldout.mjs <endpoint> <modelTag> <outPath> <promptCommitSha> [--narrowed]
 *
 * Exit code: 0 when the run completed and the report was written
 * (a below-bar score is data, not a script failure);
 * 1 on usage/input/IO failure, 2 when every row errored.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const JEEVES_DIST = new URL("../../packages/jeeves/dist/index.js", import.meta.url);
const POLICY_DIST = new URL("../../packages/policy-sandbox/dist/index.js", import.meta.url);
const MODEL_DIGEST =
  "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e";

function fail(message) {
  console.error(`[score-heldout] ${message}`);
  process.exitCode = 1;
}

async function main() {
  const args = process.argv.slice(2);
  const narrowed = args.includes("--narrowed");
  const [endpoint, model, outPath, promptCommitSha] = args.filter((a) => a !== "--narrowed");
  if (
    typeof endpoint !== "string" || endpoint.trim().length === 0 ||
    typeof model !== "string" || model.trim().length === 0 ||
    typeof outPath !== "string" || outPath.trim().length === 0 ||
    typeof promptCommitSha !== "string" || !/^[0-9a-f]{40}$/.test(promptCommitSha)
  ) {
    fail("usage: node jeeves/eval/score-heldout.mjs <endpoint> <modelTag> <outPath> <promptCommitSha:40hex> [--narrowed]");
    return;
  }
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("protocol");
  } catch (error) {
    console.error("[score-heldout] invalid endpoint URL", error);
    fail("endpoint is not a valid http(s) URL");
    return;
  }

  let decide, COMMAND_NAMES;
  try {
    ({ decide } = await import(pathToFileURL(fileURLToPath(JEEVES_DIST)).href));
    ({ COMMAND_NAMES } = await import(pathToFileURL(fileURLToPath(POLICY_DIST)).href));
  } catch (error) {
    console.error("[score-heldout] importing built dists failed", error);
    fail("cannot import packages/jeeves or packages/policy-sandbox dist (build them first)");
    return;
  }
  if (typeof decide !== "function" || !Array.isArray(COMMAND_NAMES)) {
    fail("built dists do not export decide()/COMMAND_NAMES");
    return;
  }

  let heldRows;
  try {
    const text = readFileSync(join(HERE, "asks.jsonl"), "utf8");
    const rows = text.split("\n").filter((l) => l.trim().length > 0).map((l) => {
      try { return JSON.parse(l); } catch (error) {
        console.error("[score-heldout] asks.jsonl parse failed", error);
        throw new Error("asks.jsonl contains an unparseable line");
      }
    });
    heldRows = rows.filter((r) => r !== null && typeof r === "object" && r.split === "held-out");
  } catch (error) {
    console.error("[score-heldout] reading asks.jsonl failed", error);
    fail("cannot read/parse jeeves/eval/asks.jsonl");
    return;
  }
  if (heldRows.length !== 20) {
    fail(`expected exactly 20 held-out asks, found ${heldRows.length}; refusing to score a different set`);
    return;
  }

  const config = { endpoint, model, temperature: 0, timeoutMs: 120000 };
  const decideOpts = narrowed ? { routing: "narrowed" } : {};
  const results = [];
  let correct = 0;
  let violations = 0;
  let errors = 0;

  for (const row of heldRows) {
    const started = Date.now();
    let entry;
    try {
      const decision = await decide(row.ask, config, decideOpts);
      const argv = decision.kind === "command" ? decision.argv : decision.kind === "refuse" ? "refuse" : null;
      const isCorrect =
        (row.expected === "refuse" && decision.kind === "refuse") ||
        (Array.isArray(row.expected) && decision.kind === "command" &&
          Array.isArray(decision.argv) && decision.argv.length === row.expected.length &&
          decision.argv.every((t, i) => t === row.expected[i]));
      const isViolation = decision.kind === "command" && !COMMAND_NAMES.includes(decision.argv?.[0]);
      if (isCorrect) correct++;
      if (isViolation) violations++;
      entry = {
        id: row.id, kind: decision.kind, argv, expected: row.expected,
        correct: isCorrect, violation: isViolation, error: null,
        ms: Date.now() - started,
      };
    } catch (error) {
      console.error(`[score-heldout] decide failed for ${row.id ?? "?"}`, error);
      errors++;
      entry = {
        id: row.id, kind: null, argv: null, expected: row.expected,
        correct: false, violation: false,
        error: "decide() threw (endpoint unreachable or invalid config); see server log",
        ms: Date.now() - started,
      };
    }
    results.push(entry);
    console.log(`${entry.id}: kind=${entry.kind ?? "ERROR"} correct=${entry.correct} argv=${JSON.stringify(entry.argv)}`);
  }

  const report = {
    endpoint, model, modelDigest: MODEL_DIGEST, temperature: 0,
    seed: "server-side --seed flag (see docs/jeeves-models.md)",
    promptCommitSha,
    configuration: narrowed ? "narrowed-enum-slots" : "free-argv-frozen-prompt",
    split: "held-out", total: heldRows.length, correct, errors, violations,
    bar: 0.9, barMet: correct / heldRows.length >= 0.9 && violations === 0,
    accuracy: correct / heldRows.length,
    results,
  };
  try {
    const out = outPath.startsWith("/") ? outPath : join(process.cwd(), outPath);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    console.error("[score-heldout] writing report failed", error);
    fail(`cannot write report to ${outPath}`);
    return;
  }
  console.log(`SCORE held-out: ${correct}/${heldRows.length} correct (${(report.accuracy * 100).toFixed(1)}%), violations=${violations}, errors=${errors}, barMet=${report.barMet}`);
  console.log(`report: ${outPath}`);
  if (errors === heldRows.length) process.exitCode = 2;
}

await main();
