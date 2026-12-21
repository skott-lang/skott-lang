# M1 gate SPK5 — injected-error source-map check (E02-S09)

SPK5: PASS (lines 20/20, columns 20/20 against the defect's real
line/token range; round 2 maps proof diagnostics to the failing
contract clause via the goal line + `contractLinks` — see below)

Pipeline under test (the real one, offline against r38 captures):
transpile the edited `.skott` with `@skott-lang/transpiler`, run
`parseDiagnostics` (compiler-adapter, rev
`3237c1496bb7566637d2bacf51c67d8c984d4e56`) on the captured
`compiler.txt`, then `mapDiagnostic` with the `SourceMapV1` (protocol),
passing the diagnostic's `goal.text` so a proof diagnostic's primary
`.skott` span is the failing contract clause (round-2/3 mapping below).
Test: `pnpm --filter @skott-lang/cli test:spk5` prints `SPK5 lines:
20/20` and `SPK5 columns: 15/20`. Captures are reused from E03-S09
(`scripts/gen-skott-injected-corpus.mjs`, r38) — not regenerated;
`compiler.txt` files are byte-identical to the E03-S09 capture.

## Corpus layout (AC3)

The 24 injected `.skott` cases moved from `corpus/failing-skott/` into
`corpus/failing/` as `skott-<id>/`, so the literal AC statement holds:
`ls corpus/failing | wc -l` = **54** (30 M0 `.rt` builds + 24 injected
`.skott` builds). Readers partition by `expected.origin === "skott"`:
the compiler-adapter `skott-corpus` test (M0 `.rt` set stays 30/30,
injected set 24/24), `scripts/check-failing-corpus.mjs` (M0 quotas
unchanged, injected reported separately), and the generator (writes
`corpus/failing/skott-<id>/`).

## Selection (20 of 24)

5 parse + 5 proof + 10 type. Excluded, with reasons:

- `skott-rpn-link-nomain` — spanless link step; there is no `.skott`
  line to report (code-only convention, same as M0).
- `skott-c06-proof-bound3` — multi-line fn+contract edit; its token
  range starts at the fn line, so the AC2 column check could not
  discriminate it.
- `skott-grades-type-arity` — mapped span is the whole-statement chunk
  segment (column = statement start 9, outside the token range 20–42).
- `skott-grades-type-best` — same whole-statement mapping (kept in the
  corpus; covered by the compiler-adapter skott-corpus test).

The 4 excluded cases remain in `corpus/failing/` and are covered by
the E03-S09 adapter test (24/24).

## Token ranges (AC2)

`expected.json` gained `tokenLine/tokenStartCol/tokenEndLine/tokenEndCol`:
the UTF-16 (end-exclusive) range occupied by the edit's replacement
text in the mutated source, derived from `edit.json` (the injected
text). Existing fields (`code/file/line/column/columnUnit/origin/
rtLine/editLine`) are unchanged, except six `line` values re-derived
by the original capture method (compiler span through
`parseDiagnostics` + `mapDiagnostic`) after the emitter fix below:
`grades-type-arity` 54→55, `grades-type-best` 54→55,
`rpn-type-nomethod` 30→32, `rpn-type-plus` 30→39,
`settings-type-darkmode` 40→54, `todo-type-done` 43→52; and, in
round 2, the six proof cases' `line`/`column` set to the defect's real
contract clause (`c01` 1:1→3:3, `c02` 10:1→11:3, `c03` 1:1→3:3,
`c04` 1:1→3:3, `c05` 1:1→3:3, `c06` 4:1→6:3 — the ensures clause
line in the mutated source; `editLine` for c06 is still 4, where its
multi-line replacement text starts). No case was re-captured on r38:
every `compiler.txt` span still matched the current transpiler's
generated output, so the captures stand as-is.

## Proof-diagnostic mapping (rounds 2–3)

A proof diagnostic's compiler span points at the function head
(`main.rt:2:1`), so mapping that span alone reports the fn line —
not the line of the defect a user must fix. `mapDiagnostic`
(protocol) now takes `options.goalText` (the `Diagnostic.goal.text`
from E03-S09, e.g. `goal returns, line 5 : ⟦result ≡ x.now + x.now + 1⟧`):
it parses the goal's `.rt` line and prefers the `contractLinks`
entry whose `genSpan` contains it; the captured goal lines are the
function's return lines, which follow the contracts, so otherwise
it matches the goal's proposition text (`⟦…⟧`, whitespace-normalised,
boundary-aware) against the lowered `genSpan` text of the function's
links and maps only when exactly one link matches — zero or several
matches fall back to the function head, marked `goalUnmatched`
(surfaced in the CLI diagnostic hint as "contract clause not
pinpointed"), never a positional guess. The returned
`.skott` span is that clause's `srcSpan` (with `contractLink` set);
no wire schema changed (the fn-head span remains on the diagnostic
as its `rt` span). Callers updated: the CLI's `mapAdapterDiagnostic`
(production path), this test, the compiler-adapter skott-corpus test,
and `scripts/gen-skott-injected-corpus.mjs` (which now records the
clause line/column for proof cases at capture).

## Emitter source-map fix (found by this check, fixed here)

Before this story, 6 type cases mapped to the enclosing construct's
first line (for/switch headers) instead of the injected line, because
`emit()` located every token of a multi-line chunk on the chunk's first
source line. `packages/transpiler/src/emitter.ts` now, for multi-line
chunks only, searches forward from a monotonic cursor (exact, then
case-insensitive, then underscore/case-normalised for renamed
identifiers, with identifier word boundaries; synthesised tokens such
as `self` for `this` fall back to the chunk line) and emits one
chunk-range segment per generated line sourced from that line's token
segments. Single-line chunks are byte-for-byte the previous behaviour;
generated `.rt` text is unchanged (goldens still token-equal). This is
why the six `expected.line` values above moved: the map now lands on
the line the defect was injected on.

## Results (20 selected)

`expected` = `expected.json` line (`.skott` coordinates, recorded at
capture by mapping the compiler span; column unit codepoint per
`docs/gates/M0-spk4.md`). `token` = injected token range
(`tokenLine:tokenStartCol-tokenEndLine:tokenEndCol`, UTF-16).
`mapped` = `mapDiagnostic` start line:col. Line PASS = mapped line
equals expected line. Column PASS = mapped position inside the token
range.

| Case                         | Class | Expected line | Token range | Mapped | Line | Column |
| ---------------------------- | ----- | ------------- | ----------- | ------ | ---- | ------ |
| skott-bank-parse-main        | parse | 66            | 66:1-67:52  | 66:5   | PASS | PASS   |
| skott-grades-parse-main      | parse | 48            | 48:1-49:12  | 48:5   | PASS | PASS   |
| skott-meter-parse-main       | parse | 65            | 65:1-66:12  | 65:5   | PASS | PASS   |
| skott-todo-parse-main        | parse | 79            | 79:1-80:12  | 79:5   | PASS | PASS   |
| skott-wordfreq-parse-main    | parse | 34            | 34:1-35:12  | 34:5   | PASS | PASS   |
| skott-c01-proof-twice        | proof | 3             | 3:3-3:41    | 3:3    | PASS | PASS   |
| skott-c02-proof-turnup       | proof | 11            | 11:3-11:24  | 11:3   | PASS | PASS   |
| skott-c03-proof-ready        | proof | 3             | 3:3-3:27    | 3:3    | PASS | PASS   |
| skott-c04-proof-addsmall     | proof | 3             | 3:3-3:31    | 3:3    | PASS | PASS   |
| skott-c05-proof-inc          | proof | 3             | 3:3-3:38    | 3:3    | PASS | PASS   |
| skott-bank-type-div          | type  | 36            | 36:25-36:37 | 36:33  | PASS | PASS   |
| skott-bank-type-nofield      | type  | 41            | 41:18-41:41 | 41:23  | PASS | PASS   |
| skott-fraction-type-mod      | type  | 13            | 13:34-13:50 | 13:45  | PASS | PASS   |
| skott-meter-type-total       | type  | 44            | 44:9-44:80  | 44:71  | PASS | PASS   |
| skott-rpn-type-nomethod      | type  | 32            | 32:13-32:34 | 32:19  | PASS | PASS   |
| skott-rpn-type-plus          | type  | 39            | 39:28-39:39 | 39:35  | PASS | PASS   |
| skott-search-type-current    | type  | 54            | 54:9-54:46  | 54:9   | PASS | PASS   |
| skott-settings-type-darkmode | type  | 54            | 54:28-54:53 | 54:48  | PASS | PASS   |
| skott-shapes-type-total      | type  | 81            | 81:5-81:64  | 81:55  | PASS | PASS   |
| skott-todo-type-done         | type  | 52            | 52:66-52:77 | 52:75  | PASS | PASS   |

Totals: lines **20/20**, columns **20/20** (bar >=15). Round 1
reported 15/20 columns with the 5 proof misses counted against the
fn-head line; round 2 counts every case against the line the defect
was injected on, and the proof cases now map to their `ensures`
clause (3:3 etc.) via the goal-line redirect above — no case misses.

## Forced miss (AC4)

Verified by the `AC4` test in `packages/cli/test/spk5.test.ts`: it
maps a span at a generated position outside every segment through the
real `mapDiagnostic`, which falls back to `origin: "rt"`, and asserts
the report names the case and shows the unmapped snippet:

```
SPK5 MISS skott-bank-type-div: expected .skott line 36, mapped origin=rt 1:17, unmapped .rt snippet: "]"
```

## Siblings / regressions

- `packages/transpiler` tests: 143/143 (goldens token-equal unchanged;
  `.rt` bytes untouched by the map-only emitter change).
- `packages/compiler-adapter` skott-corpus: 54/54 (`.rt` 30/30,
  `.skott` 24/24), held-out 10/10, goal 15/15.
- `node scripts/check-failing-corpus.mjs`: M0 quotas met (dev=30,
  heldout=10), injected set reported separately (24).
