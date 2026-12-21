#!/bin/bash
# E05-S02 AC4 verus-arm reference gate on r141 (run host): builds
# every bench task's verus reference with the pinned Verus
# (bench/manifest.json pins), `--compile`, then runs the hidden
# tests against each binary. Prints one RESULT line per task and a
# SUMMARY line; exit 0 iff every compared task verifies (0 errors)
# and passes all hidden cases. A task that fails is listed, never
# dropped silently (PREREG.md infeasible list mirrors these rows).
#
# Usage: bash scripts/bench-verus-r141.sh [task ...]
# Long builds run detached on r141 with a done-marker:
#   ssh skott@192.168.1.141 'setsid bash /data/skott-run/e05s02/bench-verus.sh > /data/skott-run/e05s02/bench-verus.out 2>&1 &'
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOST="${SKOTT_R141_HOST:-192.168.1.141}"
SSH="ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR skott@$HOST"
TASKS="${*:-tempband fee digitline clampval hexsum}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/stage"
for task in $TASKS; do
  [ -f "$ROOT/bench-tasks/$task/reference/verus/main.rs" ] || { echo "no verus reference: $task" >&2; exit 2; }
  mkdir -p "$TMP/stage/$task"
  cp "$ROOT/bench-tasks/$task/reference/verus/main.rs" "$TMP/stage/$task/main.rs"
  cp -r "$ROOT/bench-tasks/$task/hidden-tests" "$TMP/stage/$task/"
done
cp "$ROOT/scripts/run-hidden-tests.ts" "$TMP/stage/run-hidden-tests.ts"

$SSH 'mkdir -p /data/skott-run/e05s02/verus-sync' || { echo "bench-verus: cannot create remote dir" >&2; exit 3; }
rsync -a -e "ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR" \
  "$TMP/stage/" "skott@$HOST:/data/skott-run/e05s02/verus-sync/" \
  || { echo "bench-verus: rsync failed" >&2; exit 3; }

$SSH bash -s -- "$TASKS" <<'REMOTE'
set -uo pipefail
export RUSTUP_HOME=/data/skott-run/verus-rustup/rustup
export CARGO_HOME=/data/skott-run/verus-rustup/cargo
export PATH=/data/skott-run/verus-rustup/cargo/bin:$PATH
VERUS=/data/skott-run/verus/0.2026.12.20.7c69201/verus-x86-linux/verus
SYNC=/data/skott-run/e05s02/verus-sync
fail=0; rows=0; vpass=0
for task in "$@"; do
  rows=$((rows+1))
  log="/tmp/bench-verus-${task}.log"
  if timeout 600 "$VERUS" "$SYNC/$task/main.rs" --compile -o "$SYNC/$task/prog" >"$log" 2>&1; then
    if node "$SYNC/run-hidden-tests.ts" "$SYNC/$task/prog" "$SYNC/$task" >"/tmp/bench-verus-${task}.tests.log" 2>&1; then
      echo "RESULT task=$task verus=pass tests=pass"
      vpass=$((vpass+1))
    else
      echo "RESULT task=$task verus=pass tests=FAIL"
      tail -5 "/tmp/bench-verus-${task}.tests.log" 2>/dev/null
      fail=1
    fi
  else
    echo "RESULT task=$task verus=FAIL tests=skip"
    grep -m4 -E '^error' "$log" 2>/dev/null | cut -c1-200
    fail=1
  fi
done
echo "SUMMARY rows=$rows verus_pass=$vpass fail=$fail"
[ "$rows" -gt 0 ] || exit 3
exit $fail
REMOTE
