// Single registry of every SKOTT-Txxx diagnostic code (E02-S06 round 3,
// after a T001-T004 collision between E02-S04 and the contract subset).
// One code means exactly one thing: every throw/warning site in
// packages/transpiler/src imports its code from here, and
// test/diagnostics.test.ts fails if a code literal appears anywhere else
// or if two meanings ever share one code.
export const DIAGNOSTIC_CODES = {
  // E02-S04 grammar rejections (T001-T004).
  BREAK_VALUE: "SKOTT-T001",
  RT_UNTERMINATED: "SKOTT-T002",
  NAMESPACE_SCOPE: "SKOTT-T003",
  RT_POSITION: "SKOTT-T004",
  // Frozen contract-subset rejections (E02-S06, docs/contract-subset.md).
  CONTRACT_QUANTIFIER: "SKOTT-T010",
  CONTRACT_SELF_FIELD: "SKOTT-T011",
  CONTRACT_AND_SPELLING: "SKOTT-T012",
  CONTRACT_BARE_BOOL: "SKOTT-T013",
  // Alias-spelling rejections (docs/grammar-coverage.md rows).
  MATCH_ALIAS_RESERVED: "SKOTT-T101",
  PIPE_CLOSURE: "SKOTT-T102",
  AMP_TYPE: "SKOTT-T103",
  ARROW_RETURN: "SKOTT-T104",
  STRUCT_KEYWORD: "SKOTT-T105",
  USE_KEYWORD: "SKOTT-T106",
  RECEIVER_BARE_THIS: "SKOTT-T110",
  OWN_RECEIVER: "SKOTT-T111",
  RECEIVER_RUST_SELF: "SKOTT-T112",
  RECEIVER_REF_THIS: "SKOTT-T113",
  RECEIVER_MUT_STATIC_THIS: "SKOTT-T114",
  // Warnings and emitter failures.
  MACRO_CAPTURED_NAME: "SKOTT-T201",
  CONTRACT_DROPPED: "SKOTT-T900",
  // A `using "<path>.rt";` import whose file cannot be staged into the
  // generated output/crate (missing, unreadable, absolute, or escaping
  // the root it is resolved against). Span = the `using` line.
  RT_IMPORT_FILE: "SKOTT-T901",
} as const;

export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[keyof typeof DIAGNOSTIC_CODES];
