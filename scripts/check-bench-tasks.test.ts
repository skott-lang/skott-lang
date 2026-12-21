// Tests for scripts/check-bench-tasks.ts pure helpers (E05-S02
// AC1a): clause ids are extracted from contract comments in all
// three arm syntaxes and compare equal as sets.
import assert from "node:assert/strict";
import test from "node:test";
import { clauseIds } from "./check-bench-tasks.ts";

test("clauseIds extracts C1..Cn from rt, skott and verus comment styles", () => {
  const rt = "//! C1: bound.\n//! C2: band.\n//! C10: later.\nensures c1 { result ≤ 4 }";
  const skott = "// C1: bound.\n// C2: band.\n// C10: later.\nensures result <= 4;";
  const verus = "// C1\nx <= 4,\n// C2\ny == 0,\n// C10\nz == 1;";
  assert.deepEqual(clauseIds(rt), ["C1", "C10", "C2"]);
  assert.deepEqual(clauseIds(skott), clauseIds(rt));
  assert.deepEqual(clauseIds(verus), clauseIds(rt));
});

test("clauseIds ignores lookalikes inside words", () => {
  assert.deepEqual(clauseIds("xC1 MAC2 C3x C4"), ["C4"]);
});
