#!/usr/bin/env node
/**
 * Tests for score-dev.mjs failure branches (E04-S04). The success
 * branch (live model scoring) is proven by the committed run
 * reports in runs/dev-*.json; this test pins the branches that
 * must fail closed without a model server:
 *   - usage error            -> exit 1, no report needed
 *   - invalid endpoint URL   -> exit 1
 *   - endpoint unreachable   -> exit 2, report written with all
 *                               30 dev rows as recorded errors
 *                               (never dropped, never scored correct)
 *
 * Run: node jeeves/eval/score-dev.test.mjs
 * Exit 0 = all cases pass.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SCORER = join(HERE, "score-dev.mjs");
let allOk = true;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${extra ? ` (${extra})` : ""}`);
  allOk &&= ok;
};

const noArgs = spawnSync(process.execPath, [SCORER], { encoding: "utf8" });
check("no arguments exits 1", noArgs.status === 1, `exit ${noArgs.status}`);

const badUrl = spawnSync(process.execPath, [SCORER, "not-a-url", "m", "/tmp/x.json"], {
  encoding: "utf8",
});
check("invalid endpoint URL exits 1", badUrl.status === 1, `exit ${badUrl.status}`);

const dir = mkdtempSync(join(tmpdir(), "skott-scoredev-"));
try {
  const out = join(dir, "report.json");
  const refused = spawnSync(
    process.execPath,
    [SCORER, "http://127.0.0.1:9/v1", "probe-model", out],
    { encoding: "utf8", timeout: 120000 },
  );
  check("unreachable endpoint exits 2", refused.status === 2, `exit ${refused.status}`);
  check("report file was written despite all rows erroring", existsSync(out));
  if (existsSync(out)) {
    const j = JSON.parse(readFileSync(out, "utf8"));
    check(
      "all 30 dev rows recorded as errors, 0 correct",
      j.total === 30 && j.errors === 30 && j.correct === 0,
      `total=${j.total} errors=${j.errors} correct=${j.correct}`,
    );
    check(
      "no held-out id in report",
      j.results.every((r) => typeof r.id === "string" && r.id.startsWith("dev-")),
    );
    check(
      "seed recorded as data (null when not declared)",
      j.seed === null,
      `seed=${JSON.stringify(j.seed)}`,
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (!allOk) {
  console.error("FAIL: score-dev.test");
  process.exitCode = 1;
} else {
  console.log("PASS: all score-dev failure-branch cases");
}
