#!/bin/bash
# E09-S03 outer harness (r141, as skott): run the server, curl and
# the client inside ONE bwrap sandbox invocation (--unshare-net:
# network off, private loopback netns; the same mechanism as
# packages/policy-sandbox buildSandboxArgv and the E09-S01 probes).
# $HOME is hidden under a tmpfs (E09-S01 backlog fix) and the
# binaries dir is bound in after it so it stays visible. The
# inner script's exit code propagates (E09-S01 backlog fix).
# Usage (on r141): bash run-sandbox.sh <binaries-dir> [port] [seed] [count]
set -uo pipefail
DIR="${1:?usage: run-sandbox.sh <binaries-dir> [port] [seed] [count]}"
shift
timeout 1500 bwrap --unshare-net --unshare-pid --unshare-ipc --unshare-user \
  --ro-bind / / --dev /dev --proc /proc --tmpfs "$HOME" --tmpfs /tmp --tmpfs /dev/shm \
  --bind "$DIR" "$DIR" \
  --clearenv --cap-drop ALL --die-with-parent --new-session \
  --setenv PATH /usr/local/bin:/usr/bin:/bin --setenv TMPDIR /tmp \
  --chdir "$DIR" /bin/bash "$DIR/run-in-sandbox.sh" "$DIR" "$@"
rc=$?
echo "SANDBOX_EXIT $rc"
exit "$rc"
