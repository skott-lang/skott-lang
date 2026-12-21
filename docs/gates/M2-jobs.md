PASS

# M2 gate — Job model and detached runner (E03-S04)

Implementation: provisional `Job` schema in `packages/protocol` (architecture-base.md
"### Job model (long builds, R20)", marked PROVISIONAL until the freeze;
AC-added fields listed there), detached runner in
`packages/policy-sandbox/src/jobs.ts` + `jobs-host.ts` (host spawned via
`setsid` + `detached:true` + `unref`; inner command only through
`runSandboxed`), flock queue on `<queueDir>/queue.lock` (locally
`<project>/.skott/queue.lock`, remotely `<remote.dir>/queue.lock`) with
holder `{pid, pidStartedAt, flockPid}` recorded in the lock file and
stale reclaim (dead pid or start-time mismatch kills the orphaned
holder's process group).

## Real runs on r38 (2026-12-20, as `skott`, never root)

Staged copy at `/data/skott-run/skott-jobs` (rsync of the repo minus
`.git`/`site`/`.internal`/`node_modules`), r38 PATH
`$HOME/.local/bin:/data/skott/toolchain/bin:/data/skott/toolchain/cargo/bin:/usr/local/bin:/usr/bin:/bin`,
`pnpm install --frozen-lockfile` + `pnpm build` clean, then native tests
(`SKOTT_JOBS_REAL=1 node --test test/jobs.test.ts` in
`packages/policy-sandbox`):

```
ok 13 - native: job survives parent exit and reaches succeeded (AC1)
ok 14 - native: second job stays queued behind the first, then runs (AC4)
ok 15 - native: killed holder is lost; stale lock reclaimed by the next job (AC3/AC4)
ok 16 - native: one job per CLI exit code 0..4 (AC5)
ok 17 - native: detached host is its own session leader (setsid)
# tests 17
# pass 17
# fail 0
# skipped 0
```

(12 unit tests — AC2 since/severity/limit, AC3 lost/succeeded/failed
reads, AC4 stale-holder rule, AC5 exit mapping — also pass on r38 and
locally on macOS, where the 5 native tests skip with a reason.)

- AC1 60 s kill-the-CLI: `SKOTT_JOBS_SLEEP_SEC=60`, starter process
  exits immediately after `startJob`; job reached `succeeded` with
  `result.exit = 0` and a `result.json` on disk
  (`duration_ms 61912`, 1 pass / 0 fail). The same test at 5 s in the
  suite above. `ps -o sid=,pgid=,pid=` during a run showed the host
  pid equal to its session id (setsid leader).
- AC4 queue: job A (`sleep 6`) running; job B read `queued` with no
  `startedAt` 1.5 s later; B's `startedAt` >= A's `endedAt` after both
  succeeded. First run caught a real bug (`startedAt` stamped before
  lock acquisition); fixed and re-verified.
- AC4 stale: job A (`sleep 60`) host SIGKILLed → read `lost`, no
  `result.json`; third job reclaimed the stale lock and succeeded.
- AC5 exits: five sequential jobs exiting 0/1/2/3/4 via
  `python3 -c sys.exit(n)` inside the sandbox; each `result.exit`
  matched, states `succeeded` only for 0.

No stray `sleep`/`jobs-host`/`flock` processes remained under `skott`
after the runs.

## Round 2 (cap fix wave, 2026-12-21)

Full jobs suite re-run on r38 as skott after the fail-closed fixes:
`# pass 25 / # fail 0 / # skipped 0` (was 17). New coverage: flock
missing fails closed fast (no loop), dead-at-birth host settles
failed/exit-3, corrupt result.json throws, queued/running without
pid reads lost, recycled flockPid is not group-killed, slow-flock
refusal is not mistaken for acquisition (kernel ready-marker
handshake), >500 output lines keep 500 plus an `output-truncated`
warning marker with contiguous seq. First r38 run caught two real
bugs, both fixed and re-verified green: the `setsid(1)` binary forks
(spawn pid != host pid -> false `lost`; now direct `detached:true`
spawn, libuv setsid pre-exec, pid-stable), and a seq gap in host
entry allocation (`running` entry skipped a seq; now monotonic
last-allocated+1).
