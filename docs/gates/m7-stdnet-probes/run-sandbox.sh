#!/bin/bash
# E09-S01: run the stdnet probe binaries on r141 inside ONE bwrap sandbox
# invocation shape per binary: --unshare-net (network off, private loopback
# netns), the same mechanism as scripts/probe-bwrap.sh / the policy sandbox.
# No policy relaxation, no new tier, no CAP_NET_ADMIN: loopback delivery to
# a bound 127.0.0.1 socket works with lo down (M2-bwrap finding).
# Usage (on r141, as skott): bash run-sandbox.sh /data/skott-run/stdnet
set -uo pipefail
DIR="${1:?usage: run-sandbox.sh <binaries-dir>}"
for name in p1_bind p2_listen p3_accept p4_read_write p5_connect p6_proved_unconfined p7_axiom_c p8_nonloopback; do
  bin="$DIR/$name"
  [ -x "$bin" ] || { echo "RESULT $name MISSING exit=127"; continue; }
  out="$(timeout 20 bwrap --unshare-net --unshare-pid --unshare-ipc --unshare-user \
    --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --tmpfs /dev/shm \
    --clearenv --cap-drop ALL --die-with-parent --new-session \
    --setenv PATH /usr/local/bin:/usr/bin:/bin --setenv TMPDIR /tmp \
    -- "$bin" 2>&1)"
  rc=$?
  echo "RESULT $name exit=$rc out=$(printf '%s' "$out" | head -3 | tr '\n' ' ')"
done
