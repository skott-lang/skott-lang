/**
 * `skott "<ask>"` (E04-S01): resolve the `[jeeves]` user config and
 * ask the local OpenAI-compatible endpoint. No model configured, an
 * invalid temperature, or an unreachable endpoint prints plain-command
 * suggestions plus setup help and exits 3 (EXIT_CODES.envMissing) —
 * never a silent failure, never a guessed command. This is the ONLY
 * command that contacts a model endpoint (AC4: every other command
 * makes zero model connections, configured or not).
 *
 * A valid decision runs through the E04-S02 execution loop:
 * preview-first, policy-validated via the single policy-sandbox
 * argv mapper, confirmed beyond the read tier, and stopped at the
 * configured maxSteps/tokenCeiling. The loop's executor is injected
 * by the CLI dispatch (production: re-dispatch through main()).
 */
import {
  createHttpLlmProvider,
  decide,
  JeevesUnavailableError,
  NL_COMMAND_DUTY_LABEL,
  NL_COMMAND_SUGGESTIONS,
  isPinnedNlCommandModel,
  nlCommandDutyLabelForModel,
  runExecutionLoop,
  type NlCommandDutyLabel,
  type ConfirmFn,
  type DecisionProvider,
  type JeevesConfig,
  type JeevesExecutor,
  type LlmProvider,
} from "@skott-lang/jeeves";
import { argvToPolicyRequest, type GateSeams } from "@skott-lang/policy-sandbox";
import type { LemmaIndex } from "@skott-lang/protocol";
import { readUserConfigDetailed } from "./config.ts";
import { EXIT_CODES } from "./exit-codes.ts";
import { readProjectEscalationAllow } from "./pin.ts";

export type JeevesSettingsRead =
  | { status: "ok"; settings: JeevesConfig }
  | { status: "missing"; missing: string[] }
  | { status: "unreadable" };

/**
 * Resolve `[jeeves] endpoint/model/temperature` from
 * `~/.config/skott/config.toml` (read through the E03-S11 config
 * reader in config.ts — not forked here). `temperature` defaults to
 * 0 when unset; a present-but-invalid value counts as missing so the
 * no-model state (exit 3 + setup help) applies instead of guessing.
 * The API key is resolved from the env var NAMED by
 * `jeeves.apiKeyEnv`, never stored or logged.
 */
export function readJeevesSettings(
  homeDir: string,
  env: Record<string, string | undefined>,
): JeevesSettingsRead {
  const read = readUserConfigDetailed(homeDir);
  if (read.status === "unreadable") return { status: "unreadable" };
  if (read.status === "missing")
    return { status: "missing", missing: ["jeeves.endpoint", "jeeves.model"] };
  const values = read.values;
  const missing: string[] = [];
  const endpoint = values.get("jeeves.endpoint");
  const model = values.get("jeeves.model");
  if (endpoint === undefined || endpoint.trim().length === 0) missing.push("jeeves.endpoint");
  if (model === undefined || model.trim().length === 0) missing.push("jeeves.model");
  let temperature = 0;
  const rawTemperature = values.get("jeeves.temperature");
  if (rawTemperature !== undefined) {
    const parsed = Number(rawTemperature);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2)
      missing.push("jeeves.temperature (must be a number in [0, 2])");
    else temperature = parsed;
  }
  let maxSteps: number | undefined;
  const rawMaxSteps = values.get("jeeves.maxSteps");
  if (rawMaxSteps !== undefined) {
    if (!/^\d+$/.test(rawMaxSteps) || Number(rawMaxSteps) < 1)
      missing.push("jeeves.maxSteps (must be a positive integer)");
    else maxSteps = Number(rawMaxSteps);
  }
  let tokenCeiling: number | undefined;
  const rawTokenCeiling = values.get("jeeves.tokenCeiling");
  if (rawTokenCeiling !== undefined) {
    if (!/^\d+$/.test(rawTokenCeiling) || Number(rawTokenCeiling) < 1)
      missing.push("jeeves.tokenCeiling (must be a positive integer)");
    else tokenCeiling = Number(rawTokenCeiling);
  }
  if (missing.length > 0) return { status: "missing", missing };
  const apiKeyEnv = values.get("jeeves.apiKeyEnv");
  const apiKey = apiKeyEnv !== undefined && apiKeyEnv.length > 0 ? env[apiKeyEnv] : undefined;
  return {
    status: "ok",
    settings: {
      endpoint: endpoint ?? "",
      model: model ?? "",
      temperature,
      ...(maxSteps !== undefined ? { maxSteps } : {}),
      ...(tokenCeiling !== undefined ? { tokenCeiling } : {}),
      ...(apiKey !== undefined && apiKey.length > 0 ? { apiKey } : {}),
    },
  };
}

/**
 * Escalation settings from the user config (E04-S07): provider,
 * endpoint, model snapshot, temperature and the NAME of the env
 * var holding the key (`escalation.apiKeyEnv`) — never a key value.
 * A present-but-invalid temperature is reported in `invalid` and
 * blocks provider construction (fail closed) rather than guessing.
 */
export interface EscalationSettings {
  provider?: string;
  endpoint?: string;
  model?: string;
  temperature?: number;
  apiKeyEnv?: string;
}

export type EscalationSettingsRead =
  { status: "ok"; settings: EscalationSettings; invalid: string[] } | { status: "unreadable" };

export function readEscalationSettings(homeDir: string): EscalationSettingsRead {
  const read = readUserConfigDetailed(homeDir);
  if (read.status === "unreadable") return { status: "unreadable" };
  if (read.status === "missing") return { status: "ok", settings: {}, invalid: [] };
  const values = read.values;
  const invalid: string[] = [];
  let temperature: number | undefined;
  const rawTemperature = values.get("escalation.temperature");
  if (rawTemperature !== undefined) {
    const parsed = Number(rawTemperature);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2)
      invalid.push("escalation.temperature (must be a number in [0, 2])");
    else temperature = parsed;
  }
  const settings: EscalationSettings = {};
  const provider = values.get("escalation.provider");
  if (provider !== undefined && provider.trim().length > 0) settings.provider = provider;
  const endpoint = values.get("escalation.endpoint");
  if (endpoint !== undefined && endpoint.trim().length > 0) settings.endpoint = endpoint;
  const model = values.get("escalation.model");
  if (model !== undefined && model.trim().length > 0) settings.model = model;
  if (temperature !== undefined) settings.temperature = temperature;
  const apiKeyEnv = values.get("escalation.apiKeyEnv");
  if (apiKeyEnv !== undefined && apiKeyEnv.length > 0) settings.apiKeyEnv = apiKeyEnv;
  return { status: "ok", settings, invalid };
}

export function noModelLines(reason: string): string[] {
  return [
    `Jeeves: ${reason}`,
    "try: skott check <file.skott>",
    "try: skott build <file.skott>",
    "try: skott doctor",
    "setup: point Jeeves at a local OpenAI-compatible server in ~/.config/skott/config.toml:",
    "  skott config set jeeves.endpoint http://127.0.0.1:11434/v1",
    "  skott config set jeeves.model <model-tag>",
    "  skott config set jeeves.temperature 0",
    "then start that server locally (it is reached over HTTP only; nothing is bundled) and retry.",
  ];
}

export interface AskSeams {
  homeDir: string;
  env: Record<string, string | undefined>;
  writeOut: (text: string) => void;
  writeErr: (text: string) => void;
  json?: boolean;
  /** Test seam: defaults to the real jeeves client. */
  decideFn?: typeof decide;
  /** Session provider override (tests script multi-step plans); default asks the model once. */
  nextDecision?: DecisionProvider;
  /** Executor for allowed steps; the CLI dispatch injects main() re-dispatch. */
  execute?: JeevesExecutor;
  confirm?: ConfirmFn;
  gate?: GateSeams;
  projectRoot?: string;
  yes?: boolean;
  dryRun?: boolean;
  lemmaIndex?: LemmaIndex;
  maxSteps?: number;
  tokenCeiling?: number;
  /** Escalation provider override (tests/stub); default built from escalation config. */
  escalationProvider?: LlmProvider;
  /** Per-project skott.toml escalation allow override; default reads the project file. */
  projectEscalationAllow?: boolean;
  /** Exact escalation payload text; defaults to the ask text. */
  escalationPayload?: string;
  /**
   * NL->command duty label override (E04-S05 AC5); defaults to the
   * pinned verdict in @skott-lang/jeeves. `experimental` forces
   * preview-only (0 spawns) and prints a suggestion list.
   */
  nlCommandLabel?: NlCommandDutyLabel;
}

/** Returns EXIT_CODES.envMissing (3) for every no-model state. */
export async function runAskCommand(ask: string, seams: AskSeams): Promise<number> {
  const text = ask.trim();
  if (text.length === 0) {
    for (const line of noModelLines("empty ask")) seams.writeErr(line);
    return EXIT_CODES.envMissing;
  }
  const read = readJeevesSettings(seams.homeDir, seams.env);
  if (read.status === "unreadable") {
    for (const line of noModelLines("cannot read ~/.config/skott/config.toml (unreadable)"))
      seams.writeErr(line);
    return EXIT_CODES.envMissing;
  }
  if (read.status === "missing") {
    for (const line of noModelLines(`no model configured (missing ${read.missing.join(", ")})`))
      seams.writeErr(line);
    return EXIT_CODES.envMissing;
  }
  const decideFn = seams.decideFn ?? decide;
  try {
    const settings = read.settings;
    // E04-S05 AC5b: an experimental duty NEVER executes — the loop
    // runs preview-only (dryRun) and the caller prints a suggestion
    // list instead. Track command decisions to decide whether the
    // suggestion list (vs a plain refuse line) is what to show.
    // AC6 runtime binding: without an explicit seam override the
    // duty label is bound to the CONFIGURED model — a model that is
    // not the pinned NL-command file downgrades to experimental
    // (never presents another model's output as the pinned duty).
    const dutyLabel = seams.nlCommandLabel ?? nlCommandDutyLabelForModel(settings.model);
    if (
      seams.nlCommandLabel === undefined &&
      !isPinnedNlCommandModel(settings.model) &&
      NL_COMMAND_DUTY_LABEL !== "experimental"
    ) {
      console.error(
        `[skott ask] configured jeeves.model is not the pinned NL-command model file; duty label downgraded to experimental`,
      );
    }
    const experimental = dutyLabel === "experimental";
    let sawCommandDecision = false;
    const baseProvider: DecisionProvider =
      seams.nextDecision ??
      (async (step) => {
        if (step > 0) return null;
        return decideFn(
          text,
          settings,
          seams.lemmaIndex !== undefined ? { lemmaIndex: seams.lemmaIndex } : {},
        );
      });
    const nextDecision: DecisionProvider = async (step) => {
      const decision = await baseProvider(step);
      if (decision !== null && decision.kind === "command") sawCommandDecision = true;
      return decision;
    };
    const projectRoot = seams.projectRoot ?? process.cwd();
    const escRead = readEscalationSettings(seams.homeDir);
    const escSettings: EscalationSettings = escRead.status === "ok" ? escRead.settings : {};
    const escInvalid = escRead.status === "ok" ? escRead.invalid : ["escalation config unreadable"];
    let escalationProvider: LlmProvider | undefined = seams.escalationProvider;
    if (
      escalationProvider === undefined &&
      escInvalid.length === 0 &&
      escSettings.provider !== undefined &&
      escSettings.endpoint !== undefined &&
      escSettings.model !== undefined
    ) {
      escalationProvider = createHttpLlmProvider({
        provider: escSettings.provider,
        endpoint: escSettings.endpoint,
        modelSnapshotId: escSettings.model,
        ...(escSettings.temperature !== undefined ? { temperature: escSettings.temperature } : {}),
        ...(escSettings.apiKeyEnv !== undefined ? { apiKeyEnv: escSettings.apiKeyEnv } : {}),
        env: seams.env,
      });
    }
    const result = await runExecutionLoop({
      nextDecision,
      projectRoot,
      // The CLI passes the one policy-sandbox mapper accessor explicitly (AC2a).
      mapper: argvToPolicyRequest,
      ...(seams.yes === true ? { yes: true } : {}),
      ...(seams.dryRun === true ? { dryRun: true } : {}),
      ...(seams.maxSteps !== undefined
        ? { maxSteps: seams.maxSteps }
        : settings.maxSteps !== undefined
          ? { maxSteps: settings.maxSteps }
          : {}),
      ...(seams.tokenCeiling !== undefined
        ? { tokenCeiling: seams.tokenCeiling }
        : settings.tokenCeiling !== undefined
          ? { tokenCeiling: settings.tokenCeiling }
          : {}),
      // E04-S05 AC5b narrowed to the command duty: an experimental
      // label intercepts ONLY command executions (the injected
      // executor is never called for them — 0 spawns); escalation
      // and refuse handling keep their own E04-S07 semantics.
      ...(seams.execute !== undefined
        ? {
            execute: (async (request, decision) => {
              if (experimental && decision.kind === "command") return 0;
              return seams.execute!(request, decision);
            }) as JeevesExecutor,
          }
        : {}),
      ...(seams.confirm !== undefined ? { confirm: seams.confirm } : {}),
      ...(seams.lemmaIndex !== undefined ? { lemmaIndex: seams.lemmaIndex } : {}),
      ...(seams.gate !== undefined ? { gate: seams.gate } : {}),
      ...(escalationProvider !== undefined ? { escalationProvider } : {}),
      ...(escSettings.provider !== undefined
        ? { escalationProviderName: escSettings.provider }
        : {}),
      ...(escSettings.model !== undefined ? { escalationModelSnapshotId: escSettings.model } : {}),
      projectEscalationAllow:
        seams.projectEscalationAllow ?? readProjectEscalationAllow(projectRoot),
      escalationPayload: seams.escalationPayload ?? text,
      writeOut: seams.writeOut,
      writeErr: seams.writeErr,
    });
    if (experimental) {
      seams.writeOut("jeeves nl-command duty: experimental — preview only, nothing executed");
      if (sawCommandDecision) {
        seams.writeOut("suggestions:");
        for (const line of NL_COMMAND_SUGGESTIONS) seams.writeOut(line);
      }
    }
    return result.exit;
  } catch (error) {
    if (error instanceof JeevesUnavailableError) {
      for (const line of noModelLines(`${error.message} — no model answered`)) seams.writeErr(line);
      return EXIT_CODES.envMissing;
    }
    console.error("[cli.ask] jeeves decide failed", error);
    for (const line of noModelLines("jeeves endpoint failed unexpectedly; see stderr log"))
      seams.writeErr(line);
    return EXIT_CODES.envMissing;
  }
}
