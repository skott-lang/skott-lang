import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CompilerPinSchema, type CompilerPin } from "@skott-lang/protocol";

/**
 * Read the single compiler pin from `<projectRoot>/skott.toml`
 * `[compiler]` (no `compiler.lock`). Line-based extraction of the three
 * pinned keys, validated by the protocol zod schema — a branch-name rev
 * therefore fails here with the schema's message.
 */
export function readCompilerPin(projectRoot: string): CompilerPin {
  const file = join(projectRoot, "skott.toml");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    console.error(`[cli.pin] reading ${file} failed`, error);
    throw new Error(`cannot read ${file} (no skott.toml project here?)`);
  }
  const lines = text.split("\n");
  const sectionLines: string[] = [];
  let inCompiler = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) inCompiler = trimmed === "[compiler]";
    else if (inCompiler) sectionLines.push(line);
  }
  const section = sectionLines.join("\n");
  const get = (key: string): string => {
    const m = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, "m").exec(section);
    if (m === null) throw new Error(`skott.toml [compiler] is missing ${key} = "..."`);
    return m[1] ?? "";
  };
  return CompilerPinSchema.parse({ repo: get("repo"), rev: get("rev"), sha256: get("sha256") });
}

/** The one supported grammar edition in v1 (E03-S11 AC1: edition mismatch = usage exit 2).
 * Single-sourced from the transpiler so the CLI exit-2 gate and the
 * transpiler edition gate can never desync. */
export { SUPPORTED_EDITION } from "@skott-lang/transpiler";

/**
 * `[language].edition` from skott.toml, or null when absent. An edition
 * other than {@link SUPPORTED_EDITION} is a usage error (exit 2 + hint
 * at the call site), independent of the compiler pin.
 */
export function readEdition(projectRoot: string): string | null {
  const section = readRemoteSectionLike(projectRoot, "language");
  return section?.get("edition") ?? null;
}

/**
 * Per-project escalation allow (E04-S07 AC1): true only for an
 * explicit `[escalation] allow = true` (bare or quoted) in the
 * project `skott.toml`. A missing/unreadable file is the normal
 * state and reads as false (fail closed); an invalid value also
 * reads as false with one generic log line (never echoed).
 */
export function readProjectEscalationAllow(projectRoot: string): boolean {
  const file = join(projectRoot, "skott.toml");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return false;
  }
  let inEscalation = false;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("[")) inEscalation = line === "[escalation]";
    else if (inEscalation) {
      const m = /^allow\s*=\s*"?([^"\s#]+)"?/.exec(line);
      if (m !== null) {
        if (m[1] === "true") return true;
        if (m[1] !== "false")
          console.error(
            "[cli.pin] skott.toml [escalation] allow is not true/false; escalation allow treated as off",
          );
        return false;
      }
    }
  }
  return false;
}

function readRemoteSectionLike(
  projectRoot: string,
  sectionName: string,
): Map<string, string> | null {
  let text: string;
  try {
    text = readFileSync(join(projectRoot, "skott.toml"), "utf8");
  } catch (error) {
    console.error(
      `[cli.pin] no readable skott.toml in ${projectRoot}; [${sectionName}] section unavailable`,
      error,
    );
    return null;
  }
  const out = new Map<string, string>();
  let inSection = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) inSection = trimmed === `[${sectionName}]`;
    else if (inSection) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"([^"]*)"/.exec(trimmed);
      if (m !== null && m[1] !== undefined && m[2] !== undefined) out.set(m[1], m[2]);
    }
  }
  return out;
}

export interface RemoteConfig {
  /** `[remote].host`: `user@host` (e.g. `skott@192.168.1.40`) or a bare ssh alias. */
  host: string | null;
  /** `[remote].runHost`: executing host for `skott run` (e.g. `skott@192.168.1.141`); null = no routed run host configured. */
  runHost: string | null;
  /** `[remote].dir`: absolute remote base dir holding one `<sessionId>/` per session. */
  dir: string;
  /** `[remote].cpuset` (E03-S05: nice/taskset limits on r38). */
  cpuset: string | null;
  /**
   * `[remote].outputRoot` (E03-S08 SPK6): per-invocation remote Bazel
   * output root, carried in the JobSpec; null = host wrapper default.
   */
  outputRoot: string | null;
}

export const DEFAULT_REMOTE_DIR = "/data/skott-run" as const;
const REMOTE_HOST_RE = /^[A-Za-z0-9._-]+(@[A-Za-z0-9._-]+)?$/;

function readRemoteSection(projectRoot: string): Map<string, string> | null {
  let text: string;
  try {
    text = readFileSync(join(projectRoot, "skott.toml"), "utf8");
  } catch {
    // Missing/unreadable skott.toml is a normal state (no [remote] section):
    // one plain line, no stack — over ssh this stderr becomes tail events.
    console.error(
      `[cli.pin] no readable skott.toml in ${projectRoot}; [remote] section unavailable`,
    );
    return null;
  }
  const out = new Map<string, string>();
  let inRemote = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) inRemote = trimmed === "[remote]";
    else if (inRemote) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"([^"]*)"/.exec(trimmed);
      if (m !== null && m[1] !== undefined && m[2] !== undefined) out.set(m[1], m[2]);
    }
  }
  return out;
}

/**
 * `[remote]` from skott.toml (E03-S05 AC1): `host` (`user@host` or an
 * ssh alias from the user's own config — never edited by skott),
 * `dir` (absolute; default `/data/skott-run`), `cpuset`. Invalid
 * values throw (usage error exit 2) instead of reaching ssh/taskset.
 */
export function readRemoteConfig(projectRoot: string): RemoteConfig {
  const section = readRemoteSection(projectRoot);
  const host = section?.get("host") ?? null;
  if (host !== null && !REMOTE_HOST_RE.test(host)) {
    throw new Error(
      `skott.toml [remote].host ${JSON.stringify(host)} is not a safe user@host or alias`,
    );
  }
  const runHost = section?.get("runHost") ?? null;
  if (runHost !== null && !REMOTE_HOST_RE.test(runHost)) {
    throw new Error(
      `skott.toml [remote].runHost ${JSON.stringify(runHost)} is not a safe user@host or alias`,
    );
  }
  const dir = section?.get("dir") ?? DEFAULT_REMOTE_DIR;
  if (!dir.startsWith("/") || dir.includes("..") || /[\s;|&$`]/.test(dir)) {
    throw new Error(`skott.toml [remote].dir ${JSON.stringify(dir)} must be a safe absolute path`);
  }
  let cpuset: string | null = null;
  const rawCpuset = section?.get("cpuset") ?? null;
  if (rawCpuset !== null) {
    if (!/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(rawCpuset)) {
      throw new Error(
        `skott.toml [remote].cpuset ${JSON.stringify(rawCpuset)} is not a valid taskset list`,
      );
    }
    cpuset = rawCpuset;
  }
  let outputRoot: string | null = null;
  const rawOutputRoot = section?.get("outputRoot") ?? null;
  if (rawOutputRoot !== null) {
    if (
      !rawOutputRoot.startsWith("/") ||
      rawOutputRoot.split("/").includes("..") ||
      !/^[A-Za-z0-9._/-]+$/.test(rawOutputRoot)
    ) {
      throw new Error(
        `skott.toml [remote].outputRoot ${JSON.stringify(rawOutputRoot)} must be a safe absolute path`,
      );
    }
    outputRoot = rawOutputRoot.replace(/\/+$/, "") || "/";
  }
  return { host, runHost, dir: dir.replace(/\/+$/, "") || "/", cpuset, outputRoot };
}

/**
 * Best-effort `[remote].runHost` for doctor's informational
 * build-host run-floor row: returns the validated host or null.
 * A missing/unreadable skott.toml is a normal doctor state (host
 * preflight, run from anywhere) and stays silent; an invalid
 * value logs generically (never echoed) and also reads as null —
 * doctor must not crash or fail on project config it only words.
 */
export function readConfiguredRunHost(projectRoot: string): string | null {
  let text: string;
  try {
    text = readFileSync(join(projectRoot, "skott.toml"), "utf8");
  } catch {
    return null;
  }
  let inRemote = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) inRemote = trimmed === "[remote]";
    else if (inRemote) {
      const m = /^runHost\s*=\s*"([^"]*)"/.exec(trimmed);
      if (m !== null) {
        const runHost = m[1] ?? "";
        if (REMOTE_HOST_RE.test(runHost)) return runHost;
        console.error(
          "[cli.pin] skott.toml [remote].runHost is not a safe user@host or alias; doctor treats it as not configured",
        );
        return null;
      }
    }
  }
  return null;
}

/**
 * `[remote].cpuset` from skott.toml (AC6), e.g. `"0-23"`. Returns null
 * when the section/key is absent (host default applies). An invalid
 * value is a usage error — never handed to taskset unchecked.
 */
export function readRemoteCpuset(projectRoot: string): string | null {
  let text: string;
  try {
    text = readFileSync(join(projectRoot, "skott.toml"), "utf8");
  } catch {
    console.error(
      `[cli.pin] no readable skott.toml in ${projectRoot}; [remote] cpuset unavailable`,
    );
    return null;
  }
  let inRemote = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) inRemote = trimmed === "[remote]";
    else if (inRemote) {
      const m = /^cpuset\s*=\s*"([^"]*)"/.exec(trimmed);
      if (m === null) continue;
      const value = m[1] ?? "";
      if (!/^\d+(-\d+)?(,\d+(-\d+)?)*$/.test(value)) {
        throw new Error(
          `skott.toml [remote].cpuset ${JSON.stringify(value)} is not a valid taskset list`,
        );
      }
      return value;
    }
  }
  return null;
}
