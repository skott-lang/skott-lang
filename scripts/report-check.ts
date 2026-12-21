// Benchmark bar computation (E05-S02 AC7 metric, E05-S08/E05-S09
// report): computes the pre-registered bar from a results sample
// file and prints PASS/FAIL per model and overall.
//
// Usage: node scripts/report-check.ts <sample.json>
// Exit: 0 = overall PASS, 1 = overall FAIL (bar missed),
//       3 = malformed input (fail closed).
//
// Metric (PREREG.md): total tokens per seed =
//   inputUncached + cacheWrite + cacheRead + output + reasoning
// (retried attempts: every attempt's buckets are summed, never
// dropped). Per (model, arm): median over tasks of the per-task
// median over seeds. A model PASSes when the skott median is at
// least 20% below both the rt and rattle-nomcp medians AND the
// skott success count over all (task, seed) cells is not lower
// than either comparator's. Overall PASS needs >= 2 models PASS.
// The input set itself is validated first (fail closed, exit 3):
// exactly 3 models, exactly the three arms per model, and identical
// (task, seed) cell sets across a model's arms — a missing model,
// arm or cell is malformed input, never silently a pass.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export interface TokenBuckets {
  inputUncached: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
  reasoning: number;
}

export interface SeedRecord {
  tokens?: TokenBuckets;
  attempts?: TokenBuckets[];
  success: boolean;
}

export type ArmResults = Record<string, SeedRecord[]>;

export interface ModelResults {
  skott: ArmResults;
  rt: ArmResults;
  "rattle-nomcp": ArmResults;
}

export interface SampleFile {
  models: Record<string, ModelResults>;
}

export const TOKEN_BUCKETS: (keyof TokenBuckets)[] = [
  "inputUncached",
  "cacheWrite",
  "cacheRead",
  "output",
  "reasoning",
];

export function totalTokens(record: SeedRecord): number {
  const parts = record.attempts ?? (record.tokens !== undefined ? [record.tokens] : undefined);
  if (parts === undefined || parts.length === 0) {
    throw new Error("seed record has neither tokens nor attempts");
  }
  let total = 0;
  for (const part of parts) {
    for (const bucket of TOKEN_BUCKETS) {
      const v = part[bucket];
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
        throw new Error(`token bucket ${bucket} missing or invalid: ${JSON.stringify(v)}`);
      }
      total += v;
    }
  }
  return total;
}

export function median(values: number[]): number {
  if (values.length === 0) throw new Error("median of empty list");
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/** Median over tasks of per-task median total tokens for one arm. */
export function armMedian(arm: ArmResults): number {
  const perTask: number[] = [];
  for (const task of Object.keys(arm).sort()) {
    const seeds = arm[task] ?? [];
    if (seeds.length === 0) throw new Error(`task ${task} has no seeds`);
    perTask.push(median(seeds.map(totalTokens)));
  }
  if (perTask.length === 0) throw new Error("arm has no tasks");
  return median(perTask);
}

export function successCount(arm: ArmResults): number {
  let n = 0;
  for (const task of Object.keys(arm)) {
    for (const seed of arm[task] ?? []) {
      if (seed.success) n++;
    }
  }
  return n;
}

export interface ModelVerdict {
  model: string;
  skottMedian: number;
  rtMedian: number;
  rattleNomcpMedian: number;
  reductionVsRt: number;
  reductionVsRattleNomcp: number;
  skottSuccess: number;
  rtSuccess: number;
  rattleNomcpSuccess: number;
  pass: boolean;
}

/** The pre-registered experiment shape (PREREG.md statement 3):
 *  exactly 3 models, each with exactly the three barred arms. */
export const EXPECTED_MODEL_COUNT = 3;
export const EXPECTED_ARMS: (keyof ModelResults)[] = ["skott", "rt", "rattle-nomcp"];

/** Ordered `(task, seedIndex)` cell ids of one arm. Seed identity is
 *  positional: index i in every arm is the same pre-registered seed. */
export function cellSet(arm: ArmResults): string[] {
  const cells: string[] = [];
  for (const task of Object.keys(arm).sort()) {
    const seeds = arm[task] ?? [];
    for (let i = 0; i < seeds.length; i++) cells.push(`${task}#${i}`);
  }
  return cells;
}

/** Fail closed over an unvalidated input set: a verdict is computed
 *  only when every arm of a model carries the identical (task, seed)
 *  cell set. Missing models, arms, tasks or seeds are malformed
 *  input (the caller maps this throw to exit 3), never a pass. */
export function validateModelShape(model: string, results: ModelResults): void {
  if (typeof results !== "object" || results === null) {
    throw new Error(`model ${model}: results missing`);
  }
  const arms = Object.keys(results).sort();
  const wantArms = [...EXPECTED_ARMS].sort();
  if (JSON.stringify(arms) !== JSON.stringify(wantArms)) {
    throw new Error(
      `model ${model}: expected arms ${wantArms.join(",")} (missing/extra arm is malformed), found ${arms.join(",") || "(none)"}`,
    );
  }
  let reference: string[] | undefined;
  for (const armName of EXPECTED_ARMS) {
    const arm = results[armName];
    if (typeof arm !== "object" || arm === null || Object.keys(arm).length === 0) {
      throw new Error(`model ${model} arm ${armName}: no tasks`);
    }
    for (const task of Object.keys(arm).sort()) {
      const seeds = arm[task];
      if (!Array.isArray(seeds) || seeds.length === 0) {
        throw new Error(`model ${model} arm ${armName} task ${task}: no seeds`);
      }
      for (let i = 0; i < seeds.length; i++) {
        const seed = seeds[i];
        if (typeof seed !== "object" || seed === null || typeof seed.success !== "boolean") {
          throw new Error(
            `model ${model} arm ${armName} task ${task} seed ${i}: success missing or not a boolean`,
          );
        }
      }
    }
    const cells = cellSet(arm);
    if (reference === undefined) {
      reference = cells;
    } else if (JSON.stringify(cells) !== JSON.stringify(reference)) {
      throw new Error(
        `model ${model}: (task, seed) cell sets differ across arms: ` +
          `${EXPECTED_ARMS[0]}=${reference.join(",")} vs ${armName}=${cells.join(",")}`,
      );
    }
  }
}

export function validateExperimentShape(sample: SampleFile): void {
  if (typeof sample.models !== "object" || sample.models === null) {
    throw new Error("sample.models missing");
  }
  const models = Object.keys(sample.models).sort();
  if (models.length !== EXPECTED_MODEL_COUNT) {
    throw new Error(
      `expected exactly ${EXPECTED_MODEL_COUNT} models (PREREG.md statement 3), found ${models.length}: ${models.join(",") || "(none)"}`,
    );
  }
  for (const model of models) {
    validateModelShape(model, sample.models[model] ?? ({} as ModelResults));
  }
}

export function evaluateModel(model: string, results: ModelResults): ModelVerdict {
  validateModelShape(model, results);
  const skottMedian = armMedian(results.skott);
  const rtMedian = armMedian(results.rt);
  const rattleNomcpMedian = armMedian(results["rattle-nomcp"]);
  const skottSuccess = successCount(results.skott);
  const rtSuccess = successCount(results.rt);
  const rattleNomcpSuccess = successCount(results["rattle-nomcp"]);
  const reductionVsRt = 1 - skottMedian / rtMedian;
  const reductionVsRattleNomcp = 1 - skottMedian / rattleNomcpMedian;
  // Epsilon: 1 - 100/125 is 0.19999999999999996 in binary floating
  // point, but the hand-computed reduction is exactly 20%, which
  // must pass. Tolerance 1e-9 is far below any measured margin.
  const pass =
    reductionVsRt >= 0.2 - 1e-9 &&
    reductionVsRattleNomcp >= 0.2 - 1e-9 &&
    skottSuccess >= rtSuccess &&
    skottSuccess >= rattleNomcpSuccess;
  return {
    model,
    skottMedian,
    rtMedian,
    rattleNomcpMedian,
    reductionVsRt,
    reductionVsRattleNomcp,
    skottSuccess,
    rtSuccess,
    rattleNomcpSuccess,
    pass,
  };
}

export function evaluateSample(sample: SampleFile): {
  verdicts: ModelVerdict[];
  overallPass: boolean;
} {
  validateExperimentShape(sample);
  const verdicts = Object.keys(sample.models)
    .sort()
    .map((model) => evaluateModel(model, sample.models[model] ?? ({} as ModelResults)));
  const passes = verdicts.filter((v) => v.pass).length;
  return { verdicts, overallPass: passes >= 2 };
}

export function main(argv: string[]): number {
  const path = argv[0];
  if (path === undefined) {
    console.error("[report-check] usage: report-check.ts <sample.json>");
    return 3;
  }
  let sample: SampleFile;
  try {
    sample = JSON.parse(readFileSync(path, "utf8")) as SampleFile;
    if (typeof sample.models !== "object" || sample.models === null) {
      throw new Error("sample.models missing");
    }
    const { verdicts, overallPass } = evaluateSample(sample);
    for (const v of verdicts) {
      console.log(
        `MODEL ${v.model} pass=${v.pass} skottMedian=${v.skottMedian} rtMedian=${v.rtMedian} ` +
          `nomcpMedian=${v.rattleNomcpMedian} reductionVsRt=${v.reductionVsRt.toFixed(4)} ` +
          `reductionVsNomcp=${v.reductionVsRattleNomcp.toFixed(4)} ` +
          `success skott=${v.skottSuccess} rt=${v.rtSuccess} nomcp=${v.rattleNomcpSuccess}`,
      );
    }
    console.log(
      `OVERALL ${overallPass ? "PASS" : "FAIL"} modelsPass=${verdicts.filter((v) => v.pass).length}/${verdicts.length}`,
    );
    return overallPass ? 0 : 1;
  } catch (error) {
    console.error(`[report-check] cannot evaluate ${path}: ${(error as Error).message}`);
    return 3;
  }
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exit(main(process.argv.slice(2)));
}
