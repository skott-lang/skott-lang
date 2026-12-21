#!/usr/bin/env node
/**
 * AC4 determinism probe for the NL -> command duty (E04-S05).
 *
 * Runs the SAME dev ask through decide() 5 times at temperature 0
 * against the pinned model and writes every raw reply as data
 * (runs[].argv) — the auditable artifact behind the gate doc's
 * identical-argv claim. Provenance is derived from the built
 * jeeves dist (digest, model file, sha256 of
 * DECIDE_SYSTEM_PROMPT_BASE), the model tag is bound to the
 * pinned file by decide()'s requirePinnedNlCommandModel gate, and
 * the seed is recorded as a NUMBER (the server --seed flag value
 * the caller used; null when the caller did not declare one —
 * the client itself sends no seed).
 *
 * Usage:
 *   node jeeves/eval/check-determinism.mjs <endpoint> <outPath>
 *     [--seed <int>] [--ask "<dev ask>"] [--runs <n>]
 *
 * Exit code: 0 = probe completed and all runs identical;
 * 1 on usage/input/import failure; 2 when every run errored;
 * 3 when runs completed but argv differ (data, not a crash).
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const JEEVES_DIST = new URL("../../packages/jeeves/dist/index.js", import.meta.url);
const DEFAULT_ASK = "check my project in proved mode";
const DEFAULT_RUNS = 5;

function fail(message) {
  console.error(`[check-determinism] ${message}`);
  process.exitCode = 1;
}

function optValue(args, name) {
  const idx = args.indexOf(name);
  if (idx === -1) return { present: false, value: undefined };
  return { present: true, value: args[idx + 1] };
}

async function main() {
  const args = process.argv.slice(2);
  const seedOpt = optValue(args, "--seed");
  const askOpt = optValue(args, "--ask");
  const runsOpt = optValue(args, "--runs");
  let seed = null;
  if (seedOpt.present) {
    if (typeof seedOpt.value !== "string" || !/^-?\d+$/.test(seedOpt.value)) {
      fail("--seed requires an integer value");
      return;
    }
    seed = Number(seedOpt.value);
  }
  let runsWanted = DEFAULT_RUNS;
  if (runsOpt.present) {
    if (
      typeof runsOpt.value !== "string" ||
      !/^\d+$/.test(runsOpt.value) ||
      Number(runsOpt.value) < 1
    ) {
      fail("--runs requires a positive integer");
      return;
    }
    runsWanted = Number(runsOpt.value);
  }
  const ask = askOpt.present ? askOpt.value : DEFAULT_ASK;
  if (typeof ask !== "string" || ask.trim().length === 0) {
    fail("--ask requires a non-empty string");
    return;
  }
  const taken = new Set();
  for (const [name, opt] of [
    ["--seed", seedOpt],
    ["--ask", askOpt],
    ["--runs", runsOpt],
  ]) {
    if (!opt.present) continue;
    const idx = args.indexOf(name);
    taken.add(idx);
    taken.add(idx + 1);
  }
  const positional = args.filter((_, i) => !taken.has(i));
  const [endpoint, outPath] = positional;
  if (
    typeof endpoint !== "string" ||
    endpoint.trim().length === 0 ||
    typeof outPath !== "string" ||
    outPath.trim().length === 0 ||
    positional.length !== 2
  ) {
    fail(
      'usage: node jeeves/eval/check-determinism.mjs <endpoint> <outPath> [--seed <int>] [--ask "<ask>"] [--runs <n>]',
    );
    return;
  }
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("protocol");
  } catch (error) {
    console.error("[check-determinism] invalid endpoint URL", error);
    fail("endpoint is not a valid http(s) URL");
    return;
  }

  let decide, modelDigest, modelFile, promptBase;
  try {
    ({
      decide,
      NL_COMMAND_MODEL_DIGEST: modelDigest,
      NL_COMMAND_MODEL_FILE: modelFile,
      DECIDE_SYSTEM_PROMPT_BASE: promptBase,
    } = await import(pathToFileURL(fileURLToPath(JEEVES_DIST)).href));
  } catch (error) {
    console.error("[check-determinism] importing built jeeves dist failed", error);
    fail("cannot import packages/jeeves dist (build it first)");
    return;
  }
  if (
    typeof decide !== "function" ||
    typeof modelDigest !== "string" ||
    typeof modelFile !== "string" ||
    typeof promptBase !== "string"
  ) {
    fail("built dist does not export decide()/pinned-model provenance");
    return;
  }
  const model = modelFile.endsWith(".gguf") ? modelFile.slice(0, -5) : modelFile;
  const promptSha256 = createHash("sha256").update(promptBase).digest("hex");

  const runs = [];
  let errors = 0;
  for (let i = 0; i < runsWanted; i++) {
    const started = Date.now();
    let entry;
    try {
      const decision = await decide(
        ask,
        { endpoint, model, temperature: 0, timeoutMs: 120000 },
        { requirePinnedNlCommandModel: true },
      );
      entry = {
        run: i + 1,
        kind: decision.kind,
        argv:
          decision.kind === "command"
            ? decision.argv
            : decision.kind === "refuse"
              ? "refuse"
              : null,
        error: null,
        ms: Date.now() - started,
      };
    } catch (error) {
      console.error(`[check-determinism] decide failed on run ${i + 1}`, error);
      errors++;
      entry = {
        run: i + 1,
        kind: null,
        argv: null,
        error: "decide() threw (endpoint unreachable or pinned-model gate); see server log",
        ms: Date.now() - started,
      };
    }
    runs.push(entry);
    console.log(
      `run ${entry.run}: kind=${entry.kind ?? "ERROR"} argv=${JSON.stringify(entry.argv)}`,
    );
  }

  const firstArgv = runs[0]?.argv ?? null;
  const identical =
    errors === 0 && runs.every((r) => JSON.stringify(r.argv) === JSON.stringify(firstArgv));
  const report = {
    endpoint,
    model,
    modelFile,
    modelDigest,
    temperature: 0,
    seed,
    promptSha256,
    ask,
    split: "dev",
    runsWanted,
    identical,
    errors,
    runs,
  };
  try {
    const out = outPath.startsWith("/") ? outPath : join(process.cwd(), outPath);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    console.error("[check-determinism] writing report failed", error);
    fail(`cannot write report to ${outPath}`);
    return;
  }
  console.log(
    `DETERMINISM identical=${identical} runs=${runsWanted} errors=${errors} argv=${JSON.stringify(firstArgv)}`,
  );
  console.log(`report: ${outPath}`);
  if (errors === runsWanted) process.exitCode = 2;
  else if (!identical) process.exitCode = 3;
}

await main();
