import { BenchReportSchema, type BenchReport } from "@skott-lang/protocol";

/**
 * `bench/results.json` (E06-S07): the site's benchmark report file.
 * Its shape is the frozen protocol {@link BenchReportSchema} (per-cell
 * median/min-max over seeds, failures with reasons, hosts, toolchain
 * pins, timing comparability). This module is the bench package's
 * fail-closed reader for that file: a malformed file throws a named
 * error instead of yielding a partial report, so no consumer can
 * render invented or half-valid numbers from a corrupt results file.
 */
export { BenchReportSchema, BenchCellSchema, BenchFailureSchema } from "@skott-lang/protocol";
export type { BenchReport, BenchCell, BenchFailure } from "@skott-lang/protocol";

/** The results schema under the bench package's name for the file. */
export const BenchResultsSchema = BenchReportSchema;
export type BenchResults = BenchReport;

/**
 * Parse `bench/results.json` text into a {@link BenchReport}.
 * Throws `Error("[bench.parseBenchResults] ...")` on invalid JSON or
 * any schema violation (fail closed); never returns a partial report.
 */
export function parseBenchResults(text: string): BenchReport {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    console.error("[bench.parseBenchResults] bench/results.json is not valid JSON", error);
    throw new Error("[bench.parseBenchResults] bench/results.json is not valid JSON", {
      cause: error,
    });
  }
  const result = BenchReportSchema.safeParse(parsed);
  if (!result.success) {
    console.error(
      "[bench.parseBenchResults] bench/results.json failed schema validation",
      result.error,
    );
    throw new Error(
      `[bench.parseBenchResults] bench/results.json failed validation: ${result.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")}`,
      { cause: result.error },
    );
  }
  return result.data;
}
