#!/bin/bash
# E09-S01: run the stdnet probe binaries on r141 inside ONE bwrap sandbox
# invocation shape per binary: --unshare-net (network off, private loopback
# netns), the same mechanism as scripts/probe-bwrap.sh / the policy sandbox.
# No policy relaxation, no new tier, no CAP_NET_ADMIN: loopback delivery to
# a bound 127.0.0.1 socket works with lo down (M2-bwrap finding).
# $HOME is hidden under a tmpfs and the binaries dir is bound in
# after it (E09-S03 backlog fix); any probe failure makes this
# script exit nonzero (exit-code propagation, E09-S03 backlog fix).
# Usage (on r141, as skott): bash run-sandbox.sh /data/skott-run/stdnet
set -uo pipefail
DIR="${1:?usage: run-sandbox.sh <binaries-dir>}"
fail=0
for name in p1_bind p2_listen p3_accept p4_read_write p5_connect p6_proved_unconfined p7_axiom_c p8_nonloopback; do
  bin="$DIR/$name"
  if [ ! -x "$bin" ]; then
    echo "RESULT $name MISSING exit=127"
    fail=1
    continue
  fi
  out="$(timeout 20 bwrap --unshare-net --unshare-pid --unshare-ipc --unshare-user \
    --ro-bind / / --dev /dev --proc /proc --tmpfs "$HOME" --tmpfs /tmp --tmpfs /dev/shm \
    --bind "$DIR" "$DIR" \
    --clearenv --cap-drop ALL --die-with-parent --new-session \
    --setenv PATH /usr/local/bin:/usr/bin:/bin --setenv TMPDIR /tmp \
    -- "$bin" 2>&1)"
  rc=$?
  echo "RESULT $name exit=$rc out=$(printf '%s' "$out" | head -3 | tr '\n' ' ')"
  # p7_axiom_c exits 42 by design (its main returns 42); every
  # other probe must exit 0.
  if [ "$name" = p7_axiom_c ]; then
    [ "$rc" = 42 ] || fail=1
  else
    [ "$rc" = 0 ] || fail=1
  fi
done
exit "$fail"
