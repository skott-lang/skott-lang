# M5 JSON core gate — E07-S02 (rt-libs/json)

Compiler pin: rev `3237c1496bb7566637d2bacf51c67d8c984d4e56`
(skott.toml `[compiler]`). Host: r38 (`skott@192.168.1.40`, as
`skott`); dlopen run host r141 (`skott@192.168.1.141`, kernel
7.0.0-29-generic). Command: `scripts/r38-gate.sh json`.

**GATE PASS** (recorded 2026-12-21).

Scope note (round 4, E02-S08 landed at d87058f): the literal
checks now run on r38 — `skott check --mode proved
rt-libs/json/core/src/skott_json_core.skott` exits 0 and
`--mode unproved` exits 0 (recorded below). The `json` gate mode
remains for what the CLI cannot do: the multi-crate Bazel graph
(`exports/`/`harness/`/`caller/` import `skott_json_core` by crate
name; the adapter generates one crate per source with only
`//library/std` deps) plus the conformance/property suites. Why
the check entry is a hand-written `.skott` import entry, not the
bare `.rt`: the adapter names its crate by file stem (so the
entry stem is `skott_json_core`, the name the ghost import and
proofs use) and builds a `rattle_binary`, which needs a `main`
and an allocator a library root must not carry (bare `.rt` fails
RATTLE-BUILD-LINK). Since the CLI rt-import fix, the entry uses
the import route — `using "skott_json_core.rt";` — and
`prepareSources` stages the imported `.rt` beside the generated
`.rt` and into the generated crate (`src/skott_json_core.rt`),
where the emitted plain `mod skott_json_core;` resolves it. (The
emitter used to produce `#[path = "..."] mod ...`; the pinned
compiler's bodies step rejects the `path` attribute as unknown,
verified live on r38, so emission is a plain `mod <stem>;` with
staging flattened to `<stem>.rt`.) The entry is one item-position
`rt{}` trailer (targets attr, allocator, `main`) plus the
`using` import; the crate-root `#![targets(...)]` moved from the
library root into the trailer because an inner attribute cannot
live in an imported submodule. The former generated-wrapper
entry (`core/make-check-entry.sh`) is retired. proofs/ aux sits
beside the sources (`core/src/proofs/`); gate and build-so copies
map it to the crate-root `proofs/` Bazel reads. AC4 coverage:
the entry transpiles with 0 diagnostics and coverage
`{rtBlock: 1, rtImport: 1}`; both `parseRtBlock` and
`parseRtImport` are `passthrough` in docs/grammar-coverage.md,
so 0 `rejected` hits. One coupling the import route exposed:
Rattle's proof namespaces are crate-root-centric (a ghost import
may name only `Rattle.NAME.specs`/`Rattle.NAME.types`, and
`crate.given` aggregates root-module givens under module-prefixed
given names), so the core now sits in a `skott_json_core`
submodule under a thin crate-root wrapper in BOTH layouts
(`src/lib.rt` for the Bazel crate, the entry trailer for the
`skott check` crate) — identical module paths everywhere.
`JsonError` is defined at the crate root in both wrappers (the
`.types` namespace covers only root-defined types; the submodule
imports it via `use crate::JsonError`), and the proof abbrevs in
`proofs/Invariants.antt` carry the `skott_json_core-` module
prefix. The audit-tool
run for AC5 now PASSes against the real `skott_audit_proof`
(`auditProof` in `packages/mcp`, `read-tools.ts`): since the
E03-S06 follow-up the tool also scans BUILD/BUILD.bazel for
`rattle_*` rules with `proved = False` (the source form
`#[proved=False]` is rejected by the pinned Rattle compiler
as an unknown attribute, recorded on r38). It reports exactly
one `trusted-boundary` finding at
`rt-libs/json/exports/BUILD.bazel`, and removing the
`[audit] trusted` entry (verified in a temp copy) flips it
to the cheat kind `proved=false`; exact outputs are pinned
by `rt-libs/json/test/audit-check.mjs`. The
`[audit] trusted` entry itself is in the E03-S06 format and
is read correctly (`readSkottTomlTrusted` returns
`["rt-libs/json/exports"]`).

What "proved" covers: every function in `core/` is `#[total]`
(termination by loop measures `length - i`); the validator loop
invariant bounds `i ≤ length` and `stack ≤ 128` (MAX_DEPTH);
`validate`/`parse` ensure any error offset is `≤ length bytes`
and any error code is `≤ 8`; `err` ties the returned record to its
code/offset arguments. Indexing is guarded (`bytes[i]` only under
`i < len`, `get` elsewhere), discharging out-of-bounds goals. No
theorem covers the joined `.so` or the `exports/` boundary crate.

## Per-AC status

| AC                                                                                                                                          | Status                           | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC1 `validate(&[u8]) -> Result<(), JsonError{code, offset}>`, core proved (no OOB, termination, depth cap)                                  | PASS (literal)                   | `skott check --mode proved rt-libs/json/core/src/skott_json_core.skott` → `proved=ok verdict=accepted`, exit 0 (below); also `RESULT json-core-proved pass`; `core/src/skott_json_core.rt`, `core/src/proofs/{Lib,Invariants}.antt`                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| AC2 vendored JSONTestSuite at pinned commit + sha256, 58 hand cases (every error code, depth beyond cap, 1 MiB string), impl-defined listed | PASS                             | `SUITE y_pass=95/95 n_pass=188/188`, `HAND pass=58/58`; pin `1ef36fa01286573e846ac449e8683f8833c5b26a`, manifest sha256 `ca992df8…` (over `*.json` + LICENSE, verified in a temp dir before swap) checked by `test/vendor-suite.sh --verify` in the gate; 35 impl-defined cases listed by `test/harness.py` (20 accept / 15 reject). Licence MIT test-only in `rt-libs/json/NOTICE`. Packages do not exist yet (E07-S03/S04); `test-data/` is outside both package trees                                                                                                                                                                                                                                       |
| AC3 parse accepts exactly what validate accepts; typed accessors; 1000-doc property test, fixed seed 20261221                               | PASS                             | `PROPERTY agree=1000/1000 mismatches=0 accessor_checked=544`, sha256 `254c08a7…` (same seed ⇒ same documents, checked in-process); accessor values (type, string/number spans, array len/item0, object_get) asserted against a Python byte-level reference over the 1000 docs in `test/property.py`; `number_f64` in `exports/` exercised by `test/dlopen_test.c`                                                                                                                                                                                                                                                                                                                                              |
| AC4 `skott check` + coverage 0 rejected                                                                                                     | PASS                             | proved exit 0 and unproved exit 0 on the import-route entry (below); transpile diagnostics=[] coverage={rtBlock:1, rtImport:1}, both passthrough (docs/grammar-coverage.md) → 0 `rejected` hits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| AC5 trusted-boundary layout + `[audit] trusted`                                                                                             | PASS                             | `core/` proved, `exports/` proved=False depends on core; `[audit] trusted = ["rt-libs/json/exports"]` in `skott.toml` (read back correctly by `readSkottTomlTrusted`); audit run via `rt-libs/json/test/audit-check.mjs` → `AUDIT PASS`: exactly one `trusted-boundary` finding at `rt-libs/json/exports/BUILD.bazel:8`, no cheat-kind finding, `clean: false` with `unchecked: ["weakened-contract"]` (no baseline); removing the trusted entry in a temp copy flips it to `proved=false` (exact outputs below). `RESULT json-so-build pass` (sandboxed via `scripts/build-so.sh`, round 4); `RESULT json-so-dlopen-r38 pass (informational)` and gating dlopen on r141 printed `JSON_DLOPEN_OK` (7.0 kernel) |
| AC6 wording strings                                                                                                                         | PASS (backed, honestly labelled) | `DOCS PASS` from `test/check-docs.py`: README contains "core proved, boundary tested (1M calls, fuzz)", states the joined `.so` is not covered by a theorem, and contains no "fully verified"; the 1M/fuzz claim is backed by recorded `json-boundary` evidence above (BOUNDARY calls=1000001; FUZZ method=libfuzzer-structure-aware-uninstrumented execs=174408797 cov=73 ft=353 corpus=211 — the `.so` cannot be SanitizerCoverage-instrumented at this pin since Rattle emits x86-64 itself, so cov/ft measure the harness's synthetic feedback only, recorded and labelled as such) which check-docs.py now requires                                                                                       |
| AC7 frozen API + stable error-code table + caller crate                                                                                     | PASS                             | `RESULT json-caller pass` (caller crate compiles/runs against `validate(&[u8]) -> Result<(), JsonError>` + `parse`); `check-docs.py` extraction diff: 8 codes, source `pub const …: u32` == README table                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## Gate run (recorded)

Literal `skott check` on r38 (import-route round, r38 log
`/tmp/cliimp-json-check5.log`; earlier round-4 wrapper transcripts
superseded):

```
PROVED_EXIT=0
UNPROVED_EXIT=0
```

```
scripts/r38-gate.sh json
RESULT  json-core-proved     pass
RESULT  json-bins-build      pass
RESULT  json-caller          pass
SUITE y_pass=95/95 n_pass=188/188
HAND pass=58/58
IMPL-DEFINED (35):            20 accept / 15 reject (full list printed by test/harness.py)
PROPERTY seed=20261221 count=1000 sha256=254c08a773cbb328d9caea7aab47db00b8579cafa8d2761729b7b0035cac9733
PROPERTY agree=1000/1000 mismatches=0 accessor_checked=544
DOCS codes=8 wording=checked boundary_evidence=checked / DOCS PASS
RESULT  json-so-build        pass
JSON_DLOPEN_OK
RESULT  json-so-dlopen-r38   pass (informational)
GATE PASS
```

Boundary gate (`scripts/r38-gate.sh json-boundary`, round 2):

```
RESULT  json-boundary-so     pass
RESULT  json-boundary-1m     pass   calls=1000001
RESULT  json-boundary-fuzz   pass   method=libfuzzer-structure-aware-uninstrumented execs=174408797 cov=73 ft=353 corpus=211
GATE PASS
```

Gating dlopen on r141 (kernel 7.0.0-29-generic): `file` reports
"ELF 64-bit LSB shared object, x86-64"; `test/dlopen_test.c`
compiled there printed `JSON_DLOPEN_OK`, exit 0 (abi version,
validate ok + `{code 1, offset 3}` record, parse/value_type/
string_span/number_span/number_f64, free_handle).

## AC5 audit run (recorded, E03-S06 follow-up)

Real exported tool function (`auditProof`,
`packages/mcp/src/read-tools.ts`) against
`rt-libs/json/exports`, via the pin script
`node rt-libs/json/test/audit-check.mjs` (requires the built
mcp dist). The tool now scans BUILD/BUILD.bazel for
`rattle_*` rules carrying `proved = False` (masked
comments/strings, multi-line calls), classified by the
`[audit] trusted` crate directory:

```
AUDIT {"findings":[{"kind":"trusted-boundary","file":"rt-libs/json/exports/BUILD.bazel","span":{"startLine":8,"startCol":5,"endLine":8,"endCol":19}}],"clean":false,"unchecked":["weakened-contract"]}
AUDIT-NO-TRUSTED-ENTRY {"findings":[{"kind":"proved=false","file":"rt-libs/json/exports/BUILD.bazel","span":{"startLine":8,"startCol":5,"endLine":8,"endCol":19}}],"clean":false,"unchecked":["weakened-contract"]}
AUDIT PASS (one trusted-boundary finding at exports/BUILD.bazel; entry removal flips it to proved=false)
```

(The entry-removal run executes in a temp copy of the crate
plus toml; the real `skott.toml` is never edited. Scope:
the pin audits `rt-libs/json/exports` — the sibling
harness/caller `rattle_binary(proved = False)` drivers are
outside the AC5 crate and would report `proved=false` if
audited. History: round 5 recorded `findings: []` when the
tool scanned only `.skott`/`.rt` sources and the
`#[proved=False]` source form was rejected by pinned
Rattle as an unknown attribute on r38; the Bazel scan above
is the fix.) `clean` stays false in both runs: a finding
exists, and without a baseline `weakened-contract` is
unchecked (E03-S06 semantics).

The pin script asserts this exact output, so any future
change to the marker model fails the pin and forces a joint
update of script + this doc.

## Boundary evidence (round 2 — backs the AC6 "1M calls, fuzz" wording)

`scripts/r38-gate.sh json-boundary`: builds `libskott_json.so` on
r38 via the `build-so.sh` shape (sandboxed), pushes the `.so`, the
C drivers (`rt-libs/json/test/boundary_driver.c`,
`fuzz_driver.c`) and the suite+hand corpus to r141, and runs both
drivers there as `skott` inside the run-tier sandbox shape
(`bwrap --unshare-net --ro-bind / / --tmpfs $HOME --tmpfs /tmp
--tmpfs /dev/shm`, work dir bound in, clean env, `nice -n 15
taskset -c 0-23`; network off, real `$HOME` hidden). Corpus:
377 regular files (318 suite `*.json` + suite LICENSE + 57 hand
`*.json` + hand manifest.jsonl); the loader feeds every regular
file in the two dirs as input bytes. The 1 MiB-string
hand case is generated by `test/harness.py`, not committed, so it
rides the harness leg, not this corpus count.

(a) 1M-call driver: cycles corpus files, mutated corpus copies
and fresh random buffers (random lengths incl. 0, plus explicit
NULL/len edge calls), calling validate/parse/accessors/free and
asserting validate/parse agreement and error-record bounds
(code 1..8, offset <= len) plus span bounds on every call:

```
BOUNDARY calls=1000001 validate=353443 parse=353443 accessors=234492 free=58623 crashes=0 failures=0 live_handles=0 rss_start_kb=2176 rss_end_kb=2328
FUZZ method=libfuzzer-structure-aware-uninstrumented execs=174408797 cov=73 ft=353 corpus=211 crashes=0 leaks=0 budget_seconds=600
```

(b) Fuzz run: `clang -O1 -g -fsanitize=fuzzer,address` libFuzzer
harness (`test/fuzz_driver.c`) dlopening the `.so`, seeded with
the 375 suite+hand corpus files, `-max_total_time=600
-max_len=16384 -timeout=10 -rss_limit_mb=2048`, run sandboxed on
r141 as above. Result: `Done 174408797 runs in 601 second(s)`,
final line `#174408797 DONE cov: 73 ft: 353 corp: 211/13964b`,
exit 0, no AddressSanitizer/LeakSanitizer report and no crash
artifact (`leaks=0` is the gate's assertion of that absence
under ASan leak detection).

Coverage honesty (round 3): the pinned Rattle backend compiles
`.rt` MIR to x86-64 machine code itself — there is no C or LLVM
emission and no cc-toolchain compile step for library code at
this pin (checked read-only in `/data/skott/src` on r38:
`compiler/backend`, `bootstrap/BACKEND.md`, `bazel/rules.bzl`),
so `-fsanitize-coverage` / `-fsanitize=fuzzer-no-link` cannot be
passed to the JSON code and the `.so` is UNINSTRUMENTED:
libFuzzer receives no edge-coverage feedback from the parser.
Round 2's run confirmed this empirically (cov 9, seed corpus
minimized to 5 entries — blind byte mutation). The round-3
harness therefore uses (i) a structure-aware custom
mutator/crossover over JSON tokens (string escapes, number
forms, literals, nesting edits) and (ii) harness-synthesized
feedback via `__sanitizer_cov_trace_cmp4` keyed on the boundary
outcome (error code + offset, value type + span buckets, f64
exponent bucket) and on the input's token-shape class, so the
corpus keeps structurally diverse inputs: ft grew to 353 with
`#N NEW` corpus additions through the run and a final corpus of
211 entries. The reported cov=73/ft=353 measure the harness and
its synthetic feedback ONLY, never the `.so`'s own edges; the
method label says so in every evidence line. Had libFuzzer
failed to build, the gate falls back to the random+mutation
driver at 5,000,000 calls labelled `in-process-random-mutation`.

ASan scope: the fuzz/boundary DRIVERS are ASan-instrumented and
the `.so` is NOT (uninstrumented per above), so ASan checks the
harness's own memory handling and reports leaks of handles the
harness fails to free; the core's memory safety itself rests on
its Rattle proof (`json-core-proved`), not on ASan.

`test/check-docs.py` now refuses the plain AC6 phrase unless both
evidence lines above exist in this doc with calls/execs >=
1,000,000, crashes=0, leaks=0, a method label, and — for any
libFuzzer method — recorded cov/ft/corpus figures (for an
`instrumented` method additionally cov >= 100, a floor justified
there: a JSON validator's modes yield hundreds of edges once
instrumented, so <100 would mean instrumentation is not reaching
the parser) — the wording is backed, not aspirational.

Two defects found and fixed by this gate during the round:
`[1` at EOF was accepted (number-at-EOF now requires an empty
container stack), and the vendoring manifest hash was
locale-sensitive (now `LC_ALL=C sort -k2`, same recorded sha256).
