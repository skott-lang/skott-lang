// Tests for scripts/report-check.ts (E05-S02 AC7): the bar fixture
// matches a hand-computed answer (20% boundary passes, 10% fails,
// success-count tie-break), retries sum all attempts, malformed
// input fails closed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  armMedian,
  evaluateModel,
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
  const verdict = evaluateModel("m", {
    skott: arm([seed(10, false)], [seed(10)]),
    rt: arm([seed(100)], [seed(100)]),
    "rattle-nomcp": arm([seed(100)], [seed(100)]),
  });
  assert.equal(verdict.pass, false);
});

function passingModel(): SampleFile["models"][string] {
  return {
    skott: arm([seed(50)], [seed(50)]),
    rt: arm([seed(100)], [seed(100)]),
    "rattle-nomcp": arm([seed(100)], [seed(100)]),
  };
}

test("fail closed: a 2-of-3-model sample is malformed, never OVERALL PASS", () => {
  const sample: SampleFile = { models: { a: passingModel(), b: passingModel() } };
  assert.throws(() => evaluateSample(sample), /expected exactly 3 models/);
});

test("fail closed: mismatched (task, seed) cell sets across arms are malformed", () => {
  const shortArm: SampleFile = {
    models: {
      a: { ...passingModel(), rt: { t1: [seed(100)] } },
      b: passingModel(),
      c: passingModel(),
    },
  };
  assert.throws(() => evaluateSample(shortArm), /cell sets differ across arms/);
  const wrongTask: SampleFile = {
    models: {
      a: { ...passingModel(), "rattle-nomcp": { t1: [seed(100)], tX: [seed(100)] } },
      b: passingModel(),
      c: passingModel(),
    },
  };
  assert.throws(() => evaluateSample(wrongTask), /cell sets differ across arms/);
});

test("fail closed: missing arm and non-boolean success are malformed", () => {
  const noArm = {
    models: {
      a: { skott: passingModel().skott, rt: passingModel().rt },
      b: passingModel(),
      c: passingModel(),
    },
  } as unknown as SampleFile;
  assert.throws(() => evaluateSample(noArm), /expected arms/);
  const badSuccess: SampleFile = {
    models: {
      a: {
        ...passingModel(),
        skott: arm([{ tokens: seed(50).tokens, success: "yes" as unknown as boolean }], [seed(50)]),
      },
      b: passingModel(),
      c: passingModel(),
    },
  };
  assert.throws(() => evaluateSample(badSuccess), /success missing or not a boolean/);
});

test("CLI fail closed: 2-model and mismatched-cell files exit 3, valid exits 0", () => {
  const script = join(dirname(fileURLToPath(import.meta.url)), "report-check.ts");
  const dir = mkdtempSync(join(tmpdir(), "report-check-"));
  const run = (name: string, sample: SampleFile): { status: number | null; stderr: string } => {
    const p = join(dir, name);
    writeFileSync(p, JSON.stringify(sample));
    const r = spawnSync(process.execPath, [script, p], { encoding: "utf8" });
    return { status: r.status, stderr: r.stderr };
  };
  const two = run("two.json", { models: { a: passingModel(), b: passingModel() } });
  assert.equal(two.status, 3);
  assert.match(two.stderr, /expected exactly 3 models/);
  const mismatched = run("mismatch.json", {
    models: {
      a: { ...passingModel(), rt: { t1: [seed(100)] } },
      b: passingModel(),
      c: passingModel(),
    },
  });
  assert.equal(mismatched.status, 3);
  assert.match(mismatched.stderr, /cell sets differ/);
  const valid = run("valid.json", SAMPLE);
  assert.equal(valid.status, 0);
});
