# Skott HTTP/1.1 core (rt-libs/http)

Proved HTTP/1.1 message handling in `.rt`, for linux-x64 (glibc)
only: request parsing, JSON-body gating through the E07 JSON
core, and response building. The transport (accept loop, socket
I/O) is **not** in this core and is unproved on either path; it
is E09-S03 in `transport/` on the native std-net path (Path A,
see `docs/gates/M7-stdnet.md`). Only the parse, build and validate
functions here carry proofs.

## Layout

- `core/` — the proved crate (`skott_http_core`, `rattle_library`,
  root `core/src/lib.rt`, a thin wrapper declaring the
  `skott_http_core` submodule (`core/src/skott_http_core.rt`,
  where all logic lives) and re-exporting its public surface).
  It depends on the proved `skott_json_core` crate
  (`rt-libs/json/core`) for the JSON gate. Proofs beside the
  sources in `core/src/proofs/` — the layout `skott check` aux
  discovery reads; the Bazel gate copies map it to crate-root
  `proofs/`.
- `core/check/skott_json_core.skott` — the hand-written
  `skott check` entry ( import route: `using` the real
  `skott_http_core.rt` and `skott_json_core.rt` sources inside
  the project; nothing is copied into this package). The entry
  stem is `skott_json_core` because the generated check crate
  takes the entry stem's name and the JSON core's ghost import
  `Rattle.skott_json_core.types` resolves only under that name;
  the trailer root defines `JsonError` just like the JSON core's
  own entry. `core/check/proofs/` answers both cores' loop
  givens in that single-crate layout.
- `transport/` — E09-S03 server and client binaries
  (`transport/server`, `transport/client`, native std-net,
  unconfined socket I/O; they build as the default checked
  targets and call only the proved core above). One connection
  at a time, one request per connection. See
  `transport/run-sandbox.sh` (the one-sandbox-invocation
  harness: server + `curl` + client) and
  `samples/http-backend/README.md` for the 5-route table.
- `harness/`, `test/`, `test-data/` — test tooling (not shipped;
  `harness/` is a `proved = False` test binary outside every
  package, the `rt-libs/json/harness` precedent).

## API

```rattle
pub type HttpError = (u32, u64)  // (code, offset)
pub fn parse_request(bytes: &[u8]) -> Result<HttpRequest, HttpError>
pub fn validate_json_body(req: &HttpRequest) -> Result<(), JsonError>
pub fn build_response(status: u32, headers: &[HttpHeader], body: &[u8])
    -> Result<Vec<u8>, HttpError>
pub fn bad_request_response(code: u32, offset: u64) -> Result<Vec<u8>, HttpError>
```

`HttpRequest { method, path, headers: Vec<HttpHeader>, body,
consumed }` — `consumed` is where this message ends (bytes past
it are the next message). `HttpHeader { name, value }` (value
SP/HTAB-trimmed).

`parse_request` returns method, path, headers (at most
`MAX_HEADERS = 100`, at most `MAX_HEAD_BYTES = 8192` total head
bytes) and a body of exactly Content-Length bytes (0 when the
header is absent). Over-cap and malformed input returns an error
record, never a crash. A bare LF anywhere in the head is
rejected (`BARE_LF`); a bare LF inside the body is data.
Duplicate Content-Length headers with the same value are
accepted; conflicting values are `CL_CONFLICT`. Content-Length
together with Transfer-Encoding is `TE_WITH_CL`; a lone
Transfer-Encoding is `TE_UNSUPPORTED` (chunked coding is out of
scope). A negative length is `CL_NEGATIVE`, a length above
u64::MAX is `CL_OVERFLOW`, and fewer bytes than Content-Length
is `BODY_SHORT`.

`validate_json_body` is the handler gate: pass it the parsed
request before the handler reads the body. It runs the JSON
core `validate` and returns the JSON error `{code, offset}`
(offset relative to the body). An empty body is the JSON core's
`UNEXPECTED_END`, so a JSON endpoint answers 400 for it.

`build_response` emits the status line (fixed reason table),
the caller's headers in order, a `Content-Length` computed from
the body, and the body. The builder owns Content-Length: a
caller-supplied one, a non-token header name, or a value with
control bytes is `BAD_RESPONSE_HEADER`; a status outside
100..=599 is `BAD_STATUS`. `bad_request_response(code, offset)`
builds the 400 JSON error body `{"code":N,"offset":M}`.

## Error codes (stable numbers)

| name | number | meaning |
| --- | --- | --- |
| `OK` | 0 | no error |
| `UNEXPECTED_END` | 1 | input ended inside the head |
| `BAD_REQUEST_LINE` | 2 | request-line syntax (method, path or version) |
| `BAD_HEADER` | 3 | header-line syntax (missing colon, bad name, control byte, bare CR) |
| `BARE_LF` | 4 | a bare LF (not preceded by CR) in the head |
| `TOO_MANY_HEADERS` | 5 | more than MAX_HEADERS headers |
| `HEAD_TOO_LARGE` | 6 | head larger than MAX_HEAD_BYTES bytes |
| `CL_INVALID` | 7 | Content-Length empty or containing a non-digit |
| `CL_NEGATIVE` | 8 | Content-Length with a leading '-' |
| `CL_OVERFLOW` | 9 | Content-Length larger than u64::MAX |
| `CL_CONFLICT` | 10 | two Content-Length headers with different values |
| `TE_WITH_CL` | 11 | Transfer-Encoding together with Content-Length |
| `TE_UNSUPPORTED` | 12 | Transfer-Encoding without Content-Length |
| `BODY_SHORT` | 13 | fewer than Content-Length body bytes present |
| `BAD_STATUS` | 14 | response status outside 100..=599 |
| `BAD_RESPONSE_HEADER` | 15 | a response header the builder refuses |

This table equals the `pub const …: u32` codes in
`core/src/skott_http_core.rt`; `test/check-docs.py` extracts
both and diffs them.

## Proofs and conformance

- `skott check --mode proved rt-libs/http/core/check/skott_json_core.skott`
  (on r38) is the literal proved check; `scripts/r38-gate.sh http`
  proves the Bazel crate, builds the harness, and runs the
  table/JSON-gate/golden driver (`test/http_test.py`): 42 table
  rows (14 ok, 7 over-cap, 13 malformed, 8 smuggling — including
  the five named smuggling cases), 4 JSON-gate rows (valid,
  invalid, empty, parse-error), and 5 golden responses
  byte-compared against `test-data/golden/`.
- No `assume`, axiom or `proved = False` in the core; the audit
  pin is `test/audit-check.mjs` (scoped to `rt-libs/http/core`,
  expecting zero findings).
