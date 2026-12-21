#!/bin/bash
# build-so.sh -- E07-S01 shared-object recipe (SPK9 step 0).
#
# Builds a loadable .so from two authored probe crates following the
# upstream tests/ffi/images shape:
#   core/     proved rattle_library (target skott_probe_core; the name
#             "core" is already owned by upstream //library/core, and a
#             crate id is its target name, so the dir is core/ but the
#             target is skott_probe_core)
#   exports/  proved=False rattle_library depending on core, exported
#             via rattle_exports, linked as a shared cc_binary image,
#             then rattle_join -- the join step. No theorem covers the
#             joined result (upstream rules.bzl says so verbatim).
#
# Every compiler/complier-adjacent spawn (bazel) goes through the
# policy-sandbox package's runSandboxed -- the ONLY sanctioned spawner
# -- exactly as packages/compiler-adapter/src/check.ts specFor does
# (same binds/env shape). This script NEVER invokes bazel or rattle
# directly; grep it: the only bazel mentions are argv data handed to
# runSandboxed. Run it ON the build host (r38) as the unprivileged
# skott user; it refuses root and fails closed (exit 3) when the
# sandbox/policy dist/compiler tree is unavailable.
#
# Env (the $HOME/bin/skott wrapper exports the first four on r38):
#   SKOTT_COMPILER_TREE      skott-owned writable copy of the pinned
#                            Bazel workspace (has MODULE.bazel)
#   SKOTT_BAZEL              bazel binary path (real bazel, not bazelisk,
#                            when the sandbox hides the bazelisk cache)
#   SKOTT_OUTPUT_USER_ROOT   --output_user_root under /data/skott-run
#   BAZELISK_HOME            bazelisk cache (RO bind + env forward)
#   SKOTT_SO_POLICY_DIST     override path to policy-sandbox dist/index.js
#   SKOTT_SO_PROJECT         audit/output project root
#                            (default: <tree>/../../e07s01-project)
#   SKOTT_SO_CPUSET          taskset affinity (default 0-23 on r38)
#   SKOTT_SO_OUT             .so output path (default $PROJECT/.skott/out/libskott_probe.so)
#
# Usage: scripts/build-so.sh [OUT_SO]
set -uo pipefail

fail() { echo "build-so: $1" >&2; exit "${2:-3}"; }

[ "$(id -u)" != "0" ] || fail "refusing to run as root (must be the unprivileged skott user)" 4
case "$(uname -s)" in
  Linux) ;;
  *) fail "build-so runs on the Linux build host only (got $(uname -s)); macOS never builds/checks locally" 3 ;;
esac

TREE="${SKOTT_COMPILER_TREE:-}"
if [ -z "$TREE" ]; then
  for cand in /data/skott-run/e02s07/tree/rattle /data/skott-run/skott-gate/work/src/rattle; do
    [ -f "$cand/MODULE.bazel" ] && { TREE="$cand"; break; }
  done
fi
[ -n "$TREE" ] || fail "no SKOTT_COMPILER_TREE and no known r38 tree copy; run via \$HOME/bin/skott wrapper env or set SKOTT_COMPILER_TREE" 3
[ -f "$TREE/MODULE.bazel" ] || fail "SKOTT_COMPILER_TREE=$TREE has no MODULE.bazel (must be the Bazel workspace dir)" 3
[ -w "$TREE/tests" ] || fail "compiler tree $TREE is not writable by $(id -un) (pinned tree /data/skott/src is read-only for skott; use a skott-owned copy)" 3

BAZEL="${SKOTT_BAZEL:-}"
if [ -z "$BAZEL" ]; then
  if [ -x /data/skott/toolchain/bin/bazel ]; then BAZEL=/data/skott/toolchain/bin/bazel;
  else BAZEL="$(command -v bazel || true)"; fi
fi
[ -n "$BAZEL" ] && [ -x "$BAZEL" ] || fail "no bazel binary (set SKOTT_BAZEL or run on r38 where the wrapper exports it)" 3

# Mirror the $HOME/bin/skott wrapper env (install-remote.sh): the
# policy-sandbox Bazel-in-bwrap probe needs the toolchain PATH (and
# the real bazel via SKOTT_BAZEL + BAZELISK_HOME) even when this
# script is invoked directly over ssh instead of through the wrapper.
# Verified on r38 (E07-S01): bare node probeSandbox -> bazelInBwrap
# false; with this env -> true.
if [ -d /data/skott/toolchain/bin ]; then
  export PATH="/data/skott/toolchain/bin:/data/skott/toolchain/cargo/bin:$PATH"
fi
if [ -z "${BAZELISK_HOME:-}" ] && [ -d /data/skott-run/bazelisk-cache ]; then
  export BAZELISK_HOME=/data/skott-run/bazelisk-cache
fi
if [ -z "${SKOTT_BAZEL:-}" ] && [ -d /data/skott-run/bazelisk-cache ]; then
  _rb="$(find /data/skott-run/bazelisk-cache/downloads -name bazel -path '*/bin/bazel' -type f 2>/dev/null | head -1)"
  if [ -n "$_rb" ]; then BAZEL="$_rb"; export SKOTT_BAZEL="$_rb"; fi
fi

OUR="${SKOTT_OUTPUT_USER_ROOT:-/data/skott-run/skott-gate/bazel-root}"
PROJECT="${SKOTT_SO_PROJECT:-$(dirname "$(dirname "$TREE")")/e07s01-project}"
OUT_SO="${1:-${SKOTT_SO_OUT:-$PROJECT/.skott/out/libskott_probe.so}}"
mkdir -p "$PROJECT/.skott/out" "$(dirname "$OUT_SO")" || fail "cannot create project/output dirs under $PROJECT" 3

POLICY_DIST="${SKOTT_SO_POLICY_DIST:-}"
if [ -z "$POLICY_DIST" ]; then
  for cand in "$HOME/skott-install/packages/policy-sandbox/dist/index.js" \
              /data/skott-run/skott-cli/packages/policy-sandbox/dist/index.js \
              "$(cd "$(dirname "$0")/.." && pwd)/packages/policy-sandbox/dist/index.js"; do
    [ -f "$cand" ] && { POLICY_DIST="$cand"; break; }
  done
fi
[ -n "$POLICY_DIST" ] && [ -f "$POLICY_DIST" ] || fail "policy-sandbox dist not found (install via scripts/install-remote.sh or set SKOTT_SO_POLICY_DIST)" 3
command -v node >/dev/null || fail "node not on PATH" 3

RUNNER="$PROJECT/.skott/build-so-runner.mjs"
cat > "$RUNNER" <<'RUNNER_EOF'
import { chmod, mkdir, writeFile, copyFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const tree = process.env.SKOTT_COMPILER_TREE;
const bazelPath = process.env.SKOTT_BAZEL;
const outputUserRoot = process.env.SKOTT_OUTPUT_USER_ROOT;
const projectRoot = process.env.SKOTT_SO_PROJECT;
const outSo = process.env.SKOTT_SO_OUT;
const policyDist = process.env.SKOTT_SO_POLICY_DIST;
const bazeliskHome = process.env.BAZELISK_HOME;
const cpuset = process.env.SKOTT_SO_CPUSET || "0-23";
for (const [k, v] of Object.entries({ tree, bazelPath, outputUserRoot, projectRoot, outSo, policyDist })) {
  if (!v) { console.error(`[build-so] missing env ${k}`); process.exit(3); }
}
const { runSandboxed, SandboxRefusal } = await import(pathToFileURL(policyDist).href);

const CORE_LIB = `//! E07-S01 probe core: proved arithmetic consumed by the exports crate.
//! Authored for this feasibility probe; not the JSON library.

#[total]
pub fn add_bounded(x: u64, y: u64) -> u64
    requires { x + y < 1000000 }
    ensures { result \u2261 x + y }
{
    x + y
}

#[total]
pub fn mul_bounded(x: u64, y: u64) -> u64
    requires { x * y < 1000000 }
    ensures { result \u2261 x * y }
{
    x * y
}
`;
const CORE_PROOF = "pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic\n";
const CORE_BUILD = `load("//bazel:rules.bzl", "rattle_library")

rattle_library(
    name = "skott_probe_core",
    deps = ["//library/std"],
)
`;
const EXPORTS_LIB = `//! E07-S01 probe exports: the proved=False boundary crate.
//! Depends on the proved core crate (skott_probe_core); its
//! extern "C" surface is what C dlopens. No theorem covers the
//! joined .so.

use skott_probe_core::{add_bounded, mul_bounded};
use std::alloc::Heap;

#[global_allocator]
static HEAP: Heap = Heap;

type ProbeCallback = extern "C" fn(u64) -> u64;

#[unsafe(no_mangle)]
pub extern "C" fn probe_add(x: u64, y: u64) -> u64 {
    if x < 999999 && y < 999999 { add_bounded(x, y) } else { x.wrapping_add(y) }
}

#[unsafe(no_mangle)]
pub extern "C" fn probe_mul(x: u64, y: u64) -> u64 {
    if x < 1000 && y < 1000 { mul_bounded(x, y) } else { x.wrapping_mul(y) }
}

#[unsafe(no_mangle)]
pub extern "C" fn probe_sum_of_squares(count: u64) -> u64 {
    let mut total: u64 = 0;
    let mut i: u64 = 1;
    while i <= count {
        total = total.wrapping_add(i * i);
        i += 1;
    }
    total
}

#[unsafe(no_mangle)]
pub extern "C" fn probe_apply(callback: ProbeCallback, value: u64) -> u64 {
    callback(value) + probe_add(value, 1)
}
`;
const EXPORTS_BUILD = `load("@rules_cc//cc:cc_binary.bzl", "cc_binary")
load("//bazel:rules.bzl", "rattle_exports", "rattle_join", "rattle_library")

rattle_library(
    name = "skott_probe_exports",
    proved = False,
    deps = [
        "//library/std",
        "//tests/skott_e07s01/core:skott_probe_core",
    ],
)

rattle_exports(
    name = "probe_exports_c",
    crate = ":skott_probe_exports",
)

cc_binary(
    name = "probe_shared_image",
    linkshared = True,
    tags = ["manual"],
    deps = [":probe_exports_c"],
)

rattle_join(
    name = "probe_shared",
    crate = ":skott_probe_exports",
    image = ":probe_shared_image",
)
`;

async function put(rel, text) {
  const abs = join(tree, rel);
  await mkdir(join(abs, ".."), { recursive: true });
  await writeFile(abs, text, "utf8");
}

async function bazelBuild(target) {
  const readOnlyBinds = bazeliskHome ? [bazeliskHome] : [];
  const spec = {
    // Parity with compiler-adapter specFor (check.ts): RunSpec.command
    // is a free-form audit label; specFor uses "check" for bazel build.
    command: "check",
    argv: [bazelPath, `--output_user_root=${outputUserRoot}`, "build", target],
    cwd: tree,
    projectRoot,
    actor: "cli",
    readOnlyBinds,
    readWriteBinds: [tree, outputUserRoot, join(projectRoot, ".skott", "out")],
    timeoutMs: 4 * 60 * 60 * 1000,
    cpuset,
    ...(bazeliskHome ? { envAllowlist: ["BAZELISK_HOME"], env: { BAZELISK_HOME: bazeliskHome } } : {}),
  };
  console.log(`[build-so] runSandboxed bazel build ${target} (cwd=${tree})`);
  let ran;
  try {
    ran = await runSandboxed(spec);
  } catch (error) {
    if (error instanceof SandboxRefusal) {
      console.error(`[build-so] sandbox refusal for ${target}: ${error.message}`);
      process.exit(error.exitCode);
    }
    console.error("[build-so] runSandboxed failed", error);
    process.exit(3);
  }
  const tail = `${ran.stdout}\n${ran.stderr}`.split("\n").slice(-25).join("\n");
  console.log(tail);
  if (ran.exitCode !== 0) {
    console.error(`[build-so] FAIL ${target} exit=${ran.exitCode}`);
    process.exit(1);
  }
  console.log(`[build-so] OK ${target} exit=0 audit-decision=${ran.audit.decision}`);
}

const base = process.env.SKOTT_SO_BASE || "tests/skott_e07s01";
const extCoreDir = process.env.SKOTT_SO_CORE_DIR || "";
const extExportsDir = process.env.SKOTT_SO_EXPORTS_DIR || "";
const coreTarget = process.env.SKOTT_SO_CORE_TARGET || "skott_probe_core";
const joinTarget = process.env.SKOTT_SO_JOIN_TARGET || "probe_shared";
await rm(join(tree, base), { recursive: true, force: true });
if (extCoreDir && extExportsDir) {
  // External crates (E07-S02 json): copy the authored core/exports
  // trees (src/, BUILD.bazel) into the compiler tree. proofs/ aux
  // lives beside the core source (src/proofs/, the layout
  // `skott check` discovery reads); Bazel reads crate-root
  // proofs/, so map it there and drop the in-src copy.
  const { cp } = await import("node:fs/promises");
  await cp(extCoreDir, join(tree, `${base}/core`), { recursive: true });
  await cp(extExportsDir, join(tree, `${base}/exports`), { recursive: true });
  const inSrcProofs = join(tree, `${base}/core/src/proofs`);
  try {
    await cp(inSrcProofs, join(tree, `${base}/core/proofs`), { recursive: true });
    await rm(inSrcProofs, { recursive: true, force: true });
  } catch (e) {
    if (e && e.code !== "ENOENT") throw e;
  }
} else {
  await put(`${base}/core/src/lib.rt`, CORE_LIB);
  await put(`${base}/core/proofs/Lib.antt`, CORE_PROOF);
  await put(`${base}/core/BUILD.bazel`, CORE_BUILD);
  await put(`${base}/exports/src/lib.rt`, EXPORTS_LIB);
  await put(`${base}/exports/BUILD.bazel`, EXPORTS_BUILD);
}

// Step 1 (AC4): proved check of core alone. For the E07-S02 json
// crates this is the multi-crate Bazel build (exports imports the
// core by crate name); the literal single-source proved check is
// `skott check --mode proved` on core/src/skott_json_core.rt
// (E02-S08 passes proofs/ aux beside the source). The embedded
// E07-S01 probe crates below have no repo source files, so their
// proved check stays this Bazel build.
await bazelBuild(`//${base}/core:${coreTarget}`);
// Step 2 (AC1/AC4): join exports (proved=False) into the shared image.
await bazelBuild(`//${base}/exports:${joinTarget}`);

const built = join(tree, `bazel-bin/${base}/exports/${joinTarget}`);
await mkdir(join(outSo, ".."), { recursive: true });
// Idempotent re-runs: the previous copy keeps bazel's read-only
// mode, which made a plain copyFile fail EACCES on run 2 (E07-S01).
await rm(outSo, { force: true });
await copyFile(built, outSo);
await chmod(outSo, 0o644);
console.log(`[build-so] copied ${built} -> ${outSo}`);
RUNNER_EOF

# C dlopen loader, written next to the .so for the run-host step.
LOADER_C="$(dirname "$OUT_SO")/probe_loader.c"
cat > "$LOADER_C" <<'LOADER_EOF'
// E07-S01 probe loader: dlopen the joined .so, call plain + callback
// exports, print VmSize/VmRSS after dlopen+call, dlclose. Authored
// for this feasibility probe.
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

typedef uint64_t (*bin_fn)(uint64_t, uint64_t);
typedef uint64_t (*un_fn)(uint64_t);
typedef uint64_t (*apply_fn)(uint64_t (*)(uint64_t), uint64_t);

static uint64_t probe_cb(uint64_t x) { return x * 10 + 1; }

static void print_sizes(void) {
    FILE *f = fopen("/proc/self/status", "r");
    if (!f) { printf("VmSize=? VmRSS=? (no /proc/self/status)\n"); return; }
    char line[256];
    while (fgets(line, sizeof line, f)) {
        if (line[0] == 'V' && (line[1] == 'm')) fputs(line, stdout);
    }
    fclose(f);
}

int main(int argc, char **argv) {
    if (argc != 2) { fprintf(stderr, "usage: probe_loader <lib.so>\n"); return 64; }
    void *h = dlopen(argv[1], RTLD_NOW);
    if (!h) { fprintf(stderr, "dlopen failed: %s\n", dlerror()); return 1; }
    bin_fn probe_add = (bin_fn)dlsym(h, "probe_add");
    bin_fn probe_mul = (bin_fn)dlsym(h, "probe_mul");
    un_fn probe_sos = (un_fn)dlsym(h, "probe_sum_of_squares");
    apply_fn probe_apply = (apply_fn)dlsym(h, "probe_apply");
    if (!probe_add || !probe_mul || !probe_sos || !probe_apply) {
        fprintf(stderr, "dlsym failed: %s\n", dlerror()); return 2;
    }
    uint64_t a = probe_add(40, 2);
    uint64_t m = probe_mul(6, 7);
    uint64_t s = probe_sos(10);
    uint64_t c = probe_apply(probe_cb, 5); // cb(5)=51 plus probe_add(5,1)=6
    printf("probe_add(40,2)=%llu probe_mul(6,7)=%llu probe_sum_of_squares(10)=%llu probe_apply(cb,5)=%llu\n",
           (unsigned long long)a, (unsigned long long)m,
           (unsigned long long)s, (unsigned long long)c);
    print_sizes();
    int bad = (a != 42) + (m != 42) + (s != 385) + (c != 57);
    if (dlclose(h) != 0) { fprintf(stderr, "dlclose failed\n"); return 3; }
    if (bad) { printf("PROBE_LOADER_FAIL bad=%d\n", bad); return 4; }
    printf("PROBE_LOADER_OK\n");
    return 0;
}
LOADER_EOF

export PATH BAZELISK_HOME SKOTT_COMPILER_TREE="$TREE" SKOTT_BAZEL="$BAZEL" \
       SKOTT_OUTPUT_USER_ROOT="$OUR" SKOTT_SO_PROJECT="$PROJECT" \
       SKOTT_SO_OUT="$OUT_SO" SKOTT_SO_POLICY_DIST="$POLICY_DIST" \
       SKOTT_SO_CPUSET="${SKOTT_SO_CPUSET:-0-23}" \
       SKOTT_SO_BASE="${SKOTT_SO_BASE:-}" SKOTT_SO_CORE_DIR="${SKOTT_SO_CORE_DIR:-}" \
       SKOTT_SO_EXPORTS_DIR="${SKOTT_SO_EXPORTS_DIR:-}" \
       SKOTT_SO_CORE_TARGET="${SKOTT_SO_CORE_TARGET:-}" \
       SKOTT_SO_JOIN_TARGET="${SKOTT_SO_JOIN_TARGET:-}"

echo "build-so: tree=$TREE bazel=$BAZEL output_user_root=$OUR project=$PROJECT out=$OUT_SO policy=$POLICY_DIST"
node "$RUNNER" || fail "sandboxed build failed (see log above; audit at $PROJECT/.skott/audit.log)" 1

[ -f "$OUT_SO" ] || fail "build reported success but $OUT_SO is missing" 1
# Verify the output really is a shared object. r38's non-interactive
# PATH has no file(1) (E07-S01 run: "file: command not found"), so
# fall back to readelf -h (Type: DYN) and finally the ELF magic.
FILE_BIN="$(command -v file || true)"
[ -n "$FILE_BIN" ] || { [ -x /usr/bin/file ] && FILE_BIN=/usr/bin/file; }
if [ -n "$FILE_BIN" ]; then
  case "$($FILE_BIN -b "$OUT_SO")" in
    *"shared object"*) ;;
    *) fail "output is not a shared object: $($FILE_BIN -b "$OUT_SO")" 1 ;;
  esac
  echo "build-so: OK $($FILE_BIN -b "$OUT_SO")"
elif command -v readelf >/dev/null 2>&1 || [ -x /usr/bin/readelf ]; then
  READELF="$(command -v readelf || echo /usr/bin/readelf)"
  $READELF -h "$OUT_SO" | grep -q "Type:[[:space:]]*DYN" || fail "readelf: output Type is not DYN (not a shared object)" 1
  echo "build-so: OK ELF Type DYN (readelf; file(1) unavailable on this PATH)"
else
  magic="$(head -c 4 "$OUT_SO" | od -An -tx1 | tr -d ' \n')"
  [ "$magic" = "7f454c46" ] || fail "output lacks ELF magic (got $magic); cannot verify shared-object type" 1
  echo "build-so: OK ELF magic (file(1)/readelf unavailable; loader step proves loadability)"
fi
echo "build-so: loader=$LOADER_C (compile with gcc on the run host, e.g. gcc -o probe_loader probe_loader.c -ldl)"
