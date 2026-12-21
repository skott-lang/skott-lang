#!/usr/bin/env python3
"""E09-S02 static checks:
- README error-code table == the `pub const NAME: u32 = N;` codes in
  core/src/skott_http_core.rt (extraction diff; names and numbers,
  in order).
- README wording: the transport is stated unproved/not in this
  core, and the README never claims the transport is proved.
- The check-entry proofs mirror the Bazel proofs for the HTTP
  records (same abbrev lines in core/src/proofs/Invariants.antt
  and core/check/proofs/Invariants.antt; the check file carries
  the JSON core records additionally).
Exit 0 iff all pass."""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
lib = (ROOT / "core" / "src" / "skott_http_core.rt").read_text()
readme = (ROOT / "README.md").read_text()

problems = []
src_codes = re.findall(r"pub const ([A-Z_]+): u32 = (\d+);", lib)
rows = re.findall(r"^\| `([A-Z_]+)` \| (\d+) \|", readme, re.M)
if src_codes != rows:
    problems.append(f"error table mismatch:\n  source={src_codes}\n  readme={rows}")

for needle in ("transport (accept loop, socket", "unproved on either path"):
    if needle not in readme:
        problems.append(f"README missing wording: {needle!r}")
if "transport is proved" in readme.lower():
    problems.append("README must never claim the transport is proved")

bazel_inv = (ROOT / "core" / "src" / "proofs" / "Invariants.antt").read_text()
check_inv = (ROOT / "core" / "check" / "proofs" / "Invariants.antt").read_text()
bazel_records = re.findall(r"^abbrev pub (\S+)", bazel_inv, re.M)
for name in bazel_records:
    if f"abbrev pub {name}" not in check_inv:
        problems.append(f"check proofs missing HTTP record {name}")
json_records = re.findall(r"^abbrev pub (skott_json_core-\S+)", check_inv, re.M)
if len(json_records) != 11:
    problems.append(f"check proofs carry {len(json_records)} JSON records (want 11)")

if problems:
    print("DOCS FAIL")
    for p in problems:
        print(f"  FAIL {p}")
    sys.exit(1)
print("DOCS PASS")
