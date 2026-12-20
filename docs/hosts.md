# Hosts

Measured on the hosts themselves (2026-12-20, SPK1 gate, E01-S04 AC5).
Role split is by kernel: r38 (5.15) can build/check but is below the run
floor; r141 (7.0) is the run host.

| Host | Role | Kernel (`uname -r`) | Data |
| --- | --- | --- | --- |
| r38 (`root@192.168.1.40`, `nodesv1`) | **build/check only** | `5.15.0-208-generic` | `/data/skott` |
| r141 (`root@192.168.1.141`) | **run host** | `7.0.0-29-generic` (floor 6.18, R02) | `/data/bulk` |

- r38 is below the 6.18 run floor, so compiler *runs* (program execution)
  stay on r141; r38 builds and checks the compiler and programs. See
  `docs/gates/M0-spk1.md`.
- r38 jobs run throttled so the shared host stays usable:
  `nice -n 15 taskset -c 0-23` (see `scripts/s1.sh`).
- Unprivileged `skott` account on both hosts (no sudo):
  - r38: `uid=1001(skott) gid=1001(skott)`, work dir `/data/skott-run`
    owned by `skott`; root-built compiler tree at
    `/data/skott/src/rattle` and Bazel output base `/data/skott/bazel-root`
    are world-readable (`o+rX`), not re-owned.
  - r141: `uid=1003(skott) gid=1003(skott)`, work dir `/data/skott-run`
    owned by `skott`; no compiler tree on this host yet.
- `bwrap` is executable by `skott` on both hosts
  (`ssh skott@<host> bwrap --ro-bind / / true` passes; details and sysctl
  state in `docs/gates/M0-spk1.md`).
