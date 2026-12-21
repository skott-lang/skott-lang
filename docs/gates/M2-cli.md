PASS

# M2 gate — CLI surface completion and exit codes (E03-S11)

Implementation: one exit-code table (`packages/cli/src/exit-codes.ts`,
used by every command — no per-command literals in the new paths);
`--json` framing in `packages/cli/src/index.ts` (stdout = NDJSON
events + one final object, logs to stderr, final object emitted by
the dispatch wrapper); `skott run` (+ kernel floor 6.18, routing in
`packages/cli/src/remote.ts:runRoutedRun`, the only cli file allowed
`node:child_process`); `skott config get|set`
(`packages/cli/src/config.ts`); doctor additions in
`packages/compiler-adapter/src/doctor.ts`; probe split by host role
in `packages/policy-sandbox/src/index.ts` (`probeSandbox({role})`,
`okBuild`/`okRun`/`runSmoke`, shared `HOME_SENTINEL`,
`RUN_KERNEL_FLOOR`/`kernelAtLeastRunFloor`).

## AC1 — exit-code table test

`packages/cli/test/cli-surface.test.ts` asserts the table is exactly
`0 ok / 1 proof failed / 2 usage (incl. edition/pin mismatch) /
3 environment missing / 4 policy refused` and exercises one real case
per code per command (check, build, run, doctor, mcp): dry-run 0,
remote-session/fake-runner proof failures 1, unknown-flag +
version-handshake mismatch + unsupported `[language].edition` 2,
missing compiler/kernel-floor/no-config 3, `--unsafe-no-sandbox`
out-of-scope 4. Not-applicable cells are documented in the table
data: doctor has no proof step (1 never emitted, preflight is 0/3);
mcp 0/1 activate at E03-S07 — today `skott mcp` exits **3** with the
plain line `skott mcp: not available yet (lands in E03-S07)`
(audited), which E03-S07 replaces.

## AC2 — `--json` (4 commands through `jq -c .`, live on this Mac)

| Command | Result |
| --- | --- |
| `skott version --json \| jq -c .` | `{"version":"0.1.0","schemaVersion":1}` — parses |
| `skott doctor --json \| jq -c .` | every line parses (per-check `doctor-check` events + final object); the human render (`ok RAM: ...`) is on **stderr** |
| `skott config get --json \| jq -c .` | `{"event":"config",...}` + `{"command":"config","exit":0,...}` — parses |
| `skott run --json --run-host skott@192.168.1.141 <artefact> \| jq -c .` | transfer events + remote events + final `{"command":"run","exit":0}` — parses, exit 0 |

Unit proof: `cli-surface.test.ts` (`--json` × 4 commands, every
stdout line `JSON.parse`d, human lines asserted on stderr only).

## AC3 — `skott run` routing (real run, 2026-12-21)

Probe split first: the doctor sandbox probe is now role-aware — a
**build** host needs Bazel-in-bwrap (`okBuild`), a **run** host needs
only userns+bwrap+the run-tier argv smoke (`okRun`, `/bin/true`
through the full run-tier bwrap shape; no Bazel). This unblocks
r141, which has no compiler by design and previously refused every
sandboxed job. A run host still refuses (exit 3) when userns/bwrap
fail (`host-role.test.ts`: denyUserns fails both roles closed).

Real routed run from this Mac (client kernel n/a → route;
`[remote].host=skott@192.168.1.40`, `[remote].runHost=skott@192.168.1.141`):

```text
$ skott run grades.rt        # corpus/tools/out/grades.rt, exit 0
skott run: routing to run host skott@192.168.1.141 (building on skott@192.168.1.40 first)
pull: rsync skott@192.168.1.40:/data/skott-run/e02s07/tree/rattle/bazel-bin/tests/skott_e02s07/grades/grades -> …/.skott/run/01MAB1W5GGCBAD15F9359A7C88/
push: rsync …/.skott/run/01MAB1W5GGCBAD15F9359A7C88/grades -> skott@192.168.1.141:/data/skott-run/01MAB1W5GGCBAD15F9359A7C88/
run host skott@192.168.1.141: kernel 7.0.0-29-generic meets the 6.18 floor
```

The local client pulled the artefact from the build host and pushed
it to the run host's session dir (rsync via the cli wrapper; the
hosts never talk to each other), verified the run host's kernel
floor over ssh, then launched through the typed `remote-run`
protocol; the inner job ran under the **run** host role on r141 and
printed the grades table (`Honor roll: Priya, Designer`), result
`exit 0` (`/data/skott-run/01MAB1W5GGCBAD15F9359A7C88/.skott/jobs/*/result.json`
= `{"exit":0,...}`). Also verified live: on r38 (5.15) with no run
host configured, `skott run <artefact>` exits **3** naming the floor
and `[remote].runHost`; on r141 (7.0) `skott run grades` executes
locally in the sandbox, exit 0. `run` is never an MCP tool: the mcp
package is still the E03-S07 stub exporting only `PACKAGE_NAME`
(no `tools/list` surface exists yet, and none of its future tools is
`run` — architecture lock).

Recorded fixes found by the real run: (1) the nested remote
check/build re-dispatched over ssh from inside the sandbox because
the session `skott.toml` carries `[remote].host` — the inner
invocation now passes `--local`, and `--local` suppresses
config-based remote selection (explicit `--remote` and the macOS
never-local rule still win); (2) the artefact's compiler-tree path
is read via a new internal transport probe `remote-env` on the
install wrapper (`$HOME/bin/skott remote-env`), since only the
wrapper has `SKOTT_COMPILER_TREE` exported.

## AC4 — `skott config get|set`

`~/.config/skott/config.toml`, closed key set: `ssh.alias`,
`jeeves.endpoint`, `jeeves.model`, `jeeves.apiKeyEnv`,
`escalation.provider`, `escalation.apiKeyEnv`. API keys are stored
only as env-var NAMES (`*apiKeyEnv`, SHOUTY_SNAKE enforced).
Plaintext values are rejected before any write (value never echoed
or persisted), exit 2: (a) by key name — apiKey-like keys
(`apiKey`, `api_key`, `token`, `password`, `secret`, …) other than
the `*Env` references; (b) by shape — known prefixes (`sk-`,
`sk-proj-`, `ghp_`, `AKIA…`, …) or a token-like word (no `/`, no
`://`, no whitespace) with length ≥ 24, Shannon entropy ≥ 3.8
bits/char and (length ≥ 32 or entropy ≥ 4.5). False positives
covered by tests: a filesystem path, an `https://` URL and model
names (`claude-sonnet-4-5-20250929`) all pass. `get` on a missing
file/key exits 3; unknown keys exit 2. Direct human CLI surface —
no TTY/`--yes` gate (it is not a model-facing call).

## AC5 — doctor reports (as `skott`, fresh install on both hosts)

`skott doctor` now lists kernel, userns, AppArmor, bwrap, RAM, AVX2,
disk, compiler cache size, the run-tier row and `run floor
(kernel >= 6.18)` on every host.

**r38** (`skott@192.168.1.40`, kernel 5.15.0-208): every row ok
except `run floor (kernel >= 6.18): kernel 5.15.0-208-generic is
below the 6.18 run floor — skott run routes to the configured run
host or exits 3` → **exit 3** (sole failure; `sandbox Bazel-in-bwrap:
ok`, `compiler cache size: 106.7 MiB`, `unsandboxed mode available: no`).

**r141** (`skott@192.168.1.141`, kernel 7.0.0-29): `run floor: ok`,
`sandbox run-tier (no Bazel needed): ok`, userns/AppArmor `0`/bwrap
0.9.0 all ok; failures are exactly the build-only rows
(`bazelisk`, `rustup`, `sandbox Bazel-in-bwrap` — "a pure run host
legitimately fails this row") → **exit 3**, `unsandboxed mode
available: yes` (build-role honest).

Note the behaviour change: r38 doctor now exits 3 (run-floor row)
where it previously exited 0 — the row is honest about `run`, the
build-host rows are unaffected.
