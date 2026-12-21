// Generates bench-tasks/guides/skott.md from the grammar-coverage
// table (E05-S02 AC2a: "the skott guide is generated from the
// grammar-coverage table (the skott_explain_syntax source)").
//
// Usage: node scripts/gen-skott-guide.ts [--write] [tablePath] [outPath]
//   --write  write the guide (default out: bench-tasks/guides/skott.md)
//   without  print to stdout
// Exit: 0 ok, 3 input missing/unparseable (fail closed).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export interface GrammarRow {
  production: string;
  status: string;
  syntax: string;
  notes: string;
}

function splitTableRow(line: string): string[] {
  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? "";
    if (ch === "`") inCode = !inCode;
    if (ch === "|" && !inCode) {
      cells.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells
    .map((c) => c.trim())
    .filter((c, idx, arr) => !(idx === 0 && c === "") && !(idx === arr.length - 1 && c === ""));
}

/** Parse docs/grammar-coverage.md rows (same source skott_explain_syntax reads). */
export function parseGrammarCoverage(tableText: string): GrammarRow[] {
  const rows: GrammarRow[] = [];
  const lines = tableText.split("\n");
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n] ?? "";
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = splitTableRow(trimmed);
    const production = (cells[0] ?? "").replace(/`/g, "").trim();
    if (production === "Production" || /^:?-{3,}:?$/.test(production)) continue;
    // Fail closed: a truncated production row must never be silently
    // skipped (that would shrink the frozen guide without a trace).
    if (cells.length < 4) {
      throw new Error(
        `grammar table line ${n + 1}: row has ${cells.length} cells (<4): ${trimmed}`,
      );
    }
    rows.push({
      production,
      status: (cells[1] ?? "").replace(/`/g, "").trim(),
      syntax: cells[2] ?? "",
      notes: cells.slice(3).join(" | "),
    });
  }
  if (rows.length === 0) {
    throw new Error("grammar coverage table has no production rows");
  }
  return rows;
}

export function generateSkottGuide(tableText: string): string {
  const rows = parseGrammarCoverage(tableText);
  const lines: string[] = [
    "# Skott syntax guide (generated)",
    "",
    "Generated from `docs/grammar-coverage.md` (the `skott_explain_syntax`",
    "source table, grammar-v1) by `scripts/gen-skott-guide.ts`. Frozen for",
    "the benchmark: a size change needs a new tag (bench-tasks/PREREG.md).",
    "One entry per grammar production, in table order.",
    "",
  ];
  for (const row of rows) {
    lines.push(`## ${row.production} [${row.status}]`);
    lines.push("");
    lines.push(`Syntax: ${row.syntax}`);
    lines.push("");
    lines.push(row.notes);
    lines.push("");
  }
  return lines.join("\n");
}

export function main(argv: string[]): number {
  const write = argv.includes("--write");
  const paths = argv.filter((a) => a !== "--write");
  const tablePath = paths[0] ?? "docs/grammar-coverage.md";
  const outPath = paths[1] ?? join("bench-tasks", "guides", "skott.md");
  let tableText: string;
  try {
    tableText = readFileSync(tablePath, "utf8");
  } catch (error) {
    console.error(`[gen-skott-guide] cannot read ${tablePath}: ${(error as Error).message}`);
    return 3;
  }
  let guide: string;
  try {
    guide = generateSkottGuide(tableText);
  } catch (error) {
    console.error(`[gen-skott-guide] cannot generate guide: ${(error as Error).message}`);
    return 3;
  }
  if (write) {
    writeFileSync(outPath, guide);
    console.log(`gen-skott-guide: wrote ${outPath} (${guide.length} bytes)`);
  } else {
    process.stdout.write(guide);
  }
  return 0;
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  process.exit(main(process.argv.slice(2)));
}
