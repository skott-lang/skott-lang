# M5 JSON core gate — E07-S02 (rt-libs/json)

Compiler pin: rev `3237c1496bb7566637d2bacf51c67d8c984d4e56`
(skott.toml `[compiler]`). Host: r38 (`skott@192.168.1.40`, as
`skott`); dlopen run host r141 (`skott@192.168.1.141`, kernel
7.0.0-29-generic). Command: `scripts/r38-gate.sh json`.

**GATE PASS** (recorded 2026-12-21).

Scope note (prerequisites not yet landed): `skott check --mode
proved` (E02-S08), the grammar coverage table (E02-S03), and the
audit tool (E03-S06) do not exist yet. This round proves the core
on r38 via the `json` gate mode using the same proved-target
mechanics as the `contracts` mode (proved `rattle_library` target
built with `proofs/` aux present). `skott check --mode proved`
replaces the gate mode once E02-S08 lands. AC4 (`skott check`
unproved+proved exit 0, coverage 0 `rejected`) is PENDING
E02-S03/E02-S08. The audit-tool run for AC5 is PENDING E03-S06;
the `[audit] trusted` entry is in place in the E03-S06 format
(`trusted = ["<crate or path>"]`, AC4 of E03-S06).

What "proved" covers: every function in `core/` is `#[total]`
(termination by loop measures `length - i`); the validator loop
invariant bounds `i ≤ length` and `stack ≤ 128` (MAX_DEPTH);
`validate`/`parse` ensure any error offset is `≤ length bytes`
and any error code is `≤ 8`; `err` ties the returned record to its
code/offset arguments. Indexing is guarded (`bytes[i]` only under
`i < len`, `get` elsewhere), discharging out-of-bounds goals. No
theorem covers the joined `.so` or the `exports/` boundary crate.

## Per-AC status

| AC | Status | Evidence |
|---|---|---|
| AC1 `validate(&[u8]) -> Result<(), JsonError{code, offset}>`, core proved (no OOB, termination, depth cap) | PASS via gate mode (PENDING `skott check --mode proved`, E02-S08) | `RESULT json-core-proved pass` below; `core/src/lib.rt`, `core/proofs/{Lib,Invariants}.antt` |
| AC2 vendored JSONTestSuite at pinned commit + sha256, 58 hand cases (every error code, depth beyond cap, 1 MiB string), impl-defined listed | PASS | `SUITE y_pass=95/95 n_pass=188/188`, `HAND pass=58/58`; pin `1ef36fa01286573e846ac449e8683f8833c5b26a`, manifest sha256 `abc15ec8…` checked by `test/vendor-suite.sh --verify` in the gate; 35 impl-defined cases listed by `test/harness.py` (20 accept / 15 reject). Licence MIT test-only in `rt-libs/json/NOTICE`. Packages do not exist yet (E07-S03/S04); `test-data/` is outside both package trees |
| AC3 parse accepts exactly what validate accepts; typed accessors; 1000-doc property test, fixed seed 20261221 | PASS | `PROPERTY agree=1000/1000 mismatches=0`, sha256 `254c08a7…` (same seed ⇒ same documents, checked in-process); accessors `value_type`, `string_span`, `number_span`, `array_len`, `array_item`, `object_get` in `core/src/lib.rt`, exercised by hand cases; `number_f64` in `exports/` exercised by `test/dlopen_test.c` |
| AC4 `skott check` + coverage 0 rejected | PENDING E02-S03/E02-S08 | not runnable this round |
| AC5 trusted-boundary layout + `[audit] trusted` | PASS layout/entry; audit run PENDING E03-S06 | `core/` proved, `exports/` proved=False depends on core; `[audit] trusted = ["rt-libs/json/exports"]` in `skott.toml`; `RESULT json-so-build pass` (sandboxed via `scripts/build-so.sh`); `RESULT json-so-dlopen-r38 pass (informational)` and gating dlopen on r141 printed `JSON_DLOPEN_OK` (7.0 kernel) |
| AC6 wording strings | PASS | `DOCS PASS` from `test/check-docs.py`: README contains "core proved, boundary tested (1M calls, fuzz)", states the joined `.so` is not covered by a theorem, and contains no "fully verified" |
| AC7 frozen API + stable error-code table + caller crate | PASS | `RESULT json-caller pass` (caller crate compiles/runs against `validate(&[u8]) -> Result<(), JsonError>` + `parse`); `check-docs.py` extraction diff: 8 codes, source `pub const …: u32` == README table |

## Gate run (recorded)

```
scripts/r38-gate.sh json
RESULT  json-core-proved     pass
RESULT  json-bins-build      pass
RESULT  json-caller          pass
SUITE y_pass=95/95 n_pass=188/188
HAND pass=58/58
IMPL-DEFINED (35):            20 accept / 15 reject (full list printed by test/harness.py)
PROPERTY seed=20261221 count=1000 sha256=254c08a773cbb328d9caea7aab47db00b8579cafa8d2761729b7b0035cac9733
PROPERTY agree=1000/1000 mismatches=0
DOCS codes=8 wording=checked / DOCS PASS
RESULT  json-so-build        pass
JSON_DLOPEN_OK
RESULT  json-so-dlopen-r38   pass (informational)
GATE PASS
```

Gating dlopen on r141 (kernel 7.0.0-29-generic): `file` reports
"ELF 64-bit LSB shared object, x86-64"; `test/dlopen_test.c`
compiled there printed `JSON_DLOPEN_OK`, exit 0 (abi version,
validate ok + `{code 1, offset 3}` record, parse/value_type/
string_span/number_span/number_f64, free_handle).

Two defects found and fixed by this gate during the round:
`[1` at EOF was accepted (number-at-EOF now requires an empty
container stack), and the vendoring manifest hash was
locale-sensitive (now `LC_ALL=C sort -k2`, same recorded sha256).
