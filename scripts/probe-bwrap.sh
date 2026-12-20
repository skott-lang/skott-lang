#!/bin/bash
# E03-S01 / SPK-BWRAP probe: bubblewrap + Bazel behaviour on one Linux host.
#
# Runs ON the host, AS the unprivileged `skott` user (refuses root, exit 3).
# Prints TSV rows (one HOST row, two EXTRA rows, one BUILD or RUN row):
#   HOST   <hostname> <kernel> <userns yes|no> <apparmor_restrict_unprivileged_userns|absent> <bwrap --version> <role>
#   EXTRA  setup_home_hidden     <yes|no>
#   EXTRA  loopback_bind_connect <yes|no>
#   BUILD  <flag-that-worked|none> <exit-default> <exit-local>   (build role, r38)
#   RUN    <yes|no> <exit>                                       (run role, r141)
# All probe failures are recorded as "no"/"none", never hidden; the script
# itself exits 0 when it completed the probe (rows carry the verdicts).
#
# Env overrides:
#   SKOTT_PROBE_ROLE=auto|build|run   (auto: build iff bazel+tree present)
#   SKOTT_PROBE_SCRATCH=/data/skott-run/probe-bwrap
#   SKOTT_GATE_DIR=/data/skott-run/skott-gate   (warm bazel-root + copy)
#   SKOTT_SRC_ROOT=$SKOTT_GATE_DIR/work/src     (skott-owned tree copy)
#   SKOTT_BAZEL=/data/skott/toolchain/bin/bazel
#   SKOTT_PROBE_CAT=$SKOTT_PROBE_SCRATCH/cat   (run role: prebuilt cat ELF)
#   SKOTT_PROBE_BUILD_TIMEOUT=1800
set -u

if [ "$(id -u)" = "0" ]; then
  echo "probe-bwrap: refusing to run as root" >&2
  exit 3
fi

GATE="${SKOTT_GATE_DIR:-/data/skott-run/skott-gate}"
SCRATCH="${SKOTT_PROBE_SCRATCH:-/data/skott-run/probe-bwrap}"
SRC_ROOT="${SKOTT_SRC_ROOT:-$GATE/work/src}"
WS="$SRC_ROOT/rattle"
BAZEL="${SKOTT_BAZEL:-/data/skott/toolchain/bin/bazel}"
BROOT="$GATE/bazel-root"
GHOME="$GATE/home"
CAT_ELF="${SKOTT_PROBE_CAT:-$SCRATCH/cat}"
BUILD_TIMEOUT="${SKOTT_PROBE_BUILD_TIMEOUT:-1800}"
mkdir -p "$SCRATCH" "$GHOME" 2>/dev/null || { echo "probe-bwrap: cannot create scratch $SCRATCH" >&2; exit 3; }

ROLE="${SKOTT_PROBE_ROLE:-auto}"
if [ "$ROLE" = "auto" ]; then
  if [ -x "$BAZEL" ] && [ -d "$WS" ]; then ROLE=build; else ROLE=run; fi
fi

hostname_c="$(hostname 2>/dev/null || echo unknown)"
kernel_c="$(uname -r 2>/dev/null || echo unknown)"
bwrap_ver="$(bwrap --version 2>/dev/null | head -1)"
[ -n "$bwrap_ver" ] || bwrap_ver="missing"
apparmor_v="absent"
if [ -r /proc/sys/kernel/apparmor_restrict_unprivileged_userns ]; then
  apparmor_v="$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo unreadable)"
fi

userns="no"
if unshare --user --map-current-user true 2>/dev/null && bwrap --ro-bind / / true 2>/dev/null; then
  userns="yes"
fi
printf 'HOST\t%s\t%s\t%s\t%s\t%s\t%s\n' "$hostname_c" "$kernel_c" "$userns" "$apparmor_v" "$bwrap_ver" "$ROLE"

# --- EXTRA 1: setup phase (network ON) inside bwrap with $HOME hidden ------
# Network-on is proven by the net-namespace id being unchanged inside; the
# sentinel file planted in the real $HOME must be invisible under a tmpfs
# mounted over $HOME.
setup_hidden="no"
if [ -n "${HOME:-}" ] && [ "$HOME" != "/" ] && [ -d "$HOME" ] && command -v bwrap >/dev/null 2>&1; then
  sentinel="$HOME/.skott-probe-sentinel"
  if printf 'probe-secret\n' > "$sentinel" 2>/dev/null; then
    outside_net="$(readlink /proc/self/ns/net 2>/dev/null || true)"
    # shellcheck disable=SC2016  # $1 is the inner sh argument, by design
    inner="$(timeout 30 bwrap --ro-bind / / --dev /dev --proc /proc \
      --tmpfs "$HOME" --tmpfs /tmp --clearenv \
      --setenv HOME /nonexistent-home --setenv PATH /usr/bin:/bin \
      /bin/sh -c 'test ! -e "$1/.skott-probe-sentinel" && readlink /proc/self/ns/net' \
      sh "$HOME" 2>/dev/null)"
    rm -f "$sentinel"
    if [ -n "$outside_net" ] && [ "$inner" = "$outside_net" ]; then
      setup_hidden="yes"
    fi
  fi
fi
printf 'EXTRA\tsetup_home_hidden\t%s\n' "$setup_hidden"

# --- EXTRA 2: private loopback bind+connect inside --unshare-net -----------
loopback="no"
cat > "$SCRATCH/loopback_probe.py" <<'PYEOF'
import fcntl, socket, struct, sys
# A fresh net namespace has lo down; bring it up (iproute2 may be absent).
try:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    ifreq = struct.pack("16sH", b"lo", 0x1 | 0x40)  # IFF_UP|IFF_RUNNING
    fcntl.ioctl(s, 0x8914, ifreq.ljust(32, b"\0"))  # SIOCSIFFLAGS
    s.close()
except OSError:
    pass
srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
srv.settimeout(5)
srv.bind(("127.0.0.1", 0))
srv.listen(1)
port = srv.getsockname()[1]
cli = socket.create_connection(("127.0.0.1", port), timeout=5)
conn, _ = srv.accept()
cli.sendall(b"probe")
data = conn.recv(5)
srv.close(); cli.close(); conn.close()
sys.exit(0 if data == b"probe" else 1)
PYEOF
if command -v bwrap >/dev/null 2>&1 && command -v python3 >/dev/null 2>&1; then
  if timeout 30 bwrap --unshare-net --ro-bind / / --dev /dev --proc /proc \
      --tmpfs /tmp --ro-bind "$SCRATCH" "$SCRATCH" --clearenv \
      --setenv PATH /usr/bin:/bin --setenv HOME /nonexistent-home \
      python3 "$SCRATCH/loopback_probe.py" 2>/dev/null; then
    loopback="yes"
  fi
fi
printf 'EXTRA\tloopback_bind_connect\t%s\n' "$loopback"

# --- BUILD role (r38): Bazel smoke build of //tests/programs/cat:cat -------
# Inside `bwrap --unshare-net`: warm output_user_root bound read-write, the
# pinned compiler tree (/data/skott/src) bound read-only, the skott-owned
# work copy bound read-write (Bazel writes its bazel-* symlinks there).
# Try Bazel's own sandbox first, then --spawn_strategy=local. The pre-built
# gate server is shut down first so the server (which executes local actions)
# is born inside the sandbox net namespace, and shut down again afterwards.
if [ "$ROLE" = "build" ]; then
  flag_ok="none"; rc_default=""; rc_local=""
  COMPILER_CACHE="/data/skott/src"
  run_build() {  # $1=label $2=extra bazel flag (may be empty)
    log="$SCRATCH/build-$1.log"
    # shellcheck disable=SC2016,SC2086  # inner sh args; $2 is flag-or-empty and must split
    timeout "$BUILD_TIMEOUT" bwrap --unshare-net --ro-bind / / \
      --dev /dev --proc /proc --tmpfs /tmp --tmpfs /dev/shm \
      --bind "$WS" "$WS" \
      --bind "$BROOT" "$BROOT" \
      --bind "$GHOME" "$GHOME" \
      --ro-bind "$COMPILER_CACHE" "$COMPILER_CACHE" \
      --clearenv \
      --setenv HOME "$GHOME" --setenv USER skott --setenv LOGNAME skott \
      --setenv LANG C.UTF-8 --setenv TMPDIR /tmp \
      --setenv PATH /data/skott/toolchain/bin:/data/skott/toolchain/cargo/bin:/usr/local/bin:/usr/bin:/bin \
      /bin/sh -c 'cd "$1" && shift && exec nice -n 15 taskset -c 0-23 "$@"' \
      sh "$WS" "$BAZEL" --output_user_root="$BROOT" build //tests/programs/cat:cat $2 \
      > "$log" 2>&1
    return $?
  }
  if [ -x "$BAZEL" ] && [ -d "$WS" ] && [ -d "$BROOT" ]; then
    nice -n 15 "$BAZEL" --output_user_root="$BROOT" shutdown >/dev/null 2>&1 || true
    run_build default ""; rc_default=$?
    if [ "$rc_default" = "0" ]; then
      flag_ok="default(bazel-sandbox)"
    else
      run_build local "--spawn_strategy=local"; rc_local=$?
      if [ "$rc_local" = "0" ]; then flag_ok="--spawn_strategy=local"; fi
    fi
    nice -n 15 "$BAZEL" --output_user_root="$BROOT" shutdown >/dev/null 2>&1 || true
  else
    rc_default="no-bazel-or-tree"
  fi
  printf 'BUILD\t%s\t%s\t%s\n' "$flag_ok" "${rc_default:-skipped}" "${rc_local:-skipped}"
  exit 0
fi

# --- RUN role (r141): prebuilt cat ELF copied from r38, inside --unshare-net
run_ok="no"; run_rc="missing"
if [ -x "$CAT_ELF" ]; then
  out="$SCRATCH/cat.out"
  printf 'bwrap-probe-ok\n' | timeout 30 bwrap --unshare-net --ro-bind / / \
    --dev /dev --proc /proc --tmpfs /tmp --ro-bind "$CAT_ELF" "$CAT_ELF" \
    --clearenv --setenv PATH /usr/bin:/bin --setenv HOME /nonexistent-home \
    "$CAT_ELF" > "$out" 2>"$SCRATCH/cat.err"
  run_rc=$?
  if [ "$run_rc" = "0" ] && [ "$(cat "$out" 2>/dev/null)" = "bwrap-probe-ok" ]; then
    run_ok="yes"
  fi
fi
printf 'RUN\t%s\t%s\n' "$run_ok" "$run_rc"
exit 0
