/**
 * `skott config get|set` (E03-S11 AC4): user config at
 * `~/.config/skott/config.toml` holding the ssh alias, the Jeeves
 * endpoint/model and the escalation provider.
 *
 * API keys are NEVER stored: a key may only be referenced by the NAME
 * of an environment variable (`jeeves.apiKeyEnv`, `escalation.apiKeyEnv`).
 * A plaintext key value is rejected two ways, before anything is
 * written (the rejected value is never echoed, logged or persisted):
 *  1. by key name — any apiKey-like key (apikey / api_key / secret /
 *     token / password / credential / accesskey / privatekey, case-
 *     and separator-insensitive) other than the explicit `*Env`
 *     reference keys;
 *  2. by shape — a long random-looking value under ANY key name:
 *     known secret prefixes (sk-, sk-proj-, ghp_, gho_, github_pat_,
 *     AKIA…, xox[bpas]-), or a token-like single word (no `/`, no
 *     `://`, no whitespace) of length >= 24 with Shannon entropy
 *     >= 3.8 bits/char and (length >= 32 or entropy >= 4.5).
 *     The ONLY shape exemptions are exact shapes, never a character
 *     anywhere in the string (cap MEDIUM): a path-shaped value
 *     (leading `/`, `./`, `../`, `~/`, drive or UNC prefix), a
 *     URL-shaped value (`scheme://…` at the start), or the
 *     `jeeves.endpoint` key itself (separately validated as an
 *     http(s) URL). Ordinary model names pass — see unit tests.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { EXIT_CODES, type ExitCode } from "./exit-codes.ts";

export const CONFIG_KEYS = [
  "ssh.alias",
  "jeeves.endpoint",
  "jeeves.model",
  "jeeves.temperature",
  "jeeves.maxSteps",
  "jeeves.tokenCeiling",
  "jeeves.apiKeyEnv",
  "escalation.provider",
  "escalation.endpoint",
  "escalation.model",
  "escalation.temperature",
  "escalation.apiKeyEnv",
  "host.role",
] as const;

/** Host role for role-aware `skott doctor` (E03-S11 AC5 follow-up): build hosts fail on missing Bazel/toolchain rows; run hosts report them n/a and never offer unsandboxed mode. Set on a host by scripts/install-remote.sh --role. */
export type HostRole = "build" | "run";

export const HOST_ROLES: readonly HostRole[] = ["build", "run"];
export type ConfigKey = (typeof CONFIG_KEYS)[number];

// Env-var REFERENCES must be conventional SHOUTY_SNAKE names: a
// mixed-case random token also matches a loose env-name regex, so
// the reference keys deliberately accept only uppercase names.
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/;
const SECRET_KEY_RE =
  /(api[-_]?key|secret|token|password|passwd|credential|access[-_]?key|private[-_]?key|auth[-_]?key)/i;
const KNOWN_SECRET_PREFIX_RE =
  /^(sk-|sk-proj-|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|AKIA[0-9A-Z]{16}|xox[bpas]-)/;

/** Shannon entropy (bits/char) of a string; 0 for empty. Exported for tests. */
export function shannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let entropy = 0;
  for (const n of counts.values()) {
    const p = n / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/** Path-shaped: absolute/relative/drive/UNC path PREFIX, not a `/` anywhere. */
function isPathShaped(value: string): boolean {
  return (
    value.startsWith("/") ||
    value.startsWith("./") ||
    value.startsWith("../") ||
    value.startsWith("~/") ||
    value.startsWith("\\\\") ||
    /^[A-Za-z]:[\\/]/.test(value)
  );
}

/** URL-shaped: a scheme at the very start, not `://` anywhere. */
function isUrlShaped(value: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value);
}

/**
 * Shape test for a plaintext-secret-looking value (rule 2 above).
 * `key` matters only for the `jeeves.endpoint` exemption: that key's
 * value is shape-exempt (separately required to be a valid http(s)
 * URL); every other key gets no exemption from a `/`, `\` or
 * whitespace anywhere in the string. The caller must never log `value`.
 */
export function looksLikeSecretValue(value: string, key?: string): boolean {
  if (KNOWN_SECRET_PREFIX_RE.test(value)) return true;
  if (value.length < 24) return false;
  if (key === "jeeves.endpoint") return false;
  if (isPathShaped(value) || isUrlShaped(value)) return false;
  const entropy = shannonEntropy(value);
  return entropy >= 3.8 && (value.length >= 32 || entropy >= 4.5);
}

export type ConfigValue = Partial<Record<ConfigKey, string>>;

export function configPath(homeDir: string): string {
  return join(homeDir, ".config", "skott", "config.toml");
}

/** Residual-env seam: HOME from the injected env wins, else os.homedir(). */
export function resolveHome(env: Record<string, string | undefined>): string {
  return env.HOME !== undefined && env.HOME.length > 0 ? env.HOME : homedir();
}

function parseConfigText(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let section = "";
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const sec = /^\[([A-Za-z0-9_-]+)\]$/.exec(line);
    if (sec !== null) {
      section = sec[1] ?? "";
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+)\s*=\s*"([^"]*)"\s*$/.exec(line);
    if (kv !== null && kv[1] !== undefined && kv[2] !== undefined) {
      out.set(section.length > 0 ? `${section}.${kv[1]}` : kv[1], kv[2]);
      continue;
    }
    // Bare numeric values (e.g. `temperature = 0`) read as their text.
    const num = /^([A-Za-z0-9_-]+)\s*=\s*(-?\d+(?:\.\d+)?)\s*$/.exec(line);
    if (num !== null && num[1] !== undefined && num[2] !== undefined) {
      out.set(section.length > 0 ? `${section}.${num[1]}` : num[1], num[2]);
    }
    // Malformed lines are ignored on read (never echoed); a set rewrite drops them.
  }
  return out;
}

function renderConfig(values: Map<string, string>): string {
  const sections: [string, string[]][] = [
    ["ssh", ["alias"]],
    ["jeeves", ["endpoint", "model", "temperature", "maxSteps", "tokenCeiling", "apiKeyEnv"]],
    ["escalation", ["provider", "endpoint", "model", "temperature", "apiKeyEnv"]],
    ["host", ["role"]],
  ];
  const lines: string[] = [];
  for (const [section, keys] of sections) {
    const present = keys.filter((k) => values.has(`${section}.${k}`));
    if (present.length === 0) continue;
    lines.push(`[${section}]`);
    for (const k of present) {
      const v = values.get(`${section}.${k}`) ?? "";
      lines.push(`${k} = ${JSON.stringify(v)}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

export type UserConfigRead =
  { status: "ok"; values: Map<string, string> } | { status: "missing" } | { status: "unreadable" };

/**
 * Read with the missing-vs-unreadable distinction the set path needs
 * (cap LOW): "missing" may start a fresh file, "unreadable" must
 * refuse rather than overwrite a config we could not read. File
 * contents are never logged.
 */
export function readUserConfigDetailed(homeDir: string): UserConfigRead {
  const path = configPath(homeDir);
  if (!existsSync(path)) return { status: "missing" };
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    console.error(`[cli.config] reading ${path} failed`, error);
    return { status: "unreadable" };
  }
  return { status: "ok", values: parseConfigText(text) };
}

export function readUserConfig(homeDir: string): Map<string, string> | null {
  const read = readUserConfigDetailed(homeDir);
  return read.status === "ok" ? read.values : null;
}

/**
 * This host's role from `host.role` (default "build" — the stricter
 * verdict: build rows fail doctor). Missing config/key, an
 * unreadable config, or a hand-edited bogus value all resolve to
 * "build" (logged, value never echoed) so a run host can never be
 * silently misclassified by a typo'd file read.
 */
export function readHostRole(homeDir: string): HostRole {
  const read = readUserConfigDetailed(homeDir);
  if (read.status !== "ok") return "build";
  const role = read.values.get("host.role");
  if (role === "run" || role === "build") return role;
  if (role !== undefined)
    console.error(
      "[cli.config] host.role in config is not build|run; doctor defaults to build role",
    );
  return "build";
}

function writeUserConfig(homeDir: string, values: Map<string, string>): void {
  const path = configPath(homeDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, renderConfig(values), { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, path);
}

export interface ConfigCommandResult {
  exit: ExitCode;
  /** Human lines (stdout normally; stderr under --json). Values here are config values only — never a rejected secret. */
  lines: string[];
  /** Structured payload for --json events; null when no data (errors). */
  data: Record<string, unknown> | null;
}

function fail(message: string): ConfigCommandResult {
  return { exit: EXIT_CODES.usage, lines: [message], data: null };
}

/** Validate one set; returns an error message (no value echoed) or null. */
export function validateConfigSet(key: string, value: string): string | null {
  const isRefKey = key === "jeeves.apiKeyEnv" || key === "escalation.apiKeyEnv";
  // jeeves.tokenCeiling legitimately contains the substring "token"
  // (a token budget, never a credential): exempt it by exact name.
  if (!isRefKey && key !== "jeeves.tokenCeiling" && SECRET_KEY_RE.test(key)) {
    return `config set refused: "${key}" looks like an API-key/secret key; store only an env-var NAME via jeeves.apiKeyEnv or escalation.apiKeyEnv, never a plaintext key`;
  }
  if (!(CONFIG_KEYS as readonly string[]).includes(key)) {
    return `config set refused: unknown key "${key}" (allowed: ${CONFIG_KEYS.join(", ")})`;
  }
  if (value.length === 0 || /[\u0000-\u001f\u007f]/.test(value) || value.length > 512) {
    return `config set refused: value for ${key} is empty, oversized or contains control characters`;
  }
  if (isRefKey) {
    if (!ENV_NAME_RE.test(value)) {
      return `config set refused: ${key} must be an env-var NAME (e.g. OPENAI_API_KEY), never a key value`;
    }
    return null;
  }
  if (looksLikeSecretValue(value, key)) {
    return `config set refused: value for ${key} looks like a plaintext secret (long random-looking value / known secret prefix); reference it by env-var name (jeeves.apiKeyEnv) instead — nothing was written`;
  }
  if (key === "host.role" && !(HOST_ROLES as readonly string[]).includes(value)) {
    return `config set refused: host.role must be "build" or "run", got ${JSON.stringify(value)}`;
  }
  if (key === "ssh.alias" && !/^[A-Za-z0-9._-]+(@[A-Za-z0-9._-]+)?$/.test(value)) {
    return `config set refused: ssh.alias ${JSON.stringify(value)} is not a safe user@host or ssh alias`;
  }
  if (key === "jeeves.endpoint" || key === "escalation.endpoint") {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return `config set refused: ${key} is not a valid URL`;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return `config set refused: ${key} must be http(s), got protocol ${url.protocol}`;
    }
  }
  if (key === "jeeves.temperature" || key === "escalation.temperature") {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 2) {
      return `config set refused: ${key} must be a number in [0, 2], got ${JSON.stringify(value)}`;
    }
  }
  if (key === "jeeves.maxSteps" || key === "jeeves.tokenCeiling") {
    if (!/^\d+$/.test(value) || Number(value) < 1) {
      return `config set refused: ${key} must be a positive integer, got ${JSON.stringify(value)}`;
    }
  }
  if (
    (key === "jeeves.model" || key === "escalation.provider" || key === "escalation.model") &&
    /\s/.test(value)
  ) {
    return `config set refused: ${key} must be a single token without whitespace`;
  }
  return null;
}

export function runConfigCommand(args: {
  /** paths after `config`: ["get", key?] or ["set", key, value]. */
  paths: readonly string[];
  homeDir: string;
}): ConfigCommandResult {
  const [verb, key, value, ...rest] = args.paths;
  if (verb === "get") {
    if (rest.length > 0) return fail("config get takes at most one key");
    if (key !== undefined && !(CONFIG_KEYS as readonly string[]).includes(key)) {
      return fail(`config get refused: unknown key "${key}" (allowed: ${CONFIG_KEYS.join(", ")})`);
    }
    const read = readUserConfigDetailed(args.homeDir);
    if (read.status === "unreadable") {
      return {
        exit: EXIT_CODES.envMissing,
        lines: [
          `cannot read config file at ${configPath(args.homeDir)} (unreadable); fix its permissions or remove it`,
        ],
        data: null,
      };
    }
    if (read.status === "missing") {
      return {
        exit: EXIT_CODES.envMissing,
        lines: [
          `no config file at ${configPath(args.homeDir)} — set a value first (config set <key> <value>)`,
        ],
        data: null,
      };
    }
    const values = read.values;
    if (key !== undefined) {
      const v = values.get(key);
      if (v === undefined) {
        return {
          exit: EXIT_CODES.envMissing,
          lines: [`${key} is not set in ${configPath(args.homeDir)}`],
          data: null,
        };
      }
      return { exit: EXIT_CODES.ok, lines: [`${key} = ${v}`], data: { key, value: v } };
    }
    const present = CONFIG_KEYS.filter((k) => values.has(k));
    return {
      exit: EXIT_CODES.ok,
      lines: present.map((k) => `${k} = ${values.get(k)}`),
      data: { config: Object.fromEntries(present.map((k) => [k, values.get(k)])) },
    };
  }
  if (verb === "set") {
    if (key === undefined || value === undefined || rest.length > 0) {
      return fail("usage: skott config set <key> <value>  (keys: " + CONFIG_KEYS.join(", ") + ")");
    }
    const error = validateConfigSet(key, value);
    if (error !== null) return fail(error);
    const read = readUserConfigDetailed(args.homeDir);
    if (read.status === "unreadable") {
      // Never overwrite a config we could not read: the fresh-map
      // fallback would silently drop every existing key (cap LOW).
      return {
        exit: EXIT_CODES.envMissing,
        lines: [
          `config set refused: cannot read existing config file at ${configPath(args.homeDir)} (unreadable); nothing written — fix its permissions or remove it first`,
        ],
        data: null,
      };
    }
    const existing = read.status === "ok" ? read.values : new Map<string, string>();
    existing.set(key, value);
    try {
      writeUserConfig(args.homeDir, existing);
    } catch (err) {
      console.error("[cli.config set] write failed", err);
      return {
        exit: EXIT_CODES.envMissing,
        lines: ["config set failed: cannot write config file; see stderr log"],
        data: null,
      };
    }
    return { exit: EXIT_CODES.ok, lines: [`${key} = ${value}`], data: { key, value } };
  }
  return fail(
    "usage: skott config get [key] | skott config set <key> <value>  (keys: " +
      CONFIG_KEYS.join(", ") +
      ")",
  );
}
