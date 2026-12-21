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
//   - re-running main.ts with the pinned Node (`.nvmrc` version; override
//     with TS_SUBSET_NODE, else an install of exactly that version under
//     ~/.nvm, fnm, volta, or this process when it IS that version)
//     reproduces expected-output.txt exactly, with no stdin/argv use.
//     When no binary of the pinned version resolves, the check FAILS
//     CLOSED (CLI exit 3) — it never silently uses an ambient Node and
//     still claims the pinned one; the PASS line names the actual
//     Node version and path used.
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
  nodePath: string | null;
  nodeVersion: string | null;
}

export interface PinnedNode {
  path: string;
  version: string;
  source: "env" | "pin" | "execPath";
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

/** The `.nvmrc` pin (version without leading `v`), or null when absent/unreadable. */
export function readPinnedVersion(repoRoot: string): string | null {
  const nvmrc = join(repoRoot, ".nvmrc");
  if (!existsSync(nvmrc)) return null;
  const version = readFileSync(nvmrc, "utf8").trim().replace(/^v/, "");
  return version === "" ? null : version;
}

/** Actual version of a binary (`node --version`), or null when it cannot run. */
export function binaryVersion(nodePath: string): string | null {
  const result = spawnSync(nodePath, ["--version"], { encoding: "utf8", timeout: 10_000 });
  if (result.status !== 0) return null;
  return (result.stdout ?? "").trim().replace(/^v/, "");
}

/**
 * Resolve the pinned Node, failing closed (null) when no binary of the
 * `.nvmrc` version is available: TS_SUBSET_NODE override (must exist and
 * run), else an install of exactly the pinned version (nvm/fnm/volta/
 * /private/tmp skott-node-<ver>), else this process when its own version
 * IS the pin. Never returns an unrelated ambient Node.
 */
export function resolvePinnedNode(
  repoRoot: string,
  homeDir: string = homedir(),
  envNode: string | undefined = process.env.TS_SUBSET_NODE,
  execPath: string = process.execPath,
  execVersion: string = process.version,
): PinnedNode | null {
  if (envNode !== undefined && envNode !== "") {
    const version = binaryVersion(envNode);
    return version === null ? null : { path: envNode, version, source: "env" };
  }
  const pinned = readPinnedVersion(repoRoot);
  if (pinned === null) return null;
  const candidates: string[] = [
    join(homeDir, ".nvm", "versions", "node", `v${pinned}`, "bin", "node"),
    join(
      homeDir,
      ".local",
      "share",
      "fnm",
      "node-versions",
      `v${pinned}`,
      "installation",
      "bin",
      "node",
    ),
    join(homeDir, ".volta", "tools", "image", "node", pinned, "bin", "node"),
    join(
      "/private/tmp",
      `skott-node-${pinned}-darwin-arm64`,
      `node-v${pinned}-darwin-arm64`,
      "bin",
      "node",
    ),
    join(
      "/tmp",
      `skott-node-${pinned}-darwin-arm64`,
      `node-v${pinned}-darwin-arm64`,
      "bin",
      "node",
    ),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && binaryVersion(candidate) === pinned) {
      return { path: candidate, version: pinned, source: "pin" };
    }
  }
  if (execVersion.replace(/^v/, "") === pinned) {
    return { path: execPath, version: pinned, source: "execPath" };
  }
  return null;
}

export const FORBIDDEN_OUTPUT =
  /(?:\d|\.\d)[eE][+-]?\d|(?<![\d.])-0(?:\.\d+)?(?![\d.])|Infinity|NaN/;

export function runProgram(
  nodePath: string,
  mainTs: string,
  timeoutMs: number = 10_000,
): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(nodePath, ["--experimental-strip-types", mainTs], {
    encoding: "utf8",
    input: "",
    timeout: timeoutMs,
  });
  const spawnError =
    result.error !== undefined && result.error !== null
      ? String(result.error instanceof Error ? result.error.message : result.error)
      : "";
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: (result.stderr ?? "") + spawnError,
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
  let nodePath: string | null;
  let nodeVersion: string | null;
  if (options.nodePath !== undefined) {
    nodePath = options.nodePath;
    nodeVersion = binaryVersion(nodePath);
    if (nodeVersion === null) {
      failures.push(`configured Node is not runnable: ${nodePath}`);
      return { failures, checked: 0, negatives: 0, provenanceCount: 0, nodePath, nodeVersion };
    }
  } else {
    const resolved = resolvePinnedNode(repoRoot);
    if (resolved === null) {
      const pinned = readPinnedVersion(repoRoot) ?? "(no .nvmrc)";
      failures.push(
        `pinned Node v${pinned} (.nvmrc) not found via TS_SUBSET_NODE, ~/.nvm, fnm, volta, or this process; refusing to fall back to an ambient Node (fail closed)`,
      );
      return {
        failures,
        checked: 0,
        negatives: 0,
        provenanceCount: 0,
        nodePath: null,
        nodeVersion: null,
      };
    }
    nodePath = resolved.path;
    nodeVersion = resolved.version;
  }

  if (!existsSync(options.docPath)) {
    failures.push(`doc not found: ${options.docPath}`);
    return { failures, checked: 0, negatives: 0, provenanceCount: 0, nodePath, nodeVersion };
  }
  const docText = readFileSync(options.docPath, "utf8");
  const lowerDoc = docText.toLowerCase();
  if (!docText.includes("`number` maps to `f64`")) {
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
    return { failures, checked: 0, negatives: 0, provenanceCount: 0, nodePath, nodeVersion };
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
    const licencePattern = /\b(MIT|Apache-2\.0|CC BY|BSD)\b/;
    const headerProvenance =
      /https?:\/\//.test(provenanceBlock) && licencePattern.test(provenanceBlock);
    if (headerProvenance) {
      provenanceCount++;
      // Cross-check (producer->sink): a Provenance header in main.ts must
      // also appear as URL+licence in the doc table row, and vice versa.
      if (!/https?:\/\//.test(row.provenance) || !licencePattern.test(row.provenance)) {
        failures.push(`${name}: Provenance header not cross-checked in doc table row`);
      }
    }
    if (
      row.provenance.includes("adapted") &&
      (!/https?:\/\//.test(row.provenance) || !licencePattern.test(row.provenance))
    ) {
      failures.push(`${name}: doc table marks adapted but carries no URL+licence provenance`);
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
  return { failures, checked, negatives, provenanceCount, nodePath, nodeVersion };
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
    const pinMissing = result.failures.some((f) => f.includes("not found via TS_SUBSET_NODE"));
    console.log(
      `check-ts-subset-corpus: FAIL - ${result.failures.length} failure(s) over ${result.checked} program(s)`,
    );
    return pinMissing ? 3 : 1;
  }
  console.log(
    `check-ts-subset-corpus: PASS - ${result.checked}/15 programs reproduce under Node v${result.nodeVersion} (${result.nodePath}), ` +
      `${result.negatives} negatives, ${result.provenanceCount} provenance lines`,
  );
  return 0;
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exit(main(process.argv.slice(2)));
}
