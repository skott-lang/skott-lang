// E02-S10: single-file bundle + cold-start fast path.
// AC1: `pnpm --filter cli bundle` emits dist/skott.js (ESM) and
// dist/skott.cjs (CJS, the SEA input); no .ts in the npm tarball.
// AC3: `version` touches no heavy module (light bin entry) and no
// esbuild metafile input contains node_modules/typescript.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SCHEMA_VERSION as PROTOCOL_SCHEMA_VERSION } from "../../protocol/src/index.ts";
import { SCHEMA_VERSION, SKOTT_VERSION } from "../src/version.ts";

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const binSrc = join(pkgRoot, "src", "bin.ts");

function runNode(args: string[], cwd: string = pkgRoot) {
  const res = spawnSync(process.execPath, args, { cwd, encoding: "utf8" });
  assert.equal(res.error, undefined, `spawn failed: ${String(res.error)}`);
  return res;
}

test("E02-S10: light version constants equal protocol's SCHEMA_VERSION (no drift)", () => {
  assert.equal(SCHEMA_VERSION, PROTOCOL_SCHEMA_VERSION);
  assert.match(SKOTT_VERSION, /^\d+\.\d+\.\d+$/);
});

test("E02-S10 AC3: bin.ts statically imports only light modules (index is a dynamic import)", () => {
  const src = readFileSync(binSrc, "utf8");
  const staticImports = [...src.matchAll(/^import[^\n]*from\s+"([^"]+)"/gm)].map((m) => m[1]);
  assert.deepEqual(staticImports.sort(), ["./argv.ts", "./exit-codes.ts", "./version.ts"]);
  assert.match(src, /await import\("\.\/index\.ts"\)/, "heavy entry is lazy-imported");
  assert.ok(!src.includes("@skott-lang/protocol"), "bin must not import zod schemas");
  assert.ok(!src.includes("@skott-lang/transpiler"), "bin must not import the transpiler");
});

test("E02-S10 AC3: `bin.ts version --json` fast path answers without the heavy entry", () => {
  const res = runNode([binSrc, "version", "--json"]);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout.trim()), {
    version: SKOTT_VERSION,
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
  });
});

test("E02-S10 AC1/AC3: bundle emits ESM + CJS, metafile has no typescript input, both run version", () => {
  const bundled = runNode([join(pkgRoot, "scripts", "bundle.mjs")]);
  assert.equal(bundled.status, 0, `${bundled.stdout}\n${bundled.stderr}`);

  const esm = join(pkgRoot, "dist", "skott.js");
  const cjs = join(pkgRoot, "dist", "skott.cjs");
  assert.ok(existsSync(esm), "dist/skott.js exists");
  assert.ok(existsSync(cjs), "dist/skott.cjs exists");

  for (const metaPath of [`${esm}.meta.json`, `${cjs}.meta.json`]) {
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { inputs: Record<string, unknown> };
    const offenders = Object.keys(meta.inputs).filter((p) =>
      p.split(/[\\/]/).join("/").includes("node_modules/typescript"),
    );
    assert.deepEqual(offenders, [], `${metaPath} must not bundle typescript`);
  }

  const esmText = readFileSync(esm, "utf8");
  assert.ok(esmText.length > 0, "ESM bundle non-empty");
  assert.ok(esmText.startsWith("#!"), "ESM bundle keeps the executable shebang (npm bin)");

  for (const artifact of [esm, cjs]) {
    const res = runNode([artifact, "version", "--json"]);
    assert.equal(res.status, 0, `${artifact}: ${res.stderr}`);
    assert.deepEqual(JSON.parse(res.stdout.trim()), {
      version: SKOTT_VERSION,
      schemaVersion: PROTOCOL_SCHEMA_VERSION,
    });
  }
});
