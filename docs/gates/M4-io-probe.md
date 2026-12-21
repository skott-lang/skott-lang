# M4 I/O probe gate — E05-S10 (AC1/AC2)

Compiler pin: rev `3237c1496bb7566637d2bacf51c67d8c984d4e56`
(`skott.toml [compiler]`, printed by the gate as `COMPILER_REV=3237c149…`
and confirmed on the host from `corpus/originals.lock`).
Build host: r38 (`skott@192.168.1.40`, `nodesv1`), pinned tree
`/data/skott-run/e02s07/tree/rattle`, run as user `skott` under
`nice -n 15 taskset -c 0-23`. Timed runs on r141 are E05-S01, not here.
Command: `scripts/r38-gate.sh samples` (probes + samples, see below).

Method: one tiny proved-mode program per primitive under
`bench-samples/probe/<primitive>/main.rt`. Each is built with the
proved `rattle_binary` target (plus an `--unproved` twin), then the
resulting binary is executed and its output checked exactly:

- args: `probe_args hello "two words" ""` → `args=3 bytes=14`
- stdin: `printf 'a\nb\nc\n' | probe_stdin` → `stdin_lines=3`
- file: `probe_file <file containing "hello\n">` → `file_bytes=6`

## Verdicts (AC1)

| Primitive | Verdict | Evidence |
| --- | --- | --- |
| args | PASS | `RESULT probe-args proved=pass unproved=pass run=pass out=args=3 bytes=14` |
| stdin | PASS | `RESULT probe-stdin proved=pass unproved=pass run=pass out=stdin_lines=3` |
| file | PASS | `RESULT probe-file proved=pass unproved=pass run=pass out=file_bytes=6` |

Compiler revision for every row above: `3237c1496bb7566637d2bacf51c67d8c984d4e56`.

What PASS means precisely: the std APIs exist in the pinned tree
(`std::env::args()` / `Args::next_bytes`, `std::io::stdin().lock().read_line`,
`std::fs::read_to_string`) and a program using them in an
`#[unconfined]` `main` builds in proved mode (the `.dev`/proved build
exits 0) and runs. The stdin/file reads are `#[unconfined]` std
functions — they carry no io-session guarantee; the proved part of
each sample is its total core logic. Programs that need io-session
guarantees would have to use the logged-session APIs
(`StdinSession`, `fs::logged`) with their heavier proofs; nothing in
E05-S02 may assume those guarantees from this probe.

## Restriction for task design (AC2)

Restriction line: **no primitive FAILed, so E05-S02 task design is
NOT restricted to a subset — tasks may use args, stdin lines and
file reads; but the FAILed-primitive guard is live:** any primitive
recorded FAIL here (none today) is recorded in this table, and
`scripts/check-io-primitives.ts` (reading this file) rejects a task
that uses a FAILed primitive. Its test
(`scripts/check-io-primitives.test.ts`) proves the reject path with
a FAILed-stdin fixture. E05-S02's task check must call
`node scripts/check-io-primitives.ts docs/gates/M4-io-probe.md bench-tasks/`
(exit 1 = violation listed, 3 = gate file unreadable, fail closed).

Accepted marker surface (pinned round 2, TC#BE-FAILPATH-SWEEP): the
checker's `PRIMITIVE_MARKERS` cover `env::args`/`args_os`/`args()`/
`Args::`/`next_bytes`, `stdin`/`read_line`/`StdinSession`/
`StdinLock`/`BufReader::new`/`read_to_end`, and `fs::read|write`/
`std::fs::File`/`File::open|create`/`read_to_string`/`OpenOptions`/
`BufReader::new`/`BufWriter::new`/`read_to_end`. A primitive used
only through those forms is rejected when FAILed; a form outside
this pinned surface (e.g. a renamed local alias for a std path) can
evade the text markers — stated plainly, E05-S02 reviewers must check
imports by eye as well.

## Samples (AC3)

5 sample CLIs under `bench-samples/`, each `main.rt` 100–300 lines,
each proved on the pinned rev, each with a one-line `edit.patch`
(main-only label/exit-line change) that re-proves after applying:

| Sample | Lines | I/O | Proved | Patched re-prove | Smoke |
| --- | --- | --- | --- | --- | --- |
| wordcount | 111 | stdin → stdout | pass | pass | `bytes=15 lines=2 words=3 longest=5` |
| csvsum | 147 | args + stdin → stdout | pass | pass | `sum=15 rows=2 skipped=1` |
| logfilter | 110 | args + stdin → stdout | pass | pass | echoes matching lines only |
| dedup | 117 | stdin → stdout bytes | pass | pass | `aabbbcc` → `abc` |
| argsum | 100 | args → stdout | pass | pass | `sum=30 valid=2 invalid=1` |

Line counts are `wc -l` of `main.rt` at authoring time (the gate
does not count; `scripts/r38-gate.sh samples` is the proved check).
Gate tail from the recorded run:

```
RESULT probe-args   proved=pass unproved=pass run=pass out=args=3 bytes=14
RESULT probe-file   proved=pass unproved=pass run=pass out=file_bytes=6
RESULT probe-stdin  proved=pass unproved=pass run=pass out=stdin_lines=3
RESULT argsum    proved=pass unproved=pass patched=pass smoke=pass
RESULT csvsum    proved=pass unproved=pass patched=pass smoke=pass
RESULT dedup     proved=pass unproved=pass patched=pass smoke=pass
RESULT logfilter proved=pass unproved=pass patched=pass smoke=pass
RESULT wordcount proved=pass unproved=pass patched=pass smoke=pass
SUMMARY samples all-pass
GATE PASS
```

## Sample/task separation (AC4)

Similarity script: `scripts/check-sample-similarity.ts`, token-shingle
(5 word tokens) Jaccard, **threshold 0.5** (at/above fails), fixed
in that script before any task exists. Run against `bench-tasks/`:

```
check-sample-similarity: PASS-by-vacuity - no comparable files under bench-tasks (absent or empty); no sample/task pairs exist to compare (samples found: 8)
```

`bench-tasks/` does not exist yet (E05-S02 has not run), so the
recorded verdict is **PASS-by-vacuity**: there are no task files to
compare against the samples. This is stated plainly rather than
claimed as a measured comparison; E05-S02 must re-run the script
once tasks exist (exit 1 lists any pair at/above 0.5).

Round-2 fail-closed fix (TC#BE-FAILOPEN-1): an empty samples
directory now exits 3 (fail closed) whether or not tasks exist —
the checker never reports PASS over zero sample comparisons. The
PASS-by-vacuity above stands only because the real samples dir
holds 8 comparable files while `bench-tasks/` is absent.
