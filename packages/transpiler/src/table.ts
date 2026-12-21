// Renders docs/grammar-coverage.md from the parser PRODUCTIONS registry
// (E02-S03 AC1). Pure string rendering: the gen-table script does the I/O.
import { PRODUCTIONS } from "./parser.ts";

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

/** The committed grammar-coverage markdown (stable, diff-friendly). */
export function renderGrammarTable(): string {
  const lines: string[] = [
    "# Grammar coverage (grammar-v1)",
    "",
    "Generated from the `PRODUCTIONS` registry in `packages/transpiler/src/parser.ts`",
    "by `pnpm --filter transpiler gen-table`. Do not edit by hand: CI regenerates",
    "and diffs this file, so a stale table fails the build.",
    "",
    `Productions: ${PRODUCTIONS.length} (one row per registry entry; alias spellings are surface-grammar productions in their own rows).`,
    "",
    "The subset in this table is frozen per benchmark release (tagged `grammar-v1`):",
    "later changes require a new tag and a CHANGELOG line (E02-S03 AC4, E02-S12 AC2).",
    "",
    "Status: `lowered` = Skott spelling lowers to the Rattle form; `passthrough` =",
    "accepted and emitted as written; `rejected` = raises a `SKOTT-Txxx` diagnostic",
    "with a span (alias policy, E02-S03 AC2).",
    "",
    "| Production | Status | Syntax | Notes |",
    "| --- | --- | --- | --- |",
  ];
  for (const p of PRODUCTIONS) {
    lines.push(`| \`${cell(p.name)}\` | ${p.status} | \`${cell(p.syntax)}\` | ${cell(p.notes)} |`);
  }
  lines.push("");
  return lines.join("\n");
}
