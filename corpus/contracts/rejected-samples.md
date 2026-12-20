# Rejected-construct one-line samples (E02-S01 / SPK3b, AC6)

One line per construct `docs/contract-subset.md` marks `rejected` in `.skott`
surface syntax. Each line is data-driven: a proving `.rt` program under
`corpus/contracts/` uses the real Rattle form, and its `.skott` twin shows the
weaker readable form instead.

- quantifiers: `ensures { result ≡ 3 × ((j : ℕ) → j < result → j ≤ 2) }` (c06_quantifier)
- self.field model meaning: `ensures { result ≡ self.now }` under `impl Model for Score` (c11_model_score)
- ∧ conjunction spelling: `requires { x ≤ 10 ∧ y ≤ 10 }` — write `x <= 10 && y <= 10` (c04_and_times)
- bare Bool as a proposition: `ensures { result }` for a `bool` result — write `result == true` (c03_bool_true)
