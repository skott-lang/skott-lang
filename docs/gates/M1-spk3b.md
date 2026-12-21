# M1 SPK3b gate — contract spike (E02-S01)

Compiler pin: rev `3237c1496bb7566637d2bacf51c67d8c984d4e56` (skott.toml
`[compiler]`). Host: r38 (`skott@192.168.1.40`, uid 1001), warm Bazel cache
under `/data/skott-run/skott-gate`. Command: `scripts/r38-gate.sh contracts`
(two steps per program: build `--unproved`, then prove; AS skott).

**GATE PASS** — 13/13 programs proved (bar: 10). Fallback "launch subset
without contracts, labelled" NOT triggered (AC5 input not needed).

Supersession note (2026-12-21, E07-S02 round 4): E02-S08 has landed —
`skott check --mode proved` now passes `proofs/` aux beside a source
and is the literal proved check for single-source programs (see
`docs/gates/M5-json-core.md` for the recorded run). The commands and
results recorded below stand as run at the time; new single-source
proves use the literal command.

## Per-program log

Every program was authored first as a hand-written `.rt`; the "Derived from"
column records the pinned REFERENCE.md section whose syntax idiom it uses —
the program itself (domain, names, body) is our own in each case.

| Program | Unproved | Proved | `.skott` twin token-equal | Derived from |
|---|---|---|---|---|
| c01_now_twice | pass | pass | equal | REFERENCE.md §Contracts (`&` view `x.now`), own program |
| c02_volume_up | pass | pass | equal | REFERENCE.md §Contracts (`&mut` `x.old`/`x.new` views), own program (volume domain) |
| c03_bool_true | pass | pass | equal | REFERENCE.md §Contracts (`Bool` written `b ≡ true`), own program |
| c04_and_times | pass | pass | equal | REFERENCE.md §Contracts (`×` conjunction), own program |
| c05_specs_inc | pass | pass | equal | REFERENCE.md §Contracts (`specs.X` reference), own program (`specs.inc` in own `specs/Lib.antt`) |
| c06_quantifier | pass | pass | diff (rejected surface: quantifier) | REFERENCE.md §Contracts clause syntax; `→` quantifier form, own program |
| c07_loop_down | pass | pass | equal | REFERENCE.md §A loop (invariant + measure fields), own program (countdown loop) |
| c08_named_split | pass | pass | equal | REFERENCE.md §Each clause (`ensures sum { result.0 + result.1 ≡ n }` idiom), own program (body `(n, 0)`) |
| c09_mut_add | pass | pass | equal | REFERENCE.md §Contracts (`&mut` old/new + `result`), own program |
| c10_bound_add | pass | pass | equal | REFERENCE.md §Each clause (`requires` bound + `result ≡ x + y` shape), own program |
| c11_model_score | pass | pass | diff (rejected surface: impl Model) | REFERENCE.md §Invariants and models (`impl Model` idiom; cf. the `Even` example), own program (Score points model) |
| c12_len_view | pass | pass | equal | REFERENCE.md §Contracts (`length xs.now`), own program |
| c13_types_limit | pass | pass | equal | REFERENCE.md §Contracts clause scope (`types.X` constants in clauses), own program |

Raw gate tail:

```
RESULT	c01_now_twice	PASS		equal	pass	pass
RESULT	c02_volume_up	PASS		equal	pass	pass
RESULT	c03_bool_true	PASS		equal	pass	pass
RESULT	c04_and_times	PASS		equal	pass	pass
RESULT	c05_specs_inc	PASS		equal	pass	pass
RESULT	c06_quantifier	PASS		diff: token 25: emitted "}" != expected "×"	pass	pass
RESULT	c07_loop_down	PASS		equal	pass	pass
RESULT	c08_named_split	PASS		equal	pass	pass
RESULT	c09_mut_add	PASS		equal	pass	pass
RESULT	c10_bound_add	PASS		equal	pass	pass
RESULT	c11_model_score	PASS		diff: token 0: emitted "struct" != expected "use"	pass	pass
RESULT	c12_len_view	PASS		equal	pass	pass
RESULT	c13_types_limit	PASS		equal	pass	pass
SUMMARY pass=13 rattle_accepted=13 total=13 bar=10
GATE PASS
```

Golden lowering (AC2): `node --test corpus/tools/test/contracts.test.ts`
prints `contract goldens token-equal: 11/13` (15 tests pass); the 2 unequal
twins are the subset's rejected-surface rows (quantifiers, impl Model).
Existing E01 gates re-run green in the same round: `pnpm build`,
`pnpm check:deps`, `pnpm -r --filter './packages/*' test`, and
`node --test corpus/tools/test/golden.test.ts` (13 pre-existing tests).

## Coverage table (AC6): gap row → program id

| Gap row | Status in subset | Program id(s) |
|---|---|---|
| `.now`/`.old`/`.new` views (`old`/`result`) | supported | c01_now_twice, c02_volume_up, c09_mut_add, c12_len_view |
| `self.field` model meaning | rejected | c11_model_score |
| `Bool` vs `≡ true` | supported | c03_bool_true |
| `×` vs `∧` | supported (`&&`→`×`); `∧` rejected | c04_and_times |
| `types.X`/`specs.X` references | supported | c05_specs_inc, c13_types_limit |
| Quantifiers | rejected | c06_quantifier |
| Loop invariants/measures | passthrough (`proofs/Invariants.antt`) | c07_loop_down |
| Named `ensures` in `requires` | supported | c08_named_split |
| `&mut` views | supported | c02_volume_up, c09_mut_add |
| Quantifier-free arithmetic bound | supported | c10_bound_add |

One-line sample per rejected construct: `corpus/contracts/rejected-samples.md`
(quantifier, self.field model meaning, `∧` spelling, bare-Bool proposition).

Frozen subset: `docs/contract-subset.md`, tagged `contract-subset-v1`
(v1.1 fix round tagged `contract-subset-v1.1`).

## E02-S06 AC1 re-run — package transpiler output on r38

`scripts/r38-gate.sh contracts` now transpiles each `.skott` twin with the
PACKAGE transpiler (`packages/transpiler/src/cli.ts`, synced to
`corpus-sync/pkg-transpiler-src`) and builds/proves THAT output (unproved
then proved); token-equality vs the hand-written `.rt` stays informational.

```
RESULT	c01_now_twice	PASS	equal	pass	pass
RESULT	c02_volume_up	PASS	equal	pass	pass
RESULT	c03_bool_true	PASS	equal	pass	pass
RESULT	c04_and_times	PASS	equal	pass	pass
RESULT	c05_specs_inc	PASS	equal	pass	pass
RESULT	c06_quantifier	PASS	diff: token 25: emitted "}" != expected "×"	pass	pass
RESULT	c07_loop_down	PASS	equal	pass	pass
RESULT	c08_named_split	PASS	equal	pass	pass
RESULT	c09_mut_add	PASS	equal	pass	pass
RESULT	c10_bound_add	PASS	equal	pass	pass
RESULT	c11_model_score	FAIL	prove	diff: token 0: emitted "#" != expected "use"	pass	fail
RESULT	c12_len_view	PASS	equal	pass	pass
RESULT	c13_types_limit	PASS	equal	pass	pass
SUMMARY pass=12 rattle_accepted=12 total=13 bar=10
GATE PASS
```

12/13 package outputs pass unproved+proved (bar: >=9 of 10). The one
failure is c11_model_score at the prove step: its twin is deliberately
weaker (the rejected `impl Model`/`self.field` row — no model surface to
state `result ≡ self.now`), so it builds unproved but cannot prove `main`;
the hand-written `.rt` original still proves (13/13 in the spike table
above).

### E02-S06 round 2 (cap fix wave, 2026-12-21)

Three cap findings closed; two temporary twins were added for the live
runs and removed afterwards (corpus/contracts back to the 13 above).

1. View postfix on non-atomic args (emitter): `old(x + 1)` now lowers to
   `(x + 1).old`, `old(specs.Inc(x))` to `(specs.inc x).old` (goldens in
   contracts.test.ts). Live r38 (temp twin c98_tmp_parenview, since
   removed): package output token-equal to hand .rt, unproved build PASS,
   prove FAIL with the loud AnTT error `` `.old` projects from a record,
   but this has type `ℕ` `` (x3, covering binary and call args) — `.old`
   views project from refs/records, so a ℕ compound has no provable form;
   crucially it now fails loudly instead of silently proving
   `x + 1.old` / `specs.inc x.old`.
2. Bare-Bool T004 evaded by parens: `ensures (result);` / `((true))` now
   rejected SKOTT-T004 (parser unwraps paren nodes before the check;
   cases in contracts.test.ts AC3 row 3, plus `(result == true)` positive
   control).
3. Transpile-fail branch exercised live (temp twin c99_tmp_failpath with
   a T004-failing .skott and a hand .rt that builds and proves):
   `RESULT c99_tmp_failpath FAIL transpile transpile-fail pass pass`
   — headline FAIL at step=transpile. The first live run also exposed
   the contracts block overwriting step=transpile with a later prove
   failure; fixed to first-failing-step-wins and re-verified
   (step=transpile with prove also failing). scripts/r38-gate.test.sh
   section 11 greps are static pins; this live run is the branch evidence.

### E02-S06 round 3 (diagnostic-code collision, 2026-12-21)

On merge to main, the contract-subset codes collided with E02-S04's
T001-T004 (break value / unterminated rt{} / namespace / rt{} position).
One code must mean one thing: the four contract rejections moved to
their own range — row 6 quantifiers SKOTT-T010, row 2 self.field
SKOTT-T011, row 4 ∧ SKOTT-T012, row 3 bare Bool SKOTT-T013 — in the
single registry `packages/transpiler/src/diagnostics.ts` (both features
import it; `test/diagnostics.test.ts` pins uniqueness). The round-2
evidence above cites the then-current bare-Bool code SKOTT-T004; read
SKOTT-T013 today. No behaviour change beyond the code strings.
