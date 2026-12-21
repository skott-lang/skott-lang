#!/bin/bash
# E09-S03 inner harness: runs INSIDE one bwrap sandbox invocation
# on r141 (see run-sandbox.sh). Starts the server, waits for
# readiness, runs the curl route table, the paired client test
# and the seeded smoke run, then stops the server. Any hang is
# bounded here (curl --max-time, the client's own 2 s timeouts)
# and reported as this script's failure, never as a sandbox
# timeout. Exit 0 iff every leg passes.
# Usage (inside the sandbox): run-in-sandbox.sh <binaries-dir> [port] [seed] [count]
set -uo pipefail
DIR="${1:?usage: run-in-sandbox.sh <binaries-dir> [port] [seed] [count]}"
PORT="${2:-18081}"
SEED="${3:-20261221}"
COUNT="${4:-10000}"
SERVER="$DIR/http_server"
CLIENT="$DIR/http_client"
fail=0

note_result() { # $1 leg $2 pass|fail $3 extra
  echo "RESULT http-transport-$1 $2${3:+ $3}"
  [ "$2" = pass ] || fail=1
}

[ -x "$SERVER" ] || { echo "RESULT http-transport-server fail missing-server=$SERVER"; exit 1; }
[ -x "$CLIENT" ] || { echo "RESULT http-transport-client-binary fail missing-client=$CLIENT"; exit 1; }
command -v curl >/dev/null || { echo "RESULT http-transport-curl-binary fail curl-not-found"; exit 1; }

"$SERVER" "$PORT" >"$DIR/server.log" 2>&1 &
spid=$!
cleanup() {
  kill "$spid" 2>/dev/null || true
  wait "$spid" 2>/dev/null || true
}
trap cleanup EXIT

ready=0
for _ in $(seq 1 50); do
  kill -0 "$spid" 2>/dev/null || break
  if curl -sf --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.2
done
if [ "$ready" != 1 ]; then
  echo "SERVER_LOG_BEGIN"
  cat "$DIR/server.log" 2>/dev/null
  echo "SERVER_LOG_END"
  note_result server fail not-ready
  exit 1
fi
echo "SERVER_READY pid=$spid port=$PORT"

# curl_case <name> <method> <path> <data-or-empty> <want-status> <want-body>
curl_pass=0; curl_total=0
curl_case() {
  local name="$1" method="$2" path="$3" data="$4" want_status="$5" want_body="$6"
  curl_total=$((curl_total+1))
  local out status body
  if [ -n "$data" ]; then
    out="$(printf '%s' "$data" | curl -sS --max-time 5 -X "$method" --data-binary @- -w '\n%{http_code}' "http://127.0.0.1:$PORT$path" 2>&1)"
  else
    out="$(curl -sS --max-time 5 -X "$method" -w '\n%{http_code}' "http://127.0.0.1:$PORT$path" 2>&1)"
  fi
  status="${out##*$'\n'}"
  body="${out%$'\n'*}"
  if [ "$status" = "$want_status" ] && [ "$body" = "$want_body" ]; then
    echo "CURL_CASE $name PASS status=$status body=$body"
    curl_pass=$((curl_pass+1))
  else
    echo "CURL_CASE $name FAIL want_status=$want_status got_status=$status want_body=$want_body got_body=$body"
  fi
}

# The 5-route table (samples/http-backend/README.md).
curl_case hello GET /hello "" 200 '{"hello":"world"}'
curl_case health GET /health "" 200 '{"status":"ok"}'
curl_case about GET /about "" 200 '{"name":"skott-http","path":"native std-net"}'
curl_case echo POST /echo '{"echo":"hi"}' 200 '{"echo":"hi"}'
curl_case validate POST /validate '{"a":1}' 200 '{"valid":true}'
# Negative rows: unknown path, bad JSON to the gate, wrong method.
curl_case missing GET /missing "" 404 '{"error":"not found"}'
curl_case wrong-method POST /hello "" 405 '{"error":"method not allowed"}'
badjson_status="$(printf '%s' '{bad' | curl -sS --max-time 5 -X POST --data-binary @- -o "$DIR/badjson.body" -w '%{http_code}' "http://127.0.0.1:$PORT/echo" 2>/dev/null)"
curl_total=$((curl_total+1))
if [ "$badjson_status" = 400 ] && grep -q '^{"code":' "$DIR/badjson.body"; then
  echo "CURL_CASE bad-json PASS status=400 body=$(cat "$DIR/badjson.body")"
  curl_pass=$((curl_pass+1))
else
  echo "CURL_CASE bad-json FAIL want_status=400 got_status=$badjson_status body=$(cat "$DIR/badjson.body" 2>/dev/null)"
fi
if [ "$curl_pass" = "$curl_total" ]; then
  note_result curl pass "cases=$curl_pass/$curl_total"
else
  note_result curl fail "cases=$curl_pass/$curl_total"
fi

# Paired client test (AC2): the client program calls the server,
# receives and validates the JSON response.
cout="$("$CLIENT" "$PORT" /hello 2>&1)"
crc=$?
echo "CLIENT_OUT $cout"
if [ "$crc" = 0 ] && printf '%s' "$cout" | grep -q '^CLIENT_OK status=200$' \
    && printf '%s' "$cout" | grep -q '^body={"hello":"world"}$'; then
  note_result client pass "paired=/hello"
else
  note_result client fail "paired=/hello rc=$crc"
fi

# Smoke test (AC4): seeded, one at a time, 2 s per-request timeout
# inside the client. The outer timeout (900 s) is only a backstop
# far above any passing run; a hang fails via the client's own
# SMOKE_RESULT/counters long before it.
sout="$(timeout 900 "$CLIENT" smoke "$PORT" "$SEED" "$COUNT" 2>&1)"
src_rc=$?
echo "SMOKE_OUT $sout"
smoke_line="$(printf '%s\n' "$sout" | grep '^SMOKE seed=' | tail -1)"
if [ "$src_rc" = 0 ] && printf '%s\n' "$sout" | grep -q '^SMOKE_RESULT PASS$' \
    && printf '%s' "$smoke_line" | grep -q "seed=$SEED " \
    && printf '%s' "$smoke_line" | grep -q "total=$COUNT " \
    && printf '%s' "$smoke_line" | grep -q 'failed=0 ' \
    && printf '%s' "$smoke_line" | grep -q 'timeouts=0$'; then
  note_result smoke pass "$smoke_line"
else
  note_result smoke fail "rc=$src_rc $smoke_line"
fi

if ! kill -0 "$spid" 2>/dev/null; then
  echo "SERVER_LOG_BEGIN"
  cat "$DIR/server.log" 2>/dev/null
  echo "SERVER_LOG_END"
  note_result server-survived fail server-died-during-tests
else
  note_result server-survived pass ""
fi

exit "$fail"
