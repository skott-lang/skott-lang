#!/bin/sh
# AC3 native probe: writes to /etc and to $HOME must FAIL inside the
# sandbox, and a sentinel planted in the real $HOME must be invisible
# ($HOME is tmpfs-hidden; HOME points at /nonexistent-home).
# $1 = real home dir (sentinel location). Exit 0 = all denials observed.
set -u
fail=0

if touch /etc/skott-probe-want-fail 2>/dev/null; then
  echo "ETC_WRITE_ALLOWED unexpectedly"
  rm -f /etc/skott-probe-want-fail
  fail=1
else
  echo "ETC_WRITE_DENIED"
fi

if touch "$HOME/skott-probe-want-fail" 2>/dev/null; then
  echo "HOME_WRITE_ALLOWED unexpectedly"
  rm -f "$HOME/skott-probe-want-fail"
  fail=1
else
  echo "HOME_WRITE_DENIED"
fi

if [ -n "${1:-}" ] && [ -e "$1/.skott-probe-sentinel" ]; then
  echo "SENTINEL_VISIBLE unexpectedly"
  fail=1
else
  echo "SENTINEL_HIDDEN"
fi

exit "$fail"
