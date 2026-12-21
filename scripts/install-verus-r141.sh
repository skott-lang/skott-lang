#!/bin/bash
# E05-S03 (AC1/AC6): install the pinned Verus release + its required Rust
# toolchain on the benchmark RUN host r141, as user `skott` (never root).
#
# Layout (neither arm ever sees the other's toolchain root):
#   Verus release : /data/skott-run/verus/<version>/verus-x86-linux/
#   Rust toolchain: RUSTUP_HOME=/data/skott-run/verus-rustup/rustup
#                   CARGO_HOME=/data/skott-run/verus-rustup/cargo
# The Rattle toolchain keeps its own roots (on the build host r38); this
# script exports RUSTUP_HOME/CARGO_HOME for itself only and passes
# `--no-modify-path`, so the skott user's shell profile is untouched.
#
# The Verus version pin is the release tag; version.json inside the zip
# (and rust-toolchain.toml at that tag) pins Rust 1.100.1-x86_64-unknown-
# linux-gnu with components rustc-dev/rustfmt/llvm-tools. The zip sha256
# below is the checksum of the official github.com/verus-lang/verus
# release asset; the script refuses to unpack a mismatch.
#
# Run on r141 go: scp scripts/install-verus-r141.sh skott@192.168.1.141:/tmp/
#   ssh skott@192.168.1.141 'nice -n 15 bash /tmp/install-verus-r141.sh'
# The zip is fetched from GitHub on r141 and sha256-verified before use;
# an already-downloaded copy at $VERUS_ZIP (if set) is verified the same way.
set -euo pipefail

VERUS_VERSION="0.2026.12.20.7c69201"
VERUS_TAG="release/${VERUS_VERSION}"
VERUS_ZIP_NAME="verus-${VERUS_VERSION}-x86-linux.zip"
VERUS_ZIP_SHA256="eadaef1792343e7bb8c220d63411d228d898085f5a66bca79e15754cf443b365"
VERUS_URL="https://github.com/verus-lang/verus/releases/download/${VERUS_TAG}/${VERUS_ZIP_NAME}"
RUST_TOOLCHAIN="1.100.1-x86_64-unknown-linux-gnu"

# Roots are env-overridable (SKOTT_VERUS_ROOT / SKOTT_VERUS_RUSTUP_ROOT)
# so scripts/r38-gate.test.sh can exercise the fail-closed branches
# against a temp tree without touching /data/skott-run.
VERUS_ROOT="${SKOTT_VERUS_ROOT:-/data/skott-run/verus/${VERUS_VERSION}}"
VERUS_BIN_DIR="${VERUS_ROOT}/verus-x86-linux"
RUSTUP_ROOT="${SKOTT_VERUS_RUSTUP_ROOT:-/data/skott-run/verus-rustup}"
export RUSTUP_HOME="${RUSTUP_ROOT}/rustup"
export CARGO_HOME="${RUSTUP_ROOT}/cargo"

if [ "$(id -u)" = "0" ]; then
  echo "install-verus-r141: refusing to run as root" >&2
  exit 4
fi
if [ "$(id -un)" != "skott" ]; then
  echo "install-verus-r141: must run as user skott (got $(id -un))" >&2
  exit 4
fi

mkdir -p "$VERUS_ROOT" "$RUSTUP_HOME" "$CARGO_HOME"

ZIP="${VERUS_ZIP:-/tmp/${VERUS_ZIP_NAME}}"
if [ ! -f "$ZIP" ]; then
  echo "--- downloading $VERUS_URL"
  nice -n 15 curl -fsSL --retry 3 -o "$ZIP" "$VERUS_URL"
fi
got="$(sha256sum "$ZIP" | cut -d' ' -f1)"
if [ "$got" != "$VERUS_ZIP_SHA256" ]; then
  echo "install-verus-r141: zip sha256 mismatch (got $got want $VERUS_ZIP_SHA256); refusing to unpack" >&2
  exit 3
fi
echo "zip sha256 OK: $got"

if [ ! -x "$VERUS_BIN_DIR/verus" ]; then
  echo "--- unpacking Verus $VERUS_VERSION into $VERUS_ROOT"
  nice -n 15 python3 -c 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$ZIP" "$VERUS_ROOT"
  chmod +x "$VERUS_BIN_DIR/verus" "$VERUS_BIN_DIR/rust_verify" "$VERUS_BIN_DIR/z3" "$VERUS_BIN_DIR/cargo-verus" 2>/dev/null || true
fi

if ! command -v rustup >/dev/null 2>&1 || [ ! -x "$CARGO_HOME/bin/rustup" ]; then
  echo "--- rustup-init into RUSTUP_HOME=$RUSTUP_HOME (profile minimal, no path modification)"
  # rustup-init dispatches on argv[0]: the file MUST be named rustup-init
  # (a bare mktemp name is treated as a proxy name and refused).
  TMPINIT="$(mktemp -d)/rustup-init"
  nice -n 15 curl -fsSL --retry 3 -o "$TMPINIT" https://static.rust-lang.org/rustup/dist/x86_64-unknown-linux-gnu/rustup-init
  chmod +x "$TMPINIT"
  nice -n 15 "$TMPINIT" -y --no-modify-path --profile minimal --default-toolchain none
  rm -f "$TMPINIT"
fi
export PATH="$CARGO_HOME/bin:$PATH"

echo "--- installing Rust toolchain $RUST_TOOLCHAIN (+ rustc-dev, rustfmt, llvm-tools)"
nice -n 15 rustup toolchain install "$RUST_TOOLCHAIN" \
  --component rustc-dev --component rustfmt --component llvm-tools --profile minimal

echo "--- versions and checksums"
"$VERUS_BIN_DIR/verus" --version || true
"$VERUS_BIN_DIR/z3" --version || true
"$CARGO_HOME/bin/rustc" +1.100.1 --version --verbose || rustc +1.100.1 --version --verbose
for f in "$VERUS_BIN_DIR/verus" "$VERUS_BIN_DIR/z3" "$VERUS_BIN_DIR/rust_verify"; do
  printf 'sha256 %s %s\n' "$(sha256sum "$f" | cut -d' ' -f1)" "$f"
done
RUSTC_BIN="$(rustc +1.100.1 --print sysroot)/bin/rustc"
printf 'sha256 %s %s\n' "$(sha256sum "$RUSTC_BIN" | cut -d' ' -f1)" "$RUSTC_BIN"
echo "install-verus-r141: OK (RUSTUP_HOME=$RUSTUP_HOME CARGO_HOME=$CARGO_HOME VERUS_BIN_DIR=$VERUS_BIN_DIR)"
