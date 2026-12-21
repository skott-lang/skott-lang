# Jeeves models — runtime records (E04-S01)

Jeeves talks to a local OpenAI-compatible server only
(`POST {endpoint}/chat/completions`, `response_format` JSON schema,
temperature from `[jeeves]` config). No vendor SDK is used.

## Schema-feature probe (AC1a)

One live round trip per runtime is recorded here once a runtime is
installed on the dev Mac. Until then every cell is pending — the
degrade path (flat schema + zod validation) is proven against a fake
server in the test suite, not against a live runtime.

| Runtime | Runtime version | backend | `oneOf` accepted | `minItems` accepted | regex (`pattern`) accepted |
| --- | --- | --- | --- | --- | --- |
| Ollama | PENDING live run (runtimes not installed) | PENDING live run (runtimes not installed) | PENDING live run (runtimes not installed) | PENDING live run (runtimes not installed) | PENDING live run (runtimes not installed) |
| llama.cpp server | PENDING live run (runtimes not installed) | PENDING live run (runtimes not installed) | PENDING live run (runtimes not installed) | PENDING live run (runtimes not installed) | PENDING live run (runtimes not installed) |

Degrade rule: a server that rejects a schema feature gets the flat
schema (no `oneOf`, `minItems`/`maxItems`, or `pattern`) on the next
request; the reply is still validated with the zod `Decision` schema
and rejected (never repaired) on mismatch, retried once, then
`refuse`.

## Recorded runtime tuple (AC1b)

The eval bar and any determinism claim are scoped to exactly one
tuple: one runtime at one pinned version/backend with one pinned
model digest. The other runtime is a compatibility smoke only. No
tuple is recorded yet:

| Field | Value |
| --- | --- |
| Runtime | PENDING live run (runtimes not installed) |
| Runtime version | PENDING live run (runtimes not installed) |
| Backend (Metal / CUDA / CPU) | PENDING live run (runtimes not installed) |
| Seed | PENDING live run (runtimes not installed) |
| `num_ctx` | PENDING live run (runtimes not installed) |
| Model digest (Ollama digest or GGUF sha256, never only a tag) | PENDING live run (runtimes not installed) |
| Temperature | 0 (from `[jeeves]` config; recorded per run) |

## Config

`~/.config/skott/config.toml`:

```toml
[jeeves]
endpoint = "http://127.0.0.1:11434/v1"
model = "<model-tag>"
temperature = 0
```

Set them with `skott config set jeeves.endpoint …`,
`skott config set jeeves.model …`, `skott config set jeeves.temperature 0`.

