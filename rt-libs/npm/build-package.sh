#!/bin/bash
# build-package.sh -- E07-S04 AC4: pack @skott-lang/json.
#
# Usage: build-package.sh <libskott_json.so> [out-dir]
# Copies the .so (built on r38 via the scripts/build-so.sh shape)
# into native/, packs with `npm pack`, and verifies the tarball
# contains the .so, dist/index.js, README wording, NOTICE and the
# exact-pinned koffi dependency -- and no test-data. Runs where
# npm is installed (recorded run host: r141). Package only --
# publishing to npm is a later story (licence scan first).
set -euo pipefail

if [ $# -lt 1 ]; then echo "usage: build-package.sh <libskott_json.so> [out-dir]" >&2; exit 3; fi
SO="$1"
HERE="$(cd "$(dirname "$0")" && pwd)"
DEST_DIR="$HERE/native"
OUT_DIR="${2:-$HERE/out}"

[ -f "$SO" ] || { echo "build-package: no such .so: $SO" >&2; exit 3; }
# The input must be ELF64 x86-64 (little-endian e_machine=62):
# a text file or another architecture's binary must never pack
# as a verified linux-x64 asset. Header bytes: magic 7f454c46,
# EI_CLASS=02 (64-bit), e_machine=3e00 at offset 18.
command -v od >/dev/null || { echo "build-package: od not on PATH" >&2; exit 3; }
ELF_MAGIC="$(dd if="$SO" bs=1 count=4 2>/dev/null | od -An -tx1 | tr -d ' \n')"
ELF_CLASS="$(dd if="$SO" bs=1 skip=4 count=1 2>/dev/null | od -An -tx1 | tr -d ' \n')"
ELF_MACHINE="$(dd if="$SO" bs=1 skip=18 count=2 2>/dev/null | od -An -tx1 | tr -d ' \n')"
if [ "$ELF_MAGIC" != "7f454c46" ] || [ "$ELF_CLASS" != "02" ] || [ "$ELF_MACHINE" != "3e00" ]; then
  echo "build-package: FAIL $SO is not ELF64 x86-64 (magic=$ELF_MAGIC class=$ELF_CLASS machine=$ELF_MACHINE, want 7f454c46/02/3e00)" >&2
  exit 1
fi
command -v npm >/dev/null || { echo "build-package: npm not on PATH" >&2; exit 3; }
command -v tar >/dev/null || { echo "build-package: tar not on PATH" >&2; exit 3; }
[ -x "$HERE/node_modules/.bin/tsc" ] || { echo "build-package: typescript not installed in $HERE (run npm ci first)" >&2; exit 3; }

mkdir -p "$DEST_DIR" "$OUT_DIR"
cp "$SO" "$DEST_DIR/libskott_json.so"

# Build the shipped JS from src/ (fail closed if dist is stale-absent).
(cd "$HERE" && npm run build --silent)

# Delete any stale tarball first: verification below must inspect
# the artifact this run packed, never an older glob match.
rm -f "$OUT_DIR"/*.tgz

echo "build-package: npm --version: $(npm --version)"
(cd "$HERE" && npm pack --pack-destination "$OUT_DIR" >/dev/null)

set -- "$OUT_DIR"/*.tgz
if [ $# -ne 1 ] || [ ! -f "$1" ]; then
  echo "build-package: FAIL expected exactly one .tgz in $OUT_DIR after pack, found $#" >&2
  exit 1
fi
TGZ="$1"
echo "build-package: listing $TGZ"
tar -tzf "$TGZ" | tee "$OUT_DIR/tarball-listing.txt"
for want in "package/native/libskott_json.so" "package/dist/index.js" "package/dist/index.d.ts" "package/README.md" "package/NOTICE" "package/package.json"; do
  grep -qx "$want" "$OUT_DIR/tarball-listing.txt" \
    || { echo "build-package: FAIL $want missing from tarball" >&2; exit 1; }
done
if grep -q "test-data" "$OUT_DIR/tarball-listing.txt"; then
  echo "build-package: FAIL test-data leaked into tarball" >&2; exit 1
fi
if grep -q "package/test/" "$OUT_DIR/tarball-listing.txt"; then
  echo "build-package: FAIL test/ leaked into tarball" >&2; exit 1
fi

TMPD="$(mktemp -d)"
trap 'rm -rf "$TMPD"' EXIT
tar -xzf "$TGZ" -C "$TMPD"
grep -q "linux-x64 (glibc) only" "$TMPD/package/README.md" \
  || { echo "build-package: FAIL README label missing" >&2; exit 1; }
grep -q "2.35" "$TMPD/package/README.md" \
  || { echo "build-package: FAIL README glibc floor missing" >&2; exit 1; }
grep -q "x86-64-v3" "$TMPD/package/README.md" \
  || { echo "build-package: FAIL README x86-64-v3 assumption missing" >&2; exit 1; }
grep -q "kernel >= 6.18" "$TMPD/package/README.md" \
  || { echo "build-package: FAIL README kernel assumption missing" >&2; exit 1; }
grep -q '"koffi": "2.16.4"' "$TMPD/package/package.json" \
  || { echo "build-package: FAIL koffi exact pin missing from packed package.json" >&2; exit 1; }
grep -q "MIT" "$TMPD/package/NOTICE" \
  || { echo "build-package: FAIL koffi MIT notice missing" >&2; exit 1; }

SIZE="$(wc -c < "$TGZ" | tr -d ' ')"
echo "build-package: TARBALL_VERIFIED $TGZ size_bytes=$SIZE"
