# Changelog

## grammar-v1 (E02-S03)

- Grammar coverage table published at `docs/grammar-coverage.md`, generated
  from the parser `PRODUCTIONS` registry (`pnpm --filter transpiler gen-table`);
  one row per production with status lowered/passthrough/rejected.
- Alias policy frozen: Rust spellings `|a|`, `&T`, `->`, `struct`, `use` are
  rejected with `SKOTT-T1xx` diagnostics (span included); `match` passes
  through; the owned receiver is the single form `own fn Name(this, ...)`.
- Held-out corpus: 16/16 programs token-equal to the upstream originals
  (baseline reads 16). Constructs lowered per the table include `mut self`
  receivers, `where` clauses, `[elem; len]` array repeats and literal array
  lengths, closure patterns, unit structs, and numeric length consts.
- Grammar edition `0.1` pinned in `skott.toml [language]` (distinct from
  `compiler.rev`); any other edition is a CLI usage error (exit 2).

Later grammar changes require a new tag (`grammar-v2`, ...) and a new entry
here.
