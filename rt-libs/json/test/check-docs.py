#!/usr/bin/env python3
"""E07-S02 AC6+AC7 static checks:
- README error-code table == the `pub const NAME: u32 = N;` codes in
  core/src/lib.rt (extraction diff; names and numbers, in order).
- README/package wording: contains "core proved, boundary tested
  (1M calls, fuzz)", states the joined .so is not covered by a
  theorem, and never says "fully verified".
Exit 0 iff all pass."""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
lib = (ROOT / "core" / "src" / "lib.rt").read_text()
readme = (ROOT / "README.md").read_text()

src_codes = re.findall(r"pub const ([A-Z_]+): u32 = (\d+);", lib)
rows = re.findall(r"^\| `([A-Z_]+)` \| (\d+) \|", readme, re.M)
problems = []
if src_codes != rows:
    problems.append(f"error table mismatch:\n  source={src_codes}\n  readme={rows}")

needle = "core proved, boundary tested (1M calls, fuzz)"
if needle not in readme:
    problems.append(f"README missing wording: {needle!r}")
if "not covered by a theorem" not in readme:
    problems.append("README missing: joined .so not covered by a theorem statement")
if "fully verified" in readme.lower():
    problems.append("README must never say 'fully verified'")

print(f"DOCS codes={len(src_codes)} wording=checked")
for p in problems:
    print("FAIL", p)
print("DOCS PASS" if not problems else "DOCS FAIL")
sys.exit(1 if problems else 0)
