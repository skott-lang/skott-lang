// Bench-task corpus checker (E05-S02 AC1, AC1a, AC2a, AC3):
//   AC1  exactly 5 tasks; each has spec.md, hidden-tests/ with
//        >=1 happy, >=1 boundary, >=1 invalid case; >=3 contract
//        shapes across tasks; reference source within maxTaskLines.
//   AC1a contracts/{skott,rt,verus} exist per task, list the same
//        clause ids, and their sha256 hashes match bench/manifest.json.
//   AC2a guides/skott.md is regenerated from docs/grammar-coverage.md;
//        manifest guidePins (bytes+sha256) match the committed guides.
//   AC3  token-shingle Jaccard (threshold from
//        scripts/check-sample-similarity.ts) of every reference
//        source against corpus/programs/ and bench-samples/ stays
//        under threshold.
//   AC2 gate: no task uses an I/O primitive FAILed in
//        docs/gates/M4-io-probe.md (scripts/check-io-primitives.ts).
//
// Usage: node scripts/check-bench-tasks.ts [benchTasksDir]
// Exit: 0 = all checks pass, 1 = a check failed (listed),
//       3 = inputs missing/unreadable (fail closed).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import {
  compareSources,
  SIMILARITY_THRESHOLD,
  type SourceFile,
} from "./check-sample-similarity.ts";
import { checkTasksAgainstGate, parseIoProbeGate } from "./check-io-primitives.ts";
import { generateSkottGuide } from "./gen-skott-guide.ts";
import { parseCases } from "./run-hidden-tests.ts";

const CONTRACT_FILES: Record<string, string> = {
  skott: "skott.skott",
  rt: "rt.rt",
  verus: "verus.rs",
};

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Machine-readable clause labels in occurrence order, per arm syntax:
 *  - skott: named ensures `ensures c1: <expr>;` (contract-subset row 8)
 *  - rt:    labelled ensures `ensures c1 { <expr> }`
 *  - verus: a whole-line `// C1` label immediately inside the ensures
 *    list, attached to the clause it precedes
 *  Header prose mentions (column-0 `// C1: ...`) are NOT labels and are
 *  ignored, so a dropped or mislabelled clause changes this sequence
 *  even when the prose header still lists the id. */
export function machineClauseIds(text: string, arm: string): string[] {
  const ids: string[] = [];
  if (arm === "verus") {
    for (const m of text.matchAll(/^[ \t]*\/\/\s*(C\d+)\s*$/gm)) ids.push(m[1] ?? "");
    return ids;
  }
  for (const m of text.matchAll(/ensures\s+(c\d+)\s*[:{]/g)) {
    ids.push((m[1] ?? "").toUpperCase());
  }
  return ids;
}

function collect(dir: string, exts: RegExp): SourceFile[] {
  if (!existsSync(dir)) return [];
  const out: SourceFile[] = [];
  const walk = (cur: string): void => {
    for (const entry of readdirSync(cur)) {
      const full = join(cur, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (exts.test(entry)) {
        out.push({ path: relative(dir, full), text: readFileSync(full, "utf8") });
      }
    }
  };
  walk(dir);
  return out;
}

export function main(argv: string[]): number {
  const root = argv[0] ?? "bench-tasks";
  const problems: string[] = [];
  const fail = (msg: string): void => {
    problems.push(msg);
  };

  if (!existsSync(root)) {
    console.error(`[check-bench-tasks] tasks dir not found: ${root} (fail closed)`);
    return 3;
  }
  let manifest: {
    maxTaskLines?: number;
    guidePins?: Record<string, { bytes: number; sha256: string }>;
    contractHashes?: Record<string, Record<string, string>>;
  };
  try {
    manifest = JSON.parse(readFileSync("bench/manifest.json", "utf8")) as typeof manifest;
  } catch (error) {
    console.error(
      `[check-bench-tasks] bench/manifest.json unreadable: ${(error as Error).message}`,
    );
    return 3;
  }
  const maxTaskLines = manifest.maxTaskLines ?? 300;

  const taskIds = readdirSync(root)
    .filter((n) => statSync(join(root, n)).isDirectory())
    .filter((n) => existsSync(join(root, n, "spec.md")))
    .sort();
  if (taskIds.length !== 5) {
    fail(`expected exactly 5 tasks, found ${taskIds.length}: ${taskIds.join(", ") || "(none)"}`);
  }

  const shapes = new Set<string>();
  const taskSources: SourceFile[] = [];
  for (const task of taskIds) {
    const dir = join(root, task);
    // AC1: hidden tests with >=1 case per category.
    const casesPath = join(dir, "hidden-tests", "cases.json");
    if (!existsSync(casesPath)) {
      fail(`${task}: hidden-tests/cases.json missing`);
    } else {
      try {
        const file = parseCases(readFileSync(casesPath, "utf8"));
        shapes.add(file.shape);
        const categories = new Set(file.cases.map((c) => c.category));
        for (const required of ["happy", "boundary", "invalid"]) {
          if (!categories.has(required)) {
            fail(`${task}: no ${required} hidden-test case`);
          }
        }
      } catch (error) {
        fail(`${task}: cases.json malformed: ${(error as Error).message}`);
      }
    }
    // AC1: prompts for all four arms.
    for (const arm of ["skott", "rt", "rattle-nomcp", "verus"]) {
      if (!existsSync(join(dir, "prompts", `${arm}.md`))) {
        fail(`${task}: prompts/${arm}.md missing`);
      }
    }
    // AC1a: three contracts, same clause ids, hashes in manifest.
    const contractText: Record<string, string> = {};
    for (const [arm, name] of Object.entries(CONTRACT_FILES)) {
      const p = join(dir, "contracts", name);
      if (!existsSync(p)) {
        fail(`${task}: contracts/${name} missing`);
        continue;
      }
      contractText[arm] = readFileSync(p, "utf8");
      const want = manifest.contractHashes?.[task]?.[arm];
      if (want === undefined) {
        fail(`${task}: contractHashes[${arm}] missing from bench/manifest.json`);
      } else if (sha256(contractText[arm]) !== want) {
        fail(`${task}: contract hash mismatch for ${arm} (manifest stale)`);
      }
    }
    const arms = Object.keys(contractText);
    if (arms.length === 3) {
      const reference = machineClauseIds(contractText["skott"] ?? "", "skott");
      const contiguous = reference.map((_, i) => `C${i + 1}`);
      if (JSON.stringify(reference) !== JSON.stringify(contiguous)) {
        fail(
          `${task}: skott clause labels are not the contiguous sequence ` +
            `${contiguous.join(",")} (found ${reference.join(",") || "none"}; ` +
            `a dropped/duplicated/unlabelled ensures clause fails here)`,
        );
      }
      for (const arm of arms) {
        const ids = machineClauseIds(contractText[arm] ?? "", arm);
        if (JSON.stringify(ids) !== JSON.stringify(reference)) {
          fail(
            `${task}: clause labels differ: skott=${reference.join(",")} ${arm}=${ids.join(",")}`,
          );
        }
      }
    }
    // AC1: reference source within maxTaskLines.
    const refRt = join(dir, "reference", "rt", "src", "main.rt");
    if (!existsSync(refRt)) {
      fail(`${task}: reference/rt/src/main.rt missing`);
    } else {
      const lines = readFileSync(refRt, "utf8").split("\n").length - 1;
      if (lines > maxTaskLines) {
        fail(`${task}: reference main.rt has ${lines} lines > maxTaskLines ${maxTaskLines}`);
      }
    }
    // AC3 scope: every reference source of every arm, verus .rs included.
    taskSources.push(...collect(join(dir, "reference"), /\.(rt|skott|rs)$/));
  }
  if (shapes.size < 3) {
    fail(`contract shapes across tasks = ${shapes.size} (<3): ${[...shapes].join(", ")}`);
  }

  // AC2a: skott guide regenerated from the grammar table; guide pins.
  try {
    const table = readFileSync("docs/grammar-coverage.md", "utf8");
    const guidePath = join(root, "guides", "skott.md");
    if (!existsSync(guidePath)) {
      fail("guides/skott.md missing");
    } else if (readFileSync(guidePath, "utf8") !== generateSkottGuide(table)) {
      fail("guides/skott.md differs from regeneration from docs/grammar-coverage.md");
    }
  } catch (error) {
    console.error(`[check-bench-tasks] grammar table unreadable: ${(error as Error).message}`);
    return 3;
  }
  for (const stem of ["skott", "rt", "verus"]) {
    const p = join(root, "guides", `${stem}.md`);
    if (!existsSync(p)) {
      fail(`guides/${stem}.md missing`);
      continue;
    }
    const text = readFileSync(p, "utf8");
    if (/\{\{#include\s+\S+\}\}/.test(text)) {
      fail(`guides/${stem}.md contains an unexpanded mdBook {{#include}} placeholder`);
    }
    const pin = manifest.guidePins?.[stem];
    if (pin === undefined) {
      fail(`guidePins.${stem} missing from bench/manifest.json`);
    } else {
      if (pin.bytes !== Buffer.byteLength(text, "utf8")) {
        fail(`guides/${stem}.md bytes ${Buffer.byteLength(text, "utf8")} != manifest ${pin.bytes}`);
      }
      if (pin.sha256 !== sha256(text)) {
        fail(`guides/${stem}.md sha256 mismatch with manifest (stale pin)`);
      }
    }
  }

  // AC3: similarity vs corpus programs and bench samples.
  const corpus = collect("corpus/programs", /\.(skott|rt)$/);
  const samples = collect("bench-samples", /\.(rt|skott)$/);
  if (corpus.length === 0 || samples.length === 0) {
    console.error("[check-bench-tasks] corpus/samples empty (fail closed)");
    return 3;
  }
  const againstCorpus = compareSources(corpus, taskSources);
  const againstSamples = compareSources(samples, taskSources);
  for (const pair of [...againstCorpus, ...againstSamples]) {
    if (pair.score >= SIMILARITY_THRESHOLD) {
      fail(
        `similarity ${pair.score.toFixed(3)} >= ${SIMILARITY_THRESHOLD}: ` +
          `${pair.sample} vs task ${pair.task}`,
      );
    }
  }
  const maxScore = Math.max(
    0,
    ...againstCorpus.map((p) => p.score),
    ...againstSamples.map((p) => p.score),
  );
  console.log(
    `check-bench-tasks: similarity vs corpus+samples max=${maxScore.toFixed(3)} threshold=${SIMILARITY_THRESHOLD} pairs=${againstCorpus.length + againstSamples.length}`,
  );

  // AC2 gate (E05-S10): FAILed I/O primitives must be unused by tasks.
  try {
    const gate = readFileSync("docs/gates/M4-io-probe.md", "utf8");
    const verdicts = parseIoProbeGate(gate);
    const specFiles = taskIds.map((t) => ({
      path: `${t}/spec.md`,
      text: readFileSync(join(root, t, "spec.md"), "utf8"),
    }));
    const violations = checkTasksAgainstGate(verdicts, [...taskSources, ...specFiles]);
    for (const v of violations) {
      fail(`${v.file}:${v.line} uses FAILed primitive ${v.primitive}: ${v.text}`);
    }
  } catch (error) {
    console.error(`[check-bench-tasks] IO probe gate unreadable: ${(error as Error).message}`);
    return 3;
  }

  for (const p of problems) console.log(`FAIL ${p}`);
  if (problems.length > 0) {
    console.log(`check-bench-tasks: FAIL - ${problems.length} problem(s)`);
    return 1;
  }
  console.log(
    `check-bench-tasks: PASS - ${taskIds.length} tasks, shapes=${[...shapes].sort().join("/")}, contracts+guides pinned`,
  );
  return 0;
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exit(main(process.argv.slice(2)));
}
