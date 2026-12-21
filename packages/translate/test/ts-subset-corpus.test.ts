// E08-S01: the real corpus in corpus/ts-subset/ must satisfy the AC2-AC4
// checks (15 programs, 30-150 lines, outputs reproduce under Node, >=3
// negatives, >=5 provenance lines, number rule stated in the doc).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

test("ts-subset corpus passes scripts/check-ts-subset-corpus.ts", () => {
  const script = join(repoRoot, "scripts", "check-ts-subset-corpus.ts");
  const run = spawnSync(process.execPath, [script], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /PASS - 15\/15 programs reproduce under Node v22\.23\.4 \(/);
  assert.match(run.stdout, /3 negatives/);
  assert.match(run.stdout, /5 provenance lines/);
});
