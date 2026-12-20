PASS

# M2 gate SPK-BWRAP — bwrap + Bazel probe (E03-S01)

Probe script: `scripts/probe-bwrap.sh` (runs on the host as the unprivileged
`skott` user, refuses root; prints one HOST row plus the rows below). Run on
r38 and r141 on 2026-12-20; logs on r38 at `/data/skott-run/probe-bwrap/`
(`build-default.log`), scratch on r141 at `/data/skott-run/probe-bwrap/`.

## Host rows (AC1)

| Host | Kernel | Unprivileged userns works | `apparmor_restrict_unprivileged_userns` | `bwrap --version` | Role |
| --- | --- | --- | --- | --- | --- |
| r38 (`skott@192.168.1.40`, `nodesv1`) | 5.15.0-208-generic | yes | absent (no such `/proc/sys` file; pre-AppArmor-4.0 kernel) | bubblewrap 0.6.1 | build |
| r141 (`skott@192.168.1.141`, `nutoan-Predator-PH717-72`) | 7.0.0-29-generic | yes | 0 | bubblewrap 0.9.0 | run |

Userns = `unshare --user --map-current-user true` and
`bwrap --ro-bind / / true` both exit 0 as `skott` on both hosts. No sysctl
or AppArmor setting was loosened.

## Extra probe rows (AC1)

Measured on both hosts; both values are the same on r38 and r141.

| Probe | Result |
| --- | --- |
| `setup` phase (network on) runs inside bwrap with `$HOME` hidden | yes |
| Private loopback accepts 127.0.0.1 bind and connect inside `--unshare-net` | yes |

- Setup row: a sentinel file planted in the real `$HOME` is invisible inside
  `bwrap --ro-bind / / --tmpfs "$HOME"` (no `--unshare-net`), and the
  network-namespace id inside equals the one outside (network on).
- Loopback row: inside `bwrap --unshare-net`, a Python probe brings `lo` up
  (SIOCSIFFLAGS ioctl; a fresh net namespace starts with `lo` down), binds
  127.0.0.1 on an ephemeral port, connects, and round-trips a payload.

## Bazel smoke build on r38 (AC1, AC2)

`bazel build //tests/programs/cat:cat` inside `bwrap --unshare-net`, under
`nice -n 15 taskset -c 0-23`, with the warm gate caches: Bazel
`--output_user_root=/data/skott-run/skott-gate/bazel-root` (hence the
`output_base`) bound read-write, the pinned compiler tree `/data/skott/src`
bound read-only, and the skott-owned gate work copy
(`/data/skott-run/skott-gate/work/src/rattle`) bound read-write for Bazel's
`bazel-*` symlinks. The pre-existing Bazel server was shut down before the
build and after it, so the server executing actions was born inside the
sandbox. Result (r38 `/data/skott-run/probe-bwrap/build-default.log`):

- Chosen flag: `default` — Bazel's own sandbox (linux-sandbox) enabled; the
  `--spawn_strategy=local` fallback was not needed and not run.
- Exit code: 0. Elapsed 17.403 s (warm: 49 action-cache hits, 5 linux-sandbox
  actions), `Target //tests/programs/cat:cat up-to-date`.

## Prebuilt cat on r141 (AC1)

No compiler is built on r141. The `cat` ELF built on r38
(`bazel-bin/tests/programs/cat/cat`, 79592 bytes,
sha256 `ba81ad48646e243bb6ae3655d46ead153eefb3381e969db2b43f7eed4635f84f`,
identical before and after the copy) was copied to
r141 `/data/skott-run/probe-bwrap/cat` and run inside `bwrap --unshare-net`
with stdin `bwrap-probe-ok\n`: exit 0, stdout exactly `bwrap-probe-ok`.

## Reproduce

```bash
scp scripts/probe-bwrap.sh skott@192.168.1.40:/data/skott-run/probe-bwrap.sh
ssh skott@192.168.1.40 'bash /data/skott-run/probe-bwrap.sh'   # r38: build role
scp scripts/probe-bwrap.sh skott@192.168.1.141:/data/skott-run/probe-bwrap.sh
ssh skott@192.168.1.141 'bash /data/skott-run/probe-bwrap.sh'  # r141: run role
```

AC3 (FALLBACK path) does not apply: both hosts pass, so no AMEND is raised
and check/build are not refused on this account.

## E03-S03 — sandboxed runner + two-phase setup (2026-12-20)

Implementation swapped behind `runSandboxed(spec)` (callers unchanged):
normal path is bwrap argv from `buildSandboxArgv` in
`packages/policy-sandbox/src/index.ts`; `runUnsandboxed` remains only as
the probe-fallback branch (`allow-unsafe`, every E02-S07 AC5 rule kept).
Feature detection is `bwrap --help` per host; both r38 (0.6.1) and r141
(0.9.0) support every required flag incl. `--unshare-user`, `--clearenv`,
`--cap-drop`, `--die-with-parent`, `--new-session` (probe `ok` requires
them; `--unshare-user` is emitted when present in help).

Recorded runs (as `skott`, never root; no sysctl touched):

- Native probes (`SKOTT_REQUIRE_SANDBOX=1`, fixtures in
  `packages/policy-sandbox/test/fixtures/`): r38 47/47 pass, r141 47/47
  pass, 0 skipped. Covers AC3 (non-loopback connect denied, `/etc` +
  `$HOME` writes denied, sentinel hidden, planted env + `SSH_AUTH_SOCK`
  absent, PID-ns isolated, die-with-parent) and AC7 loopback harness
  (server + curl + python client in ONE sandbox invocation;
  `LOOPBACK_HARNESS_OK`, `OUTBOUND_DENIED`). Negative control: the
  die-with-parent fixture without `--die-with-parent` fails
  (`CHILD_SURVIVED_PARENT`, exit 1) on r141. On macOS the same tests
  skip with reason `native bwrap probes are Linux-only`.
- Real `.rt` cat smoke (AC3): built cat ELF sha256
  `ba81ad48646e243bb6ae3655d46ead153eefb3381e969db2b43f7eed4635f84f`
  (same as E03-S01) inside the sandbox echoed `bwrap-cat-smoke` on r38
  and r141 (test `SKOTT_CAT_BIN` set on both).
- Real proved check (AC2): `checkSources` on the gate copy of
  `tests/programs/cat` (crate `cat`, aux `specs/`+`proofs/`) through the
  real sandbox on r38: unproved `ok`, proved `ok` (`COL true 0` twice).
  Bazel ran inside bwrap (its own linux-sandbox active: `1 linux-sandbox`
  action). AC6 `ps` during the run: `bwrap/bazel/java ni=15 psr=4..21`
  (nice 15, CPUs inside `0-23`; configurable `[remote].cpuset`,
  remote wrapper `wrapRemoteLimits` defaults `nice -n 15 taskset -c 0-23`).
- Doctor (AC4/AC5) on r38: exit 0, all 13 checks ok incl. userns,
  AppArmor `absent`, bwrap 0.6.1 no missing flags, kernel
  5.15.0-208, Bazel-in-bwrap smoke ok; line `unsandboxed mode available: no`.
  On r141: sandbox rows ok (userns yes, AppArmor `0`, bwrap 0.9.0,
  kernel 7.0.0-29) but bazel/rustup absent on the run host → exit 3 and
  `unsandboxed mode available: yes` (honest: no Bazel smoke possible).
- Setup (AC1) on r38 via `ssh -tt` pty (`skott setup --yes`, TTY typed
  `yes`): pin hash of the live `/data/skott/src` tree no longer matches
  (tree drifted with `bazel-*` symlinks: computed `55565f6d…` vs pin
  `1fb28353…`) and setup REFUSED exit 2 — fail-closed evidence. Re-run
  against a clean `git archive HEAD` of the pinned rev
  `3237c1496bb7566637d2bacf51c67d8c984d4e56` (hash verified) with
  `SKOTT_SEED_BINARY=/data/skott/src/rattle/build/rattle`: exit 0,
  `compiler ready: ~/.cache/skott/compilers/1fb28353…/`, seeded binary
  sha256 `f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0`
  identical to source. Audit (`.skott/audit.log` mode 600):
  `{"command":"setup","tier":"ask-first","decision":"allow","userConfirmed":true,"host":"nodesv1"}`.
  The seed copy ran INSIDE bwrap (network namespace shared, `$HOME`
  tmpfs-hidden, sole RW bind = cache dir; `SKOTT_COMPILER_TREE` +
  `SKOTT_SEED_BINARY` env on r38).

Findings baked into the implementation:

- GNU `timeout` rejects a `--` separator before COMMAND (r38 verified:
  `timeout … -- /bin/true` → exit 127); the builder emits none.
- Bazelisk cannot resolve versions inside `--unshare-net` (hangs /
  HOME-cache mkdir fails): doctor smoke falls back to a real Bazel
  binary from the bazelisk download cache, and r38 check runs pass
  `SKOTT_BAZEL` = that real binary + `bazeliskHome` RO bind (the cache
  lives under `$HOME`, which the sandbox hides) — version 9.3.1.
- `--clearenv --cap-drop ALL` prevents raising `lo` (no CAP_NET_ADMIN);
  loopback delivery to a bound 127.0.0.1 socket still works on r38/r141
  (AC7 harness records `LO_UP_UNAVAILABLE` and proceeds; OUTBOUND still
  denied). No policy relaxation was added for this.
- bwrap 0.6.1 `--info-fd` child-pid is the monitor fork, not the
  command; the die-with-parent fixture tracks descendants instead.
