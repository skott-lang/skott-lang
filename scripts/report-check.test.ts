// Tests for scripts/report-check.ts (E05-S02 AC7): the bar fixture
// matches a hand-computed answer (20% boundary passes, 10% fails,
// success-count tie-break), retries sum all attempts, malformed
// input fails closed.
import assert from "node:assert/strict";
import test from "node:test";
import {
  armMedian,
  evaluateSample,
  median,
  totalTokens,
  type ArmResults,
  type SampleFile,
  type SeedRecord,
} from "./report-check.ts";

function seed(total: number, success = true): SeedRecord {
  return {
    tokens: { inputUncached: total, cacheWrite: 0, cacheRead: 0, output: 0, reasoning: 0 },
    success,
  };
}

function arm(t1: SeedRecord[], t2: SeedRecord[]): ArmResults {
  return { t1, t2 };
}

// Hand computation:
//  A: skott medians t1=100 (80,100,120), t2=100 (90,110) -> 100
//     rt medians t1=125, t2=125 -> 125; reduction 1-100/125 = 0.20
//     nomcp 125 -> 0.20; success skott=5 rt=5 nomcp=4 -> PASS (boundary)
//  B: skott 50 vs rt/nomcp 100 -> reductions 0.50 -> PASS
//  C: skott 90 vs rt/nomcp 100 -> reductions 0.10 -> FAIL
// Overall: 2 of 3 models pass -> PASS.
const SAMPLE: SampleFile = {
  models: {
    "model-a": {
      skott: arm([seed(80), seed(100), seed(120)], [seed(90), seed(110)]),
      rt: arm([seed(100), seed(125), seed(150)], [seed(125), seed(125)]),
      "rattle-nomcp": arm([seed(125), seed(125), seed(125)], [seed(125, false), seed(125)]),
    },
    "model-b": {
      skott: arm([seed(50)], [seed(50)]),
      rt: arm([seed(100)], [seed(100)]),
      "rattle-nomcp": arm([seed(100)], [seed(100)]),
    },
    "model-c": {
      skott: arm([seed(90)], [seed(90)]),
      rt: arm([seed(100)], [seed(100)]),
      "rattle-nomcp": arm([seed(100)], [seed(100)]),
    },
  },
};

test("median: odd, even, empty throws", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.throws(() => median([]));
});

test("totalTokens sums buckets and all retry attempts", () => {
  assert.equal(
    totalTokens({
      tokens: { inputUncached: 10, cacheWrite: 2, cacheRead: 3, output: 4, reasoning: 1 },
      success: true,
    }),
    20,
  );
  assert.equal(
    totalTokens({
      attempts: [
        { inputUncached: 10, cacheWrite: 0, cacheRead: 0, output: 0, reasoning: 0 },
        { inputUncached: 5, cacheWrite: 0, cacheRead: 0, output: 0, reasoning: 0 },
      ],
      success: true,
    }),
    15,
  );
  assert.throws(() => totalTokens({ success: true }));
});

test("armMedian is median over tasks of per-task seed medians", () => {
  assert.equal(armMedian(SAMPLE.models["model-a"]?.skott ?? {}), 100);
  assert.equal(armMedian(SAMPLE.models["model-a"]?.rt ?? {}), 125);
});

test("hand-computed bar: A passes at exactly 20%, B passes, C fails; overall PASS", () => {
  const { verdicts, overallPass } = evaluateSample(SAMPLE);
  assert.equal(overallPass, true);
  const byModel = new Map(verdicts.map((v) => [v.model, v]));
  const a = byModel.get("model-a");
  assert.equal(a?.pass, true);
  assert.ok(Math.abs((a?.reductionVsRt ?? 0) - 0.2) < 1e-12);
  assert.equal(a?.skottSuccess, 5);
  assert.equal(a?.rattleNomcpSuccess, 4);
  assert.equal(byModel.get("model-b")?.pass, true);
  assert.equal(byModel.get("model-c")?.pass, false);
});

test("success tie-break: fewer skott successes than rt fails the model", () => {
  const sample: SampleFile = {
    models: {
      m: {
        skott: arm([seed(10, false)], [seed(10)]),
        rt: arm([seed(100)], [seed(100)]),
        "rattle-nomcp": arm([seed(100)], [seed(100)]),
      },
    },
  };
  assert.equal(evaluateSample(sample).verdicts[0]?.pass, false);
});
