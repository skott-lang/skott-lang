# M5 C ABI + .NET wrapper gate — E07-S03 (SPK9)

Compiler pin: rev `3237c1496bb7566637d2bacf51c67d8c984d4e56`
(skott.toml `[compiler]`).

Hosts:

| Host | Role | Kernel | .NET SDK | C compiler |
| --- | --- | --- | --- | --- |
| r38 `skott@192.168.1.40` | build `.so` (private Bazel root `/data/skott-run/e07s03/bazel-root`, cache seeded once from `/data/skott-run/skott-gate/bazel-root/cache`) | 5.15.0-208-generic | n/a | gcc 11.4.0 |
| r141 `skott@192.168.1.141` | run C test, .NET tests, stress, fuzz, pack | 7.0.0-29-generic | 10.0.300 (runtime 10.0.8) | gcc 13.3.0 |

Minimum glibc 2.35 (r38 build host `ldd`); assumptions: x86-64-v3
CPU, Linux kernel >= 6.18 for the verification claims (r141 runs
7.0; r38's 5.15 is build/check only).

**GATE PASS** (recorded 2026-12-21 — evidence below).

## Per-AC status

| AC | Status | Evidence |
| --- | --- | --- |
| AC1 header `rt-libs/json/include/skott_json.h` declares validate/parse/accessors/free_handle/`skott_json_abi_version()`/error struct `{code: u32, offset: u64}` + stable error table; C test covers each function | PASS | `test/check-docs.py` header-vs-README diff `DOCS PASS`; `test/c_abi_test.c` on r141 (below) |
| AC2 C# via P/Invoke (structs + slices), ABI asserted at load, results equal C test, mismatch fails load | PASS | xUnit `StructCase`/`SliceCase`/`VersionMismatchCase` + console harness CASE lines diffed against the C test (below) |
| AC3 callback marshalling vs probe `.so` only; no callback word in shipped header | PASS | xUnit `CallbackCase` + console `--probe` against `/data/skott-run/e07s01/libskott_probe.so`; `grep -i callback rt-libs/json/include/skott_json.h` empty |
| AC4 1,000,000 calls, ≥4 threads, RSS(100k→1M) growth < 5%, every handle freed via `free_handle`, live handles back to 0 | PASS | console `--stress` (below) |
| AC5 fuzz 100,000 seeded inputs on r141, no crash / >1 s hang / OOB | PASS | `test/fuzz_seed_driver.c`, seed 20261221 (below) |
| AC6 `SkottLang.Json` nupkg contains `.so` under `runtimes/linux-x64/native/` + README wording | PASS | `rt-libs/nuget/build-package.sh` listing (below); package only, not published |

## Recorded runs (r141 unless stated)

Shared objects built on r38 as `skott` (detached, private output
root `/data/skott-run/e07s03/bazel-root` seeded once with
`cp -a /data/skott-run/skott-gate/bazel-root/cache`, sandboxed
through `scripts/build-so.sh` exactly as the `json` gate leg):

```
[build-so] OK //tests/skott_json/core:skott_json_core exit=0 audit-decision=allow
[build-so] OK //tests/skott_json/exports:json_shared exit=0 audit-decision=allow
[build-so] OK //tests/skott_e07s01/core:skott_probe_core exit=0 audit-decision=allow
[build-so] OK //tests/skott_e07s01/exports:probe_shared exit=0 audit-decision=allow
```

`nm -D libskott_json.so` (r141): all 11 exports present
(`skott_json_abi_version`, `validate`, `parse`, `free_handle`,
`value_type`, `string_span`, `number_span`, `number_f64`,
`array_len`, `array_item`, `object_get`); `file`: ELF 64-bit LSB
shared object, x86-64, dynamically linked; newest glibc symbol
required GLIBC_2.34 (inside the 2.35 build-host floor).

AC1 C test on r141 (`gcc -O2 -Wall -Wextra -Ijson/include
c_abi_test.c -L. -lskott_json -Wl,-rpath,$ORIGIN -lm`):

```
CASE abi_version=1
CASE validate_good rc=0
CASE validate_bad rc=1 code=1 offset=3
CASE validate_null rc=2 code=2 offset=0
CASE validate_empty rc=1 code=1 offset=0
CASE parse_number kind=2 span=0:7 f64=-0.0050000000000000001
CASE parse_string kind=3 span=1:2
CASE parse_array kind=4 len=3 item1=1 span=4:2 item_oob=0
CASE parse_object kind=5 get_b=1 span=11:3 get_missing=0
CASE parse_bad null=1 code=1 offset=3
CASE null_handle ok=1
C_ABI_OK
```

AC2/AC3 .NET on r141 (.NET SDK 10.0.300, runtime 10.0.8):
console harness default mode prints the same CASE lines; the
diff of the shared CASE subset against the C test output is
empty (`CASE_DIFF_EMPTY`), plus:

```
CASE struct_error size=16 offset_at=8
CASE version_mismatch rejected=1
CASE version_mismatch_message SkottLang.Json native ABI version mismatch: library reports 999, this wrapper requires 1. ...
CASE dispose_semantics double_dispose_ok=1 use_after_dispose_throws=1
DOTNET_TESTS_OK
CASE probe_callback add_40_2=42 apply_cb_5=57
PROBE_OK
```

xUnit (`dotnet test`, SDK 10.0.300):

```
Passed!  - Failed:     0, Passed:     4, Skipped:     0, Total:     4
```

(the 4 facts: StructCase, SliceCase, VersionMismatchCase,
CallbackCase against the probe `.so`).

AC4 stress on r141 (console `--stress`, 8 thread-pool workers):
a 2,000,000-call uncounted warm-up first (a .NET host acquires
GC/native heap segments in steps long after startup; without it
those one-off acquisitions land inside the measured loop —
observed as isolated ~2 MB RSS steps between plateaus, never
linear growth). The measured loop is 10 chunks of 100,000 calls,
RSS sampled at a symmetrically forced GC at every chunk; AC
samples are measured call 100,000 and call 1,000,000:

```
STRESS_WARMUP calls=2000000 rss_kb=48136 live_handles=0
STRESS_CHUNK chunk=1 calls=100000 rss_kb=48820 gc_heap_kb=100
STRESS_CHUNK chunk=7 calls=700000 rss_kb=50456 gc_heap_kb=100
STRESS_CHUNK chunk=10 calls=1000000 rss_kb=50456 gc_heap_kb=100
STRESS threads=8 rss_at_100k_kb=48820 rss_at_1m_kb=50456 growth_pct=3.35 live_handles=0 freed_handles=3000000
STRESS_OK
```

(one native allocator step between chunks 6-7, flat on both
sides; every handle freed through `skott_json_free_handle`,
live handles back to 0.)

AC5 fuzz on r141 (`test/fuzz_seed_driver.c`, fixed seed 20261221
committed in the driver):

```
FUZZ_SEED abi_version=1 seed=20261221 inputs=100000
FUZZ_SEED_RESULT seed=20261221 inputs=100000 ok=5697 err=94303 crashes=0 timeouts=0 oob=0 disagreements=0
FUZZ_SEED_OK
```

AC6 package on r141 (`rt-libs/nuget/build-package.sh`):

```
Successfully created package 'SkottLang.Json.0.1.0.nupkg'
  218512  runtimes/linux-x64/native/libskott_json.so
build-package: NUPKG_VERIFIED
```

README greps pass for `linux-x64 (glibc) only`, `2.35`,
`x86-64-v3`, `kernel >= 6.18`.

## Follow-up round 2 (cap findings, r141 `~/e07s03-run2`)

Cap APPROVED with fail-open findings; fixed before merge. All
runs below on r141 (SDK 10.0.300, gcc 13.3.0), fresh directory
`~/e07s03-run2` (real `.so` copied out of `~/e07s03-run`, which
was not touched).

(1) Load-level ABI mismatch: `rt-libs/nuget/test/load-level.test.sh`
+ `stub_abi999.c` (exports `skott_json_abi_version()==999`) drive
the harness `--load-only` in a subprocess via `SKOTT_JSON_SO`:

```
LOAD_LEVEL_TEST_OK
```

Mutation proof: deleting `CheckAbiVersion(AbiVersion())` from
the static ctor in the r141 copy makes case 1 print
`LOAD_OK abi=999` and the test fail (`LOAD_LEVEL_TEST_FAIL`).

(2) `SKOTT_JSON_SO` set-but-missing now fails closed in
`Native.cs` (`FileNotFoundException` naming the path, no
fallthrough); load-level case 2 covers it. Mutation proof:
restoring the old `File.Exists` fallthrough makes case 2 fail
(the bare-soname `DllNotFoundException` names neither
`SKOTT_JSON_SO` nor the missing path).

(3) `build-package.sh` deletes `*.nupkg` before pack and
requires exactly one `.nupkg` afterwards; stale-artifact case
added to `test/build-package.test.sh` (`BP_TEST_SO`):

```
BUILD_PACKAGE_TEST_OK
```

(4) Header comment now cites `test/check-docs.py` (was the
nonexistent `test/check-cabi.py`); `check-docs.py` re-run:
`DOCS PASS`.

(5) `fuzz_seed_driver.c` rewritten: fork-supervised worker,
shared-memory counters, BOTH validate and parse timed (>1 s
counted), parent hang watchdog kills a >1 s call, `crashes`
derived from `waitpid` status. Recorded run (same seed, counts
match round 1):

```
FUZZ_SEED abi_version=1 seed=20261221 inputs=100000
FUZZ_SEED_RESULT seed=20261221 inputs=100000 ok=5697 err=94303 crashes=0 timeouts=0 oob=0 disagreements=0 completed=100000 crashed_iter=-1 crash_signal=0 hang_iter=-1
FUZZ_SEED_OK
```

Negative proof: against a stub `.so` whose validate segfaults,
the supervisor reports `crashes=1 crashed_iter=0 crash_signal=11`
+ `FUZZ_SEED_FAIL` (exit 4) + `completed=0`.
Sibling `boundary_driver.c` (same literal pattern) gained a
fatal-signal handler printing `crashes=1` + exit 70; 10,000-call
run: `BOUNDARY_OK`, `failures=0`; against the segfaulting stub
it prints `crashes=1 ... signal=11` and exits 70.

Regression at round-1 counts: xUnit `Passed: 4, Failed: 0`;
console `DOTNET_TESTS_OK`; probe `PROBE_OK apply=57`;
stress `growth_pct=3.37 live_handles=0 STRESS_OK`.

## Notes

- The shipped API takes no callback; the callback case exists only
  against the E07-S01 probe `.so` (`probe_apply`), per AC3.
- Wrappers must never unload the `.so` while host threads may be
  inside it (thread-local-destructor caveat, M5-ffi-inventory.md);
  the .NET wrapper loads once at startup (static constructor) and
  never unloads.
- The C# console harness (`SkottLang.Json.Tests`) prints the same
  `CASE` lines as `c_abi_test.c`; the xUnit project
  (`SkottLang.Json.XunitTests`, exact pins Microsoft.NET.Test.Sdk
  17.11.0 / xunit 2.9.2 / xunit.runner.visualstudio 2.8.2) carries
  the `dotnet test` facts for AC2/AC3.
