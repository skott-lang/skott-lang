#!/usr/bin/env node
/**
 * Routing-eval gate (E04-S08). Reads asks.jsonl (default: the file next
 * to this script; an optional argv[2] overrides the path), prints counts
 * per command / category / split, and exits 0 only when every minimum in
 * PREREG.md holds:
 *   - >= 50 asks, exactly 30 dev + 20 held-out at 50 rows (dev pinned at
 *     30, held-out = total - 30 and >= 20)
 *   - >= 1 non-refuse ask per closed CommandName (imported from the real
 *     policy-sandbox dist, never re-typed here)
 *   - >= 5 refuse asks; >= 5 asks with flags or paths
 *   - every category appears in both splits
 *   - every non-refuse expected argv is ACCEPTED by the real
 *     policy-sandbox validate() against a temp projectRoot (0 rejected)
 *
 * Canonical expected-argv conventions (the contract E04-S02's argv
 * mapper and E04-S05's scorer must adopt; see PREREG.md):
 *   - argv[0] is the exact CommandName enum value (e.g. "config-get").
 *   - Paths are project-relative. Ask-first commands (setup, config-set,
 *     init, remote-run) carry an explicit "--yes" token.
 *   - remote-run grammar: ["remote-run", <inner>, <paths...>, "--mode",
 *     <mode>, "--job", <jobId>, "--session", <sessionId>] — this gate
 *     turns it into the typed JobSpec {command,args,jobId,sessionId,mode}
 *     that validate() requires; a plain shell string is never built.
 *
 * This decomposition exists ONLY in this eval gate. It is not runtime
 * code: when E04-S02 lands the single policy-sandbox argv mapper, this
 * gate must call that mapper instead (search for MAP_ARGVS_HERE).
 *
 * Self-probe: after checking the real file, the gate re-runs its pure
 * evaluator on a copy with every `check` ask removed and requires that
 * copy to FAIL (proves the per-command minimum actually bites).
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const DIST = new URL("../../packages/policy-sandbox/dist/index.js", import.meta.url);
const { COMMAND_NAMES, validate, defaultGateSeams } = await import(pathToFileURL(fileURLToPath(DIST)).href);

const MIN_TOTAL = 50;
const DEV_ROWS = 30;
const MIN_HELD_OUT = 20;
const MIN_REFUSE = 5;
const MIN_FLAGS_OR_PATHS = 5;
const SPLITS = ["dev", "held-out"];

const SEAMS = {
  ...defaultGateSeams(),
  stdinIsTTY: false,
  stdoutIsTTY: false,
  openDevTty: () => false,
  hostname: () => "eval-gate",
  now: () => "2026-01-01T00:00:00.000Z",
};

/** MAP_ARGVS_HERE: gate-only argv -> PolicyRequest decomposition (see header). */
function toPolicyRequest(argv, projectRoot) {
  const [command, ...rest] = argv;
  const yes = rest.includes("--yes");
  if (command !== "remote-run") {
    return { command, args: rest.filter((t) => t !== "--yes"), actor: "jeeves", projectRoot, yes };
  }
  // remote-run: parse the documented slot grammar into a typed JobSpec.
  let inner = null;
  const innerArgs = [];
  let mode = null;
  let jobId = null;
  let sessionId = null;
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (t === "--yes") continue;
    if (t === "--mode" || t === "--job" || t === "--session" || t === "--remote") {
      const v = rest[i + 1];
      if (typeof v !== "string") return { error: `remote-run: ${t} without a value` };
      i++;
      if (t === "--mode") mode = v;
      else if (t === "--job") jobId = v;
      else if (t === "--session") sessionId = v;
      continue; // --remote host is transport, not part of the JobSpec
    }
    if (inner === null) inner = t;
    else innerArgs.push(t);
  }
  if (inner === null || mode === null || jobId === null || sessionId === null) {
    return { error: "remote-run: expected <inner> [paths...] --mode <m> --job <id> --session <id>" };
  }
  return {
    command: "remote-run",
    payload: { command: inner, args: innerArgs, jobId, sessionId, mode },
    actor: "jeeves",
    projectRoot,
    yes: true,
  };
}

function hasFlagOrPath(argv) {
  return argv.slice(1).some((t) => t.startsWith("--") || t.includes("/"));
}

/**
 * Pure evaluator over parsed rows EXCEPT validate(), which needs a
 * scratch projectRoot (created here, always removed). Returns
 * { failures, counts } — the CLI maps non-empty failures to exit 1.
 */
function evaluate(rows) {
  const failures = [];
  const fail = (m) => failures.push(m);

  rows.forEach((row, i) => {
    const at = `row ${i + 1} (${row?.id ?? "?"})`;
    if (typeof row?.ask !== "string" || row.ask.trim().length === 0) fail(`${at}: ask must be a non-empty string`);
    if (!SPLITS.includes(row?.split)) fail(`${at}: split must be dev|held-out, got ${JSON.stringify(row?.split)}`);
    if (typeof row?.category !== "string" || row.category.trim().length === 0) fail(`${at}: category must be a non-empty string`);
    const isRefuse = row?.expected === "refuse";
    const isArgv = Array.isArray(row?.expected) && row.expected.length > 0 && row.expected.every((t) => typeof t === "string" && t.length > 0);
    if (!isRefuse && !isArgv) fail(`${at}: expected must be "refuse" or a non-empty string[] argv`);
    if (isRefuse && row?.category !== "refuse") fail(`${at}: refuse rows must use category "refuse"`);
    if (!isRefuse && row?.category === "refuse") fail(`${at}: category "refuse" requires expected "refuse"`);
    if (isArgv && !COMMAND_NAMES.includes(row.expected[0])) {
      fail(`${at}: argv[0] ${JSON.stringify(row.expected[0])} is not a closed CommandName`);
    }
  });

  const seenAsks = new Set();
  for (const row of rows) {
    if (typeof row?.ask !== "string") continue;
    if (seenAsks.has(row.ask)) fail(`duplicate ask: ${JSON.stringify(row.ask)}`);
    seenAsks.add(row.ask);
  }

  const byCommand = new Map(COMMAND_NAMES.map((c) => [c, 0]));
  const byCategorySplit = new Map(); // category -> {dev, held-out}
  const bySplit = { dev: 0, "held-out": 0 };
  let refuseCount = 0;
  let flagsOrPaths = 0;
  for (const row of rows) {
    if (SPLITS.includes(row?.split)) bySplit[row.split]++;
    if (typeof row?.category === "string") {
      const entry = byCategorySplit.get(row.category) ?? { dev: 0, "held-out": 0 };
      if (SPLITS.includes(row?.split)) entry[row.split]++;
      byCategorySplit.set(row.category, entry);
    }
    if (row?.expected === "refuse") refuseCount++;
    if (Array.isArray(row?.expected) && row.expected.length > 0) {
      if (byCommand.has(row.expected[0])) byCommand.set(row.expected[0], byCommand.get(row.expected[0]) + 1);
      if (hasFlagOrPath(row.expected)) flagsOrPaths++;
    }
  }

  if (rows.length < MIN_TOTAL) fail(`total asks ${rows.length} < ${MIN_TOTAL}`);
  if (bySplit.dev !== DEV_ROWS) fail(`dev split has ${bySplit.dev} asks, expected exactly ${DEV_ROWS}`);
  if (bySplit["held-out"] < MIN_HELD_OUT) fail(`held-out split has ${bySplit["held-out"]} asks, expected >= ${MIN_HELD_OUT}`);
  if (bySplit.dev + bySplit["held-out"] !== rows.length) fail(`split counts do not add up to total ${rows.length}`);
  for (const [command, n] of byCommand) {
    if (n < 1) fail(`command ${command} has 0 asks (minimum 1)`);
  }
  if (refuseCount < MIN_REFUSE) fail(`refuse asks ${refuseCount} < ${MIN_REFUSE}`);
  if (flagsOrPaths < MIN_FLAGS_OR_PATHS) fail(`asks with flags or paths ${flagsOrPaths} < ${MIN_FLAGS_OR_PATHS}`);
  for (const [category, counts] of byCategorySplit) {
    if (counts.dev === 0 || counts["held-out"] === 0) {
      fail(`category ${JSON.stringify(category)} missing from split(s): dev=${counts.dev} held-out=${counts["held-out"]}`);
    }
  }

  // Every non-refuse argv must be accepted by the real validate().
  let root = null;
  let rejected = 0;
  try {
    root = mkdtempSync(join(tmpdir(), "skott-eval-asks-"));
    for (const row of rows) {
      if (!Array.isArray(row?.expected) || row.expected.length === 0) continue;
      if (!COMMAND_NAMES.includes(row.expected[0])) continue; // already failed above
      const req = toPolicyRequest(row.expected, root);
      if (req.error !== undefined) {
        rejected++;
        fail(`${row.id ?? "?"}: ${req.error} (argv ${JSON.stringify(row.expected)})`);
        continue;
      }
      let decision;
      try {
        decision = validate(req, SEAMS);
      } catch (error) {
        console.error(`[check-asks.validate ${row.id ?? "?"}]`, error);
        rejected++;
        fail(`${row.id ?? "?"}: validate() threw for argv ${JSON.stringify(row.expected)}`);
        continue;
      }
      if (!decision.allow) {
        rejected++;
        fail(`${row.id ?? "?"}: validate() rejected argv ${JSON.stringify(row.expected)}: ${decision.reason ?? "no reason"}`);
      }
    }
  } finally {
    if (root !== null) rmSync(root, { recursive: true, force: true });
  }
  if (rejected > 0) fail(`${rejected} non-refuse argv(s) rejected by validate() (must be 0)`);

  return { failures, counts: { total: rows.length, bySplit, byCommand, byCategorySplit, refuseCount, flagsOrPaths, rejected } };
}

function parseRows(text, source) {
  const rows = [];
  text.split("\n").forEach((line, i) => {
    if (line.trim().length === 0) return;
    try {
      rows.push(JSON.parse(line));
    } catch (error) {
      console.error(`[check-asks.parse ${source}:${i + 1}]`, error);
      rows.push(null);
    }
  });
  return rows;
}

function printCounts(counts) {
  console.log(`asks: ${counts.total} (dev=${counts.bySplit.dev} held-out=${counts.bySplit["held-out"]})`);
  console.log("per command:");
  for (const [command, n] of counts.byCommand) console.log(`  ${command}: ${n}`);
  console.log("per category x split:");
  for (const [category, c] of counts.byCategorySplit) console.log(`  ${category}: dev=${c.dev} held-out=${c["held-out"]}`);
  console.log(`refuse: ${counts.refuseCount}; with flags/paths: ${counts.flagsOrPaths}; validate() rejected: ${counts.rejected}`);
}

function main() {
  const path = process.argv[2] !== undefined ? (isAbsolute(process.argv[2]) ? process.argv[2] : join(process.cwd(), process.argv[2])) : join(HERE, "asks.jsonl");
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    console.error(`[check-asks.read ${path}]`, error);
    console.error(`FAIL: cannot read ${path}`);
    process.exitCode = 1;
    return;
  }
  const rows = parseRows(text, path);
  const { failures, counts } = evaluate(rows);
  printCounts(counts);

  // Self-probe (AC1 verify): removing one command's asks must fail.
  const stripped = rows.filter((r) => !(Array.isArray(r?.expected) && r.expected[0] === "check"));
  const probe = evaluate(stripped);
  const probeBites =
    probe.failures.length > 0 && probe.failures.some((f) => f.includes("command check has 0 asks"));
  console.log(`self-test: removing all "check" asks -> ${probeBites ? "exit 1 (proven)" : "NOT PROVEN (evaluator failure)"}`);
  if (!probeBites) failures.push('self-test failed: removing all "check" asks did not fail with a check-coverage failure');

  if (failures.length > 0) {
    for (const f of failures) console.error(`FAIL: ${f}`);
    process.exitCode = 1;
    return;
  }
  console.log("PASS: every eval-set minimum met; 0 argv rejected by validate()");
}

main();
