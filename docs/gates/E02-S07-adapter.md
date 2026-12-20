# E02-S07 gate — compiler adapter, pin and `skott doctor` preflight

Compiler pin: rev `3237c1496bb7566637d2bacf51c67d8c984d4e56`
(`skott.toml [compiler]`). Hosts: Mac (Apple M1 Max, dev) and r38
(`skott@192.168.1.40`, uid 1001, `nodesv1`) as the unprivileged `skott`
user — never root. Date: 2026-12-21.

## AC1 — canonical manifest pin hash, re-pinned

Method (`packages/compiler-adapter/src/manifest.ts`): SHA-256 of the
canonical manifest over the checked-out tree — one
`<mode> <sha256-of-file-bytes> <path>\n` line per file, modes normalised
to `100644`/`100755`, paths sorted in byte order, symlinks recorded as
their target (target file bytes/mode; dangling/dir links as the target
string at `100644`), `.git` excluded, no tar/gzip. This supersedes the
E01-S04 tarball hash; `skott.toml` is re-pinned:

| Host | Tree source | Files | sha256 |
| --- | --- | --- | --- |
| Mac | GitHub archive tarball of the rev, extracted (transport only, unhashed) | 59,151 | `1fb28353a08fe399666b416240cea931f5c5ded699238903ab9fae31c066abea` |
| r38 (as `skott`) | `git -c safe.directory=/data/skott/src -C /data/skott/src archive HEAD` from the read-only pinned tree at `/data/skott/src`, extracted under `/data/skott-run/e02s07/tree` | 59,151 | `1fb28353a08fe399666b416240cea931f5c5ded699238903ab9fae31c066abea` |
| Hosted CI runner | **pending** — waits for the GitHub org / E01-S03 | — | pending |

The two computed hashes are equal (identical manifest text, not just
identical digests by construction claim: both manifests hash to the
same value above). `skott.toml [compiler].sha256` now holds
`1fb28353…`. Mismatch refuses with exit 2 before any build; a
branch-name rev is rejected by `CompilerPinSchema` (40-hex only).
Unit tests: `packages/compiler-adapter/test/pin-ensure.test.ts`
(match, mismatch, branch name) and
`packages/protocol/test/pin-audit.test.ts`.

## AC2 — `skott doctor`

Mac (`node packages/cli/dist/index.js doctor`, exit **3**):

```
ok    RAM: 32.0 GiB (need >= 32 GiB)
fail  AVX2: AVX2 not present — hint: the compiler needs an x86-64 CPU with AVX2; use r38 or another AVX2 host
ok    free disk: 110.7 GiB free at ~ (need >= 32 GiB)
ok    bash/coreutils: bash at /opt/homebrew/bin/bash; coreutils present
fail  bazelisk: bazelisk/bazel not on PATH — hint: install bazelisk (https://github.com/bazelbuild/bazelisk/releases)
ok    rustup: ~/.cargo/bin/rustup
fail  systemd-run: systemd-run not present (resource limits fall back to timeout/ulimit) — hint: install systemd (provides systemd-run) on systemd hosts — doctor requires it, so its absence fails this preflight (exit 3) even though limits fall back to timeout/ulimit [wording corrected round 2; the check still fails when absent]
fail  prlimit: prlimit not present — hint: install util-linux (provides prlimit) for per-run resource limits
doctor: failures above (exit 3) — fix hints shown
```

r38 as `skott` (exit **0**), with the toolchain on PATH as the gates use
it (`PATH=/data/skott/toolchain/bin:/data/skott/toolchain/cargo/bin:$PATH`):

```
ok    RAM: 125.5 GiB (need >= 32 GiB)
ok    AVX2: AVX2 present
ok    free disk: 76.4 GiB free at ~skott (need >= 32 GiB)
ok    bash/coreutils: bash at /usr/bin/bash; coreutils present
ok    bazelisk: /data/skott/toolchain/bin/bazel
ok    rustup: /data/skott/toolchain/cargo/bin/rustup
ok    systemd-run: /usr/bin/systemd-run
ok    prlimit: /usr/bin/prlimit
doctor: all checks ok
```

## AC3 — first-build confirmation and per-rev cache

`ensureCompiler` prints `first build: 4-6 h, 32 GiB` and exits 3 unless
`--yes`. Resumed builds reuse `~/.cache/skott/compilers/<sha256>/`
(marker.json keyed by rev+sha256). Round 2: the marker is written
only after the compiler binary is verified to exist in the cache
(seed copy or build seam), and every cache hit re-verifies the
marker schema plus binary existence — a marker without its binary
is a miss (exit 3 without `--yes`), never a ready compiler. Demonstrated on r38 as `skott`
(home under `/data/skott-run/e02s07/home`, clean tree as above):

```
LOG first build: 4-6 h, 32 GiB
FIRST_NO_YES exit=3 ...
SEEDED cacheHit=false binary=.../.cache/skott/compilers/1fb28353…/rattle
LOG cache hit: .../.cache/skott/compilers/1fb28353…
SECOND cacheHit=true
MISMATCH exit=2
```

Seeding without a 4–6 h rebuild: the pin hash gate runs on the **clean**
checked-out tree (`treeDir`, hash above); the already-built binary is
then borrowed read-only from the existing built tree
(`seedBinaryFrom: /data/skott/src/rattle/build/rattle`, root-owned,
copied — never written) into the cache. The built tree itself is never
hash-gated (it contains build outputs a clean checkout cannot have).

## AC4 — CompilerAdapter

`rattle-anthropic` is registered (`packages/compiler-adapter/src/adapter.ts`);
`supports(rev)` is true only for full 40-hex revs with the pinned
`3237c149` prefix. `parseDiagnostics` reuses the E01-S06 per-rev parser.
Unit test: `packages/compiler-adapter/test/adapter-doctor.test.ts`.

## AC5 — INTERIM-UNSAFE

Implemented in `packages/policy-sandbox/src/index.ts` (`runSandboxed`,
only branch `runUnsandboxed` at M1), `packages/cli/src/argv.ts` (flag
spelling, `actor: "cli"` defaulted only there) and
`packages/cli/src/core.ts` (actor explicit in core services).
`scripts/check-deps.ts` is extended: the spawn module is importable
only in `policy-sandbox` and `packages/cli/src/remote.ts` (the cli
ssh/rsync wrapper); `scripts/check-deps.test.ts` carries the
failing-fixture test (a tree adding such an import in cli/index.ts
makes check-deps exit non-zero). Census scope, stated honestly:
`rg -l child_process packages/` (excl. `dist/`) lists exactly
`packages/policy-sandbox/src/index.ts` and
`packages/cli/src/remote.ts` — src **and** test trees (the corpus
checker probe in `compiler-adapter/test` runs through
policy-sandbox's `captureReadonly`, not a direct import). The
check-deps lint itself scans only the `src` trees (its documented
scope) and, since round 2, fails closed on **non-literal** dynamic
imports, which it previously could not see.
`CONTRIBUTING.md` states AI agents must not pass the flag.

Refusal table unit tests (`packages/policy-sandbox/test/interim-unsafe.test.ts`,
spawn observable via a marker file): no flag → 3 naming the flag;
piped stdin / no `/dev/tty` → 4; actor `mcp`/`jeeves`/`bench` → 4;
euid 0 → 4; typed `no` → 4; TTY + typed `yes` → runs, banner on stderr,
confirmed once per process, `allow-unsafe` audit line (0600) present;
read-only audit target → 3, nothing spawns; flag on
`run`/`translate`/`bake`/`bench`/`setup`/`remote-run`, remote, or
outside writes → 4. The env-var spelling unlocks nothing (tested).

Live TTY path also proven in the AC6 run below: under `ssh -tt` as
`skott`, the banner printed, the typed `yes` was read from `/dev/tty`,
and 12 `allow-unsafe` records (2 runs × 6 spawns) were appended to
`.skott/audit.log` (mode `-rw-------`) **before** their spawns.

## AC6 — `.rs`/`.rt` through the generated crate wrapper (adapter API)

`skott check` (user-facing) is E02-S08; proven through the adapter API
via `scripts/e02s07-ac6.mjs` on r38 as `skott` (skott-owned tree copy
`/data/skott-run/skott-gate/work/src/rattle`, warm Bazel cache,
`nice -n 15 taskset -c 0-23`, one `ssh -tt` process):

```
source | kind | unproved | proved | verdict
main.rt | rt | ok | ok | accepted
guarded_mutable/main.rs | rs | ok | ok | accepted
rejected.rt | rt | ok | fail | rejected
AC6 PROOF PASS
```

- `.rt`: `corpus/contracts/c03_bool_true/main.rt` (+ its `proofs/` aux
  files copied into the generated crate), accepted only with proved ok.
- `.rs`: pinned-tree `tests/language/patterns/guarded_mutable/main.rs`
  through the same generated wrapper (`root`/`srcs` = `src/main.rs`,
  proved `rattle_binary` + `proved = False` twin), accepted.
- Rejected: c03 mutated (`ensures { result ≡ true }` → `≡ false`) —
  unproved ok, proved fail, reported **rejected** with both columns.

Observation (not fixed here): the rejected programme's diagnostics
classify as `RATTLE-UNCLASSIFIED` ("has goals that its tactic doesn't
prove" is a proof-obligation shape the E01-S06 classifier does not yet
match). Verdicts and columns are correct regardless.

## AC7 — provisional AuditRecord

`AuditRecordSchema` + `AUDIT_RECORD_PROVISIONAL` in
`packages/protocol/src/index.ts`; writer `appendAuditRecord` in
`policy-sandbox` (appended before spawn, `.skott/audit.log` 0600).
AC5(e) fields (`actor`, `command`, `argvHash`, `tier`, `decision`,
`userConfirmed`, `host`, plus `schemaVersion`, `ts`, optional `jobId`)
must not be renamed by E03; the schema stays PROVISIONAL until the
E03-S08 freeze. Parse test: `packages/protocol/test/pin-audit.test.ts`.

## Round 2 (cap fix wave, 2026-12-21)

Closed cap findings: (1) ensureCompiler fail-open marker — marker
only after a verified binary exists, hits re-verify (pin-ensure
regression tests). (2) `--remote` parse-and-ignore — CLI dispatch
refuses audited (exit 4 with the flag) before prompt/spawn and
threads `remote` into the adapter spec so the sandbox gate enforces
it too. (3) CLI dispatch refusals (setup flag/no-yes/no-TTY/declined,
default command) all audited with AC5 exit codes. (4) `coreSetup`
takes `actor`+gate seams and verifies TTY/`/dev/tty` itself;
`ttyConfirmed` boolean deleted. (5) `readSources` rejects sources
resolving outside the project root (exit 2). (6) `checkSources`/
`buildSource` authorize before generating the crate into the
compiler tree (custom test runner seam excepted, disclosed).
(7) child_process census restated to its true scope above and made
literally true for `packages/`; check-deps now fails non-literal
dynamic imports. (8) systemd-run hint reworded (absence fails).
Round 3: the round-2 `alreadyAuthorized` boolean skip is replaced by
an unforgeable, spec-bound, single-use token minted only by
`authorize()` (module-private symbol on the returned record);
forged/absent/reused/mismatched tokens fall through to the full
authorize path. A src-tree class-guard test bans caller-asserted
confirmation booleans (`alreadyAuthorized`/`ttyConfirmed`/…) repo-wide.

## Verification commands

```
pnpm install --frozen-lockfile && pnpm build && pnpm check:deps && pnpm -r --filter './packages/*' test
printf 'yes\n' | ssh -tt skott@192.168.1.40 'node /data/skott-run/e02s07/ac6.mjs'   # AC6, on r38
```
