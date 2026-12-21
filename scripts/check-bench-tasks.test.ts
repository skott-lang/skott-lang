// Tests for scripts/check-bench-tasks.ts pure helpers (E05-S02
// AC1a/AC2a): clause ids are extracted from the machine-readable
// clause labels in all three arm syntaxes (named ensures in skott,
// labelled ensures in rt, whole-line labels in verus) — never from
// header prose — and compared as ordered sequences.
import assert from "node:assert/strict";
import test from "node:test";
import { machineClauseIds } from "./check-bench-tasks.ts";
import { generateSkottGuide } from "./gen-skott-guide.ts";

test("machineClauseIds reads skott named ensures in order", () => {
  const skott = "// C1: bound.\n// C2: band.\nensures c1: result <= 4;\nensures c2: result == 0;";
  assert.deepEqual(machineClauseIds(skott, "skott"), ["C1", "C2"]);
});

test("machineClauseIds reads rt labelled ensures, duplicates stay visible", () => {
  const rt = "//! C1: bound.\n//! C2: other.\nensures c1 { result ≤ 4 }\nensures c1 { result ≤ 9 }";
  assert.deepEqual(machineClauseIds(rt, "rt"), ["C1", "C1"]);
});

test("machineClauseIds reads verus whole-line clause labels only, not header prose", () => {
  const verus =
    "// C1: bound.\n// C2: band.\npub fn f() -> (o: u32)\n    ensures\n        // C1\n        o <= 4,\n        // C2\n        o == 0;";
  assert.deepEqual(machineClauseIds(verus, "verus"), ["C1", "C2"]);
});

test("machineClauseIds: a dropped ensures clause is visible even when prose still lists it", () => {
  const dropped =
    "// C1: bound.\n// C2: band.\n// C3: later.\nensures c1: result <= 4;\nensures c3: result == 0;";
  assert.deepEqual(machineClauseIds(dropped, "skott"), ["C1", "C3"]);
});

const TABLE = [
  "| Production | Status | Syntax | Notes |",
  "| --- | --- | --- | --- |",
  "| `foo` | lowered | `fn Foo(): u32` | a note |",
  "",
].join("\n");

test("gen-skott-guide parses a well-formed table", () => {
  const guide = generateSkottGuide(TABLE);
  assert.match(guide, /## foo \[lowered\]/);
});

test("gen-skott-guide fails closed on a truncated row instead of skipping it", () => {
  const broken = TABLE + "| `bar` | lowered |\n";
  assert.throws(() => generateSkottGuide(broken), /row has 2 cells \(<4\)/);
});
