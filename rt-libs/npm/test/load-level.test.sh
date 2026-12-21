#!/bin/bash
# E07-S04 load-level tests for the @skott-lang/json wrapper
# (mirrors rt-libs/nuget/test/load-level.test.sh). The load-time
# ABI check in src/index.ts can only be exercised in a fresh
# process (the library is cached after first load), so this script
# drives the harness (--load-only) in subprocesses:
#
#   1. SKOTT_JSON_SO=<stub .so reporting ABI 999>
#      -> load must FAIL naming the mismatch, before LOAD_OK.
#         Removing the checkAbiVersion call at load makes the
#         harness print LOAD_OK abi=1 and exit 0: this case goes red.
#   2. SKOTT_JSON_SO=<missing file>
#      -> load must FAIL closed naming SKOTT_JSON_SO and the path.
#         Falling through to another libskott_json.so either loads
#         successfully or fails without naming the path: red either way.
#   3. SKOTT_JSON_SO=<the real .so>
#      -> LOAD_OK abi=1, exit 0.
#   4. SKOTT_JSON_SO=<existing non-ELF file>
#      -> koffi.load throws; the wrapper's catch must log and
#         rethrow NAMING the path ("failed to load ... from").
#         Removing the catch surfaces the raw koffi error: red.
#   5. SKOTT_JSON_SO='' (set but empty)
#      -> fail closed naming SKOTT_JSON_SO set-but-empty; never
#         fall through to the bundled .so.
#
# Usage: load-level.test.sh <real libskott_json.so>
# Needs a C compiler (cc) and node on PATH. Recorded run: r141.
set -uo pipefail

if [ $# -lt 1 ]; then echo "usage: load-level.test.sh <libskott_json.so>" >&2; exit 3; fi
REAL_SO="$1"
HERE="$(cd "$(dirname "$0")" && pwd)"
PKG="$(cd "$HERE/.." && pwd)"
[ -f "$REAL_SO" ] || { echo "load-level: no such .so: $REAL_SO" >&2; exit 3; }
[ -f "$PKG/dist/index.js" ] || { echo "load-level: no built dist (run npm run build first)" >&2; exit 3; }
command -v cc >/dev/null || { echo "load-level: cc not on PATH" >&2; exit 3; }
command -v node >/dev/null || { echo "load-level: node not on PATH" >&2; exit 3; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
STUB="$WORK/libskott_json_stub999.so"
cc -shared -fPIC -O2 -o "$STUB" "$HERE/stub_abi999.c" \
  || { echo "load-level: FAIL could not build stub" >&2; exit 1; }

failures=0

# Case 1: ABI mismatch must throw at load.
SKOTT_JSON_SO="$STUB" node "$HERE/harness.mjs" --load-only >"$WORK/case1.out" 2>&1
rc=$?
if [ "$rc" -eq 0 ]; then echo "FAIL case1 stub999 load succeeded (load-time ABI check missing?)"; failures=$((failures+1)); fi
if ! grep -q "ABI version mismatch" "$WORK/case1.out"; then echo "FAIL case1 output lacks ABI mismatch message:"; cat "$WORK/case1.out"; failures=$((failures+1)); fi
if ! grep -q "999" "$WORK/case1.out"; then echo "FAIL case1 output lacks reported version 999:"; cat "$WORK/case1.out"; failures=$((failures+1)); fi
if grep -q "LOAD_OK" "$WORK/case1.out"; then echo "FAIL case1 printed LOAD_OK"; failures=$((failures+1)); fi

# Case 2: SKOTT_JSON_SO set but missing must fail closed, naming the path.
MISSING="$WORK/no-such-libskott_json.so"
SKOTT_JSON_SO="$MISSING" node "$HERE/harness.mjs" --load-only >"$WORK/case2.out" 2>&1
rc=$?
if [ "$rc" -eq 0 ]; then echo "FAIL case2 missing override load succeeded (fell through?)"; failures=$((failures+1)); fi
if ! grep -q "SKOTT_JSON_SO" "$WORK/case2.out"; then echo "FAIL case2 output does not name SKOTT_JSON_SO:"; cat "$WORK/case2.out"; failures=$((failures+1)); fi
if ! grep -qF "$MISSING" "$WORK/case2.out"; then echo "FAIL case2 output does not name the missing path:"; cat "$WORK/case2.out"; failures=$((failures+1)); fi
if grep -q "LOAD_OK" "$WORK/case2.out"; then echo "FAIL case2 printed LOAD_OK"; failures=$((failures+1)); fi

# Case 3: the real library loads cleanly.
SKOTT_JSON_SO="$REAL_SO" node "$HERE/harness.mjs" --load-only >"$WORK/case3.out" 2>&1
rc=$?
if [ "$rc" -ne 0 ]; then echo "FAIL case3 real .so load rc=$rc:"; cat "$WORK/case3.out"; failures=$((failures+1)); fi
if ! grep -q "LOAD_OK abi=1" "$WORK/case3.out"; then echo "FAIL case3 output lacks LOAD_OK abi=1:"; cat "$WORK/case3.out"; failures=$((failures+1)); fi

# Case 4: existing but corrupt (non-ELF) .so exercises the
# koffi.load catch branch: wrapped message must name the path.
NOTELF="$WORK/not-an-elf.so"
printf 'this is not an ELF shared object\n' > "$NOTELF"
SKOTT_JSON_SO="$NOTELF" node "$HERE/harness.mjs" --load-only >"$WORK/case4.out" 2>&1
rc=$?
if [ "$rc" -eq 0 ]; then echo "FAIL case4 non-ELF load succeeded"; failures=$((failures+1)); fi
if ! grep -q "failed to load libskott_json.so from" "$WORK/case4.out"; then echo "FAIL case4 output lacks wrapped koffi.load failure message:"; cat "$WORK/case4.out"; failures=$((failures+1)); fi
if ! grep -qF "$NOTELF" "$WORK/case4.out"; then echo "FAIL case4 output does not name the corrupt path:"; cat "$WORK/case4.out"; failures=$((failures+1)); fi
if grep -q "LOAD_OK" "$WORK/case4.out"; then echo "FAIL case4 printed LOAD_OK"; failures=$((failures+1)); fi

# Case 5: SKOTT_JSON_SO set but empty must fail closed.
SKOTT_JSON_SO="" node "$HERE/harness.mjs" --load-only >"$WORK/case5.out" 2>&1
rc=$?
if [ "$rc" -eq 0 ]; then echo "FAIL case5 empty override load succeeded (fell through?)"; failures=$((failures+1)); fi
if ! grep -q "SKOTT_JSON_SO is set but empty" "$WORK/case5.out"; then echo "FAIL case5 output does not name set-but-empty SKOTT_JSON_SO:"; cat "$WORK/case5.out"; failures=$((failures+1)); fi
if grep -q "LOAD_OK" "$WORK/case5.out"; then echo "FAIL case5 printed LOAD_OK"; failures=$((failures+1)); fi

if [ "$failures" -gt 0 ]; then echo "LOAD_LEVEL_TEST_FAIL failures=$failures"; exit 1; fi
echo "LOAD_LEVEL_TEST_OK"
