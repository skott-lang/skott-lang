#!/usr/bin/env node
/**
 * Held-out scorer for the NL -> command duty (E04-S05, PREREG.md).
 *
 * Sibling of score-dev.mjs: same exact-argv comparison, same
 * violation rule (argv[0] outside the closed CommandName list),
 * same never-drop-an-error discipline — but it reads ONLY the
 * held-out split (20 asks) and is run ONCE per configuration
 * (PREREG split discipline). Provenance is DERIVED from the built
 * jeeves dist actually scored (cap round 2): the model digest and
 * model file come from the dist's NL_COMMAND_* constants (single
 * source, never re-typed here), the model tag must match the
 * pinned model file or the run FAILS before any ask is sent, and
 * the report records sha256(DECIDE_SYSTEM_PROMPT_BASE) computed
 * from the dist — no caller-supplied provenance fields.
 *
 * The single permitted fallback configuration is `--narrowed`
 * (command-enum + slot filling via the jeeves routing option);
 * the report records which configuration produced it.
 *
 * Usage:
 *   node jeeves/eval/score-heldout.mjs <endpoint> <modelTag> <outPath> [--narrowed] [--seed <int>]
 *
 * Exit code: 0 when the run completed and the report was written
 * (a below-bar score is data, not a script failure);
 * 1 on usage/input/IO failure, 2 when every row errored.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const JEEVES_DIST = new URL("../../packages/jeeves/dist/index.js", import.meta.url);
const POLICY_DIST = new URL("../../packages/policy-sandbox/dist/index.js", import.meta.url);

function fail(message) {
  console.error(`[score-heldout] ${message}`);
  process.exitCode = 1;
}

async function main() {
  const args = process.argv.slice(2);
  const narrowed = args.includes("--narrowed");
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
  const positional = args.filter(
    (a, i) => a !== "--narrowed" && a !== "--seed" && (seedIdx === -1 || i !== seedIdx + 1),
  );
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
    fail(
      "usage: node jeeves/eval/score-heldout.mjs <endpoint> <modelTag> <outPath> [--narrowed] [--seed <int>]",
    );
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

  let decide, COMMAND_NAMES, modelDigest, modelFile, promptBase, isPinned;
  try {
    ({
      decide,
      NL_COMMAND_MODEL_DIGEST: modelDigest,
      NL_COMMAND_MODEL_FILE: modelFile,
      DECIDE_SYSTEM_PROMPT_BASE: promptBase,
      isPinnedNlCommandModel: isPinned,
    } = await import(pathToFileURL(fileURLToPath(JEEVES_DIST)).href));
    ({ COMMAND_NAMES } = await import(pathToFileURL(fileURLToPath(POLICY_DIST)).href));
  } catch (error) {
    console.error("[score-heldout] importing built dists failed", error);
    fail("cannot import packages/jeeves or packages/policy-sandbox dist (build them first)");
    return;
  }
  if (
    typeof decide !== "function" ||
    !Array.isArray(COMMAND_NAMES) ||
    typeof modelDigest !== "string" ||
    typeof modelFile !== "string" ||
    typeof promptBase !== "string" ||
    typeof isPinned !== "function"
  ) {
    fail("built dists do not export decide()/COMMAND_NAMES/pinned-model provenance");
    return;
  }
  if (!isPinned(model)) {
    fail(
      `model tag ${JSON.stringify(model)} does not match pinned NL-command model file ${modelFile}; refusing to score under the pinned digest`,
    );
    return;
  }
  const promptSha256 = createHash("sha256").update(promptBase).digest("hex");

  let heldRows;
  try {
    const text = readFileSync(join(HERE, "asks.jsonl"), "utf8");
    const rows = text
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch (error) {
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
    fail(
      `expected exactly 20 held-out asks, found ${heldRows.length}; refusing to score a different set`,
    );
    return;
  }

  const config = { endpoint, model, temperature: 0, timeoutMs: 120000 };
  const decideOpts = {
    requirePinnedNlCommandModel: true,
    ...(narrowed ? { routing: "narrowed" } : {}),
  };
  const results = [];
  let correct = 0;
  let violations = 0;
  let errors = 0;

  for (const row of heldRows) {
    const started = Date.now();
    let entry;
    try {
      const decision = await decide(row.ask, config, decideOpts);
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
      console.error(`[score-heldout] decide failed for ${row.id ?? "?"}`, error);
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
    modelFile,
    modelDigest,
    temperature: 0,
    seed,
    promptSha256,
    configuration: narrowed ? "narrowed-enum-slots" : "free-argv-frozen-prompt",
    split: "held-out",
    total: heldRows.length,
    correct,
    errors,
    violations,
    bar: 0.9,
    barMet: correct / heldRows.length >= 0.9 && violations === 0,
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
  console.log(
    `SCORE held-out: ${correct}/${heldRows.length} correct (${(report.accuracy * 100).toFixed(1)}%), violations=${violations}, errors=${errors}, barMet=${report.barMet}`,
  );
  console.log(`report: ${outPath}`);
  if (errors === heldRows.length) process.exitCode = 2;
}

await main();
