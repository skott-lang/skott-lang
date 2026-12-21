# M4 SPK11 incremental proved-build gate — E05-S01 (AC1–AC3)

Compiler pin: rev `3237c1496bb7566637d2bacf51c67d8c984d4e56`
(`skott.toml [compiler]`, printed by the gate as `COMPILER_REV=3237c149…`
and confirmed on the host from `corpus/originals.lock`).
Build host: r38 (`skott@192.168.1.40`, `nodesv1`) — the build host of the
recorded split decision in `docs/bench-host.md` ("build r38 + run r141",
decided by the user 2026-12-21). Pinned tree
`/data/skott-run/e02s07/tree/rattle`, run as user `skott` (never root)
under `nice -n 15 taskset -c 0-23`.
Command: `scripts/r38-gate.sh incremental`.

## Method (AC1)

For each of the 5 sample CLIs in `bench-samples/` (argsum, csvsum,
dedup, logfilter, wordcount; E05-S10), placed in the same crate layout
as the `samples` leg (`tests/skott_samples/<name>`, proved
`rattle_binary` target):

1. Fresh Bazel output root per repetition, warmed by one untimed
   **unpatched-only** proved build — the warm-up never builds patched
   source. All reps share one on-disk action cache (`inc-disk-cache`
   on the host) — that shared disk cache is the "warm cache" for
   toolchain/deps: dependency actions (incl. the `//library/std`
   theorem checks) restore from it, so the timed build's work is the
   edited crate's re-prove.
2. Per timed attempt: revert `src/main.rt` to the original, apply the
   sample's one-line `edit.patch`, and insert a unique nonce inside
   the patched line's first string literal
   (`edit=edit-patch+string-nonce` in each row; the nonce is recorded
   per row). That is a real semantic change to the edited line
   itself — new input hash on every attempt, nothing a comment-strip
   or cache lookup can reuse — so the prove actions cannot be served
   from the action cache or the disk cache.
3. Execution proof per row: the timed build runs with
   `--execution_log_json_file`. Each row records `prove_actions`,
   `prove_executed`, `prove_cache_hit` parsed from that log (the
   crate's `RattleBodies` + `RattleTheorem` actions for
   `tests/skott_samples/<name>/`, by their `cacheHit` flag). An
   attempt counts only if **every** prove action executed
   (`prove_cache_hit=0`, `prove_executed=prove_actions>0`). Any
   other attempt is logged as an `INVALID` row (wall and proof
   recorded, never dropped) and re-timed with a fresh nonce, up to
   3 attempts per rep; a rep with no valid attempt in 3 tries is a
   `fail-*` TIMING row and fails the gate.
4. 3 repetitions per sample (15 timed builds). Wall time is bash
   `time`. **CPU-seconds method (`cpu_method=server-stat`):** the
   delta of the Bazel *server* pid's `/proc/<pid>/stat`
   utime+stime+cutime+cstime ticks over the timed attempt, divided
   by `CLK_TCK` (100) — i.e. the server plus its waited child
   actions (linux-sandbox + the rattle checker), measured via
   `bazel info server_pid` on the rep's output root. (A
   `systemd-run --user` scope was considered and rejected: it would
   contain only the short-lived client — the daemonized server and
   its actions escape the scope cgroup. The bazel-client-only
   number from the superseded v4 run was ≈0.05 s and is not used.)
   On a socket-death retry the delta covers the recorded (retry)
   attempt; the failed attempt's wall is in the `RETRY` line.
5. Load average is `/proc/loadavg` sampled immediately before each
   timed attempt (AC3); the `VERDICT` line carries `load1m_max`.
   r38 is a shared build host and was **heavily loaded for the whole
   recorded run** (per-row load1m 32.21–66.04, load5m 36.30–54.39,
   load15m 31.74–44.79 — other builds ran on the host concurrently).
   **Wall times under this load are an upper bound**: on a quiet host
   the same edits would rebuild faster, never slower, so a PASS here
   is conservative. No timed run was dropped for slowness.
6. A Bazel `Server terminated abruptly (Socket closed)` death runs
   `bazel shutdown` on that rep's output root and retries once,
   timed, with `retry=1` on the row and the failed attempt's wall
   logged as a `RETRY` line.

Bar (AC1): the median wall time over **valid** rows — here the
median of the 5 per-sample medians (each the median of its 3 valid
reps) — must be under 180 s. The gate exits 0 iff all 15 reps pass
with executed prove actions, exactly 5 samples are compared, and
that median is under 180 s; otherwise it prints the same rows plus
`GATE FAIL` (fail closed, never a pass over missing or invalid rows).

## Method finding (why reps are not byte-identical re-applies)

Two control runs preceded the recorded protocol; both are recorded
here because they change what the numbers mean:

- **Shared-root control** (one output root, exact `edit.patch`
  re-applied per rep): rep 1 was a genuine re-prove
  (argsum 7.458 s, csvsum 8.261 s, dedup 7.894 s, logfilter 8.089 s,
  wordcount 8.006 s) but reps 2–3 were content-addressed action-cache
  hits (0.30–0.49 s). A median over those reps would time a no-op,
  not a rebuild — so a median taken that way is not used anywhere
  in this gate.
- **Fresh-root + shared-disk-cache control**: rep 1 genuine
  (argsum 11.098 s, 7 actions = the edited crate only), but rep 2
  restored the patched actions from the shared disk cache
  (argsum 0.881 s). A later full run under that protocol (v4,
  superseded) again showed the failure mode: argsum rep1 timed
  0.864 s (the exact `edit.patch` content was already in the shared
  disk cache from the control run) while other samples' rep1s were
  genuine (~9 s). Hence the string-literal nonce on **every**
  attempt plus execution-log proof per row: the nonce makes the
  input hash new, and the execution log proves the prove actions
  ran rather than trusting the wall time.

## Timing rows (AC1/AC3) — recorded run (v5 protocol)

All 15 rows valid: `prove_actions=3`, `prove_executed=3`,
`prove_cache_hit=0` on every row (`cpu_method=server-stat`,
host `nodesv1`). Host load (load1m 32–66 throughout) was high, so
these wall times are an **upper bound** — see Method step 5.

| sample | rep | wall_s | cpu_s | load1m | load5m | load15m | prove_executed/actions | prove_cache_hit |
|---|---|---|---|---|---|---|---|---|
| argsum | 1 | 12.322 | 51.430 | 34.41 | 36.30 | 31.74 | 3/3 | 0 |
| argsum | 2 | 13.589 | 55.380 | 50.02 | 40.50 | 33.57 | 3/3 | 0 |
| argsum | 3 | 20.160 | 60.000 | 55.03 | 44.84 | 35.78 | 3/3 | 0 |
| csvsum | 1 | 13.583 | 58.920 | 45.56 | 45.37 | 36.82 | 3/3 | 0 |
| csvsum | 2 | 12.410 | 56.960 | 35.72 | 42.73 | 36.63 | 3/3 | 0 |
| csvsum | 3 | 14.466 | 58.760 | 32.21 | 40.16 | 36.24 | 3/3 | 0 |
| dedup | 1 | 16.346 | 61.700 | 38.11 | 39.74 | 36.41 | 3/3 | 0 |
| dedup | 2 | 15.773 | 61.560 | 37.61 | 39.50 | 36.62 | 3/3 | 0 |
| dedup | 3 | 15.086 | 57.130 | 36.18 | 38.90 | 36.68 | 3/3 | 0 |
| logfilter | 1 | 18.149 | 68.240 | 41.40 | 40.39 | 37.42 | 3/3 | 0 |
| logfilter | 2 | 14.693 | 54.920 | 42.40 | 41.40 | 38.08 | 3/3 | 0 |
| logfilter | 3 | 14.870 | 57.650 | 36.64 | 39.93 | 37.82 | 3/3 | 0 |
| wordcount | 1 | 19.682 | 61.540 | 59.21 | 44.84 | 39.68 | 3/3 | 0 |
| wordcount | 2 | 29.715 | 58.580 | 66.04 | 51.66 | 42.69 | 3/3 | 0 |
| wordcount | 3 | 21.431 | 55.860 | 57.75 | 54.39 | 44.79 | 3/3 | 0 |

Raw `TIMING`/`MEDIAN`/`VERDICT` rows verbatim from the recorded run:

```
TIMING	name=argsum	rep=1	att=1	host=nodesv1	wall_s=12.322	cpu_s=51.430	cpu_method=server-stat	load1m=34.41	load5m=36.30	load15m=31.74	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-argsum-r1a1-4063355	result=pass
TIMING	name=argsum	rep=2	att=1	host=nodesv1	wall_s=13.589	cpu_s=55.380	cpu_method=server-stat	load1m=50.02	load5m=40.50	load15m=33.57	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-argsum-r2a1-4063355	result=pass
TIMING	name=argsum	rep=3	att=1	host=nodesv1	wall_s=20.160	cpu_s=60.000	cpu_method=server-stat	load1m=55.03	load5m=44.84	load15m=35.78	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-argsum-r3a1-4063355	result=pass
MEDIAN	name=argsum	wall_s=13.589	reps=3
TIMING	name=csvsum	rep=1	att=1	host=nodesv1	wall_s=13.583	cpu_s=58.920	cpu_method=server-stat	load1m=45.56	load5m=45.37	load15m=36.82	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-csvsum-r1a1-4063355	result=pass
TIMING	name=csvsum	rep=2	att=1	host=nodesv1	wall_s=12.410	cpu_s=56.960	cpu_method=server-stat	load1m=35.72	load5m=42.73	load15m=36.63	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-csvsum-r2a1-4063355	result=pass
TIMING	name=csvsum	rep=3	att=1	host=nodesv1	wall_s=14.466	cpu_s=58.760	cpu_method=server-stat	load1m=32.21	load5m=40.16	load15m=36.24	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-csvsum-r3a1-4063355	result=pass
MEDIAN	name=csvsum	wall_s=13.583	reps=3
TIMING	name=dedup	rep=1	att=1	host=nodesv1	wall_s=16.346	cpu_s=61.700	cpu_method=server-stat	load1m=38.11	load5m=39.74	load15m=36.41	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-dedup-r1a1-4063355	result=pass
TIMING	name=dedup	rep=2	att=1	host=nodesv1	wall_s=15.773	cpu_s=61.560	cpu_method=server-stat	load1m=37.61	load5m=39.50	load15m=36.62	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-dedup-r2a1-4063355	result=pass
TIMING	name=dedup	rep=3	att=1	host=nodesv1	wall_s=15.086	cpu_s=57.130	cpu_method=server-stat	load1m=36.18	load5m=38.90	load15m=36.68	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-dedup-r3a1-4063355	result=pass
MEDIAN	name=dedup	wall_s=15.773	reps=3
TIMING	name=logfilter	rep=1	att=1	host=nodesv1	wall_s=18.149	cpu_s=68.240	cpu_method=server-stat	load1m=41.40	load5m=40.39	load15m=37.42	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-logfilter-r1a1-4063355	result=pass
TIMING	name=logfilter	rep=2	att=1	host=nodesv1	wall_s=14.693	cpu_s=54.920	cpu_method=server-stat	load1m=42.40	load5m=41.40	load15m=38.08	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-logfilter-r2a1-4063355	result=pass
TIMING	name=logfilter	rep=3	att=1	host=nodesv1	wall_s=14.870	cpu_s=57.650	cpu_method=server-stat	load1m=36.64	load5m=39.93	load15m=37.82	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-logfilter-r3a1-4063355	result=pass
MEDIAN	name=logfilter	wall_s=14.870	reps=3
TIMING	name=wordcount	rep=1	att=1	host=nodesv1	wall_s=19.682	cpu_s=61.540	cpu_method=server-stat	load1m=59.21	load5m=44.84	load15m=39.68	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-wordcount-r1a1-4063355	result=pass
TIMING	name=wordcount	rep=2	att=1	host=nodesv1	wall_s=29.715	cpu_s=58.580	cpu_method=server-stat	load1m=66.04	load5m=51.66	load15m=42.69	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-wordcount-r2a1-4063355	result=pass
TIMING	name=wordcount	rep=3	att=1	host=nodesv1	wall_s=21.431	cpu_s=55.860	cpu_method=server-stat	load1m=57.75	load5m=54.39	load15m=44.79	retry=0	cache=fresh-root+diskcache	edit=edit-patch+string-nonce	prove_actions=3	prove_executed=3	prove_cache_hit=0	nonce=~~spk11-wordcount-r3a1-4063355	result=pass
MEDIAN	name=wordcount	wall_s=21.431	reps=3
VERDICT	samples=5	timing_rows=15	median_wall_s=14.870	bar_s=180	load1m_max=66.04	cpu_method=server-stat
GATE PASS
```

No `INVALID` or `RETRY` rows occurred in the recorded run: every
rep passed on attempt 1, so no rows were invalidated and no
socket-death retry was needed.

Per-sample medians (median of 3 valid reps): argsum 13.589 s,
csvsum 13.583 s, dedup 15.773 s, logfilter 14.870 s,
wordcount 21.431 s. Overall median (median of the 5 per-sample
medians): **14.870 s**. `load1m_max=66.04`.

## Verdict (AC1/AC2) — PASS

**VERDICT: PASS** — overall median wall time 14.870 s is under the
180 s bar, with all 15 rows valid (prove actions executed, 0 cache
hits) on a heavily loaded host (load1m 32–66), so 14.870 s is an
upper bound for a one-line proved rebuild with a warm cache.

**Consequence rule (AC2):** if the median were at or over 180 s,
this gate file would name the consequence — a lower `maxRounds`
and a lower task-size cap — as an input for the freeze, and those
caps would be lowered in `bench/manifest.json` (`maxRounds`,
`maxTaskLines`) before freeze. The fields exist and are enforced
by the harness regardless of the verdict (see below); because the
verdict is PASS, no lowering is triggered.

## Caps in `bench/manifest.json` (AC2)

`bench/manifest.json` carries `maxRounds=10` and
`maxTaskLines=300` — the PASS-verdict values (no lowering, per the
consequence rule above). Both are required positive-integer fields
in `BenchManifestSchema` (`packages/bench/src/index.ts`, pinned by
`packages/bench/test/pins.test.ts`): a manifest without either
field is rejected, so the harness cannot start without the caps.

## Reproduction

```
scripts/r38-gate.sh incremental
```

(long-running on r38: 15 warm builds + 15 timed proved rebuilds;
prints one `TIMING` row per rep, one `MEDIAN` per sample, and the
`VERDICT` line against the 180 s bar.)

