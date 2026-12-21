# M2 gate — SPK6 Claude Code + schema freeze (E03-S08)

STATUS: COMPLETE except the Claude Code drive (AC2 second half +
AC6's Claude round trip), DEFERRED by user decision 2026-12-22
("ข้ามไปก่อน" — skipped for now; blocked: client account). Rerun
line is under AC2 below; the driver skips the baseline when a
recorded one exists (`/tmp/spk6-all/baseline-recorded.txt`).

## AC1 — remote proxy: local stdio server, remote job protocol, no ssh tunnel

`skott mcp --remote <alias>` (packages/cli/src/index.ts runMcpCommand)
injects remote-backed check/build/get_job runners
(packages/cli/src/remote.ts createRemoteMcpBackend) into the same
stdio server (packages/mcp/src/server.ts). Every ssh call is
one-shot: `version --json` handshake, rsync, typed-JobSpec
`remote-run`, then `remote-tail` polls. Unit evidence:
packages/cli/test/remote-mcp.test.ts asserts the exact one-shot
subcommand sequence `version, remote-run`, that no ssh argv ever
contains `mcp`, that the JobSpec travels base64url-decoding to
`{command:"build", args:["src/main.skott"], mode:"proved"}`, and
that a version mismatch fails before any rsync.

Live `ps` evidence (driver run 2026-12-22, MAIN-launched
`scripts/spk6-run-all.sh`): background sampler captured 953 `ps aux`
lines during the Claude drive window; `ssh.*skott mcp` lines = 0
(no long-lived ssh tunnel at any sample) but `mcp --remote` lines
= 0 as well because Claude Code exited in 3 s on the account
billing error (below) before spawning the MCP server — so this
run proves tunnel-absence only vacuously. The full drive-time ps
proof (local `mcp --remote` node server present, no ssh tunnel)
is recorded at the deferred rerun. Remote-run live usage stands
from AC6 below (proved check exit 0 through the one-shot remote
job protocol). No remote job was launched by the deferred drive
(`.skott/remote-mcp-jobs.json` absent).

## AC4 — raw `ssh -T host skott mcp` comparison arm

On r38 (2026-12-21), from `~/spk6-raw` (repo skott.toml +
grades.skott), one short tool over a raw stdio tunnel:

```
$ ssh -T skott@192.168.1.40 'cd ~/spk6-raw && $HOME/bin/skott mcp'
initialize -> serverInfo {name:"skott", version:"0.1.0",
  skottVersion:"0.1.0", schemaVersion:1,
  compilerRev:"3237c1496bb7566637d2bacf51c67d8c984d4e56", edition:"0.1"}
tools/call skott_pending_proofs {} ->
  {"items":[],"counts":{},"state":"unknown",
   "hint":"run skott_check mode=proved"}   (ssh exit 0)
```

Works. Note (pre-existing install gap, not this story): the
installed tree on r38 has no `docs/grammar-coverage.md`, so
`skott_explain_syntax` answers `GRAMMAR_TABLE_UNAVAILABLE` there;
install-remote.sh syncs only packages + root configs.

## AC6 — client contract test (Claude Code config shape)

Driver: a JSON-RPC client spawning the exact server Claude Code
launches (`node packages/cli/dist/index.js mcp --remote
skott@192.168.1.40`, cwd = temp project with grades.skott +
skott.toml), 2026-12-21:

```
start 2026-12-21T18:06:29.752Z
initialize serverInfo={"name":"skott","version":"0.1.0","skottVersion":"0.1.0","schemaVersion":1,"compilerRev":"3237c1496bb7566637d2bacf51c67d8c984d4e56","edition":"0.1"}
tools/list (8): skott_check,skott_build,skott_get_job,skott_lookup_lemma,skott_lookup_contract,skott_pending_proofs,skott_audit_proof,skott_explain_syntax
skott_check wait=true wallMs=35193 isError=false
check result: {"diagnostics":[],"artifacts":[],"accepted":true,"exit":0,"rows":[]}
done wallMs=35199
```

tools/list + one proved check round trip through the remote proxy:
PASS (35.2 s, warm compiler cache).

Claude Code's own round trip through this config: PENDING
(deferred with AC2 — same account block; rerun line under AC2).

## AC5 — schema freeze

`packages/protocol/snapshots/` now holds, under the E02-S11
manifest+CHANGELOG mechanism (hashes in manifest.json; any diff
fails `pnpm --filter protocol test`): Job v1, JobSpec, RemoteEvent,
PolicyDecision, AuditRecord (allow-unsafe), CommandName,
ErrorObject, McpHandshake, UnsupportedConstruct — plus
`tools/*.json` for all 9 tools (skott_translate frozen, unlisted
until E08; skott_audit_proof carries the E03-S06 `baseline` input,
skott_pending_proofs the `state` addition). The five E02-S11
schemas are byte-unchanged (first freeze of the new set at v1).
Live-server equality: packages/mcp/test/tools-freeze.test.ts
compares the in-memory client's tools/list canonically against
snapshots/tools/*.json for the 8 listed tools.

Additive since the freeze: `JobSpec.outputRoot` (optional,
per-invocation remote Bazel output root; snapshot + manifest
regenerated, CHANGELOG entry). Installed on r38 by the driver
run (install rc=0); live exercise rides the deferred Claude
rerun (no job was launched this run).

## AC2 — SPK6 workload (456 s) + Claude Code (DEFERRED)

Workload: `scripts/spk6-workload.sh skott@192.168.1.40` =
corpus/programs/dev/todo.skott (largest dev program, 2818 bytes)
built `--mode proved` on r38 with a cold per-session Bazel
output_base (`/data/skott-run/spk6/<session>/bazel-root`).

Cold-output_base prerequisite (recorded): a fresh output root has
no BCR archives and the sandbox has no network. A shared
repository cache (`/data/skott-run/bazel-repo-cache`, seeded once
with network on as `skott`: `bazel build //library/std` with
`--repository_cache`, 1.5 G) is therefore copied per session
into `<session>/bazel-root/cache/repos/v1/` — output bases stay
cold per session (all actions rerun); only downloaded archives
are reused, and no two Bazel servers share a cache lock.

Flake record: two cold attempts died in ~7 s with Bazel
`Socket closed` (error 14; jvm.out: LocalRepoContentsCache
releaseSharedLock IllegalState) while concurrent Bazel servers
shared one repository cache. Per brief: `bazel shutdown` on
those output roots, seed server stopped, and the per-session
private repo-cache copy adopted (the transient shared-cache
`user.bazelrc` was removed again so other sessions are
unaffected).

- Baseline workload run line (driver run 2026-12-22, session
  `/data/skott-run/spk6/20261222T013715-92190`, cold output_base):
  `SPK6_WALL_SECONDS_BUILD=456 exit=0` — the AC2 workload wall is
  **456 s** (>= 300 s, no lengthening needed). Full line:
  `spk6-workload: done build_exit=0 tests_exit=3
  session=/data/skott-run/spk6/20261222T013715-92190` with
  `SPK6_WALL_SECONDS_TOTAL=495`.
- Lengthened run (driver logic at the time): the preceding plain
  attempt died on an ssh banner timeout (`Connection timed out
  during banner exchange`, rsync EOF, 0 s) and the then-current
  driver wrongly lengthened. The lengthened session's compiler
  tests ran 39 s (`SPK6_WALL_SECONDS_COMPILER_TESTS=39 exit=3`):
  54 pass, 2 fail — `//tests/alignment:standalone_16_kib_test`
  and `//tests/alignment:standalone_8_mib_test` (pre-existing
  sandbox failures, FAILED in 0.3 s; every `//tests/arrays/...`
  target passed). Driver fixed afterwards: judged on the build
  wall/exit only, lengthens only a completed build < 300 s with
  the verified-passing set `//tests/arrays/...`, and a failing
  test target can never fail the baseline (sandbox-covered in
  `scripts/spk6-run-all.test.sh`).
- Claude Code headless run: PENDING (deferred). The single
  attempt (2026-12-22, budget 1 of <=3 used) exited in 3 s
  before any tool call:
  `Claude Code can't use your Claude subscription, usually
  because a payment is past due` (client account billing).
  User decision verbatim: "ข้ามไปก่อน" (skip for now).
  Rerun line (when the account is fixed; the driver skips the
  baseline via the recorded 456 s build and redoes only the
  Claude drive + evidence, then rewrites summary/DONE):

  ```
  nohup ~/internal/skott-lang-wt-e03s08/scripts/spk6-run-all.sh >/tmp/spk6-all/driver.log 2>&1 &
  ```

  Resume precondition: `/tmp/spk6-all/DONE` currently reads FAIL
  and `/tmp/spk6-all/baseline-recorded.txt` holds the 456 s build
  (build_exit=0), which is exactly the driver's resume path.

Claude cold-build preparation (recorded recipe, revised): the
shared r38 wrapper is NEVER mutated (other builders use it
concurrently). Instead the SPK6 project copy carries
`[remote].outputRoot = "/data/skott-run/spk6-claude-root"` in its
skott.toml; the local proxy reads it (pin.ts readRemoteConfig),
puts it in the JobSpec, and the remote runner exports it as
`SKOTT_OUTPUT_USER_ROOT` for that job only (fresh,
repo-cache-seeded root, seeded exactly like a workload session;
`bazel shutdown` on that root after the run). Reinstall the
current CLI first (`scripts/install-remote.sh
skott@192.168.1.40 --role build`) so the remote runner accepts
the JobSpec field. Claude assets (prepared):
project copy at /tmp/spk6-claude/proj (skott.toml + todo.skott),
mcp-config JSON launching `node <repo>/packages/cli/dist/index.js
mcp --remote skott@192.168.1.40`, prompt restricting to
skott_build (wait=false, mode=proved) + skott_get_job polling.
