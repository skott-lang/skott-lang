import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  BENCH_SCHEMA_VERSION,
  BenchReportSchema,
  BenchResultSchema,
  ToolchainPinsSchema,
  benchReportJsonSchema,
  benchResultJsonSchema,
  type BenchReport,
  type BenchResult,
} from "../src/index.ts";

// Keep these examples byte-equal to the generator's (bench-snapshot.json);
// the snapshot test below fails if either side drifts.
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

const exampleResult: BenchResult = {
  schemaVersion: BENCH_SCHEMA_VERSION,
  resultId: "run-1",
  taskId: "task-a",
  arm: "verus",
  modelSnapshotId: "model-2026-01-01",
  seed: 0,
  status: "succeeded",
  success: true,
  failureReasons: [],
  startedAt: "2026-12-21T00:00:00.000Z",
  endedAt: "2026-12-21T00:01:00.000Z",
  wall: { llmWaitMs: 1000, toolTimeMs: 2000 },
  hostLoad: { loadAverage1m: 1.5, loadAverage5m: 1.2, loadAverage15m: 1.0, thresholdLoad1m: 4 },
  timingBasis: "wall",
  tokens,
  runHost: "r141",
  buildHost: "r38",
  toolchain: pins,
  harnessCommit: "a".repeat(40),
  skottVersion: "0.1.0",
  compilerRev: "b".repeat(40),
  grammarTag: "grammar-v1",
};

const exampleReport: BenchReport = {
  schemaVersion: BENCH_SCHEMA_VERSION,
  tag: "bench-v1",
  generatedAt: "2026-12-21T00:02:00.000Z",
  runHost: "r141",
  buildHost: "r38",
  toolchain: pins,
  timingComparability: "wall",
  cells: [
    {
      taskId: "task-a",
      arm: "verus",
      modelSnapshotId: "model-2026-01-01",
      seeds: 3,
      successCount: 2,
      medianTotalTokens: 138,
      minTotalTokens: 100,
      maxTotalTokens: 200,
      medianTokens: tokens,
      medianWall: { llmWaitMs: 1000, toolTimeMs: 2000 },
      medianCpuSeconds: 12.5,
    },
  ],
  failures: [
    {
      resultId: "run-2",
      taskId: "task-a",
      arm: "verus",
      modelSnapshotId: "model-2026-01-01",
      seed: 1,
      status: "failed",
      reasons: ["proof failed"],
    },
  ],
};

test("AC4: BenchResult parses with every required field; each required field is enforced", () => {
  assert.ok(BenchResultSchema.safeParse(exampleResult).success);
  const required = [
    "runHost",
    "buildHost",
    "toolchain",
    "harnessCommit",
    "skottVersion",
    "compilerRev",
    "grammarTag",
    "tokens",
    "wall",
    "timingBasis",
    "schemaVersion",
    "hostLoad",
  ] as const;
  for (const field of required) {
    const copy: Record<string, unknown> = {
      ...(exampleResult as unknown as Record<string, unknown>),
    };
    delete copy[field];
    assert.equal(BenchResultSchema.safeParse(copy).success, false, `${field} must be required`);
  }
  assert.equal(
    BenchResultSchema.safeParse({ ...exampleResult, harnessCommit: "main" }).success,
    false,
    "branch name is not a commit",
  );
  assert.equal(
    BenchResultSchema.safeParse({ ...exampleResult, compilerRev: "abc" }).success,
    false,
    "short rev rejected",
  );
  assert.equal(
    BenchResultSchema.safeParse({ ...exampleResult, surprise: true }).success,
    false,
    "strict object",
  );
  assert.equal(
    BenchResultSchema.safeParse({ ...exampleResult, tokens: { ...tokens, totalTokens: 999 } })
      .success,
    false,
    "total must equal bucket sum",
  );
  assert.equal(
    BenchResultSchema.safeParse({ ...exampleResult, arm: "python" }).success,
    false,
    "closed arm enum",
  );
});

test("AC3: cpu-seconds basis requires hostLoad above threshold AND cpuSeconds; wall basis forbids above-threshold load", () => {
  const loaded = {
    ...exampleResult,
    timingBasis: "cpu-seconds" as const,
    cpuSeconds: 12.5,
    hostLoad: { loadAverage1m: 8.0, loadAverage5m: 6.0, loadAverage15m: 5.0, thresholdLoad1m: 4 },
  };
  assert.ok(BenchResultSchema.safeParse(loaded).success, "loaded + cpuSeconds + hostLoad parses");
  const { cpuSeconds: _drop, ...noCpu } = loaded;
  // HIGH-2 regression: a wall-basis result with NO hostLoad at all must not parse as comparable.
  const { hostLoad: _dropWall, ...wallNoLoad } = exampleResult;
  assert.equal(
    BenchResultSchema.safeParse(wallNoLoad).success,
    false,
    "wall basis without hostLoad rejected (evidence is required, never optional)",
  );
  assert.equal(
    BenchResultSchema.safeParse(noCpu).success,
    false,
    "cpu-seconds basis without cpuSeconds rejected",
  );
  const { hostLoad: _drop2, ...noLoad } = loaded;
  assert.equal(
    BenchResultSchema.safeParse(noLoad).success,
    false,
    "cpu-seconds basis without hostLoad rejected",
  );
  assert.equal(
    BenchResultSchema.safeParse({ ...loaded, hostLoad: { ...loaded.hostLoad, loadAverage1m: 4 } })
      .success,
    false,
    "load exactly at threshold is not above it",
  );
  assert.equal(
    BenchResultSchema.safeParse({
      ...exampleResult,
      hostLoad: { loadAverage1m: 9, loadAverage5m: 9, loadAverage15m: 9, thresholdLoad1m: 4 },
    }).success,
    false,
    "wall basis with above-threshold load rejected",
  );
});

test("AC4/AC5 consistency: success/status/reasons agree; failures must carry reasons", () => {
  assert.equal(BenchResultSchema.safeParse({ ...exampleResult, success: false }).success, false);
  assert.equal(
    BenchResultSchema.safeParse({ ...exampleResult, failureReasons: ["x"] }).success,
    false,
  );
  const failed = {
    ...exampleResult,
    status: "failed" as const,
    success: false,
    failureReasons: [],
  };
  assert.equal(
    BenchResultSchema.safeParse(failed).success,
    false,
    "failed run with no reasons rejected",
  );
  assert.ok(BenchResultSchema.safeParse({ ...failed, failureReasons: ["proof failed"] }).success);
});

test("AC1/AC6 pins: ToolchainPins requires verus+rust+z3 versions and 64-hex sha256s", () => {
  assert.ok(ToolchainPinsSchema.safeParse(pins).success);
  assert.equal(
    ToolchainPinsSchema.safeParse({ ...pins, z3: { version: "4.16.0" } }).success,
    false,
    "z3 sha256 required",
  );
  assert.equal(
    ToolchainPinsSchema.safeParse({ ...pins, verus: { ...pins.verus, binarySha256: "XYZ" } })
      .success,
    false,
    "non-hex sha256 rejected",
  );
  assert.equal(
    ToolchainPinsSchema.safeParse({ ...pins, rust: { ...pins.rust, rustcSha256: "A".repeat(64) } })
      .success,
    false,
    "uppercase sha256 rejected",
  );
});

test("AC5: BenchReport parses; cell min<=median<=max and successCount<=seeds enforced; failures carry reasons", () => {
  assert.ok(BenchReportSchema.safeParse(exampleReport).success);
  const badMedian = structuredClone(exampleReport);
  badMedian.cells[0]!.medianTotalTokens = 500;
  assert.equal(BenchReportSchema.safeParse(badMedian).success, false, "median above max rejected");
  const badCount = structuredClone(exampleReport);
  badCount.cells[0]!.successCount = 99;
  assert.equal(BenchReportSchema.safeParse(badCount).success, false);
  const noReasons = structuredClone(exampleReport);
  noReasons.failures[0]!.reasons = [];
  assert.equal(
    BenchReportSchema.safeParse(noReasons).success,
    false,
    "failure without reasons rejected",
  );
  assert.equal(
    BenchReportSchema.safeParse({ ...exampleReport, timingComparability: "wall-ish" }).success,
    false,
  );
  // BenchCell CPU aggregate: cpu-seconds/mixed reports must carry medianCpuSeconds per cell.
  const cpuReport = {
    ...structuredClone(exampleReport),
    timingComparability: "cpu-seconds" as const,
  };
  assert.ok(
    BenchReportSchema.safeParse(cpuReport).success,
    "cpu-seconds report with medianCpuSeconds per cell parses",
  );
  const noCpuCell = structuredClone(cpuReport);
  delete (noCpuCell.cells[0] as unknown as Record<string, unknown>).medianCpuSeconds;
  assert.equal(
    BenchReportSchema.safeParse(noCpuCell).success,
    false,
    "cpu-seconds report without medianCpuSeconds rejected",
  );
  const mixedReport = { ...structuredClone(cpuReport), timingComparability: "mixed" as const };
  assert.equal(BenchReportSchema.safeParse(mixedReport).success, true);
  assert.equal(
    BenchReportSchema.safeParse({
      ...mixedReport,
      cells: [{ ...mixedReport.cells[0]!, medianCpuSeconds: undefined }],
    }).success,
    false,
    "mixed report without medianCpuSeconds rejected",
  );
});

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, stable((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

test("AC5 snapshot + version bump: JSON schemas and examples match bench-snapshot.json; adding a field without a BENCH_SCHEMA_VERSION bump fails here", () => {
  const path = join(dirname(fileURLToPath(import.meta.url)), "bench-snapshot.json");
  const snapshot = JSON.parse(readFileSync(path, "utf8")) as {
    BENCH_SCHEMA_VERSION: number;
    benchResultJsonSchema: unknown;
    benchReportJsonSchema: unknown;
    exampleBenchResult: unknown;
    exampleBenchReport: unknown;
  };
  // Independent literal pin (AC5 bump gate): regenerating the snapshot without
  // bumping BENCH_SCHEMA_VERSION must fail, so the expected version is pinned
  // here as a literal that BOTH the constant and the snapshot are compared to.
  // A deliberate schema change updates all three together (const, snapshot, this literal).
  const EXPECTED_BENCH_SCHEMA_VERSION = 2;
  assert.equal(
    BENCH_SCHEMA_VERSION,
    EXPECTED_BENCH_SCHEMA_VERSION,
    "BENCH_SCHEMA_VERSION must equal the test-pinned literal (bump const+snapshot+literal together)",
  );
  assert.equal(
    snapshot.BENCH_SCHEMA_VERSION,
    EXPECTED_BENCH_SCHEMA_VERSION,
    "snapshot version must equal the test-pinned literal",
  );
  assert.equal(
    snapshot.BENCH_SCHEMA_VERSION,
    BENCH_SCHEMA_VERSION,
    "snapshot version must equal BENCH_SCHEMA_VERSION (bump both together)",
  );
  assert.equal(exampleResult.schemaVersion, BENCH_SCHEMA_VERSION);
  assert.equal(exampleReport.schemaVersion, BENCH_SCHEMA_VERSION);
  assert.deepEqual(
    stable(benchResultJsonSchema()),
    stable(snapshot.benchResultJsonSchema),
    "BenchResult schema changed: re-accept snapshot AND bump BENCH_SCHEMA_VERSION",
  );
  assert.deepEqual(
    stable(benchReportJsonSchema()),
    stable(snapshot.benchReportJsonSchema),
    "BenchReport schema changed: re-accept snapshot AND bump BENCH_SCHEMA_VERSION",
  );
  assert.deepEqual(stable(exampleResult), stable(snapshot.exampleBenchResult));
  assert.deepEqual(stable(exampleReport), stable(snapshot.exampleBenchReport));
});
