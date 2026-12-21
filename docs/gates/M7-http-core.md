# M7 gate — HTTP/1.1 message handling core (E09-S02)

Path A (native std-net, `docs/gates/M7-stdnet.md` line 1): this
story is the message-handling core only. The transport (accept
loop, socket I/O) is E09-S03 and is unproved on either path;
the parse, build and validate functions in `rt-libs/http/core`
carry the proofs below. No C shim, no axioms: the audit pin
(`rt-libs/http/test/audit-check.mjs`, scoped to
`rt-libs/http/core`) reports zero findings.

Builds ran on r38 (`skott@192.168.1.40`, unprivileged `skott`,
pinned rev `3237c1496bb7566637d2bacf51c67d8c984d4e56` from
`skott.toml`), under `nice -n 15 taskset -c 0-23`. The literal
CLI check's accepted run used
`SKOTT_COMPILER_TREE=/data/skott-run/skott-gate/work/src/rattle`
(the gate's copy of the same pinned tree; see the mechanics
note below for the prescribed-tree attempts).

## Literal proved check (AC2)

Command (project copy on r38 with `rt-libs/http` and the JSON
core source in place):

```
skott check --mode proved rt-libs/http/core/check/skott_json_core.skott
PROVED_EXIT=0
```

The entry stem is `skott_json_core` because the generated check
crate takes the entry stem's name and the JSON core's ghost
import `Rattle.skott_json_core.types` resolves only under that
name (see the entry's own comment). The entry imports the real
`skott_http_core.rt` and `skott_json_core.rt` sources inside the
project via `using "..."`; check preparation stages both into
the generated crate. Nothing is copied into `rt-libs/http`.

## Bazel gate (AC1–AC4 evidence)

```
scripts/r38-gate.sh http
RESULT	http-core-proved	pass
RESULT	http-harness-build	pass
TABLE total=42 ok=14 over-cap=7 malformed=13 smuggling=8
HTTPTEST PASS
DOCS PASS
GATE PASS
```

Mechanics note (AC2): the literal check above first ran against
the prescribed `SKOTT_COMPILER_TREE=/data/skott-run/e02s07/tree/rattle`
(four attempts). That tree's cold builds repeatedly died on
the heavily loaded host (load ~40): shared-Bazel-server resets
(`Socket closed`, reproduced building `//bazel:checked_logic`
alone there, after a `bazel shutdown` retry), sandbox
`stats.out` failures, and killed bodies/contracts actions —
never a proof goal from this crate. Both trees carry the
identical pinned `rattle` binary (sha256
`f33002fb…47e0`) and identical std sources (spot-checked).
The accepted run used the gate's own pinned-rev tree copy
(`SKOTT_COMPILER_TREE=/data/skott-run/skott-gate/work/src/rattle`,
warm logic cache): `proved=ok verdict=accepted`, exit 0.
Re-running the prescribed-tree form once the host load drops
is recorded in the story handoff's `main_runs`.

## Per-AC status

| AC | Status | Evidence |
| --- | --- | --- |
| AC1 parse (method/path/headers ≤100 & ≤8 KiB/body, over-cap error record, 5 smuggling rejections) | PASS | `test/http_test.py` table: 42 rows (14 ok, 7 over-cap, 13 malformed, 8 smuggling incl. conflicting CL, CL+TE, negative CL, overflowing CL, bare-LF header), run in the `http` gate leg against the harness binary built from the proved core |
| AC2 `skott check --mode proved` exit 0 | PASS | literal command above, exit 0 (also Bazel proved `rattle_library` build in the gate leg) |
| AC3 JSON body via core `validate` before handler, invalid → 400 `{code, offset}` | PASS | `validate_json_body` gate rows (valid/invalid/empty/parse-error) in `http_test.py`; `bad_request_response` builds the 400 body (golden G4) |
| AC4 response builder Content-Length, 5 goldens byte-compared | PASS | golden rows G0–G4 in `http_test.py` against `test-data/golden/g0.bin`…`g4.bin` and the driver's independent reference bytes |
