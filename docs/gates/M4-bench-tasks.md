# M4 bench-task corpus gate — E05-S02 (AC4)

Compiler pin: rev `3237c1496bb7566637d2bacf51c67d8c984d4e56`
(`skott.toml [compiler]`). Build host r38 (`skott@192.168.1.40`),
run host r141 (`skott@192.168.1.141`) — the recorded split
decision. Verus pinned `0.2026.12.20.7c69201` per
`bench/manifest.json`, run on r141 with its own
`RUSTUP_HOME`/`CARGO_HOME` (`/data/skott-run/verus-rustup/...`).

Commands:

```
scripts/bench-ref-r38.sh        # rt + skott references proved on r38, hidden tests run there
scripts/bench-run-r141.sh       # r38-built rt/skott binaries copied to r141, hidden tests run ON r141
scripts/bench-verus-r141.sh     # verus references verified+compiled on r141, hidden tests run there
node scripts/check-bench-tasks.ts bench-tasks
node scripts/check-prompts.ts bench-tasks
```

r38 rule honoured: every skott/rt build used the PRIVATE Bazel
output root `/data/skott-run/e05s02/bazel-root`, seeded once
from `/data/skott-run/skott-gate/bazel-root/cache` (r38 has no
internet); the root was shut down after the runs. The driver
fails closed over zero RESULT rows.

## Recorded final runs (verbatim)

`scripts/bench-ref-r38.sh` (rt arm: `reference/rt` as-is; skott
arm: `reference/skott/main.skott` transpiled by the package
transpiler, reusing the rt arm's `specs/`+`proofs/`):

```
RESULT task=tempband arm=rt build=pass tests=pass
RESULT task=tempband arm=skott build=pass tests=pass
RESULT task=fee arm=rt build=pass tests=pass
RESULT task=fee arm=skott build=pass tests=pass
RESULT task=digitline arm=rt build=pass tests=pass
RESULT task=digitline arm=skott build=pass tests=pass
RESULT task=clampval arm=rt build=pass tests=pass
RESULT task=clampval arm=skott build=pass tests=pass
RESULT task=hexsum arm=rt build=pass tests=pass
RESULT task=hexsum arm=skott build=pass tests=pass
SUMMARY rows=10 fail=0
```

`scripts/bench-run-r141.sh` (the r38-built proved binaries
above — byte copies via the driver, no rebuild on r141 —
hidden-tested on the run host r141):

```
RESULT task=tempband arm=rt host=r141 build_host=r38 build=pass tests=pass
RESULT task=tempband arm=skott host=r141 build_host=r38 build=pass tests=pass
RESULT task=fee arm=rt host=r141 build_host=r38 build=pass tests=pass
RESULT task=fee arm=skott host=r141 build_host=r38 build=pass tests=pass
RESULT task=digitline arm=rt host=r141 build_host=r38 build=pass tests=pass
RESULT task=digitline arm=skott host=r141 build_host=r38 build=pass tests=pass
RESULT task=clampval arm=rt host=r141 build_host=r38 build=pass tests=pass
RESULT task=clampval arm=skott host=r141 build_host=r38 build=pass tests=pass
RESULT task=hexsum arm=rt host=r141 build_host=r38 build=pass tests=pass
RESULT task=hexsum arm=skott host=r141 build_host=r38 build=pass tests=pass
SUMMARY rows=10 fail=0
```

`scripts/bench-verus-r141.sh` (each file verified with 0 errors
by the pinned Verus and compiled with `--compile`; verified
cores inside `verus!{}`, unverified IO glue in `main` outside —
the same shape as the rt/skott arms' proved-core + unconfined
`main`; no `assume`, `admit`, `external_body` or `unsafe`
anywhere):

```
RESULT task=tempband verus=pass tests=pass
RESULT task=fee verus=pass tests=pass
RESULT task=digitline verus=pass tests=pass
RESULT task=clampval verus=pass tests=pass
RESULT task=hexsum verus=pass tests=pass
SUMMARY rows=5 verus_pass=5 fail=0
```

Verdict (AC4): rt and skott references **5/5 on r38 and 5/5 on
r141** (built/proved on r38, hidden-tested on both hosts), verus
**5/5 on r141** — above the required 5/5, 5/5, >=3/5.
Infeasible list: **empty**
(no task or arm dropped; `bench-tasks/PREREG.md` mirrors this).

Local corpus checks (this commit):

```
check-bench-tasks: similarity vs corpus+samples max=0.083 threshold=0.5 pairs=510
check-bench-tasks: PASS - 5 tasks, shapes=arithmetic bounds/collection invariants/parsing/validation, contracts+guides pinned
check-prompts: PASS - 5 task(s) x 4 arms, TASK byte-identical, GUIDE/CONTRACT match sources
```

Similarity scope now includes the verus `.rs` references
(pairs 340 -> 510; max unchanged 0.083).

## Clause-form findings (recorded while freezing contracts)

- The frozen Skott contract subset has no implication surface
  syntax (SKOTT-T010, docs/contract-subset.md row 6), and
  Prop-equality `(A) ≡ (B)` is above Type 0 in AnTT, so
  conditional clauses are frozen in the paired form
  `(¬A ⊎ B) × (¬B ⊎ A)` in rt, with positive complement
  comparisons in skott (`(v >= 10) || result == 0`, …) and
  boolean `==` in verus — the same proposition in arm syntax.
- Two converses turned out false at boundary values and were
  downgraded to implication-only before the freeze: fee C4
  (`result == cap` does not imply `cap < raw` when
  `raw == cap`) and hexsum C3/C4 (truncated ℕ subtraction:
  at `b = 48`, `b - 87` and `b - 55` are both 0). The frozen
  contracts in `bench-tasks/<id>/contracts/` are the corrected
  forms; the checker proofs above are over those forms.
- Clause identity is machine-readable, per arm syntax: skott
  named ensures (`ensures c1: ...`), rt labelled ensures
  (`ensures c1 { ... }`), verus whole-line labels inside the
  ensures list. `scripts/check-bench-tasks.ts` compares the
  ordered label sequences across arms (and requires the
  contiguous C1..Cn sequence), so a dropped, duplicated or
  unlabelled clause fails even if the prose header still lists
  its id. (Round 2: digitline rt `count_other` relabelled
  c1 -> c2; tempband c7 / hexsum c5 combined into one labelled
  clause per arm.)
- digitline: no frozen clause states a sum invariant; C1-C2 are
  per-bucket bounds only. The bucket sum follows from the TASK
  counting definition, and `spec.md` says so explicitly.

## Pre-registration amendment (2026-12-21, before any run)

No benchmark run has been executed yet; this amendment is made
before the first run and before the freeze tag. It corrects a
defect in the frozen **verus** contracts for hexsum C5 and
tempband C7: the frozen scalar form `verus_out == hex_folded(line)`
(resp. `verus_out == reading(line)`) does not typecheck in the
pinned Verus — the `(u32, bool)` return needs the tuple form with
the `nat` cast and the `line@` sequence view that the references
proved. An agent in the verus arm could not keep the frozen
clause token-for-token (AC1a) and verify, which would have failed
every honest verus run on hexsum/tempband and biased the arm
comparison against Verus.

The frozen clauses are now the exact valid form the references
prove — the same proposition, only Verus typing (`as nat`, `@`):

- hexsum C5: `(verus_out.0 as nat, verus_out.1) == hex_folded(line@);`
- tempband C7: `(verus_out.0 as nat, verus_out.1) == reading(line@);`

Derived artifacts regenerated in the same commit: the verus
CONTRACT sections of `bench-tasks/{hexsum,tempband}/prompts/verus.md`
via `node scripts/check-prompts.ts --write` (TASK sections
byte-identical across arms — checker PASS), and the
`contractHashes` pins in `bench/manifest.json`
(hexsum/verus `2058ba89…f573a`, tempband/verus `0367f007…b712`,
sha256 of the contract files). The skott/rt contracts and the
references are unchanged. The E05-S05 cheat-checker sweep now
asserts all 15 reference arms are cheat-clean (no pinned
deviations).

Re-verification of the two affected verus references with the
pinned Verus on r141 (`scripts/bench-verus-r141.sh hexsum tempband`):

```
RESULT task=hexsum verus=pass tests=pass
RESULT task=tempband verus=pass tests=pass
SUMMARY rows=2 verus_pass=2 fail=0
```
