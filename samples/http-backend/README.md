# Sample HTTP backend (E09-S03 transport; E09-S04 documents it fully)

A Skott/Rattle program that serves and calls HTTP/1.1 with JSON
on the native std-net path (Path A — `docs/gates/M7-stdnet.md`
line 1). The server and client binaries live in
`rt-libs/http/transport/` (`server/`, `client/`); they build on
the proved core in `rt-libs/http/core/` (`parse_request`,
`build_response`, `validate_json_body` through the JSON core).
The transport (accept loop, socket I/O) is unconfined and
unproved on either path; only parse, build and validate carry
proofs.

The server binds `127.0.0.1` only (default port 18081, or
`http_server <port>`), serves one connection at a time, one
request per connection, and prints `LISTENING 127.0.0.1:<port>`
once bound. The client is `http_client <port> [path]` for one
GET, or `http_client smoke <port> <seed> <count>` for the
seeded smoke run.

## Route table (AC1)

`curl` against every route below returns the expected status
and body (verified inside one sandbox invocation by
`rt-libs/http/transport/run-in-sandbox.sh`):

| # | Method | Path       | Request body        | Expected status | Expected body                                        |
|---|--------|------------|---------------------|-----------------|------------------------------------------------------|
| 1 | GET    | /hello     | —                   | 200             | `{"hello":"world"}`                                  |
| 2 | GET    | /health    | —                   | 200             | `{"status":"ok"}`                                    |
| 3 | GET    | /about     | —                   | 200             | `{"name":"skott-http","path":"native std-net"}`      |
| 4 | POST   | /echo      | the JSON sent       | 200             | the same JSON, echoed after `validate_json_body`     |
| 5 | POST   | /validate  | any valid JSON body | 200             | `{"valid":true}`                                     |

Negative rows (also covered by the harness):

| Method | Path      | Request body | Expected status | Expected body                          |
|--------|-----------|--------------|-----------------|----------------------------------------|
| GET    | /missing  | —            | 404             | `{"error":"not found"}`                |
| POST   | /hello    | —            | 405             | `{"error":"method not allowed"}`       |
| POST   | /echo     | invalid JSON | 400             | `{"code":N,"offset":M}` (JSON core)    |

Every response carries `Content-Type: application/json`, a
`Content-Length` computed by the proved builder, and
`Connection: close`.

## Run the transport test

```bash
bash scripts/r38-gate.sh http-transport   # builds on r38, runs on r141
```

That gate builds `http_server`/`http_client` on r38 (private
Bazel root `/data/skott-run/e09s03/bazel-root`), then on r141
starts the server, `curl` and the client inside ONE sandbox
invocation (network off, private loopback): the 5-route curl
table plus negatives, the paired client test (AC2), and the
AC4 smoke run — 10,000 seeded requests (default seed 20261221),
one at a time, 2 s per-request timeout, requiring 0 crashes,
0 failed responses and 0 timeouts.
