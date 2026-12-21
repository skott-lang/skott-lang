/**
 * Light version constants (E02-S10 cold start): importing this module
 * pulls in nothing heavy (no zod schemas, no transpiler), so the
 * `version` fast path in `bin.ts` can answer without loading them.
 *
 * `SCHEMA_VERSION` duplicates the protocol literal on purpose (the
 * transpiler does the same); a cli test asserts equality with
 * `@skott-lang/protocol`'s `SCHEMA_VERSION` so the two can never drift.
 */
export const SKOTT_VERSION = "0.1.0" as const;
export const SCHEMA_VERSION = 1 as const;
