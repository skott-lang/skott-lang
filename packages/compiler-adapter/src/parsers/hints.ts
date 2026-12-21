/**
 * Per-class repair hints for Rattle diagnostics (E03-S09 AC3).
 *
 * This table is the ONLY source of `Diagnostic.hint` repair text for
 * classified diagnostics: hints are fixed strings keyed by diagnostic
 * code, never model-generated (no model import exists in this directory,
 * enforced by a test). The column-conversion fallback in the parser
 * prepends its own factual note (native column + unit) and then appends
 * the class hint from here.
 */
export const CLASS_HINTS = {
  "RATTLE-PARSE":
    "syntax error: fix the token stream at the caret (missing or unexpected token); the rest of the file usually parses once this is fixed",
  "RATTLE-TYPE-BORROW":
    "type/borrow error: make the expression's type (or borrow) match what the context requires — check the expected vs found types at the caret",
  "RATTLE-PROOF-OBLIGATION":
    "unproved obligation: the goal after `goal` is not answered by the tactic/proofs — strengthen the proof, add a hypothesis the goal needs, or weaken the contract",
  "RATTLE-BUILD-LINK":
    "build/link error: fix the crate shape at the caret (duplicate/missing/mis-shaped definition, main must be at the crate root with no parameters)",
  "RATTLE-UNCLASSIFIED":
    "unclassified compiler output: read the raw compiler text; no repair hint is known for this shape yet",
} as const;

export type ClassHintCode = keyof typeof CLASS_HINTS;

/** The fixed repair hint for a diagnostic code (table lookup only). */
export function hintForCode(code: string): string | undefined {
  return (CLASS_HINTS as Record<string, string>)[code];
}
