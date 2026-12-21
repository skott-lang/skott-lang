#!/bin/bash
# E07-S04 AC1 C-equality: run the C test program
# (rt-libs/json/test/c_abi_test.c --real) and the Node harness
# (--real) over the same 20 real documents in rt-libs/json/
# test-data/real/, and diff their CASE lines case by case.
# JSON.parse is NOT the oracle here -- the C program is.
#
# Usage: c-real-equality.sh <libskott_json.so> [real-dir]
# Needs cc and node. Recorded run: r141 (fresh ~/e07s04-run2).
set -uo pipefail

if [ $# -lt 1 ]; then echo "usage: c-real-equality.sh <libskott_json.so> [real-dir]" >&2; exit 3; fi
SO="$1"
HERE="$(cd "$(dirname "$0")" && pwd)"
PKG="$(cd "$HERE/.." && pwd)"
REAL_DIR="${2:-$PKG/../json/test-data/real}"
SO_ABS="$(cd "$(dirname "$SO")" && pwd)/$(basename "$SO")"
[ -f "$SO_ABS" ] || { echo "c-real-equality: no such .so: $SO" >&2; exit 3; }
[ -f "$PKG/dist/index.js" ] || { echo "c-real-equality: no built dist (run npm run build first)" >&2; exit 3; }
command -v cc >/dev/null || { echo "c-real-equality: cc not on PATH" >&2; exit 3; }
command -v node >/dev/null || { echo "c-real-equality: node not on PATH" >&2; exit 3; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cc -O2 -Wall -Wextra -I"$PKG/../json/include" -o "$WORK/c_abi_test" \
  "$PKG/../json/test/c_abi_test.c" "$SO_ABS" -lm -Wl,-rpath,"$(dirname "$SO_ABS")" \
  || { echo "c-real-equality: FAIL could not build C test" >&2; exit 1; }

"$WORK/c_abi_test" --real "$REAL_DIR" >"$WORK/c.out" 2>&1
rc_c=$?
SKOTT_JSON_SO="$SO_ABS" node "$HERE/harness.mjs" --real "$REAL_DIR" >"$WORK/node.out" 2>&1
rc_n=$?

failures=0
if [ "$rc_c" -ne 0 ]; then echo "FAIL C test rc=$rc_c:"; cat "$WORK/c.out"; failures=$((failures+1)); fi
if [ "$rc_n" -ne 0 ]; then echo "FAIL Node harness rc=$rc_n:"; cat "$WORK/node.out"; failures=$((failures+1)); fi

grep '^CASE real ' "$WORK/c.out" >"$WORK/c.cases" || true
# Node lines carry one extra trailing field (native_agrees, the
# JSON.parse comparison); strip it so the CASE lines compare
# field-for-field on file/bytes/valid/kind.
grep '^CASE real ' "$WORK/node.out" | sed 's/ native_agrees=[01]$//' >"$WORK/node.cases" || true

n_c=$(wc -l <"$WORK/c.cases" | tr -d ' ')
n_n=$(wc -l <"$WORK/node.cases" | tr -d ' ')
echo "c-real-equality: C cases=$n_c Node cases=$n_n"
if [ "$n_c" -ne 20 ] || [ "$n_n" -ne 20 ]; then
  echo "FAIL expected 20 CASE real lines from each side (C=$n_c Node=$n_n)"
  failures=$((failures+1))
fi
if ! diff -u "$WORK/c.cases" "$WORK/node.cases" >"$WORK/cases.diff"; then
  echo "FAIL C-vs-Node CASE diff non-empty:"
  cat "$WORK/cases.diff"
  failures=$((failures+1))
fi

if [ "$failures" -gt 0 ]; then echo "C_REAL_EQUALITY_FAIL failures=$failures"; exit 1; fi
echo "C_REAL_EQUALITY_OK cases=20"
