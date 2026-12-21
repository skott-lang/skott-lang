import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  LEDGER_BUCKETS,
  MonthlyCapRefusal,
  MonthlyLedger,
  TokenLedger,
  countLocalTokens,
  loadPriceTable,
  lookupPriceRow,
  parsePriceTable,
  priceUsageUsd,
  type PriceTable,
} from "../src/index.ts";
import type { LlmUsage } from "@skott-lang/protocol";

const usage = (over: Partial<LlmUsage> = {}): LlmUsage => ({
  inputTokens: 1000,
  outputTokens: 500,
  cacheReadTokens: 100,
  cacheWriteTokens: 50,
  reasoningTokens: 25,
  ...over,
});
const totalOf = (u: LlmUsage): number =>
  u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens + u.reasoningTokens;

test("AC2: ledger has the 6 buckets, attributed sum equals provider total, local cross-check + difference reported", () => {
  const ledger = new TokenLedger();
  ledger.recordCall({
    usage: usage(),
    parts: {
      systemPrompt: "s".repeat(400),
      toolSchemas: "t".repeat(200),
      syntaxGuide: "g".repeat(800),
      toolResults: "r".repeat(400),
    },
  });
  ledger.recordCall({
    usage: usage({
      inputTokens: 10,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    }),
    parts: { systemPrompt: "short" },
    kind: "retry",
  });
  ledger.recordCall({
    usage: usage({
      inputTokens: 7,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    }),
    parts: { systemPrompt: "esc" },
    kind: "escalation",
  });
  const json = ledger.toJSON();
  assert.deepEqual(Object.keys(json.buckets).sort(), [...LEDGER_BUCKETS].sort());
  const attributedSum = LEDGER_BUCKETS.reduce((s, b) => s + json.buckets[b], 0);
  const providerTotal = totalOf(usage()) + 10 + 7;
  assert.equal(attributedSum, providerTotal, "bucket sum must equal the provider total");
  assert.equal(json.provider.totalTokens, providerTotal);
  assert.equal(json.buckets.retries, 10);
  assert.equal(json.buckets.escalations, 7);
  // Local cross-check is the documented proxy and the difference is reported.
  assert.equal(
    json.localCrossCheck.totalTokens,
    LEDGER_BUCKETS.reduce((s, b) => s + json.localCrossCheck.buckets[b], 0),
  );
  assert.ok(json.localCrossCheck.totalTokens > 0);
  assert.equal(json.difference.totalProviderTokens, providerTotal);
  assert.equal(json.difference.totalDifference, providerTotal - json.localCrossCheck.totalTokens);
  for (const b of LEDGER_BUCKETS) {
    assert.equal(
      json.difference.perBucket[b],
      json.buckets[b] - json.localCrossCheck.buckets[b],
      b,
    );
  }
  // Protocol metric shape: five buckets sum to total.
  const bench = ledger.toBenchTokenBuckets();
  assert.equal(
    bench.inputUncachedTokens +
      bench.cacheWriteTokens +
      bench.cacheReadTokens +
      bench.outputTokens +
      bench.reasoningTokens,
    bench.totalTokens,
  );
  assert.equal(countLocalTokens(""), 0);
  assert.equal(countLocalTokens("abcd"), 1);
  assert.equal(countLocalTokens("éé"), 1); // 4 UTF-8 bytes / 4
  assert.throws(() => ledger.recordCall({ usage: usage({ inputTokens: -1 }) }), RangeError);
  assert.throws(() => ledger.recordCall({ usage: usage({ outputTokens: 1.5 }) }), RangeError);
});

test("AC2 boundary: zero-usage call and a provider charge with empty local parts stay consistent", () => {
  const ledger = new TokenLedger();
  ledger.recordCall({
    usage: usage({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    }),
    parts: { systemPrompt: "x" },
  });
  assert.equal(ledger.providerTotalTokens(), 0);
  ledger.recordCall({
    usage: usage({
      inputTokens: 40,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    }),
  });
  const json = ledger.toJSON();
  assert.equal(
    LEDGER_BUCKETS.reduce((s, b) => s + json.buckets[b], 0),
    40,
  );
  assert.equal(json.unattributedCalls, 1);
});

const priceRow = {
  inputPer1MUsd: 10,
  cacheWritePer1MUsd: 12.5,
  cacheReadPer1MUsd: 1,
  outputPer1MUsd: 20,
  reasoningPer1MUsd: 20,
};

test("AC6 pricing: priceUsageUsd sums per-bucket rates; reasoning falls back to output rate", () => {
  assert.equal(
    priceUsageUsd(usage(), priceRow),
    Math.round(((1000 * 10 + 50 * 12.5 + 100 * 1 + 500 * 20 + 25 * 20) / 1_000_000) * 1e6) / 1e6,
  );
  const { reasoningPer1MUsd: _r, ...noReasoning } = priceRow;
  assert.equal(
    priceUsageUsd(
      usage({
        reasoningTokens: 1_000_000,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
      noReasoning,
    ),
    20,
  );
  assert.equal(
    priceUsageUsd(
      usage({
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
      }),
      priceRow,
    ),
    0,
  );
  assert.throws(() => priceUsageUsd(usage({ inputTokens: -1 }), priceRow), RangeError);
});

test("AC6: committed price table is dated, per-model rows exist; missing row and bad tables refuse", async () => {
  const url = new URL("../../../bench/prices.json", import.meta.url);
  const table = await loadPriceTable(url.pathname);
  assert.match(table.tableDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(table.currency, "USD");
  assert.ok(Object.keys(table.models).length >= 3);
  for (const row of Object.values(table.models)) {
    assert.ok(Number.isFinite(row.inputPer1MUsd) && row.inputPer1MUsd >= 0);
  }
  assert.throws(() => lookupPriceRow(table, "no-such-model-20260101"), /no price row/);
  assert.throws(() => parsePriceTable("{not json"), /not valid JSON/);
  assert.throws(
    () => parsePriceTable(JSON.stringify({ tableDate: "2026-02-30", currency: "USD", models: {} })),
    /real calendar date|currency|failed validation/,
  );
  assert.throws(
    () => parsePriceTable(JSON.stringify({ tableDate: "2026-12-21", currency: "EUR", models: {} })),
    /Currency|failed validation/,
  );
  const empty: PriceTable = { tableDate: "2026-01-01", currency: "USD", models: {} };
  assert.throws(() => lookupPriceRow(empty, "stub-model-20260101"), /refusing to price at zero/);
});

async function seededLedgerFile(totalUsd: number, month: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bench-monthly-"));
  const path = join(dir, "bench-ledger.json");
  const file = {
    schemaVersion: 1,
    month,
    capUsd: 200,
    entries:
      totalUsd > 0
        ? [
            {
              ts: `${month}-02T00:00:00.000Z`,
              month,
              taskId: "clampval",
              arm: "skott",
              modelSnapshotId: "stub-model-20260101",
              seed: 0,
              costUsd: totalUsd,
              status: "completed",
              source: "bench",
            },
          ]
        : [],
    totalUsd,
    overageUsd: totalUsd > 200 ? totalUsd - 200 : null,
  };
  await writeFile(path, JSON.stringify(file, null, 2));
  return path;
}

const decNow = (): Date => new Date("2026-12-21T12:00:00.000Z");

test("AC4: seeded at 199.9 USD a run is allowed once, crosses the cap, the file names the overage, then runs are refused", async () => {
  const path = await seededLedgerFile(199.9, "2026-12");
  const ledger = await MonthlyLedger.load(path, { now: decNow });
  assert.equal(ledger.totalUsd(), 199.9);
  ledger.assertCanRun(); // under the cap: allowed
  ledger.recordRun({
    taskId: "fee",
    arm: "rt",
    modelSnapshotId: "stub-model-20260101",
    seed: 1,
    costUsd: 0.3,
    status: "completed",
    source: "bench",
  });
  await ledger.save(path);
  const saved = JSON.parse(await readFile(path, "utf8")) as {
    totalUsd: number;
    overageUsd: number | null;
  };
  assert.equal(saved.totalUsd, 200.2);
  assert.equal(saved.overageUsd, 0.2, "the file must name the overage");
  assert.throws(
    () => ledger.assertCanRun(),
    (err: unknown) => {
      assert.ok(err instanceof MonthlyCapRefusal);
      assert.equal(err.exitCode, 3);
      assert.equal(err.overageUsd, 0.2);
      assert.match(err.message, /overage 0\.2 USD/);
      return true;
    },
  );
});

test("AC4 boundaries: exactly 200 refuses the next run; stale month resets; tampered total fails closed on load", async () => {
  const atCap = await MonthlyLedger.load(await seededLedgerFile(200, "2026-12"), { now: decNow });
  assert.throws(() => atCap.assertCanRun(), MonthlyCapRefusal);

  const under = await MonthlyLedger.load(await seededLedgerFile(199.99, "2026-12"), {
    now: decNow,
  });
  under.assertCanRun();

  const stale = await MonthlyLedger.load(await seededLedgerFile(250, "2026-11"), { now: decNow });
  assert.equal(stale.totalUsd(), 0, "November spend must not count against December");
  stale.assertCanRun();
  assert.equal(stale.toJSON().overageUsd, null);

  const dir = await mkdtemp(join(tmpdir(), "bench-monthly-tamper-"));
  const tampered = join(dir, "bench-ledger.json");
  await writeFile(
    tampered,
    JSON.stringify({
      schemaVersion: 1,
      month: "2026-12",
      capUsd: 200,
      entries: [
        {
          ts: "2026-12-02T00:00:00.000Z",
          month: "2026-12",
          taskId: "t",
          arm: "skott",
          modelSnapshotId: "stub-model-20260101",
          seed: 0,
          costUsd: 10,
          status: "completed",
          source: "bench",
        },
      ],
      totalUsd: 999,
      overageUsd: null,
    }),
  );
  await assert.rejects(
    () => MonthlyLedger.load(tampered, { now: decNow }),
    /does not match its entries/,
  );
  await assert.rejects(
    () => MonthlyLedger.load(join(dir, "missing.json"), { now: decNow }),
    /cannot read/,
  );
  assert.throws(
    () =>
      under.recordRun({
        taskId: "t",
        arm: "skott",
        modelSnapshotId: "m-20260101",
        seed: 0,
        costUsd: -1,
        status: "x",
        source: "bench",
      }),
    RangeError,
  );
  assert.throws(
    () =>
      under.recordRun({
        taskId: "t",
        arm: "skott",
        modelSnapshotId: "m-20260101",
        seed: 0,
        costUsd: Number.NaN,
        status: "x",
        source: "bench",
      }),
    RangeError,
  );
});

test("AC4: the monthly hard stop is pinned -- a ledger file edited to capUsd 2000 (or any other value) is refused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bench-monthly-cap-"));
  for (const editedCap of [2000, 199.99, 0]) {
    const path = join(dir, `cap-${editedCap}.json`);
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        month: "2026-12",
        capUsd: editedCap,
        entries: [],
        totalUsd: 0,
        overageUsd: null,
      }),
    );
    await assert.rejects(
      () => MonthlyLedger.load(path, { now: decNow }),
      /capUsd/,
      `capUsd=${editedCap} must fail closed`,
    );
  }
  // Constructor/fresh refuse a non-pinned cap even bypassing the schema.
  assert.throws(
    () =>
      new MonthlyLedger(
        {
          schemaVersion: 1,
          month: "2026-12",
          capUsd: 2000,
          entries: [],
          totalUsd: 0,
          overageUsd: null,
        },
        { now: decNow },
      ),
    /not the pinned monthly hard cap 200/,
  );
  assert.throws(() => MonthlyLedger.fresh({ now: decNow, capUsd: 2000 }), /pinned/);
  assert.equal(MonthlyLedger.fresh({ now: decNow }).capUsd, 200);
});

test("AC4: parallel saves merge under lock -- two instances recording different runs both survive (no last-rename-wins)", async () => {
  const path = await seededLedgerFile(10, "2026-12");
  const a = await MonthlyLedger.load(path, { now: decNow });
  const b = await MonthlyLedger.load(path, { now: decNow });
  a.recordRun({
    taskId: "task-a",
    arm: "skott",
    modelSnapshotId: "stub-model-20260101",
    seed: 0,
    costUsd: 1.5,
    status: "completed",
    source: "bench",
    ts: "2026-12-21T01:00:00.000Z",
  });
  b.recordRun({
    taskId: "task-b",
    arm: "rt",
    modelSnapshotId: "stub-model-20260101",
    seed: 1,
    costUsd: 2.5,
    status: "completed",
    source: "bench",
    ts: "2026-12-21T02:00:00.000Z",
  });
  await Promise.all([a.save(path), b.save(path)]);
  const merged = await MonthlyLedger.load(path, { now: decNow });
  assert.equal(merged.totalUsd(), 14, "seed 10 + A 1.5 + B 2.5 -- neither entry lost");
  assert.deepEqual(merged.entries.map((e) => e.taskId).sort(), ["clampval", "task-a", "task-b"]);
  // And a sequential save afterwards does not resurrect duplicates.
  await merged.save(path);
  const again = await MonthlyLedger.load(path, { now: decNow });
  assert.equal(again.entries.length, 3);
  assert.equal(again.totalUsd(), 14);
});
