#!/usr/bin/env python3
"""E07-S02 AC3 property test: 1,000 documents from a generator with a
fixed committed seed; validate and parse must accept exactly the same
inputs. Same seed => same documents on a rerun (hash printed, and the
generator is run twice in-process to prove determinism).
Exit 0 iff all 1,000 agree."""
import argparse
import hashlib
import json
import random
import subprocess
import sys

SEED = 20261221
COUNT = 1000


def gen_value(rng, depth):
    choices = ["null", "bool", "number", "string"]
    if depth < 6:
        choices += ["array", "object"]
    kind = rng.choice(choices)
    if kind == "null":
        return None
    if kind == "bool":
        return rng.choice([True, False])
    if kind == "number":
        return rng.choice([0, 1, -1, 42, -0.5, 3.14159, 1e10, 1.5e-7, 123456789,
                           rng.randint(-10**9, 10**9), rng.uniform(-1e6, 1e6)])
    if kind == "string":
        alphabet = "abcXYZ 09é€\t\"\\\n"
        return "".join(rng.choice(alphabet) for _ in range(rng.randint(0, 12)))
    if kind == "array":
        return [gen_value(rng, depth + 1) for _ in range(rng.randint(0, 5))]
    return {f"k{rng.randint(0, 999)}_{j}": gen_value(rng, depth + 1)
            for j in range(rng.randint(0, 4))}


def generate(seed):
    rng = random.Random(seed)
    docs = []
    for idx in range(COUNT):
        value = gen_value(rng, 0)
        text = json.dumps(value, ensure_ascii=rng.choice([True, False]),
                          separators=rng.choice([(", ", ": "), (",", ":")]))
        data = text.encode("utf-8")
        if idx % 2 == 1 and data:  # mutate every second document
            data = bytearray(data)
            for _ in range(rng.randint(1, 3)):
                if not data:
                    break
                op = rng.choice(["flip", "delete", "insert"])
                pos = rng.randrange(len(data))
                if op == "flip":
                    data[pos] = rng.randint(0, 255)
                elif op == "delete":
                    del data[pos]
                else:
                    data.insert(pos, rng.randint(0, 255))
            data = bytes(data)
        docs.append(data)
    return docs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", required=True)
    args = ap.parse_args()
    docs = generate(SEED)
    again = generate(SEED)
    digest = hashlib.sha256(b"\n".join(docs)).hexdigest()
    digest2 = hashlib.sha256(b"\n".join(again)).hexdigest()
    print(f"PROPERTY seed={SEED} count={len(docs)} sha256={digest}")
    if docs != again or digest != digest2:
        print("FAIL determinism: same seed gave different documents")
        return 1
    mismatches = 0
    for i, data in enumerate(docs):
        p = subprocess.run([args.bin], input=data, capture_output=True, timeout=10)
        if p.returncode != 0:
            print(f"FAIL doc {i}: harness exit {p.returncode}")
            mismatches += 1
            continue
        fields = dict(tok.split("=", 1) for tok in p.stdout.decode("utf-8", "replace").split() if "=" in tok)
        if (fields.get("validate") == "ok") != (fields.get("parse") == "ok"):
            print(f"FAIL doc {i}: validate={fields.get('validate')} parse={fields.get('parse')} data={data[:80]!r}")
            mismatches += 1
    print(f"PROPERTY agree={len(docs) - mismatches}/{len(docs)} mismatches={mismatches}")
    return 1 if mismatches else 0


if __name__ == "__main__":
    sys.exit(main())
