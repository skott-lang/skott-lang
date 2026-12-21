#!/usr/bin/env node
/**
 * Tests for check-determinism.mjs failure branches (E04-S05 AC4).
 * The live branch is proven by the committed raw artifact
 * runs/determinism-qwen2.5-1.5b-instruct.json; this test pins the
 * branches that must fail closed without a model server:
 *   - usage error            -> exit 1
 *   - invalid endpoint URL   -> exit 1
 *   - bad --seed/--runs      -> exit 1
 *   - endpoint unreachable   -> exit 2, report with every run as a
 *                               recorded error, derived provenance
 *
 * Run: node jeeves/eval/check-determinism.test.mjs
 * Exit 0 = all cases pass.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const PROBE = join(HERE, "check-determinism.mjs");
const DIST = pathToFileURL(join(HERE, "../../packages/jeeves/dist/index.js")).href;
let allOk = true;
const check = (name, ok, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${extra ? ` (${extra})` : ""}`);
  allOk &&= ok;
};

const noArgs = spawnSync(process.execPath, [PROBE], { encoding: "utf8" });
check("no arguments exits 1", noArgs.status === 1, `exit ${noArgs.status}`);

const badUrl = spawnSync(process.execPath, [PROBE, "not-a-url", "/tmp/x.json"], {
  encoding: "utf8",
});
check("invalid endpoint URL exits 1", badUrl.status === 1, `exit ${badUrl.status}`);

const badSeed = spawnSync(
  process.execPath,
  [PROBE, "http://127.0.0.1:9/v1", "/tmp/x.json", "--seed", "soon"],
  { encoding: "utf8" },
);
check("non-integer --seed exits 1", badSeed.status === 1, `exit ${badSeed.status}`);

const dir = mkdtempSync(join(tmpdir(), "skott-determinism-"));
try {
  const dist = await import(DIST);
  const expectedPromptSha256 = createHash("sha256")
    .update(dist.DECIDE_SYSTEM_PROMPT_BASE)
    .digest("hex");
  const out = join(dir, "det.json");
  const refused = spawnSync(
    process.execPath,
    [PROBE, "http://127.0.0.1:9/v1", out, "--seed", "42", "--runs", "5"],
    { encoding: "utf8", timeout: 120000 },
  );
  check("unreachable endpoint exits 2", refused.status === 2, `exit ${refused.status}`);
  check("report file was written despite all runs erroring", existsSync(out));
  if (existsSync(out)) {
    const j = JSON.parse(readFileSync(out, "utf8"));
    check(
      "all 5 runs recorded as errors, identical=false",
      j.runs.length === 5 && j.errors === 5 && j.identical === false,
      `runs=${j.runs.length} errors=${j.errors}`,
    );
    check(
      "temperature 0 and seed as data",
      j.temperature === 0 && j.seed === 42,
      `temp=${j.temperature} seed=${JSON.stringify(j.seed)}`,
    );
    check(
      "digest/file derived from dist",
      j.modelDigest === dist.NL_COMMAND_MODEL_DIGEST && j.modelFile === dist.NL_COMMAND_MODEL_FILE,
    );
    check("promptSha256 derived from dist prompt base", j.promptSha256 === expectedPromptSha256);
    check(
      "model tag is pinned file stem",
      j.model === dist.NL_COMMAND_MODEL_FILE.replace(/\.gguf$/, ""),
      `model=${j.model}`,
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (!allOk) {
  console.error("FAIL: check-determinism.test");
  process.exitCode = 1;
} else {
  console.log("PASS: all check-determinism failure-branch cases");
}
