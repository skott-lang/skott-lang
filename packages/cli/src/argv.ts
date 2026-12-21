/**
 * The `skott` argv parser. This is the ONLY place `actor` defaults to
 * `"cli"` (E02-S07 AC5c); core services take `actor` explicitly. The
 * `--unsafe-no-sandbox` spelling exists only here as an argv flag: it is
 * never read from the environment, `skott.toml`, or any config/JSON/MCP
 * field, and `--yes` never implies it (AC5b).
 */

export const COMMANDS = [
  "init",
  "setup",
  "check",
  "build",
  "run",
  "doctor",
  "config",
  "bench",
  "version",
  "translate",
  "mcp",
  "bake",
  "remote-run",
  "remote-tail",
  // Internal dispatch only (ssh transport probe): deliberately NOT in
  // the protocol CommandName allow-list, so no agent/Decision/
  // PolicyRequest can ever request it; the CLI case below bypasses
  // policy validate() entirely and only prints the env tree path.
  "remote-env",
] as const;
export type Command = (typeof COMMANDS)[number];

export class UsageError extends Error {
  readonly exitCode = 2 as const;
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export interface ParsedArgs {
  /** "ask" = a first positional that is not a known command: the Jeeves ask (`skott "<ask>"`). */
  command: Command | "help" | "ask";
  /** The joined ask text when command is "ask", else null. */
  ask: string | null;
  /** Defaulted to "cli" here and nowhere else. */
  actor: "cli";
  yes: boolean;
  unsafeNoSandbox: boolean;
  json: boolean;
  quiet: boolean;
  local: boolean;
  dryRun: boolean;
  help: boolean;
  mode: string | null;
  remote: string | null;
  /** `run --run-host <user@host|alias>`: executing host (overrides [remote].runHost). */
  runHost: string | null;
  paths: string[];
  /** `remote-tail --since <seq>`: resume strictly after this seq (default 0). */
  since: number;
  /** `remote-tail --session <sessionId>`: the ulid session dir name. */
  session: string | null;
  /** `remote-tail --session-dir <abs path>`: explicit remote session dir. */
  sessionDir: string | null;
  /** `remote-tail --job <jobId>`: the ulid job id inside the session. */
  job: string | null;
  /** `doctor --clean`: list (and, after confirmation, delete) stale remote sessions. */
  clean: boolean;
  /** Internal remote-side `doctor --clean` modes (invoked over ssh by the local client). */
  listOnly: boolean;
  deleteOnly: boolean;
}

const VALUE_FLAGS = new Set([
  "--mode",
  "--remote",
  "--run-host",
  "--since",
  "--session",
  "--session-dir",
  "--job",
]);

export function parseArgv(argv: readonly string[]): ParsedArgs {
  const out: ParsedArgs = {
    command: "help",
    ask: null,
    actor: "cli",
    yes: false,
    unsafeNoSandbox: false,
    json: false,
    quiet: false,
    local: false,
    dryRun: false,
    help: false,
    mode: null,
    remote: null,
    runHost: null,
    paths: [],
    since: 0,
    session: null,
    sessionDir: null,
    job: null,
    clean: false,
    listOnly: false,
    deleteOnly: false,
  };
  let commandSeen = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--yes") out.yes = true;
    else if (arg === "--unsafe-no-sandbox") out.unsafeNoSandbox = true;
    else if (arg === "--json") out.json = true;
    else if (arg === "--quiet") out.quiet = true;
    else if (arg === "--local") out.local = true;
    else if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--clean") out.clean = true;
    else if (arg === "--list-only") out.listOnly = true;
    else if (arg === "--delete-only") out.deleteOnly = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else if (VALUE_FLAGS.has(arg)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new UsageError(`${arg} requires a value`);
      }
      i++;
      if (arg === "--mode") out.mode = value;
      else if (arg === "--remote") out.remote = value;
      else if (arg === "--run-host") out.runHost = value;
      else if (arg === "--since") {
        if (!/^\d+$/.test(value))
          throw new UsageError(
            `--since must be a non-negative integer seq, got ${JSON.stringify(value)}`,
          );
        out.since = Number(value);
      } else if (arg === "--session") out.session = value;
      else if (arg === "--session-dir") out.sessionDir = value;
      else if (arg === "--job") out.job = value;
    } else if (arg.startsWith("--")) {
      throw new UsageError(`unknown flag ${arg}`);
    } else if (!commandSeen) {
      if ((COMMANDS as readonly string[]).includes(arg)) {
        out.command = arg as Command;
      } else {
        // Any non-command first positional is a Jeeves ask (E04-S01):
        // `skott "check my project"` — never an unknown-command error.
        out.command = "ask";
        out.ask = arg;
      }
      commandSeen = true;
    } else if (out.command === "ask") {
      out.ask = `${out.ask ?? ""} ${arg}`.trim();
    } else {
      out.paths.push(arg);
    }
  }
  if (out.help) out.command = "help";
  return out;
}

/**
 * INTERIM-UNSAFE scope at the argv layer (the sandbox gate re-enforces
 * it): the flag unlocks only `check` and `build`, never `--remote`.
 * Returns a refusal message (exit 4) or null when in scope. Dispatch
 * must also consume `parsed.remote` (see cli index) — a parsed safety
 * flag is never ignored.
 */
export function unsafeScopeError(parsed: ParsedArgs): string | null {
  if (!parsed.unsafeNoSandbox) return null;
  if (parsed.remote !== null) {
    return "--unsafe-no-sandbox never covers a remote host (INTERIM-UNSAFE scope): --remote is refused";
  }
  if (parsed.command === "check" || parsed.command === "build") return null;
  return `--unsafe-no-sandbox covers only check and build, never ${parsed.command} (INTERIM-UNSAFE scope)`;
}

export const USAGE = [
  "skott — AI layer over the pinned Rattle compiler",
  "usage: skott <command> [flags] [paths...]",
  `commands: ${COMMANDS.join(", ")}`,
  "flags: --yes --json --quiet --local --dry-run --mode <unproved|proved> --remote <user@host|alias> --run-host <user@host|alias>",
  "       run: skott run <source.rt|.rs|artefact> [args...] (kernel < 6.18 routes to [remote].runHost)",
  "       config: skott config get [key] | skott config set <key> <value>  (~/.config/skott/config.toml)",
  '       ask: skott "<ask>"  (Jeeves local model; no model configured -> plain-command suggestions, exit 3)',
  "       jeeves nl-command duty: experimental — ask previews a suggested command and executes nothing (docs/gates/M3-jeeves-nl-command.md)",
  "       exit codes: 0 ok, 1 proof failed, 2 usage (incl. edition/pin mismatch), 3 environment missing, 4 policy refused",
  "       remote-tail: --since <seq> --session <id> --job <id> --session-dir <path>; doctor: --clean",
  "       --unsafe-no-sandbox  (INTERIM-UNSAFE: check/build only, human TTY confirmation)",
].join("\n");
