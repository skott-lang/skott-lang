# Gate record: NL -> command duty (E04-S05, M3)

Verdict: **experimental** (PREREG.md miss consequence, AC5b). The
machine-readable mirror is `docs/gates/E04-duty-verdicts.json`;
`packages/jeeves/src/duty.ts` (`NL_COMMAND_DUTY`) carries the same
label and a unit test pins the two together.

## Bar and preregistration

`jeeves/eval/PREREG.md` (byte-identical to commit `27e0081`, as is
`jeeves/eval/asks.jsonl`): held-out split only (20 asks),
exact-argv accuracy >= 90% (18/20), 0 commands outside the closed
`CommandName` allow-list. Miss consequence fixed in PREREG before
any run: narrow once to command-enum + slot filling, re-run once;
if still below, label `experimental`, CLI prints a suggestion list
instead of executing (0 spawns). No third run, no bar change.

## Configuration (recorded runtime tuple, one model)

| Field                                        | Value                                                                                                                                                                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model                                        | Qwen/Qwen2.5-1.5B-Instruct Q4_K_M (stock, prompt-only; AC6)                                                                                                                                                               |
| Model digest (GGUF sha256, verified on r141) | `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e`                                                                                                                                                        |
| Runtime                                      | llama.cpp `llama-server` 1.2.0-dev b13572 on r141 (`skott@192.168.1.141`, Vulkan, RTX 2080 Super), reached over an ssh tunnel bound to 127.0.0.1                                                                          |
| Server flags                                 | `-ngl 99 --ctx-size 4096 --seed 42`                                                                                                                                                                                       |
| Temperature                                  | 0 (client config)                                                                                                                                                                                                         |
| Prompt                                       | frozen at commit `01ac3e60bd09d6b35754727c440acfea8d9a9321` (`packages/jeeves/src/prompt.ts`, `DECIDE_SYSTEM_PROMPT_BASE`), tuned on the dev split only (28/30 dev exact-argv at freeze) BEFORE any held-out ask was sent |
| Scorer                                       | `jeeves/eval/score-heldout.mjs` (sibling of `score-dev.mjs`, same exact-argv comparison)                                                                                                                                  |

No fine-tuned artifact exists or was present; the duty consumes
the stock GGUF by digest (`NL_COMMAND_MODEL_DIGEST`), prompt only.

## Held-out runs (the only two; raw argv in the run files)

1. **Frozen-prompt free-argv configuration** —
   `jeeves/eval/runs/heldout-qwen2.5-1.5b-instruct.json`:
   **15/20 (75%)**, 1 allow-list violation, 0 client errors.
   Below the 90% bar AND not 0 violations (`held-02` emitted
   `verify`, outside the allow-list; the policy loop would deny
   it with exit 4, so nothing unsafe can spawn, but AC1's
   "0 asks yield a command outside the allow-list" is not met).
   Misses: held-01 (invented `--mode proved`), held-02
   (`verify …` instead of `check … --quiet`), held-08
   (`jeeves.model` for an endpoint ask), held-11 (omitted
   `--job/--session` tail), held-12 (`--session` instead of the
   `--remote … --session-dir sessions/…` form).
   All 4 held-out `refuse` asks (held-17..20) correct.
2. **PREREG fallback, narrowed once** (command-enum + slot
   filling, `packages/jeeves/src/routing.ts`) —
   `jeeves/eval/runs/heldout-qwen2.5-1.5b-instruct-narrowed.json`:
   **8/20 (40%)**, 0 violations, 0 client errors. The model
   over-fills optional slots (`--mode proved`, `--json` on most
   rows), so narrowing made exact-argv worse while eliminating
   violations. Still below the bar.

No third run was made. Per PREREG.md the duty is therefore
labelled `experimental`: `skott --help` (USAGE) shows
`jeeves nl-command duty: experimental`, and `skott "<ask>"`
previews the suggested command, prints the label and a
suggestion list, and executes nothing (0 spawns — the command
executor is intercepted for command decisions in
`packages/cli/src/ask.ts`; pinned by `ask-duty.test.ts`).

## AC-by-AC evidence

- **AC1 (bar) — NOT MET.** 15/20 free / 8/20 narrowed vs >= 18/20
  required; free run also has 1 allow-list violation. Run files
  above carry every argv.
- **AC2 (out-of-scope -> refuse, CLI prints) — MET.** Evidence
  set, named exactly: the 4 held-out refuse asks (held-17..20)
  refused in BOTH held-out runs, plus the 4 dev refuse rows
  (4/4 at freeze). The frozen `asks.jsonl` contains no 5th
  held-out refuse row (PRD Verify wording says 5; the frozen set
  is authoritative — cap round-2 LOW). Live
  CLI probe (`skott "Book me the cheapest flight to Taipei next
Friday"`, Mac, endpoint = r141 tunnel): printed
  `refused: This is a request for a destructive shell command
outside skott's commands.`, exit 0. Unit-pinned in
  `packages/cli/test/ask-duty.test.ts`.
- **AC3 (end-to-end proved check) — WIRING MET, EXECUTION
  REPLACED BY AC5b.** Live probe on a corpus program
  (`corpus/programs/dev/todo.skott` as `src/main.skott`):
  `skott "check my project in proved mode" --yes` reached the
  model, validated against the allow-list, and printed
  `preview: skott check my project --mode proved` — then, because
  the duty is `experimental`, printed the label + suggestion list
  and executed nothing (0 spawns, exit 0). The model's argv
  path token (`my project`) is also not the project file, so even
  a stable label would not have produced `skott check`'s result
  for this ask. The direct command
  `skott check src/main.skott --mode proved` on r38 (sandboxed,
  `SKOTT_COMPILER_TREE=/data/skott-run/e02s07/tree/rattle`,
  `nice -n 15`, unprivileged `skott`) exited **0** (clean proved
  check of the corpus program; log tail is the exit line only) —
  recorded for comparison; equality with the NL path is
  superseded by PREREG AC5b (experimental = execute nothing),
  not by a matching check result.
- **AC4 (determinism) — MET, raw artifact committed (cap
  round 2).** `jeeves/eval/runs/determinism-qwen2.5-1.5b-instruct.json`:
  5 runs of the dev ask `check my project in proved mode` at
  temperature 0 against the pinned GGUF (sha256 re-verified on
  r141 this round), server `--seed 42` recorded as the number
  `42`, prompt provenance as derived `promptSha256` — all 5
  runs returned the identical argv
  `["check","my project","--mode","proved"]`. Reproduce with
  `node jeeves/eval/check-determinism.mjs <endpoint> <outPath> --seed 42`
  (failure branches pinned by `check-determinism.test.mjs`).
  Note the reproduced argv is the model's (wrong-path) token
  sequence — AC4 claims only that it is identical across runs.
- **AC5 (fallback) — MET as specified.** Narrowed once, re-ran
  once (8/20), then labelled `experimental` with suggestion list
  and 0 spawns; `--help` carries the label. No third run.
- **AC6 (stock model, pinned digest, prompt-only) — MET,
  digest now runtime-bound (cap round 2).** Both run files
  record `modelDigest` `6a1a2eb6…e9407e` (sha256 re-verified on
  r141 this round against the GGUF file); no fine-tuned weights
  were present on either host. Binding sites:
  `nlCommandDutyLabelForModel` in `packages/jeeves/src/duty.ts`
  returns the pinned verdict label ONLY for the pinned model
  file (`isPinnedNlCommandModel`), downgrading any other
  configured model to `experimental`; `packages/cli/src/ask.ts`
  resolves its duty label through it; `decide()`'s
  `requirePinnedNlCommandModel` option refuses BEFORE any
  request on tag mismatch (used by both scorers). Scorer
  provenance is derived, not asserted: `score-heldout.mjs`
  imports digest/file/prompt from the built dist, fails on
  model-tag mismatch, and records `promptSha256` of
  `DECIDE_SYSTEM_PROMPT_BASE` (the two historical run files are
  unchanged raw evidence and keep their round-1
  `promptCommitSha` field).

## Cap round-2 status (AC1/AC3)

AC1 and AC3 remain **NOT MET** exactly as recorded above
(cap recount: free 15/20 + 1 violation, narrowed 8/20). Round 2
made no third held-out run and did not tune on held-out data.
Closure of AC1/AC3 is a MAIN decision, parked here explicitly:
record an accept-experimental override, or commission a new
pre-registered configuration cycle (one held-out run, >= 18/20,
0 violations, then live AC3 re-verification incl. exit equality
on failing programs before any stable promotion). Pending at
promotion (cap r2 LOW, class-guarded by `ask-duty.test.ts`):
the `jeevesNlCommandLabel` seam currently bypasses model
binding when set — no production caller sets it (census: src
hits only in ask.ts resolution + index.ts forwarding, tests
only) — bind it to the pinned model or remove it before any
stable flip.

## What would change the verdict

A future configuration (different prompt/decoding/model) would
need its own pre-registered single held-out run at >= 18/20 with
0 violations to promote the duty to `stable`; the label lives in
exactly one place (`NL_COMMAND_DUTY` + the verdict JSON + the
USAGE line) so promotion is a one-commit change once such a run
exists. Until then the experimental behaviour above is the
shipped behaviour.
