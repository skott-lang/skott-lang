#!/usr/bin/env python3
"""E07-S02 AC6+AC7 static checks:
- README error-code table == the `pub const NAME: u32 = N;` codes in
  core/src/skott_json_core.rt (extraction diff; names and numbers, in order).
- README/package wording: contains "core proved, boundary tested
  (1M calls, fuzz)", states the joined .so is not covered by a
  theorem, and never says "fully verified".
- The 1M/fuzz claim is BACKED, not just worded: docs/gates/
  M5-json-core.md must record the boundary-run evidence lines
  (`BOUNDARY calls=N ...` with N >= 1,000,000 and
  `FUZZ method=... execs=N cov=N ft=N corpus=N crashes=0 leaks=0`
  with N >= 1,000,000; an `instrumented` method additionally needs
  cov >= 100, an `uninstrumented` one must still record its figures)
  produced by `scripts/r38-gate.sh json-boundary` on r141. The
  plain present-tense claim is accepted only while that recorded
  evidence exists in the gate doc.
Exit 0 iff all pass."""
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
lib = (ROOT / "core" / "src" / "skott_json_core.rt").read_text()
readme = (ROOT / "README.md").read_text()

src_codes = re.findall(r"pub const ([A-Z_]+): u32 = (\d+);", lib)
rows = re.findall(r"^\| `([A-Z_]+)` \| (\d+) \|", readme, re.M)
problems = []
if src_codes != rows:
    problems.append(f"error table mismatch:\n  source={src_codes}\n  readme={rows}")

# E07-S03 AC1: the C header error-code enum must equal the README
# table (names without the SKOTT_JSON_ prefix, numbers, in order),
# and the shipped header must contain no callback surface.
header_path = ROOT / "include" / "skott_json.h"
header = header_path.read_text() if header_path.is_file() else ""
# Value-kind codes reuse the same prefix, so scope the extraction
# to the error enum block.
_error_block = re.search(r"enum skott_json_error_code \{(.*?)\};", header, re.S)
error_block = _error_block.group(1) if _error_block else ""
header_codes = [
    (name, num)
    for name, num in re.findall(r"SKOTT_JSON_([A-Z_]+) = (\d+),", error_block)
]
if header_codes != rows:
    problems.append(f"header error table mismatch:\n  header={header_codes}\n  readme={rows}")
if not header:
    problems.append("missing include/skott_json.h")
if "callback" in header.lower():
    problems.append("shipped header must not mention callback")

needle = "core proved, boundary tested (1M calls, fuzz)"
if needle not in readme:
    problems.append(f"README missing wording: {needle!r}")
if "not covered by a theorem" not in readme:
    problems.append("README missing: joined .so not covered by a theorem statement")
if "fully verified" in readme.lower():
    problems.append("README must never say 'fully verified'")

# AC6 backing evidence: the phrase may be published as present fact
# only with recorded 1M-call + fuzz evidence in the gate doc.
# Location: $SKOTT_JSON_GATE_DOC override, else docs/gates/ under this
# crate dir (the r38 gate syncs it there), else repo-root docs/gates/.
_candidates = [
    Path(os.environ["SKOTT_JSON_GATE_DOC"]) if os.environ.get("SKOTT_JSON_GATE_DOC") else None,
    ROOT / "docs" / "gates" / "M5-json-core.md",
    ROOT.parent.parent / "docs" / "gates" / "M5-json-core.md",
]
gate_doc_path = next((p for p in _candidates if p is not None and p.is_file()), _candidates[-1])
gate_doc = gate_doc_path.read_text() if gate_doc_path.is_file() else ""
bm = re.search(r"BOUNDARY calls=(\d+)", gate_doc)
if not bm:
    problems.append(f"gate doc {gate_doc_path} missing BOUNDARY evidence line (run scripts/r38-gate.sh json-boundary)")
elif int(bm.group(1)) < 1_000_000:
    problems.append(f"gate doc BOUNDARY calls={bm.group(1)} < 1000000")
fm = re.search(r"FUZZ method=(\S+) execs=(\d+)(?: cov=(\d+) ft=(\d+) corpus=(\d+))? crashes=0 leaks=0", gate_doc)
if not fm:
    problems.append(f"gate doc {gate_doc_path} missing FUZZ evidence line (method/execs/cov/ft/corpus/crashes=0/leaks=0)")
else:
    _method, _execs = fm.group(1), int(fm.group(2))
    _cov = int(fm.group(3)) if fm.group(3) else None
    if _execs < 1_000_000:
        problems.append(f"gate doc FUZZ execs={_execs} < 1000000")
    if _method.startswith("libfuzzer") and _cov is None:
        problems.append("gate doc FUZZ libFuzzer method records no cov/ft/corpus figures")
    elif "uninstrumented" in _method:
        # Pinned Rattle emits x86-64 itself; no SanitizerCoverage
        # path exists for the .so. The run must still record the
        # harness cov/ft/corpus it actually measured.
        if _cov is None or int(fm.group(5) or 0) < 1:
            problems.append("gate doc FUZZ method uninstrumented but records no cov/ft/corpus figures")
    elif "instrumented" in _method:
        # Floor justification: a JSON validator's modes (string,
        # number, literal, container, depth, EOF classes) yield
        # hundreds of edges once instrumented; cov < 100 would mean
        # instrumentation is not reaching the parser.
        if _cov is None or _cov < 100:
            problems.append(f"gate doc instrumented FUZZ cov={_cov} < justified floor 100")

print(f"DOCS codes={len(src_codes)} wording=checked boundary_evidence=checked")
for p in problems:
    print("FAIL", p)
print("DOCS PASS" if not problems else "DOCS FAIL")
sys.exit(1 if problems else 0)
