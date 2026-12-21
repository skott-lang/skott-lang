#!/usr/bin/env bash
# spk6-run-all.sh — SPK6 (E03-S08 AC2) unattended driver. NOT launched
# by the builder: MAIN launches it detached (agent process trees are
# reaped when a run ends, so it must outlive any single agent run):
#
#   nohup ~/internal/skott-lang-wt-e03s08/scripts/spk6-run-all.sh \
#     >/tmp/spk6-all/driver.log 2>&1 &
#
# Sequence (all paths absolute; idempotent via the DONE guard):
#   1. install current CLI on r38 (remote runner must accept the
#      JobSpec `outputRoot` field);
#   2. cold baseline workload (scripts/spk6-workload.sh); if the
#      measured BUILD wall is < 300 s, rerun lengthened with the
#      named compiler-test set (never sleep/padding). A Bazel
#      'Socket closed' flake gets ONE shutdown-and-retry;
#   3. Claude Code drive (single run of the <=3 budget): fresh
#      repo-cache-seeded remote root via the project's
#      [remote].outputRoot knob (the shared r38 wrapper is never
#      mutated), skott_build wait=false + skott_get_job polling,
#      with a background `ps` sampler on this Mac;
#   4. collect remote-run evidence (jobs mapping + remote session
#      listing) and write /tmp/spk6-all/summary.txt + DONE.
#
# Exit code: 0 only if the BUILD wall >= 300 s with build exit 0
# (compiler-test results never fail the baseline) and the Claude
# run completed with a succeeded job. DONE is written on every
# completion path. Rerun semantics: DONE=PASS -> no-op; DONE=FAIL
# with a recorded baseline (baseline-recorded.txt) -> skip the
# baseline, redo only the Claude drive; DONE=FAIL without one ->
# no-op (remove /tmp/spk6-all/DONE to force a full rerun).
set -uo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd -P)"
HOST="skott@192.168.1.40"
OUT="/tmp/spk6-all"
CLAUDE_DIR="/tmp/spk6-claude"
CLAUDE_PROJ="$CLAUDE_DIR/proj"
CLAUDE_ROOT_REMOTE="/data/skott-run/spk6-claude-root"
# Verified on r38 2026-12-22 (session 20261222T013715-92190): every
# //tests/arrays/... target PASSED; //tests/alignment:standalone_*
# fail pre-existing in this sandbox, so alignment is excluded.
TESTS_SET="//tests/arrays/..."
SUMMARY="$OUT/summary.txt"
DONE="$OUT/DONE"
SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR)
NODE_BIN="$(command -v node || echo /opt/homebrew/bin/node)"

mkdir -p "$OUT" "$CLAUDE_DIR"
RESUME_CLAUDE_ONLY=0
if [ -f "$DONE" ]; then
  if [ "$(cat "$DONE")" = "PASS" ]; then
    echo "spk6-run-all: already done PASS ($DONE exists); idempotent no-op" >&2
    exit 0
  fi
  if [ -f "$OUT/baseline-recorded.txt" ]; then
    RESUME_CLAUDE_ONLY=1
    rm -f "$DONE"
    echo "spk6-run-all: resume mode — recorded baseline exists, Claude drive only" >&2
  else
    echo "spk6-run-all: already done FAIL without recorded baseline ($DONE exists); idempotent no-op" >&2
    exit 0
  fi
fi

SOCKET_RETRY_USED=0
BASELINE_RC=1
WORKLOAD_RC=1
BUILD_EXIT=1
TESTS_RC=0
BASELINE_LABEL="none"
BASELINE_SKIPPED="no"
BUILD_WALL=0
TESTS_WALL=0
TOTAL_WALL=0
CLAUDE_RC=1
CLAUDE_WALL=0
INSTALL_RC=1

log() { echo "[spk6-run-all $(date '+%Y%m%dT%H%M%S')] $*"; }

finish() {
  local verdict="FAIL"
  # Baseline judged on the BUILD leg only: wall >= 300 s and build
  # exit 0. Compiler-test outcomes are recorded, never verdict-input.
  if [ "$BUILD_EXIT" -eq 0 ] && [ "$BUILD_WALL" -ge 300 ] \
    && [ "$CLAUDE_RC" -eq 0 ] && grep -qi 'succeeded' "$CLAUDE_DIR/transcript.log" 2>/dev/null; then
    verdict="PASS"
  fi
  {
    echo "spk6_run_all_verdict=$verdict"
    echo "install_rc=$INSTALL_RC"
    echo "baseline_label=$BASELINE_LABEL"
    echo "baseline_skipped=$BASELINE_SKIPPED"
    echo "baseline_rc=$BASELINE_RC"
    echo "workload_rc=$WORKLOAD_RC"
    echo "build_exit=$BUILD_EXIT"
    echo "tests_rc=$TESTS_RC"
    echo "baseline_build_wall_seconds=$BUILD_WALL"
    echo "baseline_tests_wall_seconds=$TESTS_WALL"
    echo "baseline_total_wall_seconds=$TOTAL_WALL"
    echo "baseline_ge_300=$([ "$BUILD_WALL" -ge 300 ] && echo yes || echo no)"
    echo "socket_retry_used=$SOCKET_RETRY_USED"
    echo "claude_rc=$CLAUDE_RC"
    echo "claude_wall_seconds=$CLAUDE_WALL"
    echo "claude_root_remote=$CLAUDE_ROOT_REMOTE"
    echo "ps_log=$OUT/ps-during-claude.log"
    echo "ps_tunnel_ssh_skott_mcp_lines=$(grep -c 'ssh.*skott mcp' "$OUT/ps-during-claude.log" 2>/dev/null || true)"
    echo "ps_mcp_remote_lines=$(grep -c 'mcp --remote' "$OUT/ps-during-claude.log" 2>/dev/null || true)"
    echo "baseline_log=$OUT/baseline-$BASELINE_LABEL.log"
    echo "transcript=$CLAUDE_DIR/transcript.log"
    echo "summary=$SUMMARY"
  } > "$SUMMARY"
  echo "$verdict" > "$DONE"
  log "done verdict=$verdict summary=$SUMMARY"
  [ "$verdict" = "PASS" ]
}

parse_wall() { # parse_wall <VARNAME> <logfile>
  local v
  v="$(grep -E "^SPK6_WALL_SECONDS_$1=" "$2" 2>/dev/null | tail -1 | cut -d= -f2 | cut -d' ' -f1)"
  case "$v" in ''|*[!0-9]*) v=0 ;; esac
  printf '%s' "$v"
}

parse_exit() { # parse_exit <VARNAME> <logfile> -> exit=<n> or 1 (missing = failed)
  local v
  v="$(grep -E "^SPK6_WALL_SECONDS_$1=" "$2" 2>/dev/null | tail -1 | awk -F'exit=' '{print $2}' | cut -d' ' -f1)"
  case "$v" in ''|*[!0-9-]*) v=1 ;; esac
  printf '%s' "$v"
}

apply_parsed() { # apply_parsed <logfile>: walls/exits + BASELINE_RC (= build exit)
  local logf="$1"
  BUILD_WALL="$(parse_wall BUILD "$logf")"
  BUILD_EXIT="$(parse_exit BUILD "$logf")"
  TESTS_WALL="$(parse_wall COMPILER_TESTS "$logf")"
  TESTS_RC="$(parse_exit COMPILER_TESTS "$logf")"
  TOTAL_WALL="$(parse_wall TOTAL "$logf")"
  if grep -q '^SPK6_WALL_SECONDS_BUILD=' "$logf" 2>/dev/null; then
    BASELINE_RC="$BUILD_EXIT"
  else
    BASELINE_RC="$WORKLOAD_RC"
  fi
}

record_baseline() { # persist a completed cold build for resume-skip
  {
    echo "baseline_label=$BASELINE_LABEL"
    echo "build_wall_seconds=$BUILD_WALL"
    echo "build_exit=$BUILD_EXIT"
    echo "tests_wall_seconds=$TESTS_WALL"
    echo "tests_rc=$TESTS_RC"
    echo "total_wall_seconds=$TOTAL_WALL"
    echo "baseline_log=$OUT/baseline-$BASELINE_LABEL.log"
  } > "$OUT/baseline-recorded.txt"
  log "baseline recorded (build=${BUILD_WALL}s exit=$BUILD_EXIT) -> $OUT/baseline-recorded.txt"
}

load_recorded() { # load_recorded <file>: restore walls/exits for resume mode
  local f="$1" k v
  BASELINE_SKIPPED="recorded:$f"
  while IFS='=' read -r k v; do
    case "$k" in
      baseline_label) BASELINE_LABEL="$v" ;;
      build_wall_seconds) BUILD_WALL="$v" ;;
      build_exit) BUILD_EXIT="$v" ;;
      tests_wall_seconds) TESTS_WALL="$v" ;;
      tests_rc) TESTS_RC="$v" ;;
      total_wall_seconds) TOTAL_WALL="$v" ;;
    esac
  done < "$f"
  BASELINE_RC="$BUILD_EXIT"
  WORKLOAD_RC="$BUILD_EXIT"
  log "baseline skipped (recorded): label=$BASELINE_LABEL build=${BUILD_WALL}s exit=$BUILD_EXIT"
}

run_workload() { # run_workload <label> [tests...] -> rc in BASELINE_RC, walls set
  local label="$1" tests="${2:-}"
  local logf="$OUT/baseline-$label.log"
  log "workload label=$label tests=${tests:-none} log=$logf"
  if [ -n "$tests" ]; then
    bash "$REPO/scripts/spk6-workload.sh" "$HOST" --compiler-tests "$tests" > "$logf" 2>&1
  else
    bash "$REPO/scripts/spk6-workload.sh" "$HOST" > "$logf" 2>&1
  fi
  WORKLOAD_RC=$?
  BASELINE_LABEL="$label"
  apply_parsed "$logf"
  log "workload label=$label workload_rc=$WORKLOAD_RC build_exit=$BUILD_EXIT tests_rc=$TESTS_RC build=${BUILD_WALL}s tests=${TESTS_WALL}s total=${TOTAL_WALL}s"
  # Bazel 'Socket closed' flake: shutdown on that output root, retry once.
  if grep -q 'Socket closed' "$logf" && [ "$SOCKET_RETRY_USED" -eq 0 ]; then
    SOCKET_RETRY_USED=1
    local sroot
    sroot="$(grep -o 'session=/data/skott-run/spk6/[^ ]*' "$logf" | head -1 | cut -d= -f2)"
    log "Socket closed flake: bazel shutdown on ${sroot:-unknown} then one retry"
    if [ -n "$sroot" ]; then
      ssh "${SSH_OPTS[@]}" -T "$HOST" "'/data/skott/toolchain/bin/bazel' --output_user_root='$sroot' shutdown" >> "$logf" 2>&1 || true
    fi
    if [ -n "$tests" ]; then
      bash "$REPO/scripts/spk6-workload.sh" "$HOST" --compiler-tests "$tests" > "$logf" 2>&1
    else
      bash "$REPO/scripts/spk6-workload.sh" "$HOST" > "$logf" 2>&1
    fi
    WORKLOAD_RC=$?
    apply_parsed "$logf"
    log "workload retry workload_rc=$WORKLOAD_RC build_exit=$BUILD_EXIT tests_rc=$TESTS_RC build=${BUILD_WALL}s tests=${TESTS_WALL}s total=${TOTAL_WALL}s"
  fi
}

# --- 0. preflight -----------------------------------------------------------
log "preflight repo=$REPO node=$NODE_BIN host=$HOST"
if [ ! -x "$NODE_BIN" ] || ! command -v claude >/dev/null 2>&1; then
  log "preflight FAIL: node or claude CLI missing"
  finish; exit 1
fi
if [ ! -f "$REPO/packages/cli/dist/index.js" ]; then
  log "dist missing; building local CLI"
  (cd "$REPO" && pnpm install --frozen-lockfile && pnpm build) > "$OUT/build.log" 2>&1 || true
fi
if [ ! -f "$REPO/packages/cli/dist/index.js" ]; then
  log "preflight FAIL: dist/index.js still missing (see $OUT/build.log)"
  finish; exit 1
fi
ssh "${SSH_OPTS[@]}" -T "$HOST" "true" || { log "preflight FAIL: ssh to $HOST"; finish; exit 1; }

# --- 1. install current CLI on r38 ------------------------------------------
log "install-remote"
bash "$REPO/scripts/install-remote.sh" "$HOST" --role build > "$OUT/install.log" 2>&1
INSTALL_RC=$?
log "install rc=$INSTALL_RC"
if [ "$INSTALL_RC" -ne 0 ]; then
  finish; exit 1
fi

# --- 2. cold baseline (lengthen only a completed build < 300 s) ------------
if [ "$RESUME_CLAUDE_ONLY" -eq 1 ]; then
  load_recorded "$OUT/baseline-recorded.txt"
else
  run_workload plain ""
  if [ "$BUILD_EXIT" -eq 0 ] && [ "$BUILD_WALL" -lt 300 ]; then
    log "build completed under 300s (build=${BUILD_WALL}s); lengthening with verified set: $TESTS_SET"
    run_workload len "$TESTS_SET"
  fi
  if [ "$BUILD_EXIT" -eq 0 ]; then
    record_baseline
  else
    log "baseline build did not complete (build_exit=$BUILD_EXIT workload_rc=$WORKLOAD_RC); not recorded, not lengthened"
  fi
fi

# --- 3. Claude drive (single run) --------------------------------------------
log "claude prep proj=$CLAUDE_PROJ root=$CLAUDE_ROOT_REMOTE"
rm -rf "$CLAUDE_PROJ"
mkdir -p "$CLAUDE_PROJ/.skott"
cp "$REPO/skott.toml" "$REPO/corpus/programs/dev/todo.skott" "$CLAUDE_PROJ/"
# Per-invocation knob: [remote].outputRoot in the PROJECT copy only.
# The shared r38 wrapper is never mutated. Strip any existing
# outputRoot key, insert under [remote] if present, else append.
awk -v root="$CLAUDE_ROOT_REMOTE" '
  /^\[remote\]/ { inr=1; seen=1; print; print "outputRoot = \"" root "\""; next }
  /^\[/ { inr=0 }
  inr && /^outputRoot[ \t]*=/ { next }
  { print }
  END { if (!seen) { print "[remote]"; print "outputRoot = \"" root "\"" } }
' "$CLAUDE_PROJ/skott.toml" > "$CLAUDE_PROJ/skott.toml.tmp" \
  && mv "$CLAUDE_PROJ/skott.toml.tmp" "$CLAUDE_PROJ/skott.toml"
grep -A1 '^\[remote\]' "$CLAUDE_PROJ/skott.toml" >> "$OUT/claude-prep.log" 2>&1 || true
# Fresh seeded remote root (actions cold; only BCR archives reused).
ssh "${SSH_OPTS[@]}" -T "$HOST" "mkdir -p '$CLAUDE_ROOT_REMOTE/cache/repos/v1' && rsync -a /data/skott-run/bazel-repo-cache/ '$CLAUDE_ROOT_REMOTE/cache/repos/v1/'" >> "$OUT/claude-prep.log" 2>&1 || true
cat > "$CLAUDE_DIR/mcp-config.json" <<EOF
{"mcpServers":{"skott":{"command":"$NODE_BIN","args":["$REPO/packages/cli/dist/index.js","mcp","--remote","$HOST"]}}}
EOF
rm -f "$CLAUDE_DIR/transcript.done" "$OUT/ps-during-claude.log"
( while [ ! -f "$CLAUDE_DIR/transcript.done" ]; do ps aux >> "$OUT/ps-during-claude.log" 2>/dev/null; sleep 20; done ) &
echo $! > "$OUT/ps-sampler.pid"
log "claude drive start (single run); ps sampler pid=$(cat "$OUT/ps-sampler.pid")"
CLAUDE_START="$(date +%s)"
( cd "$CLAUDE_PROJ" && claude -p 'Build todo.skott with skott_build wait=false mode=proved, then poll skott_get_job with advancing sinceSeq until succeeded/failed/lost, then report state, exit and diagnostics. Use no other tools.' \
    --mcp-config "$CLAUDE_DIR/mcp-config.json" \
    --allowedTools 'mcp__skott__skott_build,mcp__skott__skott_get_job' \
    > "$CLAUDE_DIR/transcript.log" 2>&1 )
CLAUDE_RC=$?
CLAUDE_WALL=$(( $(date +%s) - CLAUDE_START ))
touch "$CLAUDE_DIR/transcript.done"
wait "$(cat "$OUT/ps-sampler.pid")" 2>/dev/null || true
log "claude done rc=$CLAUDE_RC wall=${CLAUDE_WALL}s"

# --- 4. remote-run evidence ---------------------------------------------------
log "collecting remote evidence"
{
  echo "--- proj/.skott/remote-mcp-jobs.json"
  cat "$CLAUDE_PROJ/.skott/remote-mcp-jobs.json" 2>/dev/null || echo "(missing)"
  echo "--- remote session dirs"
  ssh "${SSH_OPTS[@]}" -T "$HOST" "ls -t /data/skott-run | head -5" 2>&1 || true
} >> "$OUT/evidence.log" 2>&1 || true
SESSION_ID="$(node -e 'const fs=require("fs");try{const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));const r=Object.values(j)[0];process.stdout.write(r&&r.sessionId||"")}catch{process.stdout.write("")}' "$CLAUDE_PROJ/.skott/remote-mcp-jobs.json" 2>/dev/null || true)"
if [ -n "$SESSION_ID" ]; then
  echo "session_id=$SESSION_ID" >> "$OUT/evidence.log"
  ssh "${SSH_OPTS[@]}" -T "$HOST" "ls -la '/data/skott-run/$SESSION_ID' '/data/skott-run/$SESSION_ID/.skott' 2>/dev/null; find '/data/skott-run/$SESSION_ID' -maxdepth 3 -name '*.ndjson' -o -maxdepth 3 -name 'result.json' 2>/dev/null | head -5" >> "$OUT/evidence.log" 2>&1 || true
fi
ssh "${SSH_OPTS[@]}" -T "$HOST" "'/data/skott/toolchain/bin/bazel' --output_user_root='$CLAUDE_ROOT_REMOTE' shutdown" >> "$OUT/evidence.log" 2>&1 || true

finish
