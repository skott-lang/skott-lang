// Edition tests (E02-S03 AC3): skott.toml [language].edition is the grammar
// edition (distinct from compiler.rev); anything but "0.1" is rejected with
// a hint naming the supported edition. The packages/cli gate turns the same
// mismatch into exit 2 (cli-surface tests); here the transpiler boundary.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { transpile, SUPPORTED_EDITION } from "../src/index.ts";
import { repoRoot } from "./originals.ts";

test("edition: supported edition trans transpiles", () => {
  const out = transpile("fn main(): i64 { 42 }", { file: "x.skott", edition: SUPPORTED_EDITION });
  assert.match(out.rt, /fn main\(\) -> i64/);
});

test("edition: 0.2 rejected with hint naming the supported edition", () => {
  assert.throws(
    () => transpile("fn main() {}", { file: "x.skott", edition: "0.2" }),
    (err: unknown) =>
      err instanceof Error &&
      /unsupported opts\.edition "0\.2"/.test(err.message) &&
      /supported: 0\.1/.test(err.message) &&
      /skott\.toml \[language\]\.edition/.test(err.message),
  );
});

test("edition: root skott.toml pins [language] edition 0.1 distinct from compiler.rev", () => {
  const toml = readFileSync(join(repoRoot, "skott.toml"), "utf8");
  const langIdx = toml.search(/^\[language\]/m);
  const compilerIdx = toml.search(/^\[compiler\]/m);
  assert.ok(langIdx >= 0 && compilerIdx > langIdx, "[language] must precede [compiler]");
  const langSection = toml.slice(langIdx, compilerIdx);
  assert.match(langSection, /edition\s*=\s*"0\.1"/);
  assert.match(toml.slice(compilerIdx), /rev\s*=\s*"[0-9a-f]{40}"/);
});
