Path A — native std-net

# M7 gate — std-net spike (SPK-STDNET, E09-S01)

Line 1 states **Path A (native std-net)**, chosen because probes 1–6 are all
yes (AC2). Probe 7 is also yes, recorded whatever the path: Path B (C-boundary
shim) is viable as a fallback, so the AC2 "Path B blocked: proved shim build
not shown" case does not arise and no M7 slip note is needed in
`docs/gates/M7.md` (which does not exist yet).

The pinned std really has TCP: `std::net::{TcpListener, TcpStream}` backed by
Linux syscalls (`library/std/src/net.rt` exports them; `net/tcp.rs`-equivalent
`library/std/src/net/tcp.rt` implements `bind`/`accept`/`connect` plus
`Read`/`Write`). One API nuance matters for probe 2: there is **no separate
public `listen()` call** — `TcpListener::bind` does socket creation, bind and
`listen(BACKLOG)` internally (`tcp.rt` `bind_to`). Probe 2 therefore observes
listening indirectly (below).

Probes are my own small programs in `docs/gates/m7-stdnet-probes/`
(`p1_bind` … `p8_nonloopback`), built on r38 (pinned rev
`3237c1496bb7566637d2bacf51c67d8c984d4e56`, `skott.toml [compiler]`) and run
on r141 inside the sandbox. Builds used the `stdnet` block of
`scripts/r38-gate.sh` (E09-S01's own block), which reuses the r38-gate
`contracts` mechanics: a default (proved) `rattle_binary` target plus a
`<name>_unproved` (`proved = False`) twin where applicable, built with
`nice -n 15 taskset -c 0-23` as `skott`, never root. **Mechanics note (AC1):**
user-facing `skott check --mode proved` did not yet pass `proofs/` aux
at the time of this run (E02-S08 has since landed at d87058f; see
`docs/gates/M5-json-core.md` for the literal-check pattern — re-running
probes 6–7 through it is E09 work, not done here), so probes 6–7 use those bazel-target mechanics, not `skott check`;
say which = r38-gate `contracts` mechanics (`scripts/r38-gate.sh`, `contracts`
set pattern). The proved binaries were copied from `bazel-bin` and run.

## The 7 probes (AC1)

Build command (r38, from this repo): `bash scripts/r38-gate.sh stdnet` → exit
**0**. Run command (r141, inside the sandbox, see AC4 below):
`bash /data/skott-run/stdnet/run-sandbox.sh /data/skott-run/stdnet`.

| # | Probe | Build (proved target) | Run on r141 in sandbox | Output |
| --- | --- | --- | --- | --- |
| 1 | bind | yes — bazel exit 0 (`proved=pass`) | yes — exit 0 | `BIND_OK 127.0.0.1:45823` |
| 2 | listen | yes — bazel exit 0 (`proved=pass`) | yes — exit 0 | `LISTEN_OK connect-before-accept succeeded to 127.0.0.1:44137` |
| 3 | accept | yes — bazel exit 0 (`proved=pass`) | yes — exit 0 | `ACCEPT_OK peer=127.0.0.1:52048` |
| 4 | read/write | yes — bazel exit 0 (`proved=pass`) | yes — exit 0 | `SERVER_READ ping` / `CLIENT_READ pong` / `RW_OK` |
| 5 | outgoing connect | yes — bazel exit 0 (`proved=pass`) | yes — exit 0 | `CONNECT_OK local=127.0.0.1:41992 peer=127.0.0.1:45779` |
| 6 | proved-mode build of bind/accept/respond from `#[unconfined]` functions | yes — bazel exit 0 (`proved=pass`, `unproved=pass`) | yes — exit 0 | `PROVED_UNCONFINED_OK hey yo!` |
| 7 | proved-mode build importing one axiom-declared C function, axiom in verdict | yes — bazel exit 0 (`proved=pass`) | yes — exit 42 (the program's `main` returns 42 by design) | see verdict below |

Probe 2 note: `TcpListener::bind` performs the listen internally (above), so
the observable for "listen" is a client `connect` completing against the
backlog **before** any `accept()` — which is what `p2_listen` does. There is
no separate listen call to probe.

Probe 6 note: `p6_proved_unconfined` puts bind/accept/read/write behind
`#[partial] #[unconfined]` functions. The proved build exits 0 with no axioms
and no `proofs/`. (An earlier draft also marked them `#[never_panics]`; that
fails — `println!`/`Result::report` may panic — so the shipped probe omits
`never_panics`, which AC1 does not ask for.)

Probe 7 verdict (`p7_axiom_c.verdict.axioms`, dumped by the harness):

```text
this verdict is conditional: the program's MIR keeps `main`'s contract if these axioms hold

axiom p7_axiom_c::probe_inc, of the symbol `probe_inc`
    // Its type is `fn(u32) -> u32`.
    // A clause can assume more than it reads. See "With foreign code" in docs/THREAT_MODEL.md.
    #[total]
    #[link_name = "probe_inc"]
    safe fn probe_inc(x: u32) -> u32
        requires { x < 4294967295 }
        ensures { result ≡ x + 1 };

Each also says that what it gives is valid at its type, and that it doesn't exit unless it is unconfined.
No theorem covers the executable. It also trusts the backend, the link, libc and all other code in the image.
```

The C shim (`p7_axiom_c/probe_inc.c`, authored here) is a pure stateless
`uint32_t probe_inc(uint32_t x) { return x + 1u; }`, also compiled standalone
with the system toolchain on r38 (`cc -O2 -c …`, exit 0) as the AC3-style
toolchain check. The crate is `#[total]` with a `proofs/Lib.antt` default
tactic (delivered by the harness's contracts-style `proofs/` copy), so the
proved build needs no hand-written proof beyond the axiom itself.

## AC4 — sandboxed runs, network off, private loopback

Runs used the existing sandbox mechanism — bwrap argv of the same shape as
`packages/policy-sandbox` `buildSandboxArgv` (`--unshare-net`, `--unshare-pid`,
`--unshare-ipc`, `--unshare-user`, `--clearenv`, `--cap-drop ALL`,
`--die-with-parent`, `--new-session`, RO root, tmpfs `/tmp`/`/dev/shm`) via
`docs/gates/m7-stdnet-probes/run-sandbox.sh` on r141. No policy relaxation, no
new tier, no `CAP_NET_ADMIN` (loopback delivery works with `lo` down, the
recorded M2-bwrap finding). Each binary ran as its own sandbox invocation;
probes 1–5 each do their bind+connect inside that one invocation.

| Sandbox row | Result |
| --- | --- |
| Inside one sandbox invocation, bind + connect on 127.0.0.1 succeeds | **yes** — probes 1–6 above, all exit 0 (`BIND_OK`, `CONNECT_OK`, round-trip) |
| Outbound connect to a non-loopback address fails | **no (fails as required)** — `p8_nonloopback` (`TcpStream::connect_timeout` to `192.0.2.1:65000`, TEST-NET-1) exit 0 with `NONLOOPBACK_FAIL_AS_EXPECTED kind=NetworkUnreachable`; a connect that succeeded would exit 1 and print `NONLOOPBACK_SUCCEEDED_UNEXPECTEDLY` |

The policy file is unchanged by this story (`git diff --stat
packages/policy-sandbox` is empty; this story touches no `packages/**`).
Cross-check through the installed wrapper on r141 (same sandbox):
`$HOME/bin/skott run ./p4_read_write` → `SERVER_READ ping` /
`CLIENT_READ pong` / `RW_OK`, exit 0 (with the expected "[cli.pin] no readable
skott.toml" notice for the bare scratch dir).

## AC3 — not applicable (Path A chosen)

AC3 applies "Given Path B, when chosen". Path A is taken, so there is no C
shim to list in `skott.toml [audit] trusted`, no `skott_audit_proof`
`trusted-boundary` finding to record, and no `TRUSTED.md` wording to add —
that allow-list/trust machinery is E07-owned and E09-S03 AC3 expects **0**
such findings on Path A. What this spike does show for the fallback: probe 7
proves a proved build over one axiom-declared C function exits 0 with the
axiom in the verdict, and the shim compiles with the system `cc` on r38.
If Path B were ever revived, the threat-model review point is already
evidenced by probe 7's verdict text: the axiom must hold on any threads at
once and a false axiom voids every guarantee (`THREAT_MODEL_DETAILS.md`
"With foreign code" — read in full for this spike).

## Reproduce

```bash
bash scripts/r38-gate.sh stdnet        # r38: builds all probes, dumps p7 verdict.axioms
# binaries land in /data/skott-run/skott-gate/stdnet-out/ on r38; copy to r141:
rsync -a /data/skott-run/skott-gate/stdnet-out/p* skott@192.168.1.141:/data/skott-run/stdnet/
rsync -a docs/gates/m7-stdnet-probes/run-sandbox.sh skott@192.168.1.141:/data/skott-run/stdnet/
ssh skott@192.168.1.141 'bash /data/skott-run/stdnet/run-sandbox.sh /data/skott-run/stdnet'
```
