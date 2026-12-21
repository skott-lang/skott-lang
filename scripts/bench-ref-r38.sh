#!/bin/bash
# E05-S02 AC4 reference-solution gate on r38 (build host): builds
# every bench task's reference solution proved (rt arm from
# reference/rt, skott arm by transpiling reference/skott/main.skott
# with the package transpiler and reusing the rt specs/proofs),
# then runs the hidden tests against each proved binary.
#
# Evidence tool, not a CI gate: run manually, e.g.
#   bash scripts/bench-ref-r38.sh            (all tasks, both arms)
#   bash scripts/bench-ref-r38.sh tempband   (one task)
# Long builds run detached on r38 with a done-marker:
#   ssh skott@192.168.1.40 'setsid bash /data/skott-run/e05s02/bench-ref.sh > /data/skott-run/e05s02/bench-ref.out 2>&1 &'
# r38 rules (E05-S02 brief): user skott (never root), nice/taskset,
# PRIVATE bazel output root (the shared skott-gate root is clobbered
# by concurrent checks), seeded once from the skott-gate cache
# because r38 has no internet. The CLI on r38 is the main build;
# scripts/install-remote.sh is never run.
#
# Prints one RESULT line per (task, arm) and a SUMMARY line;
# exit 0 iff every compared (task, arm) builds proved and passes
# all hidden cases. SKOTT_GATE_ONLY-style partial runs still
# require >=1 RESULT row (fail closed over zero comparisons).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${SKOTT_R38_HOST:-192.168.1.40}"
SSH="ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR skott@$HOST"
TASKS="${*:-tempband fee digitline clampval hexsum}"
case "$TASKS" in
  *\"*|\'*) echo "usage: bench-ref-r38.sh [task ...]" >&2; exit 2 ;;
esac

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/stage"
for task in $TASKS; do
  [ -d "$ROOT/bench-tasks/$task/reference/rt" ] || { echo "no such task: $task" >&2; exit 2; }
  # rt arm stage: reference/rt as-is.
  mkdir -p "$TMP/stage/$task-rt"
  cp -r "$ROOT/bench-tasks/$task/reference/rt/." "$TMP/stage/$task-rt/"
  # skott arm stage: transpiled main.rt + the rt arm's specs/proofs.
  mkdir -p "$TMP/stage/$task-skott/src"
  node "$ROOT/packages/transpiler/src/cli.ts" \
    "$ROOT/bench-tasks/$task/reference/skott/main.skott" \
    -o "$TMP/stage/$task-skott/src/main.rt" || { echo "transpile failed: $task" >&2; exit 1; }
  [ -d "$ROOT/bench-tasks/$task/reference/rt/specs" ] && cp -r "$ROOT/bench-tasks/$task/reference/rt/specs" "$TMP/stage/$task-skott/specs"
  [ -d "$ROOT/bench-tasks/$task/reference/rt/proofs" ] && cp -r "$ROOT/bench-tasks/$task/reference/rt/proofs" "$TMP/stage/$task-skott/proofs"
  mkdir -p "$TMP/stage/$task-tests"
  cp -r "$ROOT/bench-tasks/$task/hidden-tests" "$TMP/stage/$task-tests/"
done
cp "$ROOT/scripts/run-hidden-tests.ts" "$TMP/stage/run-hidden-tests.ts"

$SSH 'mkdir -p /data/skott-run/e05s02/sync /data/skott-run/e05s02/bazel-root /data/skott-run/e05s02/home' \
  || { echo "bench-ref: cannot create remote dirs" >&2; exit 3; }
$SSH 'if [ ! -d /data/skott-run/e05s02/bazel-root/cache ]; then cp -a /data/skott-run/skott-gate/bazel-root/cache /data/skott-run/e05s02/bazel-root/cache; fi' \
  || { echo "bench-ref: cannot seed private bazel root" >&2; exit 3; }
rsync -a -e "ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR" \
  "$TMP/stage/" "skott@$HOST:/data/skott-run/e05s02/sync/" \
  || { echo "bench-ref: rsync failed" >&2; exit 3; }

$SSH bash -s -- "$TASKS" <<'REMOTE'
set -uo pipefail
export HOME=/data/skott-run/e05s02/home
SRC=/data/skott-run/skott-gate/work/src/rattle
SYNC=/data/skott-run/e05s02/sync
cd "$SRC" || exit 3
BZ="nice -n 15 taskset -c 0-23 /data/skott/toolchain/bin/bazel --output_user_root=/data/skott-run/e05s02/bazel-root"
fail=0; rows=0
for task in "$@"; do
  for arm in rt skott; do
    crate="tests/skott_bench_ref/${task}_${arm}"
    mkdir -p "$crate/src" "$crate/specs" "$crate/proofs"
    cp "$SYNC/$task-$arm/src/main.rt" "$crate/src/main.rt"
    [ -d "$SYNC/$task-$arm/specs" ] && cp -r "$SYNC/$task-$arm/specs/." "$crate/specs/"
    [ -d "$SYNC/$task-$arm/proofs" ] && cp -r "$SYNC/$task-$arm/proofs/." "$crate/proofs/"
    printf 'load("//bazel:rules.bzl", "rattle_binary")\n\nrattle_binary(name = "%s", deps = ["//library/std"])\n' "$task" > "$crate/BUILD.bazel"
    log="/tmp/bench-ref-${task}-${arm}.log"
    if $BZ build "//$crate:$task" >"$log" 2>&1 </dev/null; then
      BIN="$SRC/bazel-bin/$crate/$task"
      rows=$((rows+1))
      if [ -x "$BIN" ] && node "$SYNC/run-hidden-tests.ts" "$BIN" "$SYNC/$task-tests" >"/tmp/bench-ref-${task}-${arm}.tests.log" 2>&1; then
        echo "RESULT task=$task arm=$arm build=pass tests=pass"
      else
        echo "RESULT task=$task arm=$arm build=pass tests=FAIL"
        tail -5 "/tmp/bench-ref-${task}-${arm}.tests.log" 2>/dev/null
        fail=1
      fi
    else
      rows=$((rows+1))
      echo "RESULT task=$task arm=$arm build=FAIL tests=skip"
      grep -m1 -E 'ERROR:|error:' "$log" 2>/dev/null | cut -c1-200
      grep -m3 -E '^error|goal' "$log" 2>/dev/null | cut -c1-200
      fail=1
    fi
  done
done
echo "SUMMARY rows=$rows fail=$fail"
[ "$rows" -gt 0 ] || exit 3
exit $fail
REMOTE
