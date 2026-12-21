// E06-S03 (protocol side): BakedProof helpers — sample-text
// normalisation for sourceSha256 and bake= fence extraction shared
// by `skott bake` and the site stamp gate.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BakedProofSchema, normaliseSampleText, parseBakeFences } from "../src/index.ts";

test("normaliseSampleText: CRLF/CR, trailing whitespace and trailing blank lines collapse deterministically", () => {
  assert.equal(normaliseSampleText("a  \r\nb\t\r\n\r\n"), "a\nb\n");
  assert.equal(normaliseSampleText("a\rb\n"), "a\nb\n");
  assert.equal(normaliseSampleText(""), "");
  assert.equal(normaliseSampleText("\n\n"), "");
  // Interior blank lines and leading whitespace survive.
  assert.equal(normaliseSampleText("  a\n\n  b"), "  a\n\n  b\n");
});

test("parseBakeFences: only skott fences carrying bake=<id> are returned, meta order free", () => {
  const md = [
    "```skott bake=one",
    "fn a()",
    "```",
    '```skott title="x" bake=two-y',
    "fn b()",
    "```",
    "```bash bake=nope",
    "echo hi",
    "```",
    "```skott",
    "fn untagged()",
    "```",
  ].join("\n");
  const fences = parseBakeFences(md);
  assert.deepEqual(
    fences.map((f) => f.id),
    ["one", "two-y"],
  );
  assert.equal(fences[0]?.text, "fn a()\n");
});

test("BakedProof: tick/stamp shape is strict and schemaVersion is literal 1", () => {
  const good = {
    schemaVersion: 1,
    id: "twice",
    source: "site/src/data/samples/twice.skott",
    sourceSha256: "a".repeat(64),
    generatedSha256: "b".repeat(64),
    generatedPath: "proofs/twice.rt",
    check: { mode: "proved", exit: 0 },
    diagnostics: [],
    audit: { clean: true, findings: [] },
    ticks: [{ id: "l1", kind: "requires", line: 2, statement: "requires x;", status: "proved" }],
    stamp: {
      compilerRev: "a".repeat(40),
      compilerSha256: "b".repeat(64),
      skottVersion: "0.1.0",
      edition: "0.1",
      date: "2026-12-21",
      hostKernel: "5.15.0-208-generic",
    },
  };
  assert.ok(BakedProofSchema.safeParse(good).success);
  assert.equal(BakedProofSchema.safeParse({ ...good, schemaVersion: 2 }).success, false);
  assert.equal(BakedProofSchema.safeParse({ ...good, bogus: 1 }).success, false);
  assert.equal(BakedProofSchema.safeParse({ ...good, id: "Not Kebab" }).success, false);
});
