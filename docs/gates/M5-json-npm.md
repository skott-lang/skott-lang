# M5 Node wrapper + npm package gate — E07-S04 (SPK9)

Compiler pin: rev `3237c1496bb7566637d2bacf51c67d8c984d4e56`
(skott.toml `[compiler]`).

Hosts:

| Host | Role | Kernel | Node | C compiler |
| --- | --- | --- | --- | --- |
| r38 `skott@192.168.1.40` | build `.so` (private Bazel root `/data/skott-run/e07s04/bazel-root`, cache seeded once from `/data/skott-run/skott-gate/bazel-root/cache`) | 5.15.0-208-generic | n/a | gcc 11.4.0 |
| r141 `skott@192.168.1.141` | run C test, Node tests, stress, real docs, pack, offline install | 7.0.0-29-generic | 22.23.1 (system `/usr/bin/node`) | gcc 13.3.0 |

Minimum glibc 2.35 (r38 build host `ldd`); assumptions: x86-64-v3
CPU, Linux kernel >= 6.18 for the verification claims (r141 runs
7.0; r38's 5.15 is build/check only).

**GATE PASS** (recorded 2026-12-21 — evidence below).

Placement: the package lives at `rt-libs/npm/` (its own
`package.json` + committed `package-lock.json`), mirroring
`rt-libs/nuget/` and the epic entity row (`rt-libs/npm/`
packages). It is deliberately NOT a pnpm-workspace package under
`packages/`: `scripts/check-deps.ts` scans a fixed package list
and the root gate builds/tests only `packages/*`, so the Mac gate
stays green without the `.so` while this package's own tests
skip-with-reason off linux-x64 (5 pass / 4 skipped on macOS,
9 pass / 0 skipped on r141).

## Per-AC status

| AC | Status | Evidence |
| --- | --- | --- |
| AC1 20 real documents (1 KiB–1 MiB, every root kind, UTF-8 multibyte, one invalid, provenance per file); Node outputs equal the C test program | PASS | `rt-libs/json/test-data/real/` (15 verbatim real-world documents + 4 constructed scalar roots + 1 truncated real document; `provenance.txt`, 20 lines); harness `--real` on r141 (`REAL_OK`); C-vs-Node equality over all 20 (`C_REAL_EQUALITY_OK`) — see Round 2 section |
| AC2 1,000,000 calls, RSS(100k→1M) growth < 5%, no handle leaks | PASS | harness `--stress` on r141: `growth_pct=0.06 live_handles=0 freed_handles=1200000` |
| AC3 struct + slice vs real API, callback vs probe `.so` only, ABI asserted at load; 4 tests pass | PASS | `node --test` on r141 passes 9/9 incl. struct/slice/callback/version-mismatch; shipped header/src state no callback API for the shipped library |
| AC4 tarball contains linux-x64 `.so` only, koffi exact-pinned, README boundary wording | PASS | `rt-libs/npm/build-package.sh`: `TARBALL_VERIFIED ... size_bytes=81034`; `npm pack --dry-run` lists 7 files, no test-data |
| AC5 non-Linux host throws naming "linux-x64 (glibc) only" | PASS | unit tests simulate `process.platform` = darwin (defineProperty) and `assertSupportedPlatform` triples; both throw before any loader call |
| AC6 koffi exact pin + lockfile, audit 0, licence read from package into NOTICE, release ≤12 months, no network fetch at install | PASS | pin `2.16.4` + committed `package-lock.json`; `npm audit --audit-level=high` → `found 0 vulnerabilities` (Mac and r141); MIT + release 2026-11-15 recorded in `rt-libs/npm/NOTICE` from the package's own LICENSE.txt/`license` field; network-off bwrap install from cache + tarball use succeeds (below) |

## koffi pin decision (2.16.4, not 3.5.1)

koffi 3.5.1 (latest, 2026-12-17) was tried first. Its callback
trampoline recurses (`RangeError: Maximum call stack size
exceeded`, on Node 26 a fatal `IsOnCentralStack()` check) when a
JS callback is invoked from the Rattle probe `.so` on linux-x64 —
reproduced on r141 with both transient and registered callbacks,
before the JS callback body ever runs. The same koffi 3.5.1
callback against a gcc-built C stub `.so` exposing the identical
`probe_apply` shape works (57), and the probe `.so` callback
works from C and .NET, so the defect is the koffi-3 trampoline ×
Rattle-binary interaction on Linux. koffi 2.16.4 (2026-11-15,
MIT — read from its own LICENSE.txt) passes the probe callback
on r141 (`apply_cb_5=57`) and is therefore the exact pin; the
reason is recorded in `rt-libs/npm/NOTICE`. The wrapper code
uses only the API surface common to both lines except the
2.x Pointer-object representation of C pointers (verified
against the real `.so` on r141).

## Recorded runs (r141 unless stated)

Shared objects built on r38 as `skott` (detached, private output
root `/data/skott-run/e07s04/bazel-root` seeded once with
`cp -a /data/skott-run/skott-gate/bazel-root/cache`, sandboxed
through `scripts/build-so.sh` exactly as the `json` gate leg):
`JSON_BUILD rc=0`, `PROBE_BUILD` ok; `libskott_json.so` 218512
bytes, `nm -D` shows all 11 exports; `file`: ELF 64-bit LSB
shared object, x86-64, dynamically linked.

AC1 real documents (`node test/harness.mjs --real`) — round-1
synthetic corpus superseded by the Round 2 section below
(verbatim real-world documents, C-program equality on all 20):
19 valid documents agree with `JSON.parse` and the one invalid
document is rejected by both; every file is 1024–1048576
bytes; `REAL_CHECKED count=20 live_handles=0`, `REAL_OK`.

AC1/AC3 C test vs Node harness (same inputs): diff of the shared
CASE subset is empty (`CASE_DIFF_EMPTY`); Node-only CASE lines:

```
CASE struct_error size=16 offset_at=8
CASE version_mismatch rejected=1
CASE version_mismatch_message SkottLang.Json native ABI version mismatch: library reports 999, this wrapper requires 1. ...
CASE dispose_semantics double_dispose_ok=1 use_after_dispose_throws=1
NODE_TESTS_OK
CASE probe_callback add_40_2=42 apply_cb_5=57
PROBE_OK
```

`node --test test/*.test.mjs` on r141: **9 pass, 0 fail**
(struct+slice with the C values, callback on probe, version
mismatch, platform simulation, boundaries/dispose, real-20,
provenance shape, exact pin).

AC2 stress (`--stress`, Node 22.23.1, `--expose-gc`): 200,000
uncounted warm-up iterations first (V8/koffi allocator
steady-state, same rationale as the .NET harness), then 10
chunks of 100,000 measured calls, RSS sampled from
`/proc/self/status` at every chunk:

```
STRESS_WARMUP calls=200000 rss_kb=67756 live_handles=0
STRESS_CHUNK chunk=1 calls=100000 rss_kb=68248
...
STRESS_CHUNK chunk=10 calls=1000000 rss_kb=68292
STRESS rss_at_100k_kb=68248 rss_at_1m_kb=68292 growth_pct=0.06 live_handles=0 freed_handles=1200000
STRESS_OK
```

(One iteration = validate + parse + valueKind/arrayLength/
numberF64 + dispose through `skott_json_free_handle`; freed
count covers warm-up + measured loop.)

Load-level follow-up lessons (mirroring E07-S03 round 2):
`test/load-level.test.sh` + `test/stub_abi999.c` drive
`--load-only` in subprocesses via `SKOTT_JSON_SO`:
`LOAD_LEVEL_TEST_OK` (stub-999 rejected naming the mismatch,
missing override rejected naming `SKOTT_JSON_SO` + path, real
`.so` prints `LOAD_OK abi=1` — the ABI number is measured from
the loaded library, not a constant). Mutation proofs on the
r141 copy, each red then restored green:
(1) deleting `checkAbiVersion(abiVersion())` from `loadNative`
→ `LOAD_LEVEL_TEST_FAIL` (no mismatch message; load proceeds
past the ABI call and fails later on the stub's missing
symbols);
(2) falling through to the bundled `.so` when the override is
missing → case 2 prints `LOAD_OK abi=1`, `LOAD_LEVEL_TEST_FAIL
failures=4`;
(3) removing the stale-tarball `rm` in `build-package.sh` →
`BUILD_PACKAGE_TEST_FAIL` ("expected exactly one .tgz …
found 2", stale tarball survived); restored:
`BUILD_PACKAGE_TEST_OK`.

AC4 package on r141 (`rt-libs/npm/build-package.sh`):
`TARBALL_VERIFIED .../skott-lang-json-0.1.0.tgz size_bytes=81034`;
tarball files: `package.json`, `dist/index.js`,
`dist/index.d.ts`, `dist/index.js.map`, `native/libskott_json.so`,
`README.md`, `NOTICE` (no `test-data/`, no `test/`). Package
only — publishing to npm is a later story (E07-S05/E07-S06).

AC6 vetting on r141: `npm audit --audit-level=high` →
`found 0 vulnerabilities`. Network-off install: the tarball was
installed inside `bwrap --unshare-net` with `npm install
--offline` (cache primed by the earlier `npm ci`; koffi 2.16.4
prebuilds ship inside its tarball and its cnoke `--prebuild`
install script selects the bundled `koffi.node` — no fetch):
`added 2 packages`, exit 0; then, still network-off and with no
`SKOTT_JSON_SO`, importing the installed `@skott-lang/json`
validated/parsed via the bundled `native/libskott_json.so`
(`validate=null kind=4 len=2 live=0`).

## Round 2 (cap follow-up, 2026-12-21)

Cap APPROVED round 1 with six open items; all closed here.
Runs on r141 in a fresh `~/e07s04-run2` against the round-1
r38-built `.so` (library source unchanged in round 2; r38 was
unreachable this round — `ssh skott@192.168.1.40` timed out —
so no rebuild was needed or claimed). No `install-remote.sh`
was run; no build was performed on r38.

1. **Real documents replaced.** The 15 non-scalar documents are
   now verbatim copies of real-world files: this repo
   (`packages/cli/package.json`, protocol snapshots/schemas,
   `bench/manifest.json`, `packaging/pins.json`, the TextMate
   grammar, `site/src/data/generated/tools.json`, the MCP tools
   snapshot; Apache-2.0), `typescript@5.9.3` `package.json`
   (Apache-2.0), `vite@8.4.4`/`prettier@3.10.3`/`css-tree@2.2.1`
   `package.json` and iconv-lite@0.7.3 tables (MIT),
   `mdn-data@2.0.28` `l10n/css.json` (CC0-1.0) — every licence
   read from that package's own `package.json`. The assembler
   `rt-libs/json/test-data/real/generate-real.mjs` now only
   copies/constructs and writes `provenance.txt` (one line per
   file: source path, licence, sha256 — all 20 verified).
   Scalar roots with no real ≥1 KiB source are constructed and
   say so: string root = repo LICENSE text as a JSON string;
   number root = pi digits; bool/null roots = bare token +
   JSON whitespace (the only syntactic padding those tokens
   admit). The invalid document is the real tools-data document
   truncated mid-way at 4096 bytes. Roots seen: object ×12,
   array ×3, string, number, bool, null; UTF-8 multibyte in
   `11-object-css-tree-patch.json` and `12-object-mdn-l10n-css.json`.
2. **C equality on all 20.** `c_abi_test.c` gained a `--real
   <dir>` mode printing the same `CASE real` prefix lines as
   the Node harness; `rt-libs/npm/test/c-real-equality.sh`
   builds it, runs both over the corpus and diffs: r141
   `c-real-equality: C cases=20 Node cases=20`,
   `C_REAL_EQUALITY_OK cases=20` (empty diff). JSON.parse is
   not the oracle for this check.
3. **koffi.load catch branch tested.** Load-level case 4 feeds
   an existing non-ELF file via `SKOTT_JSON_SO`; the output must
   name the wrapped failure and path. Mutation on the r141 copy
   (wrap message removed from `dist`) → `LOAD_LEVEL_TEST_FAIL`;
   restored → `LOAD_LEVEL_TEST_OK` (now 5 cases).
4. **ELF x86-64 pack assert (both scripts).**
   `rt-libs/npm/build-package.sh` and
   `rt-libs/nuget/build-package.sh` now assert the input `.so`
   is ELF64 x86-64 (magic `7f454c46`, class `02`,
   `e_machine=3e00`) via header bytes before copying.
   `test/build-package.test.sh` in both packages gained
   non-ELF and wrong-arch (AArch64 header) cases: both fail
   closed with no `*_VERIFIED` print. Mutation (assert disabled
   on the r141 copy) → wrong-arch packs as `TARBALL_VERIFIED`,
   `BUILD_PACKAGE_TEST_FAIL failures=6`; restored →
   `BUILD_PACKAGE_TEST_OK` in both packages.
5. **Empty `SKOTT_JSON_SO` fails closed (both wrappers).**
   `resolveLibraryPath` (npm) and `Native.ResolveLibrary`
   (.NET) throw naming "SKOTT_JSON_SO is set but empty" instead
   of falling through to the bundled asset. Tests: load-level
   case 5/4 subprocesses on r141 (`LOAD_LEVEL_TEST_OK` both
   packages) plus an always-runnable unit test in
   `node-wrapper.test.mjs`. Mutation (guard disabled in `dist`)
   → load-level red; restored green.
6. **Measured `double_dispose_ok`.** Both harnesses (Node and
   .NET `Program.cs` — same literal found by census) now
   compute it from the live-handle count before/after a double
   dispose. r141: `CASE dispose_semantics double_dispose_ok=1
   use_after_dispose_throws=1` (measured) in both.

No-regression on r141 (fresh `~/e07s04-run2`): `node --test`
10 pass / 0 fail / 0 skipped (9 round-1 tests + new
empty-override unit test); harness `NODE_TESTS_OK`,
`REAL_OK`, `PROBE_OK`; stress `growth_pct=0.21
live_handles=0 freed_handles=1200000`; `npm audit
--audit-level=high` → `found 0 vulnerabilities`;
`TARBALL_VERIFIED ... size_bytes=81272`; .NET harness
`DOTNET_TESTS_OK`, `LOAD_LEVEL_TEST_OK`,
`BUILD_PACKAGE_TEST_OK`. Mac: 6 pass / 4 skipped-with-reason
(native groups), root gate green via selfcheck.

## Notes

- The shipped API takes no callback; the callback case exists
  only against the E07-S01 probe `.so` (`probe_apply`), per AC3.
  `grep -i callback` on the shipped header is empty
  (E07-S03) and the shipped wrapper `src/index.ts` exposes no
  callback surface.
- Wrappers must never unload the `.so` while host threads may be
  inside it (thread-local-destructor caveat,
  M5-ffi-inventory.md); this wrapper loads once per process
  (cached on `globalThis[Symbol.for(...)]`) and never unloads.
- Two r141-runs caught real defects now fixed and covered by
  tests: koffi surfaces a NULL parse handle as JS `null` (not
  `0n`), so parse-failure now checks `raw === null`; and
  Node 22's `node --test <dir>` form is rejected, so the test
  script uses the `test/*.test.mjs` glob.
