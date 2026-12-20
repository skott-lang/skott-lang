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

/**
 * `[remote].cpuset` from skott.toml (AC6), e.g. `"0-23"`. Returns null
 * when the section/key is absent (host default applies). An invalid
 * value is a usage error — never handed to taskset unchecked.
 */
export function readRemoteCpuset(projectRoot: string): string | null {
  let text: string;
  try {
    text = readFileSync(join(projectRoot, "skott.toml"), "utf8");
  } catch (error) {
    console.error(`[cli.pin] reading remote cpuset failed`, error);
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
        throw new Error(`skott.toml [remote].cpuset ${JSON.stringify(value)} is not a valid taskset list`);
      }
      return value;
    }
  }
  return null;
}
