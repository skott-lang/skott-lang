// E08-S01 AC1-AC4: verify the documented TypeScript subset corpus.
//
// Usage: node scripts/check-ts-subset-corpus.ts [corpusDir] [docPath]
//   corpusDir  default corpus/ts-subset/ (relative to the repo root)
//   docPath    default docs/ts-subset.md
// Exit: 0 = every check passes, 1 = a check failed (listed),
//       3 = corpus dir or doc missing/unparseable (fail closed).
//
// Checks (defaults are the AC values; tests override them):
//   - exactly `expectedCount` program dirs (AC2: 15)
//   - each has main.ts and expected-output.txt
//   - main.ts line count within [minLines, maxLines] (AC2: 30-150)
//   - re-running main.ts with the pinned Node (`.nvmrc`; override with
//     TS_SUBSET_NODE, then ~/.nvm's pinned install, then this process)
//     reproduces expected-output.txt exactly, with no stdin/argv use
//   - at least `minNegatives` dirs are tagged negative in BOTH the dir
//     name (negative-*) and the doc corpus table (AC3: >= 3)
//   - at least `minProvenance` programs carry a Provenance header line
//     with a source URL and a licence (AC3: >= 5)
//   - the doc states the number rule (AC4) and no expected output
//     contains exponent form, -0, Infinity or NaN
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";

export interface CorpusCheckOptions {
  corpusDir: string;
  docPath: string;
  nodePath?: string;
  expectedCount?: number;
  minLines?: number;
  maxLines?: number;
  minNegatives?: number;
  minProvenance?: number;
}

export interface CorpusCheckResult {
  failures: string[];
  checked: number;
  negatives: number;
  provenanceCount: number;
}

export interface CorpusTableRow {
  inSubset: boolean;
  provenance: string;
}

/** Lines in a file's text; a trailing newline does not add a line. */
export function countLines(text: string): number {
  if (text === "") return 0;
  const trimmed = text.endsWith("\n") ? text.slice(0, -1) : text;
  return trimmed.split("\n").length;
}

/** Parse the corpus table in docs/ts-subset.md: | name | yes/no ... | provenance |. */
export function parseCorpusTable(docText: string): Map<string, CorpusTableRow> {
  const rows = new Map<string, CorpusTableRow>();
  for (const line of docText.split("\n")) {
    if (!line.startsWith("| ")) continue;
    const cells = line.split("|").map((cell) => cell.trim());
    const name = cells[1] ?? "";
    const subsetCell = cells[2] ?? "";
    const provenance = cells[3] ?? "";
    if (!/^\d\d-[a-z0-9-]+$/.test(name)) continue;
    if (subsetCell.startsWith("yes")) {
      rows.set(name, { inSubset: true, provenance });
    } else if (subsetCell.startsWith("no")) {
      rows.set(name, { inSubset: false, provenance });
    }
  }
  return rows;
}

/** The pinned Node: TS_SUBSET_NODE, else ~/.nvm's .nvmrc install, else this process. */
export function resolvePinnedNode(repoRoot: string): string {
  const fromEnv = process.env.TS_SUBSET_NODE;
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  const nvmrc = join(repoRoot, ".nvmrc");
  if (existsSync(nvmrc)) {
    const version = readFileSync(nvmrc, "utf8").trim();
    const candidate = join(homedir(), ".nvm", "versions", "node", `v${version}`, "bin", "node");
    if (existsSync(candidate)) return candidate;
  }
  return process.execPath;
}

const FORBIDDEN_OUTPUT = /\d[eE][+-]?\d|(?<![\d.])-0(?![\d.])|Infinity|NaN/;

function runProgram(
  nodePath: string,
  mainTs: string,
): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(nodePath, ["--experimental-strip-types", mainTs], {
    encoding: "utf8",
    input: "",
    timeout: 10_000,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? String(result.error ?? ""),
  };
}

export function checkCorpus(options: CorpusCheckOptions): CorpusCheckResult {
  const failures: string[] = [];
  const expectedCount = options.expectedCount ?? 15;
  const minLines = options.minLines ?? 30;
  const maxLines = options.maxLines ?? 150;
  const minNegatives = options.minNegatives ?? 3;
  const minProvenance = options.minProvenance ?? 5;
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const nodePath = options.nodePath ?? resolvePinnedNode(repoRoot);

  if (!existsSync(options.docPath)) {
    failures.push(`doc not found: ${options.docPath}`);
    return { failures, checked: 0, negatives: 0, provenanceCount: 0 };
  }
  const docText = readFileSync(options.docPath, "utf8");
  const lowerDoc = docText.toLowerCase();
  if (!lowerDoc.includes("`number` maps to `f64`") && !docText.includes("maps to `f64`")) {
    failures.push("doc does not state the number rule (`number` maps to `f64`)");
  }
  if (!lowerDoc.includes("no integer type")) {
    failures.push("doc does not state that TypeScript has no integer type");
  }
  if (!docText.includes("Supported constructs") || !docText.includes("Unsupported constructs")) {
    failures.push("doc lacks Supported/Unsupported construct sections");
  }
  const table = parseCorpusTable(docText);

  if (!existsSync(options.corpusDir)) {
    failures.push(`corpus dir not found: ${options.corpusDir}`);
    return { failures, checked: 0, negatives: 0, provenanceCount: 0 };
  }
  const dirs = readdirSync(options.corpusDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  if (dirs.length !== expectedCount) {
    failures.push(
      `expected ${expectedCount} corpus programs, found ${dirs.length}: ${dirs.join(", ")}`,
    );
  }

  let negatives = 0;
  let provenanceCount = 0;
  let checked = 0;
  for (const name of dirs) {
    const dir = join(options.corpusDir, name);
    const mainTs = join(dir, "main.ts");
    const expectedPath = join(dir, "expected-output.txt");
    const row = table.get(name);
    const nameNegative = name.includes("negative-");
    if (row === undefined) {
      failures.push(`${name}: no row in the doc corpus table`);
      continue;
    }
    if (nameNegative !== !row.inSubset) {
      failures.push(
        `${name}: negative tagging mismatch (dir name negative=${nameNegative}, doc in-subset=${row.inSubset})`,
      );
    }
    if (!row.inSubset) negatives++;
    if (!existsSync(mainTs) || !existsSync(expectedPath)) {
      failures.push(`${name}: missing main.ts or expected-output.txt`);
      continue;
    }
    checked++;
    const source = readFileSync(mainTs, "utf8");
    const expected = readFileSync(expectedPath, "utf8");
    const lines = countLines(source);
    if (lines < minLines || lines > maxLines) {
      failures.push(`${name}: main.ts has ${lines} lines, outside ${minLines}-${maxLines}`);
    }
    if (source.includes("process.stdin") || source.includes("process.argv")) {
      failures.push(`${name}: uses process.stdin/process.argv (corpus programs take no input)`);
    }
    const sourceLines = source.split("\n");
    const provenanceAt = sourceLines.findIndex((line) => line.includes("Provenance:"));
    // The provenance block is the header line plus its two continuation lines.
    const provenanceBlock =
      provenanceAt === -1 ? "" : sourceLines.slice(provenanceAt, provenanceAt + 3).join("\n");
    if (
      /https?:\/\//.test(provenanceBlock) &&
      /\b(MIT|Apache-2\.0|CC BY|BSD)\b/.test(provenanceBlock)
    ) {
      provenanceCount++;
    }
    const bad = expected.split("\n").find((line) => FORBIDDEN_OUTPUT.test(line));
    if (bad !== undefined) {
      failures.push(`${name}: expected output contains a number-rule value: ${bad}`);
    }
    const run = runProgram(nodePath, mainTs);
    if (run.status !== 0) {
      failures.push(
        `${name}: pinned Node exited ${run.status}: ${run.stderr.trim().slice(0, 200)}`,
      );
    } else if (run.stdout !== expected) {
      failures.push(`${name}: re-run output differs from expected-output.txt`);
    }
  }
  if (negatives < minNegatives) {
    failures.push(`only ${negatives} negative cases, need >= ${minNegatives}`);
  }
  if (provenanceCount < minProvenance) {
    failures.push(`only ${provenanceCount} provenance lines, need >= ${minProvenance}`);
  }
  return { failures, checked, negatives, provenanceCount };
}

function main(argv: string[]): number {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const corpusDir =
    argv[0] !== undefined ? resolve(argv[0]) : join(repoRoot, "corpus", "ts-subset");
  const docPath = argv[1] !== undefined ? resolve(argv[1]) : join(repoRoot, "docs", "ts-subset.md");
  if (!existsSync(corpusDir) || !existsSync(docPath)) {
    console.error(
      `check-ts-subset-corpus: corpus dir or doc not found (corpus=${corpusDir}, doc=${docPath}) (fail closed)`,
    );
    return 3;
  }
  const result = checkCorpus({ corpusDir, docPath });
  for (const failure of result.failures) {
    console.log(`FAIL ${failure}`);
  }
  if (result.failures.length > 0) {
    console.log(
      `check-ts-subset-corpus: FAIL - ${result.failures.length} failure(s) over ${result.checked} program(s)`,
    );
    return 1;
  }
  console.log(
    `check-ts-subset-corpus: PASS - ${result.checked}/15 programs reproduce under the pinned Node, ` +
      `${result.negatives} negatives, ${result.provenanceCount} provenance lines`,
  );
  return 0;
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exit(main(process.argv.slice(2)));
}
