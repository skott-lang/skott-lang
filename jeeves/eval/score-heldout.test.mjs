#!/usr/bin/env node
/**
 * Tests for score-heldout.mjs failure branches (E04-S05). The live
 * branch is proven by the committed held-out run report; this test
 * pins the branches that must fail closed without a model server
 * and, critically, without touching dev rows:
 *   - usage error            -> exit 1
 *   - invalid endpoint URL   -> exit 1
 *   - non-40hex prompt sha   -> exit 1 (no unfrozen-prompt runs)
 *   - endpoint unreachable   -> exit 2, report with all 20 held-out
 *                               rows as recorded errors, 0 correct
 *
 * Run: node jeeves/eval/score-heldout.test.mjs
 * Exit 0 = all cases pass.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SCORER = join(HERE, "score-heldout.mjs");
const SHA = "0".repeat(40);
let allOk = true;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${extra ? ` (${extra})` : ""}`);
  allOk &&= ok;
};

const noArgs = spawnSync(process.execPath, [SCORER], { encoding: "utf8" });
check("no arguments exits 1", noArgs.status === 1, `exit ${noArgs.status}`);

const badUrl = spawnSync(process.execPath, [SCORER, "not-a-url", "m", "/tmp/x.json", SHA], { encoding: "utf8" });
check("invalid endpoint URL exits 1", badUrl.status === 1, `exit ${badUrl.status}`);

const badSha = spawnSync(process.execPath, [SCORER, "http://127.0.0.1:9/v1", "m", "/tmp/x.json", "deadbeef"], { encoding: "utf8" });
check("short/non-40hex prompt sha exits 1", badSha.status === 1, `exit ${badSha.status}`);

const dir = mkdtempSync(join(tmpdir(), "skott-scoreheldout-"));
try {
  const out = join(dir, "report.json");
  const refused = spawnSync(process.execPath, [SCORER, "http://127.0.0.1:9/v1", "probe-model", out, SHA], { encoding: "utf8", timeout: 120000 });
  check("unreachable endpoint exits 2", refused.status === 2, `exit ${refused.status}`);
  check("report file was written despite all rows erroring", existsSync(out));
  if (existsSync(out)) {
    const j = JSON.parse(readFileSync(out, "utf8"));
    check("all 20 held-out rows recorded as errors, 0 correct", j.total === 20 && j.errors === 20 && j.correct === 0, `total=${j.total} errors=${j.errors} correct=${j.correct}`);
    check("no dev id in report", j.results.every((r) => typeof r.id === "string" && r.id.startsWith("held-")));
    check("prompt sha recorded verbatim", j.promptCommitSha === SHA);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (!allOk) {
  console.error("FAIL: score-heldout.test");
  process.exitCode = 1;
} else {
  console.log("PASS: all score-heldout failure-branch cases");
}
