# M7 gate — HTTP server/client transport (E09-S03)

Path A (native std-net, `docs/gates/M7-stdnet.md` line 1). The
transport (accept loop, socket I/O) is unconfined and unproved,
per the E09 Amendment note; only `parse_request`, `build_response`
and `validate_json_body` in `rt-libs/http/core` carry proofs, and
the transport calls exactly those (plus the JSON core's
`validate` client-side). One connection at a time, one request
per connection.

Built on r38 (`skott@192.168.1.40`, unprivileged `skott`,
`nice -n 15 taskset -c 0-23`, pinned rev
`3237c1496bb7566637d2bacf51c67d8c984d4e56`) under the private Bazel
root `/data/skott-run/e09s03/bazel-root` (seeded once from the
gate cache; shut down after the build). Binaries were staged with
the gate's `copy_fresh` (sha256-logged) and run on r141 inside
ONE sandbox invocation (`rt-libs/http/transport/run-sandbox.sh`:
`--unshare-net`, `$HOME` tmpfs, binaries dir bound in) started by
one harness script (`rt-libs/http/transport/run-in-sandbox.sh`)
that runs the server, `curl` and the client together.

## Gate run

```
bash scripts/r38-gate.sh http-transport
RESULT	http-transport-build-http_server	pass
RESULT	http-transport-build-http_client	pass
SHA256 http-transport-http_server 87b594364617ea04bd1f846b52debf8a01127a856bd885deb52ad621a72ff214
SHA256 http-transport-http_client b0388dde9b04f718952236e4a194eab99216f74bd0cf1a4a0010a48dd77fa4e7
RESULT	http-transport-build	pass
R141HT RESULT http-transport-curl pass cases=8/8
R141HT RESULT http-transport-client pass paired=/hello
R141HT SMOKE seed=20261221 total=10000 attempted=10000 ok=10000 failed=0 timeouts=0
R141HT SMOKE_RESULT PASS
R141HT RESULT http-transport-smoke pass ...
R141HT RESULT http-transport-server-survived pass
R141HT SANDBOX_EXIT 0
RESULT	http-transport-r141	pass
GATE PASS
```

(Reproduced identically on a second full gate run after a
gate-script grep fix; hashes byte-identical. The `EVIDENCE`
smoke line is printed by the gate from the same run.)

## Per-AC status

| AC | Status | Evidence |
| --- | --- | --- |
| AC1 server on loopback, curl 200 + expected body for 5 routes, all in one sandbox invocation from one harness script | PASS | `CURL_CASE` rows in `run-in-sandbox.sh` (hello/health/about/echo/validate) plus 404/405/400 negatives: `RESULT http-transport-curl pass cases=8/8`. The 5-route table is in `samples/http-backend/README.md`. |
| AC2 client calls local test server, receives + validates JSON, same invocation | PASS | `http_client <port> /hello` → `CLIENT_OK status=200`, `body={"hello":"world"}`, rc 0; body validated via the proved JSON core `validate` before printing OK. |
| AC3 audit on Path A: 0 trusted-boundary / axiom / proved=false findings | PASS | `node rt-libs/http/test/audit-check.mjs` (real `skott_audit_proof` tool): `AUDIT_TRANSPORT {"findings":[]}` — counts trusted-boundary=0, axiom=0, proved=false=0 over `rt-libs/http/core` + `rt-libs/http/transport`. No shim exists on Path A; `skott.toml [audit] trusted` unchanged. |
| AC4 10,000 seeded requests, one at a time, 2 s per-request timeout, 0 crashes/failures/timeouts; a hang fails the test itself | PASS | `SMOKE seed=20261221 total=10000 attempted=10000 ok=10000 failed=0 timeouts=0`, `SMOKE_RESULT PASS`. Each request has 2 s connect/read/write timeouts in the client; five consecutive non-ok outcomes abort the run as FAIL (no reliance on the sandbox timeout, which is a 1500 s backstop never approached). Server liveness is checked after the run (`server-survived pass`). |

## Backlog fixes landed here (from E09-S01)

- `docs/gates/m7-stdnet-probes/run-sandbox.sh` now hides `$HOME`
  under a tmpfs (binaries dir bound in after it) and exits
  nonzero when any probe fails (p7's designed exit 42 aside).
- `rt-libs/http/transport/run-sandbox.sh` propagates the inner
  harness exit code (`SANDBOX_EXIT` + `exit "$rc"`).

## Reproduce

```bash
bash scripts/r38-gate.sh http-transport
```

E09-S04 next: the documented sample backend page built on this
transport (`samples/http-backend/`), with the Path A label.
