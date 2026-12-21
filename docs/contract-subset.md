# Contract subset v1 (E02-S01 / SPK3b)

Frozen by the SPK3b spike: 13 hand-written `.rt` programs under
`corpus/contracts/<id>/` (authored first from the pinned REFERENCE.md contract
syntax, rev `3237c1496bb7566637d2bacf51c67d8c984d4e56`, none copied from
upstream tests), each proved on r38 (`scripts/r38-gate.sh contracts`, on the
default `auto` tactic), plus `.skott` twins lowered by the spike emitter in
`corpus/tools/`. 11 of 13 twins are token-equal to the hand-written `.rt`;
the two unequal twins are exactly the `rejected` surface rows below.
Evidence: `docs/gates/M1-spk3b.md`. One-line samples for every `rejected`
construct: `corpus/contracts/rejected-samples.md`.

Readable `.skott` contract surface: `requires <expr>;` / `ensures [name:] <expr>;`
after the signature. Operator lowering in clauses: `==`→`≡`, `!=`→`≢`,
`&&`→`×`, `||`→`⊎`, `<=`→`≤`, `>=`→`≥`; calls lower to AnTT application
(`f(a, b)` → `f a b`); `result` is the return value.

| # | Gap row | Status | Example (`.skott` → `.rt`) | Programs |
|---|---|---|---|---|
| 1 | `.now`/`.old`/`.new` views; `old`/`result` | supported | `ensures result == now(x) + now(x);` → `ensures { result ≡ x.now + x.now }`; `old(n)`/`new(n)` → `n.old`/`n.new`; bare `x.old` field spelling also lowers | c01_now_twice, c02_volume_up, c09_mut_add, c12_len_view |
| 2 | `self.field` model meaning | rejected | No `impl Model`/ghost surface syntax; `ensures { result ≡ self.now }` (model value) cannot be written — twin reads the plain field `this.Points` (SKOTT-T011) | c11_model_score |
| 3 | `Bool` vs `≡ true` | supported | Bool results compare by equality: `ensures result == true;` → `ensures { result ≡ true }`. Bare `Bool` as a proposition is rejected (SKOTT-T013) | c03_bool_true |
| 4 | `×` vs `∧` | supported | `&&` lowers to AnTT `×`: `requires x <= 10 && y <= 10;` → `requires { x ≤ 10 × y ≤ 10 }`. The `∧` spelling is rejected (SKOTT-T012) | c04_and_times |
| 5 | `types.X`/`specs.X` references | supported | `ensures result == specs.Inc(x);` → `ensures { result ≡ specs.inc x }` (definition in `specs/Lib.antt`); `ensures result == types.LIMIT;` → `ensures { result ≡ types.LIMIT }` (constant `LIMIT` in the program) | c05_specs_inc, c13_types_limit |
| 6 | Quantifiers | rejected | No quantifier surface syntax; `((j : ℕ) → j < result → j ≤ 2)` exists only in the hand-written `.rt` (SKOTT-T010) | c06_quantifier |
| 7 | Loop invariants/measures | passthrough | No `.skott` surface syntax; the invariant + measure live in `proofs/Invariants.antt`: `loop-k = λ now. now.k ≤ now.n; loop-k-measure = λ now. now.k;` | c07_loop_down |
| 8 | Named `ensures` usable from `requires`/callers | supported | `ensures sum: result.0 + result.1 == n;` → `ensures sum { result.0 + result.1 ≡ n }`; callers get `.ensures.sum` facts | c08_named_split |
| 9 | `&mut` views | supported | `ensures new(x) == result;` / `requires old(x) + d < 256;` → `ensures { x.new ≡ result }`, `requires { x.old + d < 256 }` | c02_volume_up, c09_mut_add |
| 10 | Quantifier-free arithmetic bound | supported | `requires x + y < 256; ensures result == x + y;` → `requires { x + y < 256 }`, `ensures { result ≡ x + y }` | c10_bound_add (also c04) |

Notes:

- Row 1 is the `old`/`result` mapping of E02-S06 AC4: `old(e)` → `e.old`,
  `result` → `result`, plus the subset's symmetric `new(e)` → `e.new` and
  `now(e)` → `e.now` call forms.
- Row 7 `passthrough` means the construct bypasses `.skott` entirely (the
  `.skott` twin is token-equal because `proofs/Invariants.antt` is not part
  of `main.rt`); E02-S02+ may later grow surface syntax for it.
- Row 5 both arms proved: `specs.inc` (c05) and `types.LIMIT` (c13, added in
  v1.1). `types.X` is clause-only syntax; code writes the constant directly.
- Rejection codes (one code = one meaning, registry
  `packages/transpiler/src/diagnostics.ts`): row 6 quantifiers SKOTT-T010,
  row 2 self.field SKOTT-T011, row 4 `∧` SKOTT-T012, row 3 bare Bool
  SKOTT-T013. The T001-T004 range belongs to E02-S04 (break value,
  unterminated/unsupported `rt{}`, file-scoped namespace).

## Changelog

- contract-subset-v1.1 (cap fix round): row 5 `types.X` proved by new program
  c13_types_limit (status passthrough → supported); c02 and c11 reworked into
  clearly own programs (c02_volume_up, c11_model_score) with per-program
  provenance in `docs/gates/M1-spk3b.md`.
