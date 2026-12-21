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


WS = b" \t\n\r"


def skip_ws_b(data, i):
    while i < len(data) and data[i] in WS:
        i += 1
    return i


def string_end_b(data, i):  # closing-quote index, i at opening quote
    i += 1
    while i < len(data):
        if data[i] == 0x5C:  # backslash
            i += 2
        elif data[i] == 0x22:  # quote
            return i
        else:
            i += 1
    raise ValueError("unterminated")


def skip_value_b(data, i):  # end-exclusive index of the value at i (valid input)
    c = data[i]
    if c == 0x22:
        return string_end_b(data, i) + 1
    if c in (0x5B, 0x7B):  # [ {
        depth = 0
        while i < len(data):
            ch = data[i]
            if ch == 0x22:
                i = string_end_b(data, i) + 1
                continue
            if ch in (0x5B, 0x7B):
                depth += 1
            elif ch in (0x5D, 0x7D):
                depth -= 1
                if depth == 0:
                    return i + 1
            i += 1
        raise ValueError("unterminated container")
    while i < len(data) and data[i] not in b",]} \t\n\r":
        i += 1
    return i


def reference_accessor_fields(data):
    """Expected harness fields for a valid document, computed over the raw
    bytes (spans are byte offsets, escapes undecoded). object_get probes
    the raw key b'a' exactly as the harness binary does."""
    value = json.loads(data.decode("utf-8"))
    i = skip_ws_b(data, 0)
    if value is None:
        return {"type": "0"}
    if isinstance(value, bool):
        return {"type": "1"}
    if isinstance(value, (int, float)):
        j = i
        while j < len(data) and data[j] in b"-0123456789.eE+":
            j += 1
        return {"type": "2", "span": f"num:{i}:{j}"}
    if isinstance(value, str):
        return {"type": "3", "span": f"str:{i + 1}:{string_end_b(data, i)}"}
    if isinstance(value, list):
        out = {"type": "4", "arr": str(len(value))}
        k = skip_ws_b(data, i + 1)
        out["item0"] = f"{k}:{skip_value_b(data, k)}" if data[k:k + 1] != b"]" else "-"
        return out
    out = {"type": "5"}
    k = skip_ws_b(data, i + 1)
    out["obja"] = "-"
    if data[k:k + 1] != b"}":
        while True:
            ke = string_end_b(data, k)
            colon = skip_ws_b(data, ke + 1)
            vstart = skip_ws_b(data, colon + 1)
            vend = skip_value_b(data, vstart)
            if data[k + 1:ke] == b"a":
                out["obja"] = f"{vstart}:{vend}"
                break
            k = skip_ws_b(data, vend)
            if data[k:k + 1] != b",":
                break
            k = skip_ws_b(data, k + 1)
    return out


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
    accessor_checked = 0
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
            continue
        # Accessor values vs an independent Python reference over the raw
        # bytes: type code, string/number spans, array len + item0 span,
        # object_get(b'a') span. Only meaningful where both sides accept.
        try:
            ref = reference_accessor_fields(data)
        except Exception:
            ref = None
        if fields.get("validate") == "ok" and ref is None:
            print(f"FAIL doc {i}: core accepts but Python reference cannot parse data={data[:80]!r}")
            mismatches += 1
            continue
        if fields.get("validate") != "ok" and ref is not None:
            print(f"FAIL doc {i}: core rejects but Python parses data={data[:80]!r}")
            mismatches += 1
            continue
        if ref is not None:
            accessor_checked += 1
            bad = {k: (fields.get(k), v) for k, v in ref.items() if fields.get(k) != v}
            expected_span = ref.get("span", "-")
            if fields.get("span") != expected_span:
                bad["span"] = (fields.get("span"), expected_span)
            if bad:
                print(f"FAIL doc {i}: accessor mismatch {bad} data={data[:80]!r}")
                mismatches += 1
    print(f"PROPERTY agree={len(docs) - mismatches}/{len(docs)} mismatches={mismatches} accessor_checked={accessor_checked}")
    return 1 if mismatches else 0


if __name__ == "__main__":
    sys.exit(main())
