# M1 SPK3b gate — contract spike (E02-S01)

Compiler pin: rev `3237c1496bb7566637d2bacf51c67d8c984d4e56` (skott.toml
`[compiler]`). Host: r38 (`skott@192.168.1.40`, uid 1001), warm Bazel cache
under `/data/skott-run/skott-gate`. Command: `scripts/r38-gate.sh contracts`
(two steps per program: build `--unproved`, then prove; AS skott).

**GATE PASS** — 12/12 programs proved (bar: 10). Fallback "launch subset
without contracts, labelled" NOT triggered (AC5 input not needed).

## Per-program log

| Program | Unproved | Proved | `.skott` twin token-equal |
|---|---|---|---|
| c01_now_twice | pass | pass | equal |
| c02_old_bump | pass | pass | equal |
| c03_bool_true | pass | pass | equal |
| c04_and_times | pass | pass | equal |
| c05_specs_inc | pass | pass | equal |
| c06_quantifier | pass | pass | diff (rejected surface: quantifier) |
| c07_loop_down | pass | pass | equal |
| c08_named_split | pass | pass | equal |
| c09_mut_add | pass | pass | equal |
| c10_bound_add | pass | pass | equal |
| c11_model_tally | pass | pass | diff (rejected surface: impl Model) |
| c12_len_view | pass | pass | equal |

Raw gate tail:

```
RESULT	c01_now_twice	PASS		equal	pass	pass
RESULT	c02_old_bump	PASS		equal	pass	pass
RESULT	c03_bool_true	PASS		equal	pass	pass
RESULT	c04_and_times	PASS		equal	pass	pass
RESULT	c05_specs_inc	PASS		equal	pass	pass
RESULT	c06_quantifier	PASS		diff: token 25: emitted "}" != expected "×"	pass	pass
RESULT	c07_loop_down	PASS		equal	pass	pass
RESULT	c08_named_split	PASS		equal	pass	pass
RESULT	c09_mut_add	PASS		equal	pass	pass
RESULT	c10_bound_add	PASS		equal	pass	pass
RESULT	c11_model_tally	PASS		diff: token 0: emitted "struct" != expected "use"	pass	pass
RESULT	c12_len_view	PASS		equal	pass	pass
SUMMARY pass=12 rattle_accepted=12 total=12 bar=10
GATE PASS
```

Golden lowering (AC2): `node --test corpus/tools/test/contracts.test.ts`
prints `contract goldens token-equal: 10/12` (14 tests pass); the 2 unequal
twins are the subset's rejected-surface rows (quantifiers, impl Model).
Existing E01 gates re-run green in the same round: `pnpm build`,
`pnpm check:deps`, `pnpm -r --filter './packages/*' test`, and
`node --test corpus/tools/test/golden.test.ts` (13 pre-existing tests).

## Coverage table (AC6): gap row → program id

| Gap row | Status in subset | Program id(s) |
|---|---|---|
| `.now`/`.old`/`.new` views (`old`/`result`) | supported | c01_now_twice, c02_old_bump, c09_mut_add, c12_len_view |
| `self.field` model meaning | rejected | c11_model_tally |
| `Bool` vs `≡ true` | supported | c03_bool_true |
| `×` vs `∧` | supported (`&&`→`×`); `∧` rejected | c04_and_times |
| `types.X`/`specs.X` references | supported `specs.X`; `types.X` passthrough | c05_specs_inc |
| Quantifiers | rejected | c06_quantifier |
| Loop invariants/measures | passthrough (`proofs/Invariants.antt`) | c07_loop_down |
| Named `ensures` in `requires` | supported | c08_named_split |
| `&mut` views | supported | c02_old_bump, c09_mut_add |
| Quantifier-free arithmetic bound | supported | c10_bound_add |

One-line sample per rejected construct: `corpus/contracts/rejected-samples.md`
(quantifier, self.field model meaning, `∧` spelling, bare-Bool proposition).

Frozen subset: `docs/contract-subset.md`, tagged `contract-subset-v1`.
