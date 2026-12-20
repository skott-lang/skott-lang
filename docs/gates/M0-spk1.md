# M0 gate SPK1 — compiler bootstrap (E01-S04)

**Verdict: PASS** on r38 (build/check host), 2026-12-20.

| Field | Value |
| --- | --- |
| Host | r38 (`root@192.168.1.40`, `nodesv1`), kernel `5.15.0-208-generic` |
| Compiler rev (pin) | `3237c1496bb7566637d2bacf51c67d8c984d4e56` |
| Bazelisk version | `v1.31.0` (`bazel version` → `Bazelisk version: v1.31.0`; pinned in `scripts/s1.sh`) |
| Bazel version | `bazel 9.3.1` (from `rattle/.bazelversion` in the checkout, run inside the repo) |
| Binary | `/data/skott/src/rattle/build/rattle` (rwxr-xr-x root:root; `test -x` → `BIN_OK`) |
| Logs | r38 `/data/skott/s1.log` (passing run), `/data/skott/s1-try1.log` (first attempt, FAIL), `/data/skott/hello.err`; spike script local copy `.internal/brainstorm/spikes/S1-build/s1.sh`, committed copy `scripts/s1.sh` |

S1 already passed on the default-branch HEAD of the clone; per AC1 that HEAD
rev is recorded above as the pin and the compiler was **not** rebuilt for this
gate. Only the `//tests/programs/cat` prove+run step was re-run (§ Re-run).

## Wall time and peak RSS per phase

Wall times are computed from the `BEGIN`/`END` timestamps in the logs
(the script's own `mark` lines). **Peak RSS was not recorded by `s1.sh`**
(no `/usr/bin/time` on r38, no RSS lines in either log — verified by grep);
the RSS column therefore says so rather than inventing numbers.

### Attempt 1 — `/data/skott/s1-try1.log` (2026-12-20T10:20:35Z, FAIL, rc=127 at bootstrap)

| Phase | Wall | Peak RSS |
| --- | --- | --- |
| rustup | 3 s (10:20:35→10:20:38) | not recorded |
| bazelisk | 2 s (10:20:38→10:20:40) | not recorded |
| clone | 22 s (10:20:40→10:21:02) | not recorded |
| musl-target | 27 s (10:21:02→10:21:29) | not recorded |
| bootstrap | instant FAIL rc=127 (10:21:30) | not recorded |

### Passing run — `/data/skott/s1.log` (2026-12-20T11:08:13Z, `S1 DONE PASS`)

| Phase | Wall | Peak RSS |
| --- | --- | --- |
| musl-target | 0 s (11:08:13, already installed) | not recorded |
| bootstrap (`nice -n 15 taskset -c 0-23 ./bootstrap.sh`) | 4 h 12 m 01 s = 15121 s (11:08:13→15:20:14) | not recorded |
| hello: prove+run `//tests/programs/cat` | 325 s (15:20:14→15:25:39); Bazel elapsed 316.468 s, critical path 254.25 s, 59 processes (54 linux-sandbox theorem checks) | not recorded |

There is a ~47 min gap between attempt 1 and the passing run (10:21→11:08);
the cause is not recorded in either log.

### Re-run for this gate (2026-12-20, r38, as root)

Only `//tests/programs/cat` was re-run (no bootstrap), as root under
`nice -n 15 taskset -c 0-23`, stdin `hello`, output captured to
r38 `/data/skott/s04-cat.out` / `s04-cat.err`:

- Result: rc=0, stdout exactly `hello`; Bazel: elapsed 14.846 s,
  critical path 7.22 s, "59 processes: 58 action cache hit" — i.e. the
  cache-hit path, not a fresh proof (the fresh proof is the 325 s hello
  phase above).
- Wall (python `time.time()` around the child): 15.013 s.
- Peak RSS: `/usr/bin/time` does not exist on r38, so a python wrapper
  read `resource.getrusage(RUSAGE_CHILDREN)`: maxrss = 12484 KiB for the
  waited child (the Bazelisk client only; the long-lived Bazel server
  daemon is not a waited child and is excluded). Sampled after the run,
  the pre-existing Bazel server daemon for `--output_user_root=/data/skott/bazel-root`
  showed RSS 1025700 KiB — a point sample, **not** a peak.

## AC2 — pin fixture and deterministic tree archive

`skott.toml` `[compiler]` holds repo, rev (40 hex, equal to the rev above),
and sha256 of this deterministic archive pipeline (run on r38 in
`/data/skott/src`, which is the checkout root; `git rev-parse HEAD` =
`3237c1496bb7566637d2bacf51c67d8c984d4e56`):

```bash
git archive HEAD | tar -xf - -C /tmp/treeN
tar --sort=name --mtime="1970-01-01 00:00:00 UTC" --owner=0 --group=0 --numeric-owner -cf - -C /tmp/treeN . | gzip -n
```

Two independent builds (fresh extraction dirs) produced identical archives
(`cmp` clean, 133998104 bytes each; listing shows `0/0` owner, epoch mtime):

| Build | sha256 |
| --- | --- |
| 1 | `d6b5f14971c77282537661b74d0e676ac5c160f83abc664d25ba955c5d9bb1b4` |
| 2 | `d6b5f14971c77282537661b74d0e676ac5c160f83abc664d25ba955c5d9bb1b4` |

This hash method is provisional: E02-S07 replaces it with a canonical
manifest hash and re-pins the fixture (noted in `skott.toml`).

## AC3 — load-shedding fallback

Not applicable: r38 passed, so no r141 rerun and no blueprint AMEND.

## AC4 — unprivileged `skott` account

Created by MAIN before this story; finished here as root (nothing re-owned
away from root, no sysctls loosened, no trees deleted):

- `/data/skott-run` created on both hosts, owned `skott:skott`, mode 755.
- r38: `chmod o+rX` on `/data/skott`, `/data/skott/src`, the compiler tree
  `/data/skott/src/rattle`, Bazel output base `/data/skott/bazel-root`, and
  the bazelisk binary (recursive `o+rX` on the tree and output base) —
  read-only access for `skott`; the tree stays root-owned.
- r141: no compiler tree or `/data/skott` exists on this host yet (run host;
  `/data/bulk` is its data disk), so there is nothing to make readable there.

Verbatim from `ssh skott@192.168.1.40 'id; test -r /data/skott/src/rattle/build/rattle && echo OK'`:

```
uid=1001(skott) gid=1001(skott) groups=1001(skott)
OK
```

Verbatim `ssh skott@192.168.1.141 id`:

```
uid=1003(skott) gid=1003(skott) groups=1003(skott)
```

Also verified as `skott` on both hosts: `/data/skott-run` writable
(probe file created and removed) and `bwrap --ro-bind / / true` exits 0
(r38 bubblewrap 0.6.1; r141 bubblewrap 0.9.0).

Namespace sysctls (recorded only, **not** loosened):

- r38 (kernel 5.15): `kernel.unprivileged_userns_clone = 1`;
  `/proc/sys/kernel/apparmor_restrict_unprivileged_userns` does not exist
  (pre-AppArmor-4.0 kernel). Unprivileged user namespaces are enabled, and
  `bwrap` works for `skott` — no kernel-level block observed.
- r141 (kernel 7.0): `kernel.unprivileged_userns_clone = 1`,
  `/proc/sys/kernel/apparmor_restrict_unprivileged_userns = 0`. `bwrap`
  works for `skott`.

## AC5 — run-host documentation

`docs/hosts.md`: r38 = build/check only (kernel 5.15.0-208), r141 = run
host (kernel 7.0.0-29, floor 6.18, R02).
