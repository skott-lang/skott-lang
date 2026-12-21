# Gate record: SPK2 data inventory (E04-S06 AC0 + AC3a, M3)

Scope of this round: **AC0 (data inventory, extractor, size gate)
and AC3a (held-out case authoring) only. No training was run.**
AC1/AC2/AC3b/AC3c/AC4 follow only after MAIN launches training
(plan at the end of this file).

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
The committed dataset is `jeeves/train/data/pairs.jsonl`
(40,468 invocation-level pairs; `LICENSES.csv` lists it,
Apache-2.0, `node jeeves/train/check-licenses.mjs` PASS).

| Quantity | Count |
| --- | --- |
| `.antt` files in pinned tree (regular) | 20,578 |
| Symlinked `.antt` skipped | 178 |
| Excluded: `third_party/` | 201 |
| Excluded: `reference/mounts/` | 24 |
| Excluded: Mathlib-derived | 0 |
| Licence-clean files (SPDX Apache-2.0) | 20,226 |
| Licence-clean files (tree Apache-2.0, no SPDX header) | 127 |
| Files with >= 1 pair | 6,122 |
| Pairs, invocation level | 40,468 |
| Pairs, declaration level | 16,906 |
| Pairs, unique (goal, lemmas) | 31,462 |
| Distinct lemmas used | 6,985 |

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

- Pairs: 40,468 invocation-level / 16,906 declaration-level /
  31,462 unique — passes by > 8x under every counting unit.
- Held-out crates: reserved below, 59 crate dirs.

**Verdict: gate PASSED. Training is permitted (not run in this
round); the `NOT-RUN` branch does not apply, so no experimental
labelling was written this round. `lemma_pick` / `triage_repair`
verdicts and any `--help` label change wait for the AC1/AC2 eval.**
`docs/gates/E04-duty-verdicts.json` is unchanged by this round.

Held-out reservation (excluded from any training split, by crate):
all of `tests/programs/*` (54 crates) and all of `examples/*`
(5 crates: chunks, exprc, ray_tracer, rounding, zlib) — 59 crates.
Held-out pairs at invocation level: 1,204 (35 + 1,169); training
pool is therefore 39,264 pairs from `library/` + `logic/` +
`compiler/`.

## AC3a: held-out lemma-needing cases (21)

`jeeves/eval/spk2-cases.jsonl`, gated by
`node jeeves/eval/check-spk2-cases.mjs` (21 cases, 12 distinct
held-out crate roots, 15 distinct `.dev` targets; PASS).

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

## Training launch plan (NOT RUN — MAIN launches detached)

Base model: Qwen/Qwen2.5-1.5B-Instruct (E04-S04 chosen, <= 3B,
Apache-2.0; pinned GGUF sha256
`6a1a2eb6…e9407e` in `docs/jeeves-models.md`). Host r141
(`skott@192.168.1.141`, RTX 2080 Super 8 GB, Turing: fp16 only, no
bf16). 3-day box; schedule away from E05 benchmark timing runs
(AC3b) and log big-model spend to `bench-ledger.json` tag
`jeeves-spk2` with the training dates recorded here.

Detached launch (survives the launching session; MAIN starts it):

```
ssh skott@192.168.1.141
mkdir -p /data/bulk/spk2/{data,hf-cache,ckpt,logs}
# data: copy jeeves/train/data/pairs.jsonl; training split = drop
# every pair whose file is under tests/programs/ or examples/
# (held-out reservation above) inside the training script.
HF_HOME=/data/bulk/spk2/hf-cache nohup python3 train-spk2.py \
  --data /data/bulk/spk2/data/pairs.jsonl \
  --base Qwen/Qwen2.5-1.5B-Instruct \
  --out /data/bulk/spk2/ckpt --fp16 --qlora \
  > /data/bulk/spk2/logs/train.log 2>&1 &
echo $! > /data/bulk/spk2/train.pid
```

`train-spk2.py` does not exist yet (writing it is part of the
training round, not AC0): QLoRA SFT on (goal -> lemmas) pairs with
the closed `RepairStrategy`/lemma-index output shape from
`packages/protocol`, checkpoints only under `/data/bulk/spk2/ckpt`,
HF cache only under `/data/bulk/spk2/hf-cache`.

Eval after training (AC1/AC2/AC3):

```
node jeeves/eval/score-spk2.mjs   # to be written in the training round
```

must print the 2-row table (fine-tune vs BM25 over the E03 lemma
index — the `skott_lookup_lemma` implementation in
`packages/mcp/src/read-tools.ts`, no embedding baseline), held-out
top-10 recall on the 59 reserved crates, and repair rounds with vs
without Jeeves on the 21 AC3a cases. Verdict rule (AC2): stable
only if top-10 recall >= 30% AND repair rounds fall; otherwise
`experimental`, BM25 stays, and the label lands in
`E04-duty-verdicts.json`, `packages/jeeves/src/duty.ts` and
`--help` in that round.
