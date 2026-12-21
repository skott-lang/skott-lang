#!/usr/bin/env python3
"""E07-S02 conformance + hand-case harness.

Runs the compiled json_harness binary over:
  - the vendored nst/JSONTestSuite parsing corpus
    (test-data/json-testsuite/, prefix y_=must-accept, n_=must-reject,
    i_=implementation-defined: outcome recorded, listed, not gated)
  - the 58 hand cases (test-data/hand/manifest.jsonl; entry with
    "special":"1mib-string" is generated here, never committed)
Prints pass counts and the implementation-defined list.
Exit 0 iff every must-accept/must-reject/hand case has the expected
outcome and parse accepts exactly what validate accepts on every input.
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path


def run(binpath, data: bytes, timeout=10):
    p = subprocess.run([binpath], input=data, capture_output=True, timeout=timeout)
    if p.returncode != 0:
        raise RuntimeError(f"harness exit {p.returncode}: {p.stderr[:200]!r}")
    line = p.stdout.decode("utf-8", "replace").strip()
    fields = dict(tok.split("=", 1) for tok in line.split(" ") if "=" in tok)
    return fields


def accepted(fields, key="validate"):
    return fields[key] == "ok"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", required=True)
    ap.add_argument("--root", default=str(Path(__file__).resolve().parent.parent))
    args = ap.parse_args()
    root = Path(args.root)
    suite = root / "test-data" / "json-testsuite"
    hand = root / "test-data" / "hand"
    failures = []
    counts = {"y_pass": 0, "y_total": 0, "n_pass": 0, "n_total": 0}
    impl_defined = []

    def check(data: bytes, name: str, expect, bucket=None):
        try:
            f = run(args.bin, data)
        except Exception as e:  # harness crash/timeout is a failure, never skipped
            failures.append(f"{name}: harness error {e}")
            return
        if accepted(f, "validate") != accepted(f, "parse"):
            failures.append(f"{name}: validate/parse disagree {f}")
        got_ok = accepted(f)
        if bucket:
            counts[bucket + "_total"] += 1
        if expect is None:
            impl_defined.append((name, "accept" if got_ok else "reject"))
            return
        if expect == "ok":
            expect = True
        if isinstance(expect, str) and expect.startswith("err:"):
            want_code = expect[4:]
            got = f["validate"]
            good = got.startswith("err:") and got.split(":")[1] == want_code
        else:
            good = got_ok == expect
        if good:
            if bucket:
                counts[bucket + "_pass"] += 1
        else:
            failures.append(f"{name}: expected {expect} got {f['validate']}")

    for path in sorted(suite.glob("*.json")):
        data = path.read_bytes()
        if path.name.startswith("y_"):
            check(data, path.name, True, "y")
        elif path.name.startswith("n_"):
            check(data, path.name, False, "n")
        elif path.name.startswith("i_"):
            check(data, path.name, None)
        else:
            failures.append(f"{path.name}: unknown prefix")

    hand_total = hand_pass = 0
    for line in (hand / "manifest.jsonl").read_text().splitlines():
        if not line.strip():
            continue
        case = json.loads(line)
        hand_total += 1
        if case.get("special") == "1mib-string":
            data = b'"' + b"a" * (1024 * 1024) + b'"'
        else:
            data = (hand / case["file"]).read_bytes()
        before = len(failures)
        check(data, f"hand:{case['name']}", case["expect"])
        if "arrlen" in case or "item0" in case or "obja" in case:
            f = run(args.bin, data)
            if "arrlen" in case and f.get("arr") != str(case["arrlen"]):
                failures.append(f"hand:{case['name']}: arrlen expected {case['arrlen']} got {f.get('arr')}")
            if "item0" in case and f.get("item0") != ":".join(map(str, case["item0"])):
                failures.append(f"hand:{case['name']}: item0 expected {case['item0']} got {f.get('item0')}")
            if "obja" in case and f.get("obja") != ":".join(map(str, case["obja"])):
                failures.append(f"hand:{case['name']}: obja expected {case['obja']} got {f.get('obja')}")
        if len(failures) == before:
            hand_pass += 1

    print(f"SUITE y_pass={counts['y_pass']}/{counts['y_total']} "
          f"n_pass={counts['n_pass']}/{counts['n_total']}")
    print(f"HAND pass={hand_pass}/{hand_total}")
    print(f"IMPL-DEFINED ({len(impl_defined)}):")
    for name, outcome in impl_defined:
        print(f"  {outcome} {name}")
    if failures:
        print(f"FAILURES ({len(failures)}):")
        for f in failures:
            print(f"  {f}")
        return 1
    print("HARNESS PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
