// Tests for scripts/check-sample-similarity.ts (E05-S10 AC4):
// identical sources score 1.0 and fail; unrelated sources pass;
// an absent tasks dir is a stated PASS-by-vacuity (exit 0); an
// EMPTY samples dir fails closed (exit 3) even when tasks exist
// (round-2 TC#BE-FAILOPEN-1: never PASS over zero comparisons).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  compareSources,
  jaccard,
  shingles,
  SIMILARITY_THRESHOLD,
  tokenize,
  type SourceFile,
} from "./check-sample-similarity.ts";

const SAMPLE: SourceFile = {
  path: "wordcount/main.rt",
  text: "fn count words lines bytes from stdin input text buffer loop maximum",
};

test("identical sources score 1.0 and fail the threshold", () => {
  const scores = compareSources([SAMPLE], [{ path: "t1/main.rt", text: SAMPLE.text }]);
  assert.equal(scores.length, 1);
  assert.equal(scores[0]?.score, 1);
  assert.ok((scores[0]?.score ?? 0) >= SIMILARITY_THRESHOLD);
});

test("unrelated sources stay under the threshold", () => {
  const task: SourceFile = {
    path: "t2/main.rt",
    text: "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima",
  };
  const scores = compareSources([SAMPLE], [task]);
  assert.ok((scores[0]?.score ?? 1) < SIMILARITY_THRESHOLD);
});

test("jaccard of empty shingle sets is 1, disjoint sets are 0", () => {
  assert.equal(jaccard(new Set(), new Set()), 1);
  assert.equal(jaccard(shingles(tokenize("a b c d e f")), shingles(tokenize("g h i j k l"))), 0);
});

test("CLI: absent bench-tasks is PASS-by-vacuity exit 0; copied sample exits 1", () => {
  const root = mkdtempSync(join(tmpdir(), "sample-similarity-"));
  const samples = join(root, "bench-samples", "wordcount");
  mkdirSync(samples, { recursive: true });
  writeFileSync(join(samples, "main.rt"), SAMPLE.text);
  const script = join(process.cwd(), "scripts", "check-sample-similarity.ts");

  const vacuous = spawnSync(
    process.execPath,
    [script, join(root, "bench-samples"), join(root, "bench-tasks")],
    { encoding: "utf8" },
  );
  assert.equal(vacuous.status, 0);
  assert.match(vacuous.stdout, /PASS-by-vacuity/);

  const tasks = join(root, "bench-tasks", "t1");
  mkdirSync(tasks, { recursive: true });
  writeFileSync(join(tasks, "main.rt"), SAMPLE.text);
  const copied = spawnSync(
    process.execPath,
    [script, join(root, "bench-samples"), join(root, "bench-tasks")],
    { encoding: "utf8" },
  );
  assert.equal(copied.status, 1);
  assert.match(copied.stdout, /FAIL similarity=1\.000/);
});

test("CLI: empty samples dir fails closed exit 3, with and without tasks", () => {
  const root = mkdtempSync(join(tmpdir(), "sample-similarity-empty-"));
  const emptySamples = join(root, "bench-samples-empty");
  mkdirSync(emptySamples, { recursive: true });
  const tasks = join(root, "bench-tasks", "t1");
  mkdirSync(tasks, { recursive: true });
  writeFileSync(join(tasks, "main.rt"), SAMPLE.text);
  const script = join(process.cwd(), "scripts", "check-sample-similarity.ts");

  const withTasks = spawnSync(process.execPath, [script, emptySamples, join(root, "bench-tasks")], {
    encoding: "utf8",
  });
  assert.equal(withTasks.status, 3);
  assert.match(withTasks.stderr, /fail closed/);

  const noTasks = spawnSync(process.execPath, [script, emptySamples, join(root, "absent-tasks")], {
    encoding: "utf8",
  });
  assert.equal(noTasks.status, 3);
  assert.match(noTasks.stderr, /fail closed/);
});
