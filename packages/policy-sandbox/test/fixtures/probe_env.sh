#!/bin/sh
# AC3 native probe: the planted secret and SSH_AUTH_SOCK must be absent
# (--clearenv + allow-list only). Exit 0 = both absent.
set -u
fail=0
if [ -n "${SKOTT_TEST_SECRET:-}" ]; then
  echo "SECRET_PRESENT unexpectedly"
  fail=1
else
  echo "SECRET_ABSENT"
fi
if [ -n "${SSH_AUTH_SOCK:-}" ]; then
  echo "SSH_AUTH_SOCK_PRESENT unexpectedly"
  fail=1
else
  echo "SSH_AUTH_SOCK_ABSENT"
fi
echo "ENV_BEGIN"
env | sort
echo "ENV_END"
exit "$fail"
