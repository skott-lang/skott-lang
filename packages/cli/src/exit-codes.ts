/**
 * The ONE exit-code table for every `skott` command (E03-S11 AC1).
 * Every command returns a code from this table — no per-command
 * literals. Commands whose work has no proof step (doctor, mcp)
 * simply never emit 1; the table test documents that per command.
 */
export const EXIT_CODES = {
  /** Command succeeded. */
  ok: 0,
  /** Proof/check (or the executed program / build) failed. */
  proofFailed: 1,
  /** Usage error, including edition/pin/version mismatch. */
  usage: 2,
  /** Environment missing: no compiler/sandbox/host/config, doctor preflight failure. */
  envMissing: 3,
  /** Policy refused (fail-closed allow-list / INTERIM-UNSAFE scope). */
  policyRefused: 4,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

/**
 * Map any programme/child exit code into this table at the boundary
 * that returns it to the process (cap HIGH-1 class: never pass a raw
 * child exit straight through). 0/2/3/4 pass through; 1 and every
 * other non-zero code (7, 124, 137, negative) mean the executed
 * programme/proof failed → 1; a missing code (null/undefined: no
 * result ever arrived) means the environment/job is gone → 3.
 * Mirrors the local `skott run` mapping and policy-sandbox's
 * normalizeJobExit for job results.
 */
export function mapProgrammeExit(code: number | null | undefined): ExitCode {
  if (code === null || code === undefined) return EXIT_CODES.envMissing;
  if (
    code === EXIT_CODES.ok ||
    code === EXIT_CODES.usage ||
    code === EXIT_CODES.envMissing ||
    code === EXIT_CODES.policyRefused
  )
    return code;
  return EXIT_CODES.proofFailed;
}

/** Human one-liner for a code, used in `--json` final objects and docs. */
export const EXIT_CODE_MEANINGS: Readonly<Record<ExitCode, string>> = {
  0: "ok",
  1: "proof failed",
  2: "usage (incl. edition/pin mismatch)",
  3: "environment missing",
  4: "policy refused",
};
