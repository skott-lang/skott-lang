# M0 gate SPK3 — corpus gate on Linux (E01-S05)

**Verdict: dev PASS 10/10** (bar >=8/10); held-out recorded below after its run.
Measured 2026-12-20 on r38 by `scripts/r38-gate.sh`, AS the unprivileged
`skott` user (never root):

```
uid=1001(skott) gid=1001(skott) groups=1001(skott)
```

| Field | Value |
| --- | --- |
| Host | r38 (`skott@192.168.1.40`, `nodesv1`) |
| Compiler rev (pin) | `3237c1496bb7566637d2bacf51c67d8c984d4e56` (binary copied from `/data/skott/src/rattle/build/rattle`) |
| Gate script | `scripts/r38-gate.sh corpus-dev` / `corpus-heldout` (manual maintainer gate; not a self-hosted runner; exits 2 in CI on a fork PR) |
| Remote work dir | `/data/skott-run/skott-gate/` (skott-owned): corpus sync, skott-owned copy of the pinned tree (whole checkout root minus `.git` and `rattle/build/*` except the `rattle` binary), `--output_user_root=/data/skott-run/skott-gate/bazel-root` |
| First-build cost | 65 s cold (fresh `output_user_root`, first program's build step, bank smoke run 2026-12-20T22:2xZ incl. Bazelisk/Bazel 9.3.1 download, antt + std build); subsequent programs seconds each (warm cache) |
| Originals | sha256-verified against `corpus/originals.lock` on r38 before the run (all 26 OK); locally fetched by `scripts/fetch-originals.sh` into `~/.cache/skott/originals/<rev>/`, never committed |

Per program the gate runs, in order: transpile (`corpus/tools` spike
transpiler) → token-equal vs the original (spike equivalence rule) →
build (`bazel build` of a `<name>_unproved` `rattle_binary(proved=False)`
target, i.e. `rattle build --unproved`) → prove (`bazel build` of the
program's proved target/verdict), each transpiled `.rt` replacing
`src/main.rt` in a copy of `tests/first_programs/<name>` under
`tests/skott_s3/` (the S3-linux method). **Pass = transpile + build +
prove**; token-equal is reported separately and a token diff caused by a
spike-subset spelling is recorded as a transpiler gap, never as a Rattle
rejection. Dev results below were committed before the held-out run, and
`corpus/programs/dev/` is not changed after the first held-out result
commit (AC4); dev and held-out rates are never merged.

## Dev set (10 spike programs) — 10/10 PASS

| Program | Status | Step failed | Token-equal | First error line |
| --- | --- | --- | --- | --- |
| bank | PASS | — | equal | — |
| fraction_arithmetic | PASS | — | equal | — |
| grades | PASS | — | equal | — |
| meter_ring_buffer | PASS | — | equal | — |
| rpn | PASS | — | equal | — |
| search_tree | PASS | — | equal | — |
| settings_parser | PASS | — | equal | — |
| shapes | PASS | — | equal | — |
| todo | PASS | — | equal | — |
| word_frequency | PASS | — | equal | — |

Reproduce: `scripts/r38-gate.sh corpus-dev` → `SUMMARY pass=10 total=10
bar=8`, `GATE PASS`. The 13 spike golden/unit tests also pass against the
sha256-verified cache (`node --test` in `corpus/tools/`: 13 pass, 0 fail).

## Held-out set (16 programs)

Pending at the time of the dev-table commit; filled in by the commit that
records the first `scripts/r38-gate.sh corpus-heldout` run. Reference bar
>=13/16; a miss is an AMEND input to the E02-S03 grammar table, not an M0
block.
