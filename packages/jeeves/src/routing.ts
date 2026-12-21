/**
 * Narrowed NL->command decoding (E04-S05 AC5 / PREREG fallback).
 *
 * The free-form `command{argv}` decision lets a 1.5B model scatter
 * tokens. This module is the PREREG's single permitted narrowing:
 * the model replies with a closed command ENUM plus named SLOTS
 * (one flat object, see {@link narrowedRoutingJsonSchema}), and
 * {@link slotsToArgv} — pure, deterministic code — assembles the
 * argv in the PREREG canonical order. The model never writes argv
 * order, flag spelling or the `--yes` tokens directly:
 *
 *   - `init`/`setup` always gain `--yes`; `config-set` always ends
 *     `--yes` (PREREG: ask-first rows carry the confirmed token).
 *   - `remote-run` always ends `--mode <mode> --job <id> --session
 *     <id>`, defaulting ids to job-eval-1/sess-eval-1 when the
 *     model left the slots empty (the dev convention).
 *   - a slot path of "my project"/"the project" (the model copied
 *     the ask's prose) normalises to the project default path
 *     `src/main.skott` — the same dev-tuned default the free-form
 *     prompt documents.
 *   - `remote-tail` takes either --session <id> or the host form
 *     --remote <host> --session-dir <dir>, never both.
 *
 * Anything the builder cannot place (unknown command, a required
 * slot missing, a token with whitespace/metacharacters) throws, so
 * the caller rejects the reply and retries once like any other
 * invalid model output — the builder never guesses a token.
 */
import { COMMAND_NAMES, type CommandName } from "@skott-lang/protocol";

/** Slots the narrowed schema lets the model fill (all optional except command). */
export interface RoutingSlots {
  command: string;
  rationale: string;
  path?: string;
  /** Inner command for remote-run (check|build). */
  inner?: string;
  mode?: string;
  json?: boolean;
  quiet?: boolean;
  /** Symbol/lemma name for lookup family. */
  name?: string;
  /** Config key for config-get/config-set. */
  key?: string;
  /** Config value for config-set. */
  value?: string;
  jobId?: string;
  sessionId?: string;
  remote?: string;
  sessionDir?: string;
  since?: string;
}

/** System-prompt addition for narrowed mode (appended after the frozen base prompt). */
export const NARROWED_ROUTING_SYSTEM_PROMPT =
  "NARROWED MODE: do NOT write argv. Reply with one JSON object with kind, rationale (under 8 words), command (exactly one of the 21 tokens), and only the slots that command needs: path (project-relative file copied verbatim; for 'my project'/'the project' use src/main.skott), inner (check|build, remote-run only), mode (proved|unproved), json/quiet (true only when the ask implies them), name (symbol or dotted lemma name), key/value (config), jobId/sessionId/remote/sessionDir/since (remote commands; copy ids verbatim, use job-eval-1/sess-eval-1 when the ask names none). For kind refuse, reply {kind, rationale} only.";

/** JSON schema sent in narrowed mode: flat slots object, no oneOf. */
export function narrowedRoutingJsonSchema(): Record<string, unknown> {
  const str = { type: "string" } as const;
  const optStr = { type: "string" } as const;
  return {
    type: "object",
    additionalProperties: false,
    required: ["kind", "command", "rationale"],
    properties: {
      kind: { type: "string", enum: ["command", "refuse"] },
      command: { type: "string", enum: [...COMMAND_NAMES] },
      rationale: str,
      path: optStr,
      inner: { type: "string", enum: ["check", "build"] },
      mode: { type: "string", enum: ["proved", "unproved"] },
      json: { type: "boolean" },
      quiet: { type: "boolean" },
      name: optStr,
      key: optStr,
      value: optStr,
      jobId: optStr,
      sessionId: optStr,
      remote: optStr,
      sessionDir: optStr,
      since: optStr,
    },
  };
}

const TOKEN_RE = /^[A-Za-z0-9_.\/:@-]+$/;
const PROJECT_PROSE_PATHS = new Set(["my project", "the project", "project", "my_project"]);

function assertToken(slot: string, value: string): string {
  if (!TOKEN_RE.test(value)) {
    throw new Error(`narrowed routing: slot ${slot} has an unsafe token ${JSON.stringify(value)}`);
  }
  return value;
}

function optToken(slot: string, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return assertToken(slot, trimmed);
}

function pathSlot(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (PROJECT_PROSE_PATHS.has(trimmed.toLowerCase())) return "src/main.skott";
  return assertToken("path", trimmed);
}

function modeSlot(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value !== "proved" && value !== "unproved") {
    throw new Error(`narrowed routing: mode must be proved|unproved, got ${JSON.stringify(value)}`);
  }
  return value;
}

function required(slot: string, value: string | undefined): string {
  const token = optToken(slot, value);
  if (token === undefined) throw new Error(`narrowed routing: slot ${slot} is required`);
  return token;
}

/**
 * Assemble canonical argv from narrowed slots. Pure and total over
 * the closed command list: every CommandName has exactly one
 * assembly rule; anything else throws (caller rejects + retries).
 */
export function slotsToArgv(slots: RoutingSlots): string[] {
  if (slots === null || typeof slots !== "object") {
    throw new TypeError("narrowed routing: slots must be an object");
  }
  if (!(COMMAND_NAMES as readonly string[]).includes(slots.command)) {
    throw new Error(`narrowed routing: command ${JSON.stringify(slots.command)} is outside the closed list`);
  }
  const command = slots.command as CommandName;
  const path = pathSlot(slots.path);
  const mode = modeSlot(slots.mode);
  const withMode = (argv: string[]): string[] => (mode !== undefined ? [...argv, "--mode", mode] : argv);
  const withFlags = (argv: string[]): string[] => {
    let out = argv;
    if (slots.json === true) out = [...out, "--json"];
    if (slots.quiet === true) out = [...out, "--quiet"];
    return out;
  };
  switch (command) {
    case "check":
    case "build":
    case "run":
    case "translate":
    case "bake":
    case "bench":
    case "pending":
    case "explain":
      return withFlags(withMode(path !== undefined ? [command, path] : [command]));
    case "lookup":
    case "lookup-contract":
    case "lookup-lemma":
      return [command, required("name", slots.name)];
    case "audit":
    case "version":
    case "mcp":
      return [command];
    case "doctor":
      return withFlags([command]);
    case "config-get":
      return [command, required("key", slots.key)];
    case "config-set":
      return [
        command,
        required("key", slots.key),
        required("value", slots.value),
        "--yes",
      ];
    case "init":
    case "setup":
      return [command, "--yes"];
    case "remote-run": {
      const inner = slots.inner;
      if (inner !== "check" && inner !== "build") {
        throw new Error("narrowed routing: remote-run requires inner check|build");
      }
      if (path === undefined) throw new Error("narrowed routing: remote-run requires path");
      if (mode === undefined) throw new Error("narrowed routing: remote-run requires mode");
      const jobId = optToken("jobId", slots.jobId) ?? "job-eval-1";
      const sessionId = optToken("sessionId", slots.sessionId) ?? "sess-eval-1";
      return [command, inner, path, "--mode", mode, "--job", jobId, "--session", sessionId];
    }
    case "remote-tail": {
      const out: string[] = [command];
      const remote = optToken("remote", slots.remote);
      if (remote !== undefined) out.push("--remote", remote);
      const sessionDir = optToken("sessionDir", slots.sessionDir);
      const sessionId = optToken("sessionId", slots.sessionId);
      if (sessionDir !== undefined && sessionId !== undefined) {
        throw new Error("narrowed routing: remote-tail takes sessionDir OR sessionId, not both");
      }
      if (sessionDir !== undefined) out.push("--session-dir", sessionDir);
      else if (sessionId !== undefined) out.push("--session", sessionId);
      const jobId = optToken("jobId", slots.jobId);
      if (jobId !== undefined) out.push("--job", jobId);
      const since = optToken("since", slots.since);
      if (since !== undefined) {
        if (!/^\d+$/.test(since)) throw new Error("narrowed routing: since must be digits");
        out.push("--since", since);
      }
      return out;
    }
  }
}
