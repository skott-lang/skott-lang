#!/bin/bash
# E05-S02 AC4 run-host leg: runs the hidden tests on the RUN host
# (r141) against the rt/skott reference binaries BUILT on the BUILD
# host (r38) by scripts/bench-ref-r38.sh — the exact split the
# benchmark uses (build r38, run r141; bench/manifest.json hosts).
# The binaries are the proved bazel outputs of bench-ref-r38.sh
# (tests/skott_bench_ref/<task>_<arm>/<task> in the r38 rattle
# tree); this driver copies those bytes r38 -> local -> r141 and
# executes them only on r141. It never rebuilds.
#
# Evidence tool, not a CI gate. Prints one RESULT line per
# (task, arm) with host=r141; exit 0 iff every copied binary passes
# all hidden cases on r141. Fails closed (exit 3) over zero rows or
# a missing binary.
#
# Usage: bash scripts/bench-run-r141.sh [task ...]   (run bench-ref-r38.sh first)
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUILD_HOST="${SKOTT_R38_HOST:-192.168.1.40}"
RUN_HOST="${SKOTT_R141_HOST:-192.168.1.141}"
SSH_BUILD="ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR skott@$BUILD_HOST"
SSH_RUN="ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR skott@$RUN_HOST"
TASKS="${*:-tempband fee digitline clampval hexsum}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin" "$TMP/stage"
for task in $TASKS; do
  [ -d "$ROOT/bench-tasks/$task/hidden-tests" ] || { echo "no such task: $task" >&2; exit 2; }
  mkdir -p "$TMP/stage/$task"
  cp -r "$ROOT/bench-tasks/$task/hidden-tests" "$TMP/stage/$task/hidden-tests"
  for arm in rt skott; do
    remote="/data/skott-run/skott-gate/work/src/rattle/bazel-bin/tests/skott_bench_ref/${task}_${arm}/${task}"
    $SSH_BUILD "test -x $remote" || { echo "missing r38-built binary: $task $arm ($remote); run scripts/bench-ref-r38.sh first" >&2; exit 3; }
    scp -q -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR \
      "skott@$BUILD_HOST:$remote" "$TMP/bin/${task}_${arm}" \
      || { echo "scp from r38 failed: $task $arm" >&2; exit 3; }
    chmod +x "$TMP/bin/${task}_${arm}"
    cp "$TMP/bin/${task}_${arm}" "$TMP/stage/$task/prog-${arm}"
  done
done
cp "$ROOT/scripts/run-hidden-tests.ts" "$TMP/stage/run-hidden-tests.ts"

$SSH_RUN 'mkdir -p /data/skott-run/e05s02/run-sync' \
  || { echo "bench-run-r141: cannot create remote dir" >&2; exit 3; }
rsync -a -e "ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR" \
  "$TMP/stage/" "skott@$RUN_HOST:/data/skott-run/e05s02/run-sync/" \
  || { echo "bench-run-r141: rsync failed" >&2; exit 3; }

$SSH_RUN bash -s -- "$TASKS" <<'REMOTE'
set -uo pipefail
SYNC=/data/skott-run/e05s02/run-sync
fail=0; rows=0
for task in "$@"; do
  for arm in rt skott; do
    rows=$((rows+1))
    if [ -x "$SYNC/$task/prog-$arm" ] && node "$SYNC/run-hidden-tests.ts" "$SYNC/$task/prog-$arm" "$SYNC/$task" >"/tmp/bench-run-${task}-${arm}.tests.log" 2>&1; then
      echo "RESULT task=$task arm=$arm host=r141 build_host=r38 build=pass tests=pass"
    else
      echo "RESULT task=$task arm=$arm host=r141 build_host=r38 build=pass tests=FAIL"
      tail -5 "/tmp/bench-run-${task}-${arm}.tests.log" 2>/dev/null
      fail=1
    fi
  done
done
echo "SUMMARY rows=$rows fail=$fail"
[ "$rows" -gt 0 ] || exit 3
exit $fail
REMOTE
