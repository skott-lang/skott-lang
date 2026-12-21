import { randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { z } from "zod";
import type { BenchTokenBuckets, LlmUsage } from "@skott-lang/protocol";

/**
 * Token ledger (E05-S04 AC2) and monthly spend ledger (AC4).
 *
 * Per-run ledger: provider-reported usage is the source of truth.
 * Every completed call's provider total is attributed across the
 * six AC2 buckets (system prompt, tool schemas, tool results,
 * retries, escalations, syntax guide) in proportion to the local
 * tokenizer's count of each part of that call (largest-remainder
 * allocation, so the attributed buckets sum EXACTLY to the
 * provider total). The raw local counts are stored alongside as
 * the cross-check, with the provider-minus-local difference
 * reported per bucket and in total — the local count is a proxy
 * (`ceil(UTF-8 bytes / 4)`, the project's established estimator),
 * never a second source of truth. Retry attempts attribute their
 * whole call to `retries`; escalation calls to `escalations`.
 *
 * Monthly ledger: `bench-ledger.json` entries from every source
 * (bench runs, infra retries, E04 escalation runs) sum to the
 * month total; new runs are refused (exit 3) once the total
 * reaches the hard 200 USD cap, and the file names the overage.
 */

export const LEDGER_BUCKETS = [
  "systemPrompt",
  "toolSchemas",
  "toolResults",
  "retries",
  "escalations",
  "syntaxGuide",
] as const;
export type LedgerBucket = (typeof LEDGER_BUCKETS)[number];
export type LedgerCallKind = "normal" | "retry" | "escalation";

/** Local tokenizer cross-check: `ceil(UTF-8 bytes / 4)` (project proxy, e.g. jeeves escalation previews). */
export function countLocalTokens(text: string): number {
  if (typeof text !== "string") throw new TypeError("countLocalTokens: text must be a string");
  if (text.length === 0) return 0;
  return Math.ceil(new TextEncoder().encode(text).length / 4);
}

export type ProviderTotals = Pick<
  LlmUsage,
  "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "reasoningTokens"
>;

function zeroBuckets(): Record<LedgerBucket, number> {
  return {
    systemPrompt: 0,
    toolSchemas: 0,
    toolResults: 0,
    retries: 0,
    escalations: 0,
    syntaxGuide: 0,
  };
}

function assertUsage(usage: LlmUsage): void {
  for (const field of [
    "inputTokens",
    "outputTokens",
    "cacheReadTokens",
    "cacheWriteTokens",
    "reasoningTokens",
  ] as const) {
    const value = usage[field];
    if (!Number.isInteger(value) || value < 0) {
      throw new RangeError(`TokenLedger.recordCall: usage.${field} must be a non-negative integer`);
    }
  }
}

export interface RecordCallInput {
  usage: LlmUsage;
  /** Local-tokenizer parts of this call (normal calls only). */
  parts?: Partial<Record<Exclude<LedgerBucket, "retries" | "escalations">, string>>;
  kind?: LedgerCallKind;
}

export interface LedgerJson {
  schemaVersion: 1;
  buckets: Record<LedgerBucket, number>;
  localCrossCheck: { buckets: Record<LedgerBucket, number>; totalTokens: number };
  provider: ProviderTotals & { totalTokens: number };
  difference: {
    totalProviderTokens: number;
    totalLocalTokens: number;
    totalDifference: number;
    perBucket: Record<LedgerBucket, number>;
  };
  callCount: number;
  unattributedCalls: number;
}

/** Accumulates one run's provider usage into the six AC2 buckets. */
export class TokenLedger {
  readonly buckets: Record<LedgerBucket, number> = zeroBuckets();
  readonly localBuckets: Record<LedgerBucket, number> = zeroBuckets();
  readonly providerTotals: ProviderTotals = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
  };
  callCount = 0;
  unattributedCalls = 0;

  recordCall(input: RecordCallInput): void {
    assertUsage(input.usage);
    const kind = input.kind ?? "normal";
    const providerTotal =
      input.usage.inputTokens +
      input.usage.outputTokens +
      input.usage.cacheReadTokens +
      input.usage.cacheWriteTokens +
      input.usage.reasoningTokens;
    this.callCount++;
    this.providerTotals.inputTokens += input.usage.inputTokens;
    this.providerTotals.outputTokens += input.usage.outputTokens;
    this.providerTotals.cacheReadTokens += input.usage.cacheReadTokens;
    this.providerTotals.cacheWriteTokens += input.usage.cacheWriteTokens;
    this.providerTotals.reasoningTokens += input.usage.reasoningTokens;

    if (kind === "retry" || kind === "escalation") {
      const bucket: LedgerBucket = kind === "retry" ? "retries" : "escalations";
      this.buckets[bucket] += providerTotal;
      const localText = Object.values(input.parts ?? {}).join("");
      this.localBuckets[bucket] += countLocalTokens(localText);
      return;
    }

    const local: Partial<Record<LedgerBucket, number>> = {};
    let localTotal = 0;
    for (const bucket of ["systemPrompt", "toolSchemas", "toolResults", "syntaxGuide"] as const) {
      const text = input.parts?.[bucket];
      const count = text !== undefined ? countLocalTokens(text) : 0;
      local[bucket] = count;
      localTotal += count;
      this.localBuckets[bucket] += count;
    }
    if (providerTotal === 0) return;
    if (localTotal === 0) {
      // Provider charged tokens the local proxy cannot see: attribute
      // to systemPrompt (documented) and count the call as unattributed.
      this.unattributedCalls++;
      this.buckets.systemPrompt += providerTotal;
      return;
    }
    // Largest-remainder proportional allocation: attributed sum == providerTotal exactly.
    const shares = Object.entries(local).map(([bucket, count]) => {
      const exact = (providerTotal * (count ?? 0)) / localTotal;
      return {
        bucket: bucket as LedgerBucket,
        base: Math.floor(exact),
        remainder: exact - Math.floor(exact),
      };
    });
    let allocated = shares.reduce((sum, s) => sum + s.base, 0);
    const ordered = [...shares].sort((a, b) => b.remainder - a.remainder);
    for (const share of shares) this.buckets[share.bucket] += share.base;
    for (let i = 0; allocated < providerTotal && ordered.length > 0; i++) {
      const share = ordered[i % ordered.length]!;
      this.buckets[share.bucket] += 1;
      allocated++;
    }
  }

  providerTotalTokens(): number {
    const p = this.providerTotals;
    return (
      p.inputTokens + p.outputTokens + p.cacheReadTokens + p.cacheWriteTokens + p.reasoningTokens
    );
  }

  /** Protocol metric buckets (E05-S02 AC7): the five provider buckets, total = their sum. */
  toBenchTokenBuckets(): BenchTokenBuckets {
    const p = this.providerTotals;
    return {
      inputUncachedTokens: p.inputTokens,
      cacheWriteTokens: p.cacheWriteTokens,
      cacheReadTokens: p.cacheReadTokens,
      outputTokens: p.outputTokens,
      reasoningTokens: p.reasoningTokens,
      totalTokens: this.providerTotalTokens(),
    };
  }

  toJSON(): LedgerJson {
    const perBucket = zeroBuckets();
    for (const bucket of LEDGER_BUCKETS) {
      perBucket[bucket] = this.buckets[bucket] - this.localBuckets[bucket];
    }
    const localTotal = LEDGER_BUCKETS.reduce((sum, b) => sum + this.localBuckets[b], 0);
    const providerTotal = this.providerTotalTokens();
    return {
      schemaVersion: 1,
      buckets: { ...this.buckets },
      localCrossCheck: {
        buckets: { ...this.localBuckets },
        totalTokens: localTotal,
      },
      provider: { ...this.providerTotals, totalTokens: providerTotal },
      difference: {
        totalProviderTokens: providerTotal,
        totalLocalTokens: localTotal,
        totalDifference: providerTotal - localTotal,
        perBucket,
      },
      callCount: this.callCount,
      unattributedCalls: this.unattributedCalls,
    };
  }
}

// ---------------------------------------------------------------------
// Monthly ledger (AC4)
// ---------------------------------------------------------------------

/** Monthly hard-stop refusal (AC4): exit 3, naming spend, cap and overage. */
export class MonthlyCapRefusal extends Error {
  readonly exitCode: 3;
  readonly totalUsd: number;
  readonly capUsd: number;
  readonly overageUsd: number;
  readonly month: string;
  constructor(totalUsd: number, capUsd: number, overageUsd: number, month: string) {
    super(
      `monthly bench spend for ${month} is ${totalUsd} USD, at/over the ${capUsd} USD hard cap (overage ${overageUsd} USD); refusing new runs`,
    );
    this.name = "MonthlyCapRefusal";
    this.exitCode = 3;
    this.totalUsd = totalUsd;
    this.capUsd = capUsd;
    this.overageUsd = overageUsd;
    this.month = month;
  }
}

/** Hard monthly bench spend cap in USD (E05 header success metric). */
export const MONTHLY_USD_CAP = 200 as const;

export const MonthlyLedgerEntrySchema = z.strictObject({
  ts: z.string().min(1),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  taskId: z.string().min(1),
  arm: z.string().min(1),
  modelSnapshotId: z.string().min(1),
  seed: z.number().int().min(0),
  costUsd: z.number().finite().min(0),
  status: z.string().min(1),
  /** Spend source: "bench", "infra-retry", "jeeves-escalation", ... — all sum into the month. */
  source: z.string().min(1),
});
export type MonthlyLedgerEntry = z.infer<typeof MonthlyLedgerEntrySchema>;

export const MonthlyLedgerFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  /** Active ledger month (YYYY-MM, UTC). */
  month: z.string().regex(/^\d{4}-\d{2}$/),
  // Pinned literal: the hard stop is never read from the guarded file.
  // A file edited to any other capUsd fails validation (fail closed).
  capUsd: z.literal(MONTHLY_USD_CAP),
  entries: z.array(MonthlyLedgerEntrySchema),
  totalUsd: z.number().finite().min(0),
  /** Overage above `capUsd` for the active month; null when at/under the cap. */
  overageUsd: z.number().finite().min(0).nullable(),
});
export type MonthlyLedgerFile = z.infer<typeof MonthlyLedgerFileSchema>;

export function monthOf(date: Date): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new RangeError("monthOf: invalid date");
  }
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export interface MonthlyLedgerOptions {
  now?: () => Date;
  capUsd?: number;
}

/**
 * The monthly `bench-ledger.json` ledger. Loading a file whose
 * stored total disagrees with its entries fails closed (tamper
 * evidence). A stale active month recomputes to the current
 * month's entries (normally zero) — history is kept, never
 * silently carried into a new month's total.
 */
export class MonthlyLedger {
  /** Replaced by the merged entry set on every locked save. */
  entries: MonthlyLedgerEntry[];
  readonly month: string;
  readonly capUsd: number;
  private readonly nowFn: () => Date;

  constructor(file: MonthlyLedgerFile, opts: MonthlyLedgerOptions = {}) {
    if (file.capUsd !== MONTHLY_USD_CAP) {
      throw new Error(
        `[bench.MonthlyLedger] capUsd ${String(file.capUsd)} is not the pinned monthly hard cap ${MONTHLY_USD_CAP} USD; refusing to trust a ledger that edits its own hard stop`,
      );
    }
    if (opts.capUsd !== undefined && opts.capUsd !== MONTHLY_USD_CAP) {
      throw new RangeError(
        `MonthlyLedger: capUsd option ${opts.capUsd} is not the pinned monthly hard cap ${MONTHLY_USD_CAP}`,
      );
    }
    this.nowFn = opts.now ?? ((): Date => new Date());
    this.month = monthOf(this.nowFn());
    this.capUsd = MONTHLY_USD_CAP;
    this.entries = [...file.entries];
    const storedForActive = roundUsd(
      file.entries.filter((e) => e.month === file.month).reduce((sum, e) => sum + e.costUsd, 0),
    );
    if (this.month === file.month && roundUsd(file.totalUsd) !== storedForActive) {
      throw new Error(
        `[bench.MonthlyLedger] stored totalUsd ${file.totalUsd} does not match its entries (${storedForActive}) for ${file.month}; refusing to trust the ledger`,
      );
    }
  }

  static fresh(opts: MonthlyLedgerOptions = {}): MonthlyLedger {
    if (opts.capUsd !== undefined && opts.capUsd !== MONTHLY_USD_CAP) {
      throw new RangeError(
        `MonthlyLedger.fresh: capUsd ${opts.capUsd} is not the pinned monthly hard cap ${MONTHLY_USD_CAP}`,
      );
    }
    const nowFn = opts.now ?? ((): Date => new Date());
    return new MonthlyLedger(
      {
        schemaVersion: 1,
        month: monthOf(nowFn()),
        capUsd: MONTHLY_USD_CAP,
        entries: [],
        totalUsd: 0,
        overageUsd: null,
      },
      opts,
    );
  }

  static async load(path: string, opts: MonthlyLedgerOptions = {}): Promise<MonthlyLedger> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      console.error(`[bench.MonthlyLedger.load] cannot read ${path}`, error);
      throw new Error(`[bench.MonthlyLedger.load] cannot read monthly ledger at ${path}`, {
        cause: error,
      });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (error) {
      console.error(`[bench.MonthlyLedger.load] ${path} is not valid JSON`, error);
      throw new Error(`[bench.MonthlyLedger.load] monthly ledger at ${path} is not valid JSON`, {
        cause: error,
      });
    }
    const result = MonthlyLedgerFileSchema.safeParse(parsed);
    if (!result.success) {
      console.error(`[bench.MonthlyLedger.load] ${path} failed validation`, result.error);
      throw new Error(
        `[bench.MonthlyLedger.load] monthly ledger at ${path} failed validation: ${result.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")}`,
        { cause: result.error },
      );
    }
    return new MonthlyLedger(result.data, opts);
  }

  totalForMonth(month: string): number {
    return roundUsd(
      this.entries.filter((e) => e.month === month).reduce((s, e) => s + e.costUsd, 0),
    );
  }

  totalUsd(): number {
    return this.totalForMonth(this.month);
  }

  /** Overage above the cap for the current month; 0 when at/under it. */
  overageUsd(): number {
    return roundUsd(Math.max(0, this.totalUsd() - this.capUsd));
  }

  /**
   * AC4 hard stop: refuse a new run once the current month's spend
   * has reached the cap. The refusal names the overage in USD.
   */
  assertCanRun(): void {
    const total = this.totalUsd();
    if (total >= this.capUsd) {
      const overage = this.overageUsd();
      console.error(
        `[bench.MonthlyLedger.assertCanRun] monthly cap reached: ${total} USD of ${this.capUsd} (overage ${overage})`,
      );
      throw new MonthlyCapRefusal(total, this.capUsd, overage, this.month);
    }
  }

  recordRun(entry: Omit<MonthlyLedgerEntry, "month" | "ts"> & { ts?: string }): MonthlyLedgerEntry {
    if (!Number.isFinite(entry.costUsd) || entry.costUsd < 0) {
      throw new RangeError("MonthlyLedger.recordRun: costUsd must be finite and >= 0");
    }
    const recorded: MonthlyLedgerEntry = MonthlyLedgerEntrySchema.parse({
      ...entry,
      ts: entry.ts ?? this.nowFn().toISOString(),
      month: this.month,
      costUsd: roundUsd(entry.costUsd),
    });
    this.entries.push(recorded);
    return recorded;
  }

  toJSON(): MonthlyLedgerFile {
    const total = this.totalUsd();
    const over = this.overageUsd();
    return {
      schemaVersion: 1,
      month: this.month,
      capUsd: MONTHLY_USD_CAP,
      entries: this.entries.map((e) => ({ ...e })),
      totalUsd: total,
      overageUsd: total > this.capUsd ? over : null,
    };
  }

  /**
   * Persist under an exclusive advisory lockfile (`<path>.lock`,
   * created `wx`): re-load the on-disk file and MERGE its entries
   * with this instance's before writing, so parallel cells cannot
   * lose entries via last-rename-wins. Totals are always recomputed
   * from merged entries; the on-disk total is never trusted. The
   * file names any overage above the pinned cap.
   */
  async save(path: string): Promise<void> {
    const lockPath = `${path}.lock`;
    await acquireMonthlyLock(lockPath, path);
    const tmp = `${path}.tmp-${process.pid}-${randomUUID()}`;
    try {
      const merged = await this.readMergedForSave(path);
      this.entries = merged;
      await writeFile(tmp, `${JSON.stringify(this.toJSON(), null, 2)}\n`, "utf8");
      await rename(tmp, path);
    } catch (error) {
      console.error(`[bench.MonthlyLedger.save] cannot write ${path}`, error);
      throw new Error(`[bench.MonthlyLedger.save] cannot write monthly ledger at ${path}`, {
        cause: error,
      });
    } finally {
      await unlink(lockPath).catch(() => undefined);
    }
  }

  private async readMergedForSave(path: string): Promise<MonthlyLedgerEntry[]> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if ((error as { code?: unknown }).code === "ENOENT") return [...this.entries];
      console.error(`[bench.MonthlyLedger.save] cannot re-read ${path} under lock`, error);
      throw new Error(`[bench.MonthlyLedger.save] cannot re-read monthly ledger at ${path}`, {
        cause: error,
      });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (error) {
      console.error(`[bench.MonthlyLedger.save] ${path} is not valid JSON under lock`, error);
      throw new Error(`[bench.MonthlyLedger.save] monthly ledger at ${path} is not valid JSON`, {
        cause: error,
      });
    }
    const result = MonthlyLedgerFileSchema.safeParse(parsed);
    if (!result.success) {
      console.error(
        `[bench.MonthlyLedger.save] ${path} failed validation under lock`,
        result.error,
      );
      throw new Error(
        `[bench.MonthlyLedger.save] monthly ledger at ${path} failed validation: ${result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
        { cause: result.error },
      );
    }
    const keyOf = (e: MonthlyLedgerEntry): string =>
      [
        e.ts,
        e.month,
        e.taskId,
        e.arm,
        e.modelSnapshotId,
        String(e.seed),
        String(e.costUsd),
        e.status,
        e.source,
      ].join("\n");
    const merged = new Map<string, MonthlyLedgerEntry>();
    for (const entry of [...result.data.entries, ...this.entries]) {
      if (!merged.has(keyOf(entry))) merged.set(keyOf(entry), { ...entry });
    }
    return [...merged.values()];
  }
}

/**
 * Exclusive advisory lock via `wx` lockfile creation, bounded wait
 * (10 s, 25 ms polls). Same-host cells are the threat model (the
 * bench host runs one cell set at a time per ledger); a lock that
 * cannot be acquired in time fails closed instead of overwriting.
 */
async function acquireMonthlyLock(lockPath: string, ledgerPath: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      await writeFile(lockPath, `${process.pid} ${new Date().toISOString()}\n`, {
        encoding: "utf8",
        flag: "wx",
      });
      return;
    } catch (error) {
      if ((error as { code?: unknown }).code !== "EEXIST") {
        console.error(`[bench.MonthlyLedger.save] cannot create lock for ${ledgerPath}`, error);
        throw new Error(`[bench.MonthlyLedger.save] cannot create lock for ${ledgerPath}`, {
          cause: error,
        });
      }
      if (Date.now() >= deadline) {
        throw new Error(
          `[bench.MonthlyLedger.save] timed out acquiring lock ${lockPath} for ${ledgerPath}; refusing to save unguarded`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}
