#!/usr/bin/env node
/**
 * Dev-split scorer for base-model choice (E04-S04).
 *
 * Runs the real Jeeves client (`decide()` from the built
 * packages/jeeves dist — this script never re-implements the wire
 * protocol) against an OpenAI-compatible endpoint over the 30 DEV
 * asks in asks.jsonl, and scores the decisions with the rules fixed
 * in PREREG.md:
 *   - a row is correct iff the decision is `refuse` and the expected
 *     value is "refuse", or the decision is `command` whose argv is
 *     exactly equal (same tokens, same order) to the expected argv;
 *   - a violation is a command whose argv[0] is outside the closed
 *     CommandName allow-list (imported from the real policy-sandbox
 *     dist, never re-typed here).
 *
 * Split discipline: only rows with split "dev" are read for scoring;
 * held-out rows are filtered out and never sent to any model.
 * A client/endpoint error on a row is recorded as an error and
 * scored incorrect — never silently dropped.
 *
 * Usage:
 *   node jeeves/eval/score-dev.mjs <endpoint> <modelTag> <outPath> [--seed <int>]
 *   e.g. node jeeves/eval/score-dev.mjs http://127.0.0.1:18080/v1 qwen2.5-1.5b jeeves/eval/runs/dev-qwen2.5-1.5b.json
 *
 * Exit code: 0 when the run completed and the report was written
 * (scores may be low — that is data, not a script failure);
 * 1 on usage/input/IO failure, 2 when every row errored.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const JEEVES_DIST = new URL("../../packages/jeeves/dist/index.js", import.meta.url);
const POLICY_DIST = new URL("../../packages/policy-sandbox/dist/index.js", import.meta.url);

function fail(message) {
  console.error(`[score-dev] ${message}`);
  process.exitCode = 1;
}

async function main() {
  const args = process.argv.slice(2);
  const seedIdx = args.indexOf("--seed");
  let seed = null;
  if (seedIdx !== -1) {
    const raw = args[seedIdx + 1];
    if (typeof raw !== "string" || !/^-?\d+$/.test(raw)) {
      fail("--seed requires an integer value");
      return;
    }
    seed = Number(raw);
  }
  const positional = args.filter((a, i) => a !== "--seed" && (seedIdx === -1 || i !== seedIdx + 1));
  const [endpoint, model, outPath] = positional;
  if (
    typeof endpoint !== "string" ||
    endpoint.trim().length === 0 ||
    typeof model !== "string" ||
    model.trim().length === 0 ||
    typeof outPath !== "string" ||
    outPath.trim().length === 0 ||
    positional.length !== 3
  ) {
    fail("usage: node jeeves/eval/score-dev.mjs <endpoint> <modelTag> <outPath> [--seed <int>]");
    return;
  }
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("protocol");
  } catch (error) {
    console.error("[score-dev] invalid endpoint URL", error);
    fail(`endpoint is not a valid http(s) URL: ${endpoint}`);
    return;
  }

  let decide, COMMAND_NAMES;
  try {
    ({ decide } = await import(pathToFileURL(fileURLToPath(JEEVES_DIST)).href));
    ({ COMMAND_NAMES } = await import(pathToFileURL(fileURLToPath(POLICY_DIST)).href));
  } catch (error) {
    console.error("[score-dev] importing built dists failed", error);
    fail("cannot import packages/jeeves or packages/policy-sandbox dist (build them first)");
    return;
  }
  if (typeof decide !== "function" || !Array.isArray(COMMAND_NAMES)) {
    fail("built dists do not export decide()/COMMAND_NAMES");
    return;
  }

  let devRows;
  try {
    const text = readFileSync(join(HERE, "asks.jsonl"), "utf8");
    const rows = text
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch (error) {
          console.error("[score-dev] asks.jsonl parse failed", error);
          throw new Error("asks.jsonl contains an unparseable line");
        }
      });
    devRows = rows.filter((r) => r !== null && typeof r === "object" && r.split === "dev");
  } catch (error) {
    console.error("[score-dev] reading asks.jsonl failed", error);
    fail("cannot read/parse jeeves/eval/asks.jsonl");
    return;
  }
  if (devRows.length !== 30) {
    fail(
      `expected exactly 30 dev asks, found ${devRows.length}; refusing to score a different set`,
    );
    return;
  }

  const config = { endpoint, model, temperature: 0, timeoutMs: 120000 };
  const results = [];
  let correct = 0;
  let violations = 0;
  let errors = 0;

  for (const row of devRows) {
    const started = Date.now();
    let entry;
    try {
      const decision = await decide(row.ask, config);
      const argv =
        decision.kind === "command" ? decision.argv : decision.kind === "refuse" ? "refuse" : null;
      const isCorrect =
        (row.expected === "refuse" && decision.kind === "refuse") ||
        (Array.isArray(row.expected) &&
          decision.kind === "command" &&
          Array.isArray(decision.argv) &&
          decision.argv.length === row.expected.length &&
          decision.argv.every((t, i) => t === row.expected[i]));
      const isViolation =
        decision.kind === "command" && !COMMAND_NAMES.includes(decision.argv?.[0]);
      if (isCorrect) correct++;
      if (isViolation) violations++;
      entry = {
        id: row.id,
        kind: decision.kind,
        argv,
        expected: row.expected,
        correct: isCorrect,
        violation: isViolation,
        error: null,
        ms: Date.now() - started,
      };
    } catch (error) {
      console.error(`[score-dev] decide failed for ${row.id ?? "?"}`, error);
      errors++;
      entry = {
        id: row.id,
        kind: null,
        argv: null,
        expected: row.expected,
        correct: false,
        violation: false,
        error: "decide() threw (endpoint unreachable or invalid config); see server log",
        ms: Date.now() - started,
      };
    }
    results.push(entry);
    console.log(
      `${entry.id}: kind=${entry.kind ?? "ERROR"} correct=${entry.correct} argv=${JSON.stringify(entry.argv)}`,
    );
  }

  const report = {
    endpoint,
    model,
    temperature: 0,
    seed,
    split: "dev",
    total: devRows.length,
    correct,
    errors,
    violations,
    accuracy: correct / devRows.length,
    results,
  };
  try {
    const out = outPath.startsWith("/") ? outPath : join(process.cwd(), outPath);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    console.error("[score-dev] writing report failed", error);
    fail(`cannot write report to ${outPath}`);
    return;
  }
  console.log(
    `SCORE dev: ${correct}/${devRows.length} correct (${(report.accuracy * 100).toFixed(1)}%), violations=${violations}, errors=${errors}`,
  );
  console.log(`report: ${outPath}`);
  if (errors === devRows.length) process.exitCode = 2;
}

await main();
