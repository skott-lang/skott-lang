#!/usr/bin/env node
/**
 * SPK2 held-out case gate (E04-S06 AC3a). Reads spk2-cases.jsonl
 * (default: the file next to this script; argv[2] overrides) and
 * exits 0 only when:
 *   - >= 20 cases;
 *   - ids are unique and well-formed (`spk2-NN`);
 *   - every case records a non-empty failing goal, the lemma that
 *     closes it, a crate under a held-out pool (`tests/programs/`
 *     or `examples/`) and a `.dev` target;
 *   - >= 10 distinct held-out crates are covered.
 * Self-probe: re-runs on a copy with one case removed from a
 * 20-case file... (here: on a truncated copy) and requires FAIL
 * when the copy drops below 20.
 */
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIN_CASES = 20;
const MIN_CRATES = 10;
const HELD_OUT_PREFIXES = ["tests/programs/", "examples/"];

function evaluate(text) {
  const failures = [];
  const rows = [];
  for (const [i, line] of text.split("\n").entries()) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      failures.push(`line ${i + 1}: invalid JSON`);
      continue;
    }
    rows.push(row);
  }
  if (rows.length < MIN_CASES) failures.push(`case count ${rows.length} < ${MIN_CASES}`);
  const ids = new Set();
  const crates = new Set();
  for (const row of rows) {
    const label = typeof row.id === "string" ? row.id : "(no id)";
    if (typeof row.id !== "string" || !/^spk2-\d+$/.test(row.id)) failures.push(`${label}: malformed id`);
    if (ids.has(row.id)) failures.push(`${label}: duplicate id`);
    ids.add(row.id);
    if (typeof row.lemmaThatCloses !== "string" || row.lemmaThatCloses.trim() === "")
      failures.push(`${label}: missing lemmaThatCloses`);
    if (!Array.isArray(row.failingGoal) || row.failingGoal.length === 0 || row.failingGoal.some((g) => typeof g !== "string" || g.trim() === ""))
      failures.push(`${label}: missing recorded failing goal`);
    const crate = typeof row.crate === "string" ? row.crate : "";
    if (!HELD_OUT_PREFIXES.some((p) => crate.startsWith(p)))
      failures.push(`${label}: crate ${JSON.stringify(crate)} is not in a held-out pool`);
    crates.add(crate);
    if (typeof row.target !== "string" || !row.target.endsWith(".dev"))
      failures.push(`${label}: target must be a .dev target`);
    if (typeof row.file !== "string" || !row.file.endsWith(".antt"))
      failures.push(`${label}: file must be an .antt path`);
  }
  if (crates.size < MIN_CRATES) failures.push(`distinct held-out crates ${crates.size} < ${MIN_CRATES}`);
  return { failures, rows, crates };
}

function main() {
  const path = process.argv[2]
    ? isAbsolute(process.argv[2])
      ? process.argv[2]
      : join(process.cwd(), process.argv[2])
    : join(HERE, "spk2-cases.jsonl");
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    console.error(`[check-spk2-cases] cannot read ${path}`, error);
    process.exitCode = 1;
    return;
  }
  const { failures, rows, crates } = evaluate(text);
  console.log(`cases: ${rows.length}; distinct held-out crates: ${crates.size} (${[...crates].sort().join(", ")})`);
  if (failures.length > 0) {
    for (const f of failures) console.error(`FAIL: ${f}`);
    process.exitCode = 1;
    return;
  }
  console.log("PASS: >=20 held-out lemma-needing cases, each with recorded failing goal and closing lemma");

  // Self-probe: dropping below the minimum must fail.
  const lines = text.split("\n").filter((l) => l.trim().length > 0);
  const truncated = lines.slice(0, MIN_CASES - 1).join("\n") + "\n";
  const probe = evaluate(truncated);
  if (probe.failures.length === 0) {
    console.error("FAIL: self-probe truncated file unexpectedly passed");
    process.exitCode = 1;
  }
}

main();
