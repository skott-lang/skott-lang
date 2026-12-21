#!/bin/bash
# build-package.sh -- E07-S03 AC6: pack SkottLang.Json.
#
# Usage: build-package.sh <libskott_json.so> [out-dir]
# Copies the .so (built on r38 via the scripts/build-so.sh shape)
# into the linux-x64 RID asset location, packs with `dotnet pack`,
# and verifies the .nupkg contains the .so under
# runtimes/linux-x64/native/ plus the README wording. Runs where a
# .NET SDK is installed (recorded run host: r141). Package only --
# publishing to nuget.org is a later story.
set -euo pipefail

if [ $# -lt 1 ]; then echo "usage: build-package.sh <libskott_json.so> [out-dir]" >&2; exit 3; fi
SO="$1"
HERE="$(cd "$(dirname "$0")" && pwd)"
PROJ="$HERE/SkottLang.Json/SkottLang.Json.csproj"
DEST_DIR="$HERE/SkottLang.Json/runtimes/linux-x64/native"
OUT_DIR="${2:-$HERE/out}"

[ -f "$SO" ] || { echo "build-package: no such .so: $SO" >&2; exit 3; }
command -v dotnet >/dev/null || { echo "build-package: dotnet not on PATH (install a .NET SDK; see gate doc)" >&2; exit 3; }
command -v unzip >/dev/null || { echo "build-package: unzip not on PATH" >&2; exit 3; }

mkdir -p "$DEST_DIR" "$OUT_DIR"
cp "$SO" "$DEST_DIR/libskott_json.so"

# Delete any stale package first: verification below must inspect
# the artifact this run packed, never an older glob match.
rm -f "$OUT_DIR"/*.nupkg

echo "build-package: dotnet --version: $(dotnet --version)"
dotnet pack "$PROJ" -c Release -o "$OUT_DIR"

set -- "$OUT_DIR"/*.nupkg
if [ $# -ne 1 ] || [ ! -f "$1" ]; then
  echo "build-package: FAIL expected exactly one .nupkg in $OUT_DIR after pack, found $#" >&2
  exit 1
fi
NUPKG="$1"
echo "build-package: listing $NUPKG"
unzip -l "$NUPKG" | tee "$OUT_DIR/nupkg-listing.txt"
unzip -l "$NUPKG" | grep -q "runtimes/linux-x64/native/libskott_json.so" \
  || { echo "build-package: FAIL native asset missing from nupkg" >&2; exit 1; }

TMPD="$(mktemp -d)"
trap 'rm -rf "$TMPD"' EXIT
unzip -q "$NUPKG" -d "$TMPD"
grep -q "linux-x64 (glibc) only" "$TMPD/README.md" \
  || { echo "build-package: FAIL README label missing" >&2; exit 1; }
grep -q "2.35" "$TMPD/README.md" \
  || { echo "build-package: FAIL README glibc floor missing" >&2; exit 1; }
grep -q "x86-64-v3" "$TMPD/README.md" \
  || { echo "build-package: FAIL README x86-64-v3 assumption missing" >&2; exit 1; }
grep -q "kernel >= 6.18" "$TMPD/README.md" \
  || { echo "build-package: FAIL README kernel assumption missing" >&2; exit 1; }

echo "build-package: NUPKG_VERIFIED $NUPKG"
