// Grammar-coverage table tests (E02-S03 AC1): every parse* function in
// parser.ts is registered in PRODUCTIONS (decorator-free), rows ==
// productions, and the committed docs/grammar-coverage.md is exactly what
// gen-table renders (CI regenerates and diffs — here, and via --check).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PRODUCTIONS } from "../src/parser.ts";
import { renderGrammarTable } from "../src/table.ts";
import { repoRoot } from "./originals.ts";

const parserSrc = readFileSync(
  join(repoRoot, "packages", "transpiler", "src", "parser.ts"),
  "utf8",
);

function definedParseFns(): string[] {
  const names = new Set<string>();
  // Class methods (`  parseFoo(`) and standalone exports (`export function parseSource(`).
  for (const m of parserSrc.matchAll(/^ {2}((?:try)?[Pp]arse[A-Z]\w*)\s*\(/gm)) names.add(m[1]!);
  for (const m of parserSrc.matchAll(/^export function ((?:try)?[Pp]arse\w+)\s*\(/gm))
    names.add(m[1]!);
  return [...names].sort();
}

test("table: every parse* function is registered in PRODUCTIONS", () => {
  const registered = new Set(PRODUCTIONS.map((p) => p.name));
  const missing = definedParseFns().filter((n) => !registered.has(n));
  assert.deepEqual(missing, [], `unregistered parse functions: ${missing.join(", ")}`);
});

test("table: every PRODUCTIONS entry names a real parse function", () => {
  const defined = new Set(definedParseFns());
  const stale = PRODUCTIONS.filter((p) => p.fn !== null && !defined.has(p.fn));
  assert.deepEqual(
    stale.map((p) => p.name),
    [],
    "registry entries whose parse function no longer exists",
  );
  for (const p of PRODUCTIONS) {
    assert.ok(
      p.status === "lowered" || p.status === "passthrough" || p.status === "rejected",
      `${p.name}: bad status ${p.status}`,
    );
    if (p.status === "rejected")
      assert.match(p.notes, /SKOTT-T[01]\d\d/, `${p.name}: rejected row must name its code`);
  }
});

test("table: rows == productions and committed doc is current", () => {
  const rendered = renderGrammarTable();
  const rows = rendered.split("\n").filter((l) => l.startsWith("| `")).length;
  assert.equal(rows, PRODUCTIONS.length, "rows == productions");
  assert.match(rendered, new RegExp(`Productions: ${PRODUCTIONS.length} `));
  const committed = readFileSync(join(repoRoot, "docs", "grammar-coverage.md"), "utf8");
  assert.equal(
    committed,
    rendered,
    "docs/grammar-coverage.md is stale; run pnpm --filter transpiler gen-table",
  );
});

test("table: gen-table --check exits 1 when the doc is missing", () => {
  const res = spawnSync("node", ["scripts/gen-table.ts", "--check"], {
    cwd: join(repoRoot, "packages", "transpiler"),
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...process.env,
      SKOTT_GRAMMAR_COVERAGE_PATH: join(repoRoot, "docs", "__missing-grammar-coverage__.md"),
    },
  });
  assert.equal(res.status, 1, `expected exit 1, got ${res.status}: ${res.stdout}`);
  assert.match(res.stderr, /is missing/);
});

test("table: gen-table --check exits 1 when the doc is stale", () => {
  const dir = mkdtempSync(join(tmpdir(), "gen-table-stale-"));
  const stalePath = join(dir, "grammar-coverage.md");
  writeFileSync(stalePath, "stale\n");
  const res = spawnSync("node", ["scripts/gen-table.ts", "--check"], {
    cwd: join(repoRoot, "packages", "transpiler"),
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, SKOTT_GRAMMAR_COVERAGE_PATH: stalePath },
  });
  assert.equal(res.status, 1, `expected exit 1, got ${res.status}: ${res.stdout}`);
  assert.match(res.stderr, /is stale/);
});

test("table: gen-table --check agrees (CI regenerate + diff)", () => {
  const res = spawnSync("node", ["scripts/gen-table.ts", "--check"], {
    cwd: join(repoRoot, "packages", "transpiler"),
    encoding: "utf8",
    timeout: 60_000,
  });
  assert.equal(res.status, 0, `gen-table --check failed: ${res.stderr}`);
  assert.match(res.stdout, /rows == productions/);
});
