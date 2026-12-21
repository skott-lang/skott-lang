// gen-table: regenerate docs/grammar-coverage.md from PRODUCTIONS (E02-S03 AC1).
// Usage: pnpm --filter transpiler gen-table [--check]
//   default: write the file; --check: exit 1 when the committed file differs.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCTIONS } from "../src/parser.ts";
import { renderGrammarTable } from "../src/table.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");
// SKOTT_GRAMMAR_COVERAGE_PATH overrides the output path (used by tests to
// exercise the missing-doc --check branch without touching the real file).
const outPath =
  process.env.SKOTT_GRAMMAR_COVERAGE_PATH ?? join(repoRoot, "docs", "grammar-coverage.md");
const rendered = renderGrammarTable();
const rows = PRODUCTIONS.length;

if (process.argv.includes("--check")) {
  let committed: string;
  try {
    committed = readFileSync(outPath, "utf8");
  } catch (err) {
    console.error(
      "[gen-table] docs/grammar-coverage.md is missing; run pnpm --filter transpiler gen-table",
      err,
    );
    process.exit(1);
  }
  if (committed !== rendered) {
    console.error(
      "[gen-table] docs/grammar-coverage.md is stale; run pnpm --filter transpiler gen-table",
    );
    process.exit(1);
  }
  console.log(`rows == productions (${rows})`);
} else {
  writeFileSync(outPath, rendered);
  console.log(`rows == productions (${rows})`);
  console.log(`wrote ${outPath}`);
}
