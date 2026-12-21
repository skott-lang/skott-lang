#!/bin/bash
# E07-S04 AC4 failure-branch test for build-package.sh (mirrors the
# nuget one): missing argument and missing .so must fail closed
# (exit 3) BEFORE any pack attempt, and must not print
# TARBALL_VERIFIED. With BP_TEST_SO set (and npm/tsc available) a
# pre-existing stale tarball in the out dir must be deleted before
# pack, so verification can never inspect the stale package.
# Run: bash rt-libs/npm/test/build-package.test.sh
set -uo pipefail

SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/build-package.sh"
failures=0

bash "$SCRIPT" >/tmp/bp-npm-noarg.out 2>&1
rc=$?
if [ "$rc" -ne 3 ]; then echo "FAIL no-arg rc=$rc want 3"; failures=$((failures+1)); fi
if grep -q TARBALL_VERIFIED /tmp/bp-npm-noarg.out; then echo "FAIL no-arg printed TARBALL_VERIFIED"; failures=$((failures+1)); fi

bash "$SCRIPT" /nonexistent/libskott_json.so >/tmp/bp-npm-missing.out 2>&1
rc=$?
if [ "$rc" -ne 3 ]; then echo "FAIL missing-so rc=$rc want 3"; failures=$((failures+1)); fi
if grep -q TARBALL_VERIFIED /tmp/bp-npm-missing.out; then echo "FAIL missing-so printed TARBALL_VERIFIED"; failures=$((failures+1)); fi

if [ -n "${BP_TEST_SO:-}" ] && command -v npm >/dev/null && command -v tar >/dev/null; then
  OUTD="$(mktemp -d)"
  echo stale > "$OUTD/skott-lang-json-9.9.9.tgz"
  bash "$SCRIPT" "$BP_TEST_SO" "$OUTD" >"$OUTD/run.out" 2>&1
  rc=$?
  if [ "$rc" -ne 0 ]; then echo "FAIL stale-case rc=$rc"; cat "$OUTD/run.out"; failures=$((failures+1)); fi
  if [ -e "$OUTD/skott-lang-json-9.9.9.tgz" ]; then echo "FAIL stale tarball survived pack"; failures=$((failures+1)); fi
  n_tgz=$(ls "$OUTD"/*.tgz 2>/dev/null | wc -l)
  if [ "$n_tgz" -ne 1 ]; then echo "FAIL stale-case tarball count=$n_tgz want 1"; failures=$((failures+1)); fi
  rm -rf "$OUTD"
fi

if [ "$failures" -gt 0 ]; then echo "BUILD_PACKAGE_TEST_FAIL failures=$failures"; exit 1; fi
echo "BUILD_PACKAGE_TEST_OK"
