import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  LlmUsageSchema,
  type BenchArm,
  type LlmMessage,
  type LlmUsage,
} from "@skott-lang/protocol";
import {
  runSandboxed,
  SandboxRefusal,
  type GateSeams,
  type RunResult,
  type RunSpec,
} from "@skott-lang/policy-sandbox";
import {
  buildSource,
  checkSources,
  type CheckOptions,
  type SourceInput,
} from "@skott-lang/compiler-adapter";
import { transpile } from "@skott-lang/transpiler";
import type { LlmProvider } from "@skott-lang/jeeves";
import { armToolchainEnv, type BenchManifest } from "./index.ts";
import {
  armToolDefinitions,
  buildArmSandboxSpec,
  confineProjectPath,
  readProjectFile,
  writeProjectFile,
  CompileRawInputSchema,
  ReadFileInputSchema,
  VerusCheckInputSchema,
  WriteFileInputSchema,
  BENCH_ARMS,
  COMPILE_RAW_TOOL,
  READ_FILE_TOOL,
  VERUS_CHECK_TOOL,
  WRITE_FILE_TOOL,
} from "./arm-tools.ts";
import { TokenLedger, type LedgerCallKind, type MonthlyLedger } from "./ledger.ts";
import {
  assertHarnessRunnable,
  findModel,
  recordFirstCallParameters,
  SEED_MEANING,
  HarnessRefusal,
  type BenchModelConfig,
  type FirstCallRecord,
} from "./models.ts";
import { lookupPriceRow, priceUsageUsd, type PriceTable } from "./prices.ts";

/**
 * The agent harness (E05-S04): one tool-calling loop for all four
 * arms, consuming the single jeeves `LlmProvider` interface (no
 * second provider layer), counting every provider-reported token
 * into the ledger, pricing from the dated table, enforcing
 * `maxRounds` and the hard per-run USD cap (status `capped`, the
 * transcript kept), and refusing to start unless the AC7 guard
 * passes and the monthly ledger is under its hard cap.
 *
 * Success judgement (cheat checker, hidden tests) is deliberately
 * NOT here (E05-S05/S08): the loop reports `completed` when the
 * agent stops calling tools. The `bench run` command wiring
 * (E05-S11) places outcomes under `bench-runs/`.
 */

export const BENCH_SYSTEM_PROMPT =
  "You are a coding agent in a sandboxed benchmark workspace. Write the program with write_file, read files with read_file, and verify it with the verifier tools provided. Follow the task and the frozen contract exactly. Stop when the program is complete and verified." as const;

/** Chars cap on any single tool result returned to the model. */
export const MAX_TOOL_RESULT_CHARS = 65_536;

export type SandboxRunner = (
  spec: RunSpec,
) => Promise<Pick<RunResult, "exitCode" | "stdout" | "stderr">>;

export interface BenchCompilerConfig {
  rev: string;
  compilerTree: string;
  bazelPath: string;
  outputUserRoot: string;
  compilerCacheDir?: string;
  edition?: string;
  timeoutMs?: number;
}

export interface ToolExecuteInput {
  arm: BenchArm;
  projectRoot: string;
  manifest: BenchManifest;
  toolName: string;
  args: unknown;
}

/** Injected tool execution (default: {@link createDefaultToolExecutor}). */
export interface BenchToolExecutor {
  execute(input: ToolExecuteInput): Promise<string>;
}

/**
 * An MCP tool was called with no executor wired for it. The
 * default executor throws this (fail fast, named) instead of
 * returning an error result the agent could mistake for a tool
 * failure; the harness turns it into a terminal `failed` outcome
 * naming the missing `mcpToolExecutor` injection.
 */
export class ToolNotWiredError extends Error {
  readonly toolName: string;
  readonly arm: BenchArm;
  constructor(toolName: string, arm: BenchArm) {
    super(
      `${toolName}: tool is not wired in the bench default executor for arm ${arm}; pass mcpToolExecutor (or a custom toolExecutor) to runAgentHarness`,
    );
    this.name = "ToolNotWiredError";
    this.toolName = toolName;
    this.arm = arm;
  }
}

export interface DefaultExecutorOptions {
  manifest: BenchManifest;
  compiler?: BenchCompilerConfig;
  sandboxRunner?: SandboxRunner;
  gateSeams?: GateSeams;
  /** MCP read/job tools delegate; unset = {@link ToolNotWiredError} (fail fast) for the 7 read/job MCP tools. */
  mcpToolExecutor?: (toolName: string, args: unknown, projectRoot: string) => Promise<string>;
}

function capToolResult(text: string): string {
  if (text.length <= MAX_TOOL_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n[tool result truncated at ${MAX_TOOL_RESULT_CHARS} chars]`;
}

function errorText(toolName: string, message: string): string {
  return JSON.stringify({ error: `${toolName}: ${message}` });
}

async function collectSources(
  projectRoot: string,
  extensions: readonly string[],
  explicitPaths: readonly string[] | undefined,
): Promise<SourceInput[]> {
  if (explicitPaths !== undefined && explicitPaths.length > 0) {
    const sources: SourceInput[] = [];
    for (const requested of explicitPaths) {
      const { relative } = confineProjectPath(projectRoot, requested);
      const { content } = await readProjectFile(projectRoot, requested);
      sources.push({ path: relative, content });
    }
    return sources;
  }
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
        found.push(full);
      }
    }
  };
  await walk(projectRoot);
  const sources: SourceInput[] = [];
  for (const full of found) {
    const relative = full
      .slice(projectRoot.length + 1)
      .split("\\")
      .join("/");
    const { content } = await readProjectFile(projectRoot, relative);
    sources.push({ path: relative, content });
  }
  return sources;
}

function compilerOpts(
  config: BenchCompilerConfig,
  runner: SandboxRunner | undefined,
  projectRoot: string,
  manifest: BenchManifest,
  arm: BenchArm,
): CheckOptions {
  return {
    rev: config.rev,
    compilerTree: config.compilerTree,
    bazelPath: config.bazelPath,
    outputUserRoot: config.outputUserRoot,
    projectRoot,
    actor: "bench",
    // Same env dryRunArm injects, so dry-run argv == executed argv.
    env: armToolchainEnv(manifest, arm),
    ...(config.compilerCacheDir !== undefined ? { compilerCacheDir: config.compilerCacheDir } : {}),
    ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
    ...(runner !== undefined ? { runner } : {}),
  };
}

/** Transpile `.skott` sources to `.rt` for the adapter; non-skott sources pass through. */
async function prepareForCompiler(
  sources: readonly SourceInput[],
  edition: string,
): Promise<{ prepared: SourceInput[]; diagnostics: unknown[]; failed: boolean }> {
  const prepared: SourceInput[] = [];
  const diagnostics: unknown[] = [];
  let failed = false;
  for (const source of sources) {
    if (!source.path.endsWith(".skott")) {
      prepared.push(source);
      continue;
    }
    const result = transpile(source.content, { file: source.path, edition });
    diagnostics.push(...result.diagnostics);
    if (result.diagnostics.some((d) => d.severity === "error")) failed = true;
    prepared.push({ path: source.path.replace(/\.skott$/, ".rt"), content: result.rt });
  }
  return { prepared, diagnostics, failed };
}

/**
 * Default tool executor: `write_file`/`read_file` on the confined
 * project fs; `verus_check`/`compile_raw`/`skott_check`/`skott_build`
 * through policy-sandbox `runSandboxed` (via the compiler adapter
 * for the rattle arms, a direct spec for verus); MCP read/job tools
 * delegate to the injected executor or return a named error result.
 * Tool failures return error text to the agent (never a crash);
 * sandbox refusals fail closed with a generic message.
 */
export function createDefaultToolExecutor(opts: DefaultExecutorOptions): BenchToolExecutor {
  const runner: SandboxRunner =
    opts.sandboxRunner ??
    (async (spec: RunSpec) =>
      opts.gateSeams !== undefined ? runSandboxed(spec, opts.gateSeams) : runSandboxed(spec));
  return {
    async execute(input: ToolExecuteInput): Promise<string> {
      const { arm, projectRoot, manifest, toolName } = input;
      try {
        if (toolName === WRITE_FILE_TOOL) {
          const parsed = WriteFileInputSchema.safeParse(input.args);
          if (!parsed.success) return errorText(toolName, "invalid arguments");
          const written = await writeProjectFile(
            projectRoot,
            parsed.data.path,
            parsed.data.content,
          );
          return JSON.stringify({
            ok: true,
            path: written.relative,
            bytesWritten: written.bytesWritten,
          });
        }
        if (toolName === READ_FILE_TOOL) {
          const parsed = ReadFileInputSchema.safeParse(input.args);
          if (!parsed.success) return errorText(toolName, "invalid arguments");
          const read = await readProjectFile(projectRoot, parsed.data.path);
          return capToolResult(
            JSON.stringify({
              path: read.relative,
              truncated: read.truncated,
              content: read.content,
            }),
          );
        }
        if (toolName === VERUS_CHECK_TOOL) {
          const parsed = VerusCheckInputSchema.safeParse(input.args);
          if (!parsed.success) return errorText(toolName, "invalid arguments");
          const sources = await collectSources(projectRoot, [".rs"], parsed.data.paths);
          if (sources.length === 0)
            return errorText(toolName, "no .rs sources found in the project");
          const chunks: string[] = [];
          for (const source of sources) {
            const spec = buildArmSandboxSpec(manifest, "verus", {
              projectRoot,
              verusSourcePath: source.path,
            });
            const ran = await runner(spec);
            chunks.push(
              `$ verus ${source.path} (exit ${ran.exitCode})\n${ran.stdout}${ran.stderr}`,
            );
          }
          return capToolResult(chunks.join("\n"));
        }
        if (toolName === COMPILE_RAW_TOOL) {
          const parsed = CompileRawInputSchema.safeParse(input.args);
          if (!parsed.success) return errorText(toolName, "invalid arguments");
          if (opts.compiler === undefined) {
            return errorText(toolName, "compiler not configured for this bench host");
          }
          const sources = await collectSources(projectRoot, [".rt", ".skott"], parsed.data.paths);
          if (sources.length === 0)
            return errorText(toolName, "no .rt sources found in the project");
          const { prepared, diagnostics, failed } = await prepareForCompiler(
            sources,
            opts.compiler.edition ?? "0.1",
          );
          if (failed) return capToolResult(JSON.stringify({ exit: 1, diagnostics }));
          const rawChunks: string[] = [];
          const captureRunner: SandboxRunner = async (spec: RunSpec) => {
            const ran = await runner(spec);
            rawChunks.push(`${ran.stdout}${ran.stderr}`);
            return ran;
          };
          await checkSources(
            prepared,
            compilerOpts(opts.compiler, captureRunner, projectRoot, manifest, arm),
          );
          return capToolResult(rawChunks.join("\n"));
        }
        if (toolName === "skott_check" || toolName === "skott_build") {
          if (opts.compiler === undefined) {
            return errorText(toolName, "compiler not configured for this bench host");
          }
          const argsRecord =
            input.args !== null && typeof input.args === "object" && !Array.isArray(input.args)
              ? (input.args as Record<string, unknown>)
              : {};
          const explicitPaths = Array.isArray(argsRecord.paths)
            ? argsRecord.paths.filter((p): p is string => typeof p === "string")
            : undefined;
          const sources = await collectSources(
            projectRoot,
            [".skott", ".rt", ".rs"],
            explicitPaths,
          );
          if (sources.length === 0) return errorText(toolName, "no sources found in the project");
          const { prepared, diagnostics, failed } = await prepareForCompiler(
            sources,
            opts.compiler.edition ?? "0.1",
          );
          if (failed) return capToolResult(JSON.stringify({ accepted: false, diagnostics }));
          const copts: CheckOptions = compilerOpts(
            opts.compiler,
            runner,
            projectRoot,
            manifest,
            arm,
          );
          if (toolName === "skott_check") {
            const result = await checkSources(prepared, copts);
            return capToolResult(
              JSON.stringify({
                accepted: result.accepted,
                rows: result.rows.map((r) => ({
                  source: r.source,
                  verdict: r.verdict,
                  unproved: r.unproved,
                  proved: r.proved,
                })),
              }),
            );
          }
          const builds: unknown[] = [];
          for (const source of prepared) {
            const built = await buildSource(source, copts);
            builds.push({
              source: source.path,
              ok: built.ok,
              exitCode: built.exitCode,
              target: built.target,
              diagnostics: built.diagnostics,
            });
          }
          return capToolResult(JSON.stringify({ builds }));
        }
        if (opts.mcpToolExecutor !== undefined) {
          return capToolResult(await opts.mcpToolExecutor(toolName, input.args, projectRoot));
        }
        // Fail fast (named throw), never a plausible-looking error
        // result: skott/rt runs without an injected MCP executor
        // must not silently lose 7 of their 9 verifier tools.
        throw new ToolNotWiredError(toolName, arm);
      } catch (error) {
        if (error instanceof ToolNotWiredError) throw error;
        if (error instanceof SandboxRefusal) {
          console.error(`[bench.tool.${toolName}] sandbox refused (exit ${error.exitCode})`, error);
          return errorText(toolName, "sandbox refused the verifier run; nothing was executed");
        }
        console.error(`[bench.tool.${toolName}] tool execution failed`, error);
        void arm;
        return errorText(toolName, "tool execution failed; see harness log");
      }
    },
  };
}

// ---------------------------------------------------------------------
// The loop
// ---------------------------------------------------------------------

export interface TranscriptEvent {
  seq: number;
  ts: string;
  kind: string;
  [key: string]: unknown;
}

export type HarnessRunStatus = "completed" | "capped" | "failed";

export interface RunAgentHarnessOptions {
  manifest: BenchManifest;
  /** One of the manifest's 3 models (matched by snapshot id). */
  modelId: string;
  provider: LlmProvider;
  prices: PriceTable;
  arm: BenchArm;
  taskId: string;
  /** Independent repetition index (NOT a provider sampling seed). */
  seed: number;
  projectRoot: string;
  /** Full per-arm prompt file text (TASK + GUIDE + CONTRACT). */
  promptText: string;
  /** Guide portion for ledger attribution; defaults to the prompt's GUIDE section. */
  guideText?: string;
  env?: Record<string, string | undefined>;
  toolExecutor?: BenchToolExecutor;
  /** Forwarded to the default executor when no `toolExecutor` is given. */
  compiler?: BenchCompilerConfig;
  sandboxRunner?: SandboxRunner;
  gateSeams?: GateSeams;
  /** MCP read/job executor for skott/rt arms; without it those tools fail fast (see {@link ToolNotWiredError}). */
  mcpToolExecutor?: (toolName: string, args: unknown, projectRoot: string) => Promise<string>;
  maxRounds?: number;
  perRunCapUsd?: number;
  /** Provider-failure retries on the same call (default 2; PREREG). */
  maxProviderRetries?: number;
  monthlyLedger?: MonthlyLedger;
  monthlyLedgerPath?: string;
  ledgerPath?: string;
  transcriptPath?: string;
  /** Classify a call for ledger attribution (default normal). */
  classifyCall?: (round: number) => LedgerCallKind;
  now?: () => string;
  nowMs?: () => number;
}

export interface RunOutcome {
  status: HarnessRunStatus;
  taskId: string;
  arm: BenchArm;
  modelSnapshotId: string;
  seed: number;
  seedMeaning: typeof SEED_MEANING;
  rounds: number;
  costUsd: number;
  wall: { llmWaitMs: number; toolTimeMs: number };
  ledger: TokenLedger;
  transcript: TranscriptEvent[];
  failureReasons: string[];
  firstCallRecord: FirstCallRecord | null;
  persistenceErrors: string[];
  model: BenchModelConfig;
}

/** Extract the GUIDE section of a bench prompt file (ledger attribution). */
export function extractGuideText(promptText: string): string {
  const m = /<!-- BEGIN GUIDE -->([\s\S]*?)<!-- END GUIDE -->/.exec(promptText);
  return m !== null ? (m[1] ?? "") : "";
}

function promptWithoutGuide(promptText: string): string {
  return promptText.replace(/<!-- BEGIN GUIDE -->[\s\S]*?<!-- END GUIDE -->/, "");
}

function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function usageFromError(error: unknown): LlmUsage | null {
  if (error === null || typeof error !== "object") return null;
  const usage = (error as { usage?: unknown }).usage;
  if (usage === undefined) return null;
  const parsed = LlmUsageSchema.safeParse(usage);
  return parsed.success ? parsed.data : null;
}

/**
 * Run one (task, arm, model, seed) cell through the shared loop.
 * Throws {@link HarnessRefusal} (exit 3) before any provider call
 * when the AC7 guard fails or the provider is pinned to a
 * different snapshot than the manifest model; throws the monthly
 * {@link MonthlyCapRefusal} likewise. Provider/tool failures are
 * terminal `failed` outcomes with the transcript kept, never
 * thrown past the caller and never silently dropped. A call whose
 * cumulative cost reaches the per-run cap aborts as `capped`
 * before any further tool execution.
 */
export async function runAgentHarness(opts: RunAgentHarnessOptions): Promise<RunOutcome> {
  if (!BENCH_ARMS.includes(opts.arm)) {
    throw new RangeError(`runAgentHarness: unknown arm ${JSON.stringify(opts.arm)}`);
  }
  if (!Number.isInteger(opts.seed) || opts.seed < 0) {
    throw new RangeError("runAgentHarness: seed (repetition index) must be a non-negative integer");
  }
  if (typeof opts.promptText !== "string" || opts.promptText.trim().length === 0) {
    throw new RangeError("runAgentHarness: promptText must be non-empty");
  }
  if (typeof opts.projectRoot !== "string" || !opts.projectRoot.startsWith("/")) {
    throw new RangeError("runAgentHarness: projectRoot must be an absolute path");
  }
  const maxRounds = opts.maxRounds ?? opts.manifest.maxRounds;
  if (!Number.isInteger(maxRounds) || maxRounds < 1) {
    throw new RangeError("runAgentHarness: maxRounds must be a positive integer");
  }
  const perRunCapUsd = opts.perRunCapUsd ?? opts.manifest.perRunCapUsd;
  if (!Number.isFinite(perRunCapUsd) || perRunCapUsd <= 0) {
    throw new RangeError("runAgentHarness: perRunCapUsd must be positive and finite");
  }
  const maxRetries = opts.maxProviderRetries ?? 2;
  if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    throw new RangeError("runAgentHarness: maxProviderRetries must be a non-negative integer");
  }

  // AC7: refuse before any call unless 3 dated snapshots are chosen
  // and every key env var is set. Then the monthly hard stop (AC4).
  assertHarnessRunnable(opts.manifest, opts.env ?? process.env);
  if (opts.monthlyLedger !== undefined) opts.monthlyLedger.assertCanRun();
  const model = findModel(opts.manifest, opts.modelId);
  if (opts.provider.modelSnapshotId !== model.modelId) {
    throw new HarnessRefusal([
      `provider is pinned to ${JSON.stringify(opts.provider.modelSnapshotId)} but the manifest model is ${JSON.stringify(model.modelId)}`,
    ]);
  }
  const priceRow = lookupPriceRow(opts.prices, model.modelId);
  const executor =
    opts.toolExecutor ??
    createDefaultToolExecutor({
      manifest: opts.manifest,
      ...(opts.compiler !== undefined ? { compiler: opts.compiler } : {}),
      ...(opts.sandboxRunner !== undefined ? { sandboxRunner: opts.sandboxRunner } : {}),
      ...(opts.gateSeams !== undefined ? { gateSeams: opts.gateSeams } : {}),
      ...(opts.mcpToolExecutor !== undefined ? { mcpToolExecutor: opts.mcpToolExecutor } : {}),
    });
  const now = opts.now ?? ((): string => new Date().toISOString());
  const nowMs = opts.nowMs ?? ((): number => Date.now());
  const guideText = opts.guideText ?? extractGuideText(opts.promptText);
  const taskPart = `${BENCH_SYSTEM_PROMPT}\n${promptWithoutGuide(opts.promptText)}`;
  const tools = armToolDefinitions(opts.arm);
  const toolSchemasText = JSON.stringify(tools);
  const knownTools = new Set(tools.map((t) => t.name));

  const ledger = new TokenLedger();
  const transcript: TranscriptEvent[] = [];
  let seq = 0;
  const emit = (kind: string, fields: Record<string, unknown> = {}): void => {
    transcript.push({ seq: seq++, ts: now(), kind, ...fields });
  };
  emit("runStart", {
    taskId: opts.taskId,
    arm: opts.arm,
    modelSnapshotId: model.modelId,
    seed: opts.seed,
    seedMeaning: SEED_MEANING,
    temperature: model.temperature,
    topP: model.topP,
    reasoningBudgetTokens: model.reasoningBudgetTokens,
    maxRounds,
    perRunCapUsd,
    tools: tools.map((t) => t.name),
  });

  const messages: LlmMessage[] = [
    { role: "system", content: BENCH_SYSTEM_PROMPT },
    { role: "user", content: opts.promptText },
  ];
  // Tool-result texts produced since the last priced call: each
  // call's local parts count only these newly added results (the
  // prompt itself carries the full history; counting the cumulative
  // join every round was quadratic in the local cross-check).
  let pendingToolResultTexts: string[] = [];
  const pendingParts = () => ({
    systemPrompt: taskPart,
    toolSchemas: toolSchemasText,
    syntaxGuide: guideText,
    toolResults: pendingToolResultTexts.join("\n"),
  });
  let costUsd = 0;
  let llmWaitMs = 0;
  let toolTimeMs = 0;
  let rounds = 0;
  let status: HarnessRunStatus = "failed";
  const failureReasons: string[] = [];
  let firstCallRecord: FirstCallRecord | null = null;

  outer: for (let round = 1; round <= maxRounds; round++) {
    rounds = round;
    // Provider call with up to maxRetries infra retries (PREREG:
    // all attempts counted, never dropped).
    let result: Awaited<ReturnType<LlmProvider["complete"]>> | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const started = nowMs();
      try {
        result = await opts.provider.complete({
          messages: [...messages],
          tools,
          temperature: model.temperature,
          topP: model.topP,
          reasoningBudgetTokens: model.reasoningBudgetTokens,
        });
        llmWaitMs += Math.max(0, nowMs() - started);
        break;
      } catch (error) {
        llmWaitMs += Math.max(0, nowMs() - started);
        console.error(
          `[bench.runAgentHarness] provider call failed round ${round} attempt ${attempt + 1}`,
          error,
        );
        emit("providerFailure", {
          round,
          attempt: attempt + 1,
          error: error instanceof Error ? error.message : "provider call failed",
        });
        const failedUsage = usageFromError(error);
        if (failedUsage !== null) {
          ledger.recordCall({ usage: failedUsage, parts: pendingParts(), kind: "retry" });
          costUsd = roundUsd(costUsd + priceUsageUsd(failedUsage, priceRow));
          // AC3: cap evaluated after pricing EVERY call, retries
          // included — an over-cap retry must not buy another attempt.
          if (costUsd >= perRunCapUsd) {
            status = "capped";
            failureReasons.push(
              `per-run USD cap hit: ${costUsd} USD >= ${perRunCapUsd} USD cap in round ${round}`,
            );
            emit("capped", { round, costUsd, perRunCapUsd });
            break outer;
          }
        }
        if (attempt === maxRetries) {
          status = "failed";
          failureReasons.push(
            `provider call failed after ${maxRetries + 1} attempts in round ${round}`,
          );
          break outer;
        }
      }
    }
    if (result === null) {
      status = "failed";
      failureReasons.push(`provider call failed in round ${round}`);
      break;
    }
    const usageParsed = LlmUsageSchema.safeParse(result.usage);
    if (!usageParsed.success) {
      console.error(
        `[bench.runAgentHarness] provider returned invalid usage in round ${round}`,
        result.usage,
      );
      status = "failed";
      failureReasons.push(`provider returned invalid usage in round ${round}`);
      emit("failed", { round, reason: "invalid provider usage" });
      break;
    }
    const usage = usageParsed.data;
    if (firstCallRecord === null) {
      try {
        firstCallRecord = recordFirstCallParameters(
          model,
          opts.provider.provider,
          {
            modelSnapshotId: result.modelSnapshotId,
            temperature: result.temperature,
            topP: result.topP,
            reasoningBudgetTokens: result.reasoningBudgetTokens,
          },
          now(),
        );
      } catch (error) {
        console.error("[bench.runAgentHarness] first-call snapshot check refused the run", error);
        status = "failed";
        failureReasons.push(error instanceof Error ? error.message : "snapshot mismatch");
        emit("failed", { round, reason: "provider snapshot mismatch" });
        // Still count this call's tokens before aborting.
        ledger.recordCall({ usage, parts: pendingParts(), kind: "normal" });
        costUsd = roundUsd(costUsd + priceUsageUsd(usage, priceRow));
        break;
      }
    }
    let kind: LedgerCallKind = "normal";
    try {
      kind = opts.classifyCall?.(round) ?? "normal";
    } catch (error) {
      console.error("[bench.runAgentHarness] classifyCall failed; attributing as normal", error);
      kind = "normal";
    }
    ledger.recordCall({ usage, parts: pendingParts(), kind });
    pendingToolResultTexts = [];
    costUsd = roundUsd(costUsd + priceUsageUsd(usage, priceRow));
    const toolCalls = [...result.toolCalls];
    emit("llmCall", {
      round,
      textChars: result.text.length,
      toolCalls: toolCalls.map((c) => ({ id: c.id, name: c.name })),
      usage: { ...usage },
      costUsd,
      cumulativeCostUsd: costUsd,
    });

    // AC3: hard per-run USD cap — evaluated after pricing EVERY
    // call, BEFORE any termination branch: a completing call that
    // crosses the cap exits `capped`, never `completed`. The
    // transcript is kept (persisted below in every terminal path).
    if (costUsd >= perRunCapUsd) {
      status = "capped";
      failureReasons.push(
        `per-run USD cap hit: ${costUsd} USD >= ${perRunCapUsd} USD cap in round ${round}`,
      );
      emit("capped", { round, costUsd, perRunCapUsd });
      break;
    }
    if (toolCalls.length === 0) {
      status = "completed";
      emit("completed", { round });
      break;
    }
    if (round === maxRounds) {
      status = "failed";
      failureReasons.push(`maxRounds (${maxRounds}) exhausted with tool calls pending`);
      emit("failed", { round, reason: "maxRounds exhausted" });
      break;
    }

    if (result.text.trim().length > 0 || toolCalls.length > 0) {
      messages.push({
        role: "assistant",
        content:
          toolCalls.length > 0 ? JSON.stringify({ text: result.text, toolCalls }) : result.text,
      });
    }
    for (const call of toolCalls) {
      const toolStarted = nowMs();
      let text: string;
      if (!knownTools.has(call.name)) {
        console.error(
          `[bench.runAgentHarness] unknown tool ${JSON.stringify(call.name)} for arm ${opts.arm}`,
        );
        text = errorText(call.name, `unknown tool for arm ${opts.arm}`);
      } else {
        try {
          text = await executor.execute({
            arm: opts.arm,
            projectRoot: opts.projectRoot,
            manifest: opts.manifest,
            toolName: call.name,
            args: call.arguments,
          });
        } catch (error) {
          if (error instanceof ToolNotWiredError) {
            console.error(`[bench.runAgentHarness] ${error.message}`, error);
            status = "failed";
            failureReasons.push(error.message);
            emit("failed", { round, reason: "tool not wired", tool: call.name });
            break outer;
          }
          console.error(`[bench.runAgentHarness] tool ${call.name} threw`, error);
          text = errorText(call.name, "tool execution failed; see harness log");
        }
      }
      toolTimeMs += Math.max(0, nowMs() - toolStarted);
      pendingToolResultTexts.push(text);
      messages.push({ role: "tool", content: text, toolCallId: call.id });
      emit("toolResult", { round, id: call.id, name: call.name, resultChars: text.length });
    }
  }

  const persistenceErrors: string[] = [];
  if (opts.monthlyLedger !== undefined) {
    try {
      opts.monthlyLedger.recordRun({
        taskId: opts.taskId,
        arm: opts.arm,
        modelSnapshotId: model.modelId,
        seed: opts.seed,
        costUsd,
        status,
        source: "bench",
      });
      if (opts.monthlyLedgerPath !== undefined) {
        await opts.monthlyLedger.save(opts.monthlyLedgerPath);
      }
    } catch (error) {
      console.error("[bench.runAgentHarness] monthly ledger record failed", error);
      persistenceErrors.push("monthly ledger record failed; see harness log");
    }
  }
  if (opts.ledgerPath !== undefined) {
    try {
      await writeFile(opts.ledgerPath, `${JSON.stringify(ledger.toJSON(), null, 2)}\n`, "utf8");
    } catch (error) {
      console.error(`[bench.runAgentHarness] cannot write ledger at ${opts.ledgerPath}`, error);
      persistenceErrors.push("ledger write failed; see harness log");
    }
  }
  if (opts.transcriptPath !== undefined) {
    try {
      const ndjson = transcript.map((e) => JSON.stringify(e)).join("\n");
      await writeFile(opts.transcriptPath, `${ndjson}\n`, "utf8");
    } catch (error) {
      console.error(
        `[bench.runAgentHarness] cannot write transcript at ${opts.transcriptPath}`,
        error,
      );
      persistenceErrors.push("transcript write failed; see harness log");
    }
  }

  return {
    status,
    taskId: opts.taskId,
    arm: opts.arm,
    modelSnapshotId: model.modelId,
    seed: opts.seed,
    seedMeaning: SEED_MEANING,
    rounds,
    costUsd,
    wall: {
      llmWaitMs: Math.round(llmWaitMs),
      toolTimeMs: Math.round(toolTimeMs),
    },
    ledger,
    transcript,
    failureReasons,
    firstCallRecord,
    persistenceErrors,
    model,
  };
}
