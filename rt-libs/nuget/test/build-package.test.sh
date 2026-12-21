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

# Stale-artifact case (needs dotnet + a real .so via BP_TEST_SO):
# a pre-existing *.nupkg in the out dir must be deleted before
# pack, so verification can never inspect the stale package.
# Reverting the rm makes two nupkgs compete and this case fail.
if [ -n "${BP_TEST_SO:-}" ] && command -v dotnet >/dev/null && command -v unzip >/dev/null; then
  OUTD="$(mktemp -d)"
  echo stale > "$OUTD/SkottLang.Json.9.9.9.nupkg"
  bash "$SCRIPT" "$BP_TEST_SO" "$OUTD" >"$OUTD/run.out" 2>&1
  rc=$?
  if [ "$rc" -ne 0 ]; then echo "FAIL stale-case rc=$rc"; cat "$OUTD/run.out"; failures=$((failures+1)); fi
  if [ -e "$OUTD/SkottLang.Json.9.9.9.nupkg" ]; then echo "FAIL stale nupkg survived pack"; failures=$((failures+1)); fi
  n_nupkg=$(ls "$OUTD"/*.nupkg 2>/dev/null | wc -l)
  if [ "$n_nupkg" -ne 1 ]; then echo "FAIL stale-case nupkg count=$n_nupkg want 1"; failures=$((failures+1)); fi
  rm -rf "$OUTD"
fi

if [ "$failures" -gt 0 ]; then echo "BUILD_PACKAGE_TEST_FAIL failures=$failures"; exit 1; fi
echo "BUILD_PACKAGE_TEST_OK"
