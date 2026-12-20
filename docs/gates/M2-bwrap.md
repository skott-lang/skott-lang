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
