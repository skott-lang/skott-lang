#!/bin/bash
# Spike S1: can we bootstrap the Rattle compiler on r38 (192.168.1.40) and prove+run a hello program?
# Pass: build/rattle exists AND `echo hello | bazel run //tests/programs/cat` prints hello.
# Bazelisk is pinned to v1.31.0 (the version measured on r38 for the SPK1 gate; see docs/gates/M0-spk1.md).
# Set REV=<40-hex> to pin the checkout to an exact commit instead of the clone-time default HEAD.
set -uo pipefail
ROOT=/data/skott
BAZELISK_VERSION=v1.31.0
export RUSTUP_HOME=$ROOT/toolchain/rustup CARGO_HOME=$ROOT/toolchain/cargo
export PATH=$ROOT/toolchain/bin:$CARGO_HOME/bin:$PATH
mark(){ echo "=== $(date -Is) $*"; }
step(){ mark "BEGIN $1"; shift; "$@"; rc=$?; mark "END rc=$rc"; [ $rc -eq 0 ] || { echo "S1 DONE FAIL"; exit $rc; }; }
mkdir -p $ROOT/toolchain/bin && cd $ROOT
mark "host $(hostname) nproc=$(nproc) load=$(cut -d' ' -f1-3 /proc/loadavg)"
[ -x $CARGO_HOME/bin/rustup ] || step rustup bash -c 'curl -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path --default-toolchain none'
[ -x $ROOT/toolchain/bin/bazel ] || step bazelisk bash -c "curl -sSfL -o $ROOT/toolchain/bin/bazel https://github.com/bazelbuild/bazelisk/releases/download/$BAZELISK_VERSION/bazelisk-linux-amd64 && chmod +x $ROOT/toolchain/bin/bazel"
[ -d $ROOT/src/.git ] || step clone git clone --depth 1 https://github.com/anthropics/rattle.git $ROOT/src
if [ -n "${REV:-}" ]; then
  step pin-rev git -C $ROOT/src fetch --depth 1 origin "$REV"
  step checkout-rev git -C $ROOT/src checkout --detach "$REV"
fi
mark "rev $(git -C $ROOT/src rev-parse HEAD)"
cd $ROOT/src/antt && step musl-target rustup target add x86_64-unknown-linux-musl
cd $ROOT/src/rattle
step bootstrap nice -n 15 taskset -c 0-23 ./bootstrap.sh
ls -la build/rattle
mark "BEGIN hello"
out=$(echo hello | nice -n 15 taskset -c 0-23 bazel --output_user_root=$ROOT/bazel-root run //tests/programs/cat 2>$ROOT/hello.err); rc=$?
tail -20 $ROOT/hello.err
mark "END hello rc=$rc out=[$out]"
[ "$out" = "hello" ] && echo "S1 DONE PASS" || echo "S1 DONE FAIL"
