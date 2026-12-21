/**
 * HTTP LlmProvider (E04-S07 AC1a/AC2): an OpenAI-compatible
 * chat-completions client implementing the single protocol
 * `LlmProvider` interface — tool calling, provider-reported usage
 * per call, model snapshot id, temperature. No vendor SDK.
 *
 * Key discipline (AC2): the API key is read at CALL time from the
 * env var NAMED by `apiKeyEnv` (config holds only the name). The
 * key value is never stored on the provider object, never written
 * to any file and never logged; every failure throws a generic
 * {@link LlmProviderUnavailableError} (endpoint/status only).
 */
import type {
  LlmCompletionRequest,
  LlmCompletionResult,
  LlmProvider,
  LlmToolCall,
  LlmUsage,
} from "@skott-lang/protocol";

export class LlmProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmProviderUnavailableError";
  }
}

export interface HttpLlmProviderConfig {
  /** Provider name shown in previews, e.g. `anthropic`. */
  provider: string;
  /** OpenAI-compatible base URL of the provider endpoint. */
  endpoint: string;
  /** Dated model snapshot id sent as `model`. */
  modelSnapshotId: string;
  /** Sampling temperature; defaults to 0. */
  temperature?: number;
  /** Sampling top_p in (0, 1]; sent as `top_p` when a request does not override it. */
  topP?: number;
  /** Reasoning token budget sent as OpenAI-compatible `reasoning.max_tokens` when set. */
  reasoningBudgetTokens?: number | null;
  /** Per-request timeout in ms; defaults to 30000. */
  timeoutMs?: number;
  /** NAME of the env var holding the API key; read at call time. */
  apiKeyEnv?: string;
  /** Env record to read the key from; defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Fetch override (tests inject a fake transport). */
  fetchFn?: typeof fetch;
}

/**
 * Redact every occurrence of the call-time API key from a string
 * bound for a log line or a thrown message (AC2). An empty/absent
 * key redacts nothing; the key itself never survives into output.
 */
export function redactApiKey(text: string, apiKey: string | undefined): string {
  if (apiKey === undefined || apiKey.length === 0) return text;
  return text.split(apiKey).join("[redacted]");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonNegativeInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

function firstNonNegativeInt(values: readonly unknown[]): number {
  for (const value of values) {
    const parsed = nonNegativeInt(value);
    if (parsed !== null) return parsed;
  }
  return 0;
}

/**
 * Normalise a provider-reported usage object into {@link LlmUsage}.
 * Accepts both the OpenAI shape (`prompt_tokens`,
 * `completion_tokens`, `prompt_tokens_details.cached_tokens`,
 * `completion_tokens_details.reasoning_tokens`) and the Anthropic
 * shape (`input_tokens`, `output_tokens`,
 * `cache_read_input_tokens`, `cache_creation_input_tokens`), plus
 * already-normalised field names. Missing buckets count as 0;
 * a non-object usage value returns null (fail closed).
 */
export function parseLlmUsage(raw: unknown): LlmUsage | null {
  if (!isRecord(raw)) return null;
  const promptDetails = isRecord(raw.prompt_tokens_details) ? raw.prompt_tokens_details : {};
  const completionDetails = isRecord(raw.completion_tokens_details)
    ? raw.completion_tokens_details
    : {};
  const inputTokens = firstNonNegativeInt([
    raw.inputTokens,
    raw.input_tokens,
    raw.promptTokens,
    raw.prompt_tokens,
  ]);
  const outputTokens = firstNonNegativeInt([
    raw.outputTokens,
    raw.output_tokens,
    raw.completionTokens,
    raw.completion_tokens,
  ]);
  const cacheReadTokens = firstNonNegativeInt([
    raw.cacheReadTokens,
    raw.cache_read_input_tokens,
    raw.cached_tokens,
    promptDetails.cached_tokens,
    promptDetails.cache_read_tokens,
  ]);
  const cacheWriteTokens = firstNonNegativeInt([
    raw.cacheWriteTokens,
    raw.cache_creation_input_tokens,
    raw.cache_write_tokens,
    promptDetails.cache_write_tokens,
  ]);
  const reasoningTokens = firstNonNegativeInt([
    raw.reasoningTokens,
    raw.reasoning_tokens,
    completionDetails.reasoning_tokens,
  ]);
  const total = nonNegativeInt(raw.totalTokens ?? raw.total_tokens);
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    ...(total !== null ? { totalTokens: total } : {}),
  };
}

function completionsUrl(endpoint: string): string {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch (error) {
    console.error("[jeeves.provider] invalid endpoint URL", error);
    throw new LlmProviderUnavailableError("escalation provider endpoint is not a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new LlmProviderUnavailableError(
      `escalation provider endpoint must be http(s), got protocol ${parsed.protocol}`,
    );
  }
  const base = endpoint.replace(/\/+$/, "");
  const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
  try {
    new URL(url);
  } catch (error) {
    console.error("[jeeves.provider] invalid completions URL", error);
    throw new LlmProviderUnavailableError("escalation provider endpoint is not a valid URL");
  }
  return url;
}

function parseToolCalls(raw: unknown): LlmToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: LlmToolCall[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const fn = isRecord(entry.function) ? entry.function : {};
    const id = typeof entry.id === "string" && entry.id.length > 0 ? entry.id : null;
    const name =
      typeof fn.name === "string" && fn.name.length > 0
        ? fn.name
        : typeof entry.name === "string"
          ? entry.name
          : null;
    if (id === null || name === null || name.length === 0) continue;
    let args: unknown = fn.arguments ?? entry.arguments ?? null;
    if (typeof args === "string") {
      try {
        args = JSON.parse(args) as unknown;
      } catch {
        // Keep the raw string: argument decoding is the tool's job.
      }
    }
    calls.push({ id, name, arguments: args });
  }
  return calls;
}

/** Build an OpenAI-compatible HTTP provider. The key is resolved per call, never captured. */
export function createHttpLlmProvider(config: HttpLlmProviderConfig): LlmProvider {
  if (typeof config.provider !== "string" || config.provider.trim().length === 0) {
    throw new LlmProviderUnavailableError("escalation provider name is not configured");
  }
  if (typeof config.modelSnapshotId !== "string" || config.modelSnapshotId.trim().length === 0) {
    throw new LlmProviderUnavailableError("escalation model snapshot id is not configured");
  }
  const temperature = config.temperature ?? 0;
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
    throw new LlmProviderUnavailableError(
      "escalation temperature must be a finite number in [0, 2]",
    );
  }
  if (
    config.topP !== undefined &&
    (!Number.isFinite(config.topP) || config.topP <= 0 || config.topP > 1)
  ) {
    throw new LlmProviderUnavailableError("escalation topP must be a finite number in (0, 1]");
  }
  if (
    config.reasoningBudgetTokens !== undefined &&
    config.reasoningBudgetTokens !== null &&
    (!Number.isInteger(config.reasoningBudgetTokens) || config.reasoningBudgetTokens <= 0)
  ) {
    throw new LlmProviderUnavailableError(
      "escalation reasoningBudgetTokens must be a positive integer or null",
    );
  }
  const timeoutMs = config.timeoutMs ?? 30000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new LlmProviderUnavailableError("escalation timeoutMs must be a positive finite number");
  }
  const url = completionsUrl(config.endpoint);
  const fetchFn = config.fetchFn ?? fetch;
  const providerName = config.provider;
  const snapshotId = config.modelSnapshotId;

  return {
    provider: providerName,
    modelSnapshotId: snapshotId,
    temperature,
    async complete(request: LlmCompletionRequest): Promise<LlmCompletionResult> {
      const requestTemperature = request.temperature ?? temperature;
      if (
        !Number.isFinite(requestTemperature) ||
        requestTemperature < 0 ||
        requestTemperature > 2
      ) {
        throw new LlmProviderUnavailableError(
          "escalation temperature must be a finite number in [0, 2]",
        );
      }
      const requestTopP = request.topP ?? config.topP;
      if (
        requestTopP !== undefined &&
        (!Number.isFinite(requestTopP) || requestTopP <= 0 || requestTopP > 1)
      ) {
        throw new LlmProviderUnavailableError("escalation topP must be a finite number in (0, 1]");
      }
      const requestReasoning = request.reasoningBudgetTokens ?? config.reasoningBudgetTokens;
      if (
        requestReasoning !== undefined &&
        requestReasoning !== null &&
        (!Number.isInteger(requestReasoning) || requestReasoning <= 0)
      ) {
        throw new LlmProviderUnavailableError(
          "escalation reasoningBudgetTokens must be a positive integer or null",
        );
      }
      if (!Array.isArray(request.messages) || request.messages.length === 0) {
        throw new LlmProviderUnavailableError("escalation request must carry at least one message");
      }
      // AC2: read the key from the NAMED env var at call time only.
      const env = config.env ?? process.env;
      let apiKey: string | undefined;
      if (config.apiKeyEnv !== undefined && config.apiKeyEnv.length > 0) {
        apiKey = env[config.apiKeyEnv];
        if (apiKey === undefined || apiKey.length === 0) {
          throw new LlmProviderUnavailableError(
            `escalation API key env var ${config.apiKeyEnv} is not set; nothing sent`,
          );
        }
      }
      const scrub = (text: string): string => redactApiKey(text, apiKey);
      const scrubError = (error: unknown): string =>
        scrub(error instanceof Error ? error.message : String(error));
      const safeUrl = scrub(url);
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (apiKey !== undefined) headers.authorization = `Bearer ${apiKey}`;
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signal =
        request.signal !== undefined
          ? AbortSignal.any([request.signal, timeoutSignal])
          : timeoutSignal;
      const tools =
        request.tools !== undefined && request.tools.length > 0
          ? request.tools.map((tool) => ({
              type: "function",
              function: {
                name: tool.name,
                ...(tool.description !== undefined ? { description: tool.description } : {}),
                parameters: tool.parameters,
              },
            }))
          : undefined;
      let response: Response;
      try {
        response = await fetchFn(url, {
          method: "POST",
          headers,
          signal,
          body: JSON.stringify({
            model: snapshotId,
            temperature: requestTemperature,
            ...(requestTopP !== undefined ? { top_p: requestTopP } : {}),
            ...(requestReasoning !== undefined && requestReasoning !== null
              ? { reasoning: { max_tokens: requestReasoning } }
              : {}),
            messages: request.messages.map((m) => ({
              role: m.role,
              content: m.content,
              ...(m.toolCallId !== undefined ? { tool_call_id: m.toolCallId } : {}),
            })),
            ...(tools !== undefined ? { tools, tool_choice: "auto" } : {}),
          }),
        });
      } catch (error) {
        // Log the scrubbed message only, never the raw error object:
        // a transport error must not be able to carry the key (AC2).
        console.error(
          `[jeeves.provider] escalation endpoint unreachable at ${safeUrl}: ${scrubError(error)}`,
        );
        throw new LlmProviderUnavailableError(`escalation provider unreachable at ${safeUrl}`);
      }
      let text: string;
      try {
        text = await response.text();
      } catch (error) {
        console.error(
          `[jeeves.provider] reading escalation reply failed at ${safeUrl}: ${scrubError(error)}`,
        );
        throw new LlmProviderUnavailableError(`escalation provider reply unreadable at ${safeUrl}`);
      }
      if (!response.ok) {
        // Status only: the reply body is never surfaced — a provider
        // echoing the request (or the key) in a 401 body must not
        // leak it into a message or log (AC2).
        console.error(
          `[jeeves.provider] escalation endpoint returned HTTP ${response.status} at ${safeUrl}`,
        );
        throw new LlmProviderUnavailableError(
          `escalation provider returned HTTP ${response.status} at ${safeUrl}`,
        );
      }
      let body: unknown = null;
      try {
        body = JSON.parse(text) as unknown;
      } catch (error) {
        console.error(
          `[jeeves.provider] escalation reply is not JSON at ${safeUrl}: ${scrubError(error)}`,
        );
        throw new LlmProviderUnavailableError("escalation provider reply is not JSON");
      }
      if (!isRecord(body)) {
        throw new LlmProviderUnavailableError("escalation provider reply has an unexpected shape");
      }
      const usage = parseLlmUsage(body.usage);
      if (usage === null) {
        throw new LlmProviderUnavailableError("escalation provider reply carries no usable usage");
      }
      const choices = Array.isArray(body.choices) ? body.choices : [];
      const first: unknown = choices.length > 0 ? choices[0] : null;
      const message = isRecord(first) && isRecord(first.message) ? first.message : {};
      const content = typeof message.content === "string" ? message.content : "";
      const reportedSnapshot =
        typeof body.model === "string" && body.model.length > 0 ? body.model : snapshotId;
      return {
        text: content,
        toolCalls: parseToolCalls(message.tool_calls),
        usage,
        modelSnapshotId: reportedSnapshot,
        temperature: requestTemperature,
        ...(requestTopP !== undefined ? { topP: requestTopP } : {}),
        ...(requestReasoning !== undefined ? { reasoningBudgetTokens: requestReasoning } : {}),
      };
    },
  };
}
