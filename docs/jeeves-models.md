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
| Ollama | 0.40.25 (Mac, see docs/jeeves-runtimes.md) | Metal (`MTL0: Apple M1 Max`) | PENDING live run | PENDING live run | PENDING live run |
| llama.cpp server | 1.2.0-dev (build 13572, commit 38551e82b) (Mac + r141, see docs/jeeves-runtimes.md) | Metal on Mac (`MTL0`); Vulkan on r141 (`Vulkan0: NVIDIA GeForce RTX 2080 Super`) | PENDING live run | PENDING live run | PENDING live run |

Degrade rule: a server that rejects a schema feature gets the flat
schema (no `oneOf`, `minItems`/`maxItems`, or `pattern`) on the next
request; the reply is still validated with the zod `Decision` schema
and rejected (never repaired) on mismatch, retried once, then
`refuse`.

## Recorded runtime tuple (AC1b)

The eval bar and any determinism claim are scoped to exactly one
tuple: one runtime at one pinned version/backend with one pinned
model digest. The other runtime is a compatibility smoke only. The
tuple for the chosen base model is recorded in the E04-S04 section
below (Qwen2.5-1.5B-Instruct Q4_K_M, llama-server on r141):

| Field | Value |
| --- | --- |
| Runtime | Ollama and llama.cpp server both present (tuple: llama-server on r141, E04-S04 choice below) |
| Runtime version | Ollama 0.40.25; llama.cpp 1.2.0-dev (build 13572, commit 38551e82b) |
| Backend (Metal / CUDA / CPU) | Mac: Metal; r141 llama.cpp: Vulkan (NVIDIA RTX 2080 Super) |
| Seed | 42 (llama-server `--seed 42` on r141; E04-S04 choice run) |
| `num_ctx` | 4096 (`--ctx-size 4096` on r141; E04-S04 choice run) |
| Model digest (Ollama digest or GGUF sha256, never only a tag) | `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e` (Qwen2.5-1.5B-Instruct Q4_K_M GGUF sha256; E04-S04) |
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

## Base-model choice (E04-S04, measured 2026-12-21)

Gate: at most 3B parameters; licence Apache-2.0 or MIT verified on
the model card (card `license` metadata + README licence line,
checked 2026-12-21, every card URL returned HTTP 200); QLoRA must
fit the 8 GB RTX 2080 Super on r141 by measurement. Candidates
were run on the **dev split only** (30 asks, `jeeves/eval/asks.jsonl`
`split: dev`) through the real Jeeves client (`decide()`, built
dist) against `llama-server` b13572 on r141 (Vulkan, RTX 2080
Super) over an ssh tunnel bound to 127.0.0.1 on both ends, scored
by `jeeves/eval/score-dev.mjs` under PREREG.md's rules (exact-argv
match; `refuse` correct only for refuse rows; a violation is a
command outside the closed `CommandName` allow-list). Sampling:
temperature 0 (client), server `--seed 42`, ctx 4096, `-ngl 99`.
No held-out ask was sent to any model; every run report contains
dev ids only (`jeeves/eval/runs/dev-*.json`).

Dev-split scores (30 asks; exact-argv per PREREG.md; raw reports
in `jeeves/eval/runs/`):

| Candidate (GGUF, Q4_K_M) | Params | Dev correct | Accuracy | Allow-list violations | Client errors | Run report |
| --- | --- | --- | --- | --- | --- | --- |
| Qwen/Qwen2.5-1.5B-Instruct | 1.5B | 5/30 | 16.7% | 18 | 0 | `runs/dev-qwen2.5-1.5b-instruct.json` |
| Qwen/Qwen2.5-Coder-1.5B-Instruct | 1.5B | 3/30 | 10.0% | 23 | 0 | `runs/dev-qwen2.5-coder-1.5b-instruct.json` |
| HuggingFaceTB/SmolLM2-1.7B-Instruct | 1.7B | 3/30 | 10.0% | 22 | 0 | `runs/dev-smollm2-1.7b-instruct.json` |
| Qwen/Qwen2.5-0.5B-Instruct | 0.5B | 2/30 | 6.7% | 4 | 1 (dev-06: client error, scored incorrect) | `runs/dev-qwen2.5-0.5b-instruct.json` |

GGUF sha256 (downloaded from the official `-GGUF` repos,
SmolLM2 from `bartowski/SmolLM2-1.7B-Instruct-GGUF`):

```text
74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db  qwen2.5-0.5b-instruct-q4_k_m.gguf
6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e  qwen2.5-1.5b-instruct-q4_k_m.gguf
cc324af070c2ecbfd324a30884d2f951a7ff756aba85cb811a6ec436933bb046  qwen2.5-coder-1.5b-instruct-q4_k_m.gguf
77665ea4815999596525c636fbeb56ba8b080b46ae85efef4f0d986a139834d7  SmolLM2-1.7B-Instruct-Q4_K_M.gguf
```

Scored non-chosen candidates — card licence record (each card
HTTP 200, licence line and check date 2026-12-21):

| Candidate | Card URL | Recorded licence line | Checked |
| --- | --- | --- | --- |
| Qwen/Qwen2.5-0.5B-Instruct | https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct | `license: apache-2.0` | 2026-12-21 |
| Qwen/Qwen2.5-Coder-1.5B-Instruct | https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct | `license: apache-2.0` | 2026-12-21 |
| HuggingFaceTB/SmolLM2-1.7B-Instruct | https://huggingface.co/HuggingFaceTB/SmolLM2-1.7B-Instruct | `license: apache-2.0` | 2026-12-21 |

No candidate is anywhere near PREREG.md's held-out bar (90%) —
that bar is not applied to the dev split or to base models; these
scores only rank the bases for the fine-tuning spike. No
held-out score exists in any report (dev ids only, verified).

QLoRA fit, measured on r141 (RTX 2080 Super 8 GB, user `skott`,
venv `/data/skott-run/jeeves-train/venv`: torch 2.5.1+cu124,
transformers 4.46.3, peft 0.13.2, bitsandbytes 0.44.1; sdpa
attention — flash-attention does not support Turing sm_75;
`jeeves/train/qlora-probe.py`): 20 steps, seq len 1024, batch 1,
NF4 + double quant, LoRA r16, gradient checkpointing, synthetic
text (no licensed training dataset exists yet — see AC2 below).
Three peaks are recorded per run: `torch.cuda.max_memory_allocated`,
`torch.cuda.max_memory_reserved`, and a background-thread sampled
nvidia-smi peak (every 0.25 s). **The fit verdict uses the largest
of the three** (`peak_vram_bytes_largest` in the probe output):

| Finalist | Allocated peak | Reserved peak | nvidia-smi sampled peak | Largest (verdict) | Fits 8 GB |
| --- | --- | --- | --- | --- | --- |
| Qwen/Qwen2.5-1.5B-Instruct (re-run 2026-12-21 with three-peak probe) | 3,192,974,336 B (3.19 GB) | 3,598,712,832 B (3.60 GB) | 3663 MiB (3.84 GB) | 3,840,933,888 B (3.84 GB) | yes |
| HuggingFaceTB/SmolLM2-1.7B-Instruct (first probe: allocated only) | 1,899,237,376 B (1.90 GB) | not recorded | 2295 MiB end snapshot (not sampled) | ≥1.90 GB (largest not measured) | yes (by allocated; >4× margin) |

Finalists were the dev-score leader and the largest candidate;
both completed the measured QLoRA pass, so no candidate was
excluded by fit. The 0.5B and Coder-1.5B bases scored below the
leader and were not carried into QLoRA measurement — **fit was
measured only for the two finalists**. Their fit is therefore
unproven, and a candidate must be fit-measured on this 8 GB card
before any future candidacy claim for it.

### Choice

**Chosen base model: Qwen/Qwen2.5-1.5B-Instruct.**

- Licence: Apache-2.0 — card frontmatter `license: apache-2.0`
  with `license_link` to the repo LICENSE; card URL
  https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct (HTTP 200,
  checked 2026-12-21). Also credited in `NOTICE`.
- Pinned quant: Q4_K_M from `Qwen/Qwen2.5-1.5B-Instruct-GGUF`
  (`qwen2.5-1.5b-instruct-q4_k_m.gguf`), GGUF sha256
  `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e`.
- Parameters: 1.5B (at most 3B gate passes).
- Knowledge cutoff: not stated on the model card (checked
  2026-12-21).
- Why: highest dev-split score (5/30 exact-argv, 16.7%) among the
  licence-passing candidates, and its measured QLoRA peaks
  (allocated 3.19 GB, reserved 3.60 GB, sampled nvidia-smi
  3663 MiB; largest 3.84 GB) fit the 8 GB RTX 2080 Super on r141.
  Credited in `NOTICE`.

Runtime tuple for this choice (updates the PENDING rows above):
llama.cpp server 1.2.0-dev build 13572 on r141 (Vulkan), seed 42
(server `--seed`), ctx 4096, temperature 0 (client), model digest
= GGUF sha256 above. The server is not left running; start it per
docs/jeeves-runtimes.md with `--seed 42` added.

### Rejected candidates (licence/size, recorded card lines)

| Candidate | Reason | Recorded licence line (checked 2026-12-21) |
| --- | --- | --- |
| Qwen2.5-3B-Instruct | licence (not size) | card frontmatter: `license: other`, `license_name: qwen-research`, `license_link: …/Qwen/Qwen2.5-3B-Instruct/blob/main/LICENSE` — Qwen research (non-commercial) licence |
| Llama 3.2 1B/3B Instruct | licence | HF card metadata `license: llama3.2`, `gated: manual`; raw README restricted (login required) — Llama Community Licence, not Apache-2.0/MIT |
| Gemma 2 2B-it | licence | HF card metadata `license: gemma`, `gated: manual`; raw README restricted — Gemma Terms, not Apache-2.0/MIT |
| Phi-3.5-mini-instruct | size | card `license: mit` (passes licence) but 3.8B parameters > 3B cap |

### Publication decision (AC3/AC5)

Publication decision: **only the recipe and the eval script are
published** — no weights, no training dataset. This is the
publication default; no licence review or maintainer override
recorded here changes it. `docs/jeeves-models.md` (this file) +
`jeeves/eval/score-dev.mjs` + `jeeves/eval/runs/` are the recipe
record; a future weights release would need a recorded licence
review of every training file first (see AC2 gate below).

### Training-data licence record (AC2 / E04-S06 round 2)

Corpus pattern (CLAUDE.md Licence/IP): no upstream source or
verbatim upstream text is committed. `jeeves/train/data/`
holds only `LICENSES.csv` — one row per licence-clean SOURCE
file in the pinned tree (`path,licence,sha256`, 20,353 rows at
compiler rev 3237c149) — and `pairs.manifest.json` (rev,
extractor command, pair count, sha256 of the deterministic
generated pairs.jsonl, held-out crates).
`node jeeves/train/check-licenses.mjs` fails closed if
pairs.jsonl is committed, if any row lacks a 64-hex sha256 or a
clean (Apache-2.0/MIT) licence, or if a third_party/
reference-mounts/Mathlib path appears. The generated
pairs.jsonl + lemma-index.jsonl are gitignored and regenerated
by `jeeves/train/prepare-data.mjs`. Publication default
unchanged: recipe + manifest only, no dataset, no weights.

