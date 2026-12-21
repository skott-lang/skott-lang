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
 * Spawning is the executor's job: callers inject `execute` (the CLI
 * dispatches through its own command table). With no executor the
 * loop previews and validates but spawns nothing.
 */
import {
  argvToPolicyRequest,
  auditRefusalRecord,
  classify,
  defaultGateSeams,
  validate,
  type ArgvMapperContext,
  type GateSeams,
  type PolicyRequest,
} from "@skott-lang/policy-sandbox";
import { validateDecision, type Decision, type LemmaIndex } from "@skott-lang/protocol";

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
  gate?: GateSeams;
  writeOut?: (text: string) => void;
  writeErr?: (text: string) => void;
}

export interface ExecutionLoopResult {
  exit: number;
  steps: number;
  executed: number;
  /** "maxSteps" | "tokenCeiling" when a ceiling stopped the loop (AC4). */
  ceilingHit?: "maxSteps" | "tokenCeiling";
}

function defaultEstimateTokens(decision: Decision): number {
  return Math.ceil(JSON.stringify(decision).length / 4);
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
    return { exit: 4, steps: 0, executed: 0 };
  }
  if (opts.tokenCeiling !== undefined && (!Number.isFinite(opts.tokenCeiling) || opts.tokenCeiling < 0)) {
    writeErr("jeeves: tokenCeiling must be a non-negative finite number; refusing to run (fail closed)");
    return { exit: 4, steps: 0, executed: 0 };
  }

  let steps = 0;
  let executed = 0;
  let tokens = 0;

  for (;;) {
    if (steps >= maxSteps) {
      writeErr(`jeeves: maxSteps ceiling hit (${maxSteps} steps); stopping`);
      return { exit: 0, steps, executed, ceilingHit: "maxSteps" };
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
      return { exit: 3, steps, executed };
    }
    if (raw === null) {
      if (steps === 0) writeOut("nothing to do");
      return { exit: 0, steps, executed };
    }
    // Include the provider's runtime value in token accounting even
    // when it is not a well-formed Decision.
    const est = estimate(raw);
    if (Number.isFinite(est) && est > 0) tokens += est;
    if (opts.tokenCeiling !== undefined && tokens > opts.tokenCeiling) {
      writeErr(`jeeves: tokenCeiling ceiling hit (${opts.tokenCeiling} tokens, ~${Math.round(tokens)} estimated); stopping`);
      return { exit: 0, steps, executed, ceilingHit: "tokenCeiling" };
    }
    const checked = validateDecision(raw, opts.lemmaIndex);
    if (!checked.ok) {
      // Malformed provider output is a refusal, not a successful stop:
      // same exit 4 as a policy refusal, so a CLI run that executed
      // nothing because the decision was invalid never reports success.
      writeErr(`refused: invalid decision (${checked.reason})`);
      return { exit: POLICY_REFUSED_EXIT, steps, executed };
    }
    const decision = checked.decision;
    steps++;
    writeErr(`[jeeves] step ${steps}: ${decision.kind}`);

    if (decision.kind === "refuse") {
      writeOut(`refused: ${decision.rationale}`);
      return { exit: 0, steps, executed };
    }
    if (decision.kind === "escalate") {
      // Sending is E04-S07's story: show the preview, send nothing.
      writeOut(JSON.stringify(decision));
      writeOut(`escalate preview: ${decision.reason} (nothing sent; needs --yes at escalation time)`);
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
          { command: "(invalid)", argv: [...decision.argv], projectRoot: opts.projectRoot, actor: "jeeves" },
          gate,
        );
      } catch (error) {
        console.error("[jeeves.loop] audit of mapper refusal failed", error);
      }
      return { exit: POLICY_REFUSED_EXIT, steps, executed };
    }
    const request = mapped.request;
    const policy = validate(request, gate);
    if (!policy.allow) {
      writeErr(`refused by policy: ${policy.reason ?? "denied by the allow-list"}`);
      return { exit: policy.exit === 3 ? 3 : POLICY_REFUSED_EXIT, steps, executed };
    }
    if (opts.dryRun === true) continue;
    if (opts.execute === undefined) continue;

    const tier = classify(request.command, request);
    if (tier !== "read" && opts.yes !== true) {
      let confirmed = false;
      if (opts.confirm !== undefined) {
        try {
          confirmed = await opts.confirm(preview);
        } catch (error) {
          console.error("[jeeves.loop] confirmation failed", error);
          confirmed = false;
        }
      } else if (gate.stdinIsTTY && gate.stdoutIsTTY && gate.openDevTty()) {
        gate.writeStderr(`${preview} — execute? Type "yes" to continue: `);
        confirmed = gate.promptYes().trim() === "yes";
      }
      if (!confirmed) {
        writeErr("refused by policy: beyond-read execution needs --yes or an in-session confirmation (no TTY/no --yes denied, fail closed)");
        try {
          auditRefusalRecord(
            {
              command: request.command,
              argv: [request.command, ...(request.args ?? [])],
              projectRoot: opts.projectRoot,
              actor: "jeeves",
              ...(request.payload !== undefined ? { jobId: (request.payload as { jobId?: string }).jobId } : {}),
            },
            gate,
          );
        } catch (error) {
          console.error("[jeeves.loop] audit of confirmation refusal failed", error);
        }
        return { exit: POLICY_REFUSED_EXIT, steps, executed };
      }
    }
    let code: number;
    try {
      code = await opts.execute(request, decision);
    } catch (error) {
      console.error("[jeeves.loop] executor failed", error);
      writeErr("jeeves: execution failed unexpectedly; stopping (see stderr log)");
      return { exit: 3, steps, executed };
    }
    executed++;
    if (!Number.isInteger(code) || code < 0 || code > 4) code = 1;
    if (code !== 0) return { exit: code, steps, executed };
  }
}
