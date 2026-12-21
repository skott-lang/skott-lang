/**
 * `skott "<ask>"` (E04-S01): resolve the `[jeeves]` user config and
 * ask the local OpenAI-compatible endpoint. No model configured, an
 * invalid temperature, or an unreachable endpoint prints plain-command
 * suggestions plus setup help and exits 3 (EXIT_CODES.envMissing) —
 * never a silent failure, never a guessed command. This is the ONLY
 * command that contacts a model endpoint (AC4: every other command
 * makes zero model connections, configured or not).
 *
 * A valid decision is printed, not executed: the execution loop
 * (dry-run preview, allow-list validation) belongs to E04-S02.
 */
import { decide, JeevesUnavailableError, type JeevesConfig } from "@skott-lang/jeeves";
import { readUserConfigDetailed } from "./config.ts";
import { EXIT_CODES } from "./exit-codes.ts";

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
export function readJeevesSettings(homeDir: string, env: Record<string, string | undefined>): JeevesSettingsRead {
  const read = readUserConfigDetailed(homeDir);
  if (read.status === "unreadable") return { status: "unreadable" };
  if (read.status === "missing") return { status: "missing", missing: ["jeeves.endpoint", "jeeves.model"] };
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
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) missing.push("jeeves.temperature (must be a number in [0, 2])");
    else temperature = parsed;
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
      ...(apiKey !== undefined && apiKey.length > 0 ? { apiKey } : {}),
    },
  };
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
    for (const line of noModelLines("cannot read ~/.config/skott/config.toml (unreadable)")) seams.writeErr(line);
    return EXIT_CODES.envMissing;
  }
  if (read.status === "missing") {
    for (const line of noModelLines(`no model configured (missing ${read.missing.join(", ")})`)) seams.writeErr(line);
    return EXIT_CODES.envMissing;
  }
  const decideFn = seams.decideFn ?? decide;
  try {
    const decision = await decideFn(text, read.settings);
    if (seams.json) {
      seams.writeOut(JSON.stringify({ event: "jeeves-decision", decision }));
    } else if (decision.kind === "refuse") {
      seams.writeOut(`refused: ${decision.rationale}`);
    } else {
      seams.writeOut(JSON.stringify(decision));
    }
    return EXIT_CODES.ok;
  } catch (error) {
    if (error instanceof JeevesUnavailableError) {
      for (const line of noModelLines(`${error.message} — no model answered`)) seams.writeErr(line);
      return EXIT_CODES.envMissing;
    }
    console.error("[cli.ask] jeeves decide failed", error);
    for (const line of noModelLines("jeeves endpoint failed unexpectedly; see stderr log")) seams.writeErr(line);
    return EXIT_CODES.envMissing;
  }
}
