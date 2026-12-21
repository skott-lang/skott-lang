# Pre-registration — reproducible benchmark (E05-S02 draft)

This file is written and committed in E05-S02, before any agent
run. The bar lines below are frozen here; later stories (pilot,
freeze) may add freeze/miss/listing rules (E05-S07) but must not
restate or adjust these bar lines (E05-S06 AC4, E05-S07 AC6).

## Bar lines

The Skott arm uses >= 20% fewer total tokens than the plain `.rt`
arm and than the Rattle-without-MCP arm, at equal or better
success. The stricter two-comparison bar applies: both
comparisons (against plain `.rt` and against Rattle-without-MCP)
must be met for a model to pass.

## Metric definition

1. Total tokens per seed = input uncached + cache-write +
   cache-read + output + reasoning tokens. Each bucket is also
   reported separately.
2. The bar is evaluated per model on the median over tasks of
   the per-task median over seeds.
3. PASS needs the reduction (>= 20% fewer total tokens) on at
   least 2 of the 3 models, against both comparators.
4. "Equal or better success" means the arm's success count over
   all (task, seed) cells for that model is not lower than the
   comparator's success count over the same cells.
5. An API or infrastructure failure (timeout, 5xx, outage) is
   retried up to 2 times on the same cell, with all attempts'
   tokens counted (summed into the cell's buckets) and listed;
   a failed cell is never dropped.
6. Wall time is reported as two fields: LLM wait time and tool
   time.

`scripts/report-check.ts` computes this bar from a results
sample file; its fixture (`scripts/report-check.test.ts`) is
hand-computed (20% boundary passes, 10% fails, success-count
tie-break).

## Verus comparison (descriptive, not barred)

The Verus comparison is descriptive: it is reported, not barred
(no PASS/FAIL is derived from it). The bar compares the `skott`
arm only against the `rt` and `rattle-nomcp` arms. Verus is
known to be in the models' pretraining data, while Rattle and
Skott are not; each model's knowledge cutoff is listed in the
report, and the Verus arm benefits from that pretraining
exposure. Verus results are therefore interpreted as a
familiar-language baseline, not as a like-for-like syntax
comparison.

## Syntax-guide rule (fixed before the first agent run)

Guides follow this published rule, frozen in this commit:

- The `skott` guide (`bench-tasks/guides/skott.md`) is generated
  from the grammar-coverage table (`docs/grammar-coverage.md`,
  the `skott_explain_syntax` source) by
  `scripts/gen-skott-guide.ts`.
- The `rt` guide (`bench-tasks/guides/rt.md`) is excerpted from
  the pinned Rattle `GUIDE.md`/`REFERENCE.md` at equal topical
  scope.
- The `verus` guide (`bench-tasks/guides/verus.md`) is excerpted
  from the pinned Verus documentation
  (`source/docs/guide/src/` at the pinned release in
  `bench/manifest.json`) at equal topical scope.

Each guide is frozen; its byte size and sha256 are recorded in
`bench/manifest.json` (`guidePins`). A later size change needs a
new tag. The `rt` and `rattle-nomcp` arms share the rt guide.

## Task corpus and contracts

Five tasks under `bench-tasks/<id>/`, each with `spec.md`,
`hidden-tests/`, `prompts/{skott,rt,rattle-nomcp,verus}.md` and
frozen per-arm contracts `contracts/{skott,rt,verus}.*` (same
clause ids C1…Cn in arm-specific syntax; hashes in
`bench/manifest.json` `contractHashes`). No task is a copy of a
corpus program or a bench sample: token-shingle (5-token)
Jaccard similarity of every reference source (rt, skott and
verus `.rs` arms) against `corpus/programs/` and
`bench-samples/` is under the threshold 0.5 fixed in
`scripts/check-sample-similarity.ts` (E05-S10), re-checked by
`scripts/check-bench-tasks.ts`.

## Reference solutions and infeasible list

Reference solutions are committed under
`bench-tasks/<id>/reference/{rt,skott,verus}/`. Per arm, on the
exact recorded hosts: the `rt` and `skott` references are built
and proved on the build host r38 (`scripts/bench-ref-r38.sh`,
private Bazel root) and the resulting r38-built binaries pass
their hidden tests both on r38 (there) and on the run host r141
(`scripts/bench-run-r141.sh` copies the r38-built bytes to r141
and executes them only there) — 5/5 per arm on each host; the
`verus` arm is verified, compiled and hidden-tested on r141
(`scripts/bench-verus-r141.sh`), passing 5/5 (>= 3/5 required).
A task or arm without a
checker-accepted reference solution is listed below as
infeasible and dropped or declared infeasible before freeze;
an AI-written reference proof counts only if the checker
accepts it.

INFEASIBLE-LIST: empty. Recorded reference runs
(`docs/gates/M4-bench-tasks.md`): rt and skott references built
and proved on r38 and hidden-tested on r38 and on r141 (5/5 per
arm per host), verus references verified, compiled and
hidden-tested on r141 (5/5), so no task or arm is
dropped or declared infeasible. The verus arm therefore also
meets its >= 3/5 reference bar.
