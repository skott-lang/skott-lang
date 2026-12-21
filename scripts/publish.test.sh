#!/usr/bin/env bash
# publish.test.sh — regression test for the fail-closed scan in publish.sh.
#
# Builds throwaway repos and runs publish.sh --dry-run on them:
#   bad  repo: a secret committed then removed (history-only leak), an
#              .env.local path, a second AKIA-shaped value next to the one
#              exempt fixture, and persona/home bytes inside a binary blob
#              -> scan must FAIL and name every mechanism.
#   clean repo: only the exact exempt AKIA fixture, an .env.example, and a
#              benign binary blob -> scan must pass with 0 hits; a >5 MB
#              jeeves/train/data/pairs.jsonl in history is cut by the filter.
#
# All hunted literals below are assembled at runtime from pieces, so this
# file itself stays clean under the very scan it tests (no contiguous
# secret shape, persona word, or absolute home path in its own bytes).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PUBLISH="$ROOT/scripts/publish.sh"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/skott-publish-test.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

PERSONA='iron'"man"
HOMEP='/Users/'"nutoan"
AKIA_FIX='AKIA'"IOSFODNN7EXAMPLE"
AKIA_BAD='AKIA'"ZZZZZZZZZZZZZZZZ"
SECRET_LINE='api_'"key=AAAAAAAAAAAAAAAA"

mkrepo() {
  git init -q -b main "$1"
  git -C "$1" config user.email "test@example.invalid"
  git -C "$1" config user.name "Tester"
}

commit_all() {
  git -C "$1" add -A
  git -C "$1" commit -q -m "$2"
}

# --- bad repo: every mechanism must be caught -------------------------------
BAD="$TMP/bad"
mkrepo "$BAD"
printf '%s\n' "$SECRET_LINE" > "$BAD/scratch.txt"
printf 'x\0%s\0%s\0y' "$PERSONA" "$HOMEP" > "$BAD/blob.bin"
printf 'BENIGN=1\n' > "$BAD/.env.local"
mkdir -p "$BAD/packages/cli/test"
printf '%s\n%s\n' "$AKIA_FIX" "$AKIA_BAD" > "$BAD/packages/cli/test/cli-surface.test.ts"
commit_all "$BAD" "bad commit one"
rm "$BAD/scratch.txt"
commit_all "$BAD" "bad commit two removes scratch"

set +e
BAD_OUT="$(bash "$PUBLISH" --dry-run "$BAD" 2>&1)"
BAD_RC=$?
set -e
if [ "$BAD_RC" = 0 ]; then
  echo "publish.test: FAIL bad repo passed the scan" >&2
  echo "$BAD_OUT" >&2
  exit 1
fi
for needle in "key=value secret" "persona word" "absolute home path" "AKIA key" ".env" "hit(s)"; do
  case "$BAD_OUT" in
    *"$needle"*) ;;
    *)
      echo "publish.test: FAIL bad-repo scan output lacks: $needle" >&2
      echo "$BAD_OUT" >&2
      exit 1
      ;;
  esac
done
echo "publish.test: bad repo rejected with all mechanisms named"

# --- clean repo: exact fixture + .env.example + benign binary --------------
CLEAN="$TMP/clean"
mkrepo "$CLEAN"
printf '%s\n' "$AKIA_FIX" > "$CLEAN/.keep-fixture"
mkdir -p "$CLEAN/packages/cli/test"
printf '%s\n' "$AKIA_FIX" > "$CLEAN/packages/cli/test/cli-surface.test.ts"
rm "$CLEAN/.keep-fixture"
printf 'EXAMPLE=1\n' > "$CLEAN/.env.example"
printf 'x\0plain-bytes\0y' > "$CLEAN/blob.bin"
# Cut-path case: the training pairs file is >5 MB and was committed once,
# then removed. It must be cut from history, not trip (or pass) the scan.
mkdir -p "$CLEAN/jeeves/train/data"
head -c 5500000 /dev/zero | tr '\0' 'x' > "$CLEAN/jeeves/train/data/pairs.jsonl"
commit_all "$CLEAN" "clean commit"
rm "$CLEAN/jeeves/train/data/pairs.jsonl"
printf 'lock\n' > "$CLEAN/jeeves/train/data/pairs.manifest.json"
commit_all "$CLEAN" "replace training pairs with a manifest"

CLEAN_OUT="$(bash "$PUBLISH" --dry-run "$CLEAN" 2>&1)"
case "$CLEAN_OUT" in
  *"0 hits"*) ;;
  *)
    echo "publish.test: FAIL clean repo scan did not report 0 hits" >&2
    echo "$CLEAN_OUT" >&2
    exit 1
    ;;
esac
echo "publish.test: clean repo passed (0 hits)"
echo "publish.test: OK"
