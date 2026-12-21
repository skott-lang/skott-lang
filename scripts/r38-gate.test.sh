#!/bin/bash
# Regression tests for the fail-closed branches of scripts/r38-gate.sh and
# scripts/fetch-originals.sh (E01-S05). No network or r38 access needed,
# except the optional tamper leg when a populated originals cache exists.
# Run: bash scripts/r38-gate.test.sh   (exit 0 = all pass)
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
fails=0
check() { # name, expected_rc, actual_rc
  if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1 (want rc=$2 got $3)"; fails=$((fails+1)); fi
}

# 1. Fork-PR guard: CI + pull_request with no determinable head repo -> 2.
CI=true GITHUB_EVENT_NAME=pull_request GITHUB_REPOSITORY=me/skott \
  "$ROOT/scripts/r38-gate.sh" corpus-dev >/dev/null 2>&1
check "fork-PR CI exits 2" 2 $?

# 2. Usage error -> 2 (never touches the network).
"$ROOT/scripts/r38-gate.sh" >/dev/null 2>&1
check "no-arg usage exits 2" 2 $?

# 3. fetch with a bogus local source -> nonzero (dependency failure denied).
SKOTT_ORIGINALS_CACHE="$(mktemp -d)/cache" SKOTT_ORIGINALS_SRC=/nonexistent/skott-src \
  "$ROOT/scripts/fetch-originals.sh" >/dev/null 2>&1
rc=$?; [ "$rc" != 0 ]; check "fetch bogus SKOTT_ORIGINALS_SRC exits nonzero" 0 $?

# 4. fetch --verify-only on an empty cache -> nonzero (missing is a failure).
TMP="$(mktemp -d)"
SKOTT_ORIGINALS_CACHE="$TMP/cache" "$ROOT/scripts/fetch-originals.sh" --verify-only >/dev/null 2>&1
rc=$?; [ "$rc" != 0 ]; check "verify-only empty cache exits nonzero" 0 $?

# 5. Tamper leg (only when a populated cache can seed a local source tree):
#    flip one byte -> both --verify-only and plain fetch exit nonzero and
#    refuse to overwrite.
REV="$(grep -E '^[[:space:]]*rev[[:space:]]*=' "$ROOT/skott.toml" | head -1 | sed -E 's/.*"([^"]+)".*/\1/')"
SRC="$HOME/.cache/skott/originals/$REV"
if [ -f "$SRC/rattle/tests/first_programs/bank/src/main.rt" ]; then
  SKOTT_ORIGINALS_CACHE="$TMP/cache" SKOTT_ORIGINALS_SRC="$SRC" \
    "$ROOT/scripts/fetch-originals.sh" >/dev/null 2>&1
  check "fetch from local src populates cache" 0 $?
  printf 'X' >> "$TMP/cache/rattle/tests/first_programs/bank/src/main.rt"
  SKOTT_ORIGINALS_CACHE="$TMP/cache" "$ROOT/scripts/fetch-originals.sh" --verify-only >/dev/null 2>&1
  rc=$?; [ "$rc" != 0 ]; check "tampered cache: verify-only exits nonzero" 0 $?
  SKOTT_ORIGINALS_CACHE="$TMP/cache" SKOTT_ORIGINALS_SRC="$SRC" \
    "$ROOT/scripts/fetch-originals.sh" >/dev/null 2>&1
  rc=$?; [ "$rc" != 0 ]; check "tampered cache: fetch refuses overwrite" 0 $?
else
  echo "skip tamper leg (no populated cache at $SRC)"
fi

# 6. Headline pass definition (E01-S05 round 2): pass = all four steps,
#    failures reported by first failing step, rattle_accepted secondary.
#    These fail if the token-equal-gating branch is reverted.
grep -q 'SUMMARY pass=$pass rattle_accepted=$accepted' "$ROOT/scripts/r38-gate.sh"
check "SUMMARY prints headline pass + rattle_accepted" 0 $?
grep -q 'step="token-equal"' "$ROOT/scripts/r38-gate.sh"
check "first-failing-step includes token-equal" 0 $?
grep -q 'does not gate pass' "$ROOT/scripts/r38-gate.sh"
check "old non-gating token-equal definition gone" 1 $?
grep -q 'Headline pass = all four steps' "$ROOT/docs/gates/M0-spk3.md"
check "gate doc headline=all four steps" 0 $?

# 7. E07-S01 so-build mode: recipe spawns ONLY via policy-sandbox
#    runSandboxed (never a bare bazel/rattle invocation in shell),
#    and refuses root / non-Linux fail-closed.
grep -q 'runSandboxed' "$ROOT/scripts/build-so.sh"
check "build-so.sh uses runSandboxed" 0 $?
grep -q 'so-build) DIR=so-build' "$ROOT/scripts/r38-gate.sh"
check "r38-gate.sh has so-build mode" 0 $?
if grep -nE '^[^#]*\b(bazel|rattle)( |$)' "$ROOT/scripts/build-so.sh" | grep -qv 'runSandboxed'; then
  # argv data lines ([bazelPath,...]) are fine; a shell-level bare
  # `bazel build` invocation is not.
  if grep -qE '^[[:space:]]*(nice .* )?(bazel|rattle) (build|check)' "$ROOT/scripts/build-so.sh"; then
    check "build-so.sh has no bare bazel/rattle shell invocation" 1 0
  else
    check "build-so.sh has no bare bazel/rattle shell invocation" 0 0
  fi
else
  check "build-so.sh has no bare bazel/rattle shell invocation" 0 0
fi
"$ROOT/scripts/build-so.sh" >/dev/null 2>&1; rc=$?
if [ "$rc" != 0 ]; then ok=0; else ok=1; fi
check "build-so.sh fails closed off the Linux build host (rc=$rc)" 0 $ok
head -1 "$ROOT/docs/gates/M5-ffi-inventory.md" | grep -qE '^(PASS|FALLBACK)'
check "M5 gate doc line 1 is PASS or FALLBACK" 0 $?
[ "$(grep -cE '^\| [0-9]+ \|' "$ROOT/docs/gates/M5-ffi-inventory.md")" = "52" ]
check "M5 inventory has exactly 52 rows" 0 $?

rm -rf "$TMP"
[ "$fails" = 0 ] && echo "r38-gate.test: PASS" || echo "r38-gate.test: FAIL ($fails)"
exit "$fails"
