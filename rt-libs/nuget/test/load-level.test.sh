#!/bin/bash
# E07-S03 follow-up: load-level tests for the SkottLang.Json wrapper.
#
# The static-ctor ABI check in SkottLang.Json/Native.cs can only be
# exercised in a fresh process (the ctor runs once), so this script
# drives the console harness (--load-only) in subprocesses:
#
#   1. SKOTT_JSON_SO=<stub .so reporting ABI 999>
#      -> load must FAIL naming the mismatch. Removing the
#         static-ctor CheckAbiVersion call makes the harness print
#         LOAD_OK abi=999 and exit 0: this case goes red.
#   2. SKOTT_JSON_SO=<missing file>
#      -> load must FAIL naming the missing path. Falling through
#         to another libskott_json.so (the old File.Exists guard)
#         either loads successfully or fails without naming the
#         path: this case goes red either way.
#   3. SKOTT_JSON_SO=<the real .so>
#      -> LOAD_OK abi=1, exit 0.
#   4. SKOTT_JSON_SO='' (set but empty)
#      -> fail closed naming SKOTT_JSON_SO set-but-empty; never
#         fall through to the bundled .so.
#
# Usage: load-level.test.sh <built SkottLang.Json.Tests.dll> <real libskott_json.so>
# Needs a C compiler (cc) and dotnet on PATH. Recorded run: r141.
set -uo pipefail

if [ $# -lt 2 ]; then echo "usage: load-level.test.sh <Tests.dll> <libskott_json.so>" >&2; exit 3; fi
DLL="$1"
REAL_SO="$2"
HERE="$(cd "$(dirname "$0")" && pwd)"
[ -f "$DLL" ] || { echo "load-level: no such harness dll: $DLL" >&2; exit 3; }
[ -f "$REAL_SO" ] || { echo "load-level: no such .so: $REAL_SO" >&2; exit 3; }
command -v cc >/dev/null || { echo "load-level: cc not on PATH" >&2; exit 3; }
command -v dotnet >/dev/null || { echo "load-level: dotnet not on PATH" >&2; exit 3; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
STUB="$WORK/libskott_json_stub999.so"
cc -shared -fPIC -O2 -o "$STUB" "$HERE/stub_abi999.c" \
  || { echo "load-level: FAIL could not build stub" >&2; exit 1; }

failures=0

# Case 1: ABI mismatch must throw at load.
SKOTT_JSON_SO="$STUB" dotnet "$DLL" --load-only >"$WORK/case1.out" 2>&1
rc=$?
if [ "$rc" -eq 0 ]; then echo "FAIL case1 stub999 load succeeded (static-ctor check missing?)"; failures=$((failures+1)); fi
if ! grep -q "ABI version mismatch" "$WORK/case1.out"; then echo "FAIL case1 output lacks ABI mismatch message:"; cat "$WORK/case1.out"; failures=$((failures+1)); fi
if ! grep -q "999" "$WORK/case1.out"; then echo "FAIL case1 output lacks reported version 999:"; cat "$WORK/case1.out"; failures=$((failures+1)); fi
if grep -q "LOAD_OK" "$WORK/case1.out"; then echo "FAIL case1 printed LOAD_OK"; failures=$((failures+1)); fi

# Case 2: SKOTT_JSON_SO set but missing must fail closed, naming the path.
MISSING="$WORK/no-such-libskott_json.so"
SKOTT_JSON_SO="$MISSING" dotnet "$DLL" --load-only >"$WORK/case2.out" 2>&1
rc=$?
if [ "$rc" -eq 0 ]; then echo "FAIL case2 missing override load succeeded (fell through?)"; failures=$((failures+1)); fi
if ! grep -q "SKOTT_JSON_SO" "$WORK/case2.out"; then echo "FAIL case2 output does not name SKOTT_JSON_SO:"; cat "$WORK/case2.out"; failures=$((failures+1)); fi
if ! grep -qF "$MISSING" "$WORK/case2.out"; then echo "FAIL case2 output does not name the missing path:"; cat "$WORK/case2.out"; failures=$((failures+1)); fi
if grep -q "LOAD_OK" "$WORK/case2.out"; then echo "FAIL case2 printed LOAD_OK"; failures=$((failures+1)); fi

# Case 3: the real library loads cleanly.
SKOTT_JSON_SO="$REAL_SO" dotnet "$DLL" --load-only >"$WORK/case3.out" 2>&1
rc=$?
if [ "$rc" -ne 0 ]; then echo "FAIL case3 real .so load rc=$rc:"; cat "$WORK/case3.out"; failures=$((failures+1)); fi
if ! grep -q "LOAD_OK abi=1" "$WORK/case3.out"; then echo "FAIL case3 output lacks LOAD_OK abi=1:"; cat "$WORK/case3.out"; failures=$((failures+1)); fi

# Case 4: SKOTT_JSON_SO set but empty must fail closed.
SKOTT_JSON_SO="" dotnet "$DLL" --load-only >"$WORK/case4.out" 2>&1
rc=$?
if [ "$rc" -eq 0 ]; then echo "FAIL case4 empty override load succeeded (fell through?)"; failures=$((failures+1)); fi
if ! grep -q "SKOTT_JSON_SO is set but empty" "$WORK/case4.out"; then echo "FAIL case4 output does not name set-but-empty SKOTT_JSON_SO:"; cat "$WORK/case4.out"; failures=$((failures+1)); fi
if grep -q "LOAD_OK" "$WORK/case4.out"; then echo "FAIL case4 printed LOAD_OK"; failures=$((failures+1)); fi

if [ "$failures" -gt 0 ]; then echo "LOAD_LEVEL_TEST_FAIL failures=$failures"; exit 1; fi
echo "LOAD_LEVEL_TEST_OK"
