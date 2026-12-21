# E02-S11 gate — protocol v1 snapshots frozen + AC4 live NDJSON proof

Host: r38 (`skott@192.168.1.40`), unprivileged `skott` user, wrapper
`$HOME/bin/skott` with
`SKOTT_COMPILER_TREE=/data/skott-run/e02s07/tree/rattle`. Built CLI
installed with `scripts/install-remote.sh skott@192.168.1.40 --role
build` (fingerprint `98912acf…`, role recorded `build`, version
verify `{"version":"0.1.0","schemaVersion":1}`). Date: 2026-12-21.
Branch `e02-s11` after merging `main` (`ff8c1ae`, the install-remote
frozen-fixture fix).

## AC4 live proof — `skott check --json --mode proved`, passing and failing

Passing corpus program: `corpus/contracts/c01_now_twice`
(`main.skott` + `proofs/Lib.antt` + root `skott.toml`), synced to
`/data/skott-run/e02s11/proj-pass`. Failing twin:
`corpus/failing/skott-c01-proof-twice` — its `edit.json` applied to
the same `main.skott` (line 3 `ensures result == now(x) + now(x);` →
`+ 1;`), synced to `/data/skott-run/e02s11/proj-fail`, proofs kept.

Commands (in each project dir):
`nice -n 15 $HOME/bin/skott check --json --mode proved main.skott`

Results (stdout = NDJSON, stderr progress only):

```text
PASS_EXIT=0   (2 lines: check-row event, final object)
{"schemaVersion":1,"command":"check","exit":0,"ok":true,"meaning":"ok"}

FAIL_EXIT=1   (4 lines: check-row, 2 diagnostic events, final object)
diagnostic RATTLE-PROOF-OBLIGATION `twice` has goals that its tactic doesn't prove
diagnostic RATTLE-PROOF-OBLIGATION `main` has goals that its tactic doesn't prove
{"schemaVersion":1,"command":"check","exit":1,"ok":false,"meaning":"proof failed"}
```

Corroboration: `rt-libs/json/core/src/skott_json_core.skott`
(synced with its `src/proofs/`) also proved live the same session:
exit 0, final object identical shape.

Note: the first passing c01 attempt exited 1 with an unclassified
`logic.hashes doesn't cover …/src/Lib.antt` diagnostic — stale state
in the shared generated crate (`tests/skott_e02s07/main` in the
compiler tree) from earlier runs. The identical rerun immediately
after passed clean (above). Tree drift in the shared r38 compiler
tree, not in this story's diff; recorded here so the rerun is
auditable.

## Committed fixture + schema test

Verbatim stdout captures are committed as
`packages/protocol/test/fixtures/ac4-live-pass.ndjson` (exit 0) and
`ac4-live-fail.ndjson` (exit 1). `packages/protocol/test/ac4-live.test.ts`
parses every line of both against the frozen JSON Schemas
(`snapshots/cli-event.schema.json`, `snapshots/cli-result.schema.json`,
ajv 2020-12, ajv pinned `8.20.0` as a protocol devDependency) and
against the zod schemas (`CliEventSchema` / `CliResultSchema`), and
asserts the final objects carry `exit` 0 and 1 respectively.

## AC1–AC3 (in-process, unchanged this round)

Covered by `packages/protocol/test/snapshots.test.ts` (frozen
snapshots + manifest hashes + CHANGELOG, mutation sensitivity,
strict `SkottToml` incl. `[remote] runHost/cpuset` and
`[audit] trusted`, repo census of every `skott.toml` plus the
`skott init` template) and the passing/failing NDJSON seam tests in
`packages/cli/test/skott-cli.test.ts`.
