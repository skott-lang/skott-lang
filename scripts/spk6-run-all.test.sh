#!/usr/bin/env bash
# spk6-run-all.test.sh — sandbox proof for scripts/spk6-run-all.sh
# branches that must not be discovered live on r38. Judged on the
# BUILD wall/exit only; compiler tests never fail the baseline.
#   A build<300 -> lengthen; tests exit 3 still PASS (build judged)
#   B Socket-closed shutdown-and-retry (once)
#   C build fails -> FAIL verdict, DONE written, nothing recorded
#   D DONE=PASS rerun is a no-op (no workload, no Claude budget spent)
#   E build>=300 -> NO lengthen (single plain run)
#   F DONE=FAIL + recorded baseline -> resume skips baseline, Claude only
# Fakes ssh/claude/install/workload via PATH + a fake repo copy; the
# real driver is copied in verbatim. Uses the real /tmp/spk6-all and
# /tmp/spk6-claude scratch paths and removes them on exit.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
REPO="$(cd "$HERE/.." && pwd -P)"
FAKE="$(mktemp -d /tmp/spk6-test.XXXXXX)"
BIN="$FAKE/bin"
FREPO="$FAKE/repo"
PASS=0
FAIL=0
export WORKLOAD_CALLS="$FAKE/workload-calls.log"
export CLAUDE_MODE_FILE="$FAKE/claude-mode"

# Preserve a real recorded baseline across sandbox runs (the
# deferred-Claude rerun depends on it); restore on cleanup.
RECORDED_CONTENT=""
if [ -f /tmp/spk6-all/baseline-recorded.txt ]; then
  RECORDED_CONTENT="$(cat /tmp/spk6-all/baseline-recorded.txt)"
fi
cleanup() {
  rm -rf "$FAKE" /tmp/spk6-all /tmp/spk6-claude
  if [ -n "$RECORDED_CONTENT" ]; then
    mkdir -p /tmp/spk6-all
    printf '%s\n' "$RECORDED_CONTENT" > /tmp/spk6-all/baseline-recorded.txt
  fi
}
trap cleanup EXIT

check() { # check <label> <expected-substring> <file>
  if grep -qF "$2" "$3" 2>/dev/null; then
    PASS=$((PASS + 1)); echo "ok - $1"
  else
    FAIL=$((FAIL + 1)); echo "NOT OK - $1 (wanted '$2' in $3)"
  fi
}

check_rc() { # check_rc <label> <actual> <expected>
  if [ "$2" -eq "$3" ]; then PASS=$((PASS + 1)); echo "ok - $1";
  else FAIL=$((FAIL + 1)); echo "NOT OK - $1 (rc=$2 want $3)"; fi
}

workload_calls() { awk 'END { print NR + 0 }' "$WORKLOAD_CALLS" 2>/dev/null || echo 0; }

setup_fake() { # setup_fake <mode: len|socket|fail|plain456> <claude: ok|fail>
  local mode="$1"
  echo "${2:-ok}" > "$CLAUDE_MODE_FILE"
  rm -rf "$BIN" "$FREPO" /tmp/spk6-all /tmp/spk6-claude "$WORKLOAD_CALLS"
  mkdir -p "$BIN" "$FREPO/scripts" "$FREPO/packages/cli/dist" "$FREPO/corpus/programs/dev"
  cp "$HERE/spk6-run-all.sh" "$FREPO/scripts/"
  cp "$REPO/skott.toml" "$FREPO/"
  cp "$REPO/corpus/programs/dev/todo.skott" "$FREPO/corpus/programs/dev/"
  touch "$FREPO/packages/cli/dist/index.js"
  printf '#!/bin/bash\nexit 0\n' > "$FREPO/scripts/install-remote.sh"
  {
    echo '#!/bin/bash'
    echo 'echo "call $*" >> "$WORKLOAD_CALLS"'
    case "$mode" in
      len) cat <<'EOS'
case "$*" in
  *--compiler-tests*) echo "SPK6_WALL_SECONDS_BUILD=310 exit=0"; echo "SPK6_WALL_SECONDS_COMPILER_TESTS=35 exit=3"; echo "SPK6_WALL_SECONDS_TOTAL=345"; exit 3 ;;
  *) echo "SPK6_WALL_SECONDS_BUILD=250 exit=0"; echo "SPK6_WALL_SECONDS_TOTAL=252"; exit 0 ;;
esac
EOS
        ;;
      socket) cat <<'EOS'
n=$(cat "$WORKLOAD_CALLS.count" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$WORKLOAD_CALLS.count"
case "$*" in
  *--compiler-tests*) echo "unexpected lengthen" >&2; exit 9 ;;
  *) if [ "$n" -lt 2 ]; then echo "session=/data/skott-run/spk6/FAKESESS bazel error: Socket closed"; exit 1; fi
     echo "SPK6_WALL_SECONDS_BUILD=310 exit=0"; echo "SPK6_WALL_SECONDS_TOTAL=312"; exit 0 ;;
esac
EOS
        ;;
      plain456) cat <<'EOS'
case "$*" in
  *--compiler-tests*) echo "unexpected lengthen" >&2; exit 9 ;;
  *) echo "SPK6_WALL_SECONDS_BUILD=456 exit=0"; echo "SPK6_WALL_SECONDS_TOTAL=458"; exit 0 ;;
esac
EOS
        ;;
      fail) cat <<'EOS'
echo "SPK6_WALL_SECONDS_BUILD=10 exit=1"; echo "SPK6_WALL_SECONDS_TOTAL=12"; exit 1
EOS
        ;;
    esac
  } > "$FREPO/scripts/spk6-workload.sh"
  printf '#!/bin/bash\nexit 0\n' > "$BIN/ssh"
  cat > "$BIN/claude" <<'EOS'
#!/bin/bash
if [ "$(cat "$CLAUDE_MODE_FILE" 2>/dev/null)" = "fail" ]; then
  echo "billing problem"; exit 1
fi
mkdir -p .skott
printf %s '{"JOB1":{"sessionId":"SESS1"}}' > .skott/remote-mcp-jobs.json
echo "build succeeded, exit 0"
exit 0
EOS
  chmod +x "$FREPO/scripts/"*.sh "$BIN/ssh" "$BIN/claude"
}

run_driver() {
  PATH="$BIN:$PATH" bash "$FREPO/scripts/spk6-run-all.sh" > "$FAKE/driver-$1.log" 2>&1
  echo $?
}

# --- A: lengthen on completed build <300; failing tests never fail baseline --
setup_fake len ok
rc="$(run_driver A)"; check_rc "A driver rc" "$rc" 0
check "A verdict PASS despite tests exit 3" "spk6_run_all_verdict=PASS" /tmp/spk6-all/summary.txt
check "A lengthened label" "baseline_label=len" /tmp/spk6-all/summary.txt
check "A judged on build wall" "baseline_build_wall_seconds=310" /tmp/spk6-all/summary.txt
check "A build_exit recorded" "build_exit=0" /tmp/spk6-all/summary.txt
check "A tests_rc recorded only" "tests_rc=3" /tmp/spk6-all/summary.txt
check "A baseline recorded" "build_exit=0" /tmp/spk6-all/baseline-recorded.txt
check "A toml knob appended" 'outputRoot = "/data/skott-run/spk6-claude-root"' /tmp/spk6-claude/proj/skott.toml
check "A arrays-only set in driver" 'TESTS_SET="//tests/arrays/..."' "$FREPO/scripts/spk6-run-all.sh"
# --- D: DONE=PASS rerun no-op --------------------------------------------------
calls_before="$(workload_calls)"
rc="$(run_driver D)"; check_rc "D rc" "$rc" 0
check "D no-op message" "already done PASS" "$FAKE/driver-D.log"
[ "$(workload_calls)" = "$calls_before" ] && { PASS=$((PASS+1)); echo "ok - D no extra workload"; } || { FAIL=$((FAIL+1)); echo "NOT OK - D workload re-ran"; }

# --- B: Socket-closed retry once ----------------------------------------------
setup_fake socket ok
rc="$(run_driver B)"; check_rc "B driver rc" "$rc" 0
check "B verdict PASS" "spk6_run_all_verdict=PASS" /tmp/spk6-all/summary.txt
check "B retry used once" "socket_retry_used=1" /tmp/spk6-all/summary.txt
check "B label plain" "baseline_label=plain" /tmp/spk6-all/summary.txt
check "B retry output in log" "SPK6_WALL_SECONDS_BUILD=310" /tmp/spk6-all/baseline-plain.log
grep -q "FAKESESS" "$FAKE/driver-B.log" && { PASS=$((PASS+1)); echo "ok - B shutdown root parsed"; } || { FAIL=$((FAIL+1)); echo "NOT OK - B shutdown root parsed"; }

# --- C: build fails -> FAIL, DONE written, nothing recorded --------------------
setup_fake fail ok
rc="$(run_driver C)"; [ "$rc" -ne 0 ] && { PASS=$((PASS+1)); echo "ok - C rc nonzero"; } || { FAIL=$((FAIL+1)); echo "NOT OK - C rc=$rc"; }
check "C verdict FAIL" "spk6_run_all_verdict=FAIL" /tmp/spk6-all/summary.txt
check "C DONE still written" "FAIL" /tmp/spk6-all/DONE
check "C baseline_ge_300 no" "baseline_ge_300=no" /tmp/spk6-all/summary.txt
[ ! -f /tmp/spk6-all/baseline-recorded.txt ] && { PASS=$((PASS+1)); echo "ok - C no recorded baseline"; } || { FAIL=$((FAIL+1)); echo "NOT OK - C recorded baseline exists"; }

# --- E: build>=300 -> NO lengthen ----------------------------------------------
setup_fake plain456 ok
rc="$(run_driver E)"; check_rc "E driver rc" "$rc" 0
check "E verdict PASS" "spk6_run_all_verdict=PASS" /tmp/spk6-all/summary.txt
check "E label plain" "baseline_label=plain" /tmp/spk6-all/summary.txt
check "E build wall 456" "baseline_build_wall_seconds=456" /tmp/spk6-all/summary.txt
[ "$(workload_calls)" = "1" ] && { PASS=$((PASS+1)); echo "ok - E exactly one workload call (no lengthen)"; } || { FAIL=$((FAIL+1)); echo "NOT OK - E workload calls=$(workload_calls)"; }

# --- F: FAIL (Claude) + recorded baseline -> resume skips baseline -------------
setup_fake plain456 fail
rc="$(run_driver F1)"; [ "$rc" -ne 0 ] && { PASS=$((PASS+1)); echo "ok - F1 rc nonzero (Claude fail)"; } || { FAIL=$((FAIL+1)); echo "NOT OK - F1 rc=$rc"; }
check "F1 recorded baseline exists" "build_wall_seconds=456" /tmp/spk6-all/baseline-recorded.txt
echo ok > "$CLAUDE_MODE_FILE"
rc="$(run_driver F2)"; check_rc "F2 resume rc" "$rc" 0
check "F2 verdict PASS on resume" "spk6_run_all_verdict=PASS" /tmp/spk6-all/summary.txt
check "F2 baseline skipped recorded" "baseline_skipped=recorded:" /tmp/spk6-all/summary.txt
check "F2 build wall from record" "baseline_build_wall_seconds=456" /tmp/spk6-all/summary.txt
[ "$(workload_calls)" = "1" ] && { PASS=$((PASS+1)); echo "ok - F2 no baseline rerun"; } || { FAIL=$((FAIL+1)); echo "NOT OK - F2 workload calls=$(workload_calls)"; }

echo "spk6-run-all.test.sh: pass=$PASS fail=$FAIL"
[ "$FAIL" -eq 0 ]
