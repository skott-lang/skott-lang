// E02-S01 (SPK3b) contract goldens: every program under corpus/contracts/
// was authored first as a hand-written .rt (real Rattle contract syntax from
// the pinned REFERENCE.md), then ported to a .skott twin. The spike emitter
// must lower each twin token-equal to its hand-written original, except the
// two programs whose construct the frozen subset marks rejected surface
// syntax (quantifiers, c06; impl Model / self.field model, c11) -- those
// twins are deliberately weaker and are asserted unequal here so the
// rejection stays data-driven (docs/contract-subset.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tokensEqual } from "../src/lexer.ts";
import { transpile } from "../src/cli.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");
const contractsDir = join(repoRoot, "corpus", "contracts");

// Constructs the subset marks rejected in .skott surface syntax.
const REJECTED = new Set(["c06_quantifier", "c11_model_score"]);

const ids = readdirSync(contractsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

test("contracts corpus has at least 10 programs", () => {
  assert.ok(ids.length >= 10, `found ${ids.length} contract programs`);
});

let equalCount = 0;
for (const id of ids) {
  const relation = REJECTED.has(id)
    ? "rejected surface: twin asserted NOT token-equal to hand-written .rt"
    : "twin lowers token-equal to hand-written .rt";
  test(`contract golden: ${id} ${relation}`, () => {
    const base = join(contractsDir, id);
    const { code } = transpile(readFileSync(join(base, "main.skott"), "utf8"), `corpus/contracts/${id}/main.skott`);
    const expected = readFileSync(join(base, "main.rt"), "utf8");
    const result = tokensEqual(code, expected);
    if (REJECTED.has(id)) {
      assert.equal(result.equal, false, `${id} is a rejected-surface-syntax program; its twin must stay unequal`);
    } else {
      assert.ok(result.equal, `${id}: ${result.detail}\n--- emitted ---\n${code}`);
      equalCount++;
    }
  });
}

test("contracts goldens: at least 8 of 10 twins token-equal", () => {
  console.log(`contract goldens token-equal: ${equalCount}/${ids.length}`);
  assert.ok(equalCount >= 8, `only ${equalCount} token-equal`);
});
