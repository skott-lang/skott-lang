import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DECISION_PROVISIONAL,
  DecisionSchema,
  decisionFlatJsonSchema,
  decisionJsonSchema,
} from "../src/index.ts";

test("provisional Decision (E04-S01): valid flat decisions pass, unknown kind / extra keys rejected", () => {
  assert.equal(DECISION_PROVISIONAL, true, "marked provisional until E04-S02 owns the final union");
  assert.ok(DecisionSchema.safeParse({ kind: "command", rationale: "r", argv: ["check"] }).success);
  assert.ok(DecisionSchema.safeParse({ kind: "refuse", rationale: "r" }).success);
  assert.ok(!DecisionSchema.safeParse({ kind: "bogus", rationale: "r" }).success, "unknown kind rejected");
  assert.ok(!DecisionSchema.safeParse({ kind: "refuse", rationale: "r", shell: "rm -rf ~" }).success, "extra keys rejected");
  assert.ok(!DecisionSchema.safeParse({ kind: "command", rationale: "r", argv: "check" }).success, "argv must be string[]");
  assert.ok(!DecisionSchema.safeParse({ rationale: "r" }).success, "kind required");
});

test("decision JSON schemas: full carries oneOf, flat carries no oneOf/minItems/pattern (AC1a)", () => {
  const full = JSON.stringify(decisionJsonSchema());
  const flat = JSON.stringify(decisionFlatJsonSchema());
  assert.ok(full.includes("oneOf"), "full schema is the degrade-probe schema");
  assert.ok(!flat.includes("oneOf"), "flat schema has no oneOf");
  assert.ok(!flat.includes("minItems"), "flat schema has no minItems");
  assert.ok(!flat.includes("pattern"), "flat schema has no pattern");
});
