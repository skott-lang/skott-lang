import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  DecisionSchema,
  decisionFlatJsonSchema,
  decisionJsonSchema,
  validateDecision,
  type LemmaIndex,
} from "../src/index.ts";

const fixtureIndex: LemmaIndex = {
  exists: (name) => new Set(["Nat.add_comm", "Nat.zero_add"]).has(name),
};

// AC1: 2 schema tests per variant (valid + invalid payload) = 10.
test("AC1 command: valid argv passes; missing/empty/non-array argv rejected", () => {
  assert.ok(
    DecisionSchema.safeParse({
      kind: "command",
      rationale: "r",
      confidence: 0.9,
      argv: ["check", "main.skott"],
    }).success,
  );
  assert.ok(
    !DecisionSchema.safeParse({ kind: "command", rationale: "r" }).success,
    "argv required for command",
  );
  assert.ok(
    !DecisionSchema.safeParse({ kind: "command", rationale: "r", argv: [] }).success,
    "argv must be non-empty",
  );
  assert.ok(
    !DecisionSchema.safeParse({ kind: "command", rationale: "r", argv: "check" }).success,
    "argv must be string[]",
  );
});

test("AC1 repair-strategy: closed enum passes; unknown strategy / wrong payload rejected", () => {
  assert.ok(
    DecisionSchema.safeParse({
      kind: "repair-strategy",
      rationale: "r",
      strategy: "fix-type-error",
    }).success,
  );
  assert.ok(
    !DecisionSchema.safeParse({
      kind: "repair-strategy",
      rationale: "r",
      strategy: "delete-everything",
    }).success,
    "strategy outside the closed list",
  );
  assert.ok(
    !DecisionSchema.safeParse({ kind: "repair-strategy", rationale: "r", argv: ["check"] }).success,
    "argv is not a repair payload",
  );
});

test("AC1 lemma-pick: <=10 lemmas pass schema; 11 lemmas or empty list rejected", () => {
  assert.ok(
    DecisionSchema.safeParse({
      kind: "lemma-pick",
      rationale: "r",
      lemmas: ["Nat.add_comm", "Nat.zero_add"],
    }).success,
  );
  assert.ok(
    !DecisionSchema.safeParse({
      kind: "lemma-pick",
      rationale: "r",
      lemmas: Array.from({ length: 11 }, (_v, i) => `L${i}`),
    }).success,
    "max 10 lemmas",
  );
  assert.ok(
    !DecisionSchema.safeParse({ kind: "lemma-pick", rationale: "r", lemmas: [] }).success,
    "at least one lemma",
  );
});

test("AC1 lemma-pick vs index: present lemmas pass validateDecision; absent lemma rejected; no index fails closed", () => {
  const ok = validateDecision(
    { kind: "lemma-pick", rationale: "r", lemmas: ["Nat.add_comm"] },
    fixtureIndex,
  );
  assert.equal(ok.ok, true);
  const absent = validateDecision(
    { kind: "lemma-pick", rationale: "r", lemmas: ["Nat.add_comm", "Nat.fake_lemma"] },
    fixtureIndex,
  );
  assert.equal(absent.ok, false, "lemma absent from the index is rejected");
  if (!absent.ok) assert.match(absent.reason, /Nat\.fake_lemma/);
  const noIndex = validateDecision({
    kind: "lemma-pick",
    rationale: "r",
    lemmas: ["Nat.add_comm"],
  });
  assert.equal(noIndex.ok, false, "no index supplied -> fail closed");
  const throwing: LemmaIndex = {
    exists: () => {
      throw new Error("index down");
    },
  };
  assert.equal(
    validateDecision({ kind: "lemma-pick", rationale: "r", lemmas: ["Nat.add_comm"] }, throwing).ok,
    false,
    "index failure -> fail closed",
  );
});

test("AC1 escalate: closed reason enum passes; unknown reason / string reason rejected", () => {
  assert.ok(
    DecisionSchema.safeParse({ kind: "escalate", rationale: "r", reason: "needs-stronger-model" })
      .success,
  );
  assert.ok(
    !DecisionSchema.safeParse({ kind: "escalate", rationale: "r", reason: "just-because" }).success,
    "reason outside the closed enum",
  );
  assert.ok(
    !DecisionSchema.safeParse({ kind: "escalate", rationale: "r" }).success,
    "reason required for escalate",
  );
});

test("AC1 refuse: rationale-only passes; any payload field rejected", () => {
  assert.ok(DecisionSchema.safeParse({ kind: "refuse", rationale: "cannot help" }).success);
  assert.ok(
    DecisionSchema.safeParse({ kind: "refuse", rationale: "cannot help", confidence: 0 }).success,
  );
  assert.ok(
    !DecisionSchema.safeParse({ kind: "refuse", rationale: "r", argv: ["check"] }).success,
    "refuse carries no argv",
  );
  assert.ok(
    !DecisionSchema.safeParse({ kind: "refuse", rationale: "r", lemmas: ["Nat.add_comm"] }).success,
    "refuse carries no lemmas",
  );
});

test("AC1 edges: unknown kind, extra keys, confidence out of range, missing rationale rejected; confidence is display-only data", () => {
  assert.ok(
    !DecisionSchema.safeParse({ kind: "bogus", rationale: "r" }).success,
    "unknown kind rejected",
  );
  assert.ok(
    !DecisionSchema.safeParse({
      kind: "command",
      rationale: "r",
      argv: ["check"],
      shell: "rm -rf ~",
    }).success,
    "extra keys rejected",
  );
  assert.ok(
    !DecisionSchema.safeParse({ kind: "command", rationale: "r", argv: ["check"], confidence: 1.5 })
      .success,
    "confidence > 1 rejected",
  );
  assert.ok(
    !DecisionSchema.safeParse({
      kind: "command",
      rationale: "r",
      argv: ["check"],
      confidence: -0.1,
    }).success,
    "confidence < 0 rejected",
  );
  assert.ok(
    !DecisionSchema.safeParse({ kind: "command", argv: ["check"] }).success,
    "rationale required (common field)",
  );
  assert.ok(!DecisionSchema.safeParse(null).success);
  assert.ok(
    !DecisionSchema.safeParse({ kind: "command", rationale: "r", argv: ["check", 42] }).success,
    "argv elements must be strings",
  );
});

test("decision JSON schemas: full carries oneOf, flat carries no oneOf/minItems/maxItems/pattern (AC1a degrade probe)", () => {
  const full = JSON.stringify(decisionJsonSchema());
  const flat = JSON.stringify(decisionFlatJsonSchema());
  assert.ok(full.includes("oneOf"), "full schema is the degrade-probe schema");
  assert.ok(!flat.includes("oneOf"), "flat schema has no oneOf");
  assert.ok(!flat.includes("minItems"), "flat schema has no minItems");
  assert.ok(!flat.includes("maxItems"), "flat schema has no maxItems");
  assert.ok(!flat.includes("pattern"), "flat schema has no pattern");
});

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, stable((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

test("AC1a snapshot: Decision JSON schema matches test/decision-snapshot.json (re-accept deliberately)", () => {
  const path = join(dirname(fileURLToPath(import.meta.url)), "decision-snapshot.json");
  const snapshot = JSON.parse(readFileSync(path, "utf8")) as unknown;
  assert.deepEqual(
    stable(decisionJsonSchema()),
    stable(snapshot),
    "Decision schema changed: re-accept the snapshot deliberately (E02-S11 adopts this file)",
  );
});
