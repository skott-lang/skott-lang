import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { LlmUsage } from "@skott-lang/protocol";

/**
 * Committed dated USD price table (E05-S04 AC6): tokens are priced
 * from `bench/prices.json`, never from a live pricing API and never
 * from numbers typed into the harness. The table carries its own
 * date and one row per model snapshot; a snapshot with no row is
 * refused (fail closed) rather than priced at zero, so the per-run
 * USD cap can never be silently bypassed by a missing row.
 */

const usdPerMillion = z.number().finite().min(0);

export const PriceRowSchema = z.strictObject({
  /** USD per 1M input uncached tokens. */
  inputPer1MUsd: usdPerMillion,
  cacheWritePer1MUsd: usdPerMillion,
  cacheReadPer1MUsd: usdPerMillion,
  outputPer1MUsd: usdPerMillion,
  /** Optional: reasoning tokens fall back to the output rate when absent. */
  reasoningPer1MUsd: usdPerMillion.optional(),
  /** Model knowledge cutoff, for the report (E05-S02 AC8); recorded, not priced. */
  knowledgeCutoff: z.string().min(1).optional(),
  /** True for the committed placeholder rows until the user chooses models. */
  placeholder: z.boolean().optional(),
});
export type PriceRow = z.infer<typeof PriceRowSchema>;

export const PriceTableSchema = z.strictObject({
  tableDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "tableDate must be YYYY-MM-DD")
    .refine((value) => {
      const [y = 0, m = 0, d = 0] = value.split("-").map(Number);
      const date = new Date(Date.UTC(y, m - 1, d));
      return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
    }, "tableDate must be a real calendar date"),
  currency: z.literal("USD"),
  note: z.string().optional(),
  models: z.record(z.string().min(1), PriceRowSchema),
});
export type PriceTable = z.infer<typeof PriceTableSchema>;

function namedError(message: string, cause?: unknown): Error {
  return cause !== undefined ? new Error(message, { cause }) : new Error(message);
}

/** Parse price-table JSON text; throws a named error on any violation (fail closed). */
export function parsePriceTable(text: string): PriceTable {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error) {
    console.error("[bench.parsePriceTable] price table is not valid JSON", error);
    throw namedError("[bench.parsePriceTable] price table is not valid JSON", error);
  }
  const result = PriceTableSchema.safeParse(parsed);
  if (!result.success) {
    console.error("[bench.parsePriceTable] price table failed validation", result.error);
    throw namedError(
      `[bench.parsePriceTable] price table failed validation: ${result.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ")}`,
      result.error,
    );
  }
  return result.data;
}

/** Load the committed price table from disk; unreadable/invalid fails closed. */
export async function loadPriceTable(path: string): Promise<PriceTable> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    console.error(`[bench.loadPriceTable] cannot read price table at ${path}`, error);
    throw namedError(`[bench.loadPriceTable] cannot read price table at ${path}`, error);
  }
  return parsePriceTable(text);
}

/** The price row for a snapshot id; a missing row refuses (never price at zero silently). */
export function lookupPriceRow(table: PriceTable, modelSnapshotId: string): PriceRow {
  const row = table.models[modelSnapshotId];
  if (row === undefined) {
    console.error(
      `[bench.lookupPriceRow] no price row for ${modelSnapshotId} in the ${table.tableDate} table`,
    );
    throw new Error(
      `[bench.lookupPriceRow] no price row for ${modelSnapshotId} in the dated price table (${table.tableDate}); refusing to price at zero`,
    );
  }
  return row;
}

function assertUsageBucket(name: string, value: number): void {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    throw new RangeError(`priceUsageUsd: usage bucket ${name} must be a non-negative integer`);
  }
}

/**
 * USD cost of one provider-reported usage object under a price row:
 * per-bucket tokens x per-1M rates / 1e6, rounded to 6dp (sub-cent
 * precision the monthly ledger sums). Pure; validates both inputs.
 */
export function priceUsageUsd(usage: LlmUsage, row: PriceRow): number {
  const parsedRow = PriceRowSchema.parse(row);
  assertUsageBucket("inputTokens", usage.inputTokens);
  assertUsageBucket("outputTokens", usage.outputTokens);
  assertUsageBucket("cacheReadTokens", usage.cacheReadTokens);
  assertUsageBucket("cacheWriteTokens", usage.cacheWriteTokens);
  assertUsageBucket("reasoningTokens", usage.reasoningTokens);
  const reasoningRate = parsedRow.reasoningPer1MUsd ?? parsedRow.outputPer1MUsd;
  const usd =
    (usage.inputTokens * parsedRow.inputPer1MUsd +
      usage.cacheWriteTokens * parsedRow.cacheWritePer1MUsd +
      usage.cacheReadTokens * parsedRow.cacheReadPer1MUsd +
      usage.outputTokens * parsedRow.outputPer1MUsd +
      usage.reasoningTokens * reasoningRate) /
    1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}
