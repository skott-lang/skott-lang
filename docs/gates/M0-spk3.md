# M0 gate SPK3 — corpus gate on Linux (E01-S05)

**Verdict: dev PASS 10/10** (bar >=8/10); **held-out 12/16** (reference
>=13/16 missed — AMEND input to the E02-S03 grammar table, not an M0 block;
see the held-out section).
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
| Originals | sha256-verified against `corpus/originals.lock` on r38 before the run (all 26 OK); locally fetched by `scripts/fetch-originals.sh` into `~/.cache/skott/originals/<rev>/`, never committed. `git ls-files 'corpus/**/*.rt' 'corpus/**/*.rs'` is empty and no lock sha appears in any committed file; the only `expected.rt` paths in git are the pre-E01-S05 spike artifacts under `.internal/brainstorm/spikes/S3-transpiler/samples/` (tracked before this story, not corpus copies) |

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

## Held-out set (16 programs) — 12/16 PASS (reference >=13/16 missed, AMEND)

All 16 `.skott` ports live in `corpus/programs/held-out/`, each headed
`ported from anthropics/rattle tests/first_programs/<name> (Apache-2.0)`.
Pass = transpile + build (`--unproved`) + prove on r38 as `skott`;
`scripts/r38-gate.sh corpus-heldout` → `SUMMARY pass=12 total=16 bar=13`.
Token-equal is reported for information: 5/16 are token-equal to the
originals; the other passing ports differ only where the spike subset has
no spelling for the original construct (closure `&`/`&&` patterns, unit
struct, literal array lengths — see gap notes), which is recorded as a
transpiler gap below, never as a Rattle rejection.

| Program | Status | Step failed | Token-equal | First error line |
| --- | --- | --- | --- | --- |
| bowling_night | PASS | — | equal | — |
| dungeon_crawl | FAIL | build | diff (token 119: emitted `self` != expected `mut`) | `error: this place can't be borrowed as mutable` (main.rt:20 `self.loot.push(item)`) — transpiler gap: no Skott spelling for a `mut self` receiver, so the emitted owned `self` cannot mutate |
| game_of_life | PASS | — | diff (closure `\|&&alive\|` pattern) | — |
| generic_search_tree | PASS | — | equal | — |
| grocery_receipt | PASS | — | equal | — |
| library_loans | PASS | — | equal | — |
| life | FAIL | transpile | n/a | `[skottc] ParseError: expected ']' but found ';' (line 16)` — transpiler gap: array-repeat `[[false; WIDTH]; HEIGHT]` unsupported |
| lunar_lander | PASS | — | diff (unit struct `struct Asleep;` → `record Asleep {}`) | — |
| matrix_product | FAIL | build | diff (token 63: emitted `:` != expected `>`) | `error: expected a type` (main.rt:10 `Mul < Output = T >>>`) — transpiler gap: `where` clause unsupported and the inline associated-type bound is mis-emitted |
| maze | PASS | — | diff (`MAZE_LEN`/`DIRS` length consts, `Grid` alias inlined) | — |
| maze_solver | PASS | — | diff (`DIRS` length const) | — |
| prime_explorer | PASS | — | diff (closure `\|&n\|` pattern) | — |
| sequences | PASS | — | diff (`collatz` free fn renamed `collatz_chain`: a PascalCase fn colliding with the `Collatz` type is emitted as a constructor) | — |
| shape_report | PASS | — | equal | — |
| tic_tac_toe | FAIL | transpile | n/a | `[skottc] ParseError: expected array length but found '3' (line 16)` — transpiler gap: literal array lengths (`[usize; 3]`, `[Option<Player>; 9]`) and array-repeat unsupported |
| weekly_timesheet | PASS | — | diff (`s[..colon]` → `s[0..colon]`) | — |

**AMEND note (AC2):** 12/16 is below the 13/16 reference rate. All four
failures are spike-transpiler gaps, not Rattle rejections of token-equal
output: `mut self` receivers (dungeon_crawl), `where` clauses /
associated-type bound emission (matrix_product), array-repeat expressions
(life), and literal array lengths (tic_tac_toe). These four go to the
E02-S03 grammar coverage table as `rejected`/`passthrough` decisions; no
transpiler fix was made beyond what the 26 programs needed in their
`.skott` ports, and no M0 block arises.
