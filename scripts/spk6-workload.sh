#!/usr/bin/env bash
# spk6-workload.sh <user@host> [--program <path>] [--compiler-tests <targets...>]
# E03-S08 AC2 (SPK6): the named workload = the largest dev program
# (corpus/programs/dev/todo.skott) built --mode proved on r38 with a
# COLD per-session Bazel output_base, timed. Recorded in
# docs/gates/M2-spk6-claude.md BEFORE any client is involved.
#
# If the program-only wall time is under 300 s on r38, lengthen with
# --compiler-tests "<bazel target patterns>" (the compiler-test
# target set named in the gate file); the extra targets build/test
# in the SAME cold output_base. Never sleep/padding: measured work
# only. If bazel hits the known 'Socket closed' flake, run
# `bazel shutdown` on that output root and retry once (recorded).
set -euo pipefail

HOST="${1:?usage: scripts/spk6-workload.sh <user@host> [--program <path>] [--compiler-tests <targets...>]}"
shift
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROGRAM="$ROOT/corpus/programs/dev/todo.skott"
COMPILER_TESTS=""
while [ $# -gt 0 ]; do
  case "$1" in
    --program) [ $# -ge 2 ] || { echo "spk6-workload: --program needs a value" >&2; exit 2; }; PROGRAM="$2"; shift 2 ;;
    --compiler-tests) [ $# -ge 2 ] || { echo "spk6-workload: --compiler-tests needs a value" >&2; exit 2; }; COMPILER_TESTS="$2"; shift 2 ;;
    *) echo "spk6-workload: unknown argument: $1" >&2; exit 2 ;;
  esac
done
[ -f "$PROGRAM" ] || { echo "spk6-workload: program not found: $PROGRAM" >&2; exit 2; }

SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR)
SESSION="$(date +%Y%m%dT%H%M%S)-$$"
REMOTE_BASE="/data/skott-run/spk6/$SESSION"
REMOTE_PROJ="$REMOTE_BASE/proj"
REMOTE_ROOT="$REMOTE_BASE/bazel-root"
PROGRAM_NAME="$(basename "$PROGRAM")"
TREE="/data/skott-run/e02s07/tree/rattle"

echo "spk6-workload: host=$HOST program=$PROGRAM_NAME session=$REMOTE_BASE compiler_tests=${COMPILER_TESTS:-none}"
# Cold per-session output_base, with the session's OWN seeded
# repository cache (copy of the host cache at
# /data/skott-run/bazel-repo-cache): a shared cache across
# concurrent Bazel servers crashes cold servers with
# LocalRepoContentsCache lock errors ('Socket closed'), so each
# session gets a private copy. Actions still run cold.
ssh "${SSH_OPTS[@]}" -T "$HOST" "mkdir -p '$REMOTE_PROJ' '$REMOTE_ROOT/cache/repos/v1' && rsync -a /data/skott-run/bazel-repo-cache/ '$REMOTE_ROOT/cache/repos/v1/'"
rsync -a -e "ssh -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR" \
  "$ROOT/skott.toml" "$PROGRAM" "$HOST:$REMOTE_PROJ/"

run_timed() {
  local label="$1"; shift
  local start end rc
  start="$(date +%s)"
  # Same format as SESSION above (proven on this host in the same
  # run); the colon form printed empty under the earlier launch env.
  echo "spk6-workload: START $label $(date '+%Y%m%dT%H%M%S')"
  set +e
  ssh "${SSH_OPTS[@]}" -T "$HOST" "$*"
  rc=$?
  set -e
  end="$(date +%s)"
  echo "SPK6_WALL_SECONDS_$label=$((end - start)) exit=$rc"
  return $rc
}

# Cold per-session output_base: SKOTT_OUTPUT_USER_ROOT points at the
# fresh (repo-cache-seeded) session root, so all actions run cold.
export_env="cd '$REMOTE_PROJ' && export SKOTT_OUTPUT_USER_ROOT='$REMOTE_ROOT'"

SCRIPT_START="$(date +%s)"
BUILD_RC=0
run_timed BUILD "$export_env && \$HOME/bin/skott build --mode proved '$PROGRAM_NAME'" || BUILD_RC=$?

TEST_RC=0
if [ -n "$COMPILER_TESTS" ]; then
  # Same cold output_base (the session root above): bazel test of the
  # named compiler-test target set in the pinned tree (r38 layout).
  TEST_RC=0
  run_timed COMPILER_TESTS "cd '$TREE' && export PATH=\"/data/skott/toolchain/bin:/data/skott/toolchain/cargo/bin:\$PATH\" && bazel --output_user_root='$REMOTE_ROOT' test $COMPILER_TESTS" || TEST_RC=$?
  # note: same session output root as the build step above (warm
  # after the build); the >=300 s claim rests on the cold build.
fi

echo "SPK6_WALL_SECONDS_TOTAL=$(( $(date +%s) - SCRIPT_START ))"
echo "spk6-workload: done build_exit=$BUILD_RC tests_exit=$TEST_RC session=$REMOTE_BASE"
[ "$BUILD_RC" -eq 0 ] && [ "$TEST_RC" -eq 0 ]
