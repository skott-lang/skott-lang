import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BenchManifestSchema,
  DatedSnapshotIdSchema,
  HarnessRefusal,
  MonthlyLedger,
  assertHarnessRunnable,
  runAgentHarness,
  type BenchManifest,
  type PriceTable,
} from "../src/index.ts";
import type {
  LlmCompletionRequest,
  LlmCompletionResult,
  LlmProvider,
  LlmUsage,
} from "@skott-lang/protocol";

const STUB_MODEL = "stub-model-20260101";
const STUB_ENV = {
  BENCH_MODEL_1_API_KEY: "test-key-1",
  BENCH_MODEL_2_API_KEY: "test-key-2",
  BENCH_MODEL_3_API_KEY: "test-key-3",
};

function stubManifest(): BenchManifest {
  const url = new URL("../../../bench/manifest.json", import.meta.url);
  const committed = JSON.parse(readFileSync(url, "utf8")) as Record<string, unknown>;
  return BenchManifestSchema.parse({
    ...committed,
    models: [1, 2, 3].map((n) => ({
      modelId: n === 1 ? STUB_MODEL : `stub-model-${n}-20260101`,
      provider: "stub",
      apiKeyEnv: `BENCH_MODEL_${n}_API_KEY`,
      temperature: 0,
      topP: 1,
      reasoningBudgetTokens: n === 1 ? 4096 : null,
      placeholder: false,
    })),
    perRunCapUsd: 5,
  });
}

const prices: PriceTable = {
  tableDate: "2026-12-21",
  currency: "USD",
  models: {
    [STUB_MODEL]: {
      inputPer1MUsd: 10,
      cacheWritePer1MUsd: 10,
      cacheReadPer1MUsd: 1,
      outputPer1MUsd: 20,
      reasoningPer1MUsd: 20,
    },
  },
};

const usage = (inputTokens: number, outputTokens: number): LlmUsage => ({
  inputTokens,
  outputTokens,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
});

type Step = {
  toolCalls?: { id: string; name: string; arguments: unknown }[];
  text?: string;
  usage?: LlmUsage;
  temperature?: number;
  errorUsage?: LlmUsage;
};

class StubProvider implements LlmProvider {
  readonly provider = "stub";
  readonly modelSnapshotId = STUB_MODEL;
  readonly temperature = 0;
  calls = 0;
  lastRequest: LlmCompletionRequest | null = null;
  private readonly script: readonly Step[];
  private readonly reportedTemperature: number;
  constructor(script: readonly Step[], reportedTemperature = 0) {
    this.script = script;
    this.reportedTemperature = reportedTemperature;
  }
  async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
    this.calls++;
    this.lastRequest = request;
    const step = this.script[Math.min(this.calls - 1, this.script.length - 1)]!;
    if (
      step.errorUsage !== undefined ||
      (step.toolCalls === undefined && step.text === undefined && step.usage === undefined)
    ) {
      const err = new Error("stub provider infra failure (5xx)") as Error & { usage?: LlmUsage };
      if (step.errorUsage !== undefined) err.usage = step.errorUsage;
      throw err;
    }
    return {
      text: step.text ?? "",
      toolCalls: step.toolCalls ?? [],
      usage: step.usage ?? usage(1000, 1000),
      modelSnapshotId: STUB_MODEL,
      temperature: step.temperature ?? this.reportedTemperature,
      // Echo what the harness actually sent (like the jeeves HTTP provider).
      ...(request.topP !== undefined ? { topP: request.topP } : {}),
      ...(request.reasoningBudgetTokens !== undefined
        ? { reasoningBudgetTokens: request.reasoningBudgetTokens }
        : {}),
    };
  }
}

const PROMPT =
  "<!-- BEGIN TASK -->\nWrite clampval.\n<!-- END TASK -->\n<!-- BEGIN GUIDE -->\nGuide tokens here.\n<!-- END GUIDE -->\n<!-- BEGIN CONTRACT -->\nC1.\n<!-- END CONTRACT -->\n";

function harnessOpts(over: Record<string, unknown> = {}) {
  const manifest = stubManifest();
  const projectRoot = mkdtempSync(join(tmpdir(), "bench-harness-"));
  return {
    manifest,
    modelId: STUB_MODEL,
    prices,
    arm: "skott" as const,
    taskId: "clampval",
    seed: 0,
    projectRoot,
    promptText: PROMPT,
    env: { ...STUB_ENV },
    ...over,
  };
}

test("AC3: per-run USD cap 0.01 with a costing stub aborts status:capped, executes no tools, keeps the transcript", async () => {
  const provider = new StubProvider([
    {
      toolCalls: [
        { id: "c1", name: "write_file", arguments: { path: "main.skott", content: "x" } },
      ],
      usage: usage(1000, 1000),
    },
  ]);
  const dir = await mkdtemp(join(tmpdir(), "bench-cap-"));
  const transcriptPath = join(dir, "transcript.ndjson");
  const ledgerPath = join(dir, "ledger.json");
  const base = await harnessOpts();
  // 1000 in @10/1M + 1000 out @20/1M = 0.03 USD per call > 0.01 cap.
  const outcome = await runAgentHarness({
    ...base,
    provider,
    perRunCapUsd: 0.01,
    transcriptPath,
    ledgerPath,
  } as Parameters<typeof runAgentHarness>[0]);
  assert.equal(outcome.status, "capped");
  assert.equal(provider.calls, 1, "no further provider call after the cap");
  assert.ok(outcome.costUsd >= 0.01);
  assert.ok(outcome.transcript.some((e) => e.kind === "capped"));
  assert.equal(outcome.failureReasons[0]?.includes("per-run USD cap"), true);
  // Transcript + ledger persisted despite the cap.
  const ndjson = await readFile(transcriptPath, "utf8");
  assert.match(ndjson, /"capped"/);
  const ledgerJson = JSON.parse(await readFile(ledgerPath, "utf8")) as {
    provider: { totalTokens: number };
  };
  assert.equal(ledgerJson.provider.totalTokens, 2000);
  // No tool ran: the project stays empty.
  assert.deepEqual(await readdir(base.projectRoot), []);
});

test("AC3: a COMPLETING call that crosses the per-run cap exits capped, not completed", async () => {
  const provider = new StubProvider([{ text: "done", usage: usage(1000, 1000) }]);
  const outcome = await runAgentHarness({
    ...(await harnessOpts()),
    provider,
    perRunCapUsd: 0.01,
  } as Parameters<typeof runAgentHarness>[0]);
  // 0.03 USD > 0.01 cap on the completing call itself.
  assert.equal(outcome.status, "capped");
  assert.equal(provider.calls, 1);
  assert.ok(outcome.transcript.some((e) => e.kind === "capped"));
  assert.ok(!outcome.transcript.some((e) => e.kind === "completed"));
});

test("AC3: a usage-carrying RETRY failure that crosses the cap aborts capped before another attempt buys spend", async () => {
  const provider = new StubProvider([
    { errorUsage: usage(1000, 1000) },
    { text: "recovered", usage: usage(10, 10) },
  ]);
  const outcome = await runAgentHarness({
    ...(await harnessOpts()),
    provider,
    perRunCapUsd: 0.01,
  } as Parameters<typeof runAgentHarness>[0]);
  assert.equal(outcome.status, "capped");
  assert.equal(provider.calls, 1, "no retry attempt after the cap-hitting failure");
  assert.equal(outcome.ledger.buckets.retries, 2000);
});

test("AC1: skott/rt MCP read/job tools fail fast (named) without mcpToolExecutor, and run when it is injected", async () => {
  const unwired = new StubProvider([
    { toolCalls: [{ id: "c1", name: "skott_get_job", arguments: { jobId: "j1" } }] },
    { text: "should not be reached" },
  ]);
  const failed = await runAgentHarness({
    ...(await harnessOpts()),
    provider: unwired,
  } as Parameters<typeof runAgentHarness>[0]);
  assert.equal(failed.status, "failed");
  assert.match(failed.failureReasons[0] ?? "", /skott_get_job.*not wired.*mcpToolExecutor/);
  assert.equal(unwired.calls, 1, "fail fast: no further provider spend");

  const seen: string[] = [];
  const wired = new StubProvider([
    { toolCalls: [{ id: "c1", name: "skott_get_job", arguments: { jobId: "j1" } }] },
    { text: "done" },
  ]);
  const ok = await runAgentHarness({
    ...(await harnessOpts()),
    provider: wired,
    mcpToolExecutor: async (toolName: string) => {
      seen.push(toolName);
      return JSON.stringify({ jobId: "j1", state: "done" });
    },
  } as Parameters<typeof runAgentHarness>[0]);
  assert.equal(ok.status, "completed");
  assert.deepEqual(seen, ["skott_get_job"]);
});

test("AC7 guard: plain-object manifests with bad reasoningBudgetTokens or seedMeaning are refused (exit 3)", async () => {
  const base = JSON.parse(JSON.stringify(await stubManifest())) as {
    models: Record<string, unknown>[];
    perRunCapUsd: number;
    seedMeaning: string;
  };
  for (const bad of [-1, 0, 1.5, "4096", undefined] as const) {
    const plain = structuredClone(base);
    if (bad === undefined) delete plain.models[0]!.reasoningBudgetTokens;
    else plain.models[0]!.reasoningBudgetTokens = bad;
    assert.throws(
      () => assertHarnessRunnable(plain as never, { ...STUB_ENV }),
      /reasoningBudgetTokens/,
      `reasoningBudgetTokens=${String(bad)} must refuse`,
    );
  }
  const badSeed = structuredClone(base);
  badSeed.seedMeaning = "provider-sampling-seed";
  assert.throws(() => assertHarnessRunnable(badSeed as never, { ...STUB_ENV }), /seedMeaning/);
  // Schema-level: reasoning budget 0 is not a budget.
  const schemaBad = structuredClone(base) as Record<string, unknown>;
  (schemaBad.models as Record<string, unknown>[])[0]!.reasoningBudgetTokens = 0;
  assert.equal(BenchManifestSchema.safeParse(schemaBad).success, false);
});

test("completed loop: write_file executes for real, ledger sums to provider total, first-call record stored", async () => {
  const provider = new StubProvider([
    {
      toolCalls: [
        {
          id: "c1",
          name: "write_file",
          arguments: { path: "src/main.skott", content: "fn main() {}\n" },
        },
      ],
      usage: usage(1000, 500),
    },
    { text: "done", usage: usage(2000, 250) },
  ]);
  const base = await harnessOpts();
  const outcome = await runAgentHarness({ ...base, provider, seed: 2 } as Parameters<
    typeof runAgentHarness
  >[0]);
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.seed, 2);
  assert.equal(outcome.seedMeaning, "independent-repetition-index");
  assert.equal(await readFile(join(base.projectRoot, "src/main.skott"), "utf8"), "fn main() {}\n");
  const json = outcome.ledger.toJSON();
  const bucketSum = Object.values(json.buckets).reduce((s, v) => s + v, 0);
  assert.equal(bucketSum, json.provider.totalTokens);
  assert.equal(json.provider.totalTokens, 1500 + 2250);
  assert.ok(json.buckets.syntaxGuide > 0, "guide tokens attributed");
  assert.ok(json.buckets.toolSchemas > 0);
  assert.ok(json.buckets.toolResults > 0);
  assert.ok(outcome.firstCallRecord !== null);
  assert.equal(outcome.firstCallRecord!.modelId, STUB_MODEL);
  assert.equal(outcome.firstCallRecord!.temperatureMatchesManifest, true);
  assert.equal(outcome.firstCallRecord!.reasoningBudgetTokens, 4096);
  // AC5: the configured top_p/reasoning budget were TRANSMITTED on
  // the request (not merely recorded) and echoed as sent.
  assert.equal(provider.lastRequest!.topP, 1);
  assert.equal(provider.lastRequest!.reasoningBudgetTokens, 4096);
  assert.equal(outcome.firstCallRecord!.topPSent, true);
  assert.equal(outcome.firstCallRecord!.reasoningSent, true);
  assert.equal(outcome.wall.llmWaitMs >= 0 && Number.isFinite(outcome.wall.toolTimeMs), true);
});

test("AC5: provider-fixed temperature is recorded on the first-call record, not normalised away", async () => {
  const provider = new StubProvider([{ text: "done", usage: usage(10, 10), temperature: 0.7 }]);
  const outcome = await runAgentHarness({ ...(await harnessOpts()), provider } as Parameters<
    typeof runAgentHarness
  >[0]);
  assert.equal(outcome.status, "completed");
  assert.equal(outcome.firstCallRecord!.temperatureAccepted, 0.7);
  assert.equal(outcome.firstCallRecord!.temperatureConfigured, 0);
  assert.equal(outcome.firstCallRecord!.temperatureMatchesManifest, false);
});

test("AC5/AC7 schema: aliases, undated ids, bad dates, missing fields, 2 models, topP/temperature out of range all reject", async () => {
  for (const bad of [
    "latest",
    "gpt-5",
    "model-current",
    "stable",
    "model-20260230",
    "model-2026-13-01",
    "",
  ]) {
    assert.equal(
      DatedSnapshotIdSchema.safeParse(bad).success,
      false,
      `${JSON.stringify(bad)} must reject`,
    );
  }
  for (const good of ["stub-model-20260101", "claude-sonnet-4-20250514", "gpt-5-2026-01-01"]) {
    assert.equal(DatedSnapshotIdSchema.safeParse(good).success, true, good);
  }
  const url = new URL("../../../bench/manifest.json", import.meta.url);
  const committed = JSON.parse(await readFile(url, "utf8")) as Record<
    string,
    Record<string, unknown>
  >;
  const manifest = await stubManifest();
  const asJson = JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>;
  for (const field of ["models", "perRunCapUsd", "seedMeaning"]) {
    const broken = { ...asJson };
    delete broken[field];
    assert.equal(
      BenchManifestSchema.safeParse(broken).success,
      false,
      `manifest without ${field} must reject`,
    );
  }
  const twoModels = { ...asJson, models: (asJson.models as unknown[]).slice(0, 2) };
  assert.equal(BenchManifestSchema.safeParse(twoModels).success, false, "2 models must reject");
  const alias = structuredClone(asJson) as { models: Record<string, unknown>[] };
  alias.models[0]!.modelId = "latest";
  assert.equal(BenchManifestSchema.safeParse(alias).success, false, "alias model id must reject");
  const noTemp = structuredClone(asJson) as { models: Record<string, unknown>[] };
  delete noTemp.models[0]!.temperature;
  assert.equal(
    BenchManifestSchema.safeParse(noTemp).success,
    false,
    "missing temperature must reject",
  );
  const badTopP = structuredClone(asJson) as { models: Record<string, unknown>[] };
  badTopP.models[0]!.topP = 0;
  assert.equal(BenchManifestSchema.safeParse(badTopP).success, false, "topP 0 must reject");
  const badTemp = structuredClone(asJson) as { models: Record<string, unknown>[] };
  badTemp.models[0]!.temperature = 3;
  assert.equal(BenchManifestSchema.safeParse(badTemp).success, false, "temperature 3 must reject");
  assert.ok(committed !== null);
});

test("AC7: missing key env var and placeholder/alias manifests refuse with exit 3 before any provider call", async () => {
  const provider = new StubProvider([{ text: "done" }]);
  const base = await harnessOpts();
  await assert.rejects(
    () =>
      runAgentHarness({
        ...base,
        provider,
        env: { BENCH_MODEL_2_API_KEY: "x", BENCH_MODEL_3_API_KEY: "y" },
      } as Parameters<typeof runAgentHarness>[0]),
    (err: unknown) => {
      assert.ok(err instanceof HarnessRefusal);
      assert.equal(err.exitCode, 3);
      assert.match(err.message, /BENCH_MODEL_1_API_KEY is not set/);
      return true;
    },
  );
  assert.equal(provider.calls, 0, "no provider call may happen after an AC7 refusal");

  // Committed placeholder manifest: parses, but the guard refuses every row.
  const url = new URL("../../../bench/manifest.json", import.meta.url);
  const committed = BenchManifestSchema.parse(JSON.parse(await readFile(url, "utf8")) as unknown);
  assert.throws(
    () => assertHarnessRunnable(committed, { ...STUB_ENV }),
    (err: unknown) => {
      assert.ok(err instanceof HarnessRefusal);
      assert.equal(err.exitCode, 3);
      assert.match(err.message, /placeholder/);
      return true;
    },
  );
  // Alias smuggled past the schema (plain object): the guard re-validates.
  const plain = JSON.parse(JSON.stringify(await stubManifest())) as {
    models: Record<string, unknown>[];
    perRunCapUsd: number;
  };
  plain.models[1]!.modelId = "latest";
  assert.throws(
    () => assertHarnessRunnable(plain as never, { ...STUB_ENV }),
    /not a dated snapshot/,
  );
  const dup = JSON.parse(JSON.stringify(await stubManifest())) as {
    models: Record<string, unknown>[];
    perRunCapUsd: number;
  };
  dup.models[1]!.modelId = dup.models[0]!.modelId;
  assert.throws(() => assertHarnessRunnable(dup as never, { ...STUB_ENV }), /duplicate/);
});

test("retries: a failing attempt carrying usage lands in the retries bucket; exhausting retries fails the run (never dropped)", async () => {
  const flaky = new StubProvider([
    { errorUsage: usage(300, 0) },
    { text: "recovered", usage: usage(100, 100) },
  ]);
  const outcome = await runAgentHarness({ ...(await harnessOpts()), provider: flaky } as Parameters<
    typeof runAgentHarness
  >[0]);
  assert.equal(outcome.status, "completed");
  assert.equal(flaky.calls, 2);
  assert.equal(outcome.ledger.buckets.retries, 300);
  assert.equal(outcome.ledger.providerTotalTokens(), 500);

  const down = new StubProvider([{ errorUsage: usage(10, 0) }]);
  const failed = await runAgentHarness({ ...(await harnessOpts()), provider: down } as Parameters<
    typeof runAgentHarness
  >[0]);
  assert.equal(failed.status, "failed");
  assert.equal(down.calls, 3, "initial call + 2 PREREG retries");
  assert.equal(failed.ledger.buckets.retries, 30);
  assert.match(failed.failureReasons[0] ?? "", /provider call failed after 3 attempts/);
});

test("maxRounds and unknown tools: pending tool calls at maxRounds fail the run; unknown tools error to the agent, not a crash", async () => {
  const alwaysTools = new StubProvider([
    { toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "nope.txt" } }] },
  ]);
  const capped = await runAgentHarness({
    ...(await harnessOpts()),
    provider: alwaysTools,
    maxRounds: 2,
  } as Parameters<typeof runAgentHarness>[0]);
  assert.equal(capped.status, "failed");
  assert.match(capped.failureReasons[0] ?? "", /maxRounds \(2\) exhausted/);

  const unknown = new StubProvider([
    { toolCalls: [{ id: "c1", name: "evil_tool", arguments: {} }] },
    { text: "ok" },
  ]);
  const outcome = await runAgentHarness({
    ...(await harnessOpts()),
    provider: unknown,
  } as Parameters<typeof runAgentHarness>[0]);
  assert.equal(outcome.status, "completed");
  assert.ok(outcome.transcript.some((e) => e.kind === "toolResult" && e.name === "evil_tool"));
  // The agent saw an error result, not a crash: its second call came back completed.
  assert.equal(unknown.calls, 2);
});

test("AC4 in the loop: seeded 199.9 ledger, a crossing run names the overage in the file, the next run refuses pre-call", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bench-ac4-"));
  const ledgerPath = join(dir, "bench-ledger.json");
  await writeFile(
    ledgerPath,
    JSON.stringify(
      {
        schemaVersion: 1,
        month: "2026-12",
        capUsd: 200,
        entries: [
          {
            ts: "2026-12-02T00:00:00.000Z",
            month: "2026-12",
            taskId: "clampval",
            arm: "skott",
            modelSnapshotId: STUB_MODEL,
            seed: 0,
            costUsd: 199.9,
            status: "completed",
            source: "bench",
          },
        ],
        totalUsd: 199.9,
        overageUsd: null,
      },
      null,
      2,
    ),
  );
  const now = (): Date => new Date("2026-12-21T12:00:00.000Z");
  const monthly = await MonthlyLedger.load(ledgerPath, { now });
  // One call: 10000 in @10/1M + 10000 out @20/1M = 0.30 USD -> 200.2 total.
  const provider = new StubProvider([{ text: "done", usage: usage(10_000, 10_000) }]);
  const outcome = await runAgentHarness({
    ...(await harnessOpts()),
    provider,
    monthlyLedger: monthly,
    monthlyLedgerPath: ledgerPath,
  } as Parameters<typeof runAgentHarness>[0]);
  assert.equal(outcome.status, "completed");
  const saved = JSON.parse(await readFile(ledgerPath, "utf8")) as {
    totalUsd: number;
    overageUsd: number | null;
  };
  assert.equal(saved.totalUsd, 200.2);
  assert.equal(saved.overageUsd, 0.2);
  const provider2 = new StubProvider([{ text: "never" }]);
  await assert.rejects(
    async () =>
      runAgentHarness({
        ...(await harnessOpts()),
        provider: provider2,
        monthlyLedger: monthly,
        monthlyLedgerPath: ledgerPath,
      } as Parameters<typeof runAgentHarness>[0]),
    /monthly bench spend/,
  );
  assert.equal(provider2.calls, 0);
});

test("AC6: no second provider interface in bench src; harness imports the jeeves LlmProvider type", async () => {
  const srcDir = new URL("../src/", import.meta.url).pathname;
  const files = (await readdir(srcDir)).filter((f) => f.endsWith(".ts"));
  const all = await Promise.all(files.map((f) => readFile(join(srcDir, f), "utf8")));
  const joined = all.join("\n");
  assert.ok(
    !/interface\s+LlmProvider/.test(joined),
    "bench must not declare a second LlmProvider interface",
  );
  assert.ok(!/class\s+\w+Provider\b/.test(joined), "bench must not implement a provider class");
  assert.match(
    joined,
    /from "@skott-lang\/jeeves"/,
    "harness consumes the jeeves provider interface",
  );
  const pricesTable = JSON.parse(
    await readFile(new URL("../../../bench/prices.json", import.meta.url), "utf8"),
  ) as { tableDate: string; models: Record<string, unknown> };
  assert.match(pricesTable.tableDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Object.keys(pricesTable.models).length >= 3, "per-model price rows");
});

test("boundary validation: negative seed, empty prompt, unknown model id refuse before any call", async () => {
  const provider = new StubProvider([{ text: "done" }]);
  await assert.rejects(
    async () =>
      runAgentHarness({ ...(await harnessOpts()), provider, seed: -1 } as Parameters<
        typeof runAgentHarness
      >[0]),
    RangeError,
  );
  await assert.rejects(
    async () =>
      runAgentHarness({ ...(await harnessOpts()), provider, promptText: "  " } as Parameters<
        typeof runAgentHarness
      >[0]),
    RangeError,
  );
  await assert.rejects(
    async () =>
      runAgentHarness({
        ...(await harnessOpts()),
        provider,
        modelId: "other-model-20260101",
      } as Parameters<typeof runAgentHarness>[0]),
    (err: unknown) => err instanceof HarnessRefusal,
  );
  assert.equal(provider.calls, 0);
});
