# M0 gate SPK4 — failing-build corpus and diagnostics parser (E01-S06)

SPK4: PASS

Compiler: anthropics/rattle rev `3237c1496bb7566637d2bacf51c67d8c984d4e56`
(`skott.toml [compiler]`), built on r38 and run as user `skott`
(Bazel `--output_user_root` under `/data/skott-run/skott-gate`, warm cache;
same remote-run mechanics as `scripts/r38-gate.sh`).

## Corpus (committed before any parser code)

Commit order (AC1/AC7/AC9, verified with `git log --diff-filter=A`):
`docs/diagnostic-classes.md` first, then `corpus/failing/` +
`corpus/failing-heldout/`, then `packages/compiler-adapter/src/parsers/`.

- `corpus/failing/`: 30 dev failing builds (10 dev programs × 3), each a
  line-level edit script `{file,line,old,new}` against the cached original
  (`edit.json`), verbatim compiler text (`compiler.txt`), injected-defect
  description (`defect.md`), and `expected.json {code,file,line,column,columnUnit}`.
  No modified Rattle source is committed (edit scripts only; no `.rt` files).
  Labels come from the injected defect and the compiler text, never from
  parser output. Coordinates are `.rt` coordinates only.
- `corpus/failing-heldout/`: 10 held-out failing builds, frozen in the same
  corpus commit and never used to write or tune the parser.
- Per-class counts (printed by `node scripts/check-failing-corpus.mjs`):
  parse 8, type/borrow 10, proof-obligation 6, build/link 6 (dev; quota ≥5
  each, ≥3 per program). Held-out: parse 2, type/borrow 3, proof-obligation 3,
  build/link 2.

## Rates (`pnpm --filter @skott-lang/compiler-adapter test`)

- dev rate: 30/30 = 100.0% (bar ≥90% classified with the right `.rt` file and line)
- dev spanned-only rate: 28/28 = 100.0% (only cases where the compiler reported a span)
- dev strict rate (spanless=fail): 28/30 = 93.3% (cap recount; still ≥90%)
- held-out rate: 10/10 = 100.0% (reported separately, never merged)
- held-out spanned-only rate: 9/9 = 100.0%
- held-out strict rate (spanless=fail): 9/10 = 90.0%
- goal extracted: 9/9 proof-failure cases

Correct = a diagnostic with the expected code, `.rt` file, and line. The
three spanless link-step cases (`main` renamed) have `line: null` in
`expected.json`: the compiler reports no span, and the taxonomy
(`docs/diagnostic-classes.md`) defines the parser anchor `src/main.rt:1:1`.

## Column unit (AC8)

columnUnit: codepoint

Measured on r38 with a type error injected on the line
`            Token::Plus => { let _s = "≡𝄞"; left + true },`
(the line contains `≡`, U+2261, and the astral `𝄞`, U+1D11E). The compiler
reported `true` at column 52: the codepoint column. The UTF-16 column would
be 53 and the byte column 57, so the unit is neither of those. This unit
feeds `toUtf16Col` (protocol, E01-S02 AC7) and E02-S09.

## Fallback (AC6)

Not triggered (SPK4 PASS). Had the dev rate missed the 90% bar, the fallback
recorded here would be: carry a `--json` patch in `patches/`, offer it to
openrattleorg after M2 (AMEND input).

## Parser

`parseDiagnostics(rev, text)` in `packages/compiler-adapter` dispatches on
the rev prefix to `src/parsers/3237c149.ts`. Unknown text (incl. an
error-shaped unknown block) → `RATTLE-UNCLASSIFIED` with `raw` = the full
verbatim input text (exact bytes incl. preamble/trailer/trailing newline);
classified diagnostics keep their exact input slice, and the classified
raws partition the input (preamble + block segments incl. trailer), so no
input text is dropped. If a codepoint column cannot be converted to UTF-16
against the captured snippet, the diagnostic is kept with placeholder
column 1 plus a `hint` recording the native column and `columnUnit`
(codepoint) and a server-side warning — the native number is never emitted
as if it were UTF-16. Unknown rev → raw pass-through plus a warning
naming the rev; proof-failure blocks populate `goal.text` from the first
`goal …` line.
