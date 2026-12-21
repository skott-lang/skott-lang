import assert from "node:assert/strict";
import { test } from "node:test";
import { BenchResultsSchema, parseBenchResults } from "../src/results.ts";

const pins = {
  verus: {
    version: "0.2026.12.20.7c69201",
    releaseZipSha256: "e".repeat(64),
    binarySha256: "a".repeat(64),
  },
  rust: {
    toolchain: "1.100.1-x86_64-unknown-linux-gnu",
    rustcSha256: "b".repeat(64),
    rustcVersionOutputSha256: "c".repeat(64),
  },
  z3: { version: "4.16.0", sha256: "d".repeat(64) },
};
const tokens = {
  inputUncachedTokens: 100,
  cacheWriteTokens: 10,
  cacheReadTokens: 20,
  outputTokens: 5,
  reasoningTokens: 3,
  totalTokens: 138,
};
const cell = (over: Record<string, unknown> = {}) => ({
  taskId: "task-a",
  arm: "skott",
  modelSnapshotId: "claude-sonnet-4-20250514",
  seeds: 3,
  successCount: 2,
  medianTotalTokens: 41000,
  minTotalTokens: 38000,
  maxTotalTokens: 47000,
  medianTokens: { ...tokens, totalTokens: 138 },
  medianWall: { llmWaitMs: 120000, toolTimeMs: 30000 },
  ...over,
});
const report = (over: Record<string, unknown> = {}) => ({
  schemaVersion: 2,
  tag: "bench-v1",
  generatedAt: "2026-12-21T00:02:00.000Z",
  runHost: "r141",
  buildHost: "r38",
  toolchain: pins,
  timingComparability: "wall",
  cells: [cell()],
  failures: [
    {
      resultId: "run-failed",
      taskId: "task-a",
      arm: "skott",
      modelSnapshotId: "claude-sonnet-4-20250514",
      seed: 2,
      status: "failed",
      reasons: ["proof failed"],
    },
    {
      resultId: "run-capped",
      taskId: "task-a",
      arm: "rt",
      modelSnapshotId: "claude-sonnet-4-20250514",
      seed: 0,
      status: "capped",
      reasons: ["usd cap hit"],
    },
  ],
  ...over,
});

test("results: a valid report with 1 failed + 1 capped failure parses and keeps both failures (AC5 source)", () => {
  const parsed = parseBenchResults(JSON.stringify(report()));
  assert.equal(parsed.failures.length, 2);
  assert.deepEqual(
    parsed.failures.map((f) => f.status),
    ["failed", "capped"],
  );
  assert.equal(parsed.cells[0]?.medianTotalTokens, 41000);
  assert.ok(BenchResultsSchema.safeParse(report()).success);
});

test("results: malformed JSON fails closed with a named error", () => {
  assert.throws(
    () => parseBenchResults("{not json"),
    /\[bench\.parseBenchResults\].*not valid JSON/,
  );
  assert.throws(() => parseBenchResults(""), /not valid JSON/);
});

test("results: schema violations fail closed (non-default values, reject paths)", () => {
  // median above max
  assert.throws(
    () =>
      parseBenchResults(JSON.stringify(report({ cells: [cell({ medianTotalTokens: 99999 })] }))),
    /failed validation/,
  );
  // successCount above seeds
  assert.throws(
    () => parseBenchResults(JSON.stringify(report({ cells: [cell({ successCount: 99 })] }))),
    /failed validation/,
  );
  // unknown arm
  assert.throws(
    () => parseBenchResults(JSON.stringify(report({ cells: [cell({ arm: "python" })] }))),
    /failed validation/,
  );
  // missing toolchain pin (dropped releaseZipSha256)
  const badPins = structuredClone(pins) as unknown as Record<string, Record<string, string>>;
  delete badPins.verus!.releaseZipSha256;
  assert.throws(
    () => parseBenchResults(JSON.stringify(report({ toolchain: badPins }))),
    /failed validation/,
  );
  // failure without reasons
  const badFail = report().failures.map((f, i) => (i === 0 ? { ...f, reasons: [] } : f));
  assert.throws(
    () => parseBenchResults(JSON.stringify(report({ failures: badFail }))),
    /failed validation/,
  );
  // cpu-seconds comparability without medianCpuSeconds per cell
  assert.throws(
    () =>
      parseBenchResults(
        JSON.stringify(report({ timingComparability: "cpu-seconds", cells: [cell()] })),
      ),
    /failed validation/,
  );
  // non-2 schemaVersion
  assert.throws(
    () => parseBenchResults(JSON.stringify(report({ schemaVersion: 1 }))),
    /failed validation/,
  );
});
