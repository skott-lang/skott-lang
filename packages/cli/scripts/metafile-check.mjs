#!/usr/bin/env node
/**
 * AC3 metafile guard (E02-S10): fail if any esbuild metafile input
 * path contains `node_modules/typescript` (the TypeScript compiler
 * must never be bundled/loaded by the single-file artefact).
 *
 * Used two ways: imported by `bundle.mjs` (asserts each fresh
 * metafile), and runnable as a CLI over a metafile JSON file
 * (`node scripts/metafile-check.mjs <metafile.json>`, exit 1 naming
 * the offenders) so tests can drive the exact same code path with a
 * fixture metafile.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function assertNoTypeScriptInput(metafile, label) {
  const offenders = Object.keys(metafile.inputs).filter((p) =>
    p.split(/[\\/]/).join("/").includes("node_modules/typescript"),
  );
  if (offenders.length > 0) {
    throw new Error(
      `[bundle] AC3 violated: ${label} metafile inputs include the TypeScript compiler: ${offenders.join(", ")}`,
    );
  }
}

const invokedAsScript =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedAsScript) {
  try {
    const path = process.argv[2];
    if (path === undefined) throw new Error("[bundle] metafile-check: a metafile path is required");
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      throw new Error(
        `[bundle] metafile-check: cannot read/parse ${path}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    assertNoTypeScriptInput(parsed, path);
    console.log(`[bundle] metafile-check ok: ${path} has no typescript input`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
