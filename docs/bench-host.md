# Benchmark host (E05-S03, AC2/2a/2b)

## Decision

**Split host: build on r38, run on r141.**

- Decided by: the user (`nutoanan`), via MAIN's ask card
- Decision date: **2026-12-21**
- Recorded by: E05-S03 (this file). E05-S01 and later stories are blocked
  until this file exists; `scripts/r38-gate.sh` exits non-zero (3) while
  it is absent (AC2a).

Only r141 meets the run kernel floor (6.18, R02); r38 is the established
compiler build host. A third candidate (`.14`) was measured and rejected:
it runs production services, and its kernel 5.4 / glibc 2.31 are below
the floors.

## Host rows

| Role | Host | CPU model | Kernel | Cores | `uptime` load sampled at story start (2026-12-21) |
| --- | --- | --- | --- | --- | --- |
| build | r38 — `skott@192.168.1.40` (`nodesv1`) | Intel(R) Xeon(R) Silver 4214R CPU @ 2.40GHz | 5.15.0-208-generic | 48 | 15:36Z `load average: 16.55, 17.71, 18.41` (shared build host, busy) |
| run | r141 — `skott@192.168.1.141` (`nutoan-Predator-PH717-72`) | Intel(R) Core(TM) i9-10980HK CPU @ 2.40GHz | 7.0.0-29-generic | 16 | 15:36Z `load average: 3.21, 6.16, 12.53`; 15:39Z `7.39, 7.17, 11.96` (elevated: E04 QLoRA probe running on the GPU) |

Samples taken as user `skott` over ssh at the start of E05-S03. Neither
host was idle at sampling time (r38 is shared; r141 was running the E04
QLoRA probe), which is exactly why the load fallback below exists.

## Quiet-host threshold and CPU-seconds fallback (AC3)

Recorded threshold: **1-minute load average 4.0** on the run host
(`hostLoadThresholdLoad1m` in `bench/manifest.json`).

- Every `BenchResult` carries `hostLoad` (a required schema field):
  a wall-basis claim without the measured load at start does not parse.
- At or below 4.0, wall time is the comparable number
  (`timingBasis: "wall"` in `BenchResult`).
- Above 4.0, the result carries `hostLoad` above the threshold and reports CPU-seconds
  beside wall time (`timingBasis: "cpu-seconds"`); wall numbers from
  such runs are not directly comparable with quiet-host wall numbers.
  The published report states its `timingComparability`
  (`wall` / `cpu-seconds` / `mixed`) so readers know which numbers are
  comparable.

## E04 GPU training window and E05 benchmark timing on r141 (AC2b)

The two date ranges (read them here; no other file is needed):

- **E04 GPU training window: NOT SCHEDULED — no dates booked as of
  2026-12-21.** The E04 3-day training box (E04 PRD AC3b) has no
  booked start or end date yet. The only E04 GPU activity observed
  on r141 is the QLoRA probe running on **2026-12-21** (per MAIN's
  brief at decision time; the sampled load in the host row above
  reflects it). When E04 books its 3 days, the literal start and
  end dates must be written into this section before any E05
  timing run is booked.
- **E05 benchmark timing window: NOT SCHEDULED — no dates booked
  as of 2026-12-21.** No benchmark timing run may be booked until
  the E04 training dates above are recorded, and booked timing
  runs must lie entirely outside the E04 window.

**Non-overlap rule:** E05 benchmark *timing* runs on r141 do not run
while E04 GPU training is active, and do not start when the 1-minute
load is above the 4.0 threshold above. Non-timing E05 work that does
not depend on wall/CPU comparability is unaffected. Verifying
non-overlap therefore reads: (1) the E04 range above (currently the
empty, unscheduled range, with the 2026-12-21 probe as the only
observed E04 GPU date), and (2) the E05 timing range above
(currently empty/unscheduled) — two empty ranges cannot overlap,
and booking either window requires writing its literal dates here
first.

## Verus pins on the run host (AC1/AC6)

Installed 2026-12-21 on r141 as user `skott` (never root) by
`scripts/install-verus-r141.sh`:

- Verus `0.2026.12.20.7c69201` (official
  `verus-0.2026.12.20.7c69201-x86-linux.zip` from
  github.com/verus-lang/verus/releases) under
  `/data/skott-run/verus/0.2026.12.20.7c69201/verus-x86-linux/`
- Rust toolchain `1.100.1-x86_64-unknown-linux-gnu` (the version the
  pinned release requires, per its `version.json` /
  `rust-toolchain.toml`; components rustc-dev, rustfmt, llvm-tools) in
  the separate roots `RUSTUP_HOME=/data/skott-run/verus-rustup/rustup`,
  `CARGO_HOME=/data/skott-run/verus-rustup/cargo` (rustup-init ran with
  `--no-modify-path`; the skott shell profile is untouched)
- z3 bundled with the release: `4.16.0`

All sha256 checksums (release zip, verus binary, rustc binary,
`rustc -vV` output, z3) are recorded in `bench/manifest.json`;
`preflightToolchainPins` in `packages/bench` refuses to start a run on
any mismatch. Smoke on r141: a tiny two-function Verus example verified
`2 verified, 0 errors` with this install.

### One toolchain root per arm (env listing inside bwrap on r141)

Verus arm sandbox env (`bwrap --clearenv`):

```
CARGO_HOME=/data/skott-run/verus-rustup/cargo
PATH=/data/skott-run/verus-rustup/cargo/bin:/usr/bin:/bin
RUSTUP_HOME=/data/skott-run/verus-rustup/rustup
RUSTUP_TOOLCHAIN=1.100.1-x86_64-unknown-linux-gnu
VERUS_BIN=/data/skott-run/verus/0.2026.12.20.7c69201/verus-x86-linux/verus
```

Rattle arms sandbox env (build-host roots; r38's nightly-2026-08-15):

```
CARGO_HOME=/data/skott/toolchain/cargo
PATH=/data/skott/toolchain/cargo/bin:/usr/bin:/bin
RUSTUP_HOME=/data/skott/toolchain/rustup
RUSTUP_TOOLCHAIN=nightly-2026-08-15-x86_64-unknown-linux-gnu
```

Neither listing contains the other's root; `armToolchainEnv` in
`packages/bench` refuses overlapping roots.
