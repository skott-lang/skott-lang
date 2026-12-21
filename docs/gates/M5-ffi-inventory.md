PASS

# M5 gate — shared-object feasibility + FFI inventory (E07-S01, SPK9 step 0)

Recipe: `scripts/build-so.sh` (probe crates authored for this story;
upstream `tests/ffi/images` shape: `proved=False` `rattle_library`,
`rattle_exports`, linked shared `cc_binary(linkshared=True)`,
`rattle_join`). Every bazel spawn goes through the policy-sandbox
package's `runSandboxed` (the only spawner) with the
`packages/compiler-adapter/src/check.ts` `specFor` binds/env shape
(compiler tree + Bazel output root RW, `.skott/out` RW, bazelisk home
RO + `BAZELISK_HOME` forward, `nice 15` + `taskset -c 0-23`). No bare
bazel/rattle is spawned by the recipe or the gate; the audit log
(`<project>/.skott/audit.log`, mode 0600) records one `allow` record
per spawn and a `refuse` record for the fail-closed probe-less run
(bare ssh env without the wrapper's toolchain PATH/`SKOTT_BAZEL`).

Driver: `scripts/r38-gate.sh so-build` — detached recipe on r38 as
`skott` (log `/data/skott-run/e07s01/build.log`), then the dlopen run
on r141 (gating) and on r38 (informational, non-gating).

## Hosts (AC2)

| Host | Role | `uname -r` | CPU (x86-64-v3 flags) | glibc (`ldd --version`) | gcc |
| --- | --- | --- | --- | --- | --- |
| r38 `skott@192.168.1.40` (`nodesv1`, uid 1001) | build/check | 5.15.0-208-generic | Xeon Silver 4214R — full `flags` line in gate `FACTS` output; `gcc -march=x86-64-v3` compile-and-run probe `X86_64_V3_PROBE_OK` | GLIBC 2.35 (Ubuntu 2.35-0ubuntu3.19) | 11.4.0 |
| r141 `skott@192.168.1.141` (uid 1003) | run | 7.0.0-29-generic | CPU — full `flags` line in gate `FACTS` output; `gcc -march=x86-64-v3` compile-and-run probe `X86_64_V3_PROBE_OK` | GLIBC 2.39 | 13.3.0 (+ clang 18.1.3) |

x86-64-v3 is present on both hosts, evidenced per host by the
full CPU `flags` line recorded in the gate's `FACTS` output and a
`gcc -march=x86-64-v3` compile-and-run probe (both `OK` on the
2026-12-21 re-run) — not by an `avx2|bmi2|fma` substring grep. Minimum glibc for the packages
is therefore **2.35** (build host r38), recorded in
`rt-libs/README.md` together with the labels "linux-x64 (glibc)
only", "x86-64-v3 CPU" and "Linux kernel >= 6.18 for the
verification claims" (AC7).

## Results

Recorded run: `scripts/r38-gate.sh so-build` exit 0 (`GATE PASS`),
2026-12-21, as `skott` on both hosts, never root.

- Recipe (r38): proved core target OK, joined `probe_shared` OK
  (both `audit-decision=allow`, one audit record per spawn);
  `file`/`readelf` verdict: ELF `Type: DYN` shared object
  (`file` on the Mac: "ELF 64-bit LSB shared object, x86-64,
  dynamically linked"). Exported symbols verified with
  `nm -D`: `probe_add`, `probe_mul`, `probe_sum_of_squares`,
  `probe_apply`. Newest GLIBC symbol version required: 2.34
  (inside the 2.35 build-host floor).
- r141 (gating, kernel 7.0):
  `probe_add(40,2)=42 probe_mul(6,7)=42 probe_sum_of_squares(10)=385 probe_apply(cb,5)=57`,
  `PROBE_LOADER_OK`, exit 0. After dlopen + calls:
  **VmSize 274256 kB, VmRSS 1564 kB** (`VmData 270696 kB` is the
  loader's own mappings; VmRSS is the resident row AC5 asks for).
- r38 (informational, kernel 5.15, non-gating): same four values,
  `PROBE_LOADER_OK`, VmSize 274344 kB, VmRSS 1148 kB. Recorded,
  does not gate (AC2).

## AC4 — proved core / unproved exports split

- `core/` is a proved `rattle_library` (target `skott_probe_core`:
  the crate id is its target name and upstream `//library/core`
  already owns the name `core`, so the directory is `core/` but the
  target cannot also be `core` — upstream `_check_names` would
  reject the duplicate in one programme). Its two functions carry
  `requires`/`ensures` contracts proved with the auto tactic
  (`proofs/Lib.antt` aux in the crate).
- Proved check of `core` alone: **contracts-way**, i.e. building the
  proved `rattle_library` target with `proofs/` aux present — the
  same way `scripts/r38-gate.sh contracts` proves contract
  programmes. Exit 0, theorem artifacts for `skott_probe_core`
  produced. **Obligation discharged (E02-S08 landed, d87058f):**
  the literal check was run on r38 in E07-S02 round 4 — the probe
  core extracted from `scripts/build-so.sh`'s embedded strings
  into a temp project, wrapped in one `rt{}` block with a `main`
  trailer (a bare library `.rt` fails the CLI's `rattle_binary`
  verdict for want of `main-claim`), proofs beside the source:
  `skott check --mode proved src/skott_probe_core.skott` →
  `proved=ok verdict=accepted`, exit 0. The `.so` recipe itself
  still builds the proved target via Bazel because the joined
  image needs the two-crate graph the CLI does not generate; the
  core-alone proved check is literal-capable and demonstrated.
- `exports/` is `proved=False`, depends on the proved core crate,
  and is joined into the shared image by `rattle_join`. It links
  and loads (below).
- **No theorem covers the joined result.** `rattle_join`'s own
  docstring: "Adds a crate's code to an image that links its
  `rattle_exports`. No verdict covers the result." The proved
  claims cover `core` (and the upstream libraries below it) alone;
  the `exports` boundary and the joined `.so` are tested, not
  proved. Package wording must say "core proved, boundary tested",
  never "fully verified" (E07-S02 AC6).

## AC5 — callback, size/RSS, thread-local-destructor caveat

- Callback row: `probe_apply(cb, 5)` exports a function taking an
  `extern "C" fn(u64) -> u64` callback (precedent
  `tests/ffi/callbacks`); the C loader's callback runs and the
  result is the expected value (loader output in Results above).
- Size/RSS row: after `dlopen` + calls the loader prints `VmSize`
  and `VmRSS` from `/proc/self/status` (Results above).
- Thread-local-destructor caveat: Rattle thread-local destructors
  are NOT the host's `pthread_key` destructors. If foreign code
  (C/.NET/Node host) started a thread that is still inside the
  `.so` — or merely still alive with Rattle thread-locals
  initialised — when the host `dlclose`s the library, the runtime
  cannot run those thread-local destructors for that thread:
  their storage disappears with the mapping, and a later call back
  into the library from such a thread is undefined. Hosts must
  join/stop every thread that has entered the library before
  `dlclose` (upstream `tests/ffi/images/loader.c` demonstrates the
  hazard shape: it loads, calls on a spawned thread, and `dlclose`s
  while that thread is still alive — safe there only because the
  thread has finished its library call before returning). The
  shipped wrappers (E07-S03/S04) must therefore never unload the
  `.so` while host threads may be inside it; load once, call,
  unload at process exit only.

## FFI inventory (AC3) — 52 files (superset; 36 literal `extern "C"`)

Measured counts at the pin (rev
`3237c1496bb7566637d2bacf51c67d8c984d4e56` per `skott.toml`) over
the pinned tree on r38 at `/data/skott/src`:
`grep -rl 'extern "C"' tests --include='*.rt'` yields **36 files
with literal `extern "C"`**, and `grep -rl 'extern'` yields **52
files with any `extern`**. All 52 files are inventoried below as a
superset of the 36, each row labelled with its ABI literal. The
PRD AC3 premise ('52 `extern "C"` test files') does **not** hold
at this pin — it is corrected here (PRD erratum: 36 literal,
52 any-extern inventoried as superset). Reconciliation of the
label count: the table labels **37** rows `extern "C"` = the 36
grep-literal files **plus row 51** (`random/src/topics/foreign.rt`),
whose `extern "C"` appears only in macro text — a labelling
judgement, not a grep-literal match. The remaining rows use
`extern "Rust"`/`extern "Rattle"` blocks or `extern crate`.
Row count = 52 = the any-`extern` census; literal-C completeness
(the 36) is what AC3's premise actually names.
Classification is by the signature shape in the file (a struct
type / slice type / fn-pointer type appearing in an extern or
exported signature), not by internal-only types. `SPK9` marks the
cases named for SPK9 (E07-S03/S04): struct, slice, callback and
the shared-image recipe shape.

| # | File (under pinned tree `tests/`) | ABI literal | Covers | SPK9 |
| --- | --- | --- | --- | --- |
| 1 | alignment/foreign.rt | `extern "C"` | callbacks | |
| 2 | alignment/library.rt | `extern "C"` | none | |
| 3 | errors/foreign/blocks.rt | `extern "C"` (+system/Rust) | structs | |
| 4 | errors/foreign/definitions.rt | `extern "C"` | none | |
| 5 | errors/foreign/drop_marks.rt | none (Rust) | none | |
| 6 | errors/foreign/drops.rt | none (Rust) | none | |
| 7 | errors/foreign/markers.rt | none (Rust) | none | |
| 8 | errors/foreign/models.rt | none (Rust) | none | |
| 9 | errors/foreign/pointers.rt | `extern "C"` | callbacks | |
| 10 | errors/foreign/signatures.rt | `extern "C"` | structs, slices, callbacks | |
| 11 | errors/foreign/transparent.rt | `extern "C"` | structs | |
| 12 | errors/foreign/uses.rt | `extern "C"` block | none | |
| 13 | errors/levels/lists.rt | `extern "C"` | callbacks | |
| 14 | errors/linked/blocks.rt | none (Rattle) | none | |
| 15 | errors/linked/marks.rt | `extern "C"` block | none | |
| 16 | errors/linked/targets.rt | none (Rattle) | none | |
| 17 | errors/modules/same_id_as_part.rt | `extern "C"` | callbacks | |
| 18 | errors/tests/unread_text.rt | `extern "C"` block | none | |
| 19 | ffi/callbacks/src/main.rt | `extern "C"` | callbacks | **callback case** (AC5 precedent) |
| 20 | ffi/called/src/main.rt | `extern "C"` | structs | **struct case** |
| 21 | ffi/closed_peer/src/main.rt | `extern "C"` block | none | |
| 22 | ffi/early/src/main.rt | `extern "C"` | none | |
| 23 | ffi/endless/src/main.rt | `extern "C"` | none | |
| 24 | ffi/environment/src/main.rt | `extern "C"` block | none | |
| 25 | ffi/forged/src/main.rt | `extern "C"` block | none | |
| 26 | ffi/images/src/lib.rt | `extern "C"` | none (scalar) | **shared-image recipe shape** |
| 27 | ffi/large/src/main.rt | `extern "C"` block | none | |
| 28 | ffi/large_values/src/main.rt | `extern "C"` | structs, callbacks | |
| 29 | ffi/late_return/src/main.rt | `extern "C"` | callbacks | |
| 30 | ffi/libc/src/main.rt | `extern "C"` | structs | |
| 31 | ffi/library/src/lib.rt | `extern "C"` | none | |
| 32 | ffi/main_ends/src/main.rt | `extern "C"` block | none | |
| 33 | ffi/probes/src/lib.rt | `extern "C"` block | none | |
| 34 | ffi/rust/handles/src/main.rt | none (Rust) | none | |
| 35 | ffi/rust/src/main.rt | none (Rust) | structs, slices | |
| 36 | ffi/signals/src/main.rt | `extern "C"` block | none | |
| 37 | ffi/transparent/errors/hidden.rt | `extern "C"` | structs | |
| 38 | ffi/transparent/src/main.rt | `extern "C"` block | structs | |
| 39 | ffi/two_words/src/main.rt | `extern "C"` | structs, callbacks | |
| 40 | ffi/values/src/main.rt | `extern "C"` | structs, slices, callbacks | **slice case** |
| 41 | ffi/verdict/src/main.rt | `extern "C"` | structs | |
| 42 | ffi/wide_results/src/main.rt | `extern "C"` | structs, callbacks | |
| 43 | language/forms/plain/main.rt | none (`extern crate`) | none | |
| 44 | language/linked/low/src/lib.rt | none (Rattle) | none | |
| 45 | programs/assuming/numbers/src/lib.rt | `extern "C"` block | slices | |
| 46 | programs/assuming/src/main.rt | `extern "C"` block | none | |
| 47 | programs/noting/hooks/src/lib.rt | none (Rattle) | none | |
| 48 | prover/linked/clauses/declares/src/lib.rt | none (Rattle) | none | |
| 49 | prover/linked/declares/src/lib.rt | none (Rattle) | none | |
| 50 | prover/linked/heap/declares/src/lib.rt | none (Rattle) | none | |
| 51 | random/src/topics/foreign.rt | `extern "C"` (macro-text judgement; not grep-literal) | structs, slices, callbacks | |
| 52 | random/src/topics/names.rt | none (`extern crate`) | none | |

A callback case is chosen from `tests/ffi/callbacks` (row 19) as
the AC requires, and this story additionally exercises a new
callback case of its own (`probe_apply` in the probe `.so`,
called from C) for AC5.

## AC6 — verdict

**PASS on line 1.** A loadable `.so` was produced by the
committed recipe through the sandbox policy, the proved/unproved
split links and loads, and the callback case runs from C. The
AC6 fallback (executable + JSON-over-stdio wrappers) is therefore
not chosen; E07-S02+ proceed against the `.so` recipe. If a later
compiler pin breaks the join, line 1 flips to `FALLBACK` with that
plan written here before any wrapper story proceeds.
