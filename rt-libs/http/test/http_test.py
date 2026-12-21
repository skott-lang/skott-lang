#!/usr/bin/env python3
"""E09-S02 table/golden driver for the proved HTTP core harness.

Runs the harness binary (built by scripts/r38-gate.sh http on r38)
over a committed table of request byte strings and asserts the
parse result, the JSON-gate result, and byte-exact golden
responses.

AC1: >= 25 table rows including >= 5 over-cap, >= 5 malformed and
>= 5 smuggling rows (one per named smuggling case: conflicting
Content-Length; Content-Length with Transfer-Encoding; negative
length; overflowing length; bare-LF header line).
AC3: 3 JSON-gate rows (valid, invalid, empty body).
AC4: 5 golden responses byte-compared against test-data/golden/
and against the independent reference bytes constructed here.

Exit 0 iff every row passes. Prints CASE lines and a SUMMARY."""
import argparse
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent  # rt-libs/http

# Stable codes (mirror of core/src/skott_http_core.rt pub consts;
# test/check-docs.py diffs the two tables).
UNEXPECTED_END = 1
BAD_REQUEST_LINE = 2
BAD_HEADER = 3
BARE_LF = 4
TOO_MANY_HEADERS = 5
HEAD_TOO_LARGE = 6
CL_INVALID = 7
CL_NEGATIVE = 8
CL_OVERFLOW = 9
CL_CONFLICT = 10
TE_WITH_CL = 11
TE_UNSUPPORTED = 12
BODY_SHORT = 13


def run(bin_path, mode, data: bytes) -> bytes:
    p = subprocess.run([str(bin_path), mode], input=data, capture_output=True)
    if p.returncode != 0:
        raise RuntimeError(f"harness {mode} rc={p.returncode}: {p.stderr!r}")
    return p.stdout


def parse_ok_line(line: bytes):
    """Parse the harness ok-line (length-prefixed spans)."""
    pos = 0

    def take_span(tag):
        nonlocal pos
        assert line[pos:pos + len(tag)] == tag, (tag, line[pos:])
        pos += len(tag)
        colon = line.index(b":", pos)
        n = int(line[pos:colon])
        pos = colon + 1
        raw = line[pos:pos + n]
        assert len(raw) == n
        pos += n
        return raw

    def take_word(tag):
        nonlocal pos
        assert line[pos:pos + len(tag)] == tag, (tag, line[pos:])
        pos += len(tag)
        sp = line.find(b" ", pos)
        if sp < 0:
            sp = len(line)
        w = line[pos:sp]
        pos = sp
        return w

    def take_space():
        nonlocal pos
        if pos < len(line) and line[pos:pos + 1] == b" ":
            pos += 1

    method = take_span(b"ok method=")
    take_space()
    path = take_span(b"path=")
    take_space()
    consumed = int(take_word(b"consumed="))
    take_space()
    bodyhex = take_word(b"bodyhex=")
    take_space()
    nhead = int(take_word(b"nhead="))
    headers = []
    for i in range(nhead):
        take_space()
        name = take_span(f"h{i}=".encode())
        assert line[pos:pos + 1] == b"="
        pos += 1
        value = take_span(b"")
        headers.append((name, value))
    return {
        "method": method,
        "path": path,
        "consumed": consumed,
        "body": bytes.fromhex(bodyhex.decode()),
        "headers": headers,
    }


def req(*lines: bytes, body: bytes = b"") -> bytes:
    return b"\r\n".join(lines) + b"\r\n\r\n" + body


def head_of_size(total: int) -> bytes:
    """A GET request whose head (through the final CRLF) is exactly
    `total` bytes, via one padded X-Pad header. Requires total >=
    len(base) + minimal value."""
    base_head = b"GET / HTTP/1.1\r\nX-Pad: \r\n\r\n"
    pad = total - len(base_head)
    assert pad >= 0
    return b"GET / HTTP/1.1\r\nX-Pad: " + b"a" * pad + b"\r\n\r\n"


def many_headers(n: int) -> bytes:
    lines = [b"GET / HTTP/1.1"]
    lines += [f"X-H{i}: v".encode() for i in range(n)]
    return req(*lines)


def build_cases():
    cases = []  # (category, name, data, expected)
    # expected: ("ok", dict) | ("err", code, offset|None)

    # --- positive rows -------------------------------------------------
    d = req(b"GET /hello HTTP/1.1", b"Host: example.test")
    cases.append(("ok", "simple-get", d, ("ok", {
        "method": b"GET", "path": b"/hello", "consumed": len(d),
        "body": b"", "headers": [(b"Host", b"example.test")]})))
    d = req(b"POST /submit HTTP/1.1", b"Host: h", b"Content-Length: 5",
             b"X-A:   spaced value  ", body=b"hello")
    cases.append(("ok", "post-cl-trim", d, ("ok", {
        "method": b"POST", "path": b"/submit", "consumed": len(d),
        "body": b"hello",
        "headers": [(b"Host", b"h"), (b"Content-Length", b"5"),
                    (b"X-A", b"spaced value")]})))
    d = req(b"POST /x HTTP/1.1", b"Content-Length: 5", b"Content-Length: 5",
             body=b"hello")
    cases.append(("ok", "duplicate-identical-cl", d, ("ok", {
        "method": b"POST", "path": b"/x", "consumed": len(d), "body": b"hello",
        "headers": [(b"Content-Length", b"5"), (b"Content-Length", b"5")]})))
    d = req(b"POST /x HTTP/1.1", b"Content-Length: 4", body=b"a\nb\n")
    cases.append(("ok", "bare-lf-in-body", d, ("ok", {
        "method": b"POST", "path": b"/x", "consumed": len(d), "body": b"a\nb\n",
        "headers": [(b"Content-Length", b"4")]})))
    d = req(b"POST /x HTTP/1.1", b"Content-Length: 3", body=b"abc") + b"NEXT"
    cases.append(("ok", "pipelined-tail", d, ("ok", {
        "method": b"POST", "path": b"/x", "consumed": len(d) - 4, "body": b"abc",
        "headers": [(b"Content-Length", b"3")]})))
    d = req(b"POST /x HTTP/1.1", b"content-length: 3", body=b"abc")
    cases.append(("ok", "cl-case-insensitive", d, ("ok", {
        "method": b"POST", "path": b"/x", "consumed": len(d), "body": b"abc",
        "headers": [(b"content-length", b"3")]})))
    d = req(b"POST /x HTTP/1.1", b"Content-Length: 005", body=b"hello")
    cases.append(("ok", "cl-leading-zeros", d, ("ok", {
        "method": b"POST", "path": b"/x", "consumed": len(d), "body": b"hello",
        "headers": [(b"Content-Length", b"005")]})))
    d = req(b"GET /a/b?x=1&y=2 HTTP/1.1")
    cases.append(("ok", "path-query", d, ("ok", {
        "method": b"GET", "path": b"/a/b?x=1&y=2", "consumed": len(d),
        "body": b"", "headers": []})))
    d = req(b"GET / HTTP/1.1", b"X-T:\t\tv\t")
    cases.append(("ok", "tab-trim", d, ("ok", {
        "method": b"GET", "path": b"/", "consumed": len(d), "body": b"",
        "headers": [(b"X-T", b"v")]})))
    d = many_headers(100)
    cases.append(("ok", "exactly-100-headers", d, ("ok", {
        "method": b"GET", "path": b"/", "consumed": len(d), "body": b"",
        "headers": [(f"X-H{i}".encode(), b"v") for i in range(100)]})))
    d = head_of_size(8192)
    cases.append(("ok", "head-exactly-8192", d, ("ok", {
        "method": b"GET", "path": b"/", "consumed": 8192, "body": b"",
        "headers": [(b"X-Pad", b"a" * (8192 - len(b"GET / HTTP/1.1\r\nX-Pad: \r\n\r\n")))]})))
    d = req(b"get /low HTTP/1.1")
    cases.append(("ok", "lowercase-method", d, ("ok", {
        "method": b"get", "path": b"/low", "consumed": len(d), "body": b"",
        "headers": []})))
    d = req(b"POST /x HTTP/1.1", b"Content-Length: 0")
    cases.append(("ok", "cl-zero", d, ("ok", {
        "method": b"POST", "path": b"/x", "consumed": len(d), "body": b"",
        "headers": [(b"Content-Length", b"0")]})))
    d = req(b"GET / HTTP/1.1", b"X-Empty:")
    cases.append(("ok", "empty-header-value", d, ("ok", {
        "method": b"GET", "path": b"/", "consumed": len(d), "body": b"",
        "headers": [(b"X-Empty", b"")]})))

    # --- over-cap rows (5+) ---------------------------------------------
    d = many_headers(101)
    off = d.index(b"X-H100:")
    cases.append(("over-cap", "101-headers", d, ("err", TOO_MANY_HEADERS, off)))
    d = head_of_size(8193)
    cases.append(("over-cap", "head-8193", d, ("err", HEAD_TOO_LARGE, 8192)))
    d = req(b"GET / HTTP/1.1", b"X-Pad: " + b"a" * 9000)
    cases.append(("over-cap", "head-9000-single", d, ("err", HEAD_TOO_LARGE, 8192)))
    d = req(b"POST /x HTTP/1.1", b"Content-Length: 99999999999999999999999999",
             body=b"hi")
    cases.append(("over-cap", "cl-26-digit-overflow", d,
                  ("err", CL_OVERFLOW, d.index(b"9999"))))
    d = req(b"POST /x HTTP/1.1", b"Content-Length: 18446744073709551615",
             body=b"hi")
    cases.append(("over-cap", "cl-u64max-body-short", d,
                  ("err", BODY_SHORT, len(d))))
    # The last header line ends at 8191 (within cap); only the
    # terminating blank line's CRLF pushes the head to 8193.
    d = head_of_size(8193)[:-2] + b"\r\n"
    assert len(d) == 8193, len(d)
    cases.append(("over-cap", "head-crosses-at-blank-line", d,
                  ("err", HEAD_TOO_LARGE, 8192)))
    d = req(b"POST /x HTTP/1.1", b"Content-Length: 100", body=b"short")
    cases.append(("over-cap", "cl-beyond-input", d, ("err", BODY_SHORT, len(d))))

    # --- malformed rows (5+) ---------------------------------------------
    cases.append(("malformed", "version-1.0",
                  req(b"GET /x HTTP/1.0"), ("err", BAD_REQUEST_LINE, 7)))
    d = b"GET /x\r\n\r\n"
    cases.append(("malformed", "missing-version", d,
                  ("err", BAD_REQUEST_LINE, d.index(b"\r\n"))))
    cases.append(("malformed", "bad-method-char",
                  req(b"GE@T /x HTTP/1.1"), ("err", BAD_REQUEST_LINE, 0)))
    d = req(b"GET / HTTP/1.1", b"BadHeader")
    cases.append(("malformed", "header-no-colon", d,
                  ("err", BAD_HEADER, d.index(b"BadHeader"))))
    d = req(b"GET / HTTP/1.1", b"X-A : v")
    cases.append(("malformed", "space-before-colon", d,
                  ("err", BAD_HEADER, d.index(b"X-A"))))
    d = req(b"GET / HTTP/1.1", b"X-A: a\x01b")
    cases.append(("malformed", "ctl-in-value", d,
                  ("err", BAD_HEADER, d.index(b"a\x01b"))))
    d = b"GET / HTTP/1.1\r\nHost: h\r\n"
    cases.append(("malformed", "unterminated-head", d,
                  ("err", UNEXPECTED_END, len(d))))
    d = req(b"GET / HTTP/1.1", b"X-A: a\rb")
    cases.append(("malformed", "bare-cr-in-value", d,
                  ("err", BAD_HEADER, d.index(b"a\rb") + 1)))
    cases.append(("malformed", "empty-path",
                  req(b"GET  HTTP/1.1"), ("err", BAD_REQUEST_LINE, 4)))
    cases.append(("malformed", "path-not-slash",
                  req(b"GET abc HTTP/1.1"), ("err", BAD_REQUEST_LINE, 4)))
    d = req(b"POST /x HTTP/1.1", b"Content-Length: 5x", body=b"hello")
    cases.append(("malformed", "cl-non-digit", d,
                  ("err", CL_INVALID, d.index(b"5x") + 1)))
    d = req(b"POST /x HTTP/1.1", b"Content-Length:")
    cases.append(("malformed", "cl-empty", d,
                  ("err", CL_INVALID, d.index(b"Content-Length:") + 15)))
    cases.append(("malformed", "empty-input", b"",
                  ("err", UNEXPECTED_END, 0)))

    # --- smuggling rows (the 5 named cases + extras) ----------------------
    d = req(b"POST /x HTTP/1.1", b"Content-Length: 5", b"Content-Length: 6",
             body=b"hello!")
    cases.append(("smuggling", "conflicting-cl", d,
                  ("err", CL_CONFLICT, d.index(b"Content-Length: 6"))))
    d = req(b"POST /x HTTP/1.1", b"Content-Length: 5",
             b"Transfer-Encoding: chunked", body=b"hello")
    cases.append(("smuggling", "cl-with-te", d,
                  ("err", TE_WITH_CL, d.index(b"Transfer-Encoding"))))
    d = req(b"POST /x HTTP/1.1", b"Content-Length: -5", body=b"hello")
    cases.append(("smuggling", "negative-cl", d,
                  ("err", CL_NEGATIVE, d.index(b"-5"))))
    d = req(b"POST /x HTTP/1.1", b"Content-Length: 18446744073709551616",
             body=b"hi")
    cases.append(("smuggling", "overflowing-cl-u64max-plus-1", d,
                  ("err", CL_OVERFLOW, d.index(b"18446744073709551616"))))
    d = b"GET / HTTP/1.1\r\nX-A: v\nHost: h\r\n\r\n"
    cases.append(("smuggling", "bare-lf-header", d,
                  ("err", BARE_LF, d.index(b"v\n") + 1)))
    d = req(b"POST /x HTTP/1.1", b"Transfer-Encoding: chunked", body=b"0\r\n\r\n")
    cases.append(("smuggling", "te-alone", d,
                  ("err", TE_UNSUPPORTED, d.index(b"Transfer-Encoding"))))
    d = req(b"POST /x HTTP/1.1", b"Content-Length: 5, 5", body=b"hello")
    cases.append(("smuggling", "cl-comma-list", d,
                  ("err", CL_INVALID, d.index(b"5, 5") + 1)))
    d = b"GET / HTTP/1.1\nHost: h\r\n\r\n"
    cases.append(("smuggling", "bare-lf-request-line", d,
                  ("err", BARE_LF, d.index(b"\n"))))
    return cases


def json_gate_cases():
    valid = req(b"POST /x HTTP/1.1", b"Content-Type: application/json",
                b"Content-Length: 7", body=b'{"a":1}')
    invalid_body = b'{"a":}'
    invalid = req(b"POST /x HTTP/1.1", b"Content-Type: application/json",
                  f"Content-Length: {len(invalid_body)}".encode(),
                  body=invalid_body)
    empty = req(b"POST /x HTTP/1.1", b"Content-Type: application/json",
                b"Content-Length: 0")
    parseerr = req(b"POST /x HTTP/1.1", b"Content-Length: -1", body=b"")
    return [
        ("json-valid", valid, b"ok"),
        # JSON core BAD_TOKEN (2) at the '}' (body offset 5).
        ("json-invalid", invalid, b"err:2:5"),
        # JSON core UNEXPECTED_END (1) at offset 0 (empty body len).
        ("json-empty", empty, b"err:1:0"),
        ("json-parseerr", parseerr, f"parseerr:{CL_NEGATIVE}:".encode()
         + str(parseerr.index(b"-1")).encode()),
    ]


GOLDEN_REFERENCE = [
    b'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n'
    b'Content-Length: 11\r\n\r\n{"ok":true}',
    b'HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n',
    b'HTTP/1.1 201 Created\r\nX-Test: abc\r\nContent-Type: text/plain\r\n'
    b'Content-Length: 3\r\n\r\nhi\n',
    b'HTTP/1.1 500 Internal Server Error\r\nX-Empty: \r\n'
    b'Content-Length: 0\r\n\r\n',
    b'HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\n'
    b'Content-Length: 22\r\n\r\n{"code":2,"offset":17}',
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bin", required=True)
    ap.add_argument("--root", default=str(ROOT))
    args = ap.parse_args()
    bin_path = Path(args.bin)
    root = Path(args.root)
    problems = []

    cases = build_cases()
    counts = {}
    for cat, name, data, expected in cases:
        counts[cat] = counts.get(cat, 0) + 1
        out = run(bin_path, "parse", data).strip()
        if expected[0] == "ok":
            if not out.startswith(b"ok "):
                problems.append(f"{cat}/{name}: want ok, got {out!r}")
                print(f"CASE {cat}/{name} FAIL want-ok got={out!r}")
                continue
            got = parse_ok_line(out)
            want = expected[1]
            if got != want:
                problems.append(f"{cat}/{name}: mismatch got={got!r} want={want!r}")
                print(f"CASE {cat}/{name} FAIL mismatch")
            else:
                print(f"CASE {cat}/{name} PASS")
        else:
            _, code, offset = expected
            want_prefix = f"err:{code}:".encode()
            if not out.startswith(want_prefix):
                problems.append(
                    f"{cat}/{name}: want err code {code}, got {out!r}")
                print(f"CASE {cat}/{name} FAIL want-code={code} got={out!r}")
                continue
            got_off = int(out[len(want_prefix):])
            if offset is not None and got_off != offset:
                problems.append(
                    f"{cat}/{name}: want offset {offset}, got {got_off}")
                print(f"CASE {cat}/{name} FAIL want-offset={offset} got={got_off}")
            else:
                print(f"CASE {cat}/{name} PASS")

    total = len(cases)
    print(f"TABLE total={total} " +
          " ".join(f"{k}={counts.get(k, 0)}" for k in
                   ("ok", "over-cap", "malformed", "smuggling")))
    if total < 25:
        problems.append(f"table has {total} rows (< 25)")
    for need in ("over-cap", "malformed", "smuggling"):
        if counts.get(need, 0) < 5:
            problems.append(f"category {need} has {counts.get(need, 0)} rows (< 5)")

    for name, data, want in json_gate_cases():
        out = run(bin_path, "jsongate", data).strip()
        if out == want:
            print(f"CASE json-gate/{name} PASS")
        else:
            problems.append(f"json-gate/{name}: want {want!r} got {out!r}")
            print(f"CASE json-gate/{name} FAIL want={want!r} got={out!r}")

    gout = run(bin_path, "golden", b"").decode()
    golden_dir = root / "test-data" / "golden"
    for i, ref in enumerate(GOLDEN_REFERENCE):
        line = next((ln for ln in gout.splitlines()
                     if ln.startswith(f"G{i}=")), None)
        if line is None:
            problems.append(f"golden G{i}: missing from harness output")
            print(f"CASE golden/G{i} FAIL missing")
            continue
        got = bytes.fromhex(line.split("=", 1)[1])
        golden_file = golden_dir / f"g{i}.bin"
        file_bytes = golden_file.read_bytes() if golden_file.is_file() else None
        if got == ref and file_bytes == ref:
            print(f"CASE golden/G{i} PASS")
        else:
            problems.append(
                f"golden G{i}: harness==ref:{got == ref} "
                f"file==ref:{file_bytes == ref}")
            print(f"CASE golden/G{i} FAIL harness==ref:{got == ref} "
                  f"file==ref:{file_bytes == ref}")

    if problems:
        print(f"HTTPTEST FAIL ({len(problems)} problems)")
        for p in problems:
            print(f"  FAIL {p}")
        return 1
    print("HTTPTEST PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
