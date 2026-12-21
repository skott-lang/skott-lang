#!/bin/bash
# Fetch the pinned upstream Rattle originals (corpus/originals.lock) into the
# sha256-verified cache ~/.cache/skott/originals/<rev>/ — never into git.
# A cached file whose sha256 differs from the lock (tamper/corruption) makes
# this script exit non-zero BEFORE anything is fetched or overwritten; delete
# the cache dir to heal. Downloaded files are verified against the lock
# before they are moved into place.
# Usage: scripts/fetch-originals.sh [--verify-only]
# Env: SKOTT_ORIGINALS_CACHE override cache dir; SKOTT_ORIGINALS_SRC = a local
# checkout root containing rattle/tests/first_programs/... (e.g. on r38:
# /data/skott/src) to copy from instead of downloading.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOCK="$ROOT/corpus/originals.lock"
REV="$(grep -E '^[[:space:]]*rev[[:space:]]*=' "$ROOT/skott.toml" | head -1 | sed -E 's/.*"([^"]+)".*/\1/')"
[ -n "$REV" ] || { echo "fetch-originals: no [compiler] rev in skott.toml" >&2; exit 1; }
CACHE="${SKOTT_ORIGINALS_CACHE:-$HOME/.cache/skott/originals/$REV}"
REPO_URL="https://github.com/anthropics/rattle"
VERIFY_ONLY=0; [ "${1:-}" = "--verify-only" ] && VERIFY_ONLY=1

sha256_of() {
  # sha256sum on Linux; shasum -a 256 on macOS (no coreutils by default).
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1;
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

fail() { echo "[fetch-originals] $*" >&2; exit 1; }

# Pass 1: verify whatever is already cached (tamper check fails closed).
missing=0
while IFS="$(printf '\t')" read -r want path; do
  case "$want" in ''|'#'*) continue;; esac
  f="$CACHE/$path"
  if [ -f "$f" ]; then
    got="$(sha256_of "$f")"
    [ "$got" = "$want" ] || fail "sha256 mismatch for $path (cached $got != lock $want); refusing to overwrite — delete $CACHE to heal"
  else
    missing=$((missing+1))
  fi
done < "$LOCK"

if [ "$VERIFY_ONLY" = 1 ]; then
  [ "$missing" = 0 ] || fail "$missing original(s) missing from $CACHE (run without --verify-only)"
  echo "[fetch-originals] cache verified OK: $CACHE"
  exit 0
fi

# Pass 2: fetch what is missing, verify, then place. Network path uses one
# blobless git fetch at the pinned rev + sparse checkout of just the locked
# paths (plus any symlink targets they point at, followed with cp -L) — a
# raw per-file download cannot follow a git symlink entry.
TMP=""
cleanup() { [ -n "$TMP" ] && rm -rf "$TMP"; }
trap cleanup EXIT
prepare_src() {
  if [ -n "${SKOTT_ORIGINALS_SRC:-}" ]; then return 0; fi
  command -v git >/dev/null || fail "git is required to fetch originals (or set SKOTT_ORIGINALS_SRC)"
  TMP="$(mktemp -d)"
  git -C "$TMP" init -q
  git -C "$TMP" remote add origin "$REPO_URL.git"
  git -C "$TMP" fetch -q --depth 1 --filter=blob:none origin "$REV" || fail "git fetch at rev $REV failed"
  local dirs=() p mode target resolved
  while IFS="$(printf '\t')" read -r _ p; do
    case "$p" in ''|'#'*) continue;; esac
    dirs+=("$(dirname "$p")")
    mode="$(git -C "$TMP" ls-tree "$REV" -- "$p" | awk '{print $1}')"
    if [ "$mode" = "120000" ]; then
      target="$(git -C "$TMP" show "$REV:$p")"
      resolved="$(python3 -c 'import os,sys; print(os.path.normpath(os.path.join(sys.argv[1], sys.argv[2])))' "$(dirname "$p")" "$target")"
      dirs+=("$(dirname "$resolved")")
      echo "[fetch-originals] $p is a git symlink -> $resolved (following)"
    fi
  done < "$LOCK"
  git -C "$TMP" sparse-checkout init --cone
  # shellcheck disable=SC2086
  git -C "$TMP" sparse-checkout set "${dirs[@]}"
  git -C "$TMP" checkout -q "$REV" || fail "git checkout of sparse originals failed"
}
prepare_src
while IFS="$(printf '\t')" read -r want path; do
  case "$want" in ''|'#'*) continue;; esac
  f="$CACHE/$path"
  [ -f "$f" ] && continue
  mkdir -p "$(dirname "$f")"
  tmp="$f.tmp.$$"
  if [ -n "${SKOTT_ORIGINALS_SRC:-}" ]; then
    cp -L "$SKOTT_ORIGINALS_SRC/$path" "$tmp" || fail "cannot copy $path from SKOTT_ORIGINALS_SRC=$SKOTT_ORIGINALS_SRC"
  else
    cp -L "$TMP/$path" "$tmp" || fail "cannot read $path from the pinned checkout"
  fi
  got="$(sha256_of "$tmp")"
  if [ "$got" != "$want" ]; then rm -f "$tmp"; fail "downloaded $path sha256 $got != lock $want"; fi
  mv "$tmp" "$f"
  echo "[fetch-originals] fetched $path"
done < "$LOCK"

echo "[fetch-originals] cache complete and verified: $CACHE"
