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
#    runSandboxed (anchored to the actual call site, not a comment),
#    never a bare bazel/rattle shell invocation (incl. "$BAZEL" build
#    shapes), and refuses root / non-Linux fail-closed (behavioural).
# 7a. Anchored spawn check: exactly one `await runSandboxed(` call.
grep -qE 'await runSandboxed\(spec\)' "$ROOT/scripts/build-so.sh"
check "build-so.sh spawns via await runSandboxed(spec)" 0 $?
if [ "$(grep -c 'runSandboxed(' "$ROOT/scripts/build-so.sh")" = "1" ]; then ok=0; else ok=1; fi
check "build-so.sh has exactly one runSandboxed( call site" 0 $ok
grep -q 'so-build) DIR=so-build' "$ROOT/scripts/r38-gate.sh"
check "r38-gate.sh has so-build mode" 0 $?
# 7b. Bare-spawn rejection over non-comment, non-log lines: line-initial
#     bazel/rattle/$BAZEL build|check (incl. nice/env prefixes) and any
#     "$BAZEL" build / bazel build substring in shell position. The
#     recipe's console.log progress line and argv-data array are exempt
#     (they are not shell invocations); everything else must be clean.
BSO_SHELL="$(grep -vE '^[[:space:]]*(#|//)' "$ROOT/scripts/build-so.sh" | grep -v 'console\.log')"
bare_spawn=1
printf '%s\n' "$BSO_SHELL" | grep -qE '^[[:space:]]*(nice[[:space:]][^[:space:]]+([[:space:]][^[:space:]]+)?[[:space:]]+)?(env[[:space:]]+)?"?(\$\{?BAZEL\}?|\$BZ|bazel|rattle)"?[[:space:]]+(build|check)([[:space:]]|$)' && bare_spawn=0
printf '%s\n' "$BSO_SHELL" | grep -qE '"?\$\{?BAZEL\}?"?[[:space:]]+(build|check)([[:space:]]|$)|\benv[[:space:]]+(bazel|rattle)[[:space:]]+(build|check)([[:space:]]|$)|\b(bazel|rattle)[[:space:]]+(build|check)([[:space:]]|$)' && bare_spawn=0
if [ "$bare_spawn" = "0" ]; then
  check "build-so.sh has no bare bazel/rattle shell invocation" 1 0
else
  check "build-so.sh has no bare bazel/rattle shell invocation" 0 0
fi
"$ROOT/scripts/build-so.sh" >/dev/null 2>&1; rc=$?
if [ "$rc" != 0 ]; then ok=0; else ok=1; fi
check "build-so.sh fails closed off the Linux build host (rc=$rc)" 0 $ok
# 7c. Behavioural: root refusal (stubbed id -u = 0) exits 4 before any
#     other work; deleting the root branch makes this fail.
STUBBIN="$TMP/stubbin"; mkdir -p "$STUBBIN"
printf '#!/bin/sh\necho 0\n' > "$STUBBIN/id"; chmod +x "$STUBBIN/id"
PATH="$STUBBIN:$PATH" "$ROOT/scripts/build-so.sh" >/dev/null 2>&1
check "build-so.sh refuses root (rc=4)" 4 $?
# 7d. Behavioural: refusal propagation in the embedded runner. Extract
#     the generated runner verbatim, drive it with a fake policy dist
#     whose runSandboxed throws SandboxRefusal(exitCode=7) resp. a
#     generic Error; the runner must exit 7 resp. 3. Deleting or
#     breaking the catch branches makes these fail.
RUNNER_EXTRACT="$TMP/build-so-runner.mjs"
awk '/<<.RUNNER_EOF./{f=1;next} /^RUNNER_EOF$/{f=0} f' "$ROOT/scripts/build-so.sh" > "$RUNNER_EXTRACT"
if [ -s "$RUNNER_EXTRACT" ]; then
  FAKEPOL="$TMP/fake-policy"; mkdir -p "$FAKEPOL"
  cat > "$FAKEPOL/index.js" <<'FAKE_EOF'
export class SandboxRefusal extends Error {
  constructor(message, exitCode) { super(message); this.exitCode = exitCode; }
}
export async function runSandboxed() {
  if (process.env.FAKE_SANDBOX_MODE === "refuse") throw new SandboxRefusal("denied by fake policy", 7);
  throw new Error("boom from fake policy");
}
FAKE_EOF
  FAKE_TREE="$TMP/tree"; mkdir -p "$FAKE_TREE"
  run_fake() {
    FAKE_SANDBOX_MODE="$1" SKOTT_COMPILER_TREE="$FAKE_TREE" SKOTT_BAZEL=/bin/true \
    SKOTT_OUTPUT_USER_ROOT="$TMP/bazel-root" SKOTT_SO_PROJECT="$TMP/proj" \
    SKOTT_SO_OUT="$TMP/proj/.skott/out/lib.so" SKOTT_SO_POLICY_DIST="$FAKEPOL/index.js" \
    SKOTT_SO_CPUSET="0-3" node "$RUNNER_EXTRACT" >/dev/null 2>&1
  }
  run_fake refuse; check "runner propagates SandboxRefusal exitCode (7)" 7 $?
  run_fake error;  check "runner maps generic sandbox error to exit 3" 3 $?
else
  check "embedded runner extractable from build-so.sh" 0 1
fi
# 7d2. Behavioural loader branches where feasible (Linux + cc only):
#      wrong argc -> 64, dlopen of a missing file -> 1.
if [ "$(uname -s)" = "Linux" ] && command -v cc >/dev/null 2>&1; then
  LOADER_EXTRACT="$TMP/probe_loader.c"
  awk '/<<.LOADER_EOF./{f=1;next} /^LOADER_EOF$/{f=0} f' "$ROOT/scripts/build-so.sh" > "$LOADER_EXTRACT"
  if [ -s "$LOADER_EXTRACT" ] && cc -O2 -o "$TMP/probe_loader" "$LOADER_EXTRACT" -ldl 2>/dev/null; then
    "$TMP/probe_loader" >/dev/null 2>&1; check "loader wrong-argc exits 64" 64 $?
    "$TMP/probe_loader" "$TMP/no-such-lib.so" >/dev/null 2>&1; check "loader dlopen-missing exits 1" 1 $?
  else
    echo "skip loader behavioural leg (extract/compile failed)"
  fi
else
  echo "skip loader behavioural leg (non-Linux or no cc)"
fi
head -1 "$ROOT/docs/gates/M5-ffi-inventory.md" | grep -qE '^(PASS|FALLBACK)'
check "M5 gate doc line 1 is PASS or FALLBACK" 0 $?
# 7e. Inventory oracles (round 2): not a bare 52 pin. Pin the measured
#     method at rev 3237c149...: 36 literal extern "C" files, 52
#     any-extern files inventoried as superset, 37 table rows labelled
#     extern "C" (36 grep-literal + row 51 macro-text judgement).
#     Header must state both measured counts and the PRD-premise
#     correction; rows/labels must match those stated counts.
INV="$ROOT/docs/gates/M5-ffi-inventory.md"
tr '\n' ' ' < "$INV" | grep -q '36 files with literal' && tr '\n' ' ' < "$INV" | grep -q '52 files with any'
check "inventory header states 36 literal + 52 any-extern counts" 0 $?
grep -q 'does \*\*not\*\* hold' "$INV"
check "inventory header records PRD premise correction" 0 $?
if [ "$(grep -cE '^\| [0-9]+ \|' "$INV")" = "52" ]; then ok=0; else ok=1; fi
check "inventory table covers any-extern superset (52 rows)" 0 $ok
if [ "$(grep -E '^\| [0-9]+ \|' "$INV" | grep -c 'extern "C"')" = "37" ]; then ok=0; else ok=1; fi
check "inventory labels 37 extern-C rows (36 literal + 1 macro)" 0 $ok
[ "$(grep -E '^\| [0-9]+ \|' "$INV" | grep -c 'macro-text judgement')" = "1" ]
check "exactly one macro-text judgement row (row 51) reconciles 37 vs 36" 0 $?
# 7f. Set-identity leg when a FULL pinned tests tree is available
#     (local cache or SKOTT_PINNED_TESTS): (a) every literal-C file
#     appears in the table; (b) table == any-extern superset. Skipped
#     (not failed) when only a partial cache is present.
PIN_TESTS="${SKOTT_PINNED_TESTS:-}"
if [ -z "$PIN_TESTS" ] && [ -d "$SRC/tests/ffi" ]; then PIN_TESTS="$SRC/tests"; fi
if [ -n "$PIN_TESTS" ] && [ -d "$PIN_TESTS/ffi" ]; then
  TABLE_LIST="$(grep -E '^\| [0-9]+ \|' "$INV" | sed -E 's/^\| [0-9]+ \| ([^ |]+).*/\1/' | sort)"
  LIT_LIST="$(cd "$PIN_TESTS" && grep -rl 'extern "C"' . --include='*.rt' | sed 's|^\./||' | sort)"
  ANY_LIST="$(cd "$PIN_TESTS" && grep -rl 'extern' . --include='*.rt' | sed 's|^\./||' | sort)"
  if [ "$(printf '%s\n' "$LIT_LIST" | grep -c .)" = "36" ]; then ok=0; else ok=1; fi
  check "pinned tree literal extern-C census = 36" 0 $ok
  MISSING_LIT="$(comm -23 <(printf '%s\n' "$LIT_LIST") <(printf '%s\n' "$TABLE_LIST"))"
  [ -z "$MISSING_LIT" ]
  check "every literal extern-C file at pin appears in table" 0 $?
  [ "$TABLE_LIST" = "$ANY_LIST" ]
  check "table covers any-extern superset exactly" 0 $?
else
  echo "skip inventory set-identity leg (no full pinned tests tree; set SKOTT_PINNED_TESTS)"
fi

# 8. E07-S02 json mode: gate wires the proved-core steps, build-so.sh
#    accepts external core/exports crates, usage fails closed, and the
#    vendored suite verifies locally with no network.
grep -q 'json) DIR=json' "$ROOT/scripts/r38-gate.sh"
check "r38-gate.sh has json mode" 0 $?
grep -q 'json-core-proved' "$ROOT/scripts/r38-gate.sh"
check "json mode proves the core" 0 $?
! grep -q 'make-check-entry' "$ROOT/scripts/r38-gate.sh"
check "json mode no longer drift-checks a generated check entry" 0 $?
[ ! -e "$ROOT/rt-libs/json/core/make-check-entry.sh" ] && ok=0 || ok=1
check "make-check-entry.sh retired (import route)" 0 $ok
grep -q 'using "skott_json_core.rt";' "$ROOT/rt-libs/json/core/src/skott_json_core.skott"
check "skott check entry uses the .rt import route" 0 $?
[ -f "$ROOT/rt-libs/json/core/src/skott_json_core.skott" ] && [ -f "$ROOT/rt-libs/json/core/src/proofs/Lib.antt" ] && ok=0 || ok=1
check "json check entry + beside-source proofs present" 0 $ok
# Static pins: gate + build-so map src/proofs to crate-root proofs/.
grep -q 'src/proofs.*proofs' "$ROOT/scripts/r38-gate.sh" && grep -q 'core/src/proofs' "$ROOT/scripts/build-so.sh"
check "gate + build-so map src/proofs to crate-root proofs/" 0 $?
grep -q 'SKOTT_SO_CORE_DIR' "$ROOT/scripts/build-so.sh"
check "build-so.sh external core dir plumbing" 0 $?
grep -q 'SKOTT_SO_EXPORTS_DIR' "$ROOT/scripts/build-so.sh"
check "build-so.sh external exports dir plumbing" 0 $?
grep -q 'json_shared' "$ROOT/rt-libs/json/exports/BUILD.bazel"
check "exports crate declares json_shared join" 0 $?
"$ROOT/scripts/r38-gate.sh" jsonx >/dev/null 2>&1
check "r38-gate.sh jsonx usage exits 2" 2 $?
bash "$ROOT/rt-libs/json/test/vendor-suite.sh" --verify >/dev/null 2>&1
check "vendored JSONTestSuite manifest verifies" 0 $?
[ -f "$ROOT/rt-libs/json/test/dlopen_test.c" ] && [ -f "$ROOT/rt-libs/json/test/harness.py" ] && ok=0 || ok=1
check "json dlopen test + harness present" 0 $ok
grep -q 'json-boundary) DIR=json-boundary' "$ROOT/scripts/r38-gate.sh"
check "r38-gate.sh has json-boundary mode" 0 $?
grep -q 'json-boundary-1m' "$ROOT/scripts/r38-gate.sh" && grep -q 'json-boundary-fuzz' "$ROOT/scripts/r38-gate.sh"
check "json-boundary mode has 1m + fuzz steps" 0 $?
[ -f "$ROOT/rt-libs/json/test/boundary_driver.c" ] && [ -f "$ROOT/rt-libs/json/test/fuzz_driver.c" ] && ok=0 || ok=1
check "json boundary drivers present" 0 $ok
grep -q 'BOUNDARY calls=' "$ROOT/rt-libs/json/test/check-docs.py" && grep -q 'FUZZ method=' "$ROOT/rt-libs/json/test/check-docs.py"
check "check-docs.py requires recorded boundary evidence" 0 $?
grep -q 'HOME probe returned empty twice' "$ROOT/scripts/r38-gate.sh"
check "json-boundary r141 HOME probe fails loud on empty" 0 $?
grep -q 'libfuzzer-structure-aware-uninstrumented' "$ROOT/scripts/r38-gate.sh" && grep -q 'floor 100' "$ROOT/rt-libs/json/test/check-docs.py"
check "fuzz evidence honest label + cov floor in check-docs" 0 $?

# 8b. E09-S02 http mode: gate wires the proved-core + harness +
#     python driver steps, and the skott check entry imports
#     both cores inside the project (no copied JSON core).
grep -q 'http) DIR=http' "$ROOT/scripts/r38-gate.sh"
check "r38-gate.sh has http mode" 0 $?
grep -q 'http-core-proved' "$ROOT/scripts/r38-gate.sh" && grep -q 'http_test.py' "$ROOT/scripts/r38-gate.sh"
check "http mode proves core + runs python driver" 0 $?
grep -q 'using "../../../json/core/src/skott_json_core.rt";' "$ROOT/rt-libs/http/core/check/skott_json_core.skott"
check "http check entry imports JSON core in-project" 0 $?
grep -q 'using "../src/skott_http_core.rt";' "$ROOT/rt-libs/http/core/check/skott_json_core.skott"
check "http check entry imports HTTP core" 0 $?
[ -f "$ROOT/rt-libs/http/core/check/skott_json_core.skott" ] && [ -f "$ROOT/rt-libs/http/core/check/proofs/Lib.antt" ] && [ -f "$ROOT/rt-libs/http/core/src/proofs/Lib.antt" ] && ok=0 || ok=1
check "http check entry + beside-source proofs present" 0 $ok
[ "$(ls "$ROOT/rt-libs/http/test-data/golden" | wc -l | tr -d ' ')" = "5" ] && ok=0 || ok=1
check "http golden responses: exactly 5 files" 0 $ok
"$ROOT/scripts/r38-gate.sh" httpx >/dev/null 2>&1
check "r38-gate.sh httpx usage exits 2" 2 $?
python3 "$ROOT/rt-libs/http/test/check-docs.py" >/dev/null 2>&1
check "http check-docs.py passes" 0 $?

# 8c. E09-S02 round 2: bazel-bin outputs are read-only, so copying one
#     onto a previous run's copy with a bare unchecked `cp` fails
#     EACCES and the leg silently runs the STALE binary. Every leg
#     that stages a bazel-bin output must go through copy_fresh:
#     rm -f dest, install -m 0755, sha256(src)==sha256(dest) logged,
#     and a copy failure fails the leg. Pins fail if any site reverts
#     to a bare cp (http, json, stdnet were the three sites).
grep -q 'copy_fresh() {' "$ROOT/scripts/r38-gate.sh" && grep -q 'rm -f "$2"' "$ROOT/scripts/r38-gate.sh" && grep -q 'install -m 0755 "$1" "$2"' "$ROOT/scripts/r38-gate.sh"
check "copy_fresh removes dest then installs 0755 (round-2 static pin)" 0 $?
grep -q 'src_sha.*=.*dst_sha' "$ROOT/scripts/r38-gate.sh" && grep -q 'echo "SHA256 $3' "$ROOT/scripts/r38-gate.sh"
check "copy_fresh verifies + logs sha256 of staged binary (round-2 static pin)" 0 $?
grep -q 'copy_fresh "$HARNESS_BIN" "$GATE/http-out/http_harness" http_harness' "$ROOT/scripts/r38-gate.sh"
check "http leg stages harness via copy_fresh (round-2 static pin)" 0 $?
grep -q 'copy_fresh "$HARNESS_BIN" "$GATE/json-out/json_harness" json_harness' "$ROOT/scripts/r38-gate.sh"
check "json leg stages harness via copy_fresh (round-2 static pin)" 0 $?
grep -q 'copy_fresh "$bin" "$GATE/stdnet-out/$name"' "$ROOT/scripts/r38-gate.sh" && grep -q 'stdnet-copy' "$ROOT/scripts/r38-gate.sh"
check "stdnet leg stages binaries via copy_fresh, copy failure gates (round-2 static pin)" 0 $?
if grep -qE '^[[:space:]]*cp "\$(HARNESS_BIN|bin)"' "$ROOT/scripts/r38-gate.sh"; then ok=1; else ok=0; fi
check "no bare unchecked cp of a bazel-bin output remains (round-2 static pin)" 0 $ok

# 9. E05-S03 AC2a: benchmark host decision gate. While docs/bench-host.md
#    is absent the gate exits 3 before any ssh (including `incremental`,
#    E05-S01); with the doc present the incremental leg exists and
#    prints TIMING/MEDIAN/VERDICT rows (the long r38 run itself is the
#    manual gate, not this stub test). Usage still exits 2.
SKOTT_BENCH_HOST_DOC="$TMP/absent-bench-host.md" "$ROOT/scripts/r38-gate.sh" corpus-dev >/dev/null 2>&1
check "bench-host absent: corpus-dev exits 3 (AC2a)" 3 $?
SKOTT_BENCH_HOST_DOC="$TMP/absent-bench-host.md" "$ROOT/scripts/r38-gate.sh" incremental >/dev/null 2>&1
check "bench-host absent: incremental exits 3 before ssh (AC2a)" 3 $?
grep -q 'TIMING' "$ROOT/scripts/r38-gate.sh" && grep -q 'MEDIAN' "$ROOT/scripts/r38-gate.sh" && grep -q 'VERDICT' "$ROOT/scripts/r38-gate.sh" && grep -q 'bazel-root shutdown' "$ROOT/scripts/r38-gate.sh" && grep -q 'inc-disk-cache' "$ROOT/scripts/r38-gate.sh" && grep -q 'output_user_root=$ROOTREP' "$ROOT/scripts/r38-gate.sh" && grep -q 'execution_log_json_file' "$ROOT/scripts/r38-gate.sh" && grep -q 'inc_execproof.py' "$ROOT/scripts/r38-gate.sh" && grep -q 'inc_nonce.py' "$ROOT/scripts/r38-gate.sh" && grep -q 'server_pid' "$ROOT/scripts/r38-gate.sh" && grep -q 'prove_cache_hit' "$ROOT/scripts/r38-gate.sh" && grep -q 'cpu_method=server-stat' "$ROOT/scripts/r38-gate.sh"
check "incremental leg: TIMING/MEDIAN/VERDICT + shutdown + exec-log proof + nonce + server-stat cpu present" 0 $?
grep -q 'fail-cachehit' "$ROOT/scripts/r38-gate.sh" && grep -q 'INVALID' "$ROOT/scripts/r38-gate.sh"
check "incremental leg: cache-hit attempts INVALID + re-timed with fresh nonce" 0 $?
# E05-S01 cap round: inc_execproof must exit non-zero on ANY parse
# failure (a log truncated after only executed actions must never
# pass on partial counts), and empty TWALL is fail-build, not 0.
# Behavioral unit check: extract the helper from the heredoc in
# r38-gate.sh and feed it synthetic execution logs.
awk '/cat > .*inc_execproof\.py/{f=1;next} /^PYEOF$/{if(f) exit} f' "$ROOT/scripts/r38-gate.sh" > "$TMP/inc_execproof.py"
ep_entry='{"mnemonic":"RattleTheorem","commandArgs":["tests/skott_samples/argsum/src/main.rt"],"cacheHit":false}'
printf '%s\n%s\n%s\n' "$ep_entry" "$ep_entry" "$ep_entry" > "$TMP/ep-valid.log"
printf '%s\n%s\n%s\n{"mnemonic":"RattleBodies","commandArgs":["tests/skott_samples/argsum/"],"cacheHit":fa' "$ep_entry" "$ep_entry" "$ep_entry" > "$TMP/ep-truncated.log"
ep_out="$(python3 "$TMP/inc_execproof.py" "$TMP/ep-valid.log" 'tests/skott_samples/argsum/' 2>/dev/null)"; ep_rc=$?
[ "$ep_rc" = 0 ] && [ "$ep_out" = "3 3 0" ]; check "inc_execproof valid log: rc0 counts 3 3 0" 0 $?
python3 "$TMP/inc_execproof.py" "$TMP/ep-truncated.log" 'tests/skott_samples/argsum/' >/dev/null 2>&1
rc=$?; [ "$rc" != 0 ]; check "inc_execproof truncated log exits nonzero (no partial-count pass)" 0 $?
grep -q 'except Exception:' "$ROOT/scripts/r38-gate.sh" && grep -A1 'except Exception:' "$ROOT/scripts/r38-gate.sh" | grep -q 'sys.exit(1)'
check "inc_execproof parse failure exits 1 (static pin)" 0 $?
grep -q 'TWALL.*TWRC=1' "$ROOT/scripts/r38-gate.sh" && ! grep -q 'TWALL=0' "$ROOT/scripts/r38-gate.sh"
check "empty TWALL is fail-build (TWRC=1), never 0 (static pin)" 0 $?
grep -qi 'decision date' "$ROOT/docs/bench-host.md" && grep -qi 'nutoanan' "$ROOT/docs/bench-host.md"
check "bench-host.md records decision date + decider" 0 $?
SKOTT_BENCH_HOST_DOC="$TMP/absent-bench-host.md" "$ROOT/scripts/r38-gate.sh" >/dev/null 2>&1
check "no-arg usage still exits 2 despite absent host doc" 2 $?

# 10. E05-S03 installer fail-closed branches (scripts/install-verus-r141.sh):
#     root -> 4, non-skott user -> 4, zip sha mismatch -> 3 with nothing
#     unpacked. Stubbed `id` + temp roots: no network, no /data writes.
VERUS_STUB="$TMP/verus-stubbin"; mkdir -p "$VERUS_STUB"
cat > "$VERUS_STUB/id" <<'STUB_EOF'
#!/bin/sh
case "${1:-}" in
  -u) echo "${FAKE_UID:-1000}" ;;
  -un) echo "${FAKE_USER:-skott}" ;;
  *) echo "stub-id" ;;
esac
STUB_EOF
chmod +x "$VERUS_STUB/id"
printf 'not-the-pinned-zip' > "$TMP/fake-verus.zip"
FAKE_UID=0 PATH="$VERUS_STUB:$PATH" SKOTT_VERUS_ROOT="$TMP/vroot" SKOTT_VERUS_RUSTUP_ROOT="$TMP/rrust" \
  VERUS_ZIP="$TMP/fake-verus.zip" bash "$ROOT/scripts/install-verus-r141.sh" >/dev/null 2>&1
check "install-verus refuses root (exit 4)" 4 $?
FAKE_UID=1000 FAKE_USER=other PATH="$VERUS_STUB:$PATH" SKOTT_VERUS_ROOT="$TMP/vroot" SKOTT_VERUS_RUSTUP_ROOT="$TMP/rrust" \
  VERUS_ZIP="$TMP/fake-verus.zip" bash "$ROOT/scripts/install-verus-r141.sh" >/dev/null 2>&1
check "install-verus refuses non-skott user (exit 4)" 4 $?
FAKE_UID=1000 FAKE_USER=skott PATH="$VERUS_STUB:$PATH" SKOTT_VERUS_ROOT="$TMP/vroot" SKOTT_VERUS_RUSTUP_ROOT="$TMP/rrust" \
  VERUS_ZIP="$TMP/fake-verus.zip" bash "$ROOT/scripts/install-verus-r141.sh" >/dev/null 2>&1
check "install-verus refuses zip sha mismatch (exit 3)" 3 $?
[ ! -e "$TMP/vroot/verus-x86-linux/verus" ] && ok=0 || ok=1
check "install-verus unpacks nothing on sha mismatch" 0 $ok

# 11. E02-S06 AC1 + round-2 cap MEDIUM: the contracts gate builds the
#     PACKAGE transpiler's output (pkg-transpiler-src/cli.ts), proves that
#     output, and a transpile failure fails the headline at the transpile
#     step. The greps below are STATIC PINS only; the branch evidence is
#     the recorded live r38 run (temp twin c99_tmp_failpath ->
#     `FAIL transpile transpile-fail pass pass`, docs/gates/M1-spk3b.md
#     E02-S06 round 2), including the first-failing-step guard.
grep -q 'pkg-transpiler-src/cli.ts' "$ROOT/scripts/r38-gate.sh"
check "contracts gate uses package transpiler cli (E02-S06, static pin)" 0 $?
grep -q 'step="transpile"' "$ROOT/scripts/r38-gate.sh" && grep -q 'transpiled=1' "$ROOT/scripts/r38-gate.sh"
check "contracts headline fails closed on transpile failure (static pin)" 0 $?
grep -q 'cp "$WORK/out/$name.rt" "$crate/src/main.rt"' "$ROOT/scripts/r38-gate.sh"
check "contracts crate builds package transpiler output (static pin)" 0 $?
grep -q 'First failing step wins: a transpile failure stays' "$ROOT/scripts/r38-gate.sh"
check "contracts block keeps first failing step (static pin)" 0 $?
grep -q 'c99_tmp_failpath.*FAIL.*transpile.*transpile-fail' "$ROOT/docs/gates/M1-spk3b.md"
check "live r38 transpile-fail evidence recorded (E02-S06 round 2)" 0 $?

# 12. E05-S10: the samples gate proves bench-samples probes + CLIs,
#     applies each one-line edit.patch and re-proves, smoke-runs the
#     originals, and prints per-primitive verdicts. Static pins only;
#     live evidence is the recorded run in docs/gates/M4-io-probe.md.
grep -q 'samples) DIR=samples' "$ROOT/scripts/r38-gate.sh"
check "r38-gate.sh has samples mode (E05-S10, static pin)" 0 $?
grep -q 'bench-samples/' "$ROOT/scripts/r38-gate.sh" && grep -q 'edit.patch' "$ROOT/scripts/r38-gate.sh"
check "samples gate syncs bench-samples and applies edit.patch (static pin)" 0 $?
grep -q 'PRIMITIVE $pname' "$ROOT/scripts/r38-gate.sh"
check "samples gate prints per-primitive verdicts (static pin)" 0 $?
grep -q '3237c1496bb7566637d2bacf51c67d8c984d4e56' "$ROOT/docs/gates/M4-io-probe.md"
check "M4-io-probe gate records compiler rev (static pin)" 0 $?
grep -q 'Socket closed|terminated abruptly' "$ROOT/scripts/r38-gate.sh" && grep -q 'bazel-root shutdown' "$ROOT/scripts/r38-gate.sh"
check "samples build retries once after bazel socket death (static pin)" 0 $?
# Round-2 TC#BE-FAILOPEN-1: samples gate must fail closed over an
# empty/partial input set — exactly 3 probes + 5 samples compared;
# the stdnet loop (same mechanism, sibling) must not pass over
# zero probes either. These pins fail if the count guards revert.
grep -q 'probe_count" != "3"' "$ROOT/scripts/r38-gate.sh" && grep -q 'sample_count" != "5"' "$ROOT/scripts/r38-gate.sh"
check "samples gate requires exactly 3 probes + 5 samples (static pin)" 0 $?
grep -q 'samples-count' "$ROOT/scripts/r38-gate.sh" && grep -q 'zero probes compared (fail closed)' "$ROOT/scripts/r38-gate.sh"
check "samples-count RESULT + stdnet zero-probe fail-closed (static pin)" 0 $?
# Round-2 failpath sweep pins: dedup Ok(0) is a write failure;
# csvsum reads COLUMN via next_bytes (never String next()).
grep -q 'Ok(0)' "$ROOT/bench-samples/dedup/main.rt" && awk '/Ok\(0\)/{f=1} f&&/exit\(3\)/{found=1} END{exit !found}' "$ROOT/bench-samples/dedup/main.rt"
check "dedup Ok(0) exits 3 (static pin)" 0 $?
if grep -q 'arguments.next()' "$ROOT/bench-samples/csvsum/main.rt"; then ok=1; else ok=0; fi
check "csvsum has no String arguments.next() (static pin)" 0 $ok
grep -q 'next_bytes()' "$ROOT/bench-samples/csvsum/main.rt" && grep -q 'from_utf8' "$ROOT/bench-samples/csvsum/main.rt"
check "csvsum uses next_bytes + UTF-8 check (static pin)" 0 $?

# 13. E09-S03 http-transport: the gate wires a private bazel root
#     build of the std-net server+client and ONE sandbox invocation
#     on r141; the stdnet probe runner hides $HOME and propagates
#     probe exit codes (the E09-S01 backlog fixes). Static pins;
#     live evidence is docs/gates/M7-http-transport.md.
grep -q 'http-transport) DIR=http-transport' "$ROOT/scripts/r38-gate.sh"
check "r38-gate.sh has http-transport mode (E09-S03, static pin)" 0 $?
grep -q 'SKOTT_HTTP_TRANSPORT_BAZEL_ROOT' "$ROOT/scripts/r38-gate.sh" && grep -q 'e09s03/bazel-root' "$ROOT/scripts/r38-gate.sh"
check "http-transport builds under a private bazel root (static pin)" 0 $?
grep -q 'copy_fresh "$SRC/rattle/bazel-bin/$crate/$name" "$GATE/http-transport-out/$name"' "$ROOT/scripts/r38-gate.sh"
check "http-transport stages binaries via copy_fresh (static pin)" 0 $?
grep -q 'RESULT http-transport-smoke pass' "$ROOT/scripts/r38-gate.sh" && grep -q 'run-sandbox.sh $W' "$ROOT/scripts/r38-gate.sh"
check "http-transport requires the one-invocation r141 run (static pin)" 0 $?
grep -q -- '--tmpfs "$HOME"' "$ROOT/docs/gates/m7-stdnet-probes/run-sandbox.sh" && grep -q 'exit "$fail"' "$ROOT/docs/gates/m7-stdnet-probes/run-sandbox.sh"
check "stdnet run-sandbox hides HOME + propagates exit (backlog fix, static pin)" 0 $?
grep -q -- '--tmpfs "$HOME"' "$ROOT/rt-libs/http/transport/run-sandbox.sh" && grep -q 'SANDBOX_EXIT' "$ROOT/rt-libs/http/transport/run-sandbox.sh"
check "transport run-sandbox hides HOME + propagates exit (static pin)" 0 $?
[ -f "$ROOT/rt-libs/http/transport/server/src/main.rt" ] && [ -f "$ROOT/rt-libs/http/transport/client/src/main.rt" ] && [ -f "$ROOT/rt-libs/http/transport/run-in-sandbox.sh" ] && ok=0 || ok=1
check "transport server+client+harness sources present" 0 $ok
if grep -q 'proved = False' "$ROOT/rt-libs/http/transport/server/BUILD.bazel" "$ROOT/rt-libs/http/transport/client/BUILD.bazel"; then ok=1; else ok=0; fi
check "transport BUILD files carry no unproved marker (AC3, static pin)" 0 $ok
# 14. E05-S02 bench reference drivers: the r38 driver builds proved
#     references under the PRIVATE bazel root (never the shared
#     skott-gate root) and fails closed over zero RESULT rows; the
#     verus driver builds with the pinned Verus --compile on r141.
#     Static pins only; live evidence is docs/gates/M4-bench-tasks.md.
grep -q 'output_user_root=/data/skott-run/e05s02/bazel-root' "$ROOT/scripts/bench-ref-r38.sh"
check "bench-ref-r38 uses private bazel root e05s02 (static pin)" 0 $?
if grep -q 'output_user_root=/data/skott-run/skott-gate/bazel-root' "$ROOT/scripts/bench-ref-r38.sh"; then ok=1; else ok=0; fi
check "bench-ref-r38 never uses the shared skott-gate root" 0 $ok
grep -q 'SUMMARY rows=' "$ROOT/scripts/bench-ref-r38.sh" && grep -q 'rows" -gt 0' "$ROOT/scripts/bench-ref-r38.sh"
check "bench-ref-r38 fails closed over zero RESULT rows (static pin)" 0 $?
grep -q '0.2026.12.20.7c69201/verus-x86-linux/verus' "$ROOT/scripts/bench-verus-r141.sh" && grep -q -- '--compile' "$ROOT/scripts/bench-verus-r141.sh"
check "bench-verus builds with pinned Verus --compile (static pin)" 0 $?
grep -q 'skott_explain_syntax' "$ROOT/scripts/gen-skott-guide.ts" && grep -q 'grammar-coverage.md' "$ROOT/scripts/gen-skott-guide.ts"
check "skott guide generated from grammar-coverage table (static pin)" 0 $?
[ -f "$ROOT/bench-tasks/PREREG.md" ] && grep -q '20% fewer total tokens' "$ROOT/bench-tasks/PREREG.md"
check "PREREG.md carries the bar lines (static pin)" 0 $?
# Round 2 (cap F1/F2/F4/F5): report-check fails closed over a
# missing model/arm/cell (CLI exit 3 fixtures), clause labels are
# machine-readable per arm, the verus guide carries no unexpanded
# mdBook include, and the r141 driver executes r38-built binaries
# on the run host. Behavioural pins run the real test files.
node --test "$ROOT/scripts/report-check.test.ts" "$ROOT/scripts/check-bench-tasks.test.ts" >/dev/null 2>&1
check "report-check + check-bench-tasks unit tests pass (fail-closed fixtures)" 0 $?
grep -q 'EXPECTED_MODEL_COUNT' "$ROOT/scripts/report-check.ts" && grep -q 'cell sets differ across arms' "$ROOT/scripts/report-check.ts"
check "report-check validates model count + per-arm cell sets (static pin)" 0 $?
grep -q 'machineClauseIds' "$ROOT/scripts/check-bench-tasks.ts" && grep -q 'ensures c1:' "$ROOT/bench-tasks/digitline/contracts/skott.skott" && grep -q 'ensures c2 {' "$ROOT/bench-tasks/digitline/contracts/rt.rt"
check "clause labels machine-readable in all arms (static pin)" 0 $?
if grep -q '{{#include ' "$ROOT/bench-tasks/guides/verus.md"; then ok=1; else ok=0; fi
check "verus guide has no unexpanded mdBook include (static pin)" 0 $ok
grep -q 'host=r141 build_host=r38' "$ROOT/scripts/bench-run-r141.sh" && grep -q 'bench-run-r141' "$ROOT/docs/gates/M4-bench-tasks.md"
check "r141 run driver records build_host=r38 rows (static pin)" 0 $?
# Behavioural: with ssh stubbed to fail, the r141 driver must fail
# closed (exit 3, missing r38-built binary) — never fabricate rows.
RUN_STUB="$TMP/run-stubbin"; mkdir -p "$RUN_STUB"
printf '#!/bin/sh\nexit 1\n' > "$RUN_STUB/ssh"; chmod +x "$RUN_STUB/ssh"
PATH="$RUN_STUB:$PATH" bash "$ROOT/scripts/bench-run-r141.sh" tempband >/dev/null 2>&1
check "bench-run-r141 fails closed (exit 3) when r38 binary unreachable" 3 $?

rm -rf "$TMP"
[ "$fails" = 0 ] && echo "r38-gate.test: PASS" || echo "r38-gate.test: FAIL ($fails)"
exit "$fails"
