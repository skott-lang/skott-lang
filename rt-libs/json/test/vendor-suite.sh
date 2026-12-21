#!/bin/bash
# Vendor the nst/JSONTestSuite RFC 8259 conformance corpus into
# rt-libs/json/test-data/json-testsuite/ at a pinned commit.
# Fails closed: any fetch or sha256 mismatch exits nonzero and no
# substitute corpus is used (E07-S02 AC2: if the suite cannot be
# fetched at the pin, the story is blocked).
#
# pin: commit 1ef36fa01286573e846ac449e8683f8833c5b26a
# recorded sha256: MANIFEST_SHA256 below = sha256 of the sorted
# `<file-sha256>  <name>` lines of the vendored *.json files
# (sha256sum output hashed again). Recompute with --verify.
# Licence: MIT (see test-data/json-testsuite/LICENSE), test-only.
#
# Usage: vendor-suite.sh [--verify]
set -euo pipefail

PIN="1ef36fa01286573e846ac449e8683f8833c5b26a"
MANIFEST_SHA256="abc15ec8c3df7ff6fa771b051a8950012403b241af2688e82374e0bcafcdd21c"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/test-data/json-testsuite"

manifest_hash() {
  (cd "$DEST" && LC_ALL=C sha256sum ./*.json | sed 's|  \./|  |' | LC_ALL=C sort -k2 | sha256sum | cut -d' ' -f1)
}

if [ "${1:-}" = "--verify" ]; then
  [ -d "$DEST" ] || { echo "vendor-suite: $DEST missing" >&2; exit 1; }
  got="$(manifest_hash)"
  if [ "$got" != "$MANIFEST_SHA256" ]; then
    echo "vendor-suite: MANIFEST MISMATCH got=$got want=$MANIFEST_SHA256" >&2
    exit 1
  fi
  echo "vendor-suite: verify OK manifest=$MANIFEST_SHA256 files=$(ls "$DEST"/*.json | wc -l)"
  exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
echo "vendor-suite: fetching nst/JSONTestSuite@$PIN"
curl -fsSL -o "$TMP/suite.tar.gz" \
  "https://github.com/nst/JSONTestSuite/archive/$PIN.tar.gz" || {
  echo "vendor-suite: FETCH FAILED at pin $PIN (story blocked, no substitute)" >&2; exit 1; }
mkdir -p "$TMP/x"
tar -xzf "$TMP/suite.tar.gz" -C "$TMP/x" || { echo "vendor-suite: extract failed" >&2; exit 1; }
SRC="$TMP/x/JSONTestSuite-$PIN/test_parsing"
[ -d "$SRC" ] || { echo "vendor-suite: test_parsing missing in archive" >&2; exit 1; }
rm -rf "$DEST"
mkdir -p "$DEST"
cp "$SRC"/*.json "$DEST"/
cp "$TMP/x/JSONTestSuite-$PIN/LICENSE" "$DEST/LICENSE"
got="$(manifest_hash)"
if [ "$got" != "$MANIFEST_SHA256" ]; then
  echo "vendor-suite: MANIFEST MISMATCH got=$got want=$MANIFEST_SHA256" >&2
  exit 1
fi
echo "vendor-suite: OK pin=$PIN manifest=$MANIFEST_SHA256 files=$(ls "$DEST"/*.json | wc -l)"
