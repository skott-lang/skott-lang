#!/usr/bin/env node
/**
 * Training-data licence gate (E04-S04 AC2).
 *
 * `jeeves/train/data/LICENSES.csv` must list every source file in
 * the dataset directory with its licence. Rules:
 *   - header is exactly `path,licence,source,excluded`;
 *   - row count (excluding the header) equals the number of data
 *     files in the directory (LICENSES.csv itself excluded);
 *   - every listed file exists; every data file is listed exactly
 *     once (compared by project-relative style path under data/);
 *   - every row has a non-empty licence and excluded=false — files
 *     derived from Mathlib or with a "not found" licence must be
 *     EXCLUDED from the dataset, never listed as usable rows; a
 *     licence cell containing "not found" (any case) fails the gate.
 *
 * An empty dataset (header only, no data files) passes: 0 == 0.
 *
 * Usage: node jeeves/train/check-licenses.mjs [dataDir]
 * Exit 0 = gate passes; 1 = any violation or IO failure.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const HEADER = "path,licence,source,excluded";

function collectFiles(dir, base, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    console.error(`[check-licenses] cannot read ${dir}`, error);
    return false;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!collectFiles(full, base, out)) return false;
    } else if (entry.isFile()) {
      const rel = relative(base, full).split("\\").join("/");
      if (rel !== "LICENSES.csv") out.push(rel);
    }
  }
  return true;
}

/** Minimal CSV row split: fields in this gate never contain commas or quotes. */
function splitRow(line) {
  return line.split(",");
}

function main() {
  const arg = process.argv[2];
  const dataDir = arg !== undefined ? (isAbsolute(arg) ? arg : join(process.cwd(), arg)) : join(HERE, "data");
  const csvPath = join(dataDir, "LICENSES.csv");
  const failures = [];
  const fail = (m) => failures.push(m);

  if (!existsSync(csvPath)) {
    console.error(`[check-licenses] LICENSES.csv not found at ${csvPath}`);
    console.error("FAIL: jeeves/train/data/LICENSES.csv is missing");
    process.exitCode = 1;
    return;
  }
  let text;
  try {
    text = readFileSync(csvPath, "utf8");
  } catch (error) {
    console.error(`[check-licenses] reading ${csvPath} failed`, error);
    process.exitCode = 1;
    return;
  }
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0 || lines[0].trim() !== HEADER) {
    fail(`header must be exactly "${HEADER}"`);
  }
  const rows = lines.slice(1).map((line, i) => {
    const [path, licence, source, excluded] = splitRow(line);
    if (path === undefined || licence === undefined || source === undefined || excluded === undefined || line.split(",").length !== 4) {
      fail(`row ${i + 2}: must have exactly 4 fields (path,licence,source,excluded): ${JSON.stringify(line)}`);
    }
    return { path: (path ?? "").trim(), licence: (licence ?? "").trim(), source: (source ?? "").trim(), excluded: (excluded ?? "").trim() };
  });

  const files = [];
  if (!collectFiles(dataDir, dataDir, files)) {
    process.exitCode = 1;
    return;
  }

  if (rows.length !== files.length) {
    fail(`LICENSES.csv row count (${rows.length}) != data file count (${files.length})`);
  }
  const listed = new Set();
  for (const row of rows) {
    if (row.path.length === 0) { fail("row with empty path"); continue; }
    if (listed.has(row.path)) fail(`duplicate row for ${row.path}`);
    listed.add(row.path);
    if (row.licence.length === 0) fail(`${row.path}: licence is empty`);
    if (/not found/i.test(row.licence)) fail(`${row.path}: licence "not found" — file must be excluded from the dataset, not listed`);
    if (row.excluded !== "false") fail(`${row.path}: excluded must be "false" for dataset files, got ${JSON.stringify(row.excluded)}`);
    if (!existsSync(join(dataDir, row.path))) fail(`${row.path}: listed file does not exist in the dataset`);
    if (/mathlib/i.test(row.source) || /mathlib/i.test(row.path)) fail(`${row.path}: Mathlib-derived files are excluded from the dataset`);
  }
  for (const file of files) {
    if (!listed.has(file)) fail(`${file}: data file has no LICENSES.csv row`);
  }

  console.log(`data files: ${files.length}; LICENSES.csv rows: ${rows.length} (dir: ${dataDir})`);
  if (failures.length > 0) {
    for (const f of failures) console.error(`FAIL: ${f}`);
    process.exitCode = 1;
    return;
  }
  console.log("PASS: every training data file has a recorded licence; 0 excluded paths in the dataset");
}

main();
