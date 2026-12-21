#!/bin/bash
# E07-S03 AC6 failure-branch test for build-package.sh:
# missing argument and missing .so must fail closed (exit 3)
# BEFORE any pack attempt, and must not print NUPKG_VERIFIED.
# Run: bash rt-libs/nuget/test/build-package.test.sh
set -uo pipefail

SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/build-package.sh"
failures=0

bash "$SCRIPT" >/tmp/bp-noarg.out 2>&1
rc=$?
if [ "$rc" -ne 3 ]; then echo "FAIL no-arg rc=$rc want 3"; failures=$((failures+1)); fi
if grep -q NUPKG_VERIFIED /tmp/bp-noarg.out; then echo "FAIL no-arg printed NUPKG_VERIFIED"; failures=$((failures+1)); fi

bash "$SCRIPT" /nonexistent/libskott_json.so >/tmp/bp-missing.out 2>&1
rc=$?
if [ "$rc" -ne 3 ]; then echo "FAIL missing-so rc=$rc want 3"; failures=$((failures+1)); fi
if grep -q NUPKG_VERIFIED /tmp/bp-missing.out; then echo "FAIL missing-so printed NUPKG_VERIFIED"; failures=$((failures+1)); fi

if [ "$failures" -gt 0 ]; then echo "BUILD_PACKAGE_TEST_FAIL failures=$failures"; exit 1; fi
echo "BUILD_PACKAGE_TEST_OK"
