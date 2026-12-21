// Diagnostic-code registry (E02-S06 round 3): one SKOTT-Txxx code means
// exactly one thing. E02-S04 owns T001-T004; the frozen contract subset
// owns T010-T013; aliases own T101-T114. A future collision (a second
// meaning for a code, or a code literal outside the registry) fails here.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DIAGNOSTIC_CODES } from "../src/diagnostics.ts";
import { PRODUCTIONS } from "../src/parser.ts";
import { repoRoot } from "./originals.ts";

const SRC_DIR = join(repoRoot, "packages", "transpiler", "src");
const VALUES = Object.values(DIAGNOSTIC_CODES);

function srcFiles(): string[] {
  return readdirSync(SRC_DIR)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => join(SRC_DIR, f));
}

test("diagnostics: every code is well-formed and unique", () => {
  for (const v of VALUES) assert.match(v, /^SKOTT-T\d{3}$/, v);
  assert.equal(new Set(VALUES).size, VALUES.length, "duplicate code in DIAGNOSTIC_CODES");
});

test("diagnostics: feature ranges do not collide (E02-S04 T001-T004 vs contract T010-T013)", () => {
  assert.equal(DIAGNOSTIC_CODES.BREAK_VALUE, "SKOTT-T001");
  assert.equal(DIAGNOSTIC_CODES.RT_UNTERMINATED, "SKOTT-T002");
  assert.equal(DIAGNOSTIC_CODES.NAMESPACE_SCOPE, "SKOTT-T003");
  assert.equal(DIAGNOSTIC_CODES.RT_POSITION, "SKOTT-T004");
  assert.equal(DIAGNOSTIC_CODES.CONTRACT_QUANTIFIER, "SKOTT-T010");
  assert.equal(DIAGNOSTIC_CODES.CONTRACT_SELF_FIELD, "SKOTT-T011");
  assert.equal(DIAGNOSTIC_CODES.CONTRACT_AND_SPELLING, "SKOTT-T012");
  assert.equal(DIAGNOSTIC_CODES.CONTRACT_BARE_BOOL, "SKOTT-T013");
});

test("diagnostics: no quoted code literal outside diagnostics.ts", () => {
  const offenders: string[] = [];
  for (const file of srcFiles()) {
    if (file.endsWith("diagnostics.ts")) continue;
    const src = readFileSync(file, "utf8");
    // Code positions are double-quoted literals; backticked mentions in
    // doc comments are prose (still checked against the registry below).
    for (const m of src.matchAll(/"SKOTT-T\d{3}"/g)) {
      offenders.push(`${file.split("/").pop()}: ${m[0]}`);
    }
  }
  assert.deepEqual(offenders, [], "code literals must come from DIAGNOSTIC_CODES");
});

test("diagnostics: every SKOTT-Txxx mentioned in src is registered", () => {
  const registered = new Set(VALUES);
  const unknown: string[] = [];
  for (const file of srcFiles()) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/SKOTT-T\d{3}/g)) {
      if (!registered.has(m[0])) unknown.push(`${file.split("/").pop()}: ${m[0]}`);
    }
  }
  assert.deepEqual(unknown, [], "unregistered diagnostic code mentioned in src");
});

test("diagnostics: each rejected grammar row owns a distinct code", () => {
  const byCode = new Map<string, string>();
  for (const row of PRODUCTIONS.filter((p) => p.status === "rejected")) {
    const m = row.notes.match(/SKOTT-T\d{3}/);
    assert.ok(m, `${row.name}: rejected row must name its code`);
    const prev = byCode.get(m[0]);
    assert.ok(prev === undefined, `${m[0]} claimed by both ${prev} and ${row.name}`);
    byCode.set(m[0], row.name);
    assert.ok(
      (VALUES as string[]).includes(m[0]),
      `${row.name}: ${m[0]} is not in DIAGNOSTIC_CODES`,
    );
  }
});
