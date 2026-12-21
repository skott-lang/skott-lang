# Changelog

## BakedProof (E06-S03)

- `BakedProof` schema frozen at `schemaVersion: 1` with a JSON Schema
  snapshot under `packages/protocol/snapshots/` (`baked-proof.*`):
  sample id/source, `sourceSha256` over the normalised sample text,
  generated `.rt` hash + path, proved-check exit, diagnostics,
  `skott_audit_proof` findings, the tick list per contract line, and
  the stamp `{compilerRev, compilerSha256, skottVersion, edition,
  date, hostKernel}` written by `skott bake` to `proofs/<id>.json`.

## protocol-v1 (E02-S11)

- Frozen protocol v1 schemas with golden snapshots under
  `packages/protocol/snapshots/` (JSON Schema generated via zod
  `z.toJSONSchema`, example instances, and a hash manifest):
  `Diagnostic`, `SourceMapV1`, `SkottToml`, `CliEvent` and
  `CliResult`, each carrying `schemaVersion: 1`. Changing any of
  these schemas fails `pnpm --filter protocol test` until the
  snapshot is regenerated, `SCHEMA_VERSION` is bumped, the manifest
  hashes are updated and an entry naming the schema is added here.
- `SkottToml` is new and strict (unknown keys rejected, error names
  the key): optional `[project]`, `[language]`, `[compiler]`,
  `[remote]` (`host`, `runHost`, `dir`, `cpuset`), `[policy]`,
  `[audit] trusted`, and `[escalation] allow` sections, parsed by
  `parseSkottToml` in `@skott-lang/protocol`. `Job`,
  `PolicyDecision`, `AuditRecord`, `ErrorObject` and the MCP tool
  schemas are NOT frozen here (E03-S08).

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
