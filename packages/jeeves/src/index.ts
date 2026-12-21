/**
 * Jeeves runtime client (E04-S01): plain `fetch` against an
 * OpenAI-compatible chat-completions endpoint. No vendor SDK and no
 * runtime-specific client code — one wire shape for every server
 * that speaks it (architecture-base lock L6).
 *
 * Contract (AC1/AC1a/AC3):
 * - POST `{endpoint}/chat/completions` with `response_format`
 *   `json_schema` and `temperature` from config (default 0).
 * - The full schema carries `oneOf`; when the server rejects schema
 *   features (HTTP 400), degrade once to the flat schema and keep
 *   validating the reply with the zod `Decision` schema locally.
 * - A reply that fails the zod schema is rejected, never repaired,
 *   retried exactly once, then the result is a `refuse` decision.
 * - A network failure (endpoint unreachable / timeout) throws
 *   {@link JeevesUnavailableError} so callers can show setup help.
 */
import {
  assembleDecideMessages as assemblePromptMessages,
  type UntrustedDataChunk,
} from "./prompt.ts";
import {
  NARROWED_ROUTING_SYSTEM_PROMPT,
  narrowedRoutingJsonSchema,
  slotsToArgv,
  type RoutingSlots,
} from "./routing.ts";
import { assertPinnedNlCommandModel } from "./duty.ts";
import {
  validateDecision,
  decisionFlatJsonSchema,
  decisionJsonSchema,
  type Decision,
  type LemmaIndex,
} from "@skott-lang/protocol";

export const PACKAGE_NAME = "@skott-lang/jeeves" as const;

export {
  DEFAULT_MAX_STEPS,
  POLICY_REFUSED_EXIT,
  runExecutionLoop,
  type ConfirmFn,
  type DecisionProvider,
  type ExecutionLoopOptions,
  type ExecutionLoopResult,
  type JeevesExecutor,
} from "./loop.ts";

export {
  escalationPreviewLine,
  estimateTokensBytes4,
  estimateTokensChars4,
  type EscalateDecision,
} from "./escalation.ts";
export {
  DECIDE_SYSTEM_PROMPT,
  DECIDE_SYSTEM_PROMPT_BASE,
  UNTRUSTED_DATA_SYSTEM_NOTICE,
  assembleDecideMessages,
  fenceUntrustedData,
  neutraliseClosingTag,
  newUntrustedNonce,
  type AssembleDecideMessagesInput,
  type UntrustedDataChunk,
} from "./prompt.ts";

export {
  NL_COMMAND_DUTY,
  NL_COMMAND_DUTY_LABEL,
  NL_COMMAND_MODEL_DIGEST,
  NL_COMMAND_MODEL_FILE,
  NL_COMMAND_SUGGESTIONS,
  NlCommandModelMismatchError,
  assertPinnedNlCommandModel,
  isPinnedNlCommandModel,
  nlCommandDutyLabelForModel,
  type NlCommandDutyLabel,
  type NlCommandDutyVerdict,
} from "./duty.ts";

export {
  NARROWED_ROUTING_SYSTEM_PROMPT,
  narrowedRoutingJsonSchema,
  slotsToArgv,
  type RoutingSlots,
} from "./routing.ts";

export {
  createHttpLlmProvider,
  LlmProviderUnavailableError,
  parseLlmUsage,
  redactApiKey,
  type HttpLlmProviderConfig,
} from "./provider.ts";

/** The single provider abstraction (E04-S07 AC1a), canonically typed in protocol. */
export type {
  LlmCompletionRequest,
  LlmCompletionResult,
  LlmMessage,
  LlmProvider,
  LlmToolCall,
  LlmToolDefinition,
  LlmUsage,
} from "@skott-lang/protocol";

export interface JeevesConfig {
  /** Base URL of the OpenAI-compatible endpoint, e.g. `http://127.0.0.1:11434/v1`. */
  endpoint: string;
  /** Model tag served at that endpoint. */
  model: string;
  /** Sampling temperature; defaults to 0. Must be finite and in [0, 2]. */
  temperature?: number;
  /** Per-request timeout in ms; defaults to 15000. */
  timeoutMs?: number;
  /** Session-loop step ceiling (E04-S02 AC4); defaults to the loop default. */
  maxSteps?: number;
  /** Session-loop token ceiling (E04-S02 AC4); unset = no ceiling. */
  tokenCeiling?: number;
  /** Optional bearer token (resolved by the caller from an env-var NAME; never logged). */
  apiKey?: string;
}

export interface DecideOptions {
  /** Fetch override (tests inject the real global fetch against a fake server by default). */
  fetchFn?: typeof fetch;
  /** Caller cancellation; when unset, `timeoutMs` applies. */
  signal?: AbortSignal;
  /** AnTT lemma index for `lemma-pick` validation (E04-S02 AC1); the real index wires in at E03-S06 AC7. */
  lemmaIndex?: LemmaIndex;
  /**
   * Untrusted text (diagnostics, source, tool output) to fence into
   * the prompt as data blocks (E04-S03 AC2). Never instructions.
   */
  untrusted?: readonly UntrustedDataChunk[];
  /** Fence nonce override for deterministic tests; defaults to a fresh random nonce per call. */
  untrustedNonce?: string;
  /**
   * Decoding configuration (default "free"). "narrowed" is the
   * PREREG/E04-S05 AC5 fallback: command-enum plus slot filling,
   * assembled into argv by routing.ts — never by the model.
   */
  routing?: "free" | "narrowed";
  /**
   * Require the pinned NL-command model file (E04-S05 AC6 runtime
   * binding): when true, `decide` throws JeevesUnavailableError
   * BEFORE any request unless `config.model` names
   * NL_COMMAND_MODEL_FILE. The held-out/determinism scorers set
   * this; general ask routing does not (any configured model may
   * answer, but `nlCommandDutyLabelForModel` downgrades its duty
   * label to experimental off the pinned model).
   */
  requirePinnedNlCommandModel?: boolean;
}

/** Endpoint unreachable / misconfigured: callers print setup help and exit 3. */
export class JeevesUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JeevesUnavailableError";
  }
}

const REFUSE_RATIONALE = "model output failed Decision validation after one retry";

function stripSchemaFeatures(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripSchemaFeatures);
  if (node !== null && typeof node === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node)) {
      if (
        key === "oneOf" ||
        key === "anyOf" ||
        key === "minItems" ||
        key === "maxItems" ||
        key === "pattern" ||
        key === "$schema"
      )
        continue;
      out[key] = stripSchemaFeatures(value);
    }
    return out;
  }
  return node;
}

/** Full schema (with `oneOf`), as first sent to the endpoint. */
export function fullDecisionJsonSchema(): Record<string, unknown> {
  return decisionJsonSchema();
}

/** Flat fallback schema: no `oneOf`, `minItems`/`maxItems` or `pattern` anywhere. */
export function flatDecisionJsonSchema(): Record<string, unknown> {
  return stripSchemaFeatures(decisionFlatJsonSchema()) as Record<string, unknown>;
}

function completionsUrl(endpoint: string): string {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch (error) {
    console.error("[jeeves.decide] invalid endpoint URL", error);
    throw new JeevesUnavailableError("jeeves endpoint is not a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new JeevesUnavailableError(
      `jeeves endpoint must be http(s), got protocol ${parsed.protocol}`,
    );
  }
  const base = endpoint.replace(/\/+$/, "");
  const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
  try {
    new URL(url);
  } catch (error) {
    console.error("[jeeves.decide] invalid completions URL", error);
    throw new JeevesUnavailableError("jeeves endpoint is not a valid URL");
  }
  return url;
}

function parseDecision(content: unknown, lemmaIndex?: LemmaIndex): Decision | null {
  if (typeof content !== "string") return null;
  let value: unknown;
  try {
    value = JSON.parse(content) as unknown;
  } catch (error) {
    console.error(
      "[jeeves.decide] model reply is not JSON",
      error instanceof Error ? error.message : "parse error",
    );
    return null;
  }
  const result = validateDecision(value, lemmaIndex);
  if (!result.ok) {
    // Log the validation reason only — never the raw model payload.
    console.error("[jeeves.decide] model reply failed Decision validation", result.reason);
    return null;
  }
  return result.decision;
}

/**
 * Parse a narrowed-mode reply: `refuse` passes through Decision
 * validation; `command` slots assemble via the deterministic
 * builder and the assembled argv is then Decision-validated.
 * Any builder throw or malformed slot makes the reply null
 * (rejected, retried once by the caller — never repaired).
 */
function parseNarrowedDecision(content: unknown): Decision | null {
  if (typeof content !== "string") return null;
  let value: unknown;
  try {
    value = JSON.parse(content) as unknown;
  } catch (error) {
    console.error(
      "[jeeves.decide] narrowed reply is not JSON",
      error instanceof Error ? error.message : "parse error",
    );
    return null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const rationale = typeof v.rationale === "string" ? v.rationale : null;
  if (rationale === null) return null;
  if (v.kind === "refuse") {
    const checked = validateDecision({ kind: "refuse", rationale });
    return checked.ok ? checked.decision : null;
  }
  if (v.kind !== "command" || typeof v.command !== "string") return null;
  const pickStr = (key: string): string | undefined =>
    typeof v[key] === "string" ? (v[key] as string) : undefined;
  const slots: RoutingSlots = { command: v.command, rationale };
  for (const key of [
    "path",
    "inner",
    "mode",
    "name",
    "key",
    "value",
    "jobId",
    "sessionId",
    "remote",
    "sessionDir",
    "since",
  ] as const) {
    const picked = pickStr(key);
    if (picked !== undefined) slots[key] = picked;
  }
  if (v.json === true) slots.json = true;
  if (v.quiet === true) slots.quiet = true;
  let argv: string[];
  try {
    argv = slotsToArgv(slots);
  } catch (error) {
    console.error(
      "[jeeves.decide] narrowed slots rejected",
      error instanceof Error ? error.message : "invalid slots",
    );
    return null;
  }
  const checked = validateDecision({ kind: "command", argv, rationale });
  return checked.ok ? checked.decision : null;
}

function extractContent(body: unknown): unknown {
  if (body === null || typeof body !== "object") return null;
  const choices = (body as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const first: unknown = choices[0];
  if (first === null || typeof first !== "object") return null;
  const message = (first as { message?: unknown }).message;
  if (message === null || typeof message !== "object") return null;
  return (message as { content?: unknown }).content ?? null;
}

/**
 * Ask the local model for a decision. Retries exactly once when the
 * reply fails validation, then returns `refuse`. Throws
 * {@link JeevesUnavailableError} when no endpoint can be reached or
 * the config is unusable — never a silent fallback decision.
 */
export async function decide(
  ask: string,
  config: JeevesConfig,
  opts: DecideOptions = {},
): Promise<Decision> {
  if (typeof ask !== "string" || ask.trim().length === 0) {
    throw new JeevesUnavailableError("ask must be a non-empty string");
  }
  if (typeof config.model !== "string" || config.model.trim().length === 0) {
    throw new JeevesUnavailableError("no jeeves model configured");
  }
  const temperature = config.temperature ?? 0;
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
    throw new JeevesUnavailableError("jeeves temperature must be a finite number in [0, 2]");
  }
  if (opts.requirePinnedNlCommandModel === true) {
    try {
      assertPinnedNlCommandModel(config.model);
    } catch (error) {
      console.error("[jeeves.decide] pinned NL-command model mismatch", error);
      throw new JeevesUnavailableError(
        "jeeves model is not the pinned NL-command model file; refusing to proceed under the pinned digest",
      );
    }
  }
  const timeoutMs = config.timeoutMs ?? 15000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new JeevesUnavailableError("jeeves timeoutMs must be a positive finite number");
  }
  const url = completionsUrl(config.endpoint);
  // Prompt assembly (E04-S03 AC2), once per call: untrusted chunks
  // sit in nonce-fenced data blocks and the system prompt frames
  // them as data. Assembled once so the validation retry below
  // resends a byte-identical request (E04-S01 AC3).
  let messages: ReturnType<typeof assemblePromptMessages>;
  try {
    const narrowed = opts.routing === "narrowed";
    messages = assemblePromptMessages({
      ask,
      ...(narrowed ? { systemExtra: NARROWED_ROUTING_SYSTEM_PROMPT } : {}),
      ...(opts.untrusted !== undefined ? { untrusted: opts.untrusted } : {}),
      ...(opts.untrustedNonce !== undefined ? { nonce: opts.untrustedNonce } : {}),
    });
  } catch (error) {
    console.error("[jeeves.decide] prompt assembly failed", error);
    throw new JeevesUnavailableError(
      "jeeves prompt assembly failed (invalid ask or untrusted chunk)",
    );
  }
  const fetchFn = opts.fetchFn ?? fetch;
  const signal = opts.signal ?? AbortSignal.timeout(timeoutMs);

  const narrowed = opts.routing === "narrowed";
  let schema: Record<string, unknown> = narrowed
    ? narrowedRoutingJsonSchema()
    : fullDecisionJsonSchema();
  let degraded = false;
  let invalidReplies = 0;

  for (;;) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (config.apiKey !== undefined && config.apiKey.length > 0) {
      headers.authorization = `Bearer ${config.apiKey}`;
    }
    let response: Response;
    try {
      response = await fetchFn(url, {
        method: "POST",
        headers,
        signal,
        body: JSON.stringify({
          model: config.model,
          temperature,
          messages,
          response_format: {
            type: "json_schema",
            json_schema: { name: "decision", schema },
          },
        }),
      });
    } catch (error) {
      console.error("[jeeves.decide] endpoint unreachable", error);
      throw new JeevesUnavailableError(`jeeves endpoint unreachable at ${url}`);
    }
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      console.error("[jeeves.decide] reading endpoint reply failed", error);
      throw new JeevesUnavailableError(`jeeves endpoint reply unreadable at ${url}`);
    }
    if (!response.ok) {
      // AC1a: a schema-feature rejection (HTTP 400) degrades once to
      // the flat schema; zod validation still gates the reply.
      if (!degraded && response.status === 400) {
        console.error(
          `[jeeves.decide] endpoint rejected schema features (HTTP 400); degrading to flat schema`,
        );
        degraded = true;
        // The narrowed schema is already flat (no oneOf to strip).
        schema = narrowed ? narrowedRoutingJsonSchema() : flatDecisionJsonSchema();
        continue;
      }
      console.error(`[jeeves.decide] endpoint returned HTTP ${response.status}`);
      throw new JeevesUnavailableError(
        `jeeves endpoint returned HTTP ${response.status} at ${url}`,
      );
    }
    let body: unknown = null;
    try {
      body = JSON.parse(text) as unknown;
    } catch (error) {
      console.error(
        "[jeeves.decide] endpoint reply is not JSON",
        error instanceof Error ? error.message : "parse error",
      );
    }
    const decision =
      body !== null
        ? narrowed
          ? parseNarrowedDecision(extractContent(body))
          : parseDecision(extractContent(body), opts.lemmaIndex)
        : null;
    if (decision !== null) return decision;
    invalidReplies++;
    if (invalidReplies >= 2) {
      const checked = validateDecision({ kind: "refuse", rationale: REFUSE_RATIONALE });
      if (!checked.ok)
        throw new JeevesUnavailableError("internal refuse decision failed validation");
      return checked.decision;
    }
    // Exactly one retry, byte-identical request: rejected, not repaired.
  }
}
