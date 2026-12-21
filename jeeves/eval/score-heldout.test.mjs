#!/usr/bin/env node
/**
 * Tests for score-heldout.mjs failure branches (E04-S05).
 * Round-2 (cap) provenance: digest/prompt provenance is DERIVED
 * from the built jeeves dist, and a model tag that does not match
 * the pinned NL_COMMAND_MODEL_FILE fails the run BEFORE any ask
 * is sent (no report written). Branches pinned here:
 *   - usage error                    -> exit 1
 *   - invalid endpoint URL           -> exit 1
 *   - model-tag mismatch             -> exit 1, no report file
 *   - bad --seed value               -> exit 1
 *   - endpoint unreachable (pinned)  -> exit 2, report with all 20
 *     held-out rows as recorded errors, derived promptSha256,
 *     imported modelDigest, seed as data (null default / number)
 *
 * Run: node jeeves/eval/score-heldout.test.mjs
 * Exit 0 = all cases pass.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SCORER = join(HERE, "score-heldout.mjs");
const DIST = pathToFileURL(join(HERE, "../../packages/jeeves/dist/index.js")).href;
const PINNED_TAG = "qwen2.5-1.5b-instruct-q4_k_m";
let allOk = true;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${extra ? ` (${extra})` : ""}`);
  allOk &&= ok;
};

const noArgs = spawnSync(process.execPath, [SCORER], { encoding: "utf8" });
check("no arguments exits 1", noArgs.status === 1, `exit ${noArgs.status}`);

const badUrl = spawnSync(process.execPath, [SCORER, "not-a-url", PINNED_TAG, "/tmp/x.json"], {
  encoding: "utf8",
});
check("invalid endpoint URL exits 1", badUrl.status === 1, `exit ${badUrl.status}`);

const badSeed = spawnSync(
  process.execPath,
  [SCORER, "http://127.0.0.1:9/v1", PINNED_TAG, "/tmp/x.json", "--seed", "soon"],
  { encoding: "utf8" },
);
check("non-integer --seed exits 1", badSeed.status === 1, `exit ${badSeed.status}`);

const dir = mkdtempSync(join(tmpdir(), "skott-scoreheldout-"));
try {
  const mismatchOut = join(dir, "mismatch.json");
  const mismatch = spawnSync(
    process.execPath,
    [SCORER, "http://127.0.0.1:9/v1", "probe-model", mismatchOut],
    { encoding: "utf8", timeout: 120000 },
  );
  check(
    "model-tag mismatch exits 1 (no report)",
    mismatch.status === 1 && !existsSync(mismatchOut),
    `exit ${mismatch.status}`,
  );

  const dist = await import(DIST);
  const expectedPromptSha256 = createHash("sha256")
    .update(dist.DECIDE_SYSTEM_PROMPT_BASE)
    .digest("hex");

  const out = join(dir, "report.json");
  const refused = spawnSync(
    process.execPath,
    [SCORER, "http://127.0.0.1:9/v1", PINNED_TAG, out, "--seed", "42"],
    { encoding: "utf8", timeout: 120000 },
  );
  check(
    "unreachable endpoint with pinned tag exits 2",
    refused.status === 2,
    `exit ${refused.status}`,
  );
  check("report file was written despite all rows erroring", existsSync(out));
  if (existsSync(out)) {
    const j = JSON.parse(readFileSync(out, "utf8"));
    check(
      "all 20 held-out rows recorded as errors, 0 correct",
      j.total === 20 && j.errors === 20 && j.correct === 0,
      `total=${j.total} errors=${j.errors} correct=${j.correct}`,
    );
    check(
      "no dev id in report",
      j.results.every((r) => typeof r.id === "string" && r.id.startsWith("held-")),
    );
    check(
      "modelDigest derived from dist (single source)",
      j.modelDigest === dist.NL_COMMAND_MODEL_DIGEST,
    );
    check("modelFile derived from dist", j.modelFile === dist.NL_COMMAND_MODEL_FILE);
    check(
      "promptSha256 is sha256 of dist DECIDE_SYSTEM_PROMPT_BASE (derived, not caller-supplied)",
      j.promptSha256 === expectedPromptSha256 && !("promptCommitSha" in j),
    );
    check("seed recorded as data (number)", j.seed === 42, `seed=${JSON.stringify(j.seed)}`);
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
