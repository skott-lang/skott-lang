# M0 gate SPK3 — corpus gate on Linux (E01-S05)

**Verdict: dev PASS 10/10** (bar >=8/10, headline = all four steps);
**held-out headline 5/16** (all four steps; reference >=13/16 missed —
AMEND input to the E02-S03 grammar table, not an M0 block); secondary:
**12/16 accepted by Rattle** (transpile+build+prove, not token-equal).
See the held-out section.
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
| Originals | sha256-verified against `corpus/originals.lock` on r38 before the run (all 26 OK); locally fetched by `scripts/fetch-originals.sh` into `~/.cache/skott/originals/<rev>/`, never committed. `git ls-files 'corpus/**/*.rt' 'corpus/**/*.rs'` is empty and no lock sha appears in any committed file. The 10 spike-sample `expected.rt` copies under `.internal/brainstorm/spikes/S3-transpiler/samples/` were untracked (`git rm --cached`, local files kept) and gitignored (AC6), so `git ls-files \| grep expected.rt` prints nothing; they remain in local git history until the repo is first published (MAIN will decide a history cut before going public) |

Per program the gate runs, in order: transpile (`corpus/tools` spike
transpiler) → token-equal vs the original (spike equivalence rule) →
build (`bazel build` of a `<name>_unproved` `rattle_binary(proved=False)`
target, i.e. `rattle build --unproved`) → prove (`bazel build` of the
program's proved target/verdict), each transpiled `.rt` replacing
`src/main.rt` in a copy of `tests/first_programs/<name>` under
`tests/skott_s3/` (the S3-linux method). **Headline pass = all four steps
(transpile + token-equal + build + prove)** (AC2/AC3). Each failure is
listed by its FIRST failing step in {transpile, token-equal, build, prove}.
As a secondary, separately labelled count the gate also prints
`rattle_accepted` = transpile+build+prove regardless of token-equal
("accepted by Rattle, not token-equal"); it is never merged into the
headline. Dev results below were committed before the held-out run, and
`corpus/programs/dev/` is not changed after the first held-out result
commit (AC4); dev and held-out rates are never merged.

## Dev set (10 spike programs) — 10/10 PASS

| Program | Status | Step failed | Token-equal | Accepted by Rattle | First error line |
| --- | --- | --- | --- | --- | --- |
| bank | PASS | — | equal | yes | — |
| fraction_arithmetic | PASS | — | equal | yes | — |
| grades | PASS | — | equal | yes | — |
| meter_ring_buffer | PASS | — | equal | yes | — |
| rpn | PASS | — | equal | yes | — |
| search_tree | PASS | — | equal | yes | — |
| settings_parser | PASS | — | equal | yes | — |
| shapes | PASS | — | equal | yes | — |
| todo | PASS | — | equal | yes | — |
| word_frequency | PASS | — | equal | yes | — |

Reproduce: `scripts/r38-gate.sh corpus-dev` → `SUMMARY pass=10
rattle_accepted=10 total=10 bar=8`, `GATE PASS`. The 13 spike golden/unit tests also pass against the
sha256-verified cache (`node --test` in `corpus/tools/`: 13 pass, 0 fail).

## Held-out set (16 programs) — headline 5/16 PASS (reference >=13/16 missed, AMEND); secondary 12/16 accepted by Rattle

All 16 `.skott` ports live in `corpus/programs/held-out/`, each headed
`ported from anthropics/rattle tests/first_programs/<name> (Apache-2.0)`.
Headline pass = transpile + token-equal + build (`--unproved`) + prove;
`scripts/r38-gate.sh corpus-heldout` → `SUMMARY pass=5 rattle_accepted=12
total=16 bar=13`, `GATE FAIL` (headline below bar; an AMEND input, no M0
block). Secondary line: **12/16 accepted by Rattle, not token-equal**
(transpile+build+prove passed); the 5 token-equal programs also built and
proved, so they are the 5 headline passes. Each failure below is listed by
its first failing step; downstream build/prove steps for token-equal
diffs are shown in the error column / Accepted column where relevant.

| Program | Status | Step failed | Token-equal | Accepted by Rattle | First error line |
| --- | --- | --- | --- | --- | --- |
| bowling_night | PASS | — | equal | yes | — |
| dungeon_crawl | FAIL | token-equal | diff (token 119: emitted `self` != expected `mut`) | no (build also fails) | `error: this place can't be borrowed as mutable` (main.rt:20 `self.loot.push(item)`) — first failing step is token-equal; downstream build fails on the same gap |
| game_of_life | FAIL | token-equal | diff (closure `\|&&alive\|` pattern) | yes | — (accepted by Rattle, not token-equal) |
| generic_search_tree | PASS | — | equal | yes | — |
| grocery_receipt | PASS | — | equal | yes | — |
| library_loans | PASS | — | equal | yes | — |
| life | FAIL | transpile | n/a | no | `[skottc] ParseError: expected ']' but found ';' (line 16)` — transpiler gap: array-repeat `[[false; WIDTH]; HEIGHT]` unsupported |
| lunar_lander | FAIL | token-equal | diff (unit struct `struct Asleep;` → `record Asleep {}`) | yes | — (accepted by Rattle, not token-equal) |
| matrix_product | FAIL | token-equal | diff (token 63: emitted `:` != expected `>`) | no (build also fails) | `error: expected a type` (main.rt:10 `Mul < Output = T >>>`) — first failing step is token-equal; downstream build fails on the same gap |
| maze | FAIL | token-equal | diff (`MAZE_LEN`/`DIRS` length consts, `Grid` alias inlined) | yes | — (accepted by Rattle, not token-equal) |
| maze_solver | FAIL | token-equal | diff (`DIRS` length const) | yes | — (accepted by Rattle, not token-equal) |
| prime_explorer | FAIL | token-equal | diff (closure `\|&n\|` pattern) | yes | — (accepted by Rattle, not token-equal) |
| sequences | FAIL | token-equal | diff (`collatz` free fn renamed `collatz_chain`: a PascalCase fn colliding with the `Collatz` type is emitted as a constructor) | yes | — (accepted by Rattle, not token-equal) |
| shape_report | PASS | — | equal | yes | — |
| tic_tac_toe | FAIL | transpile | n/a | no | `[skottc] ParseError: expected array length but found '3' (line 16)` — transpiler gap: literal array lengths (`[usize; 3]`, `[Option<Player>; 9]`) and array-repeat unsupported |
| weekly_timesheet | FAIL | token-equal | diff (`s[..colon]` → `s[0..colon]`) | yes | — (accepted by Rattle, not token-equal) |

**AMEND note (AC2):** headline 5/16 (all four steps) is below the 13/16
reference rate; secondary acceptance is 12/16. Held-out `.skott` sources
were measured as first run and are not rewritten to chase token-equality
(AC4). Token-equal misses, one line each (cause = port spelling necessitated
by a spike-subset gap, or a straight transpiler gap):

- dungeon_crawl — transpiler gap: `mut self` receiver emitted as `self` (token 119), so build also fails.
- game_of_life — port spelling: closure `\|&&alive\|` pattern dropped to a plain binding (spike closures have no `&&` pattern).
- lunar_lander — port spelling: unit struct `struct Asleep;` written `record Asleep {}` (spike has no unit-struct spelling).
- matrix_product — transpiler gap: `where` clause / associated-type bound mis-emitted `:` vs `>` (token 63), so build also fails.
- maze — port spelling: `MAZE_LEN`/`DIRS` length consts introduced and `Grid` alias inlined (spike has no literal array lengths / alias emission matching the original).
- maze_solver — port spelling: `DIRS` length const introduced (same literal-length gap).
- prime_explorer — port spelling: closure `\|&n\|` pattern dropped to a plain binding (spike closures have no `&` pattern).
- sequences — port spelling: `collatz` renamed `collatz_chain` (spike emits a PascalCase-colliding free fn as a `Collatz` constructor).
- weekly_timesheet — port spelling: `s[..colon]` written `s[0..colon]` (spike has no leading-elision range slice).

The remaining two headline failures never reach token-equal: life and
tic_tac_toe fail at transpile (array-repeat and literal array lengths).
All of the above go to the E02-S03 grammar coverage table as
`rejected`/`passthrough` decisions (transpiler gaps / port spellings, never
Rattle rejections of token-equal output); no transpiler fix was made
beyond what the 26 programs needed in their `.skott` ports, and no M0 block
arises.
