# E03-S09 gate — diagnostics parser hardening on the full failing corpus

Compiler pin: rev `3237c1496bb7566637d2bacf51c67d8c984d4e56` (`skott.toml
[compiler]`). Real compiler output captured on r38 (`skott@192.168.1.40`, as
user `skott`, `nice -n 15 taskset -c 0-23`, tree
`/data/skott-run/skott-gate/work/src/rattle`, warm Bazel cache under
`/data/skott-run/skott-gate/bazel-root`) by
`scripts/gen-skott-injected-corpus.mjs`, then committed as fixtures so the
tests run offline.

## Corpus

- `corpus/failing/` — 30 M0 defect-injected `.rt` builds (pre-existing).
- `corpus/failing-heldout/` — 10 M0 held-out builds (pre-existing), frozen
  for this story in `corpus/failing-heldout/FREEZE.sha256` (40 files)
  **before any parser change in this story**; the test verifies every hash
  before parsing. Baseline re-run with the pre-story parser:
  held-out 10/10, dev 30/30, goal 9/9. Parser changes below were derived
  from the dev corpus and the new r38 captures only; the held-out set was
  re-run once after the changes (10/10) and not tuned against.
- `corpus/failing/skott-<id>/` — 24 new injected `.skott` errors (deterministic
  (moved from `corpus/failing-skott/` by E02-S09 AC3; partition by
  `expected.origin === "skott"`)
  fixed table in the generator; no RNG): 5 parse (verbatim `rt {}` blocks
  rejected by the rattle front end), 12 type/borrow, 6 proof (contract
  twins c01–c06, proved builds), 1 link (spanless). Each case stores
  `edit.json` (source + line edits), verbatim `compiler.txt`, `defect.md`,
  and `expected.json` whose `.skott` line is the compiler span mapped
  through the protocol source map (`mapDiagnostic`) — never parser output.
  AC1 coordinates: `.rt` file+line for the 30+10 M0 cases, `.skott`
  file+line after `mapDiagnostic` for the 24 injected cases (the one
  spanless link case is code-only, same convention as M0). E02-S09
  later added `tokenLine/tokenStartCol/tokenEndLine/tokenEndCol`
  (UTF-16, end-exclusive range of the replacement text) to each
  injected `expected.json` and re-derived six `.skott` lines whose
  multi-line-chunk source-map segments were corrected in the emitter.

## Rates (`pnpm --filter compiler-adapter test`)

- AC1 combined: `failing corpus rate: 54/54 = 1.0000` (rt 30/30, skott
  24/24) — bar ≥0.90 over ≥50 cases.
- AC2 held-out: `held-out rate: 10/10 = 1.0000` — bar ≥0.80, reported
  separately, never merged.
- AC4: `goal extracted 15/15` (9 M0 proof cases + 6 new proved-contract
  cases).

## Parser changes (from the new captures, generic patterns)

- Proof: `has goals that its tactic doesn't prove` (proved builds) now
  classifies as `RATTLE-PROOF-OBLIGATION` alongside the M0
  `has goals that proofs/ doesn't answer` phrasing (closes the E02-S07
  AC6 observation). Goal extraction already reads the `goal …` lines in
  these blocks.
- Type/borrow markers added from captures: `has no method \`x\` in scope`,
`has no visible field \`x\``, `this call takes N arguments, but has M`,
`does not implement …`.
- AC3 hints: `packages/compiler-adapter/src/parsers/hints.ts` is a
  per-class table; every classified diagnostic's `hint` is that table's
  entry (the column-conversion fallback prepends its factual note). A
  test asserts no model/provider import exists in the parsers directory.

## Verification

```
pnpm --filter @skott-lang/compiler-adapter test
node scripts/check-failing-corpus.mjs   # M0 quotas still met
```
