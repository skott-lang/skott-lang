#!/usr/bin/env python3
"""Failure-path tests for scripts/gen-failing-corpus.py pure helpers.

Covers the branches that abort generation (no case files written) when the
remote build does not produce the intended class: extract_block on logs with
no compiler block, check_class marker mismatches, expected_coords on
spanless link text. Run: python3 scripts/gen-failing-corpus.test.py
"""
import importlib.util
import pathlib
import sys

here = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("gen_failing", here / "gen-failing-corpus.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

PARSE_LOG = """ERROR: build failed
error: expected a pattern
  --> tests/skott_s3/rpn/src/main.rt:58:10
58 | fn main( {
found 1 error
ERROR: Build did NOT complete successfully
"""
LINK_LOG = "error: `rpn_unproved::main` must be defined in the crate's root, with no parameters and no `async`\nTarget //x failed\n"
PROOF_BLOCK = "error: `impl-Bank-open` has goals that proofs/ doesn't answer\n  --> tests/skott_s3/bank/src/main.rt:43:5\n    goal returns, line 48 : x\nfound 1 error\n"

block = mod.extract_block(PARSE_LOG)
assert block is not None and block.startswith("error: expected a pattern")
assert "ERROR: build failed" not in block and "found 1 error" in block
assert mod.check_class("parse", block), "parse marker should match"
assert not mod.check_class("proof", block), "parse block must not pass as proof"
assert not mod.check_class("link", block), "parse block must not pass as link"

link = mod.extract_block(LINK_LOG)
assert link is not None and mod.check_class("link", link), "spanless link marker"
assert mod.expected_coords("link", link) == ("src/main.rt", None, None)

assert mod.check_class("proof", PROOF_BLOCK)
assert mod.expected_coords("proof", PROOF_BLOCK) == ("src/main.rt", 43, 5)
# Missing-goals proof text (dependency returned nothing useful) must not pass.
assert not mod.check_class("proof", "error: something else\n")

# Type leg requires a type/borrow marker, not any non-proof error.
assert mod.check_class("type", "error: expected `u64`, found `bool`\n"), "expected/found is a type marker"
assert mod.check_class("type", "error: `bool` doesn't implement `Sum<u32>`\n"), "doesn't implement (non-Termination) is a type marker"
assert mod.check_class("type", "error: `foo` has no method `bar`\n"), "has-no-method is a type marker"
assert not mod.check_class("type", PARSE_LOG), "parse text must not pass as type"
assert not mod.check_class("type", "error: expected a pattern\n"), "parse 'expected a ...' must not pass as type"
assert not mod.check_class("type", PROOF_BLOCK), "proof text must not pass as type"
assert not mod.check_class("type", "error: `main` doesn't implement `Termination`\n"), "link Termination must not pass as type"
assert not mod.check_class("type", "error: some novel frobnicate exploded\n"), "novel error must not pass as type"
# Every committed type case's verbatim text still passes the tightened leg.
import json as _json
import pathlib as _pl
for _set in ("failing", "failing-heldout"):
    for _case in sorted((_pl.Path(__file__).resolve().parent.parent / "corpus" / _set).iterdir()):
        if not _case.is_dir():
            continue  # e.g. failing-heldout/FREEZE.sha256 manifest
        if _json.loads((_case / "expected.json").read_text())["code"] == "RATTLE-TYPE-BORROW":
            assert mod.check_class("type", (_case / "compiler.txt").read_text()), f"committed type case {_case.name} must pass tightened check_class"

# No compiler block at all (bazel-only failure) -> None, generation aborts.
assert mod.extract_block("ERROR: no such target\n") is None

print("gen-failing-corpus.test.py: all failure-path checks pass")
sys.exit(0)
