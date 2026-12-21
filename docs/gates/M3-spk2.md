# Gate record: SPK2 data inventory (E04-S06 AC0 + AC3a, M3)

Scope: AC0 + AC3a (round 1), then the licence/IP corpus fix and
the training round (AC1/AC2/AC3/AC3b) in round 2. **No full
training run was started** (MAIN launches it detached); a 20-step
smoke on r141 proved the pipeline end to end (see Smoke).

## Inventory (pinned tree, r38)

Extractor: `jeeves/train/extract-pairs.mjs` (committed; unit-tested
by `jeeves/train/extract-pairs.test.mjs`). It ran on r38 against
`/data/skott-run/e02s07/tree/rattle` — the tree pinned by
`skott.toml [compiler]` rev
`3237c1496bb7566637d2bacf51c67d8c984d4e56`. The local
`~/internal/rattle-z` checkout is a different rev and was
used only to prototype; every number below is from the pinned tree.

Counting rules: regular `.antt` files only (symlinks counted, never
followed); any `third_party` path segment excluded;
`reference/mounts/` (generated spec copies) excluded; files under a
`mathlib` segment or importing `from Mathlib...` excluded (none
found in the pinned tree). Licence per file: SPDX header, else the
tree licence `Apache-2.0` (`rattle/LICENSE`), recorded as `tree`.
A pair is one tactic invocation (`grind`, `grind_qf`, `simp`, `rw`,
`grw`, `search`, `hlevel`, `first_of`) whose lemma list contains
>= 1 name resolving in the lemma universe (declared `pub`/`abbrev`/
`unfoldable`/`instance` in the tree, or imported via `use`), minus
ruleset aliases and hypothesis facts (`known.*`, `way.*`, ...).
Round 2 licence/IP fix (CLAUDE.md: no upstream `.rs`/`.rt` —
and by extension no verbatim upstream text — is committed or
redistributed): `pairs.jsonl` (36,783 invocation-level pairs; 3,685 null-goal pairs dropped at extraction and counted in the manifest as `pairsDroppedNullGoal`) is
generated and gitignored, never committed. The committed lock
files are `jeeves/train/data/pairs.manifest.json` (compiler rev,
extractor command, pair count, sha256 of the deterministic
pairs.jsonl, held-out crate list) and
`jeeves/train/data/LICENSES.csv` (one row per licence-clean
SOURCE file: `path,licence,sha256`, 20,353 rows;
`node jeeves/train/check-licenses.mjs` PASS and fails if
pairs.jsonl is ever committed). Determinism was proved on r38:
two extractor runs produced byte-identical pairs.jsonl,
sha256 `2a963da6512cb5294842b730967240bed875d7f07dfbd03e633b5f7c817b0e1d` (round 3: null-goal pairs dropped; two r38 runs byte-identical); verify anywhere with
`node jeeves/train/prepare-data.mjs --check --pairs <pairs.jsonl> --manifest jeeves/train/data/pairs.manifest.json`.
Regenerate + rsync to r141 with `prepare-data.mjs --root <pinned tree> --out-dir <dir> --rev <rev> --runs 2 --sync-r141`.

| Quantity | Count |
| --- | --- |
| `.antt` files in pinned tree (regular) | 20,578 |
| Symlinked `.antt` skipped | 178 |
| Excluded: `third_party/` | 201 |
| Excluded: `reference/mounts/` | 24 |
| Excluded: Mathlib-derived | 0 |
| Licence-clean files (SPDX Apache-2.0) | 20,226 |
| Licence-clean files (tree Apache-2.0, no SPDX header) | 127 |
| Files with >= 1 pair | 5,608 |
| Pairs, invocation level | 36,783 |
| Pairs dropped (null goal, counted separately) | 3,685 |
| Pairs, declaration level | 16,906 |
| Pairs, unique (goal, lemmas) | 29,511 |
| Distinct lemmas used | 6,748 |

Crate pools (dirs at the pool root holding `.antt` files):
`library/` 9 crates / 2,086 files, `logic/` 24 / 1,984,
`compiler/` 23 / 14,834 (approx; backend alone dominates),
`tests/programs/` 54 crates / 438 files, `examples/` 5 / 543.

## Goal text: reconstructed, with one compiler-only layer

Per-step goal text for a pair's *starting* goal is the enclosing
declaration's signature, reconstructed statically from source by
the extractor (no compiler run). Per-step *intermediate* goals —
what a partial `rw`/`simp` leaves behind — exist only as compiler
output: `antt info <file>:<line>:<col>` on a hole, or the open-goal
printout of a crate's `.dev` run. The extractor does not (and
statically cannot) reconstruct those; the AC3a cases below record
them from actual `.dev` output. Any future per-step dataset must
pay for compiler runs per file; the signature-level pairs above
need none.

## Size gate verdict: PASS

Gate (AC0): >= 2,000 pairs AND >= 10 held-out crates.

- Pairs: 36,783 invocation-level / 16,906 declaration-level /
  29,511 unique — passes by > 8x under every counting unit.
- Held-out crates: reserved below, 59 crate dirs.

**Verdict: gate PASSED. Training is permitted (not run in this
round); the `NOT-RUN` branch does not apply, so no experimental
labelling was written this round. `lemma_pick` / `triage_repair`
verdicts and any `--help` label change wait for the AC1/AC2 eval.**
`docs/gates/E04-duty-verdicts.json` is unchanged by rounds 1-2
(no verdict until the AC1 eval after full training).

Held-out reservation (excluded from any training split, by crate):
all of `tests/programs/*` (54 crates) and all of `examples/*`
(5 crates: chunks, exprc, ray_tracer, rounding, zlib) — 59 crates.
Held-out pairs at invocation level: 1,083; training
pool is therefore 35,700 pairs from `library/` + `logic/` +
`compiler/`.

## AC3a: held-out lemma-needing cases (21)

`jeeves/eval/spk2-cases.jsonl`, gated by
`node jeeves/eval/check-spk2-cases.mjs` (21 cases, 12 distinct
held-out crate roots, 15 distinct `.dev` targets; PASS). This
eval fixture stays committed (21 cases with short goal/error
excerpts), like `corpus/failing/`'s `compiler.txt` — it is not
training data and carries no usable upstream corpus.

Method: on a private copy of the pinned tree on r38
(`/data/skott-run/e04s06/tree`, private
`SKOTT_OUTPUT_USER_ROOT=/data/skott-run/e04s06/bazel-root` seeded
once from the skott-gate cache), each case removes exactly one
standalone lemma from one tactic list in a held-out crate's proof
(applied/arrow items and syntax-breaking removals were rejected
during authoring), then runs `bazel run //…:<name>.dev`
(`nice -n 15 taskset -c 0-23`, unprivileged `skott`). The recorded
`failingGoal` is that run's open-goal/error output. Closing
direction verified in batch: `bazel build` of all 15 unmutated
targets exited 0 (185 actions, 2026-12-21). The pinned tree itself
was never mutated.

## Publication (AC4)

Per the base-model story default (E04-S04 AC5, recorded in
`docs/jeeves-models.md`): **no dataset is published and no
weights are published — recipe + manifest only**
(`train-spk2.py`, `score-spk2.mjs`, `prepare-data.mjs`,
`pairs.manifest.json`, `LICENSES.csv`).

## Training launch plan (NOT RUN — MAIN launches detached)

Base model: Qwen/Qwen2.5-1.5B-Instruct (E04-S04 chosen, <= 3B,
Apache-2.0; pinned GGUF sha256
`6a1a2eb6…e9407e` in `docs/jeeves-models.md`). Host r141
(`skott@192.168.1.141`, RTX 2080 Super 8 GB, Turing: fp16 only, no
bf16). 3-day box; schedule away from E05 benchmark timing runs
(AC3b) and log big-model spend to `bench-ledger.json` tag
`jeeves-spk2` with the training dates recorded here.

Prerequisite resolved (round 3): `/data/bulk/spk2/{data,hf-cache,ckpt,logs}`
exists on r141 owned by skott, so `--require-bulk` works. Round-3
data (36,783 pairs, sha256 `2a963da6…`) was regenerated on r38
(two byte-identical runs) and relayed Mac-side to
`/data/bulk/spk2/data/` (r38->r141 has no key auth); the sha256
was verified on r141 after the copy. `train-spk2.py` now verifies
the sha256 + pair count of `--data` against `--manifest` before
training (exit 2 on mismatch), and persists the 3-day box start
in `<out>/box-start.json` on first launch — the deadline is
box-start + `--wall-clock-seconds` on every resume, so relaunching
never extends it. `score-spk2.mjs` requires `--manifest`, asserts
every scored pair is in a manifest held-out crate, filters
fine-tune picks to lemma-index names (same candidate set as
BM25; `predict-spk2.py --lemma-index` is likewise required), and
refuses `stable` below 20 cases (`--limit-cases` runs report
`smoke/no-verdict` only). Top-10 recall = fraction of scored
pairs with at least one gold lemma among the top 10 picks
(any-gold-per-pair).
Training env: system `python3` on r141 has NO torch; use the
E04-S04 venv `/data/skott-run/jeeves-train/venv/bin/python`
(torch 2.5.1+cu124, transformers 4.46.3, peft 0.13.2,
bitsandbytes 0.44.1 — all present, verified round 2).

Detached launch (survives the launching session; MAIN starts it):

```
ssh skott@192.168.1.141
HF_HOME=/data/bulk/spk2/hf-cache nohup bash -c \
  '/data/skott-run/jeeves-train/venv/bin/python /data/bulk/spk2/train-spk2.py \
    --data /data/bulk/spk2/data/pairs.jsonl \
    --manifest /data/bulk/spk2/data/pairs.manifest.json \
    --base Qwen/Qwen2.5-1.5B-Instruct \
    --out /data/bulk/spk2/ckpt --fp16 --qlora --require-bulk --resume auto \
    > /data/bulk/spk2/logs/train.log 2>&1; echo $? > /data/bulk/spk2/train.done' \
  > /dev/null 2>&1 &
echo $! > /data/bulk/spk2/train.pid
```

Done-condition: `/data/bulk/spk2/train.done` exists (exit code
inside; 0 = trained). `train-spk2.py` QLoRA-SFTs (goal -> lemmas)
with a manifest held-out split guard (fail-closed), Trainer
checkpoints every 200 steps under `--out` (`--resume auto`
resumes the last one), and stops cleanly at the 3-day wall clock
(`--wall-clock-seconds`, default 259200, measured from the
persisted box start under `--out`).

Eval after training (AC1/AC2/AC3):

```
# 1) fine-tune predictions on held-out pairs + the 21 cases
/data/skott-run/jeeves-train/venv/bin/python predict-spk2.py \
  --base Qwen/Qwen2.5-1.5B-Instruct --adapter /data/bulk/spk2/ckpt/checkpoint-<last> \
  --qlora --lemma-index /data/bulk/spk2/data/lemma-index.jsonl \
  --input <heldout-pairs.jsonl> --out predictions.jsonl
# 2) score both arms, write this file's results block + ledger
node jeeves/eval/score-spk2.mjs \
  --pairs <heldout-pairs.jsonl> \
  --manifest /data/bulk/spk2/data/pairs.manifest.json \
  --lemma-index /data/bulk/spk2/data/lemma-index.jsonl \
  --cases jeeves/eval/spk2-cases.jsonl \
  --finetune-predictions predictions.jsonl \
  --spend-json '{"kind":"training-eval","tokens":0}'
```

prints the 2-row table (fine-tune vs BM25 over the E03 lemma
index, mirroring `packages/compiler-adapter` Bm25Index; no
embedding baseline), held-out top-10 recall on the 59 reserved
crates, repair rounds with (fine-tune rank) vs without
(BM25-only) on the 21 AC3a cases, and per-case `triage_repair`
strategies from the closed Decision enum. Verdict rule (AC2):
stable only if top-10 recall >= 30%, repair rounds fall, and
>= 20 cases were scored;
otherwise `experimental`, BM25 stays, and the label lands in
`E04-duty-verdicts.json`, `packages/jeeves/src/duty.ts` and
`--help` in that round. (AC3c rerank wiring follows the verdict.)

## Smoke (round 2, r141 — pipeline proof, not a result)

Run 2026-12-21 on r141 (RTX 2080 Super) under
`/data/skott-run/spk2-smoke` (the `/data/bulk/spk2` prerequisite
above is still MAIN/root's to create; the smoke used the
writable tree and omitted `--require-bulk`):

- Train: `train-spk2.py --limit 200 --max-steps 20` QLoRA fp16
  exit 0 in 30.4 s of training; split guard dropped exactly the
  1,204 held-out pairs (`pairs=40468 held-out-dropped=1204
  train=200`), checkpoint-20 + train-result.json written.
- Predict: `predict-spk2.py` on 5 AC3a cases + 5 held-out pairs
  (adapter checkpoint-20, lemma-index filtered) produced
  predictions end to end. Generation is slow batch-1
  (~tens of seconds/row on the 2080S) — the full 1,204-pair
  held-out eval needs batching or a long window; MAIN should
  budget for it in the launch plan.
- Score: `score-spk2.mjs` on those 5 cases + 5 pairs exit 0 —
  fine-tune recall 0.0000, BM25 recall 0.0000, repair rounds
  with=55 without=55, verdict line `experimental`, results
  block written between the spk2-results markers, and a
  bench-ledger entry tagged `jeeves-spk2` appended. After only
  20 steps on 200 pairs these numbers prove the pipeline, not
  model quality; **no AC2 verdict is taken from the smoke**
  (the experimental label lands only if the full-training eval
  misses the bar).

## Smoke (round 3, r141 — manifest binding proof, not a result)

Run 2026-12-21 on r141 under `/data/bulk/spk2/smoke` with
`--require-bulk`, against the round-3 data (sha256 verified on
r141 after the Mac relay copy):

- Train `--limit 200 --max-steps 20` QLoRA fp16 exit 0;
  `TRAIN_RESULT pairs_total=36783 held_out_dropped=1083`
  with `pairs_sha256=2a963da6…`, checkpoint-20 +
  `box-start.json` written under the smoke `--out`.
- Predict (required `--lemma-index`) on 5 held-out pairs + 5
  cases exit 0, 10 predictions.
- Score with `--manifest` exit 0: recall 0.0000/0.0000,
  rounds 55/55, verdict `smoke/no-verdict` (5 cases < 20);
  ledger entry tag stayed `jeeves-spk2` even with
  `--spend-json '{"tag":"evil"…}'`. Negative control: scoring
  the full `pairs.jsonl` (train pool included) was refused
  exit 1 by the manifest held-out assertion.

Full training was NOT started (MAIN launches per the plan above).
