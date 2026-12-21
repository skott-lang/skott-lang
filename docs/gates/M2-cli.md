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

### AC5 follow-up (MAIN verify defect): role-aware doctor

MAIN verified the routed run (Mac → r38 build → r141 run, grades
table, exit 0) but found r141 `skott doctor` still exiting 3 on
the build-only rows. Doctor is now role-aware end to end: the
role comes from `host.role` (`build`|`run`, default `build`) in
`~/.config/skott/config.toml`, set by
`scripts/install-remote.sh <host> --role build|run` (applied on
both the install and no-change paths). On a run host the
build-only rows (`bazelisk`, `rustup`, `sandbox Bazel-in-bwrap`)
report `n/a (run host)` and do not fail; run-tier/userns/bwrap/
run-floor rows still gate fail-closed; `unsandboxed mode
available` is always `no` on a run host. Reinstalled:
r141 `--role run`, r38 `--role build`. Fresh reports:

**r141 (run role)** — all rows ok, `DOCTOR_EXIT=0`:

```
ok    host role: run host (no compiler by design; build rows n/a)
ok    RAM: 62.7 GiB (need >= 32 GiB)
ok    AVX2: AVX2 present
ok    free disk: 54.5 GiB free at ~skott (need >= 32 GiB)
ok    bash/coreutils: bash at /usr/bin/bash; coreutils present
ok    bazelisk: n/a (run host)
ok    rustup: n/a (run host)
ok    systemd-run: /usr/bin/systemd-run
ok    rsync: /usr/bin/rsync
ok    flock: /usr/bin/flock
ok    setsid: /usr/bin/setsid
ok    prlimit: /usr/bin/prlimit
ok    sandbox userns: unprivileged user namespaces work
ok    sandbox AppArmor: apparmor_restrict_unprivileged_userns = 0
ok    sandbox bwrap: bubblewrap 0.9.0 at /usr/bin/bwrap; missing flags: none
ok    sandbox kernel: linux kernel 7.0.0-29-generic
ok    sandbox Bazel-in-bwrap: n/a (run host)
ok    sandbox run-tier (no Bazel needed): userns+bwrap run-tier argv works (run host ready)
ok    run floor (kernel >= 6.18): kernel 7.0.0-29-generic meets the 6.18 run floor
ok    compiler cache size: 0.0 MiB at ~skott/.cache/skott/compilers
unsandboxed mode available: no
doctor: all checks ok
→ exit 0
```

**r38 (build role)** — unchanged behaviour: every row ok except
`run floor` (kernel 5.15 < 6.18) → exit 3, `unsandboxed mode
available: no` (sandbox healthy), bazel rows real:

```
ok    host role: build host
ok    RAM: 125.5 GiB (need >= 32 GiB)
ok    AVX2: AVX2 present
ok    free disk: 76.0 GiB free at ~skott (need >= 32 GiB)
ok    bash/coreutils: bash at /usr/bin/bash; coreutils present
ok    bazelisk: /data/skott/toolchain/bin/bazel
ok    rustup: /data/skott/toolchain/cargo/bin/rustup
ok    systemd-run: /usr/bin/systemd-run
ok    rsync: /usr/bin/rsync
ok    flock: /usr/bin/flock
ok    setsid: /usr/bin/setsid
ok    prlimit: /usr/bin/prlimit
ok    sandbox userns: unprivileged user namespaces work
ok    sandbox AppArmor: apparmor_restrict_unprivileged_userns = absent
ok    sandbox bwrap: bubblewrap 0.6.1 at /usr/bin/bwrap; missing flags: none
ok    sandbox kernel: linux kernel 5.15.0-208-generic
ok    sandbox Bazel-in-bwrap: bazel runs inside bwrap --unshare-net
ok    sandbox run-tier (no Bazel needed): userns+bwrap run-tier argv works (run host ready)
fail  run floor (kernel >= 6.18): kernel 5.15.0-208-generic is below the 6.18 run floor — skott run routes to the configured run host or exits 3 — hint: executed programs need kernel >= 6.18 (R02); on r38 (5.15) set [remote].runHost to r141
ok    compiler cache size: 106.7 MiB at ~skott/.cache/skott/compilers
unsandboxed mode available: no
doctor: failures above (exit 3) — fix hints shown
→ exit 3
```

### AC5 follow-up round 4: run floor informational on build hosts

Regression found after round 3: r38 `skott doctor` exited 3 with
the run-floor row as its sole failure, against E02-S07 AC2 (r38
doctor all ok). A build host never executes programmes — `skott
run` routes to `[remote].runHost` (E03-S11 AC3) — so on a
build-role host the run-floor row is now informational: it shows
the kernel plus `run routes to the run host` (with `no run host
configured` when `./skott.toml` has no `[remote].runHost`, as a
hint) and does not fail. It still gates fail-closed on a
run-role host. Unit tests cover both roles and both hint
branches (`adapter-doctor.test.ts`, `cli-surface.test.ts`).
Reinstalled both hosts and re-ran live doctor as `skott`:

**r38 (build role, kernel 5.15)** — exit 0, all rows ok except
the informational floor row reads `ok run floor (kernel >=
6.18): kernel 5.15.0-208-generic is below the 6.18 run floor
(build host: informational) — run routes to the run host; no run
host configured` → `doctor: all checks ok`, `DOCTOR_EXIT=0`
(bazel rows real and ok, `unsandboxed mode available: no`).

**r141 (run role, kernel 7.0)** — unchanged: `run floor: kernel
7.0.0-29-generic meets the 6.18 run floor`, build rows
`n/a (run host)`, `doctor: all checks ok`, `DOCTOR_EXIT=0`.
