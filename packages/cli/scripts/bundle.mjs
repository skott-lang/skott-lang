#!/usr/bin/env node
/**
 * `pnpm --filter cli bundle` (E02-S10 AC1/AC3): esbuild emits
 *   dist/skott.js  — ESM, the npm artefact (one file, bin entry)
 *   dist/skott.cjs — CJS, no top-level await, the Node SEA input
 * from the light entry `src/bin.ts`. Workspace packages are aliased
 * to their `src/index.ts` so the bundle always reflects current
 * source (no stale `dist/` needed) and stays one self-contained
 * file. Both metafiles are written next to the outputs; the build
 * FAILS if any metafile input path contains `node_modules/typescript`
 * (AC3: the TypeScript compiler is never bundled/loaded).
 */
import { build } from "esbuild";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, "..");
const distDir = join(pkgRoot, "dist");
const entry = join(pkgRoot, "src", "bin.ts");

const WORKSPACE_PKGS = ["protocol", "transpiler", "compiler-adapter", "policy-sandbox", "jeeves"];
const alias = Object.fromEntries(
  WORKSPACE_PKGS.map((pkg) => [`@skott-lang/${pkg}`, join(pkgRoot, "..", pkg, "src", "index.ts")]),
);
for (const [spec, target] of Object.entries(alias)) {
  if (!existsSync(target)) throw new Error(`[bundle] alias target for ${spec} missing: ${target}`);
}

function assertNoTypeScriptInput(metafile, label) {
  const offenders = Object.keys(metafile.inputs).filter((p) =>
    p.split(/[\\/]/).join("/").includes("node_modules/typescript"),
  );
  if (offenders.length > 0) {
    throw new Error(
      `[bundle] AC3 violated: ${label} metafile inputs include the TypeScript compiler: ${offenders.join(", ")}`,
    );
  }
}

const outputs = [
  { format: "esm", outfile: join(distDir, "skott.js"), meta: join(distDir, "skott.js.meta.json") },
  {
    format: "cjs",
    outfile: join(distDir, "skott.cjs"),
    meta: join(distDir, "skott.cjs.meta.json"),
  },
];

for (const out of outputs) {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    target: "node22",
    format: out.format,
    outfile: out.outfile,
    alias,
    metafile: true,
    sourcemap: false,
    minify: false,
    logLevel: "info",
  });
  assertNoTypeScriptInput(result.metafile, out.outfile);
  writeFileSync(out.meta, `${JSON.stringify(result.metafile, null, 2)}\n`, "utf8");
  const text = readFileSync(out.outfile, "utf8");
  if (text.length === 0) throw new Error(`[bundle] empty output: ${out.outfile}`);
  if (out.format === "cjs" && /(^|\n)\s*await\s/.test(text.split("\n").slice(0, 5).join("\n"))) {
    throw new Error("[bundle] CJS output starts with a top-level await (SEA input must have none)");
  }
  console.log(`[bundle] ${out.outfile} (${out.format}, ${text.length} bytes, no typescript input)`);
}
