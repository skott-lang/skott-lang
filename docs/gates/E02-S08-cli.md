# E02-S08 gate — `skott init` / `check` / `build` with mapped diagnostics

Host: r38 (`skott@192.168.1.40`, uid 1001, kernel 5.15.0-208-generic),
unprivileged `skott` user, wrapper `$HOME/bin/skott` with
`SKOTT_COMPILER_TREE=/data/skott-run/e02s07/tree/rattle`. Built CLI
synced with `scripts/install-remote.sh skott@192.168.1.40 --role build`
(pnpm build locally, rsync, pnpm install on the host). Long runs
detached with `nohup` + log under `nice -n 15 taskset -c 0-23`.
Date: 2026-12-21.

## AC1 — `skott init` in an empty dir

Command (in `/data/skott-run/e02s08/proj-init`):
`$HOME/bin/skott init`

Result: exit 0. Output begins with the first-build cost
(`first build: 4-6 h, 32 GiB`), then the doctor preflight render
(every row `ok`, `doctor: all checks ok`; the run-floor row reads
informational on this build host), then the next-steps hint.
Files written (nothing downloaded by init itself):

```text
-rw-rw-r-- .gitignore     (contents: .skott/)
-rw-rw-r-- main.skott     (sample with requires/ensures contracts)
-rw-rw-r-- skott.toml     ([language] edition 0.1 + pinned [compiler])
INIT_EXIT=0
```

Unit proof: `packages/cli/test/skott-cli.test.ts` AC1 tests
(files, pin parses, cost-before-doctor ordering, overwrite refusal
exit 2, `--unsafe-no-sandbox` refused exit 4 audited).

## AC2 — `check --mode unproved` then `--mode proved`

Init sample (same dir): unproved exit 0, proved exit 1 for the
first sample draft (`now(x)` view contract without a `proofs/`
lemma — the goal is real and correctly reported, see AC3 mapping
below). The shipped sample is an aux-free identity contract
(identity `ensures result == x`, proved unaided — the corpus
programs all need their `proofs/Lib.antt` auto-tactic lemma for
view/overflow goals). Re-proven live from a fresh `skott init`
dir (`/data/skott-run/e02s08/proj-init2`, rebuilt CLI):

```text
INIT2_EXIT=0
INIT2_UNPROVED_EXIT=0
.skott/out/main.rt: unproved=not-run proved=ok verdict=accepted
INIT2_PROVED_EXIT=0
```

Corpus contract program `corpus/contracts/c01_now_twice`
(`main.skott` + `proofs/Lib.antt` + repo `skott.toml`, synced to
`/data/skott-run/e02s08/proj-c01`), backlog (a) live proof:

```text
=== C01 CHECK UNPROVED ===
.skott/out/main.rt: unproved=ok proved=not-run verdict=accepted
C01_UNPROVED_EXIT=0
=== C01 CHECK PROVED ===
.skott/out/main.rt: unproved=not-run proved=ok verdict=accepted
C01_PROVED_EXIT=0
.skott/out/: main.rt, main.rt.map.json
```

Backlog (a): `readSources` reads `proofs/` and `specs/` next to
each source into `SourceInput.aux`; the generated crate on r38
therefore contained `proofs/Lib.antt` and the `now(x)` contract
proved through `skott check` (previously only through the adapter
API).

## AC3 — mapped diagnostics + `--json`

Live, from the first init sample's proved failure (exit 1):

```text
main.skott:1:1 RATTLE-PROOF-OBLIGATION `inc` has goals that proofs/ doesn't answer
main.skott:8:7 RATTLE-PROOF-OBLIGATION `main` has goals that proofs/ doesn't answer
```

Positions are `.skott` coordinates produced by `mapDiagnostic`
(E02-S05) through the emitted `.rt.map.json`; the `.rt` spans stay
on the diagnostic under `rt`. Unit proof: mapped-diagnostic and
`--json` tests parse every stdout line as JSON, validate the
diagnostic event against `DiagnosticSchema`, the events against
`CliEventSchema` and the final object against `CliResultSchema`
(protocol), with human lines only on stderr.

Backlog (b): `RATTLE-UNCLASSIFIED` diagnostics print `d.raw`
verbatim after the one-line head (unit-tested; also visible in the
sample-candidate log where the unclassified overflow goal text was
printed in full).

## AC4 — transpile error skips the compiler

Unit proof: `bad.skott` (`break 42`) exits 1 printing
`bad.skott:2:10 SKOTT-T001 ...` with ZERO compiler spawns (the
adapter `SandboxRunner` test double recorded zero calls;
`runSandboxed` itself is never reached) and no `.rt` written.

## AC5 — states

- no files → `skott init` hint, exit 0 (existing
  `escape-empty.test.ts`, unchanged);
- in progress → `progress:` lines on stderr every 30 s from an
  injectable timer (`packages/cli/src/progress.ts`); the unit test
  fires a fake clock/timer and never waits 30 s of wall time;
- error → mapped diagnostic (AC3 above, live + unit).

## Backlog (c) — one workspace convention

`workspaceRootOf(tree)` (compiler-adapter `workspace.ts`) resolves
a workspace root or its parent (`<tree>/rattle/MODULE.bazel`) to
one root; used by the check guard/crate generation, the setup
seed (`seedBinaryPathOf`), and the CLI setup dry-run. Live:
`skott setup --dry-run` on r38 under the wrapper env now seeds
`/data/skott-run/e02s07/tree/rattle/build/rattle` (exists,
111,869,920 bytes) instead of the previously-refusing
`<ws>/rattle/build/rattle`.

## Backlog (d) — MODULE.bazel guard at the adapter chokepoint

The guard moved from `packages/cli/src/index.ts` into
`checkSources`/`buildSource` (`assertCompilerWorkspace`, exit 3
`CompilerWorkspaceError`) before any crate write or spawn, so MCP
callers through `coreCheck` get it too. The CLI keeps the audited
one-plain-line behaviour by catching that error at dispatch.
Unit proof: `coreCheck` with `actor: "mcp"` and a non-workspace
tree rejects with zero runner calls.

## TTY batch (AC2 verify shape)

One process on a TTY via `ssh -tt` as `skott`, one batch
`--mode both` invocation, single typed `yes` confirmation for
both compiler spawns (INTERIM-UNSAFE, E02-S07 AC5):

```text
$ printf 'yes\n' | ssh -tt skott@192.168.1.40 'cd .../proj-init2 && nice -n 15 taskset -c 0-23 $HOME/bin/skott check --unsafe-no-sandbox --mode both main.skott'
.skott/out/main.rt: unproved=ok proved=ok verdict=accepted
TTY_BATCH_EXIT=0
```

`.skott/audit.log` (mode 0600) holds the four `allow` records
for the four spawns (init2 unproved+proved sandboxed, TTY batch
unproved+proved) — one audited record before each spawn.
