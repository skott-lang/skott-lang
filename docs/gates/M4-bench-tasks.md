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

Verdict (AC4): **5/5 rt, 5/5 skott, 5/5 verus** reference
solutions pass their hidden tests on the benchmark hosts —
above the required 5/5, 5/5, >=3/5. Infeasible list: **empty**
(no task or arm dropped; `bench-tasks/PREREG.md` mirrors this).

Local corpus checks (this commit):

```
check-bench-tasks: similarity vs corpus+samples max=0.083 threshold=0.5 pairs=340
check-bench-tasks: PASS - 5 tasks, shapes=arithmetic bounds/collection invariants/parsing/validation, contracts+guides pinned
check-prompts: PASS - 5 task(s) x 4 arms, TASK byte-identical, GUIDE/CONTRACT match sources
```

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
