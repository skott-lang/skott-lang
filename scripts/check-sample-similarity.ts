// E05-S10 AC4 / E05-S02 AC3: no bench-tasks task may be a copy of a
// bench-samples sample program. Similarity is token-shingle
// (5 consecutive word tokens) Jaccard over normalized source text.
//
// Threshold: SIMILARITY_THRESHOLD = 0.5. A pair scoring at or above
// the threshold FAILS (too similar to be an independent task).
// Fixed here, before any task exists, per E05-S02 AC3 ("a threshold
// fixed in the PR that adds the script"). The PRD's E05-S02 wording
// says "under a threshold fixed in the PR that adds the script";
// 0.5 on 5-token shingles is deliberately strict for short CLI
// programs: boilerplate-matched but independently written programs
// of 100+ lines score well under it, while a renamed copy scores 1.
//
// Usage: node scripts/check-sample-similarity.ts [samplesDir] [tasksDir]
//   samplesDir  default bench-samples/
//   tasksDir    default bench-tasks/
// Exit: 0 = every pair under threshold (including PASS-by-vacuity
//       when bench-tasks/ is absent or has no comparable files),
//       1 = a pair at/above threshold (listed), 3 = samplesDir
//       missing or holding no comparable files (fail closed: AC4
//       cannot be verified over zero samples — never PASS over
//       zero comparisons when the sample set itself is empty).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

export const SIMILARITY_THRESHOLD = 0.5;
export const SHINGLE_SIZE = 5;

export interface SourceFile {
  path: string;
  text: string;
}

/** Word tokens: lowercase alphanumeric runs. */
export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

/** Set of k-token shingles; fewer than k tokens form one shingle. */
export function shingles(tokens: string[], k: number = SHINGLE_SIZE): Set<string> {
  const out = new Set<string>();
  if (tokens.length === 0) return out;
  if (tokens.length < k) {
    out.add(tokens.join(" "));
    return out;
  }
  for (let i = 0; i + k <= tokens.length; i++) {
    out.add(tokens.slice(i, i + k).join(" "));
  }
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export interface PairScore {
  sample: string;
  task: string;
  score: number;
}

/** Pure core: score every (sample, task) pair. */
export function compareSources(samples: SourceFile[], tasks: SourceFile[]): PairScore[] {
  const sampleShingles = samples.map((s) => ({ path: s.path, set: shingles(tokenize(s.text)) }));
  const scores: PairScore[] = [];
  for (const sample of sampleShingles) {
    for (const task of tasks) {
      scores.push({
        sample: sample.path,
        task: task.path,
        score: jaccard(sample.set, shingles(tokenize(task.text))),
      });
    }
  }
  return scores;
}

function collectSources(dir: string): SourceFile[] {
  if (!existsSync(dir)) return [];
  const files: SourceFile[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const full = join(current, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (/\.(rt|skott|md)$/.test(entry)) {
        files.push({ path: relative(dir, full), text: readFileSync(full, "utf8") });
      }
    }
  };
  walk(dir);
  return files;
}

export function main(argv: string[]): number {
  const samplesDir = argv[0] ?? "bench-samples";
  const tasksDir = argv[1] ?? "bench-tasks";
  if (!existsSync(samplesDir)) {
    console.error(`check-sample-similarity: samples dir not found: ${samplesDir} (fail closed)`);
    return 3;
  }
  const samples = collectSources(samplesDir);
  const tasks = collectSources(tasksDir);
  if (samples.length === 0) {
    console.error(
      `check-sample-similarity: no comparable files under ${samplesDir} ` +
        `(fail closed: AC4 cannot be verified over zero samples, tasks found: ${tasks.length})`,
    );
    return 3;
  }
  if (tasks.length === 0) {
    console.log(
      `check-sample-similarity: PASS-by-vacuity - no comparable files under ${tasksDir} ` +
        `(absent or empty); no sample/task pairs exist to compare ` +
        `(samples found: ${samples.length})`,
    );
    return 0;
  }
  const scores = compareSources(samples, tasks);
  if (scores.length === 0) {
    console.error("check-sample-similarity: 0 pair(s) compared (fail closed)");
    return 3;
  }
  let failures = 0;
  for (const pair of scores) {
    const verdict = pair.score >= SIMILARITY_THRESHOLD ? "FAIL" : "ok";
    if (pair.score >= SIMILARITY_THRESHOLD) failures++;
    console.log(
      `${verdict} similarity=${pair.score.toFixed(3)} threshold=${SIMILARITY_THRESHOLD} ` +
        `sample=${pair.sample} task=${pair.task}`,
    );
  }
  if (failures > 0) {
    console.log(`check-sample-similarity: FAIL - ${failures} pair(s) at/above threshold`);
    return 1;
  }
  console.log(
    `check-sample-similarity: PASS - all ${scores.length} pair(s) under threshold ${SIMILARITY_THRESHOLD}`,
  );
  return 0;
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exit(main(process.argv.slice(2)));
}
