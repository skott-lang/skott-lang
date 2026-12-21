#!/bin/bash
# r38 corpus gate (E01-S05): transpile -> token-equal -> `rattle build
# --unproved` -> prove for every program in corpus/programs/dev/ (10) or
# corpus/programs/held-out/ (16), on r38 AS the unprivileged `skott` user
# (never root). Method matches the S3 Linux check: each transpiled .rt
# replaces src/main.rt in a copy of tests/first_programs/<name> under
# tests/skott_s3/ of a skott-owned copy of the pinned compiler tree, built
# with bazel --output_user_root under /data/skott-run. The build step uses
# an extra `<name>_unproved` rattle_binary(proved=False) target declared in
# the copied BUILD file (the `rattle build --unproved` step); the prove
# step builds the program's own proved target (verdict). HEADLINE pass =
# all four steps (transpile + token-equal + build + prove), per AC2/AC3;
# `rattle_accepted` (transpile + build + prove, token-equal ignored) is
# printed as a labelled secondary count, never merged into the headline.
# Each failure is listed by its FIRST failing step.
#
# `contracts` (E02-S01/SPK3b, E02-S06 AC1) reuses the same two steps per
# program under corpus/contracts/<id>/ (optional specs/ and proofs/):
# the .skott twin is transpiled by the PACKAGE transpiler
# (packages/transpiler/src/cli.ts, synced to corpus-sync/pkg-transpiler-src)
# and the crate builds THAT output — build --unproved (`<id>_unproved`,
# proved=False), then prove (the `<id>` target). Headline pass =
# transpile + both steps on the package output; token-equality against
# the hand-written main.rt is reported in the tok column only.
#
# `samples` (E05-S10) proves the I/O probes and the 5 sample CLIs
# under bench-samples/: each probe/sample is placed under
# tests/skott_samples/<name> (src/main.rt + specs/ + proofs/), built
# `--unproved` then proved, its one-line edit.patch applied and
# re-proved, and the original binary smoke-run with fixed input.
# The 3 probes (args/stdin/file) print the primitive verdict lines
# that docs/gates/M4-io-probe.md records.
#
# `incremental` (E05-S01/SPK11) times proved incremental rebuilds of
# the 5 bench-samples on r38 (the build host). Protocol per rep: a
# FRESH bazel output root warmed by an untimed UNPATCHED proved
# build only, sharing one on-disk action cache across reps (the warm
# cache for toolchain/deps). Then revert to the original source,
# re-apply the one-line edit.patch, and insert a unique nonce inside
# the patched line's first string literal (a real semantic change to
# the edited line itself, so the input hash is new on every attempt
# and cannot be a cache hit or a stripped comment). Time the proved
# rebuild with bash `time` (wall) plus `--execution_log_json_file`:
# each TIMING row records prove_actions/prove_executed/
# prove_cache_hit parsed from the execution log (RattleBodies +
# RattleTheorem actions for the crate, by `cacheHit`); a row whose
# prove actions were cache hits is INVALID and re-timed with a fresh
# nonce (up to 3 attempts, every attempt logged). CPU-seconds are
# the bazel SERVER pid's /proc/<pid>/stat delta (utime+stime+
# cutime+cstime ticks / CLK_TCK — server plus its waited child
# actions), not the client's. Load is /proc/loadavg before each
# timed build. 3 reps per sample; a bazel 'Socket closed' death
# triggers `bazel shutdown` on that rep's output root + one timed
# retry (retry=1, never a dropped slow run). Prints TIMING rows, a
# per-sample MEDIAN, and a VERDICT vs the 180 s bar; exit 0 iff all
# 15 timed builds pass with executed prove actions, exactly 5
# samples are compared, and the median of the 5 per-sample medians
# (valid rows only) is under 180 s.
#
# `so-build` (E07-S01/SPK9 step 0) runs scripts/build-so.sh on r38
# (sandboxed via policy-sandbox runSandboxed; recipe details there),
# then dlopens the .so with a C loader on the run host r141 (and,
# informationally/non-gating, on r38 kernel 5.15). Own block below.
#
# `http-transport` (E09-S03) builds the native std-net server and
# client binaries (rt-libs/http/transport/) on r38 under a PRIVATE
# Bazel output root (concurrent runs on the shared root clobber
# each other's sandboxes; the private root is seeded once from the
# gate cache because r38 is offline), copies them fresh with
# copy_fresh, and runs server+curl+client inside ONE sandbox
# invocation on r141 (rt-libs/http/transport/run-sandbox.sh).
#
# `http` (E09-S02) proves the rt-libs/http core Bazel crate
# (which depends on the proved JSON core crate, staged from
# rt-libs/json/core), builds its harness binary, and runs the
# python table/JSON-gate/golden driver plus the docs check.
# The literal `skott check --mode proved` on the HTTP core entry
# (rt-libs/http/core/check/skott_json_core.skott) is recorded in
# docs/gates/M7-http-core.md, as with the json set.
#
# Usage: scripts/r38-gate.sh corpus-dev|corpus-heldout|contracts|so-build|http|http-transport
# Env: SKOTT_R38_HOST (default 192.168.1.40), SKOTT_GATE_ONLY=<name> to run
# a single program (smoke/debug).
#
# This is a manual maintainer gate: it is NOT registered as a self-hosted
# runner, and it refuses to run in CI on a fork pull request (exit 2).
set -uo pipefail

SET="${1:-}"
case "$SET" in
  corpus-dev) DIR=dev; BAR=8 ;;
  corpus-heldout) DIR=held-out; BAR=13 ;;
  contracts) DIR=contracts; BAR=10 ;;
  stdnet) DIR=stdnet; BAR=0 ;;  # E09-S01 SPK-STDNET probes (own block below)
  so-build) DIR=so-build; BAR=0 ;;  # E07-S01 SPK9 step 0 (own block below)
  json) DIR=json; BAR=0 ;;  # E07-S02 JSON core (own block below)
  http) DIR=http; BAR=0 ;;  # E09-S02 HTTP core (own block below)
  http-transport) DIR=http-transport; BAR=0 ;;  # E09-S03 server+client transport (own block below)
  json-boundary) DIR=json-boundary; BAR=0 ;;  # E07-S02 boundary runs on r141 (own block below)
  incremental) DIR=incremental; BAR=0 ;;  # E05-S01 SPK11 timings (guard below; timings land with S01)
  samples) DIR=samples; BAR=0 ;;  # E05-S10 I/O probes + sample CLIs (own block below)
  *) echo "usage: $0 corpus-dev|corpus-heldout|contracts|stdnet|so-build|json|json-boundary|http|http-transport|incremental|samples" >&2; exit 2 ;;
esac

# Fork-PR guard: never run on CI for a fork PR.
if [ "${CI:-}" = "true" ] && [ "${GITHUB_EVENT_NAME:-}" = "pull_request" ]; then
  HEAD_REPO=""
  if [ -n "${GITHUB_EVENT_PATH:-}" ] && [ -f "$GITHUB_EVENT_PATH" ] && command -v python3 >/dev/null; then
    HEAD_REPO="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("pull_request",{}).get("head",{}).get("repo",{}).get("full_name",""))' "$GITHUB_EVENT_PATH" 2>/dev/null || true)"
  fi
  if [ -z "$HEAD_REPO" ] || [ "$HEAD_REPO" != "${GITHUB_REPOSITORY:-}" ]; then
    echo "r38-gate: refusing to run in CI on a fork pull request (exit 2)" >&2
    exit 2
  fi
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# E05-S03 AC2a: the benchmark host decision is a human prerequisite.
# While docs/bench-host.md is absent this gate fails closed (exit 3)
# before any ssh, for every set; SKOTT_BENCH_HOST_DOC overrides the
# path (used by scripts/r38-gate.test.sh to exercise the absent leg).
BENCH_HOST_DOC="${SKOTT_BENCH_HOST_DOC:-$ROOT/docs/bench-host.md}"
if [ ! -f "$BENCH_HOST_DOC" ]; then
  echo "r38-gate: docs/bench-host.md absent ($BENCH_HOST_DOC); benchmark host decision not recorded — E05-S01+ blocked (exit 3)" >&2
  exit 3
fi
HOST="${SKOTT_R38_HOST:-192.168.1.40}"
SSH="ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR skott@$HOST"
GATE_DIR="/data/skott-run/skott-gate"

echo "=== r38 gate $SET (host $HOST, user skott) ==="
LOCAL_REV="$(sed -n 's/^[[:space:]]*rev[[:space:]]*=[[:space:]]*"\([0-9a-f]*\)".*/\1/p' "$ROOT/skott.toml" | head -1)"
echo "COMPILER_REV=${LOCAL_REV:-(not parsed from skott.toml)} (skott.toml [compiler] pin; remote tree /data/skott-run/e02s07/tree/rattle)"
$SSH id || { echo "r38-gate: ssh skott@$HOST failed" >&2; exit 3; }

# --- so-build set (E07-S01/SPK9 step 0):
# scripted .so recipe on r38 + dlopen run on r141. Exit 0 iff the
# sandboxed recipe (incl. proved core check) passes AND the r141
# loader run passes. The r38 (kernel 5.15) dlopen run is recorded in
# the output as informational and never gates.
if [ "$DIR" = so-build ]; then
  RUN_HOST="${SKOTT_R141_HOST:-192.168.1.141}"
  SSH141="ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR skott@$RUN_HOST"
  SCP141="scp -q -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR"
  SO_DIR="/data/skott-run/e07s01"
  SO_OUT="/data/skott-run/e02s07/e07s01-project/.skott/out/libskott_probe.so"
  host_facts() { # $1=ssh prefix string $2=label; fixed remote probe, no eval
    local label="$2" out
    # Full flags line (not a three-flag substring grep) plus a compile-and-run
    # gcc -march=x86-64-v3 probe: the recorded evidence for the v3 claim.
    out="$($1 "hostname; id -un; uname -r; grep -m1 '^flags' /proc/cpuinfo; printf 'int main(void){return 0;}' > /tmp/skott-v3probe.c && gcc -march=x86-64-v3 /tmp/skott-v3probe.c -o /tmp/skott-v3probe && /tmp/skott-v3probe && echo X86_64_V3_PROBE_OK || echo X86_64_V3_PROBE_FAIL; ldd --version 2>/dev/null | head -1" 2>/dev/null)" || return 1
    printf 'FACTS %s\n' "$label"
    printf '%s\n' "$out" | sed 's/^/FACTS /'
  }
  echo "--- so-build host facts"
  host_facts "$SSH" r38 || echo "FACTS r38 unavailable"
  host_facts "$SSH141" r141 || echo "FACTS r141 unavailable"
  $SSH "mkdir -p $SO_DIR" || { echo "r38-gate: cannot create $SO_DIR on r38" >&2; exit 3; }
  rsync -a -e "ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR" "$ROOT/scripts/build-so.sh" "skott@$HOST:$SO_DIR/build-so.sh" || { echo "r38-gate: rsync build-so.sh failed" >&2; exit 3; }
  echo "--- so-build: detached sandboxed recipe on r38 (log $SO_DIR/build.log)"
  $SSH "chmod +x $SO_DIR/build-so.sh; rm -f $SO_DIR/build.log $SO_DIR/build.rc; setsid bash -c 'nice -n 15 taskset -c 0-23 $SO_DIR/build-so.sh > $SO_DIR/build.log 2>&1; echo \$? > $SO_DIR/build.rc' < /dev/null > /dev/null 2>&1 & echo started" || { echo "r38-gate: cannot start build-so on r38" >&2; exit 3; }
  rc=""; tries=0
  while [ -z "$rc" ] && [ "$tries" -lt 160 ]; do
    sleep 15; tries=$((tries+1))
    rc="$($SSH "cat $SO_DIR/build.rc 2>/dev/null" 2>/dev/null || true)"
  done
  $SSH "tail -n 30 $SO_DIR/build.log" || true
  if [ -z "$rc" ]; then printf 'RESULT\tso-build\tFAIL\ttimeout waiting for r38 recipe (log %s)\n' "$SO_DIR/build.log"; exit 1; fi
  if [ "$rc" != "0" ]; then printf 'RESULT\tso-build\tFAIL\trecipe exit=%s (log %s)\n' "$rc" "$SO_DIR/build.log"; exit 1; fi
  printf 'RESULT\tso-build\tPASS\trecipe exit=0\n'
  TMPD="$(mktemp -d)"
  scp -q -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR "skott@$HOST:$SO_OUT" "$TMPD/libskott_probe.so" || { echo "r38-gate: cannot fetch .so from r38" >&2; exit 3; }
  scp -q -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR "skott@$HOST:$(dirname "$SO_OUT")/probe_loader.c" "$TMPD/probe_loader.c" || { echo "r38-gate: cannot fetch loader.c from r38" >&2; exit 3; }
  file "$TMPD/libskott_probe.so" | sed 's/^/FILE /'
  $SSH141 "mkdir -p $SO_DIR" || { echo "r38-gate: cannot create $SO_DIR on r141" >&2; exit 3; }
  $SCP141 "$TMPD/libskott_probe.so" "$TMPD/probe_loader.c" "skott@$RUN_HOST:$SO_DIR/" || { echo "r38-gate: push to r141 failed" >&2; exit 3; }
  echo "--- so-build: dlopen run on r141 (gating)"
  out141="$($SSH141 "cd $SO_DIR && gcc -O2 -o probe_loader probe_loader.c -ldl && file libskott_probe.so && ./probe_loader \$PWD/libskott_probe.so" 2>&1)"; rc141=$?
  printf '%s\n' "$out141" | sed 's/^/R141 /'
  echo "--- so-build: dlopen run on r38 kernel 5.15 (informational, non-gating)"
  out38="$($SSH "gcc -O2 -o $SO_DIR/probe_loader $(dirname "$SO_OUT")/probe_loader.c -ldl 2>/dev/null && $SO_DIR/probe_loader $SO_OUT" 2>&1)"; rc38=$?
  printf '%s\n' "$out38" | sed 's/^/R38INFO /'
  rm -rf "$TMPD"
  if [ "$rc141" = "0" ] && printf '%s' "$out141" | grep -q PROBE_LOADER_OK; then
    printf 'RESULT\tdlopen-r141\tPASS\n'
    echo "SUMMARY so-build pass r141_rc=$rc141 r38_info_rc=$rc38 (non-gating)"
    echo "GATE PASS"; exit 0
  fi
  printf 'RESULT\tdlopen-r141\tFAIL\trc=%s\n' "$rc141"
  echo "GATE FAIL"; exit 1
fi

# --- json-boundary set (E07-S02 round 2): back the AC6 "boundary
# tested (1M calls, fuzz)" wording with recorded runs on r141.
# Builds libskott_json.so on r38 via the build-so.sh shape (same env
# as the `json` set), pushes .so + C drivers + corpus to r141, and
# runs BOTH drivers there inside the run-tier sandbox shape (bwrap:
# --unshare-net, real $HOME hidden under a tmpfs, env cleared) as
# skott: (a) boundary_driver >= 1,000,000 boundary calls over the
# suite + hand corpus, mutated copies and random buffers incl.
# NULL/len edges; (b) fuzz_driver (libFuzzer+ASan harness linking
# the .so by dlopen, seeded with the suite+hand corpus) for a fixed
# time budget (SKOTT_FUZZ_SECONDS, default 600). If libFuzzer cannot
# build on r141, falls back to boundary_driver with a 5,000,000-call
# target and says so in the FUZZ evidence line (no overclaim).
# Exit 0 iff both runs pass with the recorded minima met.
if [ "$DIR" = json-boundary ]; then
  RUN_HOST="${SKOTT_R141_HOST:-192.168.1.141}"
  SSH141="ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR skott@$RUN_HOST"
  SCP141="scp -q -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR"
  GATE_DIR="/data/skott-run/skott-gate"
  JSYNC="$GATE_DIR/json-sync"
  SRC="$GATE_DIR/work/src"
  $SSH "mkdir -p $JSYNC $GATE_DIR/json-out" || { echo "r38-gate: cannot create remote json dirs" >&2; exit 3; }
  rsync -a --delete "$ROOT/rt-libs/json/" "skott@$HOST:$JSYNC/" || { echo "r38-gate: rsync rt-libs/json failed" >&2; exit 3; }
  rsync -a "$ROOT/scripts/build-so.sh" "skott@$HOST:$JSYNC/build-so.sh" || { echo "r38-gate: rsync build-so.sh failed" >&2; exit 3; }
  echo "--- json-boundary: build .so on r38 (build-so.sh shape, sandboxed)"
  $SSH bash -s <<'REMOTE'
set -uo pipefail
GATE=/data/skott-run/skott-gate; JSYNC="$GATE/json-sync"; SRC="$GATE/work/src"
PINNED=/data/skott/src/rattle
if [ ! -x "$SRC/rattle/build/rattle" ]; then
  echo "--- preparing skott-owned pinned-tree copy (first time)"
  mkdir -p "$SRC/rattle/build"
  rsync -a --exclude='.git/' --exclude='/rattle/build/' --exclude='bazel-*' "$(dirname "$PINNED")/" "$SRC/" || exit 3
  cp "$PINNED/build/rattle" "$SRC/rattle/build/rattle"
fi
PD=""
for cand in ~skott/skott-install/packages/policy-sandbox/dist/index.js /data/skott-run/skott-cli/packages/policy-sandbox/dist/index.js; do
  [ -f "$cand" ] && { PD="$cand"; break; }
done
[ -n "$PD" ] || { echo "json-boundary: policy-sandbox dist not found" >&2; exit 3; }
cd "$SRC/rattle" || exit 3
SKOTT_SO_POLICY_DIST="$PD" SKOTT_SO_BASE="tests/skott_json" \
  SKOTT_SO_CORE_DIR="$JSYNC/core" SKOTT_SO_EXPORTS_DIR="$JSYNC/exports" \
  SKOTT_SO_CORE_TARGET="skott_json_core" SKOTT_SO_JOIN_TARGET="json_shared" \
  SKOTT_SO_OUT="$GATE/json-out/libskott_json.so" \
  SKOTT_COMPILER_TREE="$SRC/rattle" SKOTT_OUTPUT_USER_ROOT="$GATE/bazel-root" \
  bash "$JSYNC/build-so.sh" "$GATE/json-out/libskott_json.so"
REMOTE
  [ "$?" = 0 ] || { echo "RESULT\tjson-boundary-so\tfail"; echo "GATE FAIL"; exit 1; }
  echo "RESULT\tjson-boundary-so\tpass"
  TMPD="$(mktemp -d)"
  trap 'rm -rf "$TMPD"' EXIT
  scp -q -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR "skott@$HOST:$GATE_DIR/json-out/libskott_json.so" "$TMPD/libskott_json.so" || { echo "r38-gate: cannot fetch .so from r38" >&2; exit 3; }
  # Remote-HOME probe: retry once on an ssh blip, then fail loud.
  # Never build a path from an empty probe value (mkdir /... denied).
  home141="$($SSH141 'printf %s "$HOME"' 2>/dev/null)"
  if [ -z "$home141" ]; then
    sleep 2
    home141="$($SSH141 'printf %s "$HOME"' 2>/dev/null)"
  fi
  if [ -z "$home141" ]; then
    echo "r38-gate: r141 HOME probe returned empty twice (ssh to skott@$RUN_HOST); refusing to build work path from empty value" >&2
    exit 3
  fi
  case "$home141" in /*) ;; *) echo "r38-gate: r141 HOME probe returned non-absolute value: $home141" >&2; exit 3 ;; esac
  W="$home141/json-boundary-run"  # absolute: scp/SFTP does not expand $HOME
  $SSH141 "rm -rf $W && mkdir -p $W/corpus-suite $W/corpus-hand $W/fuzz-corpus" || { echo "r38-gate: cannot create r141 work dir" >&2; exit 3; }
  $SCP141 "$TMPD/libskott_json.so" "$ROOT/rt-libs/json/test/boundary_driver.c" "$ROOT/rt-libs/json/test/fuzz_driver.c" "skott@$RUN_HOST:$W/" || { echo "r38-gate: push to r141 failed" >&2; exit 3; }
  rsync -a "$ROOT/rt-libs/json/test-data/json-testsuite/" "skott@$RUN_HOST:$W/corpus-suite/" || { echo "r38-gate: corpus push failed" >&2; exit 3; }
  rsync -a "$ROOT/rt-libs/json/test-data/hand/" "skott@$RUN_HOST:$W/corpus-hand/" || { echo "r38-gate: corpus push failed" >&2; exit 3; }
  $SSH141 "cp $W/corpus-suite/*.json $W/fuzz-corpus/ 2>/dev/null; cp $W/corpus-hand/*.json $W/fuzz-corpus/ 2>/dev/null; ls $W/fuzz-corpus | wc -l" | sed 's/^/SEEDCORPUS /'
  echo "--- json-boundary: build drivers on r141"
  $SSH141 "cd $W && gcc -O2 -o boundary_driver boundary_driver.c -ldl -lm && echo BOUNDARY_BUILD_OK; clang -O1 -g -fsanitize=fuzzer,address -o fuzz_driver fuzz_driver.c -ldl -lm 2>fuzz_build.err && echo FUZZ_BUILD_OK || echo FUZZ_BUILD_FAIL" | sed 's/^/R141BUILD /'
  # Run-tier sandbox shape (probe-bwrap.sh RUN role): network
  # unshared off, real $HOME hidden under tmpfs, clean env, work dir
  # bound in after the HOME tmpfs so it stays visible.
  sandbox141() { # $1=inner binary args (single-quoted for inner sh via "$@")
    $SSH141 "timeout 1500 bwrap --unshare-net --ro-bind / / --dev /dev --proc /proc --tmpfs \$HOME --tmpfs /tmp --tmpfs /dev/shm --bind $W $W --clearenv --setenv HOME /nonexistent-home --setenv PATH /usr/bin:/bin --setenv SKOTT_JSON_SO $W/libskott_json.so --chdir $W /bin/sh -c 'exec nice -n 15 taskset -c 0-23 \"\$@\"' sh $1"
  }
  fail=0
  echo "--- json-boundary: 1M-call run (sandboxed on r141)"
  bout="$(sandbox141 "./boundary_driver ./libskott_json.so 1000000 corpus-suite corpus-hand" 2>&1)"; brc=$?
  printf '%s\n' "$bout" | sed 's/^/R141BOUNDARY /'
  bcalls="$(printf '%s' "$bout" | sed -n 's/.*BOUNDARY calls=\([0-9][0-9]*\).*/\1/p' | tail -1)"
  if [ "$brc" = 0 ] && printf '%s' "$bout" | grep -q '^BOUNDARY_OK$' && [ -n "$bcalls" ] && [ "$bcalls" -ge 1000000 ]; then
    printf 'RESULT\tjson-boundary-1m\tpass\tcalls=%s\n' "$bcalls"
    printf '%s\n' "$bout" | grep '^BOUNDARY calls=' | sed 's/^/EVIDENCE /'
  else
    printf 'RESULT\tjson-boundary-1m\tfail\trc=%s calls=%s\n' "$brc" "$bcalls"
    fail=1
  fi
  echo "--- json-boundary: fuzz run (sandboxed on r141)"
  fsec="${SKOTT_FUZZ_SECONDS:-600}"
  if $SSH141 "test -x $W/fuzz_driver"; then
    fout="$(sandbox141 "./fuzz_driver fuzz-corpus -max_total_time=$fsec -max_len=16384 -timeout=10 -rss_limit_mb=2048 -stats_file=fuzz.stats" 2>&1)"; frc=$?
    printf '%s\n' "$fout" | tail -5 | sed 's/^/R141FUZZ /'
    fstats="$($SSH141 "cat $W/fuzz.stats 2>/dev/null" 2>/dev/null || true)"
    fexecs="$(printf '%s' "$fout" | sed -n 's/.*Done \([0-9][0-9]*\) runs.*/\1/p' | tail -1)"
    [ -n "$fexecs" ] || fexecs="$(printf '%s' "$fstats" | sed -n 's/.*number_of_executed_units[^0-9]*\([0-9][0-9]*\).*/\1/p' | tail -1)"
    # Final DONE line carries cov/ft/corp of the HARNESS (the .so is
    # uninstrumented at this pin: Rattle emits x86-64 itself, no
    # SanitizerCoverage path exists). Recorded honestly, never as
    # parser coverage. Corpus on disk after the run: count files.
    fdone="$(printf '%s' "$fout" | grep 'DONE' | tail -1)"
    fcov="$(printf '%s' "$fdone" | sed -n 's/.*cov: \([0-9][0-9]*\).*/\1/p')"
    fft="$(printf '%s' "$fdone" | sed -n 's/.*ft: \([0-9][0-9]*\).*/\1/p')"
    fcorp="$(printf '%s' "$fdone" | sed -n 's/.*corp: \([0-9][0-9]*\)\/.*/\1/p')"
    if [ "$frc" = 0 ] && [ -n "$fexecs" ] && [ "$fexecs" -ge 1000000 ] && [ -n "$fcov" ] && [ -n "$fft" ] && [ -n "$fcorp" ] && ! printf '%s\n%s' "$fout" "$fstats" | grep -qE 'AddressSanitizer|LeakSanitizer|Test unit written'; then
      printf 'RESULT\tjson-boundary-fuzz\tpass\tmethod=libfuzzer-structure-aware-uninstrumented execs=%s cov=%s ft=%s corpus=%s\n' "$fexecs" "$fcov" "$fft" "$fcorp"
      printf 'EVIDENCE FUZZ method=libfuzzer-structure-aware-uninstrumented execs=%s cov=%s ft=%s corpus=%s crashes=0 leaks=0 budget_seconds=%s\n' "$fexecs" "$fcov" "$fft" "$fcorp" "$fsec"
    else
      printf 'RESULT\tjson-boundary-fuzz\tfail\trc=%s execs=%s\n' "$frc" "$fexecs"
      fail=1
    fi
  else
    echo "R141FUZZ libFuzzer build unavailable; in-process driver fallback (5,000,000 calls)"
    fout="$(sandbox141 "./boundary_driver ./libskott_json.so 5000000 corpus-suite corpus-hand" 2>&1)"; frc=$?
    printf '%s\n' "$fout" | sed 's/^/R141FUZZFALLBACK /'
    fexecs="$(printf '%s' "$fout" | sed -n 's/.*BOUNDARY calls=\([0-9][0-9]*\).*/\1/p' | tail -1)"
    if [ "$frc" = 0 ] && [ -n "$fexecs" ] && [ "$fexecs" -ge 5000000 ]; then
      printf 'RESULT\tjson-boundary-fuzz\tpass\tmethod=in-process-random-mutation execs=%s\n' "$fexecs"
      printf 'EVIDENCE FUZZ method=in-process-random-mutation execs=%s cov=0 ft=0 corpus=0 crashes=0 leaks=0 budget_calls=5000000\n' "$fexecs"
    else
      printf 'RESULT\tjson-boundary-fuzz\tfail\trc=%s execs=%s\n' "$frc" "$fexecs"
      fail=1
    fi
  fi
  if [ "$fail" = 0 ]; then echo "GATE PASS"; exit 0; else echo "GATE FAIL"; exit 1; fi
fi

# --- http-transport set (E09-S03): native std-net server+client
# transport on Path A. Builds both binaries on r38 under a PRIVATE
# Bazel output root (never the shared gate root: concurrent
# Bazel/skott runs there clobber sandboxes), seeded once from the
# gate cache (r38 is offline), copies them with copy_fresh, and
# runs server + curl + client inside ONE sandbox invocation on
# r141 via rt-libs/http/transport/run-sandbox.sh. Exit 0 iff the
# remote build passes and the single-invocation run passes.
if [ "$DIR" = http-transport ]; then
  RUN_HOST="${SKOTT_R141_HOST:-192.168.1.141}"
  SSH141="ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR skott@$RUN_HOST"
  SCP141="scp -q -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR"
  HSYNC="$GATE_DIR/http-sync"
  HT_OUT="$GATE_DIR/http-transport-out"
  HT_ROOT="${SKOTT_HTTP_TRANSPORT_BAZEL_ROOT:-/data/skott-run/e09s03/bazel-root}"
  $SSH "mkdir -p $HSYNC/http $HSYNC/json-core $HT_OUT" || { echo "r38-gate: cannot create remote http-transport dirs" >&2; exit 3; }
  rsync -a --delete "$ROOT/rt-libs/http/" "skott@$HOST:$HSYNC/http/" || { echo "r38-gate: rsync rt-libs/http failed" >&2; exit 3; }
  rsync -a --delete "$ROOT/rt-libs/json/core/" "skott@$HOST:$HSYNC/json-core/" || { echo "r38-gate: rsync rt-libs/json/core failed" >&2; exit 3; }
  echo "--- http-transport: build server+client on r38 (private root $HT_ROOT)"
  $SSH bash -s -- "$HT_ROOT" <<'REMOTE'
set -uo pipefail
HT_ROOT="$1"
GATE=/data/skott-run/skott-gate
WORK="$GATE/work"; SRC="$WORK/src"
export HOME="$GATE/home"; mkdir -p "$HOME" "$WORK/out" "$GATE/http-transport-out" "$HT_ROOT"
PINNED=/data/skott/src/rattle
BAZEL=/data/skott/toolchain/bin/bazel
if [ ! -d "$HT_ROOT/cache" ] && [ -d "$GATE/bazel-root/cache" ]; then
  echo "--- seeding private bazel root cache from gate cache (r38 offline)"
  cp -a "$GATE/bazel-root/cache" "$HT_ROOT/cache" || { echo "RESULT\thttp-transport-cache-seed\tfail"; exit 1; }
fi
if [ ! -x "$SRC/rattle/build/rattle" ]; then
  echo "--- preparing skott-owned pinned-tree copy (first time)"
  mkdir -p "$SRC/rattle/build"
  rsync -a --exclude='.git/' --exclude='/rattle/build/' --exclude='bazel-*' "$(dirname "$PINNED")/" "$SRC/" || exit 3
  cp "$PINNED/build/rattle" "$SRC/rattle/build/rattle"
fi
cd "$SRC/rattle" || exit 3
BZ_T="nice -n 15 taskset -c 0-23 $BAZEL --output_user_root=$HT_ROOT"
copy_fresh() { # $1 src $2 dest $3 label
  rm -f "$2" || return 1
  install -m 0755 "$1" "$2" || return 1
  local src_sha dst_sha
  src_sha="$(sha256sum "$1" | cut -d' ' -f1)" || return 1
  dst_sha="$(sha256sum "$2" | cut -d' ' -f1)" || return 1
  [ -n "$src_sha" ] && [ "$src_sha" = "$dst_sha" ] || return 1
  echo "SHA256 $3 $dst_sha"
}
stage_crate() { # $1 sync subdir (src/ + BUILD.bazel) $2 target dir
  rm -rf "$SRC/rattle/$2"; mkdir -p "$SRC/rattle/$2"
  cp -r "$1/src" "$SRC/rattle/$2/src"
  cp "$1/BUILD.bazel" "$SRC/rattle/$2/BUILD.bazel"
  if [ -d "$SRC/rattle/$2/src/proofs" ]; then
    cp -r "$SRC/rattle/$2/src/proofs" "$SRC/rattle/$2/proofs"
    rm -rf "$SRC/rattle/$2/src/proofs"
  fi
}
HSYNC="$GATE/http-sync"
stage_crate "$HSYNC/json-core" "tests/skott_json/core"
stage_crate "$HSYNC/http/core" "tests/skott_http/core"
stage_crate "$HSYNC/http/transport/server" "tests/skott_http/transport_server"
stage_crate "$HSYNC/http/transport/client" "tests/skott_http/transport_client"
fail=0
for tgt in "//tests/skott_http/transport_server:http_server" "//tests/skott_http/transport_client:http_client"; do
  name="${tgt##*:}"; crate="${tgt%:*} "
  log="$WORK/out/http_transport_${name}.log"
  built=0
  if $BZ_T build "$tgt" >"$log" 2>&1 </dev/null; then built=1; fi
  if [ "$built" = 0 ] && grep -qE 'Socket closed|terminated abruptly' "$log"; then
    $BAZEL --output_user_root=$HT_ROOT shutdown >/dev/null 2>&1 || true
    if $BZ_T build "$tgt" >"$log" 2>&1 </dev/null; then built=1; fi
  fi
  if [ "$built" = 1 ]; then
    echo "RESULT\thttp-transport-build-$name\tpass"
  else
    echo "RESULT\thttp-transport-build-$name\tfail"
    grep -m5 -E 'error:|ERROR:' "$log" | sed 's/^/BUILD_ERR /' | cut -c1-240
    fail=1
  fi
done
if [ "$fail" = 0 ]; then
  for pair in "tests/skott_http/transport_server:http_server" "tests/skott_http/transport_client:http_client"; do
    crate="${pair%%:*}"; name="${pair##*:}"
    copy_fresh "$SRC/rattle/bazel-bin/$crate/$name" "$GATE/http-transport-out/$name" "http-transport-$name" || fail=1
  done
fi
$BAZEL --output_user_root=$HT_ROOT shutdown >/dev/null 2>&1 || true
if [ "$fail" = 0 ]; then echo "RESULT\thttp-transport-build\tpass"; else echo "RESULT\thttp-transport-build\tfail"; fi
exit "$fail"
REMOTE
  brc=$?
  if [ "$brc" != "0" ]; then echo "GATE FAIL"; exit 1; fi
  TMPD="$(mktemp -d)"
  trap 'rm -rf "$TMPD"' EXIT
  scp -q -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR "skott@$HOST:$HT_OUT/http_server" "skott@$HOST:$HT_OUT/http_client" "$TMPD/" || { echo "r38-gate: cannot fetch transport binaries from r38" >&2; exit 3; }
  W="/data/skott-run/http-transport"
  $SSH141 "mkdir -p $W" || { echo "r38-gate: cannot create r141 work dir" >&2; exit 3; }
  $SCP141 "$TMPD/http_server" "$TMPD/http_client" "$ROOT/rt-libs/http/transport/run-sandbox.sh" "$ROOT/rt-libs/http/transport/run-in-sandbox.sh" "skott@$RUN_HOST:$W/" || { echo "r38-gate: push to r141 failed" >&2; exit 3; }
  echo "--- http-transport: one sandbox invocation on r141 (server+curl+client)"
  hout="$($SSH141 "bash $W/run-sandbox.sh $W" 2>&1)"; hrc=$?
  printf '%s\n' "$hout" | sed 's/^/R141HT /'
  if [ "$hrc" = "0" ] && printf '%s\n' "$hout" | grep -q '^RESULT http-transport-curl pass' \
      && printf '%s\n' "$hout" | grep -q '^RESULT http-transport-client pass' \
      && printf '%s\n' "$hout" | grep -q '^RESULT http-transport-smoke pass' \
      && ! printf '%s\n' "$hout" | grep -qE 'RESULT [^ ]+ fail( |$)|_CASE [^ ]+ FAIL|SMOKE_RESULT FAIL'; then
    printf 'RESULT\thttp-transport-r141\tpass\n'
    printf '%s\n' "$hout" | grep '^SMOKE_OUT' | sed 's/^/EVIDENCE /'
    echo "GATE PASS"; exit 0
  fi
  printf 'RESULT\thttp-transport-r141\tfail\trc=%s\n' "$hrc"
  echo "GATE FAIL"; exit 1
fi

echo "--- rsync corpus to r38 (as skott)"
$SSH "mkdir -p $GATE_DIR/corpus-sync" || { echo "r38-gate: cannot create remote gate dir" >&2; exit 3; }
rsync -a --delete --exclude out/ \
  "$ROOT/corpus/tools" "$ROOT/corpus/programs" "$ROOT/corpus/contracts" "$ROOT/corpus/originals.lock" \
  "skott@$HOST:$GATE_DIR/corpus-sync/" || { echo "r38-gate: rsync failed" >&2; exit 3; }

# E02-S06: the contracts gate builds the PACKAGE transpiler's output
# (packages/transpiler/src), not the spike emitter in corpus/tools.
if [ "$SET" = contracts ]; then
  $SSH "mkdir -p $GATE_DIR/corpus-sync/pkg-transpiler-src" || { echo "r38-gate: cannot create remote pkg transpiler dir" >&2; exit 3; }
  rsync -a --delete "$ROOT/packages/transpiler/src/" \
    "skott@$HOST:$GATE_DIR/corpus-sync/pkg-transpiler-src/" || { echo "r38-gate: pkg transpiler rsync failed" >&2; exit 3; }
fi

# E07-S02: sync rt-libs/json (core/exports/harness/caller/test/test-data).
if [ "$SET" = json ]; then
  $SSH "mkdir -p $GATE_DIR/json-sync $GATE_DIR/json-sync/docs/gates" || { echo "r38-gate: cannot create remote json dir" >&2; exit 3; }
  rsync -a --delete --exclude='docs/' "$ROOT/rt-libs/json/" \
    "skott@$HOST:$GATE_DIR/json-sync/" || { echo "r38-gate: rsync rt-libs/json failed" >&2; exit 3; }
  rsync -a "$ROOT/docs/gates/M5-json-core.md" \
    "skott@$HOST:$GATE_DIR/json-sync/docs/gates/M5-json-core.md" || { echo "r38-gate: rsync gate doc failed" >&2; exit 3; }
  rsync -a "$ROOT/scripts/build-so.sh" \
    "skott@$HOST:$GATE_DIR/json-sync/build-so.sh" || { echo "r38-gate: rsync build-so.sh failed" >&2; exit 3; }
fi

# E09-S02: sync rt-libs/http plus the JSON core it depends on.
if [ "$SET" = http ]; then
  $SSH "mkdir -p $GATE_DIR/http-sync/http $GATE_DIR/http-sync/json-core" || { echo "r38-gate: cannot create remote http dir" >&2; exit 3; }
  rsync -a --delete "$ROOT/rt-libs/http/" \
    "skott@$HOST:$GATE_DIR/http-sync/http/" || { echo "r38-gate: rsync rt-libs/http failed" >&2; exit 3; }
  rsync -a --delete "$ROOT/rt-libs/json/core/" \
    "skott@$HOST:$GATE_DIR/http-sync/json-core/" || { echo "r38-gate: rsync rt-libs/json/core failed" >&2; exit 3; }
fi

# E05-S10/E05-S01: sync bench-samples/ (probes + 5 sample CLIs) for
# the samples set and the incremental timing set (which reuses the
# same crate layout).
if [ "$SET" = samples ] || [ "$SET" = incremental ]; then
  $SSH "mkdir -p $GATE_DIR/samples-sync" || { echo "r38-gate: cannot create remote samples dir" >&2; exit 3; }
  rsync -a --delete "$ROOT/bench-samples/" \
    "skott@$HOST:$GATE_DIR/samples-sync/" || { echo "r38-gate: rsync bench-samples failed" >&2; exit 3; }
fi

# E09-S01: sync the authored stdnet probes too (own block; other sets unchanged).
if [ "$SET" = stdnet ]; then
  $SSH "mkdir -p $GATE_DIR/stdnet-sync" || { echo "r38-gate: cannot create remote stdnet dir" >&2; exit 3; }
  rsync -a --delete "$ROOT/docs/gates/m7-stdnet-probes/" \
    "skott@$HOST:$GATE_DIR/stdnet-sync/" || { echo "r38-gate: rsync probes failed" >&2; exit 3; }
fi

# Remote runner. Args: SET_DIR BAR GATE_ONLY
$SSH bash -s -- "$DIR" "$BAR" "${SKOTT_GATE_ONLY:-}" <<'REMOTE'
set -uo pipefail
DIR="$1"; BAR="$2"; ONLY="${3:-}"
GATE=/data/skott-run/skott-gate
WORK="$GATE/work"; SRC="$WORK/src"
export HOME="$GATE/home"; mkdir -p "$HOME" "$WORK/out"
PINNED=/data/skott/src/rattle
BAZEL=/data/skott/toolchain/bin/bazel
REV="$(grep -E '^[[:space:]]*rev[[:space:]]*=' "$GATE/corpus-sync/originals.lock" >/dev/null 2>&1; head -1 "$GATE/corpus-sync/originals.lock" | sed -n 's/.*rev \([0-9a-f]*\).*/\1/p')"
echo "host=$(hostname) user=$(id -un) rev=${REV:-(from lock header)}"

# --- skott-owned copy of the pinned tree (first build measured below) ---
# Copy the whole checkout root (rattle/ symlinks to sibling antt/ and
# x86-model/), excluding .git and rattle/build/* except the rattle binary.
PINNED_ROOT="$(dirname "$PINNED")"
if [ ! -x "$SRC/rattle/build/rattle" ]; then
  echo "--- preparing skott-owned pinned-tree copy (first time)"
  mkdir -p "$SRC/rattle/build"
  rsync -a --exclude='.git/' --exclude='/rattle/build/' --exclude='bazel-*' "$PINNED_ROOT/" "$SRC/" || exit 3
  cp "$PINNED/build/rattle" "$SRC/rattle/build/rattle"
fi
cd "$SRC/rattle" || exit 3

# --- verify originals in the pinned copy against corpus/originals.lock ---
verify_failed=0
while IFS="$(printf '\t')" read -r want path; do
  case "$want" in ''|'#'*) continue;; esac
  rel="${path#rattle/}"  # lock paths are repo-relative; cwd is the rattle/ workspace
  got="$(sha256sum "$rel" 2>/dev/null | cut -d' ' -f1)"
  if [ "$got" != "$want" ]; then echo "ORIGINAL MISMATCH $path"; verify_failed=1; fi
done < "$GATE/corpus-sync/originals.lock"
[ "$verify_failed" = 0 ] || { echo "r38-gate(remote): originals do not match lock; aborting" >&2; exit 3; }
echo "originals verified against lock OK"

# --- token-equal helper (spike equivalence rule, corpus/tools lexer) ---
cat > "$GATE/token-equal.mjs" <<'EOF'
import { readFileSync } from "node:fs";
import { tokensEqual } from "/data/skott-run/skott-gate/corpus-sync/tools/src/lexer.ts";
const [a, b] = process.argv.slice(2);
const r = tokensEqual(readFileSync(a, "utf8"), readFileSync(b, "utf8"));
console.log(r.equal ? "EQUAL" : `DIFF ${r.detail}`);
process.exit(r.equal ? 0 : 1);
EOF

BZ="nice -n 15 taskset -c 0-23 $BAZEL --output_user_root=$GATE/bazel-root"

# copy_fresh: copy a bazel-bin output to a persistent dest, fail closed.
# Bazel leaves outputs read-only (-r-xr-xr-x), so a plain `cp` onto a
# previous run's copy fails EACCES — and an unchecked cp then let the
# leg run/pass on the STALE binary (E09-S02 round 2). install(1)
# unlinks the dest first; the explicit rm -f keeps that guarantee
# obvious. The dest sha256 must equal the source sha256, and is logged.
copy_fresh() { # $1 src $2 dest $3 label
  rm -f "$2" || return 1
  install -m 0755 "$1" "$2" || return 1
  local src_sha dst_sha
  src_sha="$(sha256sum "$1" | cut -d' ' -f1)" || return 1
  dst_sha="$(sha256sum "$2" | cut -d' ' -f1)" || return 1
  [ -n "$src_sha" ] && [ "$src_sha" = "$dst_sha" ] || return 1
  echo "SHA256 $3 $dst_sha"
}

# --- stdnet set (E09-S01/SPK-STDNET): authored probes in docs/gates/m7-stdnet-probes ---
# Builds on r38 (proved target = the `contracts` mechanics: the default
# rattle_binary, plus an `<name>_unproved` proved=False twin for p1-p6/p8),
# copies binaries to $GATE/stdnet-out/ for the r141 sandbox run. p7_axiom_c
# builds proved with axioms=["p7_axiom_c::probe_inc"] and cc_deps on the
# authored C shim, and dumps NAME.verdict + NAME.verdict.axioms.
if [ "$DIR" = stdnet ]; then
  stdnet_count=0; copy_fail=0
  mkdir -p "$GATE/stdnet-out"
  echo "--- system cc probe_inc.c (Path B shim toolchain check)"
  if cc -O2 -c "$GATE/stdnet-sync/p7_axiom_c/probe_inc.c" -o "$GATE/stdnet-out/probe_inc.o" 2>"$GATE/stdnet-out/probe_inc.cc.log" </dev/null; then
    echo "RESULT p7_cc_shim_system_toolchain pass exit=0"
  else
    echo "RESULT p7_cc_shim_system_toolchain fail exit=1 $(head -1 "$GATE/stdnet-out/probe_inc.cc.log" | cut -c1-160)"
  fi
  for src_dir in "$GATE/stdnet-sync"/p*/; do
    name="$(basename "$src_dir")"
    [ -f "$src_dir/main.rt" ] || continue
    stdnet_count=$((stdnet_count+1))
    crate="tests/skott_stdnet/$name"
    rm -rf "$crate"; mkdir -p "$crate/src"
    cp "$src_dir/main.rt" "$crate/src/main.rt"
    [ -d "$src_dir/proofs" ] && cp -r "$src_dir/proofs" "$crate/proofs"
    logp="$WORK/out/stdnet_$name.prove.log"; logu="$WORK/out/stdnet_$name.build.log"
    if [ "$name" = p7_axiom_c ]; then
      cp "$src_dir/probe_inc.c" "$crate/probe_inc.c"
      cat > "$crate/BUILD.bazel" <<EOF
load("@rules_cc//cc:cc_library.bzl", "cc_library")
load("//bazel:rules.bzl", "rattle_binary")

cc_library(name = "probe_inc_c", srcs = ["probe_inc.c"])

rattle_binary(
    name = "p7_axiom_c",
    axioms = ["p7_axiom_c::probe_inc"],
    cc_deps = [":probe_inc_c"],
    deps = ["//library/std"],
)
EOF
    else
      cat > "$crate/BUILD.bazel" <<EOF
load("//bazel:rules.bzl", "rattle_binary")

rattle_binary(name = "$name", deps = ["//library/std"])

rattle_binary(name = "${name}_unproved", proved = False, deps = ["//library/std"])
EOF
    fi
    prv="fail"; bld="-"
    if $BZ build "//$crate:$name" >"$logp" 2>&1 </dev/null; then prv="pass"; else prv="fail"; fi
    if [ "$name" != p7_axiom_c ]; then
      if $BZ build "//$crate:${name}_unproved" >"$logu" 2>&1 </dev/null; then bld="pass"; else bld="fail"; fi
    fi
    bin="$SRC/rattle/bazel-bin/$crate/$name"
    if [ -f "$bin" ]; then
      copy_fresh "$bin" "$GATE/stdnet-out/$name" "stdnet-$name" || copy_fail=1
    else
      rm -f "$GATE/stdnet-out/$name"
    fi
    err=""
    if [ "$prv" = fail ]; then err="$(grep -m1 -E 'ERROR:|error:' "$logp" | sed 's/\t/ /g; s/  */ /g' | cut -c1-200)"; fi
    printf 'RESULT\t%s\tproved=%s\tunproved=%s\t%s\n' "$name" "$prv" "$bld" "$err"
    # NOTE: $bin.verdict is the verified EXECUTABLE (binary); only
    # $bin.verdict.axioms is text, so only that is dumped here.
    if [ -f "$bin.verdict.axioms" ]; then echo "--- $name.verdict.axioms"; cat "$bin.verdict.axioms"; fi
  done
  echo "SUMMARY stdnet done probes=$stdnet_count (binaries in $GATE/stdnet-out)"
  if [ "$stdnet_count" = "0" ]; then echo "RESULT\tstdnet\tFAIL\tzero probes compared (fail closed)"; echo "GATE FAIL"; exit 1; fi
  if [ "$copy_fail" = "1" ]; then echo "RESULT\tstdnet-copy\tFAIL\tcopy of a bazel-bin output failed (fail closed)"; echo "GATE FAIL"; exit 1; fi
  exit 0
fi

# --- incremental set (E05-S01/SPK11): proved incremental rebuild timings ---
# Same crate layout as the samples set. Per rep (file-header note):
# fresh output root + shared disk cache; warm build builds the
# UNPATCHED source only; each timed attempt reverts to the original,
# re-applies edit.patch, inserts a unique nonce into the patched
# line's first string literal, and times the proved rebuild under
# `nice -n 15 taskset -c 0-23` with --execution_log_json_file.
# Wall = bash `time`; CPU-seconds = server pid stat delta (utime+
# stime+cutime+cstime)/CLK_TCK across the timed attempt; load =
# /proc/loadavg before the attempt. Prove-action execution is
# parsed from the execution log per attempt; cache-hit prove
# actions make the attempt INVALID (logged, re-timed with a fresh
# nonce, max 3 attempts). A 'Socket closed' death runs `bazel
# shutdown` on the rep's root and retries once, timed (retry=1;
# failed attempt wall logged as RETRY, never dropped). Exit 0 iff
# exactly 5 samples x 3 reps all pass with executed prove actions
# and the median of the 5 per-sample medians is < 180 s.
if [ "$DIR" = incremental ]; then
  REPS=3; BAR_S=180
  HOSTID="$(hostname)"
  DISK="$GATE/inc-disk-cache"; mkdir -p "$DISK" "$GATE/inc-roots" "$WORK/out"
  median_of() { printf '%s\n' "$@" | sort -n | awk '{a[NR]=$1} END { if (NR==0) print ""; else if (NR%2) printf "%.3f", a[(NR+1)/2]; else printf "%.3f", (a[NR/2]+a[NR/2+1])/2 }'; }
  build_target() { # $1 target $2 log; uses $BZINC/$ROOTREP (the rep's fresh root); retry once after socket death (warm builds)
    if $BZINC "$1" >"$2" 2>&1 </dev/null; then return 0; fi
    if grep -qE 'Socket closed|terminated abruptly' "$2" 2>/dev/null; then
      $BAZEL --output_user_root=$ROOTREP shutdown >/dev/null 2>&1 || true
      $BZINC "$1" >"$2" 2>&1 </dev/null
    else
      return 1
    fi
  }
  # Helpers written once per run (remote): nonce inserter, server-stat cpu reader, execution-log parser.
  cat > "$WORK/out/inc_nonce.py" <<'PYEOF'
import sys
orig_p, patched_p, nonce = sys.argv[1], sys.argv[2], sys.argv[3]
orig = open(orig_p).read().splitlines(keepends=True)
patched = open(patched_p).read().splitlines(keepends=True)
if len(orig) != len(patched):
    sys.exit("line counts differ; patch is not a substitution")
for i, (a, b) in enumerate(zip(orig, patched)):
    if a != b:
        j = b.find('"')
        if j < 0:
            sys.exit("no string literal on patched line")
        k = j + 1
        while k < len(b):
            if b[k] == "\\":
                k += 2
                continue
            if b[k] == '"':
                break
            k += 1
        if k >= len(b):
            sys.exit("unterminated string literal")
        patched[i] = b[:k] + nonce + b[k:]
        open(patched_p, "w").write("".join(patched))
        print(b.strip())
        sys.exit(0)
sys.exit("no differing line (patch did not change the file)")
PYEOF
  cat > "$WORK/out/inc_cputicks.py" <<'PYEOF'
import sys
s = open(f"/proc/{sys.argv[1]}/stat").read()
rest = s.rsplit(")", 1)[1].split()  # rest[0]=field3; utime=14,stime=15,cutime=16,cstime=17
print(int(rest[11]) + int(rest[12]) + int(rest[13]) + int(rest[14]))
PYEOF
  cat > "$WORK/out/inc_execproof.py" <<'PYEOF'
import json, sys
path, frag = sys.argv[1], sys.argv[2]
txt = open(path).read()
dec = json.JSONDecoder()
objs, i = [], 0
while i < len(txt):
    while i < len(txt) and txt[i] not in "[{":
        i += 1
    if i >= len(txt):
        break
    try:
        o, j = dec.raw_decode(txt[i:])
    except Exception:
        sys.exit(1)  # parse failure: never pass on a partial count
    objs.append(o)
    i += j
entries = []
for o in objs:
    if isinstance(o, list):
        entries.extend(x for x in o if isinstance(x, dict))
    elif isinstance(o, dict):
        entries.append(o)
total = executed = cachehit = 0
for e in entries:
    if e.get("mnemonic") not in ("RattleBodies", "RattleTheorem"):
        continue
    args = e.get("commandArgs") or []
    if not any(frag in str(a) for a in args):
        continue
    total += 1
    if e.get("cacheHit") is False:
        executed += 1
    elif e.get("cacheHit") is True:
        cachehit += 1
print(f"{total} {executed} {cachehit}")
PYEOF
  HZ="$(getconf CLK_TCK 2>/dev/null || echo 100)"
  server_cpu_delta() { # $1 pid $2 ticks_before $3 ticks_after -> cpu seconds or NA; sets SCPU
    if [ -z "$1" ] || [ -z "$2" ] || [ -z "$3" ]; then SCPU=NA; return; fi
    SCPU="$(awk -v a="$3" -v b="$2" -v hz="$HZ" 'BEGIN { d=a-b; printf "%.3f", (d < 0 || hz <= 0) ? -1 : d/hz }')"
    [ "$SCPU" = "-1.000" ] && SCPU=NA || true
  }
  timed_build() { # $1 target $2 log $3 timelog; uses $EXELOG; sets TWRC TWALL TCPU TRETRY; retry is timed and flagged
    local target="$1" log="$2" tl="$3" first_wall="" spid="" t0="" t1=""
    TRETRY=0; TCPU=NA
    TIMEFORMAT='%R %U %S'
    spid="$($BAZEL --output_user_root=$ROOTREP info server_pid 2>/dev/null)"
    t0="$(python3 "$WORK/out/inc_cputicks.py" "$spid" 2>/dev/null)"
    { time $BZINC --execution_log_json_file=$EXELOG "$target" >"$log" 2>&1 </dev/null; } 2>"$tl"; TWRC=$?
    read -r TWALL _u _s < "$tl" || true
    t1="$(python3 "$WORK/out/inc_cputicks.py" "$spid" 2>/dev/null)"
    server_cpu_delta "$spid" "$t0" "$t1"; TCPU="$SCPU"
    if [ "$TWRC" != 0 ] && grep -qE 'Socket closed|terminated abruptly' "$log" 2>/dev/null; then
      first_wall="$TWALL"
      $BAZEL --output_user_root=$ROOTREP shutdown >/dev/null 2>&1 || true
      TRETRY=1
      spid="$($BAZEL --output_user_root=$ROOTREP info server_pid 2>/dev/null)"
      t0="$(python3 "$WORK/out/inc_cputicks.py" "$spid" 2>/dev/null)"
      { time $BZINC --execution_log_json_file=$EXELOG "$target" >"$log" 2>&1 </dev/null; } 2>"$tl"; TWRC=$?
      read -r TWALL _u _s < "$tl" || true
      t1="$(python3 "$WORK/out/inc_cputicks.py" "$spid" 2>/dev/null)"
      server_cpu_delta "$spid" "$t0" "$t1"; TCPU="$SCPU"
      printf 'RETRY\tfirst_attempt_wall_s=%s\tafter=bazel-shutdown\n' "$first_wall"
    fi
    [ -n "$TWALL" ] || TWRC=1  # empty wall (unparseable time output) is fail-build, never 0
  }
  fail=0; sample_count=0; timing_rows=0; medians=""; loadmax=0
  for src_dir in "$GATE/samples-sync"/*/; do
    [ -d "$src_dir" ] || continue
    name="$(basename "$src_dir")"
    [ "$name" = probe ] && continue
    [ -f "$src_dir/main.rt" ] || continue
    [ -f "$src_dir/edit.patch" ] || { printf 'RESULT\t%s\tfail\tedit.patch missing\n' "$name"; fail=1; continue; }
    sample_count=$((sample_count+1))
    crate="tests/skott_samples/$name"
    rm -rf "$crate"; mkdir -p "$crate/src"
    cp "$src_dir/main.rt" "$crate/src/main.rt"
    [ -d "$src_dir/specs" ] && cp -r "$src_dir/specs" "$crate/specs"
    [ -d "$src_dir/proofs" ] && cp -r "$src_dir/proofs" "$crate/proofs"
    cat > "$crate/BUILD.bazel" <<EOF
load("//bazel:rules.bzl", "rattle_binary")

rattle_binary(name = "$name", deps = ["//library/std"])

rattle_binary(name = "${name}_unproved", proved = False, deps = ["//library/std"])
EOF
    walls=""
    for rep in 1 2 3; do
      # Per-rep fresh output root + shared disk cache: the timed
      # patched build below is the first build of the edited content
      # in this root (a genuine re-prove), with toolchain/deps warm
      # via the disk cache. Never share one root across reps: the
      # identical re-applied edit would hit the action cache.
      ROOTREP="$GATE/inc-roots/${name}-${rep}-$$"; mkdir -p "$ROOTREP"  # pid-unique: never reused, never rm'd (bazel outputs are read-only; roots are retained for postmortem)
      BZINC="nice -n 15 taskset -c 0-23 $BAZEL --output_user_root=$ROOTREP build --disk_cache=$DISK"
      cp "$src_dir/main.rt" "$crate/src/main.rt"
      # Warm this rep's root: untimed unpatched proved build.
      if ! build_target "//$crate:$name" "$WORK/out/inc_${name}.rep${rep}.warm.log"; then
        err="$(grep -m1 -E 'ERROR:|error:' "$WORK/out/inc_${name}.rep${rep}.warm.log" | sed 's/\t/ /g; s/  */ /g' | cut -c1-160)"
        printf 'TIMING\tname=%s\trep=%s\tatt=0\thost=%s\twall_s=\tcpu_s=\tcpu_method=server-stat\tload1m=\tload5m=\tload15m=\tretry=0\tcache=fresh-root+diskcache\tedit=none\tprove_actions=\tprove_executed=\tprove_cache_hit=\tresult=fail-warm %s\n' "$name" "$rep" "$HOSTID" "$err"
        timing_rows=$((timing_rows+1)); fail=1
        $BAZEL --output_user_root=$ROOTREP shutdown >/dev/null 2>&1 || true
        continue
      fi
      # Timed attempts: each starts from the original, applies
      # edit.patch, and inserts a unique nonce into the patched
      # line's first string literal (new input hash every attempt).
      # An attempt counts only if the build passes, the server-stat
      # CPU delta was captured, and the execution log proves every
      # RattleBodies/RattleTheorem action for this crate EXECUTED
      # (cacheHit=false). Invalid attempts are logged (never
      # dropped) and re-timed with a fresh nonce, max 3 attempts.
      for att in 1 2 3; do
        cp "$src_dir/main.rt" "$crate/src/main.rt"
        if ! patch -p1 -d "$crate" < "$src_dir/edit.patch" >"$WORK/out/inc_${name}.patch.log" 2>&1; then
          printf 'TIMING\tname=%s\trep=%s\tatt=%s\thost=%s\twall_s=\tcpu_s=\tcpu_method=server-stat\tload1m=\tload5m=\tload15m=\tretry=0\tcache=fresh-root+diskcache\tedit=edit-patch+string-nonce\tprove_actions=\tprove_executed=\tprove_cache_hit=\tresult=fail-patch\n' "$name" "$rep" "$att" "$HOSTID"
          timing_rows=$((timing_rows+1)); fail=1; break
        fi
        nonce="~~spk11-${name}-r${rep}a${att}-$$"
        if ! python3 "$WORK/out/inc_nonce.py" "$src_dir/main.rt" "$crate/src/main.rt" "$nonce" >"$WORK/out/inc_${name}.rep${rep}.a${att}.nonce.log" 2>&1; then
          nerr="$(head -1 "$WORK/out/inc_${name}.rep${rep}.a${att}.nonce.log" | cut -c1-120)"
          printf 'TIMING\tname=%s\trep=%s\tatt=%s\thost=%s\twall_s=\tcpu_s=\tcpu_method=server-stat\tload1m=\tload5m=\tload15m=\tretry=0\tcache=fresh-root+diskcache\tedit=edit-patch+string-nonce\tprove_actions=\tprove_executed=\tprove_cache_hit=\tresult=fail-nonce %s\n' "$name" "$rep" "$att" "$HOSTID" "$nerr"
          timing_rows=$((timing_rows+1)); fail=1; break
        fi
        read -r l1 l5 l15 _rest < /proc/loadavg
        loadmax="$(awk -v a="$loadmax" -v b="$l1" 'BEGIN { print (b > a) ? b : a }')"
        EXELOG="$WORK/out/inc_${name}.rep${rep}.a${att}.exec.json"
        timed_build "//$crate:$name" "$WORK/out/inc_${name}.rep${rep}.a${att}.log" "$WORK/out/inc_${name}.rep${rep}.a${att}.time"
        pactions=""; pexe=""; pch=""
        read -r pactions pexe pch < <(python3 "$WORK/out/inc_execproof.py" "$EXELOG" "tests/skott_samples/${name}/" 2>/dev/null) || true
        reason=""
        [ "$TWRC" = 0 ] || reason=fail-build
        if [ -z "$reason" ] && [ "$TCPU" = NA ]; then reason=fail-cpu; fi
        if [ -z "$reason" ]; then
          if [ -z "${pactions:-}" ] || [ "$pactions" = 0 ] || [ "$pexe" != "$pactions" ]; then
            if [ "${pch:-0}" != 0 ]; then reason=fail-cachehit; elif [ -n "${pactions:-}" ] && [ "$pactions" != 0 ]; then reason=fail-unproven; else reason=fail-unproven; fi
          fi
        fi
        if [ -z "$reason" ]; then
          printf 'TIMING\tname=%s\trep=%s\tatt=%s\thost=%s\twall_s=%s\tcpu_s=%s\tcpu_method=server-stat\tload1m=%s\tload5m=%s\tload15m=%s\tretry=%s\tcache=fresh-root+diskcache\tedit=edit-patch+string-nonce\tprove_actions=%s\tprove_executed=%s\tprove_cache_hit=%s\tnonce=%s\tresult=pass\n' "$name" "$rep" "$att" "$HOSTID" "$TWALL" "$TCPU" "$l1" "$l5" "$l15" "$TRETRY" "$pactions" "$pexe" "$pch" "$nonce"
          timing_rows=$((timing_rows+1)); walls="$walls $TWALL"; break
        fi
        printf 'INVALID\tname=%s\trep=%s\tatt=%s\twall_s=%s\tcpu_s=%s\tprove_actions=%s\tprove_executed=%s\tprove_cache_hit=%s\treason=%s\tnonce=%s\n' "$name" "$rep" "$att" "$TWALL" "$TCPU" "${pactions:-}" "${pexe:-}" "${pch:-}" "$reason" "$nonce"
        if [ "$att" = 3 ]; then
          printf 'TIMING\tname=%s\trep=%s\tatt=%s\thost=%s\twall_s=%s\tcpu_s=%s\tcpu_method=server-stat\tload1m=%s\tload5m=%s\tload15m=%s\tretry=%s\tcache=fresh-root+diskcache\tedit=edit-patch+string-nonce\tprove_actions=%s\tprove_executed=%s\tprove_cache_hit=%s\tnonce=%s\tresult=%s\n' "$name" "$rep" "$att" "$HOSTID" "$TWALL" "$TCPU" "$l1" "$l5" "$l15" "$TRETRY" "${pactions:-}" "${pexe:-}" "${pch:-}" "$nonce" "$reason"
          timing_rows=$((timing_rows+1)); fail=1
        fi
      done
      $BAZEL --output_user_root=$ROOTREP shutdown >/dev/null 2>&1 || true
    done
    med="$(median_of $walls)"
    printf 'MEDIAN\tname=%s\twall_s=%s\treps=%s\n' "$name" "$med" "$REPS"
    [ -n "$med" ] && medians="$medians $med"
  done
  overall="$(median_of $medians)"
  printf 'VERDICT\tsamples=%s\ttiming_rows=%s\tmedian_wall_s=%s\tbar_s=%s\tload1m_max=%s\tcpu_method=server-stat\n' "$sample_count" "$timing_rows" "$overall" "$BAR_S" "$loadmax"
  under="$(awk -v m="${overall:-999999}" -v b="$BAR_S" 'BEGIN { print (m < b) ? 1 : 0 }')"
  if [ "$sample_count" = 5 ] && [ "$timing_rows" = 15 ] && [ "$fail" = 0 ] && [ "$under" = 1 ]; then
    echo "SUMMARY incremental median_wall_s=$overall under_bar_s=$BAR_S"; echo "GATE PASS"; exit 0
  fi
  echo "SUMMARY incremental FAIL samples=$sample_count timing_rows=$timing_rows median_wall_s=${overall:-none} bar_s=$BAR_S fail=$fail"; echo "GATE FAIL"; exit 1
fi

# --- samples set (E05-S10): I/O probes + 5 sample CLIs under bench-samples ---
# Per crate: place under tests/skott_samples/<name>, build unproved
# (proved=False twin) then proved; for samples also apply the
# one-line edit.patch and re-prove, then smoke-run the ORIGINAL
# binary. Probes smoke the primitive itself (args / stdin lines /
# file read). Exit 0 iff every row passes.
if [ "$DIR" = samples ]; then
  mkdir -p "$GATE/samples-out" "$WORK/out"
  printf 'hello\n' > "$GATE/samples-out/probe-input.txt"
  build_target() { # $1 target $2 log; retry once after bazel-server socket death
    if $BZ build "$1" >"$2" 2>&1 </dev/null; then return 0; fi
    if grep -qE 'Socket closed|terminated abruptly' "$2" 2>/dev/null; then
      $BAZEL --output_user_root=$GATE/bazel-root shutdown >/dev/null 2>&1 || true
      $BZ build "$1" >"$2" 2>&1 </dev/null
    else
      return 1
    fi
  }
  sample_build() { # $1 src_dir $2 crate-name $3 log-prefix; sets PRV BLD BIN ERR
    local src_dir="$1" name="$2" lp="$3" crate="tests/skott_samples/$2"
    rm -rf "$crate"; mkdir -p "$crate/src"
    cp "$src_dir/main.rt" "$crate/src/main.rt"
    [ -d "$src_dir/specs" ] && cp -r "$src_dir/specs" "$crate/specs"
    [ -d "$src_dir/proofs" ] && cp -r "$src_dir/proofs" "$crate/proofs"
    cat > "$crate/BUILD.bazel" <<EOF
load("//bazel:rules.bzl", "rattle_binary")

rattle_binary(name = "$name", deps = ["//library/std"])

rattle_binary(name = "${name}_unproved", proved = False, deps = ["//library/std"])
EOF
    PRV=fail; BLD=fail; ERR=""
    BIN="$SRC/rattle/bazel-bin/$crate/$name"
    if build_target "//$crate:${name}_unproved" "$WORK/out/${lp}.build.log"; then BLD=pass; else
      ERR="$(grep -m1 -E 'ERROR:|error:' "$WORK/out/${lp}.build.log" | sed 's/\t/ /g; s/  */ /g' | cut -c1-160)"
      return 0
    fi
    if build_target "//$crate:$name" "$WORK/out/${lp}.prove.log"; then PRV=pass; else
      ERR="$(grep -m1 -E 'ERROR:|error:' "$WORK/out/${lp}.prove.log" | sed 's/\t/ /g; s/  */ /g' | cut -c1-160)"
    fi
  }
  fail=0; probe_count=0; sample_count=0
  echo "--- samples: I/O probes (bench-samples/probe/)"
  for src_dir in "$GATE/samples-sync/probe"/*/; do
    [ -d "$src_dir" ] || continue
    probe_count=$((probe_count+1))
    pname="$(basename "$src_dir")"; name="probe_$pname"
    sample_build "$src_dir" "$name" "$name"
    runst=fail; detail=""
    if [ "$PRV" = pass ] && [ -x "$BIN" ]; then
      case "$pname" in
        args) out="$($BIN hello "two words" "" 2>&1)"; [ "$out" = "args=3 bytes=14" ] && runst=pass; detail="out=$out" ;;
        stdin) out="$(printf 'a\nb\nc\n' | $BIN 2>&1)"; [ "$out" = "stdin_lines=3" ] && runst=pass; detail="out=$out" ;;
        file) out="$($BIN $GATE/samples-out/probe-input.txt 2>&1)"; [ "$out" = "file_bytes=6" ] && runst=pass; detail="out=$out" ;;
      esac
    fi
    printf 'RESULT\tprobe-%s\tproved=%s\tunproved=%s\trun=%s\t%s %s\n' "$pname" "$PRV" "$BLD" "$runst" "$detail" "$ERR"
    echo "PRIMITIVE $pname $([ "$runst" = pass ] && echo PASS || echo FAIL)"
    [ "$PRV" = pass ] && [ "$BLD" = pass ] && [ "$runst" = pass ] || fail=1
  done
  echo "--- samples: 5 sample CLIs (bench-samples/)"
  for src_dir in "$GATE/samples-sync"/*/; do
    [ -d "$src_dir" ] || continue
    name="$(basename "$src_dir")"
    [ "$name" = probe ] && continue
    [ -f "$src_dir/main.rt" ] || continue
    sample_count=$((sample_count+1))
    sample_build "$src_dir" "$name" "$name"
    crate="tests/skott_samples/$name"
    pat=fail; paterr=""
    if [ "$PRV" = pass ] && [ -f "$src_dir/edit.patch" ] && command -v patch >/dev/null; then
      if patch -p1 -d "$crate" < "$src_dir/edit.patch" >"$WORK/out/$name.patch.log" 2>&1 \
        && build_target "//$crate:$name" "$WORK/out/$name.patched-prove.log"; then
        pat=pass
      else
        paterr="$(grep -m1 -E 'ERROR:|error:|FAILED|patch' "$WORK/out/$name.patch.log" "$WORK/out/$name.patched-prove.log" 2>/dev/null | sed 's/\t/ /g; s/  */ /g' | cut -c1-160)"
      fi
    else
      paterr="edit.patch missing or patch(1) unavailable"
    fi
    # Rebuild the original (the patched build overwrote the binary) for the smoke run.
    smokest=fail; sout=""
    if [ "$pat" = pass ]; then
      cp "$src_dir/main.rt" "$crate/src/main.rt"
      build_target "//$crate:$name" "$WORK/out/$name.reprove.log" >/dev/null 2>&1 || true
    fi
    if [ -x "$BIN" ]; then
      case "$name" in
        wordcount) sout="$(printf 'hello world\nfoo' | $BIN 2>&1)"; [ "$sout" = "bytes=15 lines=2 words=3 longest=5" ] && smokest=pass ;;
        csvsum) sout="$(printf 'n,s\na,10\nb,xx\nc,5\n' | $BIN 1 2>&1)"; [ "$sout" = "sum=15 rows=2 skipped=1" ] && smokest=pass ;;
        logfilter) sout="$(printf 'INFO a\nWARN b\nINFO c\n' | $BIN INFO 2>/dev/null)"; [ "$sout" = "$(printf 'INFO a\nINFO c')" ] && smokest=pass ;;
        dedup) sout="$(printf 'aabbbcc' | $BIN 2>/dev/null)"; [ "$sout" = "abc" ] && smokest=pass ;;
        argsum) sout="$($BIN 10 20 x 2>&1)"; [ "$sout" = "sum=30 valid=2 invalid=1" ] && smokest=pass ;;
      esac
    fi
    printf 'RESULT\t%s\tproved=%s\tunproved=%s\tpatched=%s\tsmoke=%s\t%s %s\n' "$name" "$PRV" "$BLD" "$pat" "$smokest" "$paterr" "$ERR"
    [ "$PRV" = pass ] && [ "$BLD" = pass ] && [ "$pat" = pass ] && [ "$smokest" = pass ] || fail=1
  done
  # Fail closed on an empty/partial input set (round-2
  # TC#BE-FAILOPEN-1): GATE PASS requires exactly 3 probes + 5
  # samples compared, never a pass over zero crates.
  printf 'RESULT\tsamples-count\tprobes=%s\tsamples=%s\n' "$probe_count" "$sample_count"
  if [ "$probe_count" != "3" ] || [ "$sample_count" != "5" ]; then
    echo "SUMMARY samples FAIL probes=$probe_count samples=$sample_count (want exactly 3 probes + 5 samples)"; echo "GATE FAIL"; exit 1
  fi
  if [ "$fail" = 0 ]; then echo "SUMMARY samples all-pass"; echo "GATE PASS"; exit 0; else echo "SUMMARY samples FAIL"; echo "GATE FAIL"; exit 1; fi
fi

# --- json set (E07-S02): proved rt-libs/json core + boundary crates ---
# The literal proved check is `skott check --mode proved` on
# core/src/skott_json_core.rt (E02-S08; recorded in M5-json-core.md).
# This set additionally builds the multi-crate Bazel graph the CLI
# cannot (exports/harness/caller import skott_json_core by crate
# name): prove core (proved rattle_library, proofs/ aux at crate
# root); build harness + caller (unproved binaries); run caller;
# run Python conformance/hand/property/docs checks against the
# harness on this host; build the exports .so via
# scripts/build-so.sh shape (sandboxed). Exit 0 iff all pass.
if [ "$DIR" = json ]; then
  JSYNC="$GATE/json-sync"
  JBASE="tests/skott_json"
  mkdir -p "$WORK/out" "$GATE/json-out"
  fail=0
  for sub in core exports harness caller; do
    rm -rf "$SRC/rattle/$JBASE/$sub"
    mkdir -p "$SRC/rattle/$JBASE/$sub"
    cp -r "$JSYNC/$sub/src" "$SRC/rattle/$JBASE/$sub/src"
    cp "$JSYNC/$sub/BUILD.bazel" "$SRC/rattle/$JBASE/$sub/BUILD.bazel"
    # proofs/ aux lives beside the source (src/proofs/, the layout
    # `skott check` discovery reads); Bazel reads crate-root proofs/.
    if [ -d "$JSYNC/$sub/src/proofs" ]; then
      cp -r "$JSYNC/$sub/src/proofs" "$SRC/rattle/$JBASE/$sub/proofs"
      rm -rf "$SRC/rattle/$JBASE/$sub/src/proofs"
    fi
    [ -d "$JSYNC/$sub/proofs" ] && cp -r "$JSYNC/$sub/proofs" "$SRC/rattle/$JBASE/$sub/proofs"
  done
  echo "--- json: prove core"
  if $BZ build "//$JBASE/core:skott_json_core" >"$WORK/out/json_core.prove.log" 2>&1 </dev/null; then
    echo "RESULT\tjson-core-proved\tpass"
  else
    echo "RESULT\tjson-core-proved\tfail"
    grep -m3 -E 'error:' "$WORK/out/json_core.prove.log" | sed 's/^/PROVE_ERR /' | cut -c1-220
    fail=1
  fi
  echo "--- json: build harness + caller (unproved binaries)"
  if $BZ build "//$JBASE/harness:json_harness" "//$JBASE/caller:json_caller" >"$WORK/out/json_bins.log" 2>&1 </dev/null </dev/null; then
    echo "RESULT\tjson-bins-build\tpass"
  else
    echo "RESULT\tjson-bins-build\tfail"
    grep -m3 -E 'error:|ERROR:' "$WORK/out/json_bins.log" | sed 's/^/BIN_ERR /' | cut -c1-220
    fail=1
  fi
  HARNESS_BIN="$SRC/rattle/bazel-bin/$JBASE/harness/json_harness"
  CALLER_BIN="$SRC/rattle/bazel-bin/$JBASE/caller/json_caller"
  if [ -x "$CALLER_BIN" ] && "$CALLER_BIN"; then
    echo "RESULT\tjson-caller\tpass"
  else
    echo "RESULT\tjson-caller\tfail rc=$?"
    fail=1
  fi
  if [ -x "$HARNESS_BIN" ]; then
    if ! copy_fresh "$HARNESS_BIN" "$GATE/json-out/json_harness" json_harness; then
      echo "RESULT\tjson-harness-copy\tfail (cannot stage fresh harness binary)"
      fail=1
    fi
    echo "--- json: vendored suite sha256"
    bash "$JSYNC/test/vendor-suite.sh" --verify || fail=1
    echo "--- json: conformance + hand cases"
    python3 "$JSYNC/test/harness.py" --bin "$HARNESS_BIN" --root "$JSYNC" || fail=1
    echo "--- json: 1000-document property test (seed committed in test/property.py)"
    python3 "$JSYNC/test/property.py" --bin "$HARNESS_BIN" || fail=1
    echo "--- json: README error-table + wording diff"
    python3 "$JSYNC/test/check-docs.py" || fail=1
  else
    echo "RESULT\tjson-harness-run\tfail (binary missing)"
    fail=1
  fi
  echo "--- json: sandboxed .so build via build-so.sh shape"
  PD=""
  for cand in ~skott/skott-install/packages/policy-sandbox/dist/index.js /data/skott-run/skott-cli/packages/policy-sandbox/dist/index.js; do
    [ -f "$cand" ] && { PD="$cand"; break; }
  done
  if [ -n "$PD" ] && SKOTT_SO_POLICY_DIST="$PD" SKOTT_SO_BASE="$JBASE" \
      SKOTT_SO_CORE_DIR="$JSYNC/core" SKOTT_SO_EXPORTS_DIR="$JSYNC/exports" \
      SKOTT_SO_CORE_TARGET="skott_json_core" SKOTT_SO_JOIN_TARGET="json_shared" \
      SKOTT_SO_OUT="$GATE/json-out/libskott_json.so" \
      SKOTT_COMPILER_TREE="$SRC/rattle" SKOTT_OUTPUT_USER_ROOT="$GATE/bazel-root" \
      bash "$JSYNC/build-so.sh" "$GATE/json-out/libskott_json.so" >"$WORK/out/json_so.log" 2>&1; then
    echo "RESULT\tjson-so-build\tpass"
  else
    echo "RESULT\tjson-so-build\tfail"
    tail -5 "$WORK/out/json_so.log" | sed 's/^/SO_ERR /' | cut -c1-220
    fail=1
  fi
  echo "--- json: dlopen smoke on r38 kernel 5.15 (informational, non-gating)"
  if [ -f "$GATE/json-out/libskott_json.so" ] && cc -O2 -o "$GATE/json-out/dlopen_test" "$JSYNC/test/dlopen_test.c" -ldl 2>"$WORK/out/json_dlopen_cc.log" \
      && "$GATE/json-out/dlopen_test" "$GATE/json-out/libskott_json.so"; then
    echo "RESULT\tjson-so-dlopen-r38\tpass (informational)"
  else
    echo "RESULT\tjson-so-dlopen-r38\tfail (informational, non-gating; gating run is on r141)"
  fi
  if [ "$fail" = 0 ]; then echo "GATE PASS"; exit 0; else echo "GATE FAIL"; exit 1; fi
fi

# --- http set (E09-S02): proved rt-libs/http core + harness ---
# Stages the JSON core crate (tests/skott_json/core) and the HTTP
# core + harness crates (tests/skott_http/<sub>) from the synced
# trees; proves the HTTP core (the JSON core proves as its
# dependency); builds the harness; runs the python table /
# JSON-gate / golden driver and the docs check against it.
# Exit 0 iff all pass.
if [ "$DIR" = http ]; then
  HSYNC="$GATE/http-sync"
  mkdir -p "$WORK/out" "$GATE/http-out"
  fail=0
  build_retry() { # $1 target $2 log; retry once after bazel-server socket death
    if $BZ build "$1" >"$2" 2>&1 </dev/null; then return 0; fi
    if grep -qE 'Socket closed|terminated abruptly' "$2" 2>/dev/null; then
      $BAZEL --output_user_root=$GATE/bazel-root shutdown >/dev/null 2>&1 || true
      $BZ build "$1" >"$2" 2>&1 </dev/null
    else
      return 1
    fi
  }
  stage_crate() { # $1 sync subdir (src/ + BUILD.bazel) $2 target dir
    rm -rf "$SRC/rattle/$2"; mkdir -p "$SRC/rattle/$2"
    cp -r "$1/src" "$SRC/rattle/$2/src"
    cp "$1/BUILD.bazel" "$SRC/rattle/$2/BUILD.bazel"
    if [ -d "$SRC/rattle/$2/src/proofs" ]; then
      cp -r "$SRC/rattle/$2/src/proofs" "$SRC/rattle/$2/proofs"
      rm -rf "$SRC/rattle/$2/src/proofs"
    fi
  }
  stage_crate "$HSYNC/json-core" "tests/skott_json/core"
  stage_crate "$HSYNC/http/core" "tests/skott_http/core"
  stage_crate "$HSYNC/http/harness" "tests/skott_http/harness"
  echo "--- http: prove http core (json core proves as dependency)"
  if build_retry "//tests/skott_http/core:skott_http_core" "$WORK/out/http_core.prove.log"; then
    echo "RESULT\thttp-core-proved\tpass"
  else
    echo "RESULT\thttp-core-proved\tfail"
    grep -m3 -E 'error:' "$WORK/out/http_core.prove.log" | sed 's/^/PROVE_ERR /' | cut -c1-220
    fail=1
  fi
  echo "--- http: build harness"
  if build_retry "//tests/skott_http/harness:http_harness" "$WORK/out/http_harness.log"; then
    echo "RESULT\thttp-harness-build\tpass"
  else
    echo "RESULT\thttp-harness-build\tfail"
    grep -m3 -E 'error:|ERROR:' "$WORK/out/http_harness.log" | sed 's/^/BIN_ERR /' | cut -c1-220
    fail=1
  fi
  HARNESS_BIN="$SRC/rattle/bazel-bin/tests/skott_http/harness/http_harness"
  if [ -x "$HARNESS_BIN" ]; then
    if ! copy_fresh "$HARNESS_BIN" "$GATE/http-out/http_harness" http_harness; then
      echo "RESULT\thttp-harness-copy\tfail (cannot stage fresh harness binary)"
      fail=1
    else
      echo "--- http: table / JSON-gate / golden driver"
      python3 "$HSYNC/http/test/http_test.py" --bin "$HARNESS_BIN" --root "$HSYNC/http" || fail=1
      echo "--- http: docs + proof-mirror check"
      python3 "$HSYNC/http/test/check-docs.py" || fail=1
    fi
  else
    echo "RESULT\thttp-harness-run\tfail (binary missing)"
    fail=1
  fi
  if [ "$fail" = 0 ]; then echo "GATE PASS"; exit 0; else echo "GATE FAIL"; exit 1; fi
fi

# --- contracts set (E02-S01): hand-written .rt crates under corpus/contracts ---
if [ "$DIR" = contracts ]; then
  pass=0; accepted=0; total=0
  for src_dir in "$GATE/corpus-sync/contracts"/*/; do
    name="$(basename "$src_dir")"
    [ -n "$ONLY" ] && [ "$name" != "$ONLY" ] && continue
    [ -f "$src_dir/main.rt" ] || continue
    total=$((total+1))
    step=""; err=""; tok="n/a"; bld="-"; prv="-"; transpiled=0
    crate="tests/skott_contracts/$name"
    rm -rf "$crate"; mkdir -p "$crate/src"
    cp "$src_dir/main.rt" "$crate/src/main.rt"
    [ -d "$src_dir/specs" ] && cp -r "$src_dir/specs" "$crate/specs"
    [ -d "$src_dir/proofs" ] && cp -r "$src_dir/proofs" "$crate/proofs"
    cat > "$crate/BUILD.bazel" <<EOF
load("//bazel:rules.bzl", "rattle_binary")

rattle_binary(
    name = "$name",
    deps = ["//library/std"],
)

rattle_binary(
    name = "${name}_unproved",
    proved = False,
    deps = ["//library/std"],
)
EOF
    # E02-S06 AC1: the crate builds the PACKAGE transpiler's output for the
    # .skott twin (unproved then proved on that output); token-equality
    # against the hand-written .rt stays informational in the tok column.
    # A twin that fails to transpile fails the headline at the transpile
    # step (the hand .rt still builds below, for diagnosis only).
    if [ -f "$src_dir/main.skott" ]; then
      if node "$GATE/corpus-sync/pkg-transpiler-src/cli.ts" "$src_dir/main.skott" -o "$WORK/out/$name.rt" --map "$WORK/out/$name.map.json" 2>"$WORK/out/$name.log"; then
        transpiled=1
        cp "$WORK/out/$name.rt" "$crate/src/main.rt"
        if node "$GATE/token-equal.mjs" "$WORK/out/$name.rt" "$src_dir/main.rt" >"$WORK/out/$name.tok" 2>/dev/null; then
          tok="equal"
        else
          tok="diff: $(head -1 "$WORK/out/$name.tok" | cut -c1-120)"
        fi
      else
        tok="transpile-fail"; step="transpile"
        err="$(grep -m1 . "$WORK/out/$name.log" | sed 's/\t/ /g; s/  */ /g' | cut -c1-160)"
      fi
    else
      transpiled=1
    fi
    blog="$WORK/out/$name.build.log"; plog="$WORK/out/$name.prove.log"
    if $BZ build "//$crate:${name}_unproved" >"$blog" 2>&1; then
      bld="pass"
      if $BZ build "//$crate:$name" >"$plog" 2>&1; then
        prv="pass"
      else
        prv="fail"
        # First failing step wins: a transpile failure stays the reported
        # step even though the hand .rt was still built for diagnosis
        # (round-2 live evidence, docs/gates/M1-spk3b.md E02-S06).
        if [ -z "$step" ]; then
          step="prove"
          err="$(grep -m1 -E 'ERROR:|error:' "$plog" | sed 's/\t/ /g; s/  */ /g' | cut -c1-160)"
        fi
      fi
    else
      bld="fail"
      if [ -z "$step" ]; then
        step="build"
        err="$(grep -m1 -E 'ERROR:|error:' "$blog" | sed 's/\t/ /g; s/  */ /g' | cut -c1-160)"
      fi
    fi
    if [ "$transpiled" = 1 ] && [ "$bld" = pass ] && [ "$prv" = pass ]; then accepted=$((accepted+1)); fi
    if [ -z "$step" ] && [ "$transpiled" = 1 ] && [ "$bld" = pass ] && [ "$prv" = pass ]; then
      pass=$((pass+1)); status="PASS"
    else
      status="FAIL"; [ -z "$step" ] && step="build"
    fi
    printf 'RESULT\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$name" "$status" "$step" "$tok" "$bld" "$prv" "$err"
  done
  echo "SUMMARY pass=$pass rattle_accepted=$accepted total=$total bar=$BAR"
  if [ "$pass" -ge "$BAR" ]; then echo "GATE PASS"; exit 0; else echo "GATE FAIL"; exit 1; fi
fi
first_build_done=0
pass=0; accepted=0; total=0
for skott in "$GATE/corpus-sync/programs/$DIR"/*.skott; do
  name="$(basename "$skott" .skott)"
  [ -n "$ONLY" ] && [ "$name" != "$ONLY" ] && continue
  total=$((total+1))
  step=""; err=""; tok="n/a"; bld="-"; prv="-"
  out="$WORK/out/$name.rt"; log="$WORK/out/$name.log"; : > "$log"

  if ! node "$GATE/corpus-sync/tools/src/cli.ts" "$skott" -o "$out" --map "$WORK/out/$name.map.json" 2>>"$log"; then
    step="transpile"; err="$(grep -m1 . "$log" | sed 's/\t/ /g; s/  */ /g' | cut -c1-160)"
  else
    if node "$GATE/token-equal.mjs" "$out" "tests/first_programs/$name/src/main.rt" >"$WORK/out/$name.tok" 2>>"$log"; then
      tok="equal"
    else
      tok="diff: $(head -1 "$WORK/out/$name.tok" | cut -c1-120)"
    fi
    rm -rf "tests/skott_s3/$name"; mkdir -p "tests/skott_s3/$name/src"
    cp "tests/first_programs/$name/BUILD.bazel" "tests/first_programs/$name/expected.txt" "tests/skott_s3/$name/"
    cp "$out" "tests/skott_s3/$name/src/main.rt"
    cat >> "tests/skott_s3/$name/BUILD.bazel" <<EOF

load("//bazel:rules.bzl", "rattle_binary")

rattle_binary(
    name = "${name}_unproved",
    proved = False,
    deps = ["//library/std"],
)
EOF
    blog="$WORK/out/$name.build.log"; plog="$WORK/out/$name.prove.log"
    t0=$(date +%s)
    if $BZ build "//tests/skott_s3/$name:${name}_unproved" >"$blog" 2>&1; then
      bld="pass"
      if [ "$first_build_done" = 0 ]; then echo "FIRST_BUILD_SECONDS=$(( $(date +%s) - t0 + 0 )) (cold output_user_root, first program build step)"; first_build_done=1; fi
      if $BZ build "//tests/skott_s3/$name:$name" >"$plog" 2>&1; then
        prv="pass"
      else
        prv="fail"; step="prove"
        err="$(grep -m1 -E 'ERROR:|error:' "$plog" | sed 's/\t/ /g; s/  */ /g' | cut -c1-160)"
      fi
    else
      bld="fail"; step="build"
      if [ "$first_build_done" = 0 ]; then echo "FIRST_BUILD_SECONDS=$(( $(date +%s) - t0 + 0 )) (cold output_user_root, first program build step)"; first_build_done=1; fi
      err="$(grep -m1 -E 'ERROR:|error:' "$blog" | sed 's/\t/ /g; s/  */ /g' | cut -c1-160)"
    fi
  fi
  # Secondary: accepted by Rattle (transpile+build+prove), token-equal ignored.
  if [ "$step" != "transpile" ] && [ "$bld" = "pass" ] && [ "$prv" = "pass" ]; then
    accepted=$((accepted+1))
  fi
  # First failing step wins (transpile > token-equal > build > prove).
  if [ "$step" != "transpile" ] && [ "$tok" != "equal" ]; then
    step="token-equal"
  fi
  # Headline pass = all four steps.
  if [ -z "$step" ] && [ "$tok" = "equal" ] && [ "$bld" = "pass" ] && [ "$prv" = "pass" ]; then
    pass=$((pass+1)); status="PASS"
  else
    status="FAIL"; [ -z "$step" ] && step="build"
  fi
  printf 'RESULT\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$name" "$status" "$step" "$tok" "$bld" "$prv" "$err"
done
echo "SUMMARY pass=$pass rattle_accepted=$accepted total=$total bar=$BAR"
if [ "$pass" -ge "$BAR" ]; then echo "GATE PASS"; exit 0; else echo "GATE FAIL"; exit 1; fi
REMOTE
rc=$?
echo "=== r38 gate $SET done rc=$rc ==="
exit $rc
