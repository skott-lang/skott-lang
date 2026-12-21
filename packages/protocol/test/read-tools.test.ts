import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AuditProofOutputSchema,
  ExplainSyntaxOutputSchema,
  LookupContractInputSchema,
  LookupLemmaInputSchema,
  LookupLemmaOutputSchema,
  PendingProofsOutputSchema,
  SKOTT_TOOL_NAMES,
  TOOL_DESCRIPTIONS,
  toolDescriptionProxyTokens,
} from "../src/index.ts";

test("AC6: the 9 tool descriptions total at most 2400 UTF-8 bytes (proxy <= 600 tokens)", () => {
  assert.deepEqual(Object.keys(TOOL_DESCRIPTIONS).sort(), [...SKOTT_TOOL_NAMES].sort());
  const bytes = new TextEncoder().encode(Object.values(TOOL_DESCRIPTIONS).join("\n")).length;
  assert.ok(bytes <= 2400, `${bytes} bytes > 2400`);
  assert.ok(toolDescriptionProxyTokens() <= 600);
  assert.equal(toolDescriptionProxyTokens(), Math.ceil(bytes / 4));
});

test("AC1/AC2 input schemas: validation at the boundary", () => {
  assert.equal(LookupLemmaInputSchema.safeParse({ query: "add comm" }).success, true);
  assert.equal(LookupLemmaInputSchema.safeParse({ query: "" }).success, false);
  assert.equal(LookupLemmaInputSchema.safeParse({ query: "x", limit: 0 }).success, false);
  assert.equal(LookupLemmaInputSchema.safeParse({ query: "x", limit: 101 }).success, false);
  assert.equal(LookupContractInputSchema.safeParse({ symbol: "add" }).success, true);
  assert.equal(LookupContractInputSchema.safeParse({ query: "add" }).success, true);
  assert.equal(LookupContractInputSchema.safeParse({ symbol: "a", query: "b" }).success, false);
  assert.equal(LookupContractInputSchema.safeParse({ limit: 3 }).success, false);
  assert.equal(LookupContractInputSchema.safeParse({ symbol: "a", bogus: 1 }).success, false);
});

test("AC1-AC5 output schemas parse representative payloads and reject bad shapes", () => {
  assert.equal(
    LookupLemmaOutputSchema.safeParse({
      items: [
        { name: "add_comm", statement: "s", library: "native", file: "Nat.antt", source: "bm25" },
      ],
    }).success,
    true,
  );
  assert.equal(
    LookupLemmaOutputSchema.safeParse({
      items: [
        { name: "add_comm", statement: "s", library: "native", file: "Nat.antt", source: "other" },
      ],
    }).success,
    false,
  );
  const span = { startLine: 1, startCol: 1, endLine: 1, endCol: 2 };
  assert.equal(
    PendingProofsOutputSchema.safeParse({
      items: [{ fn: "f", file: "a.skott", span, state: "pending", reason: "r" }],
      counts: { assume: 1 },
      state: "pending",
    }).success,
    true,
  );
  assert.equal(
    PendingProofsOutputSchema.safeParse({ items: [], counts: {}, state: "unknown", hint: "h" })
      .success,
    true,
  );
  assert.equal(
    AuditProofOutputSchema.safeParse({
      findings: [{ kind: "assume", file: "a.skott", span }],
      clean: false,
      unchecked: [],
    }).success,
    true,
  );
  assert.equal(
    AuditProofOutputSchema.safeParse({
      findings: [],
      clean: true,
      unchecked: ["weakened-contract"],
    }).success,
    true,
  );
  assert.equal(ExplainSyntaxOutputSchema.safeParse({ text: "t", examples: ["e"] }).success, true);
});
