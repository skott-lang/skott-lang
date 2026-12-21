/**
 * Jeeves execution loop (E04-S02 AC2-AC5).
 *
 * Every model decision is schema-validated first ({@link validateDecision},
 * including lemma-index existence for `lemma-pick`), then — for
 * `command` decisions — converted by the ONE policy-sandbox mapper
 * ({@link argvToPolicyRequest}) and decided by the E03 policy
 * `validate`, independently of the model's display-only confidence.
 * This module contains no argv parsing of its own: it consumes the
 * mapper's PolicyRequest and the decision's own display fields.
 *
 * Preview-first (AC3): every command decision is previewed before
 * anything runs. `dryRun` previews only. Execution beyond the read
 * tier needs `--yes` (`opts.yes`) or an in-session confirmation
 * (opts.confirm, else a TTY `yes` prompt through the gate seams);
 * with no TTY and no `--yes` the step is denied fail-closed (exit 4,
 * audited). Policy denials print "refused by policy" and exit 4
 * (AC5). An empty plan prints "nothing to do" (AC5). The loop stops
 * at `maxSteps` and at `tokenCeiling`, naming the ceiling hit (AC4).
 *
 * `escalate` decisions (E04-S07): one-line preview first (payload,
 * provider, `estimate`d UTF-8 bytes/4 tokens), refused naming the
 * ceiling when the estimate would exceed it, denied with no TTY
 * and no `--yes`/project allow (exit 4), and only then sent once
 * through the single protocol `LlmProvider`.
 *
 * Spawning is the executor's job: callers inject `execute` (the CLI
 * dispatches through its own command table). With no executor the
 * loop previews and validates but spawns nothing.
 */
import {
  appendAuditRecord,
  argvHashFor,
  argvToPolicyRequest,
  auditRefusalRecord,
  classify,
  defaultGateSeams,
  validate,
  type ArgvMapperContext,
  type GateSeams,
  type PolicyRequest,
} from "@skott-lang/policy-sandbox";
import {
  AuditRecordSchema,
  SCHEMA_VERSION,
  validateDecision,
  type AuditRecord,
  type Decision,
  type LemmaIndex,
  type LlmProvider,
} from "@skott-lang/protocol";
import { escalationPreviewLine, estimateTokensBytes4 } from "./escalation.ts";

export const PACKAGE_NAME = "@skott-lang/jeeves" as const;

/** Exit code for a policy/confirmation refusal (AC5). */
export const POLICY_REFUSED_EXIT = 4 as const;
/** Default session step ceiling when config sets none (AC4). */
export const DEFAULT_MAX_STEPS = 10 as const;

export type JeevesExecutor = (request: PolicyRequest, decision: Decision) => Promise<number>;
export type DecisionProvider = (step: number) => Promise<Decision | null>;
export type ConfirmFn = (preview: string) => Promise<boolean>;

export interface ExecutionLoopOptions {
  /** Next decision source; null = plan exhausted. */
  nextDecision: DecisionProvider;
  projectRoot: string;
  /** `--yes` from the CLI; also folded into the policy request. */
  yes?: boolean;
  /** Preview only: validate and show, never execute (AC3). */
  dryRun?: boolean;
  maxSteps?: number;
  /** Cumulative estimated-token ceiling; unset = no ceiling (AC4). */
  tokenCeiling?: number;
  /** Token estimator; default is characters/4 of the decision JSON. */
  estimateTokens?: (decision: Decision) => number;
  /** In-session confirmation for beyond-read execution (AC3). */
  confirm?: ConfirmFn;
  /** Executor for allowed, confirmed steps; absent = preview only. */
  execute?: JeevesExecutor;
  /** Injectable argv mapper; defaults to the policy-sandbox accessor. */
  mapper?: (argv: unknown, ctx: ArgvMapperContext) => ReturnType<typeof argvToPolicyRequest>;
  /** AnTT lemma index for `lemma-pick` validation; real index wires in at E03-S06. */
  lemmaIndex?: LemmaIndex;
  /** Escalation provider (E04-S07): the single protocol LlmProvider. Absent = preview only, nothing can be sent. */
  escalationProvider?: LlmProvider;
  /** Preview label for the escalation provider when no provider object is wired. */
  escalationProviderName?: string;
  /** Preview model snapshot label when no provider object is wired. */
  escalationModelSnapshotId?: string;
  /** Per-project allow from skott.toml `[escalation] allow = true` (E04-S07 AC1). */
  projectEscalationAllow?: boolean;
  /** Exact payload text an escalation would send; defaults to the decision JSON. */
  escalationPayload?: string;
  gate?: GateSeams;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
}

export interface ExecutionLoopResult {
  exit: number;
  steps: number;
  executed: number;
  /** `escalate` decisions actually sent to the escalation provider (E04-S07). */
  escalations: number;
  /** "maxSteps" | "tokenCeiling" when a ceiling stopped the loop (AC4). */
  ceilingHit?: "maxSteps" | "tokenCeiling";
}

function defaultEstimateTokens(decision: Decision): number {
  return estimateTokensBytes4(JSON.stringify(decision));
}

function isValidCompletionResult(
  result: unknown,
): result is Awaited<ReturnType<LlmProvider["complete"]>> {
  if (result === null || typeof result !== "object") return false;
  const r = result as {
    text?: unknown;
    usage?: Record<string, unknown>;
    modelSnapshotId?: unknown;
    temperature?: unknown;
  };
  if (typeof r.text !== "string") return false;
  if (typeof r.modelSnapshotId !== "string" || r.modelSnapshotId.length === 0) return false;
  if (typeof r.temperature !== "number" || !Number.isFinite(r.temperature)) return false;
  if (r.usage === null || typeof r.usage !== "object") return false;
  for (const key of [
    "inputTokens",
    "outputTokens",
    "cacheReadTokens",
    "cacheWriteTokens",
    "reasoningTokens",
  ] as const) {
    const v = r.usage[key];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return false;
  }
  return true;
}

/**
 * The ONE confirmation seam (E04-S02/E04-S07): injected confirm fn,
 * else the policy-sandbox TTY gate seams (`/dev/tty` prompt). No
 * TTY and no confirm fn denies fail-closed.
 */
async function confirmPreview(
  preview: string,
  opts: ExecutionLoopOptions,
  gate: GateSeams,
): Promise<boolean> {
  if (opts.confirm !== undefined) {
    try {
      return (await opts.confirm(preview)) === true;
    } catch (error) {
      console.error("[jeeves.loop] confirmation failed", error);
      return false;
    }
  }
  if (gate.stdinIsTTY && gate.stdoutIsTTY && gate.openDevTty()) {
    gate.writeStderr(`${preview} — execute? Type "yes" to continue: `);
    return gate.promptYes().trim() === "yes";
  }
  return false;
}

/**
 * Append the E04-S07 escalation audit record: provider + estimate +
 * decision, never payload content or any key. Throws so the caller
 * fails closed before anything is sent.
 */
function appendEscalationAudit(args: {
  projectRoot: string;
  gate: GateSeams;
  provider: string;
  estimateTokens: number;
  reason: string;
  decision: AuditRecord["decision"];
  userConfirmed: boolean;
}): void {
  const record: AuditRecord = AuditRecordSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    ts: args.gate.now(),
    actor: "jeeves",
    command: "escalate",
    argvHash: argvHashFor("escalate", [
      `provider=${args.provider}`,
      `estimateTokens=${args.estimateTokens}`,
      `decision=escalate:${args.reason}`,
    ]),
    tier: "ask-first",
    decision: args.decision,
    userConfirmed: args.userConfirmed,
    host: args.gate.hostname(),
    provider: args.provider,
    estimateTokens: args.estimateTokens,
    escalationReason: args.reason,
  });
  appendAuditRecord(args.projectRoot, record);
}

function previewLine(decision: Extract<Decision, { kind: "command" }>): string {
  return `preview: skott ${decision.argv.join(" ")}`;
}

export async function runExecutionLoop(opts: ExecutionLoopOptions): Promise<ExecutionLoopResult> {
  const writeOut = opts.writeOut ?? ((t: string) => console.log(t));
  const writeErr = opts.writeErr ?? ((t: string) => process.stderr.write(`${t}\n`));
  const gate = opts.gate ?? defaultGateSeams();
  const mapper = opts.mapper ?? argvToPolicyRequest;
  const estimate = opts.estimateTokens ?? defaultEstimateTokens;
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
  if (!Number.isInteger(maxSteps) || maxSteps < 1) {
    writeErr("jeeves: maxSteps must be a positive integer; refusing to run (fail closed)");
    return { exit: 4, steps: 0, executed: 0, escalations: 0 };
  }
  if (
    opts.tokenCeiling !== undefined &&
    (!Number.isFinite(opts.tokenCeiling) || opts.tokenCeiling < 0)
  ) {
    writeErr(
      "jeeves: tokenCeiling must be a non-negative finite number; refusing to run (fail closed)",
    );
    return { exit: 4, steps: 0, executed: 0, escalations: 0 };
  }

  let steps = 0;
  let executed = 0;
  let escalations = 0;
  let tokens = 0;

  for (;;) {
    if (steps >= maxSteps) {
      writeErr(`jeeves: maxSteps ceiling hit (${maxSteps} steps); stopping`);
      return { exit: 0, steps, executed, escalations, ceilingHit: "maxSteps" };
    }
    writeErr(`[jeeves] thinking (step ${steps + 1})`);
    let raw: Decision | null;
    try {
      raw = await opts.nextDecision(steps);
    } catch (error) {
      // Unavailable model endpoint: propagate so the caller shows its
      // no-model/setup guidance (S01 AC2); other provider failures stop here.
      if (error instanceof Error && error.name === "JeevesUnavailableError") throw error;
      console.error("[jeeves.loop] decision provider failed", error);
      writeErr("jeeves: decision provider failed; stopping (see stderr log)");
      return { exit: 3, steps, executed, escalations };
    }
    if (raw === null) {
      if (steps === 0) writeOut("nothing to do");
      return { exit: 0, steps, executed, escalations };
    }
    // Include the provider's runtime value in token accounting even
    // when it is not a well-formed Decision.
    const est = estimate(raw);
    if (Number.isFinite(est) && est > 0) tokens += est;
    if (opts.tokenCeiling !== undefined && tokens > opts.tokenCeiling) {
      writeErr(
        `jeeves: tokenCeiling ceiling hit (${opts.tokenCeiling} tokens, ~${Math.round(tokens)} estimated); stopping`,
      );
      return { exit: 0, steps, executed, escalations, ceilingHit: "tokenCeiling" };
    }
    const checked = validateDecision(raw, opts.lemmaIndex);
    if (!checked.ok) {
      // Malformed provider output is a refusal, not a successful stop:
      // same exit 4 as a policy refusal, so a CLI run that executed
      // nothing because the decision was invalid never reports success.
      writeErr(`refused: invalid decision (${checked.reason})`);
      return { exit: POLICY_REFUSED_EXIT, steps, executed, escalations };
    }
    const decision = checked.decision;
    steps++;
    writeErr(`[jeeves] step ${steps}: ${decision.kind}`);

    if (decision.kind === "refuse") {
      writeOut(`refused: ${decision.rationale}`);
      return { exit: 0, steps, executed, escalations };
    }
    if (decision.kind === "escalate") {
      // E04-S07: one-line preview first (what is sent, provider,
      // estimated tokens labelled `estimate`), then fail-closed
      // gates — token ceiling (AC4), --yes / per-project allow /
      // the shared TTY confirmation seam (AC1/AC3) — and only then
      // exactly one provider call. The audit record (written before
      // any send, fail-closed) carries provider + estimate +
      // decision, never payload content or a key.
      writeOut(JSON.stringify(decision));
      const payload =
        typeof opts.escalationPayload === "string" && opts.escalationPayload.length > 0
          ? opts.escalationPayload
          : JSON.stringify(decision);
      const providerName =
        opts.escalationProvider?.provider ?? opts.escalationProviderName ?? "none configured";
      const snapshotId =
        opts.escalationProvider?.modelSnapshotId ??
        opts.escalationModelSnapshotId ??
        "unconfigured";
      const preview = escalationPreviewLine({
        decision,
        payload,
        provider: providerName,
        modelSnapshotId: snapshotId,
      });
      writeOut(preview);
      const estimateTokens = estimateTokensBytes4(payload);
      const auditEscalation = (
        auditDecision: AuditRecord["decision"],
        userConfirmed: boolean,
      ): boolean => {
        try {
          appendEscalationAudit({
            projectRoot: opts.projectRoot,
            gate,
            provider: providerName,
            estimateTokens,
            reason: decision.reason,
            decision: auditDecision,
            userConfirmed,
          });
          return true;
        } catch (error) {
          console.error("[jeeves.loop] escalation audit failed", error);
          return false;
        }
      };
      if (opts.tokenCeiling !== undefined && tokens + estimateTokens > opts.tokenCeiling) {
        writeErr(
          `refused: escalation would exceed the tokenCeiling ceiling (${opts.tokenCeiling} tokens; estimate ~${estimateTokens} tokens (estimate, UTF-8 bytes/4) on top of ~${Math.round(tokens)} already counted); nothing sent`,
        );
        auditEscalation("refuse", false);
        return { exit: POLICY_REFUSED_EXIT, steps, executed, escalations };
      }
      if (opts.dryRun === true) continue;
      const allowedByFlag = opts.yes === true || opts.projectEscalationAllow === true;
      const confirmed = allowedByFlag || (await confirmPreview(preview, opts, gate));
      if (!confirmed) {
        writeErr(
          "refused by policy: escalation needs --yes, a per-project allow in skott.toml, or an in-session confirmation (no TTY/no --yes denied, fail closed); nothing sent",
        );
        auditEscalation("refuse", false);
        return { exit: POLICY_REFUSED_EXIT, steps, executed, escalations };
      }
      if (opts.escalationProvider === undefined) {
        writeErr(
          "jeeves: escalation provider not configured (set escalation.provider/endpoint/model in ~/.config/skott/config.toml); nothing sent",
        );
        auditEscalation("refuse", true);
        return { exit: 3, steps, executed, escalations };
      }
      if (!auditEscalation("allow", true)) {
        writeErr("jeeves: escalation audit failed; nothing sent (fail closed; see stderr log)");
        return { exit: 3, steps, executed, escalations };
      }
      let result: Awaited<ReturnType<LlmProvider["complete"]>>;
      try {
        result = await opts.escalationProvider.complete({
          messages: [{ role: "user", content: payload }],
          temperature: opts.escalationProvider.temperature,
        });
      } catch (error) {
        console.error("[jeeves.loop] escalation provider failed", error);
        writeErr("jeeves: escalation provider failed; nothing more sent (see stderr log)");
        return { exit: 3, steps, executed, escalations };
      }
      if (!isValidCompletionResult(result)) {
        console.error(
          "[jeeves.loop] escalation provider returned an invalid result (usage/model snapshot)",
        );
        writeErr(
          "jeeves: escalation provider returned an invalid result; stopping (see stderr log)",
        );
        return { exit: 3, steps, executed, escalations };
      }
      escalations++;
      tokens += result.usage.inputTokens + result.usage.outputTokens;
      writeOut(
        `escalate sent to ${providerName} (${result.modelSnapshotId}): provider-reported usage input ${result.usage.inputTokens} output ${result.usage.outputTokens} cache-read ${result.usage.cacheReadTokens} cache-write ${result.usage.cacheWriteTokens} reasoning ${result.usage.reasoningTokens} tokens`,
      );
      if (result.text.length > 0) writeOut(`escalate reply: ${result.text}`);
      continue;
    }
    if (decision.kind !== "command") {
      writeOut(JSON.stringify(decision));
      continue;
    }

    writeOut(JSON.stringify(decision));
    const preview = previewLine(decision);
    writeOut(preview);
    const mapped = mapper(decision.argv, {
      actor: "jeeves",
      projectRoot: opts.projectRoot,
      ...(opts.yes === true ? { yes: true } : {}),
    });
    if (!mapped.ok) {
      writeErr(`refused by policy: ${mapped.reason}`);
      try {
        auditRefusalRecord(
          {
            command: "(invalid)",
            argv: [...decision.argv],
            projectRoot: opts.projectRoot,
            actor: "jeeves",
          },
          gate,
        );
      } catch (error) {
        console.error("[jeeves.loop] audit of mapper refusal failed", error);
      }
      return { exit: POLICY_REFUSED_EXIT, steps, executed, escalations };
    }
    const request = mapped.request;
    const policy = validate(request, gate);
    if (!policy.allow) {
      writeErr(`refused by policy: ${policy.reason ?? "denied by the allow-list"}`);
      return { exit: policy.exit === 3 ? 3 : POLICY_REFUSED_EXIT, steps, executed, escalations };
    }
    if (opts.dryRun === true) continue;
    if (opts.execute === undefined) continue;

    const tier = classify(request.command, request);
    if (tier !== "read" && opts.yes !== true) {
      const confirmed = await confirmPreview(preview, opts, gate);
      if (!confirmed) {
        writeErr(
          "refused by policy: beyond-read execution needs --yes or an in-session confirmation (no TTY/no --yes denied, fail closed)",
        );
        try {
          auditRefusalRecord(
            {
              command: request.command,
              argv: [request.command, ...(request.args ?? [])],
              projectRoot: opts.projectRoot,
              actor: "jeeves",
              ...(request.payload !== undefined
                ? { jobId: (request.payload as { jobId?: string }).jobId }
                : {}),
            },
            gate,
          );
        } catch (error) {
          console.error("[jeeves.loop] audit of confirmation refusal failed", error);
        }
        return { exit: POLICY_REFUSED_EXIT, steps, executed, escalations };
      }
    }
    let code: number;
    try {
      code = await opts.execute(request, decision);
    } catch (error) {
      console.error("[jeeves.loop] executor failed", error);
      writeErr("jeeves: execution failed unexpectedly; stopping (see stderr log)");
      return { exit: 3, steps, executed, escalations };
    }
    executed++;
    if (!Number.isInteger(code) || code < 0 || code > 4) code = 1;
    if (code !== 0) return { exit: code, steps, executed, escalations };
  }
}
