// Held-out golden tests (E02-S02 AC1, as amended): all 16 held-out corpus
// programs run against the upstream originals from the sha256-verified
// cache (./originals.ts). E02-S03 AC5: all 16 programs are token-equal
// with 0 failures (`mut self`, `where`, `[x; n]`, closures and the other
// port spellings lower per docs/grammar-coverage.md). The token-equal
// count is printed and must not drop below the committed baseline (16)
// in ./heldout-baseline.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { transpile, SUPPORTED_EDITION } from "../src/index.ts";
import { tokensEqual } from "../src/lexer.ts";
import { DiagnosticSchema, SourceMapV1Schema } from "../../protocol/src/index.ts";
import { readOriginal, repoRoot } from "./originals.ts";

const PROGRAMS = [
  "bowling_night",
  "dungeon_crawl",
  "game_of_life",
  "generic_search_tree",
  "grocery_receipt",
  "library_loans",
  "life",
  "lunar_lander",
  "matrix_product",
  "maze",
  "maze_solver",
  "prime_explorer",
  "sequences",
  "shape_report",
  "tic_tac_toe",
  "weekly_timesheet",
] as const;

interface Baseline {
  tokenEqualBaseline: number;
  total: number;
}
const baseline = JSON.parse(
  readFileSync(join(repoRoot, "packages", "transpiler", "test", "heldout-baseline.json"), "utf8"),
) as Baseline;
assert.equal(
  baseline.total,
  PROGRAMS.length,
  "baseline total must match the held-out program count",
);
assert.ok(
  Number.isInteger(baseline.tokenEqualBaseline) && baseline.tokenEqualBaseline >= 0,
  "baseline must be a non-negative integer",
);

type Outcome = { name: string; equal: boolean; detail: string };
const outcomes: Outcome[] = [];
for (const name of PROGRAMS) {
  const skott = readFileSync(
    join(repoRoot, "corpus", "programs", "held-out", `${name}.skott`),
    "utf8",
  );
  const expected = readOriginal(name);
  let outcome: Outcome;
  try {
    const { rt, map, diagnostics } = transpile(skott, {
      file: `corpus/programs/held-out/${name}.skott`,
      edition: SUPPORTED_EDITION,
    });
    for (const d of diagnostics) DiagnosticSchema.parse(d);
    SourceMapV1Schema.parse(map);
    const r = tokensEqual(rt, expected);
    outcome = { name, equal: r.equal, detail: r.detail };
  } catch (err) {
    // A parse rejection is a DIFF against the original, not a silent pass:
    // it is counted below and only excused by the baseline floor.
    outcome = { name, equal: false, detail: err instanceof Error ? err.message : String(err) };
  }
  outcomes.push(outcome);
  console.log(`held-out ${name}: ${outcome.equal ? "PASS" : "DIFF"} (${outcome.detail})`);
}

const tokenEqualCount = outcomes.filter((o) => o.equal).length;
console.log(
  `held-out token-equal: ${tokenEqualCount}/${PROGRAMS.length} (baseline ${baseline.tokenEqualBaseline})`,
);

for (const o of outcomes) {
  test(`held-out: ${o.name} ${o.equal ? "PASS" : "DIFF"} vs original`, () => {
    // Per-program honesty: assert token equality itself (the baseline test
    // below remains the collective floor on top of it).
    assert.ok(o.equal, `held-out ${o.name} is not token-equal to its original: ${o.detail}`);
  });
}

test("held-out: token-equal count is not below the committed baseline", () => {
  assert.ok(
    tokenEqualCount >= baseline.tokenEqualBaseline,
    `held-out token-equal count dropped: ${tokenEqualCount} < baseline ${baseline.tokenEqualBaseline} ` +
      `(${outcomes
        .filter((o) => !o.equal)
        .map((o) => o.name)
        .join(", ")})`,
  );
});
