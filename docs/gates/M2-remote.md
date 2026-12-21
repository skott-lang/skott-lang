PASS

# M2 gate — Remote mode over ssh (E03-S05)

Implementation: `RemoteEvent` + `VersionInfo` schemas (PROVISIONAL until
the E03-S08 freeze) in `packages/protocol`; session/orchestration/tail/
doctor-clean logic in `packages/cli/src/remote.ts` (the only cli file
allowed `node:child_process`; `HOST_RE` kept); `[remote]` config in
`pin.ts`; dispatch in `packages/cli/src/index.ts`; `rsync`/`flock`/
`setsid` presence lines in the compiler-adapter doctor;
`scripts/install-remote.sh` (AC8 fallback: the Linux SEA, E02-S10, does
not exist yet).

Transport notes (recorded deviations from a naive reading, both forced
by ssh semantics): ssh joins argv into one remote-shell command line,
so the typed JobSpec travels as ONE base64url argv element
(`encodeJobSpec`; the remote handler also accepts plain JSON), and the
remote binary is addressed as `$HOME/bin/skott` because the
non-interactive PATH lacks `~/bin`. The install wrapper exports
`/data/skott/toolchain/bin:/data/skott/toolchain/cargo/bin` (r38:
bazel/rustup) so it survives non-interactive ssh. A second tree copy at
`/data/skott-run/skott-cli` exists because the sandbox hides `$HOME`
(tmpfs): a nested remote `check` execs that copy, with RW binds for
`.skott`, the compiler tree, the Bazel output root and the bazelisk
cache (mirrored outside `$HOME` by install-remote).

## Real runs (2026-12-21, as `skott`, never root)

- **AC8 install:** `scripts/install-remote.sh skott@192.168.1.40` →
  installed + verified `{"version":"0.1.0","schemaVersion":1}`; second
  run: `no change — fingerprint … already installed`. Same on
  `skott@192.168.1.141` (installed, then `no change`). Remote `doctor`
  on both hosts lists `rsync`/`flock`/`setsid`/`bwrap` ok (r38 also
  `bazelisk: /data/skott/toolchain/bin/bazel`,
  `rustup: /data/skott/toolchain/cargo/bin/rustup` via the wrapper PATH;
  r141 `sandbox Bazel-in-bwrap: fail` — no bazel there, expected).
- **AC1 two concurrent sessions (r38):** two parallel
  `skott check --remote skott@192.168.1.40 main.rt` from separate
  project dirs →
  sessions `01MAAZH3F4D9142CF0E15888AB`, `01MAAZH3F401E24914DCAA085A`;
  `ls /data/skott-run` shows both ulid dirs among the others; a
  `remote-tail --since 1` replay parses line-by-line against
  `RemoteEventSchema` (`PARSE_OK lines=7`). Both jobs reached a
  terminal `result` event. Exit 1 (rejected) — **corrected
  2026-12-21 (round 5): this was a remote defect after all, not
  parity.** The install wrapper pointed `SKOTT_COMPILER_TREE` at
  `/data/skott-run/e02s07/tree`, the PARENT of the Bazel workspace;
  bazel ran with cwd there and died in ~1 s ("must be invoked from
  within a workspace"), surfaced as `RATTLE-UNCLASSIFIED`. See the
  round-5 section below; the identical local verdict claim was
  wrong because a local run is given the workspace root directly.
- **AC4 ssh kill + reconnect (r38):** JobSpec
  `{command:"run", args:["sleep","120"]}` →
  session `01MAAZHDV4D242448D3DBD6646`, job `01MAAZHDXF50B03F19B8A87AB4`,
  host pid 2435107. A local poll loop's ssh child (pid 85655) was
  SIGKILLed mid-job and the client loop killed; a fresh
  `remote-tail --since 3` reconnect resumed the stream and the job
  finished `succeeded` (`result.exit 0`, started 00:20:35, result
  00:22:41). The detached job never noticed the ssh drop.
- **AC7 defence in depth:** direct
  `$HOME/bin/skott remote-run <base64url JobSpec{command:"setup"}>`
  on r38 → `remote-run refused by policy (exit 4): remote-run inner
  command is not re-validatable remotely`, `DIRECT_EXIT=4`; same
  payload on r141 → `BAD141_EXIT=4`. A raw shell string
  (`remote-run "rm -rf /"`) → exit 2 (usage; never parsed as a
  command). During the sleep job `ps -o user=,pid=,comm= -p 2435107`
  → `skott 2435107 node`.
- **AC6 doctor --clean (r38):** an 8-day-old empty ulid dir plus the
  ACTIVE sleep session dir backdated 8 days. Local
  `skott doctor --clean` listed ONLY the stale inactive dir
  (`ageDays:8`), prompted, got no TTY confirmation, deleted nothing
  (both dirs still present). Post-confirmation remote pass
  (`doctor --clean --delete-only <old> <active-session>`) →
  `{sessionId:<old>,deleted:true}`,
  `{sessionId:<active>,deleted:false,"not stale or active; refused"}`;
  old dir gone, active dir intact.
- **r141 non-compiler job:** JobSpec `{command:"run",args:["sleep","2"]}`
  → session `01MAAZN9X9C96CFFFB84B4D246` created, job queued/ran
  through the flock queue and settled `failed/exit 3` with
  `no working sandbox on this host` — the r141 sandbox probe fails
  its Bazel smoke (no compiler on r141, expected per doctor). Job
  lifecycle + tail transport proven; inner execution correctly
  refused fail-closed.
- **AC5 macOS local check:** on this Mac, `skott check main.rt` with
  no `[remote].host` → exit 3, `macOS never runs check/build locally
  — remote mode only (exit 3)` + `scripts/install-remote.sh …` +
  `[remote].host` setup hint. No local attempt.
- **Round 5 — compiler-tree workspace + anchored rsync + nested
  sandbox HOME (2026-12-21):** three layered causes stopped every
  remote `skott check`:
  1. `SKOTT_COMPILER_TREE` pointed at the workspace parent
     (`e02s07/tree`, no `MODULE.bazel`). Wrapper now exports
     `e02s07/tree/rattle` (the dir with `MODULE.bazel`, as
     `scripts/r38-gate.sh` uses `$SRC/rattle`); the e02s07 copy also
     lacked the seed binary, so `rattle/build/rattle` was copied
     from the pinned tree exactly as the gate prepares its copy
     (`cp /data/skott/src/rattle/build/rattle …`), and the stray
     `tree/tests/skott_e02s07` crate the failed runs wrote was
     removed (`rm -rf` as skott). The CLI now refuses a tree
     without `MODULE.bazel` before spawning: exit 3, one plain line
     naming the path, audited (unit test in `doctor-argv.test.ts`).
  2. The inner (nested) sandbox inherited `HOME=/nonexistent-home`
     from the outer job sandbox; `osHomedir()` returned that
     sentinel and bwrap died `Can't mkdir /nonexistent-home` under
     the outer RO root — both columns `RATTLE-UNCLASSIFIED`.
     `buildSandboxArgv` maps the sentinel homedir to the existing
     `/tmp` tmpfs (unit test in `sandboxed.test.ts`).
  3. Session rsync exclude anchored to `/.skott` (root only):
     verified live — a nested `fixtures/.skott/keep.txt` in the
     local project shipped to the remote session intact.
  Reinstalled on r38 + r141 (`install-remote.sh`), then from this
  Mac: (a) corpus dev program (`corpus/programs/dev/grades.skott`
  transpiled to `main.rt`, i.e. `corpus/tools/out/grades.rt`) via
  `skott check --remote skott@192.168.1.40 main.rt` → **exit 0,
  `unproved=ok proved=ok verdict=accepted`** (session
  `01MAB0ZMX5D1142F3E08F010EF`). (b) Contract programs without
  `proofs/` aux: `c10_bound_add` and `c04_and_times` both reach
  `unproved=ok` and fail only the proved column with
  `RATTLE-PROOF-OBLIGATION … goals that proofs/ doesn't answer` —
  no contract program proves without its aux (user-facing `check`
  does not carry `proofs/` yet; that is E02-S08, not this story).
- **AC2/AC3 units:** ssh argv asserted exactly (`BatchMode=yes`,
  `ConnectTimeout=10`, `ServerAliveInterval=15`,
  `ServerAliveCountMax=4`, `-T`, `LogLevel=ERROR`, argv arrays only,
  JobSpec = one base64url element); `--dry-run` prints the four argv
  arrays spawning nothing; fake-remote version mismatch
  (schemaVersion and major.minor variants) → exit 2 + install
  command (`packages/cli/test/remote.test.ts`).
